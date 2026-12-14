/**
 * IS AUTO Varna — Pro Automotive Photo Semantic Masking & Auto-Analysis Engine
 *
 * Generates multi-zone semantic alpha masks for every uploaded car photo:
 *   - R channel: Car Subject Mask (body panels, glass, rims, tires — interior-filled & edge-snapped)
 *   - G channel: Sky / Window Blowout Mask (outdoor sky or bright cabin window openings)
 *   - B channel: Ground / Asphalt / Floor Mask
 *   - A channel: Under-Car Tire & Sill Contact Shadow Mask (for 3D grounding & Virtual Studio floor shadows)
 *
 * Two-Tier Hybrid Architecture:
 *   1. Desktop Neural AI (`Xenova/segformer-b0-finetuned-ade-512-512` via `@huggingface/transformers`)
 *      extracts semantic vehicle, sky, and road/ground probabilities in a single pass.
 *   2. Instant Optical + Geodesic Flood + 3-Channel Variance-Weighted RGB Guided Filter (He et al.)
 *      provides < 30ms zero-key mobile/offline segmentation, automatically detects Exterior vs Interior
 *      cabin shots, fills windshield/window holes inside the car silhouette, and snaps every mask
 *      onto 1-pixel metal/glass edges without halos.
 */

import { isMobileConstrainedBrowser } from "./clip-analyzer";

export interface NormalizedCarBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  coverage: number;
  bottomProfileY: Float32Array; // per-column normalized bottom Y (0..1), -1 where car absent
}

export interface MaskedPhotoAutoTelemetry {
  carMedianLuma: number;
  carP10Luma: number;
  carP90Luma: number;
  skyMeanLuma: number;
  bgMeanLuma: number;
  autoExposureEv: number; // -0.30 .. +0.42 stops
  autoShadows: number; // 0.0 .. +0.45
  autoHighlights: number; // -0.45 .. 0.0
  autoTemperature: number; // -0.25 .. +0.25
  autoTint: number; // -0.20 .. +0.20
  autoSkyRecovery: number; // 0.0 .. 1.0
}

export interface CarPhotoSemanticMasks {
  width: number;
  height: number;
  carMask: Float32Array;
  skyMask: Float32Array;
  groundMask: Float32Array;
  contactShadowMask: Float32Array;
  /** Packed RGBA (R=car, G=sky, B=ground, A=contactShadow) ready for WebGL texImage2D */
  rgbaMaskPixels: Uint8ClampedArray;
  carBBox: NormalizedCarBBox;
  shotZone: "exterior" | "interior";
  engineUsed: "neural_segformer_guided" | "optical_guided";
  skyCoverage: number;
  groundCoverage: number;
  telemetry: MaskedPhotoAutoTelemetry;
}

export interface SegmentCarPhotoOptions {
  preferNeuralAi?: boolean;
  maxMaskDimension?: number;
  neuralTimeoutMs?: number;
}

const VEHICLE_LABEL_RE =
  /\b(car|automobile|truck|van|bus|minibike|motorbike|motorcycle|vehicle|pickup|suv|cab)\b/i;
const SKY_LABEL_RE = /\b(sky)\b/i;
const GROUND_LABEL_RE =
  /\b(road|route|earth|ground|sidewalk|pavement|floor|grass|path|runway|sand|dirt|field|parking|asphalt)\b/i;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / Math.max(1e-5, e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Exact O(W*H) separable 2D box-filter mean with clamped boundaries.
 */
export function boxMean2D(
  src: Float32Array,
  w: number,
  h: number,
  radius: number,
): Float32Array {
  const r = Math.max(1, Math.min(Math.floor(radius), Math.min(w, h) - 1));
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  const rowPrefix = new Float64Array(w + 1);

  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    rowPrefix[0] = 0;
    for (let x = 0; x < w; x++) {
      rowPrefix[x + 1] = rowPrefix[x] + src[rowOff + x];
    }
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r);
      tmp[rowOff + x] = (rowPrefix[x1 + 1] - rowPrefix[x0]) / (x1 - x0 + 1);
    }
  }

  const colPrefix = new Float64Array(h + 1);
  for (let x = 0; x < w; x++) {
    colPrefix[0] = 0;
    for (let y = 0; y < h; y++) {
      colPrefix[y + 1] = colPrefix[y] + tmp[y * w + x];
    }
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r);
      const y1 = Math.min(h - 1, y + r);
      dst[y * w + x] = (colPrefix[y1 + 1] - colPrefix[y0]) / (y1 - y0 + 1);
    }
  }

  return dst;
}

/**
 * 3-Channel Variance-Weighted RGB Edge-Preserving Guided Filter (He et al.).
 * Snaps coarse semantic masks onto 1-pixel car paint, glass, and chrome boundaries
 * even when foreground & background share identical luminance but differ in hue!
 */
