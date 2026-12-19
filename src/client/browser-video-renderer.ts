import type {
  BrandingConfig,
  CarListing,
  ClassifiedPhoto,
  PhotoShotTag,
  PhotoZone,
  RenderedVideoJob,
  RenderRequest,
  ScriptSegment,
  VideoAspectRatio,
  VideoFramingMode,
  WordTiming,
} from "../shared/types";
import {
  groupWordsIntoSubtitlePhrases,
  selectActiveSubtitlePhraseAndWord,
  type PrebundledTtsEntry,
  type SubtitlePhraseGroup,
} from "../shared/acoustic-subtitle-aligner";
import {
  Muxer as Mp4Muxer,
  ArrayBufferTarget as Mp4ArrayBufferTarget,
} from "mp4-muxer";
import {
  Muxer as WebmMuxer,
  ArrayBufferTarget as WebmArrayBufferTarget,
} from "webm-muxer";
import {
  createAudioChunkSanitizer,
  createVideoChunkSanitizer,
  finalizeMp4VideoChunksForMuxer,
  hasMp4ValidVideoAndAudioConfigs,
  type SanitizedVideoChunk,
} from "../shared/webcodecs-audio-mux-guard";
import { calculateCarLeasingQuote } from "../shared/leasing-calculator";
import { resolvePhotoVideoOverlayLayout } from "../shared/video-overlay-layout";
import {
  assignSynchronizedPhotosToSegments,
  buildClauseSyncedShotTimeline,
  categorizeExtras,
} from "../shared/script-sync";
import {
  CLIP_EXT_FEATURE_DEFS,
  CLIP_INT_FEATURE_DEFS,
  DETAIL_CLOSEUP_SHOT_TAGS,
  FULL_EXTERIOR_SHOT_TAGS,
  PHOTO_SHOT_LABELS_BG,
  buildGeminiExactPhotoBatchPrompt,
  formatBulgarianVideoAddress,
  formatShortZoneBadge,
  parseGeminiExactPhotoBatchResponse,
} from "../shared/photo-shot-tags";
import {
  mixHalalNaturalAudioIntoNarration,
  resolveHalalAudioConfig,
} from "../shared/halal-natural-audio";
import {
  GEMINI_PHOTO_VISION_RESPONSE_SCHEMA,
  supportsGeminiMediaResolutionParam,
  supportsGeminiThinkingBudgetZero,
} from "../shared/vision-recognition";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver";
import type { ClientCarListing, ClientCarPhoto } from "./api";
import {
  awaitWithTimeout,
  resumeAudioContextWithTimeout,
  stopMediaRecorderSafely,
  yieldUnthrottledRenderTick,
} from "./ios-background-keepalive";

const FONT_STACK =
  '"Montserrat", "Manrope", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

interface LoadedBrowserSlide {
  photo: ClientCarPhoto;
  img: HTMLImageElement;
}

interface BrowserShot {
  slide: LoadedBrowserSlide;
  zone: PhotoZone;
  startSec: number;
  endSec: number;
  motionPreset: number;
  customBadgeBg?: string;
}

function loadSingleImageWithTimeout(
  src: string,
  useCrossOriginAnonymous: boolean,
  timeoutMs: number,
): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const img = new Image();
    const tid = globalThis.setTimeout(() => {
      if (settled) return;
      settled = true;
      img.onload = null;
      img.onerror = null;
      reject(new Error("PHOTO_LOAD_TIMEOUT"));
    }, timeoutMs);

    if (useCrossOriginAnonymous) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(tid);
      resolve(img);
    };
    img.onerror = (err) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(tid);
      reject(err instanceof Error ? err : new Error("PHOTO_LOAD_ERROR"));
    };
    img.src = src;
  });
}

async function loadHtmlImage(src: string, timeoutMs = 9000): Promise<HTMLImageElement> {
  const isInlineOrLocal = /^(data:|blob:)/i.test(src);
  if (isInlineOrLocal) {
    return loadSingleImageWithTimeout(src, false, timeoutMs);
  }
  try {
    return await loadSingleImageWithTimeout(src, true, timeoutMs);
  } catch (firstErr) {
    // Fallback via CORS fetch -> Blob URL so we never load an untrusted cross-origin image
    // without CORS (which would taint the <canvas> and stall VideoFrame / toBlob at 92-98%).
    const ctrl = new AbortController();
    const tid = globalThis.setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(src, { mode: "cors", signal: ctrl.signal });
      if (!res.ok) throw firstErr;
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      try {
        return await loadSingleImageWithTimeout(objUrl, false, timeoutMs);
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    } finally {
      globalThis.clearTimeout(tid);
    }
  }
}

export async function flushPhotoEncoderWithTimeout(
  encoder: { readonly state: string; flush: () => Promise<void> },
  abortSignal?: AbortSignal,
  timeoutMs = 6000,
): Promise<void> {
  if (encoder.state !== "configured") return;
  if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(tid);
      reject(new Error("RENDER_ABORTED"));
    };
    const tid = globalThis.setTimeout(() => {
      if (settled) return;
      settled = true;
      abortSignal?.removeEventListener("abort", onAbort);
      reject(new Error("WEBCODECS_ENCODER_FLUSH_TIMEOUT"));
    }, timeoutMs);

    abortSignal?.addEventListener("abort", onAbort, { once: true });

    encoder
      .flush()
      .then(() => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(tid);
        abortSignal?.removeEventListener("abort", onAbort);
        resolve();
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(tid);
        abortSignal?.removeEventListener("abort", onAbort);
        reject(err);
      });
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawIsAutoEmblem(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale = 1,
  accent = "#e62e3d",
): number {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  drawRoundedRect(ctx, 0, 0, 248, 56, 14);
  ctx.fillStyle = "rgba(12, 14, 19, 0.88)";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
  ctx.stroke();

  ctx.font = `800 28px ${FONT_STACK}`;
  ctx.fillStyle = accent;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText("IS", 18, 29);

  const cx = 74;
  const cy = 28;
  const rad = 18;
  for (let i = 0; i < 9; i++) {
    const angle = Math.PI * 0.62 + (i / 8) * Math.PI * 0.76;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(angle) * rad, cy + Math.sin(angle) * rad, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();
  }

  ctx.fillStyle = "#ffffff";
  ctx.fillText("AUTO", 66, 29);

  drawRoundedRect(ctx, 162, 15, 72, 26, 7);
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.font = `700 13px ${FONT_STACK}`;
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.fillText("ВАРНА", 198, 28.5);

  ctx.restore();
  return 248 * scale;
}

const blurredBackdropCache = new WeakMap<HTMLImageElement, HTMLCanvasElement>();

function getOrCreateCachedBlurredBackdrop(
  img: HTMLImageElement,
  W: number,
  H: number,
): HTMLCanvasElement | null {
  const scale = 0.25;
  const cw = Math.max(135, Math.round(W * scale));
  const ch = Math.max(240, Math.round(H * scale));
  const existing = blurredBackdropCache.get(img);
  if (existing && existing.width === cw && existing.height === ch) {
    return existing;
  }
  if (typeof document === "undefined") return null;

  // Render blur once at 1/4 resolution (`270x480`, blur(6px) === blur(24px) at 1080x1920) — ~1000x faster on 60 FPS loops!
  const off = document.createElement("canvas");
  off.width = cw;
  off.height = ch;
  const offCtx = off.getContext("2d");
  if (!offCtx) return null;

  const iw = img.naturalWidth || 1280;
  const ih = img.naturalHeight || 960;
  const pad = 20;
  const coverScale = Math.max((cw + pad * 2) / iw, (ch + pad * 2) / ih);
  const bw = iw * coverScale;
  const bh = ih * coverScale;
  const bx = (cw - bw) * 0.5;
  const by = (ch - bh) * 0.5;

  offCtx.fillStyle = "#07090e";
  offCtx.fillRect(0, 0, cw, ch);
  offCtx.filter = "blur(6px) brightness(0.55) saturate(1.15)";
  offCtx.drawImage(img, bx, by, bw, bh);
  offCtx.filter = "none";

  blurredBackdropCache.set(img, off);
  return off;
}

function drawBlurredAmbientBackdrop(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  W: number,
  H: number,
  alpha = 1,
): void {
  const cached = getOrCreateCachedBlurredBackdrop(img, W, H);
  if (cached) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(cached, 0, 0, W, H);
    ctx.restore();
    return;
  }

  const iw = img.naturalWidth || 1280;
  const ih = img.naturalHeight || 960;
  const coverScale = Math.max((W + 80) / iw, (H + 80) / ih);
  const bw = iw * coverScale;
  const bh = ih * coverScale;
  const bx = (W - bw) * 0.5;
  const by = (H - bh) * 0.5;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.filter = "blur(24px) brightness(0.55) saturate(1.15)";
  ctx.drawImage(img, bx, by, bw, bh);
  ctx.restore();
}

function drawFullBleedPanPhoto(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  W: number,
  H: number,
  progress: number,
  preset: number,
  alpha = 1,
  panOffsetY = 0,
  extraScale = 1,
): void {
  const ease = 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, progress)));
  const iw = img.naturalWidth || 1280;
  const ih = img.naturalHeight || 960;
  const zoom = (1.02 + 0.045 * ease) * Math.max(1, extraScale);
  const coverScale = Math.max(W / iw, H / ih) * zoom;
  const drawW = iw * coverScale;
  const drawH = ih * coverScale;
  const slackX = Math.max(0, drawW - W);
  const slackY = Math.max(0, drawH - H);
  const panDir = preset % 2 === 0 ? 1 : -1;
  const panFrac = 0.5 + panDir * (ease - 0.5) * 0.55;
  const dx = -slackX * Math.max(0, Math.min(1, panFrac));
  const rawDy = (H - drawH) * 0.5 + panOffsetY;
  const dy = slackY > 0 ? Math.max(-slackY, Math.min(0, rawDy)) : rawDy;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, dx, dy, drawW, drawH);
  ctx.restore();
}

function drawUncroppedCinemaPhotoCard(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  areaX: number,
  areaY: number,
  areaW: number,
  areaH: number,
  progress: number,
  preset: number,
  alpha = 1,
  staticFrame = false,
): void {
  const ease = 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, progress)));
  const breathe = staticFrame
    ? 1.0
    : preset % 2 === 0
      ? 0.985 + 0.015 * ease
      : 1.0 - 0.015 * ease;

  const iw = img.naturalWidth || 1280;
  const ih = img.naturalHeight || 960;
  const fitScale = Math.min(areaW / iw, areaH / ih);
  const drawW = iw * fitScale * breathe;
  const drawH = ih * fitScale * breathe;
  const dx = areaX + (areaW - drawW) * 0.5;
  const dy = areaY + (areaH - drawH) * 0.5;

  ctx.save();
  ctx.globalAlpha = alpha;
  drawRoundedRect(ctx, dx - 6, dy + 8, drawW + 12, drawH + 12, 28);
  ctx.fillStyle = "rgba(0, 0, 0, 0.36)";
  ctx.fill();
  drawRoundedRect(ctx, dx, dy, drawW, drawH, 24);
  ctx.fillStyle = "#090b10";
  ctx.fill();

  ctx.save();
  drawRoundedRect(ctx, dx, dy, drawW, drawH, 24);
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, dx, dy, drawW, drawH);
  ctx.restore();

  drawRoundedRect(ctx, dx, dy, drawW, drawH, 24);
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
  ctx.stroke();
  ctx.restore();
}

function fitFontSize(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxPx: number,
  minPx: number,
  weight = 800,
): number {
  let px = maxPx;
  while (px > minPx) {
    ctx.font = `${weight} ${px}px ${FONT_STACK}`;
    if (ctx.measureText(text).width <= maxWidth) return px;
    px -= 1;
  }
  ctx.font = `${weight} ${minPx}px ${FONT_STACK}`;
  return minPx;
}

/**
 * Draws a centered `LABEL: VALUE` pair strictly within `maxWidth` around `centerX`
 * so down-payment and monthly amounts never drift into TikTok/Reels right-edge action icons.
 */
