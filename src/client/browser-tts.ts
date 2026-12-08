import { PATH_MAP, TtsSession } from "@mintplex-labs/piper-tts-web";
import { normalizeBulgarianCarTextForStudioTts } from "../shared/bulgarian-tts-normalizer";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver";
import type { ScriptSegment, TtsEngineType } from "../shared/types";

// Register offline WASM backup Bulgarian neural voice (Dimitar) from huggingface.co/rhasspy/piper-voices
const BG_PIPER_VOICE_ID = "bg_BG-dimitar-medium";
(PATH_MAP as Record<string, string>)[BG_PIPER_VOICE_ID] =
  "../../../../rhasspy/piper-voices/resolve/main/bg/bg_BG/dimitar/medium/bg_BG-dimitar-medium.onnx";

export function normalizeBulgarianTextKey(rawText: string): string {
  return String(rawText || "")
    .trim()
    .replace(/\s+/g, " ");
}

export function normalizeSpokenBulgarianForBrowserTts(rawText: string): string {
  return normalizeBulgarianCarTextForStudioTts(rawText);
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8Array(b64Input: string): Uint8Array {
  const b64 = b64Input.includes(",") ? b64Input.split(",")[1] : b64Input;
  const bin = atob(b64.trim());
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function dataUrlToArrayBuffer(dataUrl: string): ArrayBuffer {
  const bytes = base64ToUint8Array(dataUrl);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function rawPcm16ToWavArrayBuffer(rawPcmBytes: Uint8Array, sampleRate = 24000): ArrayBuffer {
  const alignedLen = rawPcmBytes.byteLength & ~1;
  const pcmBytes =
    alignedLen === rawPcmBytes.byteLength ? rawPcmBytes : rawPcmBytes.subarray(0, alignedLen);
  const wav = new ArrayBuffer(44 + alignedLen);
  const view = new DataView(wav);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + alignedLen, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, alignedLen, true);
  new Uint8Array(wav, 44).set(pcmBytes);
  return wav;
}

function readWavDurationFast(ab: ArrayBuffer): number | null {
  if (ab.byteLength < 44) return null;
  const view = new DataView(ab);
  if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) {
    return null;
  }
  const byteRate = view.getUint32(28, true);
  const dataBytes = view.getUint32(40, true) || ab.byteLength - 44;
  if (byteRate > 0 && dataBytes > 0) {
    return Number((dataBytes / byteRate).toFixed(2));
  }
  return null;
}

let piperSessionPromise: Promise<TtsSession> | null = null;
const memorySynthesisCache = new Map<
  string,
  { arrayBuffer: ArrayBuffer; mime: string; label: string; durationSec: number }
>();

async function getBulgarianPiperSession(): Promise<TtsSession> {
  if (!piperSessionPromise) {
    piperSessionPromise = TtsSession.create({
      voiceId: BG_PIPER_VOICE_ID as any,
      wasmPaths: {
        onnxWasm: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/",
        piperData:
          "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.data",
        piperWasm:
          "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.wasm",
      },
    }).catch((err) => {
      piperSessionPromise = null;
      throw err;
    });
  }
  return piperSessionPromise;
}

/**
 * Live Dynamic Cloud BorislavNeural Synthesizer for Browser Static Mode (Zero API key!):
 * Synthesizes any custom edited Bulgarian sentence or newly imported car listing
 * using the exact same `bg-BG-BorislavNeural` (`rate=-5%`, `pitch=-2Hz`) studio voice as `islamicreelsupdated`.
 */
async function callLiveCloudBorislavNeuralInBrowser(
  spokenText: string,
  femaleVoice = false,
): Promise<{ mp3Buffer: ArrayBuffer; durationSec: number; label: string } | null> {
  const voiceOption = femaleVoice
    ? "bg-BG-KalinaNeural - bg-BG (Female)"
    : "bg-BG-BorislavNeural - bg-BG (Male)";
  const label = femaleVoice
    ? "Студиен БГ Глас — Калина Neural (Без ключ)"
    : "Студиен БГ Глас — Борислав Neural (Като в IslamicReels)";
  const cacheKey = `borislav_live::${voiceOption}::${spokenText}`;
  const cached = memorySynthesisCache.get(cacheKey);
  if (cached) {
    return { mp3Buffer: cached.arrayBuffer, durationSec: cached.durationSec, label: cached.label };
  }

  const base = "https://innoai-edge-tts-text-to-speech.hf.space";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18_000);
  try {
    const postRes = await fetch(`${base}/gradio_api/call/tts_interface`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        data: [spokenText, voiceOption, -5, -2],
      }),
    });
    if (!postRes.ok) return null;
    const { event_id } = await postRes.json();
    if (!event_id) return null;

    const sseRes = await fetch(`${base}/gradio_api/call/tts_interface/${event_id}`, {
      signal: controller.signal,
    });
    if (!sseRes.ok) return null;
    const sseTxt = await sseRes.text();
    const dataLine = sseTxt.split("\n").find((l) => l.startsWith("data: "));
    if (!dataLine) return null;

    const arr = JSON.parse(dataLine.slice(6));
    const audioUrl =
      arr?.[0]?.url || (arr?.[0]?.path ? `${base}/gradio_api/file=${arr[0].path}` : null);
    if (!audioUrl) return null;

    const mp3Res = await fetch(audioUrl, { signal: controller.signal });
    if (!mp3Res.ok) return null;
    const mp3Buffer = await mp3Res.arrayBuffer();
    if (mp3Buffer.byteLength < 800) return null;

    const durationSec = await measureAudioArrayBufferDuration(mp3Buffer);
    memorySynthesisCache.set(cacheKey, {
      arrayBuffer: mp3Buffer,
      mime: "audio/mpeg",
      label,
      durationSec,
    });
    return { mp3Buffer, durationSec, label };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calls Google AI Studio (Gemini) TTS using dynamically discovered models
 * (`gemini-3.8-flash-tts` -> `gemini-2.5-flash-preview-tts` -> `gemini-2.5-pro-preview-tts`).
 */
