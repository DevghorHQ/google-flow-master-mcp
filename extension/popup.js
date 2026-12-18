const PORTS = Array.from({ length: 10 }, (_, index) => 37421 + index);
const FLOW_URL = "https://flow.google.com/";
const $ = (selector) => document.querySelector(selector);
const ui = {
  version: $("#version"),
  mcp: $("#mcp-state"),
  browser: $("#browser-name"),
  flow: $("#flow-state"),
  creditsRow: $("#credits-row"),
  credits: $("#credits"),
  account: $("#account"),
  connect: $("#connect"),
  message: $("#message"),
  check: $("#check"),
  openFlow: $("#open-flow"),
  reload: $("#reload"),
  accounts: $("#accounts"),
  accountList: $("#account-list"),
  sync: $("#sync"),
};

async function showLastSync() {
  const { lastSync } = await chrome.storage.local.get("lastSync").catch(() => ({}));
  if (!lastSync?.at) return;
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(lastSync.at)) / 60000));
  ui.sync.textContent = `On · ${minutes < 1 ? "just now" : `${minutes} min ago`}`;
}

/** Asks the background worker to send this browser's fresh session now. */
async function syncNow() {
  return chrome.runtime.sendMessage({ type: "sync-now" }).catch(() => null);
}

let bridge = null;
let googleAccounts = [];
let browserInfo = null;
let busy = false;

function setState(element, text, tone = "") {
  element.textContent = text;
  element.className = `state ${tone}`.trim();
}

function say(text, tone = "") {
  ui.message.textContent = text;
  ui.message.className = `message ${tone}`.trim();
}

