import { execFile } from "child_process";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { promisify } from "util";
import type { PhotoZone, ScriptSegment, TtsEngineType, WordTiming } from "../shared/types.js";
import {
  normalizeBulgarianCarTextForTts,
  splitBulgarianTextForGoogleFreeTts,
} from "./bulgarian-numbers.js";

const execFileAsync = promisify(execFile);

export async function probeAudioDurationSec(filePath: string): Promise<number> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    filePath,
  ]);
  const parsed = parseFloat(stdout.trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1.0;
}

/**
 * Estimates rhythmic word-level subtitle timings strictly bounded inside `[segStart, segEnd]`
 * using Bulgarian syllable/character length + punctuation pause weights.
 */
function buildSegmentWordTimings(
  displayText: string,
  segStart: number,
  segDuration: number,
  zone: PhotoZone,
  segmentId: string,
): WordTiming[] {
  const words = displayText.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  const weightOf = (w: string) => {
    const letters = w.replace(/[^\p{L}\p{N}]/gu, "").length;
    let cost = 1.0 + letters * 0.52;
    if (/[.!?…]$/.test(w)) cost += 2.8;
    else if (/[,;:—–]$/.test(w)) cost += 1.5;
    return cost;
  };

  const weights = words.map(weightOf);
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  const activeDur = Math.max(0.3, segDuration - 0.06);

  const timings: WordTiming[] = [];
  let acc = 0;
  for (let i = 0; i < words.length; i++) {
    const wStart = segStart + 0.02 + (acc / totalWeight) * activeDur;
    acc += weights[i];
    const wEnd = segStart + 0.02 + (acc / totalWeight) * activeDur;
    timings.push({
      word: words[i],
      start: Number(wStart.toFixed(3)),
      end: Number(wEnd.toFixed(3)),
      zone,
      segmentId,
    });
  }
  return timings;
}

/**
 * 1. Built-in Free Keyless Bulgarian Google TTS (`translate.googleapis.com/translate_tts`)
 */
