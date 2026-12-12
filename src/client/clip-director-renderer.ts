/**
 * IS AUTO Varna — Upgraded 1080x1920 9:16 Unified Clip Director Video Renderer
 *
 * Features:
 * 1. GUARANTEED 100% ALL-CLIPS RENDERING — every enabled clip appears in the final video
 * 2. REAL-TIME WEBGL2 GPU PROFESSIONAL COLOR GRADING (ACES/Filmic S-Curve, 3-Way Split Toning,
 *    Per-Clip Auto Exposure/WB Match, Skin-Tone Protected Vibrance, GPU Clarity, Optical Vignette)
 * 3. HUMAN VOICE PRIORITY — cleans, boosts & preserves 100% of original human speech in clips
 * 4. AUTOMOTIVE ENGINE/EXHAUST SOUND FX — embeds studio-processed clean engine sound with live
 *    on-screen animated audio badge ("ЗВУК НА ДВИГАТЕЛЯ")
 * 5. BULLETPROOF MP4 EXPORT — local `mp4-muxer` + `webcodecs-audio-mux-guard` (iOS/TikTok/Reels
 *    safe H.264 `avcC` + AAC `esds`), with automatic MediaRecorder fallback
 */

import { ArrayBufferTarget, Muxer as Mp4Muxer } from "mp4-muxer";
import {
  buildAllClipsTimeline,
  IS_AUTO_DEALER,
  resolveClipActiveVisionAtTime,
  resolveEffectiveColorGrade,
  type AiVoiceChoice,
  type CarSoundConfig,
  type ColorGradeConfig,
  type UnifiedRenderTimeline,
  type VoiceMixConfig,
} from "../shared/clip-director-engine";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver";
import { calculateCarLeasingQuote } from "../shared/leasing-calculator";
import type { PhotoZone } from "../shared/types";
import {
  createAudioChunkSanitizer,
  createVideoChunkSanitizer,
  hasMp4ValidVideoAndAudioConfigs,
} from "../shared/webcodecs-audio-mux-guard";
import type { ClientCarListing } from "./api";
import { MASTER_SAMPLE_RATE, mixMasterTimelineAudio } from "./audio-fx-engine";
import {
  ensureClipAudioBuffer,
  ensureOffscreenVideoHost,
  releaseVideoElementDecoder,
  type LoadedDirectorClip,
} from "./clip-analyzer";
import { applyColorGradeCpuFallback, WebGlColorGrader } from "./color-grading-gpu";

const W = 1080;
const H = 1920;
const FPS = 30;

export interface WordTimingCue {
  text: string;
  startSec: number;
  endSec: number;
}

export interface ClipDirectorRenderInput {
  clips: LoadedDirectorClip[];
  timeline: UnifiedRenderTimeline;
  selectedCar: ClientCarListing | null;
  customTitle: string;
  customPriceEur: number;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  voiceoverText: string;
  carSoundConfig: CarSoundConfig;
  carSoundRawBuffer: AudioBuffer | null;
  brandingEnabled: boolean;
  zoneIndicatorEnabled?: boolean;
  subtitlesEnabled: boolean;
  outroEnabled: boolean;
  dealerPhone?: string;
  dealerAddress?: string;
  geminiApiKey?: string;
  abortSignal?: AbortSignal;
  onBeforeVideoEncode?: () => void;
  onProgress?: (pct: number, stage: string) => void;
}

export interface ClipDirectorRenderResult {
  blob: Blob;
  url: string;
  coverBlob?: Blob;
  coverUrl?: string;
  ext: "mp4" | "webm";
  durationSec: number;
  sizeMb: number;
  clipsRenderedCount: number;
  hadHumanSpeech: boolean;
  hadCarSound: boolean;
  ttsLabel: string;
}

function prepareSpokenBulgarian(text: string): string {
  return String(text || "")
    .replace(/\bIS\s*AUTO\b/gi, "ИС АУТО")
    .replace(/€/g, " евро")
    .replace(/\bк\.с\./gi, "конски сили")
    .replace(/\bкм\b/gi, "километра")
    .replace(/\bмес\./gi, "месеца")
    .replace(/\b[BБ]6\b/g, "Б 6")
    .replace(/\s+/g, " ")
    .trim();
}

function buildWordTimings(text: string, totalDurationSec: number, startOffsetSec = 0): WordTimingCue[] {
  const words = String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length || totalDurationSec <= 0.1) return [];
  const weights = words.map((w) => {
    const clean = w.replace(/[^\p{L}\p{N}]/gu, "");
    let wt = Math.max(2.0, clean.length);
    if (/[.!?—]$/.test(w)) wt += 3.6;
    else if (/,$/.test(w)) wt += 1.5;
    return wt;
  });
  const sumW = weights.reduce((a, b) => a + b, 0);
  const usable = Math.max(0.4, totalDurationSec - 0.12);
  let cur = startOffsetSec + 0.06;
  return words.map((w, i) => {
    const dur = usable * (weights[i] / sumW);
    const cue = { text: w, startSec: cur, endSec: cur + dur };
    cur += dur;
    return cue;
  });
}

function pcm24kToWav(pcmBytes: Uint8Array): ArrayBuffer {
  const wav = new ArrayBuffer(44 + pcmBytes.byteLength);
  const view = new DataView(wav);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcmBytes.byteLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 24000, true);
  view.setUint32(28, 24000 * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, pcmBytes.byteLength, true);
  new Uint8Array(wav, 44).set(pcmBytes);
  return wav;
}

async function fetchEdgeTtsMp3(text: string, female: boolean): Promise<{ arrayBuffer: ArrayBuffer; label: string }> {
  const voiceId = female
    ? "bg-BG-KalinaNeural - bg-BG (Female)"
    : "bg-BG-BorislavNeural - bg-BG (Male)";
  const base = "https://innoai-edge-tts-text-to-speech.hf.space";
  const spoken = prepareSpokenBulgarian(text);

  const ctrl = new AbortController();
  const tid = window.setTimeout(() => ctrl.abort(), 24000);
  try {
    const r1 = await fetch(`${base}/gradio_api/call/tts_interface`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({ data: [spoken, voiceId, 5, 0] }),
    });
    if (!r1.ok) throw new Error(`Edge TTS HTTP ${r1.status}`);
    const j1: any = await r1.json();
    if (!j1?.event_id) throw new Error("Edge TTS не върна event_id");

    const r2 = await fetch(`${base}/gradio_api/call/tts_interface/${encodeURIComponent(j1.event_id)}`, {
      signal: ctrl.signal,
    });
    const sse = await r2.text();
    const match = sse.match(/data:\s*(\[[\s\S]*?\])\s*(?:\n|$)/);
    if (!match) throw new Error("Edge TTS не върна аудио URL");
    const arr = JSON.parse(match[1]);
    const fileUrl = arr?.[0]?.url;
    if (!fileUrl) throw new Error("Липсва аудио URL от Edge TTS");

    const r3 = await fetch(fileUrl, { signal: ctrl.signal });
    if (!r3.ok) throw new Error(`Аудио сваляне HTTP ${r3.status}`);
    return {
      arrayBuffer: await r3.arrayBuffer(),
      label: female ? "Калина Neural (BG)" : "Борислав Neural (BG)",
    };
  } finally {
    window.clearTimeout(tid);
  }
}

async function fetchGeminiTtsWav(
  text: string,
  female: boolean,
  apiKey: string,
): Promise<{ arrayBuffer: ArrayBuffer; label: string }> {
  const cleanKey = apiKey.trim();
  if (cleanKey.length < 12) throw new Error("Липсва Gemini API ключ");
  const voiceName = female ? "Aoede" : "Charon";
  const spoken = prepareSpokenBulgarian(text);
  const models = await resolveLatestGeminiModels(cleanKey, "tts");

  for (const model of models.slice(0, 3)) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cleanKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: `Прочети на чист, уверен български език:\n${spoken}` }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
            },
          }),
        },
      );
      if (!res.ok) continue;
      const data: any = await res.json();
      const b64 = data?.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData?.data)?.inlineData?.data;
      if (!b64) continue;
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const isRiff = bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70;
      return {
        arrayBuffer: isRiff ? bytes.buffer : pcm24kToWav(bytes),
        label: `Gemini Студио (${voiceName})`,
      };
    } catch {
      continue;
    }
  }
  throw new Error("Gemini TTS не отговори.");
}

