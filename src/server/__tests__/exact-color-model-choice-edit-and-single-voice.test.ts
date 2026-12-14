import assert from "node:assert/strict";
import {
  buildDisplayToSpokenMapForSegments,
  buildSingleTextDisplayToSpokenMap,
} from "../../shared/acoustic-subtitle-aligner.js";
import { normalizeBulgarianCarTextForStudioTts } from "../../shared/bulgarian-tts-normalizer.js";
import {
  buildListingAutoScript,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine.js";
import {
  rankGeminiModels,
  resolveGeminiTextModelsForChoice,
  TEXT_SCRIPT_MODEL_OPTIONS_BG,
} from "../../shared/gemini-model-resolver.js";
import {
  buildDeterministicBulgarianScript,
  categorizeExtras,
  formatNaturalSpokenColorPhraseBg,
  generateBulgarianScriptWithGeminiChoice,
  resolveExactSpokenCarColorBg,
  sanitizeSpokenBulgarianScriptCopy,
} from "../../shared/script-sync.js";
import type { CarListing, ScriptSegment } from "../../shared/types.js";
import {
  canResolveTextFromPrebundledMap,
  synthesizeClipDirectorStudioNarration,
  synthesizeSampleLockedBrowserTimeline,
} from "../../client/browser-tts.js";

function makeFixtureCar(overrides: Partial<CarListing> = {}): CarListing {
  return {
    id: "isauto_test_1",
    externalId: "11793115798774775",
    source: "mobile_bg",
    sourceUrl: "https://isautovarna.mobile.bg",
    title: "Audi A3 2.0TDI Sline",
    priceText: "24 900 EUR",
    priceEur: 24900,
    specs: {
      make: "Audi",
      model: "A3",
      year: 2021,
      fuel: "Дизел",
      powerHp: 150,
      displacementCc: 1968,
      transmission: "Автоматична",
      bodyType: "Хечбек",
      mileageKm: 112000,
      color: "Тъмно син мет.",
      euroStandard: "Евро 6",
      city: "Варна",
    },
    extras: [
      "Металическа боя",
      "металик боя",
      "04HA",
      "0417",
      "9. 5x20 / 10x20 (AMG",
      "Sline",
      "Burmester",
      "HuD",
      "Камера360",
      "Дистроник",
      "Обдухване",
      "Алкантар",
      "4Matic",
    ],
    exteriorExtras: ["Металическа боя", "металик боя", "04HA", "9. 5x20 / 10x20 (AMG", "Sline", "Камера360"],
    interiorExtras: ["0417", "Burmester", "HuD", "Дистроник", "Обдухване", "Алкантар"],
    description: "Автомобилът е в безупречно състояние, плътно боядисано боядисване, БОЯДИСВАНЕ - ЗАЩИТА.",
    dealerName: "IS AUTO ВАРНА",
    dealerCity: "Варна",
    dealerAddress: "Варна, Бизнес парк сграда Б6",
    dealerPhone: "0899 266 666",
    photos: [],
    isOutdoorDaylight: true,
    outdoorConfidence: 0.96,
    outdoorSummary: "БЕЗ шатра",
    carSignature: "sig_test_1",
    scannedAt: Date.now(),
    ...overrides,
  };
}

function makeClipSummary(idx: number, zone: "exterior" | "interior"): ClipOpticalSummary {
  return {
    clipIndex: idx,
    clipId: `clip_${idx}`,
    filename: `clip_${idx}.mp4`,
    duration: 4.5,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: 120,
    stdLuma: 45,
    p5Luma: 18,
    p95Luma: 235,
    meanSaturation: 0.3,
    warmthBias: 1,
    sharpnessScore: 24,
    subjectCenterX: 0.5,
    subjectCenterY: 0.5,
    subjectWidthRatio: 0.72,
    recommendedFraming: "smart_crop",
    autoExposureOffset: 0,
    autoTempOffset: 0,
    autoShadowsLift: 0,
    autoHighlightsRecover: 0,
    hasAudioTrack: true,
    hasHumanSpeech: false,
    speechRatio: 0,
    speechIntervals: [],
    peakAudioDb: -16,
    audioRole: "broll",
    included: true,
    trimStartSec: 0,
    trimEndSec: 4.5,
    zone,
    shotTag: zone === "interior" ? "int_cockpit" : "ext_front_34",
  };
}

function testExactColorAndFeatureExplanationsZeroMetallicPaintJargon(): void {
  console.log("1. Testing exact car color resolution, feature explanations ('кое кое е'), and ZERO 'металическа боя'...");

  const audi = makeFixtureCar();
  const exactColor = resolveExactSpokenCarColorBg(audi);
  assert.equal(exactColor, "тъмносин металик", `Expected 'тъмносин металик', got '${exactColor}'`);
  assert.equal(formatNaturalSpokenColorPhraseBg(audi).trim(), "в тъмносин металик");

  // When specs.color is "Черен" and extras has "Металическа боя", fuse into exact "в черен металик" (never "металическа боя")!
  const blackWithMetallicExtra = makeFixtureCar({
    specs: { ...audi.specs, color: "Черен" },
  });
  assert.equal(formatNaturalSpokenColorPhraseBg(blackWithMetallicExtra).trim(), "в черен металик");

  // True solid paint without metallic extra -> "в черен цвят"
  const blackSolid = makeFixtureCar({
    specs: { ...audi.specs, color: "Черен" },
    extras: ["LED фарове"],
    exteriorExtras: ["LED фарове"],
    description: "Перфектно състояние.",
  });
  assert.equal(formatNaturalSpokenColorPhraseBg(blackSolid).trim(), "в черен цвят");

  const genericMetallicOnly = makeFixtureCar({
    specs: { ...audi.specs, color: "Металик" },
    description: "Перфектен син металик лак и салон.",
  });
  assert.equal(resolveExactSpokenCarColorBg(genericMetallicOnly), "син металик");

  const cat = categorizeExtras(audi.extras);
  const allClean = [...cat.exteriorExtras, ...cat.interiorExtras].join(" | ");
  assert.equal(/металическ|металик боя|04HA|0417|\(AMG/iu.test(allClean), false, `Dirty extras leaked: ${allClean}`);

  for (const preset of ["dynamic_reel", "luxury_review", "leasing_offer"] as const) {
    const segs = buildDeterministicBulgarianScript(audi, preset);
    const joined = segs.map((s) => s.text).join(" ");
    assert.equal(
      /метал(?:ическ[аои]|ик|н[аои])\s+боя|плътно боядисан|04HA|0417|\(AMG/iu.test(joined),
      false,
      `Preset ${preset} leaked forbidden paint jargon or raw VIN code: ${joined}`,
    );
    assert.equal(
      joined.includes("тъмносин металик"),
      true,
      `Preset ${preset} must state exact color 'тъмносин металик': ${joined}`,
    );
    assert.equal(
      /премиум озвучаване Burmester|Head-Up дисплей на предното стъкло|360-градусови камери|дистроник адаптивен автопилот|20-цолови AMG алуминиеви джанти/iu.test(
        joined,
      ),
      true,
      `Preset ${preset} must explain shorthand features clearly ('кое кое е'): ${joined}`,
    );
  }

  console.log("   ✔ Zero 'металическа боя', exact color stated naturally, and shorthand features explained clearly.");
}

function testPhoneticNormalizationAndSubtitleAlignerParity(): void {
  console.log("2. Testing Bulgarian phonetic TTS pronunciation & 100% DisplayToSpokenMap token parity...");

  const samples = [
    {
      input: "Audi A3 2.0TDI Sline в тъмносин металик с 20-цолови джанти.",
      mustInclude: ["Ауди", "А три", "две нула Те Де И", "Ес Лайн", "двадесет цолови"],
    },
    {
      input: "BMW 740 d xDrive и BMW X7 M60I с Harman Kardon и Bower&Wilkins.",
      mustInclude: [
        "Бе Ем Ве",
        "седемстотин и четиридесет Де",
        "Екс седем Ем шестдесет И",
        "Харман Кардън",
        "Бауърс енд Уилкинс",
      ],
    },
    {
      input: "Mercedes-Benz EQE 300 с батерия 100 kWh, MBUX Hyperscreen и Airmatic.",
      mustInclude: ["Мерцедес", "Е Кю Е", "киловатчаса", "Ем Би Ю Екс", "Хайпърскрийн", "Еърматик"],
    },
    {
      input: "Цвят Тъмно син мет. и M-Packet изпълнение.",
      mustInclude: ["металик", "Ем Пакет"],
    },
  ];

  for (const sample of samples) {
    const norm = normalizeBulgarianCarTextForStudioTts(sample.input);
    const singleMap = buildSingleTextDisplayToSpokenMap(sample.input);
    assert.equal(
      singleMap.unifiedSpokenText,
      norm,
      `Token aligner mismatch for "${sample.input}":\n  map:  ${singleMap.unifiedSpokenText}\n  norm: ${norm}`,
    );
    for (const expected of sample.mustInclude) {
      assert.equal(
        norm.includes(expected),
        true,
        `Expected phonetic output "${norm}" to include "${expected}"`,
      );
    }
  }

  const car = makeFixtureCar({
    title: "Mercedes-Benz EQE 300 100 kWh AMG",
    specs: { ...makeFixtureCar().specs, make: "Mercedes-Benz", model: "EQE 300", color: "Син металик" },
  });
  const segs = buildDeterministicBulgarianScript(car, "dynamic_reel");
  const segMap = buildDisplayToSpokenMapForSegments(segs);
  for (let i = 0; i < segs.length; i++) {
    const directNorm = normalizeBulgarianCarTextForStudioTts(segs[i].text)
      .replace(/\s*[—–]\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const fromSegMap = segMap.segmentSpokenTexts[i];
    assert.equal(
      fromSegMap,
      directNorm,
      `Segment ${i} aligner tokens diverged from studio normalizer:\n  segMap: ${fromSegMap}\n  direct: ${directNorm}`,
    );
  }

  console.log("   ✔ All automotive models, displacements (2.0TDI, 740 d, EQE, kWh, 20-цолови) normalize cleanly with 1:1 aligner parity.");
}

async function testGeminiTextModelChoiceAndProThoughtHandling(): Promise<void> {
  console.log("3. Testing AI script model ranking (Gemini 2.5 Pro > Flash > Flash-Lite) and thought-part JSON parsing...");

  assert.equal(TEXT_SCRIPT_MODEL_OPTIONS_BG.some((o) => o.id === "gemini-2.5-pro"), true);
  assert.equal(TEXT_SCRIPT_MODEL_OPTIONS_BG.some((o) => o.id === "auto_pro"), true);

  const ranked = rankGeminiModels(
    [
      "gemini-2.5-flash-lite",
      "gemini-2.0-flash",
      "gemini-2.5-flash",
      "gemini-2.5-pro",
    ],
    "chat_pro",
  );
  assert.equal(ranked[0], "gemini-2.5-pro", `Expected gemini-2.5-pro #1 for chat_pro, got ${ranked.join(", ")}`);
  assert.equal(
    ranked.indexOf("gemini-2.5-flash") < ranked.indexOf("gemini-2.5-flash-lite"),
    true,
    "Full gemini-2.5-flash must rank ahead of flash-lite",
  );

  const proExplicit = await resolveGeminiTextModelsForChoice("", "gemini-2.5-pro");
  assert.equal(proExplicit[0], "gemini-2.5-pro");

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1beta/models?")) {
        return new Response(
          JSON.stringify({
            models: [
              { name: "models/gemini-2.5-flash-lite", supportedGenerationMethods: ["generateContent"] },
              { name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"] },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    thought: true,
                    text: "Thinking about the car color and features before outputting JSON...",
                  },
                  {
                    text: JSON.stringify([
                      {
                        zone: "exterior",
                        label: "Външна визия",
                        text: "Вижте този Audi A3 с металическа боя и спортен Ес Лайн пакет в ИС АУТО Варна!",
                      },
                      {
                        zone: "interior",
                        label: "Интериор",
                        text: "Вътре в салона разполагате с Burmester 3D съраунд озвучаване и Head-Up проекция.",
                      },
                      {
                        zone: "exterior",
                        label: "Лизинг и финал",
                        text: "Двулитров дизел със сто и петдесет коня и удобен лизинг. Очакваме ви във Варна!",
                      },
                    ]),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const car = makeFixtureCar();
    const res = await generateBulgarianScriptWithGeminiChoice({
      car,
      apiKey: "AIzaSyFakeUnitTestKey123456789",
      modelChoice: "auto_pro",
      preset: "dynamic_reel",
      throwOnError: true,
    });
    assert.ok(res, "Expected Gemini script result");
    assert.equal(res!.modelUsed, "gemini-2.5-pro");
    const fullText = res!.segments.map((s) => s.text).join(" ");
    assert.equal(
      /металическа боя/iu.test(fullText),
      false,
      `sanitizeSpokenBulgarianScriptCopy must strip accidental 'металическа боя': ${fullText}`,
    );
    assert.equal(
      fullText.includes("тъмносин металик"),
      true,
      `Sanitizer must replace forbidden paint jargon with exact color: ${fullText}`,
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  assert.equal(
    sanitizeSpokenBulgarianScriptCopy("Отличава се с металическа боя и панорамен покрив.", "син металик"),
    "Отличава се с цвят син металик и панорамен покрив.",
  );

  console.log("   ✔ Gemini 2.5 Pro ranked #1, thought parts skipped cleanly, and AI copy sanitized.");
}

async function testAllInteriorTemplatesAndSingleUnifiedVoiceGuard(): Promise<void> {
  console.log("4. Testing ClipDirector interior key matching & single-voice guard (no Interior-only Borislav + Exterior Dimitar mix)...");

  const car = makeFixtureCar();
  const clips = [makeClipSummary(0, "exterior"), makeClipSummary(1, "interior")];

  // Previously "А вътре в салона..." sorted alphabetically first in Object.keys(bundle.tts)
  // and was missed by isInteriorKey, causing Segment 0 & Segment 2 to miss prebundled TTS while ONLY Interior matched!
  const prebundledKeys = [
    "А вътре в салона акцент са Burmester 3D съраунд озвучаване и Head-Up проекция на предното стъкло.",
    "Търсите автомобил, който хваща окото веднага? Audi A3 в тъмносин металик ви очаква в ИС АУТО Варна!",
    "Под капака работи двулитров дизелов двигател със 150 конски сили. Очакваме ви в ИС АУТО Варна!",
    "Вижте Audi A3 с металическа боя в ИС АУТО Варна!",
  ];

  const auto = buildListingAutoScript(car, car.title, car.priceEur, clips, prebundledKeys);
  assert.equal(
    /металическа боя/iu.test(auto.voiceoverText),
    false,
    "buildListingAutoScript must reject stale prebundled keys containing 'металическа боя'",
  );
  const autoParas = auto.voiceoverText.split(/\n{2,}/);
  assert.equal(autoParas.length, 3);
  assert.equal(
    autoParas[0].startsWith("Търсите автомобил"),
    true,
    `Exterior paragraph must NOT pick 'А вътре в салона...': got '${autoParas[0]}'`,
  );
  assert.equal(
    autoParas[1].startsWith("А вътре в салона"),
    true,
    `Interior paragraph must match 'А вътре в салона...': got '${autoParas[1]}'`,
  );

  // Verify canResolveTextFromPrebundledMap
  const partialMap = {
    [autoParas[1]]: { audio: "data:audio/mpeg;base64,AAAA", words: [{ word: "вътре", start: 0, end: 0.4 }] },
  };
  assert.equal(canResolveTextFromPrebundledMap(autoParas[1], partialMap), true);
  assert.equal(canResolveTextFromPrebundledMap("Мой редактиран начален текст за екстериора.", partialMap), false);

  // Verify synthesizeSampleLockedBrowserTimeline refuses to mix prebundled Borislav on Segment 1
  // with a different voice on edited Segments 0 & 2, and instead synthesizes ALL 3 segments with 1 unified Gemini Studio voice!
  const editedSegments: ScriptSegment[] = [
    {
      id: "seg_0",
      order: 0,
      label: "Външна част",
      zone: "exterior",
      text: "Мой редактиран текст за Audi A3 в тъмносин металик.",
      assignedPhotoIds: [],
    },
    {
      id: "seg_1",
      order: 1,
      label: "Интериор",
      zone: "interior",
      text: autoParas[1], // <-- Present in partialMap!
      assignedPhotoIds: [],
    },
    {
      id: "seg_2",
      order: 2,
      label: "Финал",
      zone: "exterior",
      text: "Редактиран финал за оглед и тест драйв в ИС АУТО Варна.",
      assignedPhotoIds: [],
    },
  ];

  // Minimal gesture-free AudioContext & window.location stub for Node test environment
  const origWindow = (globalThis as any).window;
  const origAudioCtx = (globalThis as any).AudioContext;
  const origFetch = globalThis.fetch;

  class StubAudioBuffer {
    readonly sampleRate: number;
    readonly length: number;
    readonly duration: number;
    readonly numberOfChannels = 1;
    private readonly ch0: Float32Array;
    constructor(length: number, sampleRate: number) {
      this.length = length;
      this.sampleRate = sampleRate;
      this.duration = length / sampleRate;
      this.ch0 = new Float32Array(length);
    }
    getChannelData(): Float32Array {
      return this.ch0;
    }
  }

  class StubAudioContext {
    sampleRate = 44100;
    state = "running";
    async close() {}
    createBuffer(_channels: number, length: number, sampleRate: number) {
      return new StubAudioBuffer(length, sampleRate);
    }
    async decodeAudioData(ab: ArrayBuffer) {
      // Parse minimal 16-bit PCM WAV header (44 bytes)
      const view = new DataView(ab);
      const sr = view.byteLength >= 44 ? view.getUint32(24, true) || 24000 : 24000;
      const dataBytes = Math.max(2, ab.byteLength - 44);
      const samples = Math.floor(dataBytes / 2);
      const buf = new StubAudioBuffer(samples, sr);
      const out = buf.getChannelData();
      for (let i = 0; i < samples; i++) {
        out[i] = view.getInt16(44 + i * 2, true) / 32768;
      }
      return buf;
    }
  }

  let geminiTtsCalls = 0;
  try {
    (globalThis as any).window = {
      location: { hostname: "orhanislam.github.io" },
      AudioContext: StubAudioContext,
    };
    (globalThis as any).AudioContext = StubAudioContext;

    // 4a. Without any cloud API key and allowOfflinePiperFallback=false, partial prebundled hit MUST reject cleanly
    // rather than mixing Borislav on Interior with another voice!
    await assert.rejects(
      () =>
        synthesizeSampleLockedBrowserTimeline({
          segments: editedSegments,
          engine: "google_free",
          prebundledTtsMap: partialMap,
          allowOfflinePiperFallback: false,
        }),
      /LIVE_CLOUD_BORISLAV_UNAVAILABLE|еднороден облачен глас/u,
    );

    // 4b. With GEMINI_API_KEY present and engine="google_free" (default bootstrap setting!),
    // partial prebundled hit MUST auto-upgrade ALL 3 segments to ONE single Gemini Studio voice (Charon)!
    const sampleCount24k = 12000; // 0.5s 24kHz non-silent sine wave
    const pcm16 = new Int16Array(sampleCount24k);
    for (let i = 0; i < sampleCount24k; i++) {
      pcm16[i] = Math.round(Math.sin((2 * Math.PI * 220 * i) / 24000) * 11000);
    }
    const pcmB64 = Buffer.from(pcm16.buffer).toString("base64");

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1beta/models?")) {
        return new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-2.5-flash-preview-tts",
                supportedGenerationMethods: ["generateContent"],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes(":generateContent")) {
        geminiTtsCalls++;
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: "audio/L16;rate=24000",
                        data: pcmB64,
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch URL in single-voice test: ${url}`);
    }) as typeof fetch;

    const unified = await synthesizeSampleLockedBrowserTimeline({
      segments: editedSegments,
      engine: "google_free",
      prebundledTtsMap: partialMap, // Interior is in partialMap, Exterior & Outro are edited!
      geminiKey: "AIzaSyFakeUnitTestKey123456789",
      geminiVoiceName: "Charon",
    });

    assert.equal(
      geminiTtsCalls,
      3,
      `Expected all 3 segments (Exterior + Interior + Outro) to be synthesized uniformly by Gemini TTS (zero Borislav mix), got ${geminiTtsCalls} calls`,
    );
    assert.equal(
      unified.engineLabel.includes("Google AI Studio") && unified.engineLabel.includes("Charon"),
      true,
      `Expected unified Gemini Studio Charon engineLabel, got '${unified.engineLabel}'`,
    );
    assert.equal(unified.timedSegments.length, 3);
    assert.ok(unified.masterBuffer.duration > 1.0);

    // 4c. ClipDirector `synthesizeClipDirectorStudioNarration` with default `photoStudioEngine: "google_free"`
    // and `voiceChoice: "photo_studio"` must jump straight to unified Gemini Studio `Charon` across all 3 paragraphs!
    geminiTtsCalls = 0;
    const clipDirectorText = [
      "Специално видео представяне на Audi A3 в тъмносин металик.",
      autoParas[1], // <-- Present in partialMap! Still must synthesize with Charon for 100% single-voice unity!
      "Елате за оглед и тест драйв на живо в ИС АУТО Варна.",
    ].join("\n\n");
    const clipDirectorRes = await synthesizeClipDirectorStudioNarration({
      text: clipDirectorText,
      voiceChoice: "photo_studio",
      photoStudioEngine: "google_free",
      prebundledTtsMap: partialMap,
      geminiKey: "AIzaSyFakeUnitTestKey123456789",
      geminiVoiceName: "Charon",
      skipCache: true,
    });
    assert.ok(clipDirectorRes.audioBuffer, "Expected ClipDirector narration audioBuffer");
    assert.equal(
      geminiTtsCalls >= 2,
      true,
      `Expected ClipDirector to synthesize freshly via Gemini TTS, got ${geminiTtsCalls} calls`,
    );
    assert.equal(
      clipDirectorRes.label.includes("Google AI Studio") && clipDirectorRes.label.includes("Charon"),
      true,
      `Expected unified Gemini Studio Charon label in ClipDirector, got '${clipDirectorRes.label}'`,
    );
  } finally {
    globalThis.fetch = origFetch;
    if (origWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = origWindow;
    if (origAudioCtx === undefined) delete (globalThis as any).AudioContext;
    else (globalThis as any).AudioContext = origAudioCtx;
  }

  console.log("   ✔ 100% single-voice timeline enforced across Exterior, Interior, and Outro (zero dual-voice mixing).");
}

async function main(): Promise<void> {
  testExactColorAndFeatureExplanationsZeroMetallicPaintJargon();
  testPhoneticNormalizationAndSubtitleAlignerParity();
  await testGeminiTextModelChoiceAndProThoughtHandling();
  await testAllInteriorTemplatesAndSingleUnifiedVoiceGuard();
  console.log("\nALL EXACT-COLOR, AI MODEL, PRE-RENDER EDIT & SINGLE-VOICE TESTS PASSED!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
