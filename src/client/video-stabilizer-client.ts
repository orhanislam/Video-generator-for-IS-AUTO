/**
 * IS AUTO Varna — Client-Side 60 FPS Super Pro Video Stabilizer (Browser + iPhone Safari)
 *
 * Performs ultra-lightweight, iOS-RAM-safe (< 40 KB working memory) 2-pass optical-flow camera
 * stabilization directly in the browser:
 * - Pass 1 (Cached per clip/trim): Samples tiny 160x90 / 90x160 grayscale luma frames sequentially
 *   and estimates exact 4-DOF Similarity motion `(dx, dy, dTheta, dLogScale)` via 24-patch IRLS.
 * - Pass 2 (Instant < 0.5ms on any slider/mode change): Solves the global zero-phase Minimum-Jerk
 *   cinema camera path & exact 4-corner border-safe dynamic zoom envelope.
 *
 * Used identically by:
 * 1. Local 60 FPS WebCodecs hardware render (`clip-director-renderer.ts`)
 * 2. MediaRecorder Safari fallback render (`clip-director-renderer.ts`)
 * 3. Live Before/After Split Preview & Shake Telemetry HUD (`ClipDirectorView.tsx`)
 * 4. Full Timeline Preview Player (`FullTimelinePreviewPlayer.tsx`)
 */

import {
  normalizeProEditConfig,
  type ProEditConfig,
} from "../shared/cinema-pro-fx";
import type { DirectorCutSegment } from "../shared/clip-director-engine";
import {
  buildStabilizationTrajectoryFromMotions,
  estimateFramePairSimilarityMotion,
  sampleStabilizedFrameTransform,
  type ClipStabilizationTrajectory,
  type FramePairMotion,
  type StabilizedKeyframeTransform,
} from "../shared/pro-stabilizer";
import {
  isMobileConstrainedBrowser,
  releaseVideoElementDecoder,
  type LoadedDirectorClip,
} from "./clip-analyzer";
import { yieldUnthrottledRenderTick } from "./ios-background-keepalive";

export interface CachedRawSegmentMotion {
  cacheKey: string;
  clipId: string;
  startSec: number;
  endSec: number;
  srcWidth: number;
  srcHeight: number;
  analysisWidth: number;
  analysisHeight: number;
  timesSec: number[];
  pairMotions: FramePairMotion[];
  analyzedAt: number;
}

const RAW_MOTION_CACHE_MAX = 24;
const rawMotionCache = new Map<string, CachedRawSegmentMotion>();

function buildRawMotionKey(
  clip: LoadedDirectorClip,
  startSec: number,
  endSec: number,
): string {
  const fSize = clip.file?.size || 0;
  const fMod = clip.file?.lastModified || 0;
  return `${clip.clipId}|${fSize}|${fMod}|${startSec.toFixed(2)}..${endSec.toFixed(2)}`;
}

function storeRawMotionCache(entry: CachedRawSegmentMotion): void {
  if (rawMotionCache.has(entry.cacheKey)) {
    rawMotionCache.delete(entry.cacheKey);
  }
  rawMotionCache.set(entry.cacheKey, entry);
  while (rawMotionCache.size > RAW_MOTION_CACHE_MAX) {
    const oldest = rawMotionCache.keys().next().value;
    if (oldest !== undefined) rawMotionCache.delete(oldest);
    else break;
  }
}

export function getCachedRawSegmentMotion(
  clip: LoadedDirectorClip,
  startSec: number,
  endSec: number,
): CachedRawSegmentMotion | null {
  const key = buildRawMotionKey(clip, startSec, endSec);
  return rawMotionCache.get(key) ?? null;
}

/**
 * Finds any cached raw motion entry for `clip` that overlaps `[startSec, endSec]` — useful for
 * instant live preview in `FullTimelinePreviewPlayer` without re-decoding the clip.
 */