export function guidedFilterRgb(
  guideR: Float32Array,
  guideG: Float32Array,
  guideB: Float32Array,
  coarseMask: Float32Array,
  w: number,
  h: number,
  radius = 7,
  eps = 0.0018,
): Float32Array {
  const n = w * h;
  const meanP = boxMean2D(coarseMask, w, h, radius);

  const channels = [guideR, guideG, guideB];
  const weightedOut = new Float32Array(n);
  const weightSum = new Float32Array(n);
  const prodBuf = new Float32Array(n);
  const sqBuf = new Float32Array(n);
  const aBuf = new Float32Array(n);
  const bBuf = new Float32Array(n);

  for (let c = 0; c < 3; c++) {
    const ch = channels[c];
    for (let i = 0; i < n; i++) {
      const v = ch[i];
      prodBuf[i] = v * coarseMask[i];
      sqBuf[i] = v * v;
    }
    const meanI = boxMean2D(ch, w, h, radius);
    const meanIp = boxMean2D(prodBuf, w, h, radius);
    const meanII = boxMean2D(sqBuf, w, h, radius);

    const varArr = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const cov = meanIp[i] - meanI[i] * meanP[i];
      const variance = Math.max(0, meanII[i] - meanI[i] * meanI[i]);
      varArr[i] = variance;
      const a = cov / (variance + eps);
      aBuf[i] = a;
      bBuf[i] = meanP[i] - a * meanI[i];
    }

    const meanA = boxMean2D(aBuf, w, h, radius);
    const meanB = boxMean2D(bBuf, w, h, radius);

    for (let i = 0; i < n; i++) {
      const q = meanA[i] * ch[i] + meanB[i];
      // Channels with stronger local edge contrast receive higher edge-snapping weight
      const wCh = varArr[i] + eps;
      weightedOut[i] += wCh * q;
      weightSum[i] += wCh;
    }
  }

  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = clamp01(weightedOut[i] / Math.max(1e-6, weightSum[i]));
  }
  return out;
}

function resampleFloatMaskBilinear(
  src: ArrayLike<number>,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  scaleDivisor = 1,
): Float32Array {
  const dst = new Float32Array(dstW * dstH);
  if (srcW <= 0 || srcH <= 0) return dst;
  const xRatio = srcW / dstW;
  const yRatio = srcH / dstH;

  for (let y = 0; y < dstH; y++) {
    const sy = clamp((y + 0.5) * yRatio - 0.5, 0, srcH - 1);
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < dstW; x++) {
      const sx = clamp((x + 0.5) * xRatio - 0.5, 0, srcW - 1);
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = sx - x0;

      const v00 = src[y0 * srcW + x0] / scaleDivisor;
      const v10 = src[y0 * srcW + x1] / scaleDivisor;
      const v01 = src[y1 * srcW + x0] / scaleDivisor;
      const v11 = src[y1 * srcW + x1] / scaleDivisor;

      const top = v00 + (v10 - v00) * fx;
      const bot = v01 + (v11 - v01) * fx;
      dst[y * dstW + x] = clamp01(top + (bot - top) * fy);
    }
  }
  return dst;
}

/**
 * Fills interior glass / grille / badge holes strictly enclosed between left & right car body edges
 * on each scanline and vertical column so windshields and dark windows remain 100% inside `carMask`.
 */
function fillEnclosedVehicleSilhouetteHoles(
  carMask: Float32Array,
  skyMask: Float32Array,
  w: number,
  h: number,
): Float32Array {
  const out = new Float32Array(carMask);
  const rowSpanLeft = new Int32Array(h).fill(-1);
  const rowSpanRight = new Int32Array(h).fill(-1);

  for (let y = 0; y < h; y++) {
    const off = y * w;
    let first = -1;
    let last = -1;
    let activeCount = 0;
    for (let x = 0; x < w; x++) {
      if (carMask[off + x] >= 0.48) {
        if (first < 0) first = x;
        last = x;
        activeCount++;
      }
    }
    if (first >= 0 && last > first + 4) {
      const span = last - first + 1;
      // Only bridge rows where the car already occupies a solid share of its horizontal span
      if (activeCount / span >= 0.36) {
        rowSpanLeft[y] = first;
        rowSpanRight[y] = last;
      }
    }
  }

  const colSpanTop = new Int32Array(w).fill(-1);
  const colSpanBot = new Int32Array(w).fill(-1);
  for (let x = 0; x < w; x++) {
    let first = -1;
    let last = -1;
    let activeCount = 0;
    for (let y = 0; y < h; y++) {
      if (carMask[y * w + x] >= 0.48) {
        if (first < 0) first = y;
        last = y;
        activeCount++;
      }
    }
    if (first >= 0 && last > first + 4) {
      const span = last - first + 1;
      if (activeCount / span >= 0.34) {
        colSpanTop[x] = first;
        colSpanBot[x] = last;
      }
    }
  }

  // A pixel enclosed horizontally AND vertically inside the vehicle hull (and not clear open sky above the roof)
  // is an interior windshield / side window / dark grille hole -> lift smoothly into the car silhouette!
  for (let y = 1; y < h - 1; y++) {
    const lx = rowSpanLeft[y];
    const rx = rowSpanRight[y];
    if (lx < 0 || rx < 0) continue;
    const off = y * w;
    const marginX = Math.max(2, Math.round((rx - lx) * 0.06));
    for (let x = lx + marginX; x <= rx - marginX; x++) {
      const ty = colSpanTop[x];
      const by = colSpanBot[x];
      if (ty < 0 || by < 0) continue;
      const marginY = Math.max(2, Math.round((by - ty) * 0.07));
      if (y >= ty + marginY && y <= by - marginY) {
        const idx = off + x;
        if (skyMask[idx] < 0.65 && out[idx] < 0.88) {
          out[idx] = Math.max(out[idx], 0.9);
        }
      }
    }
  }

  return out;
}

