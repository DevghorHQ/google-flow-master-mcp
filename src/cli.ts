#!/usr/bin/env node
import { BrowserManager, findBrowserExecutable } from "./browser-manager.js";
import { CookieBridge } from "./cookie-bridge.js";
import { errorText } from "./errors.js";
import { FlowAdapter } from "./flow-adapter.js";
import { FlowStore } from "./store.js";

function usage(): never {
  console.error(`Usage:
  flow-master-cli account list
  flow-master-cli account connect <account-id> [label] [--cdp http://127.0.0.1:9222] [--wait 600]
  flow-master-cli account inspect <account-id>
  flow-master-cli browser detect

Examples:
  flow-master-cli account connect personal "Personal Google Pro"
  flow-master-cli account connect studio "Existing Chromium" --cdp http://127.0.0.1:9222
  flow-master-cli account list`);
  process.exit(2);
}

function optionValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

const [, , group, action, id, ...rest] = process.argv;
if (!group || !action) usage();

if (group === "browser" && action === "detect") {
  const executable = findBrowserExecutable();
  console.log(executable ?? "No system Chromium/Chrome executable detected.");
  process.exit(executable ? 0 : 1);
}
if (group !== "account") usage();

const store = new FlowStore();
await store.initialize();
const browsers = new BrowserManager(store);
const cookieBridge = new CookieBridge();
await cookieBridge.start();
const flow = new FlowAdapter(store, browsers, cookieBridge);

try {
  if (action === "list") {
    console.log(JSON.stringify(await store.listAccounts(), null, 2));
  } else if (action === "connect") {
    if (!id) usage();
    const cdpUrl = optionValue(rest, "--cdp");
    const waitValue = optionValue(rest, "--wait");
    const labelParts = rest.slice(0, rest.findIndex((value) => value.startsWith("--")) === -1
      ? rest.length
      : rest.findIndex((value) => value.startsWith("--")));
    const waitForAccountSelectionSeconds = waitValue ? Number.parseInt(waitValue, 10) : 600;
    let session;
    if (!cdpUrl) {
      cookieBridge.armForSession(900);
      console.log("USER ACTION: In the browser where your Flow email is signed in, open DevGhor Flow Login Bridge, pick the account and click Connect Google Flow.");
      const deadline = Date.now() + 300_000;
      while (!session && Date.now() < deadline) {
        session = cookieBridge.takeSessions()[0];
        if (!session) await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
      if (!session) throw new Error("No session arrived from DevGhor Flow Login Bridge within 5 minutes.");
    }
    console.log(JSON.stringify(await flow.connectSession(session, {
      browserMode: cdpUrl ? "attach_cdp" : "extension",
      waitForAccountSelectionSeconds,
      ...(id ? { accountId: id } : {}),
      ...(labelParts.length ? { label: labelParts.join(" ") } : {}),
      ...(cdpUrl ? { cdpUrl } : {}),
    }), null, 2));
  } else if (action === "inspect") {
    if (!id) usage();
    console.log(JSON.stringify(await flow.inspect(id), null, 2));
  } else {
    usage();
  }
} catch (error) {
  console.error(errorText(error));
  process.exitCode = 1;
} finally {
  await browsers.closeAll();
  await cookieBridge.close();
}