export async function synthesizeOptionalNarratorTts(
  text: string,
  choice: AiVoiceChoice,
  geminiApiKey?: string,
): Promise<{ audioBuffer: AudioBuffer | null; durationSec: number; label: string }> {
  if (!text.trim() || choice === "none") {
    return { audioBuffer: null, durationSec: 0, label: "Без AI диктор (оригинален глас)" };
  }

  const female = choice === "kalina" || choice === "gemini_female";
  let raw: { arrayBuffer: ArrayBuffer; label: string } | null = null;

  try {
    if ((choice === "gemini_male" || choice === "gemini_female") && geminiApiKey && geminiApiKey.trim().length >= 12) {
      try {
        raw = await fetchGeminiTtsWav(text, female, geminiApiKey);
      } catch {
        raw = await fetchEdgeTtsMp3(text, female);
      }
    } else {
      try {
        raw = await fetchEdgeTtsMp3(text, female);
      } catch {
        if (geminiApiKey && geminiApiKey.trim().length >= 12) {
          raw = await fetchGeminiTtsWav(text, female, geminiApiKey);
        }
      }
    }
  } catch {
    return { audioBuffer: null, durationSec: 0, label: "Оригинален звук (TTS офлайн)" };
  }

  if (!raw) {
    return { audioBuffer: null, durationSec: 0, label: "Оригинален звук" };
  }

  const OfflineCtx =
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;
  if (OfflineCtx) {
    try {
      const offCtx = new OfflineCtx(2, MASTER_SAMPLE_RATE, MASTER_SAMPLE_RATE);
      const audioBuffer = await offCtx.decodeAudioData(raw.arrayBuffer.slice(0));
      return { audioBuffer, durationSec: audioBuffer.duration, label: raw.label };
    } catch {
      // Fall back to standard AudioContext below
    }
  }

  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new Ctx({ sampleRate: MASTER_SAMPLE_RATE });
  try {
    const audioBuffer = await audioCtx.decodeAudioData(raw.arrayBuffer.slice(0));
    return { audioBuffer, durationSec: audioBuffer.duration, label: raw.label };
  } catch {
    return { audioBuffer: null, durationSec: 0, label: "Оригинален звук" };
  } finally {
    audioCtx.close().catch(() => {});
  }
}

interface SubtitleCueGroup {
  start: number;
  end: number;
  words: WordTimingCue[];
}

function buildSubtitleCueGroups(timings: WordTimingCue[]): SubtitleCueGroup[] {
  if (!timings.length) return [];
  const groups: SubtitleCueGroup[] = [];
  let buf: WordTimingCue[] = [];
  for (const wt of timings) {
    const projected = [...buf, wt].map((x) => x.text).join(" ");
    const gap = buf.length ? wt.startSec - buf[buf.length - 1].endSec : 0;
    if (buf.length && (buf.length >= 3 || projected.length > 24 || gap >= 0.22)) {
      groups.push({ start: buf[0].startSec, end: buf[buf.length - 1].endSec, words: buf });
      buf = [];
    }
    buf.push(wt);
    if (/[.!?—]$/.test(wt.text)) {
      groups.push({ start: buf[0].startSec, end: buf[buf.length - 1].endSec, words: buf });
      buf = [];
    }
  }
  if (buf.length) {
    groups.push({ start: buf[0].startSec, end: buf[buf.length - 1].endSec, words: buf });
  }
  return groups.map((c, idx) => {
    let end = Math.max(c.start + 0.25, c.end);
    if (idx + 1 < groups.length) {
      end = Math.min(end, groups[idx + 1].start - 0.02);
    }
    return { start: c.start, end: Math.max(c.start + 0.12, end), words: c.words };
  });
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width <= maxW || !cur) cur = test;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function drawBrandingOverlay(
  ctx: CanvasRenderingContext2D,
  car: ClientCarListing | null,
  customTitle: string,
  customPriceEur: number,
  activeVision?: { zone: PhotoZone; exactBadgeBg: string } | null,
): void {
  // Cinematic top and bottom dark gradients for effortless readability
  const gTop = ctx.createLinearGradient(0, 0, 0, 340);
  gTop.addColorStop(0, "rgba(7,9,13,0.72)");
  gTop.addColorStop(0.65, "rgba(7,9,13,0.28)");
  gTop.addColorStop(1, "rgba(7,9,13,0)");
  ctx.fillStyle = gTop;
  ctx.fillRect(0, 0, W, 340);

  const gBot = ctx.createLinearGradient(0, H - 460, 0, H);
  gBot.addColorStop(0, "rgba(7,9,13,0)");
  gBot.addColorStop(1, "rgba(7,9,13,0.78)");
  ctx.fillStyle = gBot;
  ctx.fillRect(0, H - 460, W, 460);

  const title = (customTitle || car?.title || "IS AUTO ВАРНА").split("/")[0].trim().slice(0, 42);
  const quote = car
    ? calculateCarLeasingQuote(car)
    : calculateCarLeasingQuote({
        priceEur: customPriceEur,
        priceText: customPriceEur > 0 ? `${customPriceEur} €` : "",
      });

  // Top-left brand badge (clean inside TikTok/Reels safe zone)
  const x0 = 52;
  let yCur = 94;

  ctx.save();
  ctx.font = "800 26px Manrope, sans-serif";
  const brandTxt = "IS AUTO  •  ВАРНА";
  const bw = ctx.measureText(brandTxt).width + 44;
  drawRoundedRect(ctx, x0, yCur, bw, 52, 12);
  ctx.fillStyle = "rgba(11,14,20,0.86)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.14)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Crimson accent bar
  drawRoundedRect(ctx, x0, yCur, 9, 52, 5);
  ctx.fillStyle = "#e62e3d";
  ctx.fill();

  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "middle";
  ctx.fillText(brandTxt, x0 + 24, yCur + 27);

  // Top-right recognized Exterior / Interior Zone HUD Pill (updates dynamically as camera enters interior!)
  if (activeVision && activeVision.exactBadgeBg) {
    const isInt = activeVision.zone === "interior";
    const accent = isInt ? "#38bdf8" : "#e62e3d";
    ctx.font = "800 20px Manrope, sans-serif";
    const badgeLabel = activeVision.exactBadgeBg.slice(0, 36);
    const maxAvailW = W - 52 - (x0 + bw + 16);
    const zw = Math.min(maxAvailW, ctx.measureText(badgeLabel).width + 62);
    const zx = W - 52 - zw;
    if (zw >= 180) {
      drawRoundedRect(ctx, zx, yCur + 2, zw, 48, 24);
      ctx.fillStyle = "rgba(11,14,20,0.88)";
      ctx.fill();
      ctx.strokeStyle = isInt ? "rgba(56,189,248,0.55)" : "rgba(230,46,61,0.55)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(zx + 22, yCur + 26, 6, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();

      ctx.fillStyle = "#f8fafc";
      ctx.fillText(badgeLabel, zx + 36, yCur + 27, zw - 56);
    }
  }

  yCur += 70;

  // Car Title
  ctx.font = "800 44px Manrope, sans-serif";
  ctx.fillStyle = "#ffffff";
  ctx.shadowColor = "rgba(0,0,0,0.85)";
  ctx.shadowBlur = 16;
  const titleLines = wrapLines(ctx, title.toUpperCase(), W - 120).slice(0, 2);
  for (const line of titleLines) {
    ctx.fillText(line, x0, yCur + 20);
    yCur += 52;
  }
  ctx.shadowBlur = 0;

  // Price & Leasing pill (centered clear of right-side TikTok action icons)
  if (quote.hasPrice) {
    yCur += 8;
    const priceText = quote.priceBadgeText;
    const leaseText = `20%: ${quote.downPaymentValueText}  •  ~${quote.monthlyValueText}`;
    ctx.font = "800 32px Manrope, sans-serif";
    const pw = ctx.measureText(priceText).width + 38;
    drawRoundedRect(ctx, x0, yCur, pw, 54, 12);
    ctx.fillStyle = "#e62e3d";
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.fillText(priceText, x0 + 19, yCur + 28);

    ctx.font = "700 24px Manrope, sans-serif";
    const lw = ctx.measureText(leaseText).width + 34;
    const lx = x0 + pw + 14;
    if (lx + lw < W - 48) {
      drawRoundedRect(ctx, lx, yCur + 3, lw, 48, 12);
      ctx.fillStyle = "rgba(12,15,22,0.82)";
      ctx.fill();
      ctx.strokeStyle = "rgba(248,196,72,0.5)";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = "#f8c448";
      ctx.fillText(leaseText, lx + 17, yCur + 28);
    }
  }
  ctx.restore();
}