async function synthesizeWithGoogleFreeTts(spokenText: string, outMp3Path: string): Promise<void> {
  const chunks = splitBulgarianTextForGoogleFreeTts(spokenText, 175);
  if (chunks.length === 0) {
    throw new Error("Празен текст за озвучаване.");
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_gtts_"));
  try {
    const chunkFiles: string[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const q = encodeURIComponent(chunks[i]);
      const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=bg&client=tw-ob&q=${q}`;
      const res = await fetch(url, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Referer: "https://translate.google.com/",
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        throw new Error(`Google Free TTS върна HTTP ${res.status}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 400) {
        throw new Error("Google Free TTS върна празен аудио буфер.");
      }
      const cf = path.join(tmpDir, `chunk_${i}.mp3`);
      await fs.writeFile(cf, buf);
      chunkFiles.push(cf);
    }

    const afChain =
      "silenceremove=start_periods=1:start_silence=0.04:start_threshold=-44dB," +
      "areverse,silenceremove=start_periods=1:start_silence=0.05:start_threshold=-44dB,areverse," +
      "atempo=1.06,highpass=f=70,equalizer=f=135:t=q:w=1.0:g=2.1,equalizer=f=3300:t=q:w=1.2:g=1.4";

    if (chunkFiles.length === 1) {
      await execFileAsync("ffmpeg", [
        "-y",
        "-i",
        chunkFiles[0],
        "-af",
        afChain,
        "-ar",
        "44100",
        "-ac",
        "1",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "192k",
        outMp3Path,
      ]);
    } else {
      const cleanedFiles: string[] = [];
      for (let i = 0; i < chunkFiles.length; i++) {
        const cleanPath = path.join(tmpDir, `clean_${i}.mp3`);
        await execFileAsync("ffmpeg", [
          "-y",
          "-i",
          chunkFiles[i],
          "-af",
          afChain,
          "-ar",
          "44100",
          "-ac",
          "1",
          "-c:a",
          "libmp3lame",
          "-b:a",
          "192k",
          cleanPath,
        ]);
        cleanedFiles.push(cleanPath);
      }
      const listFile = path.join(tmpDir, "list.txt");
      await fs.writeFile(
        listFile,
        cleanedFiles.map((f) => `file '${f.replace(/\\/g, "/")}'`).join("\n"),
        "utf-8",
      );
      await execFileAsync("ffmpeg", [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listFile,
        "-ar",
        "44100",
        "-ac",
        "1",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "192k",
        outMp3Path,
      ]);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 2. Google Cloud Text-to-Speech API (`texttospeech.googleapis.com/v1/text:synthesize`)
 */
async function synthesizeWithGoogleCloudTts(
  spokenText: string,
  apiKey: string,
  voiceName: string,
  outMp3Path: string,
): Promise<void> {
  const res = await fetch(
    `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: { text: spokenText },
        voice: {
          languageCode: "bg-BG",
          name: voiceName || "bg-BG-Standard-A",
        },
        audioConfig: {
          audioEncoding: "MP3",
          speakingRate: 1.04,
          sampleRateHertz: 44100,
        },
      }),
      signal: AbortSignal.timeout(20_000),
    },
  );

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Google Cloud TTS HTTP ${res.status}: ${txt.slice(0, 140)}`);
  }

  const json: any = await res.json();
  if (!json?.audioContent) {
    throw new Error("Google Cloud TTS не върна audioContent.");
  }

  const tmpRaw = `${outMp3Path}.raw.mp3`;
  await fs.writeFile(tmpRaw, Buffer.from(json.audioContent, "base64"));
  try {
    await execFileAsync("ffmpeg", [
      "-y",
      "-i",
      tmpRaw,
      "-af",
      "silenceremove=start_periods=1:start_silence=0.04:start_threshold=-45dB,highpass=f=65",
      "-ar",
      "44100",
      "-ac",
      "1",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "192k",
      outMp3Path,
    ]);
  } finally {
    await fs.unlink(tmpRaw).catch(() => {});
  }
}

/**
 * 3. Google Gemini Studio TTS API (`gemini-2.5-flash-preview-tts` / `gemini-2.5-pro-preview-tts`)
 */
async function synthesizeWithGeminiStudioTts(
  spokenText: string,
  apiKey: string,
  voiceName: string,
  outMp3Path: string,
): Promise<string> {
  const models = ["gemini-2.5-flash-preview-tts", "gemini-2.5-pro-preview-tts"];
  let lastErr = "Gemini TTS недостъпен";

  for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: spokenText }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: voiceName || "Charon" },
                },
              },
            },
          }),
          signal: AbortSignal.timeout(40_000),
        },
      );

      if (!res.ok) {
        const errTxt = await res.text().catch(() => "");
        lastErr = `${model} HTTP ${res.status}: ${errTxt.slice(0, 120)}`;
        continue;
      }

      const json: any = await res.json();
      const inlineData = json?.candidates?.[0]?.content?.parts?.find(
        (p: any) => p?.inlineData?.data,
      )?.inlineData;
      if (!inlineData?.data) {
        lastErr = `${model} не върна аудио данни`;
        continue;
      }

      const rawBuf = Buffer.from(inlineData.data, "base64");
      const mime = String(inlineData.mimeType || "").toLowerCase();
      const rateMatch = mime.match(/rate=(\d+)/);
      const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
      const isRawPcm = mime.includes("l16") || mime.includes("pcm");

      const tmpIn = `${outMp3Path}.${isRawPcm ? "pcm" : "wav"}`;
      await fs.writeFile(tmpIn, rawBuf);
      try {
        const inputArgs = isRawPcm
          ? ["-f", "s16le", "-ar", String(sampleRate), "-ac", "1", "-i", tmpIn]
          : ["-i", tmpIn];
        await execFileAsync("ffmpeg", [
          "-y",
          ...inputArgs,
          "-af",
          "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.0,equalizer=f=3200:t=q:w=1.2:g=1.3",
          "-ar",
          "44100",
          "-ac",
          "1",
          "-c:a",
          "libmp3lame",
          "-b:a",
          "192k",
          outMp3Path,
        ]);
        return `Gemini Studio TTS (${model} / ${voiceName || "Charon"})`;
      } finally {
        await fs.unlink(tmpIn).catch(() => {});
      }
    } catch (err: any) {
      lastErr = err?.message || String(err);
    }
  }

  throw new Error(lastErr);
}

export async function synthesizeSingleBulgarianClip(params: {
  text: string;
  engine: TtsEngineType;
  googleCloudApiKey?: string;
  googleCloudVoiceName?: string;
  geminiApiKey?: string;
  geminiVoiceName?: string;
  outMp3Path: string;
  allowFallbackToFree?: boolean;
}): Promise<{ engineLabel: string; durationSec: number }> {
  const spoken = normalizeBulgarianCarTextForTts(params.text);
  if (!spoken) throw new Error("Празен текст за TTS синтез.");

  const allowFallback = params.allowFallbackToFree !== false;
  let engineLabel = "Google TTS Български (Вграден безплатен)";

  if (params.engine === "gemini_studio" && params.geminiApiKey?.trim()) {
    try {
      engineLabel = await synthesizeWithGeminiStudioTts(
        spoken,
        params.geminiApiKey.trim(),
        params.geminiVoiceName || "Charon",
        params.outMp3Path,
      );
    } catch (err) {
      if (!allowFallback) throw err;
      console.warn("[tts] Gemini Studio TTS failed, falling back to built-in Google BG TTS:", err);
      await synthesizeWithGoogleFreeTts(spoken, params.outMp3Path);
      engineLabel = "Google TTS Български (Автоматичен резервен режим)";
    }
  } else if (params.engine === "google_cloud" && params.googleCloudApiKey?.trim()) {
    try {
      await synthesizeWithGoogleCloudTts(
        spoken,
        params.googleCloudApiKey.trim(),
        params.googleCloudVoiceName || "bg-BG-Standard-A",
        params.outMp3Path,
      );
      engineLabel = `Google Cloud TTS (${params.googleCloudVoiceName || "bg-BG-Standard-A"})`;
    } catch (err) {
      if (!allowFallback) throw err;
      console.warn("[tts] Google Cloud TTS failed, falling back to built-in Google BG TTS:", err);
      await synthesizeWithGoogleFreeTts(spoken, params.outMp3Path);
      engineLabel = "Google TTS Български (Автоматичен резервен режим)";
    }
  } else {
    await synthesizeWithGoogleFreeTts(spoken, params.outMp3Path);
  }

  const durationSec = await probeAudioDurationSec(params.outMp3Path);
  return { engineLabel, durationSec };
}

