import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import type {
  AutopilotConfig,
  CarListing,
  CatalogWatcherConfig,
  CatalogWatcherEvent,
  PublishedCarRecord,
  RenderedVideoJob,
  ScanDiagnostics,
  ScreenedListingRecord,
  StudioSettings,
} from "../shared/types.js";
import { getNextSofiaSlotInfo, getSofiaTime, normalizeScheduleSlots } from "./sofia-time.js";
import { redactProxyUrlCredentials } from "./security.js";

export const DATA_DIR = path.resolve(process.cwd(), "data");
export const PHOTO_CACHE_DIR = path.join(DATA_DIR, "cache", "photos");
export const RENDERS_DIR = path.join(DATA_DIR, "renders");

const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
const AUTOPILOT_FILE = path.join(DATA_DIR, "autopilot.json");
const INVENTORY_FILE = path.join(DATA_DIR, "inventory.json");
const DIAGNOSTICS_FILE = path.join(DATA_DIR, "scan-diagnostics.json");
const JOBS_FILE = path.join(DATA_DIR, "jobs.json");
const LEDGER_FILE = path.join(DATA_DIR, "published-ledger.json");
const WATCHER_STATE_FILE = path.join(DATA_DIR, "watcher-state.json");

export const MASKED_SECRET = "••••••••••••••••";

export function isMaskedSecret(val?: unknown): boolean {
  if (typeof val !== "string" || !val) return false;
  return val.includes("••••") || val === MASKED_SECRET;
}

const DEFAULT_PREMIUM_TTS_ENGINE: StudioSettings["ttsEngine"] = process.env.GEMINI_API_KEY
  ? "gemini_studio"
  : process.env.ELEVENLABS_API_KEY
    ? "elevenlabs"
    : process.env.GOOGLE_CLOUD_TTS_API_KEY
      ? "google_cloud"
      : "google_free";

export const DEFAULT_SETTINGS: StudioSettings = {
  dealerUrl: "https://isautovarna.mobile.bg",
  mobileBgProxyUrl: process.env.MOBILE_BG_PROXY_URL || "",
  maxScanCars: 18,
  strictOutdoorOnly: true,
  ttsEngine: DEFAULT_PREMIUM_TTS_ENGINE,
  googleCloudTtsApiKey: process.env.GOOGLE_CLOUD_TTS_API_KEY || "",
  googleCloudVoiceName: "bg-BG-Standard-A",
  geminiApiKey: process.env.GEMINI_API_KEY || "",
  geminiVoiceName: "Charon",
  geminiTextModel: "auto_pro",
  elevenLabsApiKey: process.env.ELEVENLABS_API_KEY || "",
  elevenLabsVoiceId: process.env.ELEVENLABS_VOICE_ID || "pNInz6obpgDQGcFmaJgB",
  githubCloudRenderToken: "",
  githubCloudRenderRepo: "orhanislam/Video-generator-for-IS-AUTO",
  preferCloudRender24x7: true,
  defaultRenderFps: 60,
  defaultAspectRatio: "9:16",
  defaultFramingMode: "cinema_stage",
  branding: {
    dealerTitle: "IS AUTO ВАРНА",
    dealerSubtitle: "ВНОС • ПРОДАЖБА • ЛИЗИНГ • БАРТЕР",
    cityAndAddress: "Варна, Бизнес парк сграда Б6",
    phone: "0899 266 666",
    showPriceBadge: true,
    showSpecsBar: true,
    showZoneIndicator: true,
    showSubtitles: true,
    accentColor: "#e62e3d",
    halalSfxEnabled: true,
    halalSfxLevel: "subtle",
    halalAmbienceMode: "outdoor_breeze",
    halalAmbienceLevel: "subtle",
  },
};