function resolveEngineBadgeState(
  config: CarSoundConfig,
  schedule: NonNullable<UnifiedRenderTimeline["carSoundSchedule"]>,
  engLocalSec: number,
): { text: string; isGasPhase: boolean } {
  const hasStartup = config.detectedStartupSec != null;
  const hasGas = config.detectedFirstGasSec != null;
  if (hasStartup && hasGas && schedule.gasPhaseOffsetSec != null) {
    if (engLocalSec < Math.max(0.55, schedule.gasPhaseOffsetSec)) {
      return { text: "СТАРТ НА ДВИГАТЕЛЯ", isGasPhase: false };
    }
    return { text: "ПОДАВАНЕ НА ГАЗ • ДВИГАТЕЛ", isGasPhase: true };
  }
  if (hasGas) {
    return { text: "ПОДАВАНЕ НА ГАЗ • ДВИГАТЕЛ", isGasPhase: true };
  }
  if (hasStartup) {
    return { text: "СТАРТ НА ДВИГАТЕЛЯ", isGasPhase: false };
  }
  return { text: "ЗВУК НА ДВИГАТЕЛЯ", isGasPhase: true };
}

function drawEngineSoundBadge(
  ctx: CanvasRenderingContext2D,
  t: number,
  alpha: number,
  badgeText = "ЗВУК НА ДВИГАТЕЛЯ",
  isGasPhase = true,
): void {
  if (alpha <= 0.02) return;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.font = "800 24px Manrope, sans-serif";
  const txtW = ctx.measureText(badgeText).width;
  const pillW = Math.min(W - 96, Math.max(460, Math.round(txtW + 140)));
  const pillH = 66;
  const x = (W - pillW) / 2;
  const y = H - 520;

  const accent = isGasPhase ? "#e62e3d" : "#38bdf8";
  drawRoundedRect(ctx, x, y, pillW, pillH, 33);
  ctx.fillStyle = "rgba(12,15,22,0.88)";
  ctx.fill();
  ctx.strokeStyle = isGasPhase ? "rgba(230,46,61,0.88)" : "rgba(56,189,248,0.88)";
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // Animated studio equalizer bars
  const barX0 = x + 28;
  const barMidY = y + pillH / 2;
  ctx.fillStyle = accent;
  for (let i = 0; i < 6; i++) {
    const freq = isGasPhase ? 16 : 10;
    const wave = 0.35 + 0.65 * Math.abs(Math.sin(t * freq + i * 1.15));
    const bh = 10 + wave * 24;
    drawRoundedRect(ctx, barX0 + i * 10, barMidY - bh / 2, 6, bh, 3);
    ctx.fill();
  }

  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "middle";
  ctx.fillText(badgeText, barX0 + 76, barMidY + 1);
  ctx.restore();
}

function drawSubtitleAtTime(ctx: CanvasRenderingContext2D, cues: SubtitleCueGroup[], t: number): void {
  const cue = cues.find((c) => t >= c.start && t <= c.end);
  if (!cue) return;
  ctx.save();
  ctx.font = "800 48px Manrope, sans-serif";
  ctx.textBaseline = "middle";
  const spaceW = ctx.measureText(" ").width;
  const words = cue.words.map((w) => w.text.toUpperCase());
  const widths = words.map((w) => ctx.measureText(w).width);
  const totalW = widths.reduce((a, b) => a + b, 0) + spaceW * Math.max(0, words.length - 1);

  const y = H - 365;
  const padX = 32;
  const boxW = Math.min(W - 96, totalW + padX * 2);
  drawRoundedRect(ctx, (W - boxW) / 2, y - 40, boxW, 80, 18);
  ctx.fillStyle = "rgba(9,11,16,0.78)";
  ctx.fill();

  let curX = (W - totalW) / 2;
  cue.words.forEach((wt, i) => {
    const isActive = t >= wt.startSec && t <= wt.endSec + 0.08;
    ctx.lineWidth = 7;
    ctx.strokeStyle = "rgba(8,10,14,0.95)";
    ctx.strokeText(words[i], curX, y + 1);
    ctx.fillStyle = isActive ? "#fde047" : "#ffffff";
    ctx.fillText(words[i], curX, y + 1);
    curX += widths[i] + spaceW;
  });
  ctx.restore();
}

function drawOutroCard(
  ctx: CanvasRenderingContext2D,
  car: ClientCarListing | null,
  customTitle: string,
  customPriceEur: number,
  phone: string,
  address: string,
  localT: number,
  totalDur: number,
): void {
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, "#090b10");
  grad.addColorStop(0.5, "#151a24");
  grad.addColorStop(1, "#080a0e");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  if (localT < 0.25) ctx.globalAlpha = localT / 0.25;
  else if (localT > totalDur - 0.3) ctx.globalAlpha = Math.max(0, (totalDur - localT) / 0.3);

  const title = (customTitle || car?.title || "IS AUTO ВАРНА").split("/")[0].trim();
  const quote = car
    ? calculateCarLeasingQuote(car)
    : calculateCarLeasingQuote({
        priceEur: customPriceEur,
        priceText: customPriceEur > 0 ? `${customPriceEur} €` : "",
      });

  ctx.fillStyle = "#e62e3d";
  ctx.fillRect(140, 540, W - 280, 7);

  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#ffffff";
  ctx.font = "800 98px Manrope, sans-serif";
  ctx.fillText("IS AUTO", W / 2, 680);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "700 34px Manrope, sans-serif";
  ctx.fillText("АВТОКЪЩА  •  ВАРНА", W / 2, 740);

  ctx.fillStyle = "#f8fafc";
  ctx.font = "800 44px Manrope, sans-serif";
  const carLines = wrapLines(ctx, title.toUpperCase(), W - 160).slice(0, 2);
  let y = 835;
  for (const line of carLines) {
    ctx.fillText(line, W / 2, y);
    y += 56;
  }

  if (quote.hasPrice) {
    y += 24;
    drawRoundedRect(ctx, 96, y, W - 192, 184, 24);
    ctx.fillStyle = "#141822";
    ctx.fill();
    ctx.strokeStyle = "#e62e3d";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = "800 52px Manrope, sans-serif";
    ctx.fillText(quote.priceBadgeText, W / 2, y + 76);

    ctx.fillStyle = "#f8c448";
    ctx.font = "700 30px Manrope, sans-serif";
    ctx.fillText(
      `Лизинг 20%: ${quote.downPaymentValueText}  •  ~${quote.monthlyValueText}`,
      W / 2,
      y + 142,
    );
    y += 216;
  } else {
    y += 26;
    ctx.fillStyle = "#f8c448";
    ctx.font = "700 32px Manrope, sans-serif";
    ctx.fillText("Гъвкав лизинг  •  Оглед и тест драйв", W / 2, y);
    y += 50;
  }

  ctx.fillStyle = "#ffffff";
  ctx.font = "800 54px Manrope, sans-serif";
  ctx.fillText(`Тел. ${phone}`, W / 2, y + 66);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "600 31px Manrope, sans-serif";
  ctx.fillText(address, W / 2, y + 124);

  ctx.fillStyle = "#94a3b8";
  ctx.font = "600 30px Manrope, sans-serif";
  ctx.fillText(IS_AUTO_DEALER.website, W / 2, y + 178);

  ctx.fillStyle = "#e62e3d";
  ctx.fillRect(360, y + 216, W - 720, 6);
  ctx.restore();
}

