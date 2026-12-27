/**
 * IS AUTO Varna — Super Pro 4-DOF Video Stabilizer Engine (Shared Client + Server)
 *
 * Implements cinema-grade multi-axis camera stabilization comparable to DJI Ronin / Premiere Warp /
 * DaVinci Resolve Similarity Stabilizer across BOTH local Browser/iPhone 60 FPS renders AND
 * Server / 24-7 Cloud / Colab GPU FFmpeg renders:
 *
 * 1. Multi-Scale 24-Patch Zero-Mean Optical Flow + Sub-Pixel Parabolic Refinement
 * 2. Exact Closed-Form 4-DOF Similarity IRLS (Tukey Biweight + MAD) — immune to passing traffic,
 *    moving people, waving foliage, and glossy car-paint reflections
 * 3. Global Zero-Phase Minimum-Jerk Variational Camera Path Solver (Exact Banded LDL^T Cholesky
 *    minimizing 1st + 2nd + 3rd derivatives) — 0ms pan lag, walking-bounce suppression, Horizon Lock
 * 4. Exact 4-Corner Rotated-Rectangle Inscribed Zoom + Soft-Knee Crop Guard — guaranteed 0% black borders
 * 5. Server FFmpeg `vidstab` `.trf` Local-Motion Outlier Sanitizer + FPS-Aware Adaptive Filter Builder
 *    + `deshake` fallback when `libvidstab` is absent
 */

import {
  normalizeProEditConfig,
  type ProEditConfig,
  type VideoStabilizationMode,
} from "./cinema-pro-fx.js";

export interface FramePairMotion {
  /** Apparent scene horizontal displacement from prev -> curr (in analysis pixels). */
  dx: number;
  /** Apparent scene vertical displacement from prev -> curr (in analysis pixels). */
  dy: number;
  /** Apparent clockwise scene rotation from prev -> curr (in radians). */
  dThetaRad: number;
  /** Apparent log-scale change `ln(s_curr / s_prev)`. */
  dLogScale: number;
  /** Horizontal shear delta between top and bottom halves (rolling-shutter jello proxy). */
  rollingShutterSkewPx: number;
  /** Number of IRLS inlier texture patches supporting the rigid camera transform. */
  inlierCount: number;
  /** Total textured patches evaluated. */
  totalPatches: number;
  /** Combined estimation confidence in [0..1]. */
  confidence: number;
}

export interface StabilizedKeyframeTransform {
  /** Timestamp in source clip seconds. */
  tSec: number;
  /** Horizontal shift in normalized output viewport width (`+` shifts image right). */
  txNorm: number;
  /** Vertical shift in normalized output viewport height (`+` shifts image down). */
  tyNorm: number;
  /** Clockwise rotation correction in radians. */
  angleRad: number;
  /** Border-safe magnification factor (`>= 1.0`, guaranteed zero black corners). */
  zoom: number;
  /** Stabilized intentional horizontal camera velocity (normalized viewport width / sec) for directional GPU motion blur. */
  velXNormPerSec?: number;
  /** Stabilized intentional vertical camera velocity (normalized viewport height / sec) for directional GPU motion blur. */
  velYNormPerSec?: number;
}

export interface StabilizationTelemetry {
  mode: VideoStabilizationMode;
  analyzedFrames: number;
  effectiveFps: number;
  /** High-frequency camera jitter RMS before stabilization (in % of frame height). */
  rawShakeRmsPct: number;
  /** Residual high-frequency jitter RMS after stabilization (in % of frame height). */
  stabilizedShakeRmsPct: number;
  /** Measured shake suppression percentage (0..99). */
  shakeReductionPct: number;
  /** Peak horizon roll angle corrected (degrees). */
  maxRollCorrectionDeg: number;
  /** Mean dynamic crop used (%). */
  avgCropPct: number;
  /** Peak dynamic crop used (%). */
  maxCropUsedPct: number;
  /** Average IRLS patch tracking confidence (0..1). */
  trackingConfidence: number;
  /** True if significant walking-cadence vertical oscillation (~1.5–2.5 Hz) was detected & suppressed. */
  walkingBounceSuppressed: boolean;
  /** Normalized sparkline arrays (24..48 samples) for UI Raw vs Stabilized trajectory visualization. */
  sparklineRawY: number[];
  sparklineSmoothY: number[];
  sparklineRawX: number[];
  sparklineSmoothX: number[];
}

export interface ClipStabilizationTrajectory {
  mode: VideoStabilizationMode;
  srcWidth: number;
  srcHeight: number;
  viewportAspect: number;
  framingMode?: "smart_crop" | "blur_bg";
  availXFactor?: number;
  availYFactor?: number;
  startSec: number;
  endSec: number;
  keyframes: StabilizedKeyframeTransform[];
  telemetry: StabilizationTelemetry;
  /** Recommended post-warp GPU clarity recovery boost (0..0.10). */
  postWarpClarityBoost: number;
}

export interface ProStabilizerOptions {
  mode: VideoStabilizationMode;
  strength?: number;
  horizonLock?: boolean;
  maxCropPct?: number;
  adaptiveZoom?: boolean;
  rollingShutterFix?: boolean;
  viewportAspect?: number;
  /** Framing mode: `smart_crop` (9:16 cover crop) vs `blur_bg` (fit-to-width contain, zero free X margin). */
  framingMode?: "smart_crop" | "blur_bg";
  /** Available extra horizontal/vertical source coverage ratios (`>= 1.0`). */
  availXFactor?: number;
  availYFactor?: number;
  /** If true, clip has human speaker — cap rotation & zoom slightly more conservatively. */
  hasHumanSpeech?: boolean;
}