async function callGoogleAiStudioGeminiTts(params: {
  spokenText: string;
  apiKey: string;
  voiceName?: string;
}): Promise<{ wavBuffer: ArrayBuffer; modelUsed: string; voiceUsed: string; durationSec: number }> {
  const apiKey = String(params.apiKey || "").trim();
  if (!apiKey || apiKey.includes("••••")) {
    throw new Error(
      "Моля, поставете Вашия Google AI Studio (Gemini) API ключ (AIzaSy...) в полето под избора на глас.",
    );
  }

  const voice = params.voiceName?.trim() || "Charon";
  const cacheKey = `gemini_studio::${voice}::${params.spokenText}`;
  const cached = memorySynthesisCache.get(cacheKey);
  if (cached) {
    return {
      wavBuffer: cached.arrayBuffer,
      modelUsed: cached.label,
      voiceUsed: voice,
      durationSec: cached.durationSec,
    };
  }

  const ttsModels = await resolveLatestGeminiModels(apiKey, "tts");
  let lastErrorDetail = "Няма отговор от Google AI Studio TTS.";

  for (const model of ttsModels) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 50_000);
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify({
              contents: [{ parts: [{ text: params.spokenText }] }],
              generationConfig: {
                responseModalities: ["AUDIO"],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName: voice },
                  },
                },
              },
            }),
          },
        );

        if (!res.ok) {
          const errJson = await res.json().catch(() => null);
          const apiMsg = errJson?.error?.message || `HTTP ${res.status}`;
          lastErrorDetail = `${model}: ${apiMsg}`;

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

        const json = await res.json();
        const inline = json?.candidates?.[0]?.content?.parts?.find(
          (p: any) => p?.inlineData?.data,
        )?.inlineData;

        if (!inline?.data) {
          lastErrorDetail = `${model} не върна аудио поток.`;
          break;
        }

        const rawBytes = base64ToUint8Array(inline.data);
        if (rawBytes.byteLength < 1000) {
          lastErrorDetail = `${model} върна твърде кратък аудио буфер.`;
          break;
        }

        const mime = String(inline.mimeType || "").toLowerCase();
        const rateMatch = mime.match(/rate=(\d+)/);
        const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
        const isRawPcm =
          mime.includes("l16") ||
          mime.includes("pcm") ||
          !(
            rawBytes[0] === 0x52 &&
            rawBytes[1] === 0x49 &&
            rawBytes[2] === 0x46 &&
            rawBytes[3] === 0x46
          );

        const wavBuffer = isRawPcm
          ? rawPcm16ToWavArrayBuffer(rawBytes, sampleRate)
          : (rawBytes.buffer.slice(
              rawBytes.byteOffset,
              rawBytes.byteOffset + rawBytes.byteLength,
            ) as ArrayBuffer);

        const durationSec =
          readWavDurationFast(wavBuffer) || (await measureAudioArrayBufferDuration(wavBuffer));
        const label = `Google AI Studio TTS (${model} • ${voice})`;
        memorySynthesisCache.set(cacheKey, {
          arrayBuffer: wavBuffer,
          mime: "audio/wav",
          label,
          durationSec,
        });

        return {
          wavBuffer,
          modelUsed: model,
          voiceUsed: voice,
          durationSec,
        };
      } catch (err: any) {
        if (
          err instanceof Error &&
          (err.message.includes("Невалиден Google AI Studio") ||
            err.message.includes("отказа достъп"))
        ) {
          throw err;
        }
        lastErrorDetail = err?.message || String(err);
        break;
      } finally {
        clearTimeout(timer);
      }
    }
  }

  throw new Error(
    `Google AI Studio TTS грешка: ${lastErrorDetail}. Проверете API ключа или квотата си в aistudio.google.com.`,
  );
}