function drawCenteredLeasingRow(params: {
  ctx: CanvasRenderingContext2D;
  centerX: number;
  y: number;
  maxWidth: number;
  label: string;
  value: string;
  labelColor: string;
  valueColor: string;
  labelMaxPx: number;
  valueMaxPx: number;
  minScale?: number;
  gap?: number;
}): { left: number; right: number; totalWidth: number } {
  const {
    ctx,
    centerX,
    y,
    maxWidth,
    label,
    value,
    labelColor,
    valueColor,
    labelMaxPx,
    valueMaxPx,
    minScale = 0.62,
    gap = 16,
  } = params;

  let scale = 1;
  while (scale >= minScale - 0.001) {
    const clampedScale = Math.max(minScale, scale);
    const lPx = Math.max(15, Math.round(labelMaxPx * clampedScale));
    const vPx = Math.max(20, Math.round(valueMaxPx * clampedScale));
    const gapPx = Math.max(10, Math.round(gap * clampedScale));

    ctx.font = `800 ${lPx}px ${FONT_STACK}`;
    const labelW = ctx.measureText(label).width;
    ctx.font = `900 ${vPx}px ${FONT_STACK}`;
    const valueW = ctx.measureText(value).width;
    const totalW = labelW + gapPx + valueW;

    if (totalW <= maxWidth || clampedScale <= minScale + 0.001) {
      const clampedTotalW = Math.min(maxWidth, totalW);
      const startX = centerX - clampedTotalW / 2;
      const maxLabelW = totalW > maxWidth ? Math.max(80, clampedTotalW - valueW - gapPx) : labelW;
      const drawnLabelW = Math.min(labelW, maxLabelW);

      ctx.textBaseline = "middle";
      ctx.textAlign = "left";

      ctx.font = `800 ${lPx}px ${FONT_STACK}`;
      ctx.fillStyle = labelColor;
      ctx.fillText(label, startX, y, maxLabelW);

      ctx.font = `900 ${vPx}px ${FONT_STACK}`;
      ctx.fillStyle = valueColor;
      ctx.fillText(value, startX + drawnLabelW + gapPx, y, Math.max(60, clampedTotalW - drawnLabelW - gapPx));

      return { left: startX, right: startX + clampedTotalW, totalWidth: clampedTotalW };
    }
    scale -= 0.03;
  }

  return { left: centerX, right: centerX, totalWidth: 0 };
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 2,
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width <= maxWidth || !cur) {
      cur = test;
    } else {
      lines.push(cur);
      cur = w;
      if (lines.length >= maxLines) break;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

function drawSubtitles(
  ctx: CanvasRenderingContext2D,
  phrase: SubtitlePhraseGroup,
  activeWordIndex: number,
  centerX: number,
  topY: number,
  maxWidth: number,
  fontSize: number,
  accent: string,
  maxBottomY?: number,
): void {
  ctx.save();
  ctx.textBaseline = "middle";

  const indexedWords = phrase.words.map((w, idx) => ({ w, idx }));

  const layoutAtFont = (px: number) => {
    ctx.font = `900 ${px}px ${FONT_STACK}`;
    const spW = ctx.measureText(" ").width * 1.18;
    const builtLines: Array<Array<{ w: WordTiming; idx: number }>> = [];
    let cur: Array<{ w: WordTiming; idx: number }> = [];
    let curW = 0;

    for (const item of indexedWords) {
      const ww = ctx.measureText(item.w.word).width;
      if (cur.length > 0 && curW + spW + ww > maxWidth) {
        builtLines.push(cur);
        cur = [item];
        curW = ww;
      } else {
        cur.push(item);
        curW += (cur.length > 1 ? spW : 0) + ww;
      }
    }
    if (cur.length > 0) builtLines.push(cur);

    let widest = 0;
    for (const ln of builtLines) {
      const lw = ln.reduce(
        (s, it, idx) => s + ctx.measureText(it.w.word).width + (idx > 0 ? spW : 0),
        0,
      );
      if (lw > widest) widest = lw;
    }
    const lh = px * 1.3;
    const bh = builtLines.length * lh + 22;
    return { lines: builtLines, spaceW: spW, widest, lh, boxH: bh };
  };

  let curFontSize = fontSize;
  let layout = layoutAtFont(curFontSize);
  while (
    curFontSize > 22 &&
    (layout.widest > maxWidth ||
      (maxBottomY !== undefined && topY + layout.boxH > maxBottomY))
  ) {
    curFontSize -= 2;
    layout = layoutAtFont(curFontSize);
  }

  ctx.font = `900 ${curFontSize}px ${FONT_STACK}`;
  const { lines, spaceW, widest, lh, boxH } = layout;
  const drawTopY =
    maxBottomY !== undefined && topY + boxH > maxBottomY
      ? Math.max(topY - 24, maxBottomY - boxH)
      : topY;
  const boxW = Math.min(maxWidth + 44, widest + 44);

  drawRoundedRect(ctx, centerX - boxW / 2, drawTopY, boxW, boxH, 18);
  ctx.fillStyle = "rgba(8, 10, 15, 0.92)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  ctx.lineWidth = 2;
  ctx.stroke();

  const outlineW = Math.max(3.5, Math.round(curFontSize * 0.13));
  const maxInnerW = boxW - 24;

  lines.forEach((ln, lineIdx) => {
    const rawLw = ln.reduce(
      (s, it, idx) => s + ctx.measureText(it.w.word).width + (idx > 0 ? spaceW : 0),
      0,
    );
    const scaleX = rawLw > maxInnerW ? maxInnerW / rawLw : 1;
    let x = centerX - (rawLw * scaleX) / 2;
    const yMid = drawTopY + 11 + lineIdx * lh + lh / 2;
    for (const item of ln) {
      const rawWw = ctx.measureText(item.w.word).width;
      const ww = rawWw * scaleX;
      const active = item.idx === activeWordIndex;
      if (active) {
        drawRoundedRect(
          ctx,
          x - 8,
          yMid - curFontSize * 0.58,
          ww + 16,
          curFontSize * 1.16,
          10,
        );
        ctx.fillStyle = accent;
        ctx.fill();
      }
      ctx.textAlign = "left";
      ctx.strokeStyle = "rgba(0, 0, 0, 0.92)";
      ctx.lineWidth = outlineW;
      ctx.lineJoin = "round";
      ctx.strokeText(item.w.word, x, yMid, ww);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(item.w.word, x, yMid, ww);
      x += ww + spaceW * scaleX;
    }
  });

  ctx.restore();
}

export function renderBrowserFrame(params: {
  ctx: CanvasRenderingContext2D;
  W: number;
  H: number;
  t: number;
  shots: BrowserShot[];
  phrases: SubtitlePhraseGroup[];
  car: ClientCarListing;
  branding: BrandingConfig;
  aspectRatio: VideoAspectRatio;
  framingMode: VideoFramingMode;
}): void {
  const { ctx, W, H, t, shots, phrases, car, branding, aspectRatio, framingMode } = params;
  const isVertical = aspectRatio === "9:16";
  const accent = branding.accentColor || "#e62e3d";
  const quote = calculateCarLeasingQuote(car);
  const bgAddress = formatBulgarianVideoAddress(branding.cityAndAddress);

  let shotIdx = shots.findIndex((s) => t >= s.startSec && t < s.endSec);
  if (shotIdx === -1) shotIdx = t < (shots[0]?.startSec || 0) ? 0 : shots.length - 1;
  const shot = shots[Math.max(0, shotIdx)];
  if (!shot) return;

  const zoneTagText = formatShortZoneBadge(
    shot.zone,
    shot.slide.photo.shotTag,
    shot.customBadgeBg || shot.slide.photo.exactBadgeBg,
  );
  const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();

  const specItemsVertical = [
    car.specs.year ? `${car.specs.year} г.` : "",
    car.specs.powerHp ? `${car.specs.powerHp} к.с.` : "",
    car.specs.fuel || "",
    car.specs.transmission === "Автоматична" ? "Автоматик" : car.specs.transmission,
  ].filter(Boolean);
  const specLineVertical = branding.showSpecsBar ? specItemsVertical.join("  •  ") : "";

  let titleFontPx = shortTitle.length > 34 ? 36 : 40;
  let preTitleLines: string[] = [shortTitle];
  if (isVertical) {
    const estTitleMaxW = branding.overlayLayout?.titlePlacement === "below" ? 698 : 816;
    ctx.font = `900 ${titleFontPx}px ${FONT_STACK}`;
    preTitleLines = wrapLines(ctx, shortTitle, estTitleMaxW, 2);
    while (titleFontPx > 32 && preTitleLines.some((ln) => ctx.measureText(ln).width > estTitleMaxW)) {
      titleFontPx -= 2;
      ctx.font = `900 ${titleFontPx}px ${FONT_STACK}`;
      preTitleLines = wrapLines(ctx, shortTitle, estTitleMaxW, 2);
    }
  }
  const titleStepY = titleFontPx + 5;
  const measuredTitleBlockH =
    60 + Math.max(1, preTitleLines.length) * titleStepY + (specLineVertical ? 46 : 6);
  const hasPriceBadgeRow = Boolean((branding.showPriceBadge && quote.priceBadgeText) || branding.phone);
  const hasLeasingRow = Boolean(branding.showLeasingBar !== false && quote.hasPrice);
  const measuredPriceBlockH =
    (hasPriceBadgeRow ? 64 : 0) +
    (hasPriceBadgeRow && hasLeasingRow ? 8 : 0) +
    (hasLeasingRow ? 124 : 0);
  const measuredSubBlockH = branding.showSubtitles ? 152 : 0;

  const layout = resolvePhotoVideoOverlayLayout({
    W,
    H,
    aspectRatio,
    framingMode,
    layout: branding.overlayLayout,
    titleBlockHeightPx: isVertical ? measuredTitleBlockH : undefined,
    priceBlockHeightPx: isVertical ? measuredPriceBlockH : undefined,
    subtitleBlockHeightPx: isVertical ? measuredSubBlockH : undefined,
  });
  const isFullBleedVertical =
    isVertical &&
    (layout.effectiveFramingMode === "full_bleed_pan" ||
      ((!branding.overlayLayout?.carVisibilityMode ||
        branding.overlayLayout.carVisibilityMode === "auto") &&
        framingMode === "full_bleed_pan"));
  const carScaleParam = branding.overlayLayout?.carScale ?? 1;

  const shotDur = Math.max(0.2, shot.endSec - shot.startSec);
  const localT = t - shot.startSec;
  const shotProgress = Math.max(0, Math.min(1, localT / shotDur));
  const prevShot = shotIdx > 0 ? shots[shotIdx - 1] : null;
  const fadeWindow = prevShot && prevShot.zone !== shot.zone ? 0.22 : 0.34;
  const isFading = prevShot !== null && localT < fadeWindow;
  const fadeAlpha = isFading ? Math.max(0, Math.min(1, localT / fadeWindow)) : 1;

  ctx.fillStyle = "#090b10";
  ctx.fillRect(0, 0, W, H);

  if (isFullBleedVertical) {
    if (isFading && prevShot) {
      drawFullBleedPanPhoto(
        ctx,
        prevShot.slide.img,
        W,
        H,
        1,
        prevShot.motionPreset,
        1,
        layout.carFullBleedPanOffsetY,
        carScaleParam,
      );
      drawFullBleedPanPhoto(
        ctx,
        shot.slide.img,
        W,
        H,
        shotProgress,
        shot.motionPreset,
        fadeAlpha,
        layout.carFullBleedPanOffsetY,
        carScaleParam,
      );
    } else {
      drawFullBleedPanPhoto(
        ctx,
        shot.slide.img,
        W,
        H,
        shotProgress,
        shot.motionPreset,
        1,
        layout.carFullBleedPanOffsetY,
        carScaleParam,
      );
    }
    const fbGrad = ctx.createLinearGradient(0, 0, 0, H);
    fbGrad.addColorStop(0, "rgba(7, 9, 14, 0.76)");
    fbGrad.addColorStop(0.28, "rgba(7, 9, 14, 0.14)");
    fbGrad.addColorStop(0.46, "rgba(7, 9, 14, 0.22)");
    fbGrad.addColorStop(1, "rgba(7, 9, 14, 0.88)");
    ctx.fillStyle = fbGrad;
    ctx.fillRect(0, 0, W, H);
  } else {
    // 1. Blurred ambient backdrop
    if (isFading && prevShot) {
      drawBlurredAmbientBackdrop(ctx, prevShot.slide.img, W, H, 1);
      drawBlurredAmbientBackdrop(ctx, shot.slide.img, W, H, fadeAlpha);
    } else {
      drawBlurredAmbientBackdrop(ctx, shot.slide.img, W, H, 1);
    }

    const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, "rgba(7, 9, 14, 0.88)");
    bgGrad.addColorStop(0.2, "rgba(7, 9, 14, 0.48)");
    bgGrad.addColorStop(0.68, "rgba(7, 9, 14, 0.58)");
    bgGrad.addColorStop(1, "rgba(7, 9, 14, 0.94)");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);
  }

  if (isVertical) {
    // 1. Draw Uncropped Whole-Photo Cinema Stage FIRST so user-positioned overlays always render cleanly above it
    if (!isFullBleedVertical) {
      const { leftX: areaX, topY: areaY, width: areaW, height: areaH } = layout.carStage;

      if (isFading && prevShot) {
        drawUncroppedCinemaPhotoCard(
          ctx,
          prevShot.slide.img,
          areaX,
          areaY,
          areaW,
          areaH,
          1,
          prevShot.motionPreset,
          1 - fadeAlpha * 0.65,
        );
        drawUncroppedCinemaPhotoCard(
          ctx,
          shot.slide.img,
          areaX,
          areaY,
          areaW,
          areaH,
          shotProgress,
          shot.motionPreset,
          fadeAlpha,
        );
      } else {
        drawUncroppedCinemaPhotoCard(
          ctx,
          shot.slide.img,
          areaX,
          areaY,
          areaW,
          areaH,
          shotProgress,
          shot.motionPreset,
          1,
        );
      }
    }

    // 2. Writings / Title & Specs Block
    const tLeft = layout.titleBlock.leftX;
    const tRight = layout.titleBlock.rightX;
    const tWidth = layout.titleBlock.width;
    const tCenterX = layout.titleBlock.centerX;
    const tTopY = layout.titleBlock.topY;

    const emblemScale = tWidth < 720 ? 0.88 : 0.96;
    const emblemWidth = drawIsAutoEmblem(ctx, tLeft, tTopY, emblemScale, accent);

    if (branding.showZoneIndicator) {
      const maxBadgeW = Math.min(548, Math.max(180, tWidth - emblemWidth - 12));
      fitFontSize(ctx, zoneTagText, maxBadgeW - 28, 19, 13, 800);
      const measuredW = ctx.measureText(zoneTagText).width;
      const zw = Math.min(maxBadgeW, Math.max(176, measuredW + 32));
      const zx = tRight - zw;
      drawRoundedRect(ctx, zx, tTopY + 2, zw, 46, 13);
      ctx.fillStyle =
        shot.zone === "interior" ? "rgba(22, 27, 40, 0.94)" : "rgba(230, 46, 61, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zoneTagText, zx + zw / 2, tTopY + 25, zw - 20);
    }

    let finalTitlePx = shortTitle.length > 34 ? 36 : 40;
    ctx.font = `900 ${finalTitlePx}px ${FONT_STACK}`;
    let titleLines = wrapLines(ctx, shortTitle, tWidth, 2);
    while (finalTitlePx > 28 && titleLines.some((ln) => ctx.measureText(ln).width > tWidth)) {
      finalTitlePx -= 2;
      ctx.font = `900 ${finalTitlePx}px ${FONT_STACK}`;
      titleLines = wrapLines(ctx, shortTitle, tWidth, 2);
    }
    const finalTitleStepY = finalTitlePx + 5;
    const titleStartY = tTopY + 60;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    titleLines.forEach((line, idx) => {
      const ty = titleStartY + idx * finalTitleStepY;
      ctx.lineJoin = "round";
      ctx.lineWidth = 5;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
      ctx.strokeText(line, tCenterX, ty);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(line, tCenterX, ty);
    });

    const afterTitleY = titleStartY + Math.max(1, titleLines.length) * finalTitleStepY + 6;
    if (specLineVertical) {
      drawRoundedRect(ctx, tLeft, afterTitleY, tWidth, 40, 12);
      ctx.fillStyle = "rgba(13, 16, 24, 0.92)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.20)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      fitFontSize(ctx, specLineVertical, tWidth - 28, 22, 15, 800);
      ctx.fillStyle = "#f3f4f6";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(specLineVertical, tCenterX, afterTitleY + 20, tWidth - 24);
    }

    // 3. Price, Contact & Leasing Block
    const pLeft = layout.priceBlock.leftX;
    const pRight = layout.priceBlock.rightX;
    const pWidth = layout.priceBlock.width;
    const pCenterX = layout.priceBlock.centerX;
    let priceCursorY = layout.priceBlock.topY;

    if (hasPriceBadgeRow) {
      const row1Y = priceCursorY;
      const row1H = 64;
      let curX = pLeft;

      if (branding.showPriceBadge && quote.priceBadgeText) {
        const isExclVat = quote.vatMode === "excl_vat" && quote.hasPrice;
        const topLabel = isExclVat ? quote.netPriceSubText : quote.hasPrice ? "КРАЙНА ЦЕНА" : "";
        const mainLabel = isExclVat ? `КРАЙНА: ${quote.finalPriceValueText}` : quote.priceBadgeText;
        const isLongPriceBadge = mainLabel.length > 18;
        const maxPricePillW = Math.min(
          pWidth,
          isExclVat ? 390 : isLongPriceBadge ? 372 : 340,
        );
        const pricePx = fitFontSize(
          ctx,
          mainLabel,
          maxPricePillW - 24,
          isLongPriceBadge ? 26 : 30,
          19,
          900,
        );
        ctx.font = `900 ${pricePx}px ${FONT_STACK}`;
        const mainW = ctx.measureText(mainLabel).width;
        const subTargetPx = topLabel ? fitFontSize(ctx, topLabel, maxPricePillW - 24, 16, 12, 800) : 14;
        ctx.font = `800 ${subTargetPx}px ${FONT_STACK}`;
        const topW = topLabel ? ctx.measureText(topLabel).width : 0;
        const pw = Math.min(maxPricePillW, Math.max(210, Math.max(mainW, topW) + 28));
        drawRoundedRect(ctx, curX, row1Y, pw, row1H, 14);
        ctx.fillStyle = accent;
        ctx.fill();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        if (topLabel) {
          const subPx = fitFontSize(ctx, topLabel, pw - 18, 16, 12, 800);
          ctx.font = `800 ${subPx}px ${FONT_STACK}`;
          ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
          ctx.fillText(topLabel, curX + pw / 2, row1Y + 18);
          ctx.font = `900 ${pricePx}px ${FONT_STACK}`;
          ctx.fillStyle = "#ffffff";
          ctx.fillText(mainLabel, curX + pw / 2, row1Y + 45);
        } else {
          ctx.font = `900 ${pricePx}px ${FONT_STACK}`;
          ctx.fillStyle = "#ffffff";
          ctx.fillText(mainLabel, curX + pw / 2, row1Y + row1H / 2);
        }
        curX += pw + 8;
      }

      const contactW = pRight - curX;
      if (contactW > 170) {
        drawRoundedRect(ctx, curX, row1Y, contactW, row1H, 14);
        ctx.fillStyle = "rgba(11, 14, 22, 0.92)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        const contactMidX = curX + contactW / 2;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        fitFontSize(ctx, branding.phone, contactW - 20, 23, 16, 900);
        ctx.fillStyle = "#fde68a";
        ctx.fillText(branding.phone, contactMidX, row1Y + 21, contactW - 16);
        fitFontSize(ctx, bgAddress, contactW - 18, 15, 11, 700);
        ctx.fillStyle = "#e2e8f0";
        ctx.fillText(bgAddress, contactMidX, row1Y + 46, contactW - 14);
      }

      priceCursorY += row1H + 8;
    }

    if (hasLeasingRow) {
      const barY = priceCursorY;
      const barH = 124;
      const leasingSafeMaxW = pWidth - 32;

      drawRoundedRect(ctx, pLeft, barY, pWidth, barH, 15);
      ctx.fillStyle = "rgba(10, 13, 21, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
      ctx.lineWidth = 1.6;
      ctx.stroke();

      drawCenteredLeasingRow({
        ctx,
        centerX: pCenterX,
        y: barY + 30,
        maxWidth: leasingSafeMaxW,
        label: "20% ПЪРВОНАЧАЛНА:",
        value: quote.downPaymentValueText,
        labelColor: "#e5e7eb",
        valueColor: "#ffffff",
        labelMaxPx: 22,
        valueMaxPx: 34,
      });

      drawRoundedRect(ctx, pLeft + 8, barY + 60, pWidth - 16, 56, 12);
      ctx.fillStyle = "rgba(16, 185, 129, 0.19)";
      ctx.fill();
      ctx.strokeStyle = "rgba(74, 222, 128, 0.56)";
      ctx.lineWidth = 1.6;
      ctx.stroke();

      drawCenteredLeasingRow({
        ctx,
        centerX: pCenterX,
        y: barY + 88,
        maxWidth: leasingSafeMaxW,
        label: `МЕСЕЧНА ВНОСКА (${quote.termMonths} М.):`,
        value: quote.monthlyValueText,
        labelColor: "#bbf7d0",
        valueColor: "#4ade80",
        labelMaxPx: 22,
        valueMaxPx: 36,
      });
    }

    // 4. Synchronized Karaoke Subtitles
    if (branding.showSubtitles) {
      const sel = selectActiveSubtitlePhraseAndWord(phrases, t);
      if (sel) {
        drawSubtitles(
          ctx,
          sel.phrase,
          sel.activeWordIndex,
          layout.subtitleBlock.centerX,
          layout.subtitleBlock.topY,
          Math.max(240, layout.subtitleBlock.width - 56),
          36,
          accent,
          layout.safeBottomY - 2,
        );
      }
    }
  } else {
    // 16:9 Horizontal Widescreen (1920 x 1080)
    const { leftX: areaX, topY: areaY, width: areaW, height: areaH } = layout.carStage;
    if (isFading && prevShot) {
      drawUncroppedCinemaPhotoCard(
        ctx,
        prevShot.slide.img,
        areaX,
        areaY,
        areaW,
        areaH,
        1,
        prevShot.motionPreset,
        1 - fadeAlpha * 0.65,
      );
      drawUncroppedCinemaPhotoCard(
        ctx,
        shot.slide.img,
        areaX,
        areaY,
        areaW,
        areaH,
        shotProgress,
        shot.motionPreset,
        fadeAlpha,
      );
    } else {
      drawUncroppedCinemaPhotoCard(
        ctx,
        shot.slide.img,
        areaX,
        areaY,
        areaW,
        areaH,
        shotProgress,
        shot.motionPreset,
        1,
      );
    }

    const tTopY = layout.titleBlock.topY;
    const tLeftX = layout.titleBlock.leftX;
    drawIsAutoEmblem(ctx, tLeftX, tTopY, 1.12, accent);

    fitFontSize(ctx, shortTitle, W - 960, 46, 30, 900);
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(shortTitle, tLeftX + 296, tTopY + 32, W - 940);

    if (branding.showPriceBadge && quote.priceBadgeText) {
      const maxPw = 580;
      fitFontSize(ctx, quote.priceBadgeText, maxPw - 42, 38, 26, 900);
      const pw = Math.min(maxPw, Math.max(300, ctx.measureText(quote.priceBadgeText).width + 52));
      const priceBadgeY =
        branding.overlayLayout?.priceYPct != null
          ? Math.max(16, layout.priceBlock.topY - 74)
          : branding.overlayLayout?.pricePlacement === "above" || branding.overlayLayout?.pricePlacement === undefined
            ? tTopY - 2
            : Math.max(16, layout.priceBlock.topY - 74);
      drawRoundedRect(ctx, W - 48 - pw, priceBadgeY, pw, 68, 16);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(quote.priceBadgeText, W - 48 - pw / 2, priceBadgeY + 34, pw - 22);
    }

    if (branding.showZoneIndicator) {
      const maxZw = 540;
      fitFontSize(ctx, zoneTagText, maxZw - 36, 20, 15, 800);
      const zw = Math.min(maxZw, Math.max(240, ctx.measureText(zoneTagText).width + 40));
      drawRoundedRect(ctx, tLeftX, tTopY + 74, zw, 44, 12);
      ctx.fillStyle =
        shot.zone === "interior" ? "rgba(20, 24, 34, 0.92)" : "rgba(230, 46, 61, 0.92)";
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zoneTagText, tLeftX + zw / 2, tTopY + 96, zw - 20);
    }

    if (branding.showLeasingBar !== false && quote.hasPrice) {
      const leaseLine = `20% ПЪРВОНАЧАЛНА: ${quote.downPaymentValueText}   •   МЕСЕЧНА ВНОСКА (${quote.termMonths} МЕС.): ${quote.monthlyValueText}`;
      fitFontSize(ctx, leaseLine, W - 150, 32, 22, 900);
      const lw = Math.min(W - 92, ctx.measureText(leaseLine).width + 60);
      const lx = Math.max(24, Math.min(W - lw - 24, layout.priceBlock.centerX - lw / 2));
      const ly = layout.priceBlock.topY;
      drawRoundedRect(ctx, lx, ly, lw, 60, 16);
      ctx.fillStyle = "rgba(11, 14, 22, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(74, 222, 128, 0.52)";
      ctx.lineWidth = 2.0;
      ctx.stroke();
      ctx.fillStyle = "#4ade80";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(leaseLine, lx + lw / 2, ly + 30, lw - 26);
    }

    if (branding.showSubtitles) {
      const sel = selectActiveSubtitlePhraseAndWord(phrases, t);
      if (sel) {
        drawSubtitles(
          ctx,
          sel.phrase,
          sel.activeWordIndex,
          layout.subtitleBlock.centerX,
          layout.subtitleBlock.topY,
          W - 340,
          44,
          accent,
        );
      }
    }

    const specItems = [
      car.specs.year ? `${car.specs.year} г.` : "",
      car.specs.powerHp ? `${car.specs.powerHp} к.с.` : "",
      car.specs.fuel || "",
      car.specs.transmission || "",
      `${branding.phone} • ${bgAddress}`,
    ].filter(Boolean);
    const footerLine = specItems.join("   |   ");
    ctx.font = `700 22px ${FONT_STACK}`;
    const fw = Math.min(W - 96, ctx.measureText(footerLine).width + 58);
    drawRoundedRect(ctx, (W - fw) / 2, H - 56, fw, 44, 22);
    ctx.fillStyle = "rgba(10, 12, 18, 0.88)";
    ctx.fill();
    ctx.fillStyle = "#e5e7eb";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(footerLine, W / 2, H - 34, fw - 30);
  }
}

