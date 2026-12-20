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
import { resolvePhotoVideoOverlayLayout } from "../shared/video-overlay-layout.js";
import {
  beginPhotoCard,
  drawAccentPill,
  drawBrandEmblem,
  drawCinemaWash,
  drawContactCard,
  drawFooterPill,
  drawFullBleedGrade,
  drawHaloText,
  drawKaraokeActivePill,
  drawKaraokeWord,
  drawLeasingCard,
  drawLeasingPill,
  drawPricePill,
  drawSpecBar,
  drawSubtitleBoxBackground,
  endPhotoCard,
  overlayEntranceProgress,
  photoPushInScale,
  drawShineSweep,
  shineProgress,
  zoneBadgeExtraWidth,
  drawZoneBadgePill,
} from "../shared/photo-video-style.js";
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
  return drawBrandEmblem(ctx, x, y, scale, accent, FONT_STACK);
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
  introScale = 1,
): void {
  const ease = 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, progress)));
  const breathe =
    (staticFrame
      ? 1.0
      : preset % 2 === 0
        ? 0.985 + 0.015 * ease
        : 1.0 - 0.015 * ease) * introScale;

  const iw = img.width || 1280;
  const ih = img.height || 960;
  const fitScale = Math.min(areaW / iw, areaH / ih);
  const drawW = iw * fitScale * breathe;
  const drawH = ih * fitScale * breathe;
  const dx = areaX + (areaW - drawW) * 0.5;
  const dy = areaY + (areaH - drawH) * 0.5;

  ctx.save();
  ctx.globalAlpha = alpha;
  // Layered soft shadow + dark mat (10x faster than per-frame CPU shadowBlur)
  beginPhotoCard(ctx, dx, dy, drawW, drawH, 24);

  ctx.save();
  drawRoundedRect(ctx, dx, dy, drawW, drawH, 24);
  ctx.clip();
  ctx.drawImage(img, dx, dy, drawW, drawH);
  ctx.restore();

  endPhotoCard(ctx, dx, dy, drawW, drawH, 24);
  ctx.restore();
}