let sharedBlurCanvas: HTMLCanvasElement | null = null;
let sharedBlurCtx: CanvasRenderingContext2D | null = null;

function getFastAmbientBlurCanvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  if (!sharedBlurCanvas || !sharedBlurCtx) {
    sharedBlurCanvas = document.createElement("canvas");
    sharedBlurCanvas.width = 90;
    sharedBlurCanvas.height = 160;
    sharedBlurCtx = sharedBlurCanvas.getContext("2d")!;
  }
  return { canvas: sharedBlurCanvas, ctx: sharedBlurCtx };
}

let sharedProbeCanvas: HTMLCanvasElement | null = null;
let sharedProbeCtx: CanvasRenderingContext2D | null = null;

/**
 * Ultra-fast (<0.02ms) 12x12 pixel readback check verifying that a `<video>` or WebGL `<canvas>`
 * actually painted visible car pixels (preventing iOS Safari purged CVPixelBuffer / 10-bit HDR WebGL blackouts).
 */
function probeSourceHasVisiblePixels(
  source: CanvasImageSource,
  expectedClipMeanLuma = 40,
): boolean {
  try {
    if (!sharedProbeCanvas || !sharedProbeCtx) {
      sharedProbeCanvas = document.createElement("canvas");
      sharedProbeCanvas.width = 12;
      sharedProbeCanvas.height = 12;
      sharedProbeCtx = sharedProbeCanvas.getContext("2d", { willReadFrequently: true });
    }
    if (!sharedProbeCtx) return true;
    sharedProbeCtx.clearRect(0, 0, 12, 12);
    sharedProbeCtx.drawImage(source, 0, 0, 12, 12);
    const data = sharedProbeCtx.getImageData(0, 0, 12, 12).data;
    let maxAlpha = 0;
    let maxRgb = 0;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a > maxAlpha) maxAlpha = a;
      const m = Math.max(data[i], data[i + 1], data[i + 2]);
      if (m > maxRgb) maxRgb = m;
    }
    if (maxAlpha < 16) return false; // Unpopulated / transparent video surface
    if (expectedClipMeanLuma > 7 && maxRgb < 4) return false; // Solid black (0,0,0) surface on a non-black clip
    return true;
  } catch {
    return false;
  }
}

function seekFastForRender(
  video: HTMLVideoElement,
  t: number,
  isCutBoundary = false,
): Promise<void> {
  return new Promise((resolve) => {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const clamped = Math.max(0, Math.min(t, Math.max(0, dur - 0.04)));
    if (!isCutBoundary && Math.abs(video.currentTime - clamped) < 0.022 && video.readyState >= 2) {
      resolve();
      return;
    }

    let done = false;
    const finalize = () => {
      if (done) return;
      done = true;
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("loadeddata", onDataReady);
      video.removeEventListener("canplay", onDataReady);
      window.clearTimeout(tid);
      if (
        isCutBoundary &&
        typeof requestAnimationFrame === "function" &&
        typeof document !== "undefined" &&
        document.visibilityState === "visible"
      ) {
        // Yield 1 compositing tick when visible, guarded by a 34ms timer so minimizing mid-frame never hangs
        let rafSettled = false;
        const rafGuard = window.setTimeout(() => {
          if (!rafSettled) {
            rafSettled = true;
            resolve();
          }
        }, 34);
        requestAnimationFrame(() => {
          if (!rafSettled) {
            rafSettled = true;
            window.clearTimeout(rafGuard);
            resolve();
          }
        });
      } else {
        resolve();
      }
    };

    const onDataReady = () => {
      if (!video.seeking && video.readyState >= 2) {
        finalize();
      }
    };

    const onSeeked = () => {
      if (video.readyState >= 2) {
        finalize();
      } else {
        video.addEventListener("loadeddata", onDataReady, { once: true });
        video.addEventListener("canplay", onDataReady, { once: true });
        window.setTimeout(finalize, 420);
      }
    };

    // Important: iPhone 4K HEVC GOP seeks need up to 400-1500ms when cold; NEVER abort at 220ms!
    const timeoutMs = isCutBoundary ? 2400 : 950;
    const tid = window.setTimeout(finalize, timeoutMs);
    video.addEventListener("seeked", onSeeked, { once: true });
    try {
      video.currentTime = clamped;
      if (!video.seeking && video.readyState >= 2) {
        finalize();
      }
    } catch {
      finalize();
    }
  });
}

async function wakeSingleVideoDecoderOnIos(
  clip: LoadedDirectorClip,
  targetStartSec: number,
): Promise<void> {
  const host = ensureOffscreenVideoHost();
  const v = clip.videoEl;
  if (host && v.parentElement !== host) {
    v.style.cssText = "width:2px;height:2px;object-fit:contain;";
    host.appendChild(v);
  }
  v.muted = true;
  v.defaultMuted = true;
  v.playsInline = true;
  v.setAttribute("playsinline", "true");
  v.setAttribute("webkit-playsinline", "true");

  if (v.error || !v.src) {
    const freshUrl = URL.createObjectURL(clip.file);
    clip.objectUrl = freshUrl;
    v.src = freshUrl;
  }

  if (v.readyState < 2) {
    await new Promise<void>((res) => {
      const tid = window.setTimeout(res, 2800);
      const done = () => {
        window.clearTimeout(tid);
        v.removeEventListener("loadeddata", done);
        v.removeEventListener("canplay", done);
        res();
      };
      v.addEventListener("loadeddata", done, { once: true });
      v.addEventListener("canplay", done, { once: true });
      try {
        if (v.readyState === 0) v.load();
      } catch {
        done();
      }
    });
  }

  await seekFastForRender(v, targetStartSec, true);
  if (probeSourceHasVisiblePixels(v, clip.meanLuma)) {
    return;
  }

  // Hardware surface was purged by iOS Safari while paused -> micro-play wakes VideoToolbox CVPixelBuffer!
  try {
    const playPromise = v.play();
    if (playPromise) await playPromise;
    await new Promise<void>((res) => {
      const anyV = v as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: () => void) => number;
      };
      const isVisible = typeof document !== "undefined" && document.visibilityState === "visible";
      const tid = window.setTimeout(res, isVisible ? 220 : 45);
      if (isVisible && typeof anyV.requestVideoFrameCallback === "function") {
        anyV.requestVideoFrameCallback(() => {
          window.clearTimeout(tid);
          res();
        });
      }
    });
    v.pause();
  } catch {
    // Autoplay blocked or not needed — reload fallback
    try {
      v.load();
    } catch {}
  }

  await seekFastForRender(v, targetStartSec, true);
}

/**
 * Re-hydrates every included clip's `<video>` decoder immediately before frame 0 renders
 * (right after TTS network synthesis & OfflineAudioContext mixing finish).
 */
async function hydrateClipsForIosRender(
  clips: LoadedDirectorClip[],
  timeline: UnifiedRenderTimeline,
): Promise<void> {
  const seen = new Set<number>();
  for (const seg of timeline.segments) {
    if (seen.has(seg.clipIndex)) continue;
    seen.add(seg.clipIndex);
    const clip = clips.find((c) => c.clipIndex === seg.clipIndex);
    if (!clip) continue;
    await wakeSingleVideoDecoderOnIos(clip, seg.startSec);
  }
}

interface ClipFrameSafetyState {
  rawClipCanvas: HTMLCanvasElement;
  rawClipCtx: CanvasRenderingContext2D;
  lastGoodCanvasByClip: Map<number, HTMLCanvasElement>;
  reprimeCountByClip: Map<number, number>;
  gpuBlackoutDetected: boolean;
}

