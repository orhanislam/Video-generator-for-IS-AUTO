/**
 * IS AUTO Varna — Detached Server-Side 1080x1920 Cinema Clip Director Renderer
 *
 * Allows multi-clip 9:16 Cinema Reels (with Car Engine Startup/Rev FX, Shure SM7B Bulgarian Narrator,
 * Sample-Locked Kinetic Subtitles, Cinema Color Grading, Speed Ramps & TikTok Safe-Zone Editorial HUD)
 * to render 100% autonomously on the Node.js / Docker server with FFmpeg + `@napi-rs/canvas` —
 * continuing to 100% completion EVEN WHEN SAFARI IS COMPLETELY CLOSED OR THE IPHONE IS TURNED OFF!
 */

import { execFile, spawn } from "child_process";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { promisify } from "util";
import { createCanvas, GlobalFonts, type SKRSContext2D } from "@napi-rs/canvas";
import {
  buildAllClipsTimeline,
  buildExpandedAudioShotsFromClipTimeline,
  DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
  IS_AUTO_DEALER,
  resolveClipActiveVisionAtTime,
  resolveEffectiveColorGrade,
  type CarSoundConfig,
  type ClipBackgroundAudioConfig,
  type ClipOpticalSummary,
  type ColorGradeConfig,
  type UnifiedRenderTimeline,
  type VoiceMixConfig,
} from "../shared/clip-director-engine.js";
import {
  analyzeVideoAtmosphereForAudio,
  synthesizeHalalStudioAtmosphereStereo,
} from "../shared/halal-natural-audio.js";
import { calculateCarLeasingQuote } from "../shared/leasing-calculator.js";
import type {
  CarListing,
  PhotoZone,
  RenderedVideoJob,
  ScriptSegment,
  TtsEngineType,
  WordTiming,
} from "../shared/types.js";
import {
  computeFileSha256,
  ensureDataDirs,
  readInventory,
  readJobs,
  readSettings,
  RENDERS_DIR,
  saveJob,
} from "./storage.js";
import { synthesizeSegmentedNarration } from "./tts-engine.js";

const execFileAsync = promisify(execFile);

try {
  GlobalFonts.registerFromPath(
    "/usr/share/fonts/truetype/roboto/unhinted/RobotoTTF/Roboto-Bold.ttf",
    "StudioSans",
  );
  GlobalFonts.registerFromPath(
    "/usr/share/fonts/truetype/roboto/unhinted/RobotoTTF/Roboto-Regular.ttf",
    "StudioSans",
  );
} catch {}
try {
  GlobalFonts.registerFromPath(
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "StudioFallback",
  );
  GlobalFonts.registerFromPath(
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "StudioFallback",
  );
} catch {}

const W = 1080;
const H = 1920;
const FPS = 30;
const MASTER_SAMPLE_RATE = 48000;
const FONT_STACK = '"StudioSans", "Roboto", "StudioFallback", "DejaVu Sans", sans-serif';

const TIKTOK_SAFE_ZONE = {
  topSafeY: 248,
  bottomSafeY: 1475,
  leftSafeX: 68,
  headerRightSafeX: 1012,
  lowerRightSafeX: 946,
  lowerCenterX: 506,
} as const;

export interface ServerClipRenderManifest {
  clipsMeta: ClipOpticalSummary[];
  selectedCarId: string | null;
  selectedCarSnapshot?: Partial<CarListing> | null;
  customTitle: string;
  customPriceEur: number;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  voiceoverText: string;
  socialCaption: string;
  hashtags: string[];
  carSoundConfig: CarSoundConfig;
  hasDedicatedCarSoundFile?: boolean;
  brandingEnabled: boolean;
  zoneIndicatorEnabled?: boolean;
  subtitlesEnabled: boolean;
  outroEnabled: boolean;
  speedRampsEnabled?: boolean;
  backgroundAudioConfig?: Partial<ClipBackgroundAudioConfig>;
  halalSfxEnabled?: boolean;
  dealerPhone?: string;
  dealerAddress?: string;
  photoStudioTtsEngine?: TtsEngineType;
  googleCloudApiKey?: string;
  googleCloudVoiceName?: string;
  geminiApiKey?: string;
  geminiVoiceName?: string;
  elevenLabsApiKey?: string;
  elevenLabsVoiceId?: string;
}

interface StagedServerClipJob {
  jobId: string;
  stagingDir: string;
  manifest: ServerClipRenderManifest;
  uploadedSlots: Map<string, string>;
  expectedClipSlots: number;
  started: boolean;
  job: RenderedVideoJob;
  createdAt: number;
}

interface WordTimingCue {
  text: string;
  startSec: number;
  endSec: number;
}

interface SubtitleCueGroup {
  start: number;
  end: number;
  words: WordTimingCue[];
}

interface NarratorPlacement {
  srcStartSec: number;
  srcEndSec: number;
  outStartSec: number;
}

const activeServerClipJobs = new Map<string, StagedServerClipJob>();

export function getActiveServerClipJobs(): RenderedVideoJob[] {
  return Array.from(activeServerClipJobs.values()).map((s) => s.job);
}

export async function getServerClipRenderJobById(
  jobId: string,
): Promise<RenderedVideoJob | null> {
  const active = activeServerClipJobs.get(jobId);
  if (active) return active.job;
  const saved = await readJobs();
  return saved.find((j) => j.id === jobId) || null;
}

export async function createDetachedServerClipRenderJob(
  manifest: ServerClipRenderManifest,
  onJobTrack?: (job: RenderedVideoJob) => void,
): Promise<{ jobId: string; job: RenderedVideoJob }> {
  await ensureDataDirs();
  const includedClips = (manifest.clipsMeta || []).filter((c) => c.included);
  if (includedClips.length === 0) {
    throw new Error("Няма включени видео клипове за сървърен рендер.");
  }

  const nowTs = Date.now();
  const safeCarSlug = String(manifest.selectedCarId || "clips")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .slice(0, 28);
  const jobId = `clip_job_${safeCarSlug}_${nowTs}`;
  const stagingDir = await fs.mkdtemp(path.join(os.tmpdir(), `isauto_clipsrv_${nowTs}_`));

  const priceText =
    manifest.selectedCarSnapshot?.priceText ||
    (manifest.customPriceEur > 0
      ? `${manifest.customPriceEur.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ")} €`
      : "");
  const fullCaption =
    `${manifest.socialCaption || ""}\n\n${(manifest.hashtags || []).join(" ")}`.trim() ||
    manifest.customTitle ||
    "IS AUTO Варна";

  const initialJob: RenderedVideoJob = {
    id: jobId,
    carId: manifest.selectedCarId || "custom_clips",
    carTitle: manifest.customTitle || manifest.selectedCarSnapshot?.title || "IS AUTO Варна",
    carPriceText: priceText,
    carSignature: manifest.selectedCarSnapshot?.carSignature || `sig_clipsrv_${nowTs}`,
    sourceUrl: manifest.selectedCarSnapshot?.sourceUrl || "https://isautovarna.mobile.bg",
    aspectRatio: "9:16",
    framingMode: "cinema_stage",
    ttsEngineUsed: `Облачен Сървърен Рендер • ${includedClips.length} клипа`,
    status: "queued",
    progress: 5,
    stageMessage: `Качване на ${includedClips.length} клипа към сървъра за фонов рендер...`,
    segments: [],
    wordTimings: [],
    durationSec: 0,
    videoMimeType: "video/mp4",
    caption: fullCaption,
    createdAt: nowTs,
    isAutopilot: false,
  };

  activeServerClipJobs.set(jobId, {
    jobId,
    stagingDir,
    manifest,
    uploadedSlots: new Map(),
    expectedClipSlots: (manifest.clipsMeta || []).length,
    started: false,
    job: initialJob,
    createdAt: nowTs,
  });
  onJobTrack?.(initialJob);

  return { jobId, job: initialJob };
}

export async function storeServerClipRenderMediaSlot(params: {
  jobId: string;
  slot: string;
  bytes: Buffer;
  filenameHint?: string;
  onJobTrack?: (job: RenderedVideoJob) => void;
}): Promise<RenderedVideoJob> {
  const entry = activeServerClipJobs.get(params.jobId);
  if (!entry) {
    throw new Error("Сървърната задача за рендиране не е намерена или е изтекла.");
  }
  if (!params.bytes || params.bytes.byteLength < 8) {
    throw new Error(`Празен медиен файл за слот ${params.slot}.`);
  }
  const cleanSlot = String(params.slot || "").replace(/[^a-zA-Z0-9_-]/g, "");
  const extMatch = String(params.filenameHint || "").match(/\.[a-zA-Z0-9]{2,5}$/);
  const ext = extMatch ? extMatch[0].toLowerCase() : ".mp4";
  const filePath = path.join(entry.stagingDir, `${cleanSlot}${ext}`);
  await fs.writeFile(filePath, params.bytes);
  entry.uploadedSlots.set(cleanSlot, filePath);

  const totalExpected =
    entry.manifest.clipsMeta.filter((c) => c.included).length +
    (entry.manifest.hasDedicatedCarSoundFile ? 1 : 0);
  const uploadedCount = entry.uploadedSlots.size;
  const pct = Math.min(18, 5 + Math.round((uploadedCount / Math.max(1, totalExpected)) * 13));
  entry.job = {
    ...entry.job,
    progress: pct,
    stageMessage: `Качени ${uploadedCount}/${Math.max(1, totalExpected)} файла на сървъра...`,
  };
  params.onJobTrack?.(entry.job);
  return entry.job;
}

