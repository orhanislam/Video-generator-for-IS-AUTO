import assert from "node:assert/strict";
import {
  buildAnalyzedClipsForScript,
  buildAnalyzedClipsSignature,
  formatAnalyzedClipsManifestForPromptBg,
  getAnalyzedClipsZoneSummary,
  getNaturalClipPhraseBg,
} from "../../shared/listing-facts.js";
import {
  buildBulgarianScriptWithMeta,
  buildGeminiBulgarianScriptPrompt,
  generateBulgarianScriptWithGeminiChoice,
  resolveClipGroundedFeaturesForScript,
} from "../../shared/script-sync.js";
import {
  buildListingAutoScript,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine.js";
import { buildAutoShotPlan, evaluateShotRowMatch } from "../../shared/shot-plan.js";
import { generateSynchronizedBulgarianScriptWithMeta } from "../script-generator.js";
import type { CarListing, PhotoShotTag, PhotoZone } from "../../shared/types.js";

function makeRichCar(overrides: Partial<CarListing> = {}): CarListing {
  return {
    id: "isauto_clips_test_1",
    externalId: "9988776655",
    source: "mobile_bg",
    sourceUrl: "https://isautovarna.mobile.bg",
    title: "Mercedes-Benz E 300d AMG Line",
    priceText: "48 900 EUR",
    priceEur: 48900,
    specs: {
      make: "Mercedes-Benz",
      model: "E 300d",
      year: 2022,
      fuel: "Дизел",
      powerHp: 265,
      displacementCc: 1993,
      transmission: "Автоматична",
      bodyType: "Седан",
      mileageKm: 74000,
      color: "Тъмно сив мет.",
      euroStandard: "Euro 6",
      city: "Варна",
    },
    extras: [
      "LED матрични фарове",
      "Алуминиеви джанти 20 цола AMG",
      "Панорамен стъклен покрив",
      "Спортни ауспуси AMG",
      "Кожен салон",
      "Head-Up дисплей",
      "Burmester озвучаване",
      "360 градуса камера",
      "Амбиентно осветление",
      "Подгрев на седалките",
    ],
    exteriorExtras: [
      "LED матрични фарове",
      "Алуминиеви джанти 20 цола AMG",
      "Панорамен стъклен покрив",
      "Спортни ауспуси AMG",
    ],
    interiorExtras: [
      "Кожен салон",
      "Head-Up дисплей",
      "Burmester озвучаване",
      "360 градуса камера",
      "Амбиентно осветление",
      "Подгрев на седалките",
    ],
    description:
      "Първи собственик от Германия, пълна сервизна история в Mercedes, нови летни гуми Michelin. Панорамният покрив и Burmester аудиото правят пътуването удоволствие.",
    dealerName: "IS AUTO ВАРНА",
    dealerCity: "Варна",
    dealerAddress: "Варна, Бизнес парк сграда Б6",
    dealerPhone: "0899 266 666",
    photos: [
      {
        id: "photo_1",
        index: 0,
        url: "https://example.com/1.jpg",
        zone: "exterior",
        zoneConfidence: 0.95,
        zoneReason: "test",
        shotTag: "ext_roof",
        environment: "outdoor_daylight",
        outdoorScore: 0.95,
        environmentReason: "test",
        excluded: false,
      },
      {
        id: "photo_2",
        index: 1,
        url: "https://example.com/2.jpg",
        zone: "interior",
        zoneConfidence: 0.95,
        zoneReason: "test",
        shotTag: "int_hud",
        environment: "indoor_showroom",
        outdoorScore: 0.2,
        environmentReason: "test",
        excluded: false,
      },
    ],
    isOutdoorDaylight: true,
    outdoorConfidence: 0.95,
    outdoorSummary: "БЕЗ шатра",
    carSignature: "sig_clips_test_1",
    scannedAt: Date.now(),
    ...overrides,
  };
}

function makeAnalyzedClip(
  idx: number,
  opts: {
    zone: PhotoZone;
    shotTag: PhotoShotTag;
    exactBadgeBg?: string;
    visionDescriptionBg?: string;
    detectedInteriorFeaturesBg?: string[];
    duration?: number;
    trimStartSec?: number;
    trimEndSec?: number;
    included?: boolean;
    visionSource?: ClipOpticalSummary["visionSource"];
    isMixedWalkaround?: boolean;
    audioRole?: ClipOpticalSummary["audioRole"];
    engineEventRole?: ClipOpticalSummary["engineEventRole"];
    keyframeVisions?: ClipOpticalSummary["keyframeVisions"];
  },
): ClipOpticalSummary {
  const dur = opts.duration ?? 4.2;
  return {
    clipIndex: idx,
    clipId: `clip_${idx}`,
    filename: `clip_${idx}.mp4`,
    duration: dur,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: 125,
    stdLuma: 48,
    p5Luma: 16,
    p95Luma: 238,
    meanSaturation: 0.32,
    warmthBias: 1,
    sharpnessScore: 28,
    subjectCenterX: 0.5,
    subjectCenterY: 0.5,
    subjectWidthRatio: 0.76,
    recommendedFraming: "smart_crop",
    autoExposureOffset: 0,
    autoTempOffset: 0,
    autoShadowsLift: 0,
    autoHighlightsRecover: 0,
    hasAudioTrack: true,
    hasHumanSpeech: false,
    speechRatio: 0,
    speechIntervals: [],
    peakAudioDb: -14,
    audioRole: opts.audioRole ?? "broll",
    engineEventRole: opts.engineEventRole ?? "none",
    included: opts.included ?? true,
    trimStartSec: opts.trimStartSec ?? 0,
    trimEndSec: opts.trimEndSec ?? dur,
    zone: opts.zone,
    shotTag: opts.shotTag,
    exactBadgeBg: opts.exactBadgeBg,
    visionDescriptionBg: opts.visionDescriptionBg,
    detectedInteriorFeaturesBg: opts.detectedInteriorFeaturesBg,
    visionSource: opts.visionSource ?? "gemini_vision",
    isMixedWalkaround: opts.isMixedWalkaround ?? false,
    keyframeVisions: opts.keyframeVisions,
  };
}

async function runTests() {
  console.log("=== Analyzed-clips professional script generation tests ===");

  const car = makeRichCar();

  // 1. Manifest building, signature stability, excluded-clip filtering & natural brand phrases
  {
    const rawClips = [
      makeAnalyzedClip(0, {
        zone: "exterior",
        shotTag: "ext_front_34",
        exactBadgeBg: "ЕКСТЕРИОР · Предна три четвърти",
        visionDescriptionBg: "Тъмно сив Mercedes E-Class отпред на слънце",
        trimStartSec: 0.5,
        trimEndSec: 3.5,
        audioRole: "car_sound",
        engineEventRole: "startup_and_rev",
      }),
      makeAnalyzedClip(1, {
        zone: "exterior",
        shotTag: "ext_wheel",
        exactBadgeBg: "ЕКСТЕРИОР · Джанта AMG",
        visionDescriptionBg: "Близък кадър на 20-цолови джанти AMG",
        trimStartSec: 0,
        trimEndSec: 2.8,
      }),
      makeAnalyzedClip(2, {
        zone: "interior",
        shotTag: "int_gauges",
        exactBadgeBg: "ИНТЕРИОР · Дигитално табло",
        visionDescriptionBg: "Широко дигитално приборно табло",
        detectedInteriorFeaturesBg: ["Дигитално табло"],
        trimStartSec: 0,
        trimEndSec: 3.1,
      }),
      makeAnalyzedClip(3, {
        zone: "interior",
        shotTag: "int_front_seats",
        exactBadgeBg: "ИНТЕРИОР · Кожен салон",
        visionDescriptionBg: "Черни кожени предни седалки в перфектно състояние",
        detectedInteriorFeaturesBg: ["Кожен салон"],
        trimStartSec: 0,
        trimEndSec: 3.4,
      }),
      makeAnalyzedClip(4, {
        zone: "exterior",
        shotTag: "ext_roof",
        included: false,
        visionDescriptionBg: "Изключен клип на покрива",
      }),
    ];

    const analyzed = buildAnalyzedClipsForScript(rawClips);
    assert.equal(analyzed.length, 4, "excluded clips must be omitted");
    assert.equal(analyzed[0].durationSec, 3, "duration must respect trim window");
    assert.equal(analyzed[0].audioRole, "car_sound");

    const summary = getAnalyzedClipsZoneSummary(analyzed);
    assert.equal(summary.hasClips, true);
    assert.equal(summary.hasExterior, true);
    assert.equal(summary.hasInterior, true);
    assert.equal(summary.hasEngineSound, true);
    assert.equal(summary.exteriorClipCount, 2);
    assert.equal(summary.interiorClipCount, 2);

    const manifest = formatAnalyzedClipsManifestForPromptBg(analyzed);
    assert.ok(manifest.includes("Тъмно сив Mercedes E-Class отпред"), "manifest must carry visualDescriptionBg");
    assert.ok(manifest.includes("20-цолови джанти AMG"), "manifest must carry wheel description");
    assert.ok(manifest.includes("реален звук от двигателя/ауспуха"), "manifest must flag engine sound clip");
    assert.ok(!manifest.includes("Изключен клип"), "excluded clip must not appear in manifest");

    const sig1 = buildAnalyzedClipsSignature(rawClips);
    const sig2 = buildAnalyzedClipsSignature(rawClips);
    assert.equal(sig1, sig2, "signature must be deterministic");
    const changed = rawClips.map((c, i) => (i === 1 ? { ...c, shotTag: "ext_headlight" as PhotoShotTag } : c));
    assert.notEqual(sig1, buildAnalyzedClipsSignature(changed), "signature must change when a shot tag changes");

    assert.equal(
      getNaturalClipPhraseBg("int_audio", "ИНТЕРИОР · Озвучаване Burmester"),
      "премиум озвучаване Burmester",
    );
    assert.equal(
      getNaturalClipPhraseBg("ext_brakes", "ЕКСТЕРИОР · Керамични спирачки"),
      "керамични спирачки",
    );
  }

  // 2. Strict clip-grounded feature resolution: keeps visible clip features in order, omits unshown extras
  {
    const analyzed = buildAnalyzedClipsForScript([
      makeAnalyzedClip(0, { zone: "exterior", shotTag: "ext_exhaust", exactBadgeBg: "ЕКСТЕРИОР · Ауспуси" }),
      makeAnalyzedClip(1, { zone: "exterior", shotTag: "ext_wheel", exactBadgeBg: "ЕКСТЕРИОР · Джанта" }),
      makeAnalyzedClip(2, {
        zone: "interior",
        shotTag: "int_audio",
        exactBadgeBg: "ИНТЕРИОР · Озвучаване Burmester",
      }),
      makeAnalyzedClip(3, {
        zone: "interior",
        shotTag: "int_gauges",
        exactBadgeBg: "ИНТЕРИОР · Дигитално табло",
      }),
    ]);

    const resolved = resolveClipGroundedFeaturesForScript(
      analyzed,
      car.exteriorExtras,
      car.interiorExtras,
    );
    const extJoined = resolved.exteriorHighlights.join(" | ");
    const intJoined = resolved.interiorHighlights.join(" | ");
    assert.ok(resolved.unshownExcludedCount >= 4, `expected excluded unshown extras >= 4, got ${resolved.unshownExcludedCount}`);

    assert.ok(/ауспус/iu.test(resolved.exteriorHighlights[0] || ""), `exhaust clip must come first: ${extJoined}`);
    assert.ok(/джант/iu.test(extJoined), `wheel clip must keep wheels: ${extJoined}`);
    assert.ok(!/панорам/iu.test(extJoined), `unshown panoramic roof must be omitted: ${extJoined}`);
    assert.ok(!/матричн|фаров/iu.test(extJoined), `unshown headlights must be omitted: ${extJoined}`);

    assert.ok(/Burmester/iu.test(resolved.interiorHighlights[0] || ""), `audio clip must keep Burmester first: ${intJoined}`);
    assert.ok(/дигитално табло/iu.test(intJoined), `gauges clip not in listing must inject natural phrase: ${intJoined}`);
    assert.ok(!/Head-Up|360|амбиент/iu.test(intJoined), `unshown HUD/360/ambient must be omitted: ${intJoined}`);
  }

  // 3. Mixed Exterior+Interior analyzed clips: 3 scenes, clip-grounded, ignores stale Photo Studio prebundledTtsKeys
  {
    const mixedClips = [
      makeAnalyzedClip(0, {
        zone: "exterior",
        shotTag: "ext_front_34",
        visionDescriptionBg: "Тъмно сив Mercedes-Benz E 300d отпред",
      }),
      makeAnalyzedClip(1, {
        zone: "exterior",
        shotTag: "ext_wheel",
        visionDescriptionBg: "20-цолови алуминиеви джанти AMG",
      }),
      makeAnalyzedClip(2, {
        zone: "interior",
        shotTag: "int_gauges",
        detectedInteriorFeaturesBg: ["Дигитално табло"],
        visionDescriptionBg: "Дигитално табло зад волана",
      }),
      makeAnalyzedClip(3, {
        zone: "interior",
        shotTag: "int_front_seats",
        detectedInteriorFeaturesBg: ["Кожен салон"],
        visionDescriptionBg: "Черни кожени седалки",
      }),
    ];

    const stalePhotoStudioKey =
      "Старият текст от Фото Студио с панорамен стъклен покрив и Burmester озвучаване и Head-Up дисплей.";
    const gen = buildListingAutoScript(car, car.title, car.priceEur, mixedClips, [stalePhotoStudioKey]);

    assert.notEqual(
      gen.voiceoverText,
      stalePhotoStudioKey,
      "real analyzed clips must NEVER be overwritten by stale Photo Studio prebundledTtsKeys",
    );
    assert.equal(gen.voiceoverText.split(/\n\n+/).length, 3, "mixed clips must produce 3 scenes");
    assert.ok(/джант/iu.test(gen.voiceoverText), `expected wheels in mixed script: ${gen.voiceoverText}`);
    assert.ok(/дигитално табло|кожен салон/iu.test(gen.voiceoverText), `expected cabin features: ${gen.voiceoverText}`);
    assert.ok(
      !/панорам|Burmester|Head-Up|360|ауспус/iu.test(gen.voiceoverText),
      `unshown listing extras leaked into clip-driven script: ${gen.voiceoverText}`,
    );

    // ShotPlan built from this script should have 0 feature mismatches!
    const rows = buildAutoShotPlan({
      clips: mixedClips,
      voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
      carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
      ttsDurationSec: 18,
      outroEnabled: true,
      speedRampsEnabled: false,
      voiceoverText: gen.voiceoverText,
    });
    assert.ok(rows.length >= 2, "shotPlan must have rows");
    const visualMismatches = rows.filter((r) => {
      const m = evaluateShotRowMatch(r, mixedClips);
      return m.status === "mismatch" && !/скоростна кутия/iu.test(r.text);
    });
    assert.equal(
      visualMismatches.length,
      0,
      `expected 0 visual highlight mismatches, got: ${visualMismatches.map((m) => m.text).join(" | ")}`,
    );
    const matchedRows = rows.filter((r) => evaluateShotRowMatch(r, mixedClips).status === "match");
    assert.ok(matchedRows.length >= 2, `expected >= 2 exact clip-to-text matched rows, got ${matchedRows.length}`);
  }

  // 4. Exterior-only analyzed clips: 2 scenes (exterior + closing), ZERO interior talk!
  {
    const extOnlyClips = [
      makeAnalyzedClip(0, {
        zone: "exterior",
        shotTag: "ext_front_34",
        visionDescriptionBg: "Поглед отпред на тъмно сивия седан",
      }),
      makeAnalyzedClip(1, {
        zone: "exterior",
        shotTag: "ext_headlight",
        visionDescriptionBg: "LED матрични предни фарове",
      }),
      makeAnalyzedClip(2, {
        zone: "exterior",
        shotTag: "ext_wheel",
        visionDescriptionBg: "Алуминиеви джанти AMG",
      }),
    ];

    const analyzed = buildAnalyzedClipsForScript(extOnlyClips);
    const meta = buildBulgarianScriptWithMeta(car, "dynamic_reel", { analyzedClips: analyzed });
    assert.deepEqual(
      meta.segments.map((s) => s.id),
      ["seg_ext_hook", "seg_ext_specs_cta"],
      `exterior-only clips must produce [seg_ext_hook, seg_ext_specs_cta], got ${meta.segments.map((s) => s.id).join(",")}`,
    );
    assert.deepEqual(
      meta.segments.map((s) => s.zone),
      ["exterior", "exterior"],
    );
    const fullText = meta.segments.map((s) => s.text).join("\n\n");
    assert.ok(/фар|джант/iu.test(fullText), `expected exterior clip features: ${fullText}`);
    assert.ok(
      !/влизаме вътре|кожен салон|Burmester|Head-Up|панорам/iu.test(fullText),
      `interior/unshown features leaked into exterior-only script: ${fullText}`,
    );

    const auto = buildListingAutoScript(car, car.title, car.priceEur, extOnlyClips);
    assert.equal(auto.voiceoverText.split(/\n\n+/).length, 2, "exterior-only auto script must have 2 paragraphs");
  }

  // 5. Interior-only analyzed clips: 2 scenes (interior + closing), ZERO exterior visual claims!
  {
    const intOnlyClips = [
      makeAnalyzedClip(0, {
        zone: "interior",
        shotTag: "int_cockpit",
        detectedInteriorFeaturesBg: ["Кожен салон"],
        visionDescriptionBg: "Кокпит с волан и дигитален дисплей",
      }),
      makeAnalyzedClip(1, {
        zone: "interior",
        shotTag: "int_hud",
        detectedInteriorFeaturesBg: ["Head-Up дисплей"],
        visionDescriptionBg: "Проекция Head-Up дисплей на стъклото",
      }),
    ];

    const analyzed = buildAnalyzedClipsForScript(intOnlyClips);
    const meta = buildBulgarianScriptWithMeta(car, "luxury_review", { analyzedClips: analyzed });
    assert.deepEqual(
      meta.segments.map((s) => s.id),
      ["seg_int_cabin", "seg_ext_specs_cta"],
      `interior-only clips must produce [seg_int_cabin, seg_ext_specs_cta], got ${meta.segments.map((s) => s.id).join(",")}`,
    );
    assert.deepEqual(
      meta.segments.map((s) => s.zone),
      ["interior", "interior"],
    );
    const fullText = meta.segments.map((s) => s.text).join("\n\n");
    assert.ok(/Mercedes/i.test(fullText), `car title must still be spoken in interior-only opening: ${fullText}`);
    assert.ok(/Head-Up|хед-ъп|салон|табло/iu.test(fullText), `expected interior clip features: ${fullText}`);
    assert.ok(
      !/матрични|джанти 20|панорам|ауспус/iu.test(fullText),
      `unshown exterior features leaked into interior-only script: ${fullText}`,
    );
  }

  // 6. Single mixed walkaround clip -> produces full 3 scenes (exterior + interior + closing)
  {
    const walkClip = makeAnalyzedClip(0, {
      zone: "exterior",
      shotTag: "ext_front_34",
      isMixedWalkaround: true,
      duration: 12,
      trimEndSec: 12,
      keyframeVisions: [
        { tSec: 1, zone: "exterior", shotTag: "ext_front_34", exactBadgeBg: "ЕКСТЕРИОР · Предна 3/4", confidence: 0.94 },
        { tSec: 5, zone: "exterior", shotTag: "ext_wheel", exactBadgeBg: "ЕКСТЕРИОР · Джанта", confidence: 0.92 },
        { tSec: 9, zone: "interior", shotTag: "int_front_seats", exactBadgeBg: "ИНТЕРИОР · Кожен салон", confidence: 0.93 },
      ],
    });
    const analyzed = buildAnalyzedClipsForScript([walkClip]);
    const walkManifest = formatAnalyzedClipsManifestForPromptBg(analyzed);
    assert.ok(walkManifest.includes("Движение в клипа:"), `walkaround manifest must include keyframe flow: ${walkManifest}`);
    const meta = buildBulgarianScriptWithMeta(car, "dynamic_reel", { analyzedClips: analyzed });
    assert.deepEqual(
      meta.segments.map((s) => s.id),
      ["seg_ext_hook", "seg_int_cabin", "seg_ext_specs_cta"],
      "walkaround clip must yield all 3 scenes",
    );
    assert.deepEqual(
      meta.segments.map((s) => s.zone),
      ["exterior", "interior", "exterior"],
    );
  }

  // 7. Custom car (car === null) with analyzed exterior + interior detail clips
  {
    const customClips = [
      makeAnalyzedClip(0, { zone: "exterior", shotTag: "ext_headlight", exactBadgeBg: "ЕКСТЕРИОР · Матрични LED фарове" }),
      makeAnalyzedClip(1, { zone: "interior", shotTag: "int_audio", exactBadgeBg: "ИНТЕРИОР · Озвучаване Harman Kardon" }),
    ];
    const auto = buildListingAutoScript(null, "BMW X5 40d M Sport", 69900, customClips);
    assert.ok(/BMW X5/i.test(auto.voiceoverText));
    assert.ok(/матрични LED фарове/iu.test(auto.voiceoverText), `missing exterior clip phrase: ${auto.voiceoverText}`);
    assert.ok(/Harman Kardon/iu.test(auto.voiceoverText), `missing interior clip brand: ${auto.voiceoverText}`);
  }

  // 8. Gemini prompt & mocked API response: strict clip manifest, filtered extras, dynamic 2-scene vs 3-scene JSON
  {
    const extOnlyAnalyzed = buildAnalyzedClipsForScript([
      makeAnalyzedClip(0, {
        zone: "exterior",
        shotTag: "ext_front_34",
        visionDescriptionBg: "Спортна предница на Mercedes E 300d в движение",
        audioRole: "car_sound",
        engineEventRole: "rev",
      }),
      makeAnalyzedClip(1, {
        zone: "exterior",
        shotTag: "ext_wheel",
        visionDescriptionBg: "Блестящи 20-цолови AMG джанти в близък план",
      }),
    ]);

    const extPrompt = buildGeminiBulgarianScriptPrompt(
      car,
      "dynamic_reel",
      "Спортен фокус",
      undefined,
      undefined,
      undefined,
      extOnlyAnalyzed,
    );
    assert.ok(extPrompt.includes("АНАЛИЗИРАНИ КЛИПОВЕ В ТОЧЕН РЕД"), "prompt must include analyzed clips manifest header");
    assert.ok(extPrompt.includes("Блестящи 20-цолови AMG джанти"), "prompt must include visionDescriptionBg");
    assert.ok(extPrompt.includes("НЯМА качени интериорни клипове"), "exterior-only prompt must forbid interior scene");
    assert.ok(extPrompt.includes("JSON масив от 2 обекта"), "exterior-only prompt must request 2 scenes");
    assert.ok(extPrompt.includes("РЕАЛЕН ЗВУК НА ДВИГАТЕЛЯ"), "prompt must include engine sound cue");
    const preDescBlock = extPrompt.split("Пълно описание от обявата")[0] || "";
    assert.ok(
      !preDescBlock.includes("Панорамен"),
      `unshown panoramic roof must be filtered out of exterior extras in prompt: ${preDescBlock}`,
    );
    assert.ok(
      !preDescBlock.includes("Burmester"),
      `unshown Burmester must be filtered out of interior extras in prompt: ${preDescBlock}`,
    );
    const readyFactsLine =
      extPrompt.split("Готови факти от описанието")[1]?.split("\n")[0] || "";
    assert.ok(
      !readyFactsLine.includes("Панорамният") && !readyFactsLine.includes("Burmester"),
      `unshown visual facts must be filtered from ready facts line: ${readyFactsLine}`,
    );

    const intOnlyAnalyzed = buildAnalyzedClipsForScript([
      makeAnalyzedClip(0, {
        zone: "interior",
        shotTag: "int_ambient",
        visionDescriptionBg: "Многоцветно амбиентно осветление в салона",
      }),
    ]);
    const intPrompt = buildGeminiBulgarianScriptPrompt(
      car,
      "luxury_review",
      "Премиум салон",
      undefined,
      undefined,
      undefined,
      intOnlyAnalyzed,
    );
    assert.ok(intPrompt.includes("НЯМА качени външни клипове"), "interior-only prompt must forbid exterior visuals");
    assert.ok(intPrompt.includes("JSON масив от 2 обекта"), "interior-only prompt must request 2 scenes");

    // Mock Gemini REST response to test end-to-end parsing for exterior-only 2-scene response
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: any) => {
        const url = String(input || "");
        if (url.includes("/models?")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              models: [{ name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"] }],
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify([
                        {
                          label: "Външна визия и Hook",
                          zone: "exterior",
                          text: "Погледнете този тъмно сив Mercedes-Benz E 300d с агресивни 20-цолови джанти AMG и пълна сервизна история.",
                        },
                        {
                          label: "Двигател, лизинг и ИС АУТО Варна",
                          zone: "exterior",
                          text: "Цената е 48 900 евро. Обадете се на 0899 266 666 в IS AUTO Варна.",
                        },
                      ]),
                    },
                  ],
                },
              },
            ],
          }),
        } as unknown as Response;
      }) as typeof fetch;

      const geminiRes = await generateBulgarianScriptWithGeminiChoice({
        car,
        apiKey: "AIzaSyFakeKeyForUnitTestOnly123456",
        modelChoice: "gemini-2.5-pro",
        preset: "dynamic_reel",
        analyzedClips: extOnlyAnalyzed,
      });

      assert.ok(geminiRes, "Gemini choice generator must return parsed result");
      assert.equal(geminiRes.segments.length, 2, "exterior-only Gemini response must keep 2 segments");
      assert.deepEqual(
        geminiRes.segments.map((s) => s.zone),
        ["exterior", "exterior"],
      );
      assert.ok(/джанти AMG/i.test(geminiRes.segments[0].text));
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // 9. Server script-generator forwards analyzedClips cleanly
  {
    const extOnlyAnalyzed = buildAnalyzedClipsForScript([
      makeAnalyzedClip(0, { zone: "exterior", shotTag: "ext_front_34" }),
      makeAnalyzedClip(1, { zone: "exterior", shotTag: "ext_exhaust" }),
    ]);
    const serverRes = await generateSynchronizedBulgarianScriptWithMeta(car, {
      preset: "dynamic_reel",
      geminiTextModel: "template_bg",
      analyzedClips: extOnlyAnalyzed,
    });
    assert.deepEqual(
      serverRes.segments.map((s) => s.id),
      ["seg_ext_hook", "seg_ext_specs_cta"],
      "server script generator must forward analyzedClips to clip-driven engine",
    );
    assert.deepEqual(
      serverRes.segments.map((s) => s.zone),
      ["exterior", "exterior"],
    );
  }

  console.log("✅ analyzed-clips-script: all assertions passed");
}

runTests().catch((err) => {
  console.error("❌ analyzed-clips-script test failed:", err);
  process.exit(1);
});
