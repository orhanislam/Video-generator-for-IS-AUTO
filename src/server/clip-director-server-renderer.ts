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
  applyTransientProtectedEngineCleaner,
  buildAllClipsTimeline,
  buildExpandedAudioShotsFromClipTimeline,
  DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
  evaluateCinemaSpeedRamp,
  IS_AUTO_DEALER,
  resolveClipActiveVisionAtTime,
  resolveEffectiveColorGrade,
  type CarSoundConfig,
  type ClipBackgroundAudioConfig,
  type ClipOpticalSummary,
  type ColorGradeConfig,
  type DirectorCutSegment,
  type DirectorShotPlanRow,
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
    "StudioSansBold",
  );
  GlobalFonts.registerFromPath(
    "/usr/share/fonts/truetype/roboto/unhinted/RobotoTTF/Roboto-Regular.ttf",
    "StudioSansRegular",
  );
} catch {}
try {
  GlobalFonts.registerFromPath(
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "StudioFallbackBold",
  );
  GlobalFonts.registerFromPath(
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "StudioFallbackRegular",
  );
} catch {}

const W = 1080;
const H = 1920;
const DEFAULT_SERVER_FPS = 60;
const MASTER_SAMPLE_RATE = 48000;
const FONT_STACK =
  '"StudioSansBold", "Roboto", "StudioFallbackBold", "DejaVu Sans", sans-serif';

export interface ServerVideoEncoderCapability {
  gpuAccelerated: boolean;
  encoder: "h264_nvenc" | "libx264";
  gpuName?: string;
  defaultFps: 60;
}

let cachedGpuCapabilityPromise: Promise<ServerVideoEncoderCapability> | null = null;

/**
 * Probes whether FFmpeg has a live hardware NVIDIA NVENC (`h264_nvenc`) GPU session available
 * (e.g. Google Colab Tesla T4 / A100 / L4 GPU or cloud GPU VM). Falls back to multi-core SIMD `libx264`.
 */
export function detectServerFfmpegGpuSupport(): Promise<ServerVideoEncoderCapability> {
  if (cachedGpuCapabilityPromise) return cachedGpuCapabilityPromise;
  cachedGpuCapabilityPromise = (async (): Promise<ServerVideoEncoderCapability> => {
    try {
      await execFileAsync(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-f",
          "lavfi",
          "-i",
          "color=c=black:s=256x256:r=30",
          "-frames:v",
          "1",
          "-c:v",
          "h264_nvenc",
          "-pix_fmt",
          "yuv420p",
          "-f",
          "null",
          "-",
        ],
        { timeout: 4500 },
      );
      let gpuName = "NVIDIA NVENC GPU";
      try {
        const smi = await execFileAsync(
          "nvidia-smi",
          ["--query-gpu=name", "--format=csv,noheader"],
          { timeout: 2000 },
        );
        const firstLine = String(smi.stdout || "")
          .split(/\r?\n/)
          .map((s) => s.trim())
          .find(Boolean);
        if (firstLine) gpuName = firstLine;
      } catch {}
      return {
        gpuAccelerated: true,
        encoder: "h264_nvenc",
        gpuName,
        defaultFps: DEFAULT_SERVER_FPS,
      };
    } catch {
      return {
        gpuAccelerated: false,
        encoder: "libx264",
        defaultFps: DEFAULT_SERVER_FPS,
      };
    }
  })();
  return cachedGpuCapabilityPromise;
}

/** Mirrors the ZOOM-AWARE `TIKTOK_SAFE_ZONE` in `src/client/clip-director-renderer.ts` (keep in sync). */
const TIKTOK_SAFE_ZONE = {
  topSafeY: 330,
  bottomSafeY: 1290,
  leftSafeX: 132,
  headerRightSafeX: 948,
  lowerRightSafeX: 830,
  lowerZoneStartY: 640,
  lowerCenterX: 481,
  zoomCropPx: 108,
} as const;

function tiktokSafeRightXForBox(yTop: number, h: number): number {
  return yTop + h > TIKTOK_SAFE_ZONE.lowerZoneStartY
    ? TIKTOK_SAFE_ZONE.lowerRightSafeX
    : TIKTOK_SAFE_ZONE.headerRightSafeX;
}

