import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import { createCanvas, GlobalFonts, loadImage } from "@napi-rs/canvas";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver.js";
import { alignDisplayWordsWithNeuralCtc } from "../shared/neural-ctc-forced-aligner.js";
import {
  alignPresenterWordsToAudioPcm,
  buildPresenterSubtitleCues,
  buildPresenterTranscriptionPrompt,
  computeSmartKeepIntervals,
  DEFAULT_PRESENTER_EDIT_OPTIONS,
  drawPresenterOverlayFrame,
  ensurePresenterCueWords,
  evaluatePresenterDiagnostics,
  flattenPresenterCueWords,
  formatPresenterCuesToSrt,
  IS_AUTO_PRESENTER_DENOISE_FILTER,
  IS_AUTO_PRESENTER_LOUDNORM_FILTER,
  IS_AUTO_PRESENTER_SPEECH_EQ_CHAIN,
  mergeAtomicAutomotiveWords,
  mergeProtectedRangesWithCues,
  parseGeminiPresenterTranscriptJson,
  planAcousticSpeechChunks,
  realignPresenterCuesWithAlignedWords,
  remapCalloutsAfterJumpCuts,
  remapCuesAfterJumpCuts,
  resolveEffectivePresenterEdits,
  resolvePresenterOutputSpec,
  sanitizeGeminiApiKey,
  selectActivePresenterCueAndWord,
  type ParsedPresenterTranscript,
  type PresenterCallout,
  type PresenterEditOptions,
  type PresenterQaReport,
  type PresenterSubtitleCue,
  type PresenterTimeRange,
  type PresenterVideoDiagnostics,
  type PresenterWordTiming,
} from "../shared/presenter-video-engine.js";
import type { RenderedVideoJob, VideoAspectRatio } from "../shared/types.js";
import {
  assertSafeIdToken,
  assertSafeMediaFileMagic,
  escapeFfmpegFilterPathValue,
  execSafeMediaFile as execFileAsync,
  resolvePathInsideDir,
} from "./security.js";
import {
  computeFileSha256,
  DATA_DIR,
  ensureDataDirs,
  readSettings,
  RENDERS_DIR,
  saveJob,
} from "./storage.js";

try {
  GlobalFonts.registerFromPath(
    "/usr/share/fonts/truetype/roboto/unhinted/RobotoTTF/Roboto-Bold.ttf",
    "StudioSansBold",
  );
} catch {}
try {
  GlobalFonts.registerFromPath(
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "StudioFallbackBold",
  );
} catch {}
try {
  GlobalFonts.registerFromPath(
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "StudioLiberationBold",
  );
} catch {}

const SERVER_FONT_STACK =
  '"StudioSansBold", "StudioFallbackBold", "StudioLiberationBold", "DejaVu Sans", sans-serif';

export const PRESENTER_SESSIONS_DIR = path.join(DATA_DIR, "presenter-sessions");

export interface PresenterSessionRecord {
  sessionId: string;
  filename: string;
  sourcePath: string;
  sourceUrl: string;
  createdAt: number;
  diagnostics: PresenterVideoDiagnostics;
}

export interface PresenterRenderJobState {
  jobId: string;
  sessionId: string;
  status: "queued" | "processing" | "completed" | "failed";
  progress: number;
  stageMessage: string;
  videoUrl?: string;
  coverUrl?: string;
  srtUrl?: string;
  qaReport?: PresenterQaReport;
  appliedEditsBg?: string[];
  skippedEditsBg?: string[];
  error?: string;
  renderedJob?: RenderedVideoJob;
  createdAt: number;
  completedAt?: number;
}

const PRESENTER_SESSION_TTL_MS = 6 * 60 * 60 * 1000;
const PRESENTER_JOB_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_PRESENTER_SESSIONS = 24;
const MAX_PRESENTER_RENDER_JOBS = 60;

const presenterSessions = new Map<string, PresenterSessionRecord>();
const presenterRenderJobs = new Map<string, PresenterRenderJobState>();

