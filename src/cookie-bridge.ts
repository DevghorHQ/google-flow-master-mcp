import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { FlowError } from "./errors.js";
import type { BrowserIdentity, SelectedGoogleAccount, TransferredBrowserSession, TransferredCookie } from "./types.js";

const DEFAULT_PORTS = Array.from({ length: 10 }, (_, index) => 37_421 + index);
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const SESSION_TTL_MS = 15 * 60 * 1000;

/** What the popup shows for each account the server knows. */
export interface BridgeAccountSummary {
  id: string;
  email?: string;
  plan?: string;
  credits?: number;
  creditsResetText?: string;
  browserName?: string;
  browserProfile?: string;
  connectionStatus?: string;
  isDefault?: boolean;
  lastSessionSyncAt?: string;
}

export interface BridgeHooks {
  accounts?: () => Promise<BridgeAccountSummary[]>;
  /** Re-checks one connected account in Flow and returns its new summary. */
  refresh?: (email: string) => Promise<BridgeAccountSummary>;
  /**
   * A fresh session the extension sent on its own (browser start, timer or a
   * Google cookie change) for an email that is already connected. It never
   * creates a new account: the first connection stays a verified, user-started step.
   */
  sync?: (session: TransferredBrowserSession) => Promise<unknown>;
}

function validateBrowser(value: unknown): BrowserIdentity | undefined {
  if (typeof value === "string") return { name: value.slice(0, 60) };
  if (!value || typeof value !== "object") return undefined;
  const browser = value as Record<string, unknown>;
  if (typeof browser.name !== "string") return undefined;
  return {
    name: browser.name.slice(0, 60),
    ...(typeof browser.version === "string" ? { version: browser.version.slice(0, 20) } : {}),
    ...(typeof browser.userAgent === "string" ? { userAgent: browser.userAgent.slice(0, 300) } : {}),
  };
}

function validateAccount(value: unknown): SelectedGoogleAccount | undefined {
  if (!value || typeof value !== "object") return undefined;
  const account = value as Record<string, unknown>;
  if (typeof account.email !== "string" || !/^[^\s@]{1,64}@[^\s@]{1,190}$/.test(account.email)) return undefined;
  return {
    email: account.email.toLowerCase(),
    ...(typeof account.name === "string" ? { name: account.name.slice(0, 100) } : {}),
    ...(typeof account.index === "number" && Number.isInteger(account.index) && account.index >= 0 && account.index < 100 ? { index: account.index } : {}),
  };
}

function isExtensionOrigin(origin: string | undefined): boolean {
  // Chromium may omit Origin for extension requests granted explicit localhost
  // host permission. Normal web-page fetches include their https/http origin.
  return origin === undefined || /^chrome-extension:\/\/[a-p]{32}$/.test(origin);
}

function isGoogleDomain(domain: string): boolean {
  const normalized = domain.replace(/^\./, "").toLowerCase();
  return normalized === "google.com" || normalized.endsWith(".google.com") || normalized === "labs.google" || normalized.endsWith(".labs.google");
}

function validateCookies(value: unknown): TransferredCookie[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 2_000) {
    throw new FlowError("validation_error", "The bridge payload must contain 1-2000 browser cookies.");
  }
  const cookies: TransferredCookie[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const cookie = item as Record<string, unknown>;
    if (typeof cookie.name !== "string" || typeof cookie.value !== "string" || typeof cookie.domain !== "string") continue;
    if (!isGoogleDomain(cookie.domain) || cookie.name.length > 256 || cookie.value.length > 16_384) continue;
    cookies.push({
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      ...(typeof cookie.path === "string" ? { path: cookie.path } : {}),
      ...(typeof cookie.hostOnly === "boolean" ? { hostOnly: cookie.hostOnly } : {}),
      ...(typeof cookie.secure === "boolean" ? { secure: cookie.secure } : {}),
      ...(typeof cookie.httpOnly === "boolean" ? { httpOnly: cookie.httpOnly } : {}),
      ...(cookie.sameSite === "no_restriction" || cookie.sameSite === "lax" || cookie.sameSite === "strict" || cookie.sameSite === "unspecified"
        ? { sameSite: cookie.sameSite }
        : {}),
      ...(typeof cookie.expirationDate === "number" ? { expirationDate: cookie.expirationDate } : {}),
    });
  }
  if (!cookies.length) throw new FlowError("validation_error", "No Google session cookies were present in the bridge payload.");
  return cookies;
}

export class CookieBridge {
  private server: Server | undefined;
  private port: number | undefined;
  /** Sessions sent by the extension, one per browser account, newest last. */
  private queued: TransferredBrowserSession[] = [];
  private armedUntil = 0;
  private armedAt = 0;
  private connectionId: string | undefined;
  private lastExtensionContactAt: string | undefined;
  private hooks: BridgeHooks = {};

  constructor(private readonly candidatePorts: number[] = DEFAULT_PORTS) {}

  setHooks(hooks: BridgeHooks): void {
    this.hooks = hooks;
  }