/**
 * Computes normalized bounding box + per-column bottom tire/sill contour + dual-layer floor contact shadow.
 */
function computeCarBBoxAndContactShadow(
  carMask: Float32Array,
  w: number,
  h: number,
  isInterior: boolean,
): { bbox: NormalizedCarBBox; contactShadow: Float32Array } {
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  let sumCar = 0;
  const bottomProfileY = new Float32Array(w).fill(-1);

  for (let y = 0; y < h; y++) {
    const off = y * w;
    for (let x = 0; x < w; x++) {
      const v = carMask[off + x];
      sumCar += v;
      if (v >= 0.42) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (y + 1 > bottomProfileY[x] * h) {
          bottomProfileY[x] = (y + 1) / h;
        }
      }
    }
  }

  const coverage = sumCar / Math.max(1, w * h);
  if (maxX < minX || maxY < minY) {
    return {
      bbox: {
        minX: 0.15,
        minY: 0.25,
        maxX: 0.85,
        maxY: 0.82,
        coverage,
        bottomProfileY,
      },
      contactShadow: new Float32Array(w * h),
    };
  }

  // Smooth the bottom contour across columns so wheel arches & bumper gaps form a natural floor shadow footprint
  const smoothedBottom = new Float32Array(w).fill(-1);
  const win = Math.max(3, Math.round(w * 0.035));
  for (let x = minX; x <= maxX; x++) {
    let acc = 0;
    let cnt = 0;
    for (let dx = -win; dx <= win; dx++) {
      const nx = x + dx;
      if (nx >= 0 && nx < w && bottomProfileY[nx] > 0) {
        // Favor lower contact points (tires touching asphalt)
        const weight = bottomProfileY[nx] > 0 ? 1 + bottomProfileY[nx] : 1;
        acc += bottomProfileY[nx] * weight;
        cnt += weight;
      }
    }
    if (cnt > 0) {
      smoothedBottom[x] = acc / cnt;
    }
  }

  const contactShadow = new Float32Array(w * h);
  if (!isInterior) {
    const carSpanX = Math.max(0.12, (maxX - minX) / w);
    const centerNormX = ((minX + maxX) * 0.5) / w;
    const globalFloorY = (maxY + 1) / h;

    for (let x = 0; x < w; x++) {
      const normX = (x + 0.5) / w;
      const horizDist = Math.abs(normX - centerNormX) / (carSpanX * 0.56);
      if (horizDist > 1.28) continue;

      const colIndex = clamp(Math.round(normX * (w - 1)), minX, maxX);
      const localBottomY =
        smoothedBottom[colIndex] > 0
          ? smoothedBottom[colIndex] * 0.72 + globalFloorY * 0.28
          : globalFloorY;

      const horizFalloff = Math.exp(-horizDist * horizDist * 2.1);

      for (let y = 0; y < h; y++) {
        const normY = (y + 0.5) / h;
        const dy = normY - localBottomY;
        if (dy < -0.025 || dy > 0.14) continue;

        // Dual-layer physically grounded shadow:
        // 1) Tight ambient occlusion right under tires & rocker panels
        const tightAo = Math.exp(-(dy * dy) / (2 * 0.011 * 0.011)) * (horizDist <= 1.02 ? 1 : 0.35);
        // 2) Soft showroom softbox floor penumbra below the car
        const softFloor =
          dy >= -0.008 ? Math.exp(-(dy * dy) / (2 * 0.046 * 0.046)) * 0.58 : 0;

        const insideCarSuppress = 1 - smoothstep(0.55, 0.92, carMask[y * w + x]);
        const shadowVal = clamp01((tightAo * 0.85 + softFloor) * horizFalloff * insideCarSuppress);
        contactShadow[y * w + x] = shadowVal;
      }
    }
  }

  return {
    bbox: {
      minX: minX / w,
      minY: minY / h,
      maxX: (maxX + 1) / w,
      maxY: (maxY + 1) / h,
      coverage,
      bottomProfileY: smoothedBottom,
    },
    contactShadow,
  };
}

/**
 * Tier 1 Instant Optical + Geodesic Flood Segmenter (< 25ms, zero network/WASM dependencies).
 * Detects Exterior vs Interior shots and extracts coarse Car, Sky/Window, and Ground masks.
 */
