import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Chromium-family browsers the login bridge can run in. Flow Master reads the
 * name the extension reports, then finds that browser's program and profiles,
 * so the user never has to make it the system default browser.
 */
export interface KnownBrowser {
  name: string;
  /** Names the extension may report for this browser. */
  match: RegExp;
  windowsProcess: string;
  windowsPaths: string[];
  macPaths: string[];
  linuxPaths: string[];
  /** User-data folders, relative to LOCALAPPDATA/APPDATA (Windows), ~/Library/Application Support (macOS) or ~/.config (Linux). */
  userData: { windows: string; mac: string; linux: string; windowsRoaming?: boolean };
}

const programFiles = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean) as string[];
const win = (...parts: string[]): string[] => programFiles.map((root) => path.join(root, ...parts));

export const KNOWN_BROWSERS: KnownBrowser[] = [
  {
    name: "Brave",
    match: /brave/i,
    windowsProcess: "brave.exe",
    windowsPaths: win("BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    macPaths: ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"],
    linuxPaths: ["/usr/bin/brave-browser", "/usr/bin/brave"],
    userData: { windows: "BraveSoftware/Brave-Browser/User Data", mac: "BraveSoftware/Brave-Browser", linux: "BraveSoftware/Brave-Browser" },
  },
  {
    name: "Microsoft Edge",
    match: /edge/i,
    windowsProcess: "msedge.exe",
    windowsPaths: win("Microsoft", "Edge", "Application", "msedge.exe"),
    macPaths: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
    linuxPaths: ["/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable"],
    userData: { windows: "Microsoft/Edge/User Data", mac: "Microsoft Edge", linux: "microsoft-edge" },
  },
  {
    name: "Opera",
    match: /opera/i,
    windowsProcess: "opera.exe",
    windowsPaths: win("Programs", "Opera", "opera.exe").concat(win("Opera", "opera.exe")),
    macPaths: ["/Applications/Opera.app/Contents/MacOS/Opera"],
    linuxPaths: ["/usr/bin/opera"],
    userData: { windows: "Opera Software/Opera Stable", mac: "com.operasoftware.Opera", linux: "opera", windowsRoaming: true },
  },
  {
    name: "Vivaldi",
    match: /vivaldi/i,
    windowsProcess: "vivaldi.exe",
    windowsPaths: win("Vivaldi", "Application", "vivaldi.exe"),
    macPaths: ["/Applications/Vivaldi.app/Contents/MacOS/Vivaldi"],
    linuxPaths: ["/usr/bin/vivaldi", "/usr/bin/vivaldi-stable"],
    userData: { windows: "Vivaldi/User Data", mac: "Vivaldi", linux: "vivaldi" },
  },
  {
    name: "Google Chrome",
    match: /chrome/i,
    windowsProcess: "chrome.exe",
    windowsPaths: win("Google", "Chrome", "Application", "chrome.exe"),
    macPaths: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
    linuxPaths: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"],
    userData: { windows: "Google/Chrome/User Data", mac: "Google/Chrome", linux: "google-chrome" },
  },
  {
    name: "Chromium",
    match: /chromium/i,
    windowsProcess: "chromium.exe",
    windowsPaths: win("Chromium", "Application", "chrome.exe"),
    macPaths: ["/Applications/Chromium.app/Contents/MacOS/Chromium"],
    linuxPaths: ["/usr/bin/chromium", "/usr/bin/chromium-browser"],
    userData: { windows: "Chromium/User Data", mac: "Chromium", linux: "chromium" },
  },
];

export function knownBrowser(name: string | undefined): KnownBrowser | undefined {
  if (!name) return undefined;
  return KNOWN_BROWSERS.find((browser) => browser.match.test(name));
}

function userDataDirectory(browser: KnownBrowser): string {
  if (process.platform === "win32") {
    const base = browser.userData.windowsRoaming
      ? process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming")
      : process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    return path.join(base, browser.userData.windows);
  }
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", browser.userData.mac);
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), browser.userData.linux);
}

