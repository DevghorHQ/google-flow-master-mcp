// Keeps every connected Flow email signed in without reconnecting.
// When the browser starts, every few minutes, and whenever Google refreshes
// its sign-in cookies, this sends this browser's fresh Google session to each
// Flow MCP running on this computer (127.0.0.1 only) — but only for emails that
// the user already connected once. It never connects a new email by itself.
const PORTS = Array.from({ length: 10 }, (_, index) => 37421 + index);
const ALARM = "flow-session-sync";
const SIGN_IN_COOKIES = new Set(["SID", "__Secure-1PSID", "__Secure-1PSIDTS", "__Secure-3PSIDTS", "SIDCC"]);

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
  else if (brands.includes("Google Chrome")) name = "Google Chrome";
  return { name, version, userAgent: ua.slice(0, 300) };
}

async function signedInAccounts() {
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

async function googleCookies() {
  const groups = await Promise.all([
    chrome.cookies.getAll({ domain: "google.com" }),
    chrome.cookies.getAll({ domain: "labs.google" }),
  ]);
  const unique = new Map();
  for (const cookie of groups.flat()) unique.set(`${cookie.storeId}|${cookie.domain}|${cookie.path}|${cookie.name}`, cookie);
  return [...unique.values()];
}

async function runningBridges() {
  const results = await Promise.all(PORTS.map(async (port) => {
    try {
      const response = await request(`http://127.0.0.1:${port}/status`);
      return response.ok ? { port, status: await response.json() } : null;
    } catch {
      return null;
    }
  }));
  return results.filter(Boolean);
}

let syncing = null;

async function syncNow(reason) {
  if (syncing) return syncing;
  syncing = (async () => {
    const bridges = await runningBridges();
    if (!bridges.length) return;
    const connected = new Set(bridges.flatMap((bridge) => (bridge.status.accounts || []).map((account) => account.email).filter(Boolean)));
    if (!connected.size) return;
    const accounts = (await signedInAccounts()).filter((account) => connected.has(account.email));
    if (!accounts.length) return;
    const cookies = await googleCookies();
    if (!cookies.length) return;
    const browser = await detectBrowser();
    const sent = [];
    for (const account of accounts) {
      for (const bridge of bridges) {
        if (!(bridge.status.accounts || []).some((item) => item.email === account.email)) continue;
        try {
          const response = await request(`http://127.0.0.1:${bridge.port}/sync`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cookies, browser, account, extensionId: chrome.runtime.id }),
          }, 8000);
          if (response.ok) sent.push(account.email);
        } catch {
          // That MCP stopped; the next one or the next run gets it.
        }
      }
    }
    await chrome.storage.local.set({ lastSync: { at: new Date().toISOString(), reason, emails: [...new Set(sent)] } });
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

function schedule() {
  chrome.alarms.create(ALARM, { delayInMinutes: 0.5, periodInMinutes: 3 });
}

chrome.runtime.onStartup.addListener(() => {
  schedule();
  void syncNow("browser start");
});
chrome.runtime.onInstalled.addListener(() => {
  schedule();
  void syncNow("installed");
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) void syncNow("timer");
});

let cookieTimer;
chrome.cookies.onChanged.addListener(({ cookie, removed }) => {
  if (removed || !SIGN_IN_COOKIES.has(cookie.name) || !/(^|\.)google\.com$/.test(cookie.domain.replace(/^\./, ""))) return;
  clearTimeout(cookieTimer);
  cookieTimer = setTimeout(() => void syncNow("google refreshed sign-in"), 10_000);
});

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message?.type !== "sync-now") return false;
  syncNow("popup").then(() => chrome.storage.local.get("lastSync")).then(({ lastSync }) => reply(lastSync || null), () => reply(null));
  return true;
});