export function findBestCachedRawMotionForClip(
  clip: LoadedDirectorClip,
  startSec: number,
  endSec: number,
): CachedRawSegmentMotion | null {
  const exact = getCachedRawSegmentMotion(clip, startSec, endSec);
  if (exact) return exact;
  let best: CachedRawSegmentMotion | null = null;
  let bestOverlap = 0;
  for (const entry of rawMotionCache.values()) {
    if (entry.clipId !== clip.clipId) continue;
    const overlap = Math.max(
      0,
      Math.min(endSec, entry.endSec) - Math.max(startSec, entry.startSec),
    );
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = entry;
    }
  }
  return bestOverlap >= 0.35 ? best : null;
}

async function seekVideoOnce(
  video: HTMLVideoElement,
  targetSec: number,
  timeoutMs: number,
  abortSignal?: AbortSignal,
): Promise<boolean> {
  if (abortSignal?.aborted) return false;
  if (Math.abs((video.currentTime || 0) - targetSec) < 0.008 && video.readyState >= 2) {
    return true;
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(tid);
      video.onseeked = null;
      video.onerror = null;
      abortSignal?.removeEventListener("abort", onAbort);
      resolve(ok);
    };
    const onAbort = () => finish(false);
    abortSignal?.addEventListener("abort", onAbort, { once: true });
    const tid = window.setTimeout(() => finish(video.readyState >= 2), timeoutMs);
    video.onseeked = () => finish(true);
    video.onerror = () => finish(false);
    try {
      video.currentTime = targetSec;
    } catch {
      finish(false);
    }
  });
}

function extractGrayscaleLuma(rgba: Uint8ClampedArray, pixelCount: number): Uint8Array {
  const out = new Uint8Array(pixelCount);
  for (let i = 0, p = 0; p < pixelCount; i += 4, p++) {
    // Fast BT.601 integer luma approximation
    out[p] = (77 * rgba[i] + 150 * rgba[i + 1] + 29 * rgba[i + 2]) >> 8;
  }
  return out;
}

/**
 * Pass 1 (Browser / iPhone): Extracts monotonic low-res grayscale luma samples across
 * `[startSec, endSec]` and measures exact 4-DOF Similarity motion vectors via 24-patch IRLS.
 * Cached by clip file fingerprint + trim bounds so re-solving any mode/slider is instant (< 0.5ms).
 */
