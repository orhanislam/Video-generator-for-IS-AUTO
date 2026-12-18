import type {
  AutopilotConfig,
  CatalogWatcherConfig,
  CatalogWatcherState,
  PhotoShotTag,
  PhotoZone,
  PublishedCarRecord,
  RenderedVideoJob,
  RenderRequest,
  ScanDiagnostics,
  ScriptSegment,
  StudioSettings,
  TtsEngineType,
  UploadPlatform,
  UploadPostMode,
} from "../shared/types";
import type { PrebundledTtsEntry } from "../shared/acoustic-subtitle-aligner";
import { shotTagsToLabelsBg } from "../shared/listing-facts";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver";
import { calculateCarLeasingQuote } from "../shared/leasing-calculator";
import { evaluateCarPriceFreshness } from "../shared/price-tracker";
import {
  formatBulgarianVideoAddress,
  formatShortZoneBadge,
  inferZoneFromShotTag,
  PHOTO_SHOT_LABELS_BG,
  VALID_PHOTO_SHOT_TAGS,
} from "../shared/photo-shot-tags";
import {
  assignSynchronizedPhotosToSegments,
  buildBulgarianScriptWithMeta,
  buildDeterministicBulgarianScript,
  detectZoneFromBulgarianText,
  generateBulgarianScriptWithGeminiChoice,
  inferShotTagFromBulgarianLabel,
  type ScriptHookMeta,
  type ScriptStylePreset,
} from "../shared/script-sync";
import type { BootstrapResponse, ClientCarListing } from "./api";
import { synthesizeBrowserBulgarianAudio } from "./browser-tts";
import {
  parseMobileBgHtmlInBrowser,
  reclassifyCarPhotosWithGeminiInBrowser,
  renderCarVideoInBrowser,
} from "./browser-video-renderer";
import {
  clearAllPersistedRenderedVideosAndCheckpoints,
  clearPendingRenderCheckpoint,
  deletePersistedRenderedVideo,
  getPersistedRenderedVideoById,
  mergeJobsWithPersistedVault,
  savePendingRenderCheckpoint,
  saveRenderedVideoToVault,
  updatePendingRenderCheckpointProgress,
} from "./rendered-videos-store";
import { resolveReachableCloudRenderServerInfo } from "./cloud-clip-render-client";
import {
  dispatchDetachedGitHubCloudPhotoJob,
  isGitHub24x7CloudRenderConfigured,
  markAllCloudVaultJobsDismissedLocally,
  markCloudVaultJobDismissedLocally,
  pollGitHubCloudRenderJobToCompletion,
  submitDetachedGitHubCloudPhotoRender,
  untrackPendingGitHubCloudJob,
} from "./github-cloud-render-client";

const BUILD_TAG =
  (typeof import.meta !== "undefined" && import.meta.url
    ? import.meta.url.split("/").pop()?.split("?")[0] || "v5"
    : "v5"
  ).replace(/[^a-zA-Z0-9_-]/g, "") || "v5";

const LS_SETTINGS = "isauto_studio_settings_v1";
const LS_AUTOPILOT = "isauto_studio_autopilot_v1";
const LS_WATCHER_CFG = "isauto_studio_watcher_cfg_v1";
const LS_RECENT_HOOKS = "isauto_studio_recent_hooks_v1";
const LS_INVENTORY = "isauto_studio_inventory_v2";
const LS_JOBS = "isauto_studio_jobs_v1";
const LS_LEDGER = "isauto_studio_ledger_v1";

function migrateAndCleanupLegacyInventoryKeys(): void {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return;
  try {
    const legacyKeys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith("isauto_studio_inventory_") && k !== LS_INVENTORY) {
        legacyKeys.push(k);
      }
    }
    if (legacyKeys.length === 0) return;
    if (!window.localStorage.getItem(LS_INVENTORY)) {
      for (const lk of legacyKeys) {
        const raw = window.localStorage.getItem(lk);
        if (raw && raw.length > 2) {
          try {
            window.localStorage.setItem(LS_INVENTORY, raw);
            break;
          } catch {}
        }
      }
    }
    for (const lk of legacyKeys) {
      try {
        window.localStorage.removeItem(lk);
      } catch {}
    }
  } catch {}
}
migrateAndCleanupLegacyInventoryKeys();

const inMemoryBlobs = new Map<string, { video?: Blob; cover?: Blob }>();

function getSofiaClockNow() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Sofia",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const g = (t: string) => parts.find((p) => p.type === t)?.value || "00";
  const dateYmd = `${g("year")}-${g("month")}-${g("day")}`;
  const h = g("hour") === "24" ? "00" : g("hour");
  const timeHm = `${h}:${g("minute")}`;
  const timeHms = `${timeHm}:${g("second")}`;
  const fullBulgarianText = new Intl.DateTimeFormat("bg-BG", {
    timeZone: "Europe/Sofia",
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(now);
  return { dateYmd, timeHm, timeHms, fullBulgarianText };
}

function readLs<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeLs(key: string, val: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {}
}

let cachedSeed: BootstrapResponse | null = null;

async function getSeed(forceFresh = false): Promise<BootstrapResponse> {
  if (cachedSeed && !forceFresh) return cachedSeed;
  const minuteBucket = Math.floor(Date.now() / 60_000);
  const cacheBust = forceFresh
    ? `t=${Date.now()}`
    : `v=${encodeURIComponent(BUILD_TAG)}_${minuteBucket}`;
  const res = await fetch(`./static-data/bootstrap.json?${cacheBust}`, {
    cache: "no-store",
    ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? { signal: AbortSignal.timeout(8000) }
      : {}),
  });
  if (!res.ok) throw new Error("Неуспешно зареждане на статичния каталог.");
  cachedSeed = (await res.json()) as BootstrapResponse;
  return cachedSeed;
}

function buildStaticWatcherState(seed: BootstrapResponse): CatalogWatcherState {
  const savedCfg = readLs<Partial<CatalogWatcherConfig>>(LS_WATCHER_CFG, {});
  const base = seed.watcher;
  return {
    enabled: savedCfg.enabled ?? base?.enabled ?? true,
    intervalMinutes: savedCfg.intervalMinutes ?? base?.intervalMinutes ?? 30,
    strictNoTentOnly: savedCfg.strictNoTentOnly ?? base?.strictNoTentOnly ?? true,
    scanAllPages: savedCfg.scanAllPages ?? base?.scanAllPages ?? true,
    useGeminiTieBreaker: savedCfg.useGeminiTieBreaker ?? base?.useGeminiTieBreaker ?? true,
    running: false,
    currentPage: base?.currentPage || seed.diagnostics?.pagesCrawled || 0,
    totalPages: base?.totalPages || seed.diagnostics?.totalPages || 0,
    progress: 100,
    message:
      base?.message ||
      `Облачен 24/7 скенер БЕЗ шатра (${seed.inventory.filter((c) => c.isOutdoorDaylight).length} активни коли).`,
    lastCheckedAt: base?.lastCheckedAt || seed.diagnostics?.finishedAt,
    lastCheckedSofia: base?.lastCheckedSofia,
    nextCheckAt: base?.nextCheckAt,
    nextCheckSofia: base?.nextCheckSofia,
    totalScreenedCached: base?.totalScreenedCached || seed.diagnostics?.totalCandidatesFound || 0,
    totalNoTentKnown:
      base?.totalNoTentKnown || seed.inventory.filter((c) => c.isOutdoorDaylight).length,
    totalUnderTentSkipped:
      base?.totalUnderTentSkipped || seed.diagnostics?.skippedUnderTentCount || 0,
    lastRunNewImported: base?.lastRunNewImported ?? seed.diagnostics?.newlyImportedCount ?? 0,
    lastRunSkippedTent: base?.lastRunSkippedTent ?? seed.diagnostics?.skippedUnderTentCount ?? 0,
    lastRunPagesCrawled: base?.lastRunPagesCrawled ?? seed.diagnostics?.pagesCrawled ?? 0,
    recentEvents: base?.recentEvents || [],
  };
}

