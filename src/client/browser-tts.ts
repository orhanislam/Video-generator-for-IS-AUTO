import {
  alignAcousticPcmToSpokenTokens,
  alignExternalSpokenTimingsToExpected,
  buildDisplayToSpokenMapForSegments,
  buildSingleTextDisplayToSpokenMap,
  parseElevenLabsCharacterAlignment,
  projectSpokenTimingsToDisplaySegments,
  splitDisplayMapIntoSynthesisChunks,
  trimAndCalibrateSpeechPcm,
  type PrebundledTtsEntry,
  type RawSpokenWordTiming,
} from "../shared/acoustic-subtitle-aligner";
import {
  normalizeBulgarianCarTextForStudioTts,
  splitSpokenTextForGeminiTts,
} from "../shared/bulgarian-tts-normalizer";
import type { AiVoiceChoice } from "../shared/clip-director-engine";
import {
  buildGeminiBulgarianTtsRequestBody,
  resolveLatestGeminiModels,
} from "../shared/gemini-model-resolver";
import {
  alignSpokenTokensWithNeuralCtc,
  isLowMemoryMobileBrowser,
} from "../shared/neural-ctc-forced-aligner";
import type { ScriptSegment, TtsEngineType, WordTiming } from "../shared/types";
import {
  createGestureFreeAudioBuffer,
  decodeAudioBufferGestureFree,
} from "./ios-background-keepalive";
import {
  buildNarrationCacheKey,
  loadCachedNarration,
  saveCachedNarration,
} from "./tts-narration-cache";

// Offline WASM backup Bulgarian neural voice (Dimitar) from huggingface.co/rhasspy/piper-voices (lazy-loaded on demand)
const BG_PIPER_VOICE_ID = "bg_BG-dimitar-medium";

// Default ElevenLabs Multilingual v2 voice from islamicreelsupdated ("Adam" — deep realistic studio male)
export const DEFAULT_ELEVENLABS_VOICE_ID = "pNInz6obpgDQGcFmaJgB";