export function startDetachedServerClipRenderJob(params: {
  jobId: string;
  onJobTrack?: (job: RenderedVideoJob) => void;
  onJobSettled?: (jobId: string) => void;
}): RenderedVideoJob {
  const entry = activeServerClipJobs.get(params.jobId);
  if (!entry) {
    throw new Error("Сървърната задача за рендиране не е намерена.");
  }
  if (entry.started) {
    return entry.job;
  }
  entry.started = true;
  entry.job = {
    ...entry.job,
    status: "synthesizing_tts",
    progress: 19,
    stageMessage:
      "Клиповете са на сървъра! Рендирането продължава автоматично дори при затворен Safari...",
  };
  params.onJobTrack?.(entry.job);

  // Launch completely detached from the HTTP request lifecycle!
  void executeServerClipRenderPipeline(entry, params.onJobTrack).finally(() => {
    params.onJobSettled?.(entry.jobId);
  });

  return entry.job;
}

function splitServerVoiceoverIntoSegments(rawText: string): ScriptSegment[] {
  const rawInput = String(rawText || "").trim();
  if (!rawInput) return [];

  const inferZone = (s: string): "interior" | "exterior" =>
    /интериор|салон|волан|седалк|табло|екран|навигац|панорам/iu.test(s)
      ? "interior"
      : "exterior";

  const explicitParagraphs = rawInput
    .split(/\r?\n\s*\r?\n+/u)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter((p) => p.length > 0);
  if (explicitParagraphs.length >= 2 && explicitParagraphs.every((p) => p.length <= 420)) {
    return explicitParagraphs.map((para, idx) => ({
      id: `cd_srv_seg_${idx}`,
      order: idx,
      label: `Сцена ${idx + 1}`,
      zone: inferZone(para),
      text: para,
      assignedPhotoIds: [],
    }));
  }

  const clean = rawInput.replace(/\s+/g, " ").trim();
  if (!clean) return [];

  const DOT_GUARD = "\uE000";
  const guarded = clean
    .replace(/(\d)\.(\d)/g, `$1${DOT_GUARD}$2`)
    .replace(
      /(?<![\p{L}\p{N}])(гр|Гр|ГР|бул|Бул|БУЛ|ул|Ул|УЛ|кв|Кв|сгр|Сгр|тел|Тел|ТЕЛ|обл|Обл)\./gu,
      `$1${DOT_GUARD}`,
    )
    .replace(/(?<![\p{L}\p{N}])([Жж])\.(\s*)([Кк])\./gu, `$1${DOT_GUARD}$2$3${DOT_GUARD}`)
    .replace(
      /(?<![\p{L}\p{N}])([Кк])\.(\s*)([Сс])\.(?!\s+\p{Lu})/gu,
      `$1${DOT_GUARD}$2$3${DOT_GUARD}`,
    )
    .replace(/(?<![\p{L}\p{N}])([Кк])\.(\s*)([Сс])\./gu, `$1${DOT_GUARD}$2$3.`)
    .replace(
      /(?<![\p{L}\p{N}])(куб|Куб)\.(\s*)(см|См)\.(?!\s+\p{Lu})/gu,
      `$1${DOT_GUARD}$2$3${DOT_GUARD}`,
    )
    .replace(/(?<![\p{L}\p{N}])(куб|Куб)\.(\s*)(см|См)\./gu, `$1${DOT_GUARD}$2$3.`)
    .replace(
      /(?<![\p{L}\p{N}])(г|Г|л|Л|мес|Мес|лв|Лв|ЛВ|ч|бр|Бр|км|Км|см|См|мм|хил|млн)\.(?!\s+\p{Lu})/gu,
      `$1${DOT_GUARD}`,
    );

  const rawSentences = guarded
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.replaceAll(DOT_GUARD, ".").trim())
    .filter((s) => s.length > 0);
  const sentences = rawSentences.length > 0 ? rawSentences : [clean];

  const finalUnits: Array<{ text: string; zone: "interior" | "exterior" }> = [];
  if (sentences.length >= 5) {
    for (const s of sentences) {
      const z = inferZone(s);
      const prev = finalUnits[finalUnits.length - 1];
      if (
        prev &&
        prev.zone === z &&
        !prev.text.includes(". ") &&
        !prev.text.includes("! ") &&
        !prev.text.includes("? ") &&
        prev.text.length + 1 + s.length <= 225
      ) {
        prev.text = `${prev.text} ${s}`;
      } else {
        finalUnits.push({ text: s, zone: z });
      }
    }
  } else {
    for (const s of sentences) {
      finalUnits.push({ text: s, zone: inferZone(s) });
    }
  }

  return finalUnits.map((unit, idx) => ({
    id: `cd_srv_seg_${idx}`,
    order: idx,
    label: `Фраза ${idx + 1}`,
    zone: unit.zone,
    text: unit.text,
    assignedPhotoIds: [],
  }));
}

function scheduleServerNarratorPlacements(params: {
  narratorStartSec: number | null;
  totalAudioDurSec: number;
  timedSegments: ReadonlyArray<ScriptSegment>;
  wordTimings: ReadonlyArray<WordTiming>;
  blockedWindows: ReadonlyArray<{ outStart: number; outEnd: number }>;
}): {
  placements: NarratorPlacement[];
  wordCues: WordTimingCue[];
  lastNarratorEndSec: number;
} {
  const { narratorStartSec, totalAudioDurSec, timedSegments, wordTimings, blockedWindows } =
    params;
  if (narratorStartSec === null || totalAudioDurSec <= 0.05) {
    return { placements: [], wordCues: [], lastNarratorEndSec: 0 };
  }

  const sortedBlocks = [...blockedWindows]
    .filter((b) => b.outEnd > b.outStart + 0.05)
    .sort((a, b) => a.outStart - b.outStart);

  const anyCollision = sortedBlocks.some(
    (b) =>
      b.outEnd > narratorStartSec + 0.04 &&
      b.outStart < narratorStartSec + totalAudioDurSec,
  );
  if (!anyCollision || timedSegments.length <= 1) {
    let startAt = narratorStartSec;
    for (const b of sortedBlocks) {
      if (startAt < b.outEnd + 0.18 && startAt + totalAudioDurSec > b.outStart - 0.08) {
        startAt = Math.max(startAt, Number((b.outEnd + 0.2).toFixed(3)));
      }
    }
    const wordCues: WordTimingCue[] = wordTimings.map((wt) => ({
      text: wt.word,
      startSec: Number((startAt + wt.start).toFixed(3)),
      endSec: Number((startAt + wt.end).toFixed(3)),
    }));
    return {
      placements: [{ srcStartSec: 0, srcEndSec: totalAudioDurSec, outStartSec: startAt }],
      wordCues,
      lastNarratorEndSec: Number((startAt + totalAudioDurSec).toFixed(3)),
    };
  }

  const placements: NarratorPlacement[] = [];
  const wordCues: WordTimingCue[] = [];
  let cursor = narratorStartSec;

  for (let i = 0; i < timedSegments.length; i++) {
    const seg = timedSegments[i];
    const srcStart = Math.max(0, seg.startSec ?? 0);
    const srcEnd =
      i === timedSegments.length - 1
        ? totalAudioDurSec
        : Math.min(
            totalAudioDurSec,
            timedSegments[i + 1]?.startSec ?? seg.endSec ?? totalAudioDurSec,
          );
    const segDur = Math.max(0.08, srcEnd - srcStart);

    let adjusted = true;
    let guard = 0;
    while (adjusted && guard++ < 16) {
      adjusted = false;
      for (const b of sortedBlocks) {
        if (cursor < b.outEnd + 0.18 && cursor + segDur > b.outStart - 0.1) {
          cursor = Number((b.outEnd + 0.22).toFixed(3));
          adjusted = true;
        }
      }
    }

    const outStart = cursor;
    placements.push({
      srcStartSec: Number(srcStart.toFixed(4)),
      srcEndSec: Number(srcEnd.toFixed(4)),
      outStartSec: Number(outStart.toFixed(4)),
    });

    const shift = outStart - srcStart;
    for (const wt of wordTimings.filter((w) => w.segmentId === seg.id)) {
      wordCues.push({
        text: wt.word,
        startSec: Number((wt.start + shift).toFixed(3)),
        endSec: Number((wt.end + shift).toFixed(3)),
      });
    }
    cursor = Number((outStart + segDur).toFixed(3));
  }

  return { placements, wordCues, lastNarratorEndSec: cursor };
}

function buildServerSubtitleCueGroups(timings: WordTimingCue[]): SubtitleCueGroup[] {
  if (!timings.length) return [];
  const groups: SubtitleCueGroup[] = [];
  let buf: WordTimingCue[] = [];
  for (const wt of timings) {
    const projected = [...buf, wt].map((x) => x.text).join(" ");
    const gap = buf.length ? wt.startSec - buf[buf.length - 1].endSec : 0;
    if (buf.length && (buf.length >= 3 || projected.length > 20 || gap >= 0.2)) {
      groups.push({ start: buf[0].startSec, end: buf[buf.length - 1].endSec, words: buf });
      buf = [];
    }
    buf.push(wt);
    if (/[.!?—…]$/.test(wt.text)) {
      groups.push({ start: buf[0].startSec, end: buf[buf.length - 1].endSec, words: buf });
      buf = [];
    }
  }
  if (buf.length) {
    groups.push({ start: buf[0].startSec, end: buf[buf.length - 1].endSec, words: buf });
  }
  return groups.map((c, idx) => {
    let end = Math.max(c.start + 0.22, c.end + 0.06);
    if (idx + 1 < groups.length) {
      end = Math.min(end, groups[idx + 1].start - 0.015);
    }
    return { start: c.start, end: Math.max(c.start + 0.1, end), words: c.words };
  });
}

function resampleLinearMono(src: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || src.length === 0) return src;
  const outLen = Math.max(1, Math.round((src.length * toRate) / fromRate));
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = src[Math.min(src.length - 1, idx)] || 0;
    const s1 = src[Math.min(src.length - 1, idx + 1)] || 0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