function computeOpticalCoarseMasks(
  rCh: Float32Array,
  gCh: Float32Array,
  bCh: Float32Array,
  luma: Float32Array,
  w: number,
  h: number,
): {
  carCoarse: Float32Array;
  skyCoarse: Float32Array;
  groundCoarse: Float32Array;
  shotZone: "exterior" | "interior";
} {
  const n = w * h;
  const grad = new Float32Array(n);
  const sat = new Float32Array(n);

  for (let y = 0; y < h; y++) {
    const off = y * w;
    const yUp = Math.max(0, y - 1) * w;
    const yDn = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const i = off + x;
      const xL = Math.max(0, x - 1);
      const xR = Math.min(w - 1, x + 1);
      const gx = Math.abs(luma[off + xR] - luma[off + xL]) +
        0.5 * Math.abs(rCh[off + xR] - rCh[off + xL]) +
        0.5 * Math.abs(bCh[off + xR] - bCh[off + xL]);
      const gy = Math.abs(luma[yDn + x] - luma[yUp + x]) +
        0.5 * Math.abs(rCh[yDn + x] - rCh[yUp + x]) +
        0.5 * Math.abs(bCh[yDn + x] - bCh[yUp + x]);
      grad[i] = Math.min(1, Math.hypot(gx, gy));

      const mx = Math.max(rCh[i], gCh[i], bCh[i]);
      const mn = Math.min(rCh[i], gCh[i], bCh[i]);
      sat[i] = mx - mn;
    }
  }

  // 1. Top-connected atmospheric sky flood
  const skyVisited = new Uint8Array(n);
  const skyCoarse = new Float32Array(n);
  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;

  let seedR = 0;
  let seedG = 0;
  let seedB = 0;
  let seedCount = 0;
  const seedRows = Math.max(2, Math.round(h * 0.07));

  for (let y = 0; y < seedRows; y++) {
    const off = y * w;
    for (let x = 0; x < w; x++) {
      const i = off + x;
      const isBlueSky = bCh[i] > rCh[i] * 1.03 && bCh[i] >= gCh[i] * 0.94 && luma[i] > 0.24;
      const isBrightOvercast = luma[i] > 0.56 && sat[i] < 0.22 && grad[i] < 0.12;
      if ((isBlueSky || isBrightOvercast) && grad[i] < 0.16) {
        skyVisited[i] = 1;
        skyCoarse[i] = 1;
        queue[qTail++] = i;
        seedR += rCh[i];
        seedG += gCh[i];
        seedB += bCh[i];
        seedCount++;
      }
    }
  }

  const maxSkyY = Math.round(h * 0.64);
  if (seedCount > w * 0.18) {
    const meanSkyR = seedR / seedCount;
    const meanSkyG = seedG / seedCount;
    const meanSkyB = seedB / seedCount;

    while (qHead < qTail) {
      const curr = queue[qHead++];
      const cy = Math.floor(curr / w);
      const cx = curr - cy * w;
      if (cy >= maxSkyY) continue;

      const neighbors = [
        cy > 0 ? curr - w : -1,
        cy + 1 <= maxSkyY ? curr + w : -1,
        cx > 0 ? curr - 1 : -1,
        cx + 1 < w ? curr + 1 : -1,
      ];

      for (let k = 0; k < 4; k++) {
        const ni = neighbors[k];
        if (ni < 0 || skyVisited[ni]) continue;
        const stepDiff =
          Math.abs(rCh[ni] - rCh[curr]) +
          Math.abs(gCh[ni] - gCh[curr]) +
          Math.abs(bCh[ni] - bCh[curr]);
        const seedDiff =
          Math.abs(rCh[ni] - meanSkyR) +
          Math.abs(gCh[ni] - meanSkyG) +
          Math.abs(bCh[ni] - meanSkyB);
        const isBlueish = bCh[ni] >= rCh[ni] * 0.92;
        if (stepDiff < 0.13 && seedDiff < 0.52 && grad[ni] < 0.17 && luma[ni] > 0.22 && isBlueish) {
          skyVisited[ni] = 1;
          skyCoarse[ni] = 1;
          queue[qTail++] = ni;
        }
      }
    }
  }

  let skyCount = 0;
  for (let i = 0; i < n; i++) {
    if (skyCoarse[i] > 0.5) skyCount++;
  }
  const skyFrac = skyCount / n;

  // 2. Detect Interior Cabin vs Exterior Car Shot:
  // Cabin shots have virtually no connected top sky, dark lower+mid leather/dashboard density,
  // and peripheral cabin framing along left/right pillars.
  let darkMidCab = 0;
  let midCount = 0;
  let darkTopCorners = 0;
  let topCornerCount = 0;
  let brightWindowPixels = 0;

  for (let y = 0; y < h; y++) {
    const ny = y / h;
    const off = y * w;
    for (let x = 0; x < w; x++) {
      const nx = x / w;
      const i = off + x;
      if (ny < 0.22 && (nx < 0.18 || nx > 0.82)) {
        topCornerCount++;
        if (luma[i] < 0.36 && sat[i] < 0.26) darkTopCorners++;
      }
      if (ny >= 0.35 && ny <= 0.92) {
        midCount++;
        if (luma[i] < 0.34 && sat[i] < 0.28) darkMidCab++;
      }
      if (ny < 0.58 && luma[i] > 0.78 && sat[i] < 0.24) {
        brightWindowPixels++;
      }
    }
  }

  const topCornerDarkRatio = darkTopCorners / Math.max(1, topCornerCount);
  const midDarkRatio = darkMidCab / Math.max(1, midCount);
  const windowRatio = brightWindowPixels / n;

  const isInterior =
    skyFrac < 0.045 &&
    topCornerDarkRatio > 0.48 &&
    midDarkRatio > 0.44 &&
    windowRatio < 0.38;

  if (isInterior) {
    // Interior Cabin Mode:
    // - `skyCoarse` captures bright overexposed window / windshield glass openings
    // - `carCoarse` captures the entire leather/dashboard/steering-wheel cabin interior (`1 - window`)
    const winMask = new Float32Array(n);
    const cabMask = new Float32Array(n);
    const footMask = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      const ny = y / h;
      const off = y * w;
      for (let x = 0; x < w; x++) {
        const i = off + x;
        const winScore =
          ny < 0.64
            ? smoothstep(0.74, 0.91, luma[i]) * (1 - smoothstep(0.18, 0.38, sat[i]))
            : 0;
        winMask[i] = winScore;
        cabMask[i] = clamp01(1 - winScore * 0.92);
        footMask[i] = ny > 0.78 ? smoothstep(0.78, 0.96, ny) * 0.35 : 0;
      }
    }
    return {
      carCoarse: cabMask,
      skyCoarse: winMask,
      groundCoarse: footMask,
      shotZone: "interior",
    };
  }

  // 3. Bottom-connected road / asphalt / lot ground flood
  const groundVisited = new Uint8Array(n);
  const groundCoarse = new Float32Array(n);
  qHead = 0;
  qTail = 0;
  let gndR = 0;
  let gndG = 0;
  let gndB = 0;
  let gndSeedCnt = 0;

  const botStartRow = Math.max(0, h - Math.max(2, Math.round(h * 0.07)));
  for (let y = botStartRow; y < h; y++) {
    const off = y * w;
    for (let x = 0; x < w; x++) {
      const i = off + x;
      if (grad[i] < 0.22) {
        groundVisited[i] = 1;
        groundCoarse[i] = 1;
        queue[qTail++] = i;
        gndR += rCh[i];
        gndG += gCh[i];
        gndB += bCh[i];
        gndSeedCnt++;
      }
    }
  }

  const minGroundY = Math.round(h * 0.48);
  if (gndSeedCnt > 0) {
    const meanGr = gndR / gndSeedCnt;
    const meanGg = gndG / gndSeedCnt;
    const meanGb = gndB / gndSeedCnt;

    while (qHead < qTail) {
      const curr = queue[qHead++];
      const cy = Math.floor(curr / w);
      const cx = curr - cy * w;
      if (cy <= minGroundY) continue;

      const neighbors = [
        cy > minGroundY ? curr - w : -1,
        cy + 1 < h ? curr + w : -1,
        cx > 0 ? curr - 1 : -1,
        cx + 1 < w ? curr + 1 : -1,
      ];

      for (let k = 0; k < 4; k++) {
        const ni = neighbors[k];
        if (ni < 0 || groundVisited[ni] || skyCoarse[ni] > 0.5) continue;
        const stepDiff =
          Math.abs(rCh[ni] - rCh[curr]) +
          Math.abs(gCh[ni] - gCh[curr]) +
          Math.abs(bCh[ni] - bCh[curr]);
        const seedDiff =
          Math.abs(rCh[ni] - meanGr) +
          Math.abs(gCh[ni] - meanGg) +
          Math.abs(bCh[ni] - meanGb);
        // Stop cleanly at the dark under-car shadow & bumper boundary!
        if (stepDiff < 0.12 && seedDiff < 0.38 && grad[ni] < 0.16 && luma[ni] > 0.07) {
          groundVisited[ni] = 1;
          groundCoarse[ni] = 1;
          queue[qTail++] = ni;
        }
      }
    }
  }

  // 4. Outer Border Background Color Clusters (left/right/top outer margins)
  const bgSamplesR: number[] = [];
  const bgSamplesG: number[] = [];
  const bgSamplesB: number[] = [];
  const marginX = Math.max(2, Math.round(w * 0.08));
  const marginY = Math.max(2, Math.round(h * 0.1));

  for (let y = 0; y < h; y += 2) {
    const off = y * w;
    for (let x = 0; x < w; x += 2) {
      const isBorder = x < marginX || x >= w - marginX || y < marginY;
      if (!isBorder) continue;
      const i = off + x;
      bgSamplesR.push(rCh[i]);
      bgSamplesG.push(gCh[i]);
      bgSamplesB.push(bCh[i]);
    }
  }

  // Subsample up to 48 representative border swatches for fast O(48) background dissimilarity
  const stride = Math.max(1, Math.floor(bgSamplesR.length / 48));
  const swatchR: number[] = [];
  const swatchG: number[] = [];
  const swatchB: number[] = [];
  for (let s = 0; s < bgSamplesR.length && swatchR.length < 48; s += stride) {
    swatchR.push(bgSamplesR[s]);
    swatchG.push(bgSamplesG[s]);
    swatchB.push(bgSamplesB[s]);
  }

  // Local edge density highlights grilles, headlights, rims, emblems & cabin lines
  const localEdgeEnergy = boxMean2D(grad, w, h, Math.max(3, Math.round(Math.min(w, h) * 0.035)));

  const carCoarse = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const ny = (y + 0.5) / h;
    const off = y * w;
    // Typical automotive framing prior (centered vehicle occupying ~18%..86% height)
    const dy = (ny - 0.55) / 0.34;
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5) / w;
      const i = off + x;
      if (skyCoarse[i] > 0.65) {
        carCoarse[i] = 0;
        continue;
      }

      const dx = (nx - 0.5) / 0.43;
      const spatialPrior = clamp01(1.18 - (dx * dx * 0.62 + dy * dy * 0.68));
      if (spatialPrior <= 0.04) {
        carCoarse[i] = 0;
        continue;
      }

      let minBgDist = 999;
      const pr = rCh[i];
      const pg = gCh[i];
      const pb = bCh[i];
      for (let s = 0; s < swatchR.length; s++) {
        const d =
          Math.abs(pr - swatchR[s]) + Math.abs(pg - swatchG[s]) + Math.abs(pb - swatchB[s]);
        if (d < minBgDist) minBgDist = d;
      }

      const colorContrast = smoothstep(0.11, 0.42, minBgDist);
      const structureScore = smoothstep(0.035, 0.16, localEdgeEnergy[i]);
      // Dark tire / wheel-well / lower grille boost in lower-mid car zone
      const wheelZoneBoost =
        ny > 0.44 && ny < 0.86 && nx > 0.1 && nx < 0.9 && luma[i] < 0.16 ? 0.35 : 0;

      const groundPenalty = groundCoarse[i] * (ny > 0.84 ? 0.95 : 0.72);
      const rawScore =
        (colorContrast * 0.52 + structureScore * 0.34 + spatialPrior * 0.32 + wheelZoneBoost) *
          smoothstep(0.05, 0.45, spatialPrior) -
        groundPenalty;

      carCoarse[i] = clamp01(smoothstep(0.26, 0.58, rawScore));
    }
  }

  return {
    carCoarse,
    skyCoarse,
    groundCoarse,
    shotZone: "exterior",
  };
}

