import { spawn } from "child_process";
import fs from "fs/promises";
import path from "path";
import sharp from "sharp";
import { createCanvas, loadImage, GlobalFonts, type SKRSContext2D, type Image } from "@napi-rs/canvas";
import type {
  BrandingConfig,
  CarListing,
  ClassifiedPhoto,
  PhotoZone,
  RenderedVideoJob,
  RenderRequest,
  ScriptSegment,
  VideoAspectRatio,
  VideoFramingMode,
  WordTiming,
} from "../shared/types.js";
import {
  groupWordsIntoSubtitlePhrases,
  selectActiveSubtitlePhraseAndWord,
  type SubtitlePhraseGroup,
} from "../shared/acoustic-subtitle-aligner.js";
import {
  classifyCarPhotosExactWithGeminiVision,
  fetchAndCachePhoto,
} from "./photo-classifier.js";
import {
  formatBulgarianVideoAddress,
  formatShortZoneBadge,
  PHOTO_SHOT_LABELS_BG,
} from "../shared/photo-shot-tags.js";
import { calculateCarLeasingQuote } from "../shared/leasing-calculator.js";
import {
  mixHalalNaturalAudioIntoNarration,
  resolveHalalAudioConfig,
} from "../shared/halal-natural-audio.js";
import { assignSynchronizedPhotosToSegments, buildClauseSyncedShotTimeline, buildSocialCaptionForCar } from "./script-generator.js";
import {
  computeFileSha256,
  ensureDataDirs,
  PHOTO_CACHE_DIR,
  readSettings,
  RENDERS_DIR,
  saveJob,
} from "./storage.js";
import {
  assertSafeIdToken,
  hardenMediaArgs,
  isPathInsideDir,
  resolvePathInsideDir,
  sanitizeIdToken,
} from "./security.js";
import { detectServerFfmpegGpuSupport } from "./clip-director-server-renderer.js";
import { synthesizeSegmentedNarration, writeWavAndMp3Master } from "./tts-engine.js";