  async start(): Promise<number> {
    if (this.server && this.port) return this.port;
    for (const port of this.candidatePorts) {
      try {
        const server = createServer((request, response) => void this.handle(request, response));
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, "127.0.0.1", () => {
            server.off("error", reject);
            resolve();
          });
        });
        this.server = server;
        const address = server.address();
        this.port = typeof address === "object" && address ? address.port : port;
        return this.port;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
      }
    }
    throw new FlowError("browser_error", `DevGhor Flow login bridge could not bind localhost ports ${this.candidatePorts.join(", ")}.`);
  }

  private fresh(): TransferredBrowserSession[] {
    this.queued = this.queued.filter((session) => Date.now() - Date.parse(session.receivedAt) <= SESSION_TTL_MS);
    return this.queued;
  }

  status(): {
    running: boolean;
    port?: number;
    waitingForBrowser: boolean;
    queuedSession: boolean;
    queuedSessions: Array<{ email?: string; browserName?: string; receivedAt: string }>;
    connectionRequestedAt?: string;
    lastExtensionContactAt?: string;
  } {
    const armed = this.armedUntil > Date.now();
    const queued = this.fresh();
    return {
      running: Boolean(this.server),
      ...(this.port ? { port: this.port } : {}),
      waitingForBrowser: armed,
      queuedSession: queued.length > 0,
      queuedSessions: queued.map((session) => ({
        ...(session.account?.email ? { email: session.account.email } : {}),
        ...(session.browser?.name ? { browserName: session.browser.name } : {}),
        receivedAt: session.receivedAt,
      })),
      ...(armed && this.armedAt ? { connectionRequestedAt: new Date(this.armedAt).toISOString() } : {}),
      ...(this.lastExtensionContactAt ? { lastExtensionContactAt: this.lastExtensionContactAt } : {}),
    };
  }

  /** Opens a connection window; any number of browsers may send a session in it. */
  armForSession(timeoutSeconds = 900): ReturnType<CookieBridge["status"]> & { connectionId: string } {
    this.armedAt = Date.now();
    this.armedUntil = Date.now() + timeoutSeconds * 1_000;
    this.connectionId = randomUUID();
    return { ...this.status(), connectionId: this.connectionId };
  }

  assertSessionReady(connectionId: string): void {
    if (!this.connectionId || connectionId !== this.connectionId) {
      throw new FlowError(
        "validation_error",
        "The account connection token is missing, expired, or belongs to another MCP process.",
        ["Restart with flow_begin_account_connection and use the connectionId it returns."],
      );
    }
    if (!this.fresh().length) {
      throw new FlowError(
        "login_required",
        "DevGhor Flow Login Bridge has not sent a browser session for this connection yet.",
        ["Stop and tell the user to open DevGhor Flow Login Bridge, pick the Google account, click Connect Google Flow, wait for Session sent, and reply connected."],
      );
    }
  }

  /** Hands over the waiting sessions (only the one for `email` when given). */
  takeSessions(email?: string): TransferredBrowserSession[] {
    const wanted = email?.toLowerCase();
    const taken = this.fresh().filter((session) => !wanted || session.account?.email === wanted);
    this.queued = this.queued.filter((session) => !taken.includes(session));
    if (!this.queued.length) {
      this.armedUntil = 0;
      this.armedAt = 0;
      this.connectionId = undefined;
    }
    return taken;
  }

  async close(): Promise<void> {
    this.armedUntil = 0;
    this.armedAt = 0;
    this.connectionId = undefined;
    this.queued = [];
    if (!this.server) return;
    const server = this.server;
    this.server = undefined;
    this.port = undefined;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const origin = request.headers.origin;
    if (!isExtensionOrigin(origin)) {
      this.json(response, 403, { error: "extension_origin_required" });
      return;
    }
    if (origin) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Vary", "Origin");
    }
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
      return;
    }
    if (origin) this.lastExtensionContactAt = new Date().toISOString();
    if (request.method === "GET" && request.url === "/status") {
      const accounts = await this.hooks.accounts?.().catch(() => []) ?? [];
      this.json(response, 200, { ...this.status(), accounts });
      return;
    }
    if (request.method === "POST" && request.url === "/refresh") {
      try {
        const parsed = JSON.parse(await this.readBody(request)) as Record<string, unknown>;
        const email = typeof parsed.email === "string" ? parsed.email.toLowerCase() : "";
        if (!email || !this.hooks.refresh) throw new FlowError("validation_error", "An account email is required.");
        this.json(response, 200, await this.hooks.refresh(email));
      } catch (error) {
        this.json(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (request.method === "POST" && request.url === "/sync") {
      try {
        const session = this.parseSession(await this.readBody(request));
        if (!session.account?.email) throw new FlowError("validation_error", "An automatic session sync must name the Google account email.");
        if (!this.hooks.sync) throw new FlowError("validation_error", "This Flow MCP does not accept automatic session sync.");
        this.json(response, 200, { ok: true, ...(await this.hooks.sync(session) as object) });
      } catch (error) {
        this.json(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (request.method !== "POST" || request.url !== "/session") {
      this.json(response, 404, { error: "not_found" });
      return;
    }
    try {
      const session = this.parseSession(await this.readBody(request));
      // One waiting session per browser account: a repeated click replaces it.
      const key = (item: TransferredBrowserSession): string => `${item.browser?.name ?? ""}|${item.account?.email ?? ""}`;
      this.queued = [...this.fresh().filter((item) => key(item) !== key(session)), session];
      this.json(response, 200, { ok: true, cookieCount: session.cookies.length, queued: this.queued.length });
    } catch (error) {
      this.json(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private parseSession(body: string): TransferredBrowserSession {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const browser = validateBrowser(parsed.browser);
    const account = validateAccount(parsed.account);
    return {
      cookies: validateCookies(parsed.cookies),
      ...(browser ? { browser } : {}),
      ...(account ? { account } : {}),
      ...(typeof parsed.extensionId === "string" && /^[a-p]{32}$/.test(parsed.extensionId) ? { extensionId: parsed.extensionId } : {}),
      receivedAt: new Date().toISOString(),
    };
  }

  private async readBody(request: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > MAX_BODY_BYTES) throw new FlowError("validation_error", "Browser session payload exceeded 5 MB.");
      chunks.push(buffer);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  private json(response: ServerResponse, status: number, value: unknown): void {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(JSON.stringify(value));
  }
}