function mergeCloudInventoryWithLocalOverrides(
  seedCars: ClientCarListing[],
  localCars: ClientCarListing[],
): { merged: ClientCarListing[]; newlyAddedCount: number } {
  const localById = new Map(localCars.map((c) => [c.id, c]));
  const manual = localCars.filter((c) => c.source === "manual_import");
  let newlyAddedCount = 0;

  const mergedCloud = seedCars
    .filter((sc) => !manual.some((m) => m.id === sc.id))
    .map((sc) => {
      const prev = localById.get(sc.id);
      if (!prev) {
        newlyAddedCount++;
        return sc;
      }
      // If the cloud listing's photos changed (e.g. СЪС шатра -> БЕЗ шатра or refreshed gallery), evict cached bundle
      const photosChanged =
        (sc.photos?.[0]?.url || "") !== (prev.photos?.[0]?.url || "") ||
        (sc.photos?.length || 0) !== (prev.photos?.length || 0);
      if (photosChanged) {
        staticCarBundleCache.delete(sc.id);
        newlyAddedCount++;
      }
      // Preserve any local manual photo zone/exclusion edits
      const overridesByPhotoId = new Map(
        prev.photos.filter((p) => p.manualOverride || p.excluded).map((p) => [p.id, p]),
      );
      if (overridesByPhotoId.size === 0) return sc;
      return {
        ...sc,
        photos: sc.photos.map((p) => {
          const ov = overridesByPhotoId.get(p.id);
          return ov
            ? {
                ...p,
                ...(ov.manualOverride
                  ? {
                      zone: ov.zone,
                      manualOverride: true,
                      ...(ov.shotTag ? { shotTag: ov.shotTag } : {}),
                      ...(ov.shotLabelBg ? { shotLabelBg: ov.shotLabelBg } : {}),
                      ...(ov.exactBadgeBg ? { exactBadgeBg: ov.exactBadgeBg } : {}),
                      ...(ov.visualDescriptionBg ? { visualDescriptionBg: ov.visualDescriptionBg } : {}),
                      ...(ov.secondaryShotTags?.length ? { secondaryShotTags: ov.secondaryShotTags } : {}),
                      ...(ov.visibleFeaturesBg?.length ? { visibleFeaturesBg: ov.visibleFeaturesBg } : {}),
                      ...(ov.visionVerified ? { visionVerified: true } : {}),
                    }
                  : {}),
                ...(ov.excluded ? { excluded: true } : {}),
              }
            : p;
        }),
      };
    });

  return { merged: [...manual, ...mergedCloud], newlyAddedCount };
}

function buildCaption(car: ClientCarListing): string {
  const { specs } = car;
  const quote = calculateCarLeasingQuote(car);
  const specBullets = [
    specs.year ? `📅 ${specs.year} г.` : "",
    specs.fuel ? `⛽ ${specs.fuel}` : "",
    specs.powerHp ? `⚡ ${specs.powerHp} к.с.` : "",
    specs.transmission ? `⚙️ ${specs.transmission}` : "",
  ]
    .filter(Boolean)
    .join(" | ");
  return [
    `🔥 ${car.title}`,
    `💶 Цена: ${quote.priceBadgeText}`,
    quote.hasPrice
      ? `💳 Лизинг (60 мес.): 20% първоначална вноска ${quote.downPaymentValueText} • Месечна вноска ${quote.monthlyValueText}`
      : `💳 Възможен лизинг и бартер!`,
    specBullets,
    `📍 Автокъща IS AUTO Варна — Варна, Бизнес парк сграда Б6`,
    `📞 За оглед и тест драйв: ${car.dealerPhone || "0899 266 666"}`,
    `#isauto #isautovarna #варна #автокъща #автомобили #лизинг #mobilebg`,
  ]
    .filter(Boolean)
    .join("\n");
}

function hydratePublishedFlag(
  cars: ClientCarListing[],
  ledger: PublishedCarRecord[],
): ClientCarListing[] {
  return cars.map((c) => ({
    ...c,
    publishedInfo:
      ledger.find(
        (r) =>
          r.carId === c.id ||
          (c.carSignature && r.carSignature === c.carSignature),
      ) || null,
  }));
}

export interface StaticCarBundle {
  photos: Record<string, string>;
  tts: Record<string, PrebundledTtsEntry>;
}

const staticCarBundleCache = new Map<string, StaticCarBundle>();

export async function loadStaticCarBundle(carId: string): Promise<StaticCarBundle> {
  const cached = staticCarBundleCache.get(carId);
  if (cached) return cached;
  try {
    const seedCar = cachedSeed?.inventory?.find((c) => c.id === carId);
    const versionTag = seedCar?.scannedAt ? `${BUILD_TAG}_${seedCar.scannedAt}` : BUILD_TAG;
    const res = await fetch(
      `./static-data/cars/${encodeURIComponent(carId)}.json?v=${encodeURIComponent(versionTag)}`,
      {
        cache: "no-cache",
        ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? { signal: AbortSignal.timeout(4500) }
          : {}),
      },
    );
    if (res.ok) {
      const raw = (await res.json()) as any;
      const bundle: StaticCarBundle =
        raw && typeof raw === "object" && ("photos" in raw || "tts" in raw)
          ? {
              photos: (raw.photos as Record<string, string>) || {},
              tts: (raw.tts as Record<string, PrebundledTtsEntry>) || {},
            }
          : {
              photos: (raw as Record<string, string>) || {},
              tts: {},
            };
      staticCarBundleCache.set(carId, bundle);
      return bundle;
    }
  } catch {}
  return { photos: {}, tts: {} };
}

