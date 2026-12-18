import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { APIResponse, Download, Locator, Page } from "playwright";
import { preferredPersistentApprovalIndex } from "./approval.js";
import { BrowserManager } from "./browser-manager.js";
import { identifyBrowserProfile } from "./browser-profiles.js";
import { cleanCapabilityLabel, normalizeCapabilityId, parseCredits, parseDurationSeconds, parseOutputCount, type CapabilityOption } from "./capabilities.js";
import { CookieBridge } from "./cookie-bridge.js";
import { FlowError } from "./errors.js";
import { mediaExtension, probeMedia } from "./media.js";
import {
  flattenMediaKeys,
  identitiesFor,
  resolveMediaIdentities,
  selectNewMedia,
  type MediaSnapshot,
} from "./media-selection.js";
import { canonicalFlowProjectUrl, FLOW_PROJECT_LINK_SELECTOR, flowProjectUrlFrom, isFlowProjectUrl, isFlowUrl } from "./navigation.js";
import { safeFileStem } from "./paths.js";
import { localDay } from "./safety.js";
import { FlowStore } from "./store.js";
import {
  chooseUpscaleOption,
  extractUpscaleOptions,
  normalizeUpscaleId,
  type AssetMenuEntry,
} from "./upscale.js";
import {
  FLOW_URL,
  THINKING_LEVELS,
  type AccountInfo,
  type AccountRecord,
  type ConnectionResult,
  type FlowJob,
  type ProjectImagesRequest,
  type ProjectImagesResult,
  type PromptBoxModeOptions,
  type TransferredBrowserSession,
  type GenerationRequest,
  type MediaType,
  type UiCapabilities,
  type UpscaleFactor,
} from "./types.js";

const LOGIN_TEXT = /sign in|choose an account|use your google account/i;
const NOT_CHARGED_TEXT = /not been charged|were not charged|no se te ha cobrado/i;
const FAILURE_TEXT = /generation failed|couldn't generate|unable to generate|not enough (?:ai )?credits|blocked by policy|try again|no se (?:ha podido|pudo) generar|error al generar|puntos insuficientes|int[eé]ntalo de nuevo/i;

interface AgentSettingsCapabilities {
  models: { image: CapabilityOption[]; video: CapabilityOption[] };
  ratios: { image: string[]; video: string[] };
  outputs: { image: number[]; video: number[] };
  durationSeconds: number[];
}

interface PageAccessState {
  signedIn: boolean;
  workspaceAvailable: boolean;
  pageKind: "workspace" | "signed_out" | "landing_or_unavailable";
}

export function classifyPageAccess(signedIn: boolean, workspaceAvailable: boolean): PageAccessState {
  if (workspaceAvailable) return { signedIn: true, workspaceAvailable: true, pageKind: "workspace" };
  return {
    signedIn,
    workspaceAvailable: false,
    pageKind: signedIn ? "landing_or_unavailable" : "signed_out",
  };
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function uniqueNumbers(values: number[]): number[] {
  return [...new Set(values)];
}

async function firstVisible(locators: Locator[]): Promise<Locator | null> {
  for (const locator of locators) {
    const count = await locator.count().catch(() => 0);
    for (let index = 0; index < Math.min(count, 20); index += 1) {
      const candidate = locator.nth(index);
      if (await candidate.isVisible().catch(() => false)) return candidate;
    }
  }
  return null;
}

async function lastVisible(locator: Locator): Promise<Locator | null> {
  const count = await locator.count().catch(() => 0);
  for (let index = count - 1; index >= 0; index -= 1) {
    const candidate = locator.nth(index);
    if (await candidate.isVisible().catch(() => false)) return candidate;
  }
  return null;
}

async function visibleText(locator: Locator): Promise<string[]> {
  const values: string[] = [];
  const count = Math.min(await locator.count().catch(() => 0), 100);
  for (let index = 0; index < count; index += 1) {
    const candidate = locator.nth(index);
    if (await candidate.isVisible().catch(() => false)) {
      const text = (await candidate.innerText().catch(() => "")).trim();
      if (text) values.push(text);
    }
  }
  return unique(values);
}

async function visibleCount(locator: Locator): Promise<number> {
  let visible = 0;
  const count = await locator.count().catch(() => 0);
  for (let index = 0; index < count; index += 1) {
    if (await locator.nth(index).isVisible().catch(() => false)) visible += 1;
  }
  return visible;
}

const REFERENCE_MIME_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

/** A reference file as Flow will list it: named after its content. */
export async function referenceUpload(file: string): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const extension = path.extname(file).toLowerCase();
  const mimeType = REFERENCE_MIME_TYPES[extension];
  if (!mimeType) throw new FlowError("validation_error", `Flow cannot use ${file} as a reference. Use JPG, PNG, WebP, GIF, MP4, MOV or WebM.`);
  const buffer = await readFile(file);
  return { name: `ref-${createHash("sha256").update(buffer).digest("hex").slice(0, 12)}${extension}`, mimeType, buffer };
}

/** Flow serves thumbnails as "...=s512-rw"; "=s0" is the same file at its original size. */
export function originalSizeUrl(sourceUrl: string): string {
  return sourceUrl.replace(/=[a-z]\d+(?:-[a-z0-9]+)*$/i, "=s0");
}

export class FlowAdapter {
  constructor(
    private readonly store: FlowStore,
    private readonly browsers: BrowserManager,
    private readonly cookieBridge: CookieBridge,
  ) {}

  /**
   * Connects one browser session sent by the login bridge. When the extension
   * said which Google account to use, the account is picked invisibly and
   * verified against Flow's own account panel; Google's chooser window only
   * opens when that is not possible.
   */
  async connectSession(
    session: TransferredBrowserSession | undefined,
    options: {
      accountId?: string;
      label?: string;
      browserMode?: "extension" | "attach_cdp";
      cdpUrl?: string;
      chooseGoogleAccount?: boolean;
      waitForAccountSelectionSeconds?: number;
    } = {},
  ): Promise<ConnectionResult> {
    const attached = options.browserMode === "attach_cdp";
    const transferred = attached ? undefined : session;
    if (!attached && !transferred) {
      throw new FlowError("login_required", "No browser session was received from DevGhor Flow Login Bridge.");
    }
    const email = transferred?.account?.email;
    const existing = email ? await this.store.findAccountByEmail(email) : undefined;
    const id = options.accountId
      ?? existing?.id
      ?? await this.store.availableAccountId(email?.split("@")[0] || transferred?.browser?.name || "flow-account");
    const accountAlreadyExisted = (await this.store.listAccounts()).accounts.some((item) => item.id === id);
    const match = transferred
      ? await identifyBrowserProfile(transferred.browser?.name, transferred.extensionId, email).catch(() => undefined)
      : undefined;
    const account = await this.store.ensureAccount(id, options.label ?? email ?? transferred?.browser?.name, {
      browserMode: attached ? "attach_cdp" : "extension",
      ...(options.cdpUrl ? { cdpUrl: options.cdpUrl } : {}),
      ...(match?.program ? { browserExecutablePath: match.program } : {}),
    });
    const browserName = match?.browser ?? transferred?.browser?.name;
    await this.store.updateAccountDetails(account.id, {
      ...(email ? { email } : {}),
      ...(browserName ? { browserName } : {}),
      ...(match?.profile ? { browserProfile: match.profile.name } : {}),
      ...(match && !match.profile ? { browserProfileCandidates: match.profiles.map((profile) => profile.name) } : {}),
      ...(transferred?.extensionId ? { extensionId: transferred.extensionId } : {}),
    });
    const selectionWaitSeconds = options.waitForAccountSelectionSeconds ?? 300;
    try {
      let info: AccountInfo | undefined;
      let chooserShown = false;
      if (attached) {
        info = await this.openConnectedFlow(account.id, undefined, false, selectionWaitSeconds);
      } else {
        if (email) {
          await this.store.setHeadlessAfterLogin(account.id, true);
          info = await this.openConnectedFlow(account.id, transferred, true, 45, email).catch(() => undefined);
          if (info && info.email && info.email !== email) info = undefined;
        }
        if (!info) {
          chooserShown = options.chooseGoogleAccount !== false;
          await this.store.setHeadlessAfterLogin(account.id, false);
          info = await this.openConnectedFlow(account.id, transferred, chooserShown, selectionWaitSeconds);
        }
      }
      const updated = await this.store.requireAccount(account.id);
      return {
        accountId: account.id,
        status: "connected",
        ...(info.email ? { email: info.email } : {}),
        ...(info.displayName ? { name: info.displayName } : {}),
        ...(info.plan ? { plan: info.plan } : {}),
        ...(info.credits !== undefined ? { credits: info.credits } : {}),
        ...(info.creditsResetText ? { creditsResetText: info.creditsResetText } : {}),
        ...(updated.browserName ? { browser: updated.browserName } : {}),
        ...(updated.browserProfile ? { browserProfile: updated.browserProfile } : {}),
        ...(!updated.browserProfile && match?.profiles.length ? { browserProfileCandidates: match.profiles.map((profile) => profile.name) } : {}),
        googleChooserShown: chooserShown,
        message: attached
          ? "Connected to the attached browser. It stays open."
          : "Connected. The session is saved privately; future work runs invisibly and needs no reconnecting until Google signs this account out.",
      };
    } catch (error) {
      if (!accountAlreadyExisted) await this.store.removeAccountRecord(account.id);
      throw error;
    }
  }

  /** Opens Flow for a fresh session, waits for the workspace and records the account. */
  private async openConnectedFlow(
    accountId: string,
    transferred: TransferredBrowserSession | undefined,
    viaChooser: boolean,
    waitSeconds: number,
    email?: string,
  ): Promise<AccountInfo> {
    const account = await this.store.requireAccount(accountId);
    return this.browsers.runExclusive(account.id, () => this.connectFlowUnlocked(account.id, transferred, viaChooser, waitSeconds, email));
  }

  /**
   * Brings a connected account back by itself after Google signed its copied
   * session out, using the newest session the login bridge synced from the
   * user's own browser. It never adds an account or switches to another email.
   */
  async reviveAccount(accountId: string): Promise<boolean> {
    const running = this.reviving.get(accountId);
    if (running) return running;
    const attempt = this.browsers.runExclusive(accountId, () => this.reviveUnlocked(accountId))
      .catch(() => false)
      .finally(() => this.reviving.delete(accountId));
    this.reviving.set(accountId, attempt);
    return attempt;
  }

  private readonly reviving = new Map<string, Promise<boolean>>();

  /** Caller must hold the account's exclusive lock. */
  private async reviveUnlocked(accountId: string, pageSignedOut = false): Promise<boolean> {
    const account = await this.store.requireAccount(accountId);
    // The record can still say connected while the page already shows Google signed it out.
    if (account.connectionStatus === "connected" && !pageSignedOut) return true;
    if (account.browserMode === "attach_cdp" || !account.email) return false;
    const session = await this.browsers.readSyncedSession(account.id);
    if (!session || session.account?.email !== account.email) return false;
    try {
      await this.store.setHeadlessAfterLogin(account.id, true);
      await this.connectFlowUnlocked(account.id, session, true, 45, account.email, false);
    } catch {
      return false;
    }
    return (await this.store.requireAccount(account.id)).connectionStatus === "connected";
  }

  /**
   * The connected account to use, reviving it from a synced session first when
   * Google signed it out. Errors stay the same when nothing can be revived.
   */
  async ensureConnectedAccount(accountId?: string): Promise<AccountRecord> {
    try {
      return await this.store.requireConnectedAccount(accountId);
    } catch (error) {
      if (!(error instanceof FlowError) || error.code !== "login_required") throw error;
      const file = await this.store.listAccounts();
      const candidates = accountId
        ? file.accounts.filter((account) => account.id === accountId)
        : file.accounts.filter((account) => account.email && account.connectionStatus !== "connected");
      for (const candidate of candidates) {
        if (await this.reviveAccount(candidate.id)) return this.store.requireConnectedAccount(accountId ?? candidate.id);
      }
      throw error;
    }
  }