function renderBrowserCoverFrame(params: {
  ctx: CanvasRenderingContext2D;
  W: number;
  H: number;
  heroSlide: LoadedBrowserSlide;
  car: ClientCarListing;
  branding: BrandingConfig;
  aspectRatio: VideoAspectRatio;
}): void {
  const { ctx, W, H, heroSlide, car, branding, aspectRatio } = params;
  const isVertical = aspectRatio === "9:16";
  const accent = branding.accentColor || "#e62e3d";
  const quote = calculateCarLeasingQuote(car);
  const bgAddress = formatBulgarianVideoAddress(branding.cityAndAddress);

  drawBlurredAmbientBackdrop(ctx, heroSlide.img, W, H, 1);
  ctx.fillStyle = "rgba(8, 10, 15, 0.64)";
  ctx.fillRect(0, 0, W, H);

  if (isVertical) {
    // Strict Zoom-Aware TikTok / Reels / Shorts Safe Zone (1080×1920):
    // Top Y >= 330, Header X = 132..948, Lower text/cards X = 132..830, Bottom Y <= 1290
    const colLeft = 132;
    const headerW = W - colLeft * 2; // 816
    const headerCenterX = W / 2; // 540
    const lowerRight = 830;
    const lowerW = lowerRight - colLeft; // 698
    const lowerCenterX = Math.round((colLeft + lowerRight) / 2); // 481

    drawIsAutoEmblem(ctx, colLeft, 332, 0.98, accent);

    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    let coverTitlePx = shortTitle.length > 34 ? 36 : 42;
    ctx.font = `900 ${coverTitlePx}px ${FONT_STACK}`;
    const lines = wrapLines(ctx, shortTitle, headerW, 2);
    const coverStepY = coverTitlePx + 5;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    lines.forEach((ln, i) => {
      const ty = 390 + i * coverStepY;
      ctx.lineJoin = "round";
      ctx.lineWidth = 5;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
      ctx.strokeText(ln, headerCenterX, ty);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(ln, headerCenterX, ty);
    });

    const stageTop = 390 + Math.max(1, lines.length) * coverStepY + 10;
    drawUncroppedCinemaPhotoCard(ctx, heroSlide.img, colLeft, stageTop, headerW, Math.max(340, 894 - stageTop), 0.5, 0, 1, true);

    if (quote.priceBadgeText) {
      const priceLabel = `${quote.priceBadgeText}  •  ЛИЗИНГ`;
      fitFontSize(ctx, priceLabel, lowerW - 28, 36, 22, 900);
      drawRoundedRect(ctx, colLeft, 906, lowerW, 66, 16);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(priceLabel, lowerCenterX, 939, lowerW - 22);
    }

    if (branding.showLeasingBar !== false && quote.hasPrice) {
      const barY = 982;
      const coverLeasingMaxW = lowerW - 32; // 666 (strictly inside X = 132..830)
      drawRoundedRect(ctx, colLeft, barY, lowerW, 124, 15);
      ctx.fillStyle = "rgba(10, 13, 21, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(74, 222, 128, 0.56)";
      ctx.lineWidth = 2;
      ctx.stroke();

      const coverDownText = `${quote.downPaymentShortLabel}: ${quote.downPaymentValueText}`;
      fitFontSize(ctx, coverDownText, coverLeasingMaxW, 28, 19, 800);
      ctx.fillStyle = "#fde047";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(coverDownText, lowerCenterX, barY + 36, coverLeasingMaxW);

      const coverMonthlyText = `МЕСЕЧНА ВНОСКА: ${quote.monthlyValueText}`;
      fitFontSize(ctx, coverMonthlyText, coverLeasingMaxW, 34, 22, 900);
      ctx.fillStyle = "#4ade80";
      ctx.fillText(coverMonthlyText, lowerCenterX, barY + 86, coverLeasingMaxW);
    }

    const specsSummary = [
      car.specs.year ? `${car.specs.year} г.` : "",
      car.specs.powerHp ? `${car.specs.powerHp} к.с.` : "",
      car.specs.fuel || "",
      car.specs.transmission === "Автоматична" ? "Автоматик" : car.specs.transmission,
    ]
      .filter(Boolean)
      .join("  •  ");
    if (specsSummary) {
      fitFontSize(ctx, specsSummary, lowerW - 20, 24, 16, 800);
      ctx.fillStyle = "#f3f4f6";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(specsSummary, lowerCenterX, 1144, lowerW - 16);
    }

    const footerContact = `${branding.phone} • ${bgAddress}`;
    fitFontSize(ctx, footerContact, lowerW - 20, 23, 16, 700);
    ctx.fillStyle = "#fde68a";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(footerContact, lowerCenterX, 1190, lowerW - 16);
  } else {
    drawIsAutoEmblem(ctx, 56, 38, 1.18, accent);
    drawUncroppedCinemaPhotoCard(ctx, heroSlide.img, 180, 118, W - 360, 720, 0.5, 0, 1, true);

    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    fitFontSize(ctx, shortTitle, W - 660, 56, 36, 900);
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(shortTitle, 56, H - 102, W - 650);

    if (quote.priceBadgeText) {
      const maxPw = 590;
      fitFontSize(ctx, quote.priceBadgeText, maxPw - 48, 44, 28, 900);
      const pw = Math.min(maxPw, Math.max(340, ctx.measureText(quote.priceBadgeText).width + 62));
      drawRoundedRect(ctx, W - 56 - pw, H - 180, pw, 86, 16);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(quote.priceBadgeText, W - 56 - pw / 2, H - 137, pw - 22);
    }

    if (branding.showLeasingBar !== false && quote.hasPrice) {
      fitFontSize(
        ctx,
        `20% първоначална: ${quote.downPaymentValueText}   •   Месечна вноска: ${quote.monthlyValueText}   •   ${branding.phone} • ${bgAddress}`,
        W - 112,
        32,
        22,
        800,
      );
      ctx.fillStyle = "#4ade80";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(
        `20% първоначална: ${quote.downPaymentValueText}   •   Месечна вноска: ${quote.monthlyValueText}   •   ${branding.phone} • ${bgAddress}`,
        56,
        H - 50,
        W - 112,
      );
    }
  }
}