export interface ServerClipRenderManifest {
  clipsMeta: ClipOpticalSummary[];
  selectedCarId: string | null;
  selectedCarSnapshot?: Partial<CarListing> | null;
  customTitle: string;
  customPriceEur: number;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  voiceoverText: string;
  /** User-confirmed shot ↔ narration plan (optional). */
  shotPlan?: DirectorShotPlanRow[];
  socialCaption: string;
  hashtags: string[];
  carSoundConfig: CarSoundConfig;
  hasDedicatedCarSoundFile?: boolean;
  brandingEnabled: boolean;
  zoneIndicatorEnabled?: boolean;
  subtitlesEnabled: boolean;
  outroEnabled: boolean;
  speedRampsEnabled?: boolean;
  targetFps?: 30 | 60;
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
  preserveStagingOnFinish?: boolean;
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
  customJobId?: string,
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
  const jobId = customJobId || `clip_job_${safeCarSlug}_${nowTs}`;
  const stagingDir = await fs.mkdtemp(path.join(os.tmpdir(), `isauto_clipsrv_${nowTs}_`));
  const resolvedFps = manifest.targetFps === 30 ? 30 : DEFAULT_SERVER_FPS;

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
    fps: resolvedFps,
    ttsEngineUsed: `Облачен ${resolvedFps} FPS Рендер • ${includedClips.length} клипа`,
    status: "queued",
    progress: 5,
    stageMessage: `Качване на ${includedClips.length} клипа към сървъра за фонов ${resolvedFps} FPS рендер...`,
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

/**
 * Executes a full 1080x1920 60 FPS Cinema Clip Render directly from pre-staged local files
 * (used by `.github/workflows/cloud-render-24-7.yml` for 24/7 headless cloud rendering).
 */
export async function renderStandaloneServerClipJob(params: {
  jobId: string;
  manifest: ServerClipRenderManifest;
  uploadedSlots: Map<string, string>;
  stagingDir: string;
  preserveStagingOnFinish?: boolean;
  onJobTrack?: (job: RenderedVideoJob) => void;
}): Promise<RenderedVideoJob> {
  await ensureDataDirs();
  const nowTs = Date.now();
  const resolvedFps = params.manifest.targetFps === 30 ? 30 : DEFAULT_SERVER_FPS;
  const includedClips = (params.manifest.clipsMeta || []).filter((c) => c.included);
  if (includedClips.length === 0) {
    throw new Error("Няма включени видео клипове за облачен рендер.");
  }
  const priceText =
    params.manifest.selectedCarSnapshot?.priceText ||
    (params.manifest.customPriceEur > 0
      ? `${params.manifest.customPriceEur.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ")} €`
      : "");
  const fullCaption =
    `${params.manifest.socialCaption || ""}\n\n${(params.manifest.hashtags || []).join(" ")}`.trim() ||
    params.manifest.customTitle ||
    "IS AUTO Варна";

  const entry: StagedServerClipJob = {
    jobId: params.jobId,
    stagingDir: params.stagingDir,
    manifest: params.manifest,
    uploadedSlots: params.uploadedSlots,
    expectedClipSlots: (params.manifest.clipsMeta || []).length,
    started: true,
    preserveStagingOnFinish: params.preserveStagingOnFinish,
    createdAt: nowTs,
    job: {
      id: params.jobId,
      carId: params.manifest.selectedCarId || "custom_clips",
      carTitle:
        params.manifest.customTitle ||
        params.manifest.selectedCarSnapshot?.title ||
        "IS AUTO Варна",
      carPriceText: priceText,
      carSignature:
        params.manifest.selectedCarSnapshot?.carSignature || `sig_cloud_${nowTs}`,
      sourceUrl:
        params.manifest.selectedCarSnapshot?.sourceUrl || "https://isautovarna.mobile.bg",
      aspectRatio: "9:16",
      framingMode: "cinema_stage",
      fps: resolvedFps,
      ttsEngineUsed: `24/7 Облачен ${resolvedFps} FPS Рендер • ${includedClips.length} клипа`,
      status: "synthesizing_tts",
      progress: 20,
      stageMessage: `24/7 Облачен сървър рендира на ${resolvedFps} FPS...`,
      segments: [],
      wordTimings: [],
      durationSec: 0,
      videoMimeType: "video/mp4",
      caption: fullCaption,
      createdAt: nowTs,
      isAutopilot: false,
      cloudProvider: "github_actions",
    },
  };

  await executeServerClipRenderPipeline(entry, params.onJobTrack);
  if (entry.job.status === "failed") {
    throw new Error(entry.job.error || entry.job.stageMessage || "Грешка при облачния рендер.");
  }
  return entry.job;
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
    /интериор|салон|волан|седалк|табло|екран|навигац|панорам|камер|360|head[\-\s]?up|\bhud\b|хед[\-\s]?ъп|дисплей|кокпит|мултимед|километраж|озвуч/iu.test(
      s,
    )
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
      vatNote: params.car?.vatNote,
    });

    // ZOOM-AWARE TikTok outro layout: everything below `lowerZoneStartY` is centered inside the
    // `X = 132 .. 830` column (clear of the right action buttons + aspect-fill crop) and ends above
    // `bottomSafeY = 1290` (bottom caption / search-suggestion bar). The header block (Y < 640) is centered
    // inside `X = 132 .. 948`.
    const headerCenterX = Math.round((TIKTOK_SAFE_ZONE.leftSafeX + TIKTOK_SAFE_ZONE.headerRightSafeX) / 2); // 540
    const lowerCenterX = TIKTOK_SAFE_ZONE.lowerCenterX; // 481
    const lowerMaxW = TIKTOK_SAFE_ZONE.lowerRightSafeX - TIKTOK_SAFE_ZONE.leftSafeX; // 698

    ctx.fillStyle = "#e62e3d";
    ctx.fillRect(headerCenterX - 300, 380, 600, 6);

    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#ffffff";
    ctx.font = `900 92px ${FONT_STACK}`;
    ctx.fillText("IS AUTO", headerCenterX, 490);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = `700 34px ${FONT_STACK}`;
    ctx.fillText("АВТОКЪЩА  •  ВАРНА", headerCenterX, 545);

    const upperTitle = title.toUpperCase();
    let outroTitlePx = upperTitle.length > 28 ? 46 : 54;
    let carLines: string[] = [];
    while (outroTitlePx >= 32) {
      ctx.font = `900 ${outroTitlePx}px ${FONT_STACK}`;
      const wrapped = wrapLines(ctx, upperTitle, lowerMaxW - 8);
      const widestWord = upperTitle
        .split(/\s+/)
        .reduce((mx, w) => Math.max(mx, ctx.measureText(w).width), 0);
      if (wrapped.length <= 2 && widestWord <= lowerMaxW - 8) {
        carLines = wrapped;
        break;
      }
      outroTitlePx -= 2;
    }
    if (carLines.length === 0) {
      ctx.font = `900 ${outroTitlePx}px ${FONT_STACK}`;
      carLines = wrapLines(ctx, upperTitle, lowerMaxW - 8).slice(0, 2);
    }

    ctx.fillStyle = "#ffffff";
    ctx.font = `900 ${outroTitlePx}px ${FONT_STACK}`;
    let y = 628;
    for (const line of carLines) {
      ctx.fillText(line, lowerCenterX, y);
      y += Math.round(outroTitlePx * 1.18);
    }

    if (quote.hasPrice) {
      y = y - Math.round(outroTitlePx * 1.18) + 30;
      const cardW = lowerMaxW;
      const cardX = TIKTOK_SAFE_ZONE.leftSafeX;
      const hasNetSub = Boolean(quote.netPriceSubText);
      const cardH = hasNetSub ? 270 : 230;

      drawRoundedRect(ctx, cardX, y, cardW, cardH, 24);
      ctx.fillStyle = "rgba(15, 19, 29, 0.96)";
      ctx.fill();
      ctx.strokeStyle = "#e62e3d";
      ctx.lineWidth = 3.2;
      ctx.stroke();

      const fpPx = fitSingleLineFontPx(ctx, quote.finalPriceBadgeText, cardW - 48, 50, 26, 900);
      ctx.font = `900 ${fpPx}px ${FONT_STACK}`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(quote.finalPriceBadgeText, lowerCenterX, y + 68);

      let downY = y + 136;
      let monthlyY = y + 196;
      if (hasNetSub) {
        ctx.fillStyle = "#cbd5e1";
        const subLabel =
          quote.vatMode === "excl_vat"
            ? `Обявена цена: ${quote.netPriceSubText} (+20% ДДС включено)`
            : quote.netPriceSubText;
        const subPx = fitSingleLineFontPx(ctx, subLabel, cardW - 48, 27, 16, 700);
        ctx.font = `700 ${subPx}px ${FONT_STACK}`;
        ctx.fillText(subLabel, lowerCenterX, y + 112);
        downY = y + 176;
        monthlyY = y + 236;
      }

      const downSummary = `ЛИЗИНГ 20%: ${quote.downPaymentValueText}`;
      const downPx = fitSingleLineFontPx(ctx, downSummary, cardW - 48, 38, 22, 900);
      ctx.font = `900 ${downPx}px ${FONT_STACK}`;
      ctx.fillStyle = "#fde047";
      ctx.fillText(downSummary, lowerCenterX, downY);

      const monthlySummary = `МЕСЕЧНА ВНОСКА: ${quote.monthlyValueText}`;
      const monthlyPx = fitSingleLineFontPx(ctx, monthlySummary, cardW - 48, 40, 22, 900);
      ctx.font = `900 ${monthlyPx}px ${FONT_STACK}`;
      ctx.fillStyle = "#4ade80";
      ctx.fillText(monthlySummary, lowerCenterX, monthlyY);

      y += cardH + 18;
    } else {
      y += 10;
      ctx.fillStyle = "#fde047";
      const leasePitch = "Гъвкав лизинг  •  Оглед и тест драйв";
      const lpPx = fitSingleLineFontPx(ctx, leasePitch, lowerMaxW - 16, 34, 22, 800);
      ctx.font = `800 ${lpPx}px ${FONT_STACK}`;
      ctx.fillText(leasePitch, lowerCenterX, y);
      y += 40;
    }

    ctx.fillStyle = "#ffffff";
    const phoneTxt = `Тел. ${params.phone}`;
    const phonePx = fitSingleLineFontPx(ctx, phoneTxt, lowerMaxW - 16, 54, 32, 900);
    ctx.font = `900 ${phonePx}px ${FONT_STACK}`;
    ctx.fillText(phoneTxt, lowerCenterX, y + 54);

    ctx.fillStyle = "#cbd5e1";
    const addrPx = fitSingleLineFontPx(ctx, params.address, lowerMaxW - 16, 30, 18, 700);
    ctx.font = `700 ${addrPx}px ${FONT_STACK}`;
    ctx.fillText(params.address, lowerCenterX, y + 104);

    ctx.fillStyle = "#94a3b8";
    const sitePx = fitSingleLineFontPx(ctx, IS_AUTO_DEALER.website, lowerMaxW - 16, 28, 18, 600);
    ctx.font = `600 ${sitePx}px ${FONT_STACK}`;
    ctx.fillText(IS_AUTO_DEALER.website, lowerCenterX, y + 146);

    ctx.fillStyle = "#e62e3d";
    ctx.fillRect(lowerCenterX - 180, Math.min(TIKTOK_SAFE_ZONE.bottomSafeY - 10, y + 170), 360, 5);
    ctx.restore();
    return;
  }

  const smartTruncateServer = (raw: string, maxChars: number): string => {
    const clean = String(raw || "").replace(/\s+/g, " ").trim();
    if (clean.length <= maxChars) return clean;
    const sliced = clean.slice(0, maxChars);
    const lastSpace = Math.max(sliced.lastIndexOf(" "), sliced.lastIndexOf("•"));
    if (lastSpace >= Math.floor(maxChars * 0.55)) {
      return sliced.slice(0, lastSpace).replace(/[\s•\-–,:]+$/u, "").trim();
    }
    return sliced.trim();
  };

  const drawServerOutlinedText = (
    text: string,
    x: number,
    y: number,
    fillColor: string,
    strokeW = 3.2,
  ) => {
    if (strokeW > 0) {
      ctx.lineJoin = "round";
      ctx.lineWidth = strokeW;
      ctx.strokeStyle = "rgba(4, 6, 11, 0.92)";
      ctx.strokeText(text, x, y);
    }
    ctx.fillStyle = fillColor;
    ctx.fillText(text, x, y);
  };

  const seg =
    timeline.segments.find((s) => t >= s.outStart && t < s.outEnd) ||
    timeline.segments[timeline.segments.length - 1];
  const clipMeta = seg ? params.clipsByIdx.get(seg.clipIndex) : undefined;
  const srcT = seg ? evaluateCinemaSpeedRamp(seg, Math.max(0, t - seg.outStart)).srcT : 0;
  const activeVision = clipMeta
    ? resolveClipActiveVisionAtTime(clipMeta, srcT)
    : { zone: "exterior" as PhotoZone, exactBadgeBg: "ЕКСТЕРИОР" };

  if (params.brandingEnabled) {
    const x0 = TIKTOK_SAFE_ZONE.leftSafeX;
    const rightMaxX = TIKTOK_SAFE_ZONE.headerRightSafeX;
    const maxColW = rightMaxX - x0;
    const entranceEase = 1 - Math.pow(1 - Math.max(0, Math.min(1, t / 0.42)), 3);
    let heroReveal = 1.0;
    let compactReveal = 0.0;
    if (timeline.bodyDurationSec > 11.5) {
      const heroOpen = 1 - smoothstep01((t - 4.85) / 0.31);
      const heroClose = smoothstep01((t - (timeline.bodyDurationSec - 4.4)) / 0.32);
      heroReveal = Math.max(heroOpen, heroClose);
      const compactIn = smoothstep01((t - 5.18) / 0.32);
      const compactOut = 1 - smoothstep01((t - (timeline.bodyDurationSec - 4.74)) / 0.32);
      compactReveal = heroReveal > 0.005 ? 0 : compactIn * compactOut;
    }

    const topGradH = Math.round(365 + heroReveal * 155);
    const gTop = ctx.createLinearGradient(0, 0, 0, topGradH);
    gTop.addColorStop(0, `rgba(6, 8, 13, ${(0.36 + heroReveal * 0.18).toFixed(3)})`);
    gTop.addColorStop(0.64, `rgba(6, 8, 13, ${(0.16 + heroReveal * 0.12).toFixed(3)})`);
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
    const cleanUpperTitle = smartTruncateServer(rawTitle.toUpperCase(), 46);
    const compactModelTitle = smartTruncateServer(cleanUpperTitle, 28);
    const quote = calculateCarLeasingQuote({
      priceEur: params.customPriceEur || params.car?.priceEur || 0,
      priceText:
        params.car?.priceText ||
        (params.customPriceEur > 0 ? `${params.customPriceEur} €` : ""),
      vatNote: params.car?.vatNote,
    });

    const slideOffsetPx = Math.round((1 - entranceEase) * 18);
    const baseTopY = TIKTOK_SAFE_ZONE.topSafeY + 4 + slideOffsetPx;

    ctx.save();
    ctx.globalAlpha = Math.max(0.05, entranceEase);

    let rightReservedW = 0;
    if (params.zoneIndicatorEnabled && activeVision?.exactBadgeBg) {
      const isInt = activeVision.zone === "interior";
      const accent = isInt ? "#38bdf8" : "#e62e3d";
      const shortZoneLabel = smartTruncateServer(activeVision.exactBadgeBg, 24);
      const maxZonePillW = compactReveal > 0.01 ? 286 : 340;
      const zPx = fitSingleLineFontPx(ctx, shortZoneLabel, maxZonePillW - 46, 21, 14, 800);
      ctx.font = `800 ${zPx}px ${FONT_STACK}`;
      const zw = Math.min(maxZonePillW, Math.round(ctx.measureText(shortZoneLabel).width + 46));
      const zx = rightMaxX - zw;
      const pillH = compactReveal > 0.01 ? 56 : 50;

      drawRoundedRect(ctx, zx, baseTopY, zw, pillH, Math.round(pillH / 2));
      ctx.fillStyle = "rgba(9, 12, 19, 0.90)";
      ctx.fill();
      ctx.strokeStyle = isInt ? "rgba(56, 189, 248, 0.62)" : "rgba(230, 46, 61, 0.62)";
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(zx + 20, baseTopY + pillH / 2, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();

      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      drawServerOutlinedText(shortZoneLabel, zx + 33, baseTopY + pillH / 2 + 1, "#f8fafc", 2.8);
      rightReservedW = zw + 12;
    }

    if (compactReveal > 0.01) {
      ctx.save();
      ctx.globalAlpha = entranceEase * compactReveal;
      const availCompactW = Math.max(340, maxColW - rightReservedW);
      const compactRow1Text = compactModelTitle || "IS AUTO ВАРНА";
      const cPx = fitSingleLineFontPx(ctx, compactRow1Text, availCompactW - 42, 34, 21, 900);
      ctx.font = `900 ${cPx}px ${FONT_STACK}`;
      const cw = Math.min(availCompactW, Math.round(ctx.measureText(compactRow1Text).width + 42));

      drawRoundedRect(ctx, x0, baseTopY, cw, 56, 14);
      ctx.fillStyle = "rgba(9, 12, 19, 0.92)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
      ctx.lineWidth = 1.8;
      ctx.stroke();

      drawRoundedRect(ctx, x0, baseTopY, 9, 56, 4);
      ctx.fillStyle = "#e62e3d";
      ctx.fill();

      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      drawServerOutlinedText(compactRow1Text, x0 + 22, baseTopY + 29, "#ffffff", 3.4);

      if (quote.hasPrice) {
        const row2Y = baseTopY + 64;
        const row2H = 60;
        const compactPriceTxt = quote.vatMode === "excl_vat"
          ? `КРАЙНА: ${quote.finalPriceValueText}`
          : quote.finalPriceValueText;
        const maxPriceW = Math.round(maxColW * 0.42);
        const pPx = fitSingleLineFontPx(ctx, compactPriceTxt, maxPriceW - 34, 34, 22, 900);
        ctx.font = `900 ${pPx}px ${FONT_STACK}`;
        const pW = Math.min(maxPriceW, Math.round(ctx.measureText(compactPriceTxt).width + 36));

        drawRoundedRect(ctx, x0, row2Y, pW, row2H, 14);
        ctx.fillStyle = "#e62e3d";
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        drawServerOutlinedText(compactPriceTxt, x0 + 18, row2Y + row2H / 2 + 1, "#ffffff", 3.2);

        const leaseX = x0 + pW + 10;
        const availLeaseW = rightMaxX - leaseX;
        if (availLeaseW >= 240) {
          const leaseLeft = `20%: ${quote.downPaymentValueText}`;
          const leaseRight = `${quote.monthlyValueText}`;
          const fullLeaseRow = `${leaseLeft}  •  ${leaseRight}`;
          const r2Px = fitSingleLineFontPx(ctx, fullLeaseRow, availLeaseW - 34, 30, 19, 900);
          ctx.font = `900 ${r2Px}px ${FONT_STACK}`;
          const r2W = Math.min(availLeaseW, Math.round(ctx.measureText(fullLeaseRow).width + 36));

          drawRoundedRect(ctx, leaseX, row2Y, r2W, row2H, 14);
          ctx.fillStyle = "rgba(9, 12, 19, 0.92)";
          ctx.fill();
          ctx.strokeStyle = "rgba(250, 204, 21, 0.62)";
          ctx.lineWidth = 1.8;
          ctx.stroke();

          const leftPart = `${leaseLeft}  •  `;
          const leftPartW = ctx.measureText(leftPart).width;
          drawServerOutlinedText(leftPart, leaseX + 18, row2Y + row2H / 2 + 1, "#fde047", 3.2);
          drawServerOutlinedText(
            leaseRight,
            leaseX + 18 + leftPartW,
            row2Y + row2H / 2 + 1,
            "#4ade80",
            3.2,
          );
        }
      }
      ctx.restore();
    }

    if (heroReveal > 0.01) {
      ctx.save();
      ctx.globalAlpha = entranceEase * heroReveal;

      let yCur = baseTopY;
      ctx.font = `800 25px ${FONT_STACK}`;
      const brandTxt = "IS AUTO  •  ВАРНА";
      const bw = Math.min(
        maxColW - rightReservedW,
        Math.round(ctx.measureText(brandTxt).width + 48),
      );

      drawRoundedRect(ctx, x0, yCur, bw, 50, 14);
      ctx.fillStyle = "rgba(9, 12, 19, 0.92)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
      ctx.lineWidth = 1.8;
      ctx.stroke();

      drawRoundedRect(ctx, x0, yCur, 9, 50, 4);
      ctx.fillStyle = "#e62e3d";
      ctx.fill();

      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      drawServerOutlinedText(brandTxt, x0 + 24, yCur + 26, "#ffffff", 3.2);

      yCur += 60;
      let titleFontPx = cleanUpperTitle.length > 30 ? 46 : cleanUpperTitle.length > 20 ? 52 : 58;
      const titleInnerMaxW = maxColW - 44;
      let titleLines: string[] = [];
      while (titleFontPx >= 36) {
        ctx.font = `900 ${titleFontPx}px ${FONT_STACK}`;
        const wrapped = wrapLines(ctx, cleanUpperTitle, titleInnerMaxW);
        const widestWord = cleanUpperTitle
          .split(/\s+/)
          .reduce((mx, w) => Math.max(mx, ctx.measureText(w).width), 0);
        if (wrapped.length <= 2 && widestWord <= titleInnerMaxW) {
          titleLines = wrapped;
          break;
        }
        titleFontPx -= 2;
      }
      if (titleLines.length === 0) {
        ctx.font = `900 ${titleFontPx}px ${FONT_STACK}`;
        titleLines = wrapLines(ctx, cleanUpperTitle, titleInnerMaxW).slice(0, 2);
      }

      const titleLineH = Math.round(titleFontPx * 1.16);
      const widestTitleLine = titleLines.reduce(
        (mx, ln) => Math.max(mx, ctx.measureText(ln).width),
        0,
      );
      const titleBoxW = Math.min(maxColW, Math.round(widestTitleLine + 46));
      const titleBoxH = titleLines.length * titleLineH + 22;

      drawRoundedRect(ctx, x0, yCur, titleBoxW, titleBoxH, 16);
      ctx.fillStyle = "rgba(7, 10, 17, 0.80)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.20)";
      ctx.lineWidth = 1.6;
      ctx.stroke();

      drawRoundedRect(ctx, x0, yCur, 9, titleBoxH, 4);
      ctx.fillStyle = "#e62e3d";
      ctx.fill();

      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      ctx.lineJoin = "round";
      let lineY = yCur + 12;
      for (const line of titleLines) {
        ctx.lineWidth = 8;
        ctx.strokeStyle = "rgba(5, 7, 12, 0.96)";
        ctx.strokeText(line, x0 + 24, lineY + 2);
        ctx.strokeText(line, x0 + 24, lineY);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(line, x0 + 24, lineY);
        lineY += titleLineH;
      }
      yCur += titleBoxH + 10;

      if (quote.hasPrice) {
        const finalPriceTxt = quote.finalPriceBadgeText;
        const netTagTxt = quote.netPriceSubText;

        const pricePillH = 66;
        const priceRowRightX = tiktokSafeRightXForBox(yCur, pricePillH);
        const priceRowMaxW = priceRowRightX - x0;
        const maxFinalPillW = netTagTxt ? Math.round(priceRowMaxW * 0.69) : priceRowMaxW;
        const fpPx = fitSingleLineFontPx(ctx, finalPriceTxt, maxFinalPillW - 40, 40, 24, 900);
        ctx.font = `900 ${fpPx}px ${FONT_STACK}`;
        const pw = Math.min(maxFinalPillW, Math.round(ctx.measureText(finalPriceTxt).width + 42));

        drawRoundedRect(ctx, x0, yCur, pw, pricePillH, 15);
        ctx.fillStyle = "#e62e3d";
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
        ctx.lineWidth = 1.8;
        ctx.stroke();

        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        drawServerOutlinedText(finalPriceTxt, x0 + 21, yCur + pricePillH / 2 + 1, "#ffffff", 3.4);

        if (netTagTxt) {
          const nx = x0 + pw + 10;
          const availNetW = priceRowRightX - nx;
          if (availNetW >= 160) {
            const nPx = fitSingleLineFontPx(ctx, netTagTxt, availNetW - 28, 26, 17, 800);
            ctx.font = `800 ${nPx}px ${FONT_STACK}`;
            const nw = Math.min(availNetW, Math.round(ctx.measureText(netTagTxt).width + 30));
            drawRoundedRect(ctx, nx, yCur + 3, nw, pricePillH - 6, 14);
            ctx.fillStyle = "rgba(9, 12, 19, 0.92)";
            ctx.fill();
            ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
            ctx.lineWidth = 1.6;
            ctx.stroke();
            drawServerOutlinedText(netTagTxt, nx + 15, yCur + pricePillH / 2 + 1, "#f1f5f9", 2.8);
          }
        }

        const leaseY = yCur + pricePillH + 10;
        const leaseCardH = 104;
        const leaseMaxW = tiktokSafeRightXForBox(leaseY, leaseCardH) - x0;
        const leaseLine1 = `ЛИЗИНГ 20%: ${quote.downPaymentValueText}`;
        const leaseLine2 = `МЕСЕЧНА ВНОСКА: ${quote.monthlyValueText}`;
        const l1Px = fitSingleLineFontPx(ctx, leaseLine1, leaseMaxW - 46, 34, 22, 900);
        ctx.font = `900 ${l1Px}px ${FONT_STACK}`;
        const l1W = ctx.measureText(leaseLine1).width;

        const l2Px = fitSingleLineFontPx(ctx, leaseLine2, leaseMaxW - 46, 36, 22, 900);
        ctx.font = `900 ${l2Px}px ${FONT_STACK}`;
        const l2W = ctx.measureText(leaseLine2).width;

        const lw = Math.min(leaseMaxW, Math.round(Math.max(l1W, l2W) + 46));

        drawRoundedRect(ctx, x0, leaseY, lw, leaseCardH, 16);
        ctx.fillStyle = "rgba(9, 12, 19, 0.93)";
        ctx.fill();
        ctx.strokeStyle = "rgba(250, 204, 21, 0.66)";
        ctx.lineWidth = 2.0;
        ctx.stroke();

        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        ctx.font = `900 ${l1Px}px ${FONT_STACK}`;
        drawServerOutlinedText(leaseLine1, x0 + 23, leaseY + 30, "#fde047", 3.4);

        ctx.font = `900 ${l2Px}px ${FONT_STACK}`;
        drawServerOutlinedText(leaseLine2, x0 + 23, leaseY + 75, "#4ade80", 3.6);
      }
      ctx.restore();
    }

    ctx.restore();
  }

  // Engine Startup / Gas Rev + Crackles Equalizer Badge (external car sound OR native uploaded car-sound clips!)
  if (params.carSoundConfig.showEngineBadge !== false) {
    let engBadgeAlpha = 0;
    let badgeText = "ЗВУК НА ДВИГАТЕЛЯ";
    let isGasPhase = true;

    if (
      timeline.carSoundSchedule &&
      t >= timeline.carSoundSchedule.outStart &&
      t <= timeline.carSoundSchedule.outEnd
    ) {
      const engDur = Math.max(
        0.2,
        timeline.carSoundSchedule.outEnd - timeline.carSoundSchedule.outStart,
      );
      const engLocal = t - timeline.carSoundSchedule.outStart;
      engBadgeAlpha =
        engLocal < 0.18
          ? engLocal / 0.18
          : engLocal > engDur - 0.25
            ? (engDur - engLocal) / 0.25
            : 1;
      const phaseKind = timeline.carSoundSchedule.phaseKind;
      const hasStartup =
        phaseKind === "startup_only" ||
        phaseKind === "splice" ||
        (phaseKind !== "rev_only" && params.carSoundConfig.detectedStartupSec != null);
      const hasGas =
        phaseKind === "rev_only" ||
        phaseKind === "splice" ||
        (phaseKind !== "startup_only" && params.carSoundConfig.detectedFirstGasSec != null);
      if (hasStartup && hasGas && timeline.carSoundSchedule.gasPhaseOffsetSec != null) {
        if (engLocal < Math.max(0.55, timeline.carSoundSchedule.gasPhaseOffsetSec)) {
          badgeText = "СТАРТ НА ДВИГАТЕЛЯ";
          isGasPhase = false;
        } else {
          badgeText = "ПОДАВАНЕ НА ГАЗ • CRACKLES";
          isGasPhase = true;
        }
      } else if (hasGas) {
        badgeText = "ПОДАВАНЕ НА ГАЗ • CRACKLES";
      } else if (hasStartup) {
        badgeText = "СТАРТ НА ДВИГАТЕЛЯ";
        isGasPhase = false;
      }
    } else if (
      seg &&
      (seg.audioRole === "car_sound" || clipMeta?.audioRole === "car_sound") &&
      seg.keepOriginalAudio &&
      t >= seg.outStart &&
      t <= seg.outEnd
    ) {
      const segDur = Math.max(0.2, seg.outEnd - seg.outStart);
      const segLocal = t - seg.outStart;
      engBadgeAlpha =
        segLocal < 0.16
          ? segLocal / 0.16
          : segLocal > segDur - 0.22
            ? (segDur - segLocal) / 0.22
            : 1;
      const role = seg.engineEventRole || clipMeta?.engineEventRole;
      if (role === "startup") {
        badgeText = "СТАРТ НА ДВИГАТЕЛЯ";
        isGasPhase = false;
      } else if (role === "rev") {
        badgeText = "ПОДАВАНЕ НА ГАЗ • CRACKLES";
        isGasPhase = true;
      } else if (role === "startup_and_rev") {
        isGasPhase = segLocal >= segDur * 0.42;
        badgeText = isGasPhase ? "ПОДАВАНЕ НА ГАЗ • CRACKLES" : "СТАРТ НА ДВИГАТЕЛЯ";
      }
    }

    if (engBadgeAlpha > 0.02) {
      const safeLeft = TIKTOK_SAFE_ZONE.leftSafeX;
      const safeRight = TIKTOK_SAFE_ZONE.lowerRightSafeX;
      const maxSafeW = safeRight - safeLeft;
      const centerX = TIKTOK_SAFE_ZONE.lowerCenterX;

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, engBadgeAlpha));
      const fontPx = fitSingleLineFontPx(ctx, badgeText, maxSafeW - 130, 22, 16, 800);
      ctx.font = `800 ${fontPx}px ${FONT_STACK}`;
      const txtW = ctx.measureText(badgeText).width;
      const pillW = Math.min(maxSafeW, Math.max(380, Math.round(txtW + 124)));
      const pillH = 58;
      const x = Math.max(safeLeft, Math.min(safeRight - pillW, Math.round(centerX - pillW / 2)));
      const y = 1010; // ENGINE_BADGE_TOP_Y (zoom-aware safe zone, above subtitles)

      const accent = isGasPhase ? "#e62e3d" : "#38bdf8";
      drawRoundedRect(ctx, x, y, pillW, pillH, 29);
      ctx.fillStyle = "rgba(10, 13, 20, 0.90)";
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

      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      drawServerOutlinedText(badgeText, barX0 + 68, barMidY + 1, "#ffffff", 2.8);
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
      const subtitleBottomLimitY = TIKTOK_SAFE_ZONE.bottomSafeY - 18;
      const anchorCenterY =
        lines.length > 1 ? Math.min(1180, Math.round(subtitleBottomLimitY - boxH / 2)) : 1190;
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
    const amount = Math.min(1.35, Number((grade.clarity * 1.18).toFixed(2)));
    parts.push(`unsharp=5:5:${amount}:5:5:0.0`);
  }

  // Non-crushing anchored S-curve via FFmpeg curves (0->0, 0.46->0.46, 1->1 exact white & black points!)
  const filmicAmt = Math.max(0, Math.min(1, grade.filmicScurve));
  const effContrast = Math.max(0.75, Math.min(1.45, grade.contrast * (1 + 0.06 * filmicAmt)));
  const pivot = 0.46;
  const pivotScale = Math.pow(pivot / (1 - pivot), effContrast - 1);
  const evalCurvePt = (x: number): string => {
    const sMask = Math.pow(1 - Math.min(1, x / 0.56), 1.45);
    const hMask =
      x > 0.42
        ? Math.min(1, (x - 0.42) / 0.46) * (1 - 0.78 * Math.max(0, Math.min(1, (x - 0.91) / 0.09)))
        : 0;
    const lifted = Math.max(
      0,
      Math.min(
        1,
        x *
          Math.pow(2, grade.exposure * 0.45) *
          (1 + grade.shadows * 0.44 * sMask) *
          (1 + grade.highlights * 0.24 * hMask),
      ),
    );
    if (lifted <= 1e-4) return "0";
    if (lifted >= 0.9999) return "1";
    const xg = Math.pow(lifted, effContrast);
    const omg = Math.pow(1 - lifted, effContrast);
    const out = Math.max(0.002, Math.min(0.998, xg / Math.max(1e-6, xg + pivotScale * omg)));
    return out.toFixed(3);
  };
  parts.push(
    `curves=all='0/0 0.12/${evalCurvePt(0.12)} 0.28/${evalCurvePt(0.28)} 0.46/${evalCurvePt(0.46)} 0.72/${evalCurvePt(0.72)} 0.88/${evalCurvePt(0.88)} 1/1'`,
  );

  const saturation = Math.max(
    0.65,
    Math.min(1.45, Number((grade.saturation + grade.vibrance * 0.48).toFixed(3))),
  );
  if (Math.abs(saturation - 1) > 0.01) {
    parts.push(`eq=saturation=${saturation}`);
  }

  // Subtle mid-tone/shadow split-toning scaled gently so pure white car paint stays crisp neutral white
  const rs = Math.max(-0.12, Math.min(0.12, Number((grade.shadowTintRgb[0] * 0.65).toFixed(3))));
  const gs = Math.max(-0.12, Math.min(0.12, Number((grade.shadowTintRgb[1] * 0.65).toFixed(3))));
  const bs = Math.max(-0.12, Math.min(0.12, Number((grade.shadowTintRgb[2] * 0.65).toFixed(3))));
  const rh = Math.max(
    -0.12,
    Math.min(0.12, Number((grade.highlightTintRgb[0] * 0.55 + grade.temperature * 0.055).toFixed(3))),
  );
  const gh = Math.max(
    -0.12,
    Math.min(0.12, Number((grade.highlightTintRgb[1] * 0.55 - grade.tint * 0.035).toFixed(3))),
  );
  const bh = Math.max(
    -0.12,
    Math.min(0.12, Number((grade.highlightTintRgb[2] * 0.55 - grade.temperature * 0.055).toFixed(3))),
  );
  if (
    Math.abs(rs) > 0.004 ||
    Math.abs(gs) > 0.004 ||
    Math.abs(bs) > 0.004 ||
    Math.abs(rh) > 0.004 ||
    Math.abs(gh) > 0.004 ||
    Math.abs(bh) > 0.004
  ) {
    parts.push(`colorbalance=rs=${rs}:gs=${gs}:bs=${bs}:rm=${rh}:gm=${gh}:bm=${bh}:pl=1`);
  }
  if (grade.vignette > 0.03) {
    const angle = (Math.PI / 5.5) * Math.min(1.05, 0.42 + grade.vignette);
    parts.push(`vignette=angle=${angle.toFixed(3)}`);
  }
  return parts.join(",");
}

