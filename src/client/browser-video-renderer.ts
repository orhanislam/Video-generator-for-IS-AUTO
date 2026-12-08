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
  alignAcousticPcmToSpokenTokens,
  buildDisplayToSpokenMapForSegments,
  groupWordsIntoSubtitlePhrases,
  projectSpokenTimingsToDisplaySegments,
  selectActiveSubtitlePhraseAndWord,
  type PrebundledTtsEntry,
  type SubtitlePhraseGroup,
} from "../shared/acoustic-subtitle-aligner";
import { calculateCarLeasingQuote } from "../shared/leasing-calculator";
import {
  assignSynchronizedPhotosToSegments,
  buildClauseSyncedShotTimeline,
  categorizeExtras,
} from "../shared/script-sync";
import {
  CLIP_EXT_FEATURE_DEFS,
  CLIP_INT_FEATURE_DEFS,
  formatShortZoneBadge,
  PHOTO_SHOT_LABELS_BG,
} from "../shared/photo-shot-tags";
import type { ClientCarListing, ClientCarPhoto } from "./api";

const FONT_STACK = '"Manrope", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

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
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => {
      // Retry without crossOrigin if external host lacks CORS
      const img2 = new Image();
      img2.onload = () => resolve(img2);
      img2.onerror = (e) => reject(e);
      img2.src = src;
    };
    img.src = src;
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
): void {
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
}

function drawBlurredAmbientBackdrop(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  W: number,
  H: number,
  alpha = 1,
): void {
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
  ctx.drawImage(img, dx, dy, drawW, drawH);
  ctx.restore();

  drawRoundedRect(ctx, dx, dy, drawW, drawH, 24);
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
  ctx.stroke();
  ctx.restore();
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
): void {
  ctx.save();
  ctx.font = `900 ${fontSize}px ${FONT_STACK}`;
  ctx.textBaseline = "middle";

  const indexedWords = phrase.words.map((w, idx) => ({ w, idx }));
  const lines: Array<Array<{ w: WordTiming; idx: number }>> = [];
  let cur: Array<{ w: WordTiming; idx: number }> = [];
  let curW = 0;
  const spaceW = ctx.measureText(" ").width * 1.18;

  for (const item of indexedWords) {
    const ww = ctx.measureText(item.w.word).width;
    if (cur.length > 0 && curW + spaceW + ww > maxWidth) {
      lines.push(cur);
      cur = [item];
      curW = ww;
    } else {
      cur.push(item);
      curW += (cur.length > 1 ? spaceW : 0) + ww;
    }
  }
  if (cur.length > 0) lines.push(cur);

  const lh = fontSize * 1.32;
  const boxH = lines.length * lh + 30;
  let widest = 0;
  for (const ln of lines) {
    const lw = ln.reduce(
      (s, it, idx) => s + ctx.measureText(it.w.word).width + (idx > 0 ? spaceW : 0),
      0,
    );
    if (lw > widest) widest = lw;
  }
  const boxW = Math.min(maxWidth + 52, widest + 56);

  drawRoundedRect(ctx, centerX - boxW / 2, topY, boxW, boxH, 22);
  ctx.fillStyle = "rgba(8, 10, 15, 0.88)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.20)";
  ctx.lineWidth = 2;
  ctx.stroke();

  const outlineW = Math.max(4, Math.round(fontSize * 0.14));

  lines.forEach((ln, lineIdx) => {
    const lw = ln.reduce(
      (s, it, idx) => s + ctx.measureText(it.w.word).width + (idx > 0 ? spaceW : 0),
      0,
    );
    let x = centerX - lw / 2;
    const yMid = topY + 15 + lineIdx * lh + lh / 2;
    for (const item of ln) {
      const ww = ctx.measureText(item.w.word).width;
      const active = item.idx === activeWordIndex;
      if (active) {
        drawRoundedRect(ctx, x - 9, yMid - fontSize * 0.62, ww + 18, fontSize * 1.24, 12);
        ctx.fillStyle = accent;
        ctx.fill();
      }
      ctx.textAlign = "left";
      ctx.strokeStyle = "rgba(0, 0, 0, 0.92)";
      ctx.lineWidth = outlineW;
      ctx.lineJoin = "round";
      ctx.strokeText(item.w.word, x, yMid);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(item.w.word, x, yMid);
      x += ww + spaceW;
    }
  });

  ctx.restore();
}