function createClipFrameSafetyState(clips: LoadedDirectorClip[]): ClipFrameSafetyState {
  const rawClipCanvas = document.createElement("canvas");
  rawClipCanvas.width = W;
  rawClipCanvas.height = H;
  const rawClipCtx = rawClipCanvas.getContext("2d")!;

  const lastGoodCanvasByClip = new Map<number, HTMLCanvasElement>();
  for (const c of clips) {
    if (c.heroCanvas && c.heroCanvas.width > 0 && c.heroCanvas.height > 0) {
      const seed = document.createElement("canvas");
      seed.width = c.heroCanvas.width;
      seed.height = c.heroCanvas.height;
      seed.getContext("2d")?.drawImage(c.heroCanvas, 0, 0);
      lastGoodCanvasByClip.set(c.clipIndex, seed);
    }
  }

  return {
    rawClipCanvas,
    rawClipCtx,
    lastGoodCanvasByClip,
    reprimeCountByClip: new Map(),
    gpuBlackoutDetected: false,
  };
}

async function captureAndDrawGradedVideoFrame(params: {
  ctx: CanvasRenderingContext2D;
  clip: LoadedDirectorClip;
  srcT: number;
  framing: "smart_crop" | "blur_bg";
  cropX: number;
  zoomFactor: number;
  gradeUniforms: ReturnType<typeof resolveEffectiveColorGrade>;
  gpuGrader: WebGlColorGrader | null;
  stageCanvas: HTMLCanvasElement;
  stageCtx: CanvasRenderingContext2D;
  safetyState: ClipFrameSafetyState;
  verifyGpuOutput: boolean;
}): Promise<void> {
  const {
    ctx,
    clip,
    srcT,
    framing,
    cropX,
    zoomFactor,
    gradeUniforms,
    gpuGrader,
    stageCanvas,
    stageCtx,
    safetyState,
    verifyGpuOutput,
  } = params;

  const video = clip.videoEl;
  const vw = video.videoWidth || clip.width || W;
  const vh = video.videoHeight || clip.height || H;
  const gScale = Math.min(1, 1080 / Math.max(1, Math.min(vw, vh)), 1920 / Math.max(1, Math.max(vw, vh)));
  const gw = Math.max(160, Math.round(vw * gScale));
  const gh = Math.max(160, Math.round(vh * gScale));

  const { rawClipCanvas, rawClipCtx } = safetyState;
  if (rawClipCanvas.width !== gw || rawClipCanvas.height !== gh) {
    rawClipCanvas.width = gw;
    rawClipCanvas.height = gh;
  }

  // Step 1: Always blit HTMLVideoElement onto an 8-bit sRGB 2D canvas FIRST!
  // CoreGraphics 2D drawImage natively tone-maps iPhone 10-bit Dolby Vision / HLG HEVC & applies portrait rotation.
  rawClipCtx.clearRect(0, 0, gw, gh);
  try {
    rawClipCtx.drawImage(video, 0, 0, gw, gh);
  } catch {
    // Handled by visibility probe below
  }

  let hasPixels = probeSourceHasVisiblePixels(rawClipCanvas, clip.meanLuma);
  if (!hasPixels) {
    const attempts = safetyState.reprimeCountByClip.get(clip.clipIndex) || 0;
    if (attempts < 2) {
      safetyState.reprimeCountByClip.set(clip.clipIndex, attempts + 1);
      await wakeSingleVideoDecoderOnIos(clip, srcT);
      rawClipCtx.clearRect(0, 0, gw, gh);
      try {
        rawClipCtx.drawImage(video, 0, 0, gw, gh);
      } catch {}
      hasPixels = probeSourceHasVisiblePixels(rawClipCanvas, clip.meanLuma);
    }
  }

  if (hasPixels) {
    let cacheCanvas = safetyState.lastGoodCanvasByClip.get(clip.clipIndex);
    if (!cacheCanvas) {
      cacheCanvas = document.createElement("canvas");
      safetyState.lastGoodCanvasByClip.set(clip.clipIndex, cacheCanvas);
    }
    if (cacheCanvas.width !== gw || cacheCanvas.height !== gh) {
      cacheCanvas.width = gw;
      cacheCanvas.height = gh;
    }
    cacheCanvas.getContext("2d")?.drawImage(rawClipCanvas, 0, 0, gw, gh);
  } else {
    // Shield against any dropped GOP frame: hold last valid decoded frame (or verified heroCanvas!) — NEVER black!
    const fallback = safetyState.lastGoodCanvasByClip.get(clip.clipIndex) || clip.heroCanvas;
    if (fallback && fallback.width > 0 && fallback.height > 0) {
      rawClipCtx.drawImage(fallback, 0, 0, gw, gh);
    }
  }

  // Step 2: Apply Cinema Color Grading on 8-bit sRGB rawClipCanvas (with automatic CPU fallback if WebGL blacks out)
  let visualSource: HTMLCanvasElement = rawClipCanvas;
  let usedGpu = false;
  if (gradeUniforms.enabled && gpuGrader && gpuGrader.ready && !safetyState.gpuBlackoutDetected) {
    gpuGrader.resize(gw, gh);
    const graded = gpuGrader.grade(rawClipCanvas, gw, gh, gradeUniforms, -1);
    if (graded) {
      if (verifyGpuOutput && !probeSourceHasVisiblePixels(graded, clip.meanLuma)) {
        safetyState.gpuBlackoutDetected = true;
      } else {
        visualSource = graded;
        usedGpu = true;
      }
    }
  }

  const targetCtx = gradeUniforms.enabled && !usedGpu ? stageCtx : ctx;

  targetCtx.save();
  targetCtx.fillStyle = "#080a0f";
  targetCtx.fillRect(0, 0, W, H);

  if (framing === "blur_bg" && vw > vh) {
    const blur = getFastAmbientBlurCanvas();
    const bScale = Math.max(90 / vw, 160 / vh) * 1.05;
    const sbw = vw * bScale;
    const sbh = vh * bScale;
    blur.ctx.filter = "blur(2.5px)";
    blur.ctx.drawImage(visualSource, (90 - sbw) / 2, (160 - sbh) / 2, sbw, sbh);
    blur.ctx.filter = "none";
    blur.ctx.fillStyle = "rgba(6, 8, 13, 0.34)";
    blur.ctx.fillRect(0, 0, 90, 160);

    targetCtx.imageSmoothingEnabled = true;
    targetCtx.imageSmoothingQuality = "high";
    targetCtx.drawImage(blur.canvas, 0, 0, W, H);

    const fgScale = Math.min(W / vw, 1380 / vh) * zoomFactor;
    const fw = vw * fgScale;
    const fh = vh * fgScale;
    targetCtx.drawImage(visualSource, (W - fw) / 2, (H - fh) / 2, fw, fh);
  } else {
    const scale = Math.max(W / vw, H / vh) * zoomFactor;
    const dw = vw * scale;
    const dh = vh * scale;
    const dx = -Math.round((dw - W) * Math.max(0, Math.min(1, cropX)));
    const dy = -Math.round((dh - H) / 2);
    targetCtx.drawImage(visualSource, dx, dy, dw, dh);
  }
  targetCtx.restore();

  if (gradeUniforms.enabled && !usedGpu) {
    applyColorGradeCpuFallback(stageCanvas, ctx, W, H, gradeUniforms, -1);
  }
}