/**
 * Builds a comma-free smooth analytical FFmpeg `settb=1/90000,setpts=...` + sub-frame
 * `framerate=fps=30` temporal blender + `tpad` exact-frame guarantee matching `evaluateCinemaSpeedRamp`.
 */
function buildServerSpeedRampTimingFilter(
  seg: DirectorCutSegment,
  srcDur: number,
  outDur: number,
  fps: number,
): { preFilter: string; postFilter: string } {
  const effSpeed = Math.max(0.35, Math.min(3.0, srcDur / outDur));
  const style = seg.speedRamp || "none";
  const canRamp =
    style !== "none" &&
    !seg.hasHumanSpeech &&
    seg.audioRole !== "car_sound" &&
    outDur >= 1.1 &&
    srcDur >= 0.85;

  if (!canRamp) {
    const ptsFactor = (1 / effSpeed).toFixed(5);
    return {
      preFilter: `settb=1/90000,setpts=${ptsFactor}*(PTS-STARTPTS)`,
      postFilter: `fps=${fps},tpad=stop_mode=clone:stop_duration=0.15`,
    };
  }

  const sd = srcDur.toFixed(4);
  const od = outDur.toFixed(4);
  const pExpr = `((PTS-STARTPTS)*TB/${sd})`;
  let uExpr: string;
  if (style === "hero_reveal") {
    uExpr = `(${pExpr}+0.0720*sin(3.141593*${pExpr})-0.0380*sin(6.283185*${pExpr}))`;
  } else if (style === "gentle_settle") {
    uExpr = `(${pExpr}-0.0720*sin(3.141593*${pExpr})-0.0380*sin(6.283185*${pExpr}))`;
  } else {
    // cinema_velocity: 1.85x fast entry -> 0.68x silky slow-mo -> 1.85x fast exit
    uExpr = `(${pExpr}-0.0732*sin(6.283185*${pExpr}))`;
  }

  return {
    preFilter: `settb=1/90000,setpts='(${od}*${uExpr})/TB'`,
    postFilter: `fps=${fps},tpad=stop_mode=clone:stop_duration=0.15`,
  };
}