export function normalizeBulgarianTextKey(rawText: string): string {
  return String(rawText || "")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Checks whether `rawText` can be resolved 100% from `prebundledTtsMap` (either as a direct single key
 * or an exact concatenation of >=2 prebundled segment keys with zero leftover words).
 */
export function canResolveTextFromPrebundledMap(
  rawText: string,
  prebundledTtsMap?: Record<string, PrebundledTtsEntry>,
): boolean {
  if (!prebundledTtsMap) return false;
  const normKey = normalizeBulgarianTextKey(rawText);
  if (!normKey) return false;
  if (prebundledTtsMap[normKey]) return true;

  const keysByLen = Object.keys(prebundledTtsMap)
    .filter((k) => k.length >= 12 && normKey.includes(k))
    .sort((a, b) => b.length - a.length);
  if (keysByLen.length < 2) return false;

  let remaining = normKey;
  let matched = 0;
  let safety = 0;
  while (remaining.length > 0 && safety++ < 24) {
    const hit = keysByLen.find((k) => remaining.startsWith(k));
    if (!hit) break;
    matched++;
    remaining = remaining.slice(hit.length).trim();
  }
  return remaining.length === 0 && matched >= 2;
}

export function normalizeSpokenBulgarianForBrowserTts(rawText: string): string {
  return buildSingleTextDisplayToSpokenMap(rawText).unifiedSpokenText || normalizeBulgarianCarTextForStudioTts(rawText);
}

export async function resampleAudioBufferMono(
  buf: AudioBuffer,
  targetRate: number,
): Promise<Float32Array> {
  if (buf.sampleRate === targetRate || typeof OfflineAudioContext === "undefined") {
    return buf.getChannelData(0).slice();
  }
  const targetLen = Math.max(1, Math.ceil(buf.duration * targetRate));
  const offCtx = new OfflineAudioContext(1, targetLen, targetRate);
  const src = offCtx.createBufferSource();
  src.buffer = buf;
  src.connect(offCtx.destination);
  src.start(0);
  const rendered = await offCtx.startRendering();
  return rendered.getChannelData(0).slice();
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

function floatMonoToWavArrayBuffer(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const pcmBytes = new Uint8Array(samples.length * 2);
  const view = new DataView(pcmBytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return rawPcm16ToWavArrayBuffer(pcmBytes, sampleRate);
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

/**
 * WebAudio Shure SM7B Broadcast Mastering Chain (1:1 port of islamicreelsupdated/src/lib/gemini-tts.ts):
 * - 65 Hz Highpass (removes sub-bass rumble)
 * - 125 Hz Peaking +2.2 dB (deep studio radio chest warmth)
 * - 3200 Hz Peaking +1.4 dB (crisp broadcast articulation)
 * - Gentle broadcast leveling + optional trim + -1.0 dBTP normalization
 */
async function masterAudioArrayBufferWithShureSm7b(
  rawArrayBuffer: ArrayBuffer,
  options?: { skipTrim?: boolean; skipCompressor?: boolean },
): Promise<{
  wavBuffer: ArrayBuffer;
  durationSec: number;
  trimStartSec: number;
}> {
  if (typeof OfflineAudioContext === "undefined") {
    const dur = readWavDurationFast(rawArrayBuffer) || 3.5;
    return { wavBuffer: rawArrayBuffer, durationSec: dur, trimStartSec: 0 };
  }

  const decoded = await decodeAudioBufferGestureFree(rawArrayBuffer);

  const targetRate = Math.max(24000, Math.min(44100, decoded.sampleRate || 24000));
  const lengthSamples = Math.max(1, Math.ceil(decoded.duration * targetRate));
  const offline = new OfflineAudioContext(1, lengthSamples, targetRate);

  const src = offline.createBufferSource();
  src.buffer = decoded;

  const hp = offline.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 65;
  hp.Q.value = 0.707;

  const lowWarmth = offline.createBiquadFilter();
  lowWarmth.type = "peaking";
  lowWarmth.frequency.value = 125;
  lowWarmth.Q.value = 1.0;
  lowWarmth.gain.value = 2.2;

  const presence = offline.createBiquadFilter();
  presence.type = "peaking";
  presence.frequency.value = 3200;
  presence.Q.value = 1.2;
  presence.gain.value = 1.4;

  src.connect(hp);
  hp.connect(lowWarmth);
  lowWarmth.connect(presence);

  if (options?.skipCompressor) {
    // 1:1 exact match with scripts/build-static-tts-pack.ts (`sm7bEqOnly`) so live & prebundled Borislav share identical timbre
    presence.connect(offline.destination);
  } else {
    const comp = offline.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 12;
    comp.ratio.value = 2.4;
    comp.attack.value = 0.005;
    comp.release.value = 0.12;
    presence.connect(comp);
    comp.connect(offline.destination);
  }
  src.start(0);

  const rendered = await offline.startRendering();
  const ch = rendered.getChannelData(0);

  let trimmed = ch;
  let trimStartSec = 0;

  if (!options?.skipTrim) {
    let rawPeak = 0.001;
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]);
      if (a > rawPeak) rawPeak = a;
    }

    const thresh = Math.max(0.0012, Math.min(0.004, rawPeak * 0.0045));
    const leadMargin = Math.floor(targetRate * 0.03);
    const tailMargin = Math.floor(targetRate * 0.065);
    let firstActive = 0;
    while (firstActive < ch.length && Math.abs(ch[firstActive]) < thresh) firstActive++;
    let lastActive = ch.length - 1;
    while (lastActive > firstActive && Math.abs(ch[lastActive]) < thresh) lastActive--;

    const trimStart = Math.max(0, firstActive - leadMargin);
    const trimEnd = Math.min(ch.length, lastActive + tailMargin);
    const didTrim = trimEnd > trimStart + Math.floor(targetRate * 0.15);
    trimmed = didTrim ? ch.subarray(trimStart, trimEnd) : ch;
    trimStartSec = didTrim ? Number((trimStart / targetRate).toFixed(4)) : 0;
  }

  // Normalize peak to -1.0 dBTP (0.891) for rich broadcast loudness
  let peak = 0.001;
  for (let i = 0; i < trimmed.length; i++) {
    const a = Math.abs(trimmed[i]);
    if (a > peak) peak = a;
  }
  const maxGain = options?.skipCompressor ? 1.85 : 2.6;
  const gain = Math.min(maxGain, 0.891 / peak);
  const normalized = new Float32Array(trimmed.length);
  for (let i = 0; i < trimmed.length; i++) {
    normalized[i] = trimmed[i] * gain;
  }

  const wavBuffer = floatMonoToWavArrayBuffer(normalized, targetRate);
  const durationSec = Number((normalized.length / targetRate).toFixed(2));
  return { wavBuffer, durationSec, trimStartSec };
}

let piperSessionPromise: Promise<{ predict: (text: string) => Promise<Blob> }> | null = null;
const MAX_MEMORY_SYNTHESIS_CACHE_ENTRIES = 24;
type MemorySynthesisCacheEntry = {
  arrayBuffer: ArrayBuffer;
  mime: string;
  label: string;
  durationSec: number;
  nativeSpokenWords?: RawSpokenWordTiming[];
};
const memorySynthesisCache = new Map<string, MemorySynthesisCacheEntry>();

function getMemorySynthesisCache(key: string): MemorySynthesisCacheEntry | undefined {
  const hit = memorySynthesisCache.get(key);
  if (!hit) return undefined;
  // Refresh LRU recency
  memorySynthesisCache.delete(key);
  memorySynthesisCache.set(key, hit);
  return hit;
}

function setMemorySynthesisCache(key: string, entry: MemorySynthesisCacheEntry): void {
  memorySynthesisCache.delete(key);
  memorySynthesisCache.set(key, entry);
  while (memorySynthesisCache.size > MAX_MEMORY_SYNTHESIS_CACHE_ENTRIES) {
    const oldestKey = memorySynthesisCache.keys().next().value;
    if (oldestKey === undefined) break;
    memorySynthesisCache.delete(oldestKey);
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 30_000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getBulgarianPiperSession(): Promise<{ predict: (text: string) => Promise<Blob> }> {
  if (!piperSessionPromise) {
    piperSessionPromise = (async () => {
      const { PATH_MAP, TtsSession } = await import("@mintplex-labs/piper-tts-web");
      (PATH_MAP as Record<string, string>)[BG_PIPER_VOICE_ID] =
        "../../../../rhasspy/piper-voices/resolve/main/bg/bg_BG/dimitar/medium/bg_BG-dimitar-medium.onnx";
      return TtsSession.create({
        voiceId: BG_PIPER_VOICE_ID as any,
        wasmPaths: {
          onnxWasm: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/",
          piperData:
            "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.data",
          piperWasm:
            "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.wasm",
        },
      });
    })().catch((err) => {
      piperSessionPromise = null;
      throw err;
    });
  }
  return piperSessionPromise;
}

/**
 * Local Node Server BorislavNeural Synthesizer (100% GitHub-only architecture):
 * - On GitHub Pages (`*.github.io`), returns `null` immediately in 0ms so pre-packaged GitHub Pages
 *   `static-data/cars/<carId>.json` BorislavNeural packs (or direct Gemini/ElevenLabs/WASM Piper) run
 *   without ever waiting on external third-party Gradio queues or expiring iOS Safari video gestures!
 * - On local/self-hosted Node server (`./api/tts/preview`), synthesizes directly via local Edge-TTS.
 */
async function callLiveCloudBorislavNeuralInBrowser(
  spokenText: string,
  femaleVoice = false,
): Promise<{ wavBuffer: ArrayBuffer; durationSec: number; label: string } | null> {
  if (
    typeof window === "undefined" ||
    window.location.hostname.endsWith(".github.io")
  ) {
    return null;
  }

  const voiceName = femaleVoice ? "bg-BG-KalinaNeural" : "bg-BG-BorislavNeural";
  const label = femaleVoice
    ? "Вграден БГ Глас — Калина Neural (Без ключ)"
    : "Вграден БГ Глас — Борислав Neural (Без ключ)";
  const cacheKey = `borislav_local_sm7b_bg_v4::${voiceName}::${spokenText}`;
  const cached = getMemorySynthesisCache(cacheKey);
  if (cached) {
    return { wavBuffer: cached.arrayBuffer, durationSec: cached.durationSec, label: cached.label };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch("./api/tts/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        text: spokenText,
        engine: "google_free",
        voiceName,
      }),
    });
    if (!res.ok) return null;
    const ct = res.headers.get("content-type") || "";
    if (!ct.includes("application/json")) return null;
    const data = await res.json();
    if (!data?.ok || !data?.audioDataUrl) return null;

    const mp3Buffer = dataUrlToArrayBuffer(String(data.audioDataUrl));
    if (mp3Buffer.byteLength < 800) return null;

    const mastered = await masterAudioArrayBufferWithShureSm7b(mp3Buffer, {
      skipCompressor: true,
    });
    setMemorySynthesisCache(cacheKey, {
      arrayBuffer: mastered.wavBuffer,
      mime: "audio/wav",
      label,
      durationSec: mastered.durationSec,
    });
    return { wavBuffer: mastered.wavBuffer, durationSec: mastered.durationSec, label };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 1. PRIMARY STUDIO VOICE FROM ISLAMICREELS (`gemini-tts.ts`):
 * Google AI Studio / Gemini TTS (`Charon` by default) + explicit `languageCode: "bg-BG"`
 * + native Sofia Standard Bulgarian `speechMetadata.style` (eliminates Russian akanie & palatalization)
 * + Shure SM7B Broadcast Mastering.
 */
async function fetchSingleGeminiTtsChunkWav(params: {
  chunkText: string;
  apiKey: string;
  voice: string;
  ttsModels: string[];
}): Promise<{ wavBuffer: ArrayBuffer; modelUsed: string }> {
  const { chunkText, apiKey, voice, ttsModels } = params;
  const chunkCacheKey = `gemini_chunk_bg_v3::${voice}::${chunkText}`;
  const cached = getMemorySynthesisCache(chunkCacheKey);
  if (cached) {
    return { wavBuffer: cached.arrayBuffer, modelUsed: cached.label };
  }

  let lastErrorDetail = "Няма отговор от Google AI Studio TTS.";

  for (const model of ttsModels) {
    let includeSpeechMetadata = true;
    let includeLanguageCode = true;
    for (let attempt = 0; attempt < 3; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 50_000);
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify(
              buildGeminiBulgarianTtsRequestBody({
                model,
                text: chunkText,
                voiceName: voice,
                includeLanguageCode,
                includeSpeechMetadata,
              }),
            ),
          },
        );

        if (!res.ok) {
          const errJson = await res.json().catch(() => null);
          const apiMsg = errJson?.error?.message || `HTTP ${res.status}`;
          lastErrorDetail = `${model}: ${apiMsg}`;

          if (res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(apiMsg)) {
            throw new Error(
              "Невалиден Google AI Studio API ключ. Проверете дали ключът (AIzaSy...) е копиран изцяло.",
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

        const json = await res.json();
        const audioParts = (json?.candidates?.[0]?.content?.parts || []).filter(
          (p: any) => p?.inlineData?.data,
        );

        if (audioParts.length === 0) {
          lastErrorDetail = `${model} не върна аудио поток.`;
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 900));
            continue;
          }
          break;
        }

        const decodedArrays = audioParts.map((p: any) => ({
          bytes: base64ToUint8Array(p.inlineData.data),
          mime: String(p.inlineData.mimeType || "").toLowerCase(),
        }));
        const totalByteLen = decodedArrays.reduce((s: number, d: any) => s + d.bytes.byteLength, 0);
        if (totalByteLen < 800) {
          lastErrorDetail = `${model} върна твърде кратък аудио буфер.`;
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 900));
            continue;
          }
          break;
        }

        let wavBuffer: ArrayBuffer;
        const firstMime = decodedArrays[0].mime;
        const firstBytes = decodedArrays[0].bytes;
        const rateMatch = firstMime.match(/rate=(\d+)/);
        const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
        const lowerMime = firstMime.toLowerCase();
        const isExplicitCompressed =
          /(mpeg|mp3|ogg|opus|aac|mp4|m4a|webm|flac)/i.test(lowerMime);
        const isRiffWav =
          firstBytes.length >= 4 &&
          firstBytes[0] === 0x52 &&
          firstBytes[1] === 0x49 &&
          firstBytes[2] === 0x46 &&
          firstBytes[3] === 0x46;
        const isRawPcm =
          !isExplicitCompressed &&
          (lowerMime.includes("l16") || lowerMime.includes("pcm") || !isRiffWav);

        if (isRawPcm || decodedArrays.length === 1) {
          if (isRawPcm) {
            const combined = new Uint8Array(totalByteLen);
            let off = 0;
            for (const d of decodedArrays) {
              combined.set(d.bytes, off);
              off += d.bytes.byteLength;
            }
            wavBuffer = rawPcm16ToWavArrayBuffer(combined, sampleRate);
          } else {
            wavBuffer = firstBytes.buffer.slice(
              firstBytes.byteOffset,
              firstBytes.byteOffset + firstBytes.byteLength,
            ) as ArrayBuffer;
          }
        } else {
          // Multiple encapsulated parts: decode and join cleanly via gesture-free OfflineAudioContext
          const pcmList: Float32Array[] = [];
          let rate = 24000;
          for (const d of decodedArrays) {
            const ab = d.bytes.buffer.slice(
              d.bytes.byteOffset,
              d.bytes.byteOffset + d.bytes.byteLength,
            ) as ArrayBuffer;
            const buf = await decodeAudioBufferGestureFree(ab);
            rate = buf.sampleRate;
            pcmList.push(buf.getChannelData(0).slice());
          }
          const joined = new Float32Array(pcmList.reduce((s, a) => s + a.length, 0));
          let o = 0;
          for (const a of pcmList) {
            joined.set(a, o);
            o += a.length;
          }
          wavBuffer = floatMonoToWavArrayBuffer(joined, rate);
        }

        setMemorySynthesisCache(chunkCacheKey, {
          arrayBuffer: wavBuffer,
          mime: "audio/wav",
          label: model,
          durationSec: readWavDurationFast(wavBuffer) || 4,
        });

        return { wavBuffer, modelUsed: model };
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
    `Google AI Studio TTS грешка: ${lastErrorDetail}. Проверете API ключа или квотата си.`,
  );
}

/**
 * 1. PRIMARY STUDIO VOICE FROM ISLAMICREELS (`gemini-tts.ts`):
 * Google AI Studio / Gemini TTS (`Charon` by default) + sentence-aware multi-chunking (no truncation!) + Shure SM7B Broadcast Mastering.
 */
