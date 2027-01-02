import cors from "cors";
import crypto from "crypto";
import express from "express";
import fs from "fs/promises";
import os from "os";
import path from "path";
import sharp from "sharp";
import type {
  CarListing,
  PhotoShotTag,
  PhotoZone,
  RenderedVideoJob,
  RenderRequest,
  ScriptSegment,
} from "../shared/types.js";
import {
  formatShortZoneBadge,
  inferZoneFromShotTag,
  PHOTO_SHOT_LABELS_BG,
  VALID_PHOTO_SHOT_TAGS,
} from "../shared/photo-shot-tags.js";
import { inferShotTagFromBulgarianLabel } from "../shared/script-sync.js";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver.js";
import {
  analyzeClipBatchesWithGeminiVision,
  identifyCarListingFromHeroFramesWithGemini,
  type ClipVisionBatchItem,
  type CompactCatalogEntryForVision,
} from "../shared/vision-recognition.js";
import {
  detectLicensePlateBoxWithGeminiVision,
  enhanceCarPhotoWithGeminiAi,
  type PhotoStudioAiQualityTier,
  type PhotoStudioAiSceneId,
} from "../shared/photo-studio-ai.js";
import { reclassifyCachedCarGalleryPhotos } from "./photo-classifier.js";
import { isAutopilotBusy, runAutopilotCycle, startAutopilotScheduler } from "./autopilot.js";
import { importSingleListing, syncOutdoorCarPricesAndDates } from "./scraper.js";
import {
  getCatalogWatcherSnapshot,
  isCatalogWatcherRunning,
  runCatalogWatchCycle,
  startCatalogWatcher,
  updateCatalogWatcherConfig,
} from "./watcher.js";
import {
  assignSynchronizedPhotosToSegments,
  detectZoneFromBulgarianText,
  generateSynchronizedBulgarianScript,
  generateSynchronizedBulgarianScriptWithMeta,
  type ScriptStylePreset,
} from "./script-generator.js";
import { getSofiaTime } from "./sofia-time.js";
import {
  alignPresenterSessionCues,
  createPresenterVideoSession,
  getPresenterRenderJob,
  getPresenterSession,
  startPresenterVideoRenderJob,
  transcribePresenterSessionWithGemini,
} from "./presenter-video-processor.js";
import {
  getTikTokStudioConnectionStatus,
  importTikTokStudioCsvToServer,
  readPersistedTikTokAnalytics,
  readWatchedVideosCache,
  saveTikTokStudioCookiesOnServer,
  syncTikTokAccountAnalytics,
  watchTikTokVideoRealtime,
} from "./tiktok-analytics.js";
import {
  buildIsAutoBotSystemPrompt,
  extractTikTokVideoUrl,
  sendIsAutoBotChat,
  type BotCastMode,
  type BotChatMessage,
  type BotVisualAttachment,
} from "../shared/isauto-bot-engine.js";
import {
  deleteJob,
  ensureDataDirs,
  isMaskedSecret,
  PHOTO_CACHE_DIR,
  readAutopilotConfig,
  readInventory,
  readJobs,
  readPublishedLedger,
  readScanDiagnostics,
  readSettings,
  removeLedgerRecord,
  RENDERS_DIR,
  saveAutopilotConfig,
  saveSettings,
  toClientSafeAutopilotConfig,
  toClientSafeSettings,
  updateCarInInventory,
} from "./storage.js";
import {
  createDetachedServerClipRenderJob,
  detectServerFfmpegGpuSupport,
  getServerClipRenderJobById,
  registerServerClipJobEvictionListener,
  startDetachedServerClipRenderJob,
  storeServerClipRenderMediaSlot,
  type ServerClipRenderManifest,
} from "./clip-director-server-renderer.js";
import { synthesizeSingleBulgarianClip } from "./tts-engine.js";
import { publishJobToUploadPost } from "./upload-post.js";
import { renderCarCommercialVideo } from "./video-renderer.js";
import {
  assertSafeExternalHttpUrl,
  assertSafeExternalHttpUrlWithDns,
  isPathInsideDir,
  timingSafeEqualString,
} from "./security.js";

const app = express();
const PORT = Number(process.env.PORT || 3030);

const EXTRA_ALLOWED_ORIGINS = new Set(
  String(process.env.STUDIO_ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean),
);

function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // Same-origin or non-browser client
  const clean = origin.trim().replace(/\/+$/, "");
  if (EXTRA_ALLOWED_ORIGINS.has(clean)) return true;
  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
    if (parsed.protocol === "https:" && host === "orhanislam.github.io") return true;
    return false;
  } catch {
    return false;
  }
}

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