  /** Caller must hold the account's exclusive lock. */
  private async connectFlowUnlocked(
    accountId: string,
    transferred: TransferredBrowserSession | undefined,
    viaChooser: boolean,
    waitSeconds: number,
    email?: string,
    makeDefault = true,
  ): Promise<AccountInfo> {
    const account = await this.store.requireAccount(accountId);
    const attached = account.browserMode === "attach_cdp";
    {
      if (!attached) await this.browsers.reset(account.id);
      const page = transferred
        ? await this.browsers.importCookies(account.id, transferred.cookies)
        : await this.browsers.pageFor(account.id);
      const startUrl = email
        ? `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(FLOW_URL)}&Email=${encodeURIComponent(email)}`
        : viaChooser
          // Google rejects the Flow site as a direct AccountChooser continuation
          // for an unnamed account. Use the supported Google Account destination,
          // then navigate to Flow after the user selects an existing account.
          ? `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent("https://myaccount.google.com/")}`
          : FLOW_URL;
      await page.goto(startUrl, { waitUntil: "domcontentloaded" });
      await this.store.touchAccount(account.id);
      const deadline = Date.now() + waitSeconds * 1_000;
      let chooserCompleted = !viaChooser || Boolean(email);
      let access = chooserCompleted && !/accounts\.google\.com/i.test(page.url())
        ? await this.pageAccessState(page)
        : { signedIn: false, workspaceAvailable: false, pageKind: "signed_out" as const };
      let noWorkspaceSince: number | undefined;
      while (!access.workspaceAvailable && Date.now() < deadline) {
        await page.waitForTimeout(1_000);
        if (email && /accounts\.google\.com/i.test(page.url())) {
          // Pick the requested account's tile; Google's tiles carry the email.
          const tile = page.locator(`[data-identifier="${email}" i], [data-email="${email}" i]`).first();
          if (await tile.isVisible().catch(() => false)) await tile.click().catch(() => undefined);
          continue;
        }
        // Google may still be redirecting when the chooser finishes; a navigation
        // that the page itself replaced (ERR_ABORTED) is retried on the next pass.
        const toFlow = (): Promise<unknown> => page.goto(FLOW_URL, { waitUntil: "domcontentloaded" }).catch((error: unknown) => {
          if (!/ERR_ABORTED|interrupted by another navigation/i.test(String(error))) throw error;
        });
        if (!chooserCompleted && /^https:\/\/myaccount\.google\.com(?:\/|$)/i.test(page.url())) {
          chooserCompleted = true;
          await toFlow();
        }
        if (/^https:\/\/myaccount\.google\.com(?:\/|$)/i.test(page.url())) {
          await toFlow();
        }
        access = await this.pageAccessState(page).catch(() => ({ signedIn: false, workspaceAvailable: false, pageKind: "signed_out" as const }));
        if (chooserCompleted && access.signedIn && !access.workspaceAvailable) {
          noWorkspaceSince ??= Date.now();
          if (Date.now() - noWorkspaceSince >= 5_000) break;
        } else {
          noWorkspaceSince = undefined;
        }
      }
      if (!access.workspaceAvailable && access.signedIn) {
        const message = `Google account '${account.id}' is signed in, but Flow opened its public landing page instead of the generation workspace.`;
        await this.store.markAccountAccessUnavailable(account.id, message);
        if (!attached) await this.browsers.reset(account.id);
        throw new FlowError(
          "flow_access_unavailable",
          message,
          [
            "Restart with flow_begin_account_connection, wait for the user's extension click, then call flow_complete_account_connection for an account that has Flow access.",
            "Do not open, scroll, or automate the landing page with generic browser/computer-use tools.",
          ],
        );
      }
      if (!access.workspaceAvailable) {
        const message = `The Google session received from the browser was not accepted by Flow within ${waitSeconds} seconds.`;
        await this.store.markAccountNeedsReconnect(account.id, message);
        if (!attached) await this.browsers.reset(account.id);
        throw new FlowError("login_required", message, ["Restart with flow_begin_account_connection and follow its user-confirmed two-step workflow."]);
      }
      await this.openProject(page);
      await this.ensureAgentAutoApprove(page);
      const info = await this.readAccountPanel(page);
      if (email && info.email && info.email !== email) {
        if (!attached) await this.browsers.reset(account.id);
        return info;
      }
      await this.store.recordAccountInfo(account.id, info);
      await this.store.markAccountConnected(account.id, makeDefault);
      await this.browsers.captureCookies(account.id, page);
      if (!attached) {
        await this.store.setHeadlessAfterLogin(account.id, true);
        await this.browsers.reset(account.id);
      }
      return info;
    }
  }

  /** Reads the signed-in email, plan and Flow credits from Flow's account panel. */
  private async readAccountPanel(page: Page): Promise<AccountInfo> {
    const info: AccountInfo = {};
    const label = await page.locator('a[aria-label*="@"][aria-label*="Google Account" i], a[aria-label*="@"][href*="SignOutOptions"]')
      .first().getAttribute("aria-label").catch(() => null);
    const labelEmail = label?.match(/\(([^()\s]+@[^()\s]+)\)/)?.[1];
    if (labelEmail) info.email = labelEmail.toLowerCase();
    await this.dismissOverlays(page);
    const panel = page.locator("flow-account-panel");
    const opener = await firstVisible([page.locator('[aria-label="Account details"]'), page.locator("flow-header [role=button] img.user-avatar")]);
    if (opener) await opener.click().catch(() => undefined);
    else {
      await page.evaluate(() => {
        const anchor = document.querySelector<HTMLElement>('a[href*="SignOutOptions"], a[aria-label*="Google Account" i]');
        anchor?.click();
      }).catch(() => undefined);
    }
    await panel.locator(".user-email, .credits-count").first().waitFor({ state: "visible", timeout: 8_000 }).catch(() => undefined);
    const text = async (selector: string): Promise<string | undefined> =>
      (await panel.locator(selector).first().innerText({ timeout: 1_000 }).catch(() => ""))?.replace(/\s+/g, " ").trim() || undefined;
    const panelEmail = await text(".user-email");
    if (panelEmail?.includes("@")) info.email = panelEmail.toLowerCase();
    const name = await text(".user-name");
    if (name) info.displayName = name;
    const plan = await text(".account-badge");
    if (plan) info.plan = plan;
    const credits = parseCredits(await text(".credits-count"));
    if (credits !== undefined) info.credits = credits;
    const resets = await text(".refresh-daily-label");
    if (resets) info.creditsResetText = resets;
    await panel.locator('button[aria-label*="Close" i]').first().click({ timeout: 1_500 }).catch(() => undefined);
    await page.keyboard.press("Escape").catch(() => undefined);
    await this.dismissOverlays(page);
    return info;
  }

  /** Re-checks a connected account: still signed in, which email, how many credits. */
  async refreshAccountInfo(accountId: string): Promise<AccountInfo & { accountId: string; connectionStatus: string }> {
    const account = await this.store.requireAccount(accountId);
    return this.browsers.runExclusive(account.id, async () => {
      let page = await this.readyPage(account.id, false);
      let access = await this.waitForAccessState(page, 10_000);
      if (!access.signedIn && await this.reviveUnlocked(account.id, true)) {
        page = await this.readyPage(account.id, false);
        access = await this.waitForAccessState(page, 10_000);
      }
      if (!access.workspaceAvailable) {
        if (access.signedIn) await this.store.markAccountAccessUnavailable(account.id, "Flow opened its public landing page instead of the generation workspace.");
        else await this.store.markAccountNeedsReconnect(account.id, "The saved Flow session is signed out.");
        const updated = await this.store.requireAccount(account.id);
        return { accountId: account.id, connectionStatus: updated.connectionStatus ?? "needs_reconnect" };
      }
      await this.openProject(page).catch(() => undefined);
      const info = await this.readAccountPanel(page);
      await this.store.recordAccountInfo(account.id, info);
      await this.store.markAccountConnected(account.id, false);
      await this.browsers.captureCookies(account.id, page);
      return { accountId: account.id, connectionStatus: "connected", ...info };
    });
  }

  async inspect(accountId?: string): Promise<UiCapabilities> {
    const account = await this.store.requireAccount(accountId);
    return this.browsers.runExclusive(account.id, async () => {
      let page = await this.readyPage(account.id, false);
      let access = await this.waitForAccessState(page, 8_000);
      if (!access.signedIn && await this.reviveUnlocked(account.id, true)) {
        page = await this.readyPage(account.id, false);
        access = await this.waitForAccessState(page, 8_000);
      }
      if (access.workspaceAvailable) {
        await this.store.markAccountConnected(account.id, false);
        await this.browsers.captureCookies(account.id, page);
      }
      else if (access.signedIn) {
        await this.store.markAccountAccessUnavailable(account.id, "Flow opened its public landing page instead of the generation workspace.");
      } else {
        await this.store.markAccountNeedsReconnect(account.id, "The saved Flow session is signed out.");
      }
      const body = await page.locator("body").innerText().catch(() => "");
      if (!access.workspaceAvailable) {
        const screenshot = this.store.diagnosticPath(`inspect-${account.id}`);
        await page.screenshot({ path: screenshot, fullPage: false });
        return {
          url: page.url(),
          signedIn: access.signedIn,
          workspaceAvailable: false,
          pageKind: access.pageKind,
          agentInstruction: access.signedIn
            ? "Stop. This Google account does not expose the Flow generation workspace. Restart the begin/complete account connection workflow for another account; never browse or scroll the public Flow page."
            : "Stop. Restart the begin/complete account connection workflow; never use generic browser automation to log in or operate Flow.",
          language: await page.locator("html").getAttribute("lang").then((value) => value || "unknown").catch(() => "unknown"),
          visibleModels: [],
          visibleAspectRatios: [],
          visibleDurations: [],
          availableUpscales: [],
          unavailableUpscales: [],
          upscaleOptions: [],
          pageTextExcerpt: body.slice(0, 2_000),
          screenshot,
        };
      }
      await this.openProject(page).catch(() => undefined);
      const durationHints = uniqueNumbers(body.split(/\n+/)
        .map(parseDurationSeconds)
        .filter((value): value is number => value !== undefined));
      let agentCapabilities: AgentSettingsCapabilities | undefined;
      let controlText: string[] = [];
      let promptBoxDurations: number[] = [];
      let promptBoxOptions: UiCapabilities["promptBoxOptions"];
      if (await this.openAgentSettings(page)) {
        agentCapabilities = await this.readAgentSettings(page, durationHints);
        controlText = [
          ...agentCapabilities.models.image.map((option) => option.label),
          ...agentCapabilities.models.video.map((option) => option.label),
          ...agentCapabilities.ratios.image,
          ...agentCapabilities.ratios.video,
        ];
        const back = await lastVisible(page.locator("button").filter({ has: page.locator("i", { hasText: /^arrow_back$/ }) }));
        if (back) await back.click().catch(() => undefined);
      } else if (await this.usesPromptBoxSettings(page)) {
        await this.dismissOverlays(page);
        await this.promptBoxSettingsTrigger(page).click().catch(() => undefined);
        await page.waitForTimeout(500);
        const box = page.locator("flow-prompt-box-settings").last();
        controlText = await visibleText(page.locator('flow-prompt-box-settings [role="radio"], flow-prompt-box-settings button, [role="menuitem"]'));
        promptBoxOptions = await this.readPromptBoxOptions(page).catch(() => undefined);
        promptBoxDurations = promptBoxOptions?.video?.durationSeconds ?? await this.durationSliderRange(box).catch(() => []);
        await page.keyboard.press("Escape").catch(() => undefined);
      } else {
        const settings = await firstVisible([
          page.getByRole("button", { name: /settings|options|generation settings/i }).last(),
          page.getByRole("button", { name: /nano banana|veo|omni/i }).last(),
        ]);
        if (settings) {
          await settings.click().catch(() => undefined);
          await page.waitForTimeout(250);
        }
        controlText = await visibleText(page.locator('button, [role="button"], [role="option"], [role="menuitem"]'));
        await page.keyboard.press("Escape").catch(() => undefined);
      }

      const videos = this.mediaLocator(page, "video");
      const upscaleOptions = (await videos.count()) > 0
        ? await this.readVideoDownloadOptions(page, videos.last()).catch(() => [])
        : [];
      await page.keyboard.press("Escape").catch(() => undefined);
      await this.dismissOverlays(page);
      const screenshot = this.store.diagnosticPath(`inspect-${account.id}`);
      await page.screenshot({ path: screenshot, fullPage: false });
      return {
        url: page.url(),
        signedIn: true,
        workspaceAvailable: true,
        pageKind: "workspace",
        agentInstruction: "Use only the returned live options with flow_prepare_video or flow_prepare_image, then flow_confirm after the user agrees. Do not operate Flow through generic browser/computer-use tools.",
        language: await page.locator("html").getAttribute("lang").then((value) => value || "unknown").catch(() => "unknown"),
        ...(agentCapabilities ? {
          models: agentCapabilities.models,
          aspectRatiosByMedia: agentCapabilities.ratios,
          outputCountsByMedia: agentCapabilities.outputs,
        } : {}),
        ...(promptBoxOptions?.image && promptBoxOptions.video ? {
          promptBoxOptions,
          models: { image: promptBoxOptions.image.models, video: promptBoxOptions.video.models },
          aspectRatiosByMedia: { image: promptBoxOptions.image.aspectRatios, video: promptBoxOptions.video.aspectRatios },
          outputCountsByMedia: { image: promptBoxOptions.image.outputCounts, video: promptBoxOptions.video.outputCounts },
        } : {}),
        visibleModels: promptBoxOptions?.image && promptBoxOptions.video
          ? unique([...promptBoxOptions.image.models, ...promptBoxOptions.video.models].map((option) => option.label))
          : unique(agentCapabilities
          ? [...agentCapabilities.models.image, ...agentCapabilities.models.video].map((option) => option.label)
          : controlText.filter((text) => /veo|omni|nano banana|imagen/i.test(text))),
        visibleAspectRatios: promptBoxOptions?.image && promptBoxOptions.video
          ? unique([...promptBoxOptions.image.aspectRatios, ...promptBoxOptions.video.aspectRatios])
          : unique(agentCapabilities
          ? [...agentCapabilities.ratios.image, ...agentCapabilities.ratios.video]
          : controlText.flatMap((text) => text.match(/\b(?:16:9|9:16|1:1|4:3|3:4)\b/g) ?? [])),
        visibleDurations: agentCapabilities?.durationSeconds
          ?? (promptBoxDurations.length ? promptBoxDurations : durationHints),
        availableUpscales: upscaleOptions
          .filter((option) => option.kind === "upscale" && option.available)
          .map((option) => option.id),
        unavailableUpscales: upscaleOptions
          .filter((option) => option.kind === "upscale" && !option.available)
          .map((option) => option.id),
        upscaleOptions,
        pageTextExcerpt: body.slice(0, 2_000),
        screenshot,
      };
    });
  }