export const serverlessStudioApi = {
  async bootstrap(): Promise<BootstrapResponse> {
    const seed = await getSeed(false);
    const sofiaClock = getSofiaClockNow();
    const rawSettings = readLs<StudioSettings & { _islamicReelsStudioPriorityV1?: boolean }>(
      LS_SETTINGS,
      seed.settings,
    );
    let settings = rawSettings;
    if (!rawSettings._islamicReelsStudioPriorityV1) {
      const upgradedEngine: TtsEngineType = rawSettings.geminiApiKey
        ? "gemini_studio"
        : rawSettings.elevenLabsApiKey
          ? "elevenlabs"
          : rawSettings.ttsEngine || "google_free";
      settings = {
        ...rawSettings,
        ttsEngine: upgradedEngine,
        geminiVoiceName: rawSettings.geminiVoiceName || "Charon",
        elevenLabsVoiceId: rawSettings.elevenLabsVoiceId || "pNInz6obpgDQGcFmaJgB",
        _islamicReelsStudioPriorityV1: true,
      };
      writeLs(LS_SETTINGS, settings);
    }
    const autopilot = readLs<AutopilotConfig>(LS_AUTOPILOT, seed.autopilot);
    const ledger = readLs<PublishedCarRecord[]>(LS_LEDGER, seed.ledger || []);
    const storedInv = readLs<ClientCarListing[]>(LS_INVENTORY, []);
    const mergedInv =
      storedInv.length > 0
        ? mergeCloudInventoryWithLocalOverrides(seed.inventory, storedInv).merged
        : seed.inventory;
    writeLs(LS_INVENTORY, mergedInv);

    const rawJobs = readLs<RenderedVideoJob[]>(LS_JOBS, seed.jobs);
    const jobs = await mergeJobsWithPersistedVault(rawJobs);

    const watcher = buildStaticWatcherState(seed);

    return {
      ok: true,
      runtimeMode: "static_cloud",
      sofiaClock,
      scanState: { running: false, message: watcher.message, progress: 100 },
      autopilotBusy: false,
      watcher,
      settings: {
        ...seed.settings,
        ...settings,
        branding: {
          ...seed.settings.branding,
          ...(settings.branding || {}),
          cityAndAddress: formatBulgarianVideoAddress(
            settings.branding?.cityAndAddress || seed.settings.branding.cityAndAddress,
          ),
        },
        elevenLabsApiKey: settings.elevenLabsApiKey || "",
        elevenLabsVoiceId: settings.elevenLabsVoiceId || "pNInz6obpgDQGcFmaJgB",
        githubCloudRenderToken: settings.githubCloudRenderToken || "",
        githubCloudRenderRepo:
          settings.githubCloudRenderRepo || "orhanislam/Video-generator-for-IS-AUTO",
        preferCloudRender24x7: settings.preferCloudRender24x7 ?? true,
        defaultRenderFps: settings.defaultRenderFps === 30 ? 30 : 60,
        hasGeminiApiKey: Boolean(settings.geminiApiKey),
        hasGoogleCloudTtsApiKey: Boolean(settings.googleCloudTtsApiKey),
        hasElevenLabsApiKey: Boolean(settings.elevenLabsApiKey),
        hasGithubCloudRenderToken: Boolean(settings.githubCloudRenderToken),
      },
      autopilot: {
        ...autopilot,
        hasUploadPostApiKey: Boolean(autopilot.uploadPostApiKey),
        serverSofiaTime: sofiaClock.timeHms,
        serverSofiaDate: sofiaClock.fullBulgarianText,
      },
      inventory: hydratePublishedFlag(mergedInv, ledger),
      diagnostics: seed.diagnostics,
      jobs,
      ledger,
    };
  },

  async scanInventory(): Promise<{
    ok: boolean;
    cars: ClientCarListing[];
    newlyImportedCount?: number;
    diagnostics: ScanDiagnostics;
    watcher: CatalogWatcherState;
  }> {
    return this.runWatcherNow();
  },

  async getScanStatus() {
    const seed = await getSeed(false);
    const watcher = buildStaticWatcherState(seed);
    return {
      ok: true,
      scanState: { running: false, message: watcher.message, progress: 100 },
      watcher,
    };
  },

  async getWatcherStatus() {
    const seed = await getSeed(true);
    return {
      ok: true,
      watcher: buildStaticWatcherState(seed),
    };
  },

  async saveWatcherConfig(patch: Partial<CatalogWatcherConfig>) {
    const prev = readLs<Partial<CatalogWatcherConfig>>(LS_WATCHER_CFG, {});
    writeLs(LS_WATCHER_CFG, { ...prev, ...patch });
    const seed = await getSeed(false);
    return {
      ok: true,
      watcher: buildStaticWatcherState(seed),
    };
  },

  async runWatcherNow(): Promise<{
    ok: boolean;
    cars: ClientCarListing[];
    newlyImportedCount: number;
    diagnostics: ScanDiagnostics;
    watcher: CatalogWatcherState;
  }> {
    const seed = await getSeed(true);
    const ledger = readLs<PublishedCarRecord[]>(LS_LEDGER, seed.ledger || []);
    const existing = readLs<ClientCarListing[]>(LS_INVENTORY, []);
    const { merged, newlyAddedCount } = mergeCloudInventoryWithLocalOverrides(
      seed.inventory,
      existing,
    );
    writeLs(LS_INVENTORY, merged);
    const watcher = buildStaticWatcherState(seed);
    return {
      ok: true,
      cars: hydratePublishedFlag(merged, ledger),
      newlyImportedCount: newlyAddedCount,
      diagnostics: {
        ...(seed.diagnostics as ScanDiagnostics),
        finishedAt: Date.now(),
      },
      watcher,
    };
  },

  async checkPricesNow(): Promise<{
    ok: boolean;
    cars: ClientCarListing[];
    priceChangesCount: number;
    matchedOutdoorCount: number;
    checkedAt: number;
  }> {
    const res = await this.runWatcherNow();
    const outdoor = res.cars.filter((c) => c.isOutdoorDaylight);
    const priceChangesCount = outdoor.filter(
      (c) => evaluateCarPriceFreshness(c).hasConfirmedPriceChange,
    ).length;
    return {
      ok: true,
      cars: res.cars,
      priceChangesCount,
      matchedOutdoorCount: outdoor.length,
      checkedAt: Date.now(),
    };
  },

  async importListing(params: { url?: string; html?: string }) {
    if (!params.html || params.html.trim().length < 80) {
      throw new Error(
        "В безплатния браузърен облачен режим поставете HTML кода (Ctrl+U / View Source) на обявата от mobile.bg в полето за HTML код.",
      );
    }
    const car = await parseMobileBgHtmlInBrowser(params.html, params.url);
    const boot = await this.bootstrap();
    const nextInv = [car, ...boot.inventory.filter((c) => c.id !== car.id)];
    writeLs(LS_INVENTORY, nextInv);
    return { ok: true, car, inventory: nextInv };
  },

  async getCarThumbnails(carId: string) {
    const [boot, bundle] = await Promise.all([this.bootstrap(), loadStaticCarBundle(carId)]);
    const car = boot.inventory.find((c) => c.id === carId);
    const thumbnails: Record<string, string> = {};
    if (car) {
      for (const p of car.photos) {
        thumbnails[p.id] = bundle.photos[p.id] || p.localPreviewUrl || p.url;
      }
    }
    return { ok: true, thumbnails };
  },

  async updatePhoto(
    carId: string,
    photoId: string,
    patch: { zone?: PhotoZone; excluded?: boolean; shotTag?: PhotoShotTag; exactBadgeBg?: string },
  ) {
    const boot = await this.bootstrap();
    let updatedCar: ClientCarListing | null = null;
    const nextInv = boot.inventory.map((c) => {
      if (c.id !== carId) return c;
      updatedCar = {
        ...c,
        photos: c.photos.map((p) => {
          if (p.id !== photoId) return p;
          const explicitTag =
            patch.shotTag && VALID_PHOTO_SHOT_TAGS.has(patch.shotTag) ? patch.shotTag : undefined;
          const inferredFromBadge =
            !explicitTag && typeof patch.exactBadgeBg === "string" && patch.exactBadgeBg.trim()
              ? inferShotTagFromBulgarianLabel(patch.exactBadgeBg.trim(), patch.zone || p.zone)
              : null;
          const nextZone: PhotoZone =
            patch.zone ||
            (explicitTag ? inferZoneFromShotTag(explicitTag) || p.zone : undefined) ||
            inferredFromBadge?.zone ||
            p.zone;
          let nextShotTag: PhotoShotTag | undefined =
            explicitTag || inferredFromBadge?.shotTag || p.shotTag;
          if (nextShotTag && inferZoneFromShotTag(nextShotTag) !== nextZone) {
            nextShotTag = nextZone === "interior" ? "int_cockpit" : "ext_front_34";
          }
          const nextExact =
            typeof patch.exactBadgeBg === "string"
              ? patch.exactBadgeBg.trim()
                ? formatShortZoneBadge(nextZone, nextShotTag, patch.exactBadgeBg.trim())
                : formatShortZoneBadge(nextZone, nextShotTag)
              : explicitTag || patch.zone
                ? formatShortZoneBadge(nextZone, nextShotTag)
                : p.exactBadgeBg;
          return {
            ...p,
            ...(patch.zone || explicitTag || inferredFromBadge
              ? { zone: nextZone, manualOverride: true }
              : {}),
            ...(nextShotTag
              ? { shotTag: nextShotTag, shotLabelBg: PHOTO_SHOT_LABELS_BG[nextShotTag] }
              : {}),
            ...(nextExact !== undefined
              ? { exactBadgeBg: nextExact, manualOverride: true, visionVerified: true }
              : {}),
            ...(typeof patch.excluded === "boolean" ? { excluded: patch.excluded } : {}),
          };
        }),
      };
      return updatedCar;
    });
    if (!updatedCar) throw new Error("Колата не е намерена");
    writeLs(LS_INVENTORY, nextInv);
    return { ok: true, car: updatedCar };
  },

  async reanalyzeCarPhotos(carId: string) {
    const [boot, bundle] = await Promise.all([this.bootstrap(), loadStaticCarBundle(carId)]);
    const rawCar = boot.inventory.find((c) => c.id === carId);
    if (!rawCar) throw new Error("Колата не е намерена.");

    const hydratedPhotos = rawCar.photos.map((p) => ({
      ...p,
      localPreviewUrl: bundle.photos[p.id] || p.localPreviewUrl || p.url,
    }));
    const analyzedPhotos = await reclassifyCarPhotosWithGeminiInBrowser(
      hydratedPhotos,
      boot.settings.geminiApiKey || "",
    );

    const updatedCar: ClientCarListing = {
      ...rawCar,
      photos: analyzedPhotos.map((p) => ({ ...p, manualOverride: true })),
    };
    const nextInv = boot.inventory.map((c) => (c.id === carId ? updatedCar : c));
    writeLs(LS_INVENTORY, nextInv);
    return {
      ok: true,
      car: updatedCar,
      visionVerifiedCount: analyzedPhotos.filter((p) => p.visionVerified).length,
    };
  },

  async updateCarOutdoor(carId: string, isOutdoorDaylight: boolean) {
    const boot = await this.bootstrap();
    let updatedCar: ClientCarListing | null = null;
    const nextInv = boot.inventory.map((c) => {
      if (c.id !== carId) return c;
      updatedCar = {
        ...c,
        isOutdoorDaylight,
        outdoorSummary: isOutdoorDaylight
          ? "Снимана БЕЗ шатра (Одобрена ръчно)"
          : "Под шатра / Закрито (Маркирана ръчно)",
      };
      return updatedCar;
    });
    if (!updatedCar) throw new Error("Колата не е намерена");
    writeLs(LS_INVENTORY, nextInv);
    return { ok: true, car: updatedCar };
  },

  async generateScript(
    carId: string,
    preset?: ScriptStylePreset,
    options?: {
      variantSeed?: number | string;
      avoidHookIds?: string[];
      previousHookText?: string;
      randomize?: boolean;
      geminiTextModel?: string;
      clipShotTags?: PhotoShotTag[];
      analyzedClips?: import("../shared/listing-facts").AnalyzedClipForScript[];
      recognizedInteriorFeaturesBg?: string[];
    },
  ): Promise<{
    ok: boolean;
    segments: ScriptSegment[];
    hookMeta: ScriptHookMeta & { modelUsed?: string };
    usedGemini: boolean;
  }> {
    const boot = await this.bootstrap();
    const car = boot.inventory.find((c) => c.id === carId);
    if (!car) throw new Error("Колата не е намерена");

    const style = preset || "dynamic_reel";
    const storedRecent = readLs<string[]>(LS_RECENT_HOOKS, []);
    const mergedAvoid = Array.from(
      new Set([...storedRecent, ...(options?.avoidHookIds || [])]),
    ).slice(-10);

    const apiKey = String(boot.settings.geminiApiKey || "").trim();
    const chosenModel = options?.geminiTextModel || boot.settings.geminiTextModel || "auto_pro";
    if (chosenModel !== "template_bg" && apiKey.length > 10 && !apiKey.includes("••••")) {
      const llmRes = await generateBulgarianScriptWithGeminiChoice({
        car,
        apiKey,
        modelChoice: chosenModel,
        preset: style,
        previousHookText: options?.previousHookText,
        recognizedInteriorFeaturesBg: options?.recognizedInteriorFeaturesBg,
        recognizedClipShotsBg: options?.analyzedClips?.length
          ? options.analyzedClips.map((c) => c.shotLabelBg)
          : options?.clipShotTags?.length
            ? shotTagsToLabelsBg(options.clipShotTags)
            : undefined,
        analyzedClips: options?.analyzedClips?.length ? options.analyzedClips : undefined,
      });
      if (llmRes && llmRes.segments.length >= 2) {
        return {
          ok: true,
          segments: llmRes.segments,
          hookMeta: llmRes.hookMeta,
          usedGemini: true,
        };
      }
    }

    const built = buildBulgarianScriptWithMeta(car, style, {
      variantSeed: options?.variantSeed,
      avoidHookIds: mergedAvoid,
      randomize: options?.randomize !== false,
      clipShotTags: options?.clipShotTags,
      analyzedClips: options?.analyzedClips?.length ? options.analyzedClips : undefined,
    });
    const nextRecent = [...mergedAvoid, built.hookMeta.hookId].slice(-10);
    writeLs(LS_RECENT_HOOKS, nextRecent);

    return {
      ok: true,
      segments: built.segments,
      hookMeta: built.hookMeta,
      usedGemini: false,
    };
  },

  async syncScript(carId: string, segments: ScriptSegment[], autoDetectZones = false) {
    const boot = await this.bootstrap();
    const car = boot.inventory.find((c) => c.id === carId);
    if (!car) throw new Error("Колата не е намерена");
    const norm = segments.map((s, idx) => ({
      ...s,
      order: idx,
      zone: autoDetectZones ? detectZoneFromBulgarianText(s.text, s.zone) : s.zone,
    }));
    return { ok: true, segments: assignSynchronizedPhotosToSegments(car, norm) };
  },

  async previewTts(params: {
    text: string;
    engine: TtsEngineType;
    voiceName?: string;
    carId?: string;
  }) {
    const boot = await this.bootstrap();
    let prebundledTtsMap: Record<string, PrebundledTtsEntry> = {};
    if (params.carId) {
      const bundle = await loadStaticCarBundle(params.carId);
      prebundledTtsMap = bundle.tts;
    } else {
      for (const b of staticCarBundleCache.values()) {
        Object.assign(prebundledTtsMap, b.tts);
      }
    }

    const res = await synthesizeBrowserBulgarianAudio({
      text: params.text,
      engine: params.engine,
      prebundledTtsMap,
      googleCloudKey: boot.settings.googleCloudTtsApiKey,
      geminiKey: boot.settings.geminiApiKey,
      geminiVoiceName:
        params.engine === "gemini_studio"
          ? params.voiceName || boot.settings.geminiVoiceName
          : boot.settings.geminiVoiceName,
      elevenLabsKey: boot.settings.elevenLabsApiKey,
      elevenLabsVoiceId:
        params.engine === "elevenlabs"
          ? params.voiceName || boot.settings.elevenLabsVoiceId
          : boot.settings.elevenLabsVoiceId,
    });

    return {
      ok: true,
      engineLabel: res.engineLabel,
      durationSec: res.durationSec,
      audioDataUrl: res.audioDataUrl,
    };
  },

  async renderVideo(
    payload: RenderRequest,
    onProgress?: (pct: number, stage: string) => void,
    abortSignal?: AbortSignal,
  ) {
    if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");
    const [boot, bundle] = await Promise.all([
      this.bootstrap(),
      loadStaticCarBundle(payload.carId),
    ]);
    if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");
    const rawCar = boot.inventory.find((c) => c.id === payload.carId);
    if (!rawCar) throw new Error("Избраният автомобил не е намерен.");

    const effFps: 30 | 60 =
      (payload.targetFps ?? boot.settings.defaultRenderFps) === 30 ? 30 : 60;
    const reqWithFps: RenderRequest = {
      ...payload,
      targetFps: effFps,
    };

    const car: ClientCarListing = {
      ...rawCar,
      photos: rawCar.photos.map((p) => ({
        ...p,
        localPreviewUrl: bundle.photos[p.id] || p.localPreviewUrl || p.url,
      })),
    };

    const checkpointId = `photo_cp_${car.id}_${Date.now()}`;
    await savePendingRenderCheckpoint({
      kind: "photo_studio",
      checkpointId,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      lastPct: 5,
      lastStage: `Стартиране на 1080p • ${effFps} FPS HD рендер...`,
      resumeAttempts: 0,
      carTitle: car.title,
      request: reqWithFps,
    });

    const persistJobToLocalList = (finalJob: RenderedVideoJob) => {
      const currentJobs = readLs<RenderedVideoJob[]>(LS_JOBS, boot.jobs);
      const lsSafeJobs = [
        { ...finalJob, videoUrl: undefined, coverUrl: undefined },
        ...currentJobs
          .filter((j) => j.id !== finalJob.id)
          .map((j) => ({
            ...j,
            videoUrl: j.videoUrl?.startsWith("blob:") ? undefined : j.videoUrl,
            coverUrl: j.coverUrl?.startsWith("blob:") ? undefined : j.coverUrl,
          })),
      ];
      writeLs(LS_JOBS, lsSafeJobs);
    };

    const fetchRemoteWithTimeout = async (
      url: string,
      init: RequestInit,
      timeoutMs: number,
    ): Promise<Response> => {
      if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");
      const ctrl = new AbortController();
      const onParentAbort = () => ctrl.abort();
      abortSignal?.addEventListener("abort", onParentAbort, { once: true });
      const tid = globalThis.setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        return await fetch(url, { ...init, signal: ctrl.signal });
      } catch (err: any) {
        if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");
        throw err;
      } finally {
        globalThis.clearTimeout(tid);
        abortSignal?.removeEventListener("abort", onParentAbort);
      }
    };

    const explicitCloud = payload.renderLocation === "cloud_24_7";
    const preferLocalDevice = payload.renderLocation === "local_device";

    // ── Tier 1: Live Google Colab NVIDIA T4 GPU (`h264_nvenc`) or Custom Cloud Render Server ──
    if (!preferLocalDevice && (explicitCloud || boot.settings.preferCloudRender24x7 !== false)) {
      const liveServer = await resolveReachableCloudRenderServerInfo(boot.settings).catch(
        () => null,
      );
      if (liveServer && liveServer.baseUrl) {
        try {
          const gpuBadge = liveServer.gpuAccelerated
            ? `⚡ ${liveServer.gpuName || "NVIDIA GPU"} (${liveServer.videoEncoder})`
            : "☁️ Облачен Сървър";
          onProgress?.(10, `${gpuBadge} — стартирам ${effFps} FPS рендер...`);
          const res = await fetchRemoteWithTimeout(
            `${liveServer.baseUrl}/api/render`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ...reqWithFps,
                carSnapshot: rawCar,
              }),
            },
            180_000,
          );
          const data: any = await res.json().catch(() => null);
          if (res.ok && data?.ok && data?.job?.videoUrl) {
            onProgress?.(92, `${gpuBadge} — изтеглям готовото ${effFps} FPS MP4 видео...`);
            const resolveRemote = (u?: string) =>
              !u
                ? ""
                : /^https?:\/\//i.test(u)
                  ? u
                  : `${liveServer.baseUrl}${u.startsWith("/") ? "" : "/"}${u}`;
            const vidRes = await fetchRemoteWithTimeout(
              resolveRemote(data.job.videoUrl),
              {},
              45_000,
            );
            if (!vidRes.ok) throw new Error(`HTTP ${vidRes.status}`);
            const videoBlob = await vidRes.blob();
            let coverBlob: Blob | undefined;
            if (data.job.coverUrl) {
              coverBlob = await fetchRemoteWithTimeout(
                resolveRemote(data.job.coverUrl),
                {},
                15_000,
              )
                .then((r) => (r.ok ? r.blob() : undefined))
                .catch(() => undefined);
            }
            const hydrated = await saveRenderedVideoToVault({
              source: "photo_studio",
              job: {
                ...data.job,
                fps: data.job.fps || effFps,
                cloudProvider: liveServer.gpuAccelerated ? "colab_gpu" : "node_server",
              },
              videoBlob,
              coverBlob,
            });
            inMemoryBlobs.set(hydrated.job.id, {
              video: hydrated.videoBlob,
              cover: hydrated.coverBlob || undefined,
            });
            await clearPendingRenderCheckpoint("photo_studio");
            persistJobToLocalList(hydrated.job);
            return { ok: true, job: hydrated.job };
          }
        } catch (gpuErr: any) {
          if (abortSignal?.aborted || gpuErr?.message === "RENDER_ABORTED") {
            await clearPendingRenderCheckpoint("photo_studio");
            throw new Error("RENDER_ABORTED");
          }
          // Fall through seamlessly to 24/7 GitHub Cloud / local 60 FPS WebCodecs
        }
      }
    }

    const cloud24x7Available =
      (explicitCloud || boot.settings.preferCloudRender24x7 !== false) &&
      isGitHub24x7CloudRenderConfigured(boot.settings);

    const canRenderLocallyInBrowser =
      typeof window !== "undefined" &&
      typeof document !== "undefined" &&
      (typeof VideoEncoder !== "undefined" || typeof MediaRecorder !== "undefined");

    // ── Tier 2: IMMEDIATE Detached 24/7 GitHub Actions Cloud Render (survives closing Safari / locking iPhone!) ──
    if (!preferLocalDevice && cloud24x7Available) {
      let detachedCloudId = "";
      try {
        const cloudJob = await submitDetachedGitHubCloudPhotoRender({
          car,
          req: reqWithFps,
          settings: boot.settings,
          abortSignal,
          onCloudJobDetached: async (cloudJobId, repoRef) => {
            detachedCloudId = cloudJobId;
            await updatePendingRenderCheckpointProgress(
              "photo_studio",
              20,
              `✅ В 24/7 ОБЛАКА Е (${effFps} FPS)! Вече можете да затворите Safari или да заключите телефона — сървърът рендира сам!`,
              {
                resetAttempts: true,
                cloudJobId,
                cloudServerUrl: repoRef,
              },
            );
          },
          onProgress,
        });
        const vaulted = await getPersistedRenderedVideoById(cloudJob.id).catch(() => null);
        if (vaulted?.videoBlob) {
          inMemoryBlobs.set(cloudJob.id, {
            video: vaulted.videoBlob,
            cover: vaulted.coverBlob || undefined,
          });
        }
        await clearPendingRenderCheckpoint("photo_studio");
        persistJobToLocalList(cloudJob);
        return { ok: true, job: cloudJob };
      } catch (ghErr: any) {
        if (abortSignal?.aborted || ghErr?.message === "RENDER_ABORTED") {
          if (!detachedCloudId) {
            await clearPendingRenderCheckpoint("photo_studio");
          }
          throw new Error("RENDER_ABORTED");
        }
        if (detachedCloudId) {
          // Job is ALREADY running safely on the 24/7 GitHub server!
          // Keep the checkpoint & tracked cloud job intact so returning to Safari auto-downloads it.
          throw ghErr;
        }
        // Cloud queue unreachable before dispatch -> seamlessly fall back to on-device 60 FPS WebCodecs
        console.warn(
          "[photo-studio] 24/7 GitHub Cloud unavailable before dispatch, falling back to local WebCodecs:",
          ghErr,
        );
      }
    }

    // ── Tier 3: Instant On-Device 60 FPS WebCodecs Engine (~15s) + Best-Effort On-Close Cloud Handover ──
    if (canRenderLocallyInBrowser) {
      let lastCheckpointWriteAt = 0;
      let localRenderSettled = false;
      const bgCloudState: {
        promise: Promise<{ jobId: string; repo: string; token: string }> | null;
        jobId: string;
      } = {
        promise: null,
        jobId: "",
      };

      const triggerBackgroundCloudBackupIfHidden = () => {
        if (
          preferLocalDevice ||
          !cloud24x7Available ||
          localRenderSettled ||
          bgCloudState.promise ||
          abortSignal?.aborted
        ) {
          return;
        }
        const pending = dispatchDetachedGitHubCloudPhotoJob({
          car,
          req: reqWithFps,
          settings: boot.settings,
          keepalive: true,
        }).then(async (dispatched) => {
          if (localRenderSettled || abortSignal?.aborted) {
            untrackPendingGitHubCloudJob(dispatched.jobId);
            return dispatched;
          }
          bgCloudState.jobId = dispatched.jobId;
          await updatePendingRenderCheckpointProgress(
            "photo_studio",
            20,
            `☁️ 24/7 Облачен ${effFps} FPS рендер (продължава и при затворен Safari / iPhone)...`,
            {
              resetAttempts: true,
              cloudJobId: dispatched.jobId,
              cloudServerUrl: `github:${dispatched.repo}`,
            },
          );
          return dispatched;
        });
        bgCloudState.promise = pending;
        void pending.catch(() => {
          bgCloudState.promise = null;
        });
      };

      const onVisChange = () => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          triggerBackgroundCloudBackupIfHidden();
        }
      };
      const onPageHide = () => {
        triggerBackgroundCloudBackupIfHidden();
      };

      if (!preferLocalDevice && cloud24x7Available) {
        document.addEventListener("visibilitychange", onVisChange);
        window.addEventListener("pagehide", onPageHide);
        if (document.visibilityState === "hidden") {
          triggerBackgroundCloudBackupIfHidden();
        }
      }

      try {
        const rendered = await renderCarVideoInBrowser({
          car,
          req: reqWithFps,
          prebundledTtsMap: bundle.tts,
          googleCloudKey: boot.settings.googleCloudTtsApiKey,
          geminiKey: boot.settings.geminiApiKey,
          geminiVoiceName: boot.settings.geminiVoiceName,
          elevenLabsKey: boot.settings.elevenLabsApiKey,
          elevenLabsVoiceId: boot.settings.elevenLabsVoiceId,
          caption: buildCaption(car),
          abortSignal,
          onProgress: (pct, stage) => {
            onProgress?.(pct, stage);
            const now = Date.now();
            if (now - lastCheckpointWriteAt > 1800 && !bgCloudState.jobId) {
              lastCheckpointWriteAt = now;
              void updatePendingRenderCheckpointProgress("photo_studio", pct, stage);
            }
          },
        });

        localRenderSettled = true;
        if (abortSignal?.aborted) {
          if (bgCloudState.jobId) untrackPendingGitHubCloudJob(bgCloudState.jobId);
          await clearPendingRenderCheckpoint("photo_studio");
          throw new Error("RENDER_ABORTED");
        }

        if (bgCloudState.jobId) {
          untrackPendingGitHubCloudJob(bgCloudState.jobId);
        }

        const hydrated = await saveRenderedVideoToVault({
          source: "photo_studio",
          job: rendered.job,
          videoBlob: rendered.videoBlob,
          coverBlob: rendered.coverBlob,
        });
        inMemoryBlobs.set(rendered.job.id, {
          video: hydrated.videoBlob,
          cover: hydrated.coverBlob || rendered.coverBlob,
        });
        if (
          rendered.job.videoUrl &&
          rendered.job.videoUrl !== hydrated.videoUrl &&
          rendered.job.videoUrl.startsWith("blob:")
        ) {
          try {
            URL.revokeObjectURL(rendered.job.videoUrl);
          } catch {}
        }
        if (
          rendered.job.coverUrl &&
          rendered.job.coverUrl !== hydrated.coverUrl &&
          rendered.job.coverUrl.startsWith("blob:")
        ) {
          try {
            URL.revokeObjectURL(rendered.job.coverUrl);
          } catch {}
        }
        await clearPendingRenderCheckpoint("photo_studio");
        persistJobToLocalList(hydrated.job);
        return { ok: true, job: hydrated.job };
      } catch (localErr: any) {
        if (abortSignal?.aborted || localErr?.message === "RENDER_ABORTED") {
          localRenderSettled = true;
          if (bgCloudState.jobId) untrackPendingGitHubCloudJob(bgCloudState.jobId);
          await clearPendingRenderCheckpoint("photo_studio");
          throw new Error("RENDER_ABORTED");
        }
        if (preferLocalDevice || !cloud24x7Available) {
          localRenderSettled = true;
          await clearPendingRenderCheckpoint("photo_studio");
          throw localErr;
        }
        // Local hardware encoder failed (e.g. backgrounded iOS session): finish seamlessly via 24/7 GitHub Cloud!
        if (bgCloudState.promise) {
          try {
            const dispatched = await bgCloudState.promise;
            const completed = await pollGitHubCloudRenderJobToCompletion({
              repo: dispatched.repo,
              token: dispatched.token,
              jobId: dispatched.jobId,
              maxWaitMs: 420_000,
              abortSignal,
              onProgress,
            });
            const vaulted = await getPersistedRenderedVideoById(completed.job.id).catch(() => null);
            if (vaulted?.videoBlob) {
              inMemoryBlobs.set(completed.job.id, {
                video: vaulted.videoBlob,
                cover: vaulted.coverBlob || undefined,
              });
            }
            await clearPendingRenderCheckpoint("photo_studio");
            persistJobToLocalList(completed.job);
            return { ok: true, job: completed.job };
          } catch (bgCloudErr: any) {
            if (abortSignal?.aborted || bgCloudErr?.message === "RENDER_ABORTED") {
              await clearPendingRenderCheckpoint("photo_studio");
              throw new Error("RENDER_ABORTED");
            }
            throw bgCloudErr;
          }
        }
        throw localErr;
      } finally {
        if (cloud24x7Available) {
          document.removeEventListener("visibilitychange", onVisChange);
          window.removeEventListener("pagehide", onPageHide);
        }
      }
    }

    await clearPendingRenderCheckpoint("photo_studio");
    throw new Error("Браузърът не поддържа локално видео кодиране и облачният сървър е изключен.");
  },

  async recordClientJob(job: RenderedVideoJob) {
    const rawJobs = readLs<RenderedVideoJob[]>(LS_JOBS, []);
    const cleanMeta: RenderedVideoJob = {
      ...job,
      videoUrl: job.videoUrl?.startsWith("blob:") ? undefined : job.videoUrl,
      coverUrl: job.coverUrl?.startsWith("blob:") ? undefined : job.coverUrl,
    };
    const nextRaw = [cleanMeta, ...rawJobs.filter((j) => j.id !== job.id)];
    writeLs(LS_JOBS, nextRaw);
    const merged = await mergeJobsWithPersistedVault(nextRaw);
    return { ok: true, jobs: merged };
  },

  async deleteJob(jobId: string) {
    inMemoryBlobs.delete(jobId);
    markCloudVaultJobDismissedLocally(jobId);
    await deletePersistedRenderedVideo(jobId);
    const rawJobs = readLs<RenderedVideoJob[]>(LS_JOBS, []);
    const nextRaw = rawJobs.filter((j) => j.id !== jobId);
    writeLs(LS_JOBS, nextRaw);
    const merged = await mergeJobsWithPersistedVault(nextRaw);
    return { ok: true, jobs: merged };
  },

  async clearAllJobs() {
    const rawJobs = readLs<RenderedVideoJob[]>(LS_JOBS, []);
    markAllCloudVaultJobsDismissedLocally([
      ...rawJobs.map((j) => j.id),
      ...Array.from(inMemoryBlobs.keys()),
    ]);
    inMemoryBlobs.clear();
    await clearAllPersistedRenderedVideosAndCheckpoints();
    writeLs(LS_JOBS, []);
    return { ok: true, jobs: [] as RenderedVideoJob[] };
  },

  async getJobs() {
    const boot = await this.bootstrap();
    return { ok: true, jobs: boot.jobs };
  },

  async publishJob(
    jobId: string,
    params?: {
      platforms?: UploadPlatform[];
      postMode?: UploadPostMode;
      caption?: string;
    },
    opts?: { skipStaticSeedFetch?: boolean },
  ) {
    const boot = opts?.skipStaticSeedFetch
      ? {
          autopilot: readLs<Partial<AutopilotConfig>>(LS_AUTOPILOT, {}),
          ledger: readLs<PublishedCarRecord[]>(LS_LEDGER, []),
          inventory: readLs<ClientCarListing[]>(LS_INVENTORY, []),
          jobs: await mergeJobsWithPersistedVault(readLs<RenderedVideoJob[]>(LS_JOBS, [])),
        }
      : await this.bootstrap();
    const job = boot.jobs.find((j) => j.id === jobId);
    if (!job) throw new Error("Видеото не е намерено.");

    // Strict Anti-Duplicate Check
    const dup = boot.ledger.find(
      (r) =>
        r.carId === job.carId ||
        (job.carSignature && r.carSignature === job.carSignature),
    );
    if (dup) {
      throw new Error(
        `Защита от дублиране: „${dup.carTitle}“ вече е качена на ${dup.publishedAtSofia} (${dup.requestId}).`,
      );
    }

    const rawKey = (boot.autopilot.uploadPostApiKey || "").trim().replace(/^Apikey\s+/i, "");
    const user = (boot.autopilot.uploadPostUser || "").trim();
    if (!rawKey || rawKey.includes("••••")) {
      throw new Error("Въведете и запазете Вашия Upload-Post API ключ в секция Автопилот.");
    }
    if (!user) {
      throw new Error("Въведете Upload-Post User в секция Автопилот.");
    }

    const persisted = await getPersistedRenderedVideoById(job.id);
    let videoBlob = persisted?.videoBlob || inMemoryBlobs.get(job.id)?.video;
    let coverBlob = persisted?.coverBlob || inMemoryBlobs.get(job.id)?.cover || undefined;

    if (!videoBlob && job.videoUrl) {
      const vr = await fetch(job.videoUrl);
      videoBlob = await vr.blob();
    }
    if (!coverBlob && job.coverUrl) {
      const cr = await fetch(job.coverUrl);
      coverBlob = await cr.blob();
    }
    if (!videoBlob) {
      throw new Error("Видео файлът не е наличен на устройството. Рендирайте видеото отново.");
    }

    const platforms = params?.platforms || boot.autopilot.uploadPostPlatforms || ["tiktok"];
    const postMode = params?.postMode || boot.autopilot.postMode || "DIRECT_POST";
    const captionText = (params?.caption || job.caption || job.carTitle).slice(0, 2200);

    const form = new FormData();
    form.append("user", user);
    form.append("title", captionText);
    form.append("tiktok_description", captionText);
    for (const p of platforms) form.append("platform[]", p);

    if (postMode === "MEDIA_UPLOAD") {
      form.append("post_mode", "MEDIA_UPLOAD");
      form.append("tiktokPostMode", "MEDIA_UPLOAD");
      form.append("upload_to_draft", "true");
      form.append("privacy_level", "SELF_ONLY");
    } else if (postMode === "SELF_ONLY") {
      form.append("post_mode", "DIRECT_POST");
      form.append("tiktokPostMode", "DIRECT_POST");
      form.append("privacy_level", "SELF_ONLY");
      form.append("tiktok_privacy_level", "SELF_ONLY");
    } else {
      form.append("post_mode", "DIRECT_POST");
      form.append("tiktokPostMode", "DIRECT_POST");
      form.append("privacy_level", "PUBLIC_TO_EVERYONE");
      form.append("tiktok_privacy_level", "PUBLIC_TO_EVERYONE");
    }

    form.append(
      "video",
      videoBlob,
      videoBlob.type?.includes("webm") ? "is-auto-varna-ad.webm" : "is-auto-varna-ad.mp4",
    );
    if (coverBlob) {
      form.append("cover", coverBlob, "is-auto-varna-cover.jpg");
      form.append("tiktok_cover", coverBlob, "is-auto-varna-cover.jpg");
    }

    const res = await fetch("https://api.upload-post.com/api/upload", {
      method: "POST",
      headers: { Authorization: `Apikey ${rawKey}` },
      body: form,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || json?.success === false) {
      throw new Error(json?.message || json?.error || `Upload-Post HTTP ${res.status}`);
    }

    const requestId = String(json?.request_id || json?.id || `up_${Date.now()}`);
    const sofia = getSofiaClockNow();
    const rec: PublishedCarRecord = {
      carId: job.carId,
      externalId: job.carId,
      carSignature: job.carSignature,
      carTitle: job.carTitle,
      sourceUrl: job.sourceUrl,
      jobId: job.id,
      videoSha256: `sha_${job.id}`,
      platforms,
      postMode,
      requestId,
      publishedAt: Date.now(),
      publishedAtSofia: sofia.fullBulgarianText,
    };

    const nextLedger = [rec, ...boot.ledger];
    const nextJobs = boot.jobs.map((j) =>
      j.id === job.id
        ? { ...j, uploadPostPublished: true, uploadPostRequestId: requestId }
        : j,
    );
    writeLs(LS_LEDGER, nextLedger);
    writeLs(LS_JOBS, nextJobs);

    return {
      ok: true,
      published: true,
      requestId,
      jobs: nextJobs,
      ledger: nextLedger,
      inventory: hydratePublishedFlag(boot.inventory, nextLedger),
    };
  },

  async saveSettings(patch: Partial<StudioSettings>) {
    const boot = await this.bootstrap();
    const resolveSecretPatch = (nextVal: string | undefined, prevVal: string | undefined): string => {
      if (nextVal === undefined) return prevVal || "";
      const trimmed = String(nextVal).trim();
      if (trimmed.includes("••••")) return prevVal || "";
      return trimmed;
    };
    const resolvedCloudKey = resolveSecretPatch(
      patch.googleCloudTtsApiKey,
      boot.settings.googleCloudTtsApiKey,
    );
    const resolvedGeminiKey = resolveSecretPatch(patch.geminiApiKey, boot.settings.geminiApiKey);
    const resolvedElevenKey = resolveSecretPatch(
      patch.elevenLabsApiKey,
      boot.settings.elevenLabsApiKey,
    );
    const resolvedGhToken = resolveSecretPatch(
      patch.githubCloudRenderToken,
      boot.settings.githubCloudRenderToken,
    );

    const explicitEngineChange =
      patch.ttsEngine !== undefined && patch.ttsEngine !== boot.settings.ttsEngine;
    let resolvedEngine: TtsEngineType = patch.ttsEngine || boot.settings.ttsEngine || "google_free";
    if (!explicitEngineChange && resolvedEngine === "google_free") {
      if (resolvedGeminiKey && resolvedGeminiKey !== boot.settings.geminiApiKey) {
        resolvedEngine = "gemini_studio";
      } else if (resolvedElevenKey && resolvedElevenKey !== boot.settings.elevenLabsApiKey) {
        resolvedEngine = "elevenlabs";
      } else if (resolvedCloudKey && resolvedCloudKey !== boot.settings.googleCloudTtsApiKey) {
        resolvedEngine = "google_cloud";
      }
    }

    const next: StudioSettings = {
      ...boot.settings,
      ...patch,
      ttsEngine: resolvedEngine,
      googleCloudTtsApiKey: resolvedCloudKey,
      geminiApiKey: resolvedGeminiKey,
      elevenLabsApiKey: resolvedElevenKey,
      githubCloudRenderToken: resolvedGhToken,
      githubCloudRenderRepo:
        (patch.githubCloudRenderRepo ?? boot.settings.githubCloudRenderRepo)?.trim() ||
        "orhanislam/Video-generator-for-IS-AUTO",
      preferCloudRender24x7:
        patch.preferCloudRender24x7 ?? boot.settings.preferCloudRender24x7 ?? true,
      defaultRenderFps:
        (patch.defaultRenderFps ?? boot.settings.defaultRenderFps) === 30 ? 30 : 60,
      branding: {
        ...boot.settings.branding,
        ...(patch.branding || {}),
      },
    };
    writeLs(LS_SETTINGS, next);
    return {
      ok: true,
      settings: {
        ...next,
        hasGeminiApiKey: Boolean(next.geminiApiKey),
        hasGoogleCloudTtsApiKey: Boolean(next.googleCloudTtsApiKey),
        hasElevenLabsApiKey: Boolean(next.elevenLabsApiKey),
        hasGithubCloudRenderToken: Boolean(next.githubCloudRenderToken),
      },
    };
  },

  async saveAutopilot(patch: Partial<AutopilotConfig>) {
    const boot = await this.bootstrap();
    const nextUploadKey =
      patch.uploadPostApiKey === undefined
        ? boot.autopilot.uploadPostApiKey
        : String(patch.uploadPostApiKey).includes("••••")
          ? boot.autopilot.uploadPostApiKey
          : String(patch.uploadPostApiKey).trim();
    const next: AutopilotConfig = {
      ...boot.autopilot,
      ...patch,
      uploadPostApiKey: nextUploadKey,
    };
    writeLs(LS_AUTOPILOT, next);
    return {
      ok: true,
      autopilot: {
        ...next,
        hasUploadPostApiKey: Boolean(next.uploadPostApiKey),
      },
    };
  },

  async runAutopilotNow() {
    const boot = await this.bootstrap();
    const nextCar = boot.inventory.find((c) => c.isOutdoorDaylight && !c.publishedInfo);
    if (!nextCar) {
      throw new Error("Всички налични Outdoor коли вече са публикувани (Защитата от дублиране е активна).");
    }

    const scriptRes = await this.generateScript(nextCar.id, "dynamic_reel", { randomize: true });
    const segments = scriptRes.segments;
    const renderRes = await this.renderVideo({
      carId: nextCar.id,
      segments,
      aspectRatio: boot.autopilot.aspectRatio,
      framingMode: boot.autopilot.framingMode,
      ttsEngine: boot.autopilot.ttsEngine,
      branding: boot.settings.branding,
      isAutopilot: true,
    });

    const sofia = getSofiaClockNow();
    let msg = `Рендирано ${boot.autopilot.aspectRatio} HD видео за „${nextCar.title}“.`;

    if (
      boot.autopilot.uploadPostEnabled &&
      boot.autopilot.uploadPostApiKey &&
      !boot.autopilot.uploadPostApiKey.includes("••••")
    ) {
      const pub = await this.publishJob(renderRes.job.id);
      msg = `Рендирано и качено в Upload-Post (${pub.requestId})!`;
    }

    const refreshed = await this.bootstrap();
    const updatedAp: AutopilotConfig = {
      ...refreshed.autopilot,
      totalAutopilotVideos: (refreshed.autopilot.totalAutopilotVideos || 0) + 1,
      lastRunStatus: "completed",
      lastRunMessage: msg,
      historyLog: [
        {
          id: `h_${Date.now()}`,
          timestamp: Date.now(),
          sofiaTime: `${sofia.dateYmd} ${sofia.timeHms}`,
          carId: nextCar.id,
          carTitle: nextCar.title,
          jobId: renderRes.job.id,
          action: "render" as const,
          status: "success" as const,
          message: msg,
        },
        ...(refreshed.autopilot.historyLog || []),
      ].slice(0, 40),
    };
    writeLs(LS_AUTOPILOT, updatedAp);

    const finalBoot = await this.bootstrap();
    return {
      ok: true,
      message: msg,
      renderedJobs: [renderRes.job],
      autopilot: finalBoot.autopilot,
      jobs: finalBoot.jobs,
      ledger: finalBoot.ledger,
      inventory: finalBoot.inventory,
    };
  },

  async unlockLedgerCar(carId: string) {
    const boot = await this.bootstrap();
    const nextLedger = boot.ledger.filter((r) => r.carId !== carId);
    writeLs(LS_LEDGER, nextLedger);
    return {
      ok: true,
      ledger: nextLedger,
      inventory: hydratePublishedFlag(boot.inventory, nextLedger),
    };
  },
};
