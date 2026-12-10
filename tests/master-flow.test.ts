import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const text = (result: unknown): string => ((result as { content: Array<{ text: string }> }).content[0]?.text ?? "");

test("prepare -> confirm -> refund path works end to end over MCP", async (context) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "flow-master-e2e-"));
  context.after(async () => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "accounts.json"), JSON.stringify({
    version: 1, defaultAccountId: "personal",
    accounts: [{ id: "personal", label: "personal", createdAt: new Date().toISOString(), connectionStatus: "connected", browserMode: "managed",
      browserExecutablePath: path.join(dir, "no-such-browser") }],
  }));
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
  env.FLOW_MCP_DATA_DIR = dir;
  const client = new Client({ name: "t", version: "1" });
  context.after(async () => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.resolve("dist/index.js")], env, stderr: "pipe" }));

  const out = path.join(dir, "out");
  const prep = await client.callTool({ name: "flow_prepare_video", arguments: { prompt: "Handheld phone footage of a messy desk", aspectRatio: "9:16", outputDirectory: out } });
  assert.equal(prep.isError, undefined, text(prep));
  const prepared = JSON.parse(text(prep)) as { preparationId: string; summary: { leftTodayAfterThis: { videos: number } } };
  assert.equal(prepared.summary.leftTodayAfterThis.videos, 9);

  const before = JSON.parse(text(await client.callTool({ name: "flow_usage", arguments: {} }))) as { accounts: Array<{ used: { videos: number } }> };
  assert.equal(before.accounts[0]?.used.videos, 0);

  const noConsent = await client.callTool({ name: "flow_confirm", arguments: { preparationId: prepared.preparationId } });
  assert.equal(noConsent.isError, true);

  const run = await client.callTool({ name: "flow_confirm", arguments: { preparationId: prepared.preparationId, confirmCreditSpend: true } });
  assert.equal(run.isError, true);
  assert.match(text(run), /was not counted/);
  const after = JSON.parse(text(await client.callTool({ name: "flow_usage", arguments: { accountId: "personal" } }))) as { accounts: Array<{ used: { videos: number } }> };
  assert.equal(after.accounts[0]?.used.videos, 0);

  const policy = JSON.parse(text(await client.callTool({ name: "flow_get_policy", arguments: {} }))) as { policyFile: string };
  assert.ok(policy.policyFile.endsWith("policy.json"));
  const jobs = await client.callTool({ name: "flow_list_jobs", arguments: {} });
  assert.equal(jobs.isError, undefined);

  if (spawnSync("ffmpeg", ["-version"]).status !== 0) {
    context.diagnostic("ffmpeg not installed; skipping contact-sheet check");
    return;
  }
  await mkdir(out, { recursive: true });
  const clip = path.join(out, "clip.mp4");
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=270x480:rate=30:duration=4", "-pix_fmt", "yuv420p", clip]);
  const review = await client.callTool({ name: "flow_review_video", arguments: { file: clip } });
  assert.equal(review.isError, undefined, text(review));
  const facts = JSON.parse(text(review)) as { aspect: string; frames: number };
  assert.equal(facts.aspect, "9:16");
  assert.equal(facts.frames, 8);
  assert.equal((review.content as Array<{ type: string }>)[1]?.type, "image");
});