let sharedSegformerPipelinePromise: Promise<any | null> | null = null;

async function getBrowserSegformerPipeline(): Promise<any | null> {
  if (typeof window === "undefined") return null;
  if (isMobileConstrainedBrowser()) return null;
  if (!sharedSegformerPipelinePromise) {
    sharedSegformerPipelinePromise = (async () => {
      try {
        const { pipeline, env } = await import("@huggingface/transformers");
        env.allowLocalModels = false;
        return await pipeline(
          "image-segmentation",
          "Xenova/segformer-b0-finetuned-ade-512-512",
          { dtype: "q8" },
        );
      } catch {
        return null;
      }
    })();
  }
  return sharedSegformerPipelinePromise;
}

interface NeuralSegMasks {
  car: Float32Array;
  sky: Float32Array;
  ground: Float32Array;
  vehicleCoverage: number;
}

async function runNeuralSegmentationWithTimeout(
  canvasDataUrl: string,
  dstW: number,
  dstH: number,
  timeoutMs: number,
): Promise<NeuralSegMasks | null> {
  try {
    const segPipeline = await Promise.race([
      getBrowserSegformerPipeline(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (!segPipeline) return null;

    const results: any[] | null = await Promise.race([
      segPipeline(canvasDataUrl),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (!Array.isArray(results) || results.length === 0) return null;

    const n = dstW * dstH;
    const car = new Float32Array(n);
    const sky = new Float32Array(n);
    const ground = new Float32Array(n);

    for (const seg of results) {
      const label = String(seg?.label || "");
      const maskObj = seg?.mask;
      if (!maskObj || !maskObj.data || !maskObj.width || !maskObj.height) continue;

      const isVehicle = VEHICLE_LABEL_RE.test(label);
      const isSky = !isVehicle && SKY_LABEL_RE.test(label);
      const isGround = !isVehicle && !isSky && GROUND_LABEL_RE.test(label);
      if (!isVehicle && !isSky && !isGround) continue;

      const rawData = maskObj.data as Uint8Array | Uint8ClampedArray;
      const channels = maskObj.channels || Math.max(1, Math.round(rawData.length / (maskObj.width * maskObj.height)));
      let singleChannel: ArrayLike<number> = rawData;
      if (channels > 1) {
        const gray = new Uint8Array(maskObj.width * maskObj.height);
        for (let i = 0; i < gray.length; i++) {
          gray[i] = rawData[i * channels];
        }
        singleChannel = gray;
      }

      const resampled = resampleFloatMaskBilinear(
        singleChannel,
        maskObj.width,
        maskObj.height,
        dstW,
        dstH,
        255,
      );

      const target = isVehicle ? car : isSky ? sky : ground;
      for (let i = 0; i < n; i++) {
        if (resampled[i] > target[i]) {
          target[i] = resampled[i];
        }
      }
    }

    let sumCar = 0;
    for (let i = 0; i < n; i++) sumCar += car[i];
    return {
      car,
      sky,
      ground,
      vehicleCoverage: sumCar / Math.max(1, n),
    };
  } catch {
    return null;
  }
}

/**
 * Analyzes per-zone histograms (Car Subject vs Sky vs Background) to compute optimal
 * Lightroom-style Auto-Exposure, Shadow Lift, Highlight Recovery, and Neutral White Balance!
 */
export function computeMaskedPhotoAutoTelemetry(
  rCh: Float32Array,
  gCh: Float32Array,
  bCh: Float32Array,
  luma: Float32Array,
  carMask: Float32Array,
  skyMask: Float32Array,
  shotZone: "exterior" | "interior",
): MaskedPhotoAutoTelemetry {
  const n = luma.length;
  const carHist = new Float64Array(64);
  let carWeightSum = 0;
  let skyLumaSum = 0;
  let skyWeightSum = 0;
  let bgLumaSum = 0;
  let bgWeightSum = 0;

  // Neutral gray-world samples inside car + road (excluding blue sky & lush foliage)
  let wbRSum = 0;
  let wbGSum = 0;
  let wbBSum = 0;
  let wbWeight = 0;

  for (let i = 0; i < n; i++) {
    const l = clamp01(luma[i]);
    const cm = carMask[i];
    const sm = skyMask[i];
    const bm = clamp01(1 - cm - sm);

    if (cm > 0.25) {
      const bin = Math.min(63, Math.floor(l * 64));
      carHist[bin] += cm;
      carWeightSum += cm;
    }
    if (sm > 0.25) {
      skyLumaSum += l * sm;
      skyWeightSum += sm;
    }
    if (bm > 0.2) {
      bgLumaSum += l * bm;
      bgWeightSum += bm;
    }

    const r = rCh[i];
    const g = gCh[i];
    const b = bCh[i];
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    if (sm < 0.3 && sat < 0.14 && l > 0.14 && l < 0.86) {
      const wNeutral = (1 - sat / 0.14) * (0.4 + 0.6 * cm);
      wbRSum += r * wNeutral;
      wbGSum += g * wNeutral;
      wbBSum += b * wNeutral;
      wbWeight += wNeutral;
    }
  }

  const percentileFromHist = (p: number): number => {
    if (carWeightSum <= 1e-5) return 0.45;
    const target = carWeightSum * p;
    let acc = 0;
    for (let b = 0; b < 64; b++) {
      acc += carHist[b];
      if (acc >= target) {
        return (b + 0.5) / 64;
      }
    }
    return 0.95;
  };

  const carP10Luma = percentileFromHist(0.1);
  const carMedianLuma = percentileFromHist(0.5);
  const carP90Luma = percentileFromHist(0.9);
  const skyMeanLuma = skyWeightSum > 1e-4 ? skyLumaSum / skyWeightSum : 0.62;
  const bgMeanLuma = bgWeightSum > 1e-4 ? bgLumaSum / bgWeightSum : 0.45;

  // Target ideal showroom car median luminance (~0.47 exterior, ~0.43 luxury interior)
  const targetMedian = shotZone === "interior" ? 0.43 : 0.47;
  let autoExposureEv = clamp(
    Math.log2(Math.max(0.14, targetMedian) / Math.max(0.14, carMedianLuma)) * 0.55,
    -0.28,
    0.42,
  );
  // Protect white/silver cars from clipping clearcoat highlights
  if (carP90Luma > 0.88 && autoExposureEv > 0.06) {
    autoExposureEv = Math.min(autoExposureEv, 0.06);
  }

  // Lift dark wheel wells, black grilles, and dark leather cabins automatically
  const shadowDeficit = clamp01((0.24 - carP10Luma) / 0.2);
  const autoShadows = clamp(
    (shotZone === "interior" ? 0.18 : 0.1) + shadowDeficit * 0.28,
    0.06,
    0.42,
  );

  // Recover bright clearcoat speculars & overcast sky blowouts
  const highlightExcess = clamp01((Math.max(carP90Luma, skyMeanLuma) - 0.72) / 0.26);
  const autoHighlights = -clamp(0.1 + highlightExcess * 0.28, 0.08, 0.4);

  // Subtle neutral white-balance cast correction (removes dull blue shade or green fluorescent cast)
  let autoTemperature = 0;
  let autoTint = 0;
  if (wbWeight > 12) {
    const mr = wbRSum / wbWeight;
    const mg = wbGSum / wbWeight;
    const mb = wbBSum / wbWeight;
    // If mb > mr (cold blue cast), positive temperature warms it back to neutral daylight
    autoTemperature = clamp((mb - mr) * 1.15, -0.22, 0.22);
    // If mg > 0.5*(mr+mb) (green lot/tree cast), positive tint shifts toward clean neutral
    const rbAvg = 0.5 * (mr + mb);
    autoTint = clamp((mg - rbAvg) * 1.1, -0.16, 0.16);
  }

  const autoSkyRecovery =
    skyWeightSum / Math.max(1, n) > 0.025 ? clamp01(0.35 + (skyMeanLuma - 0.55) * 1.25) : 0.25;

  return {
    carMedianLuma,
    carP10Luma,
    carP90Luma,
    skyMeanLuma,
    bgMeanLuma,
    autoExposureEv,
    autoShadows,
    autoHighlights,
    autoTemperature,
    autoTint,
    autoSkyRecovery,
  };
}

/**
 * Pure pixel-buffer entry point (works identically in Browser & Node automated tests).
 */
export function segmentCarPhotoFromRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  neuralOverride?: NeuralSegMasks | null,
): CarPhotoSemanticMasks {
  const n = width * height;
  const rCh = new Float32Array(n);
  const gCh = new Float32Array(n);
  const bCh = new Float32Array(n);
  const luma = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const r = rgba[o] / 255;
    const g = rgba[o + 1] / 255;
    const b = rgba[o + 2] / 255;
    rCh[i] = r;
    gCh[i] = g;
    bCh[i] = b;
    luma[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  const optical = computeOpticalCoarseMasks(rCh, gCh, bCh, luma, width, height);

  let coarseCar = optical.carCoarse;
  let coarseSky = optical.skyCoarse;
  let coarseGround = optical.groundCoarse;
  let shotZone = optical.shotZone;
  let engineUsed: "neural_segformer_guided" | "optical_guided" = "optical_guided";

  if (neuralOverride && neuralOverride.vehicleCoverage >= 0.045) {
    engineUsed = "neural_segformer_guided";
    shotZone = "exterior";
    coarseCar = neuralOverride.car;
    // Fuse neural sky & ground with optical top/bottom connectivity so stray reflections aren't mislabeled
    coarseSky = new Float32Array(n);
    coarseGround = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      coarseSky[i] = clamp01(Math.max(neuralOverride.sky[i], optical.skyCoarse[i] * 0.55) * (1 - coarseCar[i]));
      coarseGround[i] = clamp01(
        Math.max(neuralOverride.ground[i], optical.groundCoarse[i] * 0.5) * (1 - coarseCar[i]),
      );
    }
  }

  if (shotZone === "exterior") {
    coarseCar = fillEnclosedVehicleSilhouetteHoles(coarseCar, coarseSky, width, height);
  }

  const guideRadius = Math.max(4, Math.round(Math.min(width, height) * 0.016));
  const guidedCarRaw = guidedFilterRgb(rCh, gCh, bCh, coarseCar, width, height, guideRadius, 0.0016);
  const guidedSkyRaw = guidedFilterRgb(rCh, gCh, bCh, coarseSky, width, height, guideRadius, 0.0022);
  const guidedGroundRaw = guidedFilterRgb(
    rCh,
    gCh,
    bCh,
    coarseGround,
    width,
    height,
    guideRadius + 2,
    0.003,
  );

  // Soft S-curve matte contrast on `carMask` so body metal is a crisp 1.0 and background is a clean 0.0
  // while keeping a velvety 1.5-pixel anti-aliased optical boundary!
  const carMask = new Float32Array(n);
  const skyMask = new Float32Array(n);
  const groundMask = new Float32Array(n);
  let skySum = 0;
  let groundSum = 0;

  for (let i = 0; i < n; i++) {
    const cm =
      shotZone === "interior"
        ? clamp01(guidedCarRaw[i])
        : smoothstep(0.24, 0.76, guidedCarRaw[i]);
    carMask[i] = cm;
    const availBg = 1 - cm * (shotZone === "interior" ? 0.35 : 0.96);
    const sm = clamp01(smoothstep(0.2, 0.78, guidedSkyRaw[i]) * availBg);
    const gm = clamp01(smoothstep(0.18, 0.78, guidedGroundRaw[i]) * availBg * (1 - sm));
    skyMask[i] = sm;
    groundMask[i] = gm;
    skySum += sm;
    groundSum += gm;
  }

  const { bbox, contactShadow } = computeCarBBoxAndContactShadow(
    carMask,
    width,
    height,
    shotZone === "interior",
  );

  const telemetry = computeMaskedPhotoAutoTelemetry(
    rCh,
    gCh,
    bCh,
    luma,
    carMask,
    skyMask,
    shotZone,
  );

  const rgbaMaskPixels = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    rgbaMaskPixels[o] = Math.round(carMask[i] * 255);
    rgbaMaskPixels[o + 1] = Math.round(skyMask[i] * 255);
    rgbaMaskPixels[o + 2] = Math.round(groundMask[i] * 255);
    rgbaMaskPixels[o + 3] = Math.round(contactShadow[i] * 255);
  }

  return {
    width,
    height,
    carMask,
    skyMask,
    groundMask,
    contactShadowMask: contactShadow,
    rgbaMaskPixels,
    carBBox: bbox,
    shotZone,
    engineUsed,
    skyCoverage: skySum / Math.max(1, n),
    groundCoverage: groundSum / Math.max(1, n),
    telemetry,
  };
}

/**
 * Browser entry point: downscales any HTMLImageElement / HTMLCanvasElement / ImageBitmap to an
 * optimal semantic working resolution (default 576px long edge), runs Neural SegFormer-B0 +
 * 3-Channel RGB Edge-Guided Matting, and returns WebGL-ready RGBA semantic masks + auto-telemetry.
 */
export async function segmentCarPhotoSource(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  options?: SegmentCarPhotoOptions,
): Promise<CarPhotoSemanticMasks> {
  const maxDim = options?.maxMaskDimension ?? 576;
  const preferNeural = options?.preferNeuralAi ?? true;
  const timeoutMs = options?.neuralTimeoutMs ?? 6500;

  const scale = Math.min(1, maxDim / Math.max(1, Math.max(srcWidth, srcHeight)));
  const maskW = Math.max(32, Math.round(srcWidth * scale));
  const maskH = Math.max(32, Math.round(srcHeight * scale));

  const workCanvas = document.createElement("canvas");
  workCanvas.width = maskW;
  workCanvas.height = maskH;
  const ctx = workCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("Неуспешно инициализиране на 2D буфер за AI маскиране");
  }
  ctx.drawImage(source, 0, 0, maskW, maskH);
  const imgData = ctx.getImageData(0, 0, maskW, maskH);

  let neuralMasks: NeuralSegMasks | null = null;
  if (preferNeural && !isMobileConstrainedBrowser()) {
    const dataUrl = workCanvas.toDataURL("image/jpeg", 0.86);
    neuralMasks = await runNeuralSegmentationWithTimeout(dataUrl, maskW, maskH, timeoutMs);
  }

  return segmentCarPhotoFromRgba(imgData.data, maskW, maskH, neuralMasks);
}