export interface VidstabTrfAnalysis {
  sanitizedTrf: string;
  frameCount: number;
  totalLocalMotions: number;
  outliersRemoved: number;
  rawShakeRmsPx: number;
  peakShakePx: number;
  totalDriftPx: number;
  maxStepPx: number;
  isMostlyStatic: boolean;
  estimatedReductionPct: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function medianOf(values: ReadonlyArray<number>): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

// ============================================================================
// 1. MULTI-SCALE 24-PATCH ZERO-MEAN OPTICAL FLOW + 4-DOF IRLS SIMILARITY
// ============================================================================

interface PatchMatchObservation {
  px: number; // relative to image center
  py: number;
  ux: number; // apparent displacement prev -> curr
  uy: number;
  baseWeight: number;
}

/**
 * Estimates the exact rigid 4-DOF Similarity motion `(dx, dy, dThetaRad, dLogScale)` between two
 * grayscale luma frames using a 24-patch coarse-to-fine illumination-invariant SAD pyramid,
 * 2D quadratic sub-pixel parabolic refinement, and 5-iteration Tukey-Biweight IRLS outlier rejection.
 */
export function estimateFramePairSimilarityMotion(
  prevLuma: ArrayLike<number>,
  currLuma: ArrayLike<number>,
  width: number,
  height: number,
  options?: {
    maxSearchPx?: number;
    patchHalf?: number;
  },
): FramePairMotion {
  const minDim = Math.min(width, height);
  if (width < 40 || height < 40 || prevLuma.length < width * height || currLuma.length < width * height) {
    return {
      dx: 0,
      dy: 0,
      dThetaRad: 0,
      dLogScale: 0,
      rollingShutterSkewPx: 0,
      inlierCount: 0,
      totalPatches: 0,
      confidence: 0,
    };
  }

  const patchHalf = clamp(options?.patchHalf ?? Math.round(minDim * 0.055), 3, 7);
  const maxSearch = clamp(options?.maxSearchPx ?? Math.round(minDim * 0.14), 5, 22);
  const margin = patchHalf + maxSearch + 2;
  if (width <= margin * 2 + 4 || height <= margin * 2 + 4) {
    return {
      dx: 0,
      dy: 0,
      dThetaRad: 0,
      dLogScale: 0,
      rollingShutterSkewPx: 0,
      inlierCount: 0,
      totalPatches: 0,
      confidence: 0,
    };
  }

  const cols = width >= height ? 6 : 4;
  const rows = width >= height ? 4 : 6;
  const usableW = width - 2 * margin;
  const usableH = height - 2 * margin;
  const halfW = width * 0.5;
  const halfH = height * 0.5;

  const patchSize = patchHalf * 2 + 1;
  const fineCount = patchSize * patchSize;
  const finePrevBuf = new Float32Array(fineCount);

  // Coarse taps (stride 2 across the patch)
  const coarseOffsets: number[] = [];
  for (let dy = -patchHalf; dy <= patchHalf; dy += 2) {
    for (let dx = -patchHalf; dx <= patchHalf; dx += 2) {
      coarseOffsets.push(dy * width + dx);
    }
  }
  const coarseCount = coarseOffsets.length;
  const coarsePrevBuf = new Float32Array(coarseCount);

  const observations: PatchMatchObservation[] = [];

  for (let gy = 0; gy < rows; gy++) {
    const cy = Math.round(margin + ((gy + 0.5) / rows) * usableH);
    for (let gx = 0; gx < cols; gx++) {
      const cx = Math.round(margin + ((gx + 0.5) / cols) * usableW);
      const centerIdx = cy * width + cx;

      // 1. Compute texture gradient energy & zero-mean template for prev patch
      let sumPrevFine = 0;
      let gradEnergy = 0;
      let k = 0;
      for (let py = -patchHalf; py <= patchHalf; py++) {
        const rowOff = (cy + py) * width + cx;
        for (let px = -patchHalf; px <= patchHalf; px++) {
          const idx = rowOff + px;
          const v = prevLuma[idx];
          finePrevBuf[k++] = v;
          sumPrevFine += v;
          if ((px & 1) === 0 && (py & 1) === 0) {
            const gxVal = Math.abs(prevLuma[idx + 1] - prevLuma[idx - 1]);
            const gyVal = Math.abs(prevLuma[idx + width] - prevLuma[idx - width]);
            gradEnergy += gxVal + gyVal;
          }
        }
      }

      const meanGrad = gradEnergy / Math.max(1, coarseCount);
      // Skip flat sky / saturated white panels where optical flow is ill-posed
      if (meanGrad < 4.8) continue;

      const meanPrevFine = sumPrevFine / fineCount;
      for (let i = 0; i < fineCount; i++) {
        finePrevBuf[i] -= meanPrevFine;
      }

      let sumPrevCoarse = 0;
      for (let i = 0; i < coarseCount; i++) {
        const v = prevLuma[centerIdx + coarseOffsets[i]];
        coarsePrevBuf[i] = v;
        sumPrevCoarse += v;
      }
      const meanPrevCoarse = sumPrevCoarse / coarseCount;
      for (let i = 0; i < coarseCount; i++) {
        coarsePrevBuf[i] -= meanPrevCoarse;
      }

      // 2. Coarse stride-2 search across [-maxSearch, +maxSearch]
      let bestCoarseDx = 0;
      let bestCoarseDy = 0;
      let bestCoarseSad = Infinity;
      let coarseSadSum = 0;
      let coarseCandidates = 0;

      for (let sdy = -maxSearch; sdy <= maxSearch; sdy += 2) {
        const rowBase = (cy + sdy) * width + cx;
        for (let sdx = -maxSearch; sdx <= maxSearch; sdx += 2) {
          const baseIdx = rowBase + sdx;
          let sumCurr = 0;
          for (let i = 0; i < coarseCount; i++) {
            sumCurr += currLuma[baseIdx + coarseOffsets[i]];
          }
          const meanCurr = sumCurr / coarseCount;
          let sad = 0;
          for (let i = 0; i < coarseCount; i++) {
            const diff = coarsePrevBuf[i] - (currLuma[baseIdx + coarseOffsets[i]] - meanCurr);
            sad += diff < 0 ? -diff : diff;
          }
          coarseSadSum += sad;
          coarseCandidates++;
          if (sad < bestCoarseSad) {
            bestCoarseSad = sad;
            bestCoarseDx = sdx;
            bestCoarseDy = sdy;
          }
        }
      }

      // 3. Fine 1-pixel search in [-2..+2] around coarse peak
      const evalFineSad = (fdx: number, fdy: number): number => {
        if (Math.abs(fdx) > maxSearch || Math.abs(fdy) > maxSearch) return Infinity;
        let sumCurr = 0;
        for (let py = -patchHalf; py <= patchHalf; py++) {
          const rowOff = (cy + fdy + py) * width + (cx + fdx);
          for (let px = -patchHalf; px <= patchHalf; px++) {
            sumCurr += currLuma[rowOff + px];
          }
        }
        const meanCurr = sumCurr / fineCount;
        let sad = 0;
        let idxK = 0;
        for (let py = -patchHalf; py <= patchHalf; py++) {
          const rowOff = (cy + fdy + py) * width + (cx + fdx);
          for (let px = -patchHalf; px <= patchHalf; px++) {
            const diff = finePrevBuf[idxK++] - (currLuma[rowOff + px] - meanCurr);
            sad += diff < 0 ? -diff : diff;
          }
        }
        return sad / fineCount;
      };

      const fMinX = Math.max(-maxSearch, bestCoarseDx - 2);
      const fMaxX = Math.min(maxSearch, bestCoarseDx + 2);
      const fMinY = Math.max(-maxSearch, bestCoarseDy - 2);
      const fMaxY = Math.min(maxSearch, bestCoarseDy + 2);

      const gridW = fMaxX - fMinX + 1;
      const gridH = fMaxY - fMinY + 1;
      const fineGrid = new Float32Array(gridW * gridH);

      let bestFineDx = bestCoarseDx;
      let bestFineDy = bestCoarseDy;
      let bestFineErr = Infinity;
      let bestGx = 0;
      let bestGy = 0;

      for (let fy = fMinY; fy <= fMaxY; fy++) {
        for (let fx = fMinX; fx <= fMaxX; fx++) {
          const err = evalFineSad(fx, fy);
          const lx = fx - fMinX;
          const ly = fy - fMinY;
          fineGrid[ly * gridW + lx] = err;
          if (err < bestFineErr) {
            bestFineErr = err;
            bestFineDx = fx;
            bestFineDy = fy;
            bestGx = lx;
            bestGy = ly;
          }
        }
      }

      // 4. Sub-pixel 2D quadratic parabolic refinement (~0.04 px precision)
      let subDx = 0;
      if (bestGx > 0 && bestGx < gridW - 1) {
        const eL = fineGrid[bestGy * gridW + (bestGx - 1)];
        const eC = bestFineErr;
        const eR = fineGrid[bestGy * gridW + (bestGx + 1)];
        const denom = eL - 2 * eC + eR;
        if (denom > 1e-4) {
          subDx = clamp((0.5 * (eL - eR)) / denom, -0.5, 0.5);
        }
      }

      let subDy = 0;
      if (bestGy > 0 && bestGy < gridH - 1) {
        const eU = fineGrid[(bestGy - 1) * gridW + bestGx];
        const eC = bestFineErr;
        const eD = fineGrid[(bestGy + 1) * gridW + bestGx];
        const denom = eU - 2 * eC + eD;
        if (denom > 1e-4) {
          subDy = clamp((0.5 * (eU - eD)) / denom, -0.5, 0.5);
        }
      }

      // 5. Distinctiveness confidence: reject flat/periodic ambiguity
      const meanCoarseErrPerPx = coarseSadSum / Math.max(1, coarseCandidates * coarseCount);
      const distinctiveness =
        meanCoarseErrPerPx > 0.5
          ? clamp((meanCoarseErrPerPx - bestFineErr) / Math.max(2.0, meanCoarseErrPerPx), 0, 1)
          : 0;
      if (distinctiveness < 0.08 && bestFineErr > 18) continue;

      const gradWeight = clamp(meanGrad / 24, 0.35, 2.0);
      const errWeight = 1 / (1 + bestFineErr * 0.08);
      observations.push({
        px: cx - halfW,
        py: cy - halfH,
        ux: bestFineDx + subDx,
        uy: bestFineDy + subDy,
        baseWeight: gradWeight * errWeight * (0.25 + 0.75 * distinctiveness),
      });
    }
  }

  const totalPatches = observations.length;
  if (totalPatches === 0) {
    return {
      dx: 0,
      dy: 0,
      dThetaRad: 0,
      dLogScale: 0,
      rollingShutterSkewPx: 0,
      inlierCount: 0,
      totalPatches: 0,
      confidence: 0,
    };
  }

  // Initial robust center via component-wise medians (immune to <50% moving foreground cars!)
  const medUx = medianOf(observations.map((o) => o.ux));
  const medUy = medianOf(observations.map((o) => o.uy));
  const initDists = observations.map((o) => Math.hypot(o.ux - medUx, o.uy - medUy));
  const initMad = Math.max(0.55, 1.4826 * medianOf(initDists));

  const weights = new Float64Array(totalPatches);
  for (let i = 0; i < totalPatches; i++) {
    const z = initDists[i] / (3.4 * initMad);
    const tukey = z < 1 ? (1 - z * z) * (1 - z * z) : 0;
    weights[i] = observations[i].baseWeight * tukey;
  }

  // Closed-form weighted 4-DOF Similarity IRLS (5 iterations)
  let tx = medUx;
  let ty = medUy;
  let aScale = 0; // s - 1
  let bRot = 0; // clockwise radians

  const canFit4Dof = totalPatches >= 6;

  for (let iter = 0; iter < 5; iter++) {
    let sw = 0;
    let sumPx = 0;
    let sumPy = 0;
    let sumUx = 0;
    let sumUy = 0;
    let activeCount = 0;

    for (let i = 0; i < totalPatches; i++) {
      const w = weights[i];
      if (w <= 1e-6) continue;
      activeCount++;
      const o = observations[i];
      sw += w;
      sumPx += w * o.px;
      sumPy += w * o.py;
      sumUx += w * o.ux;
      sumUy += w * o.uy;
    }

    if (sw <= 1e-6 || activeCount === 0) {
      tx = medUx;
      ty = medUy;
      aScale = 0;
      bRot = 0;
      break;
    }

    const meanPx = sumPx / sw;
    const meanPy = sumPy / sw;
    const meanUx = sumUx / sw;
    const meanUy = sumUy / sw;

    if (canFit4Dof && activeCount >= 7) {
      let sumQx2 = 0;
      let sumQy2 = 0;
      let sumQxDux = 0;
      let sumQyDuy = 0;
      let sumQxDuy = 0;
      let sumQyDux = 0;
      for (let i = 0; i < totalPatches; i++) {
        const w = weights[i];
        if (w <= 1e-6) continue;
        const o = observations[i];
        const qx = o.px - meanPx;
        const qy = o.py - meanPy;
        const dux = o.ux - meanUx;
        const duy = o.uy - meanUy;
        sumQx2 += w * qx * qx;
        sumQy2 += w * qy * qy;
        sumQxDux += w * qx * dux;
        sumQyDuy += w * qy * duy;
        sumQxDuy += w * qx * duy;
        sumQyDux += w * qy * dux;
      }

      if (sumQx2 > sw * 80 && sumQy2 > sw * 80) {
        // Independent shear consensus rejects dealership walkaround parallax (close asphalt moving faster
        // horizontally than distant sky produces huge -dux/dy while duy/dx ~= 0 -> true rigid roll is 0!)
        const rotFromX = sumQxDuy / sumQx2;
        const rotFromY = -sumQyDux / sumQy2;
        if (rotFromX * rotFromY > 0) {
          const consensusRot =
            Math.sign(rotFromX) * Math.min(Math.abs(rotFromX), Math.abs(rotFromY));
          bRot = clamp(consensusRot, -0.055, 0.055);
        } else {
          bRot = 0;
        }

        // Independent isotropic scale consensus rejects horizontal/vertical perspective foreshortening
        const scaleFromX = sumQxDux / sumQx2;
        const scaleFromY = sumQyDuy / sumQy2;
        if (scaleFromX * scaleFromY > 0) {
          const consensusScale =
            Math.sign(scaleFromX) * Math.min(Math.abs(scaleFromX), Math.abs(scaleFromY));
          aScale = clamp(consensusScale, -0.045, 0.045);
        } else {
          aScale = 0;
        }

        tx = meanUx - aScale * meanPx + bRot * meanPy;
        ty = meanUy - bRot * meanPx - aScale * meanPy;
      } else {
        aScale = 0;
        bRot = 0;
        tx = meanUx;
        ty = meanUy;
      }
    } else {
      aScale = 0;
      bRot = 0;
      tx = meanUx;
      ty = meanUy;
    }

    // Recompute IRLS Tukey weights from model residuals
    const res = new Array<number>(totalPatches);
    for (let i = 0; i < totalPatches; i++) {
      const o = observations[i];
      const predX = tx + aScale * o.px - bRot * o.py;
      const predY = ty + bRot * o.px + aScale * o.py;
      res[i] = Math.hypot(o.ux - predX, o.uy - predY);
    }
    const sigma = Math.max(0.32, 1.4826 * medianOf(res));
    const cutoff = 3.2 * sigma;
    for (let i = 0; i < totalPatches; i++) {
      const z = res[i] / cutoff;
      const tukey = z < 1 ? (1 - z * z) * (1 - z * z) : 0;
      weights[i] = observations[i].baseWeight * tukey;
    }
  }

  let inlierCount = 0;
  let topSkewSum = 0;
  let topSkewW = 0;
  let botSkewSum = 0;
  let botSkewW = 0;
  const inlierResiduals: number[] = [];
  for (let i = 0; i < totalPatches; i++) {
    const w = weights[i];
    if (w <= 1e-4) continue;
    inlierCount++;
    const o = observations[i];
    const predX = tx + aScale * o.px - bRot * o.py;
    const predY = ty + bRot * o.px + aScale * o.py;
    const rx = o.ux - predX;
    const ry = o.uy - predY;
    inlierResiduals.push(Math.hypot(rx, ry));
    if (o.py < 0) {
      topSkewSum += w * rx;
      topSkewW += w;
    } else {
      botSkewSum += w * rx;
      botSkewW += w;
    }
  }

  const rollingShutterSkewPx =
    topSkewW > 0 && botSkewW > 0 ? topSkewSum / topSkewW - botSkewSum / botSkewW : 0;

  const dLogScale = Math.log(Math.max(0.85, Math.min(1.15, 1 + aScale)));
  const countConf = clamp(inlierCount / Math.max(6, Math.min(16, cols * rows * 0.55)), 0, 1);
  const medInlierRes = inlierResiduals.length > 0 ? medianOf(inlierResiduals) : 4.0;
  // Attenuate confidence smoothly when inliers disagree (motion blur, rolling reflections, dark paint)
  const residualQuality = medInlierRes <= 1.35 ? 1.0 : clamp(1.35 / medInlierRes, 0.15, 1.0);
  const confidence = countConf * residualQuality;

  return {
    dx: Number.isFinite(tx) ? tx : 0,
    dy: Number.isFinite(ty) ? ty : 0,
    dThetaRad: Number.isFinite(bRot) ? bRot : 0,
    dLogScale: Number.isFinite(dLogScale) ? dLogScale : 0,
    rollingShutterSkewPx: Number.isFinite(rollingShutterSkewPx) ? rollingShutterSkewPx : 0,
    inlierCount,
    totalPatches,
    confidence,
  };
}

// ============================================================================
// 2. EXACT BANDED CHOLESKY MINIMUM-JERK OPTIMAL CAMERA PATH SOLVER (ZERO-PHASE)
// ============================================================================

export interface PathSmoothingWeights {
  /** Velocity penalty (dominant in Tripod Lock). */
  lambda1: number;
  /** Acceleration penalty (produces constant-velocity gimbal glides with 0ms pan lag!). */
  lambda2: number;
  /** Jerk penalty (guarantees C^2 smooth starts, stops & zero robotic snap). */
  lambda3: number;
}

/**
 * Solves the global zero-phase variational camera path optimization problem:
 *   min_P  sum_t (P_t - C_t)^2
 *        + lambda1 * sum (D1 P)^2
 *        + lambda2 * sum (D2 P)^2
 *        + lambda3 * sum (D3 P)^2
 *
 * Uses exact in-place symmetric positive-definite banded LDL^T Cholesky factorization (half-bandwidth 3),
 * running in O(N) time (< 0.1ms for 200 frames) with ZERO phase lag and ZERO pan drift.
 */
export function solveMinimumJerkCameraPath(
  raw: ReadonlyArray<number>,
  weights: PathSmoothingWeights,
): number[] {
  const n = raw.length;
  if (n <= 2) return [...raw];

  const l1 = Math.max(0, Math.min(8_000, weights.lambda1));
  const l2 = Math.max(0, Math.min(60_000, weights.lambda2));
  const l3 = Math.max(0, Math.min(250_000, weights.lambda3));
  if (l1 <= 0 && l2 <= 0 && l3 <= 0) return [...raw];

  // Store upper-symmetric banded matrix diagonals: d0[i] = M[i,i], d1[i] = M[i,i+1], d2[i] = M[i,i+2], d3[i] = M[i,i+3]
  const d0 = new Float64Array(n);
  const d1 = new Float64Array(n);
  const d2 = new Float64Array(n);
  const d3 = new Float64Array(n);

  for (let i = 0; i < n; i++) d0[i] = 1.0;

  const addOuter = (startIdx: number, coeffs: ReadonlyArray<number>, scale: number): void => {
    if (scale <= 0) return;
    const m = coeffs.length;
    for (let a = 0; a < m; a++) {
      const ia = startIdx + a;
      const ca = coeffs[a] * scale;
      for (let b = a; b < m; b++) {
        const diff = b - a;
        const val = ca * coeffs[b];
        if (diff === 0) d0[ia] += val;
        else if (diff === 1) d1[ia] += val;
        else if (diff === 2) d2[ia] += val;
        else if (diff === 3) d3[ia] += val;
      }
    }
  };

  if (l1 > 0) {
    const c1 = [1, -1];
    for (let i = 0; i <= n - 2; i++) addOuter(i, c1, l1);
  }
  if (l2 > 0 && n >= 3) {
    const c2 = [1, -2, 1];
    for (let i = 0; i <= n - 3; i++) addOuter(i, c2, l2);
  }
  if (l3 > 0 && n >= 4) {
    const c3 = [-1, 3, -3, 1];
    for (let i = 0; i <= n - 4; i++) addOuter(i, c3, l3);
  }

  // Banded LDL^T factorization (bandwidth b = 3):
  // L[i+1, i] = L1[i], L[i+2, i] = L2[i], L[i+3, i] = L3[i], D[i] = diag[i]
  const diag = new Float64Array(n);
  const L1 = new Float64Array(n);
  const L2 = new Float64Array(n);
  const L3 = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    let sumDiag = d0[i];
    if (i >= 1) sumDiag -= L1[i - 1] * L1[i - 1] * diag[i - 1];
    if (i >= 2) sumDiag -= L2[i - 2] * L2[i - 2] * diag[i - 2];
    if (i >= 3) sumDiag -= L3[i - 3] * L3[i - 3] * diag[i - 3];
    const pivot = Math.max(1e-10, sumDiag);
    diag[i] = pivot;
    const invPivot = 1.0 / pivot;

    if (i + 1 < n) {
      let s1 = d1[i];
      if (i >= 1) s1 -= L2[i - 1] * L1[i - 1] * diag[i - 1];
      if (i >= 2) s1 -= L3[i - 2] * L2[i - 2] * diag[i - 2];
      L1[i] = s1 * invPivot;
    }
    if (i + 2 < n) {
      let s2 = d2[i];
      if (i >= 1) s2 -= L3[i - 1] * L1[i - 1] * diag[i - 1];
      L2[i] = s2 * invPivot;
    }
    if (i + 3 < n) {
      L3[i] = d3[i] * invPivot;
    }
  }