  async generate(request: GenerationRequest): Promise<FlowJob> {
    const account = await this.ensureConnectedAccount(request.accountId);
    const job = await this.store.createJob({ ...request, accountId: account.id });
    return this.browsers.runExclusive(account.id, async () => {
      let page: Page | undefined;
      try {
        page = await this.readyPage(account.id, true);
        await this.store.updateJob(job, "configuring", { flowProjectUrl: page.url() });
        if (request.flowProject) await this.openNamedProject(page, request.flowProject);
        else await this.openDailyProject(page, account.id);
        await this.uploadReferences(page, request.referenceFiles);
        await this.clearIngredients(page);
        await this.ensureAgentAutoApprove(page);
        await this.store.updateJob(job, "configuring", { creditConfirmationMode: "auto_approve" });
        await this.configureGeneration(page, request);
        await this.attachReferences(page, request.referenceFiles);
        const directPrompt = await this.usesPromptBoxSettings(page);
        await this.fillPrompt(
          page,
          directPrompt ? request.prompt : `${request.mediaType === "video"
            ? request.outputs === 1 ? "Create exactly one video" : `Create exactly ${request.outputs} videos`
            : request.outputs === 1 ? "Create exactly one image" : `Create exactly ${request.outputs} images`}: ${request.prompt}`,
        );

        const baselineSnapshots = await this.stableMediaBaseline(page, request.mediaType);
        const baseline = baselineSnapshots.length;
        const baselineMediaKeys = flattenMediaKeys(baselineSnapshots);
        const baselineErrorCount = (await this.errorTiles(page)).length;
        await this.store.updateJob(job, "submitted", {
          baselineMediaCount: baseline,
          baselineMediaKeys,
          baselineErrorCount,
          flowProjectUrl: page.url(),
        });
        await this.clickGenerate(page, request.mediaType, baseline);
        await this.store.updateJob(job, "processing");

        const generated = await this.waitForNewMedia(
          page,
          request.mediaType,
          baselineMediaKeys,
          request.outputs,
          Math.min(request.timeoutSeconds, 20),
          baselineErrorCount,
        );
        if (!generated) return job;
        await this.store.updateJob(job, "ready", { generatedAssets: identitiesFor(generated) });
        return await this.finalizeReadyJob(page, job, Math.min(request.timeoutSeconds, 20));
      } catch (error) {
        const screenshot = page ? await this.captureDiagnostic(page, `job-${job.id}`) : undefined;
        const message = error instanceof Error ? error.message : String(error);
        const status = error instanceof FlowError && ["login_required", "flow_access_unavailable"].includes(error.code) ? "needs_attention" : "failed";
        await this.store.updateJob(job, status, {
          error: message,
          ...(NOT_CHARGED_TEXT.test(message) ? { notCharged: true } : {}),
          ...(screenshot ? { diagnosticScreenshot: screenshot } : {}),
        });
        throw error;
      }
    });
  }

  async refreshJob(jobId: string, timeoutSeconds = 15): Promise<FlowJob> {
    const job = await this.store.getJob(jobId);
    if (["completed", "failed", "needs_attention"].includes(job.status)) return job;
    return this.browsers.runExclusive(job.accountId, async () => {
      const page = await this.readyPage(job.accountId, true, job.flowProjectUrl);
      // "downloading" here means an earlier download attempt failed part-way;
      // downloading again spends no credits, so retry it with the same assets.
      if ((job.status === "ready" || job.status === "downloading") && job.generatedAssets?.length) {
        return await this.finalizeReadyJob(page, job, timeoutSeconds);
      }
      if (job.upscaleSubmitted && job.upscaleBaselineMediaKeys?.length) {
        const upscaled = await this.waitForNewMedia(page, "video", job.upscaleBaselineMediaKeys, 1, timeoutSeconds);
        if (upscaled) {
          await this.store.updateJob(job, "ready", { generatedAssets: identitiesFor(upscaled) });
          return await this.finalizeReadyJob(page, job, timeoutSeconds);
        }
        return job;
      }
      if (!job.baselineMediaKeys) {
        throw new FlowError("job_asset_identity_missing", "This job predates exact asset tracking and cannot be refreshed safely. Generate it again with the current MCP version.");
      }
      let generated: MediaSnapshot[] | null;
      try {
        generated = await this.waitForNewMedia(page, job.mediaType, job.baselineMediaKeys, job.outputs, timeoutSeconds, job.baselineErrorCount);
      } catch (error) {
        if (!(error instanceof FlowError && error.code === "generation_failed")) throw error;
        return await this.store.updateJob(job, "failed", {
          error: error.message,
          ...(NOT_CHARGED_TEXT.test(error.message) ? { notCharged: true } : {}),
        });
      }
      if (generated && job.status === "processing") {
        await this.store.updateJob(job, "ready", { generatedAssets: identitiesFor(generated) });
        return await this.finalizeReadyJob(page, job, timeoutSeconds);
      }
      return job;
    });
  }

  async upscaleJob(jobId: string, factor: Exclude<UpscaleFactor, "none">, timeoutSeconds: number): Promise<FlowJob> {
    const job = await this.store.getJob(jobId);
    if (job.mediaType !== "video") throw new FlowError("validation_error", "Only video jobs can be upscaled.");
    return this.browsers.runExclusive(job.accountId, async () => {
      const page = await this.readyPage(job.accountId, true, job.flowProjectUrl);
      await this.store.updateJob(job, "upscaling", { upscale: factor });
      const ready = await this.upscaleLatest(page, job, factor, timeoutSeconds);
      if (ready && job.status !== "completed") await this.store.updateJob(job, "ready");
      return job;
    });
  }

  async downloadJob(jobId: string): Promise<FlowJob> {
    const job = await this.store.getJob(jobId);
    return this.browsers.runExclusive(job.accountId, async () => {
      const page = await this.readyPage(job.accountId, true, job.flowProjectUrl);
      await this.store.updateJob(job, "downloading");
      await this.downloadTracked(page, job);
      return job;
    });
  }

