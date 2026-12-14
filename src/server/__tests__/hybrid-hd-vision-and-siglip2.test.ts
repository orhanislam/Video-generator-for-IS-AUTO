import assert from "node:assert/strict";
import {
  FALLBACK_GEMINI_VISION_MODELS,
  rankGeminiModels,
} from "../../shared/gemini-model-resolver.js";
import {
  CLIP_EXT_FEATURE_DEFS,
  CLIP_INT_FEATURE_DEFS,
  VALID_PHOTO_SHOT_TAGS,
  buildGeminiExactPhotoBatchPrompt,
  parseGeminiExactPhotoBatchResponse,
} from "../../shared/photo-shot-tags.js";
import {
  GEMINI_CLIP_VISION_RESPONSE_SCHEMA,
  NEURAL_EXT_TAG_ENSEMBLES,
  NEURAL_INT_TAG_ENSEMBLES,
  NEURAL_VISION_MODEL_CANDIDATES,
  NEURAL_ZONE_EXT_PROMPTS,
  NEURAL_ZONE_INT_PROMPTS,
  analyzeClipBatchesWithGeminiVision,
  buildClipVisionFingerprint,
  buildGeminiClipVisionRequestBody,
  chooseClipFrameMediaResolution,
  collectAllNeuralVisionPrompts,
  identifyCarListingFromHeroFramesWithGemini,
  parseGeminiClipVisionBatchResponse,
  scoreNeuralShotTagEnsemble,
  scoreNeuralZoneEnsemble,
  supportsGeminiMediaResolutionParam,
  type ClipVisionBatchItem,
} from "../../shared/vision-recognition.js";
import {
  autoIdentifyCarAndInteriorFromClips,
  clearClipVisionCache,
  type LoadedDirectorClip,
} from "../../client/clip-analyzer.js";

function testVisionModelRanking() {
  console.log("1. Testing Gemini 'vision' surface model ranking...");
  const ranked = rankGeminiModels(
    [
      "models/gemini-3.8-flash-tts",
      "models/gemini-3.5-flash-lite",
      "models/gemini-4-carbon",
      "models/gemini-4-neon",
      "models/gemini-4-hydrogen",
      "models/gemini-3.8-flash",
      "models/gemini-omni-1.2-flash",
      "models/gemini-3.5-transcribe",
      "models/gemini-2.5-flash",
    ],
    "vision",
  );
  assert.equal(ranked[0], "gemini-4-hydrogen", "Gemini 4 Hydrogen must rank #1 for vision");
  assert.equal(ranked[1], "gemini-3.8-flash", "Gemini 3.8 Flash must rank #2 for vision");
  assert.ok(
    ranked.indexOf("gemini-3.8-flash") < ranked.indexOf("gemini-3.5-flash-lite"),
    "Full Flash must outrank Flash-Lite for vision accuracy",
  );
  assert.ok(!ranked.some((m) => /tts|omni|transcribe|carbon|neon/i.test(m)));
  assert.ok(FALLBACK_GEMINI_VISION_MODELS.includes("gemini-4-hydrogen"));
  assert.equal(supportsGeminiMediaResolutionParam("gemini-4-hydrogen"), true);
  assert.equal(supportsGeminiMediaResolutionParam("gemini-3.8-flash"), true);
  assert.equal(supportsGeminiMediaResolutionParam("gemini-2.5-flash"), false);
  console.log("   ✔ Gemini vision model ranking OK");
}