async function callGoogleAiStudioGeminiTts(params: {
  spokenText: string;
  apiKey: string;
  voiceName?: string;
}): Promise<{ wavBuffer: ArrayBuffer; modelUsed: string; voiceUsed: string; durationSec: number }> {
  const apiKey = String(params.apiKey || "").trim();
  if (!apiKey || apiKey.includes("••••")) {
    throw new Error(
      "Моля, поставете Вашия GEMINI_API_KEY от IslamicReels (aistudio.google.com) в полето под избора на глас.",
    );
  }

  const voice = params.voiceName?.trim() || "Charon";
  const cacheKey = `gemini_studio_sm7b_bg_v3::${voice}::${params.spokenText}`;
  const cached = getMemorySynthesisCache(cacheKey);
  if (cached) {
    return {
      wavBuffer: cached.arrayBuffer,
      modelUsed: cached.label,
      voiceUsed: voice,
      durationSec: cached.durationSec,
    };
  }

  const ttsModels = await resolveLatestGeminiModels(apiKey, "tts");
  const chunks = splitSpokenTextForGeminiTts(params.spokenText, 340);

  let combinedUnmasteredWav: ArrayBuffer;
  let modelUsed = ttsModels[0] || "gemini-2.5-flash-preview-tts";

  if (chunks.length <= 1) {
    const single = await fetchSingleGeminiTtsChunkWav({
      chunkText: chunks[0] || params.spokenText,
      apiKey,
      voice,
      ttsModels,
    });
    combinedUnmasteredWav = single.wavBuffer;
    modelUsed = single.modelUsed;
  } else {
    const pcmChunks: Float32Array[] = [];
    let targetRate = 24000;
    for (let i = 0; i < chunks.length; i++) {
      const res = await fetchSingleGeminiTtsChunkWav({
        chunkText: chunks[i],
        apiKey,
        voice,
        ttsModels,
      });
      modelUsed = res.modelUsed;
      const decoded = await decodeAudioBufferGestureFree(res.wavBuffer);
      if (i === 0) targetRate = decoded.sampleRate || 24000;
      if (decoded.sampleRate === targetRate) {
        pcmChunks.push(decoded.getChannelData(0).slice());
      } else {
        const off = new OfflineAudioContext(
          1,
          Math.max(1, Math.ceil(decoded.duration * targetRate)),
          targetRate,
        );
        const s = off.createBufferSource();
        s.buffer = decoded;
        s.connect(off.destination);
        s.start(0);
        const resampled = await off.startRendering();
        pcmChunks.push(resampled.getChannelData(0).slice());
      }
    }

    const gapSamples = Math.floor(targetRate * 0.14);
    const totalLen =
      pcmChunks.reduce((s, c) => s + c.length, 0) +
      Math.max(0, pcmChunks.length - 1) * gapSamples;
    const merged = new Float32Array(totalLen);
    let off = 0;
    pcmChunks.forEach((c, idx) => {
      merged.set(c, off);
      off += c.length + (idx < pcmChunks.length - 1 ? gapSamples : 0);
    });
    combinedUnmasteredWav = floatMonoToWavArrayBuffer(merged, targetRate);
  }

  // Apply exact Shure SM7B Broadcast EQ & -1 dBTP mastering from islamicreelsupdated!
  const mastered = await masterAudioArrayBufferWithShureSm7b(combinedUnmasteredWav);
  const label = `Google AI Studio TTS (${modelUsed} • ${voice} • SM7B Master)`;
  setMemorySynthesisCache(cacheKey, {
    arrayBuffer: mastered.wavBuffer,
    mime: "audio/wav",
    label,
    durationSec: mastered.durationSec,
  });

  return {
    wavBuffer: mastered.wavBuffer,
    modelUsed,
    voiceUsed: voice,
    durationSec: mastered.durationSec,
  };
}

function splitForElevenLabs(txt: string, maxChars = 360): string[] {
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

const ELEVENLABS_BULGARIAN_CANDIDATE_CONFIGS: ReadonlyArray<Record<string, unknown>> = [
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

async function fetchSingleElevenLabsChunkAudio(params: {
  chunkText: string;
  apiKey: string;
  voiceId: string;
}): Promise<{ mp3Ab: ArrayBuffer; rawWords: RawSpokenWordTiming[] }> {
  const { chunkText, apiKey, voiceId } = params;
  let mp3Ab: ArrayBuffer | null = null;
  let rawWords: RawSpokenWordTiming[] = [];

  for (const modelCfg of ELEVENLABS_BULGARIAN_CANDIDATE_CONFIGS) {
    const wtRes = await fetchWithTimeout(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps`,
      {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text: chunkText,
          ...modelCfg,
        }),
      },
      30_000,
    );

    if (wtRes.ok) {
      const wtJson = await wtRes.json().catch(() => null);
      if (wtJson?.audio_base64) {
        const rawBytes = base64ToUint8Array(wtJson.audio_base64);
        mp3Ab = rawBytes.buffer.slice(
          rawBytes.byteOffset,
          rawBytes.byteOffset + rawBytes.byteLength,
        ) as ArrayBuffer;
        if (wtJson.alignment) {
          rawWords = parseElevenLabsCharacterAlignment(wtJson.alignment, 0);
        }
        break;
      }
    } else if (wtRes.status === 401 || wtRes.status === 403 || wtRes.status === 429) {
      const errJson = await wtRes.json().catch(() => null);
      const detail =
        errJson?.detail?.message || errJson?.detail || errJson?.message || `HTTP ${wtRes.status}`;
      throw new Error(`ElevenLabs TTS грешка: ${detail}`);
    }
  }

  if (!mp3Ab) {
    let lastDetail = "Неуспешен отговор от ElevenLabs.";
    for (const modelCfg of ELEVENLABS_BULGARIAN_CANDIDATE_CONFIGS) {
      const res = await fetchWithTimeout(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
        {
          method: "POST",
          headers: {
            "xi-api-key": apiKey,
            "Content-Type": "application/json",
            Accept: "audio/mpeg",
          },
          body: JSON.stringify({
            text: chunkText,
            ...modelCfg,
          }),
        },
        30_000,
      );

      if (res.ok) {
        mp3Ab = await res.arrayBuffer();
        break;
      }
      const errJson = await res.json().catch(() => null);
      lastDetail =
        errJson?.detail?.message || errJson?.detail || errJson?.message || `HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403 || res.status === 429) {
        throw new Error(`ElevenLabs TTS грешка: ${lastDetail}`);
      }
    }
    if (!mp3Ab) {
      throw new Error(`ElevenLabs TTS грешка: ${lastDetail}`);
    }
  }

  return { mp3Ab, rawWords };
}

/**
 * 2. ELEVENLABS STUDIO VOICE FROM ISLAMICREELS (`tts.functions.ts` line 283):
 * Voice `pNInz6obpgDQGcFmaJgB` ("Adam" — deep realistic male), explicit Bulgarian `language_code: "bg"`
 * (`eleven_turbo_v2_5` -> Bulgarian-conditioned `eleven_multilingual_v2` fallback) + `/with-timestamps` + Shure SM7B Mastering.
 */
async function callElevenLabsStudioTts(params: {
  spokenText: string;
  apiKey: string;
  voiceId?: string;
}): Promise<{
  wavBuffer: ArrayBuffer;
  voiceUsed: string;
  durationSec: number;
  nativeSpokenWords?: RawSpokenWordTiming[];
}> {
  const apiKey = String(params.apiKey || "").trim();
  if (!apiKey || apiKey.includes("••••")) {
    throw new Error(
      "Моля, поставете Вашия ELEVENLABS_API_KEY от IslamicReels в полето под избора на глас.",
    );
  }

  const voiceId = params.voiceId?.trim() || DEFAULT_ELEVENLABS_VOICE_ID;
  const cacheKey = `elevenlabs_sm7b_bg_v3::${voiceId}::${params.spokenText}`;
  const cached = getMemorySynthesisCache(cacheKey);
  if (cached) {
    return {
      wavBuffer: cached.arrayBuffer,
      voiceUsed: voiceId,
      durationSec: cached.durationSec,
      nativeSpokenWords: cached.nativeSpokenWords,
    };
  }

  const chunks = splitForElevenLabs(params.spokenText, 360);
  const chunkEntries: Array<{ buf: AudioBuffer; rawWords: RawSpokenWordTiming[] }> = [];
  let hadAllNativeWords = true;

  for (const chunkTxt of chunks) {
    const { mp3Ab, rawWords } = await fetchSingleElevenLabsChunkAudio({
      chunkText: chunkTxt,
      apiKey,
      voiceId,
    });
    if (rawWords.length === 0) hadAllNativeWords = false;
    const dec = await decodeAudioBufferGestureFree(mp3Ab);
    chunkEntries.push({ buf: dec, rawWords });
  }

  const sampleRate = chunkEntries[0]?.buf.sampleRate || 44100;
  const pauseSamples = Math.floor(sampleRate * 0.14);
  const totalLen =
    chunkEntries.reduce((s, e) => s + e.buf.length, 0) +
    Math.max(0, chunkEntries.length - 1) * pauseSamples;
  const merged = new Float32Array(totalLen);
  const rawMergedWords: RawSpokenWordTiming[] = [];

  let off = 0;
  chunkEntries.forEach((entry, idx) => {
    const chunkOffsetSec = off / sampleRate;
    merged.set(entry.buf.getChannelData(0), off);
    for (const w of entry.rawWords) {
      rawMergedWords.push({
        word: w.word,
        start: Number((w.start + chunkOffsetSec).toFixed(3)),
        end: Number((w.end + chunkOffsetSec).toFixed(3)),
      });
    }
    off += entry.buf.length + (idx < chunkEntries.length - 1 ? pauseSamples : 0);
  });

  const rawWav = floatMonoToWavArrayBuffer(merged, sampleRate);
  const mastered = await masterAudioArrayBufferWithShureSm7b(rawWav);

  let nativeSpokenWords: RawSpokenWordTiming[] | undefined;
  if (hadAllNativeWords && rawMergedWords.length > 0) {
    const trim = mastered.trimStartSec;
    nativeSpokenWords = rawMergedWords.map((w) => {
      const s = Math.max(0, w.start - trim);
      const e = Math.min(mastered.durationSec, Math.max(s + 0.04, w.end - trim));
      return {
        word: w.word,
        start: Number(s.toFixed(3)),
        end: Number(e.toFixed(3)),
      };
    });
  }

  const label = `ElevenLabs Multilingual v2 (Adam • SM7B Master)`;
  setMemorySynthesisCache(cacheKey, {
    arrayBuffer: mastered.wavBuffer,
    mime: "audio/wav",
    label,
    durationSec: mastered.durationSec,
    nativeSpokenWords,
  });

  return {
    wavBuffer: mastered.wavBuffer,
    voiceUsed: voiceId,
    durationSec: mastered.durationSec,
    nativeSpokenWords,
  };
}

function normalizePcmBroadcastLinear(pcm: Float32Array): { pcm: Float32Array; peak: number } {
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
    return { pcm, peak };
  }
  const activeRms = activeCount > 0 ? Math.sqrt(sq / activeCount) : 0.1;
  const targetRms = 0.165;
  const rmsGain = Math.min(2.6, Math.max(0.7, targetRms / Math.max(0.02, activeRms)));
  const maxLinearGain = 0.891 / peak;
  const gain = Math.min(rmsGain, maxLinearGain * 1.15);

  const out = new Float32Array(pcm.length);
  let outPeak = 0;
  for (let i = 0; i < pcm.length; i++) {
    let s = pcm[i] * gain;
    if (Math.abs(s) > 0.891) {
      s = Math.sign(s) * (0.891 + 0.05 * Math.tanh((Math.abs(s) - 0.891) / 0.15));
    }
    const clamped = Math.max(-0.98, Math.min(0.98, s));
    out[i] = clamped;
    const absVal = Math.abs(clamped);
    if (absVal > outPeak) outPeak = absVal;
  }
  return { pcm: out, peak: outPeak };
}