  // Forward substitution: L y = raw
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let val = raw[i];
    if (i >= 1) val -= L1[i - 1] * y[i - 1];
    if (i >= 2) val -= L2[i - 2] * y[i - 2];
    if (i >= 3) val -= L3[i - 3] * y[i - 3];
    y[i] = val;
  }

  // Diagonal scaling: z = D^-1 y
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    z[i] = y[i] / diag[i];
  }

  // Backward substitution: L^T x = z
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let val = z[i];
    if (i + 1 < n) val -= L1[i] * x[i + 1];
    if (i + 2 < n) val -= L2[i] * x[i + 2];
    if (i + 3 < n) val -= L3[i] * x[i + 3];
    x[i] = val;
  }

  return Array.from(x);
}

// ============================================================================
// 3. EXACT 4-CORNER INSCRIBED BORDER-SAFE ZOOM & TRAJECTORY BUILDER
// ============================================================================

/**
 * Computes the EXACT minimum magnification `z >= 1.0` needed for the exact cinema stabilization
 * warp order `scale(z) -> rotate(angleRad) -> translate(txNorm, tyNorm)` so that ZERO uncovered
 * or black pixels appear at any of the 4 viewport corners.
 */
export function computeBorderSafeInscribedZoom(
  txNorm: number,
  tyNorm: number,
  angleRad: number,
  viewportAspect = 9 / 16,
  availXFactor = 1.0,
  availYFactor = 1.0,
): number {
  const aspect = Math.max(0.25, Math.min(4.0, viewportAspect));
  const ax = Math.max(1.0, availXFactor);
  const ay = Math.max(1.0, availYFactor);
  const halfW = 0.5 * aspect;
  const halfH = 0.5;
  const absSx = Math.abs(txNorm * aspect);
  const absSy = Math.abs(tyNorm);
  const absCos = Math.abs(Math.cos(angleRad));
  const absSin = Math.abs(Math.sin(angleRad));

  const availHalfW = halfW * ax - absSx;
  const availHalfH = halfH * ay - absSy;
  if (availHalfW <= 1e-5 || availHalfH <= 1e-5) {
    return 10.0;
  }

  const rotHalfW = halfW * absCos + halfH * absSin;
  const rotHalfH = halfW * absSin + halfH * absCos;
  return Math.max(1.0, rotHalfW / availHalfW, rotHalfH / availHalfH);
}

