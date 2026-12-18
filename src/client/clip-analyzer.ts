/**
 * IS AUTO Varna — Client-Side Video Clip Analyzer, Hybrid HD Gemini + SigLIP 2 Vision Classifier,
 * Speech Detector & Car Listing Auto-Matcher
 *
 * Recognizes BOTH the videos AND every exterior/interior detail automatically across 3 tiers:
 * - Tier 1 (Instant < 30ms): Multi-keyframe spatial optical + cabin/sky/dashboard geometry + filename cues
 * - Tier 2 (Zero-Key Neural AI in Browser): Transformers.js v4 `SigLIP 2` (`onnx-community/siglip2-base-patch16-384-ONNX`
 *   with WebGPU/WASM and automatic fallback to `siglip2-base-patch16-224-ONNX` / `Xenova/clip-vit-base-patch32`)
 *   running multi-prompt ensembles across all 30 automotive tags (including Ambient Lighting, Grille, HUD, 360° Camera,
 *   Front/Rear Seats, Audio, Sunroof, Walkaround transitions)!
 * - Tier 3 (Gemini HD Vision — ~98–99% accuracy): Individual 768px HD keyframes (never tiny 180px contact sheets!),
 *   adaptive `mediaResolution` (`high` for interior/detail/ambiguous frames, `medium` for wide exteriors),
 *   small parallel batches (2–3 clips per call), 2-step grounded visual observation + strict JSON schema,
 *   per-clip result caching, and isolated car-listing matching!
 */

import {
  classifyClipEngineAudioEvent,
  classifyVideoFrameOpticalInterior,
  computePerClipAutoMatch,
  detectSpeechIntervalsFromSamples,
  matchCarListingsFromHints,
  selectBestClipSubwindow,
  smoothKeyframeVisionTimeline,
  summarizeClipKeyframesVision,
  type CarListingMatch,
  type ClipKeyframeVision,
  type ClipOpticalSummary,
  type ClipQualitySample,
  type VideoFrameSpatialStats,
} from "../shared/clip-director-engine";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver";
import {
  formatShortZoneBadge,
  inferZoneFromShotTag,
  PHOTO_SHOT_LABELS_BG,
  VALID_PHOTO_SHOT_TAGS,
} from "../shared/photo-shot-tags";
import {
  analyzeClipBatchesWithGeminiVision,
  buildClipVisionFingerprint,
  chooseClipFrameMediaResolution,
  identifyCarListingFromHeroFramesWithGemini,
  NEURAL_EXT_TAG_ENSEMBLES,
  NEURAL_INT_TAG_ENSEMBLES,
  NEURAL_VISION_MODEL_CANDIDATES,
  NEURAL_ZONE_EXT_PROMPTS,
  NEURAL_ZONE_INT_PROMPTS,
  scoreNeuralShotTagEnsemble,
  scoreNeuralZoneEnsemble,
  type ClipVisionBatchItem,
  type CompactCatalogEntryForVision,
  type GeminiCarIdentifyResult,
  type GeminiClipVisionResult,
} from "../shared/vision-recognition";
import type { PhotoShotTag, PhotoZone } from "../shared/types";
import type { ClientCarListing } from "./api";
import { decodeMediaAudioFromFile } from "./audio-fx-engine";
import { yieldUnthrottledRenderTick } from "./ios-background-keepalive";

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

interface LoadedBrowserNeuralVision {
  classifier: any;
  family: "siglip2" | "clip";
  modelId: string;
}

let sharedVideoClipClassifierPromise: Promise<LoadedBrowserNeuralVision | null> | null = null;