/**
 * Order-preserving async map with bounded concurrency (rejects on the first failure).
 */
export async function mapWithConcurrency<T, R>(
  items: ReadonlyArray<T>,
  limit: number,
  fn: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Sample-Locked Browser Narration Synthesizer & Aligner across ALL engines:
 * - Uses canonical single-source `DisplayToSpokenMap` so TTS and subtitles never diverge.
 * - Splits Gemini Studio / ElevenLabs into token-tracked sentence chunks (`<= 280` chars)
 *   strictly within segment boundaries, eliminating cross-segment drift.
 * - Trims every chunk via 5ms ZCR+RMS `trimAndCalibrateSpeechPcm` (strips 0.5s-1.5s TTS trailing dead air)
 *   and calibrates native `WordBoundary` / ElevenLabs timestamps to 0ms PCM onset.
 * - Stitches chunks at 44.1 kHz with 0.11s intra-segment / 0.18s inter-segment breath gaps
 *   and a crisp 0.15s outro settle (~0.20s after final spoken word).
 */
export async function synthesizeSampleLockedBrowserTimeline(params: {
  segments: ScriptSegment[];
  engine: TtsEngineType;
  voiceName?: string;
  femaleVoice?: boolean;
  prebundledTtsMap?: Record<string, PrebundledTtsEntry>;
  googleCloudKey?: string;
  googleCloudVoiceName?: string;
  geminiKey?: string;
  geminiVoiceName?: string;
  elevenLabsKey?: string;
  elevenLabsVoiceId?: string;
  allowOfflinePiperFallback?: boolean;
  disableCloudUpgrade?: boolean;
  audioCtx?: AudioContext;
}): Promise<{
  masterBuffer: AudioBuffer;
  timedSegments: ScriptSegment[];
  wordTimings: WordTiming[];
  engineLabel: string;
}> {
  const displayMap = buildDisplayToSpokenMapForSegments(params.segments);
  if (displayMap.flatSpokenTokens.length === 0) {
    throw new Error("Сценарият не съдържа текст за озвучаване.");
  }

  const targetRate = 44100;
  let engineLabel = "Вграден БГ Глас — Борислав Neural (Без ключ)";

  interface SynthesizedChunkPiece {
    pcm: Float32Array;
    calibratedWords?: RawSpokenWordTiming[];
    firstSpokenIdx: number;
    lastSpokenIdx: number;
    isLastChunkInSegment: boolean;
    isLastChunkOverall: boolean;
  }

  const synthesizedPieces: SynthesizedChunkPiece[] = [];

  if (params.engine === "gemini_studio" || params.engine === "elevenlabs") {
    const chunks = splitDisplayMapIntoSynthesisChunks(params.segments, displayMap, 280);

    if (params.engine === "elevenlabs") {
      const apiKey = String(params.elevenLabsKey || "").trim();
      if (!apiKey || apiKey.includes("••••")) {
        throw new Error(
          "Моля, поставете Вашия ELEVENLABS_API_KEY от IslamicReels в полето под избора на глас.",
        );
      }
      const voiceId = params.voiceName?.trim() || params.elevenLabsVoiceId?.trim() || DEFAULT_ELEVENLABS_VOICE_ID;
      const voiceShort = voiceId === DEFAULT_ELEVENLABS_VOICE_ID ? "Adam" : voiceId.slice(0, 10);
      engineLabel = `ElevenLabs Multilingual v2 (${voiceShort} • SM7B Master)`;

      const fetchedElChunks = await mapWithConcurrency(chunks, 3, (ch) =>
        fetchSingleElevenLabsChunkAudio({
          chunkText: ch.spokenText,
          apiKey,
          voiceId,
        }),
      );
      for (let ci = 0; ci < chunks.length; ci++) {
        const ch = chunks[ci];
        const { mp3Ab, rawWords } = fetchedElChunks[ci];
        const eqd = await masterAudioArrayBufferWithShureSm7b(mp3Ab, { skipTrim: true });
        const decoded = await decodeAudioBufferGestureFree(eqd.wavBuffer);
        const mono = await resampleAudioBufferMono(decoded, targetRate);

        const expectedSlice = displayMap.flatSpokenTokens.slice(ch.firstSpokenIdx, ch.lastSpokenIdx + 1);
        const hasNative = rawWords.length >= Math.max(2, Math.floor(expectedSlice.length * 0.65));
        const trimmed = trimAndCalibrateSpeechPcm({
          pcm: mono,
          sampleRate: targetRate,
          nativeSpokenWords: hasNative ? rawWords : undefined,
          leadPadSec: 0.025,
          tailPadSec: 0.055,
        });

        synthesizedPieces.push({
          pcm: trimmed.pcm,
          calibratedWords: hasNative ? trimmed.calibratedNativeWords : undefined,
          firstSpokenIdx: ch.firstSpokenIdx,
          lastSpokenIdx: ch.lastSpokenIdx,
          isLastChunkInSegment: ch.isLastChunkInSegment,
          isLastChunkOverall: ch.isLastChunkOverall,
        });
      }
    } else {
      const apiKey = String(params.geminiKey || "").trim();
      if (!apiKey || apiKey.includes("••••")) {
        throw new Error(
          "Моля, поставете Вашия GEMINI_API_KEY от IslamicReels (aistudio.google.com) в полето под избора на глас.",
        );
      }
      const voice = params.voiceName?.trim() || params.geminiVoiceName?.trim() || "Charon";
      const ttsModels = await resolveLatestGeminiModels(apiKey, "tts");
      let modelUsed = ttsModels[0] || "gemini-2.5-flash-preview-tts";

      // Lock all chunks onto the EXACT SAME Gemini TTS model & voice so multi-chunk narration never shifts timbre!
      const fetchedChunks: Array<{ wavBuffer: ArrayBuffer; modelUsed: string }> = [];
      if (chunks.length > 0) {
        const firstChunk = await fetchSingleGeminiTtsChunkWav({
          chunkText: chunks[0].spokenText,
          apiKey,
          voice,
          ttsModels,
        });
        fetchedChunks.push(firstChunk);
        const lockedModels = [
          firstChunk.modelUsed,
          ...ttsModels.filter((m) => m !== firstChunk.modelUsed),
        ];
        if (chunks.length > 1) {
          const restChunks = await mapWithConcurrency(chunks.slice(1), 2, (ch) =>
            fetchSingleGeminiTtsChunkWav({
              chunkText: ch.spokenText,
              apiKey,
              voice,
              ttsModels: lockedModels,
            }),
          );
          fetchedChunks.push(...restChunks);
        }
      }

      for (let ci = 0; ci < chunks.length; ci++) {
        const ch = chunks[ci];
        const single = fetchedChunks[ci];
        modelUsed = single.modelUsed;
        const eqd = await masterAudioArrayBufferWithShureSm7b(single.wavBuffer, { skipTrim: true });
        const decoded = await decodeAudioBufferGestureFree(eqd.wavBuffer);
        const mono = await resampleAudioBufferMono(decoded, targetRate);

        const trimmed = trimAndCalibrateSpeechPcm({
          pcm: mono,
          sampleRate: targetRate,
          leadPadSec: 0.025,
          tailPadSec: 0.055,
        });

        synthesizedPieces.push({
          pcm: trimmed.pcm,
          firstSpokenIdx: ch.firstSpokenIdx,
          lastSpokenIdx: ch.lastSpokenIdx,
          isLastChunkInSegment: ch.isLastChunkInSegment,
          isLastChunkOverall: ch.isLastChunkOverall,
        });
      }
      engineLabel = `Google AI Studio TTS (${modelUsed} • ${voice} • SM7B Master)`;
    }
  } else {
    const validSegIndices = params.segments
      .map((_, idx) => idx)
      .filter((idx) => displayMap.displayTokens.some((d) => d.segmentIndex === idx));

    // STRICT SINGLE-VOICE CONSISTENCY GUARD:
    // Never allow one segment (e.g. Interior) to play prebundled BorislavNeural while other segments
    // (e.g. edited Exterior / Outro) fall back to offline WASM Piper Dimitar!
    let effectivePrebundledMap = params.femaleVoice ? undefined : params.prebundledTtsMap;
    if (params.engine === "google_free" && validSegIndices.length > 0) {
      const allSegmentsPrebundled =
        !params.femaleVoice &&
        validSegIndices.every((sIdx) =>
          canResolveTextFromPrebundledMap(params.segments[sIdx].text, effectivePrebundledMap),
        );

      if (!allSegmentsPrebundled) {
        const firstMissIdx =
          validSegIndices.find(
            (sIdx) =>
              !canResolveTextFromPrebundledMap(params.segments[sIdx].text, effectivePrebundledMap),
          ) ?? validSegIndices[0];
        const missSpoken = normalizeSpokenBulgarianForBrowserTts(
          params.segments[firstMissIdx].text,
        );
        const liveProbe = missSpoken
          ? await callLiveCloudBorislavNeuralInBrowser(missSpoken, Boolean(params.femaleVoice))
          : null;

        if (!liveProbe) {
          // Live BorislavNeural endpoint is unavailable (e.g. static GitHub Pages `*.github.io`):
          // 1) If caller requested cloud-first plan control (`allowOfflinePiperFallback === false`), fail fast!
          if (params.allowOfflinePiperFallback === false) {
            throw new Error("LIVE_CLOUD_BORISLAV_UNAVAILABLE");
          }
          // 2) If user has Gemini / ElevenLabs / Google Cloud API key configured (and caller didn't explicitly
          //    request the final offline safety-net fallback), upgrade the ENTIRE timeline to ONE unified
          //    Premium Studio Cloud voice instead of dropping to offline WASM!
          if (!params.disableCloudUpgrade) {
            const cleanGem = String(params.geminiKey || "").trim();
            const cleanEl = String(params.elevenLabsKey || "").trim();
            const cleanCloud = String(params.googleCloudKey || "").trim();
            if (cleanGem.length >= 12 && !cleanGem.includes("••••")) {
              return synthesizeSampleLockedBrowserTimeline({
                ...params,
                engine: "gemini_studio",
                voiceName: undefined,
                prebundledTtsMap: undefined,
              });
            }
            if (cleanEl.length >= 12 && !cleanEl.includes("••••")) {
              return synthesizeSampleLockedBrowserTimeline({
                ...params,
                engine: "elevenlabs",
                voiceName: undefined,
                prebundledTtsMap: undefined,
              });
            }
            if (cleanCloud.length >= 12 && !cleanCloud.includes("••••")) {
              return synthesizeSampleLockedBrowserTimeline({
                ...params,
                engine: "google_cloud",
                voiceName: undefined,
                prebundledTtsMap: undefined,
              });
            }
          }
          // 3) Zero API keys configured (or final offline safety net): disable partial prebundled map so 100% of
          //    segments use the EXACT SAME voice from start to finish (zero mid-video voice switching!).
          effectivePrebundledMap = undefined;
        }
      }
    }

    for (let vi = 0; vi < validSegIndices.length; vi++) {
      const sIdx = validSegIndices[vi];
      const seg = params.segments[sIdx];
      const segDisps = displayMap.displayTokens.filter((d) => d.segmentIndex === sIdx);
      const firstSpokenIdx = segDisps[0].firstSpokenIdx;
      const lastSpokenIdx = segDisps[segDisps.length - 1].lastSpokenIdx;

      const ttsRes = await synthesizeBrowserBulgarianAudio({
        text: seg.text,
        engine: params.engine,
        femaleVoice: params.femaleVoice,
        prebundledTtsMap: effectivePrebundledMap,
        googleCloudKey: params.googleCloudKey,
        googleCloudVoiceName: params.googleCloudVoiceName || params.voiceName,
        geminiKey: params.geminiKey,
        geminiVoiceName: params.voiceName || params.geminiVoiceName,
        elevenLabsKey: params.elevenLabsKey,
        elevenLabsVoiceId: params.voiceName || params.elevenLabsVoiceId,
        allowOfflinePiperFallback: params.allowOfflinePiperFallback,
      });
      engineLabel = ttsRes.engineLabel;

      const decoded = await decodeAudioBufferGestureFree(ttsRes.arrayBuffer);
      const mono = await resampleAudioBufferMono(decoded, targetRate);

      const expectedSlice = displayMap.flatSpokenTokens.slice(firstSpokenIdx, lastSpokenIdx + 1);
      const hasNative =
        Boolean(ttsRes.nativeSpokenWords) &&
        ttsRes.nativeSpokenWords!.length >= Math.max(2, Math.floor(expectedSlice.length * 0.65));

      const trimmed = trimAndCalibrateSpeechPcm({
        pcm: mono,
        sampleRate: targetRate,
        nativeSpokenWords: hasNative ? ttsRes.nativeSpokenWords : undefined,
        leadPadSec: 0.025,
        tailPadSec: 0.055,
      });

      synthesizedPieces.push({
        pcm: trimmed.pcm,
        calibratedWords: hasNative ? trimmed.calibratedNativeWords : undefined,
        firstSpokenIdx,
        lastSpokenIdx,
        isLastChunkInSegment: true,
        isLastChunkOverall: vi === validSegIndices.length - 1,
      });
    }
  }

  // Compute exact sample-accurate buffer length with crisp 0.15s outro settle
  const intraGapSamples = Math.round(0.11 * targetRate);
  const interGapSamples = Math.round(0.18 * targetRate);
  const finalSettleSamples = Math.round(0.15 * targetRate);

  let totalSamples = 0;
  for (const piece of synthesizedPieces) {
    totalSamples += piece.pcm.length;
    totalSamples += piece.isLastChunkOverall
      ? finalSettleSamples
      : piece.isLastChunkInSegment
        ? interGapSamples
        : intraGapSamples;
  }

  const masterBuffer = params.audioCtx
    ? params.audioCtx.createBuffer(1, Math.max(1, totalSamples), targetRate)
    : createGestureFreeAudioBuffer(1, Math.max(1, totalSamples), targetRate);
  const masterChannel = masterBuffer.getChannelData(0);
  const stitchedSpokenTimings: RawSpokenWordTiming[] = [];

  let cursorSample = 0;
  for (const piece of synthesizedPieces) {
    const chunkStartSec = cursorSample / targetRate;
    const chunkDurSec = piece.pcm.length / targetRate;
    masterChannel.set(piece.pcm, cursorSample);

    const chunkExpected = displayMap.flatSpokenTokens.slice(
      piece.firstSpokenIdx,
      piece.lastSpokenIdx + 1,
    );

    let localSpoken: RawSpokenWordTiming[];
    if (piece.calibratedWords && piece.calibratedWords.length > 0) {
      localSpoken = alignExternalSpokenTimingsToExpected(
        piece.calibratedWords,
        chunkExpected,
        chunkDurSec,
      );
    } else {
      const neuralSpoken = !isLowMemoryMobileBrowser()
        ? await alignSpokenTokensWithNeuralCtc({
            pcm: piece.pcm,
            sampleRate: targetRate,
            spokenTokens: chunkExpected,
          })
        : null;
      localSpoken =
        neuralSpoken && neuralSpoken.length === chunkExpected.length
          ? neuralSpoken
          : alignAcousticPcmToSpokenTokens(piece.pcm, targetRate, chunkExpected);
    }

    for (const w of localSpoken) {
      stitchedSpokenTimings.push({
        word: w.word,
        start: Number((chunkStartSec + w.start).toFixed(3)),
        end: Number((chunkStartSec + w.end).toFixed(3)),
      });
    }

    const gapSamples = piece.isLastChunkOverall
      ? finalSettleSamples
      : piece.isLastChunkInSegment
        ? interGapSamples
        : intraGapSamples;
    cursorSample += piece.pcm.length + gapSamples;
  }

  const norm = normalizePcmBroadcastLinear(masterChannel);
  if (norm.peak <= 0.003) {
    throw new Error(
      "Синтезираното TTS аудио се оказа без звук. Проверете гласовия модул или интернет връзката и опитайте отново.",
    );
  }
  masterChannel.set(norm.pcm);

  const projected = projectSpokenTimingsToDisplaySegments({
    segments: params.segments,
    displayMap,
    spokenTimings: stitchedSpokenTimings,
    isExternalNative: false,
    totalAudioDurSec: masterBuffer.duration,
  });

  if (projected.timedSegments.length > 0) {
    const lastIdx = projected.timedSegments.length - 1;
    const lastSeg = projected.timedSegments[lastIdx];
    const masterDurRounded = Number(masterBuffer.duration.toFixed(3));
    lastSeg.endSec = masterDurRounded;
    lastSeg.durationSec = Number(Math.max(0.25, masterDurRounded - (lastSeg.startSec ?? 0)).toFixed(3));
  }

  return {
    masterBuffer,
    timedSegments: projected.timedSegments,
    wordTimings: projected.wordTimings,
    engineLabel,
  };
}

export async function synthesizeUnifiedGeminiStudioBrowserAudio(params: {
  segments: ScriptSegment[];
  engine?: "gemini_studio" | "elevenlabs";
  geminiKey?: string;
  geminiVoiceName?: string;
  elevenLabsKey?: string;
  elevenLabsVoiceId?: string;
  audioCtx: AudioContext;
}): Promise<{
  masterBuffer: AudioBuffer;
  timedSegments: ScriptSegment[];
  wordTimings: WordTiming[];
  engineLabel: string;
}> {
  return synthesizeSampleLockedBrowserTimeline({
    segments: params.segments,
    engine: params.engine || "gemini_studio",
    geminiKey: params.geminiKey,
    geminiVoiceName: params.geminiVoiceName,
    elevenLabsKey: params.elevenLabsKey,
    elevenLabsVoiceId: params.elevenLabsVoiceId,
    audioCtx: params.audioCtx,
  });
}

export interface BrowserTtsAudioResult {
  arrayBuffer: ArrayBuffer;
  audioDataUrl: string;
  engineLabel: string;
  durationSec: number;
  nativeSpokenWords?: RawSpokenWordTiming[];
}

export async function synthesizeBrowserBulgarianAudio(params: {
  text: string;
  engine: TtsEngineType;
  femaleVoice?: boolean;
  prebundledTtsMap?: Record<string, PrebundledTtsEntry>;
  googleCloudKey?: string;
  googleCloudVoiceName?: string;
  geminiKey?: string;
  geminiVoiceName?: string;
  elevenLabsKey?: string;
  elevenLabsVoiceId?: string;
  allowOfflinePiperFallback?: boolean;
}): Promise<BrowserTtsAudioResult> {
  const normKey = normalizeBulgarianTextKey(params.text);
  const spoken = normalizeSpokenBulgarianForBrowserTts(params.text);
  if (!spoken) {
    throw new Error("Празен текст за озвучаване.");
  }

  // 1. Google AI Studio / Gemini TTS (Primary voice #1 in IslamicReels — Charon + Shure SM7B EQ)
  if (params.engine === "gemini_studio") {
    const gem = await callGoogleAiStudioGeminiTts({
      spokenText: spoken,
      apiKey: params.geminiKey || "",
      voiceName: params.geminiVoiceName,
    });
    return {
      arrayBuffer: gem.wavBuffer,
      audioDataUrl: `data:audio/wav;base64,${arrayBufferToBase64(gem.wavBuffer)}`,
      engineLabel: `Google AI Studio TTS (${gem.modelUsed} • ${gem.voiceUsed} • SM7B Master)`,
      durationSec: gem.durationSec,
    };
  }

  // 2. ElevenLabs Multilingual v2 (Primary voice #2 in IslamicReels — Adam pNInz6obpgDQGcFmaJgB + Shure SM7B EQ)
  if (params.engine === "elevenlabs") {
    const el = await callElevenLabsStudioTts({
      spokenText: spoken,
      apiKey: params.elevenLabsKey || "",
      voiceId: params.elevenLabsVoiceId,
    });
    const voiceShort =
      el.voiceUsed === DEFAULT_ELEVENLABS_VOICE_ID ? "Adam" : el.voiceUsed.slice(0, 10);
    return {
      arrayBuffer: el.wavBuffer,
      audioDataUrl: `data:audio/wav;base64,${arrayBufferToBase64(el.wavBuffer)}`,
      engineLabel: `ElevenLabs Multilingual v2 (${voiceShort} • SM7B Master)`,
      durationSec: el.durationSec,
      nativeSpokenWords: el.nativeSpokenWords,
    };
  }

  // 3. Google Cloud Text-to-Speech API
  if (params.engine === "google_cloud") {
    const cloudKey = String(params.googleCloudKey || "").trim();
    if (!cloudKey || cloudKey.includes("••••")) {
      throw new Error("Моля, поставете Вашия Google Cloud Text-to-Speech API ключ.");
    }
    const cloudVoice =
      params.googleCloudVoiceName && /^bg-BG-(?:Standard|Wavenet|Neural2)-/i.test(params.googleCloudVoiceName)
        ? params.googleCloudVoiceName
        : "bg-BG-Standard-A";
    const cacheKey = `google_cloud_sm7b::${cloudVoice}::${spoken}`;
    const mem = getMemorySynthesisCache(cacheKey);
    if (mem) {
      return {
        arrayBuffer: mem.arrayBuffer,
        audioDataUrl: `data:${mem.mime};base64,${arrayBufferToBase64(mem.arrayBuffer)}`,
        engineLabel: mem.label,
        durationSec: mem.durationSec,
      };
    }

    const res = await fetchWithTimeout(
      `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(cloudKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          input: { text: spoken },
          voice: { languageCode: "bg-BG", name: cloudVoice },
          audioConfig: { audioEncoding: "MP3", speakingRate: 1.04 },
        }),
      },
      30_000,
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
    const mastered = await masterAudioArrayBufferWithShureSm7b(mp3Ab);
    const label = `Google Cloud TTS (${cloudVoice} • SM7B Master)`;
    setMemorySynthesisCache(cacheKey, {
      arrayBuffer: mastered.wavBuffer,
      mime: "audio/wav",
      label,
      durationSec: mastered.durationSec,
    });
    return {
      arrayBuffer: mastered.wavBuffer,
      audioDataUrl: `data:audio/wav;base64,${arrayBufferToBase64(mastered.wavBuffer)}`,
      engineLabel: label,
      durationSec: mastered.durationSec,
    };
  }

  // 4a. Built-in Keyless Voice (`bg-BG-BorislavNeural`, 0ms pre-mastered + exact WordBoundary timestamps)
  if (!params.femaleVoice && params.prebundledTtsMap?.[normKey]) {
    const rawEntry = params.prebundledTtsMap[normKey];
    const dataUrl = typeof rawEntry === "string" ? rawEntry : rawEntry.audio;
    const words =
      typeof rawEntry === "object" && Array.isArray(rawEntry.words) ? rawEntry.words : undefined;
    const ab = dataUrlToArrayBuffer(dataUrl);
    const dur = await measureAudioArrayBufferDuration(ab);
    return {
      arrayBuffer: ab,
      audioDataUrl: dataUrl,
      engineLabel: "Вграден БГ Глас — Борислав Neural (Без ключ)",
      durationSec: dur,
      nativeSpokenWords: words,
    };
  }

  // 4a-ii. If full script preview joins multiple prebundled segment clips, compose them locally in 0ms
  if (
    !params.femaleVoice &&
    params.prebundledTtsMap &&
    Object.keys(params.prebundledTtsMap).length > 0
  ) {
    const keysByLen = Object.keys(params.prebundledTtsMap)
      .filter((k) => k.length >= 12 && normKey.includes(k))
      .sort((a, b) => b.length - a.length);
    if (keysByLen.length >= 2) {
      let remaining = normKey;
      const matchedEntries: PrebundledTtsEntry[] = [];
      let safety = 0;
      while (remaining.length > 0 && safety++ < 24) {
        const hit = keysByLen.find((k) => remaining.startsWith(k));
        if (!hit) break;
        matchedEntries.push(params.prebundledTtsMap[hit]);
        remaining = remaining.slice(hit.length).trim();
      }
      if (remaining.length === 0 && matchedEntries.length >= 2) {
        try {
          const sr = 24000;
          const pauseSamples = Math.round(sr * 0.13);
          const chunks: Float32Array[] = [];
          let totalLen = 0;
          for (let i = 0; i < matchedEntries.length; i++) {
            const rawEntry = matchedEntries[i];
            const dataUrl = typeof rawEntry === "string" ? rawEntry : rawEntry.audio;
            const ab = dataUrlToArrayBuffer(dataUrl);
            const decoded = await decodeAudioBufferGestureFree(ab);
            const mono = await resampleAudioBufferMono(decoded, sr);
            chunks.push(mono);
            totalLen += mono.length + (i < matchedEntries.length - 1 ? pauseSamples : 0);
          }
          const joined = new Float32Array(totalLen);
          let cursor = 0;
          for (let i = 0; i < chunks.length; i++) {
            joined.set(chunks[i], cursor);
            cursor += chunks[i].length + (i < chunks.length - 1 ? pauseSamples : 0);
          }
          const wavAb = floatMonoToWavArrayBuffer(joined, sr);
          const dur = Number((totalLen / sr).toFixed(2));
          return {
            arrayBuffer: wavAb,
            audioDataUrl: `data:audio/wav;base64,${arrayBufferToBase64(wavAb)}`,
            engineLabel: "Вграден БГ Глас — Борислав Neural (Без ключ)",
            durationSec: dur,
          };
        } catch {
          // Fall through to live synthesis
        }
      }
    }
  }

  // 4b. Live Dynamic Cloud `bg-BG-BorislavNeural` / `bg-BG-KalinaNeural` + Shure SM7B Broadcast EQ (Zero API Key)
  const liveNeural = await callLiveCloudBorislavNeuralInBrowser(
    spoken,
    Boolean(params.femaleVoice),
  );
  if (liveNeural) {
    return {
      arrayBuffer: liveNeural.wavBuffer,
      audioDataUrl: `data:audio/wav;base64,${arrayBufferToBase64(liveNeural.wavBuffer)}`,
      engineLabel: liveNeural.label,
      durationSec: liveNeural.durationSec,
    };
  }

  // 5. Offline In-Browser WebAssembly Bulgarian Neural Backup (`bg_BG-dimitar-medium`) — also SM7B mastered!
  if (params.allowOfflinePiperFallback === false) {
    throw new Error("LIVE_CLOUD_BORISLAV_UNAVAILABLE");
  }
  const cacheKey = `piper_bg_sm7b::${spoken}`;
  const mem = getMemorySynthesisCache(cacheKey);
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
  const rawPiperAb = await wavBlob.arrayBuffer();
  const masteredPiper = await masterAudioArrayBufferWithShureSm7b(rawPiperAb);
  const label = "Български Невронен TTS (Офлайн резервен — Dimitar • SM7B)";
  setMemorySynthesisCache(cacheKey, {
    arrayBuffer: masteredPiper.wavBuffer,
    mime: "audio/wav",
    label,
    durationSec: masteredPiper.durationSec,
  });

  return {
    arrayBuffer: masteredPiper.wavBuffer,
    audioDataUrl: `data:audio/wav;base64,${arrayBufferToBase64(masteredPiper.wavBuffer)}`,
    engineLabel: label,
    durationSec: masteredPiper.durationSec,
  };
}

async function measureAudioArrayBufferDuration(ab: ArrayBuffer): Promise<number> {
  const fastWav = readWavDurationFast(ab);
  if (fastWav !== null) return fastWav;
  try {
    const decoded = await decodeAudioBufferGestureFree(ab);
    return Number(decoded.duration.toFixed(2));
  } catch {
    return 3.5;
  }
}

function inferStudioSegmentZone(text: string): "interior" | "exterior" {
  return /интериор|салон|волан|седалк|табло|екран|навигац|панорам|камер|360|head[\-\s]?up|\bhud\b|хед[\-\s]?ъп|дисплей|кокпит|мултимед|километраж|озвуч/iu.test(
    text,
  )
    ? "interior"
    : "exterior";
}

/**
 * Splits a Clip Director voiceover script into natural Photo-Studio-grade `ScriptSegment`s
 * without breaking Bulgarian automotive abbreviations (`г.`, `к.с.`, `см.`, `мес.`, `тел.`, `лв.`, `4.0`):
 * 1. Preserves explicit `\n\n` studio paragraphs (100% byte-for-byte match with Photo Studio's 3 segments
 *    and `staticBundle.tts` pre-mastered `bg-BG-BorislavNeural` + native `WordBoundary` timestamps!).
 * 2. Even if paragraph breaks were collapsed into spaces, greedily matches `prebundledTtsMap` keys when available.
 * 3. For flat custom scripts: keeps 1–4 sentences 1:1, and groups 5+ sentences into natural 2-sentence
 *    conversational breath units (`<= 225` chars) so neural prosody flows smoothly like a live presenter!
 */
export function splitVoiceoverTextIntoStudioSegments(
  rawText: string,
  prebundledTtsMap?: Record<string, PrebundledTtsEntry>,
): ScriptSegment[] {
  const rawInput = String(rawText || "").trim();
  if (!rawInput) return [];

  // 1. Preserve explicit multi-paragraph Photo Studio script segments (`seg1\n\nseg2\n\nseg3`)
  const explicitParagraphs = rawInput
    .split(/\r?\n\s*\r?\n+/u)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter((p) => p.length > 0);
  if (explicitParagraphs.length >= 2 && explicitParagraphs.every((p) => p.length <= 420)) {
    return explicitParagraphs.map((para, idx) => ({
      id: `cd_seg_${idx}`,
      order: idx,
      label: `Сцена ${idx + 1}`,
      zone: inferStudioSegmentZone(para),
      text: para,
      assignedPhotoIds: [],
    }));
  }

  const clean = rawInput.replace(/\s+/g, " ").trim();
  if (!clean) return [];

  // 2. If `prebundledTtsMap` is available, check for exact single-key or full multi-key partition match!
  if (prebundledTtsMap && Object.keys(prebundledTtsMap).length > 0) {
    const normFull = normalizeBulgarianTextKey(clean);
    if (prebundledTtsMap[normFull]) {
      return [
        {
          id: "cd_seg_0",
          order: 0,
          label: "Сцена 1",
          zone: inferStudioSegmentZone(clean),
          text: clean,
          assignedPhotoIds: [],
        },
      ];
    }
    const keysByLen = Object.keys(prebundledTtsMap)
      .filter((k) => k.length >= 12 && normFull.includes(k))
      .sort((a, b) => b.length - a.length);
    if (keysByLen.length >= 2) {
      let remaining = normFull;
      const matchedTexts: string[] = [];
      let safety = 0;
      while (remaining.length > 0 && safety++ < 24) {
        const hit = keysByLen.find((k) => remaining.startsWith(k));
        if (!hit) break;
        matchedTexts.push(hit);
        remaining = remaining.slice(hit.length).trim();
      }
      if (remaining.length === 0 && matchedTexts.length >= 2) {
        return matchedTexts.map((segText, idx) => ({
          id: `cd_seg_${idx}`,
          order: idx,
          label: `Сцена ${idx + 1}`,
          zone: inferStudioSegmentZone(segText),
          text: segText,
          assignedPhotoIds: [],
        }));
      }
    }
  }

  // 3. Protect Bulgarian Cyrillic abbreviations using Unicode lookbehinds (/gu without /i so \p{Lu} stays strictly uppercase!)
  const DOT_GUARD = "\uE000";
  const guarded = clean
    .replace(/(\d)\.(\d)/g, `$1${DOT_GUARD}$2`)
    // Prefix abbreviations (followed by capitalized street/city names like "гр. Варна", "бул. Цар Освободител")
    .replace(/(?<![\p{L}\p{N}])(гр|Гр|ГР|бул|Бул|БУЛ|ул|Ул|УЛ|кв|Кв|сгр|Сгр|тел|Тел|ТЕЛ|обл|Обл)\./gu, `$1${DOT_GUARD}`)
    .replace(/(?<![\p{L}\p{N}])([Жж])\.(\s*)([Кк])\./gu, `$1${DOT_GUARD}$2$3${DOT_GUARD}`)
    // Multi-dot unit abbreviations: always guard internal dot, guard trailing dot unless followed by new sentence uppercase
    .replace(/(?<![\p{L}\p{N}])([Кк])\.(\s*)([Сс])\.(?!\s+\p{Lu})/gu, `$1${DOT_GUARD}$2$3${DOT_GUARD}`)
    .replace(/(?<![\p{L}\p{N}])([Кк])\.(\s*)([Сс])\./gu, `$1${DOT_GUARD}$2$3.`)
    .replace(/(?<![\p{L}\p{N}])(куб|Куб)\.(\s*)(см|См)\.(?!\s+\p{Lu})/gu, `$1${DOT_GUARD}$2$3${DOT_GUARD}`)
    .replace(/(?<![\p{L}\p{N}])(куб|Куб)\.(\s*)(см|См)\./gu, `$1${DOT_GUARD}$2$3.`)
    // Single-dot unit abbreviations ("2023 г.", "4.0 л.", "850 лв.", "4.2 сек."): guard unless followed by new sentence uppercase
    .replace(
      /(?<![\p{L}\p{N}])(г|Г|л|Л|мес|Мес|лв|Лв|ЛВ|ч|бр|Бр|км|Км|см|См|мм|сек|Сек|хил|млн|мет|Мет|дистр|Дистр)\.(?!\s+\p{Lu})/gu,
      `$1${DOT_GUARD}`,
    );

  const rawSentences = guarded
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.replaceAll(DOT_GUARD, ".").trim())
    .filter((s) => s.length > 0);

  const sentences = rawSentences.length > 0 ? rawSentences : [clean];

  // Group 5+ sentence blocks into natural 2-sentence studio breath units so prosody never sounds choppy
  const finalUnits: Array<{ text: string; zone: "interior" | "exterior" }> = [];
  if (sentences.length >= 5) {
    for (const s of sentences) {
      const z = inferStudioSegmentZone(s);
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
      finalUnits.push({ text: s, zone: inferStudioSegmentZone(s) });
    }
  }

  return finalUnits.map((unit, idx) => ({
    id: `cd_seg_${idx}`,
    order: idx,
    label: `Фраза ${idx + 1}`,
    zone: unit.zone,
    text: unit.text,
    assignedPhotoIds: [],
  }));
}

/**
 * Unified Photo-Studio-Grade Narration & Sample-Locked Subtitle Synthesizer for Clip Director:
 * - Delivers the EXACT same rich Shure SM7B broadcast-mastered voice quality as Photo Studio (`на снимките`)
 *   (`bg-BG-BorislavNeural` at -5% authoritative rate / -2Hz baritone + 65Hz HPF + 125Hz chest warmth + 3.2kHz presence + compressor,
 *   or ElevenLabs Adam / Gemini Studio Charon / Aoede with automatic fallback).
 * - Returns sample-locked DSP Acoustic Viterbi `wordTimings` & `timedSegments` so subtitles highlight
 *   every word on the exact syllable spoken!
 * - 100% gesture-free (`OfflineAudioContext` only) so iOS Safari auto-resume & Low Power Mode NEVER stall!
 */
export async function synthesizeClipDirectorStudioNarration(params: {
  text: string;
  voiceChoice: AiVoiceChoice;
  photoStudioEngine?: TtsEngineType;
  prebundledTtsMap?: Record<string, PrebundledTtsEntry>;
  googleCloudKey?: string;
  googleCloudVoiceName?: string;
  geminiKey?: string;
  geminiVoiceName?: string;
  elevenLabsKey?: string;
  elevenLabsVoiceId?: string;
  onStatus?: (msg: string) => void;
  skipCache?: boolean;
}): Promise<{
  audioBuffer: AudioBuffer | null;
  durationSec: number;
  label: string;
  wordTimings: WordTiming[];
  timedSegments: ScriptSegment[];
  errorDetail?: string;
}> {
  const isExplicitFemale =
    params.voiceChoice === "kalina" || params.voiceChoice === "gemini_female";
  const segments = splitVoiceoverTextIntoStudioSegments(
    params.text,
    isExplicitFemale ? undefined : params.prebundledTtsMap,
  );
  if (segments.length === 0 || params.voiceChoice === "none") {
    return {
      audioBuffer: null,
      durationSec: 0,
      label: "Без AI диктор (оригинален глас)",
      wordTimings: [],
      timedSegments: [],
    };
  }

  const hasOfflineAudio =
    typeof OfflineAudioContext !== "undefined" ||
    typeof (globalThis as unknown as { webkitOfflineAudioContext?: unknown })
      .webkitOfflineAudioContext !== "undefined" ||
    typeof AudioContext !== "undefined";
  if (!hasOfflineAudio) {
    return {
      audioBuffer: null,
      durationSec: 0,
      label: "Оригинален звук",
      wordTimings: [],
      timedSegments: [],
      errorDetail: "Браузърът не поддържа Web Audio (OfflineAudioContext).",
    };
  }

  const cleanGemKey = (params.geminiKey || "").trim();
  const cleanElKey = (params.elevenLabsKey || "").trim();
  const cleanCloudKey = (params.googleCloudKey || "").trim();
  const hasGemKey = cleanGemKey.length >= 12 && !cleanGemKey.includes("••••");
  const hasElKey = cleanElKey.length >= 12 && !cleanElKey.includes("••••");
  const hasCloudKey = cleanCloudKey.length >= 12 && !cleanCloudKey.includes("••••");

  const hasPrebundledMap = Boolean(
    !isExplicitFemale &&
      params.prebundledTtsMap &&
      Object.keys(params.prebundledTtsMap).length > 0,
  );

  // 0ms path: identical narration already synthesized (preview / earlier render / before iOS reload)
  const narrationCacheKey = buildNarrationCacheKey({
    text: params.text,
    voiceChoice: params.voiceChoice,
    engine: params.photoStudioEngine,
    voiceName: params.geminiVoiceName,
    elevenLabsVoiceId: params.elevenLabsVoiceId,
    googleCloudVoiceName: params.googleCloudVoiceName,
    hasGeminiKey: hasGemKey,
    hasElevenLabsKey: hasElKey,
    hasGoogleCloudKey: hasCloudKey,
    hasPrebundledMap,
  });
  if (!params.skipCache) {
    const cachedNarr = await loadCachedNarration(narrationCacheKey).catch(() => null);
    if (cachedNarr) {
      try {
        const buf = createGestureFreeAudioBuffer(1, cachedNarr.pcm.length, cachedNarr.sampleRate);
        buf.getChannelData(0).set(cachedNarr.pcm);
        params.onStatus?.(`Гласът е взет от кеша (${cachedNarr.label})`);
        return {
          audioBuffer: buf,
          durationSec: buf.duration,
          label: cachedNarr.label,
          wordTimings: cachedNarr.wordTimings,
          timedSegments: cachedNarr.timedSegments,
        };
      } catch {
        // fall through to live synthesis
      }
    }
  }
  const hasAnyCloudApiKey = hasGemKey || hasElKey || hasCloudKey;

  const exactStudioGeminiVoice = (params.geminiVoiceName || "").trim() || "Charon";
  const resolvedGeminiVoice =
    params.voiceChoice === "photo_studio"
      ? exactStudioGeminiVoice
      : isExplicitFemale
        ? "Aoede"
        : exactStudioGeminiVoice !== "Aoede" && exactStudioGeminiVoice !== "Kore"
          ? exactStudioGeminiVoice
          : "Charon";

  interface CandidatePlan {
    engine: TtsEngineType;
    voiceName?: string;
    femaleVoice?: boolean;
    allowOfflinePiperFallback?: boolean;
    disableCloudUpgrade?: boolean;
  }

  const plans: CandidatePlan[] = [];
  const pushUniquePlan = (plan: CandidatePlan) => {
    if (
      !plans.some(
        (p) =>
          p.engine === plan.engine &&
          Boolean(p.femaleVoice) === Boolean(plan.femaleVoice) &&
          Boolean(p.allowOfflinePiperFallback) === Boolean(plan.allowOfflinePiperFallback) &&
          Boolean(p.disableCloudUpgrade) === Boolean(plan.disableCloudUpgrade),
      )
    ) {
      plans.push(plan);
    }
  };

  const allSegmentsPrebundled =
    !isExplicitFemale &&
    segments.length > 0 &&
    segments.every((seg) => canResolveTextFromPrebundledMap(seg.text, params.prebundledTtsMap));
  const isStaticHost =
    typeof window !== "undefined" && /\.github\.io$/i.test(window.location?.hostname || "");
  const canUseGoogleFreeUniformly = allSegmentsPrebundled || !isStaticHost;

  if (params.voiceChoice === "photo_studio") {
    // 1:1 Identical Premium Studio Voice Engine & Voice ID as Photo Studio (`StudioEditorView` / `renderCarVideoInBrowser`).
    // If `photoStudioEngine` is `google_free` on GitHub Pages (`*.github.io`) and the user edited the text or generated
    // an AI script (`!canUseGoogleFreeUniformly`), jump straight to unified Gemini Studio / ElevenLabs / Google Cloud
    // when an API key is configured so 100% of the video uses a single Premium Studio voice!
    const rawPreferred: TtsEngineType =
      params.photoStudioEngine ||
      (hasGemKey
        ? "gemini_studio"
        : hasElKey
          ? "elevenlabs"
          : hasCloudKey
            ? "google_cloud"
            : "google_free");
    const preferredEngine: TtsEngineType =
      rawPreferred === "google_free" && !canUseGoogleFreeUniformly && hasAnyCloudApiKey
        ? hasGemKey
          ? "gemini_studio"
          : hasElKey
            ? "elevenlabs"
            : "google_cloud"
        : rawPreferred;

    if (preferredEngine === "gemini_studio" && hasGemKey) {
      pushUniquePlan({
        engine: "gemini_studio",
        voiceName: exactStudioGeminiVoice,
      });
    } else if (preferredEngine === "elevenlabs" && hasElKey) {
      pushUniquePlan({
        engine: "elevenlabs",
        voiceName: params.elevenLabsVoiceId || DEFAULT_ELEVENLABS_VOICE_ID,
      });
    } else if (preferredEngine === "google_cloud" && hasCloudKey) {
      pushUniquePlan({
        engine: "google_cloud",
        voiceName: params.googleCloudVoiceName || "bg-BG-Standard-A",
      });
    } else if (preferredEngine !== "google_free" && hasGemKey) {
      pushUniquePlan({
        engine: "gemini_studio",
        voiceName: exactStudioGeminiVoice,
      });
    } else if (preferredEngine !== "google_free" && hasElKey) {
      pushUniquePlan({
        engine: "elevenlabs",
        voiceName: params.elevenLabsVoiceId || DEFAULT_ELEVENLABS_VOICE_ID,
      });
    } else if (preferredEngine !== "google_free" && hasCloudKey) {
      pushUniquePlan({
        engine: "google_cloud",
        voiceName: params.googleCloudVoiceName || "bg-BG-Standard-A",
      });
    } else {
      pushUniquePlan({
        engine: "google_free",
        femaleVoice: false,
        allowOfflinePiperFallback: !hasAnyCloudApiKey,
      });
    }
  } else if (params.voiceChoice === "elevenlabs_adam" && hasElKey) {
    pushUniquePlan({
      engine: "elevenlabs",
      voiceName: params.elevenLabsVoiceId || DEFAULT_ELEVENLABS_VOICE_ID,
    });
  } else if (
    (params.voiceChoice === "gemini_male" || params.voiceChoice === "gemini_female") &&
    hasGemKey
  ) {
    pushUniquePlan({
      engine: "gemini_studio",
      voiceName: resolvedGeminiVoice,
      femaleVoice: isExplicitFemale,
    });
  }

  // Photo Studio's signature Shure-SM7B-mastered BorislavNeural / KalinaNeural fallback:
  // If user also has Gemini Studio / ElevenLabs / Google Cloud configured, try those high-naturalness cloud voices
  // BEFORE ever dropping down to offline WASM Piper (`bg_BG-dimitar-medium`)!
  pushUniquePlan({
    engine: "google_free",
    femaleVoice: isExplicitFemale,
    allowOfflinePiperFallback: !hasAnyCloudApiKey,
  });

  if (hasGemKey) {
    pushUniquePlan({
      engine: "gemini_studio",
      voiceName: resolvedGeminiVoice,
      femaleVoice: isExplicitFemale,
    });
  }
  if (hasElKey) {
    pushUniquePlan({
      engine: "elevenlabs",
      voiceName: params.elevenLabsVoiceId || DEFAULT_ELEVENLABS_VOICE_ID,
    });
  }
  if (hasCloudKey) {
    pushUniquePlan({
      engine: "google_cloud",
      voiceName: params.googleCloudVoiceName || "bg-BG-Standard-A",
    });
  }

  if (hasAnyCloudApiKey) {
    // Final offline safety net if all cloud engines were unreachable
    pushUniquePlan({
      engine: "google_free",
      femaleVoice: isExplicitFemale,
      allowOfflinePiperFallback: true,
      disableCloudUpgrade: true,
    });
  }

  const engineNamesBg: Record<string, string> = {
    gemini_studio: "Google AI Studio (Gemini) TTS",
    elevenlabs: "ElevenLabs",
    google_cloud: "Google Cloud TTS",
    google_free: "Борислав Neural / офлайн Dimitar",
  };
  const failures: string[] = [];
  for (const plan of plans) {
    try {
      params.onStatus?.(`Синтезирам гласа чрез ${engineNamesBg[plan.engine] || plan.engine}...`);
      const res = await synthesizeSampleLockedBrowserTimeline({
        segments,
        engine: plan.engine,
        voiceName: plan.voiceName,
        femaleVoice: plan.femaleVoice,
        prebundledTtsMap: plan.femaleVoice ? undefined : params.prebundledTtsMap,
        googleCloudKey: cleanCloudKey,
        googleCloudVoiceName: params.googleCloudVoiceName,
        geminiKey: cleanGemKey,
        geminiVoiceName:
          plan.engine === "gemini_studio"
            ? plan.voiceName || resolvedGeminiVoice
            : resolvedGeminiVoice,
        elevenLabsKey: cleanElKey,
        elevenLabsVoiceId: params.elevenLabsVoiceId,
        allowOfflinePiperFallback: plan.allowOfflinePiperFallback,
        disableCloudUpgrade: plan.disableCloudUpgrade,
      });
      const isEmergencyOfflineDegrade = Boolean(hasAnyCloudApiKey && plan.disableCloudUpgrade);
      if (!isEmergencyOfflineDegrade) {
        void saveCachedNarration(narrationCacheKey, {
          pcm: res.masterBuffer.getChannelData(0).slice(),
          sampleRate: res.masterBuffer.sampleRate,
          label: res.engineLabel,
          wordTimings: res.wordTimings,
          timedSegments: res.timedSegments,
          savedAt: Date.now(),
        }).catch(() => {});
      }
      return {
        audioBuffer: res.masterBuffer,
        durationSec: res.masterBuffer.duration,
        label: res.engineLabel,
        wordTimings: res.wordTimings,
        timedSegments: res.timedSegments,
      };
    } catch (err: any) {
      const msg = String(err?.message || err || "неизвестна грешка").slice(0, 220);
      failures.push(`${engineNamesBg[plan.engine] || plan.engine}: ${msg}`);
      console.warn("[clip-director-tts] engine failed:", plan.engine, err);
      continue;
    }
  }
  return {
    audioBuffer: null,
    durationSec: 0,
    label: "Оригинален звук",
    wordTimings: [],
    timedSegments: [],
    errorDetail: failures.join(" | ") || "Нито един TTS двигател не върна аудио.",
  };
}