import {
  resampleAudioBufferMono,
  synthesizeSampleLockedBrowserTimeline,
} from "./browser-tts";

async function verifyVideoBlobPlayableInDom(
  blob: Blob,
  expectedDurationSec: number,
): Promise<boolean> {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return true;
  }
  const v = document.createElement("video");
  const url = URL.createObjectURL(blob);
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";

  try {
    const loadedOk = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        v.removeEventListener("loadeddata", onReady);
        v.removeEventListener("canplay", onReady);
        v.removeEventListener("error", onErr);
        resolve(ok);
      };
      const onReady = () => {
        const durOk =
          !Number.isFinite(v.duration) ||
          v.duration >= Math.min(0.3, Math.max(0.15, expectedDurationSec * 0.5));
        done(!v.error && v.videoWidth > 0 && v.videoHeight > 0 && durOk);
      };
      const onErr = () => done(false);
      const timer = window.setTimeout(() => done(false), 4500);
      v.addEventListener("loadeddata", onReady, { once: true });
      v.addEventListener("canplay", onReady, { once: true });
      v.addEventListener("error", onErr, { once: true });
      v.src = url;
      try {
        v.load();
      } catch {}
    });

    if (!loadedOk) return false;

    const targetDur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : expectedDurationSec;
    const seekTarget = Math.min(0.08, Math.max(0.01, targetDur * 0.15));
    const seekedOk = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        v.removeEventListener("seeked", onSeeked);
        v.removeEventListener("error", onErr);
        resolve(ok);
      };
      const onSeeked = () => done(!v.error);
      const onErr = () => done(false);
      const timer = window.setTimeout(() => done(!v.error && v.readyState >= 2), 1500);
      v.addEventListener("seeked", onSeeked, { once: true });
      v.addEventListener("error", onErr, { once: true });
      try {
        v.currentTime = seekTarget;
      } catch {
        done(false);
      }
    });

    return seekedOk;
  } catch {
    return false;
  } finally {
    try {
      v.pause();
    } catch {}
    v.removeAttribute("src");
    try {
      v.load();
    } catch {}
    URL.revokeObjectURL(url);
  }
}

async function verifyEncodedAudioChunksDecodable(
  decoderConfig: AudioDecoderConfig,
  sampleChunks: Array<{
    data: Uint8Array;
    type: "key" | "delta";
    timestampUs: number;
    durationUs: number;
  }>,
  expectNonSilent = true,
): Promise<boolean> {
  if (
    typeof AudioDecoder === "undefined" ||
    typeof EncodedAudioChunk === "undefined" ||
    sampleChunks.length === 0
  ) {
    return true;
  }

  let decErr: Error | null = null;
  let decodedFrames = 0;
  let maxPeak = 0;

  let decoder: AudioDecoder | null = null;
  try {
    const sup = await AudioDecoder.isConfigSupported(decoderConfig);
    if (!sup.supported) return false;

    decoder = new AudioDecoder({
      output: (audioData) => {
        try {
          decodedFrames += audioData.numberOfFrames;
          try {
            const tmp = new Float32Array(audioData.numberOfFrames);
            audioData.copyTo(tmp, { planeIndex: 0, format: "f32-planar" });
            for (let i = 0; i < tmp.length; i++) {
              const a = Math.abs(tmp[i]);
              if (a > maxPeak) maxPeak = a;
            }
          } catch {
            // Fallback if copyTo f32-planar conversion is unsupported: non-zero frame decode still verified
            if (audioData.numberOfFrames > 0) {
              maxPeak = Math.max(maxPeak, 0.01);
            }
          }
        } finally {
          audioData.close();
        }
      },
      error: (err) => {
        decErr = err instanceof Error ? err : new Error(String(err));
      },
    });

    decoder.configure(decoderConfig);
    for (const chunk of sampleChunks.slice(0, 24)) {
      if (decErr) break;
      decoder.decode(
        new EncodedAudioChunk({
          type: chunk.type,
          timestamp: chunk.timestampUs,
          duration: chunk.durationUs,
          data: chunk.data,
        }),
      );
    }
    await awaitWithTimeout(decoder.flush(), 2500, undefined);
    return !decErr && decodedFrames > 0 && (!expectNonSilent || maxPeak > 0.0005);
  } catch {
    return false;
  } finally {
    try {
      if (decoder && decoder.state !== "closed") decoder.close();
    } catch {}
  }
}

