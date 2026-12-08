import { execFile } from "child_process";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { promisify } from "util";
import type { PhotoZone, ScriptSegment, TtsEngineType, WordTiming } from "../shared/types.js";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver.js";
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
 * 1a. Primary Built-in Studio Voice (identical to islamicreelsupdated):
 * Microsoft Edge Neural Bulgarian Male Voice `bg-BG-BorislavNeural` (`--rate=-5% --pitch=-2Hz`)
 * mastered with Shure SM7B broadcast EQ. Works immediately with zero API key!
 */
async function synthesizeWithBorislavNeuralTts(
  spokenText: string,
  outMp3Path: string,
  voiceName = "bg-BG-BorislavNeural",
): Promise<string> {
  const voice = /KalinaNeural/i.test(voiceName) ? "bg-BG-KalinaNeural" : "bg-BG-BorislavNeural";
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_borislav_"));
  const txtFile = path.join(tmpDir, "input.txt");
  const rawMp3 = path.join(tmpDir, "raw.mp3");

  try {
    await fs.writeFile(txtFile, spokenText, "utf-8");
    const alignScript = path.resolve(process.cwd(), "scripts", "edge_tts_align.py");

    try {
      await execFileAsync(
        "python3",
        [
          alignScript,
          "--text-file",
          txtFile,
          "--voice",
          voice,
          "--rate=-5%",
          "--pitch=-2Hz",
          "--write-media",
          rawMp3,
        ],
        { timeout: 30_000 },
      );
    } catch {
      await execFileAsync(
        "python3",
        [
          "-m",
          "edge_tts",
          "--voice",
          voice,
          "--rate=-5%",
          "--pitch=-2Hz",
          "--file",
          txtFile,
          "--write-media",
          rawMp3,
        ],
        { timeout: 30_000 },
      );
    }

    const st = await fs.stat(rawMp3).catch(() => null);
    if (!st || st.size < 800) {
      throw new Error("BorislavNeural не върна валиден аудио файл.");
    }

    // Broadcast Shure SM7B warmth + crisp clarity + leading/trailing silence trim (same EQ as islamicreelsupdated)
    const sm7bChain =
      "silenceremove=start_periods=1:start_silence=0.04:start_threshold=-45dB," +
      "areverse,silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,areverse," +
      "highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.2,equalizer=f=3200:t=q:w=1.2:g=1.4";

    await execFileAsync("ffmpeg", [
      "-y",
      "-i",
      rawMp3,
      "-af",
      sm7bChain,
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

    return voice === "bg-BG-KalinaNeural"
      ? "Студиен БГ Глас — Калина Neural (Безплатен без ключ)"
      : "Студиен БГ Глас — Борислав Neural (Като в IslamicReels)";
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 1b. Emergency fallback keyless Bulgarian Google TTS (`translate.googleapis.com/translate_tts`)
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
 * 3. Google AI Studio (Gemini) TTS API (`gemini-3.8-flash-tts` -> auto-discovered active TTS models)
 */
async function synthesizeWithGeminiStudioTts(
  spokenText: string,
  apiKey: string,
  voiceName: string,
  outMp3Path: string,
): Promise<string> {
  const models = await resolveLatestGeminiModels(apiKey, "tts");
  let lastErr = "Google AI Studio (Gemini) TTS недостъпен";

  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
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
            signal: AbortSignal.timeout(50_000),
          },
        );

        if (!res.ok) {
          const errJson: any = await res.json().catch(() => null);
          const apiMsg = errJson?.error?.message || `HTTP ${res.status}`;
          lastErr = `${model}: ${apiMsg}`;
          if (res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(apiMsg)) {
            throw new Error(
              "Невалиден Google AI Studio API ключ. Проверете дали ключът (AIzaSy...) е копиран изцяло от aistudio.google.com.",
            );
          }
          if (res.status === 403) {
            throw new Error(`Google AI Studio отказа достъп (403): ${apiMsg}`);
          }
          if (res.status === 429 && attempt === 0) {
            await new Promise((r) => setTimeout(r, 2400));
            continue;
          }
          break;
        }

        const json: any = await res.json();
        const inlineData = json?.candidates?.[0]?.content?.parts?.find(
          (p: any) => p?.inlineData?.data,
        )?.inlineData;
        if (!inlineData?.data) {
          lastErr = `${model} не върна аудио данни`;
          break;
        }

        const rawBuf = Buffer.from(inlineData.data, "base64");
        if (rawBuf.length < 1000) {
          lastErr = `${model} върна твърде кратък аудио буфер`;
          break;
        }
        const mime = String(inlineData.mimeType || "").toLowerCase();
        const rateMatch = mime.match(/rate=(\d+)/);
        const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
        const isRawPcm =
          mime.includes("l16") ||
          mime.includes("pcm") ||
          !(rawBuf[0] === 0x52 && rawBuf[1] === 0x49 && rawBuf[2] === 0x46 && rawBuf[3] === 0x46);

        const tmpIn = `${outMp3Path}.${isRawPcm ? "pcm" : "wav"}`;
        await fs.writeFile(tmpIn, isRawPcm ? rawBuf.subarray(0, rawBuf.length & ~1) : rawBuf);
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
          return `Google AI Studio TTS (${model} • ${voiceName || "Charon"})`;
        } finally {
          await fs.unlink(tmpIn).catch(() => {});
        }
      } catch (err: any) {
        if (
          err instanceof Error &&
          (err.message.includes("Невалиден Google AI Studio") ||
            err.message.includes("отказа достъп"))
        ) {
          throw err;
        }
        lastErr = err?.message || String(err);
        break;
      }
    }
  }

  throw new Error(`Google AI Studio TTS грешка: ${lastErr}`);
}

