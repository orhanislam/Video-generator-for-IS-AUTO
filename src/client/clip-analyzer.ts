/**
 * IS AUTO Varna — Client-Side Video Clip Analyzer, Multi-Frame Exterior/Interior Vision Classifier,
 * Speech Detector & Car Listing Auto-Matcher
 *
 * Recognizes BOTH the videos AND the interior automatically across 3 tiers:
 * - Tier 1 (Instant < 30ms): Multi-keyframe spatial optical + cabin/sky/dashboard geometry + filename cues
 * - Tier 2 (Zero-Key Neural AI in Browser): WebAssembly CLIP Vision (`Xenova/clip-vit-base-patch32`)
 *   classifying beginning/middle/end keyframes of every video clip into Exterior vs Interior +
 *   exact interior parts (Волан и табло, Мултимедия и екран, Предни седалки, Задни седалки, Панорама,
 *   Врати/Аудио, Багажник) & detecting continuous walkaround transitions (`ЕКСТЕРИОР → ИНТЕРИОР`)!
 * - Tier 3 (Gemini Flash Vision): Deep multi-clip car listing matching + exact Bulgarian cabin feature extraction
 */

import {
  classifyClipEngineAudioEvent,
  classifyVideoFrameOpticalInterior,
  computePerClipAutoMatch,
  detectSpeechIntervalsFromSamples,
  matchCarListingsFromHints,
  selectBestClipSubwindow,
  summarizeClipKeyframesVision,
  type CarListingMatch,
  type ClipKeyframeVision,
  type ClipOpticalSummary,
  type ClipQualitySample,
  type VideoFrameSpatialStats,
} from "../shared/clip-director-engine";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver";
import {
  CLIP_EXT_FEATURE_DEFS,
  CLIP_INT_FEATURE_DEFS,
  formatShortZoneBadge,
  inferZoneFromShotTag,
  PHOTO_SHOT_LABELS_BG,
  VALID_PHOTO_SHOT_TAGS,
} from "../shared/photo-shot-tags";
import type { PhotoShotTag, PhotoZone } from "../shared/types";
import type { ClientCarListing } from "./api";
import { decodeMediaAudioFromFile } from "./audio-fx-engine";

export interface SampledKeyframeAsset {
  tSec: number;
  dataUrl: string;
}

export interface LoadedDirectorClip extends ClipOpticalSummary {
  file: File;
  objectUrl: string;
  videoEl: HTMLVideoElement;
  heroCanvas: HTMLCanvasElement;
  thumbDataUrl: string;
  contactSheetB64: string;
  keyframeAssets: SampledKeyframeAsset[];
  audioBuffer: AudioBuffer | null;
}

export function isMobileConstrainedBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true;
  // iPadOS desktop-mode Safari reports MacIntel with multi-touch
  if (navigator.maxTouchPoints > 1 && /Mac/i.test(navigator.platform || ua)) return true;
  const devMem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (typeof devMem === "number" && devMem <= 4) return true;
  if (typeof window !== "undefined" && window.innerWidth > 0 && window.innerWidth < 860) return true;
  return false;
}

export function releaseVideoElementDecoder(
  video: HTMLVideoElement | null | undefined,
  revokeUrl?: string,
): void {
  if (video) {
    try {
      video.pause();
      video.onloadeddata = null;
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute("src");
      video.load(); // Forces iOS WebKit VideoToolbox to immediately free 100% of 4K CVPixelBuffers & IOSurfaces!
      video.remove();
    } catch {}
  }
  if (revokeUrl) {
    try {
      URL.revokeObjectURL(revokeUrl);
    } catch {}
  }
}

let sharedVideoClipClassifierPromise: Promise<any> | null = null;

async function getBrowserVideoClipClassifier(): Promise<any | null> {
  // Never allocate the ~500 MB ONNX WASM CLIP model on iPhone/iPad/mobile Safari — prevents Jetsam tab reloads!
  if (isMobileConstrainedBrowser()) return null;
  if (!sharedVideoClipClassifierPromise) {
    sharedVideoClipClassifierPromise = (async () => {
      try {
        const { pipeline, env } = await import("@huggingface/transformers");
        env.allowLocalModels = false;
        return await pipeline("zero-shot-image-classification", "Xenova/clip-vit-base-patch32", {
          dtype: "q8",
        });
      } catch {
        return null;
      }
    })();
  }
  return sharedVideoClipClassifierPromise;
}

export function ensureOffscreenVideoHost(): HTMLElement | null {
  if (typeof document === "undefined" || !document.body) return null;
  let host = document.getElementById("is-auto-video-decode-host");
  // CRITICAL FOR iOS SAFARI & LOW POWER MODE:
  // Keep an 8x8px decode container INSIDE the viewport (left:0; bottom:0) rather than left:-9999px or <=2px!
  // WebKit's viewport & tracking-pixel observer suspends hardware VideoToolbox CVPixelBuffer updates
  // and throttles `requestVideoFrameCallback` on offscreen (-9999px) or tiny <=2px videos.
  const inViewportCss =
    "position:fixed;left:0;bottom:0;width:8px;height:8px;opacity:0.015;pointer-events:none;overflow:hidden;z-index:0;";
  if (!host) {
    host = document.createElement("div");
    host.id = "is-auto-video-decode-host";
    host.style.cssText = inViewportCss;
    document.body.appendChild(host);
  } else if (host.style.left === "-9999px" || host.style.width === "2px") {
    host.style.cssText = inViewportCss;
  }
  return host;
}

/**
 * Creates a pristine `<video>` element attached to the in-viewport decode host.
 * Always use a fresh element after `releaseVideoElementDecoder()` so WebKit never wedges
 * a previously-emptied `MediaPlayerPrivateAVFoundationObjC` pipeline when switching clips.
 */
export function createCleanDecoderVideoElement(): HTMLVideoElement {
  const video = document.createElement("video");
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.setAttribute("playsinline", "true");
  video.setAttribute("webkit-playsinline", "true");
  video.style.cssText = "width:360px;height:640px;object-fit:contain;";
  // Do NOT set video.crossOrigin on local blob: URLs — triggers iOS WebKit hardware video surface bugs!
  const host = ensureOffscreenVideoHost();
  if (host) host.appendChild(video);
  return video;
}

/**
 * Calls `video.play()` bounded by a strict timeout so an unfulfilled iOS Safari / Low Power Mode
 * media play promise (after transient user gesture expiry) can NEVER freeze the render pipeline.
 */
