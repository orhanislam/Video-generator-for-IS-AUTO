import assert from "node:assert/strict";
import {
  buildDisplayToSpokenMapForSegments,
  buildSingleTextDisplayToSpokenMap,
} from "../../shared/acoustic-subtitle-aligner.js";
import { normalizeBulgarianCarTextForStudioTts } from "../../shared/bulgarian-tts-normalizer.js";
import {
  buildGeminiBulgarianTtsRequestBody,
  GEMINI_PURE_BULGARIAN_SPEECH_STYLE,
  rankGeminiModels,
  supportsGeminiSpeechMetadata,
} from "../../shared/gemini-model-resolver.js";
import { sanitizeSpokenBulgarianScriptCopy } from "../../shared/script-sync.js";
import type { ScriptSegment } from "../../shared/types.js";
import { synthesizeSampleLockedBrowserTimeline } from "../../client/browser-tts.js";
import { buildNarrationCacheKey } from "../../client/tts-narration-cache.js";

function makeFakeWav(durationSec = 1.1, sampleRate = 24000): Buffer {
  const numSamples = Math.floor(durationSec * sampleRate);
  const pcm = Buffer.alloc(numSamples * 2);
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const env = i > sampleRate * 0.04 && i < numSamples - sampleRate * 0.05 ? 0.35 : 0.0;
    const val = Math.round(Math.sin(2 * Math.PI * 210 * t) * env * 32767);
    pcm.writeInt16LE(val, i * 2);
  }
  const wav = Buffer.alloc(44 + pcm.length);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + pcm.length, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(pcm.length, 40);
  pcm.copy(wav, 44);
  return wav;
}

function testGeminiBulgarianRequestSchemaAndModelRanking(): void {
  console.log("1. Testing Gemini TTS bg-BG languageCode, speechMetadata.style, and full-dialect model ranking...");

  assert.equal(supportsGeminiSpeechMetadata("gemini-3.8-flash-tts"), true);
  assert.equal(supportsGeminiSpeechMetadata("models/gemini-3.8-flash-lite-tts"), true);
  assert.equal(supportsGeminiSpeechMetadata("gemini-4.0-flash-tts"), true);
  assert.equal(supportsGeminiSpeechMetadata("gemini-3.1-flash-tts-preview"), false);
  assert.equal(supportsGeminiSpeechMetadata("gemini-2.5-flash-preview-tts"), false);

  const body38: any = buildGeminiBulgarianTtsRequestBody({
    model: "gemini-3.8-flash-tts",
    text: "Автокъща И Ес Ауто Варна представя Ауди Е-Трон.",
    voiceName: "Charon",
  });
  assert.equal(
    body38.generationConfig.speechConfig.languageCode,
    "bg-BG",
    "Gemini 3.8 TTS must strictly enforce speechConfig.languageCode = 'bg-BG'",
  );
  assert.equal(
    body38.contents[0].parts[0].text,
    "Автокъща И Ес Ауто Варна представя Ауди Е-Трон.",
    "Spoken transcript must remain 100% verbatim with zero inline prompt leakage",
  );
  assert.equal(
    body38.contents[0].parts[0].speechMetadata?.style,
    GEMINI_PURE_BULGARIAN_SPEECH_STYLE,
    "Gemini 3.8 TTS must attach native Sofia Standard Bulgarian speechMetadata.style",
  );

  const body31: any = buildGeminiBulgarianTtsRequestBody({
    model: "gemini-3.1-flash-tts-preview",
    text: "Тест.",
    voiceName: "Charon",
  });
  assert.equal(body31.generationConfig.speechConfig.languageCode, "bg-BG");
  assert.equal(
    body31.contents[0].parts[0].speechMetadata,
    undefined,
    "Gemini 3.1/2.5 TTS must omit speechMetadata while keeping languageCode='bg-BG'",
  );

  const ranked = rankGeminiModels(
    [
      "gemini-2.5-pro-preview-tts",
      "gemini-3.8-flash-lite-tts",
      "gemini-3.1-flash-tts-preview",
      "gemini-3.8-flash-tts",
      "gemini-2.5-flash-preview-tts",
    ],
    "tts",
  );
  assert.equal(ranked[0], "gemini-3.8-flash-tts");
  assert.equal(
    ranked.indexOf("gemini-3.1-flash-tts-preview") < ranked.indexOf("gemini-3.8-flash-lite-tts"),
    true,
    `Full 132-language TTS models must outrank Lite TTS models for pure Bulgarian accent: ${ranked.join(", ")}`,
  );

  console.log("   ✔ Gemini TTS enforces bg-BG + native Bulgarian speechMetadata.style and ranks full dialect models first.");
}