  /**
   * Saves the images already in a Flow project at original size. Read-only in
   * Flow: it opens the project (and the history of tiles that hold several
   * versions) and fetches the files.
   */
  async downloadProjectImages(request: ProjectImagesRequest): Promise<ProjectImagesResult> {
    const account = await this.ensureConnectedAccount(request.accountId);
    return this.browsers.runExclusive(account.id, async () => {
      const page = await this.readyPage(account.id, true);
      await this.openNamedProject(page, request.project);
      const projectUrl = page.url();
      await this.dismissOverlays(page);
      await page.locator("flow-image-tile img").first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);

      const found = new Map<string, { title: string; sourceUrl: string }>();
      const stacks = new Set<string>();
      let complete = false;
      for (let step = 0; step < 100; step += 1) {
        const tiles = await page.locator("flow-grid-tile-container").evaluateAll((elements) => elements.flatMap((element) => {
          const image = element.querySelector<HTMLImageElement>("flow-image-tile img[data-media-id]");
          if (!image?.src) return [];
          const label = [element, ...element.querySelectorAll("button[aria-label]")]
            .map((item) => item.getAttribute("aria-label") ?? "")
            .find((text) => /,\s*\d+ versions?$/i.test(text));
          return [{
            id: image.dataset.mediaId!,
            sourceUrl: image.src,
            title: element.getAttribute("aria-label") || "image",
            stacked: Boolean(label),
          }];
        }));
        for (const tile of tiles) {
          if (!found.has(tile.id)) found.set(tile.id, { title: tile.title, sourceUrl: tile.sourceUrl });
          if (tile.stacked) stacks.add(tile.id);
        }
        // The gallery only renders tiles near the viewport.
        const atEnd = await page.evaluate(() => {
          const container = document.querySelector<HTMLElement>(".page-container") ?? document.documentElement;
          const before = container.scrollTop;
          container.scrollTop = before + container.clientHeight * 0.8;
          return container.scrollTop === before;
        });
        await page.waitForTimeout(700);
        if (atEnd) {
          complete = true;
          break;
        }
      }

      if (request.includeVersions) {
        for (const id of stacks) {
          const { title } = found.get(id)!;
          await page.goto(projectUrl, { waitUntil: "domcontentloaded" });
          const image = page.locator(`flow-grid-tile-container img[data-media-id="${id}"]`).first();
          await page.locator("flow-image-tile img").first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);
          await page.waitForTimeout(1_500);
          for (let step = 0; step < 100 && !(await image.count()); step += 1) {
            // Back to the top at the end: the tile may have rendered late.
            await page.evaluate(() => {
              const container = document.querySelector<HTMLElement>(".page-container") ?? document.documentElement;
              const before = container.scrollTop;
              container.scrollTop = before + container.clientHeight * 0.8;
              if (container.scrollTop === before) container.scrollTop = 0;
            });
            await page.waitForTimeout(700);
          }
          if (!(await image.count())) {
            throw new FlowError("ui_changed", `The tile '${title}' could not be found again to read its versions. Retry, or set includeVersions to false.`);
          }
          await image.scrollIntoViewIfNeeded();
          await image.click({ position: { x: 20, y: 20 } });
          await page.waitForURL(/\/edit\//, { timeout: 15_000 });
          await page.locator("flow-image-tile img[data-media-id]").first().waitFor({ state: "attached", timeout: 15_000 });
          await page.waitForTimeout(1_500);
          const versions = await page.locator("flow-image-tile img[data-media-id]").evaluateAll((elements) => elements.map((element) => ({
            id: (element as HTMLImageElement).dataset.mediaId!,
            sourceUrl: (element as HTMLImageElement).src,
          })));
          for (const version of versions) {
            if (version.sourceUrl && !found.has(version.id)) found.set(version.id, { title, sourceUrl: version.sourceUrl });
          }
        }
        if (stacks.size) await page.goto(projectUrl, { waitUntil: "domcontentloaded" });
      }

      await mkdir(request.outputDirectory, { recursive: true });
      const entries = [...found].slice(0, request.limit);
      const images: ProjectImagesResult["images"] = [];
      for (const [index, [id, entry]] of entries.entries()) {
        const response = await page.context().request.get(originalSizeUrl(entry.sourceUrl), { timeout: 120_000 });
        try {
          const contentType = response.headers()["content-type"]?.toLowerCase() ?? "";
          if (!response.ok() || !contentType.startsWith("image/")) {
            throw new FlowError("download_failed", `Flow returned HTTP ${response.status()} (${contentType || "unknown type"}) for '${entry.title}'.`);
          }
          const stem = safeFileStem(entry.title.replace(/…/g, "").replace(/\.(?:png|jpe?g|webp)$/i, "").trim());
          const file = path.join(request.outputDirectory, `${String(index + 1).padStart(2, "0")}-${stem}-${id.slice(0, 8)}${mediaExtension(contentType, "image")}`);
          await writeFile(file, await response.body());
          const probe = await probeMedia(file);
          images.push({
            file,
            title: entry.title,
            mediaId: id,
            ...(probe.width && probe.height ? { width: probe.width, height: probe.height } : {}),
          });
        } finally {
          await response.dispose().catch(() => undefined);
        }
      }
      return { projectUrl, found: found.size, complete: complete && found.size <= request.limit, images };
    });
  }

  private async finalizeReadyJob(page: Page, job: FlowJob, timeoutSeconds: number): Promise<FlowJob> {
    if (job.mediaType === "video" && job.upscale !== "none" && !job.chosenUpscale) {
      await this.store.updateJob(job, "upscaling");
      const upscaled = await this.upscaleLatest(page, job, job.upscale, timeoutSeconds);
      if (!upscaled || job.status === "completed") return job;
    }
    if (job.downloadRequested) {
      await this.store.updateJob(job, "downloading");
      await this.downloadTracked(page, job);
    } else {
      await this.store.updateJob(job, "completed");
    }
    return job;
  }

  /** Opens Flow (or `url`) and returns the page; caller holds the account lock. */
  private async openFlowPage(accountId: string, url?: string): Promise<Page> {
    const page = await this.browsers.pageFor(accountId);
    const target = url || FLOW_URL;
    const account = await this.store.requireAccount(accountId);
    if (this.browsers.consumeSyncApplied(accountId) && account.email) {
      // Synced cookies carry every account signed into the user's browser, in
      // that browser's order: pick this account's email again explicitly.
      await page.goto(`https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(target)}&Email=${encodeURIComponent(account.email)}`, { waitUntil: "domcontentloaded" }).catch(() => undefined);
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline && /accounts\.google\.com/i.test(page.url())) {
        const tile = page.locator(`[data-identifier="${account.email}" i], [data-email="${account.email}" i]`).first();
        if (await tile.isVisible().catch(() => false)) await tile.click().catch(() => undefined);
        await page.waitForTimeout(1_000);
      }
    }
    if (!isFlowUrl(page.url())) {
      await page.goto(target, { waitUntil: "domcontentloaded" });
    } else if (url && page.url() !== url) {
      await page.goto(url, { waitUntil: "domcontentloaded" });
    }
    await page.waitForTimeout(1_000);
    return page;
  }

  private async readyPage(accountId: string, requireLogin: boolean, url?: string): Promise<Page> {
    let page = await this.openFlowPage(accountId, url);
    if (requireLogin) {
      let access = await this.waitForAccessState(page, 8_000);
      if (!access.signedIn && await this.reviveUnlocked(accountId, true)) {
        page = await this.openFlowPage(accountId, url);
        access = await this.waitForAccessState(page, 8_000);
      }
      if (!access.signedIn) {
        await this.store.markAccountNeedsReconnect(accountId, "The saved Flow session is signed out.");
        throw new FlowError(
          "login_required",
          `Google Flow account '${accountId}' is not signed in.`,
          [
            `Call flow_begin_account_connection, tell the user to click Connect Flow in the extension, then call flow_complete_account_connection with accountId '${accountId}'.`,
            "Never substitute generic browser/computer-use automation for the MCP login or generation tools.",
          ],
        );
      }
      if (!access.workspaceAvailable) {
        const message = `Google account '${accountId}' is signed in, but Flow opened its public landing page instead of the generation workspace.`;
        await this.store.markAccountAccessUnavailable(accountId, message);
        throw new FlowError(
          "flow_access_unavailable",
          message,
          [
            "Restart the flow_begin_account_connection and flow_complete_account_connection workflow and select an account that has Flow access.",
            "Do not open, scroll, click, or automate the public Flow page with browser/computer-use tools.",
          ],
        );
      }
      await this.store.markAccountConnected(accountId, false);
      await this.browsers.captureCookies(accountId, page);
    }
    return page;
  }

  private async pageAccessState(page: Page): Promise<PageAccessState> {
    const workspaceAvailable = await this.hasWorkspace(page);
    const signedIn = await this.isSignedIn(page);
    return classifyPageAccess(signedIn, workspaceAvailable);
  }

  private async waitForAccessState(page: Page, timeoutMs: number): Promise<PageAccessState> {
    const deadline = Date.now() + timeoutMs;
    let state = await this.pageAccessState(page);
    while (!state.workspaceAvailable && Date.now() < deadline) {
      await page.waitForTimeout(500);
      state = await this.pageAccessState(page);
    }
    return state;
  }

  private async hasWorkspace(page: Page): Promise<boolean> {
    if (isFlowProjectUrl(page.url())) return true;
    if (await firstVisible([this.promptLocator(page)])) return true;
    if (await page.locator(FLOW_PROJECT_LINK_SELECTOR).count().catch(() => 0)) return true;
    const createControls = page.locator("button").filter({ has: page.locator("i", { hasText: /^add_2$/ }) });
    return (await createControls.count().catch(() => 0)) > 0;
  }

  private async isSignedIn(page: Page): Promise<boolean> {
    if (/accounts\.google\.com/i.test(page.url())) return false;
    const signIn = await firstVisible([
      page.getByRole("button", { name: /^sign in$/i }),
      page.getByRole("link", { name: /^sign in$/i }),
    ]);
    if (signIn) return false;
    const body = (await page.locator("body").innerText().catch(() => "")).slice(0, 8_000);
    if (LOGIN_TEXT.test(body)) return false;
    if (await firstVisible([this.promptLocator(page)])) return true;
    const accountControl = await firstVisible([
      page.locator('button[aria-label*="Google Account" i], a[aria-label*="Google Account" i]'),
      page.locator('img[alt*="profile" i], img[alt*="account" i]'),
      page.locator('button img[src*="googleusercontent.com/a/"]'),
    ]);
    return Boolean(accountControl);
  }

  private promptLocator(page: Page): Locator {
    return page.locator([
      'textarea[placeholder*="prompt" i]',
      'textarea[placeholder*="describe" i]',
      '[contenteditable="true"][role="textbox"]',
      '[contenteditable="true"][data-placeholder*="prompt" i]',
      "textarea",
    ].join(", "));
  }

  /**
   * Opens exactly the project the caller named (link, ID or title) and fails
   * otherwise, so work never lands in whichever project was open before.
   */
  private async openNamedProject(page: Page, reference: string): Promise<void> {
    let target = flowProjectUrlFrom(reference);
    if (!target) {
      await page.goto(FLOW_URL, { waitUntil: "domcontentloaded" });
      await page.locator("flow-project-card").first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);
      const wanted = reference.replace(/\s+/g, " ").trim().toLowerCase();
      const projects = await page.locator("flow-project-card").evaluateAll((cards) => cards.map((card) => ({
        title: card.querySelector(".project-title-text")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
        href: card.querySelector<HTMLAnchorElement>('a[href*="/project/"]')?.href ?? "",
      })));
      const matches = projects.filter((project) => project.href && project.title.toLowerCase() === wanted);
      if (matches.length !== 1) {
        throw new FlowError(
          matches.length ? "validation_error" : "project_not_found",
          matches.length
            ? `${matches.length} Flow projects are named '${reference}'. Pass the project link instead.`
            : `No Flow project named '${reference}' is listed on this account.`,
          projects.map((project) => `${project.title}: ${project.href}`),
        );
      }
      target = flowProjectUrlFrom(matches[0]!.href)!;
    }
    if (page.url() !== target) await page.goto(target, { waitUntil: "domcontentloaded" });
    const opened = await this.waitForPrompt(page);
    if (!opened || flowProjectUrlFrom(page.url()) !== target) {
      throw new FlowError("project_not_found", `Flow did not open ${target} on this account.`);
    }
  }

  private async openProject(page: Page): Promise<void> {
    const projectWorkspaceUrl = canonicalFlowProjectUrl(page.url());
    if (projectWorkspaceUrl !== page.url()) {
      await page.goto(projectWorkspaceUrl, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1_000);
    }
    if (await firstVisible([this.promptLocator(page)])) return;

    await Promise.race([
      page.locator(FLOW_PROJECT_LINK_SELECTOR).first().waitFor({ state: "visible", timeout: 8_000 }),
      page.locator("button").filter({ has: page.locator("i", { hasText: /^add_2$/ }) }).last()
        .waitFor({ state: "visible", timeout: 8_000 }),
    ]).catch(() => undefined);

    const recentProject = await firstVisible([
      page.locator(FLOW_PROJECT_LINK_SELECTOR).last(),
    ]);
    if (recentProject) {
      await recentProject.click();
      if (await this.waitForPrompt(page)) return;
    }

    const create = await firstVisible([
      page.getByRole("button", { name: /new project|create project|start.*project/i }),
      page.getByRole("button", { name: /nuevo proyecto|crear proyecto/i }),
      page.locator("button").filter({ has: page.locator("i", { hasText: /^add_2$/ }) }).last(),
      page.getByText(/\+\s*new project|new project/i),
    ]);
    if (!create) {
      throw new FlowError(
        "ui_changed",
        "Could not find a Flow project or the New project control.",
        ["Reconnect with flow_begin_account_connection and flow_complete_account_connection, then retry."],
      );
    }
    await create.click();
    if (!(await this.waitForPrompt(page))) {
      throw new FlowError("ui_changed", "A Flow project opened, but the prompt editor could not be located.");
    }
  }

  private async waitForPrompt(page: Page, timeoutMs = 30_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await firstVisible([this.promptLocator(page)])) return true;
      await page.waitForTimeout(500);
    }
    return false;
  }

  private async configureGeneration(page: Page, request: GenerationRequest): Promise<void> {
    const durationHints = uniqueNumbers((await page.locator("body").innerText().catch(() => ""))
      .split(/\n+/)
      .map((text) => parseDurationSeconds(text))
      .filter((value): value is number => value !== undefined));
    if (await this.usesPromptBoxSettings(page)) {
      await this.configurePromptBoxGeneration(page, request);
      return;
    }
    if (await this.openAgentSettings(page)) {
      await this.configureAgentGeneration(page, request, durationHints);
      return;
    }

    const settings = await firstVisible([
      page.getByRole("button", { name: /settings|options|generation settings/i }).last(),
      page.getByRole("button", { name: /nano banana|veo|omni|image|video/i }).last(),
    ]);
    if (!settings) {
      throw new FlowError("ui_changed", "Could not find Flow's generation settings/model control.");
    }
    await settings.click();
    await page.waitForTimeout(300);

    await this.clickChoice(page, request.mediaType === "video" ? /^video$/i : /^image$/i, "media type");
    if (request.model && request.model !== "ui-default") {
      await this.openAndChoose(page, /model/i, new RegExp(this.escapeRegex(request.model), "i"), "model");
    }
    if (request.aspectRatio && request.aspectRatio !== "ui-default") {
      await this.openAndChoose(
        page,
        /aspect ratio|orientation/i,
        new RegExp(`^${this.escapeRegex(request.aspectRatio)}$`, "i"),
        "aspect ratio",
      );
    }
    if (request.mediaType === "video" && request.durationSeconds) {
      await this.openAndChoose(
        page,
        /duration|length/i,
        new RegExp(`^${request.durationSeconds}\\s*(?:s|sec|seconds?)$`, "i"),
        "duration",
      );
    }
    await this.openAndChoose(
      page,
      /outputs?|variations?/i,
      new RegExp(`^${request.outputs}(?:\\s+outputs?)?$`, "i"),
      "output count",
    );
    await page.keyboard.press("Escape").catch(() => undefined);
  }

  // The Agent settings button beside the prompt box, shown only while Flow
  // Agent is on. Flow labels it "Agent settings" (settings_2 icon; older UI:
  // the tune icon). The top bar's "Settings" button shares the settings_2
  // icon, so that icon alone is never used to find it.
  private agentSettingsLocators(page: Page): Locator[] {
    return [
      page.getByRole("button", { name: /^agent settings$/i }).last(),
      page.locator("button").filter({ has: page.locator("i", { hasText: /^tune$/ }) }).last(),
    ];
  }

  // Current flow.google.com prompt box without Flow Agent: a settings chip
  // opens <flow-prompt-box-settings> with Mode (Image/Video), aspect ratio,
  // model family, resolution, length and output-count toggles.
  private promptBoxSettingsTrigger(page: Page): Locator {
    return page.locator("button:has([settingstriggercontent])").last();
  }

  /**
   * Reads what Flow's prompt-box settings offer in image and in video mode,
   * then puts the mode back as it was. Nothing is generated.
   */
  private async readPromptBoxOptions(page: Page): Promise<{ image?: PromptBoxModeOptions; video?: PromptBoxModeOptions }> {
    const box = page.locator("flow-prompt-box-settings").last();
    const ensureOpen = async (): Promise<void> => {
      if (await box.isVisible().catch(() => false)) return;
      await this.dismissOverlays(page);
      await this.promptBoxSettingsTrigger(page).click().catch(() => undefined);
      await box.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
    };
    const modeRadio = (icon: string): Locator =>
      box.locator('[role="radio"]').filter({ has: page.locator("mat-icon, i", { hasText: new RegExp(`^${icon}$`) }) }).first();
    const closeMenu = async (): Promise<void> => {
      await page.keyboard.press("Escape").catch(() => undefined);
      await page.waitForTimeout(250);
      await ensureOpen();
    };
    const readMode = async (mode: MediaType): Promise<PromptBoxModeOptions> => {
      await ensureOpen();
      const radio = modeRadio(mode === "video" ? "videocam" : "image");
      if (await radio.getAttribute("aria-checked").catch(() => null) !== "true") {
        await radio.click();
        await page.waitForTimeout(600);
      }
      const radioLabels = (await box.locator('[role="radio"] .toggle-text, [role="radio"] span.toggle-label').allInnerTexts())
        .map((text) => text.replace(/\s+/g, " ").trim());

      let aspectRatios = unique(radioLabels.filter((text) => /^\d+:\d+$/.test(text)));
      const ratioMenu = box.locator("flow-aspect-ratio-menu button").first();
      if (!aspectRatios.length && await ratioMenu.count()) {
        await ratioMenu.click();
        await page.waitForTimeout(300);
        aspectRatios = unique((await page.locator('[role="menuitem"], [role="menuitemradio"]').allInnerTexts())
          .flatMap((text) => text.match(/\b\d+:\d+\b/g) ?? []));
        await closeMenu();
      }

      const models: PromptBoxModeOptions["models"] = [];
      const modelButton = box.locator('button[aria-haspopup="menu"]:not(flow-aspect-ratio-menu button)').last();
      if (await modelButton.count()) {
        const current = normalizeCapabilityId(await modelButton.innerText());
        await modelButton.click();
        await page.waitForTimeout(400);
        for (const label of await page.locator('[role="menuitem"], [role="menuitemradio"]').allInnerTexts()) {
          const clean = cleanCapabilityLabel(label.split("\n")[0] ?? label);
          const id = normalizeCapabilityId(clean);
          if (id && !models.some((model) => model.id === id)) models.push({ id, label: clean, selected: id === current });
        }
        await closeMenu();
      }

      const outputCounts = unique(radioLabels.map((text) => parseOutputCount(text)).filter((value): value is number => value !== undefined).map(String))
        .map(Number);
      const thinkingCount = await box.locator('flow-toggles[aria-label="Thinking level"] [role="radio"]').count();
      const durations = mode === "video" ? await this.durationSliderRange(box).catch(() => []) : [];
      const cost = (await page.locator("flow-credit-cost-label").first().innerText({ timeout: 1_000 }).catch(() => "")).replace(/\s+/g, " ").trim();
      return {
        models,
        aspectRatios,
        outputCounts,
        ...(thinkingCount ? { thinkingLevels: THINKING_LEVELS.slice(0, thinkingCount) } : {}),
        ...(durations.length ? { durationSeconds: durations } : {}),
        ...(cost ? { creditCostLabel: cost } : {}),
      };
    };

    await ensureOpen();
    const startedInVideo = await modeRadio("videocam").getAttribute("aria-checked").catch(() => null) === "true";
    const result: { image?: PromptBoxModeOptions; video?: PromptBoxModeOptions } = {};
    const image = await readMode("image").catch(() => undefined);
    const video = await readMode("video").catch(() => undefined);
    if (image) result.image = image;
    if (video) result.video = video;
    if (!startedInVideo) {
      await ensureOpen();
      await modeRadio("image").click().catch(() => undefined);
      await page.waitForTimeout(300);
    }
    return result;
  }

  private async usesPromptBoxSettings(page: Page): Promise<boolean> {
    return Boolean(await firstVisible([this.promptBoxSettingsTrigger(page)]));
  }

  private async configurePromptBoxGeneration(page: Page, request: GenerationRequest): Promise<void> {
    const box = page.locator("flow-prompt-box-settings");
    await this.dismissOverlays(page);
    if (!(await box.isVisible().catch(() => false))) {
      await this.promptBoxSettingsTrigger(page).click();
      await box.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
    }
    if (!(await box.isVisible().catch(() => false))) {
      throw new FlowError("ui_changed", "Flow's prompt-box settings did not open.");
    }
    // A toggle's label sits in its own <span>; its icon name (e.g. crop_9_16)
    // runs into the label text, so match the label span, not the button.
    const radioByText = (scope: Locator, text: RegExp): Locator =>
      scope.locator('[role="radio"]').filter({ has: page.locator("span", { hasText: text }) });
    const choose = async (radio: Locator, what: string, offered: () => Promise<string[]>): Promise<void> => {
      if (!(await radio.count())) {
        throw new FlowError("unsupported_option", `Flow does not offer that ${what} here.`, await offered());
      }
      if (await radio.first().getAttribute("aria-checked") !== "true") {
        await radio.first().click();
        await page.waitForTimeout(400);
      }
    };
    const radioTexts = async (): Promise<string[]> =>
      (await box.locator('[role="radio"]').allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());

    // Mode: identified by its language-independent icon.
    const modeIcon = request.mediaType === "video" ? "videocam" : "image";
    await choose(
      box.locator('[role="radio"]').filter({ has: page.locator("mat-icon, i", { hasText: new RegExp(`^${modeIcon}$`) }) }),
      "media type",
      radioTexts,
    );

    if (request.aspectRatio && request.aspectRatio !== "ui-default") {
      const ratio = new RegExp(`^\\s*${this.escapeRegex(request.aspectRatio)}\\s*$`);
      const asToggle = radioByText(box, ratio);
      if (await asToggle.count()) {
        await choose(asToggle, "aspect ratio", radioTexts);
      } else {
        const menuButton = box.locator("flow-aspect-ratio-menu button").first();
        if (!(await menuButton.count())) {
          throw new FlowError("unsupported_option", `Aspect ratio ${request.aspectRatio} is not offered here.`);
        }
        await menuButton.click();
        await page.waitForTimeout(300);
        // Items read "4:5 Portrait": match the ratio's own label span.
        const item = page.locator('[role="menuitem"], [role="menuitemradio"]')
          .filter({ has: page.locator("span", { hasText: ratio }) }).first();
        if (!(await item.count())) {
          const offered = await page.locator('[role="menuitem"], [role="menuitemradio"]').allInnerTexts();
          await page.keyboard.press("Escape").catch(() => undefined);
          throw new FlowError("unsupported_option", `Aspect ratio ${request.aspectRatio} is not offered here.`, offered);
        }
        await item.click();
        await page.waitForTimeout(300);
      }
    }

    if (request.model && request.model !== "ui-default") {
      const requestedId = normalizeCapabilityId(request.model);
      const modelButton = box.locator('button[aria-haspopup="menu"]:not(flow-aspect-ratio-menu button)').last();
      if (!(await modelButton.count())) throw new FlowError("ui_changed", "Could not find Flow's model menu.");
      if (normalizeCapabilityId(await modelButton.innerText()) !== requestedId) {
        await modelButton.click();
        await page.waitForTimeout(400);
        const items = page.locator('[role="menuitem"], [role="menuitemradio"]');
        const labels = await items.allInnerTexts();
        const index = labels.findIndex((label) => normalizeCapabilityId(label) === requestedId);
        if (index < 0) {
          await page.keyboard.press("Escape").catch(() => undefined);
          throw new FlowError(
            "unsupported_option",
            `Model '${request.model}' is not offered for ${request.mediaType} generation.`,
            labels.map((label) => `${normalizeCapabilityId(label)} (${cleanCapabilityLabel(label)})`),
          );
        }
        await items.nth(index).click();
        await page.waitForTimeout(400);
      }
    }

    if (request.mediaType === "video" && request.durationSeconds) {
      await this.setPromptBoxDuration(page, box, request.durationSeconds);
    }

    if (request.mediaType === "image" && request.thinkingLevel) {
      // Picked by position (Low, Medium, High), so it works in any UI language.
      const levels = box.locator('flow-toggles[aria-label="Thinking level"] [role="radio"]');
      const index = THINKING_LEVELS.indexOf(request.thinkingLevel);
      if (!(await levels.count()) || index >= await levels.count()) {
        throw new FlowError("unsupported_option", "Flow does not offer a thinking level for this image model.");
      }
      if (await levels.nth(index).getAttribute("aria-checked") !== "true") {
        await levels.nth(index).click();
        await page.waitForTimeout(300);
      }
    }

    await choose(radioByText(box, new RegExp(`^\\s*x${request.outputs}\\s*$`)), "output count", radioTexts);
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(300);
  }

  private async openAgentSettings(page: Page): Promise<boolean> {
    const tune = await firstVisible(this.agentSettingsLocators(page));
    if (!tune) return false;
    await tune.click();
    await page.waitForTimeout(400);
    return (await page.locator('[role="tablist"]').count()) >= 2;
  }

  private async readAgentSettings(page: Page, durationHints: number[]): Promise<AgentSettingsCapabilities> {
    const ratioGroups: string[][] = [];
    const outputGroups: number[][] = [];
    const tablists = page.locator('[role="tablist"]');
    const tablistCount = await tablists.count();
    for (let index = 0; index < tablistCount; index += 1) {
      const list = tablists.nth(index);
      if (!(await list.isVisible().catch(() => false))) continue;
      const labels = await visibleText(list.locator('[role="tab"]'));
      const ratios = unique(labels.flatMap((label) => label.match(/\b(?:16:9|9:16|1:1|4:3|3:4)\b/g) ?? []));
      if (ratios.length) ratioGroups.push(ratios);
      const outputs = uniqueNumbers(labels.map(parseOutputCount).filter((value): value is number => value !== undefined));
      if (outputs.length && outputs.every((value) => value >= 1 && value <= 4)) outputGroups.push(outputs);
    }

    const modelGroups: CapabilityOption[][] = [];
    const dropdowns = page.locator('button[aria-haspopup="menu"]');
    const dropdownCount = await dropdowns.count();
    for (let index = 0; index < dropdownCount; index += 1) {
      const dropdown = dropdowns.nth(index);
      if (!(await dropdown.isVisible().catch(() => false))) continue;
      const selectedLabel = cleanCapabilityLabel(await dropdown.innerText().catch(() => ""));
      if (!/(?:banana|omni|veo|imagen)/i.test(selectedLabel)) continue;
      await dropdown.click();
      await page.waitForTimeout(200);
      const labels = await visibleText(page.locator('[role="menuitem"]'));
      const options = labels
        .map(cleanCapabilityLabel)
        .filter((label) => /(?:banana|omni|veo|imagen)/i.test(label))
        .map((label) => ({
          id: normalizeCapabilityId(label),
          label,
          selected: normalizeCapabilityId(label) === normalizeCapabilityId(selectedLabel),
        }));
      if (options.length) modelGroups.push(options);
      await page.keyboard.press("Escape").catch(() => undefined);
    }

    return {
      models: {
        image: modelGroups[0] ?? [],
        video: modelGroups.at(-1) ?? [],
      },
      ratios: {
        image: ratioGroups[0] ?? [],
        video: ratioGroups.at(-1) ?? [],
      },
      outputs: {
        image: outputGroups[0] ?? [],
        video: outputGroups.at(-1) ?? [],
      },
      durationSeconds: uniqueNumbers(durationHints),
    };
  }

  private async configureAgentGeneration(
    page: Page,
    request: GenerationRequest,
    durationHints: number[],
  ): Promise<void> {
    const capabilities = await this.readAgentSettings(page, durationHints);
    const media = request.mediaType;
    const modelOptions = capabilities.models[media];
    if (request.model && request.model !== "ui-default") {
      const requestedId = normalizeCapabilityId(request.model);
      const requested = modelOptions.find((option) => option.id === requestedId);
      if (!requested) {
        throw new FlowError(
          "unsupported_option",
          `Model '${request.model}' is not offered for ${media} generation.`,
          modelOptions.map((option) => `${option.id} (${option.label})`),
        );
      }
      if (!requested.selected) {
        const modelButtons = page.locator('button[aria-haspopup="menu"]').filter({ hasText: /banana|omni|veo|imagen/i });
        const target = media === "image" ? await firstVisible([modelButtons.first()]) : await firstVisible([modelButtons.last()]);
        if (!target) throw new FlowError("ui_changed", `Could not find the ${media} model dropdown.`);
        await target.click();
        await page.waitForTimeout(200);
        const items = page.locator('[role="menuitem"]');
        let choice: Locator | null = null;
        const count = await items.count();
        for (let index = 0; index < count; index += 1) {
          const item = items.nth(index);
          if (!await item.isVisible().catch(() => false)) continue;
          if (normalizeCapabilityId(await item.innerText().catch(() => "")) === requestedId) {
            choice = item;
            break;
          }
        }
        if (!choice) throw new FlowError("ui_changed", `Flow listed '${requested.label}', but its menu item disappeared.`);
        await choice.click();
      }
    }

    if (request.aspectRatio && request.aspectRatio !== "ui-default") {
      await this.chooseAgentTab(page, request.aspectRatio, media, "aspect ratio", (label) => label.includes(":"));
    }
    await this.chooseAgentTab(
      page,
      String(request.outputs),
      media,
      "output count",
      (label) => label.split(/\s+/).some((part) => parseOutputCount(part) !== undefined),
      (label) => parseOutputCount(label) === request.outputs,
    );

    if (request.mediaType === "video" && request.durationSeconds) {
      if (!capabilities.durationSeconds.length) {
        throw new FlowError(
          "unsupported_option",
          "The current Flow Agent UI does not expose a selectable video duration. Omit durationSeconds to use the selected model's Flow default.",
        );
      }
      if (!capabilities.durationSeconds.includes(request.durationSeconds)) {
        throw new FlowError(
          "unsupported_option",
          `The current video configuration offers ${capabilities.durationSeconds.join(", ")} seconds, not ${request.durationSeconds} seconds.`,
        );
      }
    }

    const save = await lastVisible(page.locator("button"));
    if (!save) throw new FlowError("ui_changed", "Could not find the agent-settings save control.");
    await save.click();
    await page.waitForTimeout(500);
  }

  private async chooseAgentTab(
    page: Page,
    requested: string,
    media: MediaType,
    label: string,
    groupPredicate: (text: string) => boolean,
    choicePredicate: (text: string) => boolean = (text) => cleanCapabilityLabel(text) === requested,
  ): Promise<void> {
    const groups: Locator[] = [];
    const tablists = page.locator('[role="tablist"]');
    const count = await tablists.count();
    for (let index = 0; index < count; index += 1) {
      const list = tablists.nth(index);
      if (!await list.isVisible().catch(() => false)) continue;
      const text = (await list.innerText().catch(() => "")).replace(/\s+/g, " ");
      if (groupPredicate(text)) groups.push(list);
    }
    const group = media === "image" ? groups[0] : groups.at(-1);
    if (!group) throw new FlowError("unsupported_option", `Flow did not expose a ${media} ${label} control.`);
    const tabs = group.locator('[role="tab"]');
    const tabCount = await tabs.count();
    for (let index = 0; index < tabCount; index += 1) {
      const tab = tabs.nth(index);
      if (choicePredicate(await tab.innerText().catch(() => ""))) {
        await tab.click();
        return;
      }
    }
    throw new FlowError("unsupported_option", `The requested ${label} '${requested}' is not offered for ${media}.`);
  }

  private async openAndChoose(page: Page, controlName: RegExp, choice: RegExp, label: string): Promise<void> {
    let selected = await this.tryClickChoice(page, choice);
    if (selected) return;
    const control = await firstVisible([
      page.getByRole("button", { name: controlName }),
      page.getByText(controlName),
    ]);
    if (control) {
      await control.click();
      await page.waitForTimeout(250);
      selected = await this.tryClickChoice(page, choice);
    }
    if (!selected) {
      throw new FlowError(
        "unsupported_option",
        `The requested ${label} was not offered by the current Flow UI for this account or generation mode.`,
        ["Call flow_inspect_account to see visible controls, or use ui-default where supported."],
      );
    }
  }

  private async clickChoice(page: Page, choice: RegExp, label: string): Promise<void> {
    if (!(await this.tryClickChoice(page, choice))) {
      throw new FlowError("ui_changed", `Could not select Flow ${label}.`);
    }
  }

  private async tryClickChoice(page: Page, choice: RegExp): Promise<boolean> {
    const candidate = await firstVisible([
      page.getByRole("option", { name: choice }),
      page.getByRole("menuitem", { name: choice }),
      page.getByRole("button", { name: choice }),
      page.getByText(choice, { exact: true }),
    ]);
    if (!candidate) return false;
    await candidate.click();
    await page.waitForTimeout(200);
    return true;
  }

  private ingredientChips(page: Page): Locator {
    return page.locator("flow-ingredient-chip");
  }

  /** Ingredients left in the prompt box by earlier work would steer this job too. */
  private async clearIngredients(page: Page): Promise<void> {
    if (!(await this.ingredientChips(page).count())) return;
    await page.reload({ waitUntil: "domcontentloaded" });
    await this.waitForPrompt(page);
    await page.waitForTimeout(1_000);
    if (await this.ingredientChips(page).count()) {
      throw new FlowError("ui_changed", "Flow's prompt box still holds ingredients from earlier work. Nothing was generated.");
    }
  }

  /** The "+" dialog of the prompt box, where project assets are uploaded and picked. */
  private assetDialog(page: Page) {
    const uploadButton = 'button[aria-label*="upload" i]';
    // Not recognised by its asset list: that disappears when a search finds nothing.
    const dialog = page.locator('[role="dialog"]').filter({ has: page.locator(uploadButton) }).last();
    const search = async (text: string): Promise<void> => {
      const input = dialog.locator("input").first();
      if (await input.count()) await input.fill(text);
    };
    return {
      upload: dialog.locator(uploadButton).first(),
      search,
      open: async (): Promise<void> => {
        if (await dialog.isVisible().catch(() => false)) return;
        const add = page.locator("button.add-menu-trigger").first();
        if (!(await add.count())) {
          throw new FlowError("ui_changed", "Reference files were supplied, but Flow's add-ingredients button could not be found.");
        }
        await add.click();
        await dialog.waitFor({ state: "visible", timeout: 10_000 });
        await page.waitForTimeout(1_000);
      },
      close: async (): Promise<void> => {
        if (!(await dialog.isVisible().catch(() => false))) return;
        await dialog.locator('button[aria-label="Close"]').first().click();
        await dialog.waitFor({ state: "hidden", timeout: 10_000 });
      },
      // The list only renders rows near the top, so a file is looked up by search.
      find: async (name: string, timeoutMs: number): Promise<Locator | null> => {
        await search(name.replace(/\.[^.]+$/, ""));
        const row = dialog.locator('[role="option"]').filter({ hasText: name }).first();
        return row.waitFor({ state: "visible", timeout: timeoutMs }).then(() => row, () => null);
      },
    };
  }

  /**
   * Uploads the reference files this project does not hold yet (each is named
   * after its content, so later jobs reuse it). Ends with a reload: a fresh
   * upload's tile changes its address, and must not look like a new result.
   */
  private async uploadReferences(page: Page, files: string[]): Promise<void> {
    if (!files.length) return;
    const uploads = await Promise.all(files.map(referenceUpload));
    if (new Set(uploads.map((upload) => upload.name)).size !== uploads.length) {
      throw new FlowError("validation_error", "The same reference file was given twice.");
    }
    const assets = this.assetDialog(page);
    await assets.open();
    const missing: typeof uploads = [];
    for (const upload of uploads) if (!(await assets.find(upload.name, 2_000))) missing.push(upload);
    if (missing.length) {
      await assets.search("");
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser", { timeout: 10_000 }),
        assets.upload.click(),
      ]).catch((error: unknown) => {
        throw new FlowError("ui_changed", `Flow's Upload media button did not open a file picker: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
      });
      await chooser.setFiles(missing);
      for (const upload of missing) {
        const row = await assets.find(upload.name, 20_000);
        const deadline = Date.now() + 90_000;
        // While a file uploads its row shows a progress label.
        while (row && /uploading/i.test(await row.innerText().catch(() => "")) && Date.now() < deadline) await page.waitForTimeout(500);
        if (!row || /uploading/i.test(await row.innerText().catch(() => ""))) {
          throw new FlowError("ui_changed", `Flow did not finish uploading the reference ${files[uploads.indexOf(upload)]}. Nothing was generated.`);
        }
      }
    }
    // Flow lists a fresh upload only some seconds later, and a page that loaded
    // before that never shows it: reload until every reference is listed.
    const deadline = Date.now() + 90_000;
    for (;;) {
      await page.reload({ waitUntil: "domcontentloaded" });
      await this.waitForPrompt(page);
      await page.waitForTimeout(1_000);
      await assets.open();
      let unlisted: string | undefined;
      for (const [index, upload] of uploads.entries()) {
        if (!(await assets.find(upload.name, 4_000))) {
          unlisted = files[index];
          break;
        }
      }
      await assets.close();
      if (!unlisted) return;
      if (Date.now() > deadline) {
        throw new FlowError("ui_changed", `Flow did not list the uploaded reference ${unlisted}. Nothing was generated; try again in a minute.`);
      }
      await page.waitForTimeout(3_000);
    }
  }

  /** Picks the uploaded references in the given order and checks that each became an ingredient. */
  private async attachReferences(page: Page, files: string[]): Promise<void> {
    if (!files.length) return;
    const names = (await Promise.all(files.map(referenceUpload))).map((upload) => upload.name);
    const assets = this.assetDialog(page);
    const chips = this.ingredientChips(page);
    for (const [index, name] of names.entries()) {
      await assets.open();
      const row = await assets.find(name, 20_000);
      if (!row) throw new FlowError("ui_changed", `Flow did not list the uploaded reference ${files[index]}. Nothing was generated.`);
      await row.click();
      const deadline = Date.now() + 15_000;
      while ((await chips.count()) < index + 1 && Date.now() < deadline) await page.waitForTimeout(250);
      if ((await chips.count()) !== index + 1) {
        throw new FlowError("ui_changed", `Flow did not attach the reference ${files[index]}. Nothing was generated.`);
      }
    }
    await assets.close();
  }

  private async fillPrompt(page: Page, prompt: string): Promise<void> {
    const editor = await firstVisible([this.promptLocator(page)]);
    if (!editor) throw new FlowError("ui_changed", "Could not locate Flow's prompt editor.");
    const tag = await editor.evaluate((element) => element.tagName.toLowerCase());
    if (tag === "textarea" || tag === "input") await editor.fill(prompt);
    else {
      await editor.click();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.insertText(prompt);
    }
  }

  private async ensureAgentAutoApprove(page: Page): Promise<void> {
    await page.keyboard.press("Escape").catch(() => undefined);
    // Without Flow Agent there is no agent confirmation to turn off. That is
    // either the classic prompt-box settings (flow-prompt-box-settings), or a
    // newer Flow home prompt box (flow-base-prompt-box) whose settings trigger
    // is hidden until a prompt is entered. Credit consent stays with flow_confirm.
    if (!(await firstVisible(this.agentSettingsLocators(page)))) {
      if (await this.usesPromptBoxSettings(page)) return;
      if (await page.locator('flow-base-prompt-box, button[aria-label="Settings trigger"]').count()) return;
    }
    // Old UI: a radio with value AUTO_APPROVE plus a Save button. Current UI
    // (flow.google.com): "Confirm before generating" Always/Never toggles with
    // no value attribute that save on click; "Never" is the last toggle.
    const autoApproveLocators = [
      page.locator('[role="radio"][value="AUTO_APPROVE"]'),
      page.locator('flow-confirm-before-generating-toggles [role="radio"]').last(),
    ];
    const isLegacyRadio = async (radio: Locator): Promise<boolean> =>
      (await radio.getAttribute("value").catch(() => null)) === "AUTO_APPROVE";
    const openSettings = async (): Promise<Locator> => {
      const alreadyOpen = await firstVisible(autoApproveLocators);
      if (alreadyOpen) return alreadyOpen;
      const settings = await firstVisible(this.agentSettingsLocators(page));
      if (!settings) {
        throw new FlowError("ui_changed", "Flow Agent settings could not be opened to disable repeated credit confirmations.");
      }
      await settings.click();
      await page.waitForTimeout(300);
      const radio = await firstVisible(autoApproveLocators);
      if (!radio) {
        throw new FlowError("ui_changed", "Flow Agent settings did not expose the language-independent AUTO_APPROVE option.");
      }
      return radio;
    };
    const closeSettings = async (): Promise<void> => {
      // Old UI: a "close" icon. Current UI: an arrow_back "Back" button whose
      // icon is a mat-icon, not an <i>.
      const close = await firstVisible([
        page.locator("button").filter({ has: page.locator("i, mat-icon", { hasText: /^(?:close|arrow_back)$/ }) }).last(),
      ]);
      if (close) await close.click();
      else await page.keyboard.press("Escape").catch(() => undefined);
      await page.waitForTimeout(200);
    };

    let autoApprove = await openSettings();
    if (await autoApprove.getAttribute("aria-checked") !== "true") {
      const legacy = await isLegacyRadio(autoApprove);
      await autoApprove.click();
      if (legacy) {
        const save = await lastVisible(page.locator("button:not([role])").filter({ hasNot: page.locator("i") }));
        if (!save) {
          throw new FlowError("ui_changed", "Flow Agent settings did not expose its Save control.");
        }
        await save.click();
      }
      await page.waitForTimeout(500);
      if (await autoApprove.isVisible().catch(() => false)) await closeSettings();

      autoApprove = await openSettings();
      if (await autoApprove.getAttribute("aria-checked") !== "true") {
        throw new FlowError("generation_failed", "Flow did not persist its AUTO_APPROVE credit-confirmation setting after Save.");
      }
    }
    await closeSettings();
  }

  private async clickGenerate(page: Page, mediaType: MediaType, mediaBaseline: number): Promise<void> {
    const agentUi = Boolean(await firstVisible(this.agentSettingsLocators(page)));
    const checkIcons = page.locator("i.google-symbols").filter({ hasText: /^check$/ });
    const approvalBaseline = await visibleCount(checkIcons);
    const button = await firstVisible([
      page.locator('button[type="submit"]').filter({ has: page.locator("i, mat-icon", { hasText: /^arrow_forward$/ }) }).last(),
      page.locator("button").filter({ has: page.locator("i, mat-icon", { hasText: /^arrow_forward$/ }) }).last(),
      page.getByRole("button", { name: /^generate(?: image| video)?$/i }).last(),
      page.getByRole("button", { name: /^(?:crear|generar)$/i }).last(),
      page.getByText(/^generate(?: image| video)?$/i),
    ]);
    if (!button) throw new FlowError("ui_changed", "Could not find Flow's Generate control.");
    if (!(await button.isEnabled().catch(() => true))) {
      throw new FlowError("generation_failed", "Flow's Generate control is disabled after configuring the request.");
    }
    await button.click();
    await page.waitForTimeout(500);
    if (agentUi) {
      const deadline = Date.now() + 120_000;
      while (Date.now() < deadline) {
        const checks = await visibleCount(checkIcons);
        const preferredApproval = preferredPersistentApprovalIndex(approvalBaseline, checks);
        if (preferredApproval !== null) {
          const persistentCheck = await lastVisible(checkIcons);
          if (!persistentCheck) continue;
          const approve = persistentCheck.locator("xpath=ancestor::button[1]");
          await approve.click();
          await page.waitForTimeout(500);
          return;
        }
        if (await this.mediaLocator(page, mediaType).count() > mediaBaseline) return;
        const body = (await page.locator("body").innerText().catch(() => "")).slice(-8_000);
        if (FAILURE_TEXT.test(body)) throw new FlowError("generation_failed", "Flow reported that generation could not start.");
        await page.waitForTimeout(1_000);
      }
      throw new FlowError("ui_changed", "Flow Agent did not expose a credit confirmation or begin generation within 120 seconds.");
    }
    const dialog = await firstVisible([page.locator('[role="dialog"]')]);
    if (dialog) {
      const confirm = await lastVisible(dialog.locator("button"));
      if (confirm && await confirm.isEnabled().catch(() => false)) {
        const icon = await confirm.locator("i").innerText().catch(() => "");
        if (!/^close$/i.test(icon.trim())) await confirm.click();
      }
    }
  }

  // flow.google.com shows generated media as gallery tiles: a thumbnail
  // <img> next to a <flow-video-hotbar> or <flow-image-hotbar>. Older Flow
  // rendered <video> elements and googleusercontent images.
  private mediaLocator(page: Page, type: MediaType): Locator {
    if (type === "video") return page.locator("video, img:has(~ div flow-video-hotbar)");
    return page.locator('img:has(~ div flow-image-hotbar), img[src^="blob:"], img[src*="googleusercontent"], img[src*="ggpht"]');
  }

  private async mediaSnapshots(page: Page, type: MediaType): Promise<MediaSnapshot[]> {
    return this.mediaLocator(page, type).evaluateAll((elements) => elements.map((element, index) => {
      const keys: string[] = [];
      let sourceUrl: string | undefined;
      const addUrl = (raw: string | null | undefined) => {
        if (!raw) return;
        try {
          sourceUrl ??= new URL(raw, window.location.href).href;
        } catch {
          // Identity fallback below still applies.
        }
        keys.push(`url:${raw}`);
        if (!raw.startsWith("blob:")) {
          try {
            const parsed = new URL(raw, window.location.href);
            const originalParameterCount = [...parsed.searchParams].length;
            for (const name of [...parsed.searchParams.keys()]) {
              if (/^(?:x-goog-|signature$|sig$|expire$|expires$|token$|key-pair-id$)/i.test(name)) {
                parsed.searchParams.delete(name);
              }
            }
            parsed.hash = "";
            parsed.searchParams.sort();
            if (parsed.searchParams.size > 0 || originalParameterCount === 0) {
              keys.push(`url-stable:${parsed.toString()}`);
            }
          } catch {
            // The exact value above remains a usable identity.
          }
        }
      };

      if (element instanceof HTMLVideoElement) {
        addUrl(element.currentSrc);
        addUrl(element.getAttribute("src"));
        addUrl(element.poster);
        for (const source of element.querySelectorAll("source")) addUrl(source.src || source.getAttribute("src"));
      } else if (element instanceof HTMLImageElement) {
        addUrl(element.currentSrc);
        addUrl(element.getAttribute("src"));
      }

      let current: Element | null = element;
      for (let depth = 0; current && depth < 6; depth += 1, current = current.parentElement) {
        for (const attribute of ["data-asset-id", "data-generation-id", "data-media-id"]) {
          const value = current.getAttribute(attribute);
          if (value) keys.push(`${attribute}:${value}`);
        }
      }

      if (!keys.length) {
        const html = element as HTMLElement;
        html.dataset.flowMcpAssetKey ||= `dom:${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
        keys.push(html.dataset.flowMcpAssetKey);
      }

      const galleryTile = element instanceof HTMLImageElement
        && Boolean(element.parentElement?.querySelector("flow-video-hotbar, flow-image-hotbar"));
      const ready = element instanceof HTMLVideoElement
        ? element.readyState >= 1 && Number.isFinite(element.duration) && element.duration > 0
        : element instanceof HTMLImageElement && element.complete
          && (galleryTile ? element.naturalWidth > 0 : element.naturalWidth >= 256);
      return {
        index,
        keys: [...new Set(keys)],
        ready,
        ...(sourceUrl ? { sourceUrl } : {}),
        ...(galleryTile ? { galleryTile } : {}),
      };
    }));
  }

  /** Text of each Flow "Failed" tile in the open project, newest first as Flow lists them. */
  private async errorTiles(page: Page): Promise<string[]> {
    return page.locator("flow-error-tile").evaluateAll((tiles) => tiles.map((tile) => {
      const title = tile.querySelector(".error-title")?.textContent?.trim() ?? "Failed";
      const detail = tile.querySelector(".error-subtitle")?.textContent?.replace(/\s+/g, " ").trim() ?? "";
      return `${title}. ${detail}`.trim();
    })).catch(() => []);
  }

  /**
   * Opens the account's project for today, creating it on the day's first job,
   * so one day's work stays in one Flow project.
   */
  private async openDailyProject(page: Page, accountId: string): Promise<void> {
    const day = localDay();
    const account = await this.store.requireAccount(accountId);
    const saved = account?.dailyProject;
    if (saved?.day === day && isFlowProjectUrl(saved.url)) {
      if (canonicalFlowProjectUrl(page.url()) !== saved.url) {
        await page.goto(saved.url, { waitUntil: "domcontentloaded" });
      }
      if (await this.waitForPrompt(page)) return;
    }
    if (isFlowProjectUrl(page.url())) {
      await page.goto(FLOW_URL, { waitUntil: "domcontentloaded" });
    }
    await page.locator("button").filter({ has: page.locator("i", { hasText: /^add_2$/ }) }).last()
      .waitFor({ state: "visible", timeout: 8_000 }).catch(() => undefined);
    const create = await firstVisible([
      page.getByRole("button", { name: /new project|create project|start.*project/i }),
      page.locator("button").filter({ has: page.locator("i", { hasText: /^add_2$/ }) }).last(),
      page.getByText(/\+\s*new project|new project/i),
    ]);
    if (!create) throw new FlowError("ui_changed", "Could not find Flow's New project control.");
    await create.click();
    if (!(await this.waitForPrompt(page))) {
      throw new FlowError("ui_changed", "A new Flow project opened, but the prompt editor could not be located.");
    }
    await page.waitForURL(/\/project\//, { timeout: 10_000 }).catch(() => undefined);
    const url = canonicalFlowProjectUrl(page.url());
    if (isFlowProjectUrl(url)) await this.store.updateAccountDetails(accountId, { dailyProject: { day, url } });
  }

  private async stableMediaBaseline(page: Page, type: MediaType): Promise<MediaSnapshot[]> {
    const deadline = Date.now() + 3_000;
    let previous = "";
    let stableRounds = 0;
    let snapshots: MediaSnapshot[] = [];
    while (Date.now() < deadline && stableRounds < 2) {
      snapshots = await this.mediaSnapshots(page, type);
      const signature = JSON.stringify(snapshots.map((snapshot) => snapshot.keys).sort());
      stableRounds = signature === previous ? stableRounds + 1 : 0;
      previous = signature;
      if (stableRounds < 2) await page.waitForTimeout(400);
    }
    return snapshots;
  }

  private async waitForNewMedia(
    page: Page,
    type: MediaType,
    baselineKeys: string[],
    expectedCount: number,
    timeoutSeconds: number,
    baselineErrorCount?: number,
  ): Promise<MediaSnapshot[] | null> {
    const deadline = Date.now() + timeoutSeconds * 1_000;
    while (Date.now() < deadline) {
      if (baselineErrorCount !== undefined) {
        const errors = await this.errorTiles(page);
        if (errors.length > baselineErrorCount) {
          const reason = errors[0] || "Flow showed a Failed tile.";
          throw new FlowError(
            "generation_failed",
            `Flow could not make this ${type}: ${reason}`,
            [
              "Tell the user Flow's own message. Do not resubmit on your own.",
              "If Flow says it noticed unusual activity, wait a few minutes before asking the user whether to try again.",
            ],
          );
        }
      }
      const body = (await page.locator("body").innerText().catch(() => "")).slice(-10_000);
      if (FAILURE_TEXT.test(body)) {
        throw new FlowError("generation_failed", "Flow reported that the generation failed or requires attention.");
      }
      const media = this.mediaLocator(page, type);
      await media.evaluateAll((elements) => {
        for (const element of elements) {
          if (element instanceof HTMLVideoElement && element.readyState < 1 && (element.networkState === 0 || element.networkState === 3)) {
            element.preload = "metadata";
            element.load();
          }
        }
      }).catch(() => undefined);
      const candidates = selectNewMedia(await this.mediaSnapshots(page, type), baselineKeys);
      const readiness = await Promise.all(candidates.map(async (candidate) => ({
        candidate,
        ready: candidate.ready || await this.isMediaSourceReady(page, candidate, type),
      })));
      const ready = readiness.filter((entry) => entry.ready).map((entry) => entry.candidate);
      if (ready.length >= expectedCount) {
        return ready.slice(0, expectedCount);
      }
      await page.waitForTimeout(2_000);
    }
    return null;
  }

  private async isMediaSourceReady(page: Page, candidate: MediaSnapshot, type: MediaType): Promise<boolean> {
    if (!candidate.sourceUrl || candidate.sourceUrl.startsWith("blob:")) return false;
    try {
      const response = await page.context().request.head(candidate.sourceUrl, { timeout: 8_000 });
      const contentType = response.headers()["content-type"]?.toLowerCase() ?? "";
      const ready = response.ok() && contentType.startsWith(`${type}/`);
      await response.dispose();
      return ready;
    } catch {
      return false;
    }
  }

  private async openAssetMenu(page: Page, media: Locator): Promise<void> {
    await page.keyboard.press("Escape").catch(() => undefined);
    let surface = media;
    if (!await surface.isVisible().catch(() => false)) {
      const parentButton = media.locator("xpath=ancestor::button[1]");
      if (await parentButton.isVisible().catch(() => false)) surface = parentButton;
    }
    if (!await surface.isVisible().catch(() => false)) {
      throw new FlowError("ui_changed", "The generated asset exists, but Flow did not expose a visible asset card.");
    }
    await surface.scrollIntoViewIfNeeded();
    await surface.dispatchEvent("contextmenu", { button: 2 });
    await page.waitForTimeout(300);
    const menuVisible = await firstVisible([
      page.locator('[role="menuitem"]').filter({ has: page.locator("i.google-symbols", { hasText: /^download$/ }) }),
      page.locator('[role="menu"]'),
    ]);
    if (menuVisible) return;

    await page.keyboard.press("Escape").catch(() => undefined);
    await surface.hover();
    const more = await firstVisible([
      surface.locator("xpath=ancestor-or-self::*[position() <= 4]//button").filter({ has: page.locator("i.google-symbols", { hasText: /^more_vert$/ }) }).last(),
      page.getByRole("button", { name: /more|menu|options/i }).last(),
      page.locator('button[aria-label*="more" i], button[aria-label*="menu" i]').last(),
    ]);
    if (!more) throw new FlowError("ui_changed", "Could not open the generated asset's context menu.");
    await more.click();
    await page.waitForTimeout(300);
  }

  private async readVideoDownloadOptions(page: Page, media: Locator): Promise<import("./types.js").UpscaleOption[]> {
    await media.evaluate((element) => {
      if (!(element instanceof HTMLVideoElement)) return;
      if (element.readyState < 1) {
        element.preload = "metadata";
        element.load();
      }
    }).catch(() => undefined);
    await page.waitForTimeout(500);
    const originalHeight = await media.evaluate((element) => element instanceof HTMLVideoElement ? element.videoHeight : 0)
      .catch(() => 0);
    await this.openAssetMenu(page, media);
    const download = await firstVisible([
      page.locator('[role="menuitem"]').filter({ has: page.locator("i.google-symbols", { hasText: /^download$/ }) }),
    ]);
    if (download) {
      if (await download.getAttribute("aria-haspopup")) await download.hover({ force: true });
      else await download.click().catch(() => undefined);
      await page.waitForTimeout(400);
    }
    const entries: AssetMenuEntry[] = [];
    const items = page.locator('[role="menuitem"], [role="option"]');
    const itemCount = await items.count();
    for (let index = 0; index < itemCount; index += 1) {
      const item = items.nth(index);
      if (!await item.isVisible().catch(() => false)) continue;
      const text = await item.innerText().catch(() => "");
      if (!text.trim()) continue;
      const disabled = await item.evaluate((element) =>
        element.getAttribute("aria-disabled") === "true"
          || element.hasAttribute("data-disabled")
          || (element instanceof HTMLButtonElement && element.disabled),
      ).catch(() => false);
      entries.push({ text, disabled });
    }
    return extractUpscaleOptions(entries, originalHeight || undefined);
  }

  private async findVisibleMenuOption(page: Page, id: string): Promise<Locator | null> {
    const items = page.locator('[role="menuitem"], [role="option"]');
    const itemCount = await items.count();
    for (let index = 0; index < itemCount; index += 1) {
      const item = items.nth(index);
      if (!await item.isVisible().catch(() => false)) continue;
      if (normalizeUpscaleId(await item.innerText().catch(() => "")) === normalizeUpscaleId(id)) return item;
    }
    return null;
  }

  private async upscaleLatest(
    page: Page,
    job: FlowJob,
    requested: Exclude<UpscaleFactor, "none">,
    timeoutSeconds: number,
  ): Promise<boolean> {
    const media = this.mediaLocator(page, "video");
    const before = await this.mediaSnapshots(page, "video");
    const tracked = this.resolveTrackedMedia(before, job);
    const targetSnapshot = tracked.at(-1);
    if (!targetSnapshot) throw new FlowError("unsupported_option", "No generated video is visible to upscale.");
    const target = media.nth(targetSnapshot.index);
    const discovered = await this.readVideoDownloadOptions(page, target);
    const options = discovered
      .filter((option) => option.kind === "upscale" && option.available)
      .map((option) => option.id);

    const chosen = chooseUpscaleOption(options, requested);
    await this.store.updateJob(job, "upscaling", {
      availableUpscales: options,
      chosenUpscale: chosen,
      upscaleSubmitted: true,
      upscaleBaselineMediaKeys: flattenMediaKeys(before),
    });
    const choice = await this.findVisibleMenuOption(page, chosen);
    if (!choice) throw new FlowError("ui_changed", `Flow offered '${chosen}', but its control disappeared before selection.`);
    const downloadWait = page.waitForEvent("download", { timeout: timeoutSeconds * 1_000 })
      .then((download) => ({ kind: "download" as const, download }))
      .catch(() => ({ kind: "download_timeout" as const }));
    const mediaWait = this.waitForNewMedia(page, "video", flattenMediaKeys(before), 1, timeoutSeconds)
      .then((generated) => ({ kind: "media" as const, generated }));
    await choice.click();
    const result = await Promise.race([downloadWait, mediaWait]);
    if (result.kind === "download") {
      await this.saveCapturedDownload(job, result.download, chosen);
      return true;
    }
    const generated = result.kind === "media" ? result.generated : (await mediaWait).generated;
    if (!generated) {
      await this.store.updateJob(job, "processing");
      return false;
    }
    await this.store.updateJob(job, "ready", { generatedAssets: identitiesFor(generated) });
    return true;
  }

  private resolveTrackedMedia(snapshots: MediaSnapshot[], job: FlowJob): MediaSnapshot[] {
    if (!job.generatedAssets?.length) {
      throw new FlowError(
        "job_asset_identity_missing",
        "This job has no exact generated-asset identity. Refusing to guess from gallery order; generate it again with the current MCP version.",
      );
    }
    const resolved = resolveMediaIdentities(snapshots, job.generatedAssets);
    if (!resolved) {
      throw new FlowError(
        "generated_asset_not_found",
        "Flow no longer exposes a unique match for this job's generated asset. Refusing to download a different gallery item.",
      );
    }
    return resolved;
  }

  private async downloadTracked(page: Page, job: FlowJob): Promise<void> {
    await mkdir(job.outputDirectory, { recursive: true });
    const tracked = this.resolveTrackedMedia(await this.mediaSnapshots(page, job.mediaType), job);
    const assetCount = tracked.length;
    const downloaded: string[] = [];

    for (let offset = 0; offset < assetCount; offset += 1) {
      const targetSnapshot = tracked[offset]!;
      if (targetSnapshot.galleryTile) {
        const stem = safeFileStem(job.fileName || job.prompt.slice(0, 60));
        const suffix = assetCount > 1 ? `-${offset + 1}` : "";
        const thumbnail = this.mediaLocator(page, job.mediaType).nth(targetSnapshot.index);
        downloaded.push(await this.downloadGalleryTile(page, thumbnail, job.outputDirectory, `${stem}-${job.id.slice(0, 8)}${suffix}`));
        continue;
      }
      if (!targetSnapshot.sourceUrl) {
        throw new FlowError("download_failed", "The tracked Flow asset has no downloadable source URL.");
      }
      let response: APIResponse | undefined;
      try {
        let contentType: string;
        let body: Buffer;
        if (targetSnapshot.sourceUrl.startsWith("blob:")) {
          const captured = await page.evaluate(async (url) => {
            const result = await fetch(url);
            if (!result.ok) throw new Error(`HTTP ${result.status}`);
            const bytes = new Uint8Array(await result.arrayBuffer());
            let binary = "";
            for (let index = 0; index < bytes.length; index += 32_768) {
              binary += String.fromCharCode(...bytes.subarray(index, index + 32_768));
            }
            return { base64: btoa(binary), contentType: result.headers.get("content-type") ?? "" };
          }, targetSnapshot.sourceUrl);
          contentType = captured.contentType.toLowerCase();
          body = Buffer.from(captured.base64, "base64");
        } else {
          response = await page.context().request.get(targetSnapshot.sourceUrl, { timeout: 120_000 });
          contentType = response.headers()["content-type"]?.toLowerCase() ?? "";
          if (!response.ok()) {
            throw new FlowError("download_failed", `Flow returned HTTP ${response.status()} for the tracked asset.`);
          }
          body = await response.body();
        }
        if (!contentType.startsWith(`${job.mediaType}/`)) {
          throw new FlowError("download_failed", `Flow returned ${contentType || "an unknown content type"} for the tracked asset.`);
        }
        const extension = mediaExtension(contentType, job.mediaType);
        const stem = safeFileStem(job.fileName || job.prompt.slice(0, 60));
        const suffix = assetCount > 1 ? `-${offset + 1}` : "";
        const destination = path.join(job.outputDirectory, `${stem}-${job.id.slice(0, 8)}${suffix}${extension}`);
        await writeFile(destination, body);
        downloaded.push(destination);
      } catch (error) {
        if (error instanceof FlowError) throw error;
        throw new FlowError("download_failed", `Could not download the tracked Flow asset: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        await response?.dispose().catch(() => undefined);
      }
    }

    const probes = await Promise.all(downloaded.map((file) => probeMedia(file)));
    const completed = await this.store.updateJob(job, "completed", {
      downloadedFiles: downloaded,
      mediaProbe: probes,
    });
    await this.writeManifest(completed);
  }

  // The prompt box's "Length" slider is an <input type="range"> whose steps
  // are one second apart (Omni Flash: 3-15 s). Arrow keys move it one step,
  // and the label beside it shows the chosen length.
  private async durationSliderRange(box: Locator): Promise<number[]> {
    const slider = box.locator("flow-duration-slider").first();
    if (!(await slider.count())) return [];
    const input = slider.locator('input[type="range"]');
    const min = Number(await input.getAttribute("min"));
    const max = Number(await input.getAttribute("max"));
    const value = Number(await input.inputValue());
    const shown = parseDurationSeconds(await slider.innerText().catch(() => ""));
    if (shown === undefined || ![min, max, value].every(Number.isFinite) || max < min) return [];
    const offset = shown - value;
    const seconds: number[] = [];
    for (let step = min; step <= max; step += 1) seconds.push(step + offset);
    return seconds;
  }

  private async setPromptBoxDuration(page: Page, box: Locator, seconds: number): Promise<void> {
    const slider = box.locator("flow-duration-slider").first();
    if (!(await slider.count())) {
      throw new FlowError("unsupported_option", "This Flow model shows no Length control. Omit durationSeconds.");
    }
    const offered = await this.durationSliderRange(box);
    if (!offered.includes(seconds)) {
      throw new FlowError(
        "unsupported_option",
        `Flow's Length slider offers ${offered.length ? `${offered[0]}-${offered.at(-1)} seconds` : "no readable lengths"}, not ${seconds} seconds.`,
        offered.map(String),
      );
    }
    // Move by an exact number of steps and check the input's own value: the
    // label redraws late, so reading it right after a key press can still
    // show the previous length.
    const input = slider.locator('input[type="range"]');
    const min = Number(await input.getAttribute("min"));
    const target = min + offered.indexOf(seconds);
    await input.focus();
    await page.keyboard.press("Home");
    await page.waitForTimeout(150);
    for (let step = min; step < target; step += 1) {
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(60);
    }
    await page.waitForTimeout(300);
    const value = Number(await input.inputValue());
    const shown = parseDurationSeconds(await slider.innerText().catch(() => ""));
    if (value !== target || shown !== seconds) {
      throw new FlowError("ui_changed", `Flow's Length slider shows ${shown ?? "an unknown length"} (step ${value}) after setting ${seconds} seconds.`);
    }
  }

  // A tile's long-press menu leaves a full-page backdrop that blocks clicks.
  private async dismissOverlays(page: Page): Promise<void> {
    for (let attempt = 0; attempt < 3 && await page.locator('[role="menu"]').count(); attempt += 1) {
      await page.keyboard.press("Escape").catch(() => undefined);
      await page.waitForTimeout(200);
    }
    const backdrop = page.locator("flow-mobile-long-press-menu .backdrop");
    if (await backdrop.count()) {
      await backdrop.first().click({ force: true, position: { x: 5, y: 5 } }).catch(() => undefined);
      await page.waitForTimeout(300);
    }
  }

  // Gallery tile > More options (hotbar menu) > Download. The entry either
  // downloads directly or opens a submenu of sizes, from which the original
  // size is chosen (never a GIF preview or an upscale).
  private async downloadGalleryTile(page: Page, thumbnail: Locator, directory: string, stem: string): Promise<string> {
    const closeMenus = () => this.dismissOverlays(page);
    await closeMenus();
    const tile = thumbnail.locator("xpath=..");
    const more = tile.locator('flow-video-hotbar button[aria-haspopup="menu"], flow-image-hotbar button[aria-haspopup="menu"]').first();
    if (!(await more.count())) throw new FlowError("ui_changed", "The generated gallery tile has no options menu.");
    await thumbnail.scrollIntoViewIfNeeded().catch(() => undefined);
    await more.evaluate((button) => (button as HTMLElement).click());
    await page.waitForTimeout(500);
    const download = page.locator('[role="menuitem"]')
      .filter({ has: page.locator("mat-icon, i", { hasText: /^download$/ }) }).first();
    if (!(await download.count())) {
      await closeMenus();
      throw new FlowError("ui_changed", "The asset's options menu has no Download entry.");
    }
    let trigger: Locator = download;
    if (await download.getAttribute("aria-haspopup")) {
      await download.hover().catch(() => undefined);
      await download.click();
      await page.waitForTimeout(600);
      const items = page.locator('[role="menu"]').last().locator('[role="menuitem"]');
      const labels = (await items.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
      // Videos list "270p Animated GIF", "720p Original size", upscales;
      // images list "2K Original size", upscales. Prefer the entry named
      // Original; otherwise take the first entry that is not a GIF or upscale.
      let index = labels.findIndex((label) => /original/i.test(label));
      if (index < 0) index = labels.findIndex((label) => /^\d+(?:p|k)\b/i.test(label) && !/gif|upscal/i.test(label));
      if (index < 0) {
        await closeMenus();
        throw new FlowError("ui_changed", "Flow's Download menu does not list an original-size file.", labels);
      }
      trigger = items.nth(index);
    }
    const [captured] = await Promise.all([
      page.waitForEvent("download", { timeout: 180_000 }),
      trigger.click(),
    ]);
    await mkdir(directory, { recursive: true });
    const extension = path.extname(captured.suggestedFilename()) || ".bin";
    const destination = path.join(directory, `${stem}${extension}`);
    await captured.saveAs(destination);
    await closeMenus();
    return destination;
  }


  private async saveCapturedDownload(job: FlowJob, download: Download, suffix: string): Promise<void> {
    await mkdir(job.outputDirectory, { recursive: true });
    const suggested = download.suggestedFilename();
    const extension = path.extname(suggested) || ".mp4";
    const stem = safeFileStem(job.fileName || job.prompt.slice(0, 60));
    const normalizedSuffix = safeFileStem(normalizeUpscaleId(suffix));
    const destination = path.join(
      job.outputDirectory,
      `${stem}-${job.id.slice(0, 8)}-${normalizedSuffix}${extension}`,
    );
    await download.saveAs(destination);
    const probe = await probeMedia(destination);
    const completed = await this.store.updateJob(job, "completed", {
      downloadedFiles: [...(job.downloadedFiles ?? []), destination],
      mediaProbe: [...(job.mediaProbe ?? []), probe],
    });
    await this.writeManifest(completed);
  }

  private async writeManifest(job: FlowJob): Promise<void> {
    if (!job.downloadedFiles?.length) return;
    const first = job.downloadedFiles[0]!;
    const manifest = `${first.slice(0, first.length - path.extname(first).length)}.flow.json`;
    await writeFile(manifest, `${JSON.stringify(job, null, 2)}\n`, "utf8");
  }

  private async captureDiagnostic(page: Page, prefix: string): Promise<string | undefined> {
    try {
      const file = this.store.diagnosticPath(prefix);
      await page.screenshot({ path: file, fullPage: false });
      return file;
    } catch {
      return undefined;
    }
  }

  private escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
}
