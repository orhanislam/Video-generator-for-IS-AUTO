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
import { fetchAndCachePhoto } from "./photo-classifier.js";
import { assignSynchronizedPhotosToSegments, buildSocialCaptionForCar } from "./script-generator.js";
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

interface SubtitlePhrase {
  words: WordTiming[];
  startSec: number;
  endSec: number;
}

function groupWordsIntoPhrases(words: WordTiming[], maxWordsPerPhrase = 5): SubtitlePhrase[] {
  const phrases: SubtitlePhrase[] = [];
  let buf: WordTiming[] = [];

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    buf.push(w);
    const endsPunct = /[.!?…,;:]$/.test(w.word);
    const nextSegDiff = i + 1 < words.length && words[i + 1].segmentId !== w.segmentId;
    const charLen = buf.reduce((s, x) => s + x.word.length, 0);

    if (buf.length >= maxWordsPerPhrase || charLen >= 30 || endsPunct || nextSegDiff) {
      phrases.push({
        words: buf,
        startSec: buf[0].start,
        endSec: buf[buf.length - 1].end,
      });
      buf = [];
    }
  }
  if (buf.length > 0) {
    phrases.push({
      words: buf,
      startSec: buf[0].start,
      endSec: buf[buf.length - 1].end,
    });
  }
  return phrases;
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
  ctx.fillStyle = "rgba(12, 14, 19, 0.86)";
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