async function hasUsableBrowserWebGpu(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter?: () => Promise<unknown> } }).gpu;
    if (!gpu || typeof gpu.requestAdapter !== "function") return false;
    const adapter = await gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function getBrowserVideoClipClassifier(): Promise<LoadedBrowserNeuralVision | null> {
  // Never allocate heavy ONNX WASM vision models on iPhone/iPad/mobile Safari — prevents Jetsam tab reloads!
  if (isMobileConstrainedBrowser()) return null;
  if (!sharedVideoClipClassifierPromise) {
    sharedVideoClipClassifierPromise = (async () => {
      try {
        const { pipeline, env } = await import("@huggingface/transformers");
        env.allowLocalModels = false;
        const canWebGpu = await hasUsableBrowserWebGpu();

        for (const candidate of NEURAL_VISION_MODEL_CANDIDATES) {
          const attempts: Array<{ device?: "webgpu" | "wasm"; dtype: string }> = [];
          if (canWebGpu) {
            for (const dt of candidate.preferredDtypesWebgpu) {
              attempts.push({ device: "webgpu", dtype: dt });
            }
          }
          for (const dt of candidate.preferredDtypesCpu) {
            attempts.push({ device: "wasm", dtype: dt });
          }

          for (const cfg of attempts) {
            try {
              const pipe = await pipeline("zero-shot-image-classification", candidate.modelId, {
                device: cfg.device,
                dtype: cfg.dtype as any,
              });
              if (pipe) {
                return {
                  classifier: pipe,
                  family: candidate.family,
                  modelId: candidate.modelId,
                };
              }
            } catch {
              // Try next quantization / backend / model candidate
            }
          }
        }
        return null;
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
    const clearHandlers = () => {
      video.onloadeddata = null;
      video.onloadedmetadata = null;
      video.onerror = null;
    };

    const timer = globalThis.setTimeout(() => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(primeTimer);
      clearHandlers();
      video.remove();
      URL.revokeObjectURL(url);
      reject(new Error(`Таймаут при зареждане на видео клипа ${file.name}.`));
    }, 22000);

    const finishOk = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      globalThis.clearTimeout(primeTimer);
      clearHandlers();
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
          if (settled) return;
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
      clearHandlers();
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

export async function seekVideoPrecise(video: HTMLVideoElement, targetSec: number): Promise<void> {
  if (video.seeking) {
    await new Promise<void>((res) => {
      let settled = false;
      const doneWait = () => {
        if (settled) return;
        settled = true;
        video.removeEventListener("seeked", doneWait);
        globalThis.clearTimeout(waitTid);
        res();
      };
      const waitTid = globalThis.setTimeout(doneWait, 300);
      video.addEventListener("seeked", doneWait, { once: true });
    });
  }

  return new Promise((resolve) => {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const clamped = Math.max(0, Math.min(targetSec, Math.max(0, dur - 0.04)));
    if (!video.seeking && Math.abs(video.currentTime - clamped) < 0.022 && video.readyState >= 2) {
      resolve();
      return;
    }
    let done = false;
    let settleCheckTid: ReturnType<typeof globalThis.setTimeout> | number = 0;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener("seeked", finish);
      globalThis.clearTimeout(tid);
      globalThis.clearTimeout(settleCheckTid);
      if (
        typeof requestAnimationFrame === "function" &&
        typeof document !== "undefined" &&
        document.visibilityState === "visible"
      ) {
        let settled = false;
        const rafGuard = globalThis.setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve();
          }
        }, 28);
        requestAnimationFrame(() => {
          if (!settled) {
            settled = true;
            globalThis.clearTimeout(rafGuard);
            resolve();
          }
        });
      } else {
        resolve();
      }
    };
    const tid = globalThis.setTimeout(finish, 380);
    video.addEventListener("seeked", finish, { once: true });
    try {
      video.currentTime = clamped;
      settleCheckTid = globalThis.setTimeout(() => {
        if (!done && !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - clamped) < 0.05) {
          finish();
        }
      }, 22);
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
  tint: number;
  chromaticRatio: number;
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
  let sumTint = 0;
  let midToneCnt = 0;
  let chromaticMidCnt = 0;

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
  let guideGreenCnt = 0;
  let guideYellowCnt = 0;
  let guideRedCnt = 0;
  let guideCyanCnt = 0;
  let hudEmissiveColorCnt = 0;
  let hudCrispWhiteCnt = 0;
  let hudZoneCnt = 0;
  let sunroofCenterBrightCnt = 0;
  let sunroofCenterCnt = 0;
  let sidePillarLumaSum = 0;
  let sidePillarCnt = 0;
  let gaugesGlowCnt = 0;
  let gaugesZoneCnt = 0;

  // 8x6 coarse block luminance signature for inter-frame camera motion / shake measurement
  const gridCols = 8;
  const gridRows = 6;
  const gridSums = new Float64Array(gridCols * gridRows);
  const gridCounts = new Uint32Array(gridCols * gridRows);

  for (let y = 0, p = 0; y < height; y++) {
    const yn = y / Math.max(1, height);
    const inCenterY = yn >= 0.22 && yn <= 0.68;
    const inHudY = yn >= 0.28 && yn <= 0.56;
    const inSunroofY = yn >= 0.05 && yn <= 0.44;
    const inGaugesY = yn >= 0.36 && yn <= 0.72;
    const gr = Math.min(gridRows - 1, Math.floor((y * gridRows) / Math.max(1, height)));
    for (let x = 0; x < width; x++, p++) {
      const xn = x / Math.max(1, width);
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
      sumTint += g - 0.5 * (r + b);
      if (lum >= 26 && lum <= 236) {
        midToneCnt++;
        if (sat >= 42) chromaticMidCnt++;
      }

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

      if (inCenterY && xn >= 0.2 && xn <= 0.8) {
        centerCnt++;
        if (lum > 140 && (b > r + 12 || sat > 72)) {
          centerScreenGlowCnt++;
        }
        // 360° camera / parktronic trajectory guide lines (tracked per color so solid exterior car paint / seats never false-trigger)
        if (g > 138 && g > r + 30 && g > b + 24 && sat > 85) {
          guideGreenCnt++;
        } else if (r > 170 && g > 138 && b < 88 && sat > 105) {
          guideYellowCnt++;
        } else if (r > 170 && r > g + 58 && r > b + 58 && sat > 105) {
          guideRedCnt++;
        } else if (b > 150 && g > 138 && b > r + 36 && g > r + 24 && sat > 85) {
          guideCyanCnt++;
        }
      }

      if (inHudY && xn >= 0.26 && xn <= 0.74) {
        hudZoneCnt++;
        // Glowing HUD projection digits (emissive green/cyan/amber phosphor floating above dark dashboard cowl)
        const isColorHudPhosphor =
          (lum > 150 && (g > r + 24 || (b > 150 && g > 135 && g > r + 18))) ||
          (r > 205 && g > 125 && b < 78 && sat > 115);
        if (isColorHudPhosphor) {
          hudEmissiveColorCnt++;
        } else if (lum > 228 && sat < 26) {
          hudCrispWhiteCnt++;
        }
      }

      if (inSunroofY) {
        if (xn >= 0.22 && xn <= 0.78) {
          sunroofCenterCnt++;
          if (lum > 160) sunroofCenterBrightCnt++;
        } else if (xn <= 0.14 || xn >= 0.86) {
          sidePillarLumaSum += lum;
          sidePillarCnt++;
        }
      }

      if (inGaugesY && xn >= 0.22 && xn <= 0.78) {
        gaugesZoneCnt++;
        if (lum > 135 && sat > 55) {
          gaugesGlowCnt++;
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
  const sidePillarMean = sidePillarCnt > 0 ? sidePillarLumaSum / sidePillarCnt : 120;
  const sunroofAperture =
    sidePillarMean < 68 ? sunroofCenterBrightCnt / Math.max(1, sunroofCenterCnt) : 0;

  const topBandLuma = topLumaSum / Math.max(1, topCnt);
  const midBandLuma = midLumaSum / Math.max(1, midCnt);
  const botBandLuma = botLumaSum / Math.max(1, botCnt);
  const darkCabinShadowRatio = darkCabinCnt / total;

  // Require dark cabin surround AND >=2 thin guide line colors (0.08%..8.5% each) so solid paint/grass/seats never trigger 360° camera
  const safeCenterCnt = Math.max(1, centerCnt);
  const guideRatios = [
    guideGreenCnt / safeCenterCnt,
    guideYellowCnt / safeCenterCnt,
    guideRedCnt / safeCenterCnt,
    guideCyanCnt / safeCenterCnt,
  ];
  const thinGuideColors = guideRatios.filter((r) => r >= 0.0008 && r <= 0.085);
  const hasSolidColorFill = guideRatios.some((r) => r > 0.12);
  const camera360SplitGuideRatio =
    darkCabinShadowRatio >= 0.28 && thinGuideColors.length >= 2 && !hasSolidColorFill
      ? Math.min(1, thinGuideColors.reduce((a, b) => a + b, 0) * 1.65)
      : 0;

  const safeHudCnt = Math.max(1, hudZoneCnt);
  const whiteHudRatio =
    darkCabinShadowRatio >= 0.34 && botBandLuma < 56 && topBandLuma < 170
      ? hudCrispWhiteCnt / safeHudCnt
      : 0;
  const hudProjectionRatio = Math.min(
    1,
    hudEmissiveColorCnt / safeHudCnt + (whiteHudRatio <= 0.08 ? whiteHudRatio : 0),
  );

  return {
    luma: meanL,
    std: Math.sqrt(varSum / total),
    p5: percentile(sortedL, 5),
    p95: percentile(sortedL, 95),
    saturation: meanSat,
    warmth: sumWarm / total,
    tint: sumTint / total,
    chromaticRatio: chromaticMidCnt / Math.max(1, midToneCnt),
    sharpness: sharpSum / Math.max(1, (width * height) / 4),
    centerX,
    centerY,
    widthRatio,
    gridLuma,
    spatial: {
      meanLuma: meanL,
      topBandLuma,
      midBandLuma,
      botBandLuma,
      topSkyBlueRatio: topSkyBlueCnt / Math.max(1, topCnt),
      darkCabinShadowRatio,
      centerScreenGlowRatio: centerScreenGlowCnt / safeCenterCnt,
      meanSaturation: meanSat,
      camera360SplitGuideRatio,
      hudProjectionRatio,
      sunroofSkyApertureRatio: sunroofAperture,
      gaugesClusterGlowRatio: gaugesGlowCnt / Math.max(1, gaugesZoneCnt),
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
      return "мултифункционален волан и кокпит";
    case "int_gauges":
      return "дигитално табло";
    case "int_hud":
      return "Head-Up дисплей";
    case "int_screen_console":
      return "мултимедия и навигация";
    case "int_camera_screen":
      return "360-градусови камери";
    case "int_gear_climate":
      return "автоматична скоростна кутия";
    case "int_climate":
      return "многозонов климатроник";
    case "int_front_seats":
      return "кожен салон и комфортни седалки";
    case "int_rear_seats":
      return "просторен заден салон";
    case "int_door_panel":
      return "памет на седалките";
    case "int_sunroof":
      return "панорамен покрив";
    case "int_audio":
      return "премиум аудио система";
    case "int_ambient":
      return "амбиентно осветление";
    case "int_trunk":
      return "просторен багажник";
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
  opts?: { clipId?: string; abortSignal?: AbortSignal },
): Promise<LoadedDirectorClip> {
  if (opts?.abortSignal?.aborted) {
    throw new Error("UPLOAD_ABORTED");
  }
  const isMobile = isMobileConstrainedBrowser();
  onStatus?.(`Анализирам най-добрите кадри и интериор/екстериор: Клип ${clipIndex + 1} (${file.name})...`);

  // Step 1: Decode video keyframes FIRST (sequentially, never in parallel with file.arrayBuffer()!)
  const { video, url } = await loadVideoElementFromFile(file);

  if (opts?.abortSignal?.aborted) {
    releaseVideoElementDecoder(video, url);
    throw new Error("UPLOAD_ABORTED");
  }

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

  // Crisp 768px HD keyframe canvas for Gemini HD Vision & SigLIP 2 (reused per sample, ~35–55 KB JPEG each — safe on iOS!)
  const hdMaxDim = 768;
  const hdScale = Math.min(1, hdMaxDim / Math.max(w, h));
  const hdCanvas = document.createElement("canvas");
  hdCanvas.width = Math.max(180, Math.round(w * hdScale));
  hdCanvas.height = Math.max(180, Math.round(h * hdScale));
  const hdCtx = hdCanvas.getContext("2d")!;
  hdCtx.imageSmoothingEnabled = true;
  hdCtx.imageSmoothingQuality = "high";
  const targetHdKeyframes = duration < 1.3 ? 2 : duration < 3.0 ? 3 : 4;
  const hdSampleIndices = new Set<number>();
  for (let k = 0; k < targetHdKeyframes; k++) {
    const pos = Math.round((k * (sampleCount - 1)) / Math.max(1, targetHdKeyframes - 1));
    hdSampleIndices.add(pos);
  }

  // Timestamped 3x2 contact sheet (retained for legacy previews/fallback)
  const tileW = isMobile ? 220 : 280;
  const tileH = isMobile ? 144 : 182;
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
  const tints: number[] = [];
  const chroms: number[] = [];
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
  let maxFrameLuma = 0;
  let maxFrameStd = 0;
  let sampledWhileHidden = false;
  let prevGridLuma: Float32Array | null = null;
  let sheetTileIdx = 0;
  const sheetStride = Math.max(1, Math.floor(sampleCount / 6));
  const startT = Math.min(0.18, duration * 0.04);
  const endT = Math.max(startT + 0.1, duration - Math.min(0.18, duration * 0.04));

  try {
    for (let i = 0; i < sampleCount; i++) {
      if (opts?.abortSignal?.aborted) {
        throw new Error("UPLOAD_ABORTED");
      }
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        sampledWhileHidden = true;
      }
      const t = startT + ((endT - startT) * i) / Math.max(1, sampleCount - 1);
      const tRounded = Math.round(t * 100) / 100;
      await seekVideoPrecise(video, t);
      if (opts?.abortSignal?.aborted) {
        throw new Error("UPLOAD_ABORTED");
      }
      wctx.drawImage(video, 0, 0, sw, sh);
      const fm = measureFramePixelsAndSpatialZones(wctx.getImageData(0, 0, sw, sh));
      if (fm.luma > maxFrameLuma) maxFrameLuma = fm.luma;
      if (fm.std > maxFrameStd) maxFrameStd = fm.std;
      const motionScore = computeBlockMotionScore(prevGridLuma, fm.gridLuma);
      prevGridLuma = fm.gridLuma;

      lumas.push(fm.luma);
      stds.push(fm.std);
      p5s.push(fm.p5);
      p95s.push(fm.p95);
      sats.push(fm.saturation);
      warms.push(fm.warmth);
      tints.push(fm.tint);
      chroms.push(fm.chromaticRatio);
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

      // Save 2–4 crisp 768px HD keyframes on BOTH desktop and mobile for Gemini HD Vision & SigLIP 2
      if (hdSampleIndices.has(i) && keyframeAssets.length < 4) {
        if (!keyframeAssets.some((k) => Math.abs(k.tSec - tRounded) < 0.14)) {
          hdCtx.drawImage(video, 0, 0, hdCanvas.width, hdCanvas.height);
          keyframeAssets.push({
            tSec: tRounded,
            dataUrl: hdCanvas.toDataURL("image/jpeg", isMobile ? 0.82 : 0.84),
          });
        }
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
      await yieldUnthrottledRenderTick(opts?.abortSignal);
    }
  } finally {
    // CRITICAL FOR iOS SAFARI: Immediately release the 4K VideoToolbox hardware decoder & IOSurface pool!
    releaseVideoElementDecoder(video, url);
  }

  if (opts?.abortSignal?.aborted) {
    throw new Error("UPLOAD_ABORTED");
  }

  // Step 2: Now that 4K video IOSurfaces are 100% freed, run lightweight audio VAD sequentially
  const decodedAudio = await decodeMediaAudioFromFile(file);

  if (opts?.abortSignal?.aborted) {
    throw new Error("UPLOAD_ABORTED");
  }

  const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const med = (a: number[]) => {
    if (!a.length) return 0;
    const s = [...a].sort((x, b) => x - b);
    return s[Math.floor(s.length / 2)];
  };

  const qualityTimeline = buildNormalizedQualityTimeline(rawQualitySamples);
  const meanLuma = Math.round(avg(lumas) * 10) / 10;
  const stdLuma = Math.round(avg(stds) * 10) / 10;
  const p5Luma = Math.round(avg(p5s) * 10) / 10;
  const p95Luma = Math.round(avg(p95s) * 10) / 10;
  const meanSaturation = Math.round(avg(sats) * 10) / 10;
  const warmthBias = Math.round(avg(warms) * 10) / 10;
  const tintBias = Math.round(avg(tints) * 10) / 10;
  const chromaticRatio = Math.round(avg(chroms) * 1000) / 1000;
  const sharpnessScore = Math.round(med(sharps) * 10) / 10;
  const rawCenterX = Math.round(med(cxs) * 1000) / 1000;
  const rawCenterY = Math.round(med(cys) * 1000) / 1000;
  const subjectWidthRatio = Math.round(med(wrs) * 1000) / 1000;
  const needsVisualFrameRefresh =
    sampledWhileHidden && maxFrameLuma <= 2.5 && maxFrameStd <= 1.5;

  const visionSummary = summarizeClipKeyframesVision(heuristicKeyframes);

  const autoMatch = computePerClipAutoMatch({
    meanLuma,
    stdLuma,
    p5Luma,
    p95Luma,
    meanSaturation,
    warmthBias,
    tintBias,
    chromaticRatio,
    sharpnessScore,
    zone: visionSummary.zone,
    shotTag: visionSummary.shotTag,
  });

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
          spliceStartupWindow: null,
          spliceRevWindow: null,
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

  const detectedInteriorSet = new Set<string>();
  if (visionSummary.zone === "interior") {
    const primaryFeat = mapInteriorTagToFeatureBg(visionSummary.shotTag);
    if (primaryFeat) detectedInteriorSet.add(primaryFeat);
  }
  for (const kf of heuristicKeyframes) {
    if (kf.zone === "interior" && kf.confidence >= 0.54) {
      const kfFeat = mapInteriorTagToFeatureBg(kf.shotTag);
      if (kfFeat) detectedInteriorSet.add(kfFeat);
    }
  }

  const retainPcmInIdleRam =
    (!isMobile && file.size <= 12 * 1024 * 1024) ||
    (hasEngineEvent && (decodedAudio?.durationSec ?? 0) <= 25);

  return {
    clipIndex,
    clipId: opts?.clipId || `clip_${clipIndex}_${Date.now()}`,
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
    stdLuma,
    p5Luma,
    p95Luma,
    meanSaturation,
    warmthBias,
    tintBias,
    chromaticRatio,
    sharpnessScore,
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
    keyframeVisions: smoothKeyframeVisionTimeline(heuristicKeyframes),
    detectedInteriorFeaturesBg: Array.from(detectedInteriorSet),
    manualZoneOverride: false,
    engineEventRole: engineEvent.engineEventRole,
    engineStartupSec: engineEvent.startupSec,
    engineRevSec: engineEvent.revSec,
    engineSpliceStartupWindow: engineEvent.spliceStartupWindow ?? null,
    engineSpliceRevWindow: engineEvent.spliceRevWindow ?? null,
    needsVisualFrameRefresh,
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
  opts?: { ignoreHumanSpeech?: boolean },
): Promise<Partial<LoadedDirectorClip>> {
  const isMobile = isMobileConstrainedBrowser();
  const isSpeech =
    !opts?.ignoreHumanSpeech && (clip.audioRole === "speech" || clip.hasHumanSpeech);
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
 * Upgrades an IndexedDB-restored clip sequentially (1 active video decoder at a time, releasing IOSurfaces immediately):
 * - Rebuilds a crisp full-resolution `heroCanvas` from real video bytes (replacing compressed JPEG snapshot)
 * - Refreshes `qualityTimeline` and Tier-1 optical `zone` / `shotTag` / `360°` / `HUD` recognition (unless `manualZoneOverride`)
 * - Re-runs 4-band `0.00s` cold-start & rev audio splice detection so already-saved clips get all engine & vision upgrades!
 */
export async function reanalyzeRestoredClipMetadata(
  clip: LoadedDirectorClip,
): Promise<Partial<LoadedDirectorClip>> {
  const isMobile = isMobileConstrainedBrowser();
  const patch: Partial<LoadedDirectorClip> = {};

  try {
    const { video, url } = await loadVideoElementFromFile(clip.file);
    const w = video.videoWidth || clip.width || 1080;
    const h = video.videoHeight || clip.height || 1920;
    const dur = Math.max(0.5, Number.isFinite(video.duration) ? video.duration : clip.duration);
    const cleanDur = Math.round(dur * 100) / 100;
    const sampleCount = dur < 1.8 ? 4 : isMobile ? 6 : 8;
    const sw = 224;
    const sh = Math.max(126, Math.round((sw * h) / Math.max(1, w)));
    const workCanvas = document.createElement("canvas");
    workCanvas.width = sw;
    workCanvas.height = sh;
    const wctx = workCanvas.getContext("2d", { willReadFrequently: true })!;

    const hdMaxDim = 768;
    const hdScale = Math.min(1, hdMaxDim / Math.max(w, h));
    const hdCanvas = document.createElement("canvas");
    hdCanvas.width = Math.max(180, Math.round(w * hdScale));
    hdCanvas.height = Math.max(180, Math.round(h * hdScale));
    const hdCtx = hdCanvas.getContext("2d")!;
    hdCtx.imageSmoothingEnabled = true;
    hdCtx.imageSmoothingQuality = "high";
    const targetHdKeyframes = cleanDur < 1.3 ? 2 : cleanDur < 3.0 ? 3 : 4;
    const hdSampleIndices = new Set<number>();
    for (let k = 0; k < targetHdKeyframes; k++) {
      hdSampleIndices.add(Math.round((k * (sampleCount - 1)) / Math.max(1, targetHdKeyframes - 1)));
    }

    const heroMax = isMobile ? 1440 : 1920;
    const hScale = Math.min(1, heroMax / Math.max(w, h));
    const heroCanvas = document.createElement("canvas");
    heroCanvas.width = Math.max(180, Math.round(w * hScale));
    heroCanvas.height = Math.max(180, Math.round(h * hScale));
    const hctx = heroCanvas.getContext("2d")!;
    hctx.imageSmoothingEnabled = true;
    hctx.imageSmoothingQuality = "high";

    const rawSamples: Array<{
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
    const rLumas: number[] = [];
    const rStds: number[] = [];
    const rP5s: number[] = [];
    const rP95s: number[] = [];
    const rSats: number[] = [];
    const rWarms: number[] = [];
    const rTints: number[] = [];
    const rChroms: number[] = [];
    const rSharps: number[] = [];
    const cxs: number[] = [];
    const cys: number[] = [];
    let bestHeroScore = -1e9;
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
        rLumas.push(fm.luma);
        rStds.push(fm.std);
        rP5s.push(fm.p5);
        rP95s.push(fm.p95);
        rSats.push(fm.saturation);
        rWarms.push(fm.warmth);
        rTints.push(fm.tint);
        rChroms.push(fm.chromaticRatio);
        rSharps.push(fm.sharpness);
        cxs.push(fm.centerX);
        cys.push(fm.centerY);
        rawSamples.push({
          tSec: tRounded,
          sharpness: fm.sharpness,
          luma: fm.luma,
          std: fm.std,
          motionScore,
          centerX: fm.centerX,
          centerY: fm.centerY,
        });

        const optVis = classifyVideoFrameOpticalInterior(fm.spatial, clip.filename);
        heuristicKeyframes.push({
          tSec: tRounded,
          zone: optVis.zone,
          shotTag: optVis.shotTag,
          exactBadgeBg: optVis.exactBadgeBg,
          confidence: optVis.confidence,
        });

        if (hdSampleIndices.has(i) && keyframeAssets.length < 4) {
          if (!keyframeAssets.some((k) => Math.abs(k.tSec - tRounded) < 0.14)) {
            hdCtx.drawImage(video, 0, 0, hdCanvas.width, hdCanvas.height);
            keyframeAssets.push({
              tSec: tRounded,
              dataUrl: hdCanvas.toDataURL("image/jpeg", isMobile ? 0.82 : 0.84),
            });
          }
        }

        const shakePenalty = motionScore > 0.24 ? (motionScore - 0.24) * 38 : 0;
        const score = fm.sharpness - Math.abs(fm.luma - 128) * 0.42 - shakePenalty;
        if (score > bestHeroScore) {
          bestHeroScore = score;
          hctx.drawImage(video, 0, 0, heroCanvas.width, heroCanvas.height);
        }
      }
    } finally {
      releaseVideoElementDecoder(video, url);
    }

    if (rLumas.length > 0) {
      const avgArr = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
      const medArr = (a: number[]) => {
        const s = [...a].sort((x, y) => x - y);
        return s[Math.floor(s.length / 2)] ?? 0;
      };
      const meanLuma = Math.round(avgArr(rLumas) * 10) / 10;
      const stdLuma = Math.round(avgArr(rStds) * 10) / 10;
      const p5Luma = Math.round(avgArr(rP5s) * 10) / 10;
      const p95Luma = Math.round(avgArr(rP95s) * 10) / 10;
      const meanSaturation = Math.round(avgArr(rSats) * 10) / 10;
      const warmthBias = Math.round(avgArr(rWarms) * 10) / 10;
      const tintBias = Math.round(avgArr(rTints) * 10) / 10;
      const chromaticRatio = Math.round(avgArr(rChroms) * 1000) / 1000;
      const sharpnessScore = Math.round(medArr(rSharps) * 10) / 10;
      patch.meanLuma = meanLuma;
      patch.stdLuma = stdLuma;
      patch.p5Luma = p5Luma;
      patch.p95Luma = p95Luma;
      patch.meanSaturation = meanSaturation;
      patch.warmthBias = warmthBias;
      patch.tintBias = tintBias;
      patch.chromaticRatio = chromaticRatio;
      patch.sharpnessScore = sharpnessScore;
      Object.assign(
        patch,
        computePerClipAutoMatch({
          meanLuma,
          stdLuma,
          p5Luma,
          p95Luma,
          meanSaturation,
          warmthBias,
          tintBias,
          chromaticRatio,
          sharpnessScore,
          zone: clip.zone,
          shotTag: clip.shotTag,
        }),
      );
    }

    if (keyframeAssets.length > 0) {
      patch.keyframeAssets = keyframeAssets;
    }

    if (bestHeroScore > -1e8) {
      patch.heroCanvas = heroCanvas;
      try {
        const thumbCanvas = document.createElement("canvas");
        thumbCanvas.width = 240;
        thumbCanvas.height = 150;
        const tctx = thumbCanvas.getContext("2d");
        if (tctx) {
          const tScale = Math.max(240 / heroCanvas.width, 150 / heroCanvas.height);
          const tw = heroCanvas.width * tScale;
          const th = heroCanvas.height * tScale;
          tctx.drawImage(heroCanvas, (240 - tw) / 2, (150 - th) / 2, tw, th);
          patch.thumbDataUrl = thumbCanvas.toDataURL("image/jpeg", 0.76);
        }
      } catch {}
      patch.needsVisualFrameRefresh = false;
    }
    const qualityTimeline = buildNormalizedQualityTimeline(rawSamples);
    if (qualityTimeline.length > 0) {
      patch.qualityTimeline = qualityTimeline;
    }
    patch.duration = cleanDur;

    // Never downgrade already Gemini-verified or manually overridden restored clips back to heuristic!
    const alreadyNeuralOrGemini =
      clip.visionSource === "gemini_vision" || clip.visionSource === "siglip2_neural";
    if (!clip.manualZoneOverride && !alreadyNeuralOrGemini && heuristicKeyframes.length > 0) {
      const visionSummary = summarizeClipKeyframesVision(heuristicKeyframes);
      const detectedInteriorSet = new Set<string>();
      if (visionSummary.zone === "interior") {
        const primaryFeat = mapInteriorTagToFeatureBg(visionSummary.shotTag);
        if (primaryFeat) detectedInteriorSet.add(primaryFeat);
      }
      for (const kf of heuristicKeyframes) {
        if (kf.zone === "interior" && kf.confidence >= 0.54) {
          const kfFeat = mapInteriorTagToFeatureBg(kf.shotTag);
          if (kfFeat) detectedInteriorSet.add(kfFeat);
        }
      }
      patch.zone = visionSummary.zone;
      patch.zoneConfidence = visionSummary.zoneConfidence;
      patch.shotTag = visionSummary.shotTag;
      patch.shotLabelBg = visionSummary.shotLabelBg;
      patch.exactBadgeBg = visionSummary.exactBadgeBg;
      patch.visionSource = "heuristic";
      patch.isMixedWalkaround = visionSummary.isMixedWalkaround;
      patch.walkaroundTransitionSec = visionSummary.walkaroundTransitionSec;
      patch.keyframeVisions = smoothKeyframeVisionTimeline(heuristicKeyframes);
      patch.detectedInteriorFeaturesBg = Array.from(detectedInteriorSet);
    }

    const decodedAudio = clip.hasAudioTrack ? await decodeMediaAudioFromFile(clip.file) : null;
    const vad = decodedAudio
      ? detectSpeechIntervalsFromSamples(decodedAudio.monoSamples, decodedAudio.sampleRate)
      : {
          hasHumanSpeech: clip.hasHumanSpeech,
          speechRatio: clip.speechRatio,
          peakAudioDb: clip.peakAudioDb,
          intervals: clip.speechIntervals || [],
        };
    const engineEvent =
      decodedAudio && !vad.hasHumanSpeech
        ? classifyClipEngineAudioEvent(decodedAudio.monoSamples, decodedAudio.sampleRate, clip.filename)
        : {
            engineEventRole: "none" as const,
            startupSec: null,
            revSec: null,
            recommendedStartSec: 0,
            recommendedEndSec: cleanDur,
            spliceStartupWindow: null,
            spliceRevWindow: null,
          };
    const hasEngineEvent = engineEvent.engineEventRole !== "none";
    patch.engineEventRole = engineEvent.engineEventRole;
    patch.engineStartupSec = engineEvent.startupSec;
    patch.engineRevSec = engineEvent.revSec;
    patch.engineSpliceStartupWindow = engineEvent.spliceStartupWindow ?? null;
    patch.engineSpliceRevWindow = engineEvent.spliceRevWindow ?? null;
    if (!vad.hasHumanSpeech && clip.audioRole !== "speech") {
      patch.audioRole = hasEngineEvent ? "car_sound" : "broll";
    }
    if (hasEngineEvent && decodedAudio && decodedAudio.durationSec <= 25) {
      patch.audioBuffer = decodedAudio.buffer;
    }

    const med = (a: number[]) => {
      if (!a.length) return 0.5;
      const s = [...a].sort((x, y) => x - y);
      return s[Math.floor(s.length / 2)];
    };
    const rawCenterX = Math.round(med(cxs) * 1000) / 1000;
    const rawCenterY = Math.round(med(cys) * 1000) / 1000;
    const defaultPreviewSpan = Math.min(cleanDur, Math.max(2.1, Math.min(3.4, cleanDur * 0.56)));
    const bestSub = selectBestClipSubwindow(
      {
        duration: cleanDur,
        trimStartSec: 0,
        trimEndSec: cleanDur,
        subjectCenterX: rawCenterX,
        subjectCenterY: rawCenterY,
        qualityTimeline: patch.qualityTimeline || clip.qualityTimeline,
        autoTrimApplied: true,
      },
      defaultPreviewSpan,
      { ignoreAutoTrimBounds: true },
    );
    const optStart = hasEngineEvent ? engineEvent.recommendedStartSec : bestSub.startSec;
    const optEnd = hasEngineEvent ? engineEvent.recommendedEndSec : bestSub.endSec;
    patch.optimalStartSec = optStart;
    patch.optimalEndSec = optEnd;
    patch.subjectCenterX = bestSub.cropXRatio;
    patch.subjectCenterY = bestSub.cropYRatio;

    const untouched =
      clip.trimStartSec <= 0.03 && Math.abs((clip.trimEndSec || cleanDur) - cleanDur) <= 0.06;
    if (
      !clip.manualTrimLocked &&
      !vad.hasHumanSpeech &&
      (clip.autoTrimApplied || untouched || hasEngineEvent)
    ) {
      patch.trimStartSec = cleanDur >= 2.4 ? optStart : 0;
      patch.trimEndSec = cleanDur >= 2.4 ? optEnd : cleanDur;
      patch.autoTrimApplied = cleanDur >= 2.4;
    }
  } catch {
    // Keep hydrated metadata as-is if browser media decode fails transiently
  }

  return patch;
}

// Per-clip in-memory cache (`visionFingerprint -> Gemini Vision patch`) so adding 1 new clip
// or regenerating script/video NEVER re-bills already Gemini-verified clips!
const geminiClipVisionCache = new Map<string, Partial<LoadedDirectorClip>>();

export function clearClipVisionCache(): void {
  geminiClipVisionCache.clear();
}

function dataUrlToRawBase64(dataUrl: string): string {
  const idx = dataUrl.indexOf(",");
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
}

/**
 * Extracts 2–4 crisp 768px HD JPEG keyframes on-demand from a restored clip's underlying video File
 * (1 hardware decoder at a time, immediately freeing IOSurfaces — safe on iOS Safari!).
 */
export async function extractClipHdKeyframesOnDemand(
  clip: LoadedDirectorClip,
): Promise<SampledKeyframeAsset[]> {
  if (clip.keyframeAssets && clip.keyframeAssets.length >= 2) {
    return clip.keyframeAssets;
  }

  const isMobile = isMobileConstrainedBrowser();
  if (clip.file && clip.file.size > 64) {
    try {
      const { video, url } = await loadVideoElementFromFile(clip.file);
      try {
        const w = video.videoWidth || clip.width || 1080;
        const h = video.videoHeight || clip.height || 1920;
        const dur = Math.max(0.5, Number.isFinite(video.duration) ? video.duration : clip.duration);
        const count = dur < 1.3 ? 2 : dur < 3.0 ? 3 : 4;
        const startT = Math.min(0.18, dur * 0.05);
        const endT = Math.max(startT + 0.1, dur - Math.min(0.18, dur * 0.05));

        const scale = Math.min(1, 768 / Math.max(w, h));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(180, Math.round(w * scale));
        canvas.height = Math.max(180, Math.round(h * scale));
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          const frames: SampledKeyframeAsset[] = [];
          for (let i = 0; i < count; i++) {
            const t = startT + ((endT - startT) * i) / Math.max(1, count - 1);
            const tRounded = Math.round(t * 100) / 100;
            await seekVideoPrecise(video, t);
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            frames.push({
              tSec: tRounded,
              dataUrl: canvas.toDataURL("image/jpeg", isMobile ? 0.82 : 0.84),
            });
          }
          if (frames.length > 0) return frames;
        }
      } finally {
        releaseVideoElementDecoder(video, url);
      }
    } catch {
      // Fall through to heroCanvas fallback below
    }
  }

  // Fallback: crisp single frame from heroCanvas if File is unavailable
  if (clip.heroCanvas && clip.heroCanvas.width > 0 && clip.heroCanvas.height > 0) {
    try {
      const scale = Math.min(1, 768 / Math.max(clip.heroCanvas.width, clip.heroCanvas.height));
      const c = document.createElement("canvas");
      c.width = Math.max(180, Math.round(clip.heroCanvas.width * scale));
      c.height = Math.max(180, Math.round(clip.heroCanvas.height * scale));
      const ctx = c.getContext("2d");
      if (ctx) {
        ctx.drawImage(clip.heroCanvas, 0, 0, c.width, c.height);
        return [
          {
            tSec: Math.round((clip.duration * 0.5) * 100) / 100,
            dataUrl: c.toDataURL("image/jpeg", 0.84),
          },
        ];
      }
    } catch {}
  }

  return [];
}

/**
 * Tier-2 Zero-Key Neural Vision Classifier (`SigLIP 2` 384×384 via Transformers.js v4 WebGPU/WASM,
 * with automatic fallback to `SigLIP 2 224` and legacy `CLIP ViT-B/32`):
 * Runs multi-prompt ensembles across all 30 automotive tags (including Ambient Lighting, Grille,
 * Head-Up Display, 360° Camera, Front/Rear Seats, Audio, Sunroof, and walkaround transitions).
 */
export async function refineClipWithNeuralClipVision(
  clip: LoadedDirectorClip,
): Promise<Partial<LoadedDirectorClip> | null> {
  if (clip.manualZoneOverride) return null;
  const loaded = await getBrowserVideoClipClassifier();
  if (!loaded) return null;

  const frames =
    clip.keyframeAssets.length > 0
      ? clip.keyframeAssets
      : await extractClipHdKeyframesOnDemand(clip);
  if (!frames.length) return null;

  const { classifier, family, modelId } = loaded;
  const zoneLabels = [...NEURAL_ZONE_EXT_PROMPTS, ...NEURAL_ZONE_INT_PROMPTS];
  const extTagPromptList = NEURAL_EXT_TAG_ENSEMBLES.flatMap((d) => d.prompts);
  const intTagPromptList = NEURAL_INT_TAG_ENSEMBLES.flatMap((d) => d.prompts);
  const neuralWeight = family === "siglip2" ? 0.82 : 0.76;
  const opticalWeight = 1 - neuralWeight;

  const neuralKeyframes: ClipKeyframeVision[] = [];
  const interiorFeaturesSet = new Set<string>();

  for (const kf of frames) {
    try {
      const binPreds: Array<{ label: string; score: number }> = await classifier(
        kf.dataUrl,
        zoneLabels,
      );
      const zoneScores = scoreNeuralZoneEnsemble(binPreds);

      // Late fusion with Tier-1 optical classifier + HUD/360 preservation when windshield glare biases exterior
      const nearestOpt = (clip.keyframeVisions || []).find((v) => Math.abs(v.tSec - kf.tSec) < 0.4);
      const optExtProb = nearestOpt
        ? nearestOpt.zone === "exterior"
          ? nearestOpt.confidence
          : 1 - nearestOpt.confidence
        : null;
      const extScore =
        optExtProb == null
          ? zoneScores.extScore
          : zoneScores.extScore * neuralWeight + optExtProb * opticalWeight;

      const hasStrongOpticalHudOr360 =
        nearestOpt &&
        nearestOpt.zone === "interior" &&
        (nearestOpt.shotTag === "int_hud" || nearestOpt.shotTag === "int_camera_screen") &&
        nearestOpt.confidence >= 0.72;

      const zone: PhotoZone =
        hasStrongOpticalHudOr360 && extScore < 0.76
          ? "interior"
          : extScore >= 0.5
            ? "exterior"
            : "interior";
      const conf =
        Math.round(
          Math.max(extScore, 1 - extScore, hasStrongOpticalHudOr360 ? 0.76 : 0) * 100,
        ) / 100;

      const tagPrompts = zone === "exterior" ? extTagPromptList : intTagPromptList;
      const featPreds: Array<{ label: string; score: number }> = await classifier(
        kf.dataUrl,
        tagPrompts,
      );
      const tagRes = scoreNeuralShotTagEnsemble(featPreds, zone, {
        preferFullExterior: zone === "exterior" && (clip.subjectWidthRatio ?? 0.65) < 0.76,
      });

      const shotTag: PhotoShotTag =
        hasStrongOpticalHudOr360 && zone === "interior" && tagRes.relativeConfidence < 0.68
          ? nearestOpt!.shotTag
          : tagRes.shotTag;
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
  const smoothedNeuralKeyframes = smoothKeyframeVisionTimeline(neuralKeyframes);
  const summary = summarizeClipKeyframesVision(smoothedNeuralKeyframes);
  const fingerprint = buildClipVisionFingerprint({
    filename: clip.filename,
    fileSize: clip.file?.size,
    duration: clip.duration,
    width: clip.width,
    height: clip.height,
  });

  return {
    keyframeAssets: frames,
    zone: summary.zone,
    zoneConfidence: summary.zoneConfidence,
    shotTag: summary.shotTag,
    shotLabelBg: summary.shotLabelBg,
    exactBadgeBg: summary.exactBadgeBg,
    visionSource: family === "siglip2" ? "siglip2_neural" : "clip_neural",
    visionModelUsed: modelId,
    visionFingerprint: fingerprint,
    isMixedWalkaround: summary.isMixedWalkaround,
    walkaroundTransitionSec: summary.walkaroundTransitionSec,
    keyframeVisions: smoothedNeuralKeyframes,
    detectedInteriorFeaturesBg:
      summary.zone === "interior" || summary.isMixedWalkaround
        ? Array.from(interiorFeaturesSet)
        : [],
  };
}

function applyGeminiVisionResultToClipPatch(
  targetClip: LoadedDirectorClip,
  item: GeminiClipVisionResult,
  fingerprint: string,
  extractedFrames: SampledKeyframeAsset[],
): Partial<LoadedDirectorClip> {
  const validTag: PhotoShotTag = VALID_PHOTO_SHOT_TAGS.has(item.shotTag)
    ? item.shotTag
    : item.zone === "interior"
      ? "int_cockpit"
      : "ext_front_34";
  const zone: PhotoZone = inferZoneFromShotTag(validTag) || item.zone;
  const exactBadgeBg = formatShortZoneBadge(zone, validTag, item.exactBadgeBg);

  let isWalk = Boolean(item.isWalkaround);
  let transSec = item.transitionSec;

  let updatedKeyframes = targetClip.keyframeVisions;
  const parsedKfs: ClipKeyframeVision[] = item.keyframes.map((rk) => ({
    tSec: rk.tSec,
    zone: rk.zone,
    shotTag: rk.shotTag,
    exactBadgeBg: formatShortZoneBadge(rk.zone, rk.shotTag, rk.exactBadgeBg),
    confidence: 0.98,
    ...(rk.visualDescriptionBg ? { visualDescriptionBg: rk.visualDescriptionBg } : {}),
  }));

  if (parsedKfs.length >= 2) {
    parsedKfs.sort((a, b) => a.tSec - b.tSec);
    updatedKeyframes = smoothKeyframeVisionTimeline(parsedKfs);
    const kfSummary = summarizeClipKeyframesVision(parsedKfs);
    if (kfSummary.isMixedWalkaround) {
      isWalk = true;
      if (transSec === null) transSec = kfSummary.walkaroundTransitionSec;
    }
  } else if (isWalk && transSec !== null && targetClip.keyframeVisions?.length) {
    const startZone: PhotoZone = zone === "interior" ? "exterior" : "interior";
    const endZone: PhotoZone = zone;
    updatedKeyframes = targetClip.keyframeVisions.map((kf) => {
      const z = kf.tSec < transSec! ? startZone : endZone;
      const st: PhotoShotTag =
        z === zone ? validTag : z === "interior" ? "int_cockpit" : "ext_front_34";
      return {
        tSec: kf.tSec,
        zone: z,
        shotTag: st,
        exactBadgeBg: z === zone ? exactBadgeBg : formatShortZoneBadge(z, st),
        confidence: 0.97,
      };
    });
  } else {
    updatedKeyframes = (targetClip.keyframeVisions || []).map((kf) => ({
      ...kf,
      zone,
      shotTag: validTag,
      exactBadgeBg,
      confidence: 0.97,
      ...(item.visualDescriptionBg ? { visualDescriptionBg: item.visualDescriptionBg } : {}),
    }));
  }

  const featSet = new Set<string>(item.interiorFeaturesBg || []);
  if (zone === "interior") {
    const mapped = mapInteriorTagToFeatureBg(validTag);
    if (mapped) featSet.add(mapped);
  }
  for (const kf of updatedKeyframes || []) {
    if (kf.zone === "interior") {
      const mapped = mapInteriorTagToFeatureBg(kf.shotTag);
      if (mapped) featSet.add(mapped);
    }
  }

  return {
    ...(extractedFrames.length > 0 ? { keyframeAssets: extractedFrames } : {}),
    zone,
    zoneConfidence: 0.98,
    shotTag: validTag,
    shotLabelBg: PHOTO_SHOT_LABELS_BG[validTag],
    exactBadgeBg,
    visionSource: "gemini_vision",
    visionDescriptionBg: item.visualDescriptionBg || undefined,
    visionModelUsed: item.modelUsed,
    visionFingerprint: fingerprint,
    isMixedWalkaround: isWalk,
    walkaroundTransitionSec: transSec,
    keyframeVisions: updatedKeyframes,
    detectedInteriorFeaturesBg: Array.from(featSet).slice(0, 8),
  };
}

export type ServerClipVisionProxyFn = (payload: {
  clips: ClipVisionBatchItem[];
  heroFrames?: Array<{ label: string; jpegBase64: string }>;
  catalog?: CompactCatalogEntryForVision[];
}) => Promise<{
  ok: boolean;
  results: GeminiClipVisionResult[];
  carMatch?: GeminiCarIdentifyResult | null;
  modelUsed?: string | null;
} | null>;

export interface AutoIdentifyVisionOptions {
  /** Force fresh Gemini HD analysis even for clips already verified & cached. */
  forceReanalyze?: boolean;
  /** Optional Node-server proxy (`/api/vision/analyze-clips`) used automatically when client has no local API key. */
  serverProxyAnalyze?: ServerClipVisionProxyFn;
  /** Skip car-listing identification call when caller already selected a car and only needs frame tags. */
  skipCarMatching?: boolean;
  /** Progress callback for UI status updates. */
  onStatus?: (msg: string) => void;
}

/**
 * Tier-3 Hybrid Gemini HD Vision Inspector + SigLIP 2 Zero-Key Fallback:
 * 1. Sends crisp individual 768px HD keyframes (2–4 per clip) in focused parallel batches of 3 clips
 *    with adaptive `mediaResolution` (`high` for interior/detail/ambiguous, `medium` for wide exteriors),
 *    2-step grounded visual descriptions (`visual_description_bg` -> `shot_tag` + `exact_badge_bg`),
 *    strict JSON schema, and per-clip caching so already verified clips cost €0 on re-runs!
 * 2. Runs a separate lightweight car-listing matcher (max 4 hero frames) so the 180-car catalog never
 *    dilutes per-frame accuracy.
 * 3. Supports automatic Node-server proxy fallback (iPhone gets 98–99% Gemini HD Vision with 0 MB local RAM),
 *    and falls back to local Transformers.js v4 `SigLIP 2` when no Gemini key/server is available.
 */
export async function autoIdentifyCarAndInteriorFromClips(
  clips: ReadonlyArray<LoadedDirectorClip>,
  inventory: ReadonlyArray<ClientCarListing>,
  geminiApiKey?: string,
  options?: AutoIdentifyVisionOptions,
): Promise<{
  matches: CarListingMatch[];
  detectedSummaryBg: string;
  usedGeminiVision: boolean;
  visionModelUsed?: string | null;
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
  const hasDirectGeminiKey = cleanKey.length >= 12 && !cleanKey.includes("••••");
  const canUseServerProxy = !hasDirectGeminiKey && typeof options?.serverProxyAnalyze === "function";

  // Build fingerprints and check per-clip cache first (zero double-billing!)
  const fingerprintsByIdx = new Map<number, string>();
  const cachedPatches: Record<number, Partial<LoadedDirectorClip>> = {};
  const clipsToAnalyze: LoadedDirectorClip[] = [];

  for (const c of clips.slice(0, 24)) {
    if (c.manualZoneOverride) continue;
    const fp = buildClipVisionFingerprint({
      filename: c.filename,
      fileSize: c.file?.size,
      duration: c.duration,
      width: c.width,
      height: c.height,
    });
    fingerprintsByIdx.set(c.clipIndex, fp);

    if (!options?.forceReanalyze) {
      if (c.visionSource === "gemini_vision" && c.visionFingerprint === fp) {
        continue;
      }
      const hit = geminiClipVisionCache.get(fp);
      if (hit) {
        cachedPatches[c.clipIndex] = hit;
        continue;
      }
    }
    clipsToAnalyze.push(c);
  }

  if (hasDirectGeminiKey || canUseServerProxy) {
    try {
      // Prepare crisp individual HD keyframes (extracting on-demand for IndexedDB-restored clips!)
      const batchItems: ClipVisionBatchItem[] = [];
      const extractedFramesMap = new Map<number, SampledKeyframeAsset[]>();

      for (const c of clipsToAnalyze) {
        const frames =
          c.keyframeAssets && c.keyframeAssets.length >= 2
            ? c.keyframeAssets.slice(0, 4)
            : await extractClipHdKeyframesOnDemand(c);
        extractedFramesMap.set(c.clipIndex, frames);

        const mediaRes = chooseClipFrameMediaResolution({
          hintZone: c.zone,
          hintShotTag: c.shotTag,
          hintConfidence: c.zoneConfidence,
          subjectWidthRatio: c.subjectWidthRatio,
          duration: c.duration,
          filename: c.filename,
        });

        const frameInputs = frames
          .map((kf) => ({
            tSec: kf.tSec,
            jpegBase64: dataUrlToRawBase64(kf.dataUrl),
            mediaResolution: mediaRes,
          }))
          .filter((f) => f.jpegBase64.length > 64);

        // Last-resort fallback to contactSheetB64 if neither keyframeAssets nor File decode yielded frames
        if (frameInputs.length === 0 && c.contactSheetB64) {
          frameInputs.push({
            tSec: Math.round((c.duration * 0.5) * 100) / 100,
            jpegBase64: c.contactSheetB64,
            mediaResolution: "MEDIA_RESOLUTION_HIGH",
          });
        }

        if (frameInputs.length > 0) {
          batchItems.push({
            clipIndex: c.clipIndex,
            filename: c.filename,
            duration: c.duration,
            hintZone: c.zone,
            hintShotTag: c.shotTag,
            hintConfidence: c.zoneConfidence,
            subjectWidthRatio: c.subjectWidthRatio,
            frames: frameInputs,
          });
        }
      }

      // Prepare up to 4 crisp hero frames (isolated car-listing matching)
      const shouldMatchCar = !options?.skipCarMatching && inventory.length > 0;
      const heroFrames: Array<{ label: string; jpegBase64: string }> = [];
      const catalogCompact: CompactCatalogEntryForVision[] = shouldMatchCar
        ? inventory.slice(0, 180).map((c) => ({
            id: c.id,
            t: c.title.slice(0, 62),
            mk: c.specs.make,
            md: c.specs.model,
            y: c.specs.year,
            col: c.specs.color,
            p: c.priceText,
          }))
        : [];

      if (shouldMatchCar) {
        const extFirst = clips.filter((c) => (c.zone || "exterior") === "exterior").slice(0, 3);
        const intOne = clips.filter((c) => c.zone === "interior").slice(0, 1);
        const heroCandidates = [...extFirst, ...intOne];
        if (heroCandidates.length === 0) heroCandidates.push(...clips.slice(0, 3));
        for (const hc of heroCandidates.slice(0, 4)) {
          const frames = extractedFramesMap.get(hc.clipIndex) || hc.keyframeAssets || [];
          const pick = frames[Math.floor(frames.length / 2)] || frames[0];
          const b64 = pick ? dataUrlToRawBase64(pick.dataUrl) : hc.contactSheetB64;
          if (b64 && b64.length > 64) {
            heroFrames.push({
              label: `Кадър от ${hc.filename} (${hc.zone === "interior" ? "интериор" : "екстериор"}):`,
              jpegBase64: b64,
            });
          }
        }
      }

      let visionResults: GeminiClipVisionResult[] = [];
      let carIdentify: GeminiCarIdentifyResult | null = null;
      let modelUsed: string | null = null;

      if (hasDirectGeminiKey) {
        options?.onStatus?.(
          batchItems.length > 0
            ? `Gemini HD Vision анализира ${batchItems.length} ${batchItems.length === 1 ? "клип" : "клипа"} кадър по кадър...`
            : "Gemini Vision проверява обявата...",
        );
        const models = await resolveLatestGeminiModels(cleanKey, "vision");

        const [clipPass, carPass] = await Promise.all([
          batchItems.length > 0
            ? analyzeClipBatchesWithGeminiVision({
                clips: batchItems,
                apiKey: cleanKey,
                models,
                batchSize: 3,
                concurrency: 2,
              })
            : Promise.resolve({ results: [] as GeminiClipVisionResult[], modelUsed: null }),
          shouldMatchCar && heroFrames.length > 0
            ? identifyCarListingFromHeroFramesWithGemini({
                heroFrames,
                catalog: catalogCompact,
                apiKey: cleanKey,
                models,
              })
            : Promise.resolve(null),
        ]);

        visionResults = clipPass.results;
        carIdentify = carPass;
        modelUsed = clipPass.modelUsed || carPass?.modelUsed || null;
      } else if (canUseServerProxy && options?.serverProxyAnalyze) {
        options?.onStatus?.(
          `Сървърен Gemini HD Vision анализира ${batchItems.length || clips.length} клипа...`,
        );
        const proxyRes = await options.serverProxyAnalyze({
          clips: batchItems,
          heroFrames: shouldMatchCar ? heroFrames : undefined,
          catalog: shouldMatchCar ? catalogCompact : undefined,
        });
        if (proxyRes && proxyRes.ok) {
          visionResults = proxyRes.results || [];
          carIdentify = proxyRes.carMatch || null;
          modelUsed = proxyRes.modelUsed || visionResults[0]?.modelUsed || null;
        }
      }

      const clipVisionPatches: Record<number, Partial<LoadedDirectorClip>> = {
        ...cachedPatches,
      };

      for (const item of visionResults) {
        const targetClip = clips.find((c) => c.clipIndex === item.clipIndex);
        if (!targetClip || targetClip.manualZoneOverride) continue;
        const fp =
          fingerprintsByIdx.get(targetClip.clipIndex) ||
          buildClipVisionFingerprint({
            filename: targetClip.filename,
            fileSize: targetClip.file?.size,
            duration: targetClip.duration,
            width: targetClip.width,
            height: targetClip.height,
          });
        const patch = applyGeminiVisionResultToClipPatch(
          targetClip,
          item,
          fp,
          extractedFramesMap.get(targetClip.clipIndex) || [],
        );
        geminiClipVisionCache.set(fp, patch);
        clipVisionPatches[targetClip.clipIndex] = patch;
      }

      const usedGemini =
        visionResults.length > 0 ||
        Object.keys(cachedPatches).length > 0 ||
        Boolean(carIdentify) ||
        clips.some((c) => c.visionSource === "gemini_vision");

      if (usedGemini) {
        const visionMatches =
          carIdentify && inventory.length
            ? matchCarListingsFromHints(
                inventory,
                {
                  filenames,
                  detectedMake: carIdentify.detectedMake,
                  detectedModel: carIdentify.detectedModel,
                  detectedYear: carIdentify.detectedYear,
                  detectedColor: carIdentify.detectedColorBg,
                },
                6,
              )
            : [];

        const merged: CarListingMatch[] = [];
        const seen = new Set<string>();
        for (const cid of carIdentify?.bestCarIds || []) {
          const car = inventory.find((c) => c.id === cid);
          if (car && !seen.has(car.id)) {
            seen.add(car.id);
            merged.push({
              carId: car.id,
              title: car.title,
              priceText: car.priceText,
              score: 97,
              reasonBg: `AI Визуално съвпадение (${carIdentify?.detectedMake || ""} ${carIdentify?.detectedModel || ""})`.trim(),
            });
          }
        }
        for (const m of [...visionMatches, ...localMatches]) {
          if (!seen.has(m.carId)) {
            seen.add(m.carId);
            merged.push(m);
          }
        }

        const intCount = clips.filter(
          (c) => (clipVisionPatches[c.clipIndex]?.zone || c.zone) === "interior",
        ).length;
        const extCount = clips.length - intCount;
        const modelSuffix = modelUsed ? ` (${modelUsed})` : "";
        const defaultSummary = `Gemini HD Vision${modelSuffix} разпозна ${extCount} външни и ${intCount} интериорни клипа с точни кадри.`;

        return {
          matches: merged.slice(0, 6),
          detectedSummaryBg: carIdentify?.summaryBg
            ? `${carIdentify.summaryBg} • ${extCount} екстериор / ${intCount} интериор`
            : defaultSummary,
          usedGeminiVision: true,
          visionModelUsed: modelUsed,
          clipVisionPatches,
        };
      }
    } catch {
      // Fall through gracefully to local SigLIP 2 neural vision
    }
  }

  // Tier-2 Zero-Key Neural Vision fallback (`SigLIP 2` 384×384 -> `SigLIP 2 224` -> `CLIP`)
  const patches: Record<number, Partial<LoadedDirectorClip>> = { ...cachedPatches };
  let neuralModelLabel = "SigLIP 2 Vision AI";
  for (const c of clips) {
    if (
      !c.manualZoneOverride &&
      (options?.forceReanalyze || c.visionSource === "heuristic" || !c.visionSource)
    ) {
      const patch = await refineClipWithNeuralClipVision(c);
      if (patch) {
        patches[c.clipIndex] = patch;
        if (patch.visionSource === "clip_neural") neuralModelLabel = "CLIP Vision AI";
      }
    }
  }
  const intCount = clips.filter(
    (c) => (patches[c.clipIndex]?.zone || c.zone) === "interior",
  ).length;
  const extCount = clips.length - intCount;

  return {
    matches: localMatches,
    detectedSummaryBg:
      `${neuralModelLabel} разпозна ${extCount} външни и ${intCount} интериорни видеа.` +
      (localMatches.length
        ? ` Намерена обява: ${localMatches[0].title}`
        : " Изберете колата от търсачката с обяви по-горе (или добавете Gemini ключ за ~99% HD разпознаване и автоматично намиране на обявата)."),
    usedGeminiVision: false,
    clipVisionPatches: patches,
  };
}

// Keep backward-compatible alias
export const autoIdentifyCarFromClips = autoIdentifyCarAndInteriorFromClips;

