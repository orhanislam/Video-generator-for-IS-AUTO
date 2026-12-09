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
  hasMp4ValidVideoAndAudioConfigs,
} from "../shared/webcodecs-audio-mux-guard";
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
    for (const chunk of sampleChunks.slice(0, 16)) {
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
    await decoder.flush();
    return !decErr && decodedFrames > 0 && maxPeak > 0.001;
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
      const muxer = new Mp4Muxer({
        target,
        video: {
          codec: "avc",
          width: W,
          height: H,
          frameRate: fps,
        },
        audio: {
          codec: "aac",
          numberOfChannels: opts.audioChannels,
          sampleRate: opts.audioSampleRate,
        },
        fastStart: "in-memory",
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
          sanitized.durationUs,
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
        if (probeAudioChunks.length < 16) {
          probeAudioChunks.push({
            data: new Uint8Array(sanitized.data),
            type: sanitized.type,
            timestampUs: sanitized.timestampUs,
            durationUs: sanitized.durationUs,
          });
        }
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
        if (probeAudioChunks.length < 16) {
          probeAudioChunks.push({
            data: new Uint8Array(sanitized.data),
            type: sanitized.type,
            timestampUs: sanitized.timestampUs,
            durationUs: sanitized.durationUs,
          });
        }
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
        videoEncoder.encode(vf, { keyFrame: f === 0 || f % (fps * 2) === 0 });
        vf.close();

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
          audioEncoder.encode(audioData);
          audioData.close();
          audioCursor += len;
        }

        if (f % 10 === 0 || f === totalFrames - 1 || videoEncoder.encodeQueueSize > 8) {
          onProgress?.(
            Math.min(97, 30 + Math.round(((f + 1) / totalFrames) * 67)),
            `Offline 1080p HD кодиране (${Math.round(((f + 1) / totalFrames) * 100)}%)...`,
          );
          while (
            (videoEncoder.encodeQueueSize > 8 || audioEncoder.encodeQueueSize > 12) &&
            !encoderError
          ) {
            await new Promise((r) => setTimeout(r, 4));
          }
          if (f % 15 === 0) {
            await new Promise((r) => setTimeout(r, 0));
          }
        }
      }

      await Promise.all([videoEncoder.flush(), audioEncoder.flush()]);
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
        const audioDecodable = await verifyEncodedAudioChunksDecodable(
          firstAudioDecoderConfig,
          probeAudioChunks,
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
    } catch {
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
  for (const cand of aacCandidates) {
    const baseConfig: AudioEncoderConfig = {
      codec: "mp4a.40.2",
      numberOfChannels: cand.channels,
      sampleRate: cand.rate,
      bitrate: 128_000,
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

  if (supportedAacConfigs.length > 0) {
    const h264Codecs = [
      "avc1.42e029",
      "avc1.420029",
      "avc1.42e02a",
      "avc1.4d4029",
      "avc1.4d402a",
      "avc1.640029",
      "avc1.64002a",
      "avc1.42e028",
      "avc1.640028",
    ];
    const supportedH264Configs: VideoEncoderConfig[] = [];
    for (const codec of h264Codecs) {
      const videoConfig: VideoEncoderConfig = {
        codec,
        width: W,
        height: H,
        bitrate: 8_000_000,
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
        } catch {}
      }
    } catch {}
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
      audioCtx,
    });

    const FPS = 30;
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
    if (shots.length > 0) {
      shots[shots.length - 1].endSec = exactDurationSec;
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

    // Primary offline WebCodecs encoder (true H.264/MP4 or VP9/WebM, zero real-time jitter)
    let videoBlob: Blob | null = await encodeBrowserVideoWithWebCodecs({
      canvas,
      ctx,
      audioCtx,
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
      onProgress: params.onProgress,
    });

    if (!videoBlob) {
      // Fallback: Mux 30fps Canvas stream + single sample-locked Real Bulgarian TTS Audio stream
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

    // Render clean closing frame & stop MediaRecorder immediately without post-speech tail padding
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
      recorder.requestData();
    } catch {}

    recorder.stop();
    videoBlob = await donePromise;
    try {
      videoStream.getTracks().forEach((tr) => tr.stop());
      dest.stream.getTracks().forEach((tr) => tr.stop());
    } catch {}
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
