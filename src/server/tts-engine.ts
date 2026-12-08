import { execFile } from "child_process";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { promisify } from "util";
import type { PhotoZone, ScriptSegment, TtsEngineType, WordTiming } from "../shared/types.js";
import {
  alignAcousticPcmToSpokenTokens,
  buildDisplayToSpokenMapForSegments,
  parseElevenLabsCharacterAlignment,
  projectSpokenTimingsToDisplaySegments,
  type RawSpokenWordTiming,
} from "../shared/acoustic-subtitle-aligner.js";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver.js";
import { splitSpokenTextForGeminiTts } from "../shared/bulgarian-tts-normalizer.js";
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

async function decodeMp3ToFloat32Pcm16k(audioPath: string): Promise<Float32Array> {
  const sampleRate = 16000;
  const rawPcmPath = `${audioPath}.align16k.f32`;
  try {
    await execFileAsync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-i",
      audioPath,
      "-f",
      "f32le",
      "-ac",
      "1",
      "-ar",
      String(sampleRate),
      rawPcmPath,
    ]);
    const buf = await fs.readFile(rawPcmPath);
    return new Float32Array(
      buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    );
  } finally {
    await fs.unlink(rawPcmPath).catch(() => {});
  }
}

/**
 * 1a. Primary Built-in Studio Voice (identical to islamicreelsupdated):
 * Microsoft Edge Neural Bulgarian Male Voice `bg-BG-BorislavNeural` (`--rate=-5% --pitch=-2Hz`)
 * mastered with Shure SM7B broadcast EQ + millisecond WordBoundary alignment.
 */