export async function playVideoWithTimeout(
  video: HTMLVideoElement,
  timeoutMs = 320,
): Promise<boolean> {
  try {
    const playPromise = video.play();
    if (!playPromise || typeof playPromise.then !== "function") {
      return true;
    }
    let won = false;
    await Promise.race([
      playPromise
        .then(() => {
          won = true;
        })
        .catch(() => {
          won = false;
        }),
      new Promise<void>((resolve) => {
        globalThis.setTimeout(resolve, timeoutMs);
      }),
    ]);
    return won;
  } catch {
    return false;
  }
}

export function loadVideoElementFromFile(
  file: File,
): Promise<{ video: HTMLVideoElement; url: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = createCleanDecoderVideoElement();
    video.src = url;

    let settled = false;
    let primeTimer: ReturnType<typeof globalThis.setTimeout> | number = 0;
    const timer = globalThis.setTimeout(() => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(primeTimer);
      video.remove();
      URL.revokeObjectURL(url);
      reject(new Error(`Таймаут при зареждане на видео клипа ${file.name}.`));
    }, 22000);

    const finishOk = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      globalThis.clearTimeout(primeTimer);
      resolve({ video, url });
    };

    video.onloadeddata = () => {
      finishOk();
    };

    video.onloadedmetadata = () => {
      // If audio-only file (0x0), finish immediately so caller can route to Car Sound FX
      if (!video.videoWidth || !video.videoHeight) {
        finishOk();
        return;
      }
      if (video.readyState >= 2) {
        finishOk();
        return;
      }
      // On iOS Safari (especially Low Power Mode / HEVC), loadedmetadata fires at readyState=1
      // and waits for a currentTime > 0 nudge or bounded play() before decoding the first CVPixelBuffer frame.
      try {
        if (video.currentTime === 0) {
          video.currentTime = 0.001;
        }
      } catch {}
      primeTimer = globalThis.setTimeout(async () => {
        if (settled) return;
        if (video.readyState < 2) {
          const played = await playVideoWithTimeout(video, 300);
          if (played) {
            try {
              video.pause();
            } catch {}
          } else {
            try {
              video.currentTime = 0.002;
            } catch {}
          }
        }
        finishOk();
      }, 280);
    };

    video.onerror = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      globalThis.clearTimeout(primeTimer);
      video.remove();
      URL.revokeObjectURL(url);
      reject(
        new Error(
          `Браузърът не успя да декодира ${file.name}. Конвертирайте в MP4 (H.264) или опитайте друг клип.`,
        ),
      );
    };

    try {
      video.load();
    } catch {}
  });
}

export function seekVideoPrecise(video: HTMLVideoElement, targetSec: number): Promise<void> {
  return new Promise((resolve) => {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const clamped = Math.max(0, Math.min(targetSec, Math.max(0, dur - 0.04)));
    if (Math.abs(video.currentTime - clamped) < 0.022 && video.readyState >= 2) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener("seeked", finish);
      window.clearTimeout(tid);
      if (
        typeof requestAnimationFrame === "function" &&
        typeof document !== "undefined" &&
        document.visibilityState === "visible"
      ) {
        let settled = false;
        const rafGuard = window.setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve();
          }
        }, 34);
        requestAnimationFrame(() => {
          if (!settled) {
            settled = true;
            window.clearTimeout(rafGuard);
            resolve();
          }
        });
      } else {
        resolve();
      }
    };
    const tid = window.setTimeout(finish, 1400);
    video.addEventListener("seeked", finish, { once: true });
    try {
      video.currentTime = clamped;
      if (!video.seeking && video.readyState >= 2) {
        finish();
      }
    } catch {
      finish();
    }
  });
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * sorted.length)));
  return sorted[idx];
}

