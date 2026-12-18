export const FLOW_URL = "https://flow.google.com/";

export type MediaType = "video" | "image";
export const THINKING_LEVELS = ["low", "medium", "high"] as const;
export type ThinkingLevel = typeof THINKING_LEVELS[number];
export type UpscaleFactor = string;
export type AccountConnectionStatus = "unverified" | "connected" | "needs_reconnect" | "access_unavailable";
export type JobStatus =
  | "created"
  | "configuring"
  | "submitted"
  | "processing"
  | "ready"
  | "upscaling"
  | "downloading"
  | "completed"
  | "failed"
  | "needs_attention";

export interface AccountRecord {
  id: string;
  label: string;
  createdAt: string;
  lastOpenedAt?: string;
  browserMode?: "managed" | "extension" | "attach_cdp";
  cdpUrl?: string;
  browserExecutablePath?: string;
  /** The Flow project that holds all of this account's work for one local day. */
  dailyProject?: { day: string; url: string };
  headlessAfterLogin?: boolean;
  connectionStatus?: AccountConnectionStatus;
  lastValidatedAt?: string;
  lastValidationError?: string;
  /** Google account shown in Flow's account panel. */
  email?: string;
  displayName?: string;
  plan?: string;
  credits?: number;
  creditsResetText?: string;
  creditsCheckedAt?: string;
  /** The everyday browser the session came from, as the extension reported it. */
  browserName?: string;
  browserProfile?: string;
  browserProfileCandidates?: string[];
  extensionId?: string;
  /** When the login bridge last sent this account's fresh session on its own. */
  lastSessionSyncAt?: string;
}

export interface AccountInfo {
  email?: string;
  displayName?: string;
  plan?: string;
  credits?: number;
  creditsResetText?: string;
}

export interface ConnectionResult {
  accountId: string;
  status: "connected";
  email?: string;
  name?: string;
  plan?: string;
  credits?: number;
  creditsResetText?: string;
  browser?: string;
  browserProfile?: string;
  /** Set when the browser profile could not be told apart: ask the user which one. */
  browserProfileCandidates?: string[];
  googleChooserShown: boolean;
  message: string;
}

export interface BrowserIdentity {
  name: string;
  version?: string;
  userAgent?: string;
}

export interface SelectedGoogleAccount {
  email: string;
  name?: string;
  index?: number;
}

export interface AccountOptions {
  browserMode?: "managed" | "extension" | "attach_cdp";
  cdpUrl?: string;
  browserExecutablePath?: string;
}

export interface TransferredCookie {
  name: string;
  value: string;
  domain: string;
  path?: string;
  hostOnly?: boolean;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: "no_restriction" | "lax" | "strict" | "unspecified";
  expirationDate?: number;
}

export interface TransferredBrowserSession {
  cookies: TransferredCookie[];
  browser?: BrowserIdentity;
  account?: SelectedGoogleAccount;
  extensionId?: string;
  receivedAt: string;
}

export interface AccountsFile {
  version: 1;
  defaultAccountId?: string;
  accounts: AccountRecord[];
}

export interface MediaProbe {
  format?: string;
  durationSeconds?: number;
  width?: number;
  height?: number;
  codec?: string;
  sizeBytes: number;
  sha256: string;
  ffprobeAvailable: boolean;
}

export interface MediaAssetIdentity {
  keys: string[];
}

export interface FlowJob {
  id: string;
  accountId: string;
  mediaType: MediaType;
  status: JobStatus;
  prompt: string;
  flowProject?: string;
  flowProjectUrl?: string;
  model?: string;
  aspectRatio?: string;
  durationSeconds?: number;
  thinkingLevel?: ThinkingLevel;
  outputs: number;
  upscale: UpscaleFactor;
  availableUpscales?: string[];
  chosenUpscale?: string;
  upscaleSubmitted?: boolean;
  upscaleBaselineMediaKeys?: string[];
  outputDirectory: string;
  downloadRequested?: boolean;
  fileName?: string;
  downloadedFiles?: string[];
  mediaProbe?: MediaProbe[];
  error?: string;
  diagnosticScreenshot?: string;
  creditConfirmationMode?: "auto_approve";
  baselineMediaCount?: number;
  baselineMediaKeys?: string[];
  /** Number of Flow "Failed" tiles in the project just before Generate was clicked. */
  baselineErrorCount?: number;
  /** Flow said this failed generation was not charged. */
  notCharged?: boolean;
  generatedAssets?: MediaAssetIdentity[];
  createdAt: string;
  updatedAt: string;
}

export interface GenerationRequest {
  accountId: string;
  mediaType: MediaType;
  prompt: string;
  flowProject?: string;
  model?: string;
  aspectRatio?: string;
  durationSeconds?: number;
  thinkingLevel?: ThinkingLevel;
  outputs: number;
  referenceFiles: string[];
  upscale: UpscaleFactor;
  outputDirectory: string;
  fileName?: string;
  download: boolean;
  timeoutSeconds: number;
}

export interface ProjectImagesRequest {
  accountId?: string;
  /** Project link, project ID or exact project title. */
  project: string;
  outputDirectory: string;
  /** Also save earlier versions kept under one tile, with their source images. */
  includeVersions: boolean;
  limit: number;
}

export interface ProjectImagesResult {
  projectUrl: string;
  found: number;
  /** False when the limit cut the list or the gallery end was not reached. */
  complete: boolean;
  images: Array<{ file: string; title: string; mediaId: string; width?: number; height?: number }>;
}

export interface UiCapabilities {
  url: string;
  signedIn: boolean;
  workspaceAvailable: boolean;
  pageKind: "workspace" | "signed_out" | "landing_or_unavailable";
  agentInstruction: string;
  language?: string;
  models?: {
    image: Array<{ id: string; label: string; selected: boolean }>;
    video: Array<{ id: string; label: string; selected: boolean }>;
  };
  aspectRatiosByMedia?: { image: string[]; video: string[] };
  outputCountsByMedia?: { image: number[]; video: number[] };
  visibleModels: string[];
  visibleAspectRatios: string[];
  visibleDurations: number[];
  availableUpscales: string[];
  unavailableUpscales?: string[];
  upscaleOptions?: UpscaleOption[];
  /** Per-mode choices read from Flow's prompt-box settings. */
  promptBoxOptions?: { image?: PromptBoxModeOptions; video?: PromptBoxModeOptions };
  pageTextExcerpt: string;
  screenshot?: string;
}

export interface PromptBoxModeOptions {
  models: Array<{ id: string; label: string; selected: boolean }>;
  aspectRatios: string[];
  outputCounts: number[];
  thinkingLevels?: ThinkingLevel[];
  durationSeconds?: number[];
  /** Flow's own cost line for the currently selected settings, e.g. "Generating will use 30 credits". */
  creditCostLabel?: string;
}

export interface MediaDefaults {
  model?: string;
  aspectRatio?: string;
  outputs?: number;
  thinkingLevel?: ThinkingLevel;
  durationSeconds?: number;
}

export interface FlowPreferences {
  version: 1;
  /** Folder chosen by the user where flow-connections.json is kept. */
  recordDirectory?: string;
  accountSelection?: "ask" | "most_credits";
  imageDefaults?: MediaDefaults;
  videoDefaults?: MediaDefaults;
  updatedAt?: string;
}

export interface UpscaleOption {
  id: string;
  label: string;
  available: boolean;
  kind: "preview" | "original" | "upscale" | "unknown";
}