/**
 * Returns a deterministic cache key when the HUD RGBA layer is 100% pixel-identical to adjacent frames,
 * or `null` during any active animation (entrance slide, header morph, engine equalizer bars, 0.095s subtitle pop, outro fade)
 * so animated frames redraw at full 60 FPS while static HUD spans skip redundant rasterization!
 */
function computeDeterministicServerHudCacheKey(params: {
  t: number;
  timeline: UnifiedRenderTimeline;
  brandingEnabled: boolean;
  zoneIndicatorEnabled: boolean;
  subtitlesEnabled: boolean;
  outroEnabled: boolean;
  carSoundConfig: CarSoundConfig;
  cues: SubtitleCueGroup[];
  clipsByIdx: Map<number, ClipOpticalSummary>;
}): string | null {
  const { t, timeline } = params;
  if (params.outroEnabled && timeline.outroDurationSec > 0 && t >= timeline.bodyDurationSec) {
    const localOutro = t - timeline.bodyDurationSec;
    if (localOutro < 0.28 || localOutro > timeline.outroDurationSec - 0.33) {
      return null;
    }
    return "outro_steady";
  }

  if (params.brandingEnabled) {
    if (t < 0.45) return null;
    if (timeline.bodyDurationSec > 11.5) {
      if (t >= 4.82 && t <= 5.54) return null;
      if (t >= timeline.bodyDurationSec - 4.78 && t <= timeline.bodyDurationSec - 4.04) {
        return null;
      }
    }
  }

  const seg =
    timeline.segments.find((s) => t >= s.outStart && t < s.outEnd) ||
    timeline.segments[timeline.segments.length - 1];

  // Engine visualizer bars animate continuously while active
  if (params.carSoundConfig.enabled && timeline.carSoundSchedule) {
    const sc = timeline.carSoundSchedule;
    if (t >= sc.outStart - 0.02 && t <= sc.outEnd + 0.02) return null;
  }
  if (
    seg &&
    (seg.audioRole === "car_sound" || (seg.engineEventRole && seg.engineEventRole !== "none"))
  ) {
    return null;
  }

  let headerMode = "hero";
  if (params.brandingEnabled && timeline.bodyDurationSec > 11.5) {
    if (t > 5.54 && t < timeline.bodyDurationSec - 4.78) {
      headerMode = "compact";
    }
  }

  let zoneKey = "nozone";
  if (params.brandingEnabled && params.zoneIndicatorEnabled && seg) {
    const clipMeta = params.clipsByIdx.get(seg.clipIndex);
    const srcT = evaluateCinemaSpeedRamp(seg, Math.max(0, t - seg.outStart)).srcT;
    const vis = clipMeta
      ? resolveClipActiveVisionAtTime(clipMeta, srcT)
      : { zone: "exterior" as PhotoZone, exactBadgeBg: "ЕКСТЕРИОР" };
    zoneKey = `${vis.zone}:${vis.exactBadgeBg || ""}`;
  }

  let subKey = "nosub";
  if (params.subtitlesEnabled && params.cues.length > 0) {
    const cueIdx = params.cues.findIndex((c) => t >= c.start && t <= c.end);
    if (cueIdx >= 0) {
      const cue = params.cues[cueIdx];
      if (t - cue.start < 0.095) return null;
      let activeIdx = cue.words.findIndex(
        (wt) => t >= wt.startSec - 0.015 && t <= wt.endSec + 0.045,
      );
      if (activeIdx === -1) {
        for (let i = cue.words.length - 1; i >= 0; i--) {
          if (t >= cue.words[i].startSec) {
            activeIdx = i;
            break;
          }
        }
        if (activeIdx === -1) activeIdx = 0;
      }
      subKey = `c${cueIdx}:w${activeIdx}`;
    }
  }

  return `body|${headerMode}|${zoneKey}|${subKey}`;
}