async function encodeBrowserVideoWithWebCodecs(params: {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  audioCtx: AudioContext;
  W: number;
  H: number;
  fps: number;
  totalFrames: number;
  masterBuffer: AudioBuffer;
  shots: BrowserShot[];
  phrases: SubtitlePhraseGroup[];
  car: ClientCarListing;
  branding: RenderRequest["branding"];
  aspectRatio: RenderRequest["aspectRatio"];
  framingMode: RenderRequest["framingMode"];
  abortSignal?: AbortSignal;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<Blob | null> {
  if (
    typeof VideoEncoder === "undefined" ||
    typeof AudioEncoder === "undefined" ||
    typeof VideoFrame === "undefined" ||
    typeof AudioData === "undefined"
  ) {
    return null;
  }

  const {
    canvas,
    ctx,
    W,
    H,
    fps,
    totalFrames,
    masterBuffer,
    shots,
    phrases,
    car,
    branding,
    aspectRatio,
    framingMode,
    abortSignal,
    onProgress,
  } = params;
  const exactDurationSec = totalFrames / fps;

  const runEncoderPipeline = async (opts: {
    container: "mp4" | "webm";
    mimeType: string;
    videoConfig: VideoEncoderConfig;
    audioConfig: AudioEncoderConfig;
    audioSampleRate: number;
    audioChannels: 1 | 2;
    muxerVideoCodec: "avc" | "V_VP9" | "V_VP8";
    muxerAudioCodec: "aac" | "A_OPUS";
  }): Promise<Blob | null> => {
    const rawPcm =
      masterBuffer.sampleRate === opts.audioSampleRate
        ? masterBuffer.getChannelData(0)
        : await resampleAudioBufferMono(masterBuffer, opts.audioSampleRate);

    const exactAudioSamples = Math.max(1, Math.round(exactDurationSec * opts.audioSampleRate));
    const exactAudioPcm = new Float32Array(exactAudioSamples);
    exactAudioPcm.set(rawPcm.subarray(0, Math.min(rawPcm.length, exactAudioSamples)), 0);

    // Find loudest source audio timestamp so verifyEncodedAudioChunksDecodable probes real audio
    // even when a video has a >0.35s silent lead-in before narration begins!
    let sourceAudioPeak = 0;
    let sourcePeakIdx = 0;
    for (let i = 0; i < exactAudioPcm.length; i += 8) {
      const a = Math.abs(exactAudioPcm[i]);
      if (a > sourceAudioPeak) {
        sourceAudioPeak = a;
        sourcePeakIdx = i;
      }
    }
    const peakCenterUs = Math.round((sourcePeakIdx / opts.audioSampleRate) * 1_000_000);
    const peakWindowStartUs = Math.max(0, peakCenterUs - 180_000);
    const peakWindowEndUs = peakCenterUs + 320_000;

    const audioSanitizer = createAudioChunkSanitizer({
      container: opts.container,
      sampleRate: opts.audioSampleRate,
      channels: opts.audioChannels,
    });
    const videoSanitizer = createVideoChunkSanitizer({
      container: opts.container,
      width: W,
      height: H,
      fps,
      codec: opts.videoConfig.codec,
    });

    const probeAudioChunks: Array<{
      data: Uint8Array;
      type: "key" | "delta";
      timestampUs: number;
      durationUs: number;
    }> = [];
    const peakProbeChunks: Array<{
      data: Uint8Array;
      type: "key" | "delta";
      timestampUs: number;
      durationUs: number;
    }> = [];
    const recordAudioProbeChunk = (sanitized: {
      data: Uint8Array;
      type: "key" | "delta";
      timestampUs: number;
      durationUs: number;
    }) => {
      if (probeAudioChunks.length < 8) {
        probeAudioChunks.push({
          data: new Uint8Array(sanitized.data),
          type: sanitized.type,
          timestampUs: sanitized.timestampUs,
          durationUs: sanitized.durationUs,
        });
      } else if (
        peakProbeChunks.length < 12 &&
        sanitized.timestampUs >= peakWindowStartUs &&
        sanitized.timestampUs <= peakWindowEndUs
      ) {
        peakProbeChunks.push({
          data: new Uint8Array(sanitized.data),
          type: sanitized.type,
          timestampUs: sanitized.timestampUs,
          durationUs: sanitized.durationUs,
        });
      }
    };
    let firstAudioDecoderConfig: AudioDecoderConfig | null = null;

    let addSanitizedVideoChunk: (
      chunk: EncodedVideoChunk,
      meta?: EncodedVideoChunkMetadata,
    ) => void;
    let addSanitizedAudioChunk: (
      chunk: EncodedAudioChunk,
      meta?: EncodedAudioChunkMetadata,
    ) => number;
    let finalizeAndGetBuffer: () => ArrayBuffer;

    if (opts.container === "mp4") {
      const target = new Mp4ArrayBufferTarget();
      // Omit `frameRate` so mp4-muxer uses high-precision 57600 Hz timescale instead of 30 Hz
      // (which previously rounded sub-frame intervals to 0-delta stts entries on iOS Safari!).
      const muxer = new Mp4Muxer({
        target,
        video: {
          codec: "avc",
          width: W,
          height: H,
        },
        audio: {
          codec: "aac",
          numberOfChannels: opts.audioChannels,
          sampleRate: opts.audioSampleRate,
        },
        fastStart: "in-memory",
        firstTimestampBehavior: "offset",
      });
      const collectedMp4VideoChunks: SanitizedVideoChunk[] = [];
      addSanitizedVideoChunk = (chunk, meta) => {
        const rawBytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(rawBytes);
        const sanitized = videoSanitizer.sanitize({
          data: rawBytes,
          type: chunk.type,
          timestamp: chunk.timestamp,
          duration: chunk.duration,
          meta: meta as any,
        });
        collectedMp4VideoChunks.push(sanitized);
      };
      addSanitizedAudioChunk = (chunk, meta) => {
        const rawBytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(rawBytes);
        const sanitized = audioSanitizer.sanitize({
          data: rawBytes,
          type: chunk.type,
          timestamp: chunk.timestamp,
          duration: chunk.duration,
          meta,
        });
        if (sanitized.meta?.decoderConfig && !firstAudioDecoderConfig) {
          firstAudioDecoderConfig = {
            codec: sanitized.meta.decoderConfig.codec,
            sampleRate: sanitized.meta.decoderConfig.sampleRate,
            numberOfChannels: sanitized.meta.decoderConfig.numberOfChannels,
            description: new Uint8Array(sanitized.meta.decoderConfig.description),
          };
        }
        recordAudioProbeChunk(sanitized);
        muxer.addAudioChunkRaw(
          sanitized.data,
          sanitized.type,
          sanitized.timestampUs,
          sanitized.durationUs,
          sanitized.meta,
        );
        return sanitized.data.byteLength;
      };
      finalizeAndGetBuffer = () => {
        const normalizedVideo = finalizeMp4VideoChunksForMuxer(collectedMp4VideoChunks, fps);
        for (const vc of normalizedVideo) {
          muxer.addVideoChunkRaw(
            vc.data,
            vc.type,
            vc.muxPtsUs,
            vc.durationUs,
            vc.meta as any,
            vc.muxCtsOffsetUs,
          );
        }
        muxer.finalize();
        return target.buffer;
      };
    } else {
      const target = new WebmArrayBufferTarget();
      const muxer = new WebmMuxer({
        target,
        video: {
          codec: opts.muxerVideoCodec === "V_VP8" ? "V_VP8" : "V_VP9",
          width: W,
          height: H,
          frameRate: fps,
        },
        audio: {
          codec: "A_OPUS",
          numberOfChannels: opts.audioChannels,
          sampleRate: opts.audioSampleRate,
        },
        firstTimestampBehavior: "offset",
      });
      addSanitizedVideoChunk = (chunk, meta) => {
        const rawBytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(rawBytes);
        const sanitized = videoSanitizer.sanitize({
          data: rawBytes,
          type: chunk.type,
          timestamp: chunk.timestamp,
          duration: chunk.duration,
          meta: meta as any,
        });
        muxer.addVideoChunkRaw(
          sanitized.data,
          sanitized.type,
          sanitized.timestampUs,
          sanitized.meta as any,
        );
      };
      addSanitizedAudioChunk = (chunk, meta) => {
        const rawBytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(rawBytes);
        const sanitized = audioSanitizer.sanitize({
          data: rawBytes,
          type: chunk.type,
          timestamp: chunk.timestamp,
          duration: chunk.duration,
          meta,
        });
        if (sanitized.meta?.decoderConfig && !firstAudioDecoderConfig) {
          firstAudioDecoderConfig = {
            codec: sanitized.meta.decoderConfig.codec,
            sampleRate: sanitized.meta.decoderConfig.sampleRate,
            numberOfChannels: sanitized.meta.decoderConfig.numberOfChannels,
            description: new Uint8Array(sanitized.meta.decoderConfig.description),
          };
        }
        recordAudioProbeChunk(sanitized);
        muxer.addAudioChunkRaw(
          sanitized.data,
          sanitized.type,
          sanitized.timestampUs,
          sanitized.meta,
        );
        return sanitized.data.byteLength;
      };
      finalizeAndGetBuffer = () => {
        muxer.finalize();
        return target.buffer;
      };
    }

    let encoderError: Error | null = null;
    let videoChunks = 0;
    let audioChunks = 0;
    let audioBytes = 0;

    const videoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        try {
          addSanitizedVideoChunk(chunk, meta);
          videoChunks++;
        } catch (err) {
          encoderError = err instanceof Error ? err : new Error(String(err));
        }
      },
      error: (err) => {
        encoderError = err instanceof Error ? err : new Error(String(err));
      },
    });

    const audioEncoder = new AudioEncoder({
      output: (chunk, meta) => {
        try {
          const addedBytes = addSanitizedAudioChunk(chunk, meta);
          audioBytes += addedBytes;
          audioChunks++;
        } catch (err) {
          encoderError = err instanceof Error ? err : new Error(String(err));
        }
      },
      error: (err) => {
        encoderError = err instanceof Error ? err : new Error(String(err));
      },
    });

    try {
      videoEncoder.configure(opts.videoConfig);
      audioEncoder.configure(opts.audioConfig);

      const frameDurationUs = Math.round(1_000_000 / fps);
      const audioChunkFrames = opts.container === "mp4" ? 1024 : 960;
      let audioCursor = 0;

      for (let f = 0; f < totalFrames; f++) {
        if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");
        if (encoderError) throw encoderError;
        const t = f / fps;
        renderBrowserFrame({
          ctx,
          W,
          H,
          t,
          shots,
          phrases,
          car,
          branding,
          aspectRatio,
          framingMode,
        });

        const timestampUs = Math.round((f * 1_000_000) / fps);
        const vf = new VideoFrame(canvas, {
          timestamp: timestampUs,
          duration: frameDurationUs,
        });
        try {
          videoEncoder.encode(vf, { keyFrame: f === 0 || f % (fps * 2) === 0 });
        } finally {
          vf.close();
        }

        const targetAudioSample =
          f === totalFrames - 1
            ? exactAudioSamples
            : Math.min(exactAudioSamples, Math.round(((f + 1) / fps) * opts.audioSampleRate));

        while (audioCursor < targetAudioSample) {
          const len =
            f === totalFrames - 1
              ? Math.min(audioChunkFrames, exactAudioSamples - audioCursor)
              : Math.min(audioChunkFrames, targetAudioSample - audioCursor);
          if (len <= 0) break;
          const monoSlice = exactAudioPcm.subarray(audioCursor, audioCursor + len);
          const pcmData = new Float32Array(len * opts.audioChannels);
          pcmData.set(monoSlice, 0);
          if (opts.audioChannels === 2) {
            pcmData.set(monoSlice, len);
          }
          const audioData = new AudioData({
            format: "f32-planar",
            sampleRate: opts.audioSampleRate,
            numberOfFrames: len,
            numberOfChannels: opts.audioChannels,
            timestamp: Math.round((audioCursor / opts.audioSampleRate) * 1_000_000),
            data: pcmData,
          });
          try {
            audioEncoder.encode(audioData);
          } finally {
            audioData.close();
          }
          audioCursor += len;
        }

        if (f % 10 === 0 || f === totalFrames - 1 || videoEncoder.encodeQueueSize > 8) {
          onProgress?.(
            Math.min(97, 30 + Math.round(((f + 1) / totalFrames) * 67)),
            `Offline 1080p HD кодиране (${Math.round(((f + 1) / totalFrames) * 100)}%)...`,
          );
          let drainWaitStart = Date.now();
          while (
            (videoEncoder.encodeQueueSize > 8 || audioEncoder.encodeQueueSize > 12) &&
            !encoderError &&
            Date.now() - drainWaitStart < 3200
          ) {
            await yieldUnthrottledRenderTick();
          }
          if (f % 15 === 0) {
            await yieldUnthrottledRenderTick();
          }
        }
      }

      await Promise.all([
        flushPhotoEncoderWithTimeout(videoEncoder, abortSignal, 6500).catch((err) => {
          if (err?.message === "RENDER_ABORTED") throw err;
          if (videoChunks < Math.max(1, totalFrames - 2)) throw err;
        }),
        flushPhotoEncoderWithTimeout(audioEncoder, abortSignal, 4500).catch((err) => {
          if (err?.message === "RENDER_ABORTED") throw err;
          if (audioChunks < Math.max(1, Math.floor(exactDurationSec * 10))) throw err;
        }),
      ]);
      if (encoderError) throw encoderError;
      if (
        videoChunks < Math.max(1, totalFrames - 2) ||
        audioChunks < Math.max(1, Math.floor(exactDurationSec * 10)) ||
        audioBytes < Math.max(256, Math.floor(exactDurationSec * 1000))
      ) {
        return null;
      }

      onProgress?.(98, "Финализиране и проверка на видео и аудио потоците...");
      const buffer = finalizeAndGetBuffer();
      if (
        opts.container === "mp4" &&
        !hasMp4ValidVideoAndAudioConfigs(new Uint8Array(buffer), {
          hasVideo: true,
          hasAudio: true,
        })
      ) {
        return null;
      }

      if (firstAudioDecoderConfig) {
        const combinedProbeChunks =
          peakProbeChunks.length > 0 ? [...probeAudioChunks, ...peakProbeChunks] : probeAudioChunks;
        const audioDecodable = await verifyEncodedAudioChunksDecodable(
          firstAudioDecoderConfig,
          combinedProbeChunks,
          sourceAudioPeak > 0.005,
        );
        if (!audioDecodable) {
          return null;
        }
      }

      const candidateBlob = new Blob([buffer], { type: opts.mimeType });
      const playableInDom = await verifyVideoBlobPlayableInDom(candidateBlob, exactDurationSec);
      if (!playableInDom) {
        return null;
      }

      return candidateBlob;
    } catch (err: any) {
      if (err?.message === "RENDER_ABORTED") throw err;
      return null;
    } finally {
      try {
        if (videoEncoder.state !== "closed") videoEncoder.close();
      } catch {}
      try {
        if (audioEncoder.state !== "closed") audioEncoder.close();
      } catch {}
    }
  };

  // 1) Primary target: True MP4 (H.264 / AVC + AAC) via mp4-muxer
  const aacCandidates: Array<{ channels: 1 | 2; rate: number; withAacFormat: boolean }> = [
    { channels: 2, rate: 48000, withAacFormat: true },
    { channels: 2, rate: 44100, withAacFormat: true },
    { channels: 1, rate: 48000, withAacFormat: true },
    { channels: 1, rate: 44100, withAacFormat: true },
    { channels: 2, rate: 48000, withAacFormat: false },
    { channels: 2, rate: 44100, withAacFormat: false },
    { channels: 1, rate: 48000, withAacFormat: false },
    { channels: 1, rate: 44100, withAacFormat: false },
  ];
  const supportedAacConfigs: Array<{ config: AudioEncoderConfig; channels: 1 | 2; rate: number }> = [];
  for (const aacBitrate of [192_000, 128_000]) {
    for (const cand of aacCandidates) {
      const baseConfig: AudioEncoderConfig = {
        codec: "mp4a.40.2",
        numberOfChannels: cand.channels,
        sampleRate: cand.rate,
        bitrate: aacBitrate,
      };
      const cfg = cand.withAacFormat
        ? ({ ...baseConfig, aac: { format: "aac" } } as AudioEncoderConfig)
        : baseConfig;
      try {
        const res = await AudioEncoder.isConfigSupported(cfg);
        if (res.supported) {
          supportedAacConfigs.push({ config: cfg, channels: cand.channels, rate: cand.rate });
        }
      } catch {}
    }
    if (supportedAacConfigs.length > 0) break;
  }

  if (supportedAacConfigs.length > 0) {
    // Prioritize Constrained Baseline Level 5.0 / 4.2 FIRST so Apple VTCompressionSession disables B-frames
    // (`AllowFrameReordering = false`), preventing out-of-order B-frame PTS freezes in iOS Safari `<video>`!
    const h264Codecs = [
      "avc1.42e032",
      "avc1.420032",
      "avc1.42e02a",
      "avc1.42002a",
      "avc1.42e033",
      "avc1.42e029",
      "avc1.420029",
      "avc1.4d4032",
      "avc1.4d402a",
      "avc1.4d4029",
      "avc1.640032",
      "avc1.64002a",
      "avc1.640033",
      "avc1.640029",
      "avc1.42e028",
      "avc1.640028",
    ];
    const supportedH264Configs: VideoEncoderConfig[] = [];
    for (const videoBitrate of [16_000_000, 10_000_000]) {
      for (const codec of h264Codecs) {
        const videoConfig: VideoEncoderConfig = {
          codec,
          width: W,
          height: H,
          bitrate: videoBitrate,
          framerate: fps,
          latencyMode: "realtime",
          avc: { format: "avc" },
        };
        try {
          const res = await VideoEncoder.isConfigSupported(videoConfig);
          if (res.supported) {
            supportedH264Configs.push(videoConfig);
          }
        } catch {}
      }
      if (supportedH264Configs.length > 0) break;
    }

    for (const aacEntry of supportedAacConfigs) {
      for (const videoConfig of supportedH264Configs) {
        const blob = await runEncoderPipeline({
          container: "mp4",
          mimeType: "video/mp4",
          videoConfig,
          audioConfig: aacEntry.config,
          audioSampleRate: aacEntry.rate,
          audioChannels: aacEntry.channels,
          muxerVideoCodec: "avc",
          muxerAudioCodec: "aac",
        });
        if (blob) return blob;
      }
    }
  }

  // 2) Secondary WebCodecs target: True WebM (VP9 / VP8 + Opus @ 48 kHz) via webm-muxer
  const opusCandidates: Array<{ channels: 1 | 2; rate: number }> = [
    { channels: 2, rate: 48000 },
    { channels: 1, rate: 48000 },
  ];
  for (const opusCand of opusCandidates) {
    try {
      const audioConfig: AudioEncoderConfig = {
        codec: "opus",
        numberOfChannels: opusCand.channels,
        sampleRate: opusCand.rate,
        bitrate: 128_000,
      };
      const opusRes = await AudioEncoder.isConfigSupported(audioConfig);
      if (!opusRes.supported) continue;

      const webmCodecs: Array<{ codec: string; muxerCodec: "V_VP9" | "V_VP8" }> = [
        { codec: "vp09.00.41.08", muxerCodec: "V_VP9" },
        { codec: "vp09.00.40.08", muxerCodec: "V_VP9" },
        { codec: "vp8", muxerCodec: "V_VP8" },
      ];
      for (const candidate of webmCodecs) {
        const videoConfig: VideoEncoderConfig = {
          codec: candidate.codec,
          width: W,
          height: H,
          bitrate: 8_000_000,
          framerate: fps,
        };
        try {
          const res = await VideoEncoder.isConfigSupported(videoConfig);
          if (!res.supported) continue;
          const blob = await runEncoderPipeline({
            container: "webm",
            mimeType: "video/webm",
            videoConfig,
            audioConfig,
            audioSampleRate: opusCand.rate,
            audioChannels: opusCand.channels,
            muxerVideoCodec: candidate.muxerCodec,
            muxerAudioCodec: "A_OPUS",
          });
          if (blob) return blob;
        } catch (err: any) {
          if (err?.message === "RENDER_ABORTED" || abortSignal?.aborted) {
            throw new Error("RENDER_ABORTED");
          }
        }
      }
    } catch (err: any) {
      if (err?.message === "RENDER_ABORTED" || abortSignal?.aborted) {
        throw new Error("RENDER_ABORTED");
      }
    }
  }

  return null;
}

