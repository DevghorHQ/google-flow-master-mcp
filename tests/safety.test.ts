import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FlowError } from "../src/errors.js";
import { SafetyGate, frameTimesSafe } from "./safety-helpers.js";
import type { GenerationRequest } from "../src/types.js";

const request = (patch: Partial<GenerationRequest> = {}): GenerationRequest => ({
  accountId: "personal",
  mediaType: "video",
  prompt: "Phone footage of a messy desk, handheld",
  outputs: 1,
  referenceFiles: [],
  upscale: "none",
  outputDirectory: path.resolve("/tmp/out"),
  download: true,
  timeoutSeconds: 600,
  model: "veo-3-1-fast",
  aspectRatio: "9:16",
  ...patch,
});

async function gateIn(context: test.TestContext, policy?: unknown): Promise<SafetyGate> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "flow-master-safety-"));
  context.after(async () => rm(dir, { recursive: true, force: true }));
  const gate = new SafetyGate(dir);
  await gate.initialize();
  if (policy) await writeFile(gate.policyFile, JSON.stringify(policy), "utf8");
  return gate;
}

const code = (expected: string) => (error: unknown) => error instanceof FlowError && error.code === expected;

test("prepare spends nothing; confirm records exactly once", async (t) => {
  const gate = await gateIn(t);
  const { preparation } = await gate.prepareGeneration(request());
  assert.equal((await gate.usage("personal")).used.videos, 0);
  const first = await gate.claim(preparation.id, false);
  assert.equal(first.alreadyConfirmed, false);
  const second = await gate.claim(preparation.id, false);
  assert.equal(second.alreadyConfirmed, true);
  assert.equal((await gate.usage("personal")).used.videos, 1);
});

test("daily video limit blocks at prepare and at confirm", async (t) => {
  const gate = await gateIn(t, { defaultLimits: { videosPerDay: 2 } });
  const a = await gate.prepareGeneration(request({ prompt: "shot a", outputs: 2 }));
  const b = await gate.prepareGeneration(request({ prompt: "shot b" }));
  await gate.claim(a.preparation.id, false);
  await assert.rejects(gate.claim(b.preparation.id, false), code("budget_exceeded"));
  await assert.rejects(gate.prepareGeneration(request({ prompt: "shot c" })), code("budget_exceeded"));
});

test("limits are per account", async (t) => {
  const gate = await gateIn(t, { defaultLimits: { videosPerDay: 1 }, accounts: { studio: { videosPerDay: 3 } } });
  const a = await gate.prepareGeneration(request());
  await gate.claim(a.preparation.id, false);
  await assert.rejects(gate.prepareGeneration(request({ prompt: "other" })), code("budget_exceeded"));
  const s = await gate.prepareGeneration(request({ accountId: "studio", prompt: "other" }));
  assert.ok(s.preparation.id);
  assert.equal((await gate.usage("studio")).limits.videosPerDay, 3);
});

test("too many outputs per request is refused", async (t) => {
  const gate = await gateIn(t);
  await assert.rejects(gate.prepareGeneration(request({ outputs: 4 })), code("budget_exceeded"));
});

test("identical request within the window is a duplicate unless allowed", async (t) => {
  const gate = await gateIn(t);
  const a = await gate.prepareGeneration(request());
  await gate.claim(a.preparation.id, false);
  const b = await gate.prepareGeneration(request({ prompt: "  Phone footage of a MESSY desk,   handheld " }));
  await assert.rejects(gate.claim(b.preparation.id, false), code("duplicate_request"));
  const ok = await gate.claim(b.preparation.id, true);
  assert.equal(ok.alreadyConfirmed, false);
});

test("expired or unknown preparations are refused", async (t) => {
  const gate = await gateIn(t, { preparationTtlMinutes: 1 });
  const a = await gate.prepareGeneration(request());
  const file = path.join(gate.preparationsDir, `${a.preparation.id}.json`);
  const stored = JSON.parse(await readFile(file, "utf8"));
  stored.expiresAt = new Date(Date.now() - 1000).toISOString();
  await writeFile(file, JSON.stringify(stored), "utf8");
  await assert.rejects(gate.claim(a.preparation.id, false), code("preparation_invalid"));
  await assert.rejects(gate.claim("00000000-0000-0000-0000-000000000000", false), code("preparation_invalid"));
  await assert.rejects(gate.claim("../../etc/passwd", false), code("preparation_invalid"));
});

test("credit cap uses the user's own estimates", async (t) => {
  const gate = await gateIn(t, { defaultLimits: { creditsPerDay: 50 }, estimatedCredits: { "veo-3-1-fast": 20 } });
  const a = await gate.prepareGeneration(request({ prompt: "a", outputs: 2 }));
  assert.equal(a.preparation.estimatedCredits, 40);
  await gate.claim(a.preparation.id, false);
  await assert.rejects(gate.prepareGeneration(request({ prompt: "b" })), code("budget_exceeded"));
});

test("concurrent confirms of one preparation record a single spend", async (t) => {
  const gate = await gateIn(t);
  const a = await gate.prepareGeneration(request());
  const results = await Promise.all([gate.claim(a.preparation.id, false), gate.claim(a.preparation.id, false), gate.claim(a.preparation.id, false)]);
  assert.equal(results.filter((r) => !r.alreadyConfirmed).length, 1);
  assert.equal((await gate.usage("personal")).used.videos, 1);
});

test("garbage policy values are clamped to safe ranges", async (t) => {
  const gate = await gateIn(t, { maxOutputsPerRequest: 99, defaultLimits: { videosPerDay: -5 } });
  const policy = await gate.policy();
  assert.equal(policy.maxOutputsPerRequest, 4);
  assert.equal(policy.defaultLimits.videosPerDay, 0);
});

test("an explicit null lifts a daily limit; a missing or invalid value does not", async (t) => {
  const gate = await gateIn(t, {
    defaultLimits: { videosPerDay: null, imagesPerDay: "many" },
    accounts: { studio: { videosPerDay: 1 }, other: { imagesPerDay: null } },
  });
  const { defaultLimits, accounts } = await gate.policy();
  assert.equal(defaultLimits.videosPerDay, null);
  assert.equal(defaultLimits.imagesPerDay, 30);
  assert.equal(defaultLimits.upscalesPerDay, 10);
  assert.equal(accounts.other?.videosPerDay, null);
  assert.equal(accounts.other?.imagesPerDay, null);
  for (let shot = 0; shot < 12; shot += 1) {
    const { preparation } = await gate.prepareGeneration(request({ prompt: `shot ${shot}` }));
    await gate.claim(preparation.id, false);
  }
  const usage = await gate.usage("personal");
  assert.equal(usage.used.videos, 12);
  assert.equal(usage.remaining.videos, null);
  const one = await gate.prepareGeneration(request({ accountId: "studio" }));
  await gate.claim(one.preparation.id, false);
  await assert.rejects(gate.prepareGeneration(request({ accountId: "studio", prompt: "two" })), code("budget_exceeded"));
});

test("contact-sheet frame times are evenly spread", () => {
  assert.deepEqual(frameTimesSafe(9, 2), [3, 6]);
  assert.deepEqual(frameTimesSafe(0, 8), []);
});