function testBulgarianPhoneticsAntiRussianismsAndCacheBust(): void {
  console.log("2. Testing expanded Bulgarian automotive phonetics, anti-Russianism sanitizer, and cache invalidation...");

  const cacheKey = buildNarrationCacheKey({
    text: "Тест на български глас",
    voiceChoice: "photo_studio",
    engine: "gemini_studio",
    voiceName: "Charon",
    hasGeminiKey: true,
  });
  assert.equal(
    cacheKey.startsWith("tts_v3_pure_bg::"),
    true,
    `Expected cache key to bust legacy Russian-accented v2 cache, got: ${cacheKey}`,
  );

  const sanitized = sanitizeSpokenBulgarianScriptCopy(
    "Отличен двигатель, подогрев сидений, коробка передач, богата комплектация &amp; металическа боя.",
    "черен металик",
  );
  assert.equal(
    /двигатель|подогрев|сидени|коробка передач|комплектаци|металическа боя|&amp;/iu.test(sanitized),
    false,
    `Russianisms or HTML entities leaked through sanitizer: ${sanitized}`,
  );
  assert.equal(sanitized.includes("двигател"), true);
  assert.equal(sanitized.includes("подгрев"), true);
  assert.equal(sanitized.includes("скоростна кутия"), true);
  assert.equal(sanitized.includes("оборудване"), true);

  const testCases = [
    {
      raw: "Audi E-Tron 55 95kWh с Bang&Olufsen, MMI Navigation Plus и DAB+.",
      expected: ["Ауди", "Е-Трон", "деветдесет и пет киловатчаса", "Банг и Олуфсен", "Ем Ем Ай Навигейшън Плюс", "Даб плюс"],
    },
    {
      raw: "Mercedes-Benz S 500 с оригинален M пакет, Bi-Xenon, 150 kW и 1 километра пробег.",
      expected: ["Мерцедес", "Ес петстотин", "оригинален Ем пакет", "биксенон", "сто и петдесет киловата", "един километра"],
    },
  ];

  for (const tc of testCases) {
    const direct = normalizeBulgarianCarTextForStudioTts(tc.raw);
    const singleMap = buildSingleTextDisplayToSpokenMap(tc.raw);
    assert.equal(singleMap.unifiedSpokenText, direct, `Parity mismatch on "${tc.raw}"`);
    for (const exp of tc.expected) {
      assert.equal(direct.includes(exp), true, `Expected "${direct}" to include "${exp}"`);
    }
  }

  const segs: ScriptSegment[] = testCases.map((tc, i) => ({
    id: `seg_${i}`,
    order: i,
    label: `Сцена ${i + 1}`,
    zone: i === 1 ? "interior" : "exterior",
    text: tc.raw,
    assignedPhotoIds: [],
  }));
  const segMap = buildDisplayToSpokenMapForSegments(segs);
  for (let i = 0; i < segs.length; i++) {
    assert.equal(segMap.segmentSpokenTexts[i], normalizeBulgarianCarTextForStudioTts(segs[i].text));
  }

  console.log("   ✔ Zero Russianisms, 100% DisplayToSpokenMap parity, and persistent TTS cache invalidated.");
}

