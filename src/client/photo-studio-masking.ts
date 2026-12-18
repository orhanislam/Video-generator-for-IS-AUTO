/**
 * IS AUTO Varna — Pro Automotive Photo Semantic Masking & Auto-Analysis Engine (v2 Pro)
 *
 * Generates multi-zone semantic alpha masks for every uploaded car photo:
 *   - R channel: Hero Car Subject Mask (body panels, glass, rims, tires — hole-filled, pole-pruned & edge-snapped)
 *   - G channel: Sky / Window Blowout Mask (outdoor blue/overcast sky or bright cabin window openings)
 *   - B channel: Ground / Asphalt / Floor Mask (texture-tolerant smoothed geodesic flood)
 *   - A channel: Under-Car Tire & Sill Contact Shadow Mask (for 3D grounding & Virtual Studio floor shadows)
 *
 * Three-Tier Pro Hybrid Architecture:
 *   1. Primary Neural Salient Foreground Matting (`briaai/RMBG-1.4` 1024x1024 q8 via `@huggingface/transformers`)
 *      isolates the HERO car cleanly even in crowded dealership lots, followed by hero-component isolation,
 *      above-roof lamppost/pole protrusion pruning, border-flood interior hole filling, and RGB Guided Matting.
 *   2. Secondary Semantic Fallback (`Xenova/segformer-b0-finetuned-ade-512-512`) if RMBG is unavailable.
 *   3. Instant Smoothed-Channel Optical + Geodesic Asphalt/Sky Flood + 3-Channel Variance-Weighted RGB Guided Filter
 *      (< 30ms zero-key mobile/offline segmentation with Exterior vs Interior cabin auto-detection).
 *   4. Interactive Manual Mask Refinement Brush (`+ Car` / `- Background` + Reset) with instant BBox & Contact-Shadow recompute.
 */

function isMobileConstrainedBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true;
  const maxTouch = Number((navigator as any).maxTouchPoints || 0);
  if (maxTouch > 1 && /Mac/i.test(ua)) return true;
  return false;
}

export interface NormalizedCarBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  coverage: number;
  bottomProfileY: Float32Array; // per-column normalized bottom Y (0..1), -1 where car absent
}

export type PhotoPaintTone = "dark" | "mid" | "bright";
export type PhotoPaintColorFamily = "achromatic" | "muted_color" | "vivid_color";
export type PhotoLightingCondition =
  | "interior_cabin"
  | "low_light"
  | "harsh_sun"
  | "backlit_hdr"
  | "golden_hour"
  | "hazy_flat"
  | "overcast_soft"
  | "balanced_daylight";
export type PhotoFramingType =
  | "interior_cabin"
  | "closeup_detail"
  | "wide_lot"
  | "hero_three_quarter";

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
  isOvercastSky: boolean; // true when sky is gray/white washed-out overcast
  // Deep Per-Photo Diagnostic Metrics for Unique Pro Calibration
  carMeanSat: number; // 0..1 HSV saturation inside car mask
  carP90Sat: number; // 0..1 90th-percentile paint saturation
  carGlarePct: number; // 0..1 fraction of car pixels > 0.88 luma (harsh glare / bright white)
  carShadowCrushPct: number; // 0..1 fraction of car pixels < 0.11 luma (deep wheel/cabin shadows)
  carDynamicRange: number; // carP90Luma - carP10Luma
  hazeIndex: number; // 0..1 scene black-floor haze/veil index
  sharpnessScore: number; // 0..1 edge acutance inside car mask
  ambientWarmth: number; // -1..+1 natural ambient r-b warmth (detects golden hour vs cool shade)
  paintTone: PhotoPaintTone;
  paintColorFamily: PhotoPaintColorFamily;
  lightingCondition: PhotoLightingCondition;
  framingType: PhotoFramingType;
}

export type MaskEngineKind =
  | "neural_rmbg_guided"
  | "neural_segformer_guided"
  | "optical_guided";

export interface CarPhotoSemanticMasks {
  width: number;
  height: number;
  carMask: Float32Array;
  /** Immutable snapshot of original AI car mask so manual brush strokes can be reset anytime. */
  originalCarMask: Float32Array;
  skyMask: Float32Array;
  /** Immutable snapshot of original AI sky mask so brush edits & reset remain non-destructive. */
  originalSkyMask?: Float32Array;
  /** Pre-car-suppression guided sky probability (0..1) so erasing car mask leaves 0% halo. */
  rawSkyMask?: Float32Array;
  groundMask: Float32Array;
  /** Immutable snapshot of original AI ground mask so brush edits & reset remain non-destructive. */
  originalGroundMask?: Float32Array;
  /** Pre-car-suppression guided ground probability (0..1) so erasing car mask leaves 0% halo. */
  rawGroundMask?: Float32Array;
  contactShadowMask: Float32Array;
  /** Packed RGBA (R=car, G=sky, B=ground, A=contactShadow) ready for WebGL texImage2D */
  rgbaMaskPixels: Uint8ClampedArray;
  carBBox: NormalizedCarBBox;
  shotZone: "exterior" | "interior";
  engineUsed: MaskEngineKind;
  skyCoverage: number;
  groundCoverage: number;
  telemetry: MaskedPhotoAutoTelemetry;
  /** Cached downscaled linear RGB planes for instant interactive brush re-telemetry & guided snapping */
  guideR?: Float32Array;
  guideG?: Float32Array;
  guideB?: Float32Array;
  guideLuma?: Float32Array;
  manuallyRefined?: boolean;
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

export function resampleFloatMaskBilinear(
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
 * Isolates the primary HERO vehicle connected component in crowded dealership lots so distant
 * parked cars, light-pole islands, and stray background blobs are removed from `carMask`.
 */
export function isolateHeroCarComponent(
  carMask: Float32Array,
  w: number,
  h: number,
  threshold = 0.42,
): Float32Array {
  const n = w * h;
  const labels = new Int32Array(n);
  const queue = new Int32Array(n);

  interface CompStats {
    id: number;
    area: number;
    sumX: number;
    sumY: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    score: number;
  }

  const comps: CompStats[] = [];
  let nextId = 1;

  for (let i = 0; i < n; i++) {
    if (carMask[i] < threshold || labels[i] !== 0) continue;
    const id = nextId++;
    let qHead = 0;
    let qTail = 0;
    queue[qTail++] = i;
    labels[i] = id;

    let area = 0;
    let sumX = 0;
    let sumY = 0;
    let minX = w;
    let maxX = -1;
    let minY = h;
    let maxY = -1;

    while (qHead < qTail) {
      const curr = queue[qHead++];
      const cy = Math.floor(curr / w);
      const cx = curr - cy * w;
      area++;
      sumX += cx;
      sumY += cy;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      const n0 = cy > 0 ? curr - w : -1;
      const n1 = cy + 1 < h ? curr + w : -1;
      const n2 = cx > 0 ? curr - 1 : -1;
      const n3 = cx + 1 < w ? curr + 1 : -1;

      if (n0 >= 0 && labels[n0] === 0 && carMask[n0] >= threshold) {
        labels[n0] = id;
        queue[qTail++] = n0;
      }
      if (n1 >= 0 && labels[n1] === 0 && carMask[n1] >= threshold) {
        labels[n1] = id;
        queue[qTail++] = n1;
      }
      if (n2 >= 0 && labels[n2] === 0 && carMask[n2] >= threshold) {
        labels[n2] = id;
        queue[qTail++] = n2;
      }
      if (n3 >= 0 && labels[n3] === 0 && carMask[n3] >= threshold) {
        labels[n3] = id;
        queue[qTail++] = n3;
      }
    }

    const cxNorm = sumX / Math.max(1, area) / w;
    const cyNorm = sumY / Math.max(1, area) / h;
    const centerProx = Math.exp(
      -(((cxNorm - 0.5) * (cxNorm - 0.5)) / 0.14 + ((cyNorm - 0.57) * (cyNorm - 0.57)) / 0.16),
    );
    const score = area * (0.35 + 0.65 * centerProx);
    comps.push({ id, area, sumX, sumY, minX, maxX, minY, maxY, score });
  }

  if (comps.length <= 1) return new Float32Array(carMask);

  comps.sort((a, b) => b.score - a.score);
  const hero = comps[0];
  const padX = Math.round((hero.maxX - hero.minX) * 0.08);
  const padY = Math.round((hero.maxY - hero.minY) * 0.08);

  const keepIds = new Set<number>([hero.id]);
  for (let k = 1; k < comps.length; k++) {
    const c = comps[k];
    const insideHeroBBox =
      c.minX >= hero.minX - padX &&
      c.maxX <= hero.maxX + padX &&
      c.minY >= hero.minY - padY &&
      c.maxY <= hero.maxY + padY;
    if (insideHeroBBox && c.area >= hero.area * 0.04) {
      keepIds.add(c.id);
    }
  }

  const keepBinary = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (keepIds.has(labels[i])) keepBinary[i] = 1;
  }

  // Dilate kept region by 2px so soft anti-aliased edge alpha values right outside threshold survive intact
  const out = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const off = y * w;
    for (let x = 0; x < w; x++) {
      const i = off + x;
      if (keepBinary[i]) {
        out[i] = carMask[i];
        continue;
      }
      if (carMask[i] > 0.02 && carMask[i] < threshold) {
        let nearKeep = false;
        for (let dy = -2; dy <= 2 && !nearKeep; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          const nOff = ny * w;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = x + dx;
            if (nx >= 0 && nx < w && keepBinary[nOff + nx]) {
              nearKeep = true;
              break;
            }
          }
        }
        if (nearKeep) out[i] = carMask[i];
      }
    }
  }

  return out;
}