export const DEFAULT_AUTOPILOT: AutopilotConfig = {
  enabled: false,
  timezone: "Europe/Sofia",
  scheduleTimes: ["11:30", "16:30", "19:30"],
  videosPerSlot: 1,
  autoScanBeforeRun: true,
  aspectRatio: "9:16",
  framingMode: "cinema_stage",
  ttsEngine: DEFAULT_PREMIUM_TTS_ENGINE,
  uploadPostEnabled: true,
  uploadPostApiKey: process.env.UPLOAD_POST_API_KEY || "",
  uploadPostUser: process.env.UPLOAD_POST_USER || "isautovarna",
  uploadPostPlatforms: ["tiktok", "instagram", "youtube"],
  postMode: "DIRECT_POST",
  antiSpamCooldownMinutes: 60,
  completedScheduleSlots: [],
  lastRunStatus: "idle",
  lastRunMessage: "Готов за автоматично генериране и публикуване по график (Europe/Sofia).",
  totalAutopilotVideos: 0,
  historyLog: [],
};

export async function ensureDataDirs(): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(PHOTO_CACHE_DIR, { recursive: true });
  await fs.mkdir(RENDERS_DIR, { recursive: true });
}

const fileLocks = new Map<string, Promise<unknown>>();

async function withFileLock<T>(filePath: string, task: () => Promise<T>): Promise<T> {
  const prev = fileLocks.get(filePath) || Promise.resolve();
  const run = prev.catch(() => {}).then(task);
  const tail = run.then(
    () => {},
    () => {},
  );
  fileLocks.set(filePath, tail);
  return run;
}

async function writeJsonAtomicUnlocked(filePath: string, data: unknown): Promise<void> {
  await ensureDataDirs();
  const json = JSON.stringify(data, null, 2);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  const bakPath = `${filePath}.bak`;
  try {
    await fs.writeFile(tmpPath, json, "utf-8");
    try {
      await fs.copyFile(filePath, bakPath);
    } catch {
      // First write may not have existing file
    }
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await withFileLock(filePath, () => writeJsonAtomicUnlocked(filePath, data));
}

async function readJsonSafe<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    return JSON.parse(raw) as T;
  } catch {
    try {
      const bak = await fs.readFile(`${filePath}.bak`, "utf-8");
      return JSON.parse(bak) as T;
    } catch {
      return fallback;
    }
  }
}

function nonEmptyOrFallback(
  savedVal: string | undefined,
  envVal: string | undefined,
  defVal = "",
): string {
  const s = typeof savedVal === "string" ? savedVal.trim() : "";
  if (s) return s;
  const e = typeof envVal === "string" ? envVal.trim() : "";
  return e || defVal;
}

export async function readSettings(): Promise<StudioSettings> {
  const raw = await readJsonSafe<Partial<StudioSettings>>(SETTINGS_FILE, {});
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    mobileBgProxyUrl: nonEmptyOrFallback(
      raw.mobileBgProxyUrl,
      process.env.MOBILE_BG_PROXY_URL,
      DEFAULT_SETTINGS.mobileBgProxyUrl,
    ),
    googleCloudTtsApiKey: nonEmptyOrFallback(
      raw.googleCloudTtsApiKey,
      process.env.GOOGLE_CLOUD_TTS_API_KEY,
      DEFAULT_SETTINGS.googleCloudTtsApiKey,
    ),
    geminiApiKey: nonEmptyOrFallback(
      raw.geminiApiKey,
      process.env.GEMINI_API_KEY,
      DEFAULT_SETTINGS.geminiApiKey,
    ),
    elevenLabsApiKey: nonEmptyOrFallback(
      raw.elevenLabsApiKey,
      process.env.ELEVENLABS_API_KEY,
      DEFAULT_SETTINGS.elevenLabsApiKey,
    ),
    branding: {
      ...DEFAULT_SETTINGS.branding,
      ...(raw.branding || {}),
    },
  };
}

function safeTrimmedStringPatch(incoming: unknown, fallback: string): string {
  if (isMaskedSecret(incoming)) return fallback;
  if (incoming === undefined) return fallback;
  if (typeof incoming !== "string") return fallback;
  return incoming.trim();
}

