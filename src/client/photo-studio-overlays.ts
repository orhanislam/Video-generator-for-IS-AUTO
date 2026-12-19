/**
 * IS AUTO Varna — Pro Automotive Photo Overlays, Framing/Crop Geometry, Dealership License Plate
 * Privacy Cover, Watermark Badge & Live RGB Histogram Engine
 *
 * Shared cleanly between the live 60 FPS interactive canvas stage and the full-resolution 4K exporter
 * so live previews and exported JPG/WEBP/PNG files are 100% WYSIWYG identical.
 */

export type PhotoCropAspectId = "original" | "4:3" | "16:9" | "4:5" | "1:1" | "9:16";

export interface PhotoCropAspectSpec {
  id: PhotoCropAspectId;
  labelBg: string;
  hintBg: string;
  ratio: number | null; // width / height, null = native
}

export const PHOTO_CROP_ASPECT_SPECS: ReadonlyArray<PhotoCropAspectSpec> = [
  { id: "original", labelBg: "Оригинал", hintBg: "Нативен формат", ratio: null },
  { id: "4:3", labelBg: "4:3", hintBg: "mobile.bg / cars.bg", ratio: 4 / 3 },
  { id: "16:9", labelBg: "16:9", hintBg: "Web / YouTube", ratio: 16 / 9 },
  { id: "4:5", labelBg: "4:5", hintBg: "Instagram Feed", ratio: 4 / 5 },
  { id: "1:1", labelBg: "1:1", hintBg: "Квадрат каталог", ratio: 1 },
  { id: "9:16", labelBg: "9:16", hintBg: "TikTok / Reels", ratio: 9 / 16 },
];

export interface PhotoFramingConfig {
  aspectRatio: PhotoCropAspectId;
  rotationDeg: number; // -8 .. +8 degrees horizon straighten
  zoom: number; // 1.0 .. 1.45
  panX: number; // -0.25 .. +0.25
  panY: number; // -0.25 .. +0.25
}

export type LicensePlateStyleId = "is_auto_dark" | "is_auto_white" | "clean_blur";

export interface PhotoLicensePlateOverlay {
  enabled: boolean;
  style: LicensePlateStyleId;
  text: string;
  subtext: string;
  centerX: number; // 0..1
  centerY: number; // 0..1
  width: number; // 0.05..0.42 (normalized to output width)
  aspectRatio: number; // EU standard ~4.3
  rotationDeg: number; // -25..+25
  skewXDeg: number; // -35..+35 (perspective shear on 3/4 angles)
}

export type WatermarkPositionId = "bottom_right" | "bottom_left" | "top_right" | "top_left";

export interface PhotoWatermarkConfig {
  enabled: boolean;
  position: WatermarkPositionId;
  opacity: number; // 0.25..1.0
  style: "glass_pill" | "minimal_text";
  brandText: string;
  subText: string;
}

export interface PhotoStudioCompositionExtras {
  framing: PhotoFramingConfig;
  licensePlate: PhotoLicensePlateOverlay;
  watermark: PhotoWatermarkConfig;
}

export function createDefaultPhotoFraming(): PhotoFramingConfig {
  return {
    aspectRatio: "original",
    rotationDeg: 0,
    zoom: 1.0,
    panX: 0,
    panY: 0,
  };
}

export function createDefaultLicensePlateOverlay(): PhotoLicensePlateOverlay {
  return {
    enabled: false,
    style: "is_auto_dark",
    text: "IS AUTO",
    subtext: "ВАРНА",
    centerX: 0.27,
    centerY: 0.67,
    width: 0.16,
    aspectRatio: 4.2,
    rotationDeg: 0,
    skewXDeg: 0,
  };
}

export function createDefaultWatermarkConfig(): PhotoWatermarkConfig {
  return {
    enabled: false,
    position: "bottom_right",
    opacity: 0.86,
    style: "glass_pill",
    brandText: "IS AUTO",
    subText: "ВАРНА",
  };
}