/**
 * Scales down `(txNorm, tyNorm, angleRad)` smoothly if the required border-safe zoom would exceed
 * `maxZoom`, preserving 100% zero-black-border safety while preventing sudden hard-clipping thumps.
 */
function softClampTransformToMaxZoom(
  txNorm: number,
  tyNorm: number,
  angleRad: number,
  maxZoom: number,
  viewportAspect: number,
  availXFactor: number,
  availYFactor: number,
): { txNorm: number; tyNorm: number; angleRad: number; requiredZoom: number } {
  const rawReq = computeBorderSafeInscribedZoom(
    txNorm,
    tyNorm,
    angleRad,
    viewportAspect,
    availXFactor,
    availYFactor,
  );
  if (rawReq <= maxZoom) {
    return { txNorm, tyNorm, angleRad, requiredZoom: rawReq };
  }

  // Binary search exact largest k in [0, 1] such that requiredZoom(k * transform) <= maxZoom
  let lo = 0;
  let hi = 1;
  for (let it = 0; it < 14; it++) {
    const mid = 0.5 * (lo + hi);
    const z = computeBorderSafeInscribedZoom(
      txNorm * mid,
      tyNorm * mid,
      angleRad * mid,
      viewportAspect,
      availXFactor,
      availYFactor,
    );
    if (z <= maxZoom) lo = mid;
    else hi = mid;
  }

  // Soft-knee attenuation slightly below hard ceiling so rapid shake spikes feel velvety, not clipped
  const k = lo * 0.985;
  const fTx = txNorm * k;
  const fTy = tyNorm * k;
  const fAng = angleRad * k;
  return {
    txNorm: fTx,
    tyNorm: fTy,
    angleRad: fAng,
    requiredZoom: computeBorderSafeInscribedZoom(
      fTx,
      fTy,
      fAng,
      viewportAspect,
      availXFactor,
      availYFactor,
    ),
  };
}

/**
 * Computes a silky smooth dynamic zoom envelope that stays strictly `>= requiredZoom[i]` on every frame
 * (0% black borders guaranteed!) while gently zooming back out during steady stretches.
 */
function buildSmoothSafeZoomEnvelope(
  requiredZooms: ReadonlyArray<number>,
  maxZoom: number,
  adaptiveZoom: boolean,
  fps: number,
): number[] {
  const n = requiredZooms.length;
  if (n === 0) return [];
  const safetyPad = 1.004;

  if (!adaptiveZoom) {
    let peak = 1.0;
    for (let i = 0; i < n; i++) {
      if (requiredZooms[i] > peak) peak = requiredZooms[i];
    }
    const locked = Math.min(maxZoom + 0.006, Math.max(1.0, peak * safetyPad));
    return new Array<number>(n).fill(locked);
  }

  // Forward + backward bounded-slew upper envelope (~1.6% zoom per second release speed)
  const maxStepPerFrame = Math.max(0.0008, 0.022 / Math.max(5, fps));
  const fwd = new Float64Array(n);
  fwd[0] = requiredZooms[0] * safetyPad;
  for (let i = 1; i < n; i++) {
    fwd[i] = Math.max(requiredZooms[i] * safetyPad, fwd[i - 1] - maxStepPerFrame);
  }
  const env = new Float64Array(n);
  env[n - 1] = fwd[n - 1];
  for (let i = n - 2; i >= 0; i--) {
    env[i] = Math.max(fwd[i], env[i + 1] - maxStepPerFrame);
  }

  // Mild zero-phase smoothing then strict lower-bound clamp against requiredZooms * safetyPad
  const smoothed = solveMinimumJerkCameraPath(Array.from(env), {
    lambda1: 0,
    lambda2: Math.pow(Math.max(5, fps) / 10, 4) * 3.5,
    lambda3: 0,
  });

  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const floor = requiredZooms[i] * safetyPad;
    out[i] = Math.min(maxZoom + 0.008, Math.max(floor, smoothed[i]));
  }
  return out;
}

/** Measures high-frequency second-difference jitter RMS of a 1D signal. */
function measureHighFreqJitterRms(series: ReadonlyArray<number>): number {
  if (series.length < 3) return 0;
  let sumSq = 0;
  let count = 0;
  for (let i = 1; i < series.length - 1; i++) {
    const accel = series[i + 1] - 2 * series[i] + series[i - 1];
    sumSq += accel * accel;
    count++;
  }
  return Math.sqrt(sumSq / Math.max(1, count));
}

/**
 * Measures peak periodic oscillation amplitude in the human walking cadence band (1.4–2.65 Hz)
 * on the linearly detrended vertical camera trajectory via exact multi-frequency DFT projection.
 */
function measureWalkingCadenceAmplitude(
  series: ReadonlyArray<number>,
  timesSec: ReadonlyArray<number>,
): number {
  const n = series.length;
  if (n < 8 || timesSec.length < n) return 0;
  const t0 = timesSec[0];
  const dur = timesSec[n - 1] - t0;
  if (dur < 0.75) return 0;

  // Remove linear vertical tilt trend first so slow tilt doesn't leak into 1.4..2.65 Hz band
  const slope = (series[n - 1] - series[0]) / dur;
  const detrended = new Float64Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) {
    const v = series[i] - (series[0] + slope * (timesSec[i] - t0));
    detrended[i] = v;
    mean += v;
  }
  mean /= n;
  for (let i = 0; i < n; i++) detrended[i] -= mean;

  const freqs = [1.4, 1.65, 1.9, 2.05, 2.25, 2.5];
  let maxAmp = 0;
  for (const f of freqs) {
    const w = 2 * Math.PI * f;
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i++) {
      const ph = w * (timesSec[i] - t0);
      re += detrended[i] * Math.cos(ph);
      im += detrended[i] * Math.sin(ph);
    }
    const amp = (2 * Math.hypot(re, im)) / n;
    if (amp > maxAmp) maxAmp = amp;
  }
  return maxAmp;
}