function measureFramePixelsAndSpatialZones(img: ImageData): {
  luma: number;
  std: number;
  p5: number;
  p95: number;
  saturation: number;
  warmth: number;
  sharpness: number;
  centerX: number;
  centerY: number;
  widthRatio: number;
  gridLuma: Float32Array;
  spatial: VideoFrameSpatialStats;
} {
  const { width, height, data } = img;
  const total = Math.max(1, width * height);
  const lumas = new Float32Array(total);

  let sumL = 0;
  let sumSat = 0;
  let sumWarm = 0;

  const topEndRow = Math.max(1, Math.floor(height * 0.24));
  const midEndRow = Math.max(topEndRow + 1, Math.floor(height * 0.7));

  let topLumaSum = 0;
  let topCnt = 0;
  let topSkyBlueCnt = 0;

  let midLumaSum = 0;
  let midCnt = 0;

  let botLumaSum = 0;
  let botCnt = 0;

  let darkCabinCnt = 0;
  let centerScreenGlowCnt = 0;
  let centerCnt = 0;

  // 8x6 coarse block luminance signature for inter-frame camera motion / shake measurement
  const gridCols = 8;
  const gridRows = 6;
  const gridSums = new Float64Array(gridCols * gridRows);
  const gridCounts = new Uint32Array(gridCols * gridRows);

  for (let y = 0, p = 0; y < height; y++) {
    const inCenterY = y >= height * 0.22 && y <= height * 0.68;
    const gr = Math.min(gridRows - 1, Math.floor((y * gridRows) / Math.max(1, height)));
    for (let x = 0; x < width; x++, p++) {
      const i = p * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      lumas[p] = lum;
      sumL += lum;

      const gc = Math.min(gridCols - 1, Math.floor((x * gridCols) / Math.max(1, width)));
      const gi = gr * gridCols + gc;
      gridSums[gi] += lum;
      gridCounts[gi]++;

      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      const sat = mx > 0 ? ((mx - mn) / mx) * 255 : 0;
      sumSat += sat;
      sumWarm += r - b;

      if (lum < 46) darkCabinCnt++;

      if (y < topEndRow) {
        topLumaSum += lum;
        topCnt++;
        // Bright open sky or blue/cyan sky signature
        if ((lum > 165 && b >= r - 8) || (b > r + 14 && b > 110 && g > 95)) {
          topSkyBlueCnt++;
        }
      } else if (y < midEndRow) {
        midLumaSum += lum;
        midCnt++;
      } else {
        botLumaSum += lum;
        botCnt++;
      }

      if (inCenterY && x >= width * 0.22 && x <= width * 0.78) {
        centerCnt++;
        if (lum > 145 && (b > r + 12 || sat > 75)) {
          centerScreenGlowCnt++;
        }
      }
    }
  }

  const gridLuma = new Float32Array(gridCols * gridRows);
  for (let k = 0; k < gridLuma.length; k++) {
    gridLuma[k] = gridCounts[k] > 0 ? gridSums[k] / gridCounts[k] : 0;
  }

  const meanL = sumL / total;
  let varSum = 0;
  const sortedL: number[] = [];
  for (let p = 0; p < total; p++) {
    const diff = lumas[p] - meanL;
    varSum += diff * diff;
    if ((p & 3) === 0) sortedL.push(lumas[p]);
  }
  sortedL.sort((a, b) => a - b);

  // Edge energy for sharpness + 2D horizontal/vertical car centroid estimation
  let sharpSum = 0;
  const colWeights = new Float64Array(width);
  const rowWeights = new Float64Array(height);
  let totalWeight = 0;
  let totalRowWeight = 0;
  for (let y = 1; y < height - 1; y += 2) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 2) {
      const gx = Math.abs(lumas[row + x + 1] - lumas[row + x - 1]);
      const gy = Math.abs(lumas[row + x + width] - lumas[row + x - width]);
      const e = gx + gy;
      sharpSum += e;
      if (y >= height * 0.18 && y <= height * 0.88) {
        colWeights[x] += e;
        totalWeight += e;
      }
      if (x >= width * 0.14 && x <= width * 0.86 && y >= height * 0.14 && y <= height * 0.9) {
        rowWeights[y] += e;
        totalRowWeight += e;
      }
    }
  }

  let centerX = 0.5;
  let widthRatio = 0.6;
  if (totalWeight > 1) {
    let weightedSum = 0;
    let accum = 0;
    let p15 = 0.2;
    let p85 = 0.8;
    for (let x = 0; x < width; x++) {
      weightedSum += (x / width) * colWeights[x];
      accum += colWeights[x];
      if (accum >= totalWeight * 0.15 && p15 === 0.2) p15 = x / width;
      if (accum >= totalWeight * 0.85 && p85 === 0.8) p85 = x / width;
    }
    centerX = Math.max(0.16, Math.min(0.84, weightedSum / totalWeight));
    widthRatio = Math.max(0.25, Math.min(0.95, p85 - p15));
  }

  let centerY = 0.52;
  if (totalRowWeight > 1) {
    let weightedRowSum = 0;
    for (let y = 0; y < height; y++) {
      weightedRowSum += (y / height) * rowWeights[y];
    }
    centerY = Math.max(0.3, Math.min(0.74, weightedRowSum / totalRowWeight));
  }

  const meanSat = sumSat / total;

  return {
    luma: meanL,
    std: Math.sqrt(varSum / total),
    p5: percentile(sortedL, 5),
    p95: percentile(sortedL, 95),
    saturation: meanSat,
    warmth: sumWarm / total,
    sharpness: sharpSum / Math.max(1, (width * height) / 4),
    centerX,
    centerY,
    widthRatio,
    gridLuma,
    spatial: {
      meanLuma: meanL,
      topBandLuma: topLumaSum / Math.max(1, topCnt),
      midBandLuma: midLumaSum / Math.max(1, midCnt),
      botBandLuma: botLumaSum / Math.max(1, botCnt),
      topSkyBlueRatio: topSkyBlueCnt / Math.max(1, topCnt),
      darkCabinShadowRatio: darkCabinCnt / total,
      centerScreenGlowRatio: centerScreenGlowCnt / Math.max(1, centerCnt),
      meanSaturation: meanSat,
    },
  };
}

function computeBlockMotionScore(prevGrid: Float32Array | null, curGrid: Float32Array): number {
  if (!prevGrid || prevGrid.length !== curGrid.length || curGrid.length === 0) return 0.06;
  let diffSum = 0;
  for (let i = 0; i < curGrid.length; i++) {
    diffSum += Math.abs(curGrid[i] - prevGrid[i]);
  }
  return Math.round(((diffSum / curGrid.length) / 255) * 1000) / 1000;
}

function buildNormalizedQualityTimeline(
  rawSamples: Array<{
    tSec: number;
    sharpness: number;
    luma: number;
    std: number;
    motionScore: number;
    centerX: number;
    centerY: number;
  }>,
): ClipQualitySample[] {
  if (!rawSamples.length) return [];
  const maxSharp = Math.max(8, ...rawSamples.map((s) => s.sharpness));
  return rawSamples.map((s, idx) => {
    const sharpNorm = Math.min(1, s.sharpness / maxSharp);
    const expPenalty =
      s.luma < 26
        ? ((26 - s.luma) / 26) * 0.45
        : s.luma > 236
          ? ((s.luma - 236) / 20) * 0.4
          : Math.abs(s.luma - 126) / 380;
    const contrastBonus = Math.min(0.12, (s.std / 55) * 0.12);
    // Smooth inter-frame motion (averaged with next sample if present)
    const nextMotion = idx + 1 < rawSamples.length ? rawSamples[idx + 1].motionScore : s.motionScore;
    const effMotion = idx === 0 ? nextMotion : (s.motionScore + nextMotion) * 0.5;
    const shakePenalty = effMotion > 0.24 ? Math.min(0.42, (effMotion - 0.24) * 1.5) : 0;
    const score = Math.max(
      0.05,
      Math.min(1, sharpNorm * 0.78 + 0.22 + contrastBonus - expPenalty - shakePenalty),
    );
    return {
      tSec: s.tSec,
      score: Math.round(score * 1000) / 1000,
      sharpness: Math.round(s.sharpness * 10) / 10,
      motionScore: Math.round(effMotion * 1000) / 1000,
      centerX: Math.round(s.centerX * 1000) / 1000,
      centerY: Math.round(s.centerY * 1000) / 1000,
    };
  });
}

function mapInteriorTagToFeatureBg(tag: PhotoShotTag): string | null {
  switch (tag) {
    case "int_cockpit":
      return "Мултифункционален волан и кокпит";
    case "int_gauges":
      return "Дигитално табло";
    case "int_screen_console":
      return "Мултимедия и навигация";
    case "int_camera_screen":
      return "360° Камера / Парктроник";
    case "int_front_seats":
      return "Кожен салон и комфортни седалки";
    case "int_rear_seats":
      return "Просторен заден салон";
    case "int_sunroof":
      return "Панорамен покрив";
    case "int_audio":
      return "Премиум аудио система";
    default:
      return null;
  }
}