async function tryRenderWebCodecsMp4(
  input: ClipDirectorRenderInput,
  masterAudio: AudioBuffer | null,
  cues: SubtitleCueGroup[],
  gpuGrader: WebGlColorGrader | null,
): Promise<{ blob: Blob; coverBlob?: Blob; ext: "mp4" } | null> {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    return null;
  }

  const candidateCodecs = ["avc1.64002a", "avc1.4d002a", "avc1.42002a"];
  let chosenCodec = "";
  for (const codec of candidateCodecs) {
    const sup = await VideoEncoder.isConfigSupported({
      codec,
      width: W,
      height: H,
      bitrate: 7_500_000,
      framerate: FPS,
      avc: { format: "avc" },
    }).catch(() => ({ supported: false }));
    if (sup.supported) {
      chosenCodec = codec;
      break;
    }
  }
  if (!chosenCodec) return null;

  let useAudio = false;
  if (masterAudio && typeof AudioEncoder !== "undefined" && typeof AudioData !== "undefined") {
    const aSup = await AudioEncoder.isConfigSupported({
      codec: "mp4a.40.2",
      sampleRate: MASTER_SAMPLE_RATE,
      numberOfChannels: 2,
      bitrate: 160_000,
    }).catch(() => ({ supported: false }));
    useAudio = Boolean(aSup.supported);
  }

  const target = new ArrayBufferTarget();
  const muxer = new Mp4Muxer({
    target,
    video: { codec: "avc", width: W, height: H },
    ...(useAudio ? { audio: { codec: "aac", numberOfChannels: 2, sampleRate: MASTER_SAMPLE_RATE } } : {}),
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });

  const videoSanitizer = createVideoChunkSanitizer({
    container: "mp4",
    width: W,
    height: H,
    fps: FPS,
    codec: chosenCodec,
  });

  const audioSanitizer = createAudioChunkSanitizer({
    container: "mp4",
    sampleRate: MASTER_SAMPLE_RATE,
    channels: 2,
  });

  let encError: Error | null = null;
  const vEnc = new VideoEncoder({
    output: (chunk, meta) => {
      try {
        const raw = new Uint8Array(chunk.byteLength);
        chunk.copyTo(raw);
        const clean = videoSanitizer.sanitize({
          data: raw,
          type: chunk.type,
          timestamp: chunk.timestamp,
          duration: chunk.duration,
          meta,
        });
        muxer.addVideoChunkRaw(
          clean.data,
          clean.type,
          clean.timestampUs,
          clean.durationUs,
          clean.meta as any,
        );
      } catch (e: any) {
        encError = e instanceof Error ? e : new Error(String(e));
      }
    },
    error: (e) => {
      encError = new Error(e.message || "VideoEncoder error");
    },
  });

  vEnc.configure({
    codec: chosenCodec,
    width: W,
    height: H,
    bitrate: 7_500_000,
    framerate: FPS,
    avc: { format: "avc" },
  });

  let aEnc: AudioEncoder | null = null;
  if (useAudio) {
    aEnc = new AudioEncoder({
      output: (chunk, meta) => {
        try {
          const raw = new Uint8Array(chunk.byteLength);
          chunk.copyTo(raw);
          const clean = audioSanitizer.sanitize({
            data: raw,
            type: chunk.type,
            timestamp: chunk.timestamp,
            duration: chunk.duration,
            meta,
          });
          muxer.addAudioChunkRaw(
            clean.data,
            clean.type,
            clean.timestampUs,
            clean.durationUs,
            clean.meta as any,
          );
        } catch (e: any) {
          encError = e instanceof Error ? e : new Error(String(e));
        }
      },
      error: (e) => {
        encError = new Error(e.message || "AudioEncoder error");
      },
    });
    aEnc.configure({
      codec: "mp4a.40.2",
      sampleRate: MASTER_SAMPLE_RATE,
      numberOfChannels: 2,
      bitrate: 160_000,
    });
  }

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: !gpuGrader?.ready })!;

  const stageCanvas = document.createElement("canvas");
  stageCanvas.width = W;
  stageCanvas.height = H;
  const stageCtx = stageCanvas.getContext("2d")!;

  const { timeline, clips } = input;
  const totalFrames = Math.max(FPS, Math.ceil(timeline.totalDurationSec * FPS));
  const phone = input.dealerPhone || IS_AUTO_DEALER.phone;
  const address = input.dealerAddress || IS_AUTO_DEALER.address;
  const safetyState = createClipFrameSafetyState(clips);
  let prevSegIdx = -1;
  let activeHydratedClip: LoadedDirectorClip | null = null;
  let coverBlob: Blob | undefined;
  const coverTargetFrame = Math.min(10, Math.max(0, totalFrames - 1));

  const safeCloseEncoders = () => {
    try {
      if (vEnc.state !== "closed") vEnc.close();
    } catch {}
    try {
      if (aEnc && aEnc.state !== "closed") aEnc.close();
    } catch {}
  };

  for (let f = 0; f < totalFrames; f++) {
    if (input.abortSignal?.aborted) {
      safeCloseEncoders();
      throw new Error("RENDER_ABORTED");
    }
    if (encError) {
      safeCloseEncoders();
      throw encError;
    }
    const t = f / FPS;

    if (input.outroEnabled && timeline.outroDurationSec > 0 && t >= timeline.bodyDurationSec) {
      if (activeHydratedClip) {
        releaseVideoElementDecoder(activeHydratedClip.videoEl, activeHydratedClip.objectUrl);
        activeHydratedClip.objectUrl = "";
        activeHydratedClip = null;
      }
      drawOutroCard(
        ctx,
        input.selectedCar,
        input.customTitle,
        input.customPriceEur,
        phone,
        address,
        t - timeline.bodyDurationSec,
        timeline.outroDurationSec,
      );
    } else {
      const seg =
        timeline.segments.find((s) => t >= s.outStart && t < s.outEnd) ||
        timeline.segments[timeline.segments.length - 1];
      const clip = clips.find((c) => c.clipIndex === seg.clipIndex) || clips[0];
      const isCutBoundary = f === 0 || seg.idx !== prevSegIdx;
      prevSegIdx = seg.idx;

      const segDur = Math.max(0.2, seg.outEnd - seg.outStart);
      const localT = Math.max(0, t - seg.outStart);
      const srcT = Math.min(seg.endSec, seg.startSec + localT * seg.speed);

      // Stream 1 hardware video decoder at a time on iOS Safari so 5-15 4K clips NEVER exceed Jetsam RAM!
      if (!activeHydratedClip || activeHydratedClip.clipId !== clip.clipId) {
        if (activeHydratedClip) {
          releaseVideoElementDecoder(activeHydratedClip.videoEl, activeHydratedClip.objectUrl);
          activeHydratedClip.objectUrl = "";
        }
        await wakeSingleVideoDecoderOnIos(clip, srcT);
        activeHydratedClip = clip;
      } else {
        await seekFastForRender(clip.videoEl, srcT, isCutBoundary);
      }

      // Gentle luxury micro-zoom (1.00 -> 1.032) on B-roll, closer punch-in (1.07 -> 1.11) on continuation cuts
      const progressInSeg = Math.min(1, localT / segDur);
      const zoomFactor = seg.hasHumanSpeech
        ? 1.0
        : seg.isContinuationCut
          ? 1.07 + progressInSeg * 0.04
          : 1.0 + progressInSeg * 0.032;

      const activeVision = resolveClipActiveVisionAtTime(clip, srcT);
      const gradeUniforms = resolveEffectiveColorGrade(input.colorGrade, clip, activeVision.zone);
      await captureAndDrawGradedVideoFrame({
        ctx,
        clip,
        srcT,
        framing: seg.framing,
        cropX: seg.cropXRatio,
        zoomFactor,
        gradeUniforms,
        gpuGrader,
        stageCanvas,
        stageCtx,
        safetyState,
        verifyGpuOutput: f === 0 || isCutBoundary || f % 45 === 0,
      });

      // Clean subtle cinematic dip transition at cut boundaries (never black flash)
      if (seg.idx > 0 && localT < 0.14) {
        ctx.fillStyle = `rgba(6,8,12,${(1 - localT / 0.14) * 0.42})`;
        ctx.fillRect(0, 0, W, H);
      }

      if (input.brandingEnabled) {
        drawBrandingOverlay(
          ctx,
          input.selectedCar,
          input.customTitle,
          input.customPriceEur,
          input.zoneIndicatorEnabled !== false ? activeVision : null,
        );
      }

      // Live Engine Sound Visualizer Badge (switches dynamically from Startup -> Gas Rev!)
      if (
        timeline.carSoundSchedule &&
        input.carSoundConfig.showEngineBadge &&
        t >= timeline.carSoundSchedule.outStart &&
        t <= timeline.carSoundSchedule.outEnd
      ) {
        const engDur = Math.max(0.2, timeline.carSoundSchedule.outEnd - timeline.carSoundSchedule.outStart);
        const engLocal = t - timeline.carSoundSchedule.outStart;
        const alpha =
          engLocal < 0.18 ? engLocal / 0.18 : engLocal > engDur - 0.25 ? (engDur - engLocal) / 0.25 : 1;
        const badgeState = resolveEngineBadgeState(input.carSoundConfig, timeline.carSoundSchedule, engLocal);
        drawEngineSoundBadge(ctx, t, alpha, badgeState.text, badgeState.isGasPhase);
      }

      if (input.subtitlesEnabled && cues.length > 0) {
        drawSubtitleAtTime(ctx, cues, t);
      }
    }

    if (!coverBlob && f === coverTargetFrame) {
      coverBlob = await new Promise<Blob | undefined>((res) =>
        canvas.toBlob((b) => res(b || undefined), "image/jpeg", 0.88),
      );
    }

    const frame = new VideoFrame(canvas, {
      timestamp: Math.round((f * 1_000_000) / FPS),
      duration: Math.round(1_000_000 / FPS),
    });
    vEnc.encode(frame, { keyFrame: f % (FPS * 2) === 0 });
    frame.close();

    while (vEnc.encodeQueueSize > 8) {
      await new Promise((r) => setTimeout(r, 4));
    }

    if (f % 10 === 0) {
      const pct = 28 + Math.round((f / totalFrames) * 62);
      input.onProgress?.(
        pct,
        `Рендирам кадър ${f + 1}/${totalFrames} (1080×1920 Color Grading)...`,
      );
    }
  }

  // Encode stereo 48kHz AAC mastered soundtrack (Engine Startup & Rev FIRST + Human Voice + AI Narrator AFTER)
  if (aEnc && masterAudio) {
    input.onProgress?.(93, "Вграждам мастерираното аудио (двигател + глас) в MP4...");
    const ch0 = masterAudio.getChannelData(0);
    const ch1 = masterAudio.numberOfChannels > 1 ? masterAudio.getChannelData(1) : ch0;
    const totalSamples = masterAudio.length;
    const chunkFrames = 1024;

    for (let off = 0; off < totalSamples; off += chunkFrames) {
      if (input.abortSignal?.aborted) {
        safeCloseEncoders();
        throw new Error("RENDER_ABORTED");
      }
      if (encError) {
        safeCloseEncoders();
        throw encError;
      }
      const n = Math.min(chunkFrames, totalSamples - off);
      const planar = new Float32Array(n * 2);
      planar.set(ch0.subarray(off, off + n), 0);
      planar.set(ch1.subarray(off, off + n), n);
      const ad = new AudioData({
        format: "f32-planar",
        sampleRate: MASTER_SAMPLE_RATE,
        numberOfFrames: n,
        numberOfChannels: 2,
        timestamp: Math.round((off / MASTER_SAMPLE_RATE) * 1_000_000),
        data: planar,
      });
      aEnc.encode(ad);
      ad.close();
      if (aEnc.encodeQueueSize > 16) {
        await new Promise((r) => setTimeout(r, 2));
      }
    }
    await aEnc.flush();
    aEnc.close();
  }

  await vEnc.flush();
  vEnc.close();
  if (encError) throw encError;
  muxer.finalize();

  const outBytes = new Uint8Array(target.buffer);
  if (!hasMp4ValidVideoAndAudioConfigs(outBytes, { hasVideo: true, hasAudio: useAudio })) {
    return null;
  }

  return {
    blob: new Blob([outBytes], { type: "video/mp4" }),
    coverBlob,
    ext: "mp4",
  };
}