async function executeServerClipRenderPipeline(
  entry: StagedServerClipJob,
  onJobTrack?: (job: RenderedVideoJob) => void,
): Promise<void> {
  const { manifest, stagingDir, jobId } = entry;
  const targetFps = manifest.targetFps === 30 ? 30 : DEFAULT_SERVER_FPS;
  const updateState = (patch: Partial<RenderedVideoJob>) => {
    entry.job = { ...entry.job, ...patch };
    onJobTrack?.(entry.job);
  };

  try {
    await Promise.all([
      fs.mkdir(stagingDir, { recursive: true }),
      fs.mkdir(RENDERS_DIR, { recursive: true }),
    ]);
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
          else if (studioEngine !== "google_free" && hasGem) engine = "gemini_studio";
          else if (studioEngine !== "google_free" && hasEl) engine = "elevenlabs";
          else if (studioEngine !== "google_free" && hasCloud) engine = "google_cloud";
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
      voiceoverText: manifest.voiceoverText,
      shotPlan: manifest.shotPlan,
      timedSegments,
      wordTimings,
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

    const hasServerPlacementShifts =
      narratorPlan.placements.length > 0 &&
      timeline.narratorStartSec !== null &&
      Math.abs(
        narratorPlan.lastNarratorEndSec - (timeline.narratorStartSec + ttsDurationSec),
      ) > 0.16;

    if (
      ttsPcm48k &&
      narratorPlan.placements.length > 0 &&
      timeline.narratorStartSec !== null &&
      (narratorPlan.lastNarratorEndSec + 0.35 > timeline.bodyDurationSec ||
        hasServerPlacementShifts)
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
        voiceoverText: manifest.voiceoverText,
        shotPlan: manifest.shotPlan,
        timedSegments,
        wordTimings,
        narratorPlacements: narratorPlan.placements.map((p) => ({
          startSec: p.srcStartSec,
          endSec: p.srcEndSec,
          outStart: p.outStartSec,
          outEnd: p.outStartSec + Math.max(0.05, p.srcEndSec - p.srcStartSec),
        })),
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

    const isTtsOnly = manifest.voiceConfig.mode === "tts_only";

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
      hasHumanSpeech: !isTtsOnly && timeline.speechWindows.length > 0,
    });
    const hasCleanAmbienceBed =
      atmosphere.resolvedExteriorMode !== "none" && bgCfg.cleanBrollUnderAmbience !== false;

    const resolveServerEnginePresetEq = (preset?: string): string =>
      preset === "iphone_16_pro_crystal" || preset === "raw_denoised" || !preset
        ? "highpass=f=40,equalizer=f=88:t=q:w=1.0:g=1.8,equalizer=f=295:t=q:w=1.3:g=-2.1,equalizer=f=2550:t=q:w=1.05:g=2.1,equalizer=f=4850:t=q:w=1.15:g=2.2,treble=g=1.5:f=9600"
        : preset === "amg_deep_bass"
          ? "highpass=f=40,equalizer=f=82:t=q:w=1.0:g=4.8,equalizer=f=340:t=q:w=1.3:g=-2.8,equalizer=f=2200:t=q:w=1.1:g=2.4,equalizer=f=4850:t=q:w=1.15:g=1.9"
          : preset === "sport_crackle"
            ? "highpass=f=46,equalizer=f=105:t=q:w=1.1:g=2.8,equalizer=f=310:t=q:w=1.3:g=-2.2,equalizer=f=2850:t=q:w=1.0:g=3.6,equalizer=f=4900:t=q:w=1.1:g=3.2,treble=g=2.1:f=8200"
            : "highpass=f=40,equalizer=f=95:t=q:w=1.0:g=2.8,equalizer=f=310:t=q:w=1.3:g=-2.2,equalizer=f=2450:t=q:w=1.1:g=2.4,equalizer=f=4850:t=q:w=1.15:g=2.2,treble=g=1.5:f=8000";

    const addMonoIntoStereoAt = (
      mono: Float32Array,
      outStartSec: number,
      maxDurSec: number,
      gain: number,
      recordAsVoice = false,
      fadeInOverrideSec = 0.03,
    ) => {
      const dstStart = Math.max(0, Math.round(outStartSec * MASTER_SAMPLE_RATE));
      const maxLen = Math.min(
        mono.length,
        Math.round(maxDurSec * MASTER_SAMPLE_RATE),
        totalAudioSamples - dstStart,
      );
      if (maxLen <= 0) return;
      const fadeIn = Math.min(
        Math.floor(maxLen / 3),
        Math.round(fadeInOverrideSec * MASTER_SAMPLE_RATE),
      );
      const fadeOut = Math.min(Math.floor(maxLen / 3), Math.round(0.065 * MASTER_SAMPLE_RATE));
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
      if (!isTtsOnly && seg.hasHumanSpeech) {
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
          if ((manifest.carSoundConfig.noiseCleanup ?? 0.16) > 0.02) {
            applyTransientProtectedEngineCleaner(
              [engClipPcm],
              MASTER_SAMPLE_RATE,
              manifest.carSoundConfig.noiseCleanup ?? 0.16,
            );
          }
          let peak = 0.001;
          for (let i = 0; i < engClipPcm.length; i++) {
            const a = Math.abs(engClipPcm[i]);
            if (a > peak) peak = a;
          }
          const vol =
            Math.max(0.35, Math.min(1.35, manifest.carSoundConfig.volume || 1.0)) * (0.85 / peak);
          addMonoIntoStereoAt(engClipPcm, seg.outStart, outDur, Math.min(2.8, vol), false, 0.016);
        }
      } else if (!isTtsOnly && seg.audioRole === "broll") {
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
              Math.round(0.14 * MASTER_SAMPLE_RATE),
            );
            enginePcm = new Float32Array(partA.length + partB.length - xfade);
            enginePcm.set(partA, 0);
            for (let i = 0; i < xfade; i++) {
              const phase = (i / Math.max(1, xfade)) * (Math.PI * 0.5);
              const idx = partA.length - xfade + i;
              enginePcm[idx] = partA[idx] * Math.cos(phase) + partB[i] * Math.sin(phase);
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
          if ((manifest.carSoundConfig.noiseCleanup ?? 0.16) > 0.02) {
            applyTransientProtectedEngineCleaner(
              [enginePcm],
              MASTER_SAMPLE_RATE,
              manifest.carSoundConfig.noiseCleanup ?? 0.16,
            );
          }
          let peak = 0.001;
          for (let i = 0; i < enginePcm.length; i++) {
            const a = Math.abs(enginePcm[i]);
            if (a > peak) peak = a;
          }
          const vol =
            Math.max(0.25, Math.min(1.35, manifest.carSoundConfig.volume)) * (0.85 / peak);
          addMonoIntoStereoAt(
            enginePcm,
            sched.outStart,
            sched.outEnd - sched.outStart,
            Math.min(2.8, vol),
            false,
            0.016,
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
        speechWindows: isTtsOnly
          ? []
          : timeline.speechWindows.map((sw) => ({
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

    // 4. Normalize & Color-Grade Every Clip Segment to 1080x1920 @ 60fps via NVIDIA NVENC GPU or FFmpeg SIMD
    const gpuCap = await detectServerFfmpegGpuSupport();
    const useNvenc = gpuCap.gpuAccelerated;
    const gpuLabel = useNvenc ? `${gpuCap.gpuName || "NVIDIA GPU"} NVENC` : "Облачен FFmpeg";
    const clipsByIdx = new Map(manifest.clipsMeta.map((c) => [c.clipIndex, c]));
    const concatSegmentPaths: string[] = [];
    const totalSegs = timeline.segments.length;
    let exactConcatFrames = 0;

    const segVideoEncArgs = useNvenc
      ? ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "constqp", "-qp", "15", "-bf", "0", "-pix_fmt", "yuv420p"]
      : ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "13", "-bf", "0", "-pix_fmt", "yuv420p"];

    for (let i = 0; i < totalSegs; i++) {
      const seg = timeline.segments[i];
      const clipPath = entry.uploadedSlots.get(`clip_${seg.clipIndex}`);
      if (!clipPath) {
        throw new Error(`Липсва качен видео файл за клип №${seg.clipIndex + 1}.`);
      }
      const clipMeta = clipsByIdx.get(seg.clipIndex);
      const outDur = Math.max(0.15, seg.outEnd - seg.outStart);
      const srcDur = Math.max(0.15, seg.endSec - seg.startSec);
      const activeVision = clipMeta
        ? resolveClipActiveVisionAtTime(clipMeta, seg.startSec)
        : { zone: "exterior" as PhotoZone, exactBadgeBg: "ЕКСТЕРИОР" };
      const gradeUniforms = resolveEffectiveColorGrade(
        manifest.colorGrade,
        clipMeta || ({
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
        } as any),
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
      const { preFilter, postFilter } = buildServerSpeedRampTimingFilter(
        seg,
        srcDur,
        outDur,
        targetFps,
      );

      const segMp4 = path.join(stagingDir, `norm_seg_${String(i).padStart(3, "0")}.mp4`);
      const useComplex = vfBody.includes("[bg]");
      const segFrames = Math.max(1, Math.round(outDur * targetFps));
      exactConcatFrames += segFrames;

      const ffArgs = [
        "-y",
        "-v",
        "error",
        "-ss",
        Math.max(0, seg.startSec).toFixed(3),
        "-t",
        (srcDur + 0.16).toFixed(3),
        "-i",
        clipPath,
        ...(useComplex
          ? [
              "-filter_complex",
              `[0:v]${preFilter},${vfBody},${postFilter}[vout]`,
              "-map",
              "[vout]",
            ]
          : ["-vf", `${preFilter},${vfBody},${postFilter}`]),
        "-an",
        "-frames:v",
        String(segFrames),
        "-r",
        String(targetFps),
        ...segVideoEncArgs,
        segMp4,
      ];

      updateState({
        progress: 32 + Math.round(((i + 1) / Math.max(1, totalSegs)) * 34),
        stageMessage: `${gpuLabel} обработва клип ${i + 1}/${totalSegs} (1080×1920 • ${targetFps} FPS)...`,
      });
      await execFileAsync("ffmpeg", ffArgs, { timeout: 180_000 });
      concatSegmentPaths.push(segMp4);
    }

    if (manifest.outroEnabled && timeline.outroDurationSec > 0) {
      const outroMp4 = path.join(stagingDir, "norm_outro.mp4");
      const outroFrames = Math.max(1, Math.round(timeline.outroDurationSec * targetFps));
      exactConcatFrames += outroFrames;
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          `color=c=0x07090e:s=${W}x${H}:r=${targetFps}`,
          "-frames:v",
          String(outroFrames),
          ...segVideoEncArgs,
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
    const totalFrames = Math.max(
      targetFps,
      exactConcatFrames > 0 ? exactConcatFrames : Math.ceil(timeline.totalDurationSec * targetFps),
    );
    const finalMp4Path = path.join(RENDERS_DIR, `${jobId}.mp4`);
    const finalCoverPath = path.join(RENDERS_DIR, `${jobId}_cover.jpg`);
    const phone = manifest.dealerPhone || settings.branding.phone || IS_AUTO_DEALER.phone;
    const address =
      manifest.dealerAddress || settings.branding.cityAndAddress || IS_AUTO_DEALER.address;

    updateState({
      progress: 70,
      stageMessage: `${gpuLabel}: Вграждане на HUD, субтитри и 256kbps AAC звук (${targetFps} FPS)...`,
    });

    const finalVideoEncArgs = useNvenc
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
          "17",
          "-b:v",
          targetFps >= 50 ? "18M" : "14M",
          "-maxrate",
          targetFps >= 50 ? "24M" : "18M",
          "-bufsize",
          "36M",
          "-profile:v",
          "high",
          "-bf",
          "0",
          "-g",
          String(targetFps * 2),
        ]
      : [
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-crf",
          "16",
          "-profile:v",
          "high",
          "-level",
          targetFps >= 50 ? "5.1" : "5.0",
          "-bf",
          "0",
          "-g",
          String(targetFps * 2),
        ];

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
          String(targetFps),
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
          ...finalVideoEncArgs,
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
      let stdinClosed = false;
      ff.stdin.on("error", () => {
        stdinClosed = true;
      });
      ff.stderr.on("data", (d) => {
        stderrTxt += String(d);
      });
      ff.on("error", (err) => {
        stdinClosed = true;
        reject(err);
      });
      ff.on("close", (code) => {
        stdinClosed = true;
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg финализиране завърши с код ${code}: ${stderrTxt.slice(-400)}`));
      });

      void (async () => {
        const hudCanvas = createCanvas(W, H);
        const hudCtx = hudCanvas.getContext("2d");
        let lastHudKey: string | null = null;
        let cachedHudRgba: Buffer | null = null;

        try {
          for (let f = 0; f < totalFrames; f++) {
            if (stdinClosed || ff.exitCode !== null || ff.killed || !ff.stdin.writable) {
              break;
            }
            const t = f / targetFps;
            const hudKey = computeDeterministicServerHudCacheKey({
              t,
              timeline,
              brandingEnabled: manifest.brandingEnabled,
              zoneIndicatorEnabled: manifest.zoneIndicatorEnabled !== false,
              subtitlesEnabled: manifest.subtitlesEnabled,
              outroEnabled: manifest.outroEnabled,
              carSoundConfig: manifest.carSoundConfig,
              cues: subtitleCues,
              clipsByIdx,
            });

            let rawRgba: Buffer;
            if (hudKey !== null && hudKey === lastHudKey && cachedHudRgba) {
              rawRgba = cachedHudRgba;
            } else {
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
              rawRgba = hudCanvas.data();
              lastHudKey = hudKey;
              cachedHudRgba = hudKey !== null ? rawRgba : null;
            }

            const canContinue = ff.stdin.write(rawRgba);
            if (!canContinue && !stdinClosed && ff.exitCode === null && ff.stdin.writable) {
              await new Promise<void>((res) => {
                const done = () => {
                  ff.stdin.off("drain", done);
                  ff.stdin.off("close", done);
                  ff.stdin.off("error", done);
                  ff.off("close", done);
                  res();
                };
                ff.stdin.once("drain", done);
                ff.stdin.once("close", done);
                ff.stdin.once("error", done);
                ff.once("close", done);
              });
            }
            if (f % targetFps === 0 || f === totalFrames - 1) {
              updateState({
                progress: Math.min(97, 70 + Math.round(((f + 1) / totalFrames) * 27)),
                stageMessage: `${gpuLabel} (${targetFps} FPS): кадър ${f + 1}/${totalFrames} (работи и при затворен Safari)...`,
              });
            }
          }
          if (!stdinClosed && ff.stdin.writable) {
            ff.stdin.end();
          }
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
      fps: targetFps,
      cloudProvider: useNvenc ? "colab_gpu" : entry.job.cloudProvider || "node_server",
      ttsEngineUsed: `${ttsLabel} • ${timeline.includedClipIndices.length} клипа (${targetFps} FPS • ${gpuLabel})`,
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
    if (!entry.preserveStagingOnFinish) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