export async function saveSettings(patch: Partial<StudioSettings>): Promise<StudioSettings> {
  return withFileLock(SETTINGS_FILE, async () => {
    const current = await readSettings();
    const nextCloudKey = safeTrimmedStringPatch(
      patch.googleCloudTtsApiKey,
      current.googleCloudTtsApiKey,
    );
    const nextGeminiKey = safeTrimmedStringPatch(patch.geminiApiKey, current.geminiApiKey);
    const nextElevenKey = safeTrimmedStringPatch(patch.elevenLabsApiKey, current.elevenLabsApiKey);
    const nextGithubToken = safeTrimmedStringPatch(
      patch.githubCloudRenderToken,
      current.githubCloudRenderToken || "",
    );
    const nextProxyUrl = safeTrimmedStringPatch(
      patch.mobileBgProxyUrl,
      current.mobileBgProxyUrl || "",
    );

    const explicitEngineChange =
      patch.ttsEngine !== undefined && patch.ttsEngine !== current.ttsEngine;
    let resolvedEngine = patch.ttsEngine || current.ttsEngine;
    if (!explicitEngineChange && resolvedEngine === "google_free") {
      if (nextGeminiKey && nextGeminiKey !== current.geminiApiKey) {
        resolvedEngine = "gemini_studio";
      } else if (nextElevenKey && nextElevenKey !== current.elevenLabsApiKey) {
        resolvedEngine = "elevenlabs";
      } else if (nextCloudKey && nextCloudKey !== current.googleCloudTtsApiKey) {
        resolvedEngine = "google_cloud";
      }
    }

    const next: StudioSettings = {
      ...current,
      ...patch,
      ttsEngine: resolvedEngine,
      mobileBgProxyUrl: nextProxyUrl,
      googleCloudTtsApiKey: nextCloudKey,
      geminiApiKey: nextGeminiKey,
      elevenLabsApiKey: nextElevenKey,
      githubCloudRenderToken: nextGithubToken,
      branding: {
        ...current.branding,
        ...(patch.branding && typeof patch.branding === "object" ? patch.branding : {}),
      },
    };
    await writeJsonAtomicUnlocked(SETTINGS_FILE, next);
    return next;
  });
}

export function toClientSafeSettings(s: StudioSettings): StudioSettings {
  const hasCloud = Boolean(
    (s.googleCloudTtsApiKey && s.googleCloudTtsApiKey.trim().length > 0) ||
      (process.env.GOOGLE_CLOUD_TTS_API_KEY && process.env.GOOGLE_CLOUD_TTS_API_KEY.trim().length > 0),
  );
  const hasGemini = Boolean(
    (s.geminiApiKey && s.geminiApiKey.trim().length > 0) ||
      (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0),
  );
  const hasEleven = Boolean(
    (s.elevenLabsApiKey && s.elevenLabsApiKey.trim().length > 0) ||
      (process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_API_KEY.trim().length > 0),
  );
  const hasGh = Boolean(s.githubCloudRenderToken && s.githubCloudRenderToken.trim().length > 0);
  return {
    ...s,
    mobileBgProxyUrl: redactProxyUrlCredentials(s.mobileBgProxyUrl),
    googleCloudTtsApiKey: hasCloud ? MASKED_SECRET : "",
    hasGoogleCloudTtsApiKey: hasCloud,
    geminiApiKey: hasGemini ? MASKED_SECRET : "",
    hasGeminiApiKey: hasGemini,
    elevenLabsApiKey: hasEleven ? MASKED_SECRET : "",
    hasElevenLabsApiKey: hasEleven,
    githubCloudRenderToken: hasGh ? MASKED_SECRET : "",
    hasGithubCloudRenderToken: hasGh,
  };
}