async function decodeSliceToMono48kWithFfmpeg(params: {
  inputPath: string;
  startSec: number;
  durationSec: number;
  afChain?: string;
  tmpDir: string;
  tag: string;
}): Promise<Float32Array | null> {
  const rawOut = path.join(params.tmpDir, `pcm_${params.tag}.f32`);
  try {
    const args = [
      "-y",
      "-v",
      "error",
      "-ss",
      Math.max(0, params.startSec).toFixed(3),
      "-t",
      Math.max(0.08, params.durationSec).toFixed(3),
      "-i",
      params.inputPath,
      ...(params.afChain ? ["-af", params.afChain] : []),
      "-f",
      "f32le",
      "-ac",
      "1",
      "-ar",
      String(MASTER_SAMPLE_RATE),
      rawOut,
    ];
    await execFileAsync("ffmpeg", args, { timeout: 45_000 });
    const buf = await fs.readFile(rawOut);
    if (buf.byteLength < 8) return null;
    return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  } catch {
    return null;
  } finally {
    await fs.unlink(rawOut).catch(() => {});
  }
}

async function writeStereo48kWav(
  left: Float32Array,
  right: Float32Array,
  outWavPath: string,
): Promise<void> {
  const frames = Math.min(left.length, right.length);
  const dataBytes = frames * 4; // 2 channels * 16-bit
  const buf = Buffer.allocUnsafe(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(2, 22); // Stereo
  buf.writeUInt32LE(MASTER_SAMPLE_RATE, 24);
  buf.writeUInt32LE(MASTER_SAMPLE_RATE * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < frames; i++) {
    let l = left[i];
    let r = right[i];
    if (Math.abs(l) > 0.91) {
      l = Math.sign(l) * (0.91 + 0.08 * Math.tanh((Math.abs(l) - 0.91) / 0.16));
    }
    if (Math.abs(r) > 0.91) {
      r = Math.sign(r) * (0.91 + 0.08 * Math.tanh((Math.abs(r) - 0.91) / 0.16));
    }
    const li = Math.round(Math.max(-1, Math.min(1, l)) * 32767);
    const ri = Math.round(Math.max(-1, Math.min(1, r)) * 32767);
    const off = 44 + i * 4;
    buf.writeInt16LE(li, off);
    buf.writeInt16LE(ri, off + 2);
  }
  await fs.writeFile(outWavPath, buf);
}

function drawRoundedRect(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function smoothstep01(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

function fitSingleLineFontPx(
  ctx: SKRSContext2D,
  text: string,
  maxWidth: number,
  maxPx: number,
  minPx: number,
  weight = 800,
): number {
  for (let px = maxPx; px >= minPx; px -= 2) {
    ctx.font = `${weight} ${px}px ${FONT_STACK}`;
    if (ctx.measureText(text).width <= maxWidth) return px;
  }
  ctx.font = `${weight} ${minPx}px ${FONT_STACK}`;
  return minPx;
}

function wrapLines(ctx: SKRSContext2D, text: string, maxW: number): string[] {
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

function drawServerHudFrame(params: {
  ctx: SKRSContext2D;
  t: number;
  timeline: UnifiedRenderTimeline;
  car: Partial<CarListing> | null;
  customTitle: string;
  customPriceEur: number;
  brandingEnabled: boolean;
  zoneIndicatorEnabled: boolean;
  subtitlesEnabled: boolean;
  outroEnabled: boolean;
  carSoundConfig: CarSoundConfig;
  cues: SubtitleCueGroup[];
  clipsByIdx: Map<number, ClipOpticalSummary>;
  phone: string;
  address: string;
}): void {
  const { ctx, t, timeline } = params;
  ctx.clearRect(0, 0, W, H);

  if (params.outroEnabled && timeline.outroDurationSec > 0 && t >= timeline.bodyDurationSec) {
    const localT = t - timeline.bodyDurationSec;
    const totalDur = timeline.outroDurationSec;
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, "#07090e");
    grad.addColorStop(0.5, "#121722");
    grad.addColorStop(1, "#06080c");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    const glow = ctx.createRadialGradient(W / 2, 680, 30, W / 2, 680, 520);
    glow.addColorStop(0, "rgba(230, 46, 61, 0.16)");
    glow.addColorStop(1, "rgba(230, 46, 61, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 160, W, 1040);

    ctx.save();
    if (localT < 0.25) ctx.globalAlpha = localT / 0.25;
    else if (localT > totalDur - 0.3) ctx.globalAlpha = Math.max(0, (totalDur - localT) / 0.3);

    const title = (params.customTitle || params.car?.title || "IS AUTO ВАРНА")
      .split("/")[0]
      .trim();
    const quote = calculateCarLeasingQuote({
      priceEur: params.customPriceEur || params.car?.priceEur || 0,
      priceText:
        params.car?.priceText ||
        (params.customPriceEur > 0 ? `${params.customPriceEur} €` : ""),
    });

    ctx.fillStyle = "#e62e3d";
    ctx.fillRect(180, 480, W - 360, 6);

    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#ffffff";
    ctx.font = `900 92px ${FONT_STACK}`;
    ctx.fillText("IS AUTO", W / 2, 608);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = `700 32px ${FONT_STACK}`;
    ctx.fillText("АВТОКЪЩА  •  ВАРНА", W / 2, 664);

    ctx.fillStyle = "#f8fafc";
    ctx.font = `800 40px ${FONT_STACK}`;
    const carLines = wrapLines(ctx, title.toUpperCase(), W - 220).slice(0, 2);
    let y = 748;
    for (const line of carLines) {
      ctx.fillText(line, W / 2, y);
      y += 52;
    }

    if (quote.hasPrice) {
      y += 18;
      drawRoundedRect(ctx, 110, y, W - 220, 174, 24);
      ctx.fillStyle = "rgba(18, 22, 33, 0.95)";
      ctx.fill();
      ctx.strokeStyle = "#e62e3d";
      ctx.lineWidth = 2.8;
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.font = `900 50px ${FONT_STACK}`;
      ctx.fillText(quote.priceBadgeText, W / 2, y + 72);

      ctx.fillStyle = "#fde047";
      ctx.font = `700 28px ${FONT_STACK}`;
      ctx.fillText(
        `Лизинг 20%: ${quote.downPaymentValueText}  •  ~${quote.monthlyValueText}`,
        W / 2,
        y + 134,
      );
      y += 204;
    } else {
      y += 22;
      ctx.fillStyle = "#fde047";
      ctx.font = `700 30px ${FONT_STACK}`;
      ctx.fillText("Гъвкав лизинг  •  Оглед и тест драйв", W / 2, y);
      y += 46;
    }

    ctx.fillStyle = "#ffffff";
    ctx.font = `900 50px ${FONT_STACK}`;
    ctx.fillText(`Тел. ${params.phone}`, W / 2, y + 58);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = `600 29px ${FONT_STACK}`;
    ctx.fillText(params.address, W / 2, y + 112);

    ctx.fillStyle = "#94a3b8";
    ctx.font = `600 27px ${FONT_STACK}`;
    ctx.fillText(IS_AUTO_DEALER.website, W / 2, y + 160);

    ctx.fillStyle = "#e62e3d";
    ctx.fillRect(360, y + 194, W - 720, 5);
    ctx.restore();
    return;
  }

  const seg =
    timeline.segments.find((s) => t >= s.outStart && t < s.outEnd) ||
    timeline.segments[timeline.segments.length - 1];
  const clipMeta = seg ? params.clipsByIdx.get(seg.clipIndex) : undefined;
  const localProgress =
    seg && seg.outEnd > seg.outStart
      ? Math.max(0, Math.min(1, (t - seg.outStart) / (seg.outEnd - seg.outStart)))
      : 0;
  const srcT = seg ? seg.startSec + localProgress * (seg.endSec - seg.startSec) : 0;
  const activeVision = clipMeta
    ? resolveClipActiveVisionAtTime(clipMeta, srcT)
    : { zone: "exterior" as PhotoZone, exactBadgeBg: "ЕКСТЕРИОР" };

  if (params.brandingEnabled) {
    const x0 = TIKTOK_SAFE_ZONE.leftSafeX;
    const rightMaxX = TIKTOK_SAFE_ZONE.headerRightSafeX;
    const maxColW = rightMaxX - x0;
    const entranceEase = 1 - Math.pow(1 - Math.max(0, Math.min(1, t / 0.42)), 3);
    let heroReveal = 1.0;
    if (timeline.bodyDurationSec > 11.5) {
      const collapseOut = 1 - smoothstep01((t - 5.2) / 0.65);
      const climaxIn = smoothstep01((t - (timeline.bodyDurationSec - 4.4)) / 0.65);
      heroReveal = Math.max(collapseOut, climaxIn);
    }

    const topGradH = Math.round(330 + heroReveal * 135);
    const gTop = ctx.createLinearGradient(0, 0, 0, topGradH);
    gTop.addColorStop(0, `rgba(6, 8, 13, ${(0.34 + heroReveal * 0.18).toFixed(3)})`);
    gTop.addColorStop(0.62, `rgba(6, 8, 13, ${(0.14 + heroReveal * 0.12).toFixed(3)})`);
    gTop.addColorStop(1, "rgba(6, 8, 13, 0)");
    ctx.fillStyle = gTop;
    ctx.fillRect(0, 0, W, topGradH);

    const gBot = ctx.createLinearGradient(0, H - 520, 0, H);
    gBot.addColorStop(0, "rgba(6, 8, 13, 0)");
    gBot.addColorStop(0.55, "rgba(6, 8, 13, 0.24)");
    gBot.addColorStop(1, "rgba(6, 8, 13, 0.56)");
    ctx.fillStyle = gBot;
    ctx.fillRect(0, H - 520, W, 520);

    const rawTitle = (params.customTitle || params.car?.title || "IS AUTO ВАРНА")
      .split("/")[0]
      .trim();
    const cleanUpperTitle = rawTitle.toUpperCase().slice(0, 44);
    const compactModelTitle = cleanUpperTitle.slice(0, 24);
    const quote = calculateCarLeasingQuote({
      priceEur: params.customPriceEur || params.car?.priceEur || 0,
      priceText:
        params.car?.priceText ||
        (params.customPriceEur > 0 ? `${params.customPriceEur} €` : ""),
    });

    const slideOffsetPx = Math.round((1 - entranceEase) * 18);
    const baseTopY = TIKTOK_SAFE_ZONE.topSafeY + 4 + slideOffsetPx;

    ctx.save();
    ctx.globalAlpha = Math.max(0.05, entranceEase);

    let rightReservedW = 0;
    if (params.zoneIndicatorEnabled && activeVision?.exactBadgeBg) {
      const isInt = activeVision.zone === "interior";
      const accent = isInt ? "#38bdf8" : "#e62e3d";
      const shortZoneLabel =
        heroReveal < 0.35
          ? isInt
            ? "ИНТЕРИОР"
            : "ЕКСТЕРИОР"
          : activeVision.exactBadgeBg.slice(0, 28);
      ctx.font = `800 19px ${FONT_STACK}`;
      const zw = Math.min(340, Math.round(ctx.measureText(shortZoneLabel).width + 50));
      const zx = rightMaxX - zw;

      drawRoundedRect(ctx, zx, baseTopY, zw, 46, 23);
      ctx.fillStyle = "rgba(10, 13, 20, 0.84)";
      ctx.fill();
      ctx.strokeStyle = isInt ? "rgba(56, 189, 248, 0.52)" : "rgba(230, 46, 61, 0.52)";
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(zx + 20, baseTopY + 23, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();

      ctx.fillStyle = "#f8fafc";
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillText(shortZoneLabel, zx + 33, baseTopY + 24);
      rightReservedW = zw + 14;
    }

    if (heroReveal < 0.98) {
      const compactAlpha = 1 - heroReveal;
      ctx.save();
      ctx.globalAlpha = entranceEase * compactAlpha;
      const availCompactW = Math.max(260, maxColW - rightReservedW);
      const compactText = quote.hasPrice
        ? `IS AUTO  •  ${compactModelTitle}  •  ${quote.priceBadgeText}`
        : `IS AUTO ВАРНА  •  ${compactModelTitle}`;
      const cPx = fitSingleLineFontPx(ctx, compactText, availCompactW - 44, 22, 16, 800);
      ctx.font = `800 ${cPx}px ${FONT_STACK}`;
      const cw = Math.min(availCompactW, Math.round(ctx.measureText(compactText).width + 42));

      drawRoundedRect(ctx, x0, baseTopY, cw, 46, 14);
      ctx.fillStyle = "rgba(10, 13, 20, 0.82)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      drawRoundedRect(ctx, x0, baseTopY, 8, 46, 4);
      ctx.fillStyle = "#e62e3d";
      ctx.fill();

      ctx.fillStyle = "#ffffff";
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillText(compactText, x0 + 21, baseTopY + 24);
      ctx.restore();
    }

    if (heroReveal > 0.02) {
      ctx.save();
      ctx.globalAlpha = entranceEase * heroReveal;

      let yCur = baseTopY;
      ctx.font = `800 22px ${FONT_STACK}`;
      const brandTxt = "IS AUTO  •  ВАРНА";
      const bw = Math.min(
        maxColW - rightReservedW,
        Math.round(ctx.measureText(brandTxt).width + 42),
      );

      drawRoundedRect(ctx, x0, yCur, bw, 46, 13);
      ctx.fillStyle = "rgba(10, 13, 20, 0.86)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
      ctx.lineWidth = 1.6;
      ctx.stroke();

      drawRoundedRect(ctx, x0, yCur, 8, 46, 4);
      ctx.fillStyle = "#e62e3d";
      ctx.fill();

      ctx.fillStyle = "#ffffff";
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillText(brandTxt, x0 + 22, yCur + 24);

      yCur += 58;
      const titleFontPx = cleanUpperTitle.length > 26 ? 36 : 42;
      ctx.font = `900 ${titleFontPx}px ${FONT_STACK}`;
      ctx.textBaseline = "top";
      ctx.lineJoin = "round";
      const titleLines = wrapLines(ctx, cleanUpperTitle, maxColW - 20).slice(0, 2);

      for (const line of titleLines) {
        ctx.lineWidth = 5;
        ctx.strokeStyle = "rgba(6, 8, 13, 0.92)";
        ctx.strokeText(line, x0, yCur);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(line, x0, yCur);
        yCur += titleFontPx + 8;
      }

      if (quote.hasPrice) {
        yCur += 6;
        const priceText = quote.priceBadgeText;
        const leaseText = `Лизинг 20%: ${quote.downPaymentValueText} • ~${quote.monthlyValueText}`;

        ctx.font = `900 28px ${FONT_STACK}`;
        const pw = Math.round(ctx.measureText(priceText).width + 36);
        drawRoundedRect(ctx, x0, yCur, pw, 48, 12);
        ctx.fillStyle = "#e62e3d";
        ctx.fill();

        ctx.fillStyle = "#ffffff";
        ctx.textBaseline = "middle";
        ctx.fillText(priceText, x0 + 18, yCur + 25);

        const lx = x0 + pw + 10;
        const availLeaseW = rightMaxX - lx;
        if (availLeaseW >= 210) {
          const lPx = fitSingleLineFontPx(ctx, leaseText, availLeaseW - 28, 21, 15, 700);
          ctx.font = `700 ${lPx}px ${FONT_STACK}`;
          const lw = Math.min(availLeaseW, Math.round(ctx.measureText(leaseText).width + 30));
          drawRoundedRect(ctx, lx, yCur + 2, lw, 44, 12);
          ctx.fillStyle = "rgba(10, 13, 20, 0.85)";
          ctx.fill();
          ctx.strokeStyle = "rgba(248, 196, 72, 0.55)";
          ctx.lineWidth = 1.6;
          ctx.stroke();

          ctx.fillStyle = "#fde047";
          ctx.fillText(leaseText, lx + 15, yCur + 25);
        }
      }
      ctx.restore();
    }

    ctx.restore();
  }

  // Engine Startup / Gas Rev Badge
  if (
    timeline.carSoundSchedule &&
    params.carSoundConfig.showEngineBadge &&
    t >= timeline.carSoundSchedule.outStart &&
    t <= timeline.carSoundSchedule.outEnd
  ) {
    const engDur = Math.max(
      0.2,
      timeline.carSoundSchedule.outEnd - timeline.carSoundSchedule.outStart,
    );
    const engLocal = t - timeline.carSoundSchedule.outStart;
    const alpha =
      engLocal < 0.18
        ? engLocal / 0.18
        : engLocal > engDur - 0.25
          ? (engDur - engLocal) / 0.25
          : 1;
    const hasStartup = params.carSoundConfig.detectedStartupSec != null;
    const hasGas = params.carSoundConfig.detectedFirstGasSec != null;
    let badgeText = "ЗВУК НА ДВИГАТЕЛЯ";
    let isGasPhase = true;
    if (hasStartup && hasGas && timeline.carSoundSchedule.gasPhaseOffsetSec != null) {
      if (engLocal < Math.max(0.55, timeline.carSoundSchedule.gasPhaseOffsetSec)) {
        badgeText = "СТАРТ НА ДВИГАТЕЛЯ";
        isGasPhase = false;
      } else {
        badgeText = "ПОДАВАНЕ НА ГАЗ • ДВИГАТЕЛ";
        isGasPhase = true;
      }
    } else if (hasGas) {
      badgeText = "ПОДАВАНЕ НА ГАЗ • ДВИГАТЕЛ";
    } else if (hasStartup) {
      badgeText = "СТАРТ НА ДВИГАТЕЛЯ";
      isGasPhase = false;
    }

    if (alpha > 0.02) {
      const safeLeft = TIKTOK_SAFE_ZONE.leftSafeX;
      const safeRight = TIKTOK_SAFE_ZONE.lowerRightSafeX;
      const maxSafeW = safeRight - safeLeft;
      const centerX = TIKTOK_SAFE_ZONE.lowerCenterX;

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      const fontPx = fitSingleLineFontPx(ctx, badgeText, maxSafeW - 130, 22, 17, 800);
      ctx.font = `800 ${fontPx}px ${FONT_STACK}`;
      const txtW = ctx.measureText(badgeText).width;
      const pillW = Math.min(maxSafeW, Math.max(380, Math.round(txtW + 124)));
      const pillH = 58;
      const x = Math.max(safeLeft, Math.min(safeRight - pillW, Math.round(centerX - pillW / 2)));
      const y = 1252;

      const accent = isGasPhase ? "#e62e3d" : "#38bdf8";
      drawRoundedRect(ctx, x, y, pillW, pillH, 29);
      ctx.fillStyle = "rgba(10, 13, 20, 0.88)";
      ctx.fill();
      ctx.strokeStyle = isGasPhase ? "rgba(230, 46, 61, 0.85)" : "rgba(56, 189, 248, 0.85)";
      ctx.lineWidth = 2.2;
      ctx.stroke();

      const barX0 = x + 24;
      const barMidY = y + pillH / 2;
      ctx.fillStyle = accent;
      for (let i = 0; i < 6; i++) {
        const freq = isGasPhase ? 16 : 10;
        const wave = 0.35 + 0.65 * Math.abs(Math.sin(t * freq + i * 1.15));
        const bh = 9 + wave * 21;
        drawRoundedRect(ctx, barX0 + i * 9, barMidY - bh / 2, 5.5, bh, 2.75);
        ctx.fill();
      }

      ctx.fillStyle = "#ffffff";
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillText(badgeText, barX0 + 68, barMidY + 1);
      ctx.restore();
    }
  }

  // Kinetic Spring-Pop Subtitles inside TikTok Safe Zone
  if (params.subtitlesEnabled && params.cues.length > 0) {
    const cue = params.cues.find((c) => t >= c.start && t <= c.end);
    if (cue && cue.words.length > 0) {
      const safeLeft = TIKTOK_SAFE_ZONE.leftSafeX;
      const safeRight = TIKTOK_SAFE_ZONE.lowerRightSafeX;
      const maxOuterW = safeRight - safeLeft;
      const maxInnerW = maxOuterW - 56;
      const centerX = TIKTOK_SAFE_ZONE.lowerCenterX;

      const age = Math.max(0, t - cue.start);
      const popProgress = Math.min(1, age / 0.085);
      const popScale = 0.94 + 0.06 * (1 - Math.pow(1 - popProgress, 3));

      ctx.save();
      ctx.font = `900 44px ${FONT_STACK}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";

      const spaceW = ctx.measureText(" ").width * 1.16;
      const items = cue.words.map((wt, idx) => {
        const label = wt.text.toUpperCase();
        return { wt, idx, label, width: ctx.measureText(label).width };
      });

      const lines: Array<typeof items> = [];
      let curLine: typeof items = [];
      let curLineW = 0;
      for (const it of items) {
        if (curLine.length > 0 && curLineW + spaceW + it.width > maxInnerW) {
          lines.push(curLine);
          curLine = [it];
          curLineW = it.width;
        } else {
          curLine.push(it);
          curLineW += (curLine.length > 1 ? spaceW : 0) + it.width;
        }
      }
      if (curLine.length > 0) lines.push(curLine);

      let activeIdx = items.findIndex(
        (it) => t >= it.wt.startSec - 0.015 && t <= it.wt.endSec + 0.045,
      );
      if (activeIdx === -1) {
        for (let i = items.length - 1; i >= 0; i--) {
          if (t >= items[i].wt.startSec) {
            activeIdx = i;
            break;
          }
        }
        if (activeIdx === -1) activeIdx = 0;
      }

      const lineH = 54;
      const boxH = lines.length * lineH + 26;
      let widestLine = 0;
      for (const ln of lines) {
        const lw =
          ln.reduce((acc, it) => acc + it.width, 0) + spaceW * Math.max(0, ln.length - 1);
        if (lw > widestLine) widestLine = lw;
      }
      const boxW = Math.min(maxOuterW, Math.round(widestLine + 52));
      const anchorCenterY = lines.length > 1 ? 1378 : 1388;
      const clampedCenterX = Math.max(
        safeLeft + boxW / 2,
        Math.min(safeRight - boxW / 2, centerX),
      );

      ctx.translate(clampedCenterX, anchorCenterY);
      ctx.scale(popScale, popScale);
      ctx.translate(-clampedCenterX, -anchorCenterY);

      const boxX = Math.round(clampedCenterX - boxW / 2);
      const boxY = Math.round(anchorCenterY - boxH / 2);

      drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 20);
      ctx.fillStyle = "rgba(8, 10, 16, 0.80)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = 1.6;
      ctx.stroke();

      lines.forEach((ln, lIdx) => {
        const lw =
          ln.reduce((acc, it) => acc + it.width, 0) + spaceW * Math.max(0, ln.length - 1);
        let curX = clampedCenterX - lw / 2;
        const yMid = boxY + 13 + lIdx * lineH + lineH / 2;

        for (const it of ln) {
          const isActive = it.idx === activeIdx;
          const drawW = Math.min(it.width, maxInnerW);
          if (isActive) {
            drawRoundedRect(ctx, curX - 10, yMid - 25, drawW + 20, 50, 13);
            ctx.fillStyle = "#e62e3d";
            ctx.fill();
          }
          ctx.lineJoin = "round";
          ctx.lineWidth = 6;
          ctx.strokeStyle = "rgba(5, 7, 12, 0.94)";
          ctx.strokeText(it.label, curX, yMid + 1);
          ctx.fillStyle = isActive || it.idx < activeIdx ? "#ffffff" : "#e2e8f0";
          ctx.fillText(it.label, curX, yMid + 1);
          curX += drawW + spaceW;
        }
      });

      ctx.restore();
    }
  }
}

function buildFfmpegGradeFilter(
  grade: ReturnType<typeof resolveEffectiveColorGrade>,
  cropXRatio = 0.5,
  framing: "smart_crop" | "blur_bg" = "smart_crop",
  isHorizontal = false,
  cropYRatio = 0.52,
): string {
  const cx = Math.max(0, Math.min(1, Number.isFinite(cropXRatio) ? cropXRatio : 0.5));
  const cy = Math.max(0.15, Math.min(0.85, Number.isFinite(cropYRatio) ? cropYRatio : 0.52));
  const filters: string[] = [];

  if (framing === "blur_bg" && isHorizontal) {
    // Full horizontal car over blurred 9:16 glass background
    const eqChain = buildGradeOnlyFilter(grade);
    return (
      `split=2[bg][fg];` +
      `[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=24:2,eq=brightness=-0.18[bgb];` +
      `[fg]scale=${W}:1360:force_original_aspect_ratio=decrease:flags=lanczos[fgs];` +
      `[bgb][fgs]overlay=(W-w)/2:(H-h)/2${eqChain ? `,${eqChain}` : ""}`
    );
  }

  // Direct 9:16 optical crop from native 4K/1080p frame preserving subjectCenterX & subjectCenterY
  filters.push(
    `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos`,
    `crop=${W}:${H}:(in_w-${W})*${cx.toFixed(3)}:(in_h-${H})*${cy.toFixed(3)}`,
  );
  const gradePart = buildGradeOnlyFilter(grade);
  if (gradePart) filters.push(gradePart);
  return filters.join(",");
}

function buildGradeOnlyFilter(grade: ReturnType<typeof resolveEffectiveColorGrade>): string {
  if (!grade.enabled) return "";
  const parts: string[] = [];
  if (grade.clarity > 0.02) {
    const amount = Math.min(1.6, Number((grade.clarity * 1.45).toFixed(2)));
    parts.push(`unsharp=5:5:${amount}:5:5:0.0`);
  }
  const brightness = Math.max(-0.25, Math.min(0.25, Number((grade.exposure * 0.22 + grade.shadows * 0.06).toFixed(3))));
  const contrast = Math.max(0.8, Math.min(1.45, Number(grade.contrast.toFixed(3))));
  const saturation = Math.max(0.6, Math.min(1.55, Number((grade.saturation + grade.vibrance * 0.55).toFixed(3))));
  parts.push(`eq=contrast=${contrast}:brightness=${brightness}:saturation=${saturation}`);

  const rs = Math.max(-0.2, Math.min(0.2, Number(grade.shadowTintRgb[0].toFixed(3))));
  const gs = Math.max(-0.2, Math.min(0.2, Number(grade.shadowTintRgb[1].toFixed(3))));
  const bs = Math.max(-0.2, Math.min(0.2, Number(grade.shadowTintRgb[2].toFixed(3))));
  const rh = Math.max(-0.2, Math.min(0.2, Number((grade.highlightTintRgb[0] + grade.temperature * 0.08).toFixed(3))));
  const gh = Math.max(-0.2, Math.min(0.2, Number(grade.highlightTintRgb[1].toFixed(3))));
  const bh = Math.max(-0.2, Math.min(0.2, Number((grade.highlightTintRgb[2] - grade.temperature * 0.08).toFixed(3))));
  if (
    Math.abs(rs) > 0.005 ||
    Math.abs(gs) > 0.005 ||
    Math.abs(bs) > 0.005 ||
    Math.abs(rh) > 0.005 ||
    Math.abs(bh) > 0.005
  ) {
    parts.push(`colorbalance=rs=${rs}:gs=${gs}:bs=${bs}:rh=${rh}:gh=${gh}:bh=${bh}`);
  }
  if (grade.vignette > 0.03) {
    const angle = (Math.PI / 5) * Math.min(1.2, 0.5 + grade.vignette);
    parts.push(`vignette=angle=${angle.toFixed(3)}`);
  }
  return parts.join(",");
}

async function executeServerClipRenderPipeline(
  entry: StagedServerClipJob,
  onJobTrack?: (job: RenderedVideoJob) => void,
): Promise<void> {
  const { manifest, stagingDir, jobId } = entry;
  const updateState = (patch: Partial<RenderedVideoJob>) => {
    entry.job = { ...entry.job, ...patch };
    onJobTrack?.(entry.job);
  };

  try {
    const [settings, inventory] = await Promise.all([readSettings(), readInventory()]);
    const matchedCar =
      (manifest.selectedCarId
        ? inventory.find((c) => c.id === manifest.selectedCarId)
        : null) ||
      manifest.selectedCarSnapshot ||
      null;

    // 1. Synthesize Bulgarian Shure SM7B Narrator + Sample-Locked Word Timings
    let ttsPcm48k: Float32Array | null = null;
    let ttsDurationSec = 0;
    let ttsLabel = "Оригинален човешки глас";
    let wordTimings: WordTiming[] = [];
    let timedSegments: ScriptSegment[] = [];

    if (
      manifest.voiceConfig.mode !== "human_only" &&
      manifest.voiceConfig.aiVoiceChoice !== "none" &&
      manifest.voiceoverText.trim().length > 0
    ) {
      updateState({
        status: "synthesizing_tts",
        progress: 21,
        stageMessage: "Сървърът синтезира студиен български диктор (SM7B Master)...",
      });

      const voiceSegments = splitServerVoiceoverIntoSegments(manifest.voiceoverText);
      if (voiceSegments.length > 0) {
        const choice = manifest.voiceConfig.aiVoiceChoice;
        const gemKey = (manifest.geminiApiKey || settings.geminiApiKey || "").trim();
        const elKey = (manifest.elevenLabsApiKey || settings.elevenLabsApiKey || "").trim();
        const cloudKey = (
          manifest.googleCloudApiKey ||
          settings.googleCloudTtsApiKey ||
          ""
        ).trim();
        const hasGem = Boolean(gemKey && !gemKey.includes("••••"));
        const hasEl = Boolean(elKey && !elKey.includes("••••"));
        const hasCloud = Boolean(cloudKey && !cloudKey.includes("••••"));

        let engine: TtsEngineType = "google_free";
        if (choice === "photo_studio") {
          const studioEngine =
            manifest.photoStudioTtsEngine ||
            settings.ttsEngine ||
            (hasGem
              ? "gemini_studio"
              : hasEl
                ? "elevenlabs"
                : hasCloud
                  ? "google_cloud"
                  : "google_free");
          if (studioEngine === "gemini_studio" && hasGem) engine = "gemini_studio";
          else if (studioEngine === "elevenlabs" && hasEl) engine = "elevenlabs";
          else if (studioEngine === "google_cloud" && hasCloud) engine = "google_cloud";
          else engine = "google_free";
        } else if (choice === "elevenlabs_adam" && hasEl) {
          engine = "elevenlabs";
        } else if ((choice === "gemini_male" || choice === "gemini_female") && hasGem) {
          engine = "gemini_studio";
        }

        const isFemale = choice === "kalina" || choice === "gemini_female";
        const studioGemVoice =
          (manifest.geminiVoiceName || settings.geminiVoiceName || "").trim() || "Charon";
        const resolvedGemVoice =
          choice === "photo_studio"
            ? studioGemVoice
            : isFemale
              ? "Aoede"
              : studioGemVoice !== "Aoede" && studioGemVoice !== "Kore"
                ? studioGemVoice
                : "Charon";
        const resolvedCloudVoice =
          engine === "google_cloud"
            ? manifest.googleCloudVoiceName || settings.googleCloudVoiceName || "bg-BG-Standard-A"
            : isFemale
              ? "bg-BG-KalinaNeural"
              : "bg-BG-BorislavNeural";

        const masterTtsMp3 = path.join(stagingDir, "narrator_master.mp3");
        try {
          const synth = await synthesizeSegmentedNarration({
            segments: voiceSegments,
            engine,
            googleCloudApiKey: cloudKey,
            googleCloudVoiceName: resolvedCloudVoice,
            geminiApiKey: gemKey,
            geminiVoiceName: resolvedGemVoice,
            elevenLabsApiKey: elKey,
            elevenLabsVoiceId:
              manifest.elevenLabsVoiceId || settings.elevenLabsVoiceId || "pNInz6obpgDQGcFmaJgB",
            outputMasterMp3Path: masterTtsMp3,
          });
          ttsPcm48k = resampleLinearMono(synth.masterPcm, synth.sampleRate, MASTER_SAMPLE_RATE);
          ttsDurationSec = synth.totalDurationSec;
          ttsLabel = synth.engineUsedLabel;
          wordTimings = synth.wordTimings;
          timedSegments = synth.timedSegments;
        } catch {
          // Fallback to built-in keyless BorislavNeural if external key failed
          if (engine !== "google_free") {
            const synth = await synthesizeSegmentedNarration({
              segments: voiceSegments,
              engine: "google_free",
              googleCloudVoiceName: isFemale ? "bg-BG-KalinaNeural" : "bg-BG-BorislavNeural",
              outputMasterMp3Path: masterTtsMp3,
            });
            ttsPcm48k = resampleLinearMono(synth.masterPcm, synth.sampleRate, MASTER_SAMPLE_RATE);
            ttsDurationSec = synth.totalDurationSec;
            ttsLabel = synth.engineUsedLabel;
            wordTimings = synth.wordTimings;
            timedSegments = synth.timedSegments;
          }
        }
      }
    }

    // 2. Build Exact Unified Timeline & Sample-Locked Narrator Sentence Placements
    let timeline = buildAllClipsTimeline({
      clips: manifest.clipsMeta,
      voiceConfig: manifest.voiceConfig,
      carSoundConfig: manifest.carSoundConfig,
      ttsDurationSec,
      outroEnabled: manifest.outroEnabled,
      speedRampsEnabled: manifest.speedRampsEnabled,
    });

    let narratorPlan = scheduleServerNarratorPlacements({
      narratorStartSec: timeline.narratorStartSec,
      totalAudioDurSec: ttsDurationSec,
      timedSegments,
      wordTimings,
      blockedWindows:
        manifest.voiceConfig.mode === "smart_human_first"
          ? timeline.speechWindows.map((sw) => ({ outStart: sw.outStart, outEnd: sw.outEnd }))
          : [],
    });

    if (
      ttsPcm48k &&
      narratorPlan.placements.length > 0 &&
      timeline.narratorStartSec !== null &&
      narratorPlan.lastNarratorEndSec + 0.35 > timeline.bodyDurationSec
    ) {
      const requiredSpan = Math.max(
        ttsDurationSec,
        narratorPlan.lastNarratorEndSec - timeline.narratorStartSec + 0.35,
      );
      timeline = buildAllClipsTimeline({
        clips: manifest.clipsMeta,
        voiceConfig: manifest.voiceConfig,
        carSoundConfig: manifest.carSoundConfig,
        ttsDurationSec: requiredSpan,
        outroEnabled: manifest.outroEnabled,
        speedRampsEnabled: manifest.speedRampsEnabled,
      });
      narratorPlan = scheduleServerNarratorPlacements({
        narratorStartSec: timeline.narratorStartSec,
        totalAudioDurSec: ttsDurationSec,
        timedSegments,
        wordTimings,
        blockedWindows:
          manifest.voiceConfig.mode === "smart_human_first"
            ? timeline.speechWindows.map((sw) => ({ outStart: sw.outStart, outEnd: sw.outEnd }))
            : [],
      });
    }

    const subtitleCues =
      ttsPcm48k && narratorPlan.wordCues.length > 0
        ? buildServerSubtitleCueGroups(narratorPlan.wordCues)
        : [];

    // 3. Master Multi-Track 48kHz Stereo Audio (Human Speech + Engine Startup/Rev + SM7B Narrator + Halal Foley)
    updateState({
      status: "rendering_video",
      progress: 28,
      stageMessage: "Мастериране на двигателя, SM7B гласа и аудио микса на сървъра...",
    });

    const totalAudioSamples = Math.max(
      1024,
      Math.ceil(timeline.totalDurationSec * MASTER_SAMPLE_RATE),
    );
    const mixLeft = new Float32Array(totalAudioSamples);
    const mixRight = new Float32Array(totalAudioSamples);
    const voiceRefPcm = new Float32Array(totalAudioSamples);
    const hasActiveNarrator = Boolean(ttsPcm48k && narratorPlan.placements.length > 0);

    const bgCfg: ClipBackgroundAudioConfig = {
      ...DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
      ...(manifest.halalSfxEnabled !== undefined
        ? { sfxEnabled: manifest.halalSfxEnabled }
        : {}),
      ...(manifest.backgroundAudioConfig || {}),
    };

    const expandedAudioShots = buildExpandedAudioShotsFromClipTimeline(
      timeline,
      manifest.clipsMeta,
    );
    const activeEngineWindow: Array<{ startSec: number; endSec: number }> = [];
    if (timeline.carSoundSchedule && manifest.carSoundConfig.enabled) {
      activeEngineWindow.push({
        startSec: timeline.carSoundSchedule.outStart,
        endSec: timeline.carSoundSchedule.outEnd,
      });
    }
    for (const seg of timeline.segments) {
      if (
        timeline.carSoundSchedule &&
        timeline.carSoundSchedule.replacesClipIndex === seg.clipIndex
      ) {
        continue;
      }
      if (
        seg.audioRole === "car_sound" ||
        (seg.engineEventRole && seg.engineEventRole !== "none")
      ) {
        activeEngineWindow.push({ startSec: seg.outStart, endSec: seg.outEnd });
      }
    }

    const atmosphere = analyzeVideoAtmosphereForAudio({
      requestedMode: bgCfg.ambienceMode,
      dynamicZoneCrossfade: bgCfg.dynamicZoneCrossfade,
      clips: manifest.clipsMeta,
      shots: expandedAudioShots,
      colorGradePreset: manifest.colorGrade?.preset,
      temperatureOffset: manifest.colorGrade?.temperatureOffset,
      contextText: [
        manifest.customTitle,
        matchedCar?.title,
        matchedCar?.description,
      ]
        .filter(Boolean)
        .join(" "),
      hasEngineIntro: Boolean(
        activeEngineWindow.some((w) => w.startSec < 0.38),
      ),
      hasHumanSpeech: timeline.speechWindows.length > 0,
    });
    const hasCleanAmbienceBed =
      atmosphere.resolvedExteriorMode !== "none" && bgCfg.cleanBrollUnderAmbience !== false;

    const resolveServerEnginePresetEq = (preset?: string): string =>
      preset === "iphone_16_pro_crystal" || preset === "raw_denoised" || !preset
        ? "highpass=f=32,equalizer=f=86:t=q:w=1.0:g=1.6,equalizer=f=295:t=q:w=1.25:g=-1.4,equalizer=f=2550:t=q:w=1.05:g=1.6,treble=g=1.8:f=9600"
        : preset === "amg_deep_bass"
          ? "highpass=f=38,equalizer=f=82:t=q:w=1.0:g=4.8,equalizer=f=340:t=q:w=1.3:g=-2.8,equalizer=f=2200:t=q:w=1.1:g=2.4"
          : preset === "sport_crackle"
            ? "highpass=f=46,equalizer=f=105:t=q:w=1.1:g=2.8,equalizer=f=2900:t=q:w=1.0:g=3.8,treble=g=2.4:f=8200"
            : "highpass=f=38,equalizer=f=95:t=q:w=1.0:g=2.8,equalizer=f=310:t=q:w=1.3:g=-2.2,equalizer=f=2450:t=q:w=1.1:g=2.4,treble=g=1.6:f=8000";

    const addMonoIntoStereoAt = (
      mono: Float32Array,
      outStartSec: number,
      maxDurSec: number,
      gain: number,
      recordAsVoice = false,
    ) => {
      const dstStart = Math.max(0, Math.round(outStartSec * MASTER_SAMPLE_RATE));
      const maxLen = Math.min(
        mono.length,
        Math.round(maxDurSec * MASTER_SAMPLE_RATE),
        totalAudioSamples - dstStart,
      );
      if (maxLen <= 0) return;
      const fadeIn = Math.min(Math.floor(maxLen / 3), Math.round(0.03 * MASTER_SAMPLE_RATE));
      const fadeOut = Math.min(Math.floor(maxLen / 3), Math.round(0.05 * MASTER_SAMPLE_RATE));
      for (let i = 0; i < maxLen; i++) {
        let env = gain;
        if (fadeIn > 0 && i < fadeIn) env *= i / fadeIn;
        if (fadeOut > 0 && i >= maxLen - fadeOut) env *= (maxLen - i) / fadeOut;
        const s = mono[i] * env;
        mixLeft[dstStart + i] += s;
        mixRight[dstStart + i] += s;
        if (recordAsVoice) {
          voiceRefPcm[dstStart + i] += s;
        }
      }
    };

    for (const seg of timeline.segments) {
      if (
        timeline.carSoundSchedule &&
        timeline.carSoundSchedule.replacesClipIndex === seg.clipIndex
      ) {
        continue;
      }
      if (!seg.keepOriginalAudio) continue;
      const clipPath = entry.uploadedSlots.get(`clip_${seg.clipIndex}`);
      if (!clipPath) continue;

      const srcDur = Math.max(0.1, seg.endSec - seg.startSec);
      const outDur = Math.max(0.1, seg.outEnd - seg.outStart);
      if (seg.hasHumanSpeech) {
        const cleanVoice = await decodeSliceToMono48kWithFfmpeg({
          inputPath: clipPath,
          startSec: seg.startSec,
          durationSec: srcDur,
          afChain:
            "highpass=f=90,equalizer=f=260:t=q:w=1.2:g=-3.0,equalizer=f=2800:t=q:w=1.1:g=3.5,acompressor=threshold=-18dB:ratio=2.6",
          tmpDir: stagingDir,
          tag: `speech_${seg.idx}`,
        });
        if (cleanVoice) {
          const g = manifest.voiceConfig.mode === "ai_narrator_lead" ? 0.55 : 0.95;
          addMonoIntoStereoAt(cleanVoice, seg.outStart, outDur, g, true);
        }
      } else if (
        seg.audioRole === "car_sound" ||
        (seg.engineEventRole && seg.engineEventRole !== "none")
      ) {
        const engClipPcm = await decodeSliceToMono48kWithFfmpeg({
          inputPath: clipPath,
          startSec: seg.startSec,
          durationSec: srcDur,
          afChain: resolveServerEnginePresetEq(manifest.carSoundConfig.preset),
          tmpDir: stagingDir,
          tag: `clip_eng_${seg.idx}`,
        });
        if (engClipPcm && engClipPcm.length > 0) {
          let peak = 0.001;
          for (let i = 0; i < engClipPcm.length; i++) {
            const a = Math.abs(engClipPcm[i]);
            if (a > peak) peak = a;
          }
          const vol = Math.max(0.35, Math.min(1.35, manifest.carSoundConfig.volume || 1.0)) * (0.82 / peak);
          addMonoIntoStereoAt(engClipPcm, seg.outStart, outDur, Math.min(2.8, vol));
        }
      } else if (seg.audioRole === "broll") {
        const broll = await decodeSliceToMono48kWithFfmpeg({
          inputPath: clipPath,
          startSec: seg.startSec,
          durationSec: srcDur,
          afChain: hasCleanAmbienceBed
            ? "highpass=f=225,lowpass=f=5400"
            : "highpass=f=190,lowpass=f=6400",
          tmpDir: stagingDir,
          tag: `broll_${seg.idx}`,
        });
        if (broll) {
          const baseGain = hasActiveNarrator
            ? hasCleanAmbienceBed
              ? 0.018
              : 0.032
            : hasCleanAmbienceBed
              ? 0.12
              : 0.28;
          addMonoIntoStereoAt(broll, seg.outStart, outDur, baseGain);
        }
      }
    }

    // Car Engine Startup & Throttle Rev FX
    if (timeline.carSoundSchedule && manifest.carSoundConfig.enabled) {
      const soundPath =
        manifest.carSoundConfig.sourceMode === "from_clip" &&
        manifest.carSoundConfig.sourceClipIndex !== null
          ? entry.uploadedSlots.get(`clip_${manifest.carSoundConfig.sourceClipIndex}`)
          : entry.uploadedSlots.get("car_sound");

      if (soundPath) {
        const sched = timeline.carSoundSchedule;
        const presetEq = resolveServerEnginePresetEq(manifest.carSoundConfig.preset);

        let enginePcm: Float32Array | null = null;
        if (sched.spliceStartupWindow && sched.spliceRevWindow) {
          const [partA, partB] = await Promise.all([
            decodeSliceToMono48kWithFfmpeg({
              inputPath: soundPath,
              startSec: sched.spliceStartupWindow.startSec,
              durationSec: sched.spliceStartupWindow.endSec - sched.spliceStartupWindow.startSec,
              afChain: presetEq,
              tmpDir: stagingDir,
              tag: "eng_startup",
            }),
            decodeSliceToMono48kWithFfmpeg({
              inputPath: soundPath,
              startSec: sched.spliceRevWindow.startSec,
              durationSec: sched.spliceRevWindow.endSec - sched.spliceRevWindow.startSec,
              afChain: presetEq,
              tmpDir: stagingDir,
              tag: "eng_rev",
            }),
          ]);
          if (partA && partB) {
            const xfade = Math.min(
              Math.floor(Math.min(partA.length, partB.length) / 3),
              Math.round(0.18 * MASTER_SAMPLE_RATE),
            );
            enginePcm = new Float32Array(partA.length + partB.length - xfade);
            enginePcm.set(partA, 0);
            for (let i = 0; i < xfade; i++) {
              const p = i / Math.max(1, xfade);
              const idx = partA.length - xfade + i;
              enginePcm[idx] = partA[idx] * (1 - p) + partB[i] * p;
            }
            enginePcm.set(partB.subarray(xfade), partA.length);
          } else {
            enginePcm = partA || partB;
          }
        } else {
          enginePcm = await decodeSliceToMono48kWithFfmpeg({
            inputPath: soundPath,
            startSec: sched.srcTrimStart,
            durationSec: Math.max(0.2, sched.srcTrimEnd - sched.srcTrimStart),
            afChain: presetEq,
            tmpDir: stagingDir,
            tag: "eng_single",
          });
        }

        if (enginePcm && enginePcm.length > 0) {
          let peak = 0.001;
          for (let i = 0; i < enginePcm.length; i++) {
            const a = Math.abs(enginePcm[i]);
            if (a > peak) peak = a;
          }
          const vol = Math.max(0.25, Math.min(1.35, manifest.carSoundConfig.volume)) * (0.82 / peak);
          addMonoIntoStereoAt(
            enginePcm,
            sched.outStart,
            sched.outEnd - sched.outStart,
            Math.min(2.8, vol),
          );
        }
      }
    }

    // Place Scheduled Shure SM7B Narrator Sentences
    if (ttsPcm48k && narratorPlan.placements.length > 0) {
      for (const pl of narratorPlan.placements) {
        const s0 = Math.max(0, Math.round(pl.srcStartSec * MASTER_SAMPLE_RATE));
        const s1 = Math.min(ttsPcm48k.length, Math.round(pl.srcEndSec * MASTER_SAMPLE_RATE));
        if (s1 > s0 + 64) {
          const slice = ttsPcm48k.subarray(s0, s1);
          addMonoIntoStereoAt(slice, pl.outStartSec, (s1 - s0) / MASTER_SAMPLE_RATE, 0.96, true);
        }
      }
    }

    // Frame- & Atmosphere-Aware Stereo Background Noise + Photo-Studio Natural SFX
    if (
      timeline.segments.length >= 1 &&
      (bgCfg.sfxEnabled || atmosphere.resolvedExteriorMode !== "none")
    ) {
      const atmosStereo = synthesizeHalalStudioAtmosphereStereo({
        totalSamples: totalAudioSamples,
        sampleRate: MASTER_SAMPLE_RATE,
        shots: expandedAudioShots,
        atmosphere,
        sfxEnabled: bgCfg.sfxEnabled,
        level: bgCfg.level,
        voiceReferencePcm: voiceRefPcm,
        engineWindows: activeEngineWindow,
        speechWindows: timeline.speechWindows.map((sw) => ({
          startSec: sw.outStart,
          endSec: sw.outEnd,
        })),
        outroStartSec: timeline.outroDurationSec > 0 ? timeline.bodyDurationSec : null,
      });
      if (atmosStereo.hasOutput) {
        for (let i = 0; i < totalAudioSamples; i++) {
          mixLeft[i] += atmosStereo.left[i];
          mixRight[i] += atmosStereo.right[i];
        }
      }
    }

    const masterWavPath = path.join(stagingDir, "master_48k.wav");
    await writeStereo48kWav(mixLeft, mixRight, masterWavPath);

    // 4. Normalize & Color-Grade Every Clip Segment to 1080x1920 @ 30fps via Native FFmpeg SIMD
    const clipsByIdx = new Map(manifest.clipsMeta.map((c) => [c.clipIndex, c]));
    const concatSegmentPaths: string[] = [];
    const totalSegs = timeline.segments.length;

    for (let i = 0; i < totalSegs; i++) {
      const seg = timeline.segments[i];
      const clipPath = entry.uploadedSlots.get(`clip_${seg.clipIndex}`);
      if (!clipPath) {
        throw new Error(`Липсва качен видео файл за клип №${seg.clipIndex + 1}.`);
      }
      const clipMeta = clipsByIdx.get(seg.clipIndex);
      const outDur = Math.max(0.15, seg.outEnd - seg.outStart);
      const srcDur = Math.max(0.15, seg.endSec - seg.startSec);
      const effSpeed = Math.max(0.35, Math.min(3.0, srcDur / outDur));
      const ptsFactor = (1 / effSpeed).toFixed(5);
      const activeVision = clipMeta
        ? resolveClipActiveVisionAtTime(clipMeta, seg.startSec)
        : { zone: "exterior" as PhotoZone, exactBadgeBg: "ЕКСТЕРИОР" };
      const gradeUniforms = resolveEffectiveColorGrade(
        manifest.colorGrade,
        clipMeta || {
          meanLuma: 120,
          stdLuma: 40,
          p5Luma: 15,
          p95Luma: 235,
          meanSaturation: 40,
          warmthBias: 0,
          autoExposureOffset: 0,
          autoTempOffset: 0,
          autoShadowsLift: 0,
          autoHighlightsRecover: 0,
        } as any,
        activeVision.zone,
      );
      const isHorizontal = Boolean(clipMeta && clipMeta.width > clipMeta.height);
      const vfBody = buildFfmpegGradeFilter(
        gradeUniforms,
        seg.cropXRatio,
        seg.framing,
        isHorizontal,
        seg.cropYRatio ?? clipMeta?.subjectCenterY ?? 0.52,
      );

      const segMp4 = path.join(stagingDir, `norm_seg_${String(i).padStart(3, "0")}.mp4`);
      const useComplex = vfBody.includes("[bg]");
      const segFrames = Math.max(1, Math.round(outDur * FPS));

      const ffArgs = [
        "-y",
        "-v",
        "error",
        "-ss",
        Math.max(0, seg.startSec).toFixed(3),
        "-t",
        (srcDur + 0.12).toFixed(3),
        "-i",
        clipPath,
        ...(useComplex
          ? [
              "-filter_complex",
              `[0:v]setpts=${ptsFactor}*(PTS-STARTPTS),fps=${FPS},${vfBody}[vout]`,
              "-map",
              "[vout]",
            ]
          : ["-vf", `setpts=${ptsFactor}*(PTS-STARTPTS),fps=${FPS},${vfBody}`]),
        "-an",
        "-frames:v",
        String(segFrames),
        "-r",
        String(FPS),
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "13",
        "-pix_fmt",
        "yuv420p",
        segMp4,
      ];

      updateState({
        progress: 32 + Math.round(((i + 1) / Math.max(1, totalSegs)) * 34),
        stageMessage: `Сървърът обработва и оцветява клип ${i + 1}/${totalSegs} (1080×1920)...`,
      });
      await execFileAsync("ffmpeg", ffArgs, { timeout: 120_000 });
      concatSegmentPaths.push(segMp4);
    }

    if (manifest.outroEnabled && timeline.outroDurationSec > 0) {
      const outroMp4 = path.join(stagingDir, "norm_outro.mp4");
      const outroFrames = Math.max(1, Math.round(timeline.outroDurationSec * FPS));
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          `color=c=0x07090e:s=${W}x${H}:r=${FPS}`,
          "-frames:v",
          String(outroFrames),
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-crf",
          "14",
          "-pix_fmt",
          "yuv420p",
          outroMp4,
        ],
        { timeout: 30_000 },
      );
      concatSegmentPaths.push(outroMp4);
    }

    const concatListFile = path.join(stagingDir, "concat_list.txt");
    await fs.writeFile(
      concatListFile,
      concatSegmentPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n") + "\n",
      "utf-8",
    );

    // 5. Composite TikTok Safe-Zone Editorial HUD + Kinetic Subtitles + Master 48kHz Audio into Final MP4
    const totalFrames = Math.max(FPS, Math.ceil(timeline.totalDurationSec * FPS));
    const finalMp4Path = path.join(RENDERS_DIR, `${jobId}.mp4`);
    const finalCoverPath = path.join(RENDERS_DIR, `${jobId}_cover.jpg`);
    const phone = manifest.dealerPhone || settings.branding.phone || IS_AUTO_DEALER.phone;
    const address =
      manifest.dealerAddress || settings.branding.cityAndAddress || IS_AUTO_DEALER.address;

    updateState({
      progress: 70,
      stageMessage: "Вграждане на TikTok Safe-Zone субтитри, брандинг и 256kbps Cinema AAC звук...",
    });

    await new Promise<void>((resolve, reject) => {
      const ff = spawn(
        "ffmpeg",
        [
          "-y",
          "-v",
          "error",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          concatListFile,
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
          masterWavPath,
          "-filter_complex",
          "[0:v][1:v]overlay=0:0:format=auto,format=yuv420p[vfinal]",
          "-map",
          "[vfinal]",
          "-map",
          "2:a:0",
          "-frames:v",
          String(totalFrames),
          "-c:v",
          "libx264",
          "-preset",
          "fast",
          "-crf",
          "15",
          "-profile:v",
          "high",
          "-level",
          "5.0",
          "-c:a",
          "aac",
          "-b:a",
          "256k",
          "-ar",
          String(MASTER_SAMPLE_RATE),
          "-movflags",
          "+faststart",
          "-shortest",
          finalMp4Path,
        ],
        { stdio: ["pipe", "ignore", "pipe"] },
      );

      let stderrTxt = "";
      ff.stderr.on("data", (d) => {
        stderrTxt += String(d);
      });
      ff.on("error", (err) => reject(err));
      ff.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg финализиране завърши с код ${code}: ${stderrTxt.slice(-400)}`));
      });

      void (async () => {
        const hudCanvas = createCanvas(W, H);
        const hudCtx = hudCanvas.getContext("2d");

        try {
          for (let f = 0; f < totalFrames; f++) {
            const t = f / FPS;
            drawServerHudFrame({
              ctx: hudCtx,
              t,
              timeline,
              car: matchedCar,
              customTitle: manifest.customTitle,
              customPriceEur: manifest.customPriceEur,
              brandingEnabled: manifest.brandingEnabled,
              zoneIndicatorEnabled: manifest.zoneIndicatorEnabled !== false,
              subtitlesEnabled: manifest.subtitlesEnabled,
              outroEnabled: manifest.outroEnabled,
              carSoundConfig: manifest.carSoundConfig,
              cues: subtitleCues,
              clipsByIdx,
              phone,
              address,
            });
            const rawRgba = hudCanvas.data();
            const canContinue = ff.stdin.write(rawRgba);
            if (!canContinue) {
              await new Promise<void>((res) => ff.stdin.once("drain", res));
            }
            if (f % 30 === 0 || f === totalFrames - 1) {
              updateState({
                progress: Math.min(97, 70 + Math.round(((f + 1) / totalFrames) * 27)),
                stageMessage: `Сървърен H.264 рендер: кадър ${f + 1}/${totalFrames} (работи и при затворен Safari)...`,
              });
            }
          }
          ff.stdin.end();
        } catch (pipeErr) {
          try {
            ff.kill("SIGKILL");
          } catch {}
          reject(pipeErr);
        }
      })();
    });

    // Extract sharp 1080x1920 Cover JPEG at t = 0.4s
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-v",
        "error",
        "-ss",
        (Math.min(0.4, Math.max(0, timeline.totalDurationSec * 0.1))).toFixed(2),
        "-i",
        finalMp4Path,
        "-frames:v",
        "1",
        "-q:v",
        "2",
        finalCoverPath,
      ],
      { timeout: 20_000 },
    ).catch(() => {});

    const videoSha256 = await computeFileSha256(finalMp4Path);
    const completedJob: RenderedVideoJob = {
      ...entry.job,
      ttsEngineUsed: `${ttsLabel} • ${timeline.includedClipIndices.length} клипа (Сървърен рендер)`,
      status: "completed",
      progress: 100,
      stageMessage: "Готово!",
      durationSec: Number(timeline.totalDurationSec.toFixed(2)),
      videoUrl: `/media/renders/${jobId}.mp4`,
      videoMimeType: "video/mp4",
      coverUrl: `/media/renders/${jobId}_cover.jpg`,
      videoFilePath: finalMp4Path,
      coverFilePath: finalCoverPath,
      videoSha256,
      completedAt: Date.now(),
    };

    entry.job = completedJob;
    await saveJob(completedJob);
    onJobTrack?.(completedJob);
  } catch (err: any) {
    const failedJob: RenderedVideoJob = {
      ...entry.job,
      status: "failed",
      stageMessage: `Грешка: ${err?.message || String(err)}`,
      error: err?.message || String(err),
    };
    entry.job = failedJob;
    await saveJob(failedJob).catch(() => {});
    onJobTrack?.(failedJob);
  } finally {
    activeServerClipJobs.delete(jobId);
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}