function testCompleteAutomotiveShotCoverageAndSiglip2Ensembles() {
  console.log("2. Testing full 30-tag SigLIP 2 / CLIP multi-prompt coverage and scoring...");
  // Verify every single valid PhotoShotTag is covered by SigLIP 2 ensembles
  const coveredTags = new Set([
    ...NEURAL_EXT_TAG_ENSEMBLES.map((e) => e.shotTag),
    ...NEURAL_INT_TAG_ENSEMBLES.map((e) => e.shotTag),
  ]);
  for (const tag of VALID_PHOTO_SHOT_TAGS) {
    assert.ok(coveredTags.has(tag), `Missing SigLIP 2 ensemble for shotTag=${tag}`);
  }
  assert.ok(CLIP_EXT_FEATURE_DEFS.some((d) => d.shotTag === "ext_grille"));
  assert.ok(CLIP_INT_FEATURE_DEFS.some((d) => d.shotTag === "int_ambient"));
  assert.ok(collectAllNeuralVisionPrompts().length >= 65);

  // Verify SigLIP 2 is prioritized ahead of legacy CLIP and avoids CPU int8 ConvInteger trap
  assert.equal(NEURAL_VISION_MODEL_CANDIDATES[0].family, "siglip2");
  assert.equal(NEURAL_VISION_MODEL_CANDIDATES[0].inputSize, 384);
  assert.ok(
    !NEURAL_VISION_MODEL_CANDIDATES[0].preferredDtypesCpu.includes("int8") &&
      !NEURAL_VISION_MODEL_CANDIDATES[0].preferredDtypesCpu.includes("q8"),
    "SigLIP 2 CPU config must avoid broken int8 ConvInteger quantization",
  );

  // Verify SigLIP 2 low-magnitude sigmoid probabilities score Exterior vs Interior cleanly
  const siglipIntPreds = [
    ...NEURAL_ZONE_EXT_PROMPTS.map((label) => ({ label, score: 0.004 })),
    ...NEURAL_ZONE_INT_PROMPTS.map((label, idx) => ({ label, score: idx < 2 ? 0.14 : 0.05 })),
  ];
  const zRes = scoreNeuralZoneEnsemble(siglipIntPreds);
  assert.ok(zRes.intScore > 0.9, `Expected strong interior score from SigLIP sigmoids, got ${zRes.intScore}`);

  // Verify int_ambient detection
  const ambientPreds = NEURAL_INT_TAG_ENSEMBLES.flatMap((e) =>
    e.prompts.map((label) => ({
      label,
      score: e.shotTag === "int_ambient" ? 0.21 : 0.02,
    })),
  );
  const ambRes = scoreNeuralShotTagEnsemble(ambientPreds, "interior");
  assert.equal(ambRes.shotTag, "int_ambient");
  assert.ok(ambRes.relativeConfidence >= 0.85);

  // Verify close-up mirror hijack protection on a full-car exterior shot
  const mirrorHijackPreds = NEURAL_EXT_TAG_ENSEMBLES.flatMap((e) =>
    e.prompts.map((label) => ({
      label,
      score:
        e.shotTag === "ext_mirror"
          ? 0.13
          : e.shotTag === "ext_front_34"
            ? 0.11
            : 0.02,
    })),
  );
  const extRes = scoreNeuralShotTagEnsemble(mirrorHijackPreds, "exterior", {
    isCoverExteriorHero: true,
    preferFullExterior: true,
  });
  assert.equal(
    extRes.shotTag,
    "ext_front_34",
    "Weak mirror false-positive must NOT hijack a whole-car exterior shot",
  );
  console.log("   ✔ SigLIP 2 multi-prompt coverage & scoring OK");
}

