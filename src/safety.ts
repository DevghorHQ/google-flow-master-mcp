// Flow Master safety layer: every credit-spending action must first be prepared
// (no credits, no browser), then confirmed once, inside per-account limits.
// Idea of prepare -> confirm and credit budgets adapted from Mitanshp5/Google-Flow_MCP (MIT).
// Idea of one explicit approval per charge and cost reporting adapted from abdureda1999-ai/google-flow-mcp (MIT).
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { FlowError } from "./errors.js";
import type { GenerationRequest, MediaType } from "./types.js";

export type SpendKind = "generate" | "upscale";

/** null = no daily count limit: the account's own Flow credits are the only limit. */
export interface AccountLimits {
  /** Max video generations (each output counts) per local calendar day. */
  videosPerDay: number | null;
  /** Max image generations (each output counts) per local calendar day. */
  imagesPerDay: number | null;
  /** Max upscales per local calendar day. */
  upscalesPerDay: number | null;
  /** Optional cap on estimated credits per day; null = no credit cap. */
  creditsPerDay: number | null;
}

export interface SafetyPolicy {
  version: 1;
  /** Highest `outputs` value a single request may ask for. */
  maxOutputsPerRequest: number;
  /** Minutes a preparation stays valid before it must be prepared again. */
  preparationTtlMinutes: number;
  /** Minutes in which an identical confirmed request is treated as a duplicate. */
  duplicateWindowMinutes: number;
  /** Default limits for every account. */
  defaultLimits: AccountLimits;
  /** Per-account overrides, keyed by local accountId. */
  accounts: Record<string, Partial<AccountLimits>>;
  /**
   * Your own estimate of Flow credits per output, keyed by normalized model ID
   * (e.g. "veo-3-1-fast"). Use "default-video" / "default-image" / "upscale" as fallbacks.
   * Only used for the optional creditsPerDay cap and for reporting.
   */
  estimatedCredits: Record<string, number>;
}

export const DEFAULT_POLICY: SafetyPolicy = {
  version: 1,
  maxOutputsPerRequest: 2,
  preparationTtlMinutes: 30,
  duplicateWindowMinutes: 10,
  defaultLimits: { videosPerDay: 10, imagesPerDay: 30, upscalesPerDay: 10, creditsPerDay: null },
  accounts: {},
  estimatedCredits: {},
};

export interface Preparation {
  id: string;
  kind: SpendKind;
  accountId: string;
  mediaType: MediaType;
  request?: GenerationRequest;
  upscale?: { jobId: string; factor: string; timeoutSeconds: number };
  fingerprint: string;
  estimatedCredits: number | null;
  createdAt: string;
  expiresAt: string;
  confirmedAt?: string;
  jobId?: string;
}

export interface LedgerEntry {
  at: string;
  day: string;
  accountId: string;
  kind: SpendKind;
  mediaType: MediaType;
  units: number;
  model?: string;
  estimatedCredits: number | null;
  preparationId: string;
  jobId?: string;
  fingerprint: string;
  /** True for an entry that cancels an earlier spend that never reached Flow. */
  refund?: boolean;
}

/** Error codes that can only happen before Flow's Generate control is clicked. */
export const PRE_SUBMIT_ERROR_CODES = new Set(["login_required", "flow_access_unavailable", "browser_error", "unsupported_option", "validation_error", "account_not_found", "project_not_found"]);

export interface UsageSummary {
  accountId: string;
  day: string;
  used: { videos: number; images: number; upscales: number; estimatedCredits: number };
  limits: AccountLimits;
  /** null = no limit. */
  remaining: { videos: number | null; images: number | null; upscales: number | null; estimatedCredits: number | null };
}

export function localDay(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function fingerprintOf(parts: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24);
}

export function requestFingerprint(request: GenerationRequest): string {
  return fingerprintOf({
    a: request.accountId,
    t: request.mediaType,
    p: request.prompt.trim().replace(/\s+/g, " ").toLowerCase(),
    m: request.model ?? "ui-default",
    r: request.aspectRatio ?? "ui-default",
    d: request.durationSeconds ?? null,
    k: request.thinkingLevel ?? null,
    o: request.outputs,
    f: [...request.referenceFiles].sort(),
  });
}

