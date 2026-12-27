import fs from "fs/promises";
import os from "os";
import path from "path";
import type { PhotoZone, ScriptSegment, TtsEngineType, WordTiming } from "../shared/types.js";
import {
  alignAcousticPcmToSpokenTokens,
  alignExternalSpokenTimingsToExpected,
  buildDisplayToSpokenMapForSegments,
  buildSingleTextDisplayToSpokenMap,
  parseElevenLabsCharacterAlignment,
  projectSpokenTimingsToDisplaySegments,
  splitDisplayMapIntoSynthesisChunks,
  trimAndCalibrateSpeechPcm,
  type RawSpokenWordTiming,
} from "../shared/acoustic-subtitle-aligner.js";
import {
  buildGeminiBulgarianTtsRequestBody,
  resolveLatestGeminiModels,
} from "../shared/gemini-model-resolver.js";
import { alignSpokenTokensWithNeuralCtc } from "../shared/neural-ctc-forced-aligner.js";
import { splitSpokenTextForGeminiTts } from "../shared/bulgarian-tts-normalizer.js";
import {
  normalizeBulgarianCarTextForTts,
  splitBulgarianTextForGoogleFreeTts,
} from "./bulgarian-numbers.js";
import { execSafeMediaFile as execFileAsync } from "./security.js";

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

async function decodeAudioFileToFloat32Mono44k(audioPath: string): Promise<Float32Array> {
  const sampleRate = 44100;
  const rawPcmPath = `${audioPath}.pcm44k.f32`;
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

function normalizePcmBroadcastLinear(pcm: Float32Array): Float32Array {
  let sq = 0;
  let activeCount = 0;
  let peak = 0.001;
  for (let i = 0; i < pcm.length; i++) {
    const a = Math.abs(pcm[i]);
    if (a > peak) peak = a;
    if (a >= 0.008) {
      sq += pcm[i] * pcm[i];
      activeCount++;
    }
  }
  if (peak <= 0.003) {
    throw new Error("Синтезираното сървърно TTS аудио е без звук.");
  }
  const activeRms = activeCount > 0 ? Math.sqrt(sq / activeCount) : 0.1;
  const targetRms = 0.165; // ~ -15.6 dBFS crisp broadcast presence
  const rmsGain = Math.min(2.6, Math.max(0.7, targetRms / Math.max(0.02, activeRms)));
  const maxLinearGain = 0.891 / peak; // -1.0 dBTP peak cap
  const gain = Math.min(rmsGain, maxLinearGain * 1.15);

  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    let s = pcm[i] * gain;
    if (Math.abs(s) > 0.891) {
      s = Math.sign(s) * (0.891 + 0.05 * Math.tanh((Math.abs(s) - 0.891) / 0.15));
    }
    out[i] = Math.max(-0.98, Math.min(0.98, s));
  }
  return out;
}

export async function writeWavAndMp3Master(params: {
  pcm: Float32Array;
  sampleRate: number;
  outWavPath: string;
  outMp3Path: string;
}): Promise<void> {
  const { pcm, sampleRate, outWavPath, outMp3Path } = params;
  const dataBytes = pcm.length * 2;
  const wavBuf = Buffer.allocUnsafe(44 + dataBytes);
  wavBuf.write("RIFF", 0, "ascii");
  wavBuf.writeUInt32LE(36 + dataBytes, 4);
  wavBuf.write("WAVE", 8, "ascii");
  wavBuf.write("fmt ", 12, "ascii");
  wavBuf.writeUInt32LE(16, 16);
  wavBuf.writeUInt16LE(1, 20);
  wavBuf.writeUInt16LE(1, 22);
  wavBuf.writeUInt32LE(sampleRate, 24);
  wavBuf.writeUInt32LE(sampleRate * 2, 28);
  wavBuf.writeUInt16LE(2, 32);
  wavBuf.writeUInt16LE(16, 34);
  wavBuf.write("data", 36, "ascii");
  wavBuf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    wavBuf.writeInt16LE(Math.round(s < 0 ? s * 32768 : s * 32767), 44 + i * 2);
  }
  await fs.writeFile(outWavPath, wavBuf);

  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-i",
    outWavPath,
    "-c:a",
    "libmp3lame",
    "-b:a",
    "192k",
    outMp3Path,
  ]);
}

/**
 * 1a. Primary Built-in Studio Voice (identical to islamicreelsupdated):
 * Microsoft Edge Neural Bulgarian Male Voice `bg-BG-BorislavNeural` (`--rate=-5% --pitch=-2Hz`)
 * mastered with Shure SM7B broadcast EQ + millisecond WordBoundary alignment.
 */