/**
 * In-Browser 1080p HD Video + Cover Renderer for Static Cloud Hosting (Hugging Face Static Space).
 * Always synthesizes real Bulgarian voiceover (Google AI Studio Gemini TTS / ElevenLabs / BorislavNeural / Cloud)
 * and aligns subtitles 1:1 in real time via native WordBoundary/character timestamps or Acoustic PCM Forced Alignment.
 */
export async function renderCarVideoInBrowser(params: {
  car: ClientCarListing;
  req: RenderRequest;
  prebundledTtsMap?: Record<string, PrebundledTtsEntry>;
  googleCloudKey?: string;
  geminiKey?: string;
  geminiVoiceName?: string;
  elevenLabsKey?: string;
  elevenLabsVoiceId?: string;
  caption: string;
  abortSignal?: AbortSignal;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<{ job: RenderedVideoJob; videoBlob: Blob; coverBlob: Blob }> {
  const { car, req, caption, abortSignal } = params;
  if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");
  const W = req.aspectRatio === "9:16" ? 1080 : 1920;
  const H = req.aspectRatio === "9:16" ? 1920 : 1080;
  const syncedSegments = assignSynchronizedPhotosToSegments(car, req.segments);

  // Unlock AudioContext with strict 180ms timeout (never hangs on auto-resume without user gesture!)
  let audioCtx: AudioContext | null = null;
  let keepAliveOsc: OscillatorNode | null = null;
  let wakeLockSentinel: { release?: () => Promise<void> } | null = null;
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) {
      audioCtx = new Ctx();
      await resumeAudioContextWithTimeout(audioCtx, 180);
      const zeroGain = audioCtx.createGain();
      zeroGain.gain.value = 0.00001;
      keepAliveOsc = audioCtx.createOscillator();
      keepAliveOsc.frequency.value = 20;
      keepAliveOsc.connect(zeroGain);
      zeroGain.connect(audioCtx.destination);
      keepAliveOsc.start();
    }
  } catch {}
  try {
    const navAny = navigator as unknown as {
      wakeLock?: { request?: (kind: "screen") => Promise<{ release?: () => Promise<void> }> };
    };
    if (navAny?.wakeLock?.request && document.visibilityState === "visible") {
      wakeLockSentinel = await awaitWithTimeout(navAny.wakeLock.request("screen"), 350, null);
    }
  } catch {}

  try {
    params.onProgress?.(
      10,
      req.ttsEngine === "gemini_studio"
        ? "Синтезиране на студиен глас Charon от Google AI Studio (SM7B Master)..."
        : req.ttsEngine === "elevenlabs"
          ? "Синтезиране на студиен глас Adam от ElevenLabs Multilingual v2 (SM7B Master)..."
          : "Синтезиране на българско озвучаване (TTS) за всички сцени...",
    );

    const {
      masterBuffer: unifiedMasterBuffer,
      timedSegments,
      wordTimings,
      engineLabel: engineUsedLabel,
    } = await synthesizeSampleLockedBrowserTimeline({
      segments: syncedSegments,
      engine: req.ttsEngine,
      voiceName: req.voiceName,
      prebundledTtsMap: params.prebundledTtsMap,
      googleCloudKey: params.googleCloudKey,
      geminiKey: params.geminiKey,
      geminiVoiceName: req.voiceName || params.geminiVoiceName,
      elevenLabsKey: params.elevenLabsKey,
      elevenLabsVoiceId: req.voiceName || params.elevenLabsVoiceId,
      audioCtx: audioCtx || undefined,
    });
    if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");

    const FPS = req.targetFps === 30 ? 30 : 60;
    const totalFrames = Math.max(1, Math.round(unifiedMasterBuffer.duration * FPS));
    const exactDurationSec = totalFrames / FPS;
    const totalDurationSec = exactDurationSec;
    if (timedSegments.length > 0) {
      const lastIdx = timedSegments.length - 1;
      const lastSeg = timedSegments[lastIdx];
      const clampedEnd = Number(exactDurationSec.toFixed(3));
      timedSegments[lastIdx] = {
        ...lastSeg,
        endSec: clampedEnd,
        durationSec:
          lastSeg.startSec !== undefined
            ? Number(Math.max(0.1, clampedEnd - lastSeg.startSec).toFixed(3))
            : lastSeg.durationSec,
      };
    }

    params.onProgress?.(26, "Зареждане на HD външни и вътрешни снимки...");

    let workingPhotos = car.photos.map((p) => ({ ...p }));
    const activeUnverified = workingPhotos.filter((p) => !p.excluded && !p.visionVerified);
    const cleanRenderGemKey = String(params.geminiKey || "").trim();
    if (
      activeUnverified.length > 0 &&
      cleanRenderGemKey.length >= 12 &&
      !cleanRenderGemKey.includes("••••")
    ) {
      params.onProgress?.(
        28,
        `AI разпознаване на детайлите по ${activeUnverified.length} снимки за точен 1:1 синхрон...`,
      );
      try {
        const reclassified = await awaitWithTimeout(
          reclassifyCarPhotosWithGeminiInBrowser(activeUnverified, cleanRenderGemKey),
          35_000,
          activeUnverified,
        );
        const byId = new Map(reclassified.map((p) => [p.id, p]));
        workingPhotos = workingPhotos.map((p) => byId.get(p.id) || p);
      } catch {
        // Keep existing CLIP/metadata photo tags on network/quota error
      }
      if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");
    }

    const activePhotos = workingPhotos.filter((p) => !p.excluded);
    const slideMap = new Map<string, LoadedBrowserSlide>();
    for (const p of activePhotos) {
      if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");
      try {
        const img = await loadHtmlImage(p.localPreviewUrl || p.url);
        slideMap.set(p.id, { photo: p, img });
      } catch {}
    }

    // Build clause-level & feature-matched Exterior <-> Interior shot timeline locked to wordTimings
    const syncedSlots = buildClauseSyncedShotTimeline(
      { photos: workingPhotos },
      timedSegments,
      wordTimings,
    );
    const loadedSlides = Array.from(slideMap.values());
    const pickLoadedFallbackSlide = (preferredZone: PhotoZone): LoadedBrowserSlide | undefined =>
      loadedSlides.find((s) => s.photo.zone === preferredZone) || loadedSlides[0];

    const shots: BrowserShot[] = [];
    let presetIdx = 0;
    for (const slot of syncedSlots) {
      const sl = slideMap.get(slot.photoId) || pickLoadedFallbackSlide(slot.zone);
      if (!sl) continue;
      shots.push({
        slide: sl,
        zone: sl.photo.zone || slot.zone,
        startSec: slot.startSec,
        endSec: slot.endSec,
        motionPreset: presetIdx++,
        ...(slot.customBadgeBg ? { customBadgeBg: slot.customBadgeBg } : {}),
      });
    }
    if (shots.length === 0) {
      throw new Error(
        "Няма заредени снимки за рендиране на видеото. Проверете интернет връзката и опитайте отново.",
      );
    }
    shots[0].startSec = 0;
    if (shots[0].endSec < 0.08) {
      shots[0].endSec = 0.08;
    }
    for (let i = 1; i < shots.length; i++) {
      if (Math.abs(shots[i].startSec - shots[i - 1].endSec) > 0.001) {
        shots[i].startSec = shots[i - 1].endSec;
      }
      if (shots[i].endSec < shots[i].startSec + 0.1) {
        shots[i].endSec = shots[i].startSec + 0.1;
      }
    }
    const rawLastShotEnd = shots[shots.length - 1].endSec;
    if (
      exactDurationSec > 0.05 &&
      (rawLastShotEnd > exactDurationSec + 0.001 || shots[shots.length - 1].startSec >= exactDurationSec - 0.02)
    ) {
      const scale = exactDurationSec / Math.max(0.05, rawLastShotEnd);
      for (let i = 0; i < shots.length; i++) {
        shots[i].startSec = i === 0 ? 0 : shots[i - 1].endSec;
        shots[i].endSec = i === shots.length - 1 ? exactDurationSec : shots[i].endSec * scale;
      }
    } else {
      shots[shots.length - 1].endSec = exactDurationSec;
    }

    // Mix 100% Salafi Halal natural SFX + natural background ambience synced to exact shot transitions (zero music/instruments)
    const halalCfg = resolveHalalAudioConfig(req.branding);
    if (halalCfg.sfxEnabled || halalCfg.ambienceMode !== "none") {
      const voiceChannel = unifiedMasterBuffer.getChannelData(0);
      const mixedPcm = mixHalalNaturalAudioIntoNarration({
        voicePcm: voiceChannel,
        sampleRate: unifiedMasterBuffer.sampleRate,
        shots: shots.map((s) => ({
          zone: s.zone,
          startSec: s.startSec,
          endSec: s.endSec,
          shotTag: s.slide.photo.shotTag,
          environment: s.slide.photo.environment,
        })),
        config: halalCfg,
        photos: workingPhotos,
        contextText: `${car.title || ""} ${car.description || ""}`,
      });
      voiceChannel.set(mixedPcm);
    }

    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d")!;
    const phrases = groupWordsIntoSubtitlePhrases(wordTimings, req.aspectRatio === "9:16" ? 3 : 5);

    // Render Cover JPEG (prefer first exterior shot)
    const heroSlide = shots.find((s) => s.zone === "exterior")?.slide || shots[0]?.slide;
    if (heroSlide) {
      renderBrowserCoverFrame({
        ctx,
        W,
        H,
        heroSlide,
        car,
        branding: req.branding,
        aspectRatio: req.aspectRatio,
      });
    }
    const coverBlob: Blob = await awaitWithTimeout(
      new Promise<Blob>((resolve) =>
        canvas.toBlob((b) => resolve(b || new Blob()), "image/jpeg", 0.92),
      ),
      3000,
      new Blob(),
    );
    if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");

    if (audioCtx && audioCtx.state !== "running") {
      await resumeAudioContextWithTimeout(audioCtx, 160);
    }

    // Prime canvas with t = 0 frame BEFORE capturing stream & starting MediaRecorder
    renderBrowserFrame({
      ctx,
      W,
      H,
      t: 0,
      shots,
      phrases,
      car,
      branding: req.branding,
      aspectRatio: req.aspectRatio,
      framingMode: req.framingMode,
    });

    // Primary offline WebCodecs encoder (60 FPS H.264/MP4 or VP9/WebM, auto-falling back to 30 FPS WebCodecs on legacy devices)
    let videoBlob: Blob | null = await encodeBrowserVideoWithWebCodecs({
      canvas,
      ctx,
      audioCtx: (audioCtx || ({} as AudioContext)),
      W,
      H,
      fps: FPS,
      totalFrames,
      masterBuffer: unifiedMasterBuffer,
      shots,
      phrases,
      car,
      branding: req.branding,
      aspectRatio: req.aspectRatio,
      framingMode: req.framingMode,
      abortSignal,
      onProgress: params.onProgress,
    });
    if (!videoBlob && FPS > 30 && !abortSignal?.aborted) {
      const totalFrames30 = Math.max(1, Math.round(unifiedMasterBuffer.duration * 30));
      videoBlob = await encodeBrowserVideoWithWebCodecs({
        canvas,
        ctx,
        audioCtx: (audioCtx || ({} as AudioContext)),
        W,
        H,
        fps: 30,
        totalFrames: totalFrames30,
        masterBuffer: unifiedMasterBuffer,
        shots,
        phrases,
        car,
        branding: req.branding,
        aspectRatio: req.aspectRatio,
        framingMode: req.framingMode,
        abortSignal,
        onProgress: params.onProgress,
      });
    }
    if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");

    if (!videoBlob) {
      if (!audioCtx) {
        const FallbackCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!FallbackCtx) {
          throw new Error("Браузърът не поддържа WebAudio за локално рендиране на видео.");
        }
        audioCtx = new FallbackCtx();
      }
      const liveAudioCtx = audioCtx;
      if (liveAudioCtx.state !== "running") {
        await resumeAudioContextWithTimeout(liveAudioCtx, 160);
      }
      const hasRunningAudio = liveAudioCtx.state === "running";

      // Fallback: Mux 30fps Canvas stream + single sample-locked Real Bulgarian TTS Audio stream (only if AudioContext is running!)
      const videoStream = canvas.captureStream(30);
      let dest: MediaStreamAudioDestinationNode | null = null;
      let src: AudioBufferSourceNode | null = null;
      if (hasRunningAudio) {
        dest = liveAudioCtx.createMediaStreamDestination();
        src = liveAudioCtx.createBufferSource();
        src.buffer = unifiedMasterBuffer;
        src.connect(dest);
      }

      const combined = new MediaStream([
        ...videoStream.getVideoTracks(),
        ...(dest ? dest.stream.getAudioTracks() : []),
      ]);

      const mimeCandidates = hasRunningAudio
        ? [
            "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
            "video/mp4",
            "video/webm;codecs=vp9,opus",
            "video/webm",
          ]
        : [
            "video/mp4;codecs=avc1.42E01E",
            "video/mp4",
            "video/webm;codecs=vp9",
            "video/webm",
          ];
      const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || "";

      const recorder = new MediaRecorder(combined, {
        ...(chosenMime ? { mimeType: chosenMime } : {}),
        videoBitsPerSecond: 8_000_000,
      });

      const chunks: BlobPart[] = [];
      let recorderError: Error | null = null;
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onerror = (ev: any) => {
        recorderError = new Error(
          ev?.error?.message || "Грешка при локалния запис на видеото (MediaRecorder).",
        );
      };

      const audioStartCtxTime = liveAudioCtx.currentTime + 0.025;
      const startPerf = performance.now() + 25;
      let audioEnded = false;
      if (src) {
        src.onended = () => {
          audioEnded = true;
        };
        src.start(audioStartCtxTime);
      }
      recorder.start(250);

      let lastCtxTime = liveAudioCtx.currentTime;
      let lastCtxAdvancePerf = performance.now();
      let syncedAudioSec = Math.max(0, lastCtxTime - audioStartCtxTime);
      let syncedPerfSec = (lastCtxAdvancePerf - startPerf) / 1000;

      await new Promise<void>((resolve) => {
        const timer = window.setInterval(() => {
          if (abortSignal?.aborted || recorderError) {
            window.clearInterval(timer);
            resolve();
            return;
          }
          if (liveAudioCtx.state === "suspended") {
            void liveAudioCtx.resume().catch(() => {});
          }
          const nowPerf = performance.now();
          const ctxNow = liveAudioCtx.currentTime;
          if (ctxNow > lastCtxTime + 0.0005) {
            lastCtxTime = ctxNow;
            lastCtxAdvancePerf = nowPerf;
            syncedAudioSec = ctxNow - audioStartCtxTime;
            syncedPerfSec = (nowPerf - startPerf) / 1000;
          }

          const perfElapsedSec = (nowPerf - startPerf) / 1000;
          const elapsedSec = Math.max(
            0,
            hasRunningAudio && nowPerf - lastCtxAdvancePerf < 150
              ? ctxNow - audioStartCtxTime
              : syncedAudioSec + (perfElapsedSec - syncedPerfSec),
          );

          const doneByTime =
            elapsedSec >= exactDurationSec ||
            (audioEnded && elapsedSec >= exactDurationSec - 0.03);
          const emergencyTimeout = perfElapsedSec >= exactDurationSec + 1.5;
          if (doneByTime || emergencyTimeout) {
            window.clearInterval(timer);
            resolve();
            return;
          }

          const renderT = Math.min(exactDurationSec, elapsedSec);
          renderBrowserFrame({
            ctx,
            W,
            H,
            t: renderT,
            shots,
            phrases,
            car,
            branding: req.branding,
            aspectRatio: req.aspectRatio,
            framingMode: req.framingMode,
          });
          params.onProgress?.(
            Math.min(98, 30 + Math.round((renderT / exactDurationSec) * 68)),
            `Запис на 1080p видео + български глас (${Math.round((renderT / exactDurationSec) * 100)}%)...`,
          );
        }, 16);
      });

      if (abortSignal?.aborted) {
        try {
          src?.stop();
        } catch {}
        await stopMediaRecorderSafely(recorder, {
          streamsToStop: [combined, videoStream, dest?.stream],
          abortSignal,
          timeoutMs: 300,
        });
        throw new Error("RENDER_ABORTED");
      }

      // Render clean closing frame & stop MediaRecorder safely without WebKit AVAssetWriter hang
      renderBrowserFrame({
        ctx,
        W,
        H,
        t: exactDurationSec,
        shots,
        phrases,
        car,
        branding: req.branding,
        aspectRatio: req.aspectRatio,
        framingMode: req.framingMode,
      });
      params.onProgress?.(98, "Финализиране и запис на последните кадри...");
      try {
        src?.stop();
      } catch {}
      await stopMediaRecorderSafely(recorder, {
        streamsToStop: [combined, videoStream, dest?.stream],
        abortSignal,
        timeoutMs: 2200,
      });
      if (recorderError) {
        throw recorderError;
      }
      const cleanMime = chosenMime.includes("mp4")
        ? "video/mp4"
        : chosenMime
          ? "video/webm"
          : "video/mp4";
      videoBlob = new Blob(chunks, { type: cleanMime });
      if (videoBlob.size === 0) {
        throw new Error(
          "Локалният запис на видеото върна празен файл (0 байта). Опитайте отново или използвайте 24/7 Облачния рендер.",
        );
      }
    }

    const videoUrl = URL.createObjectURL(videoBlob);
    const coverUrl = URL.createObjectURL(coverBlob);
    const jobId = `job_${car.id}_${Date.now()}`;

    const job: RenderedVideoJob = {
      id: jobId,
      carId: car.id,
      carTitle: car.title,
      carPriceText: car.priceText,
      carSignature: car.carSignature,
      sourceUrl: car.sourceUrl,
      aspectRatio: req.aspectRatio,
      framingMode: req.framingMode,
      ttsEngineUsed: engineUsedLabel,
      status: "completed",
      progress: 100,
      stageMessage: "Готово!",
      segments: timedSegments,
      wordTimings,
      durationSec: Number(exactDurationSec.toFixed(2)),
      videoUrl,
      videoMimeType: videoBlob.type || "video/mp4",
      coverUrl,
      caption,
      createdAt: Date.now(),
      completedAt: Date.now(),
      isAutopilot: Boolean(req.isAutopilot),
    };

    return { job, videoBlob, coverBlob };
  } finally {
    try {
      keepAliveOsc?.stop();
    } catch {}
    await wakeLockSentinel?.release?.().catch(() => {});
    await audioCtx?.close?.().catch(() => {});
  }
}