export function mergePolicy(raw: unknown): SafetyPolicy {
  const input = (raw && typeof raw === "object" ? raw : {}) as Partial<SafetyPolicy>;
  const num = (value: unknown, fallback: number, min: number, max: number): number =>
    typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;
  // Only an explicit null lifts a limit; a missing or invalid value keeps the base.
  const perDay = (value: unknown, base: number | null, max: number): number | null =>
    value === null || (base === null && !Number.isFinite(value)) ? null : num(value, base ?? 0, 0, max);
  const limits = (value: Partial<AccountLimits> | undefined, base: AccountLimits): AccountLimits => ({
    videosPerDay: perDay(value?.videosPerDay, base.videosPerDay, 1000),
    imagesPerDay: perDay(value?.imagesPerDay, base.imagesPerDay, 5000),
    upscalesPerDay: perDay(value?.upscalesPerDay, base.upscalesPerDay, 1000),
    creditsPerDay: value?.creditsPerDay === null || value?.creditsPerDay === undefined
      ? base.creditsPerDay
      : num(value.creditsPerDay, 0, 0, 1_000_000),
  });
  const defaultLimits = limits(input.defaultLimits, DEFAULT_POLICY.defaultLimits);
  const accounts: Record<string, Partial<AccountLimits>> = {};
  for (const [id, value] of Object.entries(input.accounts ?? {})) {
    if (/^[a-z0-9][a-z0-9_-]{0,47}$/.test(id)) accounts[id] = limits(value, defaultLimits);
  }
  const estimatedCredits: Record<string, number> = {};
  for (const [id, value] of Object.entries(input.estimatedCredits ?? {})) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) estimatedCredits[id] = value;
  }
  return {
    version: 1,
    maxOutputsPerRequest: num(input.maxOutputsPerRequest, DEFAULT_POLICY.maxOutputsPerRequest, 1, 4),
    preparationTtlMinutes: num(input.preparationTtlMinutes, DEFAULT_POLICY.preparationTtlMinutes, 1, 24 * 60),
    duplicateWindowMinutes: num(input.duplicateWindowMinutes, DEFAULT_POLICY.duplicateWindowMinutes, 0, 24 * 60),
    defaultLimits,
    accounts,
    estimatedCredits,
  };
}

export function limitsFor(policy: SafetyPolicy, accountId: string): AccountLimits {
  return { ...policy.defaultLimits, ...(policy.accounts[accountId] ?? {}) };
}

export function estimateCredits(policy: SafetyPolicy, kind: SpendKind, mediaType: MediaType, model: string | undefined, units: number): number | null {
  const table = policy.estimatedCredits;
  const perUnit = kind === "upscale"
    ? table.upscale
    : (model ? table[model] : undefined) ?? table[mediaType === "video" ? "default-video" : "default-image"];
  return perUnit === undefined ? null : perUnit * units;
}

export function summarize(entries: LedgerEntry[], policy: SafetyPolicy, accountId: string, day = localDay()): UsageSummary {
  const mine = entries.filter((entry) => entry.accountId === accountId && entry.day === day);
  const used = { videos: 0, images: 0, upscales: 0, estimatedCredits: 0 };
  for (const entry of mine) {
    if (entry.refund) {
      if (entry.kind === "upscale") used.upscales -= entry.units;
      else if (entry.mediaType === "video") used.videos -= entry.units;
      else used.images -= entry.units;
      used.estimatedCredits -= entry.estimatedCredits ?? 0;
      continue;
    }
    if (entry.kind === "upscale") used.upscales += entry.units;
    else if (entry.mediaType === "video") used.videos += entry.units;
    else used.images += entry.units;
    used.estimatedCredits += entry.estimatedCredits ?? 0;
  }
  const limits = limitsFor(policy, accountId);
  const left = (limit: number | null, spent: number): number | null => limit === null ? null : Math.max(0, limit - spent);
  return {
    accountId,
    day,
    used,
    limits,
    remaining: {
      videos: left(limits.videosPerDay, used.videos),
      images: left(limits.imagesPerDay, used.images),
      upscales: left(limits.upscalesPerDay, used.upscales),
      estimatedCredits: left(limits.creditsPerDay, used.estimatedCredits),
    },
  };
}

/** Throws budget_exceeded when the planned spend would go over today's limits. */
export function assertWithinBudget(summary: UsageSummary, kind: SpendKind, mediaType: MediaType, units: number, credits: number | null): void {
  const over = (what: string, left: number): never => {
    throw new FlowError("budget_exceeded", `Daily ${what} limit for account '${summary.accountId}' would be exceeded (left today: ${left}, requested: ${units}).`, [
      "Wait until tomorrow, or raise the limit yourself by editing policy.json (flow_get_policy shows its path).",
      "The assistant must not edit policy.json on its own.",
    ]);
  };
  const [what, left] = kind === "upscale" ? ["upscale", summary.remaining.upscales] as const
    : mediaType === "video" ? ["video", summary.remaining.videos] as const
    : ["image", summary.remaining.images] as const;
  if (left !== null && units > left) over(what, left);
  if (summary.remaining.estimatedCredits !== null && credits !== null && credits > summary.remaining.estimatedCredits) {
    throw new FlowError("budget_exceeded", `Estimated credits (${credits}) exceed what is left of today's credit cap for '${summary.accountId}' (${summary.remaining.estimatedCredits}).`);
  }
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

async function atomicWriteJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, file);
}