let edgeTtsModuleUnavailable = false;

async function synthesizeWithBorislavNeuralTts(
  spokenText: string,
  outMp3Path: string,
  voiceName = "bg-BG-BorislavNeural",
  preserveExactTimeline = true,
): Promise<{ engineLabel: string; nativeSpokenWords?: RawSpokenWordTiming[] }> {
  if (edgeTtsModuleUnavailable) {
    throw new Error("python3 edge_tts module is not installed in this environment");
  }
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
          "--rate=-2%",
          "--pitch=-1Hz",
          "--write-media",
          rawMp3,
          "--write-json",
          rawJson,
        ],
        { timeout: 30_000 },
      );
    } catch (firstErr: any) {
      const stderr1 = String(firstErr?.stderr || firstErr?.message || "");
      if (/No module named ['"]?edge_tts/i.test(stderr1)) {
        edgeTtsModuleUnavailable = true;
        throw new Error("python3 edge_tts module is not installed in this environment");
      }
      try {
        await execFileAsync(
          "python3",
          [
            "-m",
            "edge_tts",
            "--voice",
            voice,
            "--rate=-2%",
            "--pitch=-1Hz",
            "--file",
            txtFile,
            "--write-media",
            rawMp3,
          ],
          { timeout: 30_000 },
        );
      } catch (secondErr: any) {
        const stderr2 = String(secondErr?.stderr || secondErr?.message || "");
        if (/No module named ['"]?edge_tts/i.test(stderr2)) {
          edgeTtsModuleUnavailable = true;
        }
        throw secondErr;
      }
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

    // Omit silenceremove whenever WordBoundary timestamps are active so timeline offsets stay 0ms-accurate!
    const sm7bChain =
      preserveExactTimeline || Boolean(nativeSpokenWords)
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
  preserveExactTimeline = true,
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
    const afChain = preserveExactTimeline
      ? "highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.2,equalizer=f=3200:t=q:w=1.2:g=1.4"
      : "silenceremove=start_periods=1:start_silence=0.04:start_threshold=-45dB,highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.2,equalizer=f=3200:t=q:w=1.2:g=1.4";
    await execFileAsync("ffmpeg", [
      "-y",
      "-i",
      tmpRaw,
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
    let includeSpeechMetadata = true;
    let includeLanguageCode = true;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              buildGeminiBulgarianTtsRequestBody({
                model,
                text: chunkText,
                voiceName: voiceName || "Charon",
                includeLanguageCode,
                includeSpeechMetadata,
              }),
            ),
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
          if (
            res.status === 400 &&
            includeSpeechMetadata &&
            /speech[_\s]?metadata|Unknown name/i.test(apiMsg)
          ) {
            includeSpeechMetadata = false;
            continue;
          }
          if (
            res.status === 400 &&
            includeLanguageCode &&
            /language[_\s]?code/i.test(apiMsg)
          ) {
            includeLanguageCode = false;
            continue;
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
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 900));
            continue;
          }
          break;
        }

        const bufs = audioParts.map((p: any) => Buffer.from(p.inlineData.data, "base64"));
        const rawBuf = Buffer.concat(bufs);
        if (rawBuf.length < 800) {
          lastErr = `${model} върна твърде кратък аудио буфер`;
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 900));
            continue;
          }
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
          // Zero-latency SM7B EQ only; 5ms ZCR+RMS trimming happens downstream in trimAndCalibrateSpeechPcm
          await execFileAsync("ffmpeg", [
            "-y",
            ...inputArgs,
            "-af",
            "highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.0,equalizer=f=3200:t=q:w=1.2:g=1.3",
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

const SERVER_ELEVENLABS_BG_CANDIDATES: ReadonlyArray<Record<string, unknown>> = [
  {
    model_id: "eleven_turbo_v2_5",
    language_code: "bg",
    voice_settings: { stability: 0.55, similarity_boost: 0.8 },
  },
  {
    model_id: "eleven_multilingual_v2",
    previous_text:
      "Автокъща в град Варна, България представя този автомобил на чист книжовен български език.",
    voice_settings: { stability: 0.55, similarity_boost: 0.8 },
  },
];

async function synthesizeSingleElevenLabsServerChunk(params: {
  chunkText: string;
  apiKey: string;
  voiceId: string;
  outMp3Path: string;
}): Promise<{ engineLabel: string; nativeSpokenWords?: RawSpokenWordTiming[] }> {
  const chosenVoice = (params.voiceId || "pNInz6obpgDQGcFmaJgB").trim();
  let chunkBuf: Buffer | null = null;
  let chunkWords: RawSpokenWordTiming[] = [];

  for (const modelCfg of SERVER_ELEVENLABS_BG_CANDIDATES) {
    const wtRes = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(chosenVoice)}/with-timestamps`,
      {
        method: "POST",
        headers: {
          "xi-api-key": params.apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text: params.chunkText,
          ...modelCfg,
        }),
        signal: AbortSignal.timeout(45_000),
      },
    );

    if (wtRes.ok) {
      const wtJson: any = await wtRes.json().catch(() => null);
      if (wtJson?.audio_base64) {
        chunkBuf = Buffer.from(wtJson.audio_base64, "base64");
        if (wtJson.alignment) {
          chunkWords = parseElevenLabsCharacterAlignment(wtJson.alignment, 0);
        }
        break;
      }
    } else if (wtRes.status === 401 || wtRes.status === 403 || wtRes.status === 429) {
      const errJson: any = await wtRes.json().catch(() => null);
      const detail =
        errJson?.detail?.message || errJson?.detail || errJson?.message || `HTTP ${wtRes.status}`;
      throw new Error(`ElevenLabs TTS грешка: ${detail}`);
    }
  }

  if (!chunkBuf) {
    let lastDetail = "Неуспешен отговор от ElevenLabs.";
    for (const modelCfg of SERVER_ELEVENLABS_BG_CANDIDATES) {
      const res = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(chosenVoice)}`,
        {
          method: "POST",
          headers: {
            "xi-api-key": params.apiKey,
            "Content-Type": "application/json",
            Accept: "audio/mpeg",
          },
          body: JSON.stringify({
            text: params.chunkText,
            ...modelCfg,
          }),
          signal: AbortSignal.timeout(45_000),
        },
      );
      if (res.ok) {
        chunkBuf = Buffer.from(await res.arrayBuffer());
        break;
      }
      const errJson: any = await res.json().catch(() => null);
      lastDetail =
        errJson?.detail?.message || errJson?.detail || errJson?.message || `HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403 || res.status === 429) {
        throw new Error(`ElevenLabs TTS грешка: ${lastDetail}`);
      }
    }
    if (!chunkBuf) {
      throw new Error(`ElevenLabs TTS грешка: ${lastDetail}`);
    }
  }

  if (chunkBuf.length < 1000) {
    throw new Error("ElevenLabs не върна валиден аудио файл.");
  }

  const rawFile = `${params.outMp3Path}.raw.mp3`;
  await fs.writeFile(rawFile, chunkBuf);
  try {
    await execFileAsync("ffmpeg", [
      "-y",
      "-i",
      rawFile,
      "-af",
      "highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.2,equalizer=f=3200:t=q:w=1.2:g=1.4",
      "-ar",
      "44100",
      "-ac",
      "1",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "192k",
      params.outMp3Path,
    ]);
  } finally {
    await fs.unlink(rawFile).catch(() => {});
  }

  const voiceLabel = chosenVoice === "pNInz6obpgDQGcFmaJgB" ? "Adam" : chosenVoice.slice(0, 10);
  return {
    engineLabel: `ElevenLabs Multilingual v2 (${voiceLabel} • SM7B Master)`,
    nativeSpokenWords: chunkWords.length > 0 ? chunkWords : undefined,
  };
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
    let engineLabel = "";

    for (let idx = 0; idx < chunks.length; idx++) {
      const chunkFile = path.join(tmpDir, `chunk_${idx}.mp3`);
      const res = await synthesizeSingleElevenLabsServerChunk({
        chunkText: chunks[idx],
        apiKey,
        voiceId: chosenVoice,
        outMp3Path: chunkFile,
      });
      engineLabel = res.engineLabel;
      if (!res.nativeSpokenWords || res.nativeSpokenWords.length === 0) {
        hadAllNative = false;
      } else {
        for (const w of res.nativeSpokenWords) {
          mergedWords.push({
            word: w.word,
            start: Number((w.start + cumulativeSec).toFixed(3)),
            end: Number((w.end + cumulativeSec).toFixed(3)),
          });
        }
      }
      chunkFiles.push(chunkFile);
      cumulativeSec += await probeAudioDurationSec(chunkFile);
    }

    if (chunkFiles.length === 1) {
      await fs.copyFile(chunkFiles[0], outMp3Path);
    } else {
      const listFile = path.join(tmpDir, "list.txt");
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
        outMp3Path,
      ]);
    }

    return {
      engineLabel: engineLabel || "ElevenLabs Multilingual v2 (Adam • SM7B Master)",
      nativeSpokenWords: hadAllNative && mergedWords.length > 0 ? mergedWords : undefined,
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
  const spoken =
    buildSingleTextDisplayToSpokenMap(params.text).unifiedSpokenText ||
    normalizeBulgarianCarTextForTts(params.text);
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
          preserveExactTimeline,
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
  allowFallbackToFree?: boolean;
}): Promise<{
  timedSegments: ScriptSegment[];
  wordTimings: WordTiming[];
  totalDurationSec: number;
  engineUsedLabel: string;
  masterWavPath: string;
  masterPcm: Float32Array;
  sampleRate: number;
}> {
  const validSegments = params.segments.filter((s) => s.text && s.text.trim().length > 0);
  if (validSegments.length === 0) {
    throw new Error("Сценарият не съдържа текст за озвучаване.");
  }

  const displayMap = buildDisplayToSpokenMapForSegments(validSegments);
  if (displayMap.flatSpokenTokens.length === 0) {
    throw new Error("Сценарият не съдържа думи за озвучаване.");
  }

  const allowFallback = params.allowFallbackToFree !== false;
  const cleanGeminiKey = params.geminiApiKey?.trim() || "";
  const cleanElKey = params.elevenLabsApiKey?.trim() || "";
  const cleanCloudKey = params.googleCloudApiKey?.trim() || "";

  let effectiveEngine: TtsEngineType = params.engine;
  if (allowFallback) {
    if (effectiveEngine === "gemini_studio" && !cleanGeminiKey) {
      effectiveEngine = cleanElKey ? "elevenlabs" : "google_free";
    } else if (effectiveEngine === "elevenlabs" && !cleanElKey) {
      effectiveEngine = cleanGeminiKey ? "gemini_studio" : "google_free";
    } else if (effectiveEngine === "google_cloud" && !cleanCloudKey) {
      effectiveEngine = cleanGeminiKey ? "gemini_studio" : "google_free";
    }
  }

  const sampleRate = 44100;
  const masterWavPath = `${params.outputMasterMp3Path}.wav`;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_narration_"));

  try {
    interface ChunkWorkItem {
      spokenText: string;
      firstSpokenIdx: number;
      lastSpokenIdx: number;
      isLastChunkInSegment: boolean;
      isLastChunkOverall: boolean;
    }

    const workItems: ChunkWorkItem[] = [];
    if (effectiveEngine === "gemini_studio" || effectiveEngine === "elevenlabs") {
      const chunks = splitDisplayMapIntoSynthesisChunks(validSegments, displayMap, 280);
      for (const ch of chunks) {
        workItems.push({
          spokenText: ch.spokenText,
          firstSpokenIdx: ch.firstSpokenIdx,
          lastSpokenIdx: ch.lastSpokenIdx,
          isLastChunkInSegment: ch.isLastChunkInSegment,
          isLastChunkOverall: ch.isLastChunkOverall,
        });
      }
    } else {
      for (let sIdx = 0; sIdx < validSegments.length; sIdx++) {
        const segDisps = displayMap.displayTokens.filter((d) => d.segmentIndex === sIdx);
        if (segDisps.length === 0) continue;
        workItems.push({
          spokenText: displayMap.segmentSpokenTexts[sIdx],
          firstSpokenIdx: segDisps[0].firstSpokenIdx,
          lastSpokenIdx: segDisps[segDisps.length - 1].lastSpokenIdx,
          isLastChunkInSegment: true,
          isLastChunkOverall: false,
        });
      }
      if (workItems.length > 0) {
        workItems[workItems.length - 1].isLastChunkOverall = true;
      }
    }

    let engineUsedLabel = "Студиен БГ Глас — Борислав Neural (Като в IslamicReels)";
    const geminiModels =
      effectiveEngine === "gemini_studio" && cleanGeminiKey
        ? await resolveLatestGeminiModels(cleanGeminiKey, "tts")
        : [];

    interface TrimmedServerChunk {
      pcm: Float32Array;
      calibratedWords?: RawSpokenWordTiming[];
      firstSpokenIdx: number;
      lastSpokenIdx: number;
      isLastChunkInSegment: boolean;
      isLastChunkOverall: boolean;
    }

    let trimmedChunks: TrimmedServerChunk[] = [];
    let useUnifiedFallbackVoice = effectiveEngine === "google_free";

    const runSynthesisPass = async (): Promise<void> => {
      trimmedChunks = [];
      for (let idx = 0; idx < workItems.length; idx++) {
        const item = workItems[idx];
        const chunkMp3 = path.join(tmpDir, `chunk_${idx}.mp3`);
        let nativeWords: RawSpokenWordTiming[] | undefined;

        const synthesizeKeylessFallbackChunk = async () => {
          const res = await synthesizeDefaultKeylessBulgarianStudioVoice(
            item.spokenText,
            chunkMp3,
            params.googleCloudVoiceName,
            true,
          );
          engineUsedLabel = res.engineLabel;
          nativeWords = res.nativeSpokenWords;
        };

        const runPrimaryWithRetry = async (fn: () => Promise<void>): Promise<void> => {
          let lastErr: unknown;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              await fn();
              return;
            } catch (err) {
              lastErr = err;
              if (attempt === 0) {
                await new Promise((r) => setTimeout(r, 450));
              }
            }
          }
          throw lastErr;
        };

        if (useUnifiedFallbackVoice) {
          await synthesizeKeylessFallbackChunk();
        } else if (effectiveEngine === "elevenlabs") {
          if (!cleanElKey) {
            throw new Error(
              "Моля, поставете Вашия ELEVENLABS_API_KEY от IslamicReels под избора на глас.",
            );
          }
          try {
            await runPrimaryWithRetry(async () => {
              const elRes = await synthesizeSingleElevenLabsServerChunk({
                chunkText: item.spokenText,
                apiKey: cleanElKey,
                voiceId: params.elevenLabsVoiceId || "pNInz6obpgDQGcFmaJgB",
                outMp3Path: chunkMp3,
              });
              engineUsedLabel = elRes.engineLabel;
              nativeWords = elRes.nativeSpokenWords;
            });
          } catch (err) {
            if (!allowFallback) throw err;
            console.warn("[tts] ElevenLabs failed, switching ENTIRE video to BorislavNeural for single-voice consistency:", err);
            useUnifiedFallbackVoice = true;
            if (idx > 0) return runSynthesisPass();
            await synthesizeKeylessFallbackChunk();
          }
        } else if (effectiveEngine === "gemini_studio") {
          if (!cleanGeminiKey) {
            throw new Error(
              "Моля, поставете Вашия GEMINI_API_KEY от IslamicReels (aistudio.google.com) под избора на глас.",
            );
          }
          try {
            await runPrimaryWithRetry(async () => {
              engineUsedLabel = await synthesizeGeminiServerChunk(
                item.spokenText,
                cleanGeminiKey,
                params.geminiVoiceName || "Charon",
                geminiModels,
                chunkMp3,
              );
            });
          } catch (err) {
            if (!allowFallback) throw err;
            console.warn("[tts] Gemini Studio failed, switching ENTIRE video to BorislavNeural for single-voice consistency:", err);
            useUnifiedFallbackVoice = true;
            if (idx > 0) return runSynthesisPass();
            await synthesizeKeylessFallbackChunk();
          }
        } else if (effectiveEngine === "google_cloud") {
          if (!cleanCloudKey) {
            throw new Error("Моля, поставете Вашия Google Cloud Text-to-Speech API ключ.");
          }
          try {
            await runPrimaryWithRetry(async () => {
              await synthesizeWithGoogleCloudTts(
                item.spokenText,
                cleanCloudKey,
                params.googleCloudVoiceName || "bg-BG-Standard-A",
                chunkMp3,
                true,
              );
              engineUsedLabel = `Google Cloud TTS (${params.googleCloudVoiceName || "bg-BG-Standard-A"})`;
            });
          } catch (err) {
            if (!allowFallback) throw err;
            console.warn("[tts] Google Cloud failed, switching ENTIRE video to BorislavNeural for single-voice consistency:", err);
            useUnifiedFallbackVoice = true;
            if (idx > 0) return runSynthesisPass();
            await synthesizeKeylessFallbackChunk();
          }
        } else {
          await synthesizeKeylessFallbackChunk();
        }

        const rawPcm = await decodeAudioFileToFloat32Mono44k(chunkMp3);
        const expectedSlice = displayMap.flatSpokenTokens.slice(
          item.firstSpokenIdx,
          item.lastSpokenIdx + 1,
        );
        const hasNative =
          Boolean(nativeWords) &&
          nativeWords!.length >= Math.max(2, Math.floor(expectedSlice.length * 0.65));

        const trimmed = trimAndCalibrateSpeechPcm({
          pcm: rawPcm,
          sampleRate,
          nativeSpokenWords: hasNative ? nativeWords : undefined,
          leadPadSec: 0.025,
          tailPadSec: 0.055,
        });

        trimmedChunks.push({
          pcm: trimmed.pcm,
          calibratedWords: hasNative ? trimmed.calibratedNativeWords : undefined,
          firstSpokenIdx: item.firstSpokenIdx,
          lastSpokenIdx: item.lastSpokenIdx,
          isLastChunkInSegment: item.isLastChunkInSegment,
          isLastChunkOverall: item.isLastChunkOverall,
        });
      }
    };

    await runSynthesisPass();

    // Sample-accurate PCM concatenation at 44.1 kHz (0.11s intra-segment, 0.18s inter-segment, 0.15s crisp outro settle)
    const intraGapSamples = Math.round(0.11 * sampleRate);
    const interGapSamples = Math.round(0.18 * sampleRate);
    const finalSettleSamples = Math.round(0.15 * sampleRate);

    let totalSamples = 0;
    for (const tc of trimmedChunks) {
      totalSamples += tc.pcm.length;
      totalSamples += tc.isLastChunkOverall
        ? finalSettleSamples
        : tc.isLastChunkInSegment
          ? interGapSamples
          : intraGapSamples;
    }

    const masterPcm = new Float32Array(Math.max(1, totalSamples));
    const stitchedSpokenTimings: RawSpokenWordTiming[] = [];

    let cursorSample = 0;
    for (const tc of trimmedChunks) {
      const chunkStartSec = cursorSample / sampleRate;
      const chunkDurSec = tc.pcm.length / sampleRate;
      masterPcm.set(tc.pcm, cursorSample);

      const expectedSlice = displayMap.flatSpokenTokens.slice(
        tc.firstSpokenIdx,
        tc.lastSpokenIdx + 1,
      );
      let localSpoken: RawSpokenWordTiming[];
      if (tc.calibratedWords && tc.calibratedWords.length > 0) {
        localSpoken = alignExternalSpokenTimingsToExpected(
          tc.calibratedWords,
          expectedSlice,
          chunkDurSec,
        );
      } else {
        const neuralSpoken = await alignSpokenTokensWithNeuralCtc({
          pcm: tc.pcm,
          sampleRate,
          spokenTokens: expectedSlice,
        });
        localSpoken =
          neuralSpoken && neuralSpoken.length === expectedSlice.length
            ? neuralSpoken
            : alignAcousticPcmToSpokenTokens(tc.pcm, sampleRate, expectedSlice);
      }

      for (const w of localSpoken) {
        stitchedSpokenTimings.push({
          word: w.word,
          start: Number((chunkStartSec + w.start).toFixed(3)),
          end: Number((chunkStartSec + w.end).toFixed(3)),
        });
      }

      const gapSamples = tc.isLastChunkOverall
        ? finalSettleSamples
        : tc.isLastChunkInSegment
          ? interGapSamples
          : intraGapSamples;
      cursorSample += tc.pcm.length + gapSamples;
    }

    const normalizedMaster = normalizePcmBroadcastLinear(masterPcm);
    await writeWavAndMp3Master({
      pcm: normalizedMaster,
      sampleRate,
      outWavPath: masterWavPath,
      outMp3Path: params.outputMasterMp3Path,
    });

    const totalDurationSec = Number((normalizedMaster.length / sampleRate).toFixed(3));
    const projected = projectSpokenTimingsToDisplaySegments({
      segments: validSegments,
      displayMap,
      spokenTimings: stitchedSpokenTimings,
      isExternalNative: false,
      totalAudioDurSec: totalDurationSec,
    });

    if (projected.timedSegments.length > 0) {
      const lastSeg = projected.timedSegments[projected.timedSegments.length - 1];
      lastSeg.endSec = totalDurationSec;
      lastSeg.durationSec = Number(Math.max(0.25, totalDurationSec - (lastSeg.startSec || 0)).toFixed(3));
    }

    return {
      timedSegments: projected.timedSegments,
      wordTimings: projected.wordTimings,
      totalDurationSec,
      engineUsedLabel,
      masterWavPath,
      masterPcm: normalizedMaster,
      sampleRate,
    };
  } catch (err) {
    await fs.unlink(masterWavPath).catch(() => {});
    await fs.unlink(params.outputMasterMp3Path).catch(() => {});
    throw err;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