function testAdaptiveMediaResolutionAndRequestPayload() {
  console.log("3. Testing adaptive mediaResolution & Gemini HD request builder...");
  assert.equal(
    chooseClipFrameMediaResolution({
      hintZone: "interior",
      hintShotTag: "int_cockpit",
      hintConfidence: 0.9,
      duration: 6,
      filename: "clip1.mp4",
    }),
    "MEDIA_RESOLUTION_HIGH",
  );
  assert.equal(
    chooseClipFrameMediaResolution({
      hintZone: "exterior",
      hintShotTag: "ext_front_34",
      hintConfidence: 0.91,
      subjectWidthRatio: 0.58,
      duration: 6.2,
      filename: "IMG_1234.MOV",
    }),
    "MEDIA_RESOLUTION_MEDIUM",
    "Clear wide exterior clip should use MEDIUM resolution to save ~45% tokens",
  );
  assert.equal(
    chooseClipFrameMediaResolution({
      hintZone: "exterior",
      hintShotTag: "ext_front_34",
      hintConfidence: 0.62,
      duration: 5.5,
      filename: "IMG_1235.MOV",
    }),
    "MEDIA_RESOLUTION_HIGH",
    "Low-confidence/ambiguous clip must upgrade to HIGH resolution",
  );

  const sampleBatch: ClipVisionBatchItem[] = [
    {
      clipIndex: 0,
      filename: "cabin_hud.mov",
      duration: 4.5,
      hintZone: "interior",
      frames: [
        { tSec: 0.3, jpegBase64: "AAAA".repeat(30) },
        { tSec: 2.2, jpegBase64: "BBBB".repeat(30) },
      ],
    },
  ];
  const bodyV4 = buildGeminiClipVisionRequestBody({
    batch: sampleBatch,
    model: "gemini-4-hydrogen",
  }) as any;
  assert.equal(bodyV4.generationConfig.responseSchema, GEMINI_CLIP_VISION_RESPONSE_SCHEMA);
  assert.deepEqual(bodyV4.generationConfig.thinkingConfig, { thinkingBudget: 0 });
  const imgParts = bodyV4.contents[0].parts.filter((p: any) => p.inlineData);
  assert.equal(imgParts.length, 2);
  assert.deepEqual(imgParts[0].mediaResolution, { level: "media_resolution_high" });

  // Older Gemini 2.5 falls back to generationConfig.mediaResolution instead of per-part
  const bodyV25 = buildGeminiClipVisionRequestBody({
    batch: sampleBatch,
    model: "gemini-2.5-flash",
  }) as any;
  assert.equal(bodyV25.generationConfig.mediaResolution, "MEDIA_RESOLUTION_HIGH");
  assert.equal(bodyV25.contents[0].parts.filter((p: any) => p.inlineData)[0].mediaResolution, undefined);

  // Verify 2-step photo batch prompt + parser captures visual_description_bg
  const photoPrompt = buildGeminiExactPhotoBatchPrompt(2);
  assert.ok(photoPrompt.includes("visual_description_bg"));
  const parsedPhotos = parseGeminiExactPhotoBatchResponse(
    JSON.stringify([
      {
        index: 0,
        visual_description_bg: "Светещи сини LED ленти амбиентно осветление по вратите и таблото",
        zone: "interior",
        shotTag: "int_ambient",
        exactBadgeBg: "Амбиентно осветление",
      },
    ]),
    1,
  );
  assert.equal(parsedPhotos[0].shotTag, "int_ambient");
  assert.equal(parsedPhotos[0].exactBadgeBg, "ИНТЕРИОР • АМБИЕНТНО ОСВЕТЛЕНИЕ");
  assert.ok(parsedPhotos[0].visualDescriptionBg?.includes("LED ленти"));
  console.log("   ✔ Adaptive mediaResolution & request builder OK");
}