export async function readAutopilotConfig(): Promise<AutopilotConfig> {
  const raw = await readJsonSafe<Partial<AutopilotConfig>>(AUTOPILOT_FILE, {});
  const scheduleTimes = normalizeScheduleSlots(raw.scheduleTimes || DEFAULT_AUTOPILOT.scheduleTimes);
  const sofia = getSofiaTime();
  const nextSlot = getNextSofiaSlotInfo(scheduleTimes);

  return {
    ...DEFAULT_AUTOPILOT,
    ...raw,
    uploadPostApiKey: nonEmptyOrFallback(
      raw.uploadPostApiKey,
      process.env.UPLOAD_POST_API_KEY,
      DEFAULT_AUTOPILOT.uploadPostApiKey,
    ),
    timezone: "Europe/Sofia",
    scheduleTimes: scheduleTimes.length > 0 ? scheduleTimes : DEFAULT_AUTOPILOT.scheduleTimes,
    uploadPostPlatforms:
      Array.isArray(raw.uploadPostPlatforms) && raw.uploadPostPlatforms.length > 0
        ? raw.uploadPostPlatforms
        : DEFAULT_AUTOPILOT.uploadPostPlatforms,
    completedScheduleSlots: Array.isArray(raw.completedScheduleSlots)
      ? raw.completedScheduleSlots.slice(-80)
      : [],
    historyLog: Array.isArray(raw.historyLog) ? raw.historyLog.slice(0, 50) : [],
    serverSofiaTime: sofia.timeHms,
    serverSofiaDate: sofia.fullBulgarianText,
    nextScheduledSlotText: nextSlot?.formattedText || "Няма зададен слот",
  };
}

export async function saveAutopilotConfig(patch: Partial<AutopilotConfig>): Promise<AutopilotConfig> {
  await withFileLock(AUTOPILOT_FILE, async () => {
    const current = await readAutopilotConfig();
    const nextSlots =
      patch.scheduleTimes !== undefined
        ? normalizeScheduleSlots(patch.scheduleTimes)
        : current.scheduleTimes;

    const nextUploadKey = isMaskedSecret(patch.uploadPostApiKey)
      ? current.uploadPostApiKey
      : typeof patch.uploadPostApiKey === "string"
        ? patch.uploadPostApiKey.trim().replace(/^Apikey\s+/i, "")
        : current.uploadPostApiKey;

    const next: AutopilotConfig = {
      ...current,
      ...patch,
      timezone: "Europe/Sofia",
      scheduleTimes: nextSlots,
      uploadPostApiKey: nextUploadKey,
      completedScheduleSlots: Array.isArray(patch.completedScheduleSlots)
        ? Array.from(new Set(patch.completedScheduleSlots)).slice(-80)
        : current.completedScheduleSlots,
      historyLog: Array.isArray(patch.historyLog)
        ? patch.historyLog.slice(0, 50)
        : current.historyLog,
    };
    await writeJsonAtomicUnlocked(AUTOPILOT_FILE, next);
  });
  return readAutopilotConfig();
}

export function toClientSafeAutopilotConfig(cfg: AutopilotConfig): AutopilotConfig {
  const hasKey = Boolean(cfg.uploadPostApiKey && cfg.uploadPostApiKey.trim().length > 0);
  return {
    ...cfg,
    uploadPostApiKey: hasKey ? MASKED_SECRET : "",
    hasUploadPostApiKey: hasKey,
  };
}

export async function readInventory(): Promise<CarListing[]> {
  const cars = await readJsonSafe<CarListing[]>(INVENTORY_FILE, []);
  const ledger = await readPublishedLedger();
  return cars.map((c) => ({
    ...c,
    publishedInfo: findPublishedRecordForCar(c, ledger),
  }));
}

export async function saveInventory(cars: CarListing[]): Promise<void> {
  await writeJsonAtomic(INVENTORY_FILE, cars);
}

/**
 * Serializes read-modify-write updates on `inventory.json` under its file lock so concurrent
 * scans, single-car imports, and UI edits cannot silently overwrite each other.
 */