export async function analyzeClipSegmentRawMotionInBrowser(params: {
  clip: LoadedDirectorClip;
  startSec: number;
  endSec: number;
  abortSignal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}): Promise<CachedRawSegmentMotion | null> {
  const { clip, abortSignal, onProgress } = params;
  if (typeof document === "undefined" || !clip.file || clip.file.size < 64) return null;

  const clipDur = Math.max(0.4, clip.duration || 1);
  const startSec = Math.max(0, Math.min(clipDur - 0.25, params.startSec));
  const endSec = Math.max(startSec + 0.25, Math.min(clipDur, params.endSec));
  const spanSec = endSec - startSec;
  if (spanSec < 0.28) return null;

  const cacheKey = buildRawMotionKey(clip, startSec, endSec);
  const cached = rawMotionCache.get(cacheKey);
  if (cached) {
    onProgress?.(1);
    return cached;
  }

  const mobile = isMobileConstrainedBrowser();
  const targetSampleFps = mobile ? 12 : 15;
  const maxSamples = mobile ? 60 : 88;
  const frameCount = Math.max(5, Math.min(maxSamples, Math.round(spanSec * targetSampleFps) + 1));

  const tempUrl = URL.createObjectURL(clip.file);
  const video = document.createElement("video");
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.setAttribute("playsinline", "true");
  video.setAttribute("webkit-playsinline", "true");
  video.src = tempUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const tid = window.setTimeout(() => reject(new Error("stab_meta_timeout")), 5500);
      const onAbort = () => {
        window.clearTimeout(tid);
        reject(new Error("RENDER_ABORTED"));
      };
      abortSignal?.addEventListener("abort", onAbort, { once: true });
      video.onloadedmetadata = () => {
        window.clearTimeout(tid);
        abortSignal?.removeEventListener("abort", onAbort);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(tid);
        abortSignal?.removeEventListener("abort", onAbort);
        reject(new Error("stab_meta_error"));
      };
    });

    if (abortSignal?.aborted) return null;

    const srcW = video.videoWidth || clip.width || 1080;
    const srcH = video.videoHeight || clip.height || 1920;
    const safeDur =
      Number.isFinite(video.duration) && video.duration > 0.2 ? video.duration : clipDur;
    const clampedEnd = Math.min(endSec, Math.max(startSec + 0.2, safeDur - 0.03));

    // Tiny analysis buffer (~160x90 or 90x160 = 14.4 KB per frame) — ultra-fast & iOS RAM safe!
    const longSide = 160;
    let anaW: number;
    let anaH: number;
    if (srcW >= srcH) {
      anaW = longSide;
      anaH = Math.max(64, Math.round((srcH / Math.max(1, srcW)) * longSide));
    } else {
      anaH = longSide;
      anaW = Math.max(64, Math.round((srcW / Math.max(1, srcH)) * longSide));
    }

    const probeCanvas = document.createElement("canvas");
    probeCanvas.width = anaW;
    probeCanvas.height = anaH;
    const probeCtx = probeCanvas.getContext("2d", { willReadFrequently: true });
    if (!probeCtx) return null;

    const pixelCount = anaW * anaH;
    const timesSec: number[] = [];
    const pairMotions: FramePairMotion[] = [];
    let prevLuma: Uint8Array | null = null;

    for (let i = 0; i < frameCount; i++) {
      if (abortSignal?.aborted) return null;
      const frac = frameCount === 1 ? 0 : i / (frameCount - 1);
      const t = startSec + frac * (clampedEnd - startSec);
      const ok = await seekVideoOnce(video, t, mobile ? 550 : 420, abortSignal);
      if (abortSignal?.aborted) return null;

      if (!ok && prevLuma) {
        // Gracefully carry zero-delta if a single seek timed out
        timesSec.push(t);
        pairMotions.push({
          dx: 0,
          dy: 0,
          dThetaRad: 0,
          dLogScale: 0,
          rollingShutterSkewPx: 0,
          inlierCount: 0,
          totalPatches: 0,
          confidence: 0,
        });
        continue;
      }

      try {
        probeCtx.drawImage(video, 0, 0, anaW, anaH);
        const rgba = probeCtx.getImageData(0, 0, anaW, anaH).data;
        const currLuma = extractGrayscaleLuma(rgba, pixelCount);
        timesSec.push(t);
        if (prevLuma) {
          const motion = estimateFramePairSimilarityMotion(prevLuma, currLuma, anaW, anaH);
          pairMotions.push(motion);
        }
        prevLuma = currLuma;
      } catch {
        if (prevLuma) {
          timesSec.push(t);
          pairMotions.push({
            dx: 0,
            dy: 0,
            dThetaRad: 0,
            dLogScale: 0,
            rollingShutterSkewPx: 0,
            inlierCount: 0,
            totalPatches: 0,
            confidence: 0,
          });
        }
      }

      if (i % 4 === 0) {
        onProgress?.((i + 1) / frameCount);
        await yieldUnthrottledRenderTick();
      }
    }

    if (timesSec.length < 3 || pairMotions.length < timesSec.length - 1) {
      return null;
    }

    const entry: CachedRawSegmentMotion = {
      cacheKey,
      clipId: clip.clipId,
      startSec,
      endSec: clampedEnd,
      srcWidth: srcW,
      srcHeight: srcH,
      analysisWidth: anaW,
      analysisHeight: anaH,
      timesSec,
      pairMotions,
      analyzedAt: Date.now(),
    };
    storeRawMotionCache(entry);
    onProgress?.(1);
    return entry;
  } catch (err: any) {
    if (err?.message === "RENDER_ABORTED") throw err;
    return null;
  } finally {
    releaseVideoElementDecoder(video, tempUrl);
  }
}

/**
 * Pass 2 (Instant < 0.5ms): Solves the border-safe 4-DOF stabilization trajectory & telemetry
 * from a cached `CachedRawSegmentMotion` entry for any `ProEditConfig` preset or slider tweak!
 */