function downsampleForSparkline(series: ReadonlyArray<number>, targetLen = 32): number[] {
  const n = series.length;
  if (n === 0) return [];
  if (n <= targetLen) return series.map((v) => Number(v.toFixed(5)));
  const out: number[] = [];
  for (let i = 0; i < targetLen; i++) {
    const pos = (i / (targetLen - 1)) * (n - 1);
    const i0 = Math.floor(pos);
    const i1 = Math.min(n - 1, i0 + 1);
    const f = pos - i0;
    const v = series[i0] * (1 - f) + series[i1] * f;
    out.push(Number(v.toFixed(5)));
  }
  return out;
}

/**
 * Resolves mode-specific FPS-invariant variational weights for the Minimum-Jerk Camera Path Solver.
 */
function resolvePathWeightsForMode(
  mode: VideoStabilizationMode,
  fps: number,
  strength: number,
  axis: "xy" | "roll" | "scale",
  horizonLock: boolean,
): PathSmoothingWeights {
  const fRatio = Math.max(0.5, fps / 15);
  const f2 = fRatio * fRatio;
  const f4 = f2 * f2;
  const f6 = f4 * f2;
  const s = clamp(strength, 0.25, 1.0);

  if (mode === "off") return { lambda1: 0, lambda2: 0, lambda3: 0 };

  if (mode === "tripod_lock") {
    // Strong 1st-derivative anchor locks camera like a heavy carbon tripod
    const l1Base = axis === "roll" ? (horizonLock ? 950 : 0) : axis === "scale" ? 380 : 620;
    const l2Base = axis === "roll" ? (horizonLock ? 1800 : 0) : 1400;
    return {
      lambda1: l1Base * s * f2,
      lambda2: l2Base * s * f4,
      lambda3: 180 * s * f6,
    };
  }

  if (mode === "cinema_pro") {
    if (axis === "roll") {
      return horizonLock
        ? { lambda1: 55 * s * f2, lambda2: 520 * s * f4, lambda3: 240 * s * f6 }
        : { lambda1: 0, lambda2: 0, lambda3: 0 };
    }
    if (axis === "scale") {
      return { lambda1: 25 * s * f2, lambda2: 220 * s * f4, lambda3: 80 * s * f6 };
    }
    // Zero l1 on XY preserves intentional pans & curved car walkarounds with 0ms lag while
    // crushing 1.5-6Hz walking steps & hand tremor without slamming into the crop limit!
    return {
      lambda1: 0,
      lambda2: 195 * s * s * f4,
      lambda3: 320 * s * s * f6,
    };
  }

  if (mode === "gimbal") {
    if (axis === "roll") {
      return horizonLock
        ? { lambda1: 28 * s * f2, lambda2: 320 * s * f4, lambda3: 120 * s * f6 }
        : { lambda1: 0, lambda2: 0, lambda3: 0 };
    }
    if (axis === "scale") {
      return { lambda1: 12 * s * f2, lambda2: 120 * s * f4, lambda3: 40 * s * f6 };
    }
    return {
      lambda1: 0,
      lambda2: 115 * s * s * f4,
      lambda3: 150 * s * s * f6,
    };
  }

  // "smooth"
  if (axis === "roll") {
    return horizonLock
      ? { lambda1: 12 * s * f2, lambda2: 180 * s * f4, lambda3: 45 * s * f6 }
      : { lambda1: 0, lambda2: 0, lambda3: 0 };
  }
  if (axis === "scale") {
    return { lambda1: 5 * s * f2, lambda2: 60 * s * f4, lambda3: 0 };
  }
  return {
    lambda1: 0,
    lambda2: 68 * s * s * f4,
    lambda3: 75 * s * s * f6,
  };
}

/**
 * Builds a complete, border-safe, sub-pixel 4-DOF stabilization trajectory & telemetry report
 * from measured inter-frame `FramePairMotion` samples.
 */