/** The program of the running copy of this browser, else its usual install path. */
export async function findBrowserProgram(browser: KnownBrowser): Promise<string | undefined> {
  if (process.platform === "win32") {
    try {
      const { stdout } = await run("powershell.exe", [
        "-NoProfile",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "Name='${browser.windowsProcess}'" | Where-Object { $_.CommandLine -notlike '*flow-master*' } | Select-Object -First 1 -ExpandProperty ExecutablePath`,
      ], { timeout: 15_000, windowsHide: true });
      const running = stdout.trim().split(/\r?\n/)[0]?.trim();
      if (running && existsSync(running)) return running;
    } catch {
      // Fall back to the usual install locations.
    }
    return browser.windowsPaths.find(existsSync);
  }
  return (process.platform === "darwin" ? browser.macPaths : browser.linuxPaths).find(existsSync);
}

export interface BrowserProfile {
  directory: string;
  name: string;
  /** Email of the account signed into the browser itself (sync), when there is one. */
  email?: string;
  hasBridge?: boolean;
}

/** Profiles listed in a Chromium "Local State" file. */
export function parseLocalStateProfiles(localState: string): BrowserProfile[] {
  try {
    const cache = (JSON.parse(localState) as { profile?: { info_cache?: Record<string, { name?: string; user_name?: string }> } })
      .profile?.info_cache ?? {};
    return Object.entries(cache).map(([directory, info]) => ({
      directory,
      name: info.name?.trim() || directory,
      ...(info.user_name?.includes("@") ? { email: info.user_name.toLowerCase() } : {}),
    }));
  } catch {
    return [];
  }
}

/** True when a profile's (Secure) Preferences list this extension ID. */
export function preferencesListExtension(preferences: string, extensionId: string): boolean {
  try {
    const settings = (JSON.parse(preferences) as { extensions?: { settings?: Record<string, unknown> } }).extensions?.settings;
    return Boolean(settings && Object.hasOwn(settings, extensionId));
  } catch {
    return false;
  }
}

export interface ProfileMatch {
  browser: string;
  program?: string;
  profiles: BrowserProfile[];
  /** The one profile this session came from, when it could be told apart. */
  profile?: BrowserProfile;
}

/**
 * Works out which profile of the user's browser sent the session: the profile
 * that has the bridge extension installed, narrowed by the Google email when
 * several do. When it stays ambiguous, the agent asks the user for the name.
 */
export async function identifyBrowserProfile(browserName: string | undefined, extensionId?: string, email?: string): Promise<ProfileMatch | undefined> {
  const browser = knownBrowser(browserName);
  if (!browser) return undefined;
  const root = userDataDirectory(browser);
  const program = await findBrowserProgram(browser);
  const localState = await readFile(path.join(root, "Local State"), "utf8").catch(() => "");
  let profiles = parseLocalStateProfiles(localState);
  if (!profiles.length && existsSync(root)) profiles = [{ directory: browser.name === "Opera" ? "." : "Default", name: browser.name }];
  if (extensionId && /^[a-p]{32}$/.test(extensionId)) {
    for (const profile of profiles) {
      for (const file of ["Secure Preferences", "Preferences"]) {
        const text = await readFile(path.join(root, profile.directory, file), "utf8").catch(() => "");
        if (preferencesListExtension(text, extensionId)) {
          profile.hasBridge = true;
          break;
        }
      }
    }
  }
  const withBridge = profiles.filter((profile) => profile.hasBridge);
  let candidates = withBridge.length ? withBridge : profiles;
  if (candidates.length > 1 && email) {
    const byEmail = candidates.filter((profile) => profile.email === email.toLowerCase());
    if (byEmail.length) candidates = byEmail;
  }
  return {
    browser: browser.name,
    ...(program ? { program } : {}),
    profiles,
    ...(candidates.length === 1 ? { profile: candidates[0] } : {}),
  };
}