/**
 * Fully analyzes a single uploaded video clip:
 * 1. Multi-point (8–10 samples) optical sharpness, camera-shake & 2D subject centroid (`qualityTimeline`)
 * 2. Automatic Pro-Editor B-roll optimal subwindow cut (`optimalStartSec..optimalEndSec`) removing shaky head/tail
 * 3. Instant Tier-1 multi-keyframe Exterior vs Interior + walkaround transition detection
 * 4. Hero preview canvas + timestamped contact sheet + 3 keyframe thumbnails for CLIP/Gemini Vision
 * 5. Full original audio track decode + human speech Voice Activity Detection (VAD)
 */
export async function ensureClipAudioBuffer(clip: LoadedDirectorClip): Promise<AudioBuffer | null> {
  if (clip.audioBuffer) return clip.audioBuffer;
  if (!clip.hasAudioTrack) return null;
  const decoded = await decodeMediaAudioFromFile(clip.file);
  return decoded?.buffer || null;
}

export async function analyzeUploadedClip(
  file: File,
  clipIndex: number,
  onStatus?: (msg: string) => void,
): Promise<LoadedDirectorClip> {
  const isMobile = isMobileConstrainedBrowser();
  onStatus?.(`Анализирам най-добрите кадри и интериор/екстериор: Клип ${clipIndex + 1} (${file.name})...`);

  // Step 1: Decode video keyframes FIRST (sequentially, never in parallel with file.arrayBuffer()!)
  const { video, url } = await loadVideoElementFromFile(file);

  if (!video.videoWidth || !video.videoHeight) {
    releaseVideoElementDecoder(video, url);
    const audioOnlyErr = new Error("AUDIO_ONLY_MEDIA_FILE");
    (audioOnlyErr as Error & { code?: string }).code = "AUDIO_ONLY_MEDIA_FILE";
    throw audioOnlyErr;
  }

  const w = video.videoWidth;
  const h = video.videoHeight || 1920;
  const duration = Math.max(0.5, Number.isFinite(video.duration) ? video.duration : 4);
  const orientation: "vertical" | "horizontal" | "square" =
    h > w * 1.05 ? "vertical" : w > h * 1.05 ? "horizontal" : "square";

  const sampleCount = duration < 1.8 ? 4 : isMobile ? 8 : 10;
  const sw = 224;
  const sh = Math.max(126, Math.round((sw * h) / Math.max(1, w)));
  const workCanvas = document.createElement("canvas");
  workCanvas.width = sw;
  workCanvas.height = sh;
  const wctx = workCanvas.getContext("2d", { willReadFrequently: true })!;

  // Timestamped 3x2 contact sheet for Gemini Vision video + interior analysis
  const tileW = isMobile ? 180 : 240;
  const tileH = isMobile ? 118 : 156;
  const sheet = document.createElement("canvas");
  sheet.width = tileW * 3 + 16;
  sheet.height = tileH * 2 + 12;
  const sctx = sheet.getContext("2d")!;
  sctx.fillStyle = "#0b0d12";
  sctx.fillRect(0, 0, sheet.width, sheet.height);

  // Hero frame for real-time WebGL Before/After Color Grading preview & razor-sharp Full HD safety fallback
  const heroMax = isMobile ? 1440 : 1920;
  const hScale = Math.min(1, heroMax / Math.max(w, h));
  const heroCanvas = document.createElement("canvas");
  heroCanvas.width = Math.max(180, Math.round(w * hScale));
  heroCanvas.height = Math.max(180, Math.round(h * hScale));
  const hctx = heroCanvas.getContext("2d")!;
  hctx.imageSmoothingEnabled = true;
  hctx.imageSmoothingQuality = "high";

  const lumas: number[] = [];
  const stds: number[] = [];
  const p5s: number[] = [];
  const p95s: number[] = [];
  const sats: number[] = [];
  const warms: number[] = [];
  const sharps: number[] = [];
  const cxs: number[] = [];
  const cys: number[] = [];
  const wrs: number[] = [];
  const rawQualitySamples: Array<{
    tSec: number;
    sharpness: number;
    luma: number;
    std: number;
    motionScore: number;
    centerX: number;
    centerY: number;
  }> = [];

  const heuristicKeyframes: ClipKeyframeVision[] = [];
  const keyframeAssets: SampledKeyframeAsset[] = [];

  let bestHeroScore = -1e9;
  let prevGridLuma: Float32Array | null = null;
  let sheetTileIdx = 0;
  const sheetStride = Math.max(1, Math.floor(sampleCount / 6));
  const startT = Math.min(0.18, duration * 0.04);
  const endT = Math.max(startT + 0.1, duration - Math.min(0.18, duration * 0.04));

  try {
    for (let i = 0; i < sampleCount; i++) {
      const t = startT + ((endT - startT) * i) / Math.max(1, sampleCount - 1);
      const tRounded = Math.round(t * 100) / 100;
      await seekVideoPrecise(video, t);
      wctx.drawImage(video, 0, 0, sw, sh);
      const fm = measureFramePixelsAndSpatialZones(wctx.getImageData(0, 0, sw, sh));
      const motionScore = computeBlockMotionScore(prevGridLuma, fm.gridLuma);
      prevGridLuma = fm.gridLuma;

      lumas.push(fm.luma);
      stds.push(fm.std);
      p5s.push(fm.p5);
      p95s.push(fm.p95);
      sats.push(fm.saturation);
      warms.push(fm.warmth);
      sharps.push(fm.sharpness);
      cxs.push(fm.centerX);
      cys.push(fm.centerY);
      wrs.push(fm.widthRatio);
      rawQualitySamples.push({
        tSec: tRounded,
        sharpness: fm.sharpness,
        luma: fm.luma,
        std: fm.std,
        motionScore,
        centerX: fm.centerX,
        centerY: fm.centerY,
      });

      // Tier-1 instant optical Exterior vs Interior classification on this frame
      const optVis = classifyVideoFrameOpticalInterior(fm.spatial, file.name);
      heuristicKeyframes.push({
        tSec: tRounded,
        zone: optVis.zone,
        shotTag: optVis.shotTag,
        exactBadgeBg: optVis.exactBadgeBg,
        confidence: optVis.confidence,
      });

      // Save 3 representative keyframes (start, mid, end) ONLY on desktop where CLIP WASM may run
      if (!isMobile && (i === 0 || i === Math.floor(sampleCount / 2) || i === sampleCount - 1)) {
        keyframeAssets.push({
          tSec: tRounded,
          dataUrl: workCanvas.toDataURL("image/jpeg", 0.72),
        });
      }

      // Draw up to 6 evenly spaced timestamped frames into the 3x2 contact sheet
      if (sheetTileIdx < 6 && (i % sheetStride === 0 || i === sampleCount - 1)) {
        const r = Math.floor(sheetTileIdx / 3);
        const c = sheetTileIdx % 3;
        sheetTileIdx++;
        const x0 = 4 + c * (tileW + 4);
        const y0 = 4 + r * (tileH + 4);
        const fit = Math.min(tileW / w, tileH / h);
        const dw = Math.round(w * fit);
        const dh = Math.round(h * fit);
        sctx.drawImage(video, x0 + Math.floor((tileW - dw) / 2), y0 + Math.floor((tileH - dh) / 2), dw, dh);

        sctx.fillStyle = "rgba(10,12,16,0.85)";
        sctx.fillRect(x0 + 4, y0 + 4, 68, 18);
        sctx.fillStyle = "#ffffff";
        sctx.font = "700 11px sans-serif";
        sctx.fillText(`${tRounded.toFixed(1)}s`, x0 + 9, y0 + 17);
      }

      const shakePenalty = motionScore > 0.24 ? (motionScore - 0.24) * 38 : 0;
      const score = fm.sharpness - Math.abs(fm.luma - 128) * 0.42 - shakePenalty;
      if (score > bestHeroScore) {
        bestHeroScore = score;
        hctx.drawImage(video, 0, 0, heroCanvas.width, heroCanvas.height);
      }
    }
  } finally {
    // CRITICAL FOR iOS SAFARI: Immediately release the 4K VideoToolbox hardware decoder & IOSurface pool!
    releaseVideoElementDecoder(video, url);
  }

  // Step 2: Now that 4K video IOSurfaces are 100% freed, run lightweight audio VAD sequentially
  const decodedAudio = await decodeMediaAudioFromFile(file);

  const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const med = (a: number[]) => {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y);
    return s[Math.floor(s.length / 2)];
  };

  const qualityTimeline = buildNormalizedQualityTimeline(rawQualitySamples);
  const meanLuma = Math.round(avg(lumas) * 10) / 10;
  const p5Luma = Math.round(avg(p5s) * 10) / 10;
  const p95Luma = Math.round(avg(p95s) * 10) / 10;
  const warmthBias = Math.round(avg(warms) * 10) / 10;
  const rawCenterX = Math.round(med(cxs) * 1000) / 1000;
  const rawCenterY = Math.round(med(cys) * 1000) / 1000;
  const subjectWidthRatio = Math.round(med(wrs) * 1000) / 1000;

  const autoMatch = computePerClipAutoMatch({
    meanLuma,
    p5Luma,
    p95Luma,
    warmthBias,
  });

  const visionSummary = summarizeClipKeyframesVision(heuristicKeyframes);

  const vad = decodedAudio
    ? detectSpeechIntervalsFromSamples(decodedAudio.monoSamples, decodedAudio.sampleRate)
    : { hasHumanSpeech: false, speechRatio: 0, peakAudioDb: -90, intervals: [] };

  const cleanDur = Math.round(duration * 100) / 100;
  const engineEvent =
    decodedAudio && !vad.hasHumanSpeech
      ? classifyClipEngineAudioEvent(decodedAudio.monoSamples, decodedAudio.sampleRate, file.name)
      : {
          engineEventRole: "none" as const,
          startupSec: null,
          revSec: null,
          recommendedStartSec: 0,
          recommendedEndSec: cleanDur,
        };
  const hasEngineEvent = engineEvent.engineEventRole !== "none";

  // Compute Pro-Editor optimal subwindow cut right on upload for non-speech B-roll clips!
  const defaultPreviewSpan = Math.min(cleanDur, Math.max(2.1, Math.min(3.4, cleanDur * 0.56)));
  const bestSub = selectBestClipSubwindow(
    {
      duration: cleanDur,
      trimStartSec: 0,
      trimEndSec: cleanDur,
      subjectCenterX: rawCenterX,
      subjectCenterY: rawCenterY,
      qualityTimeline,
      autoTrimApplied: true,
    },
    defaultPreviewSpan,
    { ignoreAutoTrimBounds: true },
  );
  const applySmartAutoTrim = !vad.hasHumanSpeech && cleanDur >= 2.4;
  const optStart = hasEngineEvent ? engineEvent.recommendedStartSec : bestSub.startSec;
  const optEnd = hasEngineEvent ? engineEvent.recommendedEndSec : bestSub.endSec;

  const thumbCanvas = document.createElement("canvas");
  thumbCanvas.width = 240;
  thumbCanvas.height = 150;
  const tctx = thumbCanvas.getContext("2d")!;
  const tScale = Math.max(240 / heroCanvas.width, 150 / heroCanvas.height);
  const tw = heroCanvas.width * tScale;
  const th = heroCanvas.height * tScale;
  tctx.drawImage(heroCanvas, (240 - tw) / 2, (150 - th) / 2, tw, th);

  const recommendedFraming: "smart_crop" | "blur_bg" = "smart_crop";

  const detectedFeat =
    visionSummary.zone === "interior" ? mapInteriorTagToFeatureBg(visionSummary.shotTag) : null;

  const retainPcmInIdleRam =
    (!isMobile && file.size <= 12 * 1024 * 1024) ||
    (hasEngineEvent && (decodedAudio?.durationSec ?? 0) <= 25);

  return {
    clipIndex,
    clipId: `clip_${clipIndex}_${Date.now()}`,
    filename: file.name,
    file,
    objectUrl: "",
    videoEl: video,
    heroCanvas,
    thumbDataUrl: thumbCanvas.toDataURL("image/jpeg", 0.76),
    contactSheetB64: sheet.toDataURL("image/jpeg", 0.68).split(",")[1] || "",
    keyframeAssets,
    audioBuffer: retainPcmInIdleRam ? decodedAudio?.buffer || null : null,
    duration: cleanDur,
    width: w,
    height: h,
    orientation,
    meanLuma,
    stdLuma: Math.round(avg(stds) * 10) / 10,
    p5Luma,
    p95Luma,
    meanSaturation: Math.round(avg(sats) * 10) / 10,
    warmthBias,
    sharpnessScore: Math.round(med(sharps) * 10) / 10,
    subjectCenterX: bestSub.cropXRatio,
    subjectCenterY: bestSub.cropYRatio,
    subjectWidthRatio,
    recommendedFraming,
    ...autoMatch,
    hasAudioTrack: Boolean(decodedAudio),
    hasHumanSpeech: vad.hasHumanSpeech,
    speechRatio: vad.speechRatio,
    speechIntervals: vad.intervals,
    peakAudioDb: vad.peakAudioDb,
    audioRole: vad.hasHumanSpeech ? "speech" : hasEngineEvent ? "car_sound" : "broll",
    included: true,
    trimStartSec: applySmartAutoTrim ? optStart : 0,
    trimEndSec: applySmartAutoTrim ? optEnd : cleanDur,
    qualityTimeline,
    optimalStartSec: optStart,
    optimalEndSec: optEnd,
    autoTrimApplied: applySmartAutoTrim,
    zone: visionSummary.zone,
    zoneConfidence: visionSummary.zoneConfidence,
    shotTag: visionSummary.shotTag,
    shotLabelBg: visionSummary.shotLabelBg,
    exactBadgeBg: visionSummary.exactBadgeBg,
    visionSource: "heuristic",
    isMixedWalkaround: visionSummary.isMixedWalkaround,
    walkaroundTransitionSec: visionSummary.walkaroundTransitionSec,
    keyframeVisions: heuristicKeyframes,
    detectedInteriorFeaturesBg: detectedFeat ? [detectedFeat] : [],
    manualZoneOverride: false,
    engineEventRole: engineEvent.engineEventRole,
    engineStartupSec: engineEvent.startupSec,
    engineRevSec: engineEvent.revSec,
  };
}

