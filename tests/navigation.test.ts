import assert from "node:assert/strict";
import test from "node:test";
import { canonicalFlowProjectUrl, flowProjectUrlFrom, isFlowProjectUrl, isFlowUrl } from "../src/navigation.js";
import { FLOW_URL } from "../src/types.js";

test("asset editor URLs return to their language-preserving project workspace", () => {
  assert.equal(
    canonicalFlowProjectUrl("https://labs.google/fx/es/tools/flow/project/project-1/edit/asset-2?view=full#clip"),
    "https://labs.google/fx/es/tools/flow/project/project-1",
  );
  assert.equal(
    canonicalFlowProjectUrl("https://labs.google/fx/tools/flow/project/project-1"),
    "https://labs.google/fx/tools/flow/project/project-1",
  );
});

test("flow.google.com asset editor URLs return to their project workspace", () => {
  assert.equal(
    canonicalFlowProjectUrl("https://flow.google.com/project/0a3e10cf-4925/edit/asset-2?view=full#clip"),
    "https://flow.google.com/project/0a3e10cf-4925",
  );
  assert.equal(
    canonicalFlowProjectUrl("https://flow.google.com/project/0a3e10cf-4925"),
    "https://flow.google.com/project/0a3e10cf-4925",
  );
});

test("Flow starts at its current address, flow.google.com", () => {
  assert.equal(new URL(FLOW_URL).hostname, "flow.google.com");
});

test("both the current and the old Flow sites are recognised, nothing else", () => {
  assert.equal(isFlowUrl("https://flow.google.com/"), true);
  assert.equal(isFlowUrl("https://flow.google.com/project/abc"), true);
  assert.equal(isFlowUrl("https://labs.google/fx/tools/flow"), true);
  assert.equal(isFlowUrl("https://accounts.google.com/AccountChooser"), false);
  assert.equal(isFlowUrl("https://flow.google.com.evil.example/"), false);
  assert.equal(isFlowUrl("http://flow.google.com/"), false);
  assert.equal(isFlowUrl("not a url"), false);
});

test("project workspaces are detected on both Flow sites", () => {
  assert.equal(isFlowProjectUrl("https://flow.google.com/project/0a3e10cf-4925-41b6"), true);
  assert.equal(isFlowProjectUrl("https://labs.google/fx/es/tools/flow/project/project-1"), true);
  assert.equal(isFlowProjectUrl("https://flow.google.com/"), false);
  assert.equal(isFlowProjectUrl("https://labs.google/fx/tools/flow"), false);
  assert.equal(isFlowProjectUrl("https://example.com/project/abc"), false);
});

test("a project link or ID names one project; a title does not", () => {
  const url = "https://flow.google.com/project/0a1b2c3d-1111-4222-8333-abcdefabcdef";
  assert.equal(flowProjectUrlFrom(` ${url} `), url);
  assert.equal(flowProjectUrlFrom(`${url}/edit/asset-2?view=full`), url);
  assert.equal(flowProjectUrlFrom("0A1B2C3D-1111-4222-8333-ABCDEFABCDEF"), url);
  assert.equal(flowProjectUrlFrom("Dec 14 - 14:56"), undefined);
  assert.equal(flowProjectUrlFrom("https://example.com/project/0a1b2c3d-1111-4222-8333-abcdefabcdef"), undefined);
});
