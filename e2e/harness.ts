/**
 * Dev-only headless E2E harness for the Clip Director browser renderer.
 *
 * Driven by `e2e/run-clip-render-e2e.mjs` (playwright-core + Google Chrome). It runs the exact same
 * client pipeline the iPhone app uses: `analyzeUploadedClip` -> engine analysis -> `buildAllClipsTimeline`
 * -> `renderUnifiedClipVideo`, and also measures every overlay against the zoom-aware TikTok safe zone.
 */
import { analyzeUploadedClip } from "../src/client/clip-analyzer";
import { decodeMediaAudioFromFile } from "../src/client/audio-fx-engine";
import {
  buildSubtitleCueGroups,
  drawBrandingOverlay,
  drawEngineSoundBadge,
  drawOutroCard,
  drawSubtitleAtTime,
  renderUnifiedClipVideo,
  TIKTOK_SAFE_ZONE,
} from "../src/client/clip-director-renderer";
import {
  analyzeEngineStartupAndRevs,
  buildAllClipsTimeline,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  type CarSoundConfig,
} from "../src/shared/clip-director-engine";

interface E2EConfig {
  clips: string[]; // URLs under /e2e-media/
  engineUrl?: string | null;
  manualEngine?: {
    startup?: { startSec: number; endSec: number } | null;
    rev?: { startSec: number; endSec: number } | null;
    useStartupPart?: boolean;
    useRevPart?: boolean;
  } | null;
  voiceoverText: string;
  geminiApiKey?: string;
  ttsEngine?: "gemini_studio" | "google_free" | "google_cloud" | "elevenlabs";
  targetFps?: 30 | 60;
  customTitle: string;
  customPriceEur: number;
}

const logEl = document.getElementById("log")!;
const logs: string[] = [];
function log(msg: string) {
  const line = `[${(performance.now() / 1000).toFixed(1)}s] ${msg}`;
  logs.push(line);
  logEl.textContent = logs.slice(-40).join("\n");
  console.log(line);
}