async function testBatchedGeminiVisionRetryAndCaching() {
  console.log("4. Testing parallel HD batching, HTTP 400 retry, car matcher & zero-double-billing cache...");

  // Build 5 clips -> batches of 3 + 2 = 2 batches
  const batchClips: ClipVisionBatchItem[] = Array.from({ length: 5 }, (_, idx) => ({
    clipIndex: idx,
    filename: `clip_${idx}.mp4`,
    duration: 4.0,
    hintZone: idx < 2 ? "exterior" : "interior",
    frames: [
      { tSec: 0.4, jpegBase64: `FRAME_A_${idx}_`.repeat(12) },
      { tSec: 2.0, jpegBase64: `FRAME_B_${idx}_`.repeat(12) },
      { tSec: 3.6, jpegBase64: `FRAME_C_${idx}_`.repeat(12) },
    ],
  }));

  let callCount = 0;
  let sawFirst400 = false;
  const mockFetch: typeof fetch = (async (_url, init) => {
    callCount++;
    const reqBody = JSON.parse(String(init?.body || "{}"));
    // Simulate HTTP 400 once when per-part mediaResolution is sent, verifying graceful soft retry on SAME model
    const hasPerPart = reqBody?.contents?.[0]?.parts?.some((p: any) => p.mediaResolution);
    if (!sawFirst400 && hasPerPart) {
      sawFirst400 = true;
      return new Response(JSON.stringify({ error: { message: "Unsupported field" } }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const promptText: string = reqBody?.contents?.[0]?.parts?.[0]?.text || "";
    const indices = Array.from(promptText.matchAll(/clip_index=(\d+)/g)).map((m) => Number(m[1]));
    const uniqueIndices = Array.from(new Set(indices));

    const payload = {
      clips: uniqueIndices.map((ci) => ({
        clip_index: ci,
        visual_description_bg:
          ci === 2
            ? "Централен екран с 360-градусова камера отгоре и цветни линии"
            : ci === 3
              ? "Проекция на Head-Up дисплей със скорост на предното стъкло"
              : ci === 4
                ? "Лилави LED ленти амбиентно осветление по таблото"
                : "Външен преден 3/4 изглед на целия автомобил на слънце",
        zone: ci >= 2 ? "interior" : "exterior",
        shot_tag:
          ci === 2
            ? "int_camera_screen"
            : ci === 3
              ? "int_hud"
              : ci === 4
                ? "int_ambient"
                : "ext_front_34",
        exact_badge_bg:
          ci === 2
            ? "360° Камера"
            : ci === 3
              ? "Head-Up Дисплей"
              : ci === 4
                ? "Амбиентно осветление"
                : "Преден 3/4 изглед",
        is_walkaround: false,
        transition_sec: null,
        interior_features_bg:
          ci === 2 ? ["360-градусови камери"] : ci === 3 ? ["Head-Up дисплей"] : ci === 4 ? ["амбиентно осветление"] : [],
        keyframes: [
          {
            t_sec: 0.4,
            visual_description_bg: "Начален кадър",
            zone: ci >= 2 ? "interior" : "exterior",
            shot_tag: ci === 2 ? "int_camera_screen" : ci === 3 ? "int_hud" : ci === 4 ? "int_ambient" : "ext_front_34",
            exact_badge_bg: ci === 2 ? "360° Камера" : ci === 3 ? "Head-Up Дисплей" : ci === 4 ? "Амбиентно осветление" : "Преден 3/4 изглед",
          },
          {
            t_sec: 3.6,
            visual_description_bg: "Краен кадър",
            zone: ci >= 2 ? "interior" : "exterior",
            shot_tag: ci === 2 ? "int_camera_screen" : ci === 3 ? "int_hud" : ci === 4 ? "int_ambient" : "ext_front_34",
            exact_badge_bg: ci === 2 ? "360° Камера" : ci === 3 ? "Head-Up Дисплей" : ci === 4 ? "Амбиентно осветление" : "Преден 3/4 изглед",
          },
        ],
      })),
    };

    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const res = await analyzeClipBatchesWithGeminiVision({
    clips: batchClips,
    apiKey: "AIzaSyTEST_MOCK_KEY_1234567890",
    models: ["gemini-4-hydrogen", "gemini-3.8-flash"],
    batchSize: 3,
    concurrency: 2,
    fetchImpl: mockFetch,
  });

  assert.equal(sawFirst400, true, "Test should exercise HTTP 400 soft retry");
  assert.equal(res.results.length, 5, "All 5 clips across 2 batches must be returned");
  assert.equal(res.modelUsed, "gemini-4-hydrogen");
  assert.equal(res.results[2].shotTag, "int_camera_screen");
  assert.equal(res.results[3].shotTag, "int_hud");
  assert.equal(res.results[4].shotTag, "int_ambient");
  assert.ok(res.results[2].visualDescriptionBg.includes("360-градусова"));
  assert.ok(callCount >= 3, "Expected 2 batches + 1 soft retry");

  // Test isolated car listing identification
  const carMatch = await identifyCarListingFromHeroFramesWithGemini({
    heroFrames: [{ label: "Кадър 1", jpegBase64: "HERO".repeat(30) }],
    catalog: [
      { id: "car_bmw_x5", t: "BMW X5 40d M-Sport", mk: "BMW", md: "X5", y: 2022, col: "Черен", p: "59 900 €" },
    ],
    apiKey: "AIzaSyTEST_MOCK_KEY_1234567890",
    models: ["gemini-4-hydrogen"],
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      detected_make: "BMW",
                      detected_model: "X5",
                      detected_year: 2022,
                      detected_color_bg: "Черен",
                      summary_bg: "Черен BMW X5 M-Sport с 360° камери и Head-Up дисплей",
                      best_car_ids: ["car_bmw_x5"],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch,
  });
  assert.equal(carMatch?.bestCarIds[0], "car_bmw_x5");

  // Test serverProxyAnalyze + per-clip cache (zero double billing) + manualZoneOverride protection
  clearClipVisionCache();
  let proxyCalls = 0;
  let lastProxyClipIndices: number[] = [];

  const makeLoadedClip = (idx: number, overrides: Partial<LoadedDirectorClip> = {}): LoadedDirectorClip => ({
    clipIndex: idx,
    clipId: `clip_${idx}`,
    filename: `video_${idx}.mov`,
    file: { name: `video_${idx}.mov`, size: 4_000_000 + idx * 1000 } as File,
    objectUrl: "",
    videoEl: {} as HTMLVideoElement,
    heroCanvas: { width: 0, height: 0 } as HTMLCanvasElement,
    thumbDataUrl: "",
    contactSheetB64: "",
    keyframeAssets: [
      { tSec: 0.4, dataUrl: `data:image/jpeg;base64,${"ABCD".repeat(30)}` },
      { tSec: 2.8, dataUrl: `data:image/jpeg;base64,${"EFGH".repeat(30)}` },
    ],
    audioBuffer: null,
    duration: 4.2,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: 110,
    stdLuma: 40,
    p5Luma: 20,
    p95Luma: 210,
    meanSaturation: 70,
    warmthBias: 0,
    sharpnessScore: 80,
    subjectCenterX: 0.5,
    subjectWidthRatio: 0.65,
    recommendedFraming: "smart_crop",
    autoExposureOffset: 0,
    autoTempOffset: 0,
    autoShadowsLift: 0,
    autoHighlightsRecover: 0,
    hasAudioTrack: true,
    hasHumanSpeech: false,
    speechRatio: 0,
    speechIntervals: [],
    peakAudioDb: -12,
    audioRole: "broll",
    included: true,
    trimStartSec: 0,
    trimEndSec: 4.2,
    zone: "exterior",
    zoneConfidence: 0.65,
    shotTag: "ext_front_34",
    visionSource: "heuristic",
    ...overrides,
  });

  const serverProxy = async (payload: { clips: ClipVisionBatchItem[] }) => {
    proxyCalls++;
    lastProxyClipIndices = payload.clips.map((c) => c.clipIndex);
    return {
      ok: true,
      modelUsed: "gemini-4-hydrogen",
      results: payload.clips.map((c) => ({
        clipIndex: c.clipIndex,
        visualDescriptionBg: "Близък кадър на премиум колонка Burmester във вратата",
        zone: "interior" as const,
        shotTag: "int_audio" as const,
        exactBadgeBg: "Озвучаване Burmester",
        isWalkaround: false,
        transitionSec: null,
        interiorFeaturesBg: ["озвучаване Burmester"],
        keyframes: [
          {
            tSec: 0.4,
            visualDescriptionBg: "Колонка Burmester",
            zone: "interior" as const,
            shotTag: "int_audio" as const,
            exactBadgeBg: "Озвучаване Burmester",
          },
          {
            tSec: 2.8,
            visualDescriptionBg: "Колонка Burmester",
            zone: "interior" as const,
            shotTag: "int_audio" as const,
            exactBadgeBg: "Озвучаване Burmester",
          },
        ],
        modelUsed: "gemini-4-hydrogen",
      })),
    };
  };

  const clip0 = makeLoadedClip(0);
  const clip1Manual = makeLoadedClip(1, { manualZoneOverride: true, zone: "exterior", shotTag: "ext_wheel" });

  // Run 1: sends ONLY clip0 to serverProxy (clip1 is manual override -> never touched!)
  const firstRun = await autoIdentifyCarAndInteriorFromClips([clip0, clip1Manual], [], "", {
    serverProxyAnalyze: serverProxy,
    skipCarMatching: true,
  });
  assert.equal(proxyCalls, 1);
  assert.deepEqual(lastProxyClipIndices, [0]);
  assert.equal(firstRun.usedGeminiVision, true);
  assert.equal(firstRun.clipVisionPatches[0]?.shotTag, "int_audio");
  assert.equal(firstRun.clipVisionPatches[0]?.exactBadgeBg, "ИНТЕРИОР • ОЗВУЧАВАНЕ BURMESTER");
  assert.equal(firstRun.clipVisionPatches[1], undefined, "Manual override clip must never be overwritten");

  // Run 2 (without forceReanalyze): clip0 hits cache -> 0 new proxy calls for clip0! Only new clip2 is sent!
  const clip2New = makeLoadedClip(2);
  const secondRun = await autoIdentifyCarAndInteriorFromClips([clip0, clip2New], [], "", {
    serverProxyAnalyze: serverProxy,
    skipCarMatching: true,
  });
  assert.equal(proxyCalls, 2);
  assert.deepEqual(lastProxyClipIndices, [2], "Cached clip0 must NOT be re-sent to Gemini");
  assert.equal(secondRun.clipVisionPatches[0]?.shotTag, "int_audio");
  assert.equal(secondRun.clipVisionPatches[2]?.shotTag, "int_audio");

  // Run 3 (with forceReanalyze: true): re-analyzes both clip0 and clip2!
  await autoIdentifyCarAndInteriorFromClips([clip0, clip2New], [], "", {
    forceReanalyze: true,
    serverProxyAnalyze: serverProxy,
    skipCarMatching: true,
  });
  assert.equal(proxyCalls, 3);
  assert.deepEqual(lastProxyClipIndices, [0, 2], "forceReanalyze must bypass cache");

  // Fingerprint stability check
  assert.equal(
    buildClipVisionFingerprint({ filename: "A.MOV", fileSize: 123, duration: 4.54, width: 1080, height: 1920 }),
    buildClipVisionFingerprint({ filename: "a.mov", fileSize: 123, duration: 4.52, width: 1080, height: 1920 }),
  );
  // Parser handles loosely wrapped markdown JSON cleanly
  const looseParsed = parseGeminiClipVisionBatchResponse(
    "```json\n" +
      JSON.stringify({
        clips: [
          {
            clip_index: 0,
            visual_description_bg: "Отворен преден капак с V8 двигател",
            zone: "exterior",
            shot_tag: "ext_engine",
            exact_badge_bg: "Двигател V8",
            is_walkaround: false,
            interior_features_bg: [],
            keyframes: [],
          },
        ],
      }) +
      "\n```",
    [{ clipIndex: 0, filename: "eng.mov", duration: 3, frames: [{ tSec: 1, jpegBase64: "xxxx" }] }],
    "gemini-4-hydrogen",
  );
  assert.equal(looseParsed.length, 1);
  assert.equal(looseParsed[0].shotTag, "ext_engine");
  assert.equal(looseParsed[0].exactBadgeBg, "ЕКСТЕРИОР • ДВИГАТЕЛ V8");
  console.log("   ✔ Parallel HD batching, HTTP 400 retry, server proxy & cache OK");
}

(async () => {
  try {
    testVisionModelRanking();
    testCompleteAutomotiveShotCoverageAndSiglip2Ensembles();
    testAdaptiveMediaResolutionAndRequestPayload();
    await testBatchedGeminiVisionRetryAndCaching();
    console.log("✅ HYBRID HD GEMINI VISION + SIGLIP 2 SUITE PASSED");
  } catch (err) {
    console.error("❌ HYBRID HD GEMINI VISION + SIGLIP 2 SUITE FAILED:", err);
    process.exit(1);
  }
})();