async function synthesizeWithBorislavNeuralTts(
  spokenText: string,
  outMp3Path: string,
  voiceName = "bg-BG-BorislavNeural",
  preserveExactTimeline = true,
): Promise<{ engineLabel: string; nativeSpokenWords?: RawSpokenWordTiming[] }> {
  const voice = /KalinaNeural/i.test(voiceName) ? "bg-BG-KalinaNeural" : "bg-BG-BorislavNeural";
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_borislav_"));
  const txtFile = path.join(tmpDir, "input.txt");
  const rawMp3 = path.join(tmpDir, "raw.mp3");
  const rawJson = path.join(tmpDir, "words.json");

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
          "--write-json",
          rawJson,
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

    let nativeSpokenWords: RawSpokenWordTiming[] | undefined;
    try {
      const parsed = JSON.parse(await fs.readFile(rawJson, "utf-8"));
      if (Array.isArray(parsed) && parsed.length > 0) {
        nativeSpokenWords = parsed;
      }
    } catch {}

    // Omit silenceremove when WordBoundary timestamps are active so timeline offsets stay 0ms-accurate!
    const sm7bChain =
      preserveExactTimeline && nativeSpokenWords
        ? "highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.2,equalizer=f=3200:t=q:w=1.2:g=1.4"
        : "silenceremove=start_periods=1:start_silence=0.04:start_threshold=-45dB," +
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

    return {
      engineLabel:
        voice === "bg-BG-KalinaNeural"
          ? "Студиен БГ Глас — Калина Neural (Безплатен без ключ)"
          : "Студиен БГ Глас — Борислав Neural (Като в IslamicReels)",
      nativeSpokenWords,
    };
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

async function synthesizeGeminiServerChunk(
  chunkText: string,
  apiKey: string,
  voiceName: string,
  models: string[],
  outMp3Path: string,
): Promise<string> {
  let lastErr = "Google AI Studio (Gemini) TTS недостъпен";

  for (const model of models) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: chunkText }] }],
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
          if (res.status === 429 && attempt < 2) {
            await new Promise((r) => setTimeout(r, attempt === 0 ? 5500 : 12000));
            continue;
          }
          break;
        }

        const json: any = await res.json();
        const audioParts = (json?.candidates?.[0]?.content?.parts || []).filter(
          (p: any) => p?.inlineData?.data,
        );
        if (audioParts.length === 0) {
          lastErr = `${model} не върна аудио данни`;
          break;
        }

        const bufs = audioParts.map((p: any) => Buffer.from(p.inlineData.data, "base64"));
        const rawBuf = Buffer.concat(bufs);
        if (rawBuf.length < 800) {
          lastErr = `${model} върна твърде кратък аудио буфер`;
          break;
        }

        const mime = String(audioParts[0].inlineData.mimeType || "").toLowerCase();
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
          // Leading-only dead-air gate (-50 dB) so soft final consonants are NEVER clipped
          await execFileAsync("ffmpeg", [
            "-y",
            ...inputArgs,
            "-af",
            "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-50dB,highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.0,equalizer=f=3200:t=q:w=1.2:g=1.3",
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
 * 3. Google AI Studio (Gemini) TTS API (`gemini-2.5-flash-preview-tts` -> auto-discovered active TTS models)
 */
async function synthesizeWithGeminiStudioTts(
  spokenText: string,
  apiKey: string,
  voiceName: string,
  outMp3Path: string,
): Promise<string> {
  const models = await resolveLatestGeminiModels(apiKey, "tts");
  const chunks = splitSpokenTextForGeminiTts(spokenText, 340);

  if (chunks.length <= 1) {
    return synthesizeGeminiServerChunk(
      chunks[0] || spokenText,
      apiKey,
      voiceName,
      models,
      outMp3Path,
    );
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_gem_chunks_"));
  try {
    const gapMp3 = path.join(tmpDir, "gap.mp3");
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=44100:cl=mono",
      "-t",
      "0.14",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "192k",
      gapMp3,
    ]);

    const partsList: string[] = [];
    let engineLabel = `Google AI Studio TTS (${voiceName || "Charon"})`;

    for (let i = 0; i < chunks.length; i++) {
      const chunkMp3 = path.join(tmpDir, `chunk_${i}.mp3`);
      engineLabel = await synthesizeGeminiServerChunk(chunks[i], apiKey, voiceName, models, chunkMp3);
      partsList.push(chunkMp3);
      if (i < chunks.length - 1) partsList.push(gapMp3);
    }

    const listFile = path.join(tmpDir, "list.txt");
    await fs.writeFile(
      listFile,
      partsList.map((f) => `file '${f.replace(/\\/g, "/")}'`).join("\n"),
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
      "-c",
      "copy",
      outMp3Path,
    ]);
    return engineLabel;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function splitForElevenLabsServer(txt: string, maxChars = 360): string[] {
  const paras = txt
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  for (const para of paras) {
    if (para.length <= maxChars) {
      chunks.push(para);
      continue;
    }
    const sentences = para.split(/(?<=[.!?…])\s+/).filter(Boolean);
    let cur = "";
    for (const s of sentences) {
      if (!cur) cur = s;
      else if ((cur + " " + s).length <= maxChars) cur += " " + s;
      else {
        chunks.push(cur);
        cur = s;
      }
    }
    if (cur) chunks.push(cur);
  }
  return chunks.length > 0 ? chunks : [txt];
}

/**
 * 4. ElevenLabs Multilingual v2 Studio TTS (`eleven_multilingual_v2`, default voice Adam `pNInz6obpgDQGcFmaJgB`)
 * Ported 1:1 from islamicreelsupdated/src/lib/tts.functions.ts with `/with-timestamps` + Shure SM7B Broadcast EQ.
 */
async function synthesizeWithElevenLabsTts(
  spokenText: string,
  apiKey: string,
  voiceId: string,
  outMp3Path: string,
  preserveExactTimeline = true,
): Promise<{ engineLabel: string; nativeSpokenWords?: RawSpokenWordTiming[] }> {
  const chosenVoice = (voiceId || "pNInz6obpgDQGcFmaJgB").trim();
  const chunks = splitForElevenLabsServer(spokenText, 360);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_el_"));

  try {
    const chunkFiles: string[] = [];
    const mergedWords: RawSpokenWordTiming[] = [];
    let cumulativeSec = 0;
    let hadAllNative = true;

    for (let idx = 0; idx < chunks.length; idx++) {
      const chunkTxt = chunks[idx];
      let chunkBuf: Buffer | null = null;
      let chunkWords: RawSpokenWordTiming[] = [];

      const wtRes = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(chosenVoice)}/with-timestamps`,
        {
          method: "POST",
          headers: {
            "xi-api-key": apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            text: chunkTxt,
            model_id: "eleven_multilingual_v2",
            voice_settings: {
              stability: 0.5,
              similarity_boost: 0.8,
            },
          }),
          signal: AbortSignal.timeout(45_000),
        },
      );

      if (wtRes.ok) {
        const wtJson: any = await wtRes.json().catch(() => null);
        if (wtJson?.audio_base64) {
          chunkBuf = Buffer.from(wtJson.audio_base64, "base64");
          if (wtJson.alignment) {
            chunkWords = parseElevenLabsCharacterAlignment(wtJson.alignment, cumulativeSec);
          }
        }
      } else if (wtRes.status === 401 || wtRes.status === 403 || wtRes.status === 429) {
        const errJson: any = await wtRes.json().catch(() => null);
        const detail =
          errJson?.detail?.message || errJson?.detail || errJson?.message || `HTTP ${wtRes.status}`;
        throw new Error(`ElevenLabs TTS грешка: ${detail}`);
      }

      if (!chunkBuf) {
        hadAllNative = false;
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
              text: chunkTxt,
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
        chunkBuf = Buffer.from(await res.arrayBuffer());
      }

      if (chunkBuf.length < 1000) {
        throw new Error("ElevenLabs не върна валиден аудио файл.");
      }
      if (chunkWords.length === 0) hadAllNative = false;

      const chunkFile = path.join(tmpDir, `chunk_${idx}.mp3`);
      await fs.writeFile(chunkFile, chunkBuf);
      chunkFiles.push(chunkFile);

      const chunkDur = await probeAudioDurationSec(chunkFile);
      mergedWords.push(...chunkWords);
      cumulativeSec += chunkDur;
    }

    let rawCombinedPath = chunkFiles[0];
    if (chunkFiles.length > 1) {
      const listFile = path.join(tmpDir, "list.txt");
      const catPath = path.join(tmpDir, "cat.mp3");
      await fs.writeFile(
        listFile,
        chunkFiles.map((f) => `file '${f.replace(/\\/g, "/")}'`).join("\n"),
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
        catPath,
      ]);
      rawCombinedPath = catPath;
    }

    const nativeSpokenWords =
      hadAllNative && mergedWords.length > 0 ? mergedWords : undefined;

    const afChain =
      preserveExactTimeline && nativeSpokenWords
        ? "highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.2,equalizer=f=3200:t=q:w=1.2:g=1.4"
        : "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.2,equalizer=f=3200:t=q:w=1.2:g=1.4";

    await execFileAsync("ffmpeg", [
      "-y",
      "-i",
      rawCombinedPath,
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

    const voiceLabel = chosenVoice === "pNInz6obpgDQGcFmaJgB" ? "Adam" : chosenVoice.slice(0, 10);
    return {
      engineLabel: `ElevenLabs Multilingual v2 (${voiceLabel} • SM7B Master)`,
      nativeSpokenWords,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function synthesizeDefaultKeylessBulgarianStudioVoice(
  spoken: string,
  outMp3Path: string,
  preferredVoice?: string,
  preserveExactTimeline = true,
): Promise<{ engineLabel: string; nativeSpokenWords?: RawSpokenWordTiming[] }> {
  try {
    return await synthesizeWithBorislavNeuralTts(
      spoken,
      outMp3Path,
      preferredVoice,
      preserveExactTimeline,
    );
  } catch (err) {
    console.warn("[tts] BorislavNeural failed, falling back to Google Free TTS:", err);
    await synthesizeWithGoogleFreeTts(spoken, outMp3Path);
    return { engineLabel: "Google TTS Български (Резервен режим)" };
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
  preserveExactTimeline?: boolean;
}): Promise<{
  engineLabel: string;
  durationSec: number;
  nativeSpokenWords?: RawSpokenWordTiming[];
}> {
  const spoken = normalizeBulgarianCarTextForTts(params.text);
  if (!spoken) throw new Error("Празен текст за TTS синтез.");

  const allowFallback = params.allowFallbackToFree !== false;
  const preserveExactTimeline = params.preserveExactTimeline === true;
  let engineLabel = "Вграден БГ Глас — Борислав Neural (Без ключ)";
  let nativeSpokenWords: RawSpokenWordTiming[] | undefined;

  if (params.engine === "gemini_studio") {
    const cleanKey = params.geminiApiKey?.trim() || "";
    if (!cleanKey) {
      if (!allowFallback) {
        throw new Error(
          "Моля, поставете Вашия GEMINI_API_KEY от IslamicReels (aistudio.google.com) под избора на глас.",
        );
      }
      const fb = await synthesizeDefaultKeylessBulgarianStudioVoice(
        spoken,
        params.outMp3Path,
        undefined,
        preserveExactTimeline,
      );
      engineLabel = fb.engineLabel;
      nativeSpokenWords = fb.nativeSpokenWords;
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
        const fb = await synthesizeDefaultKeylessBulgarianStudioVoice(
          spoken,
          params.outMp3Path,
          undefined,
          preserveExactTimeline,
        );
        engineLabel = fb.engineLabel;
        nativeSpokenWords = fb.nativeSpokenWords;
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
      const fb = await synthesizeDefaultKeylessBulgarianStudioVoice(
        spoken,
        params.outMp3Path,
        undefined,
        preserveExactTimeline,
      );
      engineLabel = fb.engineLabel;
      nativeSpokenWords = fb.nativeSpokenWords;
    } else {
      try {
        const el = await synthesizeWithElevenLabsTts(
          spoken,
          cleanKey,
          params.elevenLabsVoiceId || "pNInz6obpgDQGcFmaJgB",
          params.outMp3Path,
          preserveExactTimeline,
        );
        engineLabel = el.engineLabel;
        nativeSpokenWords = el.nativeSpokenWords;
      } catch (err) {
        if (!allowFallback) throw err;
        console.warn("[tts] ElevenLabs TTS failed, falling back to BorislavNeural:", err);
        const fb = await synthesizeDefaultKeylessBulgarianStudioVoice(
          spoken,
          params.outMp3Path,
          undefined,
          preserveExactTimeline,
        );
        engineLabel = fb.engineLabel;
        nativeSpokenWords = fb.nativeSpokenWords;
      }
    }
  } else if (params.engine === "google_cloud") {
    const cleanKey = params.googleCloudApiKey?.trim() || "";
    if (!cleanKey) {
      if (!allowFallback) {
        throw new Error("Моля, поставете Вашия Google Cloud Text-to-Speech API ключ.");
      }
      const fb = await synthesizeDefaultKeylessBulgarianStudioVoice(
        spoken,
        params.outMp3Path,
        undefined,
        preserveExactTimeline,
      );
      engineLabel = fb.engineLabel;
      nativeSpokenWords = fb.nativeSpokenWords;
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
        const fb = await synthesizeDefaultKeylessBulgarianStudioVoice(
          spoken,
          params.outMp3Path,
          undefined,
          preserveExactTimeline,
        );
        engineLabel = fb.engineLabel;
        nativeSpokenWords = fb.nativeSpokenWords;
      }
    }
  } else {
    const fb = await synthesizeDefaultKeylessBulgarianStudioVoice(
      spoken,
      params.outMp3Path,
      params.googleCloudVoiceName,
      preserveExactTimeline,
    );
    engineLabel = fb.engineLabel;
    nativeSpokenWords = fb.nativeSpokenWords;
  }

  const durationSec = await probeAudioDurationSec(params.outMp3Path);
  return { engineLabel, durationSec, nativeSpokenWords };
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
      const displayMap = buildDisplayToSpokenMapForSegments(validSegments);
      const unifiedSpoken = displayMap.unifiedSpokenText;
      const rawSpeechMp3 = path.join(tmpDir, "studio_unified.mp3");
      let engineUsedLabel = "";
      let nativeSpokenWords: RawSpokenWordTiming[] | undefined;

      if (params.engine === "elevenlabs") {
        const cleanElKey = params.elevenLabsApiKey?.trim() || "";
        if (!cleanElKey) {
          throw new Error(
            "Моля, поставете Вашия ELEVENLABS_API_KEY от IslamicReels под избора на глас.",
          );
        }
        const elRes = await synthesizeWithElevenLabsTts(
          unifiedSpoken,
          cleanElKey,
          params.elevenLabsVoiceId || "pNInz6obpgDQGcFmaJgB",
          rawSpeechMp3,
          true,
        );
        engineUsedLabel = elRes.engineLabel;
        nativeSpokenWords = elRes.nativeSpokenWords;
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

      // Normalize loudness + add 0.75s outro tail pad (preserves all preceding speech offsets & prevents player cutoff)
      const tailPad = 0.75;
      await execFileAsync("ffmpeg", [
        "-y",
        "-i",
        rawSpeechMp3,
        "-af",
        `loudnorm=I=-14:TP=-1.2:LRA=11,apad=pad_dur=${tailPad}`,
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
      const speechDur = Math.max(0.5, exactMasterDur - tailPad);
      const expectedSpokenCount = displayMap.flatSpokenTokens.length;
      const useNative =
        Boolean(nativeSpokenWords) &&
        nativeSpokenWords!.length >= Math.max(2, Math.floor(expectedSpokenCount * 0.65));

      let spokenTimings: RawSpokenWordTiming[];
      if (useNative) {
        spokenTimings = nativeSpokenWords!;
      } else {
        const pcm16k = await decodeMp3ToFloat32Pcm16k(params.outputMasterMp3Path);
        spokenTimings = alignAcousticPcmToSpokenTokens(
          pcm16k,
          16000,
          displayMap.flatSpokenTokens,
        );
      }

      const projected = projectSpokenTimingsToDisplaySegments({
        segments: validSegments,
        displayMap,
        spokenTimings,
        isExternalNative: useNative,
        totalAudioDurSec: speechDur,
      });

      if (projected.timedSegments.length > 0) {
        const lastSeg = projected.timedSegments[projected.timedSegments.length - 1];
        lastSeg.endSec = Number(exactMasterDur.toFixed(3));
        lastSeg.durationSec = Number((exactMasterDur - (lastSeg.startSec || 0)).toFixed(3));
      }

      return {
        timedSegments: projected.timedSegments,
        wordTimings: projected.wordTimings,
        totalDurationSec: Number(exactMasterDur.toFixed(3)),
        engineUsedLabel,
      };
    }

    const breathSec = 0.16;
    const tailPadSec = 0.75;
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
        preserveExactTimeline: true,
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

      const segDisplayMap = buildDisplayToSpokenMapForSegments([seg]);
      const expectedCount = segDisplayMap.flatSpokenTokens.length;
      const useNative =
        Boolean(res.nativeSpokenWords) &&
        res.nativeSpokenWords!.length >= Math.max(2, Math.floor(expectedCount * 0.65));

      let segSpoken: RawSpokenWordTiming[];
      if (useNative) {
        segSpoken = res.nativeSpokenWords!;
      } else {
        const segPcm = await decodeMp3ToFloat32Pcm16k(segMp3);
        segSpoken = alignAcousticPcmToSpokenTokens(segPcm, 16000, segDisplayMap.flatSpokenTokens);
      }

      const projected = projectSpokenTimingsToDisplaySegments({
        segments: [seg],
        displayMap: segDisplayMap,
        spokenTimings: segSpoken,
        isExternalNative: useNative,
        totalAudioDurSec: res.durationSec,
      });

      for (const w of projected.wordTimings) {
        wordTimings.push({
          ...w,
          start: Number((segStart + w.start).toFixed(3)),
          end: Number((segStart + w.end).toFixed(3)),
        });
      }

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