function renderBrowserFrame(params: {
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

  let shotIdx = shots.findIndex((s) => t >= s.startSec && t < s.endSec);
  if (shotIdx === -1) shotIdx = t < (shots[0]?.startSec || 0) ? 0 : shots.length - 1;
  const shot = shots[Math.max(0, shotIdx)];
  if (!shot) return;

  const shotDur = Math.max(0.2, shot.endSec - shot.startSec);
  const localT = t - shot.startSec;
  const shotProgress = Math.max(0, Math.min(1, localT / shotDur));
  const prevShot = shotIdx > 0 ? shots[shotIdx - 1] : null;
  const fadeWindow = prevShot && prevShot.zone !== shot.zone ? 0.22 : 0.34;
  const isFading = prevShot !== null && localT < fadeWindow;
  const fadeAlpha = isFading ? Math.max(0, Math.min(1, localT / fadeWindow)) : 1;

  ctx.fillStyle = "#090b10";
  ctx.fillRect(0, 0, W, H);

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

  const zoneTagText = formatShortZoneBadge(shot.zone, shot.slide.photo.shotTag);
  const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();

  if (isVertical) {
    // 100% TikTok Zoom-Safe Zone (~12-15% phone overscan):
    // - Header x=88..992, y>=246 (clears search bar + left/right zoom crop)
    // - Car Stage & Lower HUD x=88..884, y<=1395 (clears inward right buttons x>=888 & bottom caption y>=1440)
    const headerLeft = 88;
    const headerRight = 992;
    const headerW = headerRight - headerLeft; // 904 px

    drawIsAutoEmblem(ctx, headerLeft, 246, 1.12, accent);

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
    const titleLines = wrapLines(ctx, shortTitle, headerW, 2);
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
    const areaW = framingMode === "full_bleed_pan" ? 804 : 800;
    const areaH = Math.max(430, 1002 - stageTopY);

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
        drawSubtitles(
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
    // 16:9 Horizontal Widescreen (1920 x 1080)
    drawIsAutoEmblem(ctx, 48, 28, 1.12, accent);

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
        drawSubtitles(ctx, sel.phrase, sel.activeWordIndex, W / 2, 890, W - 340, 44, accent);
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

  drawBlurredAmbientBackdrop(ctx, heroSlide.img, W, H, 1);
  ctx.fillStyle = "rgba(8, 10, 15, 0.64)";
  ctx.fillRect(0, 0, W, H);

  if (isVertical) {
    // Everything positioned inside TikTok zoom-safe zone: header x=88..992, stage/cards x=88..884
    const headerLeft = 88;
    const headerW = 904;

    drawIsAutoEmblem(ctx, headerLeft, 246, 1.14, accent);

    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    ctx.font = `800 40px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const lines = wrapLines(ctx, shortTitle, headerW, 2);
    lines.forEach((ln, i) => ctx.fillText(ln, headerLeft, 314 + i * 46));

    const stageTop = 314 + Math.max(1, lines.length) * 46 + 14;
    drawUncroppedCinemaPhotoCard(ctx, heroSlide.img, 88, stageTop, 800, 1012 - stageTop, 0.5, 0, 1, true);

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
    drawIsAutoEmblem(ctx, 56, 38, 1.18, accent);
    drawUncroppedCinemaPhotoCard(ctx, heroSlide.img, 180, 118, W - 360, 720, 0.5, 0, 1, true);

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
}

import {
  synthesizeBrowserBulgarianAudio,
  synthesizeUnifiedGeminiStudioBrowserAudio,
} from "./browser-tts";

async function resampleAudioBufferMono(
  buf: AudioBuffer,
  targetRate: number,
): Promise<Float32Array> {
  if (buf.sampleRate === targetRate || typeof OfflineAudioContext === "undefined") {
    return buf.getChannelData(0);
  }
  const targetLen = Math.max(1, Math.ceil(buf.duration * targetRate));
  const offCtx = new OfflineAudioContext(1, targetLen, targetRate);
  const src = offCtx.createBufferSource();
  src.buffer = buf;
  src.connect(offCtx.destination);
  src.start(0);
  const rendered = await offCtx.startRendering();
  return rendered.getChannelData(0);
}

function appendSilenceTailToAudioBuffer(
  audioCtx: AudioContext,
  buf: AudioBuffer,
  tailSec = 0.75,
): AudioBuffer {
  const rate = buf.sampleRate || audioCtx.sampleRate || 24000;
  const tailSamples = Math.max(1, Math.round(tailSec * rate));
  const channels = Math.max(1, buf.numberOfChannels);
  const out = audioCtx.createBuffer(channels, buf.length + tailSamples, rate);
  for (let ch = 0; ch < channels; ch++) {
    out.getChannelData(ch).set(buf.getChannelData(ch), 0);
  }
  return out;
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
  onProgress?: (pct: number, stage: string) => void;
}): Promise<{ job: RenderedVideoJob; videoBlob: Blob; coverBlob: Blob }> {
  const { car, req, caption } = params;
  const W = req.aspectRatio === "9:16" ? 1080 : 1920;
  const H = req.aspectRatio === "9:16" ? 1920 : 1080;
  const syncedSegments = assignSynchronizedPhotosToSegments(car, req.segments);

  // Unlock AudioContext immediately inside the click gesture and keep it alive during async TTS network calls
  const audioCtx = new AudioContext();
  let keepAliveOsc: OscillatorNode | null = null;
  let wakeLockSentinel: { release?: () => Promise<void> } | null = null;
  try {
    await audioCtx.resume().catch(() => {});
    const zeroGain = audioCtx.createGain();
    zeroGain.gain.value = 0.00001;
    keepAliveOsc = audioCtx.createOscillator();
    keepAliveOsc.frequency.value = 20;
    keepAliveOsc.connect(zeroGain);
    zeroGain.connect(audioCtx.destination);
    keepAliveOsc.start();
  } catch {}
  try {
    const navAny = navigator as unknown as {
      wakeLock?: { request?: (kind: "screen") => Promise<{ release?: () => Promise<void> }> };
    };
    if (navAny?.wakeLock?.request) {
      wakeLockSentinel = await navAny.wakeLock.request("screen");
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

    const timedSegments: ScriptSegment[] = [];
    const wordTimings: WordTiming[] = [];
    let unifiedMasterBuffer: AudioBuffer;
    let engineUsedLabel = "Борислав Neural БГ";
    const breathGap = 0.16;
    let totalDurationSec = 10;

    if (req.ttsEngine === "gemini_studio" || req.ttsEngine === "elevenlabs") {
      const unified = await synthesizeUnifiedGeminiStudioBrowserAudio({
        segments: syncedSegments,
        engine: req.ttsEngine,
        geminiKey: params.geminiKey || "",
        geminiVoiceName: req.voiceName || params.geminiVoiceName,
        elevenLabsKey: params.elevenLabsKey || "",
        elevenLabsVoiceId: req.voiceName || params.elevenLabsVoiceId,
        audioCtx,
      });
      unifiedMasterBuffer = appendSilenceTailToAudioBuffer(audioCtx, unified.masterBuffer, 0.75);
      engineUsedLabel = unified.engineLabel;
      timedSegments.push(...unified.timedSegments);
      if (timedSegments.length > 0) {
        const lastIdx = timedSegments.length - 1;
        const last = timedSegments[lastIdx];
        timedSegments[lastIdx] = {
          ...last,
          endSec: Number(unifiedMasterBuffer.duration.toFixed(3)),
          durationSec: Number((unifiedMasterBuffer.duration - (last.startSec ?? 0)).toFixed(3)),
        };
      }
      wordTimings.push(...unified.wordTimings);
      totalDurationSec = Math.max(3, unifiedMasterBuffer.duration);
    } else {
      const segmentEntries: Array<{
        seg: ScriptSegment;
        buf: AudioBuffer;
        nativeSpokenWords?: import("../shared/acoustic-subtitle-aligner").RawSpokenWordTiming[];
      }> = [];

      for (let i = 0; i < syncedSegments.length; i++) {
        const seg = syncedSegments[i];
        const ttsRes = await synthesizeBrowserBulgarianAudio({
          text: seg.text,
          engine: req.ttsEngine,
          prebundledTtsMap: params.prebundledTtsMap,
          googleCloudKey: params.googleCloudKey,
          geminiKey: params.geminiKey,
          geminiVoiceName: req.voiceName || params.geminiVoiceName,
          elevenLabsKey: params.elevenLabsKey,
          elevenLabsVoiceId: req.voiceName || params.elevenLabsVoiceId,
        });
        engineUsedLabel = ttsRes.engineLabel;
        const decoded = await audioCtx.decodeAudioData(ttsRes.arrayBuffer.slice(0));
        segmentEntries.push({
          seg,
          buf: decoded,
          nativeSpokenWords: ttsRes.nativeSpokenWords,
        });
      }

      // Stitch all segments into one sample-accurate AudioBuffer with exact breath gaps + 0.75s outro tail
      const targetRate = segmentEntries[0]?.buf.sampleRate || audioCtx.sampleRate || 24000;
      const breathSamples = Math.round(breathGap * targetRate);
      const tailSamples = Math.round(0.75 * targetRate);
      const monoChunks: Float32Array[] = [];
      for (const entry of segmentEntries) {
        monoChunks.push(await resampleAudioBufferMono(entry.buf, targetRate));
      }

      const totalSamples =
        monoChunks.reduce((s, c) => s + c.length, 0) +
        Math.max(0, monoChunks.length - 1) * breathSamples +
        tailSamples;

      unifiedMasterBuffer = audioCtx.createBuffer(1, Math.max(1, totalSamples), targetRate);
      const masterChannel = unifiedMasterBuffer.getChannelData(0);

      let cursorSample = 0;
      for (let idx = 0; idx < segmentEntries.length; idx++) {
        const { seg, nativeSpokenWords } = segmentEntries[idx];
        const chunkPcm = monoChunks[idx];
        const segStartSec = cursorSample / targetRate;
        const speechDurSec = chunkPcm.length / targetRate;

        masterChannel.set(chunkPcm, cursorSample);

        const segDisplayMap = buildDisplayToSpokenMapForSegments([seg]);
        const expectedCount = segDisplayMap.flatSpokenTokens.length;
        const hasNative =
          Boolean(nativeSpokenWords) &&
          nativeSpokenWords!.length >= Math.max(2, Math.floor(expectedCount * 0.65));

        const spokenLocal = hasNative
          ? nativeSpokenWords!
          : alignAcousticPcmToSpokenTokens(chunkPcm, targetRate, segDisplayMap.flatSpokenTokens);

        const projected = projectSpokenTimingsToDisplaySegments({
          segments: [seg],
          displayMap: segDisplayMap,
          spokenTimings: spokenLocal,
          isExternalNative: hasNative,
          totalAudioDurSec: speechDurSec,
        });

        const isLast = idx === segmentEntries.length - 1;
        const pauseSec = isLast ? tailSamples / targetRate : breathSamples / targetRate;
        const segEndSec = segStartSec + speechDurSec + pauseSec;

        timedSegments.push({
          ...seg,
          order: idx,
          startSec: Number(segStartSec.toFixed(3)),
          endSec: Number(segEndSec.toFixed(3)),
          durationSec: Number((segEndSec - segStartSec).toFixed(3)),
        });

        for (const w of projected.wordTimings) {
          wordTimings.push({
            ...w,
            start: Number((segStartSec + w.start).toFixed(3)),
            end: Number((segStartSec + w.end).toFixed(3)),
          });
        }

        cursorSample += chunkPcm.length + (isLast ? tailSamples : breathSamples);
      }

      totalDurationSec = Math.max(3, unifiedMasterBuffer.duration);
    }

    params.onProgress?.(28, "Зареждане на HD външни и вътрешни снимки...");

    const activePhotos = car.photos.filter((p) => !p.excluded);
    const slideMap = new Map<string, LoadedBrowserSlide>();
    for (const p of activePhotos) {
      try {
        const img = await loadHtmlImage(p.localPreviewUrl || p.url);
        slideMap.set(p.id, { photo: p, img });
      } catch {}
    }

    // Build clause-level & feature-matched Exterior <-> Interior shot timeline locked to wordTimings
    const syncedSlots = buildClauseSyncedShotTimeline(car, timedSegments, wordTimings);
    const shots: BrowserShot[] = [];
    let presetIdx = 0;
    for (const slot of syncedSlots) {
      const sl = slideMap.get(slot.photoId);
      if (!sl) continue;
      shots.push({
        slide: sl,
        zone: slot.zone,
        startSec: slot.startSec,
        endSec: slot.endSec,
        motionPreset: presetIdx++,
      });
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
    const coverBlob: Blob = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b || new Blob()), "image/jpeg", 0.92),
    );

    if (audioCtx.state !== "running") {
      await audioCtx.resume().catch(() => {});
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

    // Mux 30fps Canvas stream + single sample-locked Real Bulgarian TTS Audio stream
    const videoStream = canvas.captureStream(30);
    const dest = audioCtx.createMediaStreamDestination();
    const src = audioCtx.createBufferSource();
    src.buffer = unifiedMasterBuffer;
    src.connect(dest);

    const combined = new MediaStream([
      ...videoStream.getVideoTracks(),
      ...dest.stream.getAudioTracks(),
    ]);

    const mimeCandidates = [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/mp4",
      "video/webm;codecs=vp9,opus",
      "video/webm",
    ];
    const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || "";

    const recorder = new MediaRecorder(combined, {
      ...(chosenMime ? { mimeType: chosenMime } : {}),
      videoBitsPerSecond: 8_000_000,
    });

    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const donePromise = new Promise<Blob>((resolve) => {
      recorder.onstop = () => {
        resolve(new Blob(chunks, { type: chosenMime || "video/webm" }));
      };
    });

    // Start MediaRecorder & schedule audio simultaneously against the WebAudio hardware sample clock
    if (audioCtx.state !== "running") {
      await audioCtx.resume().catch(() => {});
    }
    const audioStartCtxTime = audioCtx.currentTime + 0.025;
    const startPerf = performance.now() + 25;
    let audioEnded = false;
    src.onended = () => {
      audioEnded = true;
    };
    src.start(audioStartCtxTime);
    recorder.start(250);

    let lastCtxTime = audioCtx.currentTime;
    let lastCtxAdvancePerf = performance.now();
    let syncedAudioSec = Math.max(0, lastCtxTime - audioStartCtxTime);
    let syncedPerfSec = (lastCtxAdvancePerf - startPerf) / 1000;

    await new Promise<void>((resolve) => {
      const timer = window.setInterval(() => {
        if (audioCtx.state === "suspended") {
          void audioCtx.resume().catch(() => {});
        }
        const nowPerf = performance.now();
        const ctxNow = audioCtx.currentTime;
        if (ctxNow > lastCtxTime + 0.0005) {
          lastCtxTime = ctxNow;
          lastCtxAdvancePerf = nowPerf;
          syncedAudioSec = ctxNow - audioStartCtxTime;
          syncedPerfSec = (nowPerf - startPerf) / 1000;
        }

        const perfElapsedSec = (nowPerf - startPerf) / 1000;
        const elapsedSec = Math.max(
          0,
          nowPerf - lastCtxAdvancePerf < 150
            ? ctxNow - audioStartCtxTime
            : syncedAudioSec + (perfElapsedSec - syncedPerfSec),
        );

        const doneByAudio = audioEnded && elapsedSec >= totalDurationSec - 0.05;
        const emergencyTimeout = perfElapsedSec >= totalDurationSec + 8;
        if (doneByAudio || emergencyTimeout) {
          window.clearInterval(timer);
          resolve();
          return;
        }

        const renderT = Math.min(totalDurationSec, elapsedSec);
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
          Math.min(98, 30 + Math.round((renderT / totalDurationSec) * 68)),
          `Запис на 1080p видео + български глас (${Math.round((renderT / totalDurationSec) * 100)}%)...`,
        );
      }, 16);
    });

    // Render clean closing frame & flush MediaRecorder encoder queue before stopping
    renderBrowserFrame({
      ctx,
      W,
      H,
      t: totalDurationSec,
      shots,
      phrases,
      car,
      branding: req.branding,
      aspectRatio: req.aspectRatio,
      framingMode: req.framingMode,
    });
    params.onProgress?.(98, "Финализиране и запис на последните кадри...");
    try {
      recorder.requestData();
    } catch {}
    await new Promise((r) => setTimeout(r, 240));

    recorder.stop();
    const videoBlob = await donePromise;
    try {
      videoStream.getTracks().forEach((tr) => tr.stop());
      dest.stream.getTracks().forEach((tr) => tr.stop());
    } catch {}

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
      durationSec: Number(totalDurationSec.toFixed(2)),
      videoUrl,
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
    await audioCtx.close().catch(() => {});
  }
}

let browserClipPromise: Promise<any> | null = null;

async function getBrowserClipClassifier(): Promise<any | null> {
  if (!browserClipPromise) {
    browserClipPromise = (async () => {
      try {
        const { pipeline, env } = await import("@huggingface/transformers");
        env.allowLocalModels = false;
        return await pipeline("zero-shot-image-classification", "Xenova/clip-vit-base-patch32", {
          dtype: "q8",
        });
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
      : /с\s*ддс|вкл\.?\s*ддс/i.test(fullText)
        ? "С ДДС"
        : "Освободен от ДДС";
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
      shotTag: "ext_front_hero",
      shotLabelBg: "Екстериор • Отпред",
    },
    {
      label: "side profile exterior view of a whole car showing doors and silhouette outdoors",
      zone: "exterior",
      shotTag: "ext_side_profile",
      shotLabelBg: "Екстериор • Профил",
    },
    {
      label: "rear exterior view of a car showing taillights, trunk, and bumper outdoors",
      zone: "exterior",
      shotTag: "ext_rear",
      shotLabelBg: "Екстериор • Отзад",
    },
    {
      label: "close-up exterior photo of a car alloy wheel, tire, headlight, or side mirror",
      zone: "exterior",
      shotTag: "ext_detail",
      shotLabelBg: "Екстериор • Детайл",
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
      shotLabelBg: "Интериор • Мултимедия",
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
      shotTag: "int_detail",
      shotLabelBg: "Интериор • Детайли",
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
    let shotTag: PhotoShotTag = zone === "exterior" ? "ext_front_hero" : "int_cockpit";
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
        for (const p of preds) {
          if (extLabels.includes(p.label)) extS += p.score;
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
        const bestFeat = featPreds[0] ? featByLabel.get(featPreds[0].label) : undefined;
        if (bestFeat) {
          shotTag = bestFeat.shotTag;
          shotLabelBg = PHOTO_SHOT_LABELS_BG[shotTag];
          reason = bestFeat.reasonBg;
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
    vatNote,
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
    dealerAddress: "гр. Варна, Бизнес Парк Варна, сграда B6",
    dealerPhone: "0899 266 666",
    photos,
    isOutdoorDaylight: true,
    outdoorConfidence: 0.9,
    outdoorSummary: "Снимана навън (CLIP Vision анализ)",
    carSignature: `sig_manual_${title.slice(0, 20)}_${priceEur}`,
    scannedAt: Date.now(),
  };
}