async function request(url, options = {}, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

async function detectBrowser() {
  const ua = navigator.userAgent;
  const brands = navigator.userAgentData?.brands?.map((brand) => brand.brand) ?? [];
  const version = (ua.match(/Chrome\/(\d+)/) || [])[1] || "";
  let name = "Chromium";
  if (navigator.brave && await navigator.brave.isBrave().catch(() => false)) name = "Brave";
  else if (/Edg\//.test(ua) || brands.includes("Microsoft Edge")) name = "Microsoft Edge";
  else if (/OPR\//.test(ua) || brands.includes("Opera")) name = "Opera";
  else if (/Vivaldi/.test(ua)) name = "Vivaldi";
  else if (/YaBrowser/.test(ua)) name = "Yandex";
  else if (brands.includes("Google Chrome")) name = "Google Chrome";
  return { name, version, userAgent: ua.slice(0, 300) };
}

// Google's own list of the accounts signed into this browser profile.
async function readGoogleAccounts() {
  try {
    const response = await request(
      "https://accounts.google.com/ListAccounts?gpsia=1&source=ChromiumBrowser&json=standard",
      { method: "POST", credentials: "include" },
      5000,
    );
    if (!response.ok) return [];
    const data = JSON.parse(await response.text());
    return (Array.isArray(data?.[1]) ? data[1] : [])
      .map((entry, index) => ({ name: String(entry?.[2] || ""), email: String(entry?.[3] || "").toLowerCase(), index }))
      .filter((account) => account.email.includes("@"));
  } catch {
    return [];
  }
}

async function findBridge() {
  const results = await Promise.all(PORTS.map(async (port) => {
    try {
      const response = await request(`http://127.0.0.1:${port}/status`);
      if (!response.ok) return null;
      return { port, status: await response.json() };
    } catch {
      return null;
    }
  }));
  const found = results.filter(Boolean);
  const waiting = found
    .filter((entry) => entry.status.waitingForBrowser)
    .sort((a, b) => Date.parse(b.status.connectionRequestedAt || 0) - Date.parse(a.status.connectionRequestedAt || 0));
  return waiting[0] || found[0] || null;
}

async function googleCookies() {
  const groups = await Promise.all([
    chrome.cookies.getAll({ domain: "google.com" }),
    chrome.cookies.getAll({ domain: "labs.google" }),
  ]);
  const unique = new Map();
  for (const cookie of groups.flat()) unique.set(`${cookie.storeId}|${cookie.domain}|${cookie.path}|${cookie.name}`, cookie);
  return [...unique.values()];
}

function selectedAccount() {
  return googleAccounts.find((account) => account.email === ui.account.value) || null;
}

function renderAccountsList(accounts) {
  ui.accountList.textContent = "";
  for (const account of accounts) {
    const item = document.createElement("li");
    const left = document.createElement("div");
    left.textContent = account.email || account.id;
    const small = document.createElement("small");
    small.textContent = [account.browserName, account.browserProfile, account.plan].filter(Boolean).join(" · ") || account.connectionStatus;
    left.append(small);
    const right = document.createElement("b");
    right.textContent = typeof account.credits === "number" ? `${account.credits} credits` : account.connectionStatus === "connected" ? "connected" : account.connectionStatus;
    item.append(left, right);
    ui.accountList.append(item);
  }
  ui.accounts.classList.toggle("hidden", accounts.length === 0);
}

function render() {
  if (!bridge) {
    setState(ui.mcp, "Not running", "bad");
    setState(ui.flow, "Unknown");
    ui.creditsRow.classList.add("hidden");
    ui.connect.disabled = true;
    ui.check.disabled = false;
    renderAccountsList([]);
    if (!busy) say("Flow MCP is not running. Ask your AI agent to connect Google Flow, then reopen this popup.", "bad");
    return;
  }
  const status = bridge.status;
  setState(ui.mcp, "Connected", "ok");
  const account = selectedAccount();
  const email = account?.email;
  const known = (status.accounts || []).find((item) => email && item.email === email);
  const queued = (status.queuedSessions || []).find((item) => (email ? item.email === email : !item.email));
  if (known && known.connectionStatus === "connected") {
    setState(ui.flow, "Connected", "ok");
    if (typeof known.credits === "number") {
      ui.credits.textContent = `${known.credits}${known.plan ? ` · ${known.plan}` : ""}${known.creditsResetText ? ` · ${known.creditsResetText}` : ""}`;
      ui.creditsRow.classList.remove("hidden");
    } else ui.creditsRow.classList.add("hidden");
  } else if (queued) {
    setState(ui.flow, "Session sent", "warn");
    ui.creditsRow.classList.add("hidden");
  } else if (known) {
    setState(ui.flow, known.connectionStatus === "access_unavailable" ? "No Flow access" : "Reconnect needed", "bad");
    ui.creditsRow.classList.add("hidden");
  } else {
    setState(ui.flow, "Not connected", "bad");
    ui.creditsRow.classList.add("hidden");
  }
  // An email is connected once; after that the background worker keeps it signed in.
  const connected = known?.connectionStatus === "connected";
  ui.connect.disabled = busy || connected;
  ui.connect.textContent = queued ? "Send session again"
    : connected ? "Connected · stays connected automatically"
      : known ? "Fix connection (no re-verify)"
        : "Connect Google Flow";
  renderAccountsList(status.accounts || []);
  if (!busy && queued) say("Session sent. Go back to your AI agent and say: connected.", "ok");
  else if (!busy && ui.message.classList.contains("bad")) say("");
}

function fillAccountPicker() {
  ui.account.textContent = "";
  if (!googleAccounts.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "Signed-in accounts could not be read — Google will ask";
    ui.account.append(option);
    ui.account.disabled = true;
    return;
  }
  const remembered = localStorage.getItem("flowEmail");
  for (const account of googleAccounts) {
    const option = document.createElement("option");
    option.value = account.email;
    option.textContent = account.name ? `${account.name} — ${account.email}` : account.email;
    ui.account.append(option);
  }
  if (remembered && googleAccounts.some((account) => account.email === remembered)) ui.account.value = remembered;
  ui.account.disabled = false;
}

async function refresh() {
  bridge = await findBridge();
  render();
  await showLastSync();
}

ui.account.addEventListener("change", () => {
  localStorage.setItem("flowEmail", ui.account.value);
  render();
});

ui.connect.addEventListener("click", async () => {
  busy = true;
  ui.connect.disabled = true;
  ui.connect.textContent = "Sending…";
  say("Reading this browser's existing Google session…");
  try {
    bridge = bridge || await findBridge();
    if (!bridge) throw new Error("Flow MCP is not running. Ask your AI agent to start the Google Flow connection first.");
    const email = selectedAccount()?.email;
    if (email && (bridge.status.accounts || []).some((item) => item.email === email)) {
      // Already connected once: just hand over the fresh session, no new verification.
      const result = await syncNow();
      if (!result?.emails?.includes(email)) throw new Error("Could not reach Flow MCP. Make sure your AI app is open, then try again.");
      say("Fresh session sent. Flow MCP reconnects this email by itself in a minute.", "ok");
      return;
    }
    const cookies = await googleCookies();
    if (!cookies.length) throw new Error("No signed-in Google session was found in this browser profile.");
    const account = selectedAccount();
    const response = await request(`http://127.0.0.1:${bridge.port}/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cookies, browser: browserInfo, account, extensionId: chrome.runtime.id }),
    }, 8000);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Flow MCP rejected the browser session.");
    say("Session sent. Go back to your AI agent and say: connected.", "ok");
  } catch (error) {
    say(error instanceof Error ? error.message : String(error), "bad");
  } finally {
    busy = false;
    await refresh();
  }
});

ui.check.addEventListener("click", async () => {
  busy = true;
  ui.check.disabled = true;
  ui.check.textContent = "Checking…";
  try {
    bridge = await findBridge();
    const email = selectedAccount()?.email;
    const known = bridge && email ? (bridge.status.accounts || []).find((item) => item.email === email) : null;
    if (bridge && known) {
      say("Checking the account and its credits in Flow…");
      const response = await request(`http://127.0.0.1:${bridge.port}/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      }, 90000);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Flow MCP could not check this account.");
      say(result.connectionStatus === "connected" ? "Connection verified." : "Flow MCP could not open this account. Connect it again.", result.connectionStatus === "connected" ? "ok" : "bad");
    } else if (bridge) {
      say(email ? "This account is not connected to Flow MCP yet. Click Connect Google Flow." : "Flow MCP is running.");
    }
  } catch (error) {
    say(error instanceof Error ? error.message : String(error), "bad");
  } finally {
    busy = false;
    ui.check.disabled = false;
    ui.check.textContent = "Check connection";
    await refresh();
  }
});

ui.openFlow.addEventListener("click", () => {
  const email = selectedAccount()?.email;
  const url = email
    ? `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(FLOW_URL)}&Email=${encodeURIComponent(email)}`
    : FLOW_URL;
  chrome.tabs.create({ url });
});

ui.reload.addEventListener("click", () => chrome.runtime.reload());

(async () => {
  ui.version.textContent = `v${chrome.runtime.getManifest().version}`;
  [browserInfo, googleAccounts] = await Promise.all([detectBrowser(), readGoogleAccounts()]);
  ui.browser.textContent = `${browserInfo.name}${browserInfo.version ? ` ${browserInfo.version}` : ""}`;
  fillAccountPicker();
  await refresh();
  setInterval(() => { if (!busy) void refresh(); }, 3000);
})();
