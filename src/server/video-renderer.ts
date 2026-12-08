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
import { fetchAndCachePhoto } from "./photo-classifier.js";
import { formatShortZoneBadge } from "../shared/photo-shot-tags.js";
import { calculateCarLeasingQuote } from "../shared/leasing-calculator.js";
import { assignSynchronizedPhotosToSegments, buildClauseSyncedShotTimeline, buildSocialCaptionForCar } from "./script-generator.js";
import {
  computeFileSha256,
  ensureDataDirs,
  readSettings,
  RENDERS_DIR,
  saveJob,
} from "./storage.js";
import { synthesizeSegmentedNarration } from "./tts-engine.js";

// Register system Cyrillic-capable fonts explicitly so @napi-rs/canvas never renders tofu boxes
try {
  GlobalFonts.registerFromPath("/usr/share/fonts/truetype/roboto/unhinted/RobotoTTF/Roboto-Bold.ttf", "StudioSans");
  GlobalFonts.registerFromPath("/usr/share/fonts/truetype/roboto/unhinted/RobotoTTF/Roboto-Regular.ttf", "StudioSans");
} catch {}
try {
  GlobalFonts.registerFromPath("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "StudioFallback");
  GlobalFonts.registerFromPath("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "StudioFallback");
} catch {}

const FONT_STACK = '"StudioSans", "Roboto", "StudioFallback", "DejaVu Sans", sans-serif';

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

function renderVideoFrame(params: {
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

  const zoneTagText = formatShortZoneBadge(shot.zone, shot.slide.photo.shotTag);
  const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();

  if (isVertical) {
    // 100% TikTok Zoom-Safe Zone (~12-15% phone overscan):
    // - Header x=88..992, y>=246 (clears search bar + left/right zoom crop)
    // - Car Stage & Lower HUD x=88..884, y<=1395 (clears inward right buttons x>=888 & bottom caption y>=1440)
    const headerLeft = 88;
    const headerRight = 992;
    const headerW = headerRight - headerLeft; // 904 px

    drawIsAutoBrandEmblem(ctx, headerLeft, 246, 1.12, accent);

    if (branding.showZoneIndicator) {
      ctx.font = `800 20px ${FONT_STACK}`;
      const zw = Math.min(390, ctx.measureText(zoneTagText).width + 38);
      const zx = headerRight - zw;
      drawRoundedRect(ctx, zx, 248, zw, 50, 14);
      ctx.fillStyle =
        shot.zone === "interior" ? "rgba(22, 27, 40, 0.94)" : "rgba(230, 46, 61, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zoneTagText, zx + zw / 2, 273, zw - 22);
    }

    // Large mobile-readable Car Title
    ctx.font = `800 38px ${FONT_STACK}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const titleLines = wrapTextLines(ctx, shortTitle, headerW, 2);
    titleLines.forEach((line, idx) => {
      const ty = 312 + idx * 44;
      ctx.lineJoin = "round";
      ctx.lineWidth = 4;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.75)";
      ctx.strokeText(line, headerLeft, ty);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(line, headerLeft, ty);
    });

    const afterTitleY = 312 + Math.max(1, titleLines.length) * 44 + 8;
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
        drawRoundedRect(ctx, headerLeft, afterTitleY, headerW, 48, 13);
        ctx.fillStyle = "rgba(13, 16, 24, 0.92)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.20)";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.font = `800 24px ${FONT_STACK}`;
        ctx.fillStyle = "#f3f4f6";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(specLine, (headerLeft + headerRight) / 2, afterTitleY + 24, headerW - 28);
        stageTopY = afterTitleY + 58;
      }
    }

    // 100% Uncropped Whole-Photo Cinema Stage inside TikTok zoom + right-icon safe margin (x = 88..888)
    const areaX = 88;
    const areaY = stageTopY;
    const areaW = 800;
    const areaH = Math.max(430, 1002 - stageTopY);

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

    // Lower HUD column strictly inside TikTok zoom-safe & icon-clear width (x = 88..884, safeW = 796, centerX = 486)
    const safeLeft = 88;
    const safeRight = 884;
    const safeW = safeRight - safeLeft;
    const safeCenterX = (safeLeft + safeRight) / 2;

    // Row 1: Crimson Price Pill + High-Contrast Contact/Dealer Pill (y = 1014..1076)
    const row1Y = 1014;
    let curX = safeLeft;
    if (branding.showPriceBadge && quote.priceBadgeText) {
      ctx.font = `800 29px ${FONT_STACK}`;
      const pw = Math.min(410, ctx.measureText(quote.priceBadgeText).width + 38);
      drawRoundedRect(ctx, curX, row1Y, pw, 62, 15);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(quote.priceBadgeText, curX + pw / 2, row1Y + 31, pw - 20);
      curX += pw + 10;
    }

    const contactText = `${branding.phone} • Варна B6`;
    const contactW = safeRight - curX;
    if (contactW > 200) {
      drawRoundedRect(ctx, curX, row1Y, contactW, 62, 15);
      ctx.fillStyle = "rgba(11, 14, 22, 0.92)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.font = `800 22px ${FONT_STACK}`;
      ctx.fillStyle = "#fde68a";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(contactText, curX + contactW / 2, row1Y + 31, contactW - 20);
    }

    // Row 2: Large Mobile-Readable Two-Row Leasing Calculator Box (y = 1086..1232)
    if (branding.showLeasingBar !== false && quote.hasPrice) {
      const barY = 1086;
      const barH = 146;

      drawRoundedRect(ctx, safeLeft, barY, safeW, barH, 17);
      ctx.fillStyle = "rgba(10, 13, 21, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Sub-Row A: 20% Down Payment
      const downLabel =
        quote.vatMode === "excl_vat" ? "20% ПЪРВОНАЧАЛНА (+ДДС):" : "20% ПЪРВОНАЧАЛНА:";
      ctx.font = `800 20px ${FONT_STACK}`;
      ctx.fillStyle = "#e5e7eb";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(downLabel, safeLeft + 16, barY + 37, 395);

      ctx.font = `800 30px ${FONT_STACK}`;
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "right";
      ctx.fillText(quote.downPaymentValueText, safeRight - 16, barY + 37, 350);

      // Sub-Row B: Highlighted Monthly Installment
      drawRoundedRect(ctx, safeLeft + 10, barY + 73, safeW - 20, 61, 12);
      ctx.fillStyle = "rgba(16, 185, 129, 0.17)";
      ctx.fill();
      ctx.strokeStyle = "rgba(74, 222, 128, 0.52)";
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.font = `800 20px ${FONT_STACK}`;
      ctx.fillStyle = "#bbf7d0";
      ctx.textAlign = "left";
      ctx.fillText(`МЕСЕЧНА ВНОСКА (${quote.termMonths} М.):`, safeLeft + 22, barY + 104, 385);

      ctx.font = `800 32px ${FONT_STACK}`;
      ctx.fillStyle = "#4ade80";
      ctx.textAlign = "right";
      ctx.fillText(quote.monthlyValueText, safeRight - 22, barY + 104, 355);
    }

    // Row 3: Giant Synchronized Karaoke Subtitles strictly inside TikTok zoom-safe box (y = 1244..1388, centerX = 486)
    if (branding.showSubtitles) {
      const sel = selectActiveSubtitlePhraseAndWord(phrases, t);
      if (sel) {
        drawSubtitlePhraseBox(
          ctx,
          sel.phrase,
          sel.activeWordIndex,
          safeCenterX,
          1244,
          safeW - 56,
          44,
          accent,
        );
      }
    }
  } else {
    // 16:9 Horizontal Widescreen (1920 x 1080) with Large Readable HUD & Uncropped Car Photo
    drawIsAutoBrandEmblem(ctx, 48, 28, 1.12, accent);

    ctx.font = `800 38px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(shortTitle, 344, 59, W - 850);

    if (branding.showPriceBadge && quote.priceBadgeText) {
      ctx.font = `800 33px ${FONT_STACK}`;
      const pw = Math.min(480, ctx.measureText(quote.priceBadgeText).width + 52);
      drawRoundedRect(ctx, W - 48 - pw, 28, pw, 62, 16);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(quote.priceBadgeText, W - 48 - pw / 2, 59, pw - 24);
    }

    if (branding.showZoneIndicator) {
      ctx.font = `800 20px ${FONT_STACK}`;
      const zw = Math.min(360, ctx.measureText(zoneTagText).width + 38);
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
      ctx.font = `800 26px ${FONT_STACK}`;
      const lw = Math.min(W - 100, ctx.measureText(leaseLine).width + 58);
      drawRoundedRect(ctx, (W - lw) / 2, 822, lw, 54, 15);
      ctx.fillStyle = "rgba(11, 14, 22, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(74, 222, 128, 0.48)";
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.fillStyle = "#4ade80";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(leaseLine, W / 2, 849, lw - 26);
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
      `${branding.cityAndAddress} • ${branding.phone}`,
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

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");

  ctx.drawImage(heroSlide.blurredBgImg, 0, 0, W, H);
  ctx.fillStyle = "rgba(8, 10, 15, 0.64)";
  ctx.fillRect(0, 0, W, H);

  if (isVertical) {
    // Everything positioned inside TikTok zoom-safe zone: header x=88..992, stage/cards x=88..884
    const headerLeft = 88;
    const headerW = 904;

    drawIsAutoBrandEmblem(ctx, headerLeft, 246, 1.14, accent);

    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    ctx.font = `800 40px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const lines = wrapTextLines(ctx, shortTitle, headerW, 2);
    lines.forEach((ln, i) => ctx.fillText(ln, headerLeft, 314 + i * 46));

    const stageTop = 314 + Math.max(1, lines.length) * 46 + 14;
    drawUncroppedCinemaPhotoCard(ctx, heroSlide.sharpImg, 88, stageTop, 800, 1012 - stageTop, 0.5, 0, 1, true);

    const safeLeft = 88;
    const safeRight = 884;
    const safeW = safeRight - safeLeft;
    const safeCenterX = (safeLeft + safeRight) / 2;

    if (quote.priceBadgeText) {
      ctx.font = `800 35px ${FONT_STACK}`;
      const priceLabel = `${quote.priceBadgeText}  •  ЛИЗИНГ`;
      drawRoundedRect(ctx, safeLeft, 1028, safeW, 68, 17);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(priceLabel, safeCenterX, 1062, safeW - 32);
    }

    if (branding.showLeasingBar !== false && quote.hasPrice) {
      const barY = 1108;
      drawRoundedRect(ctx, safeLeft, barY, safeW, 124, 17);
      ctx.fillStyle = "rgba(10, 13, 21, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(74, 222, 128, 0.52)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = `800 23px ${FONT_STACK}`;
      ctx.fillStyle = "#e5e7eb";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        `${quote.downPaymentShortLabel}: ${quote.downPaymentValueText}`,
        safeCenterX,
        barY + 36,
        safeW - 36,
      );

      ctx.font = `800 33px ${FONT_STACK}`;
      ctx.fillStyle = "#4ade80";
      ctx.fillText(
        `МЕСЕЧНА ВНОСКА: ${quote.monthlyValueText}`,
        safeCenterX,
        barY + 86,
        safeW - 36,
      );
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
      ctx.font = `800 24px ${FONT_STACK}`;
      ctx.fillStyle = "#f3f4f6";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(specsSummary, safeCenterX, 1268, safeW);
    }

    ctx.font = `700 22px ${FONT_STACK}`;
    ctx.fillStyle = "#fde68a";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`${branding.cityAndAddress} • ${branding.phone}`, safeCenterX, 1314, safeW);
  } else {
    drawIsAutoBrandEmblem(ctx, 56, 38, 1.18, accent);
    drawUncroppedCinemaPhotoCard(ctx, heroSlide.sharpImg, 180, 118, W - 360, 720, 0.5, 0, 1, true);

    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    ctx.font = `800 50px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(shortTitle, 56, H - 104, W - 560);

    if (quote.priceBadgeText) {
      ctx.font = `800 40px ${FONT_STACK}`;
      const pw = Math.min(500, ctx.measureText(quote.priceBadgeText).width + 62);
      drawRoundedRect(ctx, W - 56 - pw, H - 174, pw, 80, 16);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(quote.priceBadgeText, W - 56 - pw / 2, H - 134, pw - 22);
    }

    if (branding.showLeasingBar !== false && quote.hasPrice) {
      ctx.font = `800 28px ${FONT_STACK}`;
      ctx.fillStyle = "#4ade80";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(
        `20% първоначална: ${quote.downPaymentValueText}   •   Месечна вноска: ${quote.monthlyValueText}`,
        56,
        H - 52,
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
): Promise<RenderedVideoJob> {
  await ensureDataDirs();
  const settings = await readSettings();

  const jobId = `job_${car.id}_${Date.now()}`;
  const W = req.aspectRatio === "9:16" ? 1080 : 1920;
  const H = req.aspectRatio === "9:16" ? 1920 : 1080;
  const FPS = 30;

  const masterAudioPath = path.join(RENDERS_DIR, `${jobId}.mp3`);
  const outputMp4Path = path.join(RENDERS_DIR, `${jobId}.mp4`);
  const outputCoverPath = path.join(RENDERS_DIR, `${jobId}_cover.jpg`);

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
    const activePhotos = car.photos.filter((p) => !p.excluded);
    const photoMap = new Map<string, ClassifiedPhoto>(activePhotos.map((p) => [p.id, p]));
    const slideCache = new Map<string, PreparedSlide>();

    const preparePhoto = async (photo: ClassifiedPhoto): Promise<PreparedSlide> => {
      const existing = slideCache.get(photo.id);
      if (existing) return existing;

      let buf: Buffer;
      if (photo.localCachePath) {
        buf = await fs
          .readFile(photo.localCachePath)
          .catch(async () => (await fetchAndCachePhoto(photo.url)).buffer);
      } else {
        buf = (await fetchAndCachePhoto(photo.url)).buffer;
      }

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
      car,
      narration.timedSegments,
      narration.wordTimings,
    );
    const shots: TimelineShot[] = [];
    let globalShotCounter = 0;

    for (const slot of syncedSlots) {
      const p = photoMap.get(slot.photoId);
      if (!p) continue;
      const slide = await preparePhoto(p);
      shots.push({
        slide,
        zone: slot.zone,
        startSec: slot.startSec,
        endSec: slot.endSec,
        motionPreset: globalShotCounter++,
        segmentLabel: slot.segmentLabel,
      });
    }

    if (shots.length === 0) {
      throw new Error("Няма налични снимки за рендиране на видеото.");
    }
    shots[shots.length - 1].endSec = exactDurationSec;

    // Step 3: Render dedicated 1080p Cover Thumbnail JPEG (prefer first exterior shot)
    const heroExteriorShot = shots.find((s) => s.zone === "exterior") || shots[0];
    await renderCoverImageJpg({
      heroSlide: heroExteriorShot.slide,
      car,
      branding: req.branding,
      aspectRatio: req.aspectRatio,
      outputCoverPath,
    });

    // Step 4: Pipe 30fps RGBA frames into FFmpeg True H.264 High@L4.1 MP4 encoder
    const phrases = groupWordsIntoSubtitlePhrases(
      narration.wordTimings,
      req.aspectRatio === "9:16" ? 3 : 5,
    );

    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext("2d");

    await new Promise<void>((resolve, reject) => {
      const ff = spawn(
        "ffmpeg",
        [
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
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-profile:v",
          "high",
          "-level",
          "4.1",
          "-crf",
          "19",
          "-maxrate",
          "12M",
          "-bufsize",
          "24M",
          "-pix_fmt",
          "yuv420p",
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
        ],
        { stdio: ["pipe", "ignore", "pipe"] },
      );

      let stderrTail = "";
      ff.stderr.on("data", (chunk) => {
        stderrTail = (stderrTail + chunk.toString()).slice(-1200);
      });
      ff.on("error", reject);
      ff.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg завърши с код ${code}: ${stderrTail}`));
      });

      const pumpFrames = async () => {
        try {
          for (let f = 0; f < totalFrames; f++) {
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
            const canContinue = ff.stdin.write(rawRgba);
            if (!canContinue) {
              await new Promise<void>((r) => ff.stdin.once("drain", r));
            }

            if (f % 30 === 0 || f === totalFrames - 1) {
              job.progress = Math.min(97, 32 + Math.round(((f + 1) / totalFrames) * 65));
              job.stageMessage = `Рендиране на 1080p HD видео (${Math.round(((f + 1) / totalFrames) * 100)}%)...`;
              onProgress?.(job);
            }
          }
          ff.stdin.end();
        } catch (err) {
          ff.kill("SIGKILL");
          reject(err);
        }
      };

      pumpFrames();
    }).finally(async () => {
      if (narration.masterWavPath && narration.masterWavPath !== masterAudioPath) {
        await fs.unlink(narration.masterWavPath).catch(() => {});
      }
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
    job.status = "failed";
    job.error = err?.message || String(err);
    job.stageMessage = `Грешка при рендиране: ${job.error}`;
    await saveJob(job);
    onProgress?.(job);
    throw err;
  }
}
