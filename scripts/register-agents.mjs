#!/usr/bin/env node
// Registers this Flow Master build in every AI agent app on this computer,
// all sharing ONE data folder, so every agent sees the same connected emails.
//
//   node scripts/register-agents.mjs [--data-dir DIR] [--browser EXE] [--name flow-master]
//                                    [--only claude,vscode,codex,opencode,gemini] [--home DIR] [--dry-run]
//
// Agents: Claude Code (and the Claude desktop app's Code tab), VS Code agent mode,
// Codex, OpenCode, Antigravity / Gemini CLI. Every other MCP entry is kept, and each
// file that is changed is first copied to <file>.bak. It only writes the files of
// agents that are installed (their config folder exists), unless --only names them.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function parseArgs(argv) {
  const options = { name: "flow-master", dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) throw new Error(`${arg} needs a value`);
      i += 1;
      return next;
    };
    if (arg === "--data-dir") options.dataDir = value();
    else if (arg === "--browser") options.browser = value();
    else if (arg === "--name") options.name = value();
    else if (arg === "--only") options.only = value().split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    else if (arg === "--home") options.home = value();
    else if (arg === "--dry-run") options.dryRun = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return options;
}

export function defaultDataDir(environment = process.env, home = os.homedir()) {
  if (process.platform === "win32") return path.join(environment.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "devghor-flow-master");
  return path.join(home, ".devghor-flow-master");
}

function readJson(file) {
  if (!existsSync(file)) return {};
  const raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim();
  if (!raw) return {};
  const data = JSON.parse(raw);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(`${file}: the root is not a JSON object`);
  return data;
}

function tomlString(value) {
  return JSON.stringify(value);
}

/** Replaces (or appends) the [mcp_servers.<name>] table and its sub-tables, keeping the rest. */
export function upsertCodexToml(toml, name, entry, env) {
  const header = `[mcp_servers.${name}]`;
  const lines = toml.split(/\r?\n/);
  const kept = [];
  let skipping = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      skipping = trimmed === header || trimmed.startsWith(`[mcp_servers.${name}.`);
      if (skipping) continue;
    }
    if (!skipping) kept.push(line);
  }
  while (kept.length && kept[kept.length - 1].trim() === "") kept.pop();
  const block = [
    header,
    `command = ${tomlString(entry.command)}`,
    `args = [${entry.args.map(tomlString).join(", ")}]`,
    "startup_timeout_sec = 30",
    "tool_timeout_sec = 1200",
    "",
    `[mcp_servers.${name}.env]`,
    ...Object.entries(env).map(([key, value]) => `${key} = ${tomlString(value)}`),
  ];
  return `${kept.length ? `${kept.join("\n")}\n\n` : ""}${block.join("\n")}\n`;
}

export function agentTargets(home, environment = process.env) {
  const appData = environment.APPDATA ?? (process.platform === "darwin"
    ? path.join(home, "Library", "Application Support")
    : path.join(home, ".config"));
  const xdg = environment.XDG_CONFIG_HOME ?? path.join(home, ".config");
  return [
    { id: "claude", label: "Claude Code", file: path.join(home, ".claude.json"), installed: [path.join(home, ".claude"), path.join(home, ".claude.json")], kind: "json", key: "mcpServers", shape: "claude" },
    { id: "vscode", label: "VS Code", file: path.join(appData, "Code", "User", "mcp.json"), installed: [path.join(appData, "Code", "User")], kind: "json", key: "servers", shape: "claude" },
    { id: "codex", label: "Codex", file: path.join(home, ".codex", "config.toml"), installed: [path.join(home, ".codex")], kind: "toml" },
    { id: "opencode", label: "OpenCode", file: path.join(xdg, "opencode", "opencode.json"), installed: [path.join(xdg, "opencode")], kind: "json", key: "mcp", shape: "opencode" },
    { id: "gemini", label: "Antigravity", file: path.join(home, ".gemini", "config", "mcp_config.json"), installed: [path.join(home, ".gemini")], kind: "json", key: "mcpServers", shape: "plain" },
    { id: "gemini", label: "Gemini CLI", file: path.join(home, ".gemini", "settings.json"), installed: [path.join(home, ".gemini")], kind: "json", key: "mcpServers", shape: "plain" },
  ];
}

function entryFor(shape, command, args, env) {
  if (shape === "opencode") return { type: "local", command: [command, ...args], environment: env, enabled: true };
  if (shape === "claude") return { type: "stdio", command, args, env };
  return { command, args, env };
}

export function registerAgents(options = {}) {
  const home = options.home ? path.resolve(options.home) : os.homedir();
  const environment = options.home ? { ...process.env, APPDATA: undefined, XDG_CONFIG_HOME: undefined, LOCALAPPDATA: undefined } : process.env;
  const entry = path.join(options.repoRoot ?? repoRoot, "dist", "index.js");
  if (!existsSync(entry)) throw new Error(`${entry} is missing. Run npm run build first.`);
  const dataDir = path.resolve(options.dataDir ?? defaultDataDir(environment, home));
  const env = { FLOW_MCP_DATA_DIR: dataDir };
  if (options.browser) {
    if (!existsSync(options.browser)) throw new Error(`Browser not found: ${options.browser}`);
    env.FLOW_MCP_BROWSER_EXECUTABLE = path.resolve(options.browser);
  }
  const name = options.name ?? "flow-master";
  const only = options.only ? new Set(options.only) : undefined;
  if (!options.dryRun) mkdirSync(dataDir, { recursive: true });
  const results = [];
  for (const target of agentTargets(home, environment)) {
    if (only ? !only.has(target.id) : !target.installed.some((p) => existsSync(p))) {
      results.push({ agent: target.label, file: target.file, status: "skipped (not installed)" });
      continue;
    }
    let next;
    if (target.kind === "toml") {
      const current = existsSync(target.file) ? readFileSync(target.file, "utf8") : "";
      next = upsertCodexToml(current, name, { command: "node", args: [entry] }, env);
    } else {
      const data = readJson(target.file);
      const servers = data[target.key] && typeof data[target.key] === "object" && !Array.isArray(data[target.key]) ? data[target.key] : {};
      servers[name] = entryFor(target.shape, "node", [entry], env);
      data[target.key] = servers;
      next = `${JSON.stringify(data, null, 2)}\n`;
    }
    if (!options.dryRun) {
      mkdirSync(path.dirname(target.file), { recursive: true });
      if (existsSync(target.file)) copyFileSync(target.file, `${target.file}.bak`);
      writeFileSync(target.file, next, "utf8");
    }
    results.push({ agent: target.label, file: target.file, status: options.dryRun ? "would register" : "registered" });
  }
  return { name, entry, dataDir, results };
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  try {
    const summary = registerAgents(parseArgs(process.argv.slice(2)));
    console.log(`Flow Master entry: ${summary.entry}`);
    console.log(`Shared data folder (all agents): ${summary.dataDir}`);
    for (const r of summary.results) console.log(`  ${r.status.padEnd(24)} ${r.agent.padEnd(12)} ${r.file}`);
    console.log("Restart each agent app (or refresh its MCP list) to load it.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
