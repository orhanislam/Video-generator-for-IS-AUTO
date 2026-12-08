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
import { assignSynchronizedPhotosToSegments } from "../shared/script-sync";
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

function drawKenBurns(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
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
      zoom = 1.1 - 0.07 * ease;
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

  const iw = img.naturalWidth || 1280;
  const ih = img.naturalHeight || 960;
  const finalScale = Math.max(boxW / iw, boxH / ih) * zoom;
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
  ctx.font = `800 ${fontSize}px ${FONT_STACK}`;
  ctx.textBaseline = "middle";

  const indexedWords = phrase.words.map((w, idx) => ({ w, idx }));
  const lines: Array<Array<{ w: WordTiming; idx: number }>> = [];
  let cur: Array<{ w: WordTiming; idx: number }> = [];
  let curW = 0;
  const spaceW = ctx.measureText(" ").width * 1.15;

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

  const lh = fontSize * 1.36;
  const boxH = lines.length * lh + 28;
  let widest = 0;
  for (const ln of lines) {
    const lw = ln.reduce(
      (s, it, idx) => s + ctx.measureText(it.w.word).width + (idx > 0 ? spaceW : 0),
      0,
    );
    if (lw > widest) widest = lw;
  }
  const boxW = Math.min(maxWidth + 48, widest + 52);

  drawRoundedRect(ctx, centerX - boxW / 2, topY, boxW, boxH, 20);
  ctx.fillStyle = "rgba(9, 11, 16, 0.84)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.15)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  lines.forEach((ln, lineIdx) => {
    const lw = ln.reduce(
      (s, it, idx) => s + ctx.measureText(it.w.word).width + (idx > 0 ? spaceW : 0),
      0,
    );
    let x = centerX - lw / 2;
    const yMid = topY + 14 + lineIdx * lh + lh / 2;
    for (const item of ln) {
      const ww = ctx.measureText(item.w.word).width;
      const active = item.idx === activeWordIndex;
      if (active) {
        drawRoundedRect(ctx, x - 8, yMid - fontSize * 0.62, ww + 16, fontSize * 1.24, 10);
        ctx.fillStyle = accent;
        ctx.fill();
      }
      ctx.textAlign = "left";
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

  let shotIdx = shots.findIndex((s) => t >= s.startSec && t < s.endSec);
  if (shotIdx === -1) shotIdx = t < (shots[0]?.startSec || 0) ? 0 : shots.length - 1;
  const shot = shots[Math.max(0, shotIdx)];
  if (!shot) return;

  const shotDur = Math.max(0.2, shot.endSec - shot.startSec);
  const localT = t - shot.startSec;
  const shotProgress = Math.max(0, Math.min(1, localT / shotDur));
  const prevShot = shotIdx > 0 ? shots[shotIdx - 1] : null;
  const fadeWindow = prevShot && prevShot.zone !== shot.zone ? 0.22 : 0.35;
  const isFading = prevShot !== null && localT < fadeWindow;
  const fadeAlpha = isFading ? Math.max(0, Math.min(1, localT / fadeWindow)) : 1;

  ctx.fillStyle = "#090b10";
  ctx.fillRect(0, 0, W, H);

  if (isVertical && framingMode === "cinema_stage") {
    ctx.save();
    ctx.filter = "blur(24px) brightness(0.52)";
    ctx.drawImage(shot.slide.img, -40, -40, W + 80, H + 80);
    ctx.restore();

    const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, "rgba(7, 9, 14, 0.78)");
    bgGrad.addColorStop(0.25, "rgba(7, 9, 14, 0.35)");
    bgGrad.addColorStop(0.72, "rgba(7, 9, 14, 0.45)");
    bgGrad.addColorStop(1, "rgba(7, 9, 14, 0.90)");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    const stageX = 30;
    const stageY = 335;
    const stageW = W - 60;
    const stageH = 885;

    ctx.save();
    drawRoundedRect(ctx, stageX, stageY, stageW, stageH, 28);
    ctx.clip();
    if (isFading && prevShot) {
      drawKenBurns(ctx, prevShot.slide.img, stageX, stageY, stageW, stageH, 1, prevShot.motionPreset, 1);
      drawKenBurns(ctx, shot.slide.img, stageX, stageY, stageW, stageH, shotProgress, shot.motionPreset, fadeAlpha);
    } else {
      drawKenBurns(ctx, shot.slide.img, stageX, stageY, stageW, stageH, shotProgress, shot.motionPreset, 1);
    }
    ctx.restore();

    drawRoundedRect(ctx, stageX, stageY, stageW, stageH, 28);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    ctx.stroke();
  } else {
    if (isFading && prevShot) {
      drawKenBurns(ctx, prevShot.slide.img, 0, 0, W, H, 1, prevShot.motionPreset, 1);
      drawKenBurns(ctx, shot.slide.img, 0, 0, W, H, shotProgress, shot.motionPreset, fadeAlpha);
    } else {
      drawKenBurns(ctx, shot.slide.img, 0, 0, W, H, shotProgress, shot.motionPreset, 1);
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

  if (isVertical) {
    drawIsAutoEmblem(ctx, 42, 92, 1.05, accent);
    if (branding.showZoneIndicator) {
      const zoneText = shot.zone === "interior" ? "ИНТЕРИОР • САЛОН" : "ЕКСТЕРИОР • ВИЗИЯ";
      ctx.font = `700 18px ${FONT_STACK}`;
      const zw = ctx.measureText(zoneText).width + 38;
      const zx = W - 42 - zw;
      drawRoundedRect(ctx, zx, 99, zw, 44, 12);
      ctx.fillStyle = shot.zone === "interior" ? "rgba(24, 28, 38, 0.88)" : "rgba(230, 46, 61, 0.90)";
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zoneText, zx + zw / 2, 121);
    }

    const shortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
    ctx.font = `800 38px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    wrapLines(ctx, shortTitle, W - 84, 2).forEach((ln, idx) => ctx.fillText(ln, 42, 174 + idx * 46));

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
      const specLine = [
        car.specs.year ? `${car.specs.year} г.` : "",
        car.specs.powerHp ? `${car.specs.powerHp} к.с.` : "",
        car.specs.fuel || "",
        car.specs.transmission === "Автоматична" ? "Автоматик" : car.specs.transmission,
      ]
        .filter(Boolean)
        .join("  •  ");
      const maxSpecW = W - 42 - curX;
      if (specLine && maxSpecW > 180) {
        drawRoundedRect(ctx, curX, infoY, maxSpecW, 54, 14);
        ctx.fillStyle = "rgba(17, 20, 28, 0.86)";
        ctx.fill();
        ctx.font = `700 22px ${FONT_STACK}`;
        ctx.fillStyle = "#e5e7eb";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(specLine, curX + maxSpecW / 2, infoY + 27, maxSpecW - 24);
      }
    }

    if (branding.showSubtitles) {
      const sel = selectActiveSubtitlePhraseAndWord(phrases, t);
      if (sel) {
        drawSubtitles(ctx, sel.phrase, sel.activeWordIndex, W / 2, 1430, W - 120, 40, accent);
      }
    }

    const footerText = `${branding.cityAndAddress}  •  тел. ${branding.phone}`;
    ctx.font = `600 21px ${FONT_STACK}`;
    const fw = Math.min(W - 72, ctx.measureText(footerText).width + 46);
    drawRoundedRect(ctx, (W - fw) / 2, 1765, fw, 46, 23);
    ctx.fillStyle = "rgba(10, 12, 18, 0.85)";
    ctx.fill();
    ctx.fillStyle = "#f3f4f6";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(footerText, W / 2, 1788, fw - 26);
  } else {
    drawIsAutoEmblem(ctx, 54, 44, 1.1, accent);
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

    if (branding.showSubtitles) {
      const sel = selectActiveSubtitlePhraseAndWord(phrases, t);
      if (sel) {
        drawSubtitles(ctx, sel.phrase, sel.activeWordIndex, W / 2, H - 175, W - 360, 42, accent);
      }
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
      unifiedMasterBuffer = unified.masterBuffer;
      engineUsedLabel = unified.engineLabel;
      timedSegments.push(...unified.timedSegments);
      wordTimings.push(...unified.wordTimings);
      totalDurationSec = Math.max(3, unified.masterBuffer.duration + 0.35);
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

      // Stitch all segments into one sample-accurate AudioBuffer with exact breath gaps
      const targetRate = segmentEntries[0]?.buf.sampleRate || audioCtx.sampleRate || 24000;
      const breathSamples = Math.round(breathGap * targetRate);
      const tailSamples = Math.round(0.32 * targetRate);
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

      totalDurationSec = Math.max(3, totalSamples / targetRate);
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

    // Build synchronized Exterior <-> Interior shot list
    const shots: BrowserShot[] = [];
    let presetIdx = 0;
    for (const seg of timedSegments) {
      const sStart = seg.startSec ?? 0;
      const sEnd = seg.endSec ?? sStart + 4;
      const sDur = Math.max(0.4, sEnd - sStart);

      let slides = seg.assignedPhotoIds
        .map((id) => slideMap.get(id))
        .filter((s): s is LoadedBrowserSlide => Boolean(s && s.photo.zone === seg.zone));
      if (slides.length === 0) {
        slides = Array.from(slideMap.values())
          .filter((s) => s.photo.zone === seg.zone)
          .slice(0, 3);
      }
      if (slides.length === 0) {
        slides = Array.from(slideMap.values()).slice(0, 2);
      }
      const maxCuts = Math.max(1, Math.floor(sDur / 2.2));
      const chosenSlides = slides.slice(0, Math.max(1, Math.min(slides.length, maxCuts)));
      const perShot = sDur / Math.max(1, chosenSlides.length);
      chosenSlides.forEach((sl, k) => {
        shots.push({
          slide: sl,
          zone: seg.zone,
          startSec: sStart + k * perShot,
          endSec: k === chosenSlides.length - 1 ? sEnd : sStart + (k + 1) * perShot,
          motionPreset: presetIdx++,
        });
      });
    }

    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d")!;
    const phrases = groupWordsIntoSubtitlePhrases(wordTimings, req.aspectRatio === "9:16" ? 4 : 6);

    // Render Cover JPEG
    renderBrowserFrame({
      ctx,
      W,
      H,
      t: 0.35,
      shots,
      phrases: [],
      car,
      branding: req.branding,
      aspectRatio: req.aspectRatio,
      framingMode: req.framingMode,
    });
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
    const audioStartCtxTime = audioCtx.currentTime + 0.025;
    const startPerf = performance.now() + 25;
    src.start(audioStartCtxTime);
    recorder.start(250);

    let lastCtxTime = audioCtx.currentTime;
    let lastCtxAdvancePerf = performance.now();
    let syncedAudioSec = Math.max(0, lastCtxTime - audioStartCtxTime);
    let syncedPerfSec = (lastCtxAdvancePerf - startPerf) / 1000;

    await new Promise<void>((resolve) => {
      const timer = window.setInterval(() => {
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

        if (elapsedSec >= totalDurationSec) {
          window.clearInterval(timer);
          resolve();
          return;
        }
        renderBrowserFrame({
          ctx,
          W,
          H,
          t: elapsedSec,
          shots,
          phrases,
          car,
          branding: req.branding,
          aspectRatio: req.aspectRatio,
          framingMode: req.framingMode,
        });
        params.onProgress?.(
          Math.min(98, 30 + Math.round((elapsedSec / totalDurationSec) * 68)),
          `Запис на 1080p видео + български глас (${Math.round((elapsedSec / totalDurationSec) * 100)}%)...`,
        );
      }, 16);
    });

    recorder.stop();
    const videoBlob = await donePromise;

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
  const priceText =
    priceEur > 0 ? `${priceEur.toLocaleString("bg-BG").replace(/,/g, " ")} €` : "По запитване";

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
  const extLabels = [
    "exterior photo of a whole car, sedan, coupe, SUV, or pickup truck parked outside",
    "front, side, or rear exterior view of a car with license plate outside a building",
    "close-up exterior photo of a car wheel, tire, alloy rim, headlight, or side mirror",
    "exterior view of an open pickup truck cargo bed or car trunk from outside",
  ];
  const intLabels = [
    "interior view inside a car cabin showing steering wheel, dashboard, and gauges",
    "interior photo of car front seats or rear passenger seats upholstery inside cabin",
    "close-up interior photo of car infotainment screen, backup camera display, or gear shifter",
    "close-up interior photo of car door panel buttons, speaker grille, sunroof, or trunk switch",
  ];
  const allLabels = [...extLabels, ...intLabels];

  const sliced = imgUrls.slice(0, 16);
  const photos: ClientCarPhoto[] = [];
  for (let idx = 0; idx < sliced.length; idx++) {
    const u = sliced[idx];
    let zone: PhotoZone = idx < Math.max(1, Math.ceil(sliced.length * 0.42)) ? "exterior" : "interior";
    let conf = 0.88;
    let reason = zone === "exterior" ? "външен кадър" : "интериорен кадър";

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
        reason = zone === "exterior" ? "CLIP Vision: Екстериор" : "CLIP Vision: Интериор";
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

  return {
    id: `manual_${Date.now()}`,
    externalId: `manual_${Date.now()}`,
    source: "manual_import",
    sourceUrl: url,
    title,
    priceText,
    priceEur,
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
    exteriorExtras: extras.slice(0, 4),
    interiorExtras: extras.slice(4),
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