/**
 * Re-analyzes an already-loaded or IndexedDB-restored clip's 8–10 frames sequentially (1 active decoder at a time,
 * immediately releasing IOSurfaces!) to populate `qualityTimeline`, `subjectCenterX`, `subjectCenterY`,
 * and apply the sharpest, steadiest B-roll subwindow cut (`trimStartSec..trimEndSec`).
 */
export async function reanalyzeClipOptimalTrim(
  clip: LoadedDirectorClip,
  targetSpanSec = 2.25,
): Promise<Partial<LoadedDirectorClip>> {
  const isMobile = isMobileConstrainedBrowser();
  const isSpeech = clip.audioRole === "speech" || clip.hasHumanSpeech;
  if (isSpeech || clip.audioRole === "car_sound") {
    return {};
  }

  let qualityTimeline = clip.qualityTimeline;
  let cx = clip.subjectCenterX ?? 0.5;
  let cy = clip.subjectCenterY ?? 0.52;

  if (!qualityTimeline || qualityTimeline.length < 4) {
    try {
      const { video, url } = await loadVideoElementFromFile(clip.file);
      const w = video.videoWidth || clip.width || 1080;
      const h = video.videoHeight || clip.height || 1920;
      const dur = Math.max(0.5, Number.isFinite(video.duration) ? video.duration : clip.duration);
      const sampleCount = dur < 1.8 ? 4 : isMobile ? 8 : 10;
      const sw = 224;
      const sh = Math.max(126, Math.round((sw * h) / Math.max(1, w)));
      const workCanvas = document.createElement("canvas");
      workCanvas.width = sw;
      workCanvas.height = sh;
      const wctx = workCanvas.getContext("2d", { willReadFrequently: true })!;

      const rawSamples: Array<{
        tSec: number;
        sharpness: number;
        luma: number;
        std: number;
        motionScore: number;
        centerX: number;
        centerY: number;
      }> = [];
      let prevGrid: Float32Array | null = null;
      const startT = Math.min(0.18, dur * 0.04);
      const endT = Math.max(startT + 0.1, dur - Math.min(0.18, dur * 0.04));

      try {
        for (let i = 0; i < sampleCount; i++) {
          const t = startT + ((endT - startT) * i) / Math.max(1, sampleCount - 1);
          const tRounded = Math.round(t * 100) / 100;
          await seekVideoPrecise(video, t);
          wctx.drawImage(video, 0, 0, sw, sh);
          const fm = measureFramePixelsAndSpatialZones(wctx.getImageData(0, 0, sw, sh));
          const motionScore = computeBlockMotionScore(prevGrid, fm.gridLuma);
          prevGrid = fm.gridLuma;
          rawSamples.push({
            tSec: tRounded,
            sharpness: fm.sharpness,
            luma: fm.luma,
            std: fm.std,
            motionScore,
            centerX: fm.centerX,
            centerY: fm.centerY,
          });
        }
      } finally {
        releaseVideoElementDecoder(video, url);
      }

      if (rawSamples.length >= 3) {
        qualityTimeline = buildNormalizedQualityTimeline(rawSamples);
      }
    } catch {
      // Fall back to existing summary metrics gracefully
    }
  }

  const best = selectBestClipSubwindow(
    {
      duration: clip.duration,
      trimStartSec: 0,
      trimEndSec: clip.duration,
      subjectCenterX: cx,
      subjectCenterY: cy,
      qualityTimeline,
      autoTrimApplied: true,
    },
    targetSpanSec,
    { ignoreAutoTrimBounds: true },
  );

  return {
    qualityTimeline,
    subjectCenterX: best.cropXRatio,
    subjectCenterY: best.cropYRatio,
    optimalStartSec: best.startSec,
    optimalEndSec: best.endSec,
    trimStartSec: clip.duration >= 2.2 ? best.startSec : 0,
    trimEndSec: clip.duration >= 2.2 ? best.endSec : clip.duration,
    autoTrimApplied: clip.duration >= 2.2,
  };
}