app.use(
  cors({
    origin: (origin, cb) => {
      if (isAllowedCorsOrigin(origin)) cb(null, true);
      else cb(null, false);
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Studio-Token", "X-File-Name"],
  }),
);
app.use(express.json({ limit: "12mb" }));

const CONFIGURED_STUDIO_API_TOKEN = String(process.env.STUDIO_API_TOKEN || "").trim();
if (CONFIGURED_STUDIO_API_TOKEN) {
  app.use("/api", (req, res, next) => {
    if (req.method === "OPTIONS" || req.path === "/health") {
      next();
      return;
    }
    const authHeader = String(req.headers.authorization || "");
    const bearer = authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : "";
    const headerTok = String(req.headers["x-studio-token"] || "").trim();
    const provided = bearer || headerTok;
    if (!provided || !timingSafeEqualString(provided, CONFIGURED_STUDIO_API_TOKEN)) {
      res.status(401).json({ ok: false, error: "Изисква се валиден STUDIO_API_TOKEN." });
      return;
    }
    next();
  });
}

// Serve cached normalized photos and rendered MP4/cover/audio files
app.use("/media/photos", express.static(PHOTO_CACHE_DIR, { maxAge: "7d" }));
app.use("/media/renders", express.static(RENDERS_DIR, { maxAge: "1h" }));

const inFlightRenders = new Map<string, RenderedVideoJob>();
registerServerClipJobEvictionListener((evictedJobId) => {
  inFlightRenders.delete(evictedJobId);
});

function mergeInFlightJobs(savedJobs: RenderedVideoJob[]): RenderedVideoJob[] {
  const savedIds = new Set(savedJobs.map((j) => j.id));
  const prepended: RenderedVideoJob[] = [];
  for (const live of inFlightRenders.values()) {
    if (!savedIds.has(live.id)) {
      prepended.push(live);
    }
  }
  prepended.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return [...prepended, ...savedJobs.map((j) => inFlightRenders.get(j.id) || j)];
}

let activeScanState: {
  running: boolean;
  message: string;
  progress: number;
  currentPage?: number;
  totalPages?: number;
} = {
  running: false,
  message: "Готов за сканиране",
  progress: 0,
};

function decorateCarsWithLocalPhotoUrls<T extends { photos: Array<{ localCachePath?: string; url: string }> }>(
  cars: T[],
): T[] {
  return cars.map((c) => ({
    ...c,
    photos: c.photos.map((p) => ({
      ...p,
      localPreviewUrl: p.localCachePath ? `/media/photos/${path.basename(p.localCachePath)}` : p.url,
    })),
  }));
}

// 0. Healthcheck & Keep-Alive Endpoint (for Docker / Cloud / Google Colab GPU / cron-job.org keep-alive)
app.get("/api/health", async (_req, res) => {
  try {
    const sofia = getSofiaTime();
    const gpu = await detectServerFfmpegGpuSupport().catch(() => ({
      gpuAccelerated: false,
      encoder: "libx264" as const,
      gpuName: undefined,
      defaultFps: 60 as const,
      proFx: undefined,
    }));
    res.json({
      ok: true,
      service: "is-auto-varna-video-studio",
      sofiaTime: sofia.timeHms,
      sofiaDate: sofia.dateYmd,
      uptimeSec: Math.round(process.uptime()),
      gpuAccelerated: gpu.gpuAccelerated,
      videoEncoder: gpu.encoder,
      gpuName: gpu.gpuName || null,
      defaultFps: gpu.defaultFps,
      proFx: gpu.proFx || null,
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 1. Studio Bootstrap State
app.get("/api/bootstrap", async (_req, res) => {
  try {
    await ensureDataDirs();
    const [settings, autopilot, inventory, diagnostics, jobs, ledger, watcher] = await Promise.all([
      readSettings(),
      readAutopilotConfig(),
      readInventory(),
      readScanDiagnostics(),
      readJobs(),
      readPublishedLedger(),
      getCatalogWatcherSnapshot(),
    ]);

    const mergedScanState = watcher.running
      ? {
          running: true,
          message: watcher.message,
          progress: watcher.progress,
          currentPage: watcher.currentPage,
          totalPages: watcher.totalPages,
        }
      : activeScanState;

    res.json({
      ok: true,
      sofiaClock: getSofiaTime(),
      scanState: mergedScanState,
      autopilotBusy: isAutopilotBusy(),
      watcher,
      settings: toClientSafeSettings(settings),
      autopilot: toClientSafeAutopilotConfig(autopilot),
      inventory: decorateCarsWithLocalPhotoUrls(inventory),
      diagnostics,
      jobs: mergeInFlightJobs(jobs),
      ledger,
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 2. Scan IS AUTO Varna Inventory (all pages, visual БЕЗ ШАТРА filter)
app.post("/api/scan", async (req, res) => {
  if (activeScanState.running || isCatalogWatcherRunning()) {
    res.status(409).json({ ok: false, error: "В момента вече тече прелистване и сканиране на обявите." });
    return;
  }

  activeScanState = { running: true, message: "Стартиране на многостраничния скенер БЕЗ шатра...", progress: 3 };
  try {
    const settings = await readSettings();
    const maxCars = req.body?.maxCars !== undefined ? Number(req.body.maxCars) : 0;
    const mode = req.body?.mode === "full_all_pages" ? "full_all_pages" : "watch_new";
    const strictNoTentOnly =
      req.body?.strictNoTentOnly !== undefined ? Boolean(req.body.strictNoTentOnly) : true;
    const dealerUrl = String(req.body?.dealerUrl || settings.dealerUrl || "https://isautovarna.mobile.bg");
    const proxyUrl = String(
      req.body?.proxyUrl !== undefined ? req.body.proxyUrl : settings.mobileBgProxyUrl || "",
    );

    await assertSafeExternalHttpUrlWithDns(dealerUrl, { label: "dealerUrl" });
    if (proxyUrl.trim()) {
      await assertSafeExternalHttpUrlWithDns(proxyUrl.trim(), {
        label: "proxyUrl",
        allowCredentials: true,
      });
    }

    const result = await runCatalogWatchCycle({
      dealerUrl,
      proxyUrl,
      maxCars,
      mode,
      strictNoTentOnly,
      trigger: "manual",
      onProgress: (msg, pct, meta) => {
        activeScanState = {
          running: true,
          message: msg,
          progress: pct,
          currentPage: meta?.currentPage,
          totalPages: meta?.totalPages,
        };
      },
    });

    if (!result.ok) {
      activeScanState = { running: false, message: result.error || "Грешка", progress: 0 };
      res.status(500).json({ ok: false, error: result.error || "Грешка при сканиране" });
      return;
    }

    activeScanState = { running: false, message: result.watcher.message, progress: 100 };
    invalidateThumbAtlasCache();
    res.json({
      ok: true,
      cars: decorateCarsWithLocalPhotoUrls(result.cars),
      newlyImportedCount: result.newlyImportedCars.length,
      diagnostics: result.diagnostics,
      watcher: result.watcher,
    });
  } catch (err: any) {
    activeScanState = {
      running: false,
      message: `Грешка: ${err?.message || err}`,
      progress: 0,
    };
    const isValidationErr = /Забранен|Непозволен|Невалиден/i.test(String(err?.message || ""));
    res.status(isValidationErr ? 400 : 500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.get("/api/scan/status", async (_req, res) => {
  try {
    const watcher = await getCatalogWatcherSnapshot();
    const scanState = watcher.running
      ? {
          running: true,
          message: watcher.message,
          progress: watcher.progress,
          currentPage: watcher.currentPage,
          totalPages: watcher.totalPages,
        }
      : activeScanState;
    res.json({ ok: true, scanState, watcher });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 2b. Continuous Paginated "БЕЗ ШАТРА" Catalog Watcher Endpoints
app.get("/api/watcher/status", async (_req, res) => {
  try {
    const watcher = await getCatalogWatcherSnapshot();
    res.json({ ok: true, watcher });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/watcher/config", async (req, res) => {
  try {
    const watcher = await updateCatalogWatcherConfig(req.body || {});
    res.json({ ok: true, watcher });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/watcher/run-now", async (req, res) => {
  if (activeScanState.running || isCatalogWatcherRunning()) {
    res.status(409).json({ ok: false, error: "Вече тече проверка за нови обяви БЕЗ шатра." });
    return;
  }

  const mode = req.body?.mode === "full_all_pages" ? "full_all_pages" : "watch_new";
  activeScanState = { running: true, message: "Проверка за нови обяви БЕЗ шатра...", progress: 3 };
  try {
    const result = await runCatalogWatchCycle({
      mode,
      trigger: "manual",
      strictNoTentOnly:
        req.body?.strictNoTentOnly !== undefined ? Boolean(req.body.strictNoTentOnly) : undefined,
      onProgress: (msg, pct, meta) => {
        activeScanState = {
          running: true,
          message: msg,
          progress: pct,
          currentPage: meta?.currentPage,
          totalPages: meta?.totalPages,
        };
      },
    });
    activeScanState = {
      running: false,
      message: result.watcher.message,
      progress: result.ok ? 100 : 0,
    };
    if (!result.ok) {
      res.status(500).json({ ok: false, error: result.error, watcher: result.watcher });
      return;
    }
    invalidateThumbAtlasCache();
    res.json({
      ok: true,
      cars: decorateCarsWithLocalPhotoUrls(result.cars),
      newlyImportedCount: result.newlyImportedCars.length,
      diagnostics: result.diagnostics,
      watcher: result.watcher,
    });
  } catch (err: any) {
    activeScanState = { running: false, message: `Грешка: ${err?.message || err}`, progress: 0 };
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 2c. Fast live price-change & mobile.bg update-date check for all БЕЗ ШАТРА cars
app.post("/api/prices/check", async (_req, res) => {
  if (activeScanState.running || isCatalogWatcherRunning()) {
    res.status(409).json({
      ok: false,
      error: "В момента тече сканиране на каталога. Изчакайте да приключи.",
    });
    return;
  }
  try {
    const result = await syncOutdoorCarPricesAndDates({
      fetchExactTimeForRecent: true,
    });
    res.json({
      ok: true,
      cars: decorateCarsWithLocalPhotoUrls(result.cars),
      priceChangesCount: result.priceChangedCars.length,
      matchedOutdoorCount: result.matchedOutdoorCount,
      checkedAt: result.checkedAt,
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 3. Direct URL / Pasted HTML Import from mobile.bg
app.post("/api/import-listing", async (req, res) => {
  try {
    const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
    const rawHtml = typeof req.body?.html === "string" ? req.body.html.trim() : "";
    if (rawUrl) {
      await assertSafeExternalHttpUrlWithDns(rawUrl, { label: "URL на обява" });
    }
    const settings = await readSettings();
    const car = await importSingleListing({
      url: rawUrl || undefined,
      html: rawHtml || undefined,
      proxyUrl: settings.mobileBgProxyUrl,
    });
    invalidateThumbAtlasCache(car.id);
    const inventory = await readInventory();
    res.json({
      ok: true,
      car: decorateCarsWithLocalPhotoUrls([car])[0],
      inventory: decorateCarsWithLocalPhotoUrls(inventory),
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

// 3b. Single-Request Batch Thumbnail Atlas (eliminates burst parallel image requests, bounded LRU max 50)
const MAX_THUMB_ATLAS_CACHE_ENTRIES = 50;
const thumbAtlasCache = new Map<string, Record<string, string>>();

function getThumbAtlasCache(carId: string): Record<string, string> | undefined {
  const hit = thumbAtlasCache.get(carId);
  if (!hit) return undefined;
  thumbAtlasCache.delete(carId);
  thumbAtlasCache.set(carId, hit);
  return hit;
}

function setThumbAtlasCache(carId: string, atlas: Record<string, string>): void {
  thumbAtlasCache.delete(carId);
  thumbAtlasCache.set(carId, atlas);
  while (thumbAtlasCache.size > MAX_THUMB_ATLAS_CACHE_ENTRIES) {
    const oldestKey = thumbAtlasCache.keys().next().value;
    if (oldestKey === undefined) break;
    thumbAtlasCache.delete(oldestKey);
  }
}

function invalidateThumbAtlasCache(carId?: string): void {
  if (carId) {
    thumbAtlasCache.delete(carId);
  } else {
    thumbAtlasCache.clear();
  }
}

app.get("/api/cars/:carId/thumbnails", async (req, res) => {
  try {
    const { carId } = req.params;
    const cached = getThumbAtlasCache(carId);
    if (cached) {
      res.json({ ok: true, thumbnails: cached });
      return;
    }

    const inventory = await readInventory();
    const car = inventory.find((c) => c.id === carId);
    if (!car) {
      res.status(404).json({ ok: false, error: "Автомобилът не е намерен." });
      return;
    }

    const thumbnails: Record<string, string> = {};
    await Promise.all(
      car.photos.map(async (p) => {
        try {
          if (p.localCachePath && isPathInsideDir(PHOTO_CACHE_DIR, p.localCachePath)) {
            const buf = await fs.readFile(p.localCachePath);
            const thumb = await sharp(buf)
              .resize(320, 240, { fit: "cover" })
              .jpeg({ quality: 78 })
              .toBuffer();
            thumbnails[p.id] = `data:image/jpeg;base64,${thumb.toString("base64")}`;
          }
        } catch {}
      }),
    );

    if (Object.keys(thumbnails).length > 0) {
      setThumbAtlasCache(carId, thumbnails);
    }
    res.json({ ok: true, thumbnails });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 4. Toggle Car Photo Zone (Exterior <-> Interior), Exact Label, Exclude, or Outdoor Override
app.patch("/api/cars/:carId/photos/:photoId", async (req, res) => {
  try {
    const { carId, photoId } = req.params;
    const { zone, excluded, shotTag, exactBadgeBg } = req.body as {
      zone?: PhotoZone;
      excluded?: boolean;
      shotTag?: PhotoShotTag;
      exactBadgeBg?: string;
    };

    const updated = await updateCarInInventory(carId, (car) => ({
      ...car,
      photos: car.photos.map((p) => {
        if (p.id !== photoId) return p;
        const explicitTag =
          shotTag && VALID_PHOTO_SHOT_TAGS.has(shotTag) ? shotTag : undefined;
        const inferredFromBadge =
          !explicitTag && typeof exactBadgeBg === "string" && exactBadgeBg.trim()
            ? inferShotTagFromBulgarianLabel(
                exactBadgeBg.trim(),
                zone === "exterior" || zone === "interior" ? zone : p.zone,
              )
            : null;
        const nextZone: PhotoZone =
          zone === "exterior" || zone === "interior"
            ? zone
            : explicitTag
              ? inferZoneFromShotTag(explicitTag) || p.zone
              : inferredFromBadge
                ? inferredFromBadge.zone
                : p.zone;
        let nextShotTag: PhotoShotTag | undefined =
          explicitTag || inferredFromBadge?.shotTag || p.shotTag;
        // Keep shotTag strictly coherent with zone if user swapped Exterior <-> Interior
        if (nextShotTag && inferZoneFromShotTag(nextShotTag) !== nextZone) {
          nextShotTag = nextZone === "interior" ? "int_cockpit" : "ext_front_34";
        }
        const nextExact =
          typeof exactBadgeBg === "string"
            ? exactBadgeBg.trim()
              ? formatShortZoneBadge(nextZone, nextShotTag, exactBadgeBg.trim())
              : formatShortZoneBadge(nextZone, nextShotTag)
            : explicitTag || zone === "exterior" || zone === "interior"
              ? formatShortZoneBadge(nextZone, nextShotTag)
              : p.exactBadgeBg;
        return {
          ...p,
          ...(zone === "exterior" || zone === "interior" || explicitTag || inferredFromBadge
            ? {
                zone: nextZone,
                manualOverride: true,
                zoneConfidence: 1,
                zoneReason: "Ръчен избор",
              }
            : {}),
          ...(nextShotTag
            ? { shotTag: nextShotTag, shotLabelBg: PHOTO_SHOT_LABELS_BG[nextShotTag] }
            : {}),
          ...(nextExact !== undefined ? { exactBadgeBg: nextExact, visionVerified: true } : {}),
          ...(typeof excluded === "boolean" ? { excluded } : {}),
        };
      }),
    }));

    if (!updated) {
      res.status(404).json({ ok: false, error: "Автомобилът не е намерен." });
      return;
    }

    invalidateThumbAtlasCache(carId);
    res.json({ ok: true, car: decorateCarsWithLocalPhotoUrls([updated])[0] });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/cars/:carId/reanalyze-photos", async (req, res) => {
  try {
    const { carId } = req.params;
    const inventory = await readInventory();
    const car = inventory.find((c) => c.id === carId);
    if (!car) {
      res.status(404).json({ ok: false, error: "Автомобилът не е намерен." });
      return;
    }
    const settings = await readSettings();
    const geminiApiKey = settings.geminiApiKey || process.env.GEMINI_API_KEY || "";
    const analyzed = await reclassifyCachedCarGalleryPhotos(car.photos || [], {
      geminiApiKey,
      allowGeminiTieBreaker: false,
      useGeminiExactShotTags: true,
    });
    const updated = await updateCarInInventory(carId, (existing) => ({
      ...existing,
      photos: analyzed.photos,
    }));
    invalidateThumbAtlasCache(carId);
    res.json({
      ok: true,
      car: decorateCarsWithLocalPhotoUrls([updated || { ...car, photos: analyzed.photos }])[0],
      visionVerifiedCount: analyzed.photos.filter((p) => p.visionVerified).length,
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 4c. Server-side Gemini HD Vision proxy for Clip Director (enables ~99% HD frame recognition on iPhone with 0 MB local RAM!)
app.post("/api/vision/analyze-clips", async (req, res) => {
  try {
    const settings = await readSettings();
    const geminiApiKey = String(settings.geminiApiKey || process.env.GEMINI_API_KEY || "").trim();
    if (!geminiApiKey || geminiApiKey.length < 12 || geminiApiKey.includes("••••")) {
      res.status(400).json({
        ok: false,
        error: "Липсва конфигуриран GEMINI_API_KEY на сървъра.",
      });
      return;
    }

    const body = (req.body || {}) as {
      clips?: ClipVisionBatchItem[];
      heroFrames?: Array<{ label: string; jpegBase64: string }>;
      catalog?: CompactCatalogEntryForVision[];
    };
    const clipItems = Array.isArray(body.clips) ? body.clips.slice(0, 24) : [];
    const heroFrames = Array.isArray(body.heroFrames) ? body.heroFrames.slice(0, 4) : [];
    const catalog = Array.isArray(body.catalog) ? body.catalog.slice(0, 180) : [];

    if (clipItems.length === 0 && heroFrames.length === 0) {
      res.json({ ok: true, results: [], carMatch: null, modelUsed: null });
      return;
    }

    const models = await resolveLatestGeminiModels(geminiApiKey, "vision");
    const [clipPass, carPass] = await Promise.all([
      clipItems.length > 0
        ? analyzeClipBatchesWithGeminiVision({
            clips: clipItems,
            apiKey: geminiApiKey,
            models,
            batchSize: 3,
            concurrency: 2,
          })
        : Promise.resolve({ results: [], modelUsed: null }),
      heroFrames.length > 0 && catalog.length > 0
        ? identifyCarListingFromHeroFramesWithGemini({
            heroFrames,
            catalog,
            apiKey: geminiApiKey,
            models,
          })
        : Promise.resolve(null),
    ]);

    res.json({
      ok: true,
      results: clipPass.results,
      carMatch: carPass,
      modelUsed: clipPass.modelUsed || carPass?.modelUsed || null,
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 4d. Photo Studio Pro — Gemini 3 Pro Image AI Showroom / Retouch & AI License Plate Detector
app.post("/api/photo-studio/ai-enhance", async (req, res) => {
  try {
    const settings = await readSettings();
    const body = (req.body || {}) as {
      imageBase64?: string;
      mimeType?: string;
      sceneId?: PhotoStudioAiSceneId;
      qualityTier?: PhotoStudioAiQualityTier;
      shotZone?: "exterior" | "interior";
      replaceLicensePlate?: boolean;
      plateText?: string;
      carTitleHint?: string;
      photoDiagnosisPrompt?: string;
      apiKeyOverride?: string;
    };

    const overrideKey = String(body.apiKeyOverride || "").trim();
    const geminiApiKey =
      overrideKey && !overrideKey.includes("••••")
        ? overrideKey
        : String(settings.geminiApiKey || process.env.GEMINI_API_KEY || "").trim();

    if (!geminiApiKey || geminiApiKey.length < 12 || geminiApiKey.includes("••••")) {
      res.status(400).json({
        ok: false,
        error: "Липсва конфигуриран GEMINI_API_KEY на сървъра или в Настройки.",
      });
      return;
    }

    if (!body.imageBase64 || body.imageBase64.length < 100) {
      res.status(400).json({ ok: false, error: "Липсват данни на снимката (imageBase64)." });
      return;
    }

    const result = await enhanceCarPhotoWithGeminiAi({
      imageBase64: body.imageBase64,
      mimeType: body.mimeType || "image/jpeg",
      apiKey: geminiApiKey,
      sceneId: body.sceneId || "natural_color_pro",
      qualityTier: body.qualityTier === "fast" ? "fast" : "pro",
      shotZone: body.shotZone === "interior" ? "interior" : "exterior",
      replaceLicensePlate: Boolean(body.replaceLicensePlate),
      plateText: body.plateText,
      carTitleHint: body.carTitleHint,
      photoDiagnosisPrompt: body.photoDiagnosisPrompt,
    });

    if (!result.ok) {
      res.status(502).json(result);
      return;
    }
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/photo-studio/detect-plate", async (req, res) => {
  try {
    const settings = await readSettings();
    const body = (req.body || {}) as {
      imageBase64?: string;
      mimeType?: string;
      apiKeyOverride?: string;
    };

    const overrideKey = String(body.apiKeyOverride || "").trim();
    const geminiApiKey =
      overrideKey && !overrideKey.includes("••••")
        ? overrideKey
        : String(settings.geminiApiKey || process.env.GEMINI_API_KEY || "").trim();

    if (!geminiApiKey || geminiApiKey.length < 12 || geminiApiKey.includes("••••")) {
      res.status(400).json({
        ok: false,
        found: false,
        error: "Липсва конфигуриран GEMINI_API_KEY за AI откриване на номер.",
      });
      return;
    }

    if (!body.imageBase64 || body.imageBase64.length < 100) {
      res.status(400).json({ ok: false, found: false, error: "Липсват данни на снимката." });
      return;
    }

    const box = await detectLicensePlateBoxWithGeminiVision({
      imageBase64: body.imageBase64,
      mimeType: body.mimeType || "image/jpeg",
      apiKey: geminiApiKey,
    });
    res.json({ ok: true, ...box });
  } catch (err: any) {
    res.status(500).json({ ok: false, found: false, error: err?.message || String(err) });
  }
});

app.patch("/api/cars/:carId/outdoor", async (req, res) => {
  try {
    const { carId } = req.params;
    const isOutdoorDaylight = Boolean(req.body?.isOutdoorDaylight);
    const updated = await updateCarInInventory(carId, (car) => ({
      ...car,
      isOutdoorDaylight,
      outdoorSummary: isOutdoorDaylight
        ? "Снимана БЕЗ шатра (Одобрена ръчно)"
        : "Под шатра / Закрито (Маркирана ръчно)",
    }));
    if (!updated) {
      res.status(404).json({ ok: false, error: "Автомобилът не е намерен." });
      return;
    }
    res.json({ ok: true, car: decorateCarsWithLocalPhotoUrls([updated])[0] });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 5. Generate & Re-Sync Bulgarian Script (Exterior <-> Interior) with fresh unique hook every time
app.post("/api/script/generate", async (req, res) => {
  try {
    const {
      carId,
      preset,
      variantSeed,
      avoidHookIds,
      previousHookText,
      randomize,
      geminiTextModel,
      clipShotTags,
      analyzedClips,
      recognizedInteriorFeaturesBg,
    } = req.body as {
      carId: string;
      preset?: ScriptStylePreset;
      variantSeed?: number | string;
      avoidHookIds?: string[];
      previousHookText?: string;
      randomize?: boolean;
      geminiTextModel?: string;
      clipShotTags?: PhotoShotTag[];
      analyzedClips?: import("../shared/listing-facts.js").AnalyzedClipForScript[];
      recognizedInteriorFeaturesBg?: string[];
    };
    const inventory = await readInventory();
    const car = inventory.find((c) => c.id === carId);
    if (!car) {
      res.status(404).json({ ok: false, error: "Автомобилът не е намерен." });
      return;
    }
    const settings = await readSettings();
    const generated = await generateSynchronizedBulgarianScriptWithMeta(car, {
      preset: preset || "luxury_review",
      geminiApiKey: settings.geminiApiKey,
      geminiTextModel: geminiTextModel || settings.geminiTextModel || "auto_pro",
      variantSeed,
      avoidHookIds: Array.isArray(avoidHookIds) ? avoidHookIds : undefined,
      previousHookText: typeof previousHookText === "string" ? previousHookText : undefined,
      randomize: randomize !== false,
      clipShotTags: Array.isArray(clipShotTags) ? clipShotTags : undefined,
      analyzedClips: Array.isArray(analyzedClips) ? analyzedClips : undefined,
      recognizedInteriorFeaturesBg: Array.isArray(recognizedInteriorFeaturesBg)
        ? recognizedInteriorFeaturesBg
        : undefined,
    });
    res.json({
      ok: true,
      segments: generated.segments,
      hookMeta: generated.hookMeta,
      usedGemini: generated.usedGemini,
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/script/sync", async (req, res) => {
  try {
    const { carId, segments, autoDetectZones } = req.body as {
      carId: string;
      segments: ScriptSegment[];
      autoDetectZones?: boolean;
    };
    const inventory = await readInventory();
    const car = inventory.find((c) => c.id === carId);
    if (!car) {
      res.status(404).json({ ok: false, error: "Автомобилът не е намерен." });
      return;
    }

    const normalized = (segments || []).map((seg, idx) => ({
      ...seg,
      order: idx,
      zone: autoDetectZones ? detectZoneFromBulgarianText(seg.text, seg.zone) : seg.zone,
    }));

    const synced = assignSynchronizedPhotosToSegments(car, normalized);
    res.json({ ok: true, segments: synced });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 6. Preview Bulgarian TTS Voice Immediately
app.post("/api/tts/preview", async (req, res) => {
  const tmpMp3 = path.join(
    os.tmpdir(),
    `tts_preview_${Date.now()}_${crypto.randomBytes(4).toString("hex")}.mp3`,
  );
  try {
    const settings = await readSettings();
    const text = String(
      req.body?.text ||
        "Автокъща ИС АУТО Варна представя проверени автомобили с гаранция за качество и гъвкав лизинг.",
    ).slice(0, 2500);
    const engine = req.body?.engine || settings.ttsEngine || "google_free";

    const result = await synthesizeSingleBulgarianClip({
      text,
      engine,
      googleCloudApiKey: settings.googleCloudTtsApiKey,
      googleCloudVoiceName: req.body?.voiceName || settings.googleCloudVoiceName,
      geminiApiKey: settings.geminiApiKey,
      geminiVoiceName: req.body?.voiceName || settings.geminiVoiceName,
      elevenLabsApiKey: settings.elevenLabsApiKey,
      elevenLabsVoiceId:
        engine === "elevenlabs"
          ? req.body?.voiceName || settings.elevenLabsVoiceId
          : settings.elevenLabsVoiceId,
      outMp3Path: tmpMp3,
      allowFallbackToFree: false,
    });

    const buf = await fs.readFile(tmpMp3);
    res.json({
      ok: true,
      engineLabel: result.engineLabel,
      durationSec: result.durationSec,
      audioDataUrl: `data:audio/mpeg;base64,${buf.toString("base64")}`,
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  } finally {
    await fs.unlink(tmpMp3).catch(() => {});
  }
});

// 7. Render 1080p HD Video Commercial + Cover Image (detaches cleanly if browser closes mid-render)
app.post("/api/render", async (req, res) => {
  let trackedJobId = "";
  try {
    const payload = req.body as RenderRequest & { carSnapshot?: CarListing };
    const inventory = await readInventory();
    const invCar = inventory.find((c) => c.id === payload.carId);
    const sanitizedSnapshot: CarListing | undefined = payload.carSnapshot
      ? {
          ...payload.carSnapshot,
          photos: Array.isArray(payload.carSnapshot.photos)
            ? payload.carSnapshot.photos.slice(0, 60).map(({ localCachePath: _ignored, ...p }) => p)
            : [],
        }
      : undefined;
    const car: CarListing | undefined =
      invCar && sanitizedSnapshot
        ? {
            ...invCar,
            title: sanitizedSnapshot.title || invCar.title,
            priceText: sanitizedSnapshot.priceText || invCar.priceText,
            priceEur: sanitizedSnapshot.priceEur || invCar.priceEur,
            vatNote: sanitizedSnapshot.vatNote ?? invCar.vatNote,
            photos: invCar.photos.map((serverPhoto) => {
              const snapPhoto = sanitizedSnapshot.photos.find((sp) => sp.id === serverPhoto.id);
              if (!snapPhoto) return serverPhoto;
              return {
                ...serverPhoto,
                zone: snapPhoto.zone ?? serverPhoto.zone,
                shotTag: snapPhoto.shotTag ?? serverPhoto.shotTag,
                secondaryShotTags: snapPhoto.secondaryShotTags ?? serverPhoto.secondaryShotTags,
                visibleFeaturesBg: snapPhoto.visibleFeaturesBg ?? serverPhoto.visibleFeaturesBg,
                exactBadgeBg:
                  snapPhoto.exactBadgeBg !== undefined
                    ? snapPhoto.exactBadgeBg
                    : serverPhoto.exactBadgeBg,
                excluded:
                  snapPhoto.excluded !== undefined ? snapPhoto.excluded : serverPhoto.excluded,
                manualOverride:
                  snapPhoto.manualOverride !== undefined
                    ? snapPhoto.manualOverride
                    : serverPhoto.manualOverride,
              };
            }),
          }
        : invCar || sanitizedSnapshot;
    if (!car) {
      res.status(404).json({ ok: false, error: "Избраният автомобил не е намерен." });
      return;
    }

    const settings = await readSettings();
    const renderReq: RenderRequest = {
      carId: car.id,
      segments:
        Array.isArray(payload.segments) && payload.segments.length > 0
          ? payload.segments
          : await generateSynchronizedBulgarianScript(car, {
              geminiApiKey: settings.geminiApiKey,
            }),
      aspectRatio: payload.aspectRatio || settings.defaultAspectRatio || "9:16",
      framingMode: payload.framingMode || settings.defaultFramingMode || "cinema_stage",
      targetFps: (payload.targetFps ?? settings.defaultRenderFps) === 30 ? 30 : 60,
      ttsEngine: payload.ttsEngine || settings.ttsEngine || "google_free",
      voiceName: payload.voiceName,
      branding: {
        ...settings.branding,
        ...(payload.branding || {}),
      },
    };

    const job = await renderCarCommercialVideo(car, renderReq, (liveJob) => {
      trackedJobId = liveJob.id;
      inFlightRenders.set(liveJob.id, { ...liveJob });
    });
    inFlightRenders.delete(job.id);

    if (!res.headersSent && !res.writableEnded) {
      res.json({ ok: true, job });
    }
  } catch (err: any) {
    if (trackedJobId) inFlightRenders.delete(trackedJobId);
    if (!res.headersSent && !res.writableEnded) {
      res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  }
});

// 7b. Detached Server-Side Multi-Clip Cinema Renderer (runs 100% autonomously even when Safari is closed!)
app.post("/api/clip-director/jobs", async (req, res) => {
  try {
    const manifest = req.body as ServerClipRenderManifest;
    const created = await createDetachedServerClipRenderJob(manifest, (live) => {
      inFlightRenders.set(live.id, { ...live });
    });
    res.json({ ok: true, jobId: created.jobId, job: created.job });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

app.put(
  "/api/clip-director/jobs/:jobId/media/:slot",
  express.raw({ type: "*/*", limit: "260mb" }),
  async (req, res) => {
    try {
      const bodyBuf = Buffer.isBuffer(req.body)
        ? req.body
        : req.body instanceof ArrayBuffer
          ? Buffer.from(new Uint8Array(req.body))
          : ArrayBuffer.isView(req.body)
            ? Buffer.from(req.body.buffer, req.body.byteOffset, req.body.byteLength)
            : Buffer.alloc(0);
      const filenameHint = String(req.query.filename || req.headers["x-file-name"] || "");
      const updatedJob = await storeServerClipRenderMediaSlot({
        jobId: req.params.jobId,
        slot: req.params.slot,
        bytes: bodyBuf,
        filenameHint,
        onJobTrack: (live) => {
          inFlightRenders.set(live.id, { ...live });
        },
      });
      res.json({ ok: true, job: updatedJob });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || String(err) });
    }
  },
);

app.post("/api/clip-director/jobs/:jobId/start", async (req, res) => {
  try {
    const startedJob = startDetachedServerClipRenderJob({
      jobId: req.params.jobId,
      onJobTrack: (live) => {
        if (live.status === "completed" || live.status === "failed") {
          inFlightRenders.delete(live.id);
        } else {
          inFlightRenders.set(live.id, { ...live });
        }
      },
      onJobSettled: (id) => {
        inFlightRenders.delete(id);
      },
    });
    res.status(202).json({ ok: true, job: startedJob });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

app.get("/api/clip-director/jobs/:jobId", async (req, res) => {
  try {
    const job = await getServerClipRenderJobById(req.params.jobId);
    if (!job) {
      res.status(404).json({ ok: false, error: "Задачата за рендиране не е намерена." });
      return;
    }
    res.json({ ok: true, job });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 7c. Presenter Video Studio (Car Presenter Subtitles + Diagnostic-First Intelligent Editing)
app.post(
  "/api/presenter/upload",
  express.raw({ type: "*/*", limit: "350mb" }),
  async (req, res) => {
    try {
      const bodyBuf = Buffer.isBuffer(req.body)
        ? req.body
        : req.body instanceof ArrayBuffer
          ? Buffer.from(new Uint8Array(req.body))
          : ArrayBuffer.isView(req.body)
            ? Buffer.from(req.body.buffer, req.body.byteOffset, req.body.byteLength)
            : Buffer.alloc(0);
      const filenameHint = String(req.query.filename || req.headers["x-file-name"] || "presenter.mp4");
      const aspectRatio = req.query.aspectRatio === "16:9" ? "16:9" : "9:16";
      const session = await createPresenterVideoSession({
        bytes: bodyBuf,
        filenameHint,
        aspectRatio,
      });
      res.json({
        ok: true,
        sessionId: session.sessionId,
        filename: session.filename,
        sourceUrl: session.sourceUrl,
        diagnostics: session.diagnostics,
      });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || String(err) });
    }
  },
);

app.get("/api/presenter/sessions/:sessionId/source", (req, res) => {
  const session = getPresenterSession(req.params.sessionId);
  if (!session) {
    res.status(404).json({ ok: false, error: "Видео сесията не е намерена." });
    return;
  }
  res.sendFile(session.sourcePath);
});

app.post("/api/presenter/sessions/:sessionId/transcribe", async (req, res) => {
  try {
    const body = req.body || {};
    const result = await transcribePresenterSessionWithGemini({
      sessionId: req.params.sessionId,
      geminiApiKey: typeof body.geminiApiKey === "string" ? body.geminiApiKey : undefined,
      carTitle: typeof body.carTitle === "string" ? body.carTitle : undefined,
      carPriceText: typeof body.carPriceText === "string" ? body.carPriceText : undefined,
      maxWordsPerCue: typeof body.maxWordsPerCue === "number" ? body.maxWordsPerCue : 3,
    });
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/presenter/sessions/:sessionId/align", async (req, res) => {
  try {
    const body = req.body || {};
    const result = await alignPresenterSessionCues({
      sessionId: req.params.sessionId,
      cues: Array.isArray(body.cues) ? body.cues : [],
    });
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/presenter/sessions/:sessionId/render", async (req, res) => {
  try {
    const body = req.body || {};
    const state = startPresenterVideoRenderJob({
      sessionId: req.params.sessionId,
      cues: Array.isArray(body.cues) ? body.cues : [],
      callouts: Array.isArray(body.callouts) ? body.callouts : [],
      options: body.options || {},
      cuesAlreadyNeuralAligned: Boolean(body.cuesAlreadyNeuralAligned),
      preserveManualCueTimings: Boolean(body.preserveManualCueTimings),
      onJobTrack: (live) => {
        if (live.status === "completed" || live.status === "failed") {
          inFlightRenders.delete(live.id);
        } else {
          inFlightRenders.set(live.id, { ...live });
        }
      },
      onJobSettled: (id) => {
        inFlightRenders.delete(id);
      },
    });
    res.status(202).json({ ok: true, job: state });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

app.get("/api/presenter/jobs/:jobId", (req, res) => {
  const job = getPresenterRenderJob(req.params.jobId);
  if (!job) {
    res.status(404).json({ ok: false, error: "Задачата за обработка не е намерена." });
    return;
  }
  res.json({ ok: true, job });
});

app.get("/api/jobs", async (_req, res) => {
  try {
    const jobs = await readJobs();
    res.json({ ok: true, jobs: mergeInFlightJobs(jobs) });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.delete("/api/jobs/:jobId", async (req, res) => {
  try {
    inFlightRenders.delete(req.params.jobId);
    const jobs = await deleteJob(req.params.jobId);
    res.json({ ok: true, jobs: mergeInFlightJobs(jobs) });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 8. Upload-Post Manual Publish Endpoint
app.post("/api/jobs/:jobId/publish", async (req, res) => {
  try {
    const result = await publishJobToUploadPost({
      jobId: req.params.jobId,
      platforms: req.body?.platforms,
      postMode: req.body?.postMode,
      captionOverride: req.body?.caption,
      forceBypassDuplicate: Boolean(req.body?.forceBypassDuplicate),
    });

    if (!result.published) {
      res.status(result.alreadyPublished ? 409 : 400).json({ ok: false, ...result });
      return;
    }

    const [jobs, ledger, inventory] = await Promise.all([
      readJobs(),
      readPublishedLedger(),
      readInventory(),
    ]);
    res.json({
      ok: true,
      ...result,
      jobs: mergeInFlightJobs(jobs),
      ledger,
      inventory: decorateCarsWithLocalPhotoUrls(inventory),
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 9. Studio Settings & Autopilot Configuration
app.post("/api/settings", async (req, res) => {
  try {
    const body = req.body || {};
    if (typeof body.dealerUrl === "string" && body.dealerUrl.trim() && !isMaskedSecret(body.dealerUrl)) {
      assertSafeExternalHttpUrl(body.dealerUrl.trim(), { label: "URL на дилър" });
    }
    if (
      typeof body.mobileBgProxyUrl === "string" &&
      body.mobileBgProxyUrl.trim() &&
      !isMaskedSecret(body.mobileBgProxyUrl)
    ) {
      assertSafeExternalHttpUrl(body.mobileBgProxyUrl.trim(), {
        label: "Proxy URL",
        allowCredentials: true,
      });
    }
    const saved = await saveSettings(body);
    res.json({ ok: true, settings: toClientSafeSettings(saved) });
  } catch (err: any) {
    const msg = err?.message || String(err);
    const status = /Невалиден|Непозволен|Забранен|Липсва хост/.test(msg) ? 400 : 500;
    res.status(status).json({ ok: false, error: msg });
  }
});

app.get("/api/autopilot", async (_req, res) => {
  try {
    const cfg = await readAutopilotConfig();
    res.json({
      ok: true,
      autopilot: toClientSafeAutopilotConfig(cfg),
      busy: isAutopilotBusy(),
      sofiaClock: getSofiaTime(),
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/autopilot/config", async (req, res) => {
  try {
    const saved = await saveAutopilotConfig(req.body || {});
    res.json({ ok: true, autopilot: toClientSafeAutopilotConfig(saved) });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/autopilot/run-now", async (_req, res) => {
  try {
    const result = await runAutopilotCycle({ isManualTrigger: true });
    const [autopilot, jobs, ledger, inventory] = await Promise.all([
      readAutopilotConfig(),
      readJobs(),
      readPublishedLedger(),
      readInventory(),
    ]);
    res.json({
      ...result,
      autopilot: toClientSafeAutopilotConfig(autopilot),
      jobs: mergeInFlightJobs(jobs),
      ledger,
      inventory: decorateCarsWithLocalPhotoUrls(inventory),
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.delete("/api/ledger/:carId", async (req, res) => {
  try {
    await removeLedgerRecord(req.params.carId);
    const [ledger, inventory] = await Promise.all([readPublishedLedger(), readInventory()]);
    res.json({
      ok: true,
      ledger,
      inventory: decorateCarsWithLocalPhotoUrls(inventory),
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 10. IS AUTO AI Bot & Real-Time TikTok Studio / Video Watcher Endpoints
app.get("/api/tiktok/analytics", async (_req, res) => {
  try {
    const [snapshot, watchedVideos, studioStatus] = await Promise.all([
      readPersistedTikTokAnalytics(),
      readWatchedVideosCache(),
      getTikTokStudioConnectionStatus(),
    ]);
    res.json({ ok: true, snapshot, watchedVideos, studioStatus });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.get("/api/tiktok/studio-status", async (_req, res) => {
  try {
    const [studioStatus, watchedVideos] = await Promise.all([
      getTikTokStudioConnectionStatus(),
      readWatchedVideosCache(),
    ]);
    res.json({ ok: true, studioStatus, watchedVideos });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/tiktok/studio-cookies", async (req, res) => {
  try {
    const cookiesTxt = String(req.body?.cookiesTxt || "");
    const status = await saveTikTokStudioCookiesOnServer(cookiesTxt);
    res.json({ ok: true, studioStatus: { ...status, hasCookies: Boolean(cookiesTxt.trim()) } });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/tiktok/sync", async (req, res) => {
  try {
    const handle = typeof req.body?.handle === "string" ? req.body.handle : "isauto.varna";
    const maxVideos = Number(req.body?.maxVideos || 60);
    const cookiesTxt = typeof req.body?.cookiesTxt === "string" ? req.body.cookiesTxt : undefined;
    const snapshot = await syncTikTokAccountAnalytics({
      handle,
      maxVideos,
      cookiesTxt,
      writePublicSeed: false,
    });
    const studioStatus = await getTikTokStudioConnectionStatus();
    res.json({ ok: true, snapshot, studioStatus });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/tiktok/watch-video", async (req, res) => {
  try {
    const videoUrlOrId = String(req.body?.videoUrlOrId || req.body?.videoId || req.body?.url || "").trim();
    if (!videoUrlOrId) {
      res.status(400).json({ ok: false, error: "Подай линк или ID на TikTok видео за гледане." });
      return;
    }
    const settings = await readSettings();
    const apiKey =
      (typeof req.body?.apiKey === "string" && req.body.apiKey.trim()) ||
      settings.geminiApiKey ||
      process.env.GEMINI_API_KEY ||
      "";
    const result = await watchTikTokVideoRealtime({
      videoUrlOrId,
      handle: typeof req.body?.handle === "string" ? req.body.handle : "isauto.varna",
      apiKey,
      modelChoice: req.body?.modelChoice || settings.geminiTextModel || "auto_pro",
      userQuestion: typeof req.body?.userQuestion === "string" ? req.body.userQuestion : undefined,
      salafiStrict: req.body?.salafiStrict !== false,
      cookiesTxt: typeof req.body?.cookiesTxt === "string" ? req.body.cookiesTxt : undefined,
    });
    const watchedVideos = await readWatchedVideosCache();
    res.json({ ok: true, ...result, watchedVideos });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/tiktok/import-csv", async (req, res) => {
  try {
    const csvText = String(req.body?.csvText || "");
    const handle = typeof req.body?.handle === "string" ? req.body.handle : undefined;
    if (!csvText.trim()) {
      res.status(400).json({ ok: false, error: "Липсва CSV/TSV съдържание от TikTok Studio." });
      return;
    }
    const result = await importTikTokStudioCsvToServer(csvText, handle);
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/bot/chat", async (req, res) => {
  try {
    const userText = String(req.body?.userText || "").trim();
    if (!userText) {
      res.status(400).json({ ok: false, error: "Въведи съобщение към бота." });
      return;
    }
    const castMode: BotCastMode = req.body?.castMode || "auto";
    const salafiStrict = req.body?.salafiStrict !== false;
    const history: BotChatMessage[] = Array.isArray(req.body?.history) ? req.body.history : [];
    const attachment: BotVisualAttachment | null = req.body?.attachment || null;
    const carId = typeof req.body?.carId === "string" ? req.body.carId : "";

    const [settings, inventory, persistedTikTok, cachedWatched] = await Promise.all([
      readSettings(),
      readInventory(),
      readPersistedTikTokAnalytics(),
      readWatchedVideosCache(),
    ]);
    const apiKey =
      (typeof req.body?.apiKey === "string" && req.body.apiKey.trim()) ||
      settings.geminiApiKey ||
      process.env.GEMINI_API_KEY ||
      "";

    // Auto-watch if user pasted a TikTok video link directly in chat!
    const pastedTikTokUrl = extractTikTokVideoUrl(userText);
    if (pastedTikTokUrl && !attachment) {
      const watchedRes = await watchTikTokVideoRealtime({
        videoUrlOrId: pastedTikTokUrl,
        handle: persistedTikTok?.overview?.handle || "isauto.varna",
        apiKey,
        modelChoice: req.body?.modelChoice || settings.geminiTextModel || "auto_pro",
        userQuestion: userText,
        salafiStrict,
      });
      const updatedWatched = await readWatchedVideosCache();
      res.json({
        ok: true,
        text: watchedRes.replyText,
        modelUsed: watchedRes.modelUsed,
        watched: watchedRes.watched,
        watchedVideos: updatedWatched,
      });
      return;
    }

    const selectedCar = carId ? inventory.find((c) => c.id === carId) || null : null;
    const tiktokSnapshot = req.body?.tiktokSnapshot || persistedTikTok || null;
    const watchedVideos = Array.isArray(req.body?.watchedVideos) && req.body.watchedVideos.length > 0
      ? req.body.watchedVideos
      : cachedWatched;

    const systemPrompt = buildIsAutoBotSystemPrompt({
      castMode,
      selectedCar,
      inventory,
      tiktokSnapshot,
      watchedVideos,
      salafiStrict,
    });

    const reply = await sendIsAutoBotChat({
      apiKey,
      modelChoice: req.body?.modelChoice || settings.geminiTextModel || "auto_pro",
      systemPrompt,
      history,
      userText,
      attachment,
    });
    res.json({ ok: true, ...reply, watchedVideos });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

// Serve production Vite bundle when built
const distDir = path.resolve(process.cwd(), "dist");
app.use(express.static(distDir));
app.get("*", async (req, res, next) => {
  if (req.path.startsWith("/api/") || req.path.startsWith("/media/")) {
    next();
    return;
  }
  try {
    const indexHtml = path.join(distDir, "index.html");
    await fs.access(indexHtml);
    res.sendFile(indexHtml);
  } catch {
    res.status(200).send("IS AUTO Video Studio API Server is running on port " + PORT);
  }
});

async function boot(): Promise<void> {
  await ensureDataDirs();
  startAutopilotScheduler();
  startCatalogWatcher();

  app.listen(PORT, "0.0.0.0", () => {
    console.log(
      `[is-auto-studio] IS AUTO Varna Video Studio & Autopilot API running at http://localhost:${PORT} (Sofia time: ${getSofiaTime().timeHms})`,
    );
  });

  // Auto-populate initial real IS AUTO Varna БЕЗ ШАТРА inventory on first boot if empty
  const existing = await readInventory();
  if (existing.length === 0) {
    console.log("[is-auto-studio] First boot: scanning all pages for БЕЗ ШАТРА cars...");
    activeScanState = {
      running: true,
      message: "Първоначално прелистване на всички страници за коли БЕЗ шатра...",
      progress: 5,
    };
    runCatalogWatchCycle({
      mode: "full_all_pages",
      strictNoTentOnly: true,
      trigger: "boot",
      onProgress: (msg, pct, meta) => {
        activeScanState = {
          running: true,
          message: msg,
          progress: pct,
          currentPage: meta?.currentPage,
          totalPages: meta?.totalPages,
        };
      },
    })
      .then((r) => {
        activeScanState = { running: false, message: r.watcher.message, progress: 100 };
        console.log(
          `[is-auto-studio] Initial scan ready: ${r.cars.filter((c) => c.isOutdoorDaylight).length} БЕЗ ШАТРА cars loaded.`,
        );
      })
      .catch((err) => {
        activeScanState = { running: false, message: "Готов", progress: 0 };
        console.warn("[is-auto-studio] Initial background scan warning:", err);
      });
  }
}

void boot();
