import { PATH_MAP, TtsSession } from "@mintplex-labs/piper-tts-web";
import type { TtsEngineType } from "../shared/types";

// Register official Bulgarian neural voice (Dimitar) from huggingface.co/rhasspy/piper-voices
const BG_PIPER_VOICE_ID = "bg_BG-dimitar-medium";
(PATH_MAP as Record<string, string>)[BG_PIPER_VOICE_ID] =
  "../../../../rhasspy/piper-voices/resolve/main/bg/bg_BG/dimitar/medium/bg_BG-dimitar-medium.onnx";

export function normalizeBulgarianTextKey(rawText: string): string {
  return String(rawText || "")
    .trim()
    .replace(/\s+/g, " ");
}

export function normalizeSpokenBulgarianForBrowserTts(rawText: string): string {
  let t = String(rawText || "").trim();
  if (!t) return "";
  t = t.replace(/\b(\d{1,3})\s+(\d{3})(?!\d)/g, "$1$2");
  t = t.replace(/\b(08\d{2})[\s\-]?(\d{3})[\s\-]?(\d{3})\b/g, "$1, $2, $3");
  t = t.replace(/\b([1-6])\.([0-9])\s*(TDI|TFSI|TSI|CDI|d|i|V6|V8)\b/gi, "$1,$2 $3");
  t = t
    .replace(/€/g, " евро ")
    .replace(/\bEUR\b/gi, " евро ")
    .replace(/\bлв\.?(?=\s|$|[,.!?])/gi, " лева ")
    .replace(/\bк\.?\s*с\.?(?=\s|$|[,.!?])/gi, " конски сили ")
    .replace(/\bкуб\.?\s*см\.?(?=\s|$|[,.!?])/gi, " кубика ")
    .replace(/\bкм\.?(?=\s|$|[,.!?])/gi, " километра ")
    .replace(/\b(19\d{2}|20[0-3]\d)\s*г\.?(?=\s|$|[,.!?])/gi, "$1 година ")
    .replace(/\b4x4\b/gi, " четири по четири ")
    .replace(/\b4Matic\b/gi, " Форматик ")
    .replace(/\bxDrive\b/gi, " екс драйв ")
    .replace(/\bquattro\b/gi, " куатро ")
    .replace(/\bHuD\b/g, " хед ъп дисплей ")
    .replace(/\bPDC\b/g, " парктроник ")
    .replace(/\bLED\b/g, " лед ")
    .replace(/\bAMG\b/g, " А Ем Ге ")
    .replace(/\bSUV\b/gi, " джип ")
    .replace(/\bIS\s*AUTO\b/gi, " ИС АУТО ")
    .replace(/\bISauto\b/gi, " ИС АУТО ")
    .replace(/\s+/g, " ")
    .trim();
  return t;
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

function dataUrlToArrayBuffer(dataUrl: string): ArrayBuffer {
  const b64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function rawPcm16ToWavArrayBuffer(pcmBytes: Uint8Array, sampleRate = 24000): ArrayBuffer {
  const dataLen = pcmBytes.byteLength;
  const wav = new ArrayBuffer(44 + dataLen);
  const view = new DataView(wav);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataLen, true);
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
  view.setUint32(40, dataLen, true);
  new Uint8Array(wav, 44).set(pcmBytes);
  return wav;
}

let piperSessionPromise: Promise<TtsSession> | null = null;
const memorySynthesisCache = new Map<string, { arrayBuffer: ArrayBuffer; mime: string; label: string }>();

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

export interface BrowserTtsAudioResult {
  arrayBuffer: ArrayBuffer;
  audioDataUrl: string;
  engineLabel: string;
  durationSec: number;
}

/**
 * Unified 4-Tier Browser Bulgarian TTS Engine:
 * 1. Instant 0ms pre-mastered Google Bulgarian TTS MP3 from car's `ttsAudioPack` (if exact text matches).
 * 2. Google Gemini Studio TTS API (if selected & Gemini key provided).
 * 3. Google Cloud Text-to-Speech API (if selected & Google Cloud key provided).
 * 4. In-Browser WebAssembly Bulgarian Neural TTS (`bg_BG-dimitar-medium` via Piper ONNX) for ANY custom edited text with ZERO API key!
 */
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

  // 1. If engine is google_free and pre-mastered Google BG TTS exists for this segment text -> 0ms!
  if (params.engine === "google_free" && params.prebundledTtsMap?.[normKey]) {
    const dataUrl = params.prebundledTtsMap[normKey];
    const ab = dataUrlToArrayBuffer(dataUrl);
    const dur = await measureAudioArrayBufferDuration(ab);
    return {
      arrayBuffer: ab,
      audioDataUrl: dataUrl,
      engineLabel: "Google TTS Български (Вграден безплатен)",
      durationSec: dur,
    };
  }

  const cacheKey = `${params.engine}::${spoken}`;
  const mem = memorySynthesisCache.get(cacheKey);
  if (mem) {
    const dur = await measureAudioArrayBufferDuration(mem.arrayBuffer);
    return {
      arrayBuffer: mem.arrayBuffer,
      audioDataUrl: `data:${mem.mime};base64,${arrayBufferToBase64(mem.arrayBuffer)}`,
      engineLabel: mem.label,
      durationSec: dur,
    };
  }

  // 2. Google Gemini Studio TTS API (CORS supported natively)
  if (params.engine === "gemini_studio" && params.geminiKey?.trim()) {
    try {
      const voice = params.geminiVoiceName || "Charon";
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(params.geminiKey.trim())}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: spoken }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
              },
            },
          }),
        },
      );
      if (res.ok) {
        const json = await res.json();
        const inline = json?.candidates?.[0]?.content?.parts?.find(
          (p: any) => p?.inlineData?.data,
        )?.inlineData;
        if (inline?.data) {
          const rawBytes = Uint8Array.from(atob(inline.data), (c) => c.charCodeAt(0));
          const mime = String(inline.mimeType || "").toLowerCase();
          const isPcm = mime.includes("l16") || mime.includes("pcm");
          const wavBuf = isPcm ? rawPcm16ToWavArrayBuffer(rawBytes, 24000) : rawBytes.buffer;
          const label = `Gemini Studio TTS (${voice})`;
          memorySynthesisCache.set(cacheKey, { arrayBuffer: wavBuf, mime: "audio/wav", label });
          const dur = await measureAudioArrayBufferDuration(wavBuf);
          return {
            arrayBuffer: wavBuf,
            audioDataUrl: `data:audio/wav;base64,${arrayBufferToBase64(wavBuf)}`,
            engineLabel: label,
            durationSec: dur,
          };
        }
      }
    } catch (e) {
      console.warn("[browser-tts] Gemini TTS fallback to local BG Neural TTS:", e);
    }
  }

  // 3. Google Cloud Text-to-Speech API (CORS supported natively)
  if (params.engine === "google_cloud" && params.googleCloudKey?.trim()) {
    try {
      const res = await fetch(
        `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(params.googleCloudKey.trim())}`,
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
      if (res.ok) {
        const json = await res.json();
        if (json?.audioContent) {
          const mp3Ab = dataUrlToArrayBuffer(json.audioContent);
          const label = "Google Cloud TTS (bg-BG)";
          memorySynthesisCache.set(cacheKey, { arrayBuffer: mp3Ab, mime: "audio/mpeg", label });
          const dur = await measureAudioArrayBufferDuration(mp3Ab);
          return {
            arrayBuffer: mp3Ab,
            audioDataUrl: `data:audio/mpeg;base64,${json.audioContent}`,
            engineLabel: label,
            durationSec: dur,
          };
        }
      }
    } catch (e) {
      console.warn("[browser-tts] Google Cloud TTS fallback to local BG Neural TTS:", e);
    }
  }

  // 4. Keyless In-Browser WebAssembly Bulgarian Neural TTS (Piper ONNX bg_BG-dimitar-medium)
  // Also re-check prebundledTtsMap in case another engine fell back!
  if (params.prebundledTtsMap?.[normKey]) {
    const dataUrl = params.prebundledTtsMap[normKey];
    const ab = dataUrlToArrayBuffer(dataUrl);
    const dur = await measureAudioArrayBufferDuration(ab);
    return {
      arrayBuffer: ab,
      audioDataUrl: dataUrl,
      engineLabel: "Google TTS Български (Вграден безплатен)",
      durationSec: dur,
    };
  }

  const session = await getBulgarianPiperSession();
  const wavBlob = await session.predict(spoken);
  const wavAb = await wavBlob.arrayBuffer();
  const label = "Български Невронен TTS (Вграден без ключ — Dimitar)";
  memorySynthesisCache.set(cacheKey, { arrayBuffer: wavAb, mime: "audio/wav", label });
  const dur = await measureAudioArrayBufferDuration(wavAb);

  return {
    arrayBuffer: wavAb,
    audioDataUrl: `data:audio/wav;base64,${arrayBufferToBase64(wavAb)}`,
    engineLabel: label,
    durationSec: dur,
  };
}

async function measureAudioArrayBufferDuration(ab: ArrayBuffer): Promise<number> {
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