export class SafetyGate {
  readonly policyFile: string;
  readonly ledgerFile: string;
  readonly preparationsDir: string;
  private tail: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.policyFile = path.join(dataDir, "policy.json");
    this.ledgerFile = path.join(dataDir, "ledger.jsonl");
    this.preparationsDir = path.join(dataDir, "preparations");
  }

  async initialize(): Promise<void> {
    await mkdir(this.preparationsDir, { recursive: true });
    const existing = await readJson<unknown>(this.policyFile, null);
    if (existing === null) await atomicWriteJson(this.policyFile, DEFAULT_POLICY);
  }

  /** Policy is read from disk on every call, so the user's edits apply at once. Never written by tools. */
  async policy(): Promise<SafetyPolicy> {
    return mergePolicy(await readJson<unknown>(this.policyFile, DEFAULT_POLICY));
  }

  async ledger(): Promise<LedgerEntry[]> {
    let text = "";
    try {
      text = await readFile(this.ledgerFile, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return text.split("\n").filter(Boolean).flatMap((line) => {
      try {
        return [JSON.parse(line) as LedgerEntry];
      } catch {
        return [];
      }
    });
  }

  async usage(accountId: string): Promise<UsageSummary> {
    return summarize(await this.ledger(), await this.policy(), accountId);
  }

  async prepareGeneration(request: GenerationRequest): Promise<{ preparation: Preparation; usage: UsageSummary }> {
    const policy = await this.policy();
    if (request.outputs > policy.maxOutputsPerRequest) {
      throw new FlowError("budget_exceeded", `outputs=${request.outputs} is above maxOutputsPerRequest=${policy.maxOutputsPerRequest} in policy.json.`);
    }
    const credits = estimateCredits(policy, "generate", request.mediaType, request.model, request.outputs);
    const usage = summarize(await this.ledger(), policy, request.accountId);
    assertWithinBudget(usage, "generate", request.mediaType, request.outputs, credits);
    const preparation = this.newPreparation(policy, {
      kind: "generate",
      accountId: request.accountId,
      mediaType: request.mediaType,
      request,
      fingerprint: requestFingerprint(request),
      estimatedCredits: credits,
    });
    await atomicWriteJson(this.preparationFile(preparation.id), preparation);
    return { preparation, usage };
  }

  async prepareUpscale(accountId: string, jobId: string, factor: string, timeoutSeconds: number): Promise<{ preparation: Preparation; usage: UsageSummary }> {
    const policy = await this.policy();
    const credits = estimateCredits(policy, "upscale", "video", undefined, 1);
    const usage = summarize(await this.ledger(), policy, accountId);
    assertWithinBudget(usage, "upscale", "video", 1, credits);
    const preparation = this.newPreparation(policy, {
      kind: "upscale",
      accountId,
      mediaType: "video",
      upscale: { jobId, factor, timeoutSeconds },
      fingerprint: fingerprintOf({ a: accountId, u: jobId, f: factor }),
      estimatedCredits: credits,
    });
    await atomicWriteJson(this.preparationFile(preparation.id), preparation);
    return { preparation, usage };
  }

  /**
   * Claims a preparation exactly once and records the spend in the ledger BEFORE the
   * browser is touched, so a crash can never lead to an unrecorded or repeated charge.
   * Returns the preparation; `alreadyConfirmed` means a previous confirm already ran.
   */
  async claim(preparationId: string, allowDuplicate: boolean): Promise<{ preparation: Preparation; alreadyConfirmed: boolean }> {
    return this.exclusive(async () => {
      if (!/^[0-9a-f-]{36}$/i.test(preparationId)) {
        throw new FlowError("preparation_invalid", "preparationId must be the UUID returned by a flow_prepare_* tool.");
      }
      const preparation = await readJson<Preparation | null>(this.preparationFile(preparationId), null);
      if (!preparation) throw new FlowError("preparation_invalid", `Preparation '${preparationId}' was not found. Prepare the request again.`);
      if (preparation.confirmedAt) return { preparation, alreadyConfirmed: true };
      if (Date.parse(preparation.expiresAt) < Date.now()) {
        throw new FlowError("preparation_invalid", "This preparation has expired. Prepare it again so the user sees the current limits.");
      }
      const policy = await this.policy();
      const entries = await this.ledger();
      if (!allowDuplicate && policy.duplicateWindowMinutes > 0) {
        const since = Date.now() - policy.duplicateWindowMinutes * 60_000;
        const refunded = new Set(entries.filter((entry) => entry.refund).map((entry) => entry.preparationId));
        const twin = entries.find((entry) => !entry.refund && !refunded.has(entry.preparationId) && entry.fingerprint === preparation.fingerprint && Date.parse(entry.at) >= since);
        if (twin) {
          const twinPrep = await readJson<Preparation | null>(this.preparationFile(twin.preparationId), null);
          throw new FlowError("duplicate_request", `The same request was already sent ${Math.round((Date.now() - Date.parse(twin.at)) / 60_000)} min ago (job ${twinPrep?.jobId ?? "pending"}).`, [
            "Poll that job with flow_job_status instead of paying again.",
            "Only if the user explicitly wants another paid version, confirm again with allowDuplicate=true.",
          ]);
        }
      }
      const units = preparation.kind === "upscale" ? 1 : preparation.request?.outputs ?? 1;
      const usage = summarize(entries, policy, preparation.accountId);
      assertWithinBudget(usage, preparation.kind, preparation.mediaType, units, preparation.estimatedCredits);
      preparation.confirmedAt = new Date().toISOString();
      await atomicWriteJson(this.preparationFile(preparation.id), preparation);
      const entry: LedgerEntry = {
        at: preparation.confirmedAt,
        day: localDay(),
        accountId: preparation.accountId,
        kind: preparation.kind,
        mediaType: preparation.mediaType,
        units,
        estimatedCredits: preparation.estimatedCredits,
        preparationId: preparation.id,
        fingerprint: preparation.fingerprint,
        ...(preparation.request?.model ? { model: preparation.request.model } : {}),
      };
      await appendFile(this.ledgerFile, `${JSON.stringify(entry)}\n`, "utf8");
      return { preparation, alreadyConfirmed: false };
    });
  }

  /** Cancels a recorded spend when the run failed before anything was submitted to Flow. */
  async refund(preparation: Preparation): Promise<void> {
    await this.exclusive(async () => {
      const units = preparation.kind === "upscale" ? 1 : preparation.request?.outputs ?? 1;
      const entry: LedgerEntry = {
        at: new Date().toISOString(),
        day: localDay(),
        accountId: preparation.accountId,
        kind: preparation.kind,
        mediaType: preparation.mediaType,
        units,
        estimatedCredits: preparation.estimatedCredits,
        preparationId: preparation.id,
        fingerprint: preparation.fingerprint,
        refund: true,
      };
      await appendFile(this.ledgerFile, `${JSON.stringify(entry)}\n`, "utf8");
      delete preparation.confirmedAt;
      await atomicWriteJson(this.preparationFile(preparation.id), preparation);
    });
  }

  async peek(preparationId: string): Promise<Preparation> {
    if (!/^[0-9a-f-]{36}$/i.test(preparationId)) {
      throw new FlowError("preparation_invalid", "preparationId must be the UUID returned by a flow_prepare_* tool.");
    }
    const preparation = await readJson<Preparation | null>(this.preparationFile(preparationId), null);
    if (!preparation) throw new FlowError("preparation_invalid", `Preparation '${preparationId}' was not found. Prepare the request again.`);
    return preparation;
  }

  /** The preparation whose confirmation started this job, if any. */
  async preparationForJob(jobId: string): Promise<Preparation | undefined> {
    const text = await readFile(this.ledgerFile, "utf8").catch(() => "");
    for (const line of text.split(/\r?\n/).reverse()) {
      if (!line.includes(jobId)) continue;
      try {
        const entry = JSON.parse(line) as { note?: string; jobId?: string; preparationId?: string };
        if (entry.note === "job" && entry.jobId === jobId && entry.preparationId) {
          return await readJson<Preparation | null>(this.preparationFile(entry.preparationId), null) ?? undefined;
        }
      } catch {
        // skip a damaged line
      }
    }
    return undefined;
  }

  async attachJob(preparation: Preparation, jobId: string): Promise<void> {
    preparation.jobId = jobId;
    await atomicWriteJson(this.preparationFile(preparation.id), preparation);
    await appendFile(this.ledgerFile, `${JSON.stringify({ note: "job", preparationId: preparation.id, jobId, at: new Date().toISOString() })}\n`, "utf8");
  }

  async listPreparations(): Promise<Preparation[]> {
    const files = await readdir(this.preparationsDir).catch(() => [] as string[]);
    const all = await Promise.all(files.filter((file) => file.endsWith(".json")).map((file) => readJson<Preparation | null>(path.join(this.preparationsDir, file), null)));
    return all.filter((item): item is Preparation => Boolean(item)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private newPreparation(policy: SafetyPolicy, fields: Omit<Preparation, "id" | "createdAt" | "expiresAt">): Preparation {
    const now = Date.now();
    return {
      id: randomUUID(),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + policy.preparationTtlMinutes * 60_000).toISOString(),
      ...fields,
    };
  }

  private preparationFile(id: string): string {
    return path.join(this.preparationsDir, `${id}.json`);
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => (release = resolve));
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}
