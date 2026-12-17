import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { originalSizeUrl, referenceUpload } from "../src/flow-adapter.js";

test("thumbnail addresses become original-size addresses", () => {
  assert.equal(originalSizeUrl("https://flow.google.com/asb/AEOJ_x-9=s512-rw"), "https://flow.google.com/asb/AEOJ_x-9=s0");
  assert.equal(originalSizeUrl("https://flow.google.com/asb/AEOJ=s0"), "https://flow.google.com/asb/AEOJ=s0");
  assert.equal(originalSizeUrl("https://flow.google.com/asb/AEOJ"), "https://flow.google.com/asb/AEOJ");
});

test("references are named after their content and unknown types are refused", async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "flow-ref-"));
  context.after(async () => rm(directory, { recursive: true, force: true }));
  const [a, b, c, d] = ["a.JPG", "b.jpg", "c.jpg", "d.pdf"].map((name) => path.join(directory, name)) as [string, string, string, string];
  await writeFile(a, "same");
  await writeFile(b, "same");
  await writeFile(c, "other");
  await writeFile(d, "same");
  const first = await referenceUpload(a);
  assert.match(first.name, /^ref-[0-9a-f]{12}\.jpg$/);
  assert.equal(first.mimeType, "image/jpeg");
  assert.equal((await referenceUpload(b)).name, first.name);
  assert.notEqual((await referenceUpload(c)).name, first.name);
  await assert.rejects(referenceUpload(d), /Flow cannot use/);
});