function drawKenBurnsImageInBox(
  ctx: SKRSContext2D,
  img: Image,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  progress: number,
  preset: number,
  alpha = 1,
): void {
  const ease = 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, progress)));
  let zoom = 1.04;
  let panX = 0;
  let panY = 0;

  switch (preset % 4) {
    case 0:
      zoom = 1.02 + 0.08 * ease;
      panX = -0.02 + 0.04 * ease;
      break;
    case 1:
      zoom = 1.10 - 0.07 * ease;
      panY = 0.015 - 0.03 * ease;
      break;
    case 2:
      zoom = 1.07;
      panX = -0.035 + 0.07 * ease;
      break;
    default:
      zoom = 1.07;
      panX = 0.035 - 0.07 * ease;
      break;
  }

  const iw = img.width || 1280;
  const ih = img.height || 960;
  const baseScale = Math.max(boxW / iw, boxH / ih);
  const finalScale = baseScale * zoom;

  const drawW = iw * finalScale;
  const drawH = ih * finalScale;
  const maxShiftX = Math.max(0, (drawW - boxW) * 0.5);
  const maxShiftY = Math.max(0, (drawH - boxH) * 0.5);

  const dx = boxX + (boxW - drawW) * 0.5 + panX * Math.min(boxW * 0.4, maxShiftX * 1.6);
  const dy = boxY + (boxH - drawH) * 0.5 + panY * Math.min(boxH * 0.4, maxShiftY * 1.6);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.drawImage(img, dx, dy, drawW, drawH);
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
  phrases: SubtitlePhrase[];
  car: CarListing;
  branding: BrandingConfig;
  aspectRatio: VideoAspectRatio;
  framingMode: VideoFramingMode;
}): void {
  const { ctx, W, H, t, shots, phrases, car, branding, aspectRatio, framingMode } = params;
  const isVertical = aspectRatio === "9:16";
  const accent = branding.accentColor || "#e62e3d";

  // Find active shot at time `t`
  let shotIdx = shots.findIndex((s) => t >= s.startSec && t < s.endSec);
  if (shotIdx === -1) shotIdx = t < (shots[0]?.startSec || 0) ? 0 : shots.length - 1;
  const shot = shots[Math.max(0, shotIdx)];
  if (!shot) return;

  const shotDur = Math.max(0.2, shot.endSec - shot.startSec);
  const localT = t - shot.startSec;
  const shotProgress = Math.max(0, Math.min(1, localT / shotDur));

  // Smooth crossfade from previous shot (shorter crisp cut on Exterior<->Interior boundary)
  const prevShot = shotIdx > 0 ? shots[shotIdx - 1] : null;
  const fadeWindow = prevShot && prevShot.zone !== shot.zone ? 0.22 : 0.36;
  const isFadingIn = prevShot !== null && localT < fadeWindow;
  const fadeAlpha = isFadingIn ? Math.max(0, Math.min(1, localT / fadeWindow)) : 1;

  ctx.fillStyle = "#090b10";
  ctx.fillRect(0, 0, W, H);

  if (isVertical && framingMode === "cinema_stage") {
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

    // Dark vignette wash for high-contrast branding & subtitles
    const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, "rgba(7, 9, 14, 0.84)");
    bgGrad.addColorStop(0.22, "rgba(7, 9, 14, 0.45)");
    bgGrad.addColorStop(0.72, "rgba(7, 9, 14, 0.52)");
    bgGrad.addColorStop(1, "rgba(7, 9, 14, 0.90)");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // 2. Hero Cinema Car Stage (1020 x 880 rounded viewport so 100% of car silhouette & interior cabin fits crisply)
    const stageX = 30;
    const stageY = 335;
    const stageW = W - 60;
    const stageH = 885;

    ctx.save();
    drawRoundedRect(ctx, stageX, stageY, stageW, stageH, 28);
    ctx.clip();

    if (isFadingIn && prevShot) {
      drawKenBurnsImageInBox(
        ctx,
        prevShot.slide.sharpImg,
        stageX,
        stageY,
        stageW,
        stageH,
        1,
        prevShot.motionPreset,
        1,
      );
      drawKenBurnsImageInBox(
        ctx,
        shot.slide.sharpImg,
        stageX,
        stageY,
        stageW,
        stageH,
        shotProgress,
        shot.motionPreset,
        fadeAlpha,
      );
    } else {
      drawKenBurnsImageInBox(
        ctx,
        shot.slide.sharpImg,
        stageX,
        stageY,
        stageW,
        stageH,
        shotProgress,
        shot.motionPreset,
        1,
      );
    }
    ctx.restore();

    // Subtle specular frame border around hero stage
    drawRoundedRect(ctx, stageX, stageY, stageW, stageH, 28);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    ctx.stroke();
  } else {
    // Full-screen Ken Burns (for 16:9 horizontal OR 9:16 full_bleed_pan)
    if (isFadingIn && prevShot) {
      drawKenBurnsImageInBox(ctx, prevShot.slide.sharpImg, 0, 0, W, H, 1, prevShot.motionPreset, 1);
      drawKenBurnsImageInBox(
        ctx,
        shot.slide.sharpImg,
        0,
        0,
        W,
        H,
        shotProgress,
        shot.motionPreset,
        fadeAlpha,
      );
    } else {
      drawKenBurnsImageInBox(ctx, shot.slide.sharpImg, 0, 0, W, H, shotProgress, shot.motionPreset, 1);
    }

    const topGrad = ctx.createLinearGradient(0, 0, 0, isVertical ? 420 : 230);
    topGrad.addColorStop(0, "rgba(7, 9, 14, 0.82)");
    topGrad.addColorStop(1, "rgba(7, 9, 14, 0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, isVertical ? 420 : 230);

    const botGrad = ctx.createLinearGradient(0, H - (isVertical ? 600 : 310), 0, H);
    botGrad.addColorStop(0, "rgba(7, 9, 14, 0)");
    botGrad.addColorStop(1, "rgba(7, 9, 14, 0.88)");
    ctx.fillStyle = botGrad;
    ctx.fillRect(0, H - (isVertical ? 600 : 310), W, isVertical ? 600 : 310);
  }

  // 3. Branding Header & Car Title / Price / Spec Chips
  if (isVertical) {
    // Safe top margin y=92 (clears TikTok/Reels status bar & search header)
    drawIsAutoBrandEmblem(ctx, 42, 92, 1.05, accent);

    // Zone sync badge on top-right: ЕКСТЕРИОР vs ИНТЕРИОР
    if (branding.showZoneIndicator) {
      const zoneText = shot.zone === "interior" ? "ИНТЕРИОР • САЛОН" : "ЕКСТЕРИОР • ВИЗИЯ";
      ctx.font = `700 18px ${FONT_STACK}`;
      const zw = ctx.measureText(zoneText).width + 38;
      const zx = W - 42 - zw;
      drawRoundedRect(ctx, zx, 99, zw, 44, 12);
      ctx.fillStyle =
        shot.zone === "interior" ? "rgba(24, 28, 38, 0.88)" : "rgba(230, 46, 61, 0.90)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zoneText, zx + zw / 2, 121);
    }

    // Car Title Headline above stage
    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    ctx.font = `800 38px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const titleLines = wrapTextLines(ctx, shortTitle, W - 84, 2);
    titleLines.forEach((line, idx) => {
      ctx.fillText(line, 42, 174 + idx * 46);
    });

    // Price + Specs Ribbon right below Hero Stage (y = 1244)
    const infoY = framingMode === "cinema_stage" ? 1244 : 1265;
    let curX = 42;
    if (branding.showPriceBadge && car.priceText) {
      ctx.font = `800 28px ${FONT_STACK}`;
      const pw = ctx.measureText(car.priceText).width + 44;
      drawRoundedRect(ctx, curX, infoY, pw, 54, 14);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(car.priceText, curX + pw / 2, infoY + 27);
      curX += pw + 14;
    }

    if (branding.showSpecsBar) {
      const specItems = [
        car.specs.year ? `${car.specs.year} г.` : "",
        car.specs.powerHp ? `${car.specs.powerHp} к.с.` : "",
        car.specs.fuel || "",
        car.specs.transmission === "Автоматична" ? "Автоматик" : car.specs.transmission,
      ].filter(Boolean);
      const specLine = specItems.join("  •  ");
      if (specLine) {
        ctx.font = `700 22px ${FONT_STACK}`;
        const maxSpecW = W - 42 - curX;
        if (maxSpecW > 180) {
          drawRoundedRect(ctx, curX, infoY, maxSpecW, 54, 14);
          ctx.fillStyle = "rgba(17, 20, 28, 0.86)";
          ctx.fill();
          ctx.strokeStyle = "rgba(255,255,255,0.14)";
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.fillStyle = "#e5e7eb";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(specLine, curX + maxSpecW / 2, infoY + 27, maxSpecW - 24);
        }
      }
    }

    // 4. Synchronized Karaoke Subtitles (y = 1385..1560 safe zone above TikTok bottom caption)
    if (branding.showSubtitles) {
      const activePhrase = phrases.find((p) => t >= p.startSec - 0.08 && t <= p.endSec + 0.18);
      if (activePhrase) {
        drawSubtitlePhraseBox(ctx, activePhrase, t, W / 2, 1430, W - 120, 40, accent);
      }
    }

    // 5. Dealership Footer Strip (y = 1760)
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
    // 16:9 Horizontal Widescreen (1920 x 1080)
    drawIsAutoBrandEmblem(ctx, 54, 44, 1.1, accent);

    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    ctx.font = `800 34px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(shortTitle, 348, 74, W - 720);

    if (branding.showPriceBadge && car.priceText) {
      ctx.font = `800 30px ${FONT_STACK}`;
      const pw = ctx.measureText(car.priceText).width + 48;
      drawRoundedRect(ctx, W - 54 - pw, 44, pw, 60, 14);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(car.priceText, W - 54 - pw / 2, 74);
    }

    if (branding.showZoneIndicator) {
      const zoneText = shot.zone === "interior" ? "ИНТЕРИОР" : "ЕКСТЕРИОР";
      ctx.font = `700 17px ${FONT_STACK}`;
      const zw = ctx.measureText(zoneText).width + 32;
      drawRoundedRect(ctx, 54, 118, zw, 36, 10);
      ctx.fillStyle =
        shot.zone === "interior" ? "rgba(20, 24, 34, 0.86)" : "rgba(230, 46, 61, 0.88)";
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zoneText, 54 + zw / 2, 136);
    }

    if (branding.showSubtitles) {
      const activePhrase = phrases.find((p) => t >= p.startSec - 0.08 && t <= p.endSec + 0.18);
      if (activePhrase) {
        drawSubtitlePhraseBox(ctx, activePhrase, t, W / 2, H - 175, W - 360, 42, accent);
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
    ctx.font = `600 21px ${FONT_STACK}`;
    const fw = Math.min(W - 108, ctx.measureText(footerLine).width + 54);
    drawRoundedRect(ctx, (W - fw) / 2, H - 68, fw, 44, 22);
    ctx.fillStyle = "rgba(10, 12, 18, 0.84)";
    ctx.fill();
    ctx.fillStyle = "#e5e7eb";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(footerLine, W / 2, H - 46, fw - 30);
  }
}

function drawSubtitlePhraseBox(
  ctx: SKRSContext2D,
  phrase: SubtitlePhrase,
  t: number,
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
  const lines: WordTiming[][] = [];
  let currentLine: WordTiming[] = [];
  let currentWidth = 0;
  const spaceW = ctx.measureText(" ").width * 1.15;

  for (const w of phrase.words) {
    const ww = ctx.measureText(w.word).width;
    if (currentLine.length > 0 && currentWidth + spaceW + ww > maxWidth) {
      lines.push(currentLine);
      currentLine = [w];
      currentWidth = ww;
    } else {
      currentLine.push(w);
      currentWidth += (currentLine.length > 1 ? spaceW : 0) + ww;
    }
  }
  if (currentLine.length > 0) lines.push(currentLine);

  const lineHeight = fontSize * 1.36;
  const boxH = lines.length * lineHeight + 28;
  let widestLine = 0;
  for (const ln of lines) {
    const lw = ln.reduce((s, w, idx) => s + ctx.measureText(w.word).width + (idx > 0 ? spaceW : 0), 0);
    if (lw > widestLine) widestLine = lw;
  }
  const boxW = Math.min(maxWidth + 48, widestLine + 52);

  // Dark glass subtitle backdrop pill
  drawRoundedRect(ctx, centerX - boxW / 2, topY, boxW, boxH, 20);
  ctx.fillStyle = "rgba(9, 11, 16, 0.82)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Render each word with active karaoke pill highlight
  lines.forEach((ln, lineIdx) => {
    const lw = ln.reduce((s, w, idx) => s + ctx.measureText(w.word).width + (idx > 0 ? spaceW : 0), 0);
    let xCursor = centerX - lw / 2;
    const yMid = topY + 14 + lineIdx * lineHeight + lineHeight / 2;

    for (const w of ln) {
      const ww = ctx.measureText(w.word).width;
      const isActive = t >= w.start - 0.04 && t <= w.end + 0.06;

      if (isActive) {
        drawRoundedRect(ctx, xCursor - 8, yMid - fontSize * 0.62, ww + 16, fontSize * 1.24, 10);
        ctx.fillStyle = accent;
        ctx.fill();
      }

      ctx.textAlign = "left";
      ctx.fillStyle = "#ffffff";
      ctx.fillText(w.word, xCursor, yMid);
      xCursor += ww + spaceW;
    }
  });

  ctx.restore();
}

/**
 * Generates a dedicated high-conversion 1080p Cover Image (`cover.jpg`) for TikTok / Reels / YouTube Shorts.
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

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");

  if (isVertical) {
    ctx.drawImage(heroSlide.blurredBgImg, 0, 0, W, H);
    ctx.fillStyle = "rgba(8, 10, 15, 0.58)";
    ctx.fillRect(0, 0, W, H);

    // Large sharp hero car photo center stage
    const stageX = 24;
    const stageY = 350;
    const stageW = W - 48;
    const stageH = 920;
    ctx.save();
    drawRoundedRect(ctx, stageX, stageY, stageW, stageH, 30);
    ctx.clip();
    drawKenBurnsImageInBox(ctx, heroSlide.sharpImg, stageX, stageY, stageW, stageH, 0.35, 0, 1);
    ctx.restore();

    drawRoundedRect(ctx, stageX, stageY, stageW, stageH, 30);
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.lineWidth = 2.5;
    ctx.stroke();

    drawIsAutoBrandEmblem(ctx, 42, 110, 1.15, accent);

    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    ctx.font = `800 50px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const lines = wrapTextLines(ctx, shortTitle, W - 84, 2);
    lines.forEach((ln, i) => ctx.fillText(ln, 42, 200 + i * 58));

    // Bold price banner below stage
    if (car.priceText) {
      ctx.font = `800 48px ${FONT_STACK}`;
      const priceLabel = `${car.priceText}  •  ЛИЗИНГ`;
      const pw = Math.min(W - 84, ctx.measureText(priceLabel).width + 64);
      drawRoundedRect(ctx, (W - pw) / 2, 1315, pw, 86, 20);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(priceLabel, W / 2, 1358, pw - 32);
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
      ctx.font = `700 30px ${FONT_STACK}`;
      ctx.fillStyle = "#e5e7eb";
      ctx.textAlign = "center";
      ctx.fillText(specsSummary, W / 2, 1460, W - 90);
    }

    ctx.font = `600 24px ${FONT_STACK}`;
    ctx.fillStyle = "#9ca3af";
    ctx.fillText(`${branding.cityAndAddress} • ${branding.phone}`, W / 2, 1525, W - 90);
  } else {
    drawKenBurnsImageInBox(ctx, heroSlide.sharpImg, 0, 0, W, H, 0.3, 0, 1);
    const grad = ctx.createLinearGradient(0, H * 0.45, 0, H);
    grad.addColorStop(0, "rgba(7,9,14,0)");
    grad.addColorStop(1, "rgba(7,9,14,0.92)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, H * 0.45, W, H * 0.55);

    drawIsAutoBrandEmblem(ctx, 64, 56, 1.2, accent);
    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    ctx.font = `800 58px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(shortTitle, 64, H - 140, W - 520);

    if (car.priceText) {
      ctx.font = `800 44px ${FONT_STACK}`;
      const pw = ctx.measureText(car.priceText).width + 64;
      drawRoundedRect(ctx, W - 64 - pw, H - 190, pw, 84, 18);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(car.priceText, W - 64 - pw / 2, H - 148);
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
        .resize(360, 640, { fit: "cover" })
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

    // Build exact shot timeline strictly respecting `seg.zone` ("exterior" vs "interior")
    const shots: TimelineShot[] = [];
    let globalShotCounter = 0;

    for (const seg of narration.timedSegments) {
      const segStart = seg.startSec ?? 0;
      const segEnd = seg.endSec ?? segStart + 4;
      const segDur = Math.max(0.4, segEnd - segStart);

      // Strictly pull ONLY photos matching seg.zone (fallback only if that zone is completely empty)
      let segPhotos = seg.assignedPhotoIds
        .map((id) => photoMap.get(id))
        .filter((p): p is ClassifiedPhoto => Boolean(p && p.zone === seg.zone));

      if (segPhotos.length === 0) {
        segPhotos = activePhotos.filter((p) => p.zone === seg.zone).slice(0, 3);
      }
      if (segPhotos.length === 0) {
        segPhotos = activePhotos.slice(0, 2);
      }

      // Adjust number of cuts so each shot stays ~2.3s - 4.0s for smooth cinematic pacing
      const maxRecommendedShots = Math.max(1, Math.floor(segDur / 2.2));
      const chosenPhotos = segPhotos.slice(0, Math.max(1, Math.min(segPhotos.length, maxRecommendedShots)));

      const perShotDur = segDur / chosenPhotos.length;
      for (let k = 0; k < chosenPhotos.length; k++) {
        const slide = await preparePhoto(chosenPhotos[k]);
        shots.push({
          slide,
          zone: seg.zone,
          startSec: segStart + k * perShotDur,
          endSec: k === chosenPhotos.length - 1 ? segEnd : segStart + (k + 1) * perShotDur,
          motionPreset: globalShotCounter++,
          segmentLabel: seg.label,
        });
      }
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
    const phrases = groupWordsIntoPhrases(narration.wordTimings, req.aspectRatio === "9:16" ? 4 : 6);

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