export async function updateInventoryAtomic<T>(
  mutator: (cars: CarListing[]) => Promise<{ cars: CarListing[]; result: T }> | { cars: CarListing[]; result: T },
): Promise<T> {
  return withFileLock(INVENTORY_FILE, async () => {
    const cars = await readJsonSafe<CarListing[]>(INVENTORY_FILE, []);
    const { cars: nextCars, result } = await mutator(cars);
    await writeJsonAtomicUnlocked(INVENTORY_FILE, nextCars);
    return result;
  });
}

export async function updateCarInInventory(
  carId: string,
  updater: (car: CarListing) => CarListing,
): Promise<CarListing | null> {
  const updatedCar = await withFileLock(INVENTORY_FILE, async () => {
    const cars = await readJsonSafe<CarListing[]>(INVENTORY_FILE, []);
    const idx = cars.findIndex((c) => c.id === carId);
    if (idx === -1) return null;
    cars[idx] = updater(cars[idx]);
    await writeJsonAtomicUnlocked(INVENTORY_FILE, cars);
    return cars[idx];
  });
  if (!updatedCar) return null;
  const ledger = await readPublishedLedger();
  return {
    ...updatedCar,
    publishedInfo: findPublishedRecordForCar(updatedCar, ledger),
  };
}

export async function readScanDiagnostics(): Promise<ScanDiagnostics | null> {
  return readJsonSafe<ScanDiagnostics | null>(DIAGNOSTICS_FILE, null);
}

export async function saveScanDiagnostics(diag: ScanDiagnostics): Promise<void> {
  await writeJsonAtomic(DIAGNOSTICS_FILE, diag);
}

export async function readJobs(): Promise<RenderedVideoJob[]> {
  return readJsonSafe<RenderedVideoJob[]>(JOBS_FILE, []);
}

function unlinkJobArtifactsSafe(job: RenderedVideoJob | undefined): Promise<unknown[]> {
  if (!job) return Promise.resolve([]);
  const ops: Promise<unknown>[] = [];
  const checkInsideRenders = (fp: string | undefined): fp is string => {
    if (!fp) return false;
    const rel = path.relative(path.resolve(RENDERS_DIR), path.resolve(fp));
    return Boolean(rel && !rel.startsWith("..") && !path.isAbsolute(rel));
  };
  if (checkInsideRenders(job.videoFilePath)) {
    ops.push(fs.unlink(path.resolve(job.videoFilePath)).catch(() => {}));
  }
  if (checkInsideRenders(job.coverFilePath)) {
    ops.push(fs.unlink(path.resolve(job.coverFilePath)).catch(() => {}));
  }
  if (typeof job.id === "string" && /^[a-zA-Z0-9_-]{1,120}$/.test(job.id)) {
    ops.push(fs.unlink(path.join(RENDERS_DIR, `${job.id}.mp3`)).catch(() => {}));
    ops.push(fs.unlink(path.join(RENDERS_DIR, `${job.id}.srt`)).catch(() => {}));
  }
  return Promise.all(ops);
}

export async function saveJob(job: RenderedVideoJob): Promise<void> {
  const evicted = await withFileLock(JOBS_FILE, async () => {
    const jobs = await readJobs();
    const idx = jobs.findIndex((j) => j.id === job.id);
    if (idx >= 0) {
      jobs[idx] = job;
    } else {
      jobs.unshift(job);
    }
    const kept = jobs.slice(0, 100);
    const removed = jobs.slice(100);
    await writeJsonAtomicUnlocked(JOBS_FILE, kept);
    return removed;
  });
  for (const oldJob of evicted) {
    await unlinkJobArtifactsSafe(oldJob);
  }
}

export async function updateJob(
  jobId: string,
  updater: (job: RenderedVideoJob) => void,
): Promise<RenderedVideoJob | null> {
  return withFileLock(JOBS_FILE, async () => {
    const jobs = await readJobs();
    const idx = jobs.findIndex((j) => j.id === jobId);
    if (idx === -1) return null;
    updater(jobs[idx]);
    await writeJsonAtomicUnlocked(JOBS_FILE, jobs);
    return jobs[idx];
  });
}