async function renderFallbackMediaRecorder(
  input: ClipDirectorRenderInput,
  masterAudio: AudioBuffer | null,
  cues: SubtitleCueGroup[],
  gpuGrader: WebGlColorGrader | null,
): Promise<{ blob: Blob; coverBlob?: Blob; ext: "mp4" | "webm" }> {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;

  const stageCanvas = document.createElement("canvas");
  stageCanvas.width = W;
  stageCanvas.height = H;
  const stageCtx = stageCanvas.getContext("2d")!;

  const stream = canvas.captureStream(FPS);
  let audioCtx: AudioContext | null = null;
  if (masterAudio) {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    audioCtx = new Ctx({ sampleRate: MASTER_SAMPLE_RATE });
    const dest = audioCtx.createMediaStreamDestination();
    const src = audioCtx.createBufferSource();
    src.buffer = masterAudio;
    src.connect(dest);
    dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
    if (audioCtx.state === "suspended") await audioCtx.resume().catch(() => {});
    src.start(0);
  }

  const mime =
    [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/mp4",
      "video/webm;codecs=vp9,opus",
      "video/webm",
    ].find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) || "";

  const recorder = new MediaRecorder(stream, {
    ...(mime ? { mimeType: mime } : {}),
    videoBitsPerSecond: 7_500_000,
  });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data?.size) chunks.push(e.data);
  };
  const stopped = new Promise<void>((res) => {
    recorder.onstop = () => res();
  });
  recorder.start(250);

  const { timeline, clips } = input;
  const phone = input.dealerPhone || IS_AUTO_DEALER.phone;
  const address = input.dealerAddress || IS_AUTO_DEALER.address;
  const safetyState = createClipFrameSafetyState(clips);
  let prevSegIdx = -1;
  let frameCounter = 0;
  let coverBlob: Blob | undefined;
  const startWall = performance.now();

  while (true) {
    if (input.abortSignal?.aborted) {
      try {
        recorder.stop();
      } catch {}
      if (audioCtx) audioCtx.close().catch(() => {});
      throw new Error("RENDER_ABORTED");
    }
    const t = (performance.now() - startWall) / 1000;
    if (t >= timeline.totalDurationSec) break;

    if (input.outroEnabled && timeline.outroDurationSec > 0 && t >= timeline.bodyDurationSec) {
      drawOutroCard(
        ctx,
        input.selectedCar,
        input.customTitle,
        input.customPriceEur,
        phone,
        address,
        t - timeline.bodyDurationSec,
        timeline.outroDurationSec,
      );
    } else {
      const seg =
        timeline.segments.find((s) => t >= s.outStart && t < s.outEnd) ||
        timeline.segments[timeline.segments.length - 1];
      const clip = clips.find((c) => c.clipIndex === seg.clipIndex) || clips[0];
      const isCutBoundary = frameCounter === 0 || seg.idx !== prevSegIdx;
      prevSegIdx = seg.idx;

      const localT = Math.max(0, t - seg.outStart);
      const srcT = Math.min(seg.endSec, seg.startSec + localT * seg.speed);
      await seekFastForRender(clip.videoEl, srcT, isCutBoundary);
      const activeVision = resolveClipActiveVisionAtTime(clip, srcT);
      const gradeUniforms = resolveEffectiveColorGrade(input.colorGrade, clip, activeVision.zone);
      await captureAndDrawGradedVideoFrame({
        ctx,
        clip,
        srcT,
        framing: seg.framing,
        cropX: seg.cropXRatio,
        zoomFactor: seg.isContinuationCut ? 1.08 : 1.0,
        gradeUniforms,
        gpuGrader,
        stageCanvas,
        stageCtx,
        safetyState,
        verifyGpuOutput: frameCounter === 0 || isCutBoundary,
      });
      if (input.brandingEnabled) {
        drawBrandingOverlay(
          ctx,
          input.selectedCar,
          input.customTitle,
          input.customPriceEur,
          input.zoneIndicatorEnabled !== false ? activeVision : null,
        );
      }
      if (
        timeline.carSoundSchedule &&
        input.carSoundConfig.showEngineBadge &&
        t >= timeline.carSoundSchedule.outStart &&
        t <= timeline.carSoundSchedule.outEnd
      ) {
        const engLocal = t - timeline.carSoundSchedule.outStart;
        const badgeState = resolveEngineBadgeState(input.carSoundConfig, timeline.carSoundSchedule, engLocal);
        drawEngineSoundBadge(ctx, t, 1, badgeState.text, badgeState.isGasPhase);
      }
      if (input.subtitlesEnabled && cues.length > 0) {
        drawSubtitleAtTime(ctx, cues, t);
      }
    }

    if (!coverBlob && frameCounter === 6) {
      coverBlob = await new Promise<Blob | undefined>((res) =>
        canvas.toBlob((b) => res(b || undefined), "image/jpeg", 0.88),
      );
    }

    frameCounter++;
    const pct = 30 + Math.min(66, Math.round((t / timeline.totalDurationSec) * 66));
    input.onProgress?.(
      pct,
      `Записвам видео (${t.toFixed(1)}s / ${timeline.totalDurationSec.toFixed(1)}s)...`,
    );
    await new Promise((r) => setTimeout(r, Math.round(1000 / FPS)));
  }

  recorder.stop();
  await stopped;
  if (audioCtx) audioCtx.close().catch(() => {});

  return {
    blob: new Blob(chunks, { type: mime || "video/webm" }),
    coverBlob,
    ext: mime.includes("mp4") ? "mp4" : "webm",
  };
}

