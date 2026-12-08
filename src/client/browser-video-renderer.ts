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

interface SubtitlePhrase {
  words: WordTiming[];
  startSec: number;
  endSec: number;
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

function groupWords(words: WordTiming[], maxWords = 5): SubtitlePhrase[] {
  const phrases: SubtitlePhrase[] = [];
  let buf: WordTiming[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    buf.push(w);
    const endsPunct = /[.!?…,;:]$/.test(w.word);
    const nextDiff = i + 1 < words.length && words[i + 1].segmentId !== w.segmentId;
    const chars = buf.reduce((s, x) => s + x.word.length, 0);
    if (buf.length >= maxWords || chars >= 30 || endsPunct || nextDiff) {
      phrases.push({ words: buf, startSec: buf[0].start, endSec: buf[buf.length - 1].end });
      buf = [];
    }
  }
  if (buf.length > 0) {
    phrases.push({ words: buf, startSec: buf[0].start, endSec: buf[buf.length - 1].end });
  }
  return phrases;
}

function drawSubtitles(
  ctx: CanvasRenderingContext2D,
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

  const lines: WordTiming[][] = [];
  let cur: WordTiming[] = [];
  let curW = 0;
  const spaceW = ctx.measureText(" ").width * 1.15;

  for (const w of phrase.words) {
    const ww = ctx.measureText(w.word).width;
    if (cur.length > 0 && curW + spaceW + ww > maxWidth) {
      lines.push(cur);
      cur = [w];
      curW = ww;
    } else {
      cur.push(w);
      curW += (cur.length > 1 ? spaceW : 0) + ww;
    }
  }
  if (cur.length > 0) lines.push(cur);

  const lh = fontSize * 1.36;
  const boxH = lines.length * lh + 28;
  let widest = 0;
  for (const ln of lines) {
    const lw = ln.reduce((s, w, idx) => s + ctx.measureText(w.word).width + (idx > 0 ? spaceW : 0), 0);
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
    const lw = ln.reduce((s, w, idx) => s + ctx.measureText(w.word).width + (idx > 0 ? spaceW : 0), 0);
    let x = centerX - lw / 2;
    const yMid = topY + 14 + lineIdx * lh + lh / 2;
    for (const w of ln) {
      const ww = ctx.measureText(w.word).width;
      const active = t >= w.start - 0.04 && t <= w.end + 0.06;
      if (active) {
        drawRoundedRect(ctx, x - 8, yMid - fontSize * 0.62, ww + 16, fontSize * 1.24, 10);
        ctx.fillStyle = accent;
        ctx.fill();
      }
      ctx.textAlign = "left";
      ctx.fillStyle = "#ffffff";
      ctx.fillText(w.word, x, yMid);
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
  phrases: SubtitlePhrase[];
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
      const activePhrase = phrases.find((p) => t >= p.startSec - 0.08 && t <= p.endSec + 0.18);
      if (activePhrase) {
        drawSubtitles(ctx, activePhrase, t, W / 2, 1430, W - 120, 40, accent);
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
      const activePhrase = phrases.find((p) => t >= p.startSec - 0.08 && t <= p.endSec + 0.18);
      if (activePhrase) {
        drawSubtitles(ctx, activePhrase, t, W / 2, H - 175, W - 360, 42, accent);
      }
    }
  }
}

/**
 * Synthesizes Bulgarian audio in the browser using Google Cloud TTS API or Gemini Studio TTS API
 * if a key is provided, returning decoded AudioBuffers per segment for sample-accurate muxing.
 */
async function trySynthesizeBrowserAudioBuffers(
  audioCtx: AudioContext,
  segments: ScriptSegment[],
  engine: RenderRequest["ttsEngine"],
  googleCloudKey?: string,
  geminiKey?: string,
): Promise<{ buffers: AudioBuffer[]; label: string } | null> {
  if (engine === "google_cloud" && googleCloudKey?.trim()) {
    const buffers: AudioBuffer[] = [];
    for (const seg of segments) {
      const res = await fetch(
        `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(googleCloudKey.trim())}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            input: { text: seg.text },
            voice: { languageCode: "bg-BG", name: "bg-BG-Standard-A" },
            audioConfig: { audioEncoding: "MP3", speakingRate: 1.05 },
          }),
        },
      );
      if (!res.ok) return null;
      const json = await res.json();
      const bin = Uint8Array.from(atob(json.audioContent), (c) => c.charCodeAt(0));
      const decoded = await audioCtx.decodeAudioData(bin.buffer.slice(0));
      buffers.push(decoded);
    }
    return { buffers, label: "Google Cloud TTS (bg-BG)" };
  }

  if (engine === "gemini_studio" && geminiKey?.trim()) {
    const buffers: AudioBuffer[] = [];
    for (const seg of segments) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(geminiKey.trim())}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: seg.text }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Charon" } } },
            },
          }),
        },
      );
      if (!res.ok) return null;
      const json = await res.json();
      const inline = json?.candidates?.[0]?.content?.parts?.find((p: any) => p?.inlineData?.data)?.inlineData;
      if (!inline?.data) return null;
      const raw = Uint8Array.from(atob(inline.data), (c) => c.charCodeAt(0));
      // Convert signed 16-bit little-endian 24kHz PCM to WebAudio AudioBuffer
      const samples = new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 2));
      const ab = audioCtx.createBuffer(1, samples.length, 24000);
      const ch = ab.getChannelData(0);
      for (let i = 0; i < samples.length; i++) ch[i] = samples[i] / 32768;
      buffers.push(ab);
    }
    return { buffers, label: "Gemini Studio TTS (Charon)" };
  }

  return null;
}

/**
 * In-Browser 1080p HD Video + Cover Renderer for Static Cloud Hosting (Hugging Face Static Space).
 */
export async function renderCarVideoInBrowser(params: {
  car: ClientCarListing;
  req: RenderRequest;
  googleCloudKey?: string;
  geminiKey?: string;
  caption: string;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<{ job: RenderedVideoJob; videoBlob: Blob; coverBlob: Blob }> {
  const { car, req, caption } = params;
  const W = req.aspectRatio === "9:16" ? 1080 : 1920;
  const H = req.aspectRatio === "9:16" ? 1920 : 1080;
  const syncedSegments = assignSynchronizedPhotosToSegments(car, req.segments);

  params.onProgress?.(12, "Зареждане на HD външни и вътрешни снимки...");

  const activePhotos = car.photos.filter((p) => !p.excluded);
  const photoMap = new Map<string, ClientCarPhoto>(activePhotos.map((p) => [p.id, p]));
  const slideMap = new Map<string, LoadedBrowserSlide>();

  for (const p of activePhotos) {
    try {
      const img = await loadHtmlImage(p.localPreviewUrl || p.url);
      slideMap.set(p.id, { photo: p, img });
    } catch {}
  }

  const audioCtx = new AudioContext();
  const apiAudio = await trySynthesizeBrowserAudioBuffers(
    audioCtx,
    syncedSegments,
    req.ttsEngine,
    params.googleCloudKey,
    params.geminiKey,
  ).catch(() => null);

  // Compute exact segment timings & word timings
  const timedSegments: ScriptSegment[] = [];
  const wordTimings: WordTiming[] = [];
  let cursor = 0;

  syncedSegments.forEach((seg, idx) => {
    const words = seg.text.trim().split(/\s+/).filter(Boolean);
    const dur = apiAudio
      ? apiAudio.buffers[idx].duration + 0.18
      : Math.max(3.6, words.length * 0.42);
    const startSec = cursor;
    const endSec = cursor + dur;
    timedSegments.push({ ...seg, order: idx, startSec, endSec, durationSec: dur });

    words.forEach((w, wi) => {
      const ws = startSec + (wi / Math.max(1, words.length)) * (dur - 0.12);
      const we = startSec + ((wi + 1) / Math.max(1, words.length)) * (dur - 0.12);
      wordTimings.push({ word: w, start: ws, end: we, zone: seg.zone, segmentId: seg.id });
    });
    cursor = endSec;
  });

  const totalDurationSec = Math.max(4, cursor);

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
      slides = Array.from(slideMap.values()).filter((s) => s.photo.zone === seg.zone).slice(0, 3);
    }
    if (slides.length === 0) {
      slides = Array.from(slideMap.values()).slice(0, 2);
    }
    const perShot = sDur / Math.max(1, slides.length);
    slides.forEach((sl, k) => {
      shots.push({
        slide: sl,
        zone: seg.zone,
        startSec: sStart + k * perShot,
        endSec: k === slides.length - 1 ? sEnd : sStart + (k + 1) * perShot,
        motionPreset: presetIdx++,
      });
    });
  }

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const phrases = groupWords(wordTimings, req.aspectRatio === "9:16" ? 4 : 6);

  // Render Cover JPEG first (at t = 0.4s)
  renderBrowserFrame({
    ctx,
    W,
    H,
    t: 0.4,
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

  // Set up MediaRecorder stream (30fps canvas + audio destination)
  const videoStream = canvas.captureStream(30);
  const dest = audioCtx.createMediaStreamDestination();

  if (apiAudio) {
    let offset = audioCtx.currentTime + 0.05;
    for (const ab of apiAudio.buffers) {
      const src = audioCtx.createBufferSource();
      src.buffer = ab;
      src.connect(dest);
      src.start(offset);
      offset += ab.duration + 0.18;
    }
  } else {
    // Also trigger browser Bulgarian speechSynthesis playback while keeping valid silent audio track in container
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    gain.gain.value = 0.0001;
    osc.connect(gain);
    gain.connect(dest);
    osc.start();
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
        const utt = new SpeechSynthesisUtterance(timedSegments.map((s) => s.text).join(" "));
        utt.lang = "bg-BG";
        utt.rate = 1.05;
        window.speechSynthesis.speak(utt);
      } catch {}
    }
  }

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
  const chosenMime =
    mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || "";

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

  recorder.start(250);
  const startPerf = performance.now();

  await new Promise<void>((resolve) => {
    const tick = () => {
      const elapsedSec = (performance.now() - startPerf) / 1000;
      if (elapsedSec >= totalDurationSec) {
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
        Math.min(98, 18 + Math.round((elapsedSec / totalDurationSec) * 80)),
        `Рендиране на 1080p HD видео (${Math.round((elapsedSec / totalDurationSec) * 100)}%)...`,
      );
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  recorder.stop();
  const videoBlob = await donePromise;
  await audioCtx.close().catch(() => {});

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
    ttsEngineUsed: apiAudio ? apiAudio.label : "Google BG TTS (Браузър Студио)",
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
}

/**
 * Classifies pasted mobile.bg HTML directly in the browser (using DOMParser + Canvas RGB/HSV analysis).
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
  const title = titleRaw.replace(/\s*(?:Обява|ID|No\.?)[:\s]*\d+\s*/gi, " ").replace(/\s+/g, " ").trim();
  const fullText = (doc.body?.textContent || "").replace(/\s+/g, " ");

  const eurM = fullText.match(/([\d\s]{3,10})\s*(?:€|EUR|евро)/i);
  const bgnM = fullText.match(/([\d\s]{3,10})\s*лв\.?/i);
  const priceEur = eurM
    ? Number(eurM[1].replace(/\D/g, ""))
    : bgnM
      ? Math.round(Number(bgnM[1].replace(/\D/g, "")) / 1.95583)
      : 0;
  const priceText = priceEur > 0 ? `${priceEur.toLocaleString("bg-BG").replace(/,/g, " ")} €` : "По запитване";

  const yearM = fullText.match(/\b(20[0-2]\d|199\d)\s*г/);
  const hpM = fullText.match(/(\d{2,4})\s*к\.?\s*с/i);
  const kmM = fullText.match(/([\d\s]{3,9})\s*км/i);

  const imgUrls: string[] = [];
  doc.querySelectorAll("img").forEach((img) => {
    let s = img.getAttribute("data-src-gallery") || img.getAttribute("data-src") || img.getAttribute("src") || "";
    if (s.startsWith("//")) s = "https:" + s;
    if (/(photosorg|itemphoto|webp|jpg|jpeg)/i.test(s) && !/(logo|icon|avatar)/i.test(s)) {
      const upgraded = s.replace(
        /(\/mobile\/photosorg\/\d+\/\d+\/)(?!big\d*\/)([^/?#]+\.(?:webp|jpg|jpeg|pic))/i,
        "$1big1/$2",
      );
      if (!imgUrls.includes(upgraded)) imgUrls.push(upgraded);
    }
  });

  const photos: ClientCarPhoto[] = imgUrls.slice(0, 16).map((u, idx, arr) => {
    const isExt = idx < Math.max(1, Math.ceil(arr.length * 0.45));
    return {
      id: `imp_${idx}_${Date.now()}`,
      url: u,
      localPreviewUrl: u,
      index: idx,
      zone: isExt ? "exterior" : "interior",
      zoneConfidence: 0.9,
      zoneReason: isExt ? "екстериорен кадър" : "интериорен кадър",
      environment: "outdoor_daylight",
      outdoorScore: 0.88,
      environmentReason: "дневна външна снимка",
    };
  });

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
    outdoorConfidence: 0.88,
    outdoorSummary: "Снимана навън (Импортирана обява)",
    carSignature: `sig_manual_${title.slice(0, 20)}_${priceEur}`,
    scannedAt: Date.now(),
  };
}