export async function deleteJob(jobId: string): Promise<RenderedVideoJob[]> {
  const { target, next } = await withFileLock(JOBS_FILE, async () => {
    const jobs = await readJobs();
    const found = jobs.find((j) => j.id === jobId);
    const remaining = jobs.filter((j) => j.id !== jobId);
    await writeJsonAtomicUnlocked(JOBS_FILE, remaining);
    return { target: found, next: remaining };
  });
  await unlinkJobArtifactsSafe(target);
  if (!target && /^[a-zA-Z0-9_-]{1,120}$/.test(jobId)) {
    await fs.unlink(path.join(RENDERS_DIR, `${jobId}.mp3`)).catch(() => {});
    await fs.unlink(path.join(RENDERS_DIR, `${jobId}.srt`)).catch(() => {});
  }
  return next;
}

export async function readPublishedLedger(): Promise<PublishedCarRecord[]> {
  return readJsonSafe<PublishedCarRecord[]>(LEDGER_FILE, []);
}

export function buildCanonicalCarSignature(params: {
  make?: string;
  model?: string;
  title: string;
  year?: number;
  powerHp?: number;
  mileageKm?: number;
  priceEur?: number;
}): string {
  const normTitle = String(params.title || "")
    .toLowerCase()
    .replace(/[^a-zа-я0-9]+/gi, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 4)
    .join("_");
  const raw = [
    (params.make || "").toLowerCase().trim(),
    (params.model || "").toLowerCase().trim(),
    normTitle,
    params.year || 0,
    params.powerHp || 0,
    Math.round((params.mileageKm || 0) / 1000),
  ].join("|");
  return "sig_" + crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16);
}

export function findPublishedRecordForCar(
  car: Pick<CarListing, "id" | "externalId" | "carSignature" | "sourceUrl">,
  ledger: PublishedCarRecord[],
): PublishedCarRecord | null {
  const normUrl = (u: string) => u.replace(/^https?:\/\/(www\.)?/, "").split("?")[0].toLowerCase();
  const targetUrl = normUrl(car.sourceUrl || "");

  for (const rec of ledger) {
    if (rec.carId === car.id) return rec;
    if (car.externalId && rec.externalId && rec.externalId === car.externalId) return rec;
    if (car.carSignature && rec.carSignature && rec.carSignature === car.carSignature) return rec;
    if (targetUrl && rec.sourceUrl && normUrl(rec.sourceUrl) === targetUrl) return rec;
  }
  return null;
}

export async function checkDuplicateUploadGuard(params: {
  carId: string;
  externalId?: string;
  carSignature?: string;
  sourceUrl?: string;
  videoSha256?: string;
}): Promise<{ blocked: boolean; record?: PublishedCarRecord; reason?: string }> {
  const ledger = await readPublishedLedger();
  const matchByCar = findPublishedRecordForCar(
    {
      id: params.carId,
      externalId: params.externalId || "",
      carSignature: params.carSignature || "",
      sourceUrl: params.sourceUrl || "",
    },
    ledger,
  );
  if (matchByCar) {
    return {
      blocked: true,
      record: matchByCar,
      reason: `Колата „${matchByCar.carTitle}“ вече е публикувана на ${matchByCar.publishedAtSofia} (Request ID: ${matchByCar.requestId}). Повторното качване е блокирано.`,
    };
  }
  if (params.videoSha256) {
    const matchByHash = ledger.find((r) => r.videoSha256 && r.videoSha256 === params.videoSha256);
    if (matchByHash) {
      return {
        blocked: true,
        record: matchByHash,
        reason: `Идентичен видео файл (SHA-256) вече е публикуван за „${matchByHash.carTitle}“ на ${matchByHash.publishedAtSofia}.`,
      };
    }
  }
  return { blocked: false };
}