export function estimatePhoneticTextWeight(text: string): number {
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

export function detectSilenceAlignedSegmentWindows(
  pcmData: Float32Array,
  sampleRate: number,
  segmentSpokenTexts: string[],
): Array<{ startSec: number; endSec: number }> {
  const totalDur = pcmData.length / Math.max(1, sampleRate);
  const n = segmentSpokenTexts.length;
  if (n <= 1) {
    return [{ startSec: 0, endSec: Number(totalDur.toFixed(3)) }];
  }

  const weights = segmentSpokenTexts.map(estimatePhoneticTextWeight);
  const sumW = weights.reduce((a, b) => a + b, 0) || 1;

  const hopSamples = Math.max(1, Math.floor(sampleRate * 0.02));
  const winSamples = Math.max(hopSamples, Math.floor(sampleRate * 0.07));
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
  let cumWeight = 0;

  for (let k = 1; k < n; k++) {
    cumWeight += weights[k - 1];
    const expectedSec = (cumWeight / sumW) * totalDur;

    const prevBound = boundaries[k - 1];
    const minAllowed = prevBound + minSegDur;
    const maxAllowed = totalDur - (n - k) * minSegDur;

    if (maxAllowed <= minAllowed + 0.05) {
      boundaries.push(Number(Math.max(minAllowed, expectedSec).toFixed(3)));
      continue;
    }

    const searchRadius = Math.min(2.4, totalDur * 0.16);
    const searchStartSec = Math.max(minAllowed, expectedSec - searchRadius);
    const searchEndSec = Math.min(maxAllowed, expectedSec + searchRadius);

    const startFrame = Math.max(0, Math.floor((searchStartSec * sampleRate) / hopSamples));
    const endFrame = Math.min(
      numFrames - 1,
      Math.ceil((searchEndSec * sampleRate) / hopSamples),
    );

    let bestSec = Math.min(maxAllowed, Math.max(minAllowed, expectedSec));
    let bestCost = Number.POSITIVE_INFINITY;

    for (let f = startFrame; f <= endFrame; f++) {
      const tSec = (f * hopSamples + winSamples * 0.5) / sampleRate;
      const normRms = rmsFrames[f] / maxRms;
      const distPenalty = 0.08 * Math.abs(tSec - expectedSec);
      const cost = normRms + distPenalty;
      if (cost < bestCost) {
        bestCost = cost;
        bestSec = tSec;
      }
    }

    boundaries.push(Number(bestSec.toFixed(3)));
  }

  boundaries.push(Number(totalDur.toFixed(3)));

  const windows: Array<{ startSec: number; endSec: number }> = [];
  for (let i = 0; i < n; i++) {
    windows.push({
      startSec: boundaries[i],
      endSec: boundaries[i + 1],
    });
  }
  return windows;
}

export async function synthesizeUnifiedGeminiStudioBrowserAudio(params: {
  segments: ScriptSegment[];
  geminiKey: string;
  geminiVoiceName?: string;
  audioCtx: AudioContext;
}): Promise<{
  masterBuffer: AudioBuffer;
  segmentWindows: Array<{ startSec: number; endSec: number }>;
  engineLabel: string;
}> {
  const spokenSegments = params.segments.map((s) =>
    normalizeSpokenBulgarianForBrowserTts(s.text),
  );
  const unifiedSpoken = spokenSegments.filter(Boolean).join("\n\n");
  if (!unifiedSpoken) {
    throw new Error("Сценарият не съдържа текст за озвучаване.");
  }

  const gemRes = await callGoogleAiStudioGeminiTts({
    spokenText: unifiedSpoken,
    apiKey: params.geminiKey,
    voiceName: params.geminiVoiceName,
  });

  const masterBuffer = await params.audioCtx.decodeAudioData(gemRes.wavBuffer.slice(0));
  const pcmData = masterBuffer.getChannelData(0);
  const segmentWindows = detectSilenceAlignedSegmentWindows(
    pcmData,
    masterBuffer.sampleRate,
    spokenSegments,
  );

  return {
    masterBuffer,
    segmentWindows,
    engineLabel: `Google AI Studio TTS (${gemRes.modelUsed} • ${gemRes.voiceUsed})`,
  };
}

export interface BrowserTtsAudioResult {
  arrayBuffer: ArrayBuffer;
  audioDataUrl: string;
  engineLabel: string;
  durationSec: number;
}

export async function synthesizeBrowserBulgarianAudio(params: {
  text: string;
  engine: TtsEngineType;
  prebundledTtsMap?: Record<string, string>;
  googleCloudKey?: string;
  geminiKey?: string;
  geminiVoiceName?: string;
}): Promise<BrowserTtsAudioResult> {
  const normKey = normalizeBulgarianTextKey(params.text);
  const spoken = normalizeSpokenBulgarianForBrowserTts(params.text);
  if (!spoken) {
    throw new Error("Празен текст за озвучаване.");
  }

  // 1. Google AI Studio (Gemini) TTS — dynamically resolves gemini-3.8-flash-tts / active TTS model
  if (params.engine === "gemini_studio") {
    const gem = await callGoogleAiStudioGeminiTts({
      spokenText: spoken,
      apiKey: params.geminiKey || "",
      voiceName: params.geminiVoiceName,
    });
    return {
      arrayBuffer: gem.wavBuffer,
      audioDataUrl: `data:audio/wav;base64,${arrayBufferToBase64(gem.wavBuffer)}`,
      engineLabel: `Google AI Studio TTS (${gem.modelUsed} • ${gem.voiceUsed})`,
      durationSec: gem.durationSec,
    };
  }

  // 2. Google Cloud Text-to-Speech API
  if (params.engine === "google_cloud") {
    const cloudKey = String(params.googleCloudKey || "").trim();
    if (!cloudKey || cloudKey.includes("••••")) {
      throw new Error("Моля, поставете Вашия Google Cloud Text-to-Speech API ключ.");
    }
    const cacheKey = `google_cloud::${spoken}`;
    const mem = memorySynthesisCache.get(cacheKey);
    if (mem) {
      return {
        arrayBuffer: mem.arrayBuffer,
        audioDataUrl: `data:${mem.mime};base64,${arrayBufferToBase64(mem.arrayBuffer)}`,
        engineLabel: mem.label,
        durationSec: mem.durationSec,
      };
    }

    const res = await fetch(
      `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(cloudKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          input: { text: spoken },
          voice: { languageCode: "bg-BG", name: "bg-BG-Standard-A" },
          audioConfig: { audioEncoding: "MP3", speakingRate: 1.05 },
        }),
      },
    );
    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      throw new Error(
        `Google Cloud TTS грешка: ${errJson?.error?.message || `HTTP ${res.status}`}`,
      );
    }
    const json = await res.json();
    if (!json?.audioContent) {
      throw new Error("Google Cloud TTS не върна аудио съдържание.");
    }
    const mp3Ab = dataUrlToArrayBuffer(json.audioContent);
    const dur = await measureAudioArrayBufferDuration(mp3Ab);
    const label = "Google Cloud TTS (bg-BG)";
    memorySynthesisCache.set(cacheKey, {
      arrayBuffer: mp3Ab,
      mime: "audio/mpeg",
      label,
      durationSec: dur,
    });
    return {
      arrayBuffer: mp3Ab,
      audioDataUrl: `data:audio/mpeg;base64,${json.audioContent}`,
      engineLabel: label,
      durationSec: dur,
    };
  }

  // 3a. Built-in Studio Voice (`bg-BG-BorislavNeural`, same as IslamicReels):
  // Instant 0ms pre-mastered BorislavNeural MP3 if text matches preset
  if (params.prebundledTtsMap?.[normKey]) {
    const dataUrl = params.prebundledTtsMap[normKey];
    const ab = dataUrlToArrayBuffer(dataUrl);
    const dur = await measureAudioArrayBufferDuration(ab);
    return {
      arrayBuffer: ab,
      audioDataUrl: dataUrl,
      engineLabel: "Студиен БГ Глас — Борислав Neural (Като в IslamicReels)",
      durationSec: dur,
    };
  }

  // 3b. Live Dynamic Cloud `bg-BG-BorislavNeural` (`rate=-5%`, `pitch=-2Hz`) for ANY custom edited text or imported car (Zero API Key!)
  const liveBorislav = await callLiveCloudBorislavNeuralInBrowser(spoken, false);
  if (liveBorislav) {
    return {
      arrayBuffer: liveBorislav.mp3Buffer,
      audioDataUrl: `data:audio/mpeg;base64,${arrayBufferToBase64(liveBorislav.mp3Buffer)}`,
      engineLabel: liveBorislav.label,
      durationSec: liveBorislav.durationSec,
    };
  }

  // 4. Offline In-Browser WebAssembly Bulgarian Neural Backup (`bg_BG-dimitar-medium` via Piper ONNX)
  const cacheKey = `piper_bg::${spoken}`;
  const mem = memorySynthesisCache.get(cacheKey);
  if (mem) {
    return {
      arrayBuffer: mem.arrayBuffer,
      audioDataUrl: `data:${mem.mime};base64,${arrayBufferToBase64(mem.arrayBuffer)}`,
      engineLabel: mem.label,
      durationSec: mem.durationSec,
    };
  }

  const session = await getBulgarianPiperSession();
  const wavBlob = await session.predict(spoken);
  const wavAb = await wavBlob.arrayBuffer();
  const label = "Български Невронен TTS (Офлайн резервен — Dimitar)";
  const dur = readWavDurationFast(wavAb) || (await measureAudioArrayBufferDuration(wavAb));
  memorySynthesisCache.set(cacheKey, {
    arrayBuffer: wavAb,
    mime: "audio/wav",
    label,
    durationSec: dur,
  });

  return {
    arrayBuffer: wavAb,
    audioDataUrl: `data:audio/wav;base64,${arrayBufferToBase64(wavAb)}`,
    engineLabel: label,
    durationSec: dur,
  };
}

async function measureAudioArrayBufferDuration(ab: ArrayBuffer): Promise<number> {
  const fastWav = readWavDurationFast(ab);
  if (fastWav !== null) return fastWav;
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(ab.slice(0));
    return Number(decoded.duration.toFixed(2));
  } catch {
    return 3.5;
  } finally {
    await ctx.close().catch(() => {});
  }
}