function drawFullBleedPanServerPhoto(
  ctx: SKRSContext2D,
  img: { width: number; height: number },
  W: number,
  H: number,
  progress: number,
  preset: number,
  alpha = 1,
  panOffsetY = 0,
  extraScale = 1,
): void {
  const ease = 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, progress)));
  const iw = img.width || 1280;
  const ih = img.height || 960;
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
  ctx.drawImage(img as any, dx, dy, drawW, drawH);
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
  const { ctx, W, H, t, shots, phrases, car, branding, aspectRatio, framingMode } = params;
  const isVertical = aspectRatio === "9:16";
  const accent = branding.accentColor || "#e62e3d";
  const quote = calculateCarLeasingQuote(car);
  const bgAddress = formatBulgarianVideoAddress(branding.cityAndAddress);
  const zoneTagTextForShot = (shot: TimelineShot) =>
    formatShortZoneBadge(
      shot.zone,
      shot.slide.photo.shotTag,
      shot.customBadgeBg || shot.slide.photo.exactBadgeBg,
    );

  // Find active shot at time `t`
  let shotIdx = shots.findIndex((s) => t >= s.startSec && t < s.endSec);
  if (shotIdx === -1) shotIdx = t < (shots[0]?.startSec || 0) ? 0 : shots.length - 1;
  const shot = shots[Math.max(0, shotIdx)];
  if (!shot) return;

  const zoneTagText = zoneTagTextForShot(shot);
  const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();

  // Pre-measure vertical block heights so the shared layout solver places the car stage & blocks without overlap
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
    preTitleLines = wrapTextLines(ctx, shortTitle, estTitleMaxW, 2);
    while (titleFontPx > 32 && preTitleLines.some((ln) => ctx.measureText(ln).width > estTitleMaxW)) {
      titleFontPx -= 2;
      ctx.font = `900 ${titleFontPx}px ${FONT_STACK}`;
      preTitleLines = wrapTextLines(ctx, shortTitle, estTitleMaxW, 2);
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
  const measuredSubBlockH = branding.showSubtitles ? 124 : 0;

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
  const isFullBleedVertical = isVertical && layout.effectiveFramingMode === "full_bleed_pan";
  const carScaleParam = branding.overlayLayout?.carScale ?? 1;

  const shotDur = Math.max(0.2, shot.endSec - shot.startSec);
  const localT = t - shot.startSec;
  const shotProgress = Math.max(0, Math.min(1, localT / shotDur));

  // Smooth crossfade from previous shot (crisp transition across Exterior <-> Interior switch)
  const prevShot = shotIdx > 0 ? shots[shotIdx - 1] : null;
  const fadeWindow = prevShot && prevShot.zone !== shot.zone ? 0.22 : 0.34;
  const isFadingIn = prevShot !== null && localT < fadeWindow;
  const fadeAlpha = isFadingIn ? Math.max(0, Math.min(1, localT / fadeWindow)) : 1;

  const prevZoneTagText = prevShot ? zoneTagTextForShot(prevShot) : zoneTagText;
  const badgeAnim = overlayEntranceProgress(
    localT,
    prevShot !== null && prevZoneTagText !== zoneTagText,
  );

  ctx.fillStyle = "#090b10";
  ctx.fillRect(0, 0, W, H);

  if (isFullBleedVertical) {
    if (isFadingIn && prevShot) {
      drawFullBleedPanServerPhoto(
        ctx,
        prevShot.slide.sharpImg,
        W,
        H,
        1,
        prevShot.motionPreset,
        1,
        layout.carFullBleedPanOffsetY,
        carScaleParam,
      );
      drawFullBleedPanServerPhoto(
        ctx,
        shot.slide.sharpImg,
        W,
        H,
        shotProgress,
        shot.motionPreset,
        fadeAlpha,
        layout.carFullBleedPanOffsetY,
        carScaleParam,
      );
    } else {
      drawFullBleedPanServerPhoto(
        ctx,
        shot.slide.sharpImg,
        W,
        H,
        shotProgress,
        shot.motionPreset,
        1,
        layout.carFullBleedPanOffsetY,
        carScaleParam,
      );
    }
    drawFullBleedGrade(ctx, W, H, accent);
  } else {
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
    drawCinemaWash(ctx, W, H, accent, layout.carStage);
  }

  if (isVertical) {
    // 1. Draw Uncropped Whole-Photo Cinema Stage FIRST so any user-positioned overlays always sit crisply above it
    if (!isFullBleedVertical) {
      const { leftX: areaX, topY: areaY, width: areaW, height: areaH } = layout.carStage;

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
          false,
          photoPushInScale(fadeAlpha),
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
    }

    // 2. Writings / Title & Specs Block (Above or Below the Car, plus custom Y%/X% user controls)
    const tLeft = layout.titleBlock.leftX;
    const tRight = layout.titleBlock.rightX;
    const tWidth = layout.titleBlock.width;
    const tCenterX = layout.titleBlock.centerX;
    const tTopY = layout.titleBlock.topY;

    const emblemScale = tWidth < 720 ? 0.88 : 0.96;
    const emblemWidth = drawIsAutoBrandEmblem(ctx, tLeft, tTopY, emblemScale, accent);

    if (branding.showZoneIndicator) {
      const maxBadgeW = Math.min(548, Math.max(180, tWidth - emblemWidth - 12));
      const zoneGutter = zoneBadgeExtraWidth(46);
      const zonePx = fitFontSize(ctx, zoneTagText, maxBadgeW - zoneGutter - 8, 19, 13, 800);
      const measuredW = ctx.measureText(zoneTagText).width;
      const zw = Math.min(maxBadgeW, Math.max(176, measuredW + zoneGutter + 8));
      const zx = tRight - zw;
      drawZoneBadgePill(ctx, {
        x: zx,
        y: tTopY + 2,
        w: zw,
        h: 46,
        radius: 15,
        zone: shot.zone,
        text: zoneTagText,
        accent,
        fontStack: FONT_STACK,
        fontPx: zonePx,
        anim: badgeAnim,
      });
    }

    let finalTitlePx = shortTitle.length > 34 ? 36 : 40;
    ctx.font = `900 ${finalTitlePx}px ${FONT_STACK}`;
    let titleLines = wrapTextLines(ctx, shortTitle, tWidth, 2);
    while (finalTitlePx > 28 && titleLines.some((ln) => ctx.measureText(ln).width > tWidth)) {
      finalTitlePx -= 2;
      ctx.font = `900 ${finalTitlePx}px ${FONT_STACK}`;
      titleLines = wrapTextLines(ctx, shortTitle, tWidth, 2);
    }
    const finalTitleStepY = finalTitlePx + 5;
    const titleStartY = tTopY + 60;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    titleLines.forEach((line, idx) => {
      const ty = titleStartY + idx * finalTitleStepY;
      drawHaloText(ctx, line, tCenterX, ty);
    });

    const afterTitleY = titleStartY + Math.max(1, titleLines.length) * finalTitleStepY + 6;
    if (specLineVertical) {
      drawSpecBar(ctx, {
        x: tLeft,
        y: afterTitleY,
        w: tWidth,
        h: 40,
        items: specItemsVertical,
        accent,
        fontStack: FONT_STACK,
        maxPx: 22,
        minPx: 15,
      });
    }

    // 3. Price, Contact & Leasing Block (Above or Below the Car, plus custom Y%/X% user controls)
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
        const subPx = topLabel ? fitFontSize(ctx, topLabel, pw - 18, 16, 12, 800) : 14;
        drawPricePill(ctx, {
          x: curX,
          y: row1Y,
          w: pw,
          h: row1H,
          accent,
          fontStack: FONT_STACK,
          topLabel,
          mainLabel,
          mainPx: pricePx,
          subPx,
          t,
        });
        curX += pw + 8;
      }

      const contactW = pRight - curX;
      if (contactW > 170) {
        drawContactCard(ctx, {
          x: curX,
          y: row1Y,
          w: contactW,
          h: row1H,
          phone: branding.phone,
          address: bgAddress,
          fontStack: FONT_STACK,
          fitFont: (text, maxW, maxPx, minPx, weight) => {
            fitFontSize(ctx, text, maxW, maxPx, minPx, weight);
          },
        });
      }

      priceCursorY += row1H + 8;
    }

    if (hasLeasingRow) {
      const barY = priceCursorY;
      const barH = 124;
      const leasingSafeMaxW = pWidth - 32;

      drawLeasingCard(ctx, pLeft, barY, pWidth, barH);

      drawCenteredLeasingRow({
        ctx,
        centerX: pCenterX,
        y: barY + 30,
        maxWidth: leasingSafeMaxW,
        label: "20% ПЪРВОНАЧАЛНА:",
        value: quote.downPaymentValueText,
        labelColor: "#cbd5e1",
        valueColor: "#ffffff",
        labelMaxPx: 22,
        valueMaxPx: 34,
      });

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

    // 4. Synchronized Karaoke Subtitles (Above or Below the Car, plus custom Y%/X% user controls)
    if (branding.showSubtitles) {
      const sel = selectActiveSubtitlePhraseAndWord(phrases, t);
      if (sel) {
        drawSubtitlePhraseBox(
          ctx,
          sel.phrase,
          sel.activeWordIndex,
          layout.subtitleBlock.centerX,
          layout.subtitleBlock.topY,
          Math.max(240, layout.subtitleBlock.width - 56),
          36,
          accent,
          layout.subtitleBottomLimitY - 2,
          t - (sel.phrase.words[sel.activeWordIndex]?.start ?? t),
          layout.subtitleBlock.bottomY >= layout.subtitleBottomLimitY - 4,
        );
      }
    }
  } else {
    // 16:9 Horizontal Widescreen (1920 x 1080) with Large Readable HUD & Uncropped Car Photo
    const { leftX: areaX, topY: areaY, width: areaW, height: areaH } = layout.carStage;
    if (isFadingIn && prevShot) {
      drawUncroppedCinemaPhotoCard(ctx, prevShot.slide.sharpImg, areaX, areaY, areaW, areaH, 1, prevShot.motionPreset, 1 - fadeAlpha * 0.65);
      drawUncroppedCinemaPhotoCard(ctx, shot.slide.sharpImg, areaX, areaY, areaW, areaH, shotProgress, shot.motionPreset, fadeAlpha, false, photoPushInScale(fadeAlpha));
    } else {
      drawUncroppedCinemaPhotoCard(ctx, shot.slide.sharpImg, areaX, areaY, areaW, areaH, shotProgress, shot.motionPreset, 1);
    }

    const tTopY = layout.titleBlock.topY;
    const tLeftX = layout.titleBlock.leftX;
    drawIsAutoBrandEmblem(ctx, tLeftX, tTopY, 1.12, accent);

    fitFontSize(ctx, shortTitle, W - 960, 46, 30, 900);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    drawHaloText(ctx, shortTitle, tLeftX + 296, tTopY + 32, { maxWidth: W - 940 });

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
      drawAccentPill(ctx, W - 48 - pw, priceBadgeY, pw, 68, 16, accent);
      drawShineSweep(ctx, W - 48 - pw, priceBadgeY, pw, 68, 16, shineProgress(t));
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      drawHaloText(ctx, quote.priceBadgeText, W - 48 - pw / 2, priceBadgeY + 34, {
        maxWidth: pw - 22,
        halo: 0.4,
      });
    }

    if (branding.showZoneIndicator) {
      const maxZw = 540;
      const zoneGutterH = zoneBadgeExtraWidth(44);
      const zonePxH = fitFontSize(ctx, zoneTagText, maxZw - zoneGutterH - 8, 20, 15, 800);
      const zw = Math.min(
        maxZw,
        Math.max(240, ctx.measureText(zoneTagText).width + zoneGutterH + 8),
      );
      drawZoneBadgePill(ctx, {
        x: tLeftX,
        y: tTopY + 74,
        w: zw,
        h: 44,
        radius: 14,
        zone: shot.zone,
        text: zoneTagText,
        accent,
        fontStack: FONT_STACK,
        fontPx: zonePxH,
        anim: badgeAnim,
      });
    }

    if (branding.showLeasingBar !== false && quote.hasPrice) {
      const leaseLine = `20% ПЪРВОНАЧАЛНА: ${quote.downPaymentValueText}   •   МЕСЕЧНА ВНОСКА (${quote.termMonths} МЕС.): ${quote.monthlyValueText}`;
      fitFontSize(ctx, leaseLine, W - 150, 32, 22, 900);
      const lw = Math.min(W - 92, ctx.measureText(leaseLine).width + 60);
      const lx = Math.max(24, Math.min(W - lw - 24, layout.priceBlock.centerX - lw / 2));
      const ly = layout.priceBlock.topY;
      drawLeasingPill(ctx, lx, ly, lw, 60, 16);
      ctx.fillStyle = "#4ade80";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(leaseLine, lx + lw / 2, ly + 30, lw - 26);
    }

    if (branding.showSubtitles) {
      const sel = selectActiveSubtitlePhraseAndWord(phrases, t);
      if (sel) {
        drawSubtitlePhraseBox(
          ctx,
          sel.phrase,
          sel.activeWordIndex,
          layout.subtitleBlock.centerX,
          layout.subtitleBlock.topY,
          W - 340,
          44,
          accent,
          undefined,
          t - (sel.phrase.words[sel.activeWordIndex]?.start ?? t),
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
    drawFooterPill(ctx, (W - fw) / 2, H - 56, fw, 44);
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
  maxBottomY?: number,
  activeElapsedSec = 1,
  anchorBottom = false,
): void {
  ctx.save();
  ctx.textBaseline = "middle";

  const indexedWords = phrase.words.map((w, idx) => ({ w, idx }));

  const layoutAtFont = (px: number) => {
    ctx.font = `800 ${px}px ${FONT_STACK}`;
    const spW = ctx.measureText(" ").width * 1.15;
    const builtLines: Array<Array<{ w: WordTiming; idx: number }>> = [];
    let currentLine: Array<{ w: WordTiming; idx: number }> = [];
    let currentWidth = 0;

    for (const item of indexedWords) {
      const ww = ctx.measureText(item.w.word).width;
      if (currentLine.length > 0 && currentWidth + spW + ww > maxWidth) {
        builtLines.push(currentLine);
        currentLine = [item];
        currentWidth = ww;
      } else {
        currentLine.push(item);
        currentWidth += (currentLine.length > 1 ? spW : 0) + ww;
      }
    }
    if (currentLine.length > 0) builtLines.push(currentLine);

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
    return { lines: builtLines, spaceW: spW, widestLine: widest, lineHeight: lh, boxH: bh };
  };

  let curFontSize = fontSize;
  let layout = layoutAtFont(curFontSize);
  while (
    curFontSize > 22 &&
    (layout.widestLine > maxWidth ||
      (maxBottomY !== undefined && topY + layout.boxH > maxBottomY))
  ) {
    curFontSize -= 2;
    layout = layoutAtFont(curFontSize);
  }

  ctx.font = `800 ${curFontSize}px ${FONT_STACK}`;
  const { lines, spaceW, widestLine, lineHeight, boxH } = layout;
  const drawTopY =
    anchorBottom && maxBottomY !== undefined
      ? maxBottomY - boxH
      : maxBottomY !== undefined && topY + boxH > maxBottomY
        ? Math.max(topY - 24, maxBottomY - boxH)
        : topY;
  const boxW = Math.min(maxWidth + 44, widestLine + 44);

  // Dark glass subtitle backdrop pill
  drawSubtitleBoxBackground(ctx, centerX - boxW / 2, drawTopY, boxW, boxH);

  // Render each word with crisp stroke outline + active karaoke pill highlight
  const maxInnerW = boxW - 24;
  lines.forEach((ln, lineIdx) => {
    const rawLw = ln.reduce(
      (s, it, idx) => s + ctx.measureText(it.w.word).width + (idx > 0 ? spaceW : 0),
      0,
    );
    const scaleX = rawLw > maxInnerW ? maxInnerW / rawLw : 1;
    let xCursor = centerX - (rawLw * scaleX) / 2;
    const yMid = drawTopY + 11 + lineIdx * lineHeight + lineHeight / 2;

    for (const item of ln) {
      const rawWw = ctx.measureText(item.w.word).width;
      const ww = rawWw * scaleX;
      const isActive = item.idx === activeWordIndex;

      if (isActive) {
        drawKaraokeActivePill(
          ctx,
          xCursor - 8,
          yMid - curFontSize * 0.58,
          ww + 16,
          curFontSize * 1.16,
          accent,
          activeElapsedSec,
        );
      }

      drawKaraokeWord(
        ctx,
        item.w.word,
        xCursor,
        yMid,
        ww,
        curFontSize,
        isActive ? "active" : item.idx < activeWordIndex ? "past" : "future",
      );
      xCursor += ww + spaceW * scaleX;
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
  drawCinemaWash(ctx, W, H, accent, null);

  if (isVertical) {
    // Single column centered on the canvas (X center = W / 2) and the whole content block
    // (emblem at Y=332 .. footer contact at ~Y=1202) is shifted so it is vertically centered too.
    const colLeft = 132;
    const headerW = W - colLeft * 2; // 816
    const headerCenterX = W / 2; // 540
    const lowerW = 698;
    const lowerLeft = Math.round((W - lowerW) / 2); // 191
    const lowerCenterX = headerCenterX; // 540
    const contentTopY = 332;
    const contentBottomY = 1202;
    ctx.save();
    ctx.translate(0, Math.round(H / 2 - (contentTopY + contentBottomY) / 2));

    const emblemScale = 0.98;
    drawIsAutoBrandEmblem(ctx, Math.round((W - 248 * emblemScale) / 2), contentTopY, emblemScale, accent);

    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    let coverTitlePx = shortTitle.length > 34 ? 36 : 42;
    ctx.font = `900 ${coverTitlePx}px ${FONT_STACK}`;
    const lines = wrapTextLines(ctx, shortTitle, headerW, 2);
    const coverStepY = coverTitlePx + 5;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    lines.forEach((ln, i) => {
      const ty = 390 + i * coverStepY;
      drawHaloText(ctx, ln, headerCenterX, ty);
    });

    const stageTop = 390 + Math.max(1, lines.length) * coverStepY + 10;
    drawUncroppedCinemaPhotoCard(ctx, heroSlide.sharpImg, colLeft, stageTop, headerW, Math.max(340, 894 - stageTop), 0.5, 0, 1, true);

    if (quote.priceBadgeText) {
      const priceLabel = `${quote.priceBadgeText}  •  ЛИЗИНГ`;
      fitFontSize(ctx, priceLabel, lowerW - 28, 36, 22, 900);
      drawAccentPill(ctx, lowerLeft, 906, lowerW, 66, 16, accent);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      drawHaloText(ctx, priceLabel, lowerCenterX, 939, { maxWidth: lowerW - 22, halo: 0.4 });
    }

    if (branding.showLeasingBar !== false && quote.hasPrice) {
      const barY = 982;
      const coverLeasingMaxW = lowerW - 32; // 666
      drawLeasingPill(ctx, lowerLeft, barY, lowerW, 124, 15);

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
    ctx.restore();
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
      drawAccentPill(ctx, W - 56 - pw, H - 180, pw, 86, 16, accent);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      drawHaloText(ctx, quote.priceBadgeText, W - 56 - pw / 2, H - 137, {
        maxWidth: pw - 22,
        halo: 0.4,
      });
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