export async function recordPublishedCarInLedger(record: PublishedCarRecord): Promise<void> {
  await withFileLock(LEDGER_FILE, async () => {
    const ledger = await readPublishedLedger();
    ledger.unshift(record);
    await writeJsonAtomicUnlocked(LEDGER_FILE, ledger.slice(0, 500));
  });
}

export async function removeLedgerRecord(carId: string): Promise<void> {
  await withFileLock(LEDGER_FILE, async () => {
    const ledger = await readPublishedLedger();
    const filtered = ledger.filter((r) => r.carId !== carId);
    await writeJsonAtomicUnlocked(LEDGER_FILE, filtered);
  });
}

export async function computeFileSha256(filePath: string): Promise<string> {
  const buf = await fs.readFile(filePath);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export interface PersistedWatcherData {
  config: CatalogWatcherConfig;
  lastCheckedAt?: number;
  lastCheckedSofia?: string;
  nextCheckAt?: number;
  lastRunNewImported: number;
  lastRunSkippedTent: number;
  lastRunPagesCrawled: number;
  totalPages: number;
  message: string;
  screenedListings: Record<string, ScreenedListingRecord>;
  recentEvents: CatalogWatcherEvent[];
}

export const DEFAULT_WATCHER_CONFIG: CatalogWatcherConfig = {
  enabled: true,
  intervalMinutes: 15,
  strictNoTentOnly: true,
  scanAllPages: true,
  useGeminiTieBreaker: true,
};

export const DEFAULT_PERSISTED_WATCHER: PersistedWatcherData = {
  config: { ...DEFAULT_WATCHER_CONFIG },
  lastRunNewImported: 0,
  lastRunSkippedTent: 0,
  lastRunPagesCrawled: 0,
  totalPages: 0,
  message: "Готов за автоматично прелистване и импорт на коли БЕЗ шатра.",
  screenedListings: {},
  recentEvents: [],
};

export async function readPersistedWatcherState(): Promise<PersistedWatcherData> {
  const raw = await readJsonSafe<Partial<PersistedWatcherData>>(WATCHER_STATE_FILE, {});
  const cfg = {
    ...DEFAULT_WATCHER_CONFIG,
    ...(raw.config || {}),
  };
  cfg.intervalMinutes = Math.max(2, Math.min(240, Number(cfg.intervalMinutes) || 15));
  return {
    ...DEFAULT_PERSISTED_WATCHER,
    ...raw,
    config: cfg,
    screenedListings:
      raw.screenedListings && typeof raw.screenedListings === "object"
        ? raw.screenedListings
        : {},
    recentEvents: Array.isArray(raw.recentEvents) ? raw.recentEvents.slice(0, 60) : [],
  };
}

export async function savePersistedWatcherState(
  next: PersistedWatcherData,
): Promise<PersistedWatcherData> {
  const normalized: PersistedWatcherData = {
    ...next,
    recentEvents: (next.recentEvents || []).slice(0, 60),
  };
  await writeJsonAtomic(WATCHER_STATE_FILE, normalized);
  return normalized;
}

export async function updatePersistedWatcherStateAtomic(
  updater: (current: PersistedWatcherData) => PersistedWatcherData | Promise<PersistedWatcherData>,
): Promise<PersistedWatcherData> {
  return withFileLock(WATCHER_STATE_FILE, async () => {
    const current = await readPersistedWatcherState();
    const updated = await updater(current);
    const normalized: PersistedWatcherData = {
      ...updated,
      recentEvents: (updated.recentEvents || []).slice(0, 60),
    };
    await writeJsonAtomicUnlocked(WATCHER_STATE_FILE, normalized);
    return normalized;
  });
}

export async function savePublishedLedger(records: PublishedCarRecord[]): Promise<void> {
  await writeJsonAtomic(LEDGER_FILE, (records || []).slice(0, 500));
}