export function buildStabilizationTrajectoryFromMotions(params: {
  timesSec: ReadonlyArray<number>;
  pairMotions: ReadonlyArray<FramePairMotion>;
  analysisWidth: number;
  analysisHeight: number;
  srcWidth: number;
  srcHeight: number;
  options: ProStabilizerOptions;
}): ClipStabilizationTrajectory {
  const {
    timesSec,
    pairMotions,
    analysisWidth,
    analysisHeight,
    srcWidth,
    srcHeight,
    options,
  } = params;
  const n = timesSec.length;
  const mode = options.mode;
  const viewportAspect = options.viewportAspect ?? 9 / 16;
  const startSec = n > 0 ? timesSec[0] : 0;
  const endSec = n > 0 ? timesSec[n - 1] : 0;
  const effectiveFps =
    n >= 2 && endSec > startSec ? (n - 1) / Math.max(0.05, endSec - startSec) : 15;

  const zeroTelemetry: StabilizationTelemetry = {
    mode,
    analyzedFrames: n,
    effectiveFps: Number(effectiveFps.toFixed(1)),
    rawShakeRmsPct: 0,
    stabilizedShakeRmsPct: 0,
    shakeReductionPct: 0,
    maxRollCorrectionDeg: 0,
    avgCropPct: 0,
    maxCropUsedPct: 0,
    trackingConfidence: 1,
    walkingBounceSuppressed: false,
    sparklineRawY: [],
    sparklineSmoothY: [],
    sparklineRawX: [],
    sparklineSmoothX: [],
  };

  if (mode === "off" || n < 3 || pairMotions.length < n - 1) {
    return {
      mode,
      srcWidth,
      srcHeight,
      viewportAspect,
      startSec,
      endSec,
      keyframes: timesSec.map((tSec) => ({
        tSec,
        txNorm: 0,
        tyNorm: 0,
        angleRad: 0,
        zoom: 1,
      })),
      telemetry: zeroTelemetry,
      postWarpClarityBoost: 0,
    };
  }

  const strength = clamp(options.strength ?? 0.88, 0.25, 1.0);
  const horizonLock = options.horizonLock !== false;
  const maxCropPct = clamp(
    options.maxCropPct ?? (options.hasHumanSpeech ? 8 : 11),
    4,
    options.hasHumanSpeech ? 12 : 18,
  );
  const adaptiveZoom = options.adaptiveZoom !== false;
  const rollingShutterFix = options.rollingShutterFix !== false;

  // Compute free source margin when cropping 16:9 horizontal -> 9:16 vertical!
  // In `blur_bg` (fit-to-width contain), the FULL source width is displayed with ZERO extra horizontal margin.
  const isBlurBgContain = options.framingMode === "blur_bg";
  const srcAspect = Math.max(0.25, srcWidth / Math.max(1, srcHeight));
  const defaultAvailX =
    !isBlurBgContain && srcAspect > viewportAspect * 1.08
      ? Math.min(1.42, 1.0 + (srcAspect / viewportAspect - 1.0) * 0.35)
      : 1.0;
  const availXFactor = Math.max(1.0, options.availXFactor ?? defaultAvailX);
  const availYFactor = Math.max(1.0, options.availYFactor ?? 1.0);

  // Convert pixel deltas into normalized viewport coordinates!
  // In `blur_bg` mode, the full source frame width/height maps 1:1 to the fitted frame;
  // in `smart_crop` cover mode, 1 unit of viewport height corresponds to `baseAnaH` and 1 unit of width to `baseAnaW`.
  let baseAnaW: number;
  let baseAnaH: number;
  if (isBlurBgContain) {
    baseAnaW = analysisWidth;
    baseAnaH = analysisHeight;
  } else if (analysisWidth / Math.max(1, analysisHeight) >= viewportAspect) {
    baseAnaH = analysisHeight;
    baseAnaW = analysisHeight * viewportAspect;
  } else {
    baseAnaW = analysisWidth;
    baseAnaH = analysisWidth / viewportAspect;
  }

  // Integrate cumulative camera pose `C[t] = C[t-1] - apparentSceneDelta[t]`
  // (Sign verified: camera shakes RIGHT +dx -> scene shifts LEFT -dx -> C_x increases by +dx ->
  //  correction +(C_x - P_x) shifts rendered frame RIGHT to cancel the shake!)
  const rawStepX = new Array<number>(n - 1);
  const rawStepY = new Array<number>(n - 1);
  const rawStepTheta = new Array<number>(n - 1);
  let confSum = 0;
  let jelloSum = 0;

  for (let i = 1; i < n; i++) {
    const m = pairMotions[i - 1];
    const conf = clamp(m?.confidence ?? 0, 0, 1);
    confSum += conf;
    // Dampen untrusted low-texture jumps smoothly so blurry/dark frames never inject phantom wobble
    const trust = conf >= 0.32 ? 1.0 : conf / 0.32;
    rawStepX[i - 1] = clamp(-(m.dx / Math.max(8, baseAnaW)) * trust, -0.14, 0.14);
    rawStepY[i - 1] = clamp(-(m.dy / Math.max(8, baseAnaH)) * trust, -0.14, 0.14);
    rawStepTheta[i - 1] = clamp(-m.dThetaRad * trust, -0.035, 0.035);
    jelloSum += Math.abs(m.rollingShutterSkewPx || 0);
  }
  const avgConfidence = confSum / Math.max(1, n - 1);

  // Guard against isolated 1-frame motion-blur/saturation glitches that could otherwise create rubber-band swings
  const camX = new Array<number>(n).fill(0);
  const camY = new Array<number>(n).fill(0);
  const camTheta = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    let sx = rawStepX[i - 1];
    let sy = rawStepY[i - 1];
    const st = rawStepTheta[i - 1];
    const conf = clamp(pairMotions[i - 1]?.confidence ?? 0, 0, 1);
    if (conf < 0.45 && n >= 4) {
      const nbX =
        i === 1
          ? rawStepX[1]
          : i === n - 1
            ? rawStepX[n - 3]
            : 0.5 * (rawStepX[i - 2] + rawStepX[i]);
      const nbY =
        i === 1
          ? rawStepY[1]
          : i === n - 1
            ? rawStepY[n - 3]
            : 0.5 * (rawStepY[i - 2] + rawStepY[i]);
      const blend = clamp(conf / 0.45, 0, 1);
      sx = nbX * (1 - blend) + sx * blend;
      sy = nbY * (1 - blend) + sy * blend;
    }
    camX[i] = camX[i - 1] + sx;
    camY[i] = camY[i - 1] + sy;
    camTheta[i] = camTheta[i - 1] + st;
  }

  // Detect walking-cadence vertical oscillation (~1.4..2.65 Hz vertical bounce via spectral DFT)
  const rawJitterY = measureHighFreqJitterRms(camY);
  const rawJitterX = measureHighFreqJitterRms(camX);
  const walkingAmpY = measureWalkingCadenceAmplitude(camY, timesSec);
  const walkingBounceDetected = walkingAmpY >= 0.0075;

  // Attenuate stabilization gracefully only when overall clip tracking confidence is very poor
  const effectiveStrength =
    avgConfidence >= 0.28 ? strength : strength * clamp(avgConfidence / 0.28, 0.15, 1.0);

  // Solve globally optimal Minimum-Jerk cinema paths independently on each axis
  const wXY = resolvePathWeightsForMode(mode, effectiveFps, effectiveStrength, "xy", horizonLock);
  const wY: PathSmoothingWeights =
    walkingBounceDetected && (mode === "cinema_pro" || mode === "gimbal")
      ? {
          lambda1: wXY.lambda1,
          lambda2: wXY.lambda2 * 1.45,
          lambda3: wXY.lambda3 * 1.6,
        }
      : wXY;
  const wRoll = resolvePathWeightsForMode(mode, effectiveFps, effectiveStrength, "roll", horizonLock);

  // Rolling-shutter anti-jello boost: slightly tighter jerk damping when high skew energy is detected
  const avgJelloPx = jelloSum / Math.max(1, n - 1);
  const jelloBoost = rollingShutterFix && avgJelloPx > 0.35 ? 1.25 : 1.0;

  const smoothX = solveMinimumJerkCameraPath(camX, {
    lambda1: wXY.lambda1,
    lambda2: wXY.lambda2 * jelloBoost,
    lambda3: wXY.lambda3 * jelloBoost,
  });
  const smoothY = solveMinimumJerkCameraPath(camY, {
    lambda1: wY.lambda1,
    lambda2: wY.lambda2 * jelloBoost,
    lambda3: wY.lambda3 * jelloBoost,
  });
  const smoothTheta = horizonLock
    ? solveMinimumJerkCameraPath(camTheta, wRoll)
    : [...camTheta];

  // Maximum permissible magnification from user's `maxCropPct`
  const maxZoom = 1 / Math.max(0.75, 1 - maxCropPct / 100);
  const maxRollDeg = options.hasHumanSpeech
    ? 2.5
    : mode === "cinema_pro" || mode === "tripod_lock"
      ? 4.2
      : 3.2;
  const maxRollRad = (maxRollDeg * Math.PI) / 180;

  const rawTx = new Array<number>(n);
  const rawTy = new Array<number>(n);
  const rawAngle = new Array<number>(n);
  const requiredZooms = new Array<number>(n);
  const actualEffectiveX = new Array<number>(n);
  const actualEffectiveY = new Array<number>(n);

  let maxRollCorrRad = 0;

  for (let i = 0; i < n; i++) {
    // Blending raw correction by effective strength (zero noisy scale-pumping!)
    const corrX = (camX[i] - smoothX[i]) * effectiveStrength;
    const corrY = (camY[i] - smoothY[i]) * effectiveStrength;
    const corrAngle = horizonLock
      ? clamp((camTheta[i] - smoothTheta[i]) * effectiveStrength, -maxRollRad, maxRollRad)
      : 0;

    const clamped = softClampTransformToMaxZoom(
      corrX,
      corrY,
      corrAngle,
      maxZoom,
      viewportAspect,
      availXFactor,
      availYFactor,
    );

    rawTx[i] = clamped.txNorm;
    rawTy[i] = clamped.tyNorm;
    rawAngle[i] = clamped.angleRad;
    requiredZooms[i] = Math.min(maxZoom, Math.max(1.0, clamped.requiredZoom));

    if (Math.abs(clamped.angleRad) > maxRollCorrRad) {
      maxRollCorrRad = Math.abs(clamped.angleRad);
    }

    // Resulting camera position after applying clamped stabilization correction
    actualEffectiveX[i] = camX[i] - clamped.txNorm;
    actualEffectiveY[i] = camY[i] - clamped.tyNorm;
  }

  const safeZooms = buildSmoothSafeZoomEnvelope(requiredZooms, maxZoom, adaptiveZoom, effectiveFps);

  const keyframes: StabilizedKeyframeTransform[] = new Array(n);
  let cropSum = 0;
  let cropMax = 0;
  for (let i = 0; i < n; i++) {
    const z = safeZooms[i];
    const cropPct = Math.max(0, (1 - 1 / Math.max(1, z)) * 100);
    cropSum += cropPct;
    if (cropPct > cropMax) cropMax = cropPct;
    const iPrev = Math.max(0, i - 1);
    const iNext = Math.min(n - 1, i + 1);
    const dtVel = Math.max(1e-3, timesSec[iNext] - timesSec[iPrev]);
    const velXNormPerSec = (actualEffectiveX[iNext] - actualEffectiveX[iPrev]) / dtVel;
    const velYNormPerSec = (actualEffectiveY[iNext] - actualEffectiveY[iPrev]) / dtVel;
    keyframes[i] = {
      tSec: timesSec[i],
      txNorm: rawTx[i],
      tyNorm: rawTy[i],
      angleRad: rawAngle[i],
      zoom: z,
      velXNormPerSec,
      velYNormPerSec,
    };
  }

  // Real measured high-frequency shake reduction!
  const rawCombinedRms = Math.hypot(rawJitterX, rawJitterY);
  const stabCombinedRms = Math.hypot(
    measureHighFreqJitterRms(actualEffectiveX),
    measureHighFreqJitterRms(actualEffectiveY),
  );
  const reductionPct =
    rawCombinedRms > 1e-5
      ? clamp((1 - stabCombinedRms / rawCombinedRms) * 100, 0, 99)
      : 0;

  return {
    mode,
    srcWidth,
    srcHeight,
    viewportAspect,
    framingMode: options.framingMode,
    availXFactor,
    availYFactor,
    startSec,
    endSec,
    keyframes,
    telemetry: {
      mode,
      analyzedFrames: n,
      effectiveFps: Number(effectiveFps.toFixed(1)),
      rawShakeRmsPct: Number((rawCombinedRms * 100).toFixed(3)),
      stabilizedShakeRmsPct: Number((stabCombinedRms * 100).toFixed(3)),
      shakeReductionPct: Math.round(reductionPct),
      maxRollCorrectionDeg: Number(((maxRollCorrRad * 180) / Math.PI).toFixed(2)),
      avgCropPct: Number((cropSum / Math.max(1, n)).toFixed(1)),
      maxCropUsedPct: Number(cropMax.toFixed(1)),
      trackingConfidence: Number(avgConfidence.toFixed(2)),
      walkingBounceSuppressed: walkingBounceDetected && reductionPct >= 35,
      sparklineRawY: downsampleForSparkline(camY, 36),
      sparklineSmoothY: downsampleForSparkline(actualEffectiveY, 36),
      sparklineRawX: downsampleForSparkline(camX, 36),
      sparklineSmoothX: downsampleForSparkline(actualEffectiveX, 36),
    },
    postWarpClarityBoost: rollingShutterFix && cropMax > 0.5 ? clamp(cropMax * 0.008, 0.03, 0.09) : 0,
  };
}

// ============================================================================
// 4. ZERO-OVERSHOOT MONOTONE PCHIP HERMITE INTERPOLATOR (60 FPS & SLOW-MO)
// ============================================================================

/**
 * Fritsch-Carlson Monotone Cubic Hermite interpolation (PCHIP):
 * Guaranteed C^1-smooth AND strictly bounded between [min(p1, p2), max(p1, p2)] with ZERO
 * cubic overshoot or rebound ringing on sharp handheld jolts.
 */