/**
 * Full End-to-End Unified Studio Video Render:
 * 1. Optional Bulgarian Neural TTS synthesis (only if narrator enabled)
 * 2. Studio Audio Mastering: Car Engine Startup & Rev FIRST + Human Voice + AI Narrator AFTER
 * 3. Hydrated iOS VideoToolbox Decode + GPU Cinema Color Grading -> 1080x1920 30fps H.264 + AAC MP4!
 */
export async function renderUnifiedClipVideo(
  input: ClipDirectorRenderInput,
): Promise<ClipDirectorRenderResult> {
  // Keep screen awake & prevent aggressive background tab timer throttling during active render
  let keepAliveCtx: AudioContext | null = null;
  let keepAliveOsc: OscillatorNode | null = null;
  const wakeLockRef: { current: { release?: () => Promise<void> } | null } = { current: null };

  const acquireWakeLock = async () => {
    try {
      const navAny = navigator as unknown as {
        wakeLock?: { request?: (kind: "screen") => Promise<{ release?: () => Promise<void> }> };
      };
      if (navAny?.wakeLock?.request && document.visibilityState === "visible") {
        wakeLockRef.current = await navAny.wakeLock.request("screen");
      }
    } catch {}
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "visible" && !wakeLockRef.current) {
      void acquireWakeLock();
    }
  };

  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) {
      keepAliveCtx = new Ctx();
      await keepAliveCtx.resume().catch(() => {});
      const zeroGain = keepAliveCtx.createGain();
      zeroGain.gain.value = 0.00001;
      keepAliveOsc = keepAliveCtx.createOscillator();
      keepAliveOsc.frequency.value = 20;
      keepAliveOsc.connect(zeroGain);
      zeroGain.connect(keepAliveCtx.destination);
      keepAliveOsc.start();
    }
  } catch {}

  await acquireWakeLock();
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  try {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready.catch(() => {});
    }
    if (input.abortSignal?.aborted) throw new Error("RENDER_ABORTED");

    // Step 1: Synthesize AI Narrator only when narrator mode wants it
    let ttsResult: { audioBuffer: AudioBuffer | null; durationSec: number; label: string } = {
      audioBuffer: null,
      durationSec: 0,
      label: "Оригинален човешки глас",
    };

    if (
      input.voiceConfig.mode !== "human_only" &&
      input.voiceConfig.aiVoiceChoice !== "none" &&
      input.voiceoverText.trim().length > 0
    ) {
      input.onProgress?.(8, "Синтезирам български диктор...");
      ttsResult = await synthesizeOptionalNarratorTts(
        input.voiceoverText,
        input.voiceConfig.aiVoiceChoice,
        input.geminiApiKey,
      );
    }
    if (input.abortSignal?.aborted) throw new Error("RENDER_ABORTED");

    // Recompute exact timeline against the true synthesized TTS duration (Engine First -> AI Narrator After!)
    const effectiveTimeline = buildAllClipsTimeline({
      clips: input.clips,
      voiceConfig: input.voiceConfig,
      carSoundConfig: input.carSoundConfig,
      ttsDurationSec: ttsResult.durationSec,
      outroEnabled: input.outroEnabled,
    });
    const effectiveInput: ClipDirectorRenderInput = {
      ...input,
      timeline: effectiveTimeline,
    };

    // Step 2: Master multi-track audio (Engine Startup/Gas FIRST + Human Speech + AI Narrator AFTER)
    input.onProgress?.(16, "Мастерирам старта и газта на двигателя, гласа и аудио микса...");
    const neededAudioClipIndices = new Set(
      effectiveTimeline.segments.filter((s) => s.keepOriginalAudio).map((s) => s.clipIndex),
    );
    const clipAudioMap = new Map<number, AudioBuffer>();
    for (const c of input.clips) {
      if (!neededAudioClipIndices.has(c.clipIndex)) continue;
      const ab = await ensureClipAudioBuffer(c);
      if (ab) clipAudioMap.set(c.clipIndex, ab);
    }

    const masterAudio = await mixMasterTimelineAudio({
      timeline: effectiveTimeline,
      clipAudioMap,
      voiceConfig: input.voiceConfig,
      carSoundRawBuffer: input.carSoundRawBuffer,
      carSoundConfig: input.carSoundConfig,
      ttsAudioBuffer: ttsResult.audioBuffer,
      onProgress: (m) => input.onProgress?.(22, m),
    });
    // Free per-clip raw PCM buffers immediately before 1080x1920 video encoding begins!
    clipAudioMap.clear();
    if (input.abortSignal?.aborted) throw new Error("RENDER_ABORTED");

    const subtitleCues =
      ttsResult.audioBuffer && effectiveTimeline.narratorStartSec !== null
        ? buildSubtitleCueGroups(
            buildWordTimings(
              input.voiceoverText,
              ttsResult.durationSec,
              effectiveTimeline.narratorStartSec,
            ),
          )
        : [];

    // Release any preview WebGL context so iOS Safari never holds 2 simultaneous WebGL2 contexts
    input.onBeforeVideoEncode?.();

    // Step 3: Initialize single WebGL GPU Color Grader (WebCodecs wakes 1 active <video> decoder at a time!)
    const gpuGrader = new WebGlColorGrader(W, H);
    input.onProgress?.(
      27,
      gpuGrader.ready
        ? "Стартирам 1080×1920 H.264 рендер с WebGL2 Cinema Color Grading..."
        : "Стартирам 1080×1920 H.264 рендер с Color Grading...",
    );

    let rendered: { blob: Blob; coverBlob?: Blob; ext: "mp4" | "webm" } | null = null;
    try {
      try {
        rendered = await tryRenderWebCodecsMp4(
          effectiveInput,
          masterAudio,
          subtitleCues,
          gpuGrader,
        );
      } catch (err: any) {
        if (err?.message === "RENDER_ABORTED") throw err;
        console.warn("[clip-director] WebCodecs MP4 fallback triggered:", err);
      }
      if (!rendered) {
        await hydrateClipsForIosRender(effectiveInput.clips, effectiveTimeline);
        rendered = await renderFallbackMediaRecorder(
          effectiveInput,
          masterAudio,
          subtitleCues,
          gpuGrader,
        );
      }
    } finally {
      gpuGrader.dispose();
      for (const c of effectiveInput.clips) {
        releaseVideoElementDecoder(c.videoEl, c.objectUrl);
        c.objectUrl = "";
      }
    }

    const sizeMb = Math.round((rendered.blob.size / (1024 * 1024)) * 100) / 100;
    input.onProgress?.(
      100,
      `Готово! ${effectiveTimeline.includedClipIndices.length} клипа • ${effectiveTimeline.totalDurationSec.toFixed(1)}s (${sizeMb} MB) 1080×1920.`,
    );

    return {
      blob: rendered.blob,
      url: URL.createObjectURL(rendered.blob),
      coverBlob: rendered.coverBlob,
      coverUrl: rendered.coverBlob ? URL.createObjectURL(rendered.coverBlob) : undefined,
      ext: rendered.ext,
      durationSec: effectiveTimeline.totalDurationSec,
      sizeMb,
      clipsRenderedCount: effectiveTimeline.includedClipIndices.length,
      hadHumanSpeech: effectiveTimeline.speechWindows.length > 0,
      hadCarSound: Boolean(effectiveTimeline.carSoundSchedule && input.carSoundRawBuffer),
      ttsLabel: ttsResult.label,
    };
  } finally {
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    try {
      keepAliveOsc?.stop();
    } catch {}
    await wakeLockRef.current?.release?.().catch(() => {});
    await keepAliveCtx?.close?.().catch(() => {});
  }
}
