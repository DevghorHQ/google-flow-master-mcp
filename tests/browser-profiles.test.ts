import assert from "node:assert/strict";
import test from "node:test";
import { knownBrowser, parseLocalStateProfiles, preferencesListExtension } from "../src/browser-profiles.js";
import { parseCredits } from "../src/capabilities.js";

test("browser names reported by the extension map to the right browser", () => {
  assert.equal(knownBrowser("Brave")?.name, "Brave");
  assert.equal(knownBrowser("Microsoft Edge")?.name, "Microsoft Edge");
  assert.equal(knownBrowser("Google Chrome")?.name, "Google Chrome");
  assert.equal(knownBrowser("Chromium")?.name, "Chromium");
  assert.equal(knownBrowser("Opera")?.name, "Opera");
  assert.equal(knownBrowser("Vivaldi")?.name, "Vivaldi");
  assert.equal(knownBrowser("Netscape"), undefined);
});

test("profiles are read from a Chromium Local State file", () => {
  const profiles = parseLocalStateProfiles(JSON.stringify({
    profile: { info_cache: { Default: { name: "Personal", user_name: "Me@Gmail.com" }, "Profile 2": { name: "Work" } } },
  }));
  assert.deepEqual(profiles, [
    { directory: "Default", name: "Personal", email: "me@gmail.com" },
    { directory: "Profile 2", name: "Work" },
  ]);
  assert.deepEqual(parseLocalStateProfiles("not json"), []);
});

test("a profile with the bridge installed is recognised by its extension ID", () => {
  const id = "c".repeat(32);
  assert.equal(preferencesListExtension(JSON.stringify({ extensions: { settings: { [id]: { path: "x" } } } }), id), true);
  assert.equal(preferencesListExtension(JSON.stringify({ extensions: { settings: {} } }), id), false);
  assert.equal(preferencesListExtension("{", id), false);
});

test("Flow credit lines are read as numbers", () => {
  assert.equal(parseCredits("803 Google Flow credits"), 803);
  assert.equal(parseCredits("1,250 credits"), 1250);
  assert.equal(parseCredits("No credits"), undefined);
  assert.equal(parseCredits(undefined), undefined);
});