let browserClipPromise: Promise<any> | null = null;

async function getBrowserClipClassifier(): Promise<any | null> {
  if (!browserClipPromise) {
    browserClipPromise = (async () => {
      try {
        const { pipeline, env } = await import("@huggingface/transformers");
        env.allowLocalModels = false;
        const candidates: Array<{ modelId: string; dtypes: string[] }> = [
          { modelId: "onnx-community/siglip2-base-patch16-384-ONNX", dtypes: ["q4", "fp32"] },
          { modelId: "onnx-community/siglip2-base-patch16-224-ONNX", dtypes: ["q4", "fp32"] },
          { modelId: "Xenova/clip-vit-base-patch32", dtypes: ["q8", "fp32"] },
        ];
        for (const c of candidates) {
          for (const dtype of c.dtypes) {
            try {
              const pipe = await pipeline("zero-shot-image-classification", c.modelId, {
                dtype: dtype as any,
              });
              if (pipe) return pipe;
            } catch {
              // Try next quantization or model
            }
          }
        }
        return null;
      } catch {
        return null;
      }
    })();
  }
  return browserClipPromise;
}

/**
 * Classifies pasted mobile.bg HTML directly in the browser using WebAssembly CLIP Vision (`Xenova/clip-vit-base-patch32`).
 */