/**
 * Shaves off thin vertical background protrusions (parking-lot light poles, street lamps, signposts,
 * distant tree tips) that stick up above the vehicle roofline in neural foreground mattes,
 * while preserving the car roof, side mirrors, spoilers, and wheels 100% intact.
 */
export function pruneThinVerticalProtrusions(
  carMask: Float32Array,
  w: number,
  h: number,
): Float32Array {
  const out = new Float32Array(carMask);

  // 1. Measure widest solid horizontal vehicle span across the image
  let maxRowSpan = 0;
  const rowMaxRun = new Int32Array(h);

  for (let y = 0; y < h; y++) {
    const off = y * w;
    let run = 0;
    let best = 0;
    for (let x = 0; x < w; x++) {
      if (out[off + x] >= 0.42) {
        run++;
        if (run > best) best = run;
      } else {
        run = 0;
      }
    }
    rowMaxRun[y] = best;
    if (best > maxRowSpan) maxRowSpan = best;
  }

  if (maxRowSpan < 16) return out;

  // 2. Find highest solid roofline row (contiguous span >= 20% of total car width)
  const solidRoofThreshold = Math.max(12, Math.round(maxRowSpan * 0.2));
  let yRoof = -1;
  for (let y = 0; y < h; y++) {
    if (rowMaxRun[y] >= solidRoofThreshold) {
      yRoof = y;
      break;
    }
  }
  if (yRoof <= 0) return out;

  // 3. Above roofline (plus a small 3px collar), zero out narrow pole-like horizontal runs (< 13% of car width)
  const poleMaxWidth = Math.max(8, Math.round(maxRowSpan * 0.13));
  const collarEnd = Math.min(h - 1, yRoof + 3);
  for (let y = 0; y <= collarEnd; y++) {
    const off = y * w;
    let x = 0;
    while (x < w) {
      if (out[off + x] < 0.08) {
        x++;
        continue;
      }
      const start = x;
      while (x < w && out[off + x] >= 0.08) x++;
      const runLen = x - start;
      if (runLen < poleMaxWidth) {
        for (let px = start; px < x; px++) {
          out[off + px] = 0;
        }
      }
    }
  }

  // 4. Also prune small detached/narrow background-car "ears" peeking off the upper cabin edge
  // (e.g. a distant parked car behind the windshield corner attached by a thin horizontal neck)
  const upperBandEnd = Math.min(h - 1, yRoof + Math.round(h * 0.16));
  const earWidthLimit = Math.max(10, Math.round(maxRowSpan * 0.11));
  for (let y = yRoof; y <= upperBandEnd; y++) {
    const off = y * w;
    // Find all runs on this row; keep the widest main cabin run and prune tiny disconnected side islands
    const runs: Array<{ s: number; e: number; len: number }> = [];
    let x = 0;
    while (x < w) {
      if (out[off + x] < 0.2) {
        x++;
        continue;
      }
      const s = x;
      while (x < w && out[off + x] >= 0.2) x++;
      runs.push({ s, e: x, len: x - s });
    }
    if (runs.length > 1) {
      let mainLen = 0;
      for (const r of runs) if (r.len > mainLen) mainLen = r.len;
      for (const r of runs) {
        if (r.len < earWidthLimit && r.len < mainLen * 0.25) {
          for (let px = r.s; px < r.e; px++) out[off + px] = 0;
        }
      }
    }
  }

  return out;
}

/**
 * Fills interior glass, grille, and bumper air-intake holes strictly enclosed inside the vehicle
 * silhouette using BOTH exact border-connected exterior BFS flood-fill AND interior span bridging
 * so windshields, dark side windows, and lower bumper air vents remain 100% solid inside `carMask`.
 */