function monotoneHermite(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const d0 = p1 - p0;
  const d1 = p2 - p1;
  const d2 = p3 - p2;
  const m1 = d0 * d1 > 0 ? (2 * d0 * d1) / (d0 + d1) : 0;
  const m2 = d1 * d2 > 0 ? (2 * d1 * d2) / (d1 + d2) : 0;
  const u2 = u * u;
  const u3 = u2 * u;
  return (
    (2 * u3 - 3 * u2 + 1) * p1 +
    (u3 - 2 * u2 + u) * m1 +
    (-2 * u3 + 3 * u2) * p2 +
    (u3 - u2) * m2
  );
}

/**
 * Evaluates the exact border-safe stabilized frame transform `(txNorm, tyNorm, angleRad, zoom)`
 * at ANY arbitrary source timestamp `srcSec` (e.g. 60 FPS or 0.35× Slow-Mo) via zero-overshoot
 * Fritsch-Carlson Monotone Cubic Hermite interpolation with exact border safety.
 */
export function sampleStabilizedFrameTransform(
  trajectory: ClipStabilizationTrajectory | null | undefined,
  srcSec: number,
): StabilizedKeyframeTransform {
  if (!trajectory || trajectory.mode === "off" || trajectory.keyframes.length === 0) {
    return { tSec: srcSec, txNorm: 0, tyNorm: 0, angleRad: 0, zoom: 1, velXNormPerSec: 0, velYNormPerSec: 0 };
  }
  const kfs = trajectory.keyframes;
  const n = kfs.length;
  if (n === 1 || srcSec <= kfs[0].tSec) return { ...kfs[0], tSec: srcSec };
  if (srcSec >= kfs[n - 1].tSec) return { ...kfs[n - 1], tSec: srcSec };

  // Binary search interval [lo, lo+1]
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (kfs[mid].tSec <= srcSec) lo = mid;
    else hi = mid;
  }

  const k1 = kfs[lo];
  const k2 = kfs[hi];
  const span = Math.max(1e-6, k2.tSec - k1.tSec);
  const u = clamp((srcSec - k1.tSec) / span, 0, 1);

  const k0 = kfs[Math.max(0, lo - 1)];
  const k3 = kfs[Math.min(n - 1, hi + 1)];

  const txNorm = monotoneHermite(k0.txNorm, k1.txNorm, k2.txNorm, k3.txNorm, u);
  const tyNorm = monotoneHermite(k0.tyNorm, k1.tyNorm, k2.tyNorm, k3.tyNorm, u);
  const angleRad = monotoneHermite(k0.angleRad, k1.angleRad, k2.angleRad, k3.angleRad, u);
  const interpZoom = k1.zoom + (k2.zoom - k1.zoom) * u;
  const velXNormPerSec =
    (k1.velXNormPerSec ?? 0) + ((k2.velXNormPerSec ?? 0) - (k1.velXNormPerSec ?? 0)) * u;
  const velYNormPerSec =
    (k1.velYNormPerSec ?? 0) + ((k2.velYNormPerSec ?? 0) - (k1.velYNormPerSec ?? 0)) * u;
  const minSafeZoom =
    computeBorderSafeInscribedZoom(
      txNorm,
      tyNorm,
      angleRad,
      trajectory.viewportAspect,
      trajectory.availXFactor ?? 1.0,
      trajectory.availYFactor ?? 1.0,
    ) * 1.002;

  return {
    tSec: srcSec,
    txNorm,
    tyNorm,
    angleRad,
    zoom: Math.max(1.0, interpZoom, minSafeZoom),
    velXNormPerSec,
    velYNormPerSec,
  };
}

// ============================================================================
// 5. SERVER / CLOUD FFMPEG VIDSTAB `.TRF` OUTLIER SANITIZER & ADAPTIVE BUILDER
// ============================================================================

interface TrfLocalMotion {
  dx: number;
  dy: number;
  fx: number;
  fy: number;
  size: number;
  contrast: number;
  match: number;
  rawToken: string;
}

const LM_TOKEN_REGEX =
  /\(LM\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\)/g;

/**
 * Parses FFmpeg `vidstabdetect` Pass-1 `.trf` file, prunes moving-object / glossy-reflection
 * outlier local motion vectors `(LM ...)` via MAD + match-quality filtering, writes back a
 * pristine `VID.STAB 1` `.trf` file, and extracts exact shake/drift telemetry for Pass-2 auto-tuning.
 */
export function sanitizeAndAnalyzeVidstabTrf(
  trfContent: string,
  frameWidth = 1080,
  frameHeight = 1920,
): VidstabTrfAnalysis {
  const lines = trfContent.split(/\r?\n/);
  const outLines: string[] = [];

  let frameCount = 0;
  let totalLocalMotions = 0;
  let outliersRemoved = 0;

  const frameMedDx: number[] = [];
  const frameMedDy: number[] = [];
  let cumX = 0;
  let cumY = 0;
  let maxDrift = 0;
  let maxStep = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("Frame ")) {
      outLines.push(line);
      continue;
    }

    const headerMatch = /^Frame\s+(\d+)\s+\(List\s+(-?\d+)\s+\[(.*)\]\)$/.exec(trimmed);
    if (!headerMatch) {
      outLines.push(line);
      continue;
    }

    frameCount++;
    const frameNum = headerMatch[1];
    const body = headerMatch[3];
    const motions: TrfLocalMotion[] = [];
    LM_TOKEN_REGEX.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LM_TOKEN_REGEX.exec(body)) !== null) {
      motions.push({
        dx: Number(m[1]),
        dy: Number(m[2]),
        fx: Number(m[3]),
        fy: Number(m[4]),
        size: Number(m[5]),
        contrast: Number(m[6]),
        match: Number(m[7]),
        rawToken: m[0],
      });
    }

    totalLocalMotions += motions.length;
    if (motions.length === 0) {
      outLines.push(line);
      continue;
    }

    const medDx = medianOf(motions.map((v) => v.dx));
    const medDy = medianOf(motions.map((v) => v.dy));
    let kept = motions;

    // Robust MAD + match-error outlier rejection (strips passing traffic & moving paint glare!)
    if (motions.length >= 8) {
      const dists = motions.map((v) => Math.hypot(v.dx - medDx, v.dy - medDy));
      const mad = Math.max(1.2, 1.4826 * medianOf(dists));
      const medMatch = Math.max(0.35, medianOf(motions.map((v) => v.match)));
      const distThresh = Math.max(4.0, mad * 3.1);
      const matchThresh = Math.max(2.5, medMatch * 3.8);

      const filtered = motions.filter((v, idx) => dists[idx] <= distThresh && v.match <= matchThresh);
      if (filtered.length >= 6) {
        outliersRemoved += motions.length - filtered.length;
        kept = filtered;
      }
    }

    const cleanDx = medianOf(kept.map((v) => v.dx));
    const cleanDy = medianOf(kept.map((v) => v.dy));
    frameMedDx.push(cleanDx);
    frameMedDy.push(cleanDy);

    const stepMag = Math.hypot(cleanDx, cleanDy);
    if (stepMag > maxStep) maxStep = stepMag;
    cumX += cleanDx;
    cumY += cleanDy;
    const drift = Math.hypot(cumX, cumY);
    if (drift > maxDrift) maxDrift = drift;

    outLines.push(`Frame ${frameNum} (List ${kept.length} [${kept.map((v) => v.rawToken).join(",")}])`);
  }

  // Measure high-frequency shake acceleration RMS from clean inter-frame deltas
  let hfSumSq = 0;
  let hfCount = 0;
  let peakShakePx = 0;
  for (let i = 1; i < frameMedDx.length; i++) {
    const ddx = frameMedDx[i] - frameMedDx[i - 1];
    const ddy = frameMedDy[i] - frameMedDy[i - 1];
    const mag = Math.hypot(ddx, ddy);
    if (mag > peakShakePx) peakShakePx = mag;
    hfSumSq += mag * mag;
    hfCount++;
  }
  const rawShakeRmsPx = Math.sqrt(hfSumSq / Math.max(1, hfCount));
  const minDim = Math.max(320, Math.min(frameWidth, frameHeight));
  const isMostlyStatic = maxDrift < minDim * 0.085 && maxStep < minDim * 0.03;

  // Estimate expected reduction based on shake energy
  const estimatedReductionPct =
    rawShakeRmsPx < 0.25 ? 0 : Math.round(clamp(72 + Math.min(24, rawShakeRmsPx * 4.5), 65, 96));

  return {
    sanitizedTrf: outLines.join("\n"),
    frameCount,
    totalLocalMotions,
    outliersRemoved,
    rawShakeRmsPx: Number(rawShakeRmsPx.toFixed(2)),
    peakShakePx: Number(peakShakePx.toFixed(2)),
    totalDriftPx: Number(maxDrift.toFixed(1)),
    maxStepPx: Number(maxStep.toFixed(1)),
    isMostlyStatic,
    estimatedReductionPct,
  };
}

