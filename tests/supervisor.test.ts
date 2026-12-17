import assert from "node:assert/strict";
import { cp, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// A stand-in server: "pid" answers, "hang" never does, "crash" exits.
const fakeServer = (version: string): string => `
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
const server = new McpServer({ name: "fake", version: "1" });
const text = (value) => ({ content: [{ type: "text", text: value }] });
server.registerTool("pid", {}, async () => text("${version}:" + process.pid));
server.registerTool("slow", {}, async () => { await new Promise((r) => setTimeout(r, 1500)); return text("${version}:" + process.pid); });
server.registerTool("crash", {}, async () => process.exit(3));
process.stdin.once("end", () => process.exit(0));
await server.connect(new StdioServerTransport());
`;

async function setup(context: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "flow-supervisor-"));
  const dist = path.join(root, "dist");
  await cp(path.resolve("dist"), dist, { recursive: true });
  await cp(path.resolve("package.json"), path.join(root, "package.json"));
  await symlink(path.resolve("node_modules"), path.join(root, "node_modules"), "junction");
  let age = 60;
  const build = async (version: string): Promise<void> => {
    const file = path.join(dist, "server.js");
    await writeFile(file, fakeServer(version));
    const when = new Date(Date.now() - (age -= 5) * 1000);
    await utimes(file, when, when);
  };
  for (const name of ["paths.js"]) await utimes(path.join(dist, name), new Date(0), new Date(0));
  await build("v1");
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
  env.FLOW_MCP_DATA_DIR = path.join(root, "data");
  const client = new Client({ name: "supervisor-test", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(dist, "index.js")], env, stderr: "ignore" }));
  context.after(async () => {
    await client.close();
    await rm(path.join(root, "node_modules"), { force: true, recursive: false }).catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const call = async (name: string): Promise<string> => {
    const result = await client.callTool({ name, arguments: {} });
    return (result.content as Array<{ text: string }>)[0]?.text ?? "";
  };
  return { build, call };
}

test("a new build is used without reconnecting, and not before it exists", async (context) => {
  const { build, call } = await setup(context);
  await new Promise((resolve) => setTimeout(resolve, 1_700));
  const first = await call("pid");
  assert.match(first, /^v1:/);
  assert.equal(await call("pid"), first, "an unchanged build keeps the same server");
  await build("v2");
  assert.match(await call("pid"), /^v2:/);
});

test("a running request is never cut off by a new build", async (context) => {
  const { build, call } = await setup(context);
  await new Promise((resolve) => setTimeout(resolve, 1_700));
  await call("pid");
  const slow = call("slow");
  await new Promise((resolve) => setTimeout(resolve, 200));
  await build("v2");
  assert.match(await call("pid"), /^v1:/);
  assert.match(await slow, /^v1:/);
  assert.match(await call("pid"), /^v2:/);
});

test("a crash fails that request once, and the next request works", async (context) => {
  const { call } = await setup(context);
  await assert.rejects(call("crash"), /NOT sent again/);
  assert.match(await call("pid"), /^v1:/);
});