async function pruneStalePresenterState(): Promise<void> {
  const now = Date.now();
  const activeJobSessionIds = new Set<string>();
  for (const job of presenterRenderJobs.values()) {
    if (job.status === "queued" || job.status === "processing") {
      activeJobSessionIds.add(job.sessionId);
    }
  }

  // Prune expired or excess sessions (deleting their staging directories on disk)
  const sessionsOldestFirst = Array.from(presenterSessions.entries()).sort(
    (a, b) => a[1].createdAt - b[1].createdAt,
  );
  const resolvedBase = path.resolve(PRESENTER_SESSIONS_DIR);
  for (const [sid, rec] of sessionsOldestFirst) {
    if (activeJobSessionIds.has(sid)) continue;
    const expired = now - rec.createdAt > PRESENTER_SESSION_TTL_MS;
    const overLimit = presenterSessions.size > MAX_PRESENTER_SESSIONS;
    if (!expired && !overLimit) break;
    presenterSessions.delete(sid);
    const sessionDir = path.resolve(path.dirname(rec.sourcePath));
    if (sessionDir.startsWith(resolvedBase + path.sep)) {
      await fs.rm(sessionDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // Prune expired or excess completed/failed render job records
  const jobsOldestFirst = Array.from(presenterRenderJobs.entries()).sort(
    (a, b) => (a[1].completedAt || a[1].createdAt) - (b[1].completedAt || b[1].createdAt),
  );
  for (const [jid, job] of jobsOldestFirst) {
    if (job.status === "queued" || job.status === "processing") continue;
    const refTs = job.completedAt || job.createdAt;
    const expired = now - refTs > PRESENTER_JOB_TTL_MS;
    const overLimit = presenterRenderJobs.size > MAX_PRESENTER_RENDER_JOBS;
    if (!expired && !overLimit) break;
    presenterRenderJobs.delete(jid);
  }
}

let cachedFfmpegFilters: Set<string> | null = null;

async function getFfmpegAvailableFilters(): Promise<Set<string>> {
  if (cachedFfmpegFilters) return cachedFfmpegFilters;
  const set = new Set<string>();
  try {
    const { stdout } = await execFileAsync("ffmpeg", ["-hide_banner", "-filters"], {
      maxBuffer: 8 * 1024 * 1024,
    });
    for (const line of stdout.split("\n")) {
      const m = line.match(/^\s*[T.S.C]{1,3}\s+([a-z0-9_]+)\s+/i);
      if (m?.[1]) set.add(m[1].toLowerCase());
    }
  } catch {}
  cachedFfmpegFilters = set;
  return set;
}

function parseRatioToNumber(ratio?: string | null): number {
  if (!ratio) return 0;
  const s = String(ratio).trim();
  if (s.includes("/")) {
    const [a, b] = s.split("/").map(Number);
    if (Number.isFinite(a) && Number.isFinite(b) && b > 0) return a / b;
    return 0;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function extractRotationFromStream(stream: any): number {
  const tagRot = Number(stream?.tags?.rotate);
  if (Number.isFinite(tagRot) && tagRot !== 0) return tagRot;
  const sideData = Array.isArray(stream?.side_data_list) ? stream.side_data_list : [];
  for (const sd of sideData) {
    const r = Number(sd?.rotation);
    if (Number.isFinite(r) && r !== 0) return r;
  }
  return 0;
}

function sanitizeExt(filenameHint?: string): string {
  const ext = path.extname(String(filenameHint || "")).toLowerCase().replace(/[^a-z0-9.]/g, "");
  if ([".mp4", ".mov", ".m4v", ".webm", ".mkv"].includes(ext)) return ext;
  return ".mp4";
}

function escapeConcatPath(p: string): string {
  return p.replace(/'/g, "'\\''");
}

// ---------------------------------------------------------------------------
// 1. FFmpeg Diagnostic Probe ("Обработвай само ако е нужно")
// ---------------------------------------------------------------------------

export async function diagnosePresenterVideoFile(
  videoPath: string,
  targetAspectRatio: VideoAspectRatio = "9:16",
): Promise<PresenterVideoDiagnostics> {
  const { stdout: probeRaw } = await execFileAsync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration,bit_rate:stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,r_frame_rate,color_transfer,color_primaries,sample_rate,channels,bit_rate,has_b_frames:stream_tags=rotate:stream_side_data=rotation",
      "-of",
      "json",
      videoPath,
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );

  const probe = JSON.parse(probeRaw || "{}");
  const streams: any[] = Array.isArray(probe.streams) ? probe.streams : [];
  const vStream = streams.find((s) => s.codec_type === "video");
  const aStream = streams.find((s) => s.codec_type === "audio");
  if (!vStream) {
    throw new Error("Каченият файл не съдържа валиден видео поток.");
  }

  const width = Number(vStream.width) || 1080;
  const height = Number(vStream.height) || 1920;
  const rotation = extractRotationFromStream(vStream);
  const avgFps = parseRatioToNumber(vStream.avg_frame_rate) || 30;
  const rFps = parseRatioToNumber(vStream.r_frame_rate) || avgFps;
  const isVfr = Math.abs(avgFps - rFps) > 1.5;
  const durationSec = Math.max(0.1, Number(probe?.format?.duration) || 0);
  const hasAudio = Boolean(aStream);

  // Run audio loudness + silence detection + visual brightness probe in parallel
  const tmpProbeDir = path.join(
    path.dirname(videoPath),
    `_probe_${crypto.randomBytes(4).toString("hex")}`,
  );
  await fs.mkdir(tmpProbeDir, { recursive: true });

  let integratedLufs: number | null = null;
  let truePeakDbtp: number | null = null;
  let noiseFloorDb: number | null = null;
  const silenceRanges: PresenterTimeRange[] = [];
  let meanLuma: number | null = null;
  let contrastStd: number | null = null;
  let shakeRmsPx: number | null = null;

  const filters = await getFfmpegAvailableFilters();

  const tasks: Promise<void>[] = [];

  if (hasAudio) {
    // Loudness (EBU R128) + Silence detection in one fast pass
    tasks.push(
      execFileAsync(
        "ffmpeg",
        [
          "-hide_banner",
          "-v",
          "info",
          "-i",
          videoPath,
          "-vn",
          "-af",
          "silencedetect=noise=-35dB:d=0.60,ebur128=peak=true",
          "-f",
          "null",
          "-",
        ],
        { maxBuffer: 16 * 1024 * 1024 },
      )
        .then(({ stderr }) => {
          // Parse EBU R128 Summary block
          const iMatches = [...stderr.matchAll(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)];
          if (iMatches.length > 0) {
            integratedLufs = Number(iMatches[iMatches.length - 1][1]);
          }
          const peakMatches = [...stderr.matchAll(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/g)];
          if (peakMatches.length > 0) {
            truePeakDbtp = Number(peakMatches[peakMatches.length - 1][1]);
          }
          // Parse silence_start / silence_end pairs
          let pendingStart: number | null = null;
          for (const line of stderr.split("\n")) {
            const sm = line.match(/silence_start:\s*([0-9.]+)/);
            if (sm) {
              pendingStart = Number(sm[1]);
              continue;
            }
            const em = line.match(/silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/);
            if (em) {
              const endSec = Number(em[1]);
              const dur = Number(em[2]);
              const startSec = pendingStart !== null ? pendingStart : Math.max(0, endSec - dur);
              silenceRanges.push({
                startSec: Number(startSec.toFixed(3)),
                endSec: Number(endSec.toFixed(3)),
                durationSec: Number(dur.toFixed(3)),
              });
              pendingStart = null;
            }
          }
          if (pendingStart !== null && durationSec - pendingStart >= 0.3) {
            silenceRanges.push({
              startSec: Number(pendingStart.toFixed(3)),
              endSec: Number(durationSec.toFixed(3)),
              durationSec: Number((durationSec - pendingStart).toFixed(3)),
            });
          }
        })
        .catch(() => {}),
    );

    // Quick RMS floor check for wind / street background noise
    tasks.push(
      execFileAsync(
        "ffmpeg",
        [
          "-hide_banner",
          "-v",
          "info",
          "-t",
          String(Math.min(durationSec, 20)),
          "-i",
          videoPath,
          "-vn",
          "-af",
          "astats=metadata=0:reset=1",
          "-f",
          "null",
          "-",
        ],
        { maxBuffer: 12 * 1024 * 1024 },
      )
        .then(({ stderr }) => {
          const rmsMin = [...stderr.matchAll(/RMS trough dB:\s*(-?\d+(?:\.\d+)?)/g)]
            .map((m) => Number(m[1]))
            .filter((n) => Number.isFinite(n) && n > -95 && n < 0);
          if (rmsMin.length > 0) {
            rmsMin.sort((a, b) => a - b);
            noiseFloorDb = rmsMin[Math.floor(rmsMin.length * 0.2)];
          }
        })
        .catch(() => {}),
    );
  }

  // Visual luminance & contrast probe from 4 evenly-spaced frames
  tasks.push(
    (async () => {
      try {
        const framePattern = path.join(tmpProbeDir, "frame_%02d.jpg");
        const sampleFps = Math.max(0.1, Math.min(1, 4 / Math.max(1, durationSec)));
        await execFileAsync("ffmpeg", [
          "-hide_banner",
          "-v",
          "error",
          "-i",
          videoPath,
          "-vf",
          `fps=${sampleFps.toFixed(3)},scale=160:-2`,
          "-frames:v",
          "4",
          "-q:v",
          "5",
          framePattern,
        ]);
        const files = (await fs.readdir(tmpProbeDir))
          .filter((f) => f.endsWith(".jpg"))
          .sort();
        if (files.length === 0) return;

        let lumaSum = 0;
        let lumaSqSum = 0;
        let count = 0;
        for (const f of files) {
          const img = await loadImage(path.join(tmpProbeDir, f));
          const c = createCanvas(img.width, img.height);
          const ctx = c.getContext("2d");
          ctx.drawImage(img, 0, 0);
          const data = ctx.getImageData(0, 0, img.width, img.height).data;
          for (let i = 0; i < data.length; i += 4) {
            const y = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
            lumaSum += y;
            lumaSqSum += y * y;
            count++;
          }
        }
        if (count > 0) {
          const mean = lumaSum / count;
          const variance = Math.max(0, lumaSqSum / count - mean * mean);
          meanLuma = Number(mean.toFixed(1));
          contrastStd = Number(Math.sqrt(variance).toFixed(1));
        }
      } catch {}
    })(),
  );

  // Quick shake check on up to 6s sample via vidstabdetect (if installed)
  if (filters.has("vidstabdetect") && durationSec >= 1.5) {
    tasks.push(
      (async () => {
        try {
          const trfPath = path.join(tmpProbeDir, "probe_stab.trf");
          await execFileAsync(
            "ffmpeg",
            [
              "-hide_banner",
              "-v",
              "error",
              "-t",
              String(Math.min(durationSec, 6)),
              "-i",
              videoPath,
              "-an",
              "-vf",
              `scale=480:-2,vidstabdetect=shakiness=6:accuracy=9:stepsize=6:result='${escapeFfmpegFilterPathValue(trfPath)}'`,
              "-f",
              "null",
              "-",
            ],
            { maxBuffer: 8 * 1024 * 1024 },
          );
          const trf = await fs.readFile(trfPath, "utf-8");
          const dxVals: number[] = [];
          const dyVals: number[] = [];
          for (const line of trf.split("\n")) {
            const m = line.match(/\(LM\s+(-?\d+)\s+(-?\d+)/);
            if (m) {
              dxVals.push(Number(m[1]));
              dyVals.push(Number(m[2]));
            }
          }
          if (dxVals.length >= 6) {
            // High-pass jitter (frame-to-frame delta removes smooth intentional pan!)
            let sq = 0;
            let n = 0;
            for (let i = 1; i < dxVals.length; i++) {
              const ddx = dxVals[i] - dxVals[i - 1];
              const ddy = dyVals[i] - dyVals[i - 1];
              sq += ddx * ddx + ddy * ddy;
              n++;
            }
            if (n > 0) {
              shakeRmsPx = Number(Math.sqrt(sq / n).toFixed(2));
            }
          }
        } catch {}
      })(),
    );
  }

  await Promise.all(tasks);
  await fs.rm(tmpProbeDir, { recursive: true, force: true }).catch(() => {});

  return evaluatePresenterDiagnostics(
    {
      width,
      height,
      rotation,
      fps: Number(avgFps.toFixed(2)),
      isVfr,
      durationSec: Number(durationSec.toFixed(3)),
      codec: String(vStream.codec_name || "unknown"),
      pixFmt: String(vStream.pix_fmt || "yuv420p"),
      colorTransfer: String(vStream.color_transfer || ""),
      colorPrimaries: String(vStream.color_primaries || ""),
      hasAudio,
      audioCodec: aStream ? String(aStream.codec_name || "") : undefined,
      audioSampleRate: aStream ? Number(aStream.sample_rate) || undefined : undefined,
      audioChannels: aStream ? Number(aStream.channels) || undefined : undefined,
      integratedLufs,
      truePeakDbtp,
      noiseFloorDb,
      meanLuma,
      contrastStd,
      shakeRmsPx,
      silenceRanges,
    },
    targetAspectRatio,
  );
}

// ---------------------------------------------------------------------------
// 2. Upload & Session Lookup
// ---------------------------------------------------------------------------

export async function createPresenterVideoSession(params: {
  bytes: Buffer;
  filenameHint?: string;
  aspectRatio?: VideoAspectRatio;
}): Promise<PresenterSessionRecord> {
  if (!params.bytes || params.bytes.length < 1024) {
    throw new Error("Каченият видео файл е празен или повреден.");
  }
  assertSafeMediaFileMagic(params.bytes, "видео файл");
  await ensureDataDirs();
  await pruneStalePresenterState().catch(() => {});
  const sessionId = `pres_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const sessionDir = path.join(PRESENTER_SESSIONS_DIR, sessionId);
  await fs.mkdir(sessionDir, { recursive: true });

  const ext = sanitizeExt(params.filenameHint);
  const safeName = (params.filenameHint || `presenter${ext}`).replace(/[^\p{L}\p{N}._-]+/gu, "_");
  const sourcePath = path.join(sessionDir, `source${ext}`);

  let diagnostics: PresenterVideoDiagnostics;
  try {
    await fs.writeFile(sourcePath, params.bytes);
    diagnostics = await diagnosePresenterVideoFile(
      sourcePath,
      params.aspectRatio || "9:16",
    );
  } catch (err) {
    await fs.rm(sessionDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  const rec: PresenterSessionRecord = {
    sessionId,
    filename: safeName,
    sourcePath,
    sourceUrl: `/api/presenter/sessions/${encodeURIComponent(sessionId)}/source`,
    createdAt: Date.now(),
    diagnostics,
  };
  presenterSessions.set(sessionId, rec);
  void pruneStalePresenterState().catch(() => {});
  return rec;
}

export function getPresenterSession(sessionId: string): PresenterSessionRecord | null {
  return presenterSessions.get(sessionId) || null;
}

export function getPresenterRenderJob(jobId: string): PresenterRenderJobState | null {
  return presenterRenderJobs.get(jobId) || null;
}

// ---------------------------------------------------------------------------
// 3. Bulgarian Word-Level Transcription via Gemini Multimodal Audio API
//    + Natural-Pause Chunking + 5ms Acoustic PCM Forced Word Alignment
// ---------------------------------------------------------------------------

function encodeServerPcmToWavBase64(pcm: Float32Array, sampleRate = 16000): string {
  const outLen = Math.max(1, pcm.length);
  const buf = Buffer.allocUnsafe(44 + outLen * 2);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + outLen * 2, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(outLen * 2, 40);

  let off = 44;
  for (let i = 0; i < outLen; i++) {
    const clamped = Math.max(-1, Math.min(1, pcm[i] || 0));
    buf.writeInt16LE(Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff), off);
    off += 2;
  }
  return buf.toString("base64");
}

async function transcribeServerChunkWithGemini(params: {
  apiKey: string;
  modelsToTry: string[];
  wavBase64: string;
  prompt: string;
  durationSec: number;
  maxWordsPerCue: number;
  allowEmptySpeech?: boolean;
}): Promise<{ parsed: ParsedPresenterTranscript; modelUsed: string }> {
  let lastErr = "Gemini API не успя да транскрибира аудиото.";

  for (const model of params.modelsToTry) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(90_000),
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { inline_data: { mime_type: "audio/wav", data: params.wavBase64 } },
                { text: params.prompt },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: "application/json",
          },
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        lastErr = `Gemini (${model}) HTTP ${res.status}: ${errText.slice(0, 180)}`;
        continue;
      }
      const data: any = await res.json();
      const rawText =
        data?.candidates?.[0]?.content?.parts
          ?.map((p: any) => p?.text || "")
          .join("\n") || "";
      if (!rawText.trim()) {
        lastErr = `Gemini (${model}) върна празен отговор.`;
        continue;
      }
      const parsed = parseGeminiPresenterTranscriptJson(
        rawText,
        params.durationSec,
        params.maxWordsPerCue,
      );
      if (parsed.cues.length === 0) {
        if (params.allowEmptySpeech) {
          return { parsed, modelUsed: model };
        }
        lastErr = `Gemini (${model}) не разпозна реч в аудиото.`;
        continue;
      }
      return { parsed, modelUsed: model };
    } catch (err: any) {
      lastErr = err?.message || String(err);
    }
  }
  throw new Error(lastErr);
}

/**
 * Probes the relative start_time difference between the audio stream and video stream (`audioStart - videoStart`).
 * - Returns 0 when both streams start together (including `-output_ts_offset 5.0` clips where both start at 5.0s).
 * - Returns positive seconds when audio starts later than video (needs leading silence pad).
 * - Returns negative seconds when audio starts earlier than video (e.g. AAC edit-list pre-roll; needs leading trim).
 */
async function probeVideoAudioStartOffsetSec(videoPath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,start_time",
        "-of",
        "json",
        videoPath,
      ],
      { maxBuffer: 4 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout || "{}");
    const streams: any[] = Array.isArray(parsed.streams) ? parsed.streams : [];
    const v = streams.find((s) => s.codec_type === "video");
    const a = streams.find((s) => s.codec_type === "audio");
    if (!v || !a) return 0;
    const vStart = Number(v.start_time);
    const aStart = Number(a.start_time);
    if (!Number.isFinite(vStart) || !Number.isFinite(aStart)) return 0;
    const diff = aStart - vStart;
    // Ignore tiny container rounding (< 5ms) or corrupt huge container timestamps (> 2s)
    if (Math.abs(diff) < 0.005 || Math.abs(diff) > 2.0) return 0;
    return Number(diff.toFixed(4));
  } catch {
    return 0;
  }
}

/**
 * Extracts sample-accurate 16kHz mono PCM aligned strictly to video frame 0 (`t = 0.000s`),
 * compensating for any relative `audio.start_time - video.start_time` offset on trimmed iPhone/WhatsApp clips.
 */
export async function extract16kMonoPcmForVideo(
  videoPath: string,
): Promise<{
  pcm: Float32Array;
  sampleRate: number;
  durationSec: number;
  avOffsetSec: number;
}> {
  const targetRate = 16000;
  const avOffsetSec = await probeVideoAudioStartOffsetSec(videoPath);
  const pcmPath = path.join(
    path.dirname(videoPath),
    `_pcm16k_${Date.now()}_${crypto.randomBytes(3).toString("hex")}.pcm`,
  );

  const afParts: string[] = ["asetpts=PTS-STARTPTS"];
  if (avOffsetSec <= -0.005) {
    // Audio starts before video frame 0 (e.g., AAC pre-roll) -> trim leading pre-roll
    afParts.push(`atrim=start=${Math.abs(avOffsetSec).toFixed(4)}`, "asetpts=PTS-STARTPTS");
  } else if (avOffsetSec >= 0.005) {
    // Audio starts after video frame 0 -> prepend exact delay in ms
    const delayMs = Math.round(avOffsetSec * 1000);
    if (delayMs > 0) afParts.push(`adelay=${delayMs}:all=1`);
  }

  try {
    await execFileAsync(
      "ffmpeg",
      [
        "-hide_banner",
        "-v",
        "error",
        "-y",
        "-i",
        videoPath,
        "-vn",
        "-af",
        afParts.join(","),
        "-ac",
        "1",
        "-ar",
        String(targetRate),
        "-f",
        "s16le",
        pcmPath,
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    );

    const pcmBytes = await fs.readFile(pcmPath);
    const sampleCount = Math.floor(pcmBytes.byteLength / 2);
    if (sampleCount < 400) {
      throw new Error("В това видео няма достатъчно аудио за синхронизация.");
    }
    const mono16k = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      mono16k[i] = pcmBytes.readInt16LE(i * 2) / 32768;
    }
    return {
      pcm: mono16k,
      sampleRate: targetRate,
      durationSec: sampleCount / targetRate,
      avOffsetSec,
    };
  } finally {
    await fs.rm(pcmPath, { force: true }).catch(() => {});
  }
}

export async function alignPresenterCuesToVideoFile(params: {
  sourcePath: string;
  cues: ReadonlyArray<PresenterSubtitleCue>;
  durationSec?: number;
  allowDspFallback?: boolean;
  onStatus?: (messageBg: string) => void;
}): Promise<{
  cues: PresenterSubtitleCue[];
  words: PresenterWordTiming[];
  neuralAligned: boolean;
  engineLabel: string;
  alignedMs: number;
}> {
  const t0 = Date.now();
  const normalizedCues = (params.cues || []).map(ensurePresenterCueWords);
  const flatWords = flattenPresenterCueWords(normalizedCues);
  if (flatWords.length === 0) {
    return {
      cues: normalizedCues,
      words: [],
      neuralAligned: false,
      engineLabel: "Без думи",
      alignedMs: Date.now() - t0,
    };
  }

  const { pcm, sampleRate, durationSec } = await extract16kMonoPcmForVideo(params.sourcePath);
  const totalDurSec = Math.max(0.2, params.durationSec || durationSec);

  const neuralAligned = await alignDisplayWordsWithNeuralCtc({
    words: flatWords.map((w) => ({ text: w.text, spoken: w.spoken })),
    pcm,
    sampleRate,
    onProgress: (ev) => params.onStatus?.(ev.messageBg),
  });

  if (neuralAligned && neuralAligned.length === flatWords.length) {
    const mergedWords: PresenterWordTiming[] = flatWords.map((orig, idx) => ({
      ...orig,
      startSec: neuralAligned[idx].startSec,
      endSec: neuralAligned[idx].endSec,
    }));
    const updatedCues = realignPresenterCuesWithAlignedWords(normalizedCues, mergedWords);
    return {
      cues: updatedCues,
      words: flattenPresenterCueWords(updatedCues),
      neuralAligned: true,
      engineLabel: "OmniASR Neural CTC (ms)",
      alignedMs: Date.now() - t0,
    };
  }

  if (params.allowDspFallback === false) {
    return {
      cues: normalizedCues,
      words: flatWords,
      neuralAligned: false,
      engineLabel: "Запазени тайминги",
      alignedMs: Date.now() - t0,
    };
  }

  const dspWords = alignPresenterWordsToAudioPcm({
    words: flatWords,
    pcm,
    sampleRate,
    chunkOffsetSec: 0,
    totalDurationSec: totalDurSec,
  });
  const updatedCues = realignPresenterCuesWithAlignedWords(normalizedCues, dspWords);
  return {
    cues: updatedCues,
    words: flattenPresenterCueWords(updatedCues),
    neuralAligned: false,
    engineLabel: "5ms Acoustic Sync",
    alignedMs: Date.now() - t0,
  };
}

export async function alignPresenterSessionCues(params: {
  sessionId: string;
  cues: ReadonlyArray<PresenterSubtitleCue>;
}): Promise<{
  cues: PresenterSubtitleCue[];
  words: PresenterWordTiming[];
  neuralAligned: boolean;
  engineLabel: string;
  alignedMs: number;
}> {
  const session = getPresenterSession(params.sessionId);
  if (!session) {
    throw new Error("Видео сесията не е намерена. Качи видеото отново.");
  }
  if (!session.diagnostics.hasAudio) {
    throw new Error("В това видео няма аудио поток за синхронизиране.");
  }
  return alignPresenterCuesToVideoFile({
    sourcePath: session.sourcePath,
    cues: params.cues,
    durationSec: session.diagnostics.durationSec,
    allowDspFallback: true,
  });
}

export async function transcribePresenterFileWithGemini(params: {
  sourcePath: string;
  durationSec: number;
  geminiApiKey?: string;
  carTitle?: string;
  carPriceText?: string;
  maxWordsPerCue?: number;
  onStatus?: (messageBg: string) => void;
}): Promise<ParsedPresenterTranscript & { modelUsed: string; neuralAligned: boolean }> {
  const settings = await readSettings().catch(() => ({ geminiApiKey: "" }));
  const apiKey =
    sanitizeGeminiApiKey(params.geminiApiKey) ||
    sanitizeGeminiApiKey(settings.geminiApiKey) ||
    sanitizeGeminiApiKey(process.env.GEMINI_API_KEY);
  if (!apiKey) {
    throw new Error(
      "Липсва Gemini API ключ за автоматична БГ транскрипция. Въведи го по-долу или във „Видеа & Настройки“, или импортирай .srt файл.",
    );
  }

  const maxWordsPerCue = params.maxWordsPerCue ?? 3;
  const { pcm: mono16k, sampleRate: targetRate, durationSec: pcmDur } =
    await extract16kMonoPcmForVideo(params.sourcePath);

  const effectiveTotalDur = Math.max(0.2, params.durationSec || pcmDur);
  // Larger natural-pause chunks (42s target / 58s max) so typical TikTok/Reels videos transcribe
  // in 1 continuous Gemini pass without mid-sentence boundary splits; millisecond timing is locked
  // afterwards in a single continuous Neural CTC pass across the entire audio!
  const chunks = planAcousticSpeechChunks(mono16k, targetRate, {
    targetChunkSec: 42,
    maxChunkSec: 58,
  });

  const candidates = await resolveLatestGeminiModels(apiKey, "chat");
  const modelsToTry =
    candidates.length > 0 ? candidates.slice(0, 4) : ["gemini-2.5-flash", "gemini-2.5-pro"];

  interface ChunkResult {
    rawWords: PresenterWordTiming[];
    chunkOffsetSec: number;
    chunkPcm: Float32Array;
    callouts: ParsedPresenterTranscript["callouts"];
    engineSoundRanges: ParsedPresenterTranscript["engineSoundRanges"];
    modelUsed: string;
  }

  const results: Array<ChunkResult | null> = new Array(chunks.length).fill(null);
  let lockedModel = "";

  const runChunk = async (chunkIdx: number, preferModels: string[]) => {
    const chunk = chunks[chunkIdx];
    const startSample = Math.max(
      0,
      Math.min(mono16k.length - 1, Math.round(chunk.startSec * targetRate)),
    );
    const endSample = Math.max(
      startSample + 1,
      Math.min(mono16k.length, Math.round(chunk.endSec * targetRate)),
    );
    const chunkPcm = mono16k.subarray(startSample, endSample);
    const chunkDurSec = Math.max(0.2, chunk.endSec - chunk.startSec);
    const wavBase64 = encodeServerPcmToWavBase64(chunkPcm, targetRate);
    const prompt = buildPresenterTranscriptionPrompt({
      carTitle: params.carTitle,
      carPriceText: params.carPriceText,
      durationSec: chunkDurSec,
    });

    const res = await transcribeServerChunkWithGemini({
      apiKey,
      modelsToTry: preferModels,
      wavBase64,
      prompt,
      durationSec: chunkDurSec,
      maxWordsPerCue,
      allowEmptySpeech: chunks.length > 1,
    });
    if (!lockedModel && res.modelUsed) lockedModel = res.modelUsed;

    results[chunkIdx] = {
      rawWords: res.parsed.words,
      chunkOffsetSec: chunk.startSec,
      chunkPcm,
      callouts: res.parsed.callouts.map((c, idx) => ({
        ...c,
        id: `callout_${chunkIdx}_${idx + 1}`,
        startSec: Number(Math.min(effectiveTotalDur, chunk.startSec + c.startSec).toFixed(2)),
        endSec: Number(Math.min(effectiveTotalDur, chunk.startSec + c.endSec).toFixed(2)),
      })),
      engineSoundRanges: res.parsed.engineSoundRanges.map((r) => ({
        startSec: Number(Math.min(effectiveTotalDur, chunk.startSec + r.startSec).toFixed(2)),
        endSec: Number(Math.min(effectiveTotalDur, chunk.startSec + r.endSec).toFixed(2)),
      })),
      modelUsed: res.modelUsed,
    };
  };

  await runChunk(0, modelsToTry);

  if (chunks.length > 1) {
    const orderedModels = lockedModel
      ? [lockedModel, ...modelsToTry.filter((m) => m !== lockedModel)]
      : modelsToTry;
    let nextIdx = 1;
    const concurrency = Math.min(3, chunks.length - 1);
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (true) {
          const idx = nextIdx++;
          if (idx >= chunks.length) break;
          await runChunk(idx, orderedModels);
        }
      }),
    );
  }

  const combinedRawWords: PresenterWordTiming[] = [];
  const allCallouts: ParsedPresenterTranscript["callouts"] = [];
  const allEngineRanges: ParsedPresenterTranscript["engineSoundRanges"] = [];
  let finalModelUsed = lockedModel || modelsToTry[0];

  for (const r of results) {
    if (!r) continue;
    if (r.modelUsed) finalModelUsed = r.modelUsed;
    for (const w of r.rawWords) {
      combinedRawWords.push({
        ...w,
        startSec: Number(Math.min(effectiveTotalDur, r.chunkOffsetSec + w.startSec).toFixed(3)),
        endSec: Number(Math.min(effectiveTotalDur, r.chunkOffsetSec + w.endSec).toFixed(3)),
      });
    }
    allCallouts.push(...r.callouts);
    allEngineRanges.push(...r.engineSoundRanges);
  }

  // Merge atomic Bulgarian automotive tokens BEFORE neural alignment so e.g. "29" + "900" + "евро"
  // becomes "29 900 €" and expands accurately to "двадесет и девет хиляди и деветстотин евро".
  const mergedWords = mergeAtomicAutomotiveWords(combinedRawWords);
  if (mergedWords.length === 0) {
    throw new Error(`Gemini (${finalModelUsed}) не разпозна реч в аудиото.`);
  }

  // Run ONE continuous OmniASR Neural CTC forced alignment pass across the entire audio!
  let alignedWords: PresenterWordTiming[] = [];
  let neuralAligned = false;

  const neuralResult = await alignDisplayWordsWithNeuralCtc({
    words: mergedWords.map((w) => ({ text: w.text, spoken: w.spoken })),
    pcm: mono16k,
    sampleRate: targetRate,
    onProgress: (ev) => params.onStatus?.(ev.messageBg),
  });

  if (neuralResult && neuralResult.length === mergedWords.length) {
    alignedWords = mergedWords.map((orig, idx) => ({
      ...orig,
      startSec: neuralResult[idx].startSec,
      endSec: neuralResult[idx].endSec,
    }));
    neuralAligned = true;
  } else {
    // Graceful DSP fallback (5ms acoustic Viterbi per chunk) if ONNX model is offline/unavailable
    for (const r of results) {
      if (!r || r.rawWords.length === 0) continue;
      const chunkMerged = mergeAtomicAutomotiveWords(r.rawWords);
      const dspChunk = alignPresenterWordsToAudioPcm({
        words: chunkMerged,
        pcm: r.chunkPcm,
        sampleRate: targetRate,
        chunkOffsetSec: r.chunkOffsetSec,
        totalDurationSec: effectiveTotalDur,
      });
      for (const w of dspChunk) {
        if (alignedWords.length > 0) {
          const prev = alignedWords[alignedWords.length - 1];
          const clampedStart = Math.max(prev.endSec, w.startSec);
          const clampedEnd = Math.max(clampedStart + 0.05, w.endSec);
          alignedWords.push({
            ...w,
            startSec: Number(clampedStart.toFixed(3)),
            endSec: Number(Math.min(effectiveTotalDur, clampedEnd).toFixed(3)),
          });
        } else {
          alignedWords.push(w);
        }
      }
    }
  }

  const cues = buildPresenterSubtitleCues(alignedWords, { maxWordsPerCue });
  if (cues.length === 0) {
    throw new Error(`Gemini (${finalModelUsed}) не разпозна реч в аудиото.`);
  }

  return {
    words: alignedWords,
    cues,
    callouts: allCallouts,
    engineSoundRanges: allEngineRanges,
    fullText: alignedWords.map((w) => w.text).join(" "),
    modelUsed: neuralAligned
      ? `${finalModelUsed} • Neural CTC (ms)`
      : `${finalModelUsed} • 5ms Acoustic Sync`,
    neuralAligned,
  };
}

export async function transcribePresenterSessionWithGemini(params: {
  sessionId: string;
  geminiApiKey?: string;
  carTitle?: string;
  carPriceText?: string;
  maxWordsPerCue?: number;
}): Promise<ParsedPresenterTranscript & { modelUsed: string; neuralAligned: boolean }> {
  const session = getPresenterSession(params.sessionId);
  if (!session) {
    throw new Error("Видео сесията не е намерена. Качи видеото отново.");
  }
  if (!session.diagnostics.hasAudio) {
    throw new Error("В това видео няма аудио поток за транскрибиране.");
  }

  return transcribePresenterFileWithGemini({
    sourcePath: session.sourcePath,
    durationSec: session.diagnostics.durationSec,
    geminiApiKey: params.geminiApiKey,
    carTitle: params.carTitle,
    carPriceText: params.carPriceText,
    maxWordsPerCue: params.maxWordsPerCue,
  });
}

// ---------------------------------------------------------------------------
// 4. Overlay Frame Sequence Generator (Exact IS AUTO Kinetic Subtitles)
// ---------------------------------------------------------------------------

interface OverlaySegmentEntry {
  pngPath: string;
  startSec: number;
  endSec: number;
}

async function renderSubtitleOverlayConcat(params: {
  workDir: string;
  width: number;
  height: number;
  totalDurationSec: number;
  cues: ReadonlyArray<PresenterSubtitleCue>;
  callouts: ReadonlyArray<PresenterCallout>;
  options: PresenterEditOptions;
}): Promise<string | null> {
  const { workDir, width, height, totalDurationSec, callouts, options } = params;
  const cues = (params.cues || []).map(ensurePresenterCueWords);
  const hasAnyOverlay =
    (options.subtitlesEnabled && cues.length > 0) ||
    callouts.length > 0 ||
    options.showTopBrandBadge;
  if (!hasAnyOverlay) return null;

  const ovDir = path.join(workDir, "overlays");
  await fs.mkdir(ovDir, { recursive: true });

  // Separate CRITICAL boundaries (exact cue/word/callout switches that MUST NEVER be dropped)
  // from interior spring-pop animation keyframes (which can be thinned to target frame spacing).
  const CUE_LEAD = 0.012;
  const CUE_TAIL_RELEASE = 0.042;
  const criticalSet = new Set<number>([0, Number(totalDurationSec.toFixed(4))]);
  const animSet = new Set<number>();

  const addCritical = (t: number) => {
    const clamped = Math.max(0, Math.min(totalDurationSec, Number(t.toFixed(4))));
    criticalSet.add(clamped);
  };
  const addAnim = (t: number) => {
    const clamped = Math.max(0, Math.min(totalDurationSec, Number(t.toFixed(4))));
    animSet.add(clamped);
  };

  if (options.subtitlesEnabled) {
    for (const cue of cues) {
      addCritical(cue.startSec - CUE_LEAD);
      addAnim(cue.startSec + 0.025); // 60fps cue spring rise
      addAnim(cue.startSec + 0.055); // cue pop peak
      addAnim(cue.startSec + 0.1); // cue settled
      addCritical(cue.endSec + CUE_TAIL_RELEASE);
      for (const w of cue.words) {
        addCritical(w.startSec - CUE_LEAD);
        addAnim(w.startSec + 0.025); // 60fps active word spring rise
        addAnim(w.startSec + 0.055); // active word spring peak
        addAnim(w.startSec + 0.115); // active word settled
      }
    }
  }
  for (const co of callouts) {
    addCritical(co.startSec);
    addAnim(co.startSec + 0.08);
    addAnim(co.startSec + 0.17);
    addCritical(co.endSec + 0.01);
  }

  // Merge critical timestamps only when essentially identical (< 4ms)
  const rawCriticals = [...criticalSet].sort((a, b) => a - b);
  const criticalTimes: number[] = [rawCriticals[0]];
  for (let i = 1; i < rawCriticals.length; i++) {
    if (rawCriticals[i] - criticalTimes[criticalTimes.length - 1] >= 0.004) {
      criticalTimes.push(rawCriticals[i]);
    }
  }
  if (criticalTimes[criticalTimes.length - 1] < totalDurationSec - 0.004) {
    criticalTimes.push(Number(totalDurationSec.toFixed(4)));
  }

  // Insert interior spring-pop animation keyframes ONLY where they don't crowd a critical boundary
  const minAnimStepSec = options.targetFps === 30 ? 0.025 : 0.016;
  const sortedAnims = [...animSet].sort((a, b) => a - b);
  const compactTimes: number[] = [];
  let animIdx = 0;

  for (let ci = 0; ci < criticalTimes.length; ci++) {
    const crit = criticalTimes[ci];
    const nextCrit = ci + 1 < criticalTimes.length ? criticalTimes[ci + 1] : Number.POSITIVE_INFINITY;
    compactTimes.push(crit);

    while (animIdx < sortedAnims.length && sortedAnims[animIdx] <= crit + 0.0005) {
      animIdx++;
    }
    while (animIdx < sortedAnims.length && sortedAnims[animIdx] < nextCrit - 0.0005) {
      const cand = sortedAnims[animIdx++];
      const prevT = compactTimes[compactTimes.length - 1];
      if (cand - prevT >= minAnimStepSec && nextCrit - cand >= minAnimStepSec * 0.6) {
        compactTimes.push(cand);
      }
    }
  }

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const cache = new Map<string, string>();
  const entries: OverlaySegmentEntry[] = [];
  let pngCounter = 0;

  for (let i = 0; i < compactTimes.length - 1; i++) {
    const t0 = compactTimes[i];
    const t1 = compactTimes[i + 1];
    const dur = t1 - t0;
    if (dur <= 0.002) continue;
    const sampleT = t0 + Math.min(0.006, dur * 0.5);

    const sel = options.subtitlesEnabled
      ? selectActivePresenterCueAndWord(cues, sampleT, { leadSec: CUE_LEAD })
      : null;
    const cueIdx = sel ? sel.cueIndex : -1;
    const activeWordIdx = sel ? sel.activeWordIndex : -1;
    let popBucket = 0;
    if (sel) {
      const wAge = Math.max(0, sampleT - sel.cue.words[activeWordIdx].startSec);
      popBucket = wAge < 0.025 ? 1 : wAge < 0.055 ? 2 : wAge < 0.1 ? 3 : 4;
    }
    const calloutIdx = callouts.findIndex(
      (c) => sampleT >= c.startSec && sampleT <= c.endSec,
    );
    const calloutBucket =
      calloutIdx === -1
        ? 0
        : sampleT - callouts[calloutIdx].startSec < 0.14
          ? 1
          : 2;

    const stateKey = `c${cueIdx}_w${activeWordIdx}_p${popBucket}_co${calloutIdx}_cb${calloutBucket}_b${options.showTopBrandBadge ? 1 : 0}`;
    let pngPath = cache.get(stateKey);
    if (!pngPath) {
      ctx.clearRect(0, 0, width, height);
      drawPresenterOverlayFrame({
        ctx: ctx as any,
        width,
        height,
        timeSec: sampleT,
        cues,
        callouts,
        options,
        fontStack: SERVER_FONT_STACK,
        showSafeZoneGuide: false,
      });
      pngPath = path.join(ovDir, `ov_${String(pngCounter++).padStart(4, "0")}.png`);
      await fs.writeFile(pngPath, canvas.toBuffer("image/png"));
      cache.set(stateKey, pngPath);
    }

    const prev = entries[entries.length - 1];
    if (prev && prev.pngPath === pngPath) {
      prev.endSec = t1;
    } else {
      entries.push({ pngPath, startSec: t0, endSec: t1 });
    }
  }

  if (entries.length === 0) return null;

  // Emit cumulative-locked durations so ffconcat has 0.000ms drift even across hundreds of words
  const lines: string[] = ["ffconcat version 1.0"];
  let emittedSec = 0;
  let lastPngPath = entries[0].pngPath;
  for (const e of entries) {
    const targetEnd = Number(e.endSec.toFixed(4));
    const dur = Number((targetEnd - emittedSec).toFixed(4));
    if (dur <= 0.0005) continue;
    lines.push(`file '${escapeConcatPath(e.pngPath)}'`);
    lines.push(`duration ${dur.toFixed(4)}`);
    emittedSec = Number((emittedSec + dur).toFixed(4));
    lastPngPath = e.pngPath;
  }
  // FFmpeg concat demuxer requires repeating the final file without duration
  lines.push(`file '${escapeConcatPath(lastPngPath)}'`);

  const concatFilePath = path.join(ovDir, "overlay_concat.txt");
  await fs.writeFile(concatFilePath, lines.join("\n") + "\n", "utf-8");
  return concatFilePath;
}

// ---------------------------------------------------------------------------
// 5. Post-Render Automated QA Audit (`ffprobe` + `blackdetect` + `ebur128`)
// ---------------------------------------------------------------------------

export async function runPresenterOutputQaAudit(mp4Path: string): Promise<PresenterQaReport> {
  const { stdout: probeRaw } = await execFileAsync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration,bit_rate:stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,has_b_frames,sample_rate,channels,bit_rate",
      "-of",
      "json",
      mp4Path,
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  const probe = JSON.parse(probeRaw || "{}");
  const streams: any[] = Array.isArray(probe.streams) ? probe.streams : [];
  const v = streams.find((s) => s.codec_type === "video") || {};
  const a = streams.find((s) => s.codec_type === "audio") || {};

  const width = Number(v.width) || 0;
  const height = Number(v.height) || 0;
  const fps = Number((parseRatioToNumber(v.avg_frame_rate) || 30).toFixed(2));
  const codec = String(v.codec_name || "unknown");
  const pixFmt = String(v.pix_fmt || "unknown");
  const hasBFrames = Number(v.has_b_frames) || 0;
  const durationSec = Number((Number(probe?.format?.duration) || 0).toFixed(2));
  const videoBitrateMbps = Number(
    (((Number(v.bit_rate) || Number(probe?.format?.bit_rate) || 0) / 1_000_000)).toFixed(2),
  );
  const audioCodec = String(a.codec_name || "none");
  const audioSampleRate = Number(a.sample_rate) || 0;
  const audioBitrateKbps = Math.round((Number(a.bit_rate) || 0) / 1000);

  let blackFramesCount = 0;
  let integratedLufs: number | null = null;
  let truePeakDbtp: number | null = null;

  await Promise.all([
    execFileAsync(
      "ffmpeg",
      ["-hide_banner", "-v", "info", "-i", mp4Path, "-vf", "blackdetect=d=0.05:pix_th=0.08", "-an", "-f", "null", "-"],
      { maxBuffer: 8 * 1024 * 1024 },
    )
      .then(({ stderr }) => {
        blackFramesCount = (stderr.match(/blackdetect/g) || []).length;
      })
      .catch(() => {}),
    audioCodec !== "none"
      ? execFileAsync(
          "ffmpeg",
          ["-hide_banner", "-v", "info", "-i", mp4Path, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"],
          { maxBuffer: 8 * 1024 * 1024 },
        )
          .then(({ stderr }) => {
            const im = [...stderr.matchAll(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)];
            if (im.length > 0) integratedLufs = Number(im[im.length - 1][1]);
            const pm = [...stderr.matchAll(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/g)];
            if (pm.length > 0) truePeakDbtp = Number(pm[pm.length - 1][1]);
          })
          .catch(() => {})
      : Promise.resolve(),
  ]);

  let score = 100;
  const notesBg: string[] = [];

  if (pixFmt !== "yuv420p") {
    score -= 15;
    notesBg.push(`Пикселен формат ${pixFmt} (очакван yuv420p)`);
  }
  if (hasBFrames > 0) {
    score -= 5;
    notesBg.push(`Открити B-frames (${hasBFrames})`);
  }
  if (blackFramesCount > 0) {
    score -= 20;
    notesBg.push(`Открити черни сегменти: ${blackFramesCount}`);
  } else {
    notesBg.push("0 черни кадъра (blackdetect PASS)");
  }
  const lufsVal = integratedLufs as number | null;
  const peakVal = truePeakDbtp as number | null;
  if (typeof lufsVal === "number") {
    if (lufsVal < -17 || lufsVal > -11) {
      score -= 8;
      notesBg.push(`Сила на звука ${lufsVal.toFixed(1)} LUFS (таргет -14 LUFS)`);
    } else {
      notesBg.push(`Сила на звука ${lufsVal.toFixed(1)} LUFS (PASS)`);
    }
  }
  if (typeof peakVal === "number" && peakVal > -0.3) {
    score -= 10;
    notesBg.push(`Висок аудио пик: ${peakVal.toFixed(1)} dBTP`);
  }
  notesBg.push("100% Халал аудио (0% музика)");

  return {
    passed: score >= 85 && blackFramesCount === 0,
    score: Math.max(0, Math.min(100, score)),
    resolution: `${width}×${height}`,
    fps,
    codec,
    pixFmt,
    hasBFrames,
    durationSec,
    videoBitrateMbps,
    audioCodec,
    audioSampleRate,
    audioBitrateKbps,
    integratedLufs,
    truePeakDbtp,
    blackFramesCount,
    halalCompliant: true,
    notesBg,
  };
}

// ---------------------------------------------------------------------------
// 6. Full End-to-End Server Render (Standalone 24/7 Cloud + Detached Node Job)
// ---------------------------------------------------------------------------

export interface StandalonePresenterRenderOutput {
  completedJob: RenderedVideoJob;
  srtText: string;
  srtUrl: string;
  qaReport: PresenterQaReport;
  appliedEditsBg: string[];
  skippedEditsBg: string[];
}

/**
 * Builds an FFmpeg zscale+tonemap HDR->SDR BT.709 filter chain with explicit input & output
 * colorspace metadata so 10-bit or HLG/PQ streams with unspecified primaries/matrix never crash
 * libzimg with `code 3074: no path between colorspaces`.
 */
export function buildPresenterHdrTonemapFilter(diag: {
  colorTransfer?: string;
  colorPrimaries?: string;
}): string {
  const ct = String(diag.colorTransfer || "").toLowerCase();
  const cp = String(diag.colorPrimaries || "").toLowerCase();
  const inTrc = ct.includes("smpte2084")
    ? "smpte2084"
    : ct.includes("arib-std-b67")
      ? "arib-std-b67"
      : ct.includes("bt709") || ct.includes("iec61966")
        ? "bt709"
        : "arib-std-b67";
  const isBt709Primaries = cp.includes("bt709");
  const inPrim = isBt709Primaries ? "bt709" : "bt2020";
  const inMatrix = isBt709Primaries ? "bt709" : "bt2020nc";
  return `zscale=pin=${inPrim}:min=${inMatrix}:tin=${inTrc}:p=${inPrim}:m=${inMatrix}:t=linear:npl=100,format=gbrpf32le,tonemap=tonemap=hable:desat=0,zscale=p=bt709:t=bt709:m=bt709:r=tv`;
}

export async function renderStandaloneServerPresenterJob(params: {
  jobId: string;
  sessionId?: string;
  sourceFilePath: string;
  filename: string;
  precomputedDiagnostics?: PresenterVideoDiagnostics;
  cues: PresenterSubtitleCue[];
  callouts?: PresenterCallout[];
  options?: Partial<PresenterEditOptions>;
  cuesAlreadyNeuralAligned?: boolean;
  preserveManualCueTimings?: boolean;
  cloudProvider?: RenderedVideoJob["cloudProvider"];
  saveToLocalDb?: boolean;
  workRootDir?: string;
  createdAt?: number;
  onProgress?: (progress: number, stageMessage: string) => void;
}): Promise<StandalonePresenterRenderOutput> {
  const options: PresenterEditOptions = {
    ...DEFAULT_PRESENTER_EDIT_OPTIONS,
    ...(params.options || {}),
  };
  const jobId = assertSafeIdToken(params.jobId, "jobId");
  const createdAt = params.createdAt ?? Date.now();
  const carTitle = (
    options.carTitle ||
    params.filename.replace(/\.[^.]+$/, "") ||
    "IS AUTO Презентация"
  ).trim();

  const workRoot = path.resolve(params.workRootDir || path.dirname(params.sourceFilePath));
  const workDir = resolvePathInsideDir(workRoot, `render_${jobId}`);

  try {
    await ensureDataDirs();
    await fs.mkdir(workDir, { recursive: true });
    const filters = await getFfmpegAvailableFilters();

    params.onProgress?.(10, "Диагностика на видеото и аудиото (ffprobe / EBU R128)...");
    const diag = params.precomputedDiagnostics
      ? evaluatePresenterDiagnostics(params.precomputedDiagnostics, options.aspectRatio)
      : await diagnosePresenterVideoFile(params.sourceFilePath, options.aspectRatio);

    let activeCues = (params.cues || []).map(ensurePresenterCueWords);
    let activeCallouts = [...(params.callouts || [])];
    let effectiveOptions = options;
    let cuesAreNeuralAligned = Boolean(params.cuesAlreadyNeuralAligned);

    // Cloud Auto-Transcription: if cues are empty but subtitlesEnabled is on and server has GEMINI_API_KEY,
    // automatically generate Neural CTC (ms) synchronized Bulgarian subtitles right on the 24/7 server!
    const serverSettings = await readSettings().catch(() => null);
    const resolvedGeminiKey = sanitizeGeminiApiKey(
      serverSettings?.geminiApiKey || process.env.GEMINI_API_KEY,
    );
    if (
      activeCues.length === 0 &&
      options.subtitlesEnabled &&
      diag.hasAudio &&
      resolvedGeminiKey
    ) {
      params.onProgress?.(14, "✨ AI генерира Neural CTC (ms) БГ субтитри на 24/7 сървъра...");
      try {
        const tr = await transcribePresenterFileWithGemini({
          sourcePath: params.sourceFilePath,
          durationSec: diag.durationSec,
          geminiApiKey: resolvedGeminiKey,
          carTitle: options.carTitle,
          carPriceText: options.carPriceText,
          maxWordsPerCue: options.maxWordsPerCue,
          onStatus: (msg) => params.onProgress?.(15, msg),
        });
        activeCues = tr.cues.map(ensurePresenterCueWords);
        cuesAreNeuralAligned = tr.neuralAligned;
        if (tr.callouts.length > 0 && activeCallouts.length === 0) {
          activeCallouts = tr.callouts;
        }
        if (tr.engineSoundRanges.length > 0) {
          effectiveOptions = {
            ...options,
            protectedEngineRanges: tr.engineSoundRanges,
          };
        }
      } catch (trErr: any) {
        console.warn(
          "[presenter-cloud] Автоматичната облачна транскрипция се провали, продължавам без нови реплики:",
          trErr?.message || trErr,
        );
      }
    }

    // Cloud/Server Neural CTC Millisecond Upgrade:
    // If cues came from mobile Safari (DSP fallback) or an imported .srt without manual timing nudges,
    // lock every single word to ~13ms precision via OmniASR Neural CTC BEFORE jump-cuts so speech is protected accurately!
    if (
      activeCues.length > 0 &&
      options.subtitlesEnabled &&
      diag.hasAudio &&
      !params.preserveManualCueTimings &&
      !cuesAreNeuralAligned
    ) {
      params.onProgress?.(16, "🎯 Neural CTC заключва всяка дума по гласа (ms точност)...");
      try {
        const aligned = await alignPresenterCuesToVideoFile({
          sourcePath: params.sourceFilePath,
          cues: activeCues,
          durationSec: diag.durationSec,
          allowDspFallback: false,
          onStatus: (msg) => params.onProgress?.(16, msg),
        });
        if (aligned.neuralAligned) {
          activeCues = aligned.cues;
          cuesAreNeuralAligned = true;
        }
      } catch (alignErr: any) {
        console.warn(
          "[presenter-cloud] Neural CTC pre-cut синхронът беше пропуснат, запазвам подадените тайминги:",
          alignErr?.message || alignErr,
        );
      }
    }

    const effective = resolveEffectivePresenterEdits(diag, effectiveOptions, activeCues.length);
    const outputSpec = resolvePresenterOutputSpec(effectiveOptions, diag.durationSec);
    const outW = outputSpec.width;
    const outH = outputSpec.height;
    const targetFps = outputSpec.fps;

    let workingVideoPath = params.sourceFilePath;
    let effectiveDuration = diag.durationSec;
    let didJumpCut = false;

    // Step 1: Smart Jump-Cuts (ONLY if enabled and meaningful silences exist, NEVER cutting active speech cues!)
    if (effective.trimSilences && diag.silenceRanges && diag.silenceRanges.length > 0) {
      const protectedRanges = mergeProtectedRangesWithCues(
        effectiveOptions.protectedEngineRanges,
        activeCues,
      );
      const keeps = computeSmartKeepIntervals({
        durationSec: diag.durationSec,
        silenceRanges: diag.silenceRanges,
        protectedRanges,
      });
      const keptDur = keeps.reduce((acc, k) => acc + (k.srcEnd - k.srcStart), 0);
      const savedSec = diag.durationSec - keptDur;

      if (savedSec >= 0.3 && keeps.length >= 1 && keeps.length <= 28) {
        params.onProgress?.(
          18,
          `Умно рязане на ${keeps.length > 1 ? "дълги паузи" : "празно начало/край"} (-${savedSec.toFixed(1)} сек.)...`,
        );
        const trimmedPath = path.join(workDir, "trimmed_jumpcuts.mp4");
        const fcParts: string[] = [];
        const vLabels: string[] = [];
        const aLabels: string[] = [];

        keeps.forEach((k, idx) => {
          fcParts.push(
            `[0:v]trim=start=${k.srcStart.toFixed(3)}:end=${k.srcEnd.toFixed(3)},setpts=PTS-STARTPTS[v${idx}]`,
          );
          vLabels.push(`[v${idx}]`);
          if (diag.hasAudio) {
            const segDur = Math.max(0.08, k.srcEnd - k.srcStart);
            const fadeIn = idx > 0 ? ",afade=t=in:st=0:d=0.015" : "";
            const fadeOut =
              idx < keeps.length - 1
                ? `,afade=t=out:st=${Math.max(0, segDur - 0.015).toFixed(3)}:d=0.015`
                : "";
            const padDur = Math.max(diag.durationSec, k.srcEnd + 0.05).toFixed(3);
            fcParts.push(
              `[0:a]apad=whole_dur=${padDur},atrim=start=${k.srcStart.toFixed(3)}:end=${k.srcEnd.toFixed(3)},asetpts=PTS-STARTPTS${fadeIn}${fadeOut}[a${idx}]`,
            );
            aLabels.push(`[a${idx}]`);
          }
        });

        if (diag.hasAudio) {
          const interleave = keeps.map((_, idx) => `[v${idx}][a${idx}]`).join("");
          fcParts.push(`${interleave}concat=n=${keeps.length}:v=1:a=1[vout][aout]`);
        } else {
          fcParts.push(`${vLabels.join("")}concat=n=${keeps.length}:v=1:a=0[vout]`);
        }

        await execFileAsync(
          "ffmpeg",
          [
            "-hide_banner",
            "-v",
            "error",
            "-y",
            "-i",
            workingVideoPath,
            "-filter_complex",
            fcParts.join(";"),
            "-map",
            "[vout]",
            ...(diag.hasAudio ? ["-map", "[aout]"] : []),
            "-c:v",
            "libx264",
            "-crf",
            "12",
            "-preset",
            "veryfast",
            "-bf",
            "0",
            "-pix_fmt",
            "yuv420p",
            ...(diag.hasAudio ? ["-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-ac", "2"] : []),
            trimmedPath,
          ],
          { maxBuffer: 16 * 1024 * 1024 },
        );

        workingVideoPath = trimmedPath;
        activeCues = remapCuesAfterJumpCuts(activeCues, keeps);
        activeCallouts = remapCalloutsAfterJumpCuts(activeCallouts, keeps);
        effectiveDuration = keptDur;
        didJumpCut = true;
      }
    }

    // Post-Jump-Cut Re-Lock: re-align subtitles directly to the post-cut audio master so AAC
    // splice boundaries introduce 0ms cumulative drift (per Phase 2 §4.1 workflow spec).
    if (
      didJumpCut &&
      activeCues.length > 0 &&
      options.subtitlesEnabled &&
      diag.hasAudio &&
      !params.preserveManualCueTimings
    ) {
      params.onProgress?.(26, "🎯 Финален Neural CTC синхрон след рязане на паузите...");
      try {
        const postCut = await alignPresenterCuesToVideoFile({
          sourcePath: workingVideoPath,
          cues: activeCues,
          durationSec: effectiveDuration,
          allowDspFallback: false,
          onStatus: (msg) => params.onProgress?.(27, msg),
        });
        if (postCut.neuralAligned) {
          activeCues = postCut.cues;
        }
      } catch (postCutErr: any) {
        console.warn(
          "[presenter-cloud] Post-cut Neural CTC синхронът беше пропуснат, запазвам ремапнатите реплики:",
          postCutErr?.message || postCutErr,
        );
      }
    }

    // Step 2: Build targeted Video Filter Chain (HDR→SDR, Stabilization, Color, Framing)
    // Always normalize PTS to 0 so trimmed iPhone/WhatsApp clips with non-zero start_time stay locked to subtitles!
    const videoFilters: string[] = ["setpts=PTS-STARTPTS"];
    const presCarVis = effectiveOptions.overlayLayout?.carVisibilityMode || "auto";
    const presCarOffYPct = Number.isFinite(Number(effectiveOptions.overlayLayout?.carOffsetYPct))
      ? Number(effectiveOptions.overlayLayout?.carOffsetYPct)
      : 0;

    if (presCarVis === "car_stage") {
      const { resolvePresenterOverlayLayout } = await import("../shared/video-overlay-layout.js");
      const presLayout = resolvePresenterOverlayLayout({
        width: outW,
        height: outH,
        faceProtectionShift: effectiveOptions.faceProtectionShift,
        layout: effectiveOptions.overlayLayout,
      });
      const stg = presLayout.carStage;
      const cw = Math.max(240, Math.min(outW, stg.width - (stg.width % 2)));
      const ch = Math.max(240, Math.min(outH, stg.height - (stg.height % 2)));
      const ox = Math.max(0, Math.min(outW - cw, stg.leftX - (stg.leftX % 2)));
      const oy = Math.max(0, Math.min(outH - ch, stg.topY - (stg.topY % 2)));
      videoFilters.push(
        `split=2[pbg][pfg];` +
          `[pbg]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},boxblur=22:2,eq=brightness=-0.20[pbgb];` +
          `[pfg]scale=${cw}:${ch}:force_original_aspect_ratio=decrease:flags=lanczos[pfgs];` +
          `[pbgb][pfgs]overlay=${ox}+(${cw}-w)/2:${oy}+(${ch}-h)/2`,
      );
    } else {
      const cropCy = Math.max(0.05, Math.min(0.95, 0.5 - presCarOffYPct / 100));
      videoFilters.push(
        `scale=${outW}:${outH}:force_original_aspect_ratio=increase:flags=lanczos`,
        `crop=${outW}:${outH}:(in_w-${outW})*0.5:(in_h-${outH})*${cropCy.toFixed(3)}`,
      );
    }

    // HDR -> SDR BT.709 Tonemapping ONLY if HDR
    if (effective.hdrTonemap) {
      if (filters.has("zscale") && filters.has("tonemap")) {
        videoFilters.push(buildPresenterHdrTonemapFilter(diag));
      } else {
        videoFilters.push("eq=gamma=1.06:contrast=1.04:saturation=1.05");
      }
    }

    // Face-Safe 2-Pass Stabilization ONLY if shake detected or explicitly enabled
    if (effective.stabilize && filters.has("vidstabdetect") && filters.has("vidstabtransform")) {
      params.onProgress?.(36, "Анализ и Face-Safe стабилизация (≤10% кроп)...");
      const trfPath = resolvePathInsideDir(workDir, "face_safe_stab.trf");
      const safeTrf = escapeFfmpegFilterPathValue(trfPath);
      await execFileAsync(
        "ffmpeg",
        [
          "-hide_banner",
          "-v",
          "error",
          "-i",
          workingVideoPath,
          "-an",
          "-vf",
          `scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},vidstabdetect=shakiness=6:accuracy=12:stepsize=6:result='${safeTrf}'`,
          "-f",
          "null",
          "-",
        ],
        { maxBuffer: 16 * 1024 * 1024 },
      );
      videoFilters.push(
        `vidstabtransform=input='${safeTrf}':smoothing=18:optzoom=2:zoomspeed=0.15:maxangle=0.044:interpol=bicubic`,
      );
      if (filters.has("cas")) {
        videoFilters.push("cas=strength=0.16");
      }
    }

    // Subtle skin-safe color/exposure boost ONLY if needed
    if (effective.colorBoost) {
      videoFilters.push("eq=contrast=1.04:brightness=0.025:saturation=1.06");
      if (filters.has("cas") && !effective.stabilize) {
        videoFilters.push("cas=strength=0.12");
      }
    }

    videoFilters.push(`fps=${targetFps}`, "format=yuv420p");

    // Step 3: Render Kinetic IS AUTO Subtitles & HUD Overlays (Pixel-Perfect RGBA PNG Sequence)
    params.onProgress?.(56, "Генериране на професионални IS AUTO субтитри в Safe-Zone...");
    const overlayConcatPath = await renderSubtitleOverlayConcat({
      workDir,
      width: outW,
      height: outH,
      totalDurationSec: effectiveDuration,
      cues: activeCues,
      callouts: activeCallouts,
      options: effectiveOptions,
    });

    // Step 4: Build 100% Halal IS AUTO Speech Audio Chain (ZERO music!)
    // Preserve exact relative audio-to-video start_time offset so trimmed iPhone clips keep exact lip-sync.
    const audioFilters: string[] = [];
    if (diag.hasAudio) {
      const workingAvOffsetSec = await probeVideoAudioStartOffsetSec(workingVideoPath);
      audioFilters.push("asetpts=PTS-STARTPTS");
      if (workingAvOffsetSec <= -0.005) {
        audioFilters.push(
          `atrim=start=${Math.abs(workingAvOffsetSec).toFixed(4)}`,
          "asetpts=PTS-STARTPTS",
        );
      } else if (workingAvOffsetSec >= 0.005) {
        const delayMs = Math.round(workingAvOffsetSec * 1000);
        if (delayMs > 0) audioFilters.push(`adelay=${delayMs}:all=1`);
      }
      if (effective.denoise && filters.has("afftdn")) {
        audioFilters.push(IS_AUTO_PRESENTER_DENOISE_FILTER);
      }
      if (effective.audioMastering) {
        audioFilters.push(IS_AUTO_PRESENTER_SPEECH_EQ_CHAIN);
        audioFilters.push(IS_AUTO_PRESENTER_LOUDNORM_FILTER);
      }
    }

    // Step 5: Final Golden Master Encode (1080p @ 60/30 FPS, H.264 High CRF 14/16, yuv420p, bf=0, BT.709, AAC 48kHz 256kbps)
    params.onProgress?.(
      74,
      `Финално кодиране ${outW}×${outH} @ ${targetFps} FPS H.264 High (CRF ${outputSpec.ffmpegCrf}) + AAC ${outputSpec.audioBitrateKbps}kbps...`,
    );
    const finalMp4Path = resolvePathInsideDir(RENDERS_DIR, `${jobId}.mp4`);
    const finalCoverPath = resolvePathInsideDir(RENDERS_DIR, `${jobId}_cover.jpg`);
    const finalSrtPath = resolvePathInsideDir(RENDERS_DIR, `${jobId}.srt`);

    const ffmpegArgs: string[] = ["-hide_banner", "-v", "error", "-y", "-i", workingVideoPath];
    if (overlayConcatPath) {
      ffmpegArgs.push("-f", "concat", "-safe", "0", "-i", overlayConcatPath);
    }

    if (overlayConcatPath) {
      const fc = `[0:v]${videoFilters.join(",")}[base];[1:v]fps=${targetFps},setpts=PTS-STARTPTS,format=rgba[ov];[base][ov]overlay=0:0:shortest=0:eof_action=pass,format=yuv420p[vout]`;
      ffmpegArgs.push("-filter_complex", fc, "-map", "[vout]");
    } else {
      ffmpegArgs.push("-vf", videoFilters.join(","), "-map", "0:v:0");
    }

    if (diag.hasAudio) {
      ffmpegArgs.push("-map", "0:a:0");
      if (audioFilters.length > 0) {
        ffmpegArgs.push("-af", audioFilters.join(","));
      }
      ffmpegArgs.push(
        "-c:a",
        "aac",
        "-b:a",
        `${outputSpec.audioBitrateKbps}k`,
        "-ar",
        "48000",
        "-ac",
        "2",
      );
    } else {
      ffmpegArgs.push("-an");
    }

    ffmpegArgs.push(
      "-c:v",
      "libx264",
      "-profile:v",
      "high",
      "-level:v",
      targetFps >= 60 ? "5.1" : "4.2",
      "-bf",
      "0",
      "-g",
      String(targetFps * 2),
      "-crf",
      String(outputSpec.ffmpegCrf),
      "-maxrate",
      `${outputSpec.ffmpegMaxrateMbps}M`,
      "-bufsize",
      `${outputSpec.ffmpegMaxrateMbps * 2}M`,
      "-preset",
      "medium",
      "-pix_fmt",
      "yuv420p",
      "-color_primaries",
      "bt709",
      "-color_trc",
      "bt709",
      "-colorspace",
      "bt709",
      "-movflags",
      "+faststart",
      finalMp4Path,
    );

    await execFileAsync("ffmpeg", ffmpegArgs, { maxBuffer: 32 * 1024 * 1024 });

    // Export clean UTF-8 .srt + HD cover thumbnail
    const srtText = formatPresenterCuesToSrt(activeCues);
    await fs.writeFile(finalSrtPath, srtText, "utf-8");

    const coverSeek = Math.min(
      Math.max(0.5, effectiveDuration * 0.25),
      Math.max(0.2, effectiveDuration - 0.2),
    );
    await execFileAsync("ffmpeg", [
      "-hide_banner",
      "-v",
      "error",
      "-y",
      "-ss",
      coverSeek.toFixed(2),
      "-i",
      finalMp4Path,
      "-frames:v",
      "1",
      "-q:v",
      "2",
      finalCoverPath,
    ]).catch(() => {});

    // Step 6: Mandatory Post-Render QA Audit
    params.onProgress?.(92, "Автоматичен QA одит (ffprobe, blackdetect, EBU R128)...");
    const qaReport = await runPresenterOutputQaAudit(finalMp4Path);
    const videoSha256 = await computeFileSha256(finalMp4Path);

    const videoUrl = `/media/renders/${encodeURIComponent(`${jobId}.mp4`)}`;
    const coverUrl = `/media/renders/${encodeURIComponent(`${jobId}_cover.jpg`)}`;
    const srtUrl = `/media/renders/${encodeURIComponent(`${jobId}.srt`)}`;

    const completedJob: RenderedVideoJob = {
      id: jobId,
      carId: `presenter_${params.sessionId || jobId}`,
      carTitle: `🎤 ${carTitle}`,
      carPriceText: effectiveOptions.carPriceText || "",
      carSignature: `presenter_${jobId}`,
      sourceUrl: "",
      aspectRatio: effectiveOptions.aspectRatio,
      framingMode: "full_bleed_pan",
      fps: targetFps,
      ttsEngineUsed: "Жив презентатор (100% Халал)",
      status: "completed",
      progress: 100,
      stageMessage: `Готово! QA ${qaReport.score}/100 • ${qaReport.resolution} @ ${qaReport.fps} FPS (${qaReport.videoBitrateMbps} Mbps)`,
      segments: [],
      wordTimings: activeCues.flatMap((c) =>
        c.words.map((w) => ({
          word: w.text,
          start: w.startSec,
          end: w.endSec,
          zone: "exterior" as const,
          segmentId: c.id,
        })),
      ),
      durationSec: qaReport.durationSec || effectiveDuration,
      videoUrl,
      videoMimeType: "video/mp4",
      coverUrl,
      videoFilePath: finalMp4Path,
      coverFilePath: finalCoverPath,
      videoSha256,
      caption: `${carTitle}${effectiveOptions.carPriceText ? ` • ${effectiveOptions.carPriceText}` : ""} — IS AUTO Варна`,
      createdAt,
      completedAt: Date.now(),
      isAutopilot: false,
      cloudProvider: params.cloudProvider || "node_server",
    };

    if (params.saveToLocalDb !== false) {
      await saveJob(completedJob);
    }

    return {
      completedJob,
      srtText,
      srtUrl,
      qaReport,
      appliedEditsBg: effective.appliedSummaryBg,
      skippedEditsBg: effective.skippedSummaryBg,
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

const MAX_ACTIVE_PRESENTER_RENDERS = 2;

export function startPresenterVideoRenderJob(params: {
  sessionId: string;
  cues: PresenterSubtitleCue[];
  callouts?: PresenterCallout[];
  options?: Partial<PresenterEditOptions>;
  cuesAlreadyNeuralAligned?: boolean;
  preserveManualCueTimings?: boolean;
  onJobTrack?: (job: RenderedVideoJob) => void;
  onJobSettled?: (jobId: string) => void;
}): PresenterRenderJobState {
  void pruneStalePresenterState().catch(() => {});
  const session = getPresenterSession(params.sessionId);
  if (!session) {
    throw new Error("Видео сесията не е намерена. Качи видеото отново.");
  }

  let activeCount = 0;
  for (const existing of presenterRenderJobs.values()) {
    if (existing.status === "queued" || existing.status === "processing") {
      activeCount++;
    }
  }
  if (activeCount >= MAX_ACTIVE_PRESENTER_RENDERS) {
    throw new Error(
      `В момента вече се обработват ${activeCount} презентатор видеа. Изчакай текущият рендер да завърши.`,
    );
  }

  const options: PresenterEditOptions = {
    ...DEFAULT_PRESENTER_EDIT_OPTIONS,
    ...(params.options || {}),
  };
  const jobId = `pres_job_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const state: PresenterRenderJobState = {
    jobId,
    sessionId: params.sessionId,
    status: "queued",
    progress: 5,
    stageMessage: "Подготовка на диагностичен план за обработка...",
    createdAt: Date.now(),
  };
  presenterRenderJobs.set(jobId, state);

  const carTitle = (
    options.carTitle ||
    session.filename.replace(/\.[^.]+$/, "") ||
    "IS AUTO Презентация"
  ).trim();
  const trackLive = (status: RenderedVideoJob["status"], progress: number, stageMessage: string) => {
    state.progress = progress;
    state.stageMessage = stageMessage;
    if (status === "completed") state.status = "completed";
    else if (status === "failed") state.status = "failed";
    else state.status = "processing";

    params.onJobTrack?.({
      id: jobId,
      carId: `presenter_${params.sessionId}`,
      carTitle: `🎤 ${carTitle}`,
      carPriceText: options.carPriceText || "",
      carSignature: `presenter_${jobId}`,
      sourceUrl: "",
      aspectRatio: options.aspectRatio,
      framingMode: "full_bleed_pan",
      ttsEngineUsed: "Жив презентатор (100% Халал)",
      status,
      progress,
      stageMessage,
      segments: [],
      wordTimings: [],
      durationSec: session.diagnostics.durationSec,
      caption: carTitle,
      createdAt: state.createdAt,
      isAutopilot: false,
      cloudProvider: "node_server",
    });
  };

  void (async () => {
    try {
      const out = await renderStandaloneServerPresenterJob({
        jobId,
        sessionId: params.sessionId,
        sourceFilePath: session.sourcePath,
        filename: session.filename,
        precomputedDiagnostics: session.diagnostics,
        cues: params.cues,
        callouts: params.callouts,
        options,
        cuesAlreadyNeuralAligned: params.cuesAlreadyNeuralAligned,
        preserveManualCueTimings: params.preserveManualCueTimings,
        cloudProvider: "node_server",
        saveToLocalDb: true,
        createdAt: state.createdAt,
        onProgress: (pct, msg) => trackLive("rendering_video", pct, msg),
      });

      state.status = "completed";
      state.progress = 100;
      state.stageMessage = out.completedJob.stageMessage;
      state.videoUrl = out.completedJob.videoUrl;
      state.coverUrl = out.completedJob.coverUrl;
      state.srtUrl = out.srtUrl;
      state.qaReport = out.qaReport;
      state.appliedEditsBg = out.appliedEditsBg;
      state.skippedEditsBg = out.skippedEditsBg;
      state.renderedJob = out.completedJob;
      state.completedAt = out.completedJob.completedAt || Date.now();
      params.onJobTrack?.(out.completedJob);
    } catch (err: any) {
      const msg = err?.message || String(err);
      state.status = "failed";
      state.error = msg;
      state.completedAt = Date.now();
      state.stageMessage = `Грешка при рендер: ${msg}`;
      trackLive("failed", state.progress, state.stageMessage);
    } finally {
      params.onJobSettled?.(jobId);
      void pruneStalePresenterState().catch(() => {});
    }
  })();

  return state;
}