export function fillEnclosedVehicleSilhouetteHoles(
  carMask: Float32Array,
  skyMask: Float32Array,
  w: number,
  h: number,
): Float32Array {
  const n = w * h;
  const out = new Float32Array(carMask);

  // Pass 1: Exact 4-connected exterior BFS from all 4 image boundaries
  const exterior = new Uint8Array(n);
  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;

  const enqueueBorder = (idx: number) => {
    if (!exterior[idx] && out[idx] < 0.44) {
      exterior[idx] = 1;
      queue[qTail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    enqueueBorder(x);
    enqueueBorder((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    enqueueBorder(y * w);
    enqueueBorder(y * w + (w - 1));
  }

  while (qHead < qTail) {
    const curr = queue[qHead++];
    const cy = Math.floor(curr / w);
    const cx = curr - cy * w;
    if (cy > 0) {
      const ni = curr - w;
      if (!exterior[ni] && out[ni] < 0.44) {
        exterior[ni] = 1;
        queue[qTail++] = ni;
      }
    }
    if (cy + 1 < h) {
      const ni = curr + w;
      if (!exterior[ni] && out[ni] < 0.44) {
        exterior[ni] = 1;
        queue[qTail++] = ni;
      }
    }
    if (cx > 0) {
      const ni = curr - 1;
      if (!exterior[ni] && out[ni] < 0.44) {
        exterior[ni] = 1;
        queue[qTail++] = ni;
      }
    }
    if (cx + 1 < w) {
      const ni = curr + 1;
      if (!exterior[ni] && out[ni] < 0.44) {
        exterior[ni] = 1;
        queue[qTail++] = ni;
      }
    }
  }

  for (let i = 0; i < n; i++) {
    if (!exterior[i] && out[i] < 0.96 && skyMask[i] < 0.65) {
      out[i] = 0.96;
    }
  }

  // Pass 2: Guarded horizontal+vertical scanline bridge (handles dark lower bumper intakes where
  // a 1-2px thin front lip dipped slightly below 0.44 alpha)
  const rowSpanLeft = new Int32Array(h).fill(-1);
  const rowSpanRight = new Int32Array(h).fill(-1);

  for (let y = 0; y < h; y++) {
    const off = y * w;
    let first = -1;
    let last = -1;
    let activeCount = 0;
    for (let x = 0; x < w; x++) {
      if (out[off + x] >= 0.46) {
        if (first < 0) first = x;
        last = x;
        activeCount++;
      }
    }
    if (first >= 0 && last > first + 4) {
      const span = last - first + 1;
      if (activeCount / span >= 0.42) {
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
      if (out[y * w + x] >= 0.46) {
        if (first < 0) first = y;
        last = y;
        activeCount++;
      }
    }
    if (first >= 0 && last > first + 4) {
      const span = last - first + 1;
      if (activeCount / span >= 0.36) {
        colSpanTop[x] = first;
        colSpanBot[x] = last;
      }
    }
  }

  for (let y = 1; y < h - 1; y++) {
    const lx = rowSpanLeft[y];
    const rx = rowSpanRight[y];
    if (lx < 0 || rx < 0) continue;
    const off = y * w;
    const marginX = Math.max(2, Math.round((rx - lx) * 0.04));
    for (let x = lx + marginX; x <= rx - marginX; x++) {
      const ty = colSpanTop[x];
      const by = colSpanBot[x];
      if (ty < 0 || by < 0) continue;
      const marginY = Math.max(1, Math.round((by - ty) * 0.03));
      if (y >= ty + marginY && y <= by - marginY) {
        const idx = off + x;
        if (skyMask[idx] < 0.65 && out[idx] < 0.92) {
          out[idx] = Math.max(out[idx], 0.94);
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
  const win = Math.max(3, Math.round(w * 0.032));
  for (let x = minX; x <= maxX; x++) {
    let acc = 0;
    let cnt = 0;
    for (let dx = -win; dx <= win; dx++) {
      const nx = x + dx;
      if (nx >= 0 && nx < w && bottomProfileY[nx] > 0) {
        // Favor lower contact points (tires touching asphalt)
        const weight = 1 + bottomProfileY[nx] * 1.4;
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
      const horizDist = Math.abs(normX - centerNormX) / (carSpanX * 0.55);
      if (horizDist > 1.24) continue;

      const colIndex = clamp(Math.round(normX * (w - 1)), minX, maxX);
      const localBottomY =
        smoothedBottom[colIndex] > 0
          ? smoothedBottom[colIndex] * 0.78 + globalFloorY * 0.22
          : globalFloorY;

      const horizFalloff = Math.exp(-horizDist * horizDist * 2.25);

      for (let y = 0; y < h; y++) {
        const normY = (y + 0.5) / h;
        const dy = normY - localBottomY;
        if (dy < -0.025 || dy > 0.13) continue;

        // Dual-layer physically grounded shadow:
        // 1) Tight ambient occlusion right under tires & rocker panels
        const tightAo = Math.exp(-(dy * dy) / (2 * 0.01 * 0.01)) * (horizDist <= 1.02 ? 1 : 0.3);
        // 2) Soft showroom softbox floor penumbra below the car
        const softFloor =
          dy >= -0.006 ? Math.exp(-(dy * dy) / (2 * 0.042 * 0.042)) * 0.56 : 0;

        const insideCarSuppress = 1 - smoothstep(0.5, 0.9, carMask[y * w + x]);
        const shadowVal = clamp01((tightAo * 0.88 + softFloor) * horizFalloff * insideCarSuppress);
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
 * Tier 3 Instant Smoothed-Channel Optical + Geodesic Asphalt/Sky Flood Segmenter (< 30ms).
 * Pre-smooths color channels before gradient/flooding so coarse asphalt pebble noise never blocks
 * road detection, and floods background parking lots cleanly from all outer margins!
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
  const smoothRad = Math.max(2, Math.min(5, Math.round(Math.min(w, h) * 0.008)));
  const sR = boxMean2D(rCh, w, h, smoothRad);
  const sG = boxMean2D(gCh, w, h, smoothRad);
  const sB = boxMean2D(bCh, w, h, smoothRad);
  const sLuma = boxMean2D(luma, w, h, smoothRad);

  const grad = new Float32Array(n);
  const sGrad = new Float32Array(n);
  const sat = new Float32Array(n);

  for (let y = 0; y < h; y++) {
    const off = y * w;
    const yUp = Math.max(0, y - 1) * w;
    const yDn = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const i = off + x;
      const xL = Math.max(0, x - 1);
      const xR = Math.min(w - 1, x + 1);
      const gx =
        Math.abs(luma[off + xR] - luma[off + xL]) +
        0.5 * Math.abs(rCh[off + xR] - rCh[off + xL]) +
        0.5 * Math.abs(bCh[off + xR] - bCh[off + xL]);
      const gy =
        Math.abs(luma[yDn + x] - luma[yUp + x]) +
        0.5 * Math.abs(rCh[yDn + x] - rCh[yUp + x]) +
        0.5 * Math.abs(bCh[yDn + x] - bCh[yUp + x]);
      grad[i] = Math.min(1, Math.hypot(gx, gy));

      const sgx =
        Math.abs(sLuma[off + xR] - sLuma[off + xL]) +
        0.65 * Math.abs(sR[off + xR] - sR[off + xL]) +
        0.65 * Math.abs(sB[off + xR] - sB[off + xL]);
      const sgy =
        Math.abs(sLuma[yDn + x] - sLuma[yUp + x]) +
        0.65 * Math.abs(sR[yDn + x] - sR[yUp + x]) +
        0.65 * Math.abs(sB[yDn + x] - sB[yUp + x]);
      sGrad[i] = Math.min(1, Math.hypot(sgx, sgy));

      const mx = Math.max(rCh[i], gCh[i], bCh[i]);
      const mn = Math.min(rCh[i], gCh[i], bCh[i]);
      sat[i] = mx - mn;
    }
  }

  // 1. Top-connected atmospheric sky flood (smoothed channels handle both blue & overcast clouds)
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
      const isBlueSky = sB[i] > sR[i] * 1.03 && sB[i] >= sG[i] * 0.94 && sLuma[i] > 0.24;
      const isBrightOvercast = sLuma[i] > 0.56 && sat[i] < 0.22 && sGrad[i] < 0.1;
      if ((isBlueSky || isBrightOvercast) && sGrad[i] < 0.13) {
        skyVisited[i] = 1;
        skyCoarse[i] = 1;
        queue[qTail++] = i;
        seedR += sR[i];
        seedG += sG[i];
        seedB += sB[i];
        seedCount++;
      }
    }
  }

  const maxSkyY = Math.round(h * 0.62);
  if (seedCount > w * 0.16) {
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
          Math.abs(sR[ni] - sR[curr]) +
          Math.abs(sG[ni] - sG[curr]) +
          Math.abs(sB[ni] - sB[curr]);
        const seedDiff =
          Math.abs(sR[ni] - meanSkyR) +
          Math.abs(sG[ni] - meanSkyG) +
          Math.abs(sB[ni] - meanSkyB);
        const isBlueish = sB[ni] >= sR[ni] * 0.91;
        if (stepDiff < 0.14 && seedDiff < 0.52 && sGrad[ni] < 0.14 && sLuma[ni] > 0.22 && isBlueish) {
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

  // 2. Detect Interior Cabin vs Exterior Car Shot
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

  // 3. Smoothed Texture-Tolerant Asphalt / Ground / Lot Flood (from bottom AND lower side margins!)
  const groundVisited = new Uint8Array(n);
  const groundCoarse = new Float32Array(n);
  qHead = 0;
  qTail = 0;
  let gndR = 0;
  let gndG = 0;
  let gndB = 0;
  let gndSeedCnt = 0;

  const botStartRow = Math.max(0, h - Math.max(3, Math.round(h * 0.08)));
  for (let y = botStartRow; y < h; y++) {
    const off = y * w;
    for (let x = 0; x < w; x++) {
      const i = off + x;
      if (sGrad[i] < 0.14 && sat[i] < 0.22) {
        groundVisited[i] = 1;
        groundCoarse[i] = 1;
        queue[qTail++] = i;
        gndR += sR[i];
        gndG += sG[i];
        gndB += sB[i];
        gndSeedCnt++;
      }
    }
  }

  // Also seed left/right outer margins below horizon if they match the bottom asphalt color
  const meanGr = gndSeedCnt > 0 ? gndR / gndSeedCnt : 0.45;
  const meanGg = gndSeedCnt > 0 ? gndG / gndSeedCnt : 0.45;
  const meanGb = gndSeedCnt > 0 ? gndB / gndSeedCnt : 0.45;

  const sideBandStart = Math.round(h * 0.48);
  const sideMargin = Math.max(2, Math.round(w * 0.04));
  for (let y = sideBandStart; y < botStartRow; y++) {
    const off = y * w;
    for (let x = 0; x < w; x++) {
      if (x >= sideMargin && x < w - sideMargin) continue;
      const i = off + x;
      if (groundVisited[i] || skyCoarse[i] > 0.5) continue;
      const d =
        Math.abs(sR[i] - meanGr) + Math.abs(sG[i] - meanGg) + Math.abs(sB[i] - meanGb);
      if (d < 0.28 && sGrad[i] < 0.1 && sat[i] < 0.18) {
        groundVisited[i] = 1;
        groundCoarse[i] = 1;
        queue[qTail++] = i;
      }
    }
  }

  const minGroundY = Math.round(h * 0.46);
  if (qTail > 0) {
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
          Math.abs(sR[ni] - sR[curr]) +
          Math.abs(sG[ni] - sG[curr]) +
          Math.abs(sB[ni] - sB[curr]);
        const seedDiff =
          Math.abs(sR[ni] - meanGr) +
          Math.abs(sG[ni] - meanGg) +
          Math.abs(sB[ni] - meanGb);
        const sSat = Math.max(sR[ni], sG[ni], sB[ni]) - Math.min(sR[ni], sG[ni], sB[ni]);
        const ny = cy / h;
        const gradLimit = ny < 0.6 ? 0.075 : 0.105;
        // Stop cleanly at dark tires, under-car shadow, or glossy car paint/glass edges!
        if (
          stepDiff < 0.1 &&
          seedDiff < 0.35 &&
          sGrad[ni] < gradLimit &&
          sLuma[ni] > 0.11 &&
          sSat < 0.18
        ) {
          groundVisited[ni] = 1;
          groundCoarse[ni] = 1;
          queue[qTail++] = ni;
        }
      }
    }
  }

  // 4. Outer Border Background Swatches (using smoothed RGB to ignore asphalt grain)
  const bgSamplesR: number[] = [];
  const bgSamplesG: number[] = [];
  const bgSamplesB: number[] = [];
  const marginX = Math.max(2, Math.round(w * 0.08));
  const marginY = Math.max(2, Math.round(h * 0.1));

  for (let y = 0; y < h; y += 2) {
    const off = y * w;
    for (let x = 0; x < w; x += 2) {
      const isBorder = x < marginX || x >= w - marginX || y < marginY || y >= h - marginY;
      if (!isBorder) continue;
      const i = off + x;
      bgSamplesR.push(sR[i]);
      bgSamplesG.push(sG[i]);
      bgSamplesB.push(sB[i]);
    }
  }

  const stride = Math.max(1, Math.floor(bgSamplesR.length / 56));
  const swatchR: number[] = [];
  const swatchG: number[] = [];
  const swatchB: number[] = [];
  for (let s = 0; s < bgSamplesR.length && swatchR.length < 56; s += stride) {
    swatchR.push(bgSamplesR[s]);
    swatchG.push(bgSamplesG[s]);
    swatchB.push(bgSamplesB[s]);
  }

  // Local edge density on smoothed channels highlights real car contours (not asphalt pebbles)
  const localEdgeEnergy = boxMean2D(sGrad, w, h, Math.max(3, Math.round(Math.min(w, h) * 0.025)));

  const carCoarse = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const ny = (y + 0.5) / h;
    const off = y * w;
    const dy = (ny - 0.54) / 0.33;
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5) / w;
      const i = off + x;
      if (skyCoarse[i] > 0.65 || groundCoarse[i] > 0.75) {
        carCoarse[i] = 0;
        continue;
      }

      const dx = (nx - 0.5) / 0.42;
      const spatialPrior = clamp01(1.12 - (dx * dx * 0.65 + dy * dy * 0.72));
      if (spatialPrior <= 0.06) {
        carCoarse[i] = 0;
        continue;
      }

      let minBgDist = 999;
      const pr = sR[i];
      const pg = sG[i];
      const pb = sB[i];
      for (let s = 0; s < swatchR.length; s++) {
        const d =
          Math.abs(pr - swatchR[s]) + Math.abs(pg - swatchG[s]) + Math.abs(pb - swatchB[s]);
        if (d < minBgDist) minBgDist = d;
      }

      const colorContrast = smoothstep(0.14, 0.44, minBgDist);
      const structureScore = smoothstep(0.032, 0.14, localEdgeEnergy[i]);
      const wheelZoneBoost =
        ny > 0.44 && ny < 0.85 && nx > 0.12 && nx < 0.88 && sLuma[i] < 0.15 ? 0.42 : 0;

      const groundPenalty = groundCoarse[i] * 0.98;
      const rawScore =
        (colorContrast * 0.56 + structureScore * 0.30 + spatialPrior * 0.24 + wheelZoneBoost) *
          smoothstep(0.08, 0.48, spatialPrior) -
        groundPenalty;

      carCoarse[i] = clamp01(smoothstep(0.32, 0.62, rawScore));
    }
  }

  return {
    carCoarse,
    skyCoarse,
    groundCoarse,
    shotZone: "exterior",
  };
}

let sharedRmbgBundlePromise: Promise<{ model: any; processor: any; RawImage: any } | null> | null =
  null;
let sharedSegformerPipelinePromise: Promise<any | null> | null = null;

async function getBrowserRmbgBundle(): Promise<{
  model: any;
  processor: any;
  RawImage: any;
} | null> {
  if (typeof window === "undefined") return null;
  if (isMobileConstrainedBrowser()) return null;
  if (!sharedRmbgBundlePromise) {
    sharedRmbgBundlePromise = (async () => {
      try {
        const { AutoModel, AutoProcessor, RawImage, env } = await import(
          "@huggingface/transformers"
        );
        env.allowLocalModels = false;
        const [model, processor] = await Promise.all([
          AutoModel.from_pretrained("briaai/RMBG-1.4", { dtype: "q8" }),
          AutoProcessor.from_pretrained("briaai/RMBG-1.4", {
            config: {
              do_normalize: true,
              do_pad: false,
              do_rescale: true,
              do_resize: true,
              image_mean: [0.5, 0.5, 0.5],
              feature_extractor_type: "ImageFeatureExtractor",
              image_std: [1, 1, 1],
              resample: 2,
              rescale_factor: 0.00392156862745098,
              size: { width: 1024, height: 1024 },
            },
          }),
        ]);
        return { model, processor, RawImage };
      } catch {
        sharedRmbgBundlePromise = null;
        return null;
      }
    })();
  }
  return sharedRmbgBundlePromise;
}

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
        sharedSegformerPipelinePromise = null;
        return null;
      }
    })();
  }
  return sharedSegformerPipelinePromise;
}

export interface NeuralSegMasks {
  car: Float32Array;
  sky?: Float32Array;
  ground?: Float32Array;
  vehicleCoverage: number;
  engineKind: "neural_rmbg_guided" | "neural_segformer_guided";
}

async function runRmbgMattingWithTimeout(
  canvasDataUrl: string,
  dstW: number,
  dstH: number,
  timeoutMs: number,
): Promise<NeuralSegMasks | null> {
  try {
    const bundle = await Promise.race([
      getBrowserRmbgBundle(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (!bundle) return null;

    const result: Float32Array | null = await Promise.race([
      (async () => {
        const image = await bundle.RawImage.fromURL(canvasDataUrl);
        const { pixel_values } = await bundle.processor(image);
        const { output } = await bundle.model({ input: pixel_values });
        const maskImg = await bundle.RawImage.fromTensor(
          output[0].mul(255).to("uint8"),
        ).resize(dstW, dstH);
        const raw = maskImg.data as Uint8Array | Uint8ClampedArray;
        const out = new Float32Array(dstW * dstH);
        for (let i = 0; i < out.length; i++) {
          out[i] = clamp01(raw[i] / 255);
        }
        return out;
      })(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (!result) return null;

    let sumCar = 0;
    for (let i = 0; i < result.length; i++) sumCar += result[i];
    const vehicleCoverage = sumCar / Math.max(1, result.length);
    // Reject pathological empty/full-frame masks (e.g. interior shots where RMBG flags 95% of frame)
    if (vehicleCoverage < 0.04 || vehicleCoverage > 0.88) return null;

    return {
      car: result,
      vehicleCoverage,
      engineKind: "neural_rmbg_guided",
    };
  } catch {
    return null;
  }
}

async function runSegformerFallbackWithTimeout(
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
      const channels =
        maskObj.channels || Math.max(1, Math.round(rawData.length / (maskObj.width * maskObj.height)));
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
      engineKind: "neural_segformer_guided",
    };
  } catch {
    return null;
  }
}

/**
 * Analyzes per-zone histograms (Car Subject vs Sky vs Background) to compute optimal
 * Lightroom-style Auto-Exposure, Shadow Lift, Highlight Recovery, Overcast Sky detection, and Neutral White Balance!
 */
export function computeMaskedPhotoAutoTelemetry(
  rCh: Float32Array,
  gCh: Float32Array,
  bCh: Float32Array,
  luma: Float32Array,
  carMask: Float32Array,
  skyMask: Float32Array,
  shotZone: "exterior" | "interior",
  meta?: {
    width?: number;
    height?: number;
    carCoverage?: number;
    groundCoverage?: number;
  },
): MaskedPhotoAutoTelemetry {
  const n = luma.length;
  const carHist = new Float64Array(64);
  const satHist = new Float64Array(64);
  const darkChHist = new Float64Array(64);
  let carWeightSum = 0;
  let carSatSum = 0;
  let carGlareWeight = 0;
  let carShadowCrushWeight = 0;
  let darkChWeightSum = 0;
  let skyLumaSum = 0;
  let skySatSum = 0;
  let skyWeightSum = 0;
  let bgLumaSum = 0;
  let bgWeightSum = 0;
  let ambientWarmSum = 0;
  let ambientWarmWeight = 0;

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

    const r = rCh[i];
    const g = gCh[i];
    const b = bCh[i];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const chroma = mx - mn;
    const hsvSat = mx > 0.04 ? chroma / mx : 0;

    if (cm > 0.25) {
      const bin = Math.min(63, Math.floor(l * 64));
      carHist[bin] += cm;
      const satBin = Math.min(63, Math.floor(clamp01(hsvSat) * 64));
      satHist[satBin] += cm;
      carSatSum += hsvSat * cm;
      carWeightSum += cm;
      if (l > 0.88) carGlareWeight += cm;
      if (l < 0.11) carShadowCrushWeight += cm;
    }

    // Scene dark-channel histogram outside sky measures atmospheric haze/veil accurately even on white cars
    const nonSkyW = 1 - sm * 0.92;
    if (nonSkyW > 0.15) {
      const dBin = Math.min(63, Math.floor(clamp01(mn) * 64));
      darkChHist[dBin] += nonSkyW;
      darkChWeightSum += nonSkyW;
    }

    if (sm > 0.25) {
      skyLumaSum += l * sm;
      skySatSum += chroma * sm;
      skyWeightSum += sm;
    }
    if (bm > 0.2) {
      bgLumaSum += l * bm;
      bgWeightSum += bm;
    }

    // Ambient warmth sampled from bright sky + sunlit neutral ground/lot
    if (sm > 0.2 || (bm > 0.25 && l > 0.32 && chroma < 0.32)) {
      const aw = sm > 0.2 ? sm * 0.7 : bm * 0.5;
      ambientWarmSum += (r - b) * aw;
      ambientWarmWeight += aw;
    }

    if (sm < 0.3 && chroma < 0.14 && l > 0.14 && l < 0.86) {
      const wNeutral = (1 - chroma / 0.14) * (0.4 + 0.6 * cm);
      wbRSum += r * wNeutral;
      wbGSum += g * wNeutral;
      wbBSum += b * wNeutral;
      wbWeight += wNeutral;
    }
  }

  const percentileFrom = (hist: Float64Array, total: number, p: number, fallback: number): number => {
    if (total <= 1e-5) return fallback;
    const target = total * p;
    let acc = 0;
    for (let b = 0; b < 64; b++) {
      acc += hist[b];
      if (acc >= target) {
        return (b + 0.5) / 64;
      }
    }
    return 0.95;
  };

  const carP10Luma = percentileFrom(carHist, carWeightSum, 0.1, 0.2);
  const carMedianLuma = percentileFrom(carHist, carWeightSum, 0.5, 0.45);
  const carP90Luma = percentileFrom(carHist, carWeightSum, 0.9, 0.75);
  const carMeanSat = carWeightSum > 1e-5 ? clamp01(carSatSum / carWeightSum) : 0.18;
  const carP90Sat = percentileFrom(satHist, carWeightSum, 0.9, 0.28);
  const carGlarePct = carWeightSum > 1e-5 ? clamp01(carGlareWeight / carWeightSum) : 0;
  const carShadowCrushPct = carWeightSum > 1e-5 ? clamp01(carShadowCrushWeight / carWeightSum) : 0;
  const carDynamicRange = clamp01(carP90Luma - carP10Luma);

  const sceneBlackFloorP10 = percentileFrom(darkChHist, darkChWeightSum, 0.1, 0.08);
  const hazeIndex = clamp01((sceneBlackFloorP10 - 0.06) / 0.22);

  const skyCoverage = skyWeightSum / Math.max(1, n);
  const carCoverage =
    meta?.carCoverage !== undefined ? meta.carCoverage : carWeightSum / Math.max(1, n);
  const groundCoverage = meta?.groundCoverage ?? 0.22;

  const skyMeanLuma = skyWeightSum > 1e-4 ? skyLumaSum / skyWeightSum : 0.62;
  const skyMeanSat = skyWeightSum > 1e-4 ? skySatSum / skyWeightSum : 0.18;
  const bgMeanLuma = bgWeightSum > 1e-4 ? bgLumaSum / bgWeightSum : 0.45;
  const ambientWarmth =
    ambientWarmWeight > 1e-4 ? clamp(ambientWarmSum / ambientWarmWeight, -0.6, 0.6) : 0;

  // Measure subject edge acutance (sharpness) inside carMask so soft phone photos get stronger CAS
  // while already tack-sharp DSLR photos avoid over-sharpening artifacts
  let sharpnessScore = 0.52;
  const mw = meta?.width ?? 0;
  const mh = meta?.height ?? 0;
  if (mw >= 16 && mh >= 16 && mw * mh === n) {
    let gradSum = 0;
    let gradCount = 0;
    for (let y = 1; y < mh - 1; y += 2) {
      const row = y * mw;
      for (let x = 1; x < mw - 1; x += 2) {
        const idx = row + x;
        if (carMask[idx] < 0.35) continue;
        const gx = Math.abs(luma[idx + 1] - luma[idx - 1]);
        const gy = Math.abs(luma[idx + mw] - luma[idx - mw]);
        gradSum += (gx + gy) * 0.5;
        gradCount++;
      }
    }
    if (gradCount > 24) {
      sharpnessScore = clamp01(gradSum / gradCount / 0.105);
    }
  }

  const isOvercastSky =
    shotZone === "exterior" &&
    skyCoverage > 0.04 &&
    skyMeanLuma > 0.62 &&
    skyMeanSat < 0.13;

  // Classify subject paint tone & chromatic richness
  const paintTone: PhotoPaintTone =
    carMedianLuma < 0.34
      ? "dark"
      : carMedianLuma > 0.6 && carMeanSat < 0.26
        ? "bright"
        : "mid";

  const paintColorFamily: PhotoPaintColorFamily =
    carMeanSat < 0.14 && carP90Sat < 0.28
      ? "achromatic"
      : carMeanSat >= 0.35 || carP90Sat >= 0.66
        ? "vivid_color"
        : "muted_color";

  // Classify per-photo framing composition
  const framingType: PhotoFramingType =
    shotZone === "interior"
      ? "interior_cabin"
      : carCoverage > 0.66 || (skyCoverage < 0.015 && groundCoverage < 0.045 && carCoverage > 0.52)
        ? "closeup_detail"
        : carCoverage < 0.22 && 1 - carCoverage > 0.6
          ? "wide_lot"
          : "hero_three_quarter";

  // Scene-aware Pro Camera Exposure Metering:
  // For exteriors, blend subject, ground/lot brightness, and highlight headroom so naturally dark
  // paint (black, dark blue, dark gray) stays deep and glossy instead of being pushed to 50% gray!
  const sceneMeter =
    carMedianLuma * 0.35 + bgMeanLuma * 0.45 + Math.min(0.76, carP90Luma) * 0.2;

  const lightingCondition: PhotoLightingCondition =
    shotZone === "interior"
      ? "interior_cabin"
      : sceneMeter < 0.28 && carP90Luma < 0.72
        ? "low_light"
        : skyCoverage > 0.07 && skyMeanLuma > 0.78 && carMedianLuma < 0.35 && bgMeanLuma < 0.42
          ? "backlit_hdr"
          : carGlarePct > 0.14 || (carDynamicRange > 0.64 && carP90Luma > 0.85 && !isOvercastSky)
            ? "harsh_sun"
            : ambientWarmth > 0.075 && !isOvercastSky && carMedianLuma >= 0.24
              ? "golden_hour"
              : hazeIndex > 0.32 || (carDynamicRange < 0.34 && carMedianLuma > 0.28)
                ? "hazy_flat"
                : isOvercastSky
                  ? "overcast_soft"
                  : "balanced_daylight";

  let autoExposureEv: number;
  if (shotZone === "interior") {
    const targetInterior = 0.43;
    autoExposureEv = clamp(
      Math.log2(targetInterior / Math.max(0.14, carMedianLuma)) * 0.5,
      -0.24,
      0.38,
    );
  } else {
    const targetScene = paintTone === "bright" ? 0.44 : 0.46;
    autoExposureEv = clamp(
      Math.log2(targetScene / Math.max(0.15, sceneMeter)) * 0.48,
      -0.26,
      0.38,
    );
    // Protect bright white/silver clearcoat highlights from clipping
    if (carP90Luma > 0.86 && autoExposureEv > 0.03) {
      autoExposureEv = Math.min(autoExposureEv, 0.03);
    }
  }

  // Lift dark wheel wells, alloy spokes, and dark leather cabins cleanly while preserving glossy blacks
  const shadowDeficit = clamp01((0.22 - carP10Luma) / 0.18);
  const autoShadows =
    shotZone === "interior"
      ? clamp(0.18 + shadowDeficit * 0.22, 0.18, 0.4)
      : clamp(0.05 + shadowDeficit * 0.16, 0.04, 0.22);

  // Recover bright clearcoat speculars & overcast sky blowouts
  const highlightExcess = clamp01((Math.max(carP90Luma, skyMeanLuma) - 0.72) / 0.26);
  const autoHighlights = -clamp(0.1 + highlightExcess * 0.28, 0.08, 0.4);

  // Subtle neutral white-balance cast correction (removes dull blue shade or green fluorescent cast,
  // while carefully protecting natural golden-hour sunset warmth!)
  let autoTemperature = 0;
  let autoTint = 0;
  if (wbWeight > 12) {
    const mr = wbRSum / wbWeight;
    const mg = wbGSum / wbWeight;
    const mb = wbBSum / wbWeight;
    const maxWbTemp = lightingCondition === "low_light" || shotZone === "interior" ? 0.25 : 0.22;
    autoTemperature = clamp((mb - mr) * 1.15, -maxWbTemp, maxWbTemp);
    if (lightingCondition === "golden_hour" && autoTemperature < 0) {
      autoTemperature *= 0.32;
    }
    const rbAvg = 0.5 * (mr + mb);
    autoTint = clamp((mg - rbAvg) * 1.1, -0.16, 0.16);
  }

  const autoSkyRecovery =
    skyCoverage > 0.025 ? clamp01(0.35 + (skyMeanLuma - 0.55) * 1.25) : 0.25;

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
    isOvercastSky,
    carMeanSat,
    carP90Sat,
    carGlarePct,
    carShadowCrushPct,
    carDynamicRange,
    hazeIndex,
    sharpnessScore,
    ambientWarmth,
    paintTone,
    paintColorFamily,
    lightingCondition,
    framingType,
  };
}

function packRgbaMaskPixels(
  carMask: Float32Array,
  skyMask: Float32Array,
  groundMask: Float32Array,
  contactShadowMask: Float32Array,
): Uint8ClampedArray {
  const n = carMask.length;
  const rgbaMaskPixels = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    rgbaMaskPixels[o] = Math.round(clamp01(carMask[i]) * 255);
    rgbaMaskPixels[o + 1] = Math.round(clamp01(skyMask[i]) * 255);
    rgbaMaskPixels[o + 2] = Math.round(clamp01(groundMask[i]) * 255);
    rgbaMaskPixels[o + 3] = Math.round(clamp01(contactShadowMask[i]) * 255);
  }
  return rgbaMaskPixels;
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
  let engineUsed: MaskEngineKind = "optical_guided";

  // Keep interior photos in interior mode even if RMBG ran (cabin shots shouldn't be cut out!)
  if (neuralOverride && neuralOverride.vehicleCoverage >= 0.045 && shotZone === "exterior") {
    engineUsed = neuralOverride.engineKind || "neural_segformer_guided";
    shotZone = "exterior";
    coarseCar = new Float32Array(neuralOverride.car);

    // Fuse neural sky & ground with optical top/bottom connectivity so stray reflections aren't mislabeled
    coarseSky = new Float32Array(n);
    coarseGround = new Float32Array(n);
    const hasNeuralSky = Boolean(neuralOverride.sky);
    const hasNeuralGround = Boolean(neuralOverride.ground);
    for (let i = 0; i < n; i++) {
      const notCar = 1 - coarseCar[i];
      coarseSky[i] = clamp01(
        (hasNeuralSky
          ? Math.max(neuralOverride.sky![i], optical.skyCoarse[i] * 0.65)
          : optical.skyCoarse[i]) * notCar,
      );
      coarseGround[i] = clamp01(
        (hasNeuralGround
          ? Math.max(neuralOverride.ground![i], optical.groundCoarse[i] * 0.65)
          : optical.groundCoarse[i]) * notCar,
      );
    }
  }

  if (shotZone === "exterior") {
    // 1. Keep ONLY the hero car (eliminates distant parked cars & stray lot clutter)
    coarseCar = isolateHeroCarComponent(coarseCar, width, height, 0.42);
    // 2. Shave off thin lampposts / light poles / flagpoles sticking out above the roof
    coarseCar = pruneThinVerticalProtrusions(coarseCar, width, height);
    // 3. Re-isolate after pole pruning in case a lamppost head became detached
    coarseCar = isolateHeroCarComponent(coarseCar, width, height, 0.42);
    // 4. Fill enclosed windshield, window, grille, and bumper air-intake holes cleanly
    coarseCar = fillEnclosedVehicleSilhouetteHoles(coarseCar, coarseSky, width, height);
  }

  // RMBG already outputs a sharp 1024x1024 alpha matte, so use a tighter edge-preserving guided radius
  const guideRadius =
    engineUsed === "neural_rmbg_guided"
      ? Math.max(3, Math.round(Math.min(width, height) * 0.008))
      : Math.max(4, Math.round(Math.min(width, height) * 0.014));
  const guidedCarRaw = guidedFilterRgb(
    rCh,
    gCh,
    bCh,
    coarseCar,
    width,
    height,
    guideRadius,
    engineUsed === "neural_rmbg_guided" ? 0.001 : 0.0016,
  );
  const guidedSkyRaw = guidedFilterRgb(rCh, gCh, bCh, coarseSky, width, height, guideRadius + 1, 0.0022);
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
  const rawSkyMask = new Float32Array(n);
  const rawGroundMask = new Float32Array(n);
  let skySum = 0;
  let groundSum = 0;

  for (let i = 0; i < n; i++) {
    const cm =
      shotZone === "interior"
        ? clamp01(guidedCarRaw[i])
        : smoothstep(0.24, 0.76, guidedCarRaw[i]);
    carMask[i] = cm;
    const rawS = smoothstep(0.2, 0.78, guidedSkyRaw[i]);
    const rawG = smoothstep(0.18, 0.78, guidedGroundRaw[i]);
    rawSkyMask[i] = rawS;
    rawGroundMask[i] = rawG;
    const availBg = 1 - cm * (shotZone === "interior" ? 0.35 : 0.96);
    const sm = clamp01(rawS * availBg);
    const gm = clamp01(rawG * availBg * (1 - sm));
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

  const groundCoverage = groundSum / Math.max(1, n);
  const telemetry = computeMaskedPhotoAutoTelemetry(
    rCh,
    gCh,
    bCh,
    luma,
    carMask,
    skyMask,
    shotZone,
    {
      width,
      height,
      carCoverage: bbox.coverage,
      groundCoverage,
    },
  );

  const rgbaMaskPixels = packRgbaMaskPixels(carMask, skyMask, groundMask, contactShadow);

  return {
    width,
    height,
    carMask,
    originalCarMask: new Float32Array(carMask),
    skyMask,
    originalSkyMask: new Float32Array(skyMask),
    rawSkyMask,
    groundMask,
    originalGroundMask: new Float32Array(groundMask),
    rawGroundMask,
    contactShadowMask: contactShadow,
    rgbaMaskPixels,
    carBBox: bbox,
    shotZone,
    engineUsed,
    skyCoverage: skySum / Math.max(1, n),
    groundCoverage: groundSum / Math.max(1, n),
    telemetry,
    guideR: rCh,
    guideG: gCh,
    guideB: bCh,
    guideLuma: luma,
    manuallyRefined: false,
  };
}

/**
 * Applies an interactive manual refinement brush stroke (`add` -> +Car, `erase` -> -Car / Background)
 * in normalized image coordinates `(normX, normY) in [0..1]` and returns a new immutable `CarPhotoSemanticMasks`
 * snapshot with updated `rgbaMaskPixels`, `carBBox`, `contactShadowMask`, and `telemetry`.
 */
export function applyManualMaskBrushStroke(
  masks: CarPhotoSemanticMasks,
  params: {
    normX: number;
    normY: number;
    radiusNorm: number; // e.g. 0.035
    mode: "add" | "erase";
    hardness?: number; // 0..1 (default 0.65)
    strength?: number; // 0..1 (default 0.92)
  },
): CarPhotoSemanticMasks {
  const { width: w, height: h } = masks;
  const nextCar = new Float32Array(masks.carMask);
  const cx = clamp01(params.normX) * w;
  const cy = clamp01(params.normY) * h;
  const radiusPx = Math.max(3, clamp(params.radiusNorm, 0.006, 0.25) * Math.max(w, h));
  const hardness = clamp(params.hardness ?? 0.65, 0.1, 0.98);
  const strength = clamp(params.strength ?? 0.92, 0.1, 1.0);
  const innerR = radiusPx * hardness;
  const targetVal = params.mode === "add" ? 1 : 0;

  const x0 = Math.max(0, Math.floor(cx - radiusPx - 1));
  const x1 = Math.min(w - 1, Math.ceil(cx + radiusPx + 1));
  const y0 = Math.max(0, Math.floor(cy - radiusPx - 1));
  const y1 = Math.min(h - 1, Math.ceil(cy + radiusPx + 1));

  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy;
    const off = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      const dist = Math.hypot(dx, dy);
      if (dist >= radiusPx) continue;
      const falloff =
        dist <= innerR ? 1 : 1 - smoothstep(innerR, radiusPx, dist);
      const alpha = falloff * strength;
      const idx = off + x;
      nextCar[idx] = clamp01(nextCar[idx] * (1 - alpha) + targetVal * alpha);
    }
  }

  return rebuildDerivedMasksFromCarMask(masks, nextCar, true);
}

/**
 * Resets any manual brush strokes back to the original AI-generated `originalCarMask`,
 * `originalSkyMask`, and `originalGroundMask`.
 */
export function resetManualMaskEdits(masks: CarPhotoSemanticMasks): CarPhotoSemanticMasks {
  return rebuildDerivedMasksFromCarMask(masks, new Float32Array(masks.originalCarMask), false);
}

function rebuildDerivedMasksFromCarMask(
  masks: CarPhotoSemanticMasks,
  nextCarMask: Float32Array,
  manuallyRefined: boolean,
): CarPhotoSemanticMasks {
  const { width: w, height: h, shotZone } = masks;
  const n = w * h;
  const baseSky = masks.originalSkyMask ?? masks.skyMask;
  const baseGround = masks.originalGroundMask ?? masks.groundMask;
  const rawSky = masks.rawSkyMask;
  const rawGround = masks.rawGroundMask;
  const nextSky = new Float32Array(n);
  const nextGround = new Float32Array(n);
  const carWeight = shotZone === "interior" ? 0.35 : 0.96;
  let skySum = 0;
  let groundSum = 0;

  if (!manuallyRefined && masks.originalSkyMask && masks.originalGroundMask) {
    for (let i = 0; i < n; i++) {
      const sm = baseSky[i];
      const gm = baseGround[i];
      nextSky[i] = sm;
      nextGround[i] = gm;
      skySum += sm;
      groundSum += gm;
    }
  } else if (rawSky && rawGround) {
    for (let i = 0; i < n; i++) {
      const nextAvailBg = 1 - nextCarMask[i] * carWeight;
      const sm = clamp01(rawSky[i] * nextAvailBg);
      const gm = clamp01(rawGround[i] * nextAvailBg * (1 - sm));
      nextSky[i] = sm;
      nextGround[i] = gm;
      skySum += sm;
      groundSum += gm;
    }
  } else {
    for (let i = 0; i < n; i++) {
      const origCar = masks.originalCarMask[i];
      const nextCar = nextCarMask[i];
      if (Math.abs(nextCar - origCar) < 1e-6) {
        const sm = baseSky[i];
        const gm = baseGround[i];
        nextSky[i] = sm;
        nextGround[i] = gm;
        skySum += sm;
        groundSum += gm;
      } else {
        const origAvailBg = Math.max(1e-4, 1 - origCar * carWeight);
        const nextAvailBg = 1 - nextCar * carWeight;
        const origSky = baseSky[i];
        const estRawSky = clamp01(origSky / origAvailBg);
        const estRawGround = clamp01(
          baseGround[i] / Math.max(1e-4, origAvailBg * Math.max(1e-4, 1 - origSky)),
        );
        const sm = clamp01(estRawSky * nextAvailBg);
        const gm = clamp01(estRawGround * nextAvailBg * (1 - sm));
        nextSky[i] = sm;
        nextGround[i] = gm;
        skySum += sm;
        groundSum += gm;
      }
    }
  }

  const { bbox, contactShadow } = computeCarBBoxAndContactShadow(
    nextCarMask,
    w,
    h,
    shotZone === "interior",
  );

  const groundCoverage = groundSum / Math.max(1, n);
  const telemetry =
    masks.guideR && masks.guideG && masks.guideB && masks.guideLuma
      ? computeMaskedPhotoAutoTelemetry(
          masks.guideR,
          masks.guideG,
          masks.guideB,
          masks.guideLuma,
          nextCarMask,
          nextSky,
          shotZone,
          {
            width: w,
            height: h,
            carCoverage: bbox.coverage,
            groundCoverage,
          },
        )
      : masks.telemetry;

  const rgbaMaskPixels = packRgbaMaskPixels(nextCarMask, nextSky, nextGround, contactShadow);

  return {
    ...masks,
    carMask: nextCarMask,
    skyMask: nextSky,
    groundMask: nextGround,
    contactShadowMask: contactShadow,
    rgbaMaskPixels,
    carBBox: bbox,
    skyCoverage: skySum / Math.max(1, n),
    groundCoverage: groundSum / Math.max(1, n),
    telemetry,
    manuallyRefined,
  };
}

/**
 * Browser entry point: downscales any HTMLImageElement / HTMLCanvasElement / ImageBitmap to an
 * optimal semantic working resolution (default 640px long edge), runs Neural RMBG-1.4 Hero-Car
 * Matting (fallback SegFormer-B0) + Post-Processing + 3-Channel RGB Edge-Guided Matting, and returns
 * WebGL-ready RGBA semantic masks + auto-telemetry.
 */
export async function segmentCarPhotoSource(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  options?: SegmentCarPhotoOptions,
): Promise<CarPhotoSemanticMasks> {
  const maxDim = options?.maxMaskDimension ?? (isMobileConstrainedBrowser() ? 384 : 640);
  const preferNeural = options?.preferNeuralAi ?? true;
  const timeoutMs = options?.neuralTimeoutMs ?? 26000;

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
    const dataUrl = workCanvas.toDataURL("image/jpeg", 0.9);
    neuralMasks = await runRmbgMattingWithTimeout(dataUrl, maskW, maskH, timeoutMs);
    if (!neuralMasks) {
      neuralMasks = await runSegformerFallbackWithTimeout(
        dataUrl,
        maskW,
        maskH,
        Math.min(timeoutMs, 14000),
      );
    }
  }

  workCanvas.width = 1;
  workCanvas.height = 1;

  return segmentCarPhotoFromRgba(imgData.data, maskW, maskH, neuralMasks);
}