/**
 * Tier-2 Zero-Key Neural Vision Classifier (`Xenova/clip-vit-base-patch32` in WebAssembly):
 * Classifies beginning/middle/end keyframes of every uploaded video clip into:
 * - Exterior vs Interior (`ЕКСТЕРИОР` vs `ИНТЕРИОР`)
 * - Exact interior/exterior part (`Волан и табло`, `Мултимедия и екран`, `Предни седалки`,
 *   `Задни седалки`, `Панорама`, `Преден 3/4 изглед`, `Страничен профил`, `Задна част`, `Джанта`, etc.)
 * - Multi-scene walkaround transitions (`ЕКСТЕРИОР → ИНТЕРИОР`)!
 */
export async function refineClipWithNeuralClipVision(
  clip: LoadedDirectorClip,
): Promise<Partial<LoadedDirectorClip> | null> {
  if (clip.manualZoneOverride || !clip.keyframeAssets.length) return null;
  const classifier = await getBrowserVideoClipClassifier();
  if (!classifier) return null;

  const binExt = "exterior video frame of a car seen from outside showing car body, headlights, wheels, or street";
  const binInt = "interior video frame inside a car cabin showing steering wheel, dashboard, display screen, or seats";

  const extFeatLabels = CLIP_EXT_FEATURE_DEFS.slice(0, 8);
  const intFeatLabels = CLIP_INT_FEATURE_DEFS.slice(0, 9);

  const neuralKeyframes: ClipKeyframeVision[] = [];
  const interiorFeaturesSet = new Set<string>(clip.detectedInteriorFeaturesBg || []);

  for (const kf of clip.keyframeAssets) {
    try {
      const binPreds: Array<{ label: string; score: number }> = await classifier(kf.dataUrl, [
        binExt,
        binInt,
      ]);
      const extScore = binPreds.find((p) => p.label === binExt)?.score ?? 0.5;
      const zone: PhotoZone = extScore >= 0.5 ? "exterior" : "interior";
      const conf = Math.round(Math.max(extScore, 1 - extScore) * 100) / 100;

      const defs = zone === "exterior" ? extFeatLabels : intFeatLabels;
      const featPreds: Array<{ label: string; score: number }> = await classifier(
        kf.dataUrl,
        defs.map((d) => d.label),
      );
      const topLabel = featPreds[0]?.label;
      const matchedDef = defs.find((d) => d.label === topLabel) || defs[0];
      const shotTag: PhotoShotTag =
        matchedDef?.shotTag || (zone === "interior" ? "int_cockpit" : "ext_front_34");
      const exactBadgeBg = formatShortZoneBadge(zone, shotTag);

      if (zone === "interior") {
        const featBg = mapInteriorTagToFeatureBg(shotTag);
        if (featBg) interiorFeaturesSet.add(featBg);
      }

      neuralKeyframes.push({
        tSec: kf.tSec,
        zone,
        shotTag,
        exactBadgeBg,
        confidence: conf,
      });
    } catch {
      // Keep remaining keyframes
    }
  }

  if (!neuralKeyframes.length) return null;
  const summary = summarizeClipKeyframesVision(neuralKeyframes);

  return {
    zone: summary.zone,
    zoneConfidence: summary.zoneConfidence,
    shotTag: summary.shotTag,
    shotLabelBg: summary.shotLabelBg,
    exactBadgeBg: summary.exactBadgeBg,
    visionSource: "clip_neural",
    isMixedWalkaround: summary.isMixedWalkaround,
    walkaroundTransitionSec: summary.walkaroundTransitionSec,
    keyframeVisions: neuralKeyframes,
    detectedInteriorFeaturesBg: Array.from(interiorFeaturesSet),
  };
}

