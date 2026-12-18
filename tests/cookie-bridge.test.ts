import assert from "node:assert/strict";
import test from "node:test";
import { CookieBridge } from "../src/cookie-bridge.js";

const ORIGIN = `chrome-extension://${"a".repeat(32)}`;

test("cookie bridge accepts validated Google cookies only from an extension origin", async (context) => {
  const bridge = new CookieBridge([0]);
  context.after(async () => bridge.close());
  const port = await bridge.start();
  const response = await fetch(`http://127.0.0.1:${port}/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({
      browser: { name: "Brave", version: "131" },
      account: { email: "Creator@Gmail.com", name: "Creator", index: 0 },
      extensionId: "b".repeat(32),
      cookies: [
        { name: "SID", value: "encrypted-session-value", domain: ".google.com", path: "/", secure: true, httpOnly: true },
        { name: "ignored", value: "nope", domain: ".example.com", path: "/" },
      ],
    }),
  });
  assert.equal(response.status, 200);
  const [session] = bridge.takeSessions();
  assert.equal(session?.cookies.length, 1);
  assert.equal(session?.cookies[0]?.domain, ".google.com");
  assert.equal(session?.browser?.name, "Brave");
  assert.equal(session?.account?.email, "creator@gmail.com");
  assert.equal(session?.extensionId, "b".repeat(32));
});

test("cookie bridge rejects normal web origins", async (context) => {
  const bridge = new CookieBridge([0]);
  context.after(async () => bridge.close());
  const port = await bridge.start();
  const response = await fetch(`http://127.0.0.1:${port}/status`, { headers: { Origin: "https://example.com" } });
  assert.equal(response.status, 403);
});

test("cookie bridge accepts origin-less Chromium extension requests", async (context) => {
  const bridge = new CookieBridge([0]);
  context.after(async () => bridge.close());
  const port = await bridge.start();
  const response = await fetch(`http://127.0.0.1:${port}/status`);
  assert.equal(response.status, 200);
});

test("cookie bridge keeps one session per browser account so several can connect at once", async (context) => {
  const bridge = new CookieBridge([0]);
  context.after(async () => bridge.close());
  const port = await bridge.start();
  const connection = bridge.armForSession(60);
  assert.equal(connection.waitingForBrowser, true);
  assert.throws(() => bridge.assertSessionReady(connection.connectionId), /has not sent/);
  const send = (browser: string, email: string, value: string) => fetch(`http://127.0.0.1:${port}/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ browser: { name: browser }, account: { email }, cookies: [{ name: "SID", value, domain: ".google.com", path: "/", secure: true }] }),
  });
  assert.equal((await send("Brave", "one@gmail.com", "first")).status, 200);
  assert.equal((await send("Brave", "one@gmail.com", "replaced")).status, 200);
  assert.equal((await send("Microsoft Edge", "two@gmail.com", "edge")).status, 200);
  assert.equal(bridge.status().queuedSessions.length, 2);
  assert.equal(bridge.status().waitingForBrowser, true);
  assert.doesNotThrow(() => bridge.assertSessionReady(connection.connectionId));
  const two = bridge.takeSessions("TWO@gmail.com");
  assert.equal(two.length, 1);
  assert.equal(two[0]?.browser?.name, "Microsoft Edge");
  const rest = bridge.takeSessions();
  assert.equal(rest.length, 1);
  assert.equal(rest[0]?.cookies[0]?.value, "replaced");
  assert.equal(bridge.status().queuedSession, false);
  assert.throws(() => bridge.assertSessionReady(connection.connectionId), /token/);
});

test("cookie bridge status lists the server's accounts and refreshes one on request", async (context) => {
  const bridge = new CookieBridge([0]);
  context.after(async () => bridge.close());
  bridge.setHooks({
    accounts: async () => [{ id: "one", email: "one@gmail.com", credits: 50, connectionStatus: "connected" }],
    refresh: async (email) => ({ id: "one", email, credits: 45, connectionStatus: "connected" }),
  });
  const port = await bridge.start();
  const status = await (await fetch(`http://127.0.0.1:${port}/status`, { headers: { Origin: ORIGIN } })).json() as { accounts: Array<{ credits: number }>; lastExtensionContactAt?: string };
  assert.equal(status.accounts[0]?.credits, 50);
  assert.ok(bridge.status().lastExtensionContactAt);
  const refreshed = await fetch(`http://127.0.0.1:${port}/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ email: "one@gmail.com" }),
  });
  assert.equal(((await refreshed.json()) as { credits: number }).credits, 45);
});

test("automatic sync reaches the hook only with an email and never queues a new connection", async (context) => {
  const bridge = new CookieBridge([0]);
  context.after(async () => bridge.close());
  const seen: string[] = [];
  bridge.setHooks({ sync: async (session) => { seen.push(session.account?.email ?? ""); return { status: "connected" }; } });
  const port = await bridge.start();
  const cookies = [{ name: "SID", value: "v", domain: ".google.com", path: "/" }];
  const post = (body: unknown) => fetch(`http://127.0.0.1:${port}/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify(body),
  });
  assert.equal((await post({ cookies })).status, 400);
  const response = await post({ cookies, account: { email: "Me@Gmail.com", index: 0 } });
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as { status: string }).status, "connected");
  assert.deepEqual(seen, ["me@gmail.com"]);
  assert.equal(bridge.takeSessions().length, 0);
});