// Register system Cyrillic-capable fonts under distinct Bold vs Regular family names so @napi-rs/canvas renders true bold glyphs
try {
  GlobalFonts.registerFromPath("/usr/share/fonts/truetype/roboto/unhinted/RobotoTTF/Roboto-Bold.ttf", "StudioSansBold");
  GlobalFonts.registerFromPath("/usr/share/fonts/truetype/roboto/unhinted/RobotoTTF/Roboto-Regular.ttf", "StudioSansRegular");
} catch {}
try {
  GlobalFonts.registerFromPath("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "StudioFallbackBold");
  GlobalFonts.registerFromPath("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "StudioFallbackRegular");
} catch {}

const FONT_STACK = '"StudioSansBold", "Roboto", "StudioFallbackBold", "DejaVu Sans", sans-serif';

interface PreparedSlide {
  photo: ClassifiedPhoto;
  sharpImg: Image;
  blurredBgImg: Image;
}

interface TimelineShot {
  slide: PreparedSlide;
  zone: PhotoZone;
  startSec: number;
  endSec: number;
  motionPreset: number;
  segmentLabel: string;
  customBadgeBg?: string;
}

function drawRoundedRect(
  ctx: SKRSContext2D,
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

/**
 * Draws the signature IS AUTO emblem (IS + dotted crimson arc + AUTO) matching IS AUTO Varna's physical plates & sign.
 */
function drawIsAutoBrandEmblem(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  scale = 1,
  accent = "#e62e3d",
): number {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  // Badge glass container
  drawRoundedRect(ctx, 0, 0, 248, 56, 14);
  ctx.fillStyle = "rgba(12, 14, 19, 0.88)";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.stroke();

  // "IS" in signal crimson
  ctx.font = `800 28px ${FONT_STACK}`;
  ctx.fillStyle = accent;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText("IS", 18, 29);

  // Signature dotted semicircle tachometer ring around "A"
  const cx = 74;
  const cy = 28;
  const rad = 18;
  for (let i = 0; i < 9; i++) {
    const angle = Math.PI * 0.62 + (i / 8) * Math.PI * 0.76;
    const dx = cx + Math.cos(angle) * rad;
    const dy = cy + Math.sin(angle) * rad;
    ctx.beginPath();
    ctx.arc(dx, dy, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();
  }

  // "AUTO" in pure white
  ctx.fillStyle = "#ffffff";
  ctx.fillText("AUTO", 66, 29);

  // Small "ВАРНА" tag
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

/**
 * Draws the ENTIRE photo uncropped (`Math.min` contain) inside a dynamically aspect-matched rounded card
 * with subtle uncropped breathing motion so 100% of bumpers, headlights, wheels, and interior details stay visible.
 */
function drawUncroppedCinemaPhotoCard(
  ctx: SKRSContext2D,
  img: Image,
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

  const iw = img.width || 1280;
  const ih = img.height || 960;
  const fitScale = Math.min(areaW / iw, areaH / ih);
  const drawW = iw * fitScale * breathe;
  const drawH = ih * fitScale * breathe;
  const dx = areaX + (areaW - drawW) * 0.5;
  const dy = areaY + (areaH - drawH) * 0.5;

  ctx.save();
  ctx.globalAlpha = alpha;
  // Crisp fast soft shadow halo (10x faster than per-frame CPU shadowBlur)
  drawRoundedRect(ctx, dx - 6, dy + 8, drawW + 12, drawH + 12, 28);
  ctx.fillStyle = "rgba(0, 0, 0, 0.36)";
  ctx.fill();
  drawRoundedRect(ctx, dx, dy, drawW, drawH, 24);
  ctx.fillStyle = "#090b10";
  ctx.fill();

  ctx.save();
  drawRoundedRect(ctx, dx, dy, drawW, drawH, 24);
  ctx.clip();
  ctx.drawImage(img, dx, dy, drawW, drawH);
  ctx.restore();

  drawRoundedRect(ctx, dx, dy, drawW, drawH, 24);
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
  ctx.stroke();
  ctx.restore();
}

function fitFontSize(
  ctx: SKRSContext2D,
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
  ctx: SKRSContext2D;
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

function wrapTextLines(
  ctx: SKRSContext2D,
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
  if (cur && lines.length < maxLines) {
    lines.push(cur);
  }
  return lines;
}

export function renderVideoFrame(params: {
  ctx: SKRSContext2D;
  W: number;
  H: number;
  t: number;
  shots: TimelineShot[];
  phrases: SubtitlePhraseGroup[];
  car: CarListing;
  branding: BrandingConfig;
  aspectRatio: VideoAspectRatio;
  framingMode: VideoFramingMode;
}): void {
  const { ctx, W, H, t, shots, phrases, car, branding, aspectRatio } = params;
  const isVertical = aspectRatio === "9:16";
  const accent = branding.accentColor || "#e62e3d";
  const quote = calculateCarLeasingQuote(car);
  const bgAddress = formatBulgarianVideoAddress(branding.cityAndAddress);

  // Find active shot at time `t`
  let shotIdx = shots.findIndex((s) => t >= s.startSec && t < s.endSec);
  if (shotIdx === -1) shotIdx = t < (shots[0]?.startSec || 0) ? 0 : shots.length - 1;
  const shot = shots[Math.max(0, shotIdx)];
  if (!shot) return;

  const shotDur = Math.max(0.2, shot.endSec - shot.startSec);
  const localT = t - shot.startSec;
  const shotProgress = Math.max(0, Math.min(1, localT / shotDur));

  // Smooth crossfade from previous shot (crisp transition across Exterior <-> Interior switch)
  const prevShot = shotIdx > 0 ? shots[shotIdx - 1] : null;
  const fadeWindow = prevShot && prevShot.zone !== shot.zone ? 0.22 : 0.34;
  const isFadingIn = prevShot !== null && localT < fadeWindow;
  const fadeAlpha = isFadingIn ? Math.max(0, Math.min(1, localT / fadeWindow)) : 1;

  ctx.fillStyle = "#090b10";
  ctx.fillRect(0, 0, W, H);

  // 1. Atmospheric color-matched blurred full-screen backdrop
  if (isFadingIn && prevShot) {
    ctx.drawImage(prevShot.slide.blurredBgImg, 0, 0, W, H);
    ctx.save();
    ctx.globalAlpha = fadeAlpha;
    ctx.drawImage(shot.slide.blurredBgImg, 0, 0, W, H);
    ctx.restore();
  } else {
    ctx.drawImage(shot.slide.blurredBgImg, 0, 0, W, H);
  }

  // Dark cinema vignette wash for sharp HUD & subtitles
  const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
  bgGrad.addColorStop(0, "rgba(7, 9, 14, 0.88)");
  bgGrad.addColorStop(0.2, "rgba(7, 9, 14, 0.48)");
  bgGrad.addColorStop(0.68, "rgba(7, 9, 14, 0.58)");
  bgGrad.addColorStop(1, "rgba(7, 9, 14, 0.94)");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  const zoneTagText = formatShortZoneBadge(
    shot.zone,
    shot.slide.photo.shotTag,
    shot.customBadgeBg || shot.slide.photo.exactBadgeBg,
  );
  const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();

  if (isVertical) {
    // 100% Symmetrically Centered Vertical Column (W = 1080 -> colLeft = 84, colRight = 996, colW = 912, centerX = 540)
    const colLeft = 84;
    const colRight = W - colLeft; // 996
    const colW = colRight - colLeft; // 912
    const colCenterX = W / 2; // 540

    const emblemWidth = drawIsAutoBrandEmblem(ctx, colLeft, 246, 1.1, accent);

    if (branding.showZoneIndicator) {
      const maxBadgeW = Math.min(614, colW - emblemWidth - 14);
      fitFontSize(ctx, zoneTagText, maxBadgeW - 34, 21, 15, 800);
      const measuredW = ctx.measureText(zoneTagText).width;
      const zw = Math.min(maxBadgeW, Math.max(220, measuredW + 36));
      const zx = colRight - zw;
      drawRoundedRect(ctx, zx, 248, zw, 52, 14);
      ctx.fillStyle =
        shot.zone === "interior" ? "rgba(22, 27, 40, 0.94)" : "rgba(230, 46, 61, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zoneTagText, zx + zw / 2, 274, zw - 22);
    }

    // Large mobile-readable Car Title (centered cleanly over the main frame)
    let titleFontPx = shortTitle.length > 34 ? 42 : 48;
    ctx.font = `900 ${titleFontPx}px ${FONT_STACK}`;
    let titleLines = wrapTextLines(ctx, shortTitle, colW, 2);
    while (titleFontPx > 38 && titleLines.some((ln) => ctx.measureText(ln).width > colW)) {
      titleFontPx -= 2;
      ctx.font = `900 ${titleFontPx}px ${FONT_STACK}`;
      titleLines = wrapTextLines(ctx, shortTitle, colW, 2);
    }
    const titleStepY = titleFontPx + 6;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    titleLines.forEach((line, idx) => {
      const ty = 314 + idx * titleStepY;
      ctx.lineJoin = "round";
      ctx.lineWidth = 6;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
      ctx.strokeText(line, colCenterX, ty);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(line, colCenterX, ty);
    });

    const afterTitleY = 314 + Math.max(1, titleLines.length) * titleStepY + 8;
    let stageTopY = afterTitleY + 10;

    if (branding.showSpecsBar) {
      const specItems = [
        car.specs.year ? `${car.specs.year} г.` : "",
        car.specs.powerHp ? `${car.specs.powerHp} к.с.` : "",
        car.specs.fuel || "",
        car.specs.transmission === "Автоматична" ? "Автоматик" : car.specs.transmission,
      ].filter(Boolean);
      const specLine = specItems.join("  •  ");
      if (specLine) {
        drawRoundedRect(ctx, colLeft, afterTitleY, colW, 48, 13);
        ctx.fillStyle = "rgba(13, 16, 24, 0.92)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.20)";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        fitFontSize(ctx, specLine, colW - 32, 26, 18, 800);
        ctx.fillStyle = "#f3f4f6";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(specLine, colCenterX, afterTitleY + 24, colW - 28);
        stageTopY = afterTitleY + 58;
      }
    }

    // 100% Uncropped Whole-Photo Cinema Stage centered symmetrically at x = 540 (x = 84..996)
    const areaX = colLeft;
    const areaY = stageTopY;
    const areaW = colW;
    const areaH = Math.max(410, 996 - stageTopY);

    if (isFadingIn && prevShot) {
      drawUncroppedCinemaPhotoCard(
        ctx,
        prevShot.slide.sharpImg,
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
        shot.slide.sharpImg,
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
        shot.slide.sharpImg,
        areaX,
        areaY,
        areaW,
        areaH,
        shotProgress,
        shot.motionPreset,
        1,
      );
    }

    // Row 1: Bold Crimson Price Pill (+ VAT status / ОСВОБОДЕН ОТ ДДС) + Phone & Full Bulgarian Address Pill (y = 1006..1084)
    const row1Y = 1006;
    const row1H = 78;
    let curX = colLeft;
    const contactText = `${branding.phone} • ${bgAddress}`;

    if (branding.showPriceBadge && quote.priceBadgeText) {
      const isExclVat = quote.vatMode === "excl_vat" && quote.hasPrice;
      const topLabel = isExclVat ? quote.netPriceSubText : quote.hasPrice ? "КРАЙНА ЦЕНА" : "";
      const mainLabel = isExclVat ? `КРАЙНА: ${quote.finalPriceValueText}` : quote.priceBadgeText;
      const isLongPriceBadge = mainLabel.length > 18;
      const maxPricePillW = isExclVat ? 500 : isLongPriceBadge ? 476 : 426;
      const pricePx = fitFontSize(
        ctx,
        mainLabel,
        maxPricePillW - 28,
        isLongPriceBadge ? 31 : 36,
        22,
        900,
      );
      ctx.font = `900 ${pricePx}px ${FONT_STACK}`;
      const mainW = ctx.measureText(mainLabel).width;
      const subTargetPx = topLabel ? fitFontSize(ctx, topLabel, maxPricePillW - 28, 19, 14, 800) : 16;
      ctx.font = `800 ${subTargetPx}px ${FONT_STACK}`;
      const topW = topLabel ? ctx.measureText(topLabel).width : 0;
      const pw = Math.min(maxPricePillW, Math.max(250, Math.max(mainW, topW) + 36));
      drawRoundedRect(ctx, curX, row1Y, pw, row1H, 16);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (topLabel) {
        const subPx = fitFontSize(ctx, topLabel, pw - 22, 19, 14, 800);
        ctx.font = `800 ${subPx}px ${FONT_STACK}`;
        ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
        ctx.fillText(topLabel, curX + pw / 2, row1Y + 21);
        ctx.font = `900 ${pricePx}px ${FONT_STACK}`;
        ctx.fillStyle = "#ffffff";
        ctx.fillText(mainLabel, curX + pw / 2, row1Y + 54);
      } else {
        ctx.font = `900 ${pricePx}px ${FONT_STACK}`;
        ctx.fillStyle = "#ffffff";
        ctx.fillText(mainLabel, curX + pw / 2, row1Y + row1H / 2);
      }
      curX += pw + 10;
    }

    const contactW = colRight - curX;
    if (contactW > 200) {
      drawRoundedRect(ctx, curX, row1Y, contactW, row1H, 16);
      ctx.fillStyle = "rgba(11, 14, 22, 0.92)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
      ctx.lineWidth = 1.6;
      ctx.stroke();
      fitFontSize(ctx, contactText, contactW - 22, 23, 15, 800);
      ctx.fillStyle = "#fde68a";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(contactText, curX + contactW / 2, row1Y + row1H / 2);
    }

    // Row 2: Large Two-Row Leasing Calculator Box (y = 1094..1246) — NEVER displays "с ДДС" next to installments.
    // Both label+value pairs use the full TikTok-safe horizontal corridor (x = 108..856, centerX = 482, width = 748)
    // so numbers are huge & readable while staying strictly clear of TikTok right icons (x >= 900).
    if (branding.showLeasingBar !== false && quote.hasPrice) {
      const barY = 1094;
      const barH = 152;
      const leasingSafeLeftX = colLeft + 24; // 108
      const leasingSafeRightX = Math.min(colRight - 140, 856); // 856
      const leasingSafeCenterX = Math.round((leasingSafeLeftX + leasingSafeRightX) / 2); // 482
      const leasingSafeMaxW = Math.max(520, leasingSafeRightX - leasingSafeLeftX); // 748

      drawRoundedRect(ctx, colLeft, barY, colW, barH, 17);
      ctx.fillStyle = "rgba(10, 13, 21, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Sub-Row A: 20% Down Payment (strictly clear of TikTok Like/Heart icon on the right)
      drawCenteredLeasingRow({
        ctx,
        centerX: leasingSafeCenterX,
        y: barY + 38,
        maxWidth: leasingSafeMaxW,
        label: "20% ПЪРВОНАЧАЛНА:",
        value: quote.downPaymentValueText,
        labelColor: "#e5e7eb",
        valueColor: "#ffffff",
        labelMaxPx: 25,
        valueMaxPx: 40,
      });

      // Sub-Row B: Highlighted Monthly Installment (strictly clear of TikTok Like/Comment icons on the right)
      drawRoundedRect(ctx, colLeft + 10, barY + 75, colW - 20, 66, 13);
      ctx.fillStyle = "rgba(16, 185, 129, 0.19)";
      ctx.fill();
      ctx.strokeStyle = "rgba(74, 222, 128, 0.56)";
      ctx.lineWidth = 1.8;
      ctx.stroke();

      drawCenteredLeasingRow({
        ctx,
        centerX: leasingSafeCenterX,
        y: barY + 108,
        maxWidth: leasingSafeMaxW,
        label: `МЕСЕЧНА ВНОСКА (${quote.termMonths} М.):`,
        value: quote.monthlyValueText,
        labelColor: "#bbf7d0",
        valueColor: "#4ade80",
        labelMaxPx: 25,
        valueMaxPx: 42,
      });
    }

    // Row 3: Centered Synchronized Karaoke Subtitles (y = 1258..1402, centerX = 540, clear of right-side Comment icon)
    if (branding.showSubtitles) {
      const sel = selectActiveSubtitlePhraseAndWord(phrases, t);
      if (sel) {
        drawSubtitlePhraseBox(
          ctx,
          sel.phrase,
          sel.activeWordIndex,
          colCenterX,
          1258,
          colW - 220,
          44,
          accent,
        );
      }
    }
  } else {
    // 16:9 Horizontal Widescreen (1920 x 1080) with Large Readable HUD & Uncropped Car Photo
    drawIsAutoBrandEmblem(ctx, 48, 28, 1.12, accent);

    fitFontSize(ctx, shortTitle, W - 960, 46, 30, 900);
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(shortTitle, 344, 60, W - 940);

    if (branding.showPriceBadge && quote.priceBadgeText) {
      const maxPw = 580;
      fitFontSize(ctx, quote.priceBadgeText, maxPw - 42, 38, 26, 900);
      const pw = Math.min(maxPw, Math.max(300, ctx.measureText(quote.priceBadgeText).width + 52));
      drawRoundedRect(ctx, W - 48 - pw, 26, pw, 68, 16);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(quote.priceBadgeText, W - 48 - pw / 2, 60, pw - 22);
    }

    if (branding.showZoneIndicator) {
      const maxZw = 540;
      fitFontSize(ctx, zoneTagText, maxZw - 36, 20, 15, 800);
      const zw = Math.min(maxZw, Math.max(240, ctx.measureText(zoneTagText).width + 40));
      drawRoundedRect(ctx, 48, 102, zw, 44, 12);
      ctx.fillStyle =
        shot.zone === "interior" ? "rgba(20, 24, 34, 0.92)" : "rgba(230, 46, 61, 0.92)";
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zoneTagText, 48 + zw / 2, 124, zw - 20);
    }

    const areaX = 180;
    const areaY = 104;
    const areaW = W - 360;
    const areaH = 706;
    if (isFadingIn && prevShot) {
      drawUncroppedCinemaPhotoCard(ctx, prevShot.slide.sharpImg, areaX, areaY, areaW, areaH, 1, prevShot.motionPreset, 1 - fadeAlpha * 0.65);
      drawUncroppedCinemaPhotoCard(ctx, shot.slide.sharpImg, areaX, areaY, areaW, areaH, shotProgress, shot.motionPreset, fadeAlpha);
    } else {
      drawUncroppedCinemaPhotoCard(ctx, shot.slide.sharpImg, areaX, areaY, areaW, areaH, shotProgress, shot.motionPreset, 1);
    }

    if (branding.showLeasingBar !== false && quote.hasPrice) {
      const leaseLine = `20% ПЪРВОНАЧАЛНА: ${quote.downPaymentValueText}   •   МЕСЕЧНА ВНОСКА (${quote.termMonths} МЕС.): ${quote.monthlyValueText}`;
      fitFontSize(ctx, leaseLine, W - 150, 32, 22, 900);
      const lw = Math.min(W - 92, ctx.measureText(leaseLine).width + 60);
      drawRoundedRect(ctx, (W - lw) / 2, 820, lw, 60, 16);
      ctx.fillStyle = "rgba(11, 14, 22, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(74, 222, 128, 0.52)";
      ctx.lineWidth = 2.0;
      ctx.stroke();
      ctx.fillStyle = "#4ade80";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(leaseLine, W / 2, 850, lw - 26);
    }

    if (branding.showSubtitles) {
      const sel = selectActiveSubtitlePhraseAndWord(phrases, t);
      if (sel) {
        drawSubtitlePhraseBox(
          ctx,
          sel.phrase,
          sel.activeWordIndex,
          W / 2,
          890,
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

function drawSubtitlePhraseBox(
  ctx: SKRSContext2D,
  phrase: SubtitlePhraseGroup,
  activeWordIndex: number,
  centerX: number,
  topY: number,
  maxWidth: number,
  fontSize: number,
  accent: string,
): void {
  ctx.save();
  ctx.font = `800 ${fontSize}px ${FONT_STACK}`;
  ctx.textBaseline = "middle";

  // Arrange phrase words into 1 or 2 centered lines
  const indexedWords = phrase.words.map((w, idx) => ({ w, idx }));
  const lines: Array<Array<{ w: WordTiming; idx: number }>> = [];
  let currentLine: Array<{ w: WordTiming; idx: number }> = [];
  let currentWidth = 0;
  const spaceW = ctx.measureText(" ").width * 1.15;

  for (const item of indexedWords) {
    const ww = ctx.measureText(item.w.word).width;
    if (currentLine.length > 0 && currentWidth + spaceW + ww > maxWidth) {
      lines.push(currentLine);
      currentLine = [item];
      currentWidth = ww;
    } else {
      currentLine.push(item);
      currentWidth += (currentLine.length > 1 ? spaceW : 0) + ww;
    }
  }
  if (currentLine.length > 0) lines.push(currentLine);

  const lineHeight = fontSize * 1.32;
  const boxH = lines.length * lineHeight + 24;
  let widestLine = 0;
  for (const ln of lines) {
    const lw = ln.reduce(
      (s, it, idx) => s + ctx.measureText(it.w.word).width + (idx > 0 ? spaceW : 0),
      0,
    );
    if (lw > widestLine) widestLine = lw;
  }
  const boxW = Math.min(maxWidth + 46, widestLine + 50);

  // Dark glass subtitle backdrop pill
  drawRoundedRect(ctx, centerX - boxW / 2, topY, boxW, boxH, 20);
  ctx.fillStyle = "rgba(7, 9, 14, 0.92)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Render each word with crisp stroke outline + active karaoke pill highlight
  lines.forEach((ln, lineIdx) => {
    const lw = ln.reduce(
      (s, it, idx) => s + ctx.measureText(it.w.word).width + (idx > 0 ? spaceW : 0),
      0,
    );
    let xCursor = centerX - lw / 2;
    const yMid = topY + 12 + lineIdx * lineHeight + lineHeight / 2;

    for (const item of ln) {
      const ww = ctx.measureText(item.w.word).width;
      const isActive = item.idx === activeWordIndex;

      if (isActive) {
        drawRoundedRect(ctx, xCursor - 9, yMid - fontSize * 0.60, ww + 18, fontSize * 1.20, 11);
        ctx.fillStyle = accent;
        ctx.fill();
      }

      ctx.textAlign = "left";
      ctx.lineJoin = "round";
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.78)";
      ctx.strokeText(item.w.word, xCursor, yMid);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(item.w.word, xCursor, yMid);
      xCursor += ww + spaceW;
    }
  });

  ctx.restore();
}

/**
 * Generates a dedicated high-conversion 1080p Cover Image (`cover.jpg`) with TikTok-safe framing & bold Leasing HUD.
 */
async function renderCoverImageJpg(params: {
  heroSlide: PreparedSlide;
  car: CarListing;
  branding: BrandingConfig;
  aspectRatio: VideoAspectRatio;
  outputCoverPath: string;
}): Promise<void> {
  const { heroSlide, car, branding, aspectRatio, outputCoverPath } = params;
  const W = aspectRatio === "9:16" ? 1080 : 1920;
  const H = aspectRatio === "9:16" ? 1920 : 1080;
  const isVertical = aspectRatio === "9:16";
  const accent = branding.accentColor || "#e62e3d";
  const quote = calculateCarLeasingQuote(car);
  const bgAddress = formatBulgarianVideoAddress(branding.cityAndAddress);

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");

  ctx.drawImage(heroSlide.blurredBgImg, 0, 0, W, H);
  ctx.fillStyle = "rgba(8, 10, 15, 0.64)";
  ctx.fillRect(0, 0, W, H);

  if (isVertical) {
    // 100% Symmetrically Centered Vertical Column (x = 84..996, colW = 912, centerX = 540)
    const colLeft = 84;
    const colW = W - colLeft * 2; // 912
    const colCenterX = W / 2; // 540

    drawIsAutoBrandEmblem(ctx, colLeft, 246, 1.14, accent);

    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    let coverTitlePx = shortTitle.length > 34 ? 44 : 50;
    ctx.font = `900 ${coverTitlePx}px ${FONT_STACK}`;
    const lines = wrapTextLines(ctx, shortTitle, colW, 2);
    const coverStepY = coverTitlePx + 6;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    lines.forEach((ln, i) => {
      const ty = 310 + i * coverStepY;
      ctx.lineJoin = "round";
      ctx.lineWidth = 6;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
      ctx.strokeText(ln, colCenterX, ty);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(ln, colCenterX, ty);
    });

    const stageTop = 310 + Math.max(1, lines.length) * coverStepY + 12;
    drawUncroppedCinemaPhotoCard(ctx, heroSlide.sharpImg, colLeft, stageTop, colW, 1002 - stageTop, 0.5, 0, 1, true);

    if (quote.priceBadgeText) {
      const priceLabel = `${quote.priceBadgeText}  •  ЛИЗИНГ`;
      fitFontSize(ctx, priceLabel, colW - 36, 42, 26, 900);
      drawRoundedRect(ctx, colLeft, 1016, colW, 78, 18);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(priceLabel, colCenterX, 1055, colW - 28);
    }

    if (branding.showLeasingBar !== false && quote.hasPrice) {
      const barY = 1106;
      const coverLeasingSafeLeftX = colLeft + 24;
      const coverLeasingSafeRightX = Math.min(colLeft + colW - 140, 856);
      const coverLeasingCenterX = Math.round((coverLeasingSafeLeftX + coverLeasingSafeRightX) / 2);
      const coverLeasingMaxW = Math.max(520, coverLeasingSafeRightX - coverLeasingSafeLeftX);
      drawRoundedRect(ctx, colLeft, barY, colW, 138, 17);
      ctx.fillStyle = "rgba(10, 13, 21, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(74, 222, 128, 0.56)";
      ctx.lineWidth = 2;
      ctx.stroke();

      const coverDownText = `${quote.downPaymentShortLabel}: ${quote.downPaymentValueText}`;
      fitFontSize(ctx, coverDownText, coverLeasingMaxW, 31, 21, 800);
      ctx.fillStyle = "#fde047";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(coverDownText, coverLeasingCenterX, barY + 40, coverLeasingMaxW);

      const coverMonthlyText = `МЕСЕЧНА ВНОСКА: ${quote.monthlyValueText}`;
      fitFontSize(ctx, coverMonthlyText, coverLeasingMaxW, 40, 26, 900);
      ctx.fillStyle = "#4ade80";
      ctx.fillText(coverMonthlyText, coverLeasingCenterX, barY + 96, coverLeasingMaxW);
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
      fitFontSize(ctx, specsSummary, colW - 24, 26, 18, 800);
      ctx.fillStyle = "#f3f4f6";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(specsSummary, colCenterX, 1278, colW);
    }

    const footerContact = `${branding.phone} • ${bgAddress}`;
    fitFontSize(ctx, footerContact, colW - 24, 25, 18, 700);
    ctx.fillStyle = "#fde68a";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(footerContact, colCenterX, 1326, colW);
  } else {
    drawIsAutoBrandEmblem(ctx, 56, 38, 1.18, accent);
    drawUncroppedCinemaPhotoCard(ctx, heroSlide.sharpImg, 180, 118, W - 360, 720, 0.5, 0, 1, true);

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

  const jpgBuf = canvas.toBuffer("image/jpeg", 92);
  await fs.writeFile(outputCoverPath, jpgBuf);
}

/**
 * Full End-to-End 1080p HD Commercial Renderer:
 * 1. Locks Exterior <-> Interior photos strictly to their matching script segments.
 * 2. Synthesizes Bulgarian Google TTS (Free built-in / Cloud / Gemini Studio) per segment for exact ms sync.
 * 3. Renders smooth 30fps Ken Burns frames + IS AUTO Varna branding + karaoke subtitles directly into H.264 High@L4.1 MP4.
 * 4. Generates 1080p Viral Cover Thumbnail JPEG (`cover.jpg`).
 */
export async function renderCarCommercialVideo(
  car: CarListing,
  req: RenderRequest,
  onProgress?: (job: RenderedVideoJob) => void,
  customJobId?: string,
): Promise<RenderedVideoJob> {
  await ensureDataDirs();
  const settings = await readSettings();

  const jobId = customJobId
    ? assertSafeIdToken(customJobId, "jobId")
    : `job_${sanitizeIdToken(car.id, "car", 48)}_${Date.now()}`;
  const W = req.aspectRatio === "9:16" ? 1080 : 1920;
  const H = req.aspectRatio === "9:16" ? 1920 : 1080;
  const FPS = req.targetFps === 30 ? 30 : 60;

  const masterAudioPath = resolvePathInsideDir(RENDERS_DIR, `${jobId}.mp3`);
  const outputMp4Path = resolvePathInsideDir(RENDERS_DIR, `${jobId}.mp4`);
  const outputCoverPath = resolvePathInsideDir(RENDERS_DIR, `${jobId}_cover.jpg`);

  const synchronizedSegments = assignSynchronizedPhotosToSegments(car, req.segments);
  const caption = buildSocialCaptionForCar(car);

  const job: RenderedVideoJob = {
    id: jobId,
    carId: car.id,
    carTitle: car.title,
    carPriceText: car.priceText,
    carSignature: car.carSignature,
    sourceUrl: car.sourceUrl,
    aspectRatio: req.aspectRatio,
    framingMode: req.framingMode,
    fps: FPS,
    ttsEngineUsed: req.ttsEngine,
    status: "synthesizing_tts",
    progress: 8,
    stageMessage: "Генериране на българско озвучаване (Google TTS) и синхронизация по сегменти...",
    segments: synchronizedSegments,
    wordTimings: [],
    durationSec: 0,
    caption,
    createdAt: Date.now(),
    isAutopilot: Boolean(req.isAutopilot),
    scheduleSlotKey: req.scheduleSlotKey,
  };
  await saveJob(job);
  onProgress?.(job);

  let tempNarrationWavPath: string | null = null;
  try {
    // Step 1: Synthesize Bulgarian TTS per segment with exact Exterior <-> Interior timestamps
    const narration = await synthesizeSegmentedNarration({
      segments: synchronizedSegments,
      engine: req.ttsEngine,
      googleCloudApiKey: settings.googleCloudTtsApiKey,
      googleCloudVoiceName: req.voiceName || settings.googleCloudVoiceName,
      geminiApiKey: settings.geminiApiKey,
      geminiVoiceName: req.voiceName || settings.geminiVoiceName,
      elevenLabsApiKey: settings.elevenLabsApiKey,
      elevenLabsVoiceId:
        req.ttsEngine === "elevenlabs"
          ? req.voiceName || settings.elevenLabsVoiceId
          : settings.elevenLabsVoiceId,
      outputMasterMp3Path: masterAudioPath,
    });
    if (narration.masterWavPath && narration.masterWavPath !== masterAudioPath) {
      tempNarrationWavPath = narration.masterWavPath;
    }

    const totalFrames = Math.max(1, Math.round(narration.totalDurationSec * FPS));
    const exactDurationSec = totalFrames / FPS;
    if (narration.timedSegments.length > 0) {
      const lastIdx = narration.timedSegments.length - 1;
      const lastSeg = narration.timedSegments[lastIdx];
      const clampedEnd = Number(exactDurationSec.toFixed(3));
      narration.timedSegments[lastIdx] = {
        ...lastSeg,
        endSec: clampedEnd,
        durationSec:
          lastSeg.startSec !== undefined
            ? Number(Math.max(0.1, clampedEnd - lastSeg.startSec).toFixed(3))
            : lastSeg.durationSec,
      };
    }

    job.segments = narration.timedSegments;
    job.wordTimings = narration.wordTimings;
    job.durationSec = Number(exactDurationSec.toFixed(2));
    job.ttsEngineUsed = narration.engineUsedLabel;
    job.status = "rendering_video";
    job.progress = 26;
    job.stageMessage = "Подготовка на външни и вътрешни HD снимки за видео рендера...";
    await saveJob(job);
    onProgress?.(job);

    // Step 2: Load & pre-blur all referenced photos once in memory
    let workingPhotos: ClassifiedPhoto[] = car.photos.map((p) => ({ ...p }));
    const rawBufCache = new Map<string, Buffer>();
    const slideCache = new Map<string, PreparedSlide>();

    let ghPagesBundlePhotosPromise: Promise<Record<string, string>> | null = null;
    const loadGhPagesBundlePhotosFallback = (): Promise<Record<string, string>> => {
      if (!ghPagesBundlePhotosPromise) {
        ghPagesBundlePhotosPromise = (async () => {
          const repo =
            process.env.GITHUB_REPOSITORY ||
            settings.githubCloudRenderRepo ||
            "orhanislam/Video-generator-for-IS-AUTO";
          try {
            const res = await fetch(
              `https://raw.githubusercontent.com/${repo}/gh-pages/static-data/cars/${encodeURIComponent(car.id)}.json`,
              { signal: AbortSignal.timeout(12_000) },
            );
            if (!res.ok) return {};
            const raw: any = await res.json();
            return (raw && typeof raw === "object" && raw.photos ? raw.photos : raw) || {};
          } catch {
            return {};
          }
        })();
      }
      return ghPagesBundlePhotosPromise;
    };

    const decodeDataImageUri = (uri: string): Buffer | null => {
      const m = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/i.exec(uri.trim());
      return m ? Buffer.from(m[1], "base64") : null;
    };

    const resolvePhotoRawBuffer = async (photo: ClassifiedPhoto): Promise<Buffer> => {
      const cached = rawBufCache.get(photo.id);
      if (cached) return cached;

      let buf: Buffer;
      const inlineDataBuf = photo.url ? decodeDataImageUri(photo.url) : null;
      if (inlineDataBuf) {
        buf = inlineDataBuf;
      } else {
        const fetchFromOriginOrBundle = async (): Promise<Buffer> => {
          try {
            return (await fetchAndCachePhoto(photo.url)).buffer;
          } catch (fetchErr) {
            const bundledMap = await loadGhPagesBundlePhotosFallback();
            const bundledUri = bundledMap[photo.id];
            const bundledBuf = typeof bundledUri === "string" ? decodeDataImageUri(bundledUri) : null;
            if (bundledBuf && bundledBuf.length > 500) {
              return bundledBuf;
            }
            throw fetchErr;
          }
        };

        if (photo.localCachePath && isPathInsideDir(PHOTO_CACHE_DIR, photo.localCachePath)) {
          buf = await fs.readFile(photo.localCachePath).catch(fetchFromOriginOrBundle);
        } else {
          buf = await fetchFromOriginOrBundle();
        }
      }
      rawBufCache.set(photo.id, buf);
      return buf;
    };

    // Auto-verify unverified listing photos with Gemini HD Vision when API key is configured
    // so every spoken detail matches its exact photographed counterpart even without manual pre-analysis!
    const serverGeminiKey = String(settings.geminiApiKey || process.env.GEMINI_API_KEY || "").trim();
    const unverifiedActive = workingPhotos.filter((p) => !p.excluded && !p.visionVerified);
    if (
      unverifiedActive.length > 0 &&
      serverGeminiKey.length >= 12 &&
      !serverGeminiKey.includes("••••")
    ) {
      try {
        job.stageMessage = `AI разпознаване на детайлите по ${unverifiedActive.length} снимки за 1:1 синхрон...`;
        onProgress?.(job);
        const entries: Array<{ id: string; buffer: Buffer }> = [];
        await Promise.all(
          unverifiedActive.map(async (p) => {
            try {
              const buf = await resolvePhotoRawBuffer(p);
              if (buf.length > 500) entries.push({ id: p.id, buffer: buf });
            } catch {}
          }),
        );
        if (entries.length > 0) {
          const exactMap = await classifyCarPhotosExactWithGeminiVision(entries, serverGeminiKey);
          if (exactMap.size > 0) {
            workingPhotos = workingPhotos.map((p) => {
              const hit = exactMap.get(p.id);
              if (!hit) return p;
              const effectiveZone = p.manualOverride ? p.zone : hit.zone;
              const tagMatchesZone =
                (effectiveZone === "exterior" && hit.shotTag.startsWith("ext_")) ||
                (effectiveZone === "interior" && hit.shotTag.startsWith("int_"));
              const nextTag = tagMatchesZone
                ? hit.shotTag
                : p.shotTag || (effectiveZone === "interior" ? "int_detail" : "ext_front_34");
              return {
                ...p,
                zone: effectiveZone,
                zoneConfidence: p.manualOverride ? p.zoneConfidence : 0.98,
                shotTag: nextTag,
                shotLabelBg: PHOTO_SHOT_LABELS_BG[nextTag],
                exactBadgeBg: formatShortZoneBadge(effectiveZone, nextTag, hit.exactBadgeBg),
                ...(hit.visualDescriptionBg ? { visualDescriptionBg: hit.visualDescriptionBg } : {}),
                ...(hit.secondaryShotTags?.length ? { secondaryShotTags: hit.secondaryShotTags } : {}),
                ...(hit.visibleFeaturesBg?.length ? { visibleFeaturesBg: hit.visibleFeaturesBg } : {}),
                zoneReason: hit.visualDescriptionBg
                  ? `Gemini Vision: ${hit.visualDescriptionBg}`
                  : `Gemini Vision: ${hit.exactBadgeBg}`,
                visionVerified: true,
              };
            });
          }
        }
      } catch {
        // Graceful fallback to existing CLIP/metadata photo tags
      }
    }

    const activePhotos = workingPhotos.filter((p) => !p.excluded);
    const photoMap = new Map<string, ClassifiedPhoto>(activePhotos.map((p) => [p.id, p]));

    const preparePhoto = async (photo: ClassifiedPhoto): Promise<PreparedSlide> => {
      const existing = slideCache.get(photo.id);
      if (existing) return existing;

      const buf = await resolvePhotoRawBuffer(photo);

      const sharpPng = await sharp(buf)
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 92 })
        .toBuffer();

      const blurredJpg = await sharp(buf)
        .resize(req.aspectRatio === "9:16" ? 360 : 640, req.aspectRatio === "9:16" ? 640 : 360, {
          fit: "cover",
        })
        .blur(22)
        .modulate({ brightness: 0.72, saturation: 1.15 })
        .jpeg({ quality: 82 })
        .toBuffer();

      const [sharpImg, blurredBgImg] = await Promise.all([
        loadImage(sharpPng),
        loadImage(blurredJpg),
      ]);

      const prepared: PreparedSlide = { photo, sharpImg, blurredBgImg };
      slideCache.set(photo.id, prepared);
      return prepared;
    };

    // Build clause-level & feature-matched Exterior <-> Interior shot timeline locked to wordTimings
    const syncedSlots = buildClauseSyncedShotTimeline(
      { photos: workingPhotos },
      narration.timedSegments,
      narration.wordTimings,
    );
    const shots: TimelineShot[] = [];
    const failedPhotoIds = new Set<string>();
    let globalShotCounter = 0;

    const preparePhotoSafe = async (photo: ClassifiedPhoto): Promise<PreparedSlide | null> => {
      if (failedPhotoIds.has(photo.id)) return null;
      try {
        return await preparePhoto(photo);
      } catch (photoErr: any) {
        failedPhotoIds.add(photo.id);
        console.warn(
          `[video-renderer] Пропускам невалидна/недостъпна снимка ${photo.id}:`,
          photoErr?.message || photoErr,
        );
        return null;
      }
    };

    const resolveFallbackSlide = async (preferredZone: PhotoZone): Promise<PreparedSlide | null> => {
      const sameZone = activePhotos.filter(
        (cand) => cand.zone === preferredZone && !failedPhotoIds.has(cand.id),
      );
      const otherZone = activePhotos.filter(
        (cand) => cand.zone !== preferredZone && !failedPhotoIds.has(cand.id),
      );
      for (const cand of [...sameZone, ...otherZone]) {
        const prepared = await preparePhotoSafe(cand);
        if (prepared) return prepared;
      }
      return null;
    };

    for (const slot of syncedSlots) {
      const primary = photoMap.get(slot.photoId);
      let slide = primary ? await preparePhotoSafe(primary) : null;
      if (!slide) {
        slide = await resolveFallbackSlide(slot.zone);
      }
      if (!slide) continue;
      shots.push({
        slide,
        zone: slide.photo.zone || slot.zone,
        startSec: slot.startSec,
        endSec: slot.endSec,
        motionPreset: globalShotCounter++,
        segmentLabel: slot.segmentLabel,
        ...(slot.customBadgeBg ? { customBadgeBg: slot.customBadgeBg } : {}),
      });
    }

    if (shots.length === 0) {
      throw new Error("Няма налични снимки за рендиране на видеото.");
    }
    // Guarantee zero black-frame time gaps and strictly positive durations even if any slot failed to prepare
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
    const rawLastEnd = shots[shots.length - 1].endSec;
    if (
      exactDurationSec > 0.05 &&
      (rawLastEnd > exactDurationSec + 0.001 || shots[shots.length - 1].startSec >= exactDurationSec - 0.02)
    ) {
      const scale = exactDurationSec / Math.max(0.05, rawLastEnd);
      for (let i = 0; i < shots.length; i++) {
        shots[i].startSec = i === 0 ? 0 : shots[i - 1].endSec;
        shots[i].endSec = i === shots.length - 1 ? exactDurationSec : shots[i].endSec * scale;
      }
    } else {
      shots[shots.length - 1].endSec = exactDurationSec;
    }

    // Step 2b: Mix 100% Salafi Halal natural SFX + natural background ambience synced to exact shot transitions (zero music/instruments)
    const halalCfg = resolveHalalAudioConfig(req.branding);
    if (
      narration.masterPcm &&
      narration.masterPcm.length > 0 &&
      (halalCfg.sfxEnabled || halalCfg.ambienceMode !== "none")
    ) {
      const mixedMaster = mixHalalNaturalAudioIntoNarration({
        voicePcm: narration.masterPcm,
        sampleRate: narration.sampleRate || 44100,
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
      await writeWavAndMp3Master({
        pcm: mixedMaster,
        sampleRate: narration.sampleRate || 44100,
        outWavPath: narration.masterWavPath,
        outMp3Path: masterAudioPath,
      });
    }

    // Step 3: Render dedicated 1080p Cover Thumbnail JPEG (prefer first exterior shot)
    const heroExteriorShot = shots.find((s) => s.zone === "exterior") || shots[0];
    await renderCoverImageJpg({
      heroSlide: heroExteriorShot.slide,
      car,
      branding: req.branding,
      aspectRatio: req.aspectRatio,
      outputCoverPath,
    });

    // Step 4: Pipe 60fps/30fps RGBA frames into FFmpeg NVIDIA NVENC GPU or H.264 High@L5.1 MP4 encoder
    const gpuCap = await detectServerFfmpegGpuSupport();
    const useNvenc = gpuCap.gpuAccelerated;
    const phrases = groupWordsIntoSubtitlePhrases(
      narration.wordTimings,
      req.aspectRatio === "9:16" ? 3 : 5,
    );

    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext("2d");

    const videoCodecArgs = useNvenc
      ? [
          "-c:v",
          "h264_nvenc",
          "-preset",
          "p5",
          "-tune",
          "hq",
          "-rc",
          "vbr",
          "-cq",
          "18",
          "-b:v",
          FPS >= 50 ? "15M" : "12M",
          "-maxrate",
          FPS >= 50 ? "20M" : "16M",
          "-bufsize",
          "30M",
          "-profile:v",
          "high",
          "-bf",
          "0",
          "-pix_fmt",
          "yuv420p",
        ]
      : [
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-profile:v",
          "high",
          "-level",
          FPS >= 50 ? "5.1" : "4.2",
          "-crf",
          "18",
          "-maxrate",
          FPS >= 50 ? "16M" : "12M",
          "-bufsize",
          "28M",
          "-bf",
          "0",
          "-pix_fmt",
          "yuv420p",
        ];

    await new Promise<void>((resolve, reject) => {
      const ff = spawn(
        "ffmpeg",
        hardenMediaArgs("ffmpeg", [
          "-y",
          "-f",
          "rawvideo",
          "-pix_fmt",
          "rgba",
          "-s",
          `${W}x${H}`,
          "-r",
          String(FPS),
          "-i",
          "pipe:0",
          "-i",
          narration.masterWavPath || masterAudioPath,
          "-map",
          "0:v:0",
          "-map",
          "1:a:0",
          ...videoCodecArgs,
          "-c:a",
          "aac",
          "-b:a",
          "192k",
          "-ar",
          "44100",
          "-frames:v",
          String(totalFrames),
          "-t",
          exactDurationSec.toFixed(4),
          "-movflags",
          "+faststart",
          "-shortest",
          outputMp4Path,
        ]),
        { stdio: ["pipe", "ignore", "pipe"] },
      );

      let stderrTail = "";
      let ffExited = false;
      let settled = false;
      let wakeDrainWaiter: (() => void) | null = null;
      const markFfExited = () => {
        ffExited = true;
        clearTimeout(renderTimeoutId);
        if (wakeDrainWaiter) {
          const fn = wakeDrainWaiter;
          wakeDrainWaiter = null;
          fn();
        }
      };
      const renderTimeoutId = setTimeout(() => {
        if (settled) return;
        settled = true;
        markFfExited();
        try {
          ff.kill("SIGKILL");
        } catch {}
        reject(new Error("FFmpeg рендирането надвиши лимита от 10 минути и беше прекъснато."));
      }, 10 * 60 * 1000);

      ff.stderr.on("data", (chunk) => {
        stderrTail = (stderrTail + chunk.toString()).slice(-1600);
      });
      ff.stdin.on("error", () => {
        // Prevent uncaught EPIPE / ERR_STREAM_DESTROYED crashes if FFmpeg terminates early
        markFfExited();
      });
      ff.on("error", (err) => {
        markFfExited();
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      ff.on("close", (code) => {
        markFfExited();
        if (settled) return;
        settled = true;
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg завърши с код ${code}: ${stderrTail}`));
      });

      const pumpFrames = async () => {
        try {
          for (let f = 0; f < totalFrames; f++) {
            if (ffExited || ff.stdin.destroyed) break;
            const t = f / FPS;
            renderVideoFrame({
              ctx,
              W,
              H,
              t,
              shots,
              phrases,
              car,
              branding: req.branding,
              aspectRatio: req.aspectRatio,
              framingMode: req.framingMode,
            });

            const rawRgba = canvas.data();
            if (ffExited || ff.stdin.destroyed) break;
            const canContinue = ff.stdin.write(rawRgba);
            if (!canContinue && !ffExited) {
              await new Promise<void>((r) => {
                if (ffExited || ff.stdin.destroyed) {
                  r();
                  return;
                }
                const onDrain = () => {
                  wakeDrainWaiter = null;
                  r();
                };
                wakeDrainWaiter = () => {
                  ff.stdin.removeListener("drain", onDrain);
                  r();
                };
                ff.stdin.once("drain", onDrain);
              });
            }

            if (f % FPS === 0 || f === totalFrames - 1) {
              job.progress = Math.min(97, 32 + Math.round(((f + 1) / totalFrames) * 65));
              job.stageMessage = `Рендиране на 1080p • ${FPS} FPS видео (${Math.round(((f + 1) / totalFrames) * 100)}%)...`;
              onProgress?.(job);
            }
          }
          if (!ffExited && !ff.stdin.destroyed) {
            ff.stdin.end();
          }
        } catch (err) {
          if (!ffExited) {
            markFfExited();
            try {
              ff.kill("SIGKILL");
            } catch {}
            if (!settled) {
              settled = true;
              reject(err);
            }
          }
        }
      };

      pumpFrames();
    });

    const videoSha256 = await computeFileSha256(outputMp4Path);

    job.status = "completed";
    job.progress = 100;
    job.stageMessage = "Видеото и корицата са готови!";
    job.videoFilePath = outputMp4Path;
    job.coverFilePath = outputCoverPath;
    job.videoUrl = `/media/renders/${path.basename(outputMp4Path)}`;
    job.coverUrl = `/media/renders/${path.basename(outputCoverPath)}`;
    job.audioUrl = `/media/renders/${path.basename(masterAudioPath)}`;
    job.videoSha256 = videoSha256;
    job.completedAt = Date.now();

    await saveJob(job);
    onProgress?.(job);
    return job;
  } catch (err: any) {
    await Promise.all([
      fs.unlink(outputMp4Path).catch(() => {}),
      fs.unlink(outputCoverPath).catch(() => {}),
      fs.unlink(masterAudioPath).catch(() => {}),
    ]);
    job.status = "failed";
    job.error = err?.message || String(err);
    job.stageMessage = `Грешка при рендиране: ${job.error}`;
    await saveJob(job);
    onProgress?.(job);
    throw err;
  } finally {
    if (tempNarrationWavPath) {
      await fs.unlink(tempNarrationWavPath).catch(() => {});
    }
  }
}