/**
 * Synthesizes each ScriptSegment (`exterior` / `interior`) individually and concatenates them
 * with exact sample-measured timestamps (`startSec` -> `endSec`) so Exterior <-> Interior photo
 * switches happen at the EXACT millisecond the narrator begins each chapter!
 */
export async function synthesizeSegmentedNarration(params: {
  segments: ScriptSegment[];
  engine: TtsEngineType;
  googleCloudApiKey?: string;
  googleCloudVoiceName?: string;
  geminiApiKey?: string;
  geminiVoiceName?: string;
  outputMasterMp3Path: string;
}): Promise<{
  timedSegments: ScriptSegment[];
  wordTimings: WordTiming[];
  totalDurationSec: number;
  engineUsedLabel: string;
}> {
  const validSegments = params.segments.filter((s) => s.text && s.text.trim().length > 0);
  if (validSegments.length === 0) {
    throw new Error("Сценарият не съдържа текст за озвучаване.");
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_narration_"));
  try {
    const breathSec = 0.16;
    const tailPadSec = 0.34;
    const breathMp3 = path.join(tmpDir, "breath.mp3");
    const tailMp3 = path.join(tmpDir, "tail.mp3");

    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=44100:cl=mono",
      "-t",
      String(breathSec),
      "-c:a",
      "libmp3lame",
      "-b:a",
      "192k",
      breathMp3,
    ]);
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=44100:cl=mono",
      "-t",
      String(tailPadSec),
      "-c:a",
      "libmp3lame",
      "-b:a",
      "192k",
      tailMp3,
    ]);

    const concatFiles: string[] = [];
    const timedSegments: ScriptSegment[] = [];
    const wordTimings: WordTiming[] = [];
    let cursorSec = 0;
    let engineUsedLabel = "Google TTS Български (Вграден)";

    for (let i = 0; i < validSegments.length; i++) {
      const seg = validSegments[i];
      const segMp3 = path.join(tmpDir, `seg_${i}.mp3`);
      const res = await synthesizeSingleBulgarianClip({
        text: seg.text,
        engine: params.engine,
        googleCloudApiKey: params.googleCloudApiKey,
        googleCloudVoiceName: params.googleCloudVoiceName,
        geminiApiKey: params.geminiApiKey,
        geminiVoiceName: params.geminiVoiceName,
        outMp3Path: segMp3,
      });
      engineUsedLabel = res.engineLabel;

      const isLast = i === validSegments.length - 1;
      const pauseAfter = isLast ? tailPadSec : breathSec;
      const segStart = cursorSec;
      const segEnd = cursorSec + res.durationSec + pauseAfter;

      timedSegments.push({
        ...seg,
        order: i,
        startSec: Number(segStart.toFixed(3)),
        endSec: Number(segEnd.toFixed(3)),
        durationSec: Number((segEnd - segStart).toFixed(3)),
      });

      const segWords = buildSegmentWordTimings(
        seg.text,
        segStart,
        res.durationSec,
        seg.zone,
        seg.id,
      );
      wordTimings.push(...segWords);

      concatFiles.push(segMp3);
      concatFiles.push(isLast ? tailMp3 : breathMp3);
      cursorSec = segEnd;
    }

    const listFile = path.join(tmpDir, "concat_master.txt");
    await fs.writeFile(
      listFile,
      concatFiles.map((f) => `file '${f.replace(/\\/g, "/")}'`).join("\n"),
      "utf-8",
    );

    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listFile,
      "-af",
      "loudnorm=I=-15:TP=-1.5:LRA=11",
      "-ar",
      "44100",
      "-ac",
      "1",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "192k",
      params.outputMasterMp3Path,
    ]);

    const exactMasterDur = await probeAudioDurationSec(params.outputMasterMp3Path);
    if (timedSegments.length > 0) {
      timedSegments[timedSegments.length - 1].endSec = Number(exactMasterDur.toFixed(3));
      timedSegments[timedSegments.length - 1].durationSec = Number(
        (exactMasterDur - (timedSegments[timedSegments.length - 1].startSec || 0)).toFixed(3),
      );
    }

    return {
      timedSegments,
      wordTimings,
      totalDurationSec: Number(exactMasterDur.toFixed(3)),
      engineUsedLabel,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