/**
 * Builds Pass-1 FFmpeg `vidstabdetect` filter arguments tuned for maximum accuracy on handheld
 * dealership car clips (supports all 5 modes + tripod reference frame when static).
 */
export function buildServerVidstabDetectOptions(
  proEditRaw: Partial<ProEditConfig> | null | undefined,
  escapedTrfPath: string,
  options?: { useTripodRef?: boolean },
): string | null {
  const cfg = normalizeProEditConfig(proEditRaw);
  if (cfg.stabilizationMode === "off") return null;

  let shakiness = 6;
  let accuracy = 12;
  let stepsize = 6;
  let mincontrast = 0.24;

  switch (cfg.stabilizationMode) {
    case "smooth":
      shakiness = 6;
      accuracy = 12;
      stepsize = 8;
      mincontrast = 0.26;
      break;
    case "gimbal":
      shakiness = 8;
      accuracy = 15;
      stepsize = 6;
      mincontrast = 0.24;
      break;
    case "cinema_pro":
      shakiness = 10;
      accuracy = 15;
      stepsize = 4;
      mincontrast = 0.2;
      break;
    case "tripod_lock":
      shakiness = 9;
      accuracy = 15;
      stepsize = 4;
      mincontrast = 0.2;
      break;
  }

  const tripodOpt = options?.useTripodRef ? ":tripod=1" : "";
  return `shakiness=${shakiness}:accuracy=${accuracy}:stepsize=${stepsize}:mincontrast=${mincontrast.toFixed(2)}${tripodOpt}:result='${escapedTrfPath}'`;
}

/**
 * Builds the FPS-aware, `.trf`-calibrated Pass-2 FFmpeg `vidstabtransform` filter chain
 * (plus optional subtle post-warp anti-softness CAS/unsharp restoration).
 */
export function buildServerVidstabTransformFilter(params: {
  proEdit: Partial<ProEditConfig> | null | undefined;
  escapedTrfPath: string;
  sourceFps: number;
  frameWidth: number;
  frameHeight: number;
  trfAnalysis?: VidstabTrfAnalysis | null;
  usedTripodDetect?: boolean;
  hasHumanSpeech?: boolean;
  hasCas?: boolean;
  /** When true (e.g. color grading already applies CAS sharpening after scaling), skip redundant pre-scale unsharp/CAS to prevent ringing halos. */
  skipPostSharpen?: boolean;
}): {
  filterPrefix: string;
  smoothingFrames: number;
  usedTripodLock: boolean;
  labelBg: string;
} {
  const cfg = normalizeProEditConfig(params.proEdit);
  if (cfg.stabilizationMode === "off") {
    return { filterPrefix: "", smoothingFrames: 0, usedTripodLock: false, labelBg: "" };
  }

  // Zero-Loss Steady-Clip Passthrough:
  // If Pass-1 optical analysis proves the clip is already rock-steady (e.g. DJI gimbal, tripod,
  // or static showcase with < 0.35px RMS jitter and < 1.2px peak), bypass `vidstabtransform`
  // completely to preserve 100% native pixel sharpness (0% crop, zero bicubic resampling loss)
  // and eliminate redundant CPU warp overhead.
  if (
    params.trfAnalysis &&
    params.trfAnalysis.frameCount >= 8 &&
    params.trfAnalysis.rawShakeRmsPx < 0.35 &&
    params.trfAnalysis.peakShakePx < 1.2 &&
    params.trfAnalysis.maxStepPx < 1.5
  ) {
    return {
      filterPrefix: "",
      smoothingFrames: 0,
      usedTripodLock: false,
      labelBg: "Стабилен 1:1",
    };
  }

  const fps = clamp(Number.isFinite(params.sourceFps) && params.sourceFps > 5 ? params.sourceFps : 30, 12, 120);
  const strength = cfg.stabilizationStrength;
  const maxCropPct = clamp(
    cfg.stabilizationMaxCropPct,
    4,
    params.hasHumanSpeech ? 12 : 18,
  );
  const minDim = Math.max(360, Math.min(params.frameWidth || 1080, params.frameHeight || 1920));

  // Scale smoothing window in FRAMES directly to source FPS so 60fps gets true physical smoothing duration!
  const baseWindowSec =
    cfg.stabilizationMode === "smooth"
      ? 0.42
      : cfg.stabilizationMode === "gimbal"
        ? 0.82
        : cfg.stabilizationMode === "cinema_pro"
          ? 1.18
          : 4.0;

  const isTripodMode = cfg.stabilizationMode === "tripod_lock";
  const trfFrames = params.trfAnalysis?.frameCount || 0;
  const smoothingFrames = isTripodMode
    ? clamp(Math.round(Math.max(baseWindowSec * fps, trfFrames * 1.8) * (0.65 + 0.35 * strength)), 75, 320)
    : clamp(Math.round(baseWindowSec * fps * (0.45 + 0.65 * strength)), 6, 180);

  // Max translation & rotation strictly bounded to user's crop budget & Horizon Lock setting
  const maxShiftPx = clamp(Math.round(minDim * (maxCropPct / 100) * 0.72), 16, 260);
  const maxAngleRad = cfg.stabilizationHorizonLock
    ? Number(
        clamp(
          ((params.hasHumanSpeech
            ? 4.5
            : cfg.stabilizationMode === "cinema_pro" || isTripodMode
              ? 8.0
              : 6.0) *
            Math.PI) /
            180,
          0.02,
          0.22,
        ).toFixed(4),
      )
    : 0;

  // Only pass `tripod=1` to vidstabtransform if Pass-1 detect ALSO ran with `tripod=1` (relative=0).
  // Otherwise, relative=1 with smoothing >= 1.8x clip length + optalgo=opt locks the shot rock-steady
  // like a tripod while safely staying immune to walkaround drift!
  const useTrueTripodFlag = Boolean(
    isTripodMode && params.usedTripodDetect && (!params.trfAnalysis || params.trfAnalysis.isMostlyStatic),
  );

  // In tripod_lock mode, lock zoom statically (`optzoom=1`) so there is zero zoom breathing!
  const optZoom = isTripodMode ? 1 : cfg.stabilizationAdaptiveZoom ? 2 : 1;
  const zoomSpeed =
    cfg.stabilizationMode === "cinema_pro"
      ? "0.18"
      : isTripodMode
        ? "0.12"
        : "0.25";
  const extraZoom = optZoom === 2 ? "0.5" : "1.2";
  const optAlgo = cfg.stabilizationMode === "smooth" ? "gauss" : "opt";

  const transformParts = [
    `input='${params.escapedTrfPath}'`,
    useTrueTripodFlag ? "tripod=1" : `relative=1:smoothing=${smoothingFrames}:optalgo=${optAlgo}`,
    `maxshift=${maxShiftPx}`,
    `maxangle=${maxAngleRad}`,
    "crop=keep",
    `optzoom=${optZoom}`,
    ...(optZoom === 2 ? [`zoomspeed=${zoomSpeed}`] : []),
    `zoom=${extraZoom}`,
    "interpol=bicubic",
  ];

  let filterChain = `vidstabtransform=${transformParts.join(":")}`;

  // Post-warp micro-sharpness recovery (counteracts subtle bicubic warp softening on car grilles/rims),
  // skipped cleanly when color grading already runs AMD FidelityFX CAS after scaling (zero double-sharpen halos!).
  if (cfg.stabilizationRollingShutter && !params.skipPostSharpen) {
    filterChain += params.hasCas
      ? ",cas=strength=0.18"
      : ",unsharp=3:3:0.32:3:3:0.0";
  }

  const labelBg =
    cfg.stabilizationMode === "cinema_pro"
      ? "Super Pro Lock"
      : isTripodMode
        ? "Tripod Lock"
        : cfg.stabilizationMode === "gimbal"
          ? "DJI Gimbal"
          : "Smooth Stab";

  return {
    filterPrefix: `${filterChain},`,
    smoothingFrames,
    usedTripodLock: isTripodMode,
    labelBg,
  };
}

/**
 * Fallback FFmpeg built-in `deshake` filter when a host's FFmpeg build was compiled without `libvidstab`,
 * ensuring stabilization still runs smoothly instead of silently dropping out.
 */
export function buildServerDeshakeFallbackFilter(
  proEditRaw: Partial<ProEditConfig> | null | undefined,
  frameWidth = 1080,
  frameHeight = 1920,
): string {
  const cfg = normalizeProEditConfig(proEditRaw);
  if (cfg.stabilizationMode === "off") return "";
  const minDim = Math.max(360, Math.min(frameWidth, frameHeight));
  const searchRadius = clamp(
    Math.round(minDim * (cfg.stabilizationMaxCropPct / 100) * 0.35),
    16,
    64,
  );
  const blockSize = cfg.stabilizationMode === "cinema_pro" || cfg.stabilizationMode === "tripod_lock" ? 16 : 12;
  const sharpen = cfg.stabilizationRollingShutter ? ",unsharp=3:3:0.25:3:3:0.0" : "";
  return `deshake=rx=${searchRadius}:ry=${searchRadius}:edge=mirror:blocksize=${blockSize}:contrast=105:search=exhaustive${sharpen},`;
}