export function createDefaultCompositionExtras(): PhotoStudioCompositionExtras {
  return {
    framing: createDefaultPhotoFraming(),
    licensePlate: createDefaultLicensePlateOverlay(),
    watermark: createDefaultWatermarkConfig(),
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function getTargetAspectRatioValue(aspectId: PhotoCropAspectId): number | null {
  const found = PHOTO_CROP_ASPECT_SPECS.find((s) => s.id === aspectId);
  return found ? found.ratio : null;
}

/**
 * Computes exact output pixel dimensions after applying an optional aspect-ratio crop
 * (capped cleanly at `maxDim` on the long edge) plus the minimum safe auto-scale needed
 * to rotate by `rotationDeg` without exposing empty black corner triangles.
 */
export function computeFramedOutputGeometry(
  srcWidth: number,
  srcHeight: number,
  framing: PhotoFramingConfig,
  maxLongEdge = 4096,
): {
  outWidth: number;
  outHeight: number;
  effectiveScale: number;
  rotationRad: number;
} {
  const safeW = Math.max(16, Math.round(srcWidth));
  const safeH = Math.max(16, Math.round(srcHeight));
  const srcRatio = safeW / safeH;
  const targetRatio = getTargetAspectRatioValue(framing.aspectRatio) ?? srcRatio;

  let cropW = safeW;
  let cropH = safeH;
  if (Math.abs(targetRatio - srcRatio) > 0.002) {
    if (targetRatio > srcRatio) {
      cropW = safeW;
      cropH = Math.max(16, Math.round(safeW / targetRatio));
    } else {
      cropH = safeH;
      cropW = Math.max(16, Math.round(safeH * targetRatio));
    }
  }

  const capScale = Math.min(1, maxLongEdge / Math.max(cropW, cropH));
  const outWidth = Math.max(16, Math.round(cropW * capScale));
  const outHeight = Math.max(16, Math.round(cropH * capScale));

  // Minimum cover scale to map source onto output aspect, then exact inscribing scale for rotation
  const coverScale = Math.max(outWidth / safeW, outHeight / safeH);
  const clampedDeg = clamp(framing.rotationDeg || 0, -15, 15);
  const rotationRad = (clampedDeg * Math.PI) / 180;
  const absCos = Math.abs(Math.cos(rotationRad));
  const absSin = Math.abs(Math.sin(rotationRad));
  const outRatio = outWidth / outHeight;
  const rotFillScale = Math.max(
    absCos + absSin * outRatio,
    absCos + absSin / Math.max(0.1, outRatio),
  );
  const userZoom = clamp(framing.zoom || 1, 1, 1.6);

  return {
    outWidth,
    outHeight,
    effectiveScale: coverScale * rotFillScale * userZoom,
    rotationRad,
  };
}

/**
 * Draws a graded source canvas into `targetCanvas` applying horizon straightening, aspect-ratio
 * cropping, zoom, and pan without ever leaving black corners.
 */
export function drawFramedCanvas(
  sourceCanvas: HTMLCanvasElement,
  targetCanvas: HTMLCanvasElement,
  framing: PhotoFramingConfig,
  maxLongEdge = 4096,
): { outWidth: number; outHeight: number } {
  const geom = computeFramedOutputGeometry(
    sourceCanvas.width,
    sourceCanvas.height,
    framing,
    maxLongEdge,
  );
  if (targetCanvas.width !== geom.outWidth || targetCanvas.height !== geom.outHeight) {
    targetCanvas.width = geom.outWidth;
    targetCanvas.height = geom.outHeight;
  }
  const ctx = targetCanvas.getContext("2d");
  if (!ctx) return { outWidth: geom.outWidth, outHeight: geom.outHeight };

  const hasTransform =
    framing.aspectRatio !== "original" ||
    Math.abs(framing.rotationDeg || 0) > 0.05 ||
    Math.abs((framing.zoom || 1) - 1) > 0.005 ||
    Math.abs(framing.panX || 0) > 0.002 ||
    Math.abs(framing.panY || 0) > 0.002;

  if (!hasTransform && geom.outWidth === sourceCanvas.width && geom.outHeight === sourceCanvas.height) {
    ctx.drawImage(sourceCanvas, 0, 0);
    return { outWidth: geom.outWidth, outHeight: geom.outHeight };
  }

  ctx.save();
  ctx.fillStyle = "#06080c";
  ctx.fillRect(0, 0, geom.outWidth, geom.outHeight);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  const drawW = sourceCanvas.width * geom.effectiveScale;
  const drawH = sourceCanvas.height * geom.effectiveScale;
  const cosR = Math.cos(geom.rotationRad);
  const sinR = Math.sin(geom.rotationRad);
  const absCos = Math.abs(cosR);
  const absSin = Math.abs(sinR);
  // Exact remaining slack inside the rotated source image beyond the 4 corners of the output viewport
  const needHalfW = (geom.outWidth * absCos + geom.outHeight * absSin) * 0.5;
  const needHalfH = (geom.outWidth * absSin + geom.outHeight * absCos) * 0.5;
  const slackLocalX = Math.max(0, drawW * 0.5 - needHalfW) * 0.98;
  const slackLocalY = Math.max(0, drawH * 0.5 - needHalfH) * 0.98;
  const localPanX = clamp(framing.panX || 0, -1, 1) * slackLocalX;
  const localPanY = clamp(framing.panY || 0, -1, 1) * slackLocalY;
  const panOffsetX = localPanX * cosR - localPanY * sinR;
  const panOffsetY = localPanX * sinR + localPanY * cosR;

  ctx.translate(geom.outWidth * 0.5 + panOffsetX, geom.outHeight * 0.5 + panOffsetY);
  if (Math.abs(geom.rotationRad) > 1e-4) {
    ctx.rotate(geom.rotationRad);
  }
  ctx.drawImage(sourceCanvas, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
  ctx.restore();

  return { outWidth: geom.outWidth, outHeight: geom.outHeight };
}

/**
 * Exact inverse of `drawFramedCanvas`: maps normalized stage pointer coordinates `(stageNormX, stageNormY)`
 * on the cropped/rotated/zoomed/panned preview canvas back to `[0..1]` source image coordinates for AI mask brushing.
 */
export function mapFramedStageNormToSourceNorm(
  stageNormX: number,
  stageNormY: number,
  sourceWidth: number,
  sourceHeight: number,
  framing: PhotoFramingConfig,
  maxLongEdge = 4096,
): { normX: number; normY: number; radiusScale: number } {
  const safeSrcW = Math.max(16, sourceWidth || 1280);
  const safeSrcH = Math.max(16, sourceHeight || 960);
  const geom = computeFramedOutputGeometry(safeSrcW, safeSrcH, framing, maxLongEdge);
  const drawW = safeSrcW * geom.effectiveScale;
  const drawH = safeSrcH * geom.effectiveScale;
  const cosR = Math.cos(geom.rotationRad);
  const sinR = Math.sin(geom.rotationRad);
  const absCos = Math.abs(cosR);
  const absSin = Math.abs(sinR);
  const needHalfW = (geom.outWidth * absCos + geom.outHeight * absSin) * 0.5;
  const needHalfH = (geom.outWidth * absSin + geom.outHeight * absCos) * 0.5;
  const slackLocalX = Math.max(0, drawW * 0.5 - needHalfW) * 0.98;
  const slackLocalY = Math.max(0, drawH * 0.5 - needHalfH) * 0.98;
  const localPanX = clamp(framing.panX || 0, -1, 1) * slackLocalX;
  const localPanY = clamp(framing.panY || 0, -1, 1) * slackLocalY;
  const panOffsetX = localPanX * cosR - localPanY * sinR;
  const panOffsetY = localPanX * sinR + localPanY * cosR;

  const dx = stageNormX * geom.outWidth - (geom.outWidth * 0.5 + panOffsetX);
  const dy = stageNormY * geom.outHeight - (geom.outHeight * 0.5 + panOffsetY);
  const localX = dx * cosR + dy * sinR;
  const localY = -dx * sinR + dy * cosR;

  const normX = clamp(0.5 + localX / Math.max(1, drawW), 0, 1);
  const normY = clamp(0.5 + localY / Math.max(1, drawH), 0, 1);
  const radiusScale = clamp(
    Math.max(geom.outWidth, geom.outHeight) / Math.max(1, Math.max(drawW, drawH)),
    0.15,
    2.5,
  );
  return { normX, normY, radiusScale };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

/**
 * Renders a crisp vector EU-style `IS AUTO • ВАРНА` dealership license plate privacy cover
 * (or frosted privacy blur) directly onto the canvas with rotation + 3/4 perspective shear!
 */
export function drawLicensePlateOverlayOnCanvas(
  ctx: CanvasRenderingContext2D,
  outW: number,
  outH: number,
  plate: PhotoLicensePlateOverlay,
  splitClipMinX?: number,
): void {
  if (!plate.enabled) return;

  const cx = clamp(plate.centerX, 0.04, 0.96) * outW;
  const cy = clamp(plate.centerY, 0.08, 0.96) * outH;
  const plateW = Math.max(36, clamp(plate.width, 0.05, 0.45) * outW);
  const plateH = Math.max(12, plateW / clamp(plate.aspectRatio || 4.2, 2.0, 5.5));
  const cornerR = Math.max(2, plateH * 0.14);

  ctx.save();
  if (typeof splitClipMinX === "number" && splitClipMinX > 0) {
    ctx.beginPath();
    ctx.rect(splitClipMinX, 0, Math.max(0, outW - splitClipMinX), outH);
    ctx.clip();
  }

  ctx.translate(cx, cy);
  const rotRad = (clamp(plate.rotationDeg || 0, -30, 30) * Math.PI) / 180;
  const skewTan = Math.tan((clamp(plate.skewXDeg || 0, -38, 38) * Math.PI) / 180);
  if (Math.abs(rotRad) > 1e-4) ctx.rotate(rotRad);
  if (Math.abs(skewTan) > 1e-4) ctx.transform(1, skewTan * 0.35, 0, 1, 0, 0);

  const x = -plateW * 0.5;
  const y = -plateH * 0.5;

  if (plate.style === "clean_blur") {
    // Clean metallic frost privacy cover
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
    ctx.shadowBlur = Math.max(3, plateH * 0.22);
    drawRoundedRectPath(ctx, x, y, plateW, plateH, cornerR);
    const frost = ctx.createLinearGradient(x, y, x, y + plateH);
    frost.addColorStop(0, "rgba(226, 232, 240, 0.96)");
    frost.addColorStop(1, "rgba(186, 198, 212, 0.96)");
    ctx.fillStyle = frost;
    ctx.fill();
    ctx.lineWidth = Math.max(1, plateH * 0.05);
    ctx.strokeStyle = "rgba(15, 23, 42, 0.55)";
    ctx.stroke();
    ctx.restore();
    ctx.restore();
    return;
  }

  const isDark = plate.style === "is_auto_dark";
  const euStripW = plateW * 0.115;

  // Ambient drop shadow behind plate holder
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.58)";
  ctx.shadowBlur = Math.max(4, plateH * 0.26);
  ctx.shadowOffsetY = Math.max(1, plateH * 0.08);
  drawRoundedRectPath(ctx, x, y, plateW, plateH, cornerR);
  ctx.fillStyle = isDark ? "#0a0d14" : "#f4f6fa";
  ctx.fill();
  ctx.restore();

  // Clip inner plate area
  ctx.save();
  drawRoundedRectPath(ctx, x, y, plateW, plateH, cornerR);
  ctx.clip();

  // Main face metallic gradient
  const faceGrad = ctx.createLinearGradient(x, y, x, y + plateH);
  if (isDark) {
    faceGrad.addColorStop(0, "#191e2b");
    faceGrad.addColorStop(0.5, "#0d111a");
    faceGrad.addColorStop(1, "#06080e");
  } else {
    faceGrad.addColorStop(0, "#ffffff");
    faceGrad.addColorStop(0.6, "#eef2f7");
    faceGrad.addColorStop(1, "#dce3ec");
  }
  ctx.fillStyle = faceGrad;
  ctx.fillRect(x, y, plateW, plateH);

  // Left EU Blue Band ("BG")
  const euGrad = ctx.createLinearGradient(x, y, x, y + plateH);
  euGrad.addColorStop(0, "#0b4db8");
  euGrad.addColorStop(1, "#072e7a");
  ctx.fillStyle = euGrad;
  ctx.fillRect(x, y, euStripW, plateH);

  // EU Gold Stars Ring
  const starCx = x + euStripW * 0.5;
  const starCy = y + plateH * 0.34;
  const starRingR = Math.min(euStripW * 0.28, plateH * 0.18);
  ctx.fillStyle = "#facc15";
  for (let s = 0; s < 12; s++) {
    const a = (s / 12) * Math.PI * 2;
    const sx = starCx + Math.cos(a) * starRingR;
    const sy = starCy + Math.sin(a) * starRingR;
    ctx.beginPath();
    ctx.arc(sx, sy, Math.max(0.7, plateH * 0.024), 0, Math.PI * 2);
    ctx.fill();
  }

  // "BG" code in EU strip
  ctx.fillStyle = "#ffffff";
  ctx.font = `800 ${Math.max(6, Math.round(plateH * 0.25))}px "Inter", system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("BG", starCx, y + plateH * 0.76);

  // Crimson showroom accent bar along bottom right
  ctx.fillStyle = "#e11d48";
  ctx.fillRect(x + euStripW, y + plateH * 0.87, plateW - euStripW, plateH * 0.13);

  // Primary Dealership Plate Text ("IS AUTO")
  const mainAreaX = x + euStripW + (plateW - euStripW) * 0.5;
  const rawMain = (plate.text || "IS AUTO").trim().toUpperCase();
  const subText = (plate.subtext || "").trim().toUpperCase();
  const mainY = subText ? y + plateH * 0.42 : y + plateH * 0.47;

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const fontSize = Math.max(9, Math.round(plateH * (subText ? 0.46 : 0.56)));
  ctx.font = `900 ${fontSize}px "Inter", "Segoe UI", system-ui, sans-serif`;

  if (rawMain.startsWith("IS ")) {
    const part1 = "IS ";
    const part2 = rawMain.slice(3);
    const w1 = ctx.measureText(part1).width;
    const w2 = ctx.measureText(part2).width;
    const startX = mainAreaX - (w1 + w2) * 0.5;
    ctx.textAlign = "left";
    ctx.fillStyle = "#e11d48";
    ctx.fillText(part1, startX, mainY);
    ctx.fillStyle = isDark ? "#f8fafc" : "#0f172a";
    ctx.fillText(part2, startX + w1, mainY);
  } else {
    ctx.fillStyle = isDark ? "#f8fafc" : "#0f172a";
    ctx.fillText(rawMain, mainAreaX, mainY, (plateW - euStripW) * 0.9);
  }

  if (subText) {
    ctx.textAlign = "center";
    ctx.font = `700 ${Math.max(5, Math.round(plateH * 0.19))}px "Inter", system-ui, sans-serif`;
    ctx.fillStyle = isDark ? "rgba(226, 232, 240, 0.82)" : "rgba(30, 41, 59, 0.78)";
    ctx.fillText(subText, mainAreaX, y + plateH * 0.72, (plateW - euStripW) * 0.88);
  }

  // Subtle top diagonal clearcoat specular gloss across the plate
  const gloss = ctx.createLinearGradient(x, y, x + plateW * 0.35, y + plateH * 0.75);
  gloss.addColorStop(0, "rgba(255, 255, 255, 0.16)");
  gloss.addColorStop(0.55, "rgba(255, 255, 255, 0.03)");
  gloss.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = gloss;
  ctx.fillRect(x, y, plateW, plateH * 0.55);

  ctx.restore(); // end clip

  // Crisp outer dealership frame rim
  drawRoundedRectPath(ctx, x, y, plateW, plateH, cornerR);
  ctx.lineWidth = Math.max(1.2, plateH * 0.055);
  ctx.strokeStyle = isDark ? "rgba(255, 255, 255, 0.24)" : "rgba(15, 23, 42, 0.38)";
  ctx.stroke();

  ctx.restore();
}

/**
 * Renders an optional sleek `IS AUTO • ВАРНА` dealership corner badge/watermark at full export resolution.
 */
export function drawWatermarkBadgeOnCanvas(
  ctx: CanvasRenderingContext2D,
  outW: number,
  outH: number,
  wm: PhotoWatermarkConfig,
  splitClipMinX?: number,
): void {
  if (!wm.enabled) return;

  ctx.save();
  if (typeof splitClipMinX === "number" && splitClipMinX > 0) {
    ctx.beginPath();
    ctx.rect(splitClipMinX, 0, Math.max(0, outW - splitClipMinX), outH);
    ctx.clip();
  }

  ctx.globalAlpha = clamp(wm.opacity ?? 0.86, 0.15, 1.0);
  const minEdge = Math.min(outW, outH);
  const pad = Math.max(14, Math.round(minEdge * 0.028));
  const fontSize = Math.max(12, Math.round(minEdge * 0.025));
  const subFontSize = Math.max(9, Math.round(fontSize * 0.68));
  const brand = (wm.brandText || "IS AUTO").trim().toUpperCase();
  const sub = (wm.subText || "ВАРНА").trim().toUpperCase();

  ctx.font = `900 ${fontSize}px "Inter", "Segoe UI", "DejaVu Sans", "Liberation Sans", system-ui, sans-serif`;
  const mainW = ctx.measureText(brand).width;
  ctx.font = `700 ${subFontSize}px "Inter", "Segoe UI", "DejaVu Sans", "Liberation Sans", system-ui, sans-serif`;
  const subW = sub ? ctx.measureText(sub).width + Math.round(fontSize * 0.55) : 0;

  const pillH = Math.round(fontSize * 1.9);
  const pillW = Math.round(mainW + subW + fontSize * 1.5);

  const bx =
    wm.position === "bottom_left" || wm.position === "top_left" ? pad : outW - pad - pillW;
  const by =
    wm.position === "top_left" || wm.position === "top_right" ? pad : outH - pad - pillH;

  if (wm.style === "glass_pill") {
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
    ctx.shadowBlur = Math.max(6, Math.round(fontSize * 0.6));
    drawRoundedRectPath(ctx, bx, by, pillW, pillH, Math.round(pillH * 0.28));
    ctx.fillStyle = "rgba(9, 12, 20, 0.78)";
    ctx.fill();
    ctx.lineWidth = Math.max(1, minEdge * 0.0018);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.stroke();
    ctx.restore();

    // Small crimson left accent bar inside glass pill
    ctx.fillStyle = "#e11d48";
    drawRoundedRectPath(
      ctx,
      bx + Math.round(fontSize * 0.34),
      by + Math.round(pillH * 0.24),
      Math.max(3, Math.round(fontSize * 0.18)),
      Math.round(pillH * 0.52),
      2,
    );
    ctx.fill();
  }

  const textStartX = bx + Math.round(fontSize * 0.78);
  const textCy = by + pillH * 0.52;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.font = `900 ${fontSize}px "Inter", "Segoe UI", "DejaVu Sans", "Liberation Sans", system-ui, sans-serif`;

  if (brand.startsWith("IS ")) {
    const p1 = "IS ";
    const p2 = brand.slice(3);
    const w1 = ctx.measureText(p1).width;
    ctx.fillStyle = "#e11d48";
    ctx.fillText(p1, textStartX, textCy);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(p2, textStartX + w1, textCy);
  } else {
    ctx.fillStyle = "#ffffff";
    ctx.fillText(brand, textStartX, textCy);
  }

  if (sub) {
    ctx.font = `700 ${subFontSize}px "Inter", "Segoe UI", "DejaVu Sans", "Liberation Sans", system-ui, sans-serif`;
    ctx.fillStyle = "rgba(226, 232, 240, 0.85)";
    ctx.fillText(`• ${sub}`, textStartX + mainW + Math.round(fontSize * 0.24), textCy);
  }

  ctx.restore();
}

export interface PhotoHistogramData {
  r: number[]; // 64 normalized bins [0..1]
  g: number[];
  b: number[];
  luma: number[];
  shadowClipPct: number; // % pixels near 0
  highlightClipPct: number; // % pixels near 255
}

/**
 * Computes fast 64-bin normalized RGB + Luminance histogram for the live Lightroom-style inspector.
 */
export function computeRgbaHistogram(
  rgba: Uint8ClampedArray | Uint8Array,
  sampleStride = 4,
): PhotoHistogramData {
  const bins = 64;
  const rRaw = new Float64Array(bins);
  const gRaw = new Float64Array(bins);
  const bRaw = new Float64Array(bins);
  const lRaw = new Float64Array(bins);

  const stride = Math.max(1, sampleStride) * 4;
  let totalSamples = 0;
  let shadowClip = 0;
  let highClip = 0;

  for (let i = 0; i < rgba.length; i += stride) {
    const rv = rgba[i];
    const gv = rgba[i + 1];
    const bv = rgba[i + 2];
    const lv = Math.round(0.2126 * rv + 0.7152 * gv + 0.0722 * bv);
    rRaw[rv >> 2]++;
    gRaw[gv >> 2]++;
    bRaw[bv >> 2]++;
    lRaw[Math.min(63, lv >> 2)]++;
    totalSamples++;
    if (lv <= 5) shadowClip++;
    if (lv >= 250) highClip++;
  }

  // Normalize against 96th-percentile peak so extreme pure white/black spikes don't flatten midtones
  let maxVal = 1;
  for (let i = 2; i < bins - 2; i++) {
    if (rRaw[i] > maxVal) maxVal = rRaw[i];
    if (gRaw[i] > maxVal) maxVal = gRaw[i];
    if (bRaw[i] > maxVal) maxVal = bRaw[i];
    if (lRaw[i] > maxVal) maxVal = lRaw[i];
  }

  const norm = (arr: Float64Array) => {
    const res = new Array<number>(bins);
    for (let i = 0; i < bins; i++) {
      res[i] = Math.min(1, arr[i] / maxVal);
    }
    return res;
  };

  return {
    r: norm(rRaw),
    g: norm(gRaw),
    b: norm(bRaw),
    luma: norm(lRaw),
    shadowClipPct: totalSamples > 0 ? (shadowClip / totalSamples) * 100 : 0,
    highlightClipPct: totalSamples > 0 ? (highClip / totalSamples) * 100 : 0,
  };
}