async function fetchAsFile(url: string, name: string, type: string): Promise<File> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch ${url} -> ${res.status}`);
  const blob = await res.blob();
  return new File([blob], name, { type });
}

let lastBlob: Blob | null = null;

async function runE2E(cfg: E2EConfig) {
  const t0 = performance.now();
  const clips = [];
  for (let i = 0; i < cfg.clips.length; i++) {
    const url = cfg.clips[i];
    const file = await fetchAsFile(url, url.split("/").pop() || `clip${i}.mp4`, "video/mp4");
    const clip = await analyzeUploadedClip(file, i, (m) => log(m));
    clips.push(clip);
  }
  const clipVision = clips.map((c) => ({
    filename: c.filename,
    zone: c.zone,
    shotTag: c.shotTag,
    exactBadgeBg: c.exactBadgeBg,
    zoneConfidence: c.zoneConfidence,
    visionSource: c.visionSource,
    keyframes: (c.keyframeVisions || []).map((k) => `${k.tSec}:${k.zone}:${k.shotTag}:${k.confidence}`),
  }));

  let carSoundConfig: CarSoundConfig = { ...DEFAULT_CAR_SOUND_CONFIG };
  let carSoundRawBuffer: AudioBuffer | null = null;
  let engineAnalysis: unknown = null;
  if (cfg.engineUrl) {
    const engFile = await fetchAsFile(cfg.engineUrl, "engine.m4a", "audio/mp4");
    const decoded = await decodeMediaAudioFromFile(engFile);
    if (!decoded) throw new Error("engine decode failed");
    carSoundRawBuffer = decoded.buffer;
    const analysis = analyzeEngineStartupAndRevs(decoded.monoSamples, decoded.sampleRate, 5.6);
    engineAnalysis = analysis;
    carSoundConfig = {
      ...DEFAULT_CAR_SOUND_CONFIG,
      enabled: true,
      sourceMode: "upload",
      filename: "engine.m4a",
      durationSec: Math.round(decoded.durationSec * 100) / 100,
      trimStartSec: analysis.recommendedTrimStartSec,
      trimEndSec: analysis.recommendedTrimEndSec,
      placement: "intro_hook",
      detectedStartupSec: analysis.startupSec,
      detectedIgnitionPeakSec: analysis.ignitionPeakSec,
      detectedFirstGasSec: analysis.selectedGasStartSec ?? analysis.firstGasSec,
      detectedPeakGasSec: analysis.peakGasSec,
      detectedRevs: analysis.revMoments,
      analysisSummaryBg: analysis.summaryBg,
      spliceStartupWindow: analysis.spliceStartupWindow,
      spliceRevWindow: analysis.spliceRevWindow,
    };
    if (cfg.manualEngine) {
      carSoundConfig = {
        ...carSoundConfig,
        manualEngineWindows: true,
        spliceStartupWindow: cfg.manualEngine.startup ?? carSoundConfig.spliceStartupWindow,
        spliceRevWindow: cfg.manualEngine.rev ?? carSoundConfig.spliceRevWindow,
        useStartupPart: cfg.manualEngine.useStartupPart !== false,
        useRevPart: cfg.manualEngine.useRevPart !== false,
      };
    }
    log(`engine: ${analysis.summaryBg}`);
  }

  const voiceConfig = { ...DEFAULT_VOICE_MIX_CONFIG };
  const words = cfg.voiceoverText.trim().split(/\s+/).filter(Boolean).length;
  const estTts = words > 0 ? Math.max(2.5, Math.round((words / 2.45) * 10) / 10) : 0;
  const timeline = buildAllClipsTimeline({
    clips,
    voiceConfig,
    carSoundConfig,
    ttsDurationSec: estTts,
    outroEnabled: true,
    speedRampsEnabled: true,
    voiceoverText: cfg.voiceoverText,
  });
  log(`timeline body=${timeline.bodyDurationSec}s total=${timeline.totalDurationSec}s`);

  const stages: string[] = [];
  const res = await renderUnifiedClipVideo({
    clips,
    timeline,
    selectedCar: null,
    customTitle: cfg.customTitle,
    customPriceEur: cfg.customPriceEur,
    colorGrade: { ...DEFAULT_COLOR_GRADE_CONFIG },
    voiceConfig,
    voiceoverText: cfg.voiceoverText,
    carSoundConfig,
    carSoundRawBuffer,
    brandingEnabled: true,
    zoneIndicatorEnabled: true,
    subtitlesEnabled: true,
    outroEnabled: true,
    speedRampsEnabled: true,
    targetFps: cfg.targetFps ?? 30,
    dealerPhone: "0888 123 456",
    dealerAddress: "гр. Варна, бул. Владислав Варненчик 277",
    photoStudioTtsEngine: cfg.ttsEngine ?? "gemini_studio",
    geminiApiKey: cfg.geminiApiKey,
    onProgress: (pct, stage) => {
      const line = `${pct.toFixed(0)}% ${stage}`;
      if (stages[stages.length - 1] !== line) {
        stages.push(line);
        log(line);
      }
    },
  });
  lastBlob = res.blob;
  return {
    ok: true,
    ext: res.ext,
    fps: res.fps,
    durationSec: res.durationSec,
    sizeMb: res.sizeMb,
    ttsLabel: res.ttsLabel,
    hadCarSound: res.hadCarSound,
    clipsRenderedCount: res.clipsRenderedCount,
    elapsedSec: Math.round((performance.now() - t0) / 100) / 10,
    timeline: {
      bodyDurationSec: timeline.bodyDurationSec,
      totalDurationSec: timeline.totalDurationSec,
      carSoundSchedule: timeline.carSoundSchedule,
      narratorWindows: (timeline as unknown as { narratorWindows?: unknown }).narratorWindows,
    },
    carSoundConfig: {
      manual: carSoundConfig.manualEngineWindows,
      startup: carSoundConfig.spliceStartupWindow,
      rev: carSoundConfig.spliceRevWindow,
      trim: [carSoundConfig.trimStartSec, carSoundConfig.trimEndSec],
    },
    engineAnalysis,
    clipVision,
    stagesTail: stages.slice(-12),
  };
}

async function readLastBlobChunk(offset: number, size: number): Promise<string> {
  if (!lastBlob) return "";
  const buf = new Uint8Array(await lastBlob.slice(offset, offset + size).arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) {
    bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** Draws every overlay type onto transparent canvases and returns the drawn pixel bounding boxes. */
function measureOverlaySafeZone(input: { title: string; priceEur: number }) {
  const W = 1080;
  const H = 1920;
  const bbox = (draw: (ctx: CanvasRenderingContext2D) => void) => {
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    draw(ctx);
    const d = ctx.getImageData(0, 0, W, H).data;
    let minX = W, minY = H, maxX = -1, maxY = -1, count = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (d[(y * W + x) * 4 + 3] > 8) {
          count++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    // Pixels inside the right action-button column (x > lowerRightSafeX, y >= lowerZoneStartY)
    let inButtons = 0;
    for (let y = TIKTOK_SAFE_ZONE.lowerZoneStartY; y < H; y++) {
      for (let x = TIKTOK_SAFE_ZONE.lowerRightSafeX + 3; x < W; x++) {
        if (d[(y * W + x) * 4 + 3] > 8) inButtons++;
      }
    }
    return { minX, minY, maxX, maxY, count, inButtons };
  };
  const results: Record<string, unknown> = {};
  const longTitle = `${input.title} Matrix LED Head-Up 360 Panorama`;
  for (const t of [0.2, 1.2, 3.0, 6.0, 10.0, 17.0, 19.5]) {
    results[`hud_t${t}`] = bbox((ctx) =>
      drawBrandingOverlay(ctx, null, longTitle, input.priceEur, { zone: "interior", exactBadgeBg: "ИНТЕРИОР • 360° КАМЕРА / ПАРКТРОНИК" }, t, 22, false),
    );
  }
  results.engineBadge = bbox((ctx) => drawEngineSoundBadge(ctx, 1.0, 1, "ПОДАВАНЕ НА ГАЗ • CRACKLES", true));
  const longCue = buildSubtitleCueGroups([
    { text: "Представяме", startSec: 0, endSec: 0.4 },
    { text: "360-ГРАДУСОВИ", startSec: 0.4, endSec: 0.8 },
    { text: "КАМЕРИ,", startSec: 0.8, endSec: 1.1 },
    { text: "HEAD-UP", startSec: 1.1, endSec: 1.4 },
    { text: "ДИСПЛЕЙ", startSec: 1.4, endSec: 1.7 },
    { text: "И", startSec: 1.7, endSec: 1.8 },
    { text: "ПАНОРАМА", startSec: 1.8, endSec: 2.2 },
  ]);
  for (const t of [0.2, 0.9, 1.5, 2.0]) {
    results[`subtitle_t${t}`] = bbox((ctx) => drawSubtitleAtTime(ctx, longCue, t));
  }
  results.subtitleAndBadge = bbox((ctx) => {
    drawEngineSoundBadge(ctx, 1.0, 1, "СТАРТ НА ДВИГАТЕЛЯ", false);
    drawSubtitleAtTime(ctx, longCue, 1.5);
  });
  return { safe: TIKTOK_SAFE_ZONE, results };
}

/** Outro text-only bbox: draw on canvas, then diff against the plain outro background (no text). */
function measureOutroText(input: { title: string; priceEur: number }) {
  const W = 1080;
  const H = 1920;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  drawOutroCard(ctx, null, `${input.title} Matrix LED Head-Up 360`, input.priceEur, "0888 123 456", "гр. Варна, бул. Владислав Варненчик 277", 1.0, 3.0);
  const withText = ctx.getImageData(0, 0, W, H).data;
  const c2 = document.createElement("canvas");
  c2.width = W;
  c2.height = H;
  const ctx2 = c2.getContext("2d", { willReadFrequently: true })!;
  // localT=0 -> alpha 0 -> only background gradient + glow, no text
  drawOutroCard(ctx2, null, "X", 0, "", "", 0, 3.0);
  const bg = ctx2.getImageData(0, 0, W, H).data;
  let minX = W, minY = H, maxX = -1, maxY = -1;
  let inButtons = 0;
  let inLeftCrop = 0;
  let lowerMaxX = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const diff = Math.abs(withText[i] - bg[i]) + Math.abs(withText[i + 1] - bg[i + 1]) + Math.abs(withText[i + 2] - bg[i + 2]);
      if (diff > 30) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (y >= TIKTOK_SAFE_ZONE.lowerZoneStartY) {
          if (x > lowerMaxX) lowerMaxX = x;
          if (x > TIKTOK_SAFE_ZONE.lowerRightSafeX + 3) inButtons++;
        }
        if (x < TIKTOK_SAFE_ZONE.leftSafeX - 3) inLeftCrop++;
      }
    }
  }
  return { minX, minY, maxX, maxY, lowerMaxX, inButtons, inLeftCrop };
}

(window as unknown as Record<string, unknown>).__runE2E = runE2E;
(window as unknown as Record<string, unknown>).__readLastBlobChunk = readLastBlobChunk;
(window as unknown as Record<string, unknown>).__lastBlobSize = () => lastBlob?.size ?? 0;
(window as unknown as Record<string, unknown>).__measureOverlaySafeZone = measureOverlaySafeZone;
(window as unknown as Record<string, unknown>).__measureOutroText = measureOutroText;
(window as unknown as Record<string, unknown>).__harnessReady = true;
log("harness ready");