/**
 * Tier-3 Gemini Flash Vision Deep Video + Interior Inspector & IS AUTO Listing Matcher:
 * 1. Visually identifies the exact car from the uploaded videos and matches it against all 155 IS AUTO listings
 * 2. Recognizes EVERY video clip's Exterior vs Interior zone, exact Bulgarian badge (Волан и табло,
 *    Кожен салон, Мултимедия, Панорама, Джанти, Предна/Задна част), walkaround transitions (`ЕКСТЕРИОР → ИНТЕРИОР`),
 *    and visible cabin features!
 */
export async function autoIdentifyCarAndInteriorFromClips(
  clips: ReadonlyArray<LoadedDirectorClip>,
  inventory: ReadonlyArray<ClientCarListing>,
  geminiApiKey?: string,
): Promise<{
  matches: CarListingMatch[];
  detectedSummaryBg: string;
  usedGeminiVision: boolean;
  clipVisionPatches: Record<number, Partial<LoadedDirectorClip>>;
}> {
  if (!clips.length) {
    return {
      matches: [],
      detectedSummaryBg: "",
      usedGeminiVision: false,
      clipVisionPatches: {},
    };
  }

  const filenames = clips.map((c) => c.filename);
  const localMatches = inventory.length
    ? matchCarListingsFromHints(inventory, { filenames }, 6)
    : [];

  const cleanKey = (geminiApiKey || "").trim();
  if (cleanKey.length < 12 || cleanKey.includes("••••")) {
    // Run local neural CLIP Vision on every clip if not yet upgraded!
    const patches: Record<number, Partial<LoadedDirectorClip>> = {};
    for (const c of clips) {
      if (c.visionSource === "heuristic" && !c.manualZoneOverride) {
        const patch = await refineClipWithNeuralClipVision(c);
        if (patch) patches[c.clipIndex] = patch;
      }
    }
    const intCount = clips.filter(
      (c) => (patches[c.clipIndex]?.zone || c.zone) === "interior",
    ).length;
    const extCount = clips.length - intCount;

    return {
      matches: localMatches,
      detectedSummaryBg:
        `CLIP Vision разпозна ${extCount} външни и ${intCount} интериорни видеа.` +
        (localMatches.length
          ? ` Намерена обява: ${localMatches[0].title}`
          : " Изберете колата от търсачката с обяви по-горе (или добавете Gemini ключ за разпознаване на марка/модел от кадрите)."),
      usedGeminiVision: false,
      clipVisionPatches: patches,
    };
  }

  try {
    const models = await resolveLatestGeminiModels(cleanKey, "chat");
    const catalogCompact = inventory.slice(0, 180).map((c) => ({
      id: c.id,
      t: c.title.slice(0, 62),
      mk: c.specs.make,
      md: c.specs.model,
      y: c.specs.year,
      col: c.specs.color,
      p: c.priceText,
    }));

    const allowedShotTags = Array.from(VALID_PHOTO_SHOT_TAGS).join(", ");
    const parts: Array<Record<string, unknown>> = [
      {
        text: `Ти си главен автомобилен експерт на Автокъща IS AUTO Варна.
Разгледай контактните листове с времеви маркери от качените видео клипове и изпълни 2 задачи:
1. Разпознай автомобила (марка, модел, поколение, цвят) и намери ТОЧНИЯ car_id от каталога с активни обяви на IS AUTO Варна.
2. За ВСЕКИ видео клип разпознай дали показва ЕКСТЕРИОР (exterior) или ИНТЕРИОР/САЛОН (interior), точния shot_tag (избери от: ${allowedShotTags}), точен кратък български етикет exact_badge_bg (напр. "ИНТЕРИОР • ВОЛАН И ДИГИТАЛНО ТАБЛО", "ИНТЕРИОР • КОЖЕН САЛОН", "ИНТЕРИОР • МУЛТИМЕДИЯ И КАМЕРА", "ЕКСТЕРИОР • ПРЕДЕН 3/4 ИЗГЛЕД", "ЕКСТЕРИОР • АЛУМИНИЕВИ ДЖАНТИ"), дали в самия клип камерата преминава отвън навътре (is_walkaround: true + transition_sec), и списък на видимите екстри в интериора (interior_features_bg).

КАТАЛОГ ОБЯВИ IS AUTO ВАРНА:
${JSON.stringify(catalogCompact)}

Върни САМО валиден JSON без markdown:
{
  "detected_make": "...",
  "detected_model": "...",
  "detected_year": 2021,
  "detected_color_bg": "...",
  "summary_bg": "Кратко описание на разпознатата кола и интериора на български",
  "best_car_ids": ["id1", "id2"],
  "clips": [
    {
      "clip_index": 0,
      "zone": "exterior",
      "shot_tag": "ext_front_34",
      "exact_badge_bg": "ЕКСТЕРИОР • ПРЕДЕН 3/4 ИЗГЛЕД",
      "is_walkaround": false,
      "transition_sec": null,
      "interior_features_bg": []
    }
  ]
}`,
      },
    ];

    clips.slice(0, 8).forEach((clip) => {
      if (clip.contactSheetB64) {
        parts.push({
          text: `Клип clip_index=${clip.clipIndex} (${clip.filename}, ${clip.duration}s):`,
        });
        parts.push({
          inline_data: { mime_type: "image/jpeg", data: clip.contactSheetB64 },
        });
      }
    });

    for (const model of models.slice(0, 3)) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cleanKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              temperature: 0.12,
              responseMimeType: "application/json",
            },
          }),
        },
      );
      if (!res.ok) continue;
      const json: any = await res.json();
      const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const parsed = JSON.parse(cleaned);

      const visionMatches = inventory.length
        ? matchCarListingsFromHints(
            inventory,
            {
              filenames,
              detectedMake: parsed.detected_make,
              detectedModel: parsed.detected_model,
              detectedYear: Number(parsed.detected_year) || null,
              detectedColor: parsed.detected_color_bg,
            },
            6,
          )
        : [];

      const merged: CarListingMatch[] = [];
      const seen = new Set<string>();
      const bestIds: string[] = Array.isArray(parsed.best_car_ids) ? parsed.best_car_ids : [];
      for (const cid of bestIds) {
        const car = inventory.find((c) => c.id === cid);
        if (car && !seen.has(car.id)) {
          seen.add(car.id);
          merged.push({
            carId: car.id,
            title: car.title,
            priceText: car.priceText,
            score: 97,
            reasonBg: `AI Визуално съвпадение (${parsed.detected_make || ""} ${parsed.detected_model || ""})`.trim(),
          });
        }
      }
      for (const m of [...visionMatches, ...localMatches]) {
        if (!seen.has(m.carId)) {
          seen.add(m.carId);
          merged.push(m);
        }
      }

      const clipVisionPatches: Record<number, Partial<LoadedDirectorClip>> = {};
      if (Array.isArray(parsed.clips)) {
        for (const item of parsed.clips) {
          const idx = Number(item?.clip_index);
          const targetClip = clips.find((c) => c.clipIndex === idx);
          if (!targetClip || targetClip.manualZoneOverride) continue;

          const rawTag = String(item?.shot_tag || "") as PhotoShotTag;
          const validTag: PhotoShotTag = VALID_PHOTO_SHOT_TAGS.has(rawTag)
            ? rawTag
            : item?.zone === "interior"
              ? "int_cockpit"
              : "ext_front_34";
          const zone: PhotoZone =
            item?.zone === "interior" || item?.zone === "exterior"
              ? item.zone
              : inferZoneFromShotTag(validTag) || "exterior";
          const exactBadgeBg = formatShortZoneBadge(
            zone,
            validTag,
            typeof item?.exact_badge_bg === "string" ? item.exact_badge_bg : undefined,
          );
          const isWalk = Boolean(item?.is_walkaround);
          const transSec =
            isWalk && Number.isFinite(Number(item?.transition_sec))
              ? Number(item.transition_sec)
              : null;

          // Update keyframe visions if Gemini detected a walkaround transition
          let updatedKeyframes = targetClip.keyframeVisions;
          if (isWalk && transSec !== null && targetClip.keyframeVisions?.length) {
            const startZone: PhotoZone = zone === "interior" ? "exterior" : "interior";
            const endZone: PhotoZone = zone;
            updatedKeyframes = targetClip.keyframeVisions.map((kf) => {
              const z = kf.tSec < transSec ? startZone : endZone;
              const st: PhotoShotTag =
                z === zone ? validTag : z === "interior" ? "int_cockpit" : "ext_front_34";
              return {
                tSec: kf.tSec,
                zone: z,
                shotTag: st,
                exactBadgeBg: z === zone ? exactBadgeBg : formatShortZoneBadge(z, st),
                confidence: 0.96,
              };
            });
          } else {
            updatedKeyframes = (targetClip.keyframeVisions || []).map((kf) => ({
              ...kf,
              zone,
              shotTag: validTag,
              exactBadgeBg,
              confidence: 0.96,
            }));
          }

          clipVisionPatches[idx] = {
            zone,
            zoneConfidence: 0.97,
            shotTag: validTag,
            shotLabelBg: PHOTO_SHOT_LABELS_BG[validTag],
            exactBadgeBg,
            visionSource: "gemini_vision",
            isMixedWalkaround: isWalk,
            walkaroundTransitionSec: transSec,
            keyframeVisions: updatedKeyframes,
            detectedInteriorFeaturesBg: Array.isArray(item?.interior_features_bg)
              ? item.interior_features_bg.map((s: any) => String(s).trim()).filter(Boolean).slice(0, 6)
              : targetClip.detectedInteriorFeaturesBg || [],
          };
        }
      }

      return {
        matches: merged.slice(0, 6),
        detectedSummaryBg: String(
          parsed.summary_bg ||
            `AI разпозна автомобила и интериора: ${parsed.detected_make || ""} ${parsed.detected_model || ""}`.trim(),
        ),
        usedGeminiVision: true,
        clipVisionPatches,
      };
    }
  } catch {
    // Graceful fallback
  }

  return {
    matches: localMatches,
    detectedSummaryBg: localMatches.length
      ? `Локално съвпадение: ${localMatches[0].title}`
      : "Изберете колата от търсачката с обяви.",
    usedGeminiVision: false,
    clipVisionPatches: {},
  };
}

// Keep backward-compatible alias
export const autoIdentifyCarFromClips = autoIdentifyCarAndInteriorFromClips;
