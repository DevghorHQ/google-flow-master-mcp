import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FlowStore } from "../src/store.js";

test("only verified accounts become the default and the latest connection wins", async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "flow-mcp-store-"));
  context.after(async () => rm(temporary, { recursive: true, force: true }));
  const store = new FlowStore(temporary);

  await store.ensureAccount("personal", "Personal");
  await store.ensureAccount("studio", "Studio");
  let accounts = await store.listAccounts();

  assert.equal(accounts.defaultAccountId, undefined);
  assert.deepEqual(accounts.accounts.map((account) => account.id), ["personal", "studio"]);
  assert.notEqual(store.profileDir("personal"), store.profileDir("studio"));
  await assert.rejects(() => store.requireConnectedAccount(), /No verified connected Flow account is available/);
  await store.markAccountConnected("personal");
  assert.equal((await store.requireConnectedAccount()).id, "personal");
  await store.setHeadlessAfterLogin("personal", true);
  assert.equal((await store.requireAccount("personal")).headlessAfterLogin, true);
  await store.markAccountConnected("studio");
  accounts = await store.listAccounts();
  assert.equal(accounts.defaultAccountId, "studio");
  await store.markAccountConnected("personal", false);
  assert.equal((await store.listAccounts()).defaultAccountId, "studio");
  await store.markAccountNeedsReconnect("studio", "expired");
  accounts = await store.listAccounts();
  assert.equal(accounts.defaultAccountId, "personal");
  assert.equal((await store.requireAccount("studio")).lastValidationError, "expired");
});

test("a signed-in landing page account cannot be used for generation", async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "flow-mcp-store-access-"));
  context.after(async () => rm(temporary, { recursive: true, force: true }));
  const store = new FlowStore(temporary);
  await store.ensureAccount("landing", "Wrong subscription");
  await store.markAccountAccessUnavailable("landing", "public landing page");
  await assert.rejects(() => store.requireConnectedAccount("landing"), (error: Error) => {
    assert.match(error.message, /does not expose the Flow generation workspace/);
    return true;
  });
});

test("temporary account records can be removed without disturbing the connected default", async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "flow-mcp-store-cleanup-"));
  context.after(async () => rm(temporary, { recursive: true, force: true }));
  const store = new FlowStore(temporary);
  await store.ensureAccount("connected", "Connected");
  await store.markAccountConnected("connected");
  await store.ensureAccount("failed-temp", "Failed temporary account");

  await store.removeAccountRecord("failed-temp");
  const accounts = await store.listAccounts();
  assert.deepEqual(accounts.accounts.map((account) => account.id), ["connected"]);
  assert.equal(accounts.defaultAccountId, "connected");
});

test("jobs persist without browser state", async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "flow-mcp-job-"));
  context.after(async () => rm(temporary, { recursive: true, force: true }));
  const store = new FlowStore(temporary);
  await store.ensureAccount("personal");
  const job = await store.createJob({
    accountId: "personal",
    mediaType: "video",
    prompt: "A slow camera move through a miniature city",
    outputs: 1,
    referenceFiles: [],
    upscale: "2x",
    outputDirectory: path.join(temporary, "output"),
    download: true,
    timeoutSeconds: 60,
  });

  await store.updateJob(job, "processing", { baselineMediaCount: 3 });
  const restored = await store.getJob(job.id);
  assert.equal(restored.status, "processing");
  assert.equal(restored.baselineMediaCount, 3);
  assert.equal(restored.upscale, "2x");
  assert.equal(restored.downloadRequested, true);
});

test("CDP account attachment is localhost-only and persisted", async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "flow-mcp-cdp-"));
  context.after(async () => rm(temporary, { recursive: true, force: true }));
  const store = new FlowStore(temporary);

  const account = await store.ensureAccount("main", "Main Chromium", {
    browserMode: "attach_cdp",
    cdpUrl: "http://127.0.0.1:9222/",
  });
  assert.equal(account.browserMode, "attach_cdp");
  assert.equal(account.cdpUrl, "http://127.0.0.1:9222");
  await assert.rejects(
    () => store.ensureAccount("remote", "Unsafe", { browserMode: "attach_cdp", cdpUrl: "https://browser.example.com" }),
    /localhost/,
  );
});

test("setup choices write a cookie-free record and most_credits picks the richest account", async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "flow-mcp-setup-"));
  context.after(async () => rm(temporary, { recursive: true, force: true }));
  const store = new FlowStore(path.join(temporary, "data"));
  const recordDirectory = path.join(temporary, "project");

  await store.ensureAccount("one", "one@gmail.com");
  await store.ensureAccount("two", "two@gmail.com");
  await store.markAccountConnected("one");
  await store.markAccountConnected("two");
  await store.recordAccountInfo("one", { email: "One@Gmail.com", credits: 900, plan: "PRO" });
  await store.recordAccountInfo("two", { email: "two@gmail.com", credits: 50 });
  assert.equal((await store.listAccounts()).defaultAccountId, "two");
  assert.equal((await store.findAccountByEmail("ONE@gmail.com"))?.id, "one");

  await store.savePreferences({
    recordDirectory,
    accountSelection: "most_credits",
    imageDefaults: { model: "nano-banana-3", aspectRatio: "4:5", outputs: 2, thinkingLevel: "high" },
  });
  await store.savePreferences({ videoDefaults: { model: "omni-1-2-flash", aspectRatio: "9:16", outputs: 1 } });
  assert.equal((await store.listAccounts()).defaultAccountId, "one");
  const preferences = await store.getPreferences();
  assert.equal(preferences.imageDefaults?.thinkingLevel, "high");
  assert.equal(preferences.videoDefaults?.aspectRatio, "9:16");

  const { readFile } = await import("node:fs/promises");
  const text = await readFile(path.join(recordDirectory, "flow-connections.json"), "utf8");
  const record = JSON.parse(text) as { accountSelection: string; accounts: Array<{ email: string; credits: number }>; imageDefaults: { model: string } };
  assert.equal(record.accountSelection, "most_credits");
  assert.deepEqual(record.accounts.map((account) => [account.email, account.credits]), [["one@gmail.com", 900], ["two@gmail.com", 50]]);
  assert.equal(record.imageDefaults.model, "nano-banana-3");
  assert.doesNotMatch(text, /"cookies"|"SID"|"value"/);
});
