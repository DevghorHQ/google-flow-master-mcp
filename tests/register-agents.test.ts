import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseArgs, registerAgents, upsertCodexToml } from "../scripts/register-agents.mjs";

test("register-agents writes every installed agent with one shared data folder and keeps other servers", async (context) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "flow-mcp-agents-"));
  context.after(async () => rm(home, { recursive: true, force: true }));
  await writeFile(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { other: { command: "x" } }, projects: {} }), "utf8");
  await mkdir(path.join(home, ".codex"), { recursive: true });
  await writeFile(path.join(home, ".codex", "config.toml"), 'model = "gpt"\n\n[mcp_servers.flow-master]\ncommand = "old"\n\n[mcp_servers.flow-master.env]\nA = "1"\n\n[mcp_servers.other]\ncommand = "y"\n', "utf8");
  await mkdir(path.join(home, ".config", "opencode"), { recursive: true });
  const dataDir = path.join(home, "shared-data");

  const summary = registerAgents({ home, dataDir, repoRoot: path.resolve(".") });
  const status = Object.fromEntries(summary.results.map((r: { agent: string; status: string }) => [r.agent, r.status]));
  assert.equal(status["Claude Code"], "registered");
  assert.equal(status.Codex, "registered");
  assert.equal(status.OpenCode, "registered");
  assert.equal(status["VS Code"], "skipped (not installed)");
  assert.equal(status.Antigravity, "skipped (not installed)");
  assert.ok(existsSync(dataDir));

  const claude = JSON.parse(await readFile(path.join(home, ".claude.json"), "utf8"));
  assert.equal(claude.mcpServers.other.command, "x");
  assert.deepEqual(claude.projects, {});
  assert.equal(claude.mcpServers["flow-master"].env.FLOW_MCP_DATA_DIR, dataDir);
  assert.ok(existsSync(path.join(home, ".claude.json.bak")));

  const toml = await readFile(path.join(home, ".codex", "config.toml"), "utf8");
  assert.equal(toml.match(/\[mcp_servers\.flow-master\]/g)?.length, 1);
  assert.doesNotMatch(toml, /command = "old"|A = "1"/);
  assert.match(toml, /\[mcp_servers\.other\]\ncommand = "y"/);
  assert.match(toml, /model = "gpt"/);

  const opencode = JSON.parse(await readFile(path.join(home, ".config", "opencode", "opencode.json"), "utf8"));
  assert.equal(opencode.mcp["flow-master"].type, "local");
  assert.equal(opencode.mcp["flow-master"].environment.FLOW_MCP_DATA_DIR, dataDir);
});

test("register-agents --only and --dry-run write nothing", async (context) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "flow-mcp-agents-"));
  context.after(async () => rm(home, { recursive: true, force: true }));
  const options = parseArgs(["--only", "vscode,gemini", "--dry-run", "--data-dir", path.join(home, "d")]);
  const summary = registerAgents({ ...options, home, repoRoot: path.resolve(".") });
  assert.deepEqual(summary.results.filter((r: { status: string }) => r.status === "would register").length, 3);
  assert.equal(existsSync(path.join(home, ".gemini")), false);
  assert.equal(existsSync(path.join(home, "d")), false);
  assert.throws(() => parseArgs(["--data-dir"]), /needs a value/);
});

test("Codex TOML upsert appends to an empty file", () => {
  const out = upsertCodexToml("", "flow-master", { command: "node", args: ["C:\\a b\\index.js"] }, { FLOW_MCP_DATA_DIR: "D:\\x" });
  assert.match(out, /^\[mcp_servers\.flow-master\]\ncommand = "node"\nargs = \["C:\\\\a b\\\\index.js"\]/);
  assert.match(out, /FLOW_MCP_DATA_DIR = "D:\\\\x"/);
});
