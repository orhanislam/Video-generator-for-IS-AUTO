import cors from "cors";
import express from "express";
import fs from "fs/promises";
import os from "os";
import path from "path";
import sharp from "sharp";
import type {
  PhotoZone,
  RenderedVideoJob,
  RenderRequest,
  ScriptSegment,
} from "../shared/types.js";
import { isAutopilotBusy, runAutopilotCycle, startAutopilotScheduler } from "./autopilot.js";
import { importSingleListing, scanIsAutoInventory } from "./scraper.js";
import {
  assignSynchronizedPhotosToSegments,
  detectZoneFromBulgarianText,
  generateSynchronizedBulgarianScript,
  type ScriptStylePreset,
} from "./script-generator.js";
import { getSofiaTime } from "./sofia-time.js";
import {
  ensureDataDirs,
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
import { synthesizeSingleBulgarianClip } from "./tts-engine.js";
import { publishJobToUploadPost } from "./upload-post.js";
import { renderCarCommercialVideo } from "./video-renderer.js";

const app = express();
const PORT = Number(process.env.PORT || 3030);

app.use(cors());
app.use(express.json({ limit: "12mb" }));

// Serve cached normalized photos and rendered MP4/cover/audio files
app.use("/media/photos", express.static(PHOTO_CACHE_DIR, { maxAge: "7d" }));
app.use("/media/renders", express.static(RENDERS_DIR, { maxAge: "1h" }));

let activeScanState: { running: boolean; message: string; progress: number } = {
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

// 0. Healthcheck & Keep-Alive Endpoint (for Docker / Cloud / cron-job.org keep-alive)
app.get("/api/health", (_req, res) => {
  const sofia = getSofiaTime();
  res.json({
    ok: true,
    service: "is-auto-varna-video-studio",
    sofiaTime: sofia.timeHms,
    sofiaDate: sofia.dateYmd,
    uptimeSec: Math.round(process.uptime()),
  });
});

// 1. Studio Bootstrap State
app.get("/api/bootstrap", async (_req, res) => {
  try {
    await ensureDataDirs();
    const [settings, autopilot, inventory, diagnostics, jobs, ledger] = await Promise.all([
      readSettings(),
      readAutopilotConfig(),
      readInventory(),
      readScanDiagnostics(),
      readJobs(),
      readPublishedLedger(),
    ]);

    res.json({
      ok: true,
      sofiaClock: getSofiaTime(),
      scanState: activeScanState,
      autopilotBusy: isAutopilotBusy(),
      settings: toClientSafeSettings(settings),
      autopilot: toClientSafeAutopilotConfig(autopilot),
      inventory: decorateCarsWithLocalPhotoUrls(inventory),
      diagnostics,
      jobs,
      ledger,
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 2. Scan IS AUTO Varna Inventory (isautovarna.mobile.bg)
app.post("/api/scan", async (req, res) => {
  if (activeScanState.running) {
    res.status(409).json({ ok: false, error: "В момента вече тече сканиране на обявите." });
    return;
  }

  activeScanState = { running: true, message: "Стартиране на скенера...", progress: 3 };
  try {
    const settings = await readSettings();
    const maxCars = Number(req.body?.maxCars || settings.maxScanCars || 16);
    const dealerUrl = String(req.body?.dealerUrl || settings.dealerUrl || "https://isautovarna.mobile.bg");
    const proxyUrl = String(
      req.body?.proxyUrl !== undefined ? req.body.proxyUrl : settings.mobileBgProxyUrl || "",
    );

    const result = await scanIsAutoInventory({
      dealerUrl,
      proxyUrl,
      maxCars,
      onProgress: (msg, pct) => {
        activeScanState = { running: true, message: msg, progress: pct };
      },
    });

    activeScanState = { running: false, message: "Сканирането завърши!", progress: 100 };
    res.json({
      ok: true,
      cars: decorateCarsWithLocalPhotoUrls(result.cars),
      diagnostics: result.diagnostics,
    });
  } catch (err: any) {
    activeScanState = {
      running: false,
      message: `Грешка: ${err?.message || err}`,
      progress: 0,
    };
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.get("/api/scan/status", (_req, res) => {
  res.json({ ok: true, scanState: activeScanState });
});

// 3. Direct URL / Pasted HTML Import from mobile.bg
app.post("/api/import-listing", async (req, res) => {
  try {
    const settings = await readSettings();
    const car = await importSingleListing({
      url: req.body?.url,
      html: req.body?.html,
      proxyUrl: settings.mobileBgProxyUrl,
    });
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

// 3b. Single-Request Batch Thumbnail Atlas (eliminates burst parallel image requests)
const thumbAtlasCache = new Map<string, Record<string, string>>();

app.get("/api/cars/:carId/thumbnails", async (req, res) => {
  try {
    const { carId } = req.params;
    const cached = thumbAtlasCache.get(carId);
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
          if (p.localCachePath) {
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
      thumbAtlasCache.set(carId, thumbnails);
    }
    res.json({ ok: true, thumbnails });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 4. Toggle Car Photo Zone (Exterior <-> Interior), Exclude, or Outdoor Override
app.patch("/api/cars/:carId/photos/:photoId", async (req, res) => {
  try {
    const { carId, photoId } = req.params;
    const { zone, excluded } = req.body as { zone?: PhotoZone; excluded?: boolean };

    const updated = await updateCarInInventory(carId, (car) => ({
      ...car,
      photos: car.photos.map((p) =>
        p.id === photoId
          ? {
              ...p,
              ...(zone === "exterior" || zone === "interior"
                ? { zone, manualOverride: true, zoneConfidence: 1, zoneReason: "Ръчен избор" }
                : {}),
              ...(typeof excluded === "boolean" ? { excluded } : {}),
            }
          : p,
      ),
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

app.patch("/api/cars/:carId/outdoor", async (req, res) => {
  try {
    const { carId } = req.params;
    const isOutdoorDaylight = Boolean(req.body?.isOutdoorDaylight);
    const updated = await updateCarInInventory(carId, (car) => ({
      ...car,
      isOutdoorDaylight,
      outdoorSummary: isOutdoorDaylight
        ? "Снимана навън (Одобрена ръчно)"
        : "Маркирана като закрита снимка (Филтрирана)",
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

// 5. Generate & Re-Sync Bulgarian Script (Exterior <-> Interior)
app.post("/api/script/generate", async (req, res) => {
  try {
    const { carId, preset } = req.body as { carId: string; preset?: ScriptStylePreset };
    const inventory = await readInventory();
    const car = inventory.find((c) => c.id === carId);
    if (!car) {
      res.status(404).json({ ok: false, error: "Автомобилът не е намерен." });
      return;
    }
    const settings = await readSettings();
    const segments = await generateSynchronizedBulgarianScript(car, {
      preset: preset || "dynamic_reel",
      geminiApiKey: settings.geminiApiKey,
    });
    res.json({ ok: true, segments });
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
  const tmpMp3 = path.join(os.tmpdir(), `tts_preview_${Date.now()}.mp3`);
  try {
    const settings = await readSettings();
    const text = String(
      req.body?.text ||
        "Автокъща ИС АУТО Варна представя проверени автомобили с гаранция за качество и гъвкав лизинг.",
    ).slice(0, 500);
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

// 7. Render 1080p HD Video Commercial + Cover Image
const inFlightRenders = new Map<string, RenderedVideoJob>();

app.post("/api/render", async (req, res) => {
  try {
    const payload = req.body as RenderRequest;
    const inventory = await readInventory();
    const car = inventory.find((c) => c.id === payload.carId);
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
      ttsEngine: payload.ttsEngine || settings.ttsEngine || "google_free",
      voiceName: payload.voiceName,
      branding: {
        ...settings.branding,
        ...(payload.branding || {}),
      },
    };

    const job = await renderCarCommercialVideo(car, renderReq, (liveJob) => {
      inFlightRenders.set(liveJob.id, { ...liveJob });
    });
    inFlightRenders.delete(job.id);

    res.json({ ok: true, job });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.get("/api/jobs", async (_req, res) => {
  const jobs = await readJobs();
  const merged = jobs.map((j) => inFlightRenders.get(j.id) || j);
  res.json({ ok: true, jobs: merged });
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
      jobs,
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
    const saved = await saveSettings(req.body || {});
    res.json({ ok: true, settings: toClientSafeSettings(saved) });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.get("/api/autopilot", async (_req, res) => {
  const cfg = await readAutopilotConfig();
  res.json({
    ok: true,
    autopilot: toClientSafeAutopilotConfig(cfg),
    busy: isAutopilotBusy(),
    sofiaClock: getSofiaTime(),
  });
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
      jobs,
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

  app.listen(PORT, "0.0.0.0", () => {
    console.log(
      `[is-auto-studio] IS AUTO Varna Video Studio & Autopilot API running at http://localhost:${PORT} (Sofia time: ${getSofiaTime().timeHms})`,
    );
  });

  // Auto-populate initial real IS AUTO Varna outdoor inventory on first boot if empty
  const existing = await readInventory();
  if (existing.length === 0) {
    console.log("[is-auto-studio] First boot: scanning initial IS AUTO Varna outdoor inventory...");
    activeScanState = {
      running: true,
      message: "Първоначално зареждане на наличните коли от IS AUTO Варна...",
      progress: 10,
    };
    scanIsAutoInventory({
      maxCars: 12,
      onProgress: (msg, pct) => {
        activeScanState = { running: true, message: msg, progress: pct };
      },
    })
      .then((r) => {
        activeScanState = { running: false, message: "Готов", progress: 100 };
        console.log(
          `[is-auto-studio] Initial scan ready: ${r.diagnostics.outdoorSelectedCount} outdoor daylight cars loaded.`,
        );
      })
      .catch((err) => {
        activeScanState = { running: false, message: "Готов", progress: 0 };
        console.warn("[is-auto-studio] Initial background scan warning:", err);
      });
  }
}

void boot();