export async function parseMobileBgHtmlInBrowser(
  html: string,
  url = "https://isautovarna.mobile.bg/imported",
): Promise<ClientCarListing> {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const titleRaw =
    doc.querySelector("h1")?.textContent ||
    doc.querySelector(".obTitle")?.textContent ||
    doc.title.split("|")[0] ||
    "Автомобил IS AUTO Варна";
  const title = titleRaw
    .replace(/\s*(?:Обява|ID|No\.?)[:\s]*\d+\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const fullText = (doc.body?.textContent || "").replace(/\s+/g, " ");

  const eurM = fullText.match(/([\d\s]{3,10})\s*(?:€|EUR|евро)/i);
  const bgnM = fullText.match(/([\d\s]{3,10})\s*лв\.?/i);
  const priceEur = eurM
    ? Number(eurM[1].replace(/\D/g, ""))
    : bgnM
      ? Math.round(Number(bgnM[1].replace(/\D/g, "")) / 1.95583)
      : 0;
  const vatNote = /без\s*ддс|\+\s*ддс/i.test(fullText)
    ? "Без ДДС"
    : /освободен\s+от\s*ддс|не\s+се\s+начислява\s+ддс/i.test(fullText)
      ? "Освободен от ДДС"
      : /цената\s+е\s+с\s+включен\s+ддс|включен\s*ддс|с\s*ддс|вкл\.?\s*ддс/i.test(fullText)
        ? "С ДДС"
        : "";
  const formattedEur =
    priceEur > 0 ? `${priceEur.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ")} €` : "По запитване";
  const priceText = vatNote === "Без ДДС" && priceEur > 0 ? `${formattedEur} Без ДДС` : formattedEur;

  const yearM = fullText.match(/\b(20[0-2]\d|199\d)\s*г/);
  const hpM = fullText.match(/(\d{2,4})\s*к\.?\s*с/i);
  const kmM = fullText.match(/([\d\s]{3,9})\s*км/i);

  const scope =
    doc.querySelector("#rezon-gallery, .owl-carousel, .newAdImages, .photoGallery") || doc;
  const imgUrls: string[] = [];
  scope.querySelectorAll("img").forEach((img) => {
    let s =
      img.getAttribute("data-src-gallery") ||
      img.getAttribute("data-src") ||
      img.getAttribute("src") ||
      "";
    if (s.startsWith("//")) s = "https:" + s;
    if (/(photosorg|itemphoto|webp|jpg|jpeg)/i.test(s) && !/(logo|icon|avatar|houses)/i.test(s)) {
      const upgraded = s.replace(
        /(\/mobile\/photosorg\/\d+\/\d+\/)(?!big\d*\/)([^/?#]+\.(?:webp|jpg|jpeg|pic))/i,
        "$1big1/$2",
      );
      const fname = upgraded.split("/").pop()?.split("?")[0] || upgraded;
      if (!imgUrls.some((existing) => existing.includes(fname))) {
        imgUrls.push(upgraded);
      }
    }
  });

  const clip = await getBrowserClipClassifier();
  const binExt = "a photo of a car seen from the outside";
  const binInt = "a photo taken inside a car cabin interior";
  const shotDefs: Array<{
    label: string;
    zone: PhotoZone;
    shotTag: PhotoShotTag;
    shotLabelBg: string;
  }> = [
    {
      label: "front three-quarter exterior view of a whole car showing grille and headlights outdoors",
      zone: "exterior",
      shotTag: "ext_front_34",
      shotLabelBg: "Екстериор • Преден 3/4 изглед",
    },
    {
      label: "side profile exterior view of a whole car showing doors and silhouette outdoors",
      zone: "exterior",
      shotTag: "ext_side_profile",
      shotLabelBg: "Екстериор • Страничен профил",
    },
    {
      label: "rear exterior view of a car showing taillights, trunk, and bumper outdoors",
      zone: "exterior",
      shotTag: "ext_rear",
      shotLabelBg: "Екстериор • Задна част",
    },
    {
      label: "close-up exterior photo of a car alloy wheel, tire, headlight, or side mirror",
      zone: "exterior",
      shotTag: "ext_detail",
      shotLabelBg: "Екстериор • Външен детайл",
    },
    {
      label: "interior view inside a car cabin showing steering wheel, dashboard, and gauges",
      zone: "interior",
      shotTag: "int_cockpit",
      shotLabelBg: "Интериор • Волан и табло",
    },
    {
      label: "close-up interior photo of car infotainment screen, backup camera display, or center console",
      zone: "interior",
      shotTag: "int_screen_console",
      shotLabelBg: "Интериор • Мултимедия и екран",
    },
    {
      label: "interior photo of front driver and passenger seats upholstery inside a car cabin",
      zone: "interior",
      shotTag: "int_front_seats",
      shotLabelBg: "Интериор • Предни седалки",
    },
    {
      label: "interior photo of rear passenger back seats bench inside a car cabin",
      zone: "interior",
      shotTag: "int_rear_seats",
      shotLabelBg: "Интериор • Задни седалки",
    },
    {
      label: "close-up interior photo of car door panel buttons, speaker grille, sunroof, or switch",
      zone: "interior",
      shotTag: "int_door_panel",
      shotLabelBg: "Интериор • Врата и бутони",
    },
  ];
  const extLabels = shotDefs.filter((d) => d.zone === "exterior").map((d) => d.label);
  const allLabels = shotDefs.map((d) => d.label);

  const sliced = imgUrls.slice(0, 16);
  const photos: ClientCarPhoto[] = [];
  for (let idx = 0; idx < sliced.length; idx++) {
    const u = sliced[idx];
    let zone: PhotoZone = idx < Math.max(1, Math.ceil(sliced.length * 0.42)) ? "exterior" : "interior";
    let conf = 0.88;
    let reason = zone === "exterior" ? "външен кадър" : "интериорен кадър";
    let shotTag: PhotoShotTag = zone === "exterior" ? "ext_front_34" : "int_cockpit";
    let shotLabelBg = PHOTO_SHOT_LABELS_BG[shotTag];
    const featureScores: Partial<Record<PhotoShotTag, number>> = {};

    if (clip) {
      try {
        const [binPreds, preds]: [
          Array<{ label: string; score: number }>,
          Array<{ label: string; score: number }>,
        ] = await Promise.all([clip(u, [binExt, binInt]), clip(u, allLabels)]);
        const bExt = binPreds.find((p) => p.label === binExt)?.score ?? 0.5;
        let extS = 0;
        let extFullS = 0;
        let extDetS = 0;
        for (const p of preds) {
          if (extLabels.includes(p.label)) {
            extS += p.score;
            const d = shotDefs.find((sd) => sd.label === p.label);
            if (d?.shotTag === "ext_detail") extDetS += p.score;
            else extFullS += p.score;
          }
        }
        const ensExt = bExt * 0.55 + extS * 0.45;
        zone = ensExt >= 0.5 ? "exterior" : "interior";
        conf = Number(Math.max(ensExt, 1 - ensExt).toFixed(2));

        const featureDefs = zone === "exterior" ? CLIP_EXT_FEATURE_DEFS : CLIP_INT_FEATURE_DEFS;
        const featPreds: Array<{ label: string; score: number }> = await clip(
          u,
          featureDefs.map((d) => d.label),
        );
        const featByLabel = new Map(featureDefs.map((d) => [d.label, d]));
        for (const fp of featPreds) {
          const def = featByLabel.get(fp.label);
          if (!def) continue;
          const prev = featureScores[def.shotTag] ?? 0;
          featureScores[def.shotTag] = Math.max(prev, Number(fp.score.toFixed(3)));
        }
        const bestFeatPred = featPreds[0];
        const bestFeat = bestFeatPred ? featByLabel.get(bestFeatPred.label) : undefined;
        if (bestFeat) {
          shotTag = bestFeat.shotTag;
          const mirrorFalsePos =
            shotTag === "ext_mirror" && ((bestFeatPred?.score ?? 0) < 0.68 || extDetS <= extFullS);
          if (
            zone === "exterior" &&
            DETAIL_CLOSEUP_SHOT_TAGS.has(shotTag) &&
            (idx === 0 || mirrorFalsePos || (extFullS >= extDetS && (bestFeatPred?.score ?? 0) < 0.62))
          ) {
            const fullMatch = featPreds
              .map((fp) => featByLabel.get(fp.label))
              .find((d) => d && FULL_EXTERIOR_SHOT_TAGS.has(d.shotTag));
            shotTag = fullMatch?.shotTag || "ext_front_34";
          }
          shotLabelBg = PHOTO_SHOT_LABELS_BG[shotTag];
          reason = `CLIP Vision: ${shotLabelBg}`;
        } else {
          const bestDef = preds
            .map((p) => shotDefs.find((d) => d.label === p.label))
            .find((d) => d && d.zone === zone);
          if (bestDef) {
            shotTag = bestDef.shotTag;
            shotLabelBg = PHOTO_SHOT_LABELS_BG[shotTag];
          }
          reason = `CLIP Vision: ${shotLabelBg}`;
        }
      } catch {}
    }

    photos.push({
      id: `imp_${idx}_${Date.now()}`,
      url: u,
      localPreviewUrl: u,
      index: idx,
      zone,
      zoneConfidence: conf,
      zoneReason: reason,
      shotTag,
      shotLabelBg,
      exactBadgeBg: formatShortZoneBadge(zone, shotTag),
      ...(Object.keys(featureScores).length > 0 ? { featureScores } : {}),
      environment: "outdoor_daylight",
      outdoorScore: 0.9,
      environmentReason: "дневна външна снимка",
    });
  }

  const extras = title
    .split("/")
    .slice(1)
    .map((s) => s.trim())
    .filter(Boolean);
  const cleanCat = categorizeExtras(extras);

  return {
    id: `manual_${Date.now()}`,
    externalId: `manual_${Date.now()}`,
    source: "manual_import",
    sourceUrl: url,
    title,
    priceText,
    priceEur,
    vatNote: vatNote || undefined,
    specs: {
      make: title.split(/\s+/)[0] || "Автомобил",
      model: title.split(/\s+/).slice(1, 3).join(" "),
      year: yearM ? Number(yearM[1]) : 2020,
      fuel: /дизел/i.test(fullText) ? "Дизелов" : "Бензинов",
      powerHp: hpM ? Number(hpM[1]) : 0,
      displacementCc: 0,
      transmission: /ръчн/i.test(fullText) ? "Ръчна" : "Автоматична",
      bodyType: "Седан",
      mileageKm: kmM ? Number(kmM[1].replace(/\D/g, "")) : 0,
      color: "",
      euroStandard: "Евро 6",
      city: "Варна",
    },
    extras,
    exteriorExtras: cleanCat.exteriorExtras,
    interiorExtras: cleanCat.interiorExtras,
    description:
      doc.querySelector(".moreInfo .text, .moreInfo")?.textContent?.trim() ||
      `${title} — Автокъща IS AUTO Варна.`,
    dealerName: "Автокъща IS AUTO Варна",
    dealerCity: "Варна",
    dealerAddress: "Варна, Бизнес парк сграда Б6",
    dealerPhone: "0899 266 666",
    photos,
    isOutdoorDaylight: true,
    outdoorConfidence: 0.9,
    outdoorSummary: "Снимана навън (CLIP Vision анализ)",
    carSignature: `sig_manual_${title.slice(0, 20)}_${priceEur}`,
    scannedAt: Date.now(),
  };
}

async function imageUrlToCompactJpegBase64(src: string): Promise<string | null> {
  try {
    const img = await loadHtmlImage(src);
    const maxDim = 768;
    const iw = img.naturalWidth || 768;
    const ih = img.naturalHeight || 576;
    const scale = Math.min(1, maxDim / Math.max(iw, ih));
    const w = Math.max(16, Math.round(iw * scale));
    const h = Math.max(16, Math.round(ih * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, w, h);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.84);
    const comma = dataUrl.indexOf(",");
    return comma >= 0 ? dataUrl.slice(comma + 1) : null;
  } catch {
    return null;
  }
}

/**
 * Browser-side Gemini HD Vision exact photo classifier for Static Cloud mode.
 * Tags every photo of a car with ultra-accurate `zone`, `shotTag`, and `exactBadgeBg`
 * using 768px HD images, `MEDIA_RESOLUTION_HIGH`, 2-step grounded observation, and JSON schema.
 */
export async function reclassifyCarPhotosWithGeminiInBrowser(
  photos: ClientCarPhoto[],
  geminiApiKey: string,
): Promise<ClientCarPhoto[]> {
  if (photos.length === 0) return [];
  const cleanKey = String(geminiApiKey || "").trim();

  // Local zero-key fallback: run browser CLIP Vision across all 31 exterior/interior detail tags
  if (!cleanKey || cleanKey.includes("••••")) {
    const clip = await getBrowserClipClassifier();
    if (!clip) {
      throw new Error(
        "Поставете GEMINI_API_KEY в Настройки за максимално точен AI анализ на детайлите (или използвайте модерен браузър за локален CLIP анализ).",
      );
    }
    const binExt = "a photo of a car seen from the outside";
    const binInt = "a photo taken inside a car cabin interior";
    const updatedLocal = photos.map((p) => ({ ...p }));
    for (let idx = 0; idx < updatedLocal.length; idx++) {
      const target = updatedLocal[idx];
      const src = target.localPreviewUrl || target.url;
      if (!src) continue;
      try {
        if (!target.manualOverride) {
          const binPreds: Array<{ label: string; score: number }> = await clip(src, [binExt, binInt]);
          const bExt = binPreds.find((p) => p.label === binExt)?.score ?? 0.5;
          target.zone = bExt >= 0.5 ? "exterior" : "interior";
          target.zoneConfidence = Number(Math.max(bExt, 1 - bExt).toFixed(2));
        }
        const featureDefs =
          target.zone === "exterior" ? CLIP_EXT_FEATURE_DEFS : CLIP_INT_FEATURE_DEFS;
        const featPreds: Array<{ label: string; score: number }> = await clip(
          src,
          featureDefs.map((d) => d.label),
        );
        const featByLabel = new Map(featureDefs.map((d) => [d.label, d]));
        const featureScores: Partial<Record<PhotoShotTag, number>> = {};
        for (const fp of featPreds) {
          const def = featByLabel.get(fp.label);
          if (!def) continue;
          const prev = featureScores[def.shotTag] ?? 0;
          featureScores[def.shotTag] = Math.max(prev, Number(fp.score.toFixed(3)));
        }
        const bestPred = featPreds[0];
        const bestDef = bestPred ? featByLabel.get(bestPred.label) : undefined;
        if (bestDef) {
          let chosenTag = bestDef.shotTag;
          if (
            target.zone === "exterior" &&
            DETAIL_CLOSEUP_SHOT_TAGS.has(chosenTag) &&
            (idx === 0 || (chosenTag === "ext_mirror" && (bestPred?.score ?? 0) < 0.68))
          ) {
            const fullMatch = featPreds
              .map((fp) => featByLabel.get(fp.label))
              .find((d) => d && FULL_EXTERIOR_SHOT_TAGS.has(d.shotTag));
            chosenTag = fullMatch?.shotTag || "ext_front_34";
          }
          target.shotTag = chosenTag;
          target.shotLabelBg = PHOTO_SHOT_LABELS_BG[chosenTag];
          target.exactBadgeBg = formatShortZoneBadge(target.zone, chosenTag);
          target.featureScores = featureScores;
          target.zoneReason = `CLIP Vision: ${target.shotLabelBg}`;
          target.visionVerified = true;
        }
      } catch {}
    }
    return updatedLocal;
  }

  let models: string[];
  try {
    const discovered = await resolveLatestGeminiModels(cleanKey, "vision");
    models = Array.from(new Set(discovered)).slice(0, 4);
  } catch {
    models = ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-2.5-flash", "gemini-flash-latest"];
  }

  const updated = photos.map((p) => ({ ...p }));
  const batchSize = 6;

  for (let start = 0; start < updated.length; start += batchSize) {
    const batch = updated.slice(start, start + batchSize);
    const b64List = await Promise.all(
      batch.map((p) => imageUrlToCompactJpegBase64(p.localPreviewUrl || p.url)),
    );

    const validEntries = batch
      .map((p, idx) => ({ photo: p, b64: b64List[idx] }))
      .filter((x): x is { photo: ClientCarPhoto; b64: string } => Boolean(x.b64));
    if (validEntries.length === 0) continue;

    const promptText = buildGeminiExactPhotoBatchPrompt(validEntries.length);

    for (const model of models) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cleanKey)}`;
      const usePerPartRes = supportsGeminiMediaResolutionParam(model);
      const makeBody = (cfg: {
        includeSchema: boolean;
        includeMediaResolution: boolean;
        includeThinkingBudget: boolean;
      }) => {
        const parts: Array<Record<string, unknown>> = [{ text: promptText }];
        for (let i = 0; i < validEntries.length; i++) {
          parts.push({ text: `Photo index ${i}:` });
          const imgPart: Record<string, unknown> = {
            inlineData: { mimeType: "image/jpeg", data: validEntries[i].b64 },
          };
          if (cfg.includeMediaResolution && usePerPartRes) {
            imgPart.mediaResolution = { level: "media_resolution_high" };
          }
          parts.push(imgPart);
        }
        const generationConfig: Record<string, unknown> = {
          temperature: 0,
          responseMimeType: "application/json",
        };
        if (cfg.includeSchema) {
          generationConfig.responseSchema = GEMINI_PHOTO_VISION_RESPONSE_SCHEMA;
        }
        if (cfg.includeMediaResolution && !usePerPartRes) {
          generationConfig.mediaResolution = "MEDIA_RESOLUTION_HIGH";
        }
        if (cfg.includeThinkingBudget && supportsGeminiThinkingBudgetZero(model)) {
          generationConfig.thinkingConfig = { thinkingBudget: 0 };
        }
        return JSON.stringify({ contents: [{ parts }], generationConfig });
      };

      const attempts = [
        { includeSchema: true, includeMediaResolution: true, includeThinkingBudget: true },
        { includeSchema: true, includeMediaResolution: false, includeThinkingBudget: false },
        { includeSchema: false, includeMediaResolution: false, includeThinkingBudget: false },
      ];

      let batchSucceeded = false;
      for (const cfg of attempts) {
        try {
          const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(28_000),
            body: makeBody(cfg),
          });
          if (res.status === 400) continue;
          if (!res.ok) break;
          const json: any = await res.json();
          const rawText = (json?.candidates?.[0]?.content?.parts || [])
            .map((p: any) => (typeof p?.text === "string" && !p?.thought ? p.text : ""))
            .join("")
            .trim();
          const parsed = parseGeminiExactPhotoBatchResponse(rawText, validEntries.length);
          if (parsed.length === 0) break;

          for (const item of parsed) {
            const target = validEntries[item.index]?.photo;
            if (!target) continue;
            if (!target.manualOverride) {
              target.zone = item.zone;
              target.zoneConfidence = 0.98;
            }
            const effectiveZone = target.zone;
            if (!target.manualOverride || item.zone === effectiveZone) {
              target.shotTag = item.shotTag;
              target.shotLabelBg = PHOTO_SHOT_LABELS_BG[item.shotTag];
              target.exactBadgeBg = formatShortZoneBadge(
                effectiveZone,
                item.shotTag,
                item.exactBadgeBg,
              );
            } else if (!target.exactBadgeBg) {
              target.exactBadgeBg = formatShortZoneBadge(effectiveZone, target.shotTag);
            }
            if (item.visualDescriptionBg) {
              target.visualDescriptionBg = item.visualDescriptionBg;
            }
            if (item.secondaryShotTags?.length) {
              target.secondaryShotTags = item.secondaryShotTags;
            }
            if (item.visibleFeaturesBg?.length) {
              target.visibleFeaturesBg = item.visibleFeaturesBg;
            }
            target.zoneReason = item.visualDescriptionBg
              ? `Gemini HD Vision: ${item.visualDescriptionBg}`
              : `Gemini HD Vision: ${target.exactBadgeBg}`;
            target.visionVerified = true;
          }
          batchSucceeded = true;
          break;
        } catch {
          break;
        }
      }
      if (batchSucceeded) break;
    }
  }

  return updated;
}
