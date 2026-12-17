#!/usr/bin/env node
// Keeps one MCP connection open for the whole chat and runs the real server
// (server.js) behind it. The server is replaced when a new build appears or
// when it crashes, so the client never has to reconnect. The Flow browser and
// its login live in their own process and survive a replacement.
//
// Keep this file small and free of project logic: a change here is the one
// thing that still needs a reconnect.
import { spawn, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { platformDataDir } from "./store.js";

type Id = string | number;
interface Message { id?: Id; method?: string; params?: { name?: string }; result?: unknown; error?: unknown }

const distDir = path.dirname(fileURLToPath(import.meta.url));
const serverFile = path.join(distDir, "server.js");
const BUILD_SETTLE_MS = 1_500;
const START_TIMEOUT_MS = 20_000;
const LOGIN_HOLD_MS = 10 * 60_000;

let worker: ChildProcess | undefined;
let workerBuild = "";
let initialize: Message | undefined;
let initialized: Message | undefined;
let loginStartedAt = 0;
let replayCount = 0;
let replay: { id: Id; done: (ok: boolean) => void } | undefined;
const inFlight = new Map<Id, string>();

const log = (text: string): void => console.error(`[flow-master] ${text}`);
const toClient = (message: object): void => void process.stdout.write(`${JSON.stringify(message)}\n`);
const toWorker = (message: object): void => void worker?.stdin?.write(`${JSON.stringify(message)}\n`);

/** Fingerprint of the build on disk, or undefined while it is being written. */
function currentBuild(): string | undefined {
  try {
    const files = readdirSync(distDir).filter((name) => name.endsWith(".js") && name !== "index.js").sort();
    if (!files.includes("server.js")) return undefined;
    const stats = files.map((name) => ({ name, stat: statSync(path.join(distDir, name)) }));
    if (stats.some(({ stat }) => Date.now() - stat.mtimeMs < BUILD_SETTLE_MS)) return undefined;
    return stats.map(({ name, stat }) => `${name}:${stat.size}:${stat.mtimeMs}`).join("|");
  } catch {
    return undefined;
  }
}

/** True while the server still drives the Flow page, even after it answered. */
function workerIsBusy(): boolean {
  if (inFlight.size || Date.now() - loginStartedAt < LOGIN_HOLD_MS) return true;
  try {
    const directory = path.join(platformDataDir(), "browser-sessions");
    return readdirSync(directory).some((name) => name.endsWith(".operation.lock")
      && Number.parseInt(readFileSync(path.join(directory, name), "utf8"), 10) === worker?.pid);
  } catch {
    return false;
  }
}

function readLines(stream: NodeJS.ReadableStream, onMessage: (message: Message) => void): void {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      try {
        onMessage(JSON.parse(line) as Message);
      } catch {
        log("ignored a line that is not JSON");
      }
    }
  });
}

function stopWorker(): void {
  const old = worker;
  worker = undefined;
  old?.kill();
}

async function startWorker(): Promise<void> {
  workerBuild = currentBuild() ?? "";
  const child = spawn(process.execPath, [...process.execArgv, serverFile], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  worker = child;
  child.stdin.on("error", () => undefined);
  readLines(child.stdout, (message) => {
    if (worker !== child) return;
    if (replay && message.id === replay.id && !message.method) {
      replay.done(!message.error);
      return;
    }
    if (message.id !== undefined && !message.method) inFlight.delete(message.id);
    toClient(message);
  });
  const gone = (reason: string): void => {
    if (worker !== child) return;
    worker = undefined;
    log(`server stopped (${reason}); it starts again with the next request`);
    replay?.done(false);
    // Never resend these: one of them may already have spent credits.
    for (const [id, name] of inFlight) {
      toClient({ jsonrpc: "2.0", id, error: { code: -32000, message: `Flow Master stopped while running ${name} and has been restarted. It was NOT sent again. Check flow_list_jobs before repeating anything that spends credits.` } });
    }
    inFlight.clear();
  };
  child.once("error", (error) => gone(error.message));
  child.once("exit", (code) => gone(`exit code ${code}`));

  if (!initialize) return;
  const id = `flow-master-replay-${replayCount += 1}`;
  const ok = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), START_TIMEOUT_MS);
    replay = { id, done: (value) => { clearTimeout(timer); resolve(value); } };
    toWorker({ ...initialize, id });
  });
  replay = undefined;
  if (!ok) {
    stopWorker();
    throw new Error("Flow Master's server did not start. Check the latest build, then try again.");
  }
  if (initialized) toWorker(initialized);
  toClient({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
}

async function forward(message: Message): Promise<void> {
  const isRequest = message.id !== undefined && Boolean(message.method);
  if (worker && isRequest) {
    const build = currentBuild();
    if (build && build !== workerBuild && !workerIsBusy()) {
      log("new build found; replacing the server");
      stopWorker();
    }
  }
  if (!worker) await startWorker();
  if (message.method === "initialize") initialize = message;
  if (message.method === "notifications/initialized") initialized = message;
  const tool = message.method === "tools/call" ? message.params?.name ?? "a tool" : message.method ?? "";
  if (tool === "flow_begin_account_connection") loginStartedAt = Date.now();
  if (tool === "flow_complete_account_connection") loginStartedAt = 0;
  if (isRequest) inFlight.set(message.id as Id, tool);
  toWorker(message);
}

let queue: Promise<void> = Promise.resolve();
readLines(process.stdin, (message) => {
  queue = queue.then(() => forward(message)).catch((error: unknown) => {
    const text = error instanceof Error ? error.message : String(error);
    log(text);
    if (message.id !== undefined && message.method) toClient({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: text } });
  });
});

const shutdown = (): void => {
  stopWorker();
  process.exit(0);
};
// Let requests that already arrived reach the server before leaving.
process.stdin.once("end", () => void queue.finally(shutdown));
process.stdout.on("error", shutdown);
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
