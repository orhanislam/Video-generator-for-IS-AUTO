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
  const { ctx, W, H, t, shots, phrases, car, branding, aspectRatio, framingMode } = params;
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
  bgGrad.addColorStop(0, "rgba(7, 9, 14, 0.86)");
  bgGrad.addColorStop(0.2, "rgba(7, 9, 14, 0.44)");
  bgGrad.addColorStop(0.68, "rgba(7, 9, 14, 0.56)");
  bgGrad.addColorStop(1, "rgba(7, 9, 14, 0.92)");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  // 2. 100% Uncropped Whole-Photo Cinema Card
  const areaX = isVertical ? (framingMode === "full_bleed_pan" ? 10 : 22) : 180;
  const areaY = isVertical ? 252 : 112;
  const areaW = isVertical ? (framingMode === "full_bleed_pan" ? W - 20 : W - 44) : W - 360;
  const areaH = isVertical ? 810 : 714;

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

  // 3. Branding Header, Shot Sub-Tag Pill, Price + 20% Down + Monthly Installment HUD
  const rawZoneTag =
    shot.slide.photo.shotLabelBg ||
    (shot.zone === "interior" ? "Интериор • Салон" : "Екстериор • Визия");
  const zoneTagText = rawZoneTag.toUpperCase();

  if (isVertical) {
    // Safe top margin y=74 (clears TikTok/Reels status bar & search header)
    drawIsAutoBrandEmblem(ctx, 40, 74, 1.05, accent);

    // Dynamic zone & semantic shot sub-tag on top-right
    if (branding.showZoneIndicator) {
      ctx.font = `700 17px ${FONT_STACK}`;
      const zw = Math.min(450, ctx.measureText(zoneTagText).width + 36);
      const zx = W - 40 - zw;
      drawRoundedRect(ctx, zx, 80, zw, 44, 12);
      ctx.fillStyle =
        shot.zone === "interior" ? "rgba(22, 27, 40, 0.90)" : "rgba(230, 46, 61, 0.92)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zoneTagText, zx + zw / 2, 102, zw - 20);
    }

    // Car Title Headline above stage (y = 148..238)
    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    ctx.font = `800 36px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const titleLines = wrapTextLines(ctx, shortTitle, W - 80, 2);
    titleLines.forEach((line, idx) => {
      ctx.fillText(line, 40, 148 + idx * 44);
    });

    // HUD Row 1: Price (with Без ДДС status if applicable) + Specs Ribbon (y = 1078)
    const row1Y = 1078;
    let curX = 28;
    if (branding.showPriceBadge && quote.priceBadgeText) {
      ctx.font = `800 25px ${FONT_STACK}`;
      const pw = Math.min(430, ctx.measureText(quote.priceBadgeText).width + 40);
      drawRoundedRect(ctx, curX, row1Y, pw, 54, 14);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(quote.priceBadgeText, curX + pw / 2, row1Y + 27, pw - 20);
      curX += pw + 12;
    }

    if (branding.showSpecsBar) {
      const specItems = [
        car.specs.year ? `${car.specs.year} г.` : "",
        car.specs.powerHp ? `${car.specs.powerHp} к.с.` : "",
        car.specs.fuel || "",
        car.specs.transmission === "Автоматична" ? "Автоматик" : car.specs.transmission,
      ].filter(Boolean);
      const specLine = specItems.join(" • ");
      if (specLine) {
        ctx.font = `700 20px ${FONT_STACK}`;
        const maxSpecW = W - 28 - curX;
        if (maxSpecW > 180) {
          drawRoundedRect(ctx, curX, row1Y, maxSpecW, 54, 14);
          ctx.fillStyle = "rgba(17, 20, 28, 0.88)";
          ctx.fill();
          ctx.strokeStyle = "rgba(255,255,255,0.16)";
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.fillStyle = "#e5e7eb";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(specLine, curX + maxSpecW / 2, row1Y + 27, maxSpecW - 20);
        }
      }
    }

    // HUD Row 2: Official IS AUTO Calculator Leasing Bar (20% Down + Monthly Installment, y = 1144)
    if (branding.showLeasingBar !== false && quote.hasPrice) {
      const barX = 28;
      const barY = 1144;
      const barW = W - 56;
      const barH = 78;

      drawRoundedRect(ctx, barX, barY, barW, barH, 16);
      ctx.fillStyle = "rgba(11, 14, 22, 0.92)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Left Half: 20% Първоначална вноска
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.font = `700 13px ${FONT_STACK}`;
      ctx.fillStyle = "#9ca3af";
      ctx.fillText(quote.downPaymentShortLabel, barX + 20, barY + 13, 470);

      ctx.font = `800 24px ${FONT_STACK}`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(quote.downPaymentValueText, barX + 20, barY + 35, 470);

      // Right Half: Highlighted Monthly Installment pill
      const mX = barX + Math.floor(barW * 0.50);
      const mW = barX + barW - 10 - mX;
      drawRoundedRect(ctx, mX, barY + 8, mW, barH - 16, 12);
      ctx.fillStyle = "rgba(16, 185, 129, 0.14)";
      ctx.fill();
      ctx.strokeStyle = "rgba(74, 222, 128, 0.42)";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.font = `700 13px ${FONT_STACK}`;
      ctx.fillStyle = "#86efac";
      ctx.fillText(`МЕСЕЧНА ВНОСКА (${quote.termMonths} МЕС.)`, mX + 16, barY + 15, mW - 32);

      ctx.font = `800 25px ${FONT_STACK}`;
      ctx.fillStyle = "#4ade80";
      ctx.fillText(quote.monthlyValueText, mX + 16, barY + 38, mW - 32);
    }

    // 4. Synchronized Karaoke Subtitles (y = 1365 safe zone below Leasing Bar, above Footer)
    if (branding.showSubtitles) {
      const sel = selectActiveSubtitlePhraseAndWord(phrases, t);
      if (sel) {
        drawSubtitlePhraseBox(
          ctx,
          sel.phrase,
          sel.activeWordIndex,
          W / 2,
          1365,
          W - 120,
          39,
          accent,
        );
      }
    }

    // 5. Dealership Footer Strip (y = 1765)
    const footerText = `${branding.cityAndAddress}  •  тел. ${branding.phone}`;
    ctx.font = `600 21px ${FONT_STACK}`;
    const fw = Math.min(W - 72, ctx.measureText(footerText).width + 46);
    drawRoundedRect(ctx, (W - fw) / 2, 1765, fw, 46, 23);
    ctx.fillStyle = "rgba(10, 12, 18, 0.85)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.15)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#f3f4f6";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(footerText, W / 2, 1788, fw - 26);
  } else {
    // 16:9 Horizontal Widescreen (1920 x 1080) with 100% Uncropped Photo
    drawIsAutoBrandEmblem(ctx, 48, 32, 1.05, accent);

    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    ctx.font = `800 32px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(shortTitle, 332, 61, W - 820);

    if (branding.showPriceBadge && quote.priceBadgeText) {
      ctx.font = `800 27px ${FONT_STACK}`;
      const pw = Math.min(440, ctx.measureText(quote.priceBadgeText).width + 48);
      drawRoundedRect(ctx, W - 48 - pw, 32, pw, 58, 14);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(quote.priceBadgeText, W - 48 - pw / 2, 61, pw - 22);
    }

    if (branding.showZoneIndicator) {
      ctx.font = `700 15px ${FONT_STACK}`;
      const zw = Math.min(340, ctx.measureText(zoneTagText).width + 30);
      drawRoundedRect(ctx, 48, 102, zw, 36, 10);
      ctx.fillStyle =
        shot.zone === "interior" ? "rgba(20, 24, 34, 0.90)" : "rgba(230, 46, 61, 0.90)";
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zoneTagText, 48 + zw / 2, 120, zw - 18);
    }

    if (branding.showLeasingBar !== false && quote.hasPrice) {
      const leaseLine = `20% ПЪРВОНАЧАЛНА ВНОСКА: ${quote.downPaymentValueText}   •   МЕСЕЧНА ВНОСКА (${quote.termMonths} МЕС.): ${quote.monthlyValueText}`;
      ctx.font = `800 21px ${FONT_STACK}`;
      const lw = Math.min(W - 120, ctx.measureText(leaseLine).width + 54);
      drawRoundedRect(ctx, (W - lw) / 2, 836, lw, 46, 13);
      ctx.fillStyle = "rgba(11, 14, 22, 0.92)";
      ctx.fill();
      ctx.strokeStyle = "rgba(74, 222, 128, 0.38)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = "#4ade80";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(leaseLine, W / 2, 859, lw - 24);
    }

    if (branding.showSubtitles) {
      const sel = selectActiveSubtitlePhraseAndWord(phrases, t);
      if (sel) {
        drawSubtitlePhraseBox(
          ctx,
          sel.phrase,
          sel.activeWordIndex,
          W / 2,
          896,
          W - 360,
          38,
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
    ctx.font = `600 20px ${FONT_STACK}`;
    const fw = Math.min(W - 108, ctx.measureText(footerLine).width + 54);
    drawRoundedRect(ctx, (W - fw) / 2, H - 58, fw, 42, 21);
    ctx.fillStyle = "rgba(10, 12, 18, 0.86)";
    ctx.fill();
    ctx.fillStyle = "#e5e7eb";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(footerLine, W / 2, H - 37, fw - 30);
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

  const lineHeight = fontSize * 1.36;
  const boxH = lines.length * lineHeight + 28;
  let widestLine = 0;
  for (const ln of lines) {
    const lw = ln.reduce(
      (s, it, idx) => s + ctx.measureText(it.w.word).width + (idx > 0 ? spaceW : 0),
      0,
    );
    if (lw > widestLine) widestLine = lw;
  }
  const boxW = Math.min(maxWidth + 48, widestLine + 52);

  // Dark glass subtitle backdrop pill
  drawRoundedRect(ctx, centerX - boxW / 2, topY, boxW, boxH, 20);
  ctx.fillStyle = "rgba(9, 11, 16, 0.84)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Render each word with active karaoke pill highlight
  lines.forEach((ln, lineIdx) => {
    const lw = ln.reduce(
      (s, it, idx) => s + ctx.measureText(it.w.word).width + (idx > 0 ? spaceW : 0),
      0,
    );
    let xCursor = centerX - lw / 2;
    const yMid = topY + 14 + lineIdx * lineHeight + lineHeight / 2;

    for (const item of ln) {
      const ww = ctx.measureText(item.w.word).width;
      const isActive = item.idx === activeWordIndex;

      if (isActive) {
        drawRoundedRect(ctx, xCursor - 8, yMid - fontSize * 0.62, ww + 16, fontSize * 1.24, 10);
        ctx.fillStyle = accent;
        ctx.fill();
      }

      ctx.textAlign = "left";
      ctx.fillStyle = "#ffffff";
      ctx.fillText(item.w.word, xCursor, yMid);
      xCursor += ww + spaceW;
    }
  });

  ctx.restore();
}

/**
 * Generates a dedicated high-conversion 1080p Cover Image (`cover.jpg`) with 100% uncropped hero photo & Leasing HUD.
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
  ctx.fillStyle = "rgba(8, 10, 15, 0.62)";
  ctx.fillRect(0, 0, W, H);

  if (isVertical) {
    drawIsAutoBrandEmblem(ctx, 40, 86, 1.12, accent);

    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    ctx.font = `800 44px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const lines = wrapTextLines(ctx, shortTitle, W - 80, 2);
    lines.forEach((ln, i) => ctx.fillText(ln, 40, 168 + i * 52));

    // 100% Uncropped Hero Photo Center Stage
    drawUncroppedCinemaPhotoCard(ctx, heroSlide.sharpImg, 22, 286, W - 44, 816, 0.5, 0, 1, true);

    if (quote.priceBadgeText) {
      ctx.font = `800 42px ${FONT_STACK}`;
      const priceLabel = `${quote.priceBadgeText}  •  ЛИЗИНГ`;
      const pw = Math.min(W - 64, ctx.measureText(priceLabel).width + 64);
      drawRoundedRect(ctx, (W - pw) / 2, 1134, pw, 78, 18);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(priceLabel, W / 2, 1173, pw - 28);
    }

    if (branding.showLeasingBar !== false && quote.hasPrice) {
      const barW = W - 64;
      const barY = 1234;
      drawRoundedRect(ctx, 32, barY, barW, 92, 18);
      ctx.fillStyle = "rgba(11, 14, 22, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(74, 222, 128, 0.45)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = `700 17px ${FONT_STACK}`;
      ctx.fillStyle = "#d1d5db";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`${quote.downPaymentShortLabel}: ${quote.downPaymentValueText}`, W / 2, barY + 28, barW - 36);

      ctx.font = `800 30px ${FONT_STACK}`;
      ctx.fillStyle = "#4ade80";
      ctx.fillText(`МЕСЕЧНА ВНОСКА: ${quote.monthlyValueText}`, W / 2, barY + 64, barW - 36);
    }

    const specsSummary = [
      car.specs.year ? `${car.specs.year} г.` : "",
      car.specs.powerHp ? `${car.specs.powerHp} к.с.` : "",
      car.specs.fuel || "",
      car.specs.transmission || "",
    ]
      .filter(Boolean)
      .join("  •  ");

    if (specsSummary) {
      ctx.font = `700 28px ${FONT_STACK}`;
      ctx.fillStyle = "#e5e7eb";
      ctx.textAlign = "center";
      ctx.fillText(specsSummary, W / 2, 1380, W - 84);
    }

    ctx.font = `600 23px ${FONT_STACK}`;
    ctx.fillStyle = "#9ca3af";
    ctx.fillText(`${branding.cityAndAddress} • ${branding.phone}`, W / 2, 1445, W - 84);
  } else {
    drawIsAutoBrandEmblem(ctx, 56, 42, 1.15, accent);
    drawUncroppedCinemaPhotoCard(ctx, heroSlide.sharpImg, 180, 122, W - 360, 720, 0.5, 0, 1, true);

    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    ctx.font = `800 48px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(shortTitle, 56, H - 104, W - 560);

    if (quote.priceBadgeText) {
      ctx.font = `800 38px ${FONT_STACK}`;
      const pw = Math.min(480, ctx.measureText(quote.priceBadgeText).width + 58);
      drawRoundedRect(ctx, W - 56 - pw, H - 170, pw, 76, 16);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(quote.priceBadgeText, W - 56 - pw / 2, H - 132, pw - 22);
    }

    if (branding.showLeasingBar !== false && quote.hasPrice) {
      ctx.font = `800 24px ${FONT_STACK}`;
      ctx.fillStyle = "#4ade80";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(
        `20% първоначална: ${quote.downPaymentValueText}   •   Месечна вноска: ${quote.monthlyValueText}`,
        56,
        H - 54,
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

    job.segments = narration.timedSegments;
    job.wordTimings = narration.wordTimings;
    job.durationSec = narration.totalDurationSec;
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
    const totalFrames = Math.max(30, Math.ceil(narration.totalDurationSec * FPS));
    const phrases = groupWordsIntoSubtitlePhrases(
      narration.wordTimings,
      req.aspectRatio === "9:16" ? 4 : 6,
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
          masterAudioPath,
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