/**
 * 4. ElevenLabs Multilingual v2 Studio TTS (`eleven_multilingual_v2`, default voice Adam `pNInz6obpgDQGcFmaJgB`)
 * Ported 1:1 from islamicreelsupdated/src/lib/tts.functions.ts + Shure SM7B Broadcast EQ.
 */
async function synthesizeWithElevenLabsTts(
  spokenText: string,
  apiKey: string,
  voiceId: string,
  outMp3Path: string,
): Promise<string> {
  const chosenVoice = (voiceId || "pNInz6obpgDQGcFmaJgB").trim();
  const res = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(chosenVoice)}`,
    {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text: spokenText,
        model_id: "eleven_multilingual_v2",
        voice_settings: {
          stability: 0.5,
          similarity_boost: 0.8,
        },
      }),
      signal: AbortSignal.timeout(45_000),
    },
  );

  if (!res.ok) {
    const errJson: any = await res.json().catch(() => null);
    const detail =
      errJson?.detail?.message || errJson?.detail || errJson?.message || `HTTP ${res.status}`;
    throw new Error(`ElevenLabs TTS грешка: ${detail}`);
  }

  const rawBuf = Buffer.from(await res.arrayBuffer());
  if (rawBuf.length < 1000) {
    throw new Error("ElevenLabs не върна валиден аудио файл.");
  }

  const tmpRaw = `${outMp3Path}.el.mp3`;
  await fs.writeFile(tmpRaw, rawBuf);
  try {
    await execFileAsync("ffmpeg", [
      "-y",
      "-i",
      tmpRaw,
      "-af",
      "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.2,equalizer=f=3200:t=q:w=1.2:g=1.4",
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

  const voiceLabel = chosenVoice === "pNInz6obpgDQGcFmaJgB" ? "Adam" : chosenVoice.slice(0, 10);
  return `ElevenLabs Multilingual v2 (${voiceLabel} • SM7B Master)`;
}

async function synthesizeDefaultKeylessBulgarianStudioVoice(
  spoken: string,
  outMp3Path: string,
  preferredVoice?: string,
): Promise<string> {
  try {
    return await synthesizeWithBorislavNeuralTts(spoken, outMp3Path, preferredVoice);
  } catch (err) {
    console.warn("[tts] BorislavNeural failed, falling back to Google Free TTS:", err);
    await synthesizeWithGoogleFreeTts(spoken, outMp3Path);
    return "Google TTS Български (Резервен режим)";
  }
}

export async function synthesizeSingleBulgarianClip(params: {
  text: string;
  engine: TtsEngineType;
  googleCloudApiKey?: string;
  googleCloudVoiceName?: string;
  geminiApiKey?: string;
  geminiVoiceName?: string;
  elevenLabsApiKey?: string;
  elevenLabsVoiceId?: string;
  outMp3Path: string;
  allowFallbackToFree?: boolean;
}): Promise<{ engineLabel: string; durationSec: number }> {
  const spoken = normalizeBulgarianCarTextForTts(params.text);
  if (!spoken) throw new Error("Празен текст за TTS синтез.");

  const allowFallback = params.allowFallbackToFree !== false;
  let engineLabel = "Вграден БГ Глас — Борислав Neural (Без ключ)";

  if (params.engine === "gemini_studio") {
    const cleanKey = params.geminiApiKey?.trim() || "";
    if (!cleanKey) {
      if (!allowFallback) {
        throw new Error(
          "Моля, поставете Вашия GEMINI_API_KEY от IslamicReels (aistudio.google.com) под избора на глас.",
        );
      }
      engineLabel = await synthesizeDefaultKeylessBulgarianStudioVoice(spoken, params.outMp3Path);
    } else {
      try {
        engineLabel = await synthesizeWithGeminiStudioTts(
          spoken,
          cleanKey,
          params.geminiVoiceName || "Charon",
          params.outMp3Path,
        );
      } catch (err) {
        if (!allowFallback) throw err;
        console.warn("[tts] Gemini Studio TTS failed, falling back to BorislavNeural:", err);
        engineLabel = await synthesizeDefaultKeylessBulgarianStudioVoice(spoken, params.outMp3Path);
      }
    }
  } else if (params.engine === "elevenlabs") {
    const cleanKey = params.elevenLabsApiKey?.trim() || "";
    if (!cleanKey) {
      if (!allowFallback) {
        throw new Error(
          "Моля, поставете Вашия ELEVENLABS_API_KEY от IslamicReels под избора на глас.",
        );
      }
      engineLabel = await synthesizeDefaultKeylessBulgarianStudioVoice(spoken, params.outMp3Path);
    } else {
      try {
        engineLabel = await synthesizeWithElevenLabsTts(
          spoken,
          cleanKey,
          params.elevenLabsVoiceId || "pNInz6obpgDQGcFmaJgB",
          params.outMp3Path,
        );
      } catch (err) {
        if (!allowFallback) throw err;
        console.warn("[tts] ElevenLabs TTS failed, falling back to BorislavNeural:", err);
        engineLabel = await synthesizeDefaultKeylessBulgarianStudioVoice(spoken, params.outMp3Path);
      }
    }
  } else if (params.engine === "google_cloud") {
    const cleanKey = params.googleCloudApiKey?.trim() || "";
    if (!cleanKey) {
      if (!allowFallback) {
        throw new Error("Моля, поставете Вашия Google Cloud Text-to-Speech API ключ.");
      }
      engineLabel = await synthesizeDefaultKeylessBulgarianStudioVoice(spoken, params.outMp3Path);
    } else {
      try {
        await synthesizeWithGoogleCloudTts(
          spoken,
          cleanKey,
          params.googleCloudVoiceName || "bg-BG-Standard-A",
          params.outMp3Path,
        );
        engineLabel = `Google Cloud TTS (${params.googleCloudVoiceName || "bg-BG-Standard-A"})`;
      } catch (err) {
        if (!allowFallback) throw err;
        console.warn("[tts] Google Cloud TTS failed, falling back to BorislavNeural:", err);
        engineLabel = await synthesizeDefaultKeylessBulgarianStudioVoice(spoken, params.outMp3Path);
      }
    }
  } else {
    engineLabel = await synthesizeDefaultKeylessBulgarianStudioVoice(
      spoken,
      params.outMp3Path,
      params.googleCloudVoiceName,
    );
  }

  const durationSec = await probeAudioDurationSec(params.outMp3Path);
  return { engineLabel, durationSec };
}

function estimateSegmentPhoneticWeightServer(text: string): number {
  const words = String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let total = 4;
  for (const w of words) {
    const letters = w.replace(/[^\p{L}\p{N}]/gu, "").length;
    total += 1.2 + letters * 0.55;
    if (/[.!?…]$/.test(w)) total += 3.0;
    else if (/[,;:—–]$/.test(w)) total += 1.5;
  }
  return Math.max(8, total);
}

async function detectMp3SilenceSegmentWindowsServer(
  mp3Path: string,
  segmentSpokenTexts: string[],
): Promise<Array<{ startSec: number; endSec: number }>> {
  const sampleRate = 16000;
  const rawPcmPath = `${mp3Path}.f32.pcm`;
  try {
    await execFileAsync("ffmpeg", [
      "-y",
      "-i",
      mp3Path,
      "-f",
      "f32le",
      "-ac",
      "1",
      "-ar",
      String(sampleRate),
      rawPcmPath,
    ]);
    const buf = await fs.readFile(rawPcmPath);
    const pcmData = new Float32Array(
      buf.buffer,
      buf.byteOffset,
      Math.floor(buf.byteLength / 4),
    );
    const totalDur = pcmData.length / sampleRate;
    const n = segmentSpokenTexts.length;
    if (n <= 1) return [{ startSec: 0, endSec: Number(totalDur.toFixed(3)) }];

    const weights = segmentSpokenTexts.map(estimateSegmentPhoneticWeightServer);
    const sumW = weights.reduce((a, b) => a + b, 0) || 1;
    const hopSamples = Math.floor(sampleRate * 0.02);
    const winSamples = Math.floor(sampleRate * 0.07);
    const numFrames = Math.max(1, Math.floor((pcmData.length - winSamples) / hopSamples));
    const rmsFrames = new Float32Array(numFrames);
    let maxRms = 0.001;

    for (let f = 0; f < numFrames; f++) {
      const startIdx = f * hopSamples;
      let sq = 0;
      for (let j = 0; j < winSamples; j++) {
        const s = pcmData[startIdx + j] || 0;
        sq += s * s;
      }
      const r = Math.sqrt(sq / winSamples);
      rmsFrames[f] = r;
      if (r > maxRms) maxRms = r;
    }

    const minSegDur = Math.min(1.1, (totalDur / n) * 0.45);
    const boundaries: number[] = [0];
    let cumW = 0;

    for (let k = 1; k < n; k++) {
      cumW += weights[k - 1];
      const expectedSec = (cumW / sumW) * totalDur;
      const minAllowed = boundaries[k - 1] + minSegDur;
      const maxAllowed = totalDur - (n - k) * minSegDur;
      if (maxAllowed <= minAllowed + 0.05) {
        boundaries.push(Number(Math.max(minAllowed, expectedSec).toFixed(3)));
        continue;
      }
      const radius = Math.min(2.4, totalDur * 0.16);
      const sFrame = Math.max(0, Math.floor((Math.max(minAllowed, expectedSec - radius) * sampleRate) / hopSamples));
      const eFrame = Math.min(numFrames - 1, Math.ceil((Math.min(maxAllowed, expectedSec + radius) * sampleRate) / hopSamples));
      let bestSec = Math.min(maxAllowed, Math.max(minAllowed, expectedSec));
      let bestCost = Number.POSITIVE_INFINITY;
      for (let f = sFrame; f <= eFrame; f++) {
        const tSec = (f * hopSamples + winSamples * 0.5) / sampleRate;
        const cost = rmsFrames[f] / maxRms + 0.08 * Math.abs(tSec - expectedSec);
        if (cost < bestCost) {
          bestCost = cost;
          bestSec = tSec;
        }
      }
      boundaries.push(Number(bestSec.toFixed(3)));
    }
    boundaries.push(Number(totalDur.toFixed(3)));
    return segmentSpokenTexts.map((_, i) => ({
      startSec: boundaries[i],
      endSec: boundaries[i + 1],
    }));
  } finally {
    await fs.unlink(rawPcmPath).catch(() => {});
  }
}

export async function synthesizeSegmentedNarration(params: {
  segments: ScriptSegment[];
  engine: TtsEngineType;
  googleCloudApiKey?: string;
  googleCloudVoiceName?: string;
  geminiApiKey?: string;
  geminiVoiceName?: string;
  elevenLabsApiKey?: string;
  elevenLabsVoiceId?: string;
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
    // Fast single-request studio path for Google AI Studio (Charon) & ElevenLabs Multilingual v2 (Adam)
    if (params.engine === "gemini_studio" || params.engine === "elevenlabs") {
      const spokenList = validSegments.map((s) => normalizeBulgarianCarTextForTts(s.text));
      const unifiedSpoken = spokenList.filter(Boolean).join("\n\n");
      const rawSpeechMp3 = path.join(tmpDir, "studio_unified.mp3");
      let engineUsedLabel = "";

      if (params.engine === "elevenlabs") {
        const cleanElKey = params.elevenLabsApiKey?.trim() || "";
        if (!cleanElKey) {
          throw new Error(
            "Моля, поставете Вашия ELEVENLABS_API_KEY от IslamicReels под избора на глас.",
          );
        }
        engineUsedLabel = await synthesizeWithElevenLabsTts(
          unifiedSpoken,
          cleanElKey,
          params.elevenLabsVoiceId || "pNInz6obpgDQGcFmaJgB",
          rawSpeechMp3,
        );
      } else {
        const cleanGeminiKey = params.geminiApiKey?.trim() || "";
        if (!cleanGeminiKey) {
          throw new Error(
            "Моля, поставете Вашия GEMINI_API_KEY от IslamicReels (aistudio.google.com) под избора на глас.",
          );
        }
        engineUsedLabel = await synthesizeWithGeminiStudioTts(
          unifiedSpoken,
          cleanGeminiKey,
          params.geminiVoiceName || "Charon",
          rawSpeechMp3,
        );
      }

      // Normalize loudness + add 0.32s tail pad
      await execFileAsync("ffmpeg", [
        "-y",
        "-i",
        rawSpeechMp3,
        "-af",
        "loudnorm=I=-14:TP=-1.2:LRA=11,apad=pad_dur=0.32",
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
      const windows = await detectMp3SilenceSegmentWindowsServer(rawSpeechMp3, spokenList);

      const timedSegments: ScriptSegment[] = [];
      const wordTimings: WordTiming[] = [];
      validSegments.forEach((seg, idx) => {
        const win = windows[idx] || { startSec: 0, endSec: exactMasterDur };
        const sStart = win.startSec;
        const sEnd = idx === validSegments.length - 1 ? exactMasterDur : win.endSec;
        const speechDur = Math.max(0.3, win.endSec - sStart);
        timedSegments.push({
          ...seg,
          order: idx,
          startSec: Number(sStart.toFixed(3)),
          endSec: Number(sEnd.toFixed(3)),
          durationSec: Number((sEnd - sStart).toFixed(3)),
        });
        wordTimings.push(
          ...buildSegmentWordTimings(seg.text, sStart, speechDur, seg.zone, seg.id),
        );
      });

      return {
        timedSegments,
        wordTimings,
        totalDurationSec: Number(exactMasterDur.toFixed(3)),
        engineUsedLabel,
      };
    }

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
        allowFallbackToFree: params.engine === "google_free",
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