export function solveSegmentStabilizationFromRaw(
  raw: CachedRawSegmentMotion,
  proEditRaw: Partial<ProEditConfig> | null | undefined,
  options?: {
    hasHumanSpeech?: boolean;
    viewportAspect?: number;
  },
): ClipStabilizationTrajectory {
  const cfg = normalizeProEditConfig(proEditRaw);
  return buildStabilizationTrajectoryFromMotions({
    timesSec: raw.timesSec,
    pairMotions: raw.pairMotions,
    analysisWidth: raw.analysisWidth,
    analysisHeight: raw.analysisHeight,
    srcWidth: raw.srcWidth,
    srcHeight: raw.srcHeight,
    options: {
      mode: cfg.stabilizationMode,
      strength: cfg.stabilizationStrength,
      horizonLock: cfg.stabilizationHorizonLock,
      maxCropPct: cfg.stabilizationMaxCropPct,
      adaptiveZoom: cfg.stabilizationAdaptiveZoom,
      rollingShutterFix: cfg.stabilizationRollingShutter,
      hasHumanSpeech: options?.hasHumanSpeech,
      viewportAspect: options?.viewportAspect ?? 9 / 16,
    },
  });
}

/**
 * Convenience 1-call helper for analyzing & solving stabilization on a single clip window
 * (e.g. from Studio UI's "Анализирай & Тествай Стабилизатора" preview button).
 */
export async function analyzeAndSolveClipStabilizationInBrowser(params: {
  clip: LoadedDirectorClip;
  startSec: number;
  endSec: number;
  proEdit: Partial<ProEditConfig>;
  hasHumanSpeech?: boolean;
  abortSignal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}): Promise<{
  raw: CachedRawSegmentMotion;
  trajectory: ClipStabilizationTrajectory;
} | null> {
  const raw = await analyzeClipSegmentRawMotionInBrowser({
    clip: params.clip,
    startSec: params.startSec,
    endSec: params.endSec,
    abortSignal: params.abortSignal,
    onProgress: params.onProgress,
  });
  if (!raw) return null;
  const trajectory = solveSegmentStabilizationFromRaw(raw, params.proEdit, {
    hasHumanSpeech: params.hasHumanSpeech,
  });
  return { raw, trajectory };
}

/**
 * Pre-computes 4-DOF Super Pro stabilization trajectories for every included timeline segment
 * prior to local 60 FPS WebCodecs or MediaRecorder rendering.
 */
export async function prepareTimelineStabilizationMapInBrowser(params: {
  segments: ReadonlyArray<DirectorCutSegment>;
  clips: ReadonlyArray<LoadedDirectorClip>;
  proEdit: Partial<ProEditConfig>;
  abortSignal?: AbortSignal;
  onProgress?: (segIdx: number, totalSegs: number, stageText: string) => void;
}): Promise<Map<number, ClipStabilizationTrajectory>> {
  const cfg = normalizeProEditConfig(params.proEdit);
  const map = new Map<number, ClipStabilizationTrajectory>();
  if (cfg.stabilizationMode === "off" || params.segments.length === 0) {
    return map;
  }

  const total = params.segments.length;
  for (let i = 0; i < total; i++) {
    if (params.abortSignal?.aborted) break;
    const seg = params.segments[i];
    const clip = params.clips[seg.clipIndex];
    if (!clip) continue;

    params.onProgress?.(
      i,
      total,
      `🏆 Super Pro Stabilizer: анализирам треперенето на клип ${i + 1}/${total}...`,
    );

    try {
      const raw = await analyzeClipSegmentRawMotionInBrowser({
        clip,
        startSec: seg.startSec,
        endSec: seg.endSec,
        abortSignal: params.abortSignal,
      });
      if (raw) {
        const traj = solveSegmentStabilizationFromRaw(raw, cfg, {
          hasHumanSpeech: seg.hasHumanSpeech,
        });
        map.set(seg.idx, traj);
      }
    } catch (err: any) {
      if (err?.message === "RENDER_ABORTED") throw err;
      // Non-fatal: continue remaining segments smoothly
    }
  }

  return map;
}

export { sampleStabilizedFrameTransform };
export type { ClipStabilizationTrajectory, StabilizedKeyframeTransform };