async function testBrowserGeminiAndElevenLabsPayloadEnforcement(): Promise<void> {
  console.log("3. Testing live browser-tts payload enforcement (Gemini bg-BG + speechMetadata fallback & ElevenLabs language_code='bg')...");

  const origFetch = globalThis.fetch;
  const fakeWavB64 = makeFakeWav(1.0, 24000).toString("base64");
  const geminiBodies: any[] = [];
  const elevenBodies: any[] = [];

  try {
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(typeof input === "string" ? input : input?.url || "");
      if (url.includes("generativelanguage.googleapis.com/v1beta/models?")) {
        return new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-3.8-flash-tts",
                supportedGenerationMethods: ["generateContent"],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes(":generateContent")) {
        const parsed = JSON.parse(String(init?.body || "{}"));
        geminiBodies.push(parsed);
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ inlineData: { mimeType: "audio/wav", data: fakeWavB64 } }],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("api.elevenlabs.io/v1/text-to-speech/")) {
        const parsed = JSON.parse(String(init?.body || "{}"));
        elevenBodies.push(parsed);
        // Simulate first call succeeding on eleven_turbo_v2_5 with language_code: "bg"
        return new Response(
          JSON.stringify({
            audio_base64: fakeWavB64,
            alignment: {
              characters: ["Т", "е", "с", "т"],
              character_start_times_seconds: [0.05, 0.12, 0.2, 0.28],
              character_end_times_seconds: [0.12, 0.2, 0.28, 0.36],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch URL in unit test: ${url}`);
    }) as typeof fetch;

    // Minimal gesture-free AudioContext stub for Node test environment
    const g = globalThis as any;
    const prevOffline = g.OfflineAudioContext;
    if (!prevOffline) {
      g.OfflineAudioContext = class FakeOfflineAudioContext {
        sampleRate: number;
        length: number;
        destination = {};
        constructor(_ch: number, length: number, sampleRate: number) {
          this.length = length;
          this.sampleRate = sampleRate;
        }
        createBuffer(ch: number, len: number, sr: number) {
          const data = new Float32Array(len);
          return {
            sampleRate: sr,
            length: len,
            duration: len / sr,
            numberOfChannels: ch,
            getChannelData: () => data,
          };
        }
        createBufferSource() {
          return { buffer: null, connect() {}, start() {} };
        }
        createBiquadFilter() {
          return { type: "", frequency: { value: 0 }, Q: { value: 0 }, gain: { value: 0 }, connect() {} };
        }
        createDynamicsCompressor() {
          return {
            threshold: { value: 0 },
            knee: { value: 0 },
            ratio: { value: 0 },
            attack: { value: 0 },
            release: { value: 0 },
            connect() {},
          };
        }
        decodeAudioData(ab: ArrayBuffer) {
          const samples = Math.max(2400, Math.floor((ab.byteLength - 44) / 2));
          const data = new Float32Array(samples);
          const view = new DataView(ab);
          for (let i = 0; i < samples && 44 + i * 2 + 1 < ab.byteLength; i++) {
            data[i] = view.getInt16(44 + i * 2, true) / 32768;
          }
          return Promise.resolve({
            sampleRate: 24000,
            length: samples,
            duration: samples / 24000,
            numberOfChannels: 1,
            getChannelData: () => data,
          });
        }
        startRendering() {
          const data = new Float32Array(this.length);
          for (let i = 0; i < this.length; i++) {
            data[i] = Math.sin((2 * Math.PI * 200 * i) / this.sampleRate) * 0.28;
          }
          return Promise.resolve({
            sampleRate: this.sampleRate,
            length: this.length,
            duration: this.length / this.sampleRate,
            numberOfChannels: 1,
            getChannelData: () => data,
          });
        }
      };
    }

    try {
      const segs: ScriptSegment[] = [
        {
          id: "s1",
          order: 0,
          label: "Сцена 1",
          zone: "exterior",
          text: "Автокъща ИС АУТО Варна представя Audi E-Tron.",
          assignedPhotoIds: [],
        },
      ];

      await synthesizeSampleLockedBrowserTimeline({
        segments: segs,
        engine: "gemini_studio",
        geminiKey: "AIzaSyTestPureBulgarianKey123456",
        geminiVoiceName: "Charon",
      });

      assert.equal(geminiBodies.length, 1);
      assert.equal(geminiBodies[0].generationConfig.speechConfig.languageCode, "bg-BG");
      assert.equal(
        geminiBodies[0].contents[0].parts[0].speechMetadata?.style,
        GEMINI_PURE_BULGARIAN_SPEECH_STYLE,
      );

      await synthesizeSampleLockedBrowserTimeline({
        segments: segs,
        engine: "elevenlabs",
        elevenLabsKey: "sk_test_pure_bulgarian_elevenlabs_key",
      });

      assert.equal(elevenBodies.length, 1);
      assert.equal(elevenBodies[0].model_id, "eleven_turbo_v2_5");
      assert.equal(elevenBodies[0].language_code, "bg");
    } finally {
      if (!prevOffline) delete g.OfflineAudioContext;
    }
  } finally {
    globalThis.fetch = origFetch;
  }

  console.log("   ✔ Browser Gemini TTS & ElevenLabs strictly send bg-BG / bg language enforcement.");
}

testGeminiBulgarianRequestSchemaAndModelRanking();
testBulgarianPhoneticsAntiRussianismsAndCacheBust();
await testBrowserGeminiAndElevenLabsPayloadEnforcement();

console.log("\n✅ ALL PURE BULGARIAN ACCENT TTS TESTS PASSED!");
