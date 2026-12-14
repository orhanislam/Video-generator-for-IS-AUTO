import assert from "node:assert/strict";
import {
  analyzeEngineStartupAndRevs,
  buildAllClipsTimeline,
  buildListingAutoScript,
  classifyVideoFrameOpticalInterior,
  COLOR_GRADE_PRESETS,
  computePerClipAutoMatch,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  detectSpeechIntervalsFromSamples,
  findPeakEngineWindow,
  matchCarListingsFromHints,
  resolveClipActiveVisionAtTime,
  resolveEffectiveColorGrade,
  sortClipsExteriorThenInterior,
  summarizeClipKeyframesVision,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine";

function makeClip(idx: number, overrides: Partial<ClipOpticalSummary> = {}): ClipOpticalSummary {
  return {
    clipIndex: idx,
    clipId: `clip_${idx}`,
    filename: `clip_${idx + 1}.mp4`,
    duration: 5.0,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: 128,
    stdLuma: 48,
    p5Luma: 28,
    p95Luma: 220,
    meanSaturation: 95,
    warmthBias: 2,
    sharpnessScore: 85,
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
    trimEndSec: 5.0,
    ...overrides,
  };
}

function testAllClipsIncludedGuarantee() {
  console.log("1. Testing 100% ALL-CLIPS inclusion guarantee (even when AI omits clips)...");
  const clips = Array.from({ length: 7 }, (_, i) =>
    makeClip(i, {
      duration: 4.5 + (i % 3),
      trimEndSec: 4.5 + (i % 3),
      hasHumanSpeech: i === 1 || i === 4,
      audioRole: i === 1 || i === 4 ? "speech" : "broll",
      speechIntervals:
        i === 1 || i === 4 ? [{ startSec: 0.4, endSec: 4.1, peakDb: -8, avgDb: -16 }] : [],
    }),
  );

  // Even if AI suggestions only return 2 of the 7 clips, ALL 7 MUST appear in the final timeline!
  // When user selects `smart_human_first` (video with person), human speech clips are preserved at 1.0x with narrator ducking.
  const timeline = buildAllClipsTimeline({
    clips,
    voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, mode: "smart_human_first" },
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 12,
    outroEnabled: true,
    aiSuggestions: [
      { clipIndex: 0, startSec: 0.2, endSec: 3.0 },
      { clipIndex: 3, startSec: 0.5, endSec: 3.5 },
    ],
  });

  assert.deepEqual(
    timeline.includedClipIndices,
    [0, 1, 2, 3, 4, 5, 6],
    "Every single enabled clip 0..6 must be included in rendered timeline",
  );
  assert.equal(timeline.segments.length, 7);

  // Verify human speech clips are NEVER sped up or cut mid-sentence!
  const seg1 = timeline.segments.find((s) => s.clipIndex === 1)!;
  const seg4 = timeline.segments.find((s) => s.clipIndex === 4)!;
  assert.equal(seg1.speed, 1.0);
  assert.equal(seg4.speed, 1.0);
  assert.equal(seg1.keepOriginalAudio, true);
  assert.equal(seg4.keepOriginalAudio, true);
  assert.ok(seg1.startSec <= 0.4 && seg1.endSec >= 4.1, "Speech interval in clip 1 preserved");
  assert.ok(seg4.startSec <= 0.4 && seg4.endSec >= 4.1, "Speech interval in clip 4 preserved");
  assert.ok(timeline.speechWindows.length >= 2, "Speech windows mapped to output timeline");
  assert.ok(
    timeline.narratorDuckWindows.length >= 2,
    "AI narrator ducking windows generated for every human speech clip",
  );
  console.log("   ✔ All 7/7 clips included, speech preserved at 1.0x with narrator ducking.");
}

function testHumanSpeechVadAndWindRejection() {
  console.log("2. Testing DSP Voice Activity Detector (human speech vs pure wind rumble)...");
  const sr = 16000;
  const durSec = 5.0;
  const n = Math.floor(sr * durSec);
  const speechSamples = new Float32Array(n);

  // Synthesize realistic syllabic human voice formants (450Hz + 1250Hz + 2400Hz) from 1.0s to 3.4s
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const floor = 0.002 * Math.sin(2 * Math.PI * 65 * t);
    if (t >= 1.0 && t <= 3.4) {
      // 4 Hz syllabic envelope modulation
      const syl = 0.25 + 0.75 * Math.max(0, Math.sin(2 * Math.PI * 3.8 * t));
      const voice =
        syl *
        (0.16 * Math.sin(2 * Math.PI * 480 * t) +
          0.11 * Math.sin(2 * Math.PI * 1250 * t) +
          0.07 * Math.sin(2 * Math.PI * 2400 * t));
      speechSamples[i] = floor + voice;
    } else {
      speechSamples[i] = floor;
    }
  }

  const vadSpeech = detectSpeechIntervalsFromSamples(speechSamples, sr);
  assert.equal(vadSpeech.hasHumanSpeech, true, "Human speech must be detected");
  assert.ok(vadSpeech.intervals.length >= 1, "At least one speech interval found");
  assert.ok(
    vadSpeech.intervals[0].startSec <= 1.25 &&
      vadSpeech.intervals[vadSpeech.intervals.length - 1].endSec >= 3.1,
    `Expected speech window ~1.0-3.4s, got ${JSON.stringify(vadSpeech.intervals)}`,
  );

  // Pure 70 Hz low-frequency wind rumble MUST NOT falsely trigger speech
  const windSamples = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    windSamples[i] = 0.22 * Math.sin(2 * Math.PI * 72 * t) + 0.14 * Math.sin(2 * Math.PI * 105 * t);
  }
  const vadWind = detectSpeechIntervalsFromSamples(windSamples, sr);
  assert.equal(vadWind.hasHumanSpeech, false, "Pure low-frequency wind rumble must not be speech");
  console.log("   ✔ Speech VAD detects vocal intervals cleanly and rejects wind rumble.");
}

function testCarEnginePeakAndPlacement() {
  console.log("3. Testing Car Engine Sound peak window finder & timeline embedding...");
  const sr = 16000;
  const totalSec = 8.0;
  const buf = new Float32Array(sr * totalSec);
  // Loud exhaust rev burst centered around t = 4.6s
  for (let i = 0; i < buf.length; i++) {
    const t = i / sr;
    const env = Math.exp(-Math.pow((t - 4.6) / 0.65, 2));
    buf[i] = 0.015 * Math.sin(2 * Math.PI * 90 * t) + env * 0.65 * Math.sin(2 * Math.PI * 145 * t);
  }
  const peakWin = findPeakEngineWindow(buf, sr, 3.0);
  assert.ok(
    peakWin.peakSec >= 4.2 && peakWin.peakSec <= 5.0,
    `Peak should be ~4.6s, got ${peakWin.peakSec}`,
  );
  assert.ok(
    peakWin.startSec <= 4.3 && peakWin.endSec >= 5.0,
    `Peak window should frame the rev burst: ${JSON.stringify(peakWin)}`,
  );

  const clips = [
    makeClip(0, { hasHumanSpeech: true, audioRole: "speech", speechIntervals: [{ startSec: 0.2, endSec: 4.5, peakDb: -8, avgDb: -15 }] }),
    makeClip(1, { hasHumanSpeech: false, audioRole: "broll" }),
  ];

  // Auto-smart should place the car sound on clip 1 (the non-speech B-roll!) instead of talking over clip 0!
  const tl = buildAllClipsTimeline({
    clips,
    voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, mode: "smart_human_first" },
    carSoundConfig: {
      ...DEFAULT_CAR_SOUND_CONFIG,
      enabled: true,
      durationSec: 6.0,
      trimStartSec: peakWin.startSec,
      trimEndSec: peakWin.endSec,
      placement: "auto_smart",
    },
    ttsDurationSec: 8,
    outroEnabled: true,
  });

  assert.ok(tl.carSoundSchedule?.enabled, "Car sound schedule must be active");
  assert.ok(
    tl.carSoundSchedule!.outStart >= tl.segments[1].outStart - 0.05,
    `Auto-smart should land on non-speech clip 1 (>=${tl.segments[1].outStart}s), got ${tl.carSoundSchedule!.outStart}s`,
  );
  console.log("   ✔ Engine rev peak detected & scheduled cleanly in non-speech slot.");
}

function testCarListingAutoMatcherAndScript() {
  console.log("4. Testing IS AUTO Varna car listing auto-matcher & Bulgarian script builder...");
  const mockInventory = [
    {
      id: "bazar_57227870",
      title: "Mercedes-Benz EQS 53 AMG/Burmester/Hyper Screen/China Blue",
      priceEur: 74900,
      priceText: "74 900 €",
      specs: {
        make: "Mercedes-Benz",
        model: "EQS",
        year: 2022,
        fuel: "Електрически",
        powerHp: 658,
        displacementCc: 0,
        transmission: "Автоматична",
        bodyType: "Седан",
        mileageKm: 26000,
        color: "Син",
        euroStandard: "Евро 6",
        city: "Варна",
      },
      extras: ["Burmester 3D", "Hyper Screen", "Панорама"],
      description: "Перфектно състояние, гаранция.",
    },
    {
      id: "isauto_812",
      title: "BMW X5 30d M-Pack/Laser/Панорама/360 Камера",
      priceEur: 52900,
      priceText: "52 900 €",
      specs: {
        make: "BMW",
        model: "X5",
        year: 2021,
        fuel: "Дизел",
        powerHp: 286,
        displacementCc: 2993,
        transmission: "Автоматична",
        bodyType: "Джип",
        mileageKm: 88000,
        color: "Черен",
        euroStandard: "Евро 6",
        city: "Варна",
      },
      extras: ["M-Pack", "Laser светлини", "360 камера"],
      description: "",
    },
  ];

  const byFilename = matchCarListingsFromHints(mockInventory, {
    filenames: ["IMG_2026_mercedes_eqs_53_exterior.mp4"],
  });
  assert.equal(byFilename[0]?.carId, "bazar_57227870");

  const byCyrillicQuery = matchCarListingsFromHints(mockInventory, {
    queryText: "БМВ Х5 2021 черен",
  });
  assert.equal(byCyrillicQuery[0]?.carId, "isauto_812");

  const script = buildListingAutoScript(mockInventory[0]);
  assert.ok(
    /74[\s\u00a0]900\s*(?:€|евро)/i.test(script.voiceoverText),
    `Expected spoken price 74 900 евро/€ in "${script.voiceoverText}"`,
  );
  assert.ok(script.socialCaptionBg.includes("Бизнес парк сграда Б6"));
  console.log("   ✔ Listing matcher matches Latin/Cyrillic filenames & queries + generates real script.");
}

function testProColorGradingAutoMatch() {
  console.log("5. Testing Pro Color Grading presets & per-clip auto-exposure/WB matching...");
  assert.ok(Object.keys(COLOR_GRADE_PRESETS).length >= 7);

  const darkInterior = computePerClipAutoMatch({
    meanLuma: 62,
    p5Luma: 10,
    p95Luma: 165,
    warmthBias: 22,
  });
  assert.ok(darkInterior.autoExposureOffset > 0.15, "Dark interior clip must get exposure lift");
  assert.ok(darkInterior.autoShadowsLift > 0.1, "Crushed interior shadows must be lifted");
  assert.ok(darkInterior.autoTempOffset < -0.1, "Warm yellow interior cast must be cooled");

  const resolved = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, darkInterior);
  assert.equal(resolved.enabled, true);
  assert.ok(resolved.filmicScurve > 0.5, "Luxury cinema preset enables ACES filmic S-curve");
  assert.equal(resolved.skinProtection, true, "Skin tone protection active");

  const rawOff = resolveEffectiveColorGrade(
    { ...DEFAULT_COLOR_GRADE_CONFIG, preset: "none", autoMatchClips: false },
    darkInterior,
  );
  assert.equal(rawOff.enabled, false);
  console.log("   ✔ All 7 cinema presets & per-clip auto-matching verified.");
}

function testVideoAndInteriorVisionRecognition() {
  console.log("6. Testing Video & Interior Vision recognition, walkaround transition & Exterior->Interior sorting...");

  // Outdoor bright sky frame -> Exterior
  const extPred = classifyVideoFrameOpticalInterior({
    meanLuma: 142,
    topBandLuma: 184,
    midBandLuma: 128,
    botBandLuma: 96,
    topSkyBlueRatio: 0.48,
    darkCabinShadowRatio: 0.08,
    centerScreenGlowRatio: 0.01,
    meanSaturation: 86,
  });
  assert.equal(extPred.zone, "exterior");
  assert.ok(extPred.exactBadgeBg.startsWith("ЕКСТЕРИОР •"));

  // Dark cabin frame with glowing infotainment screen & dark headliner -> Interior
  const intPred = classifyVideoFrameOpticalInterior({
    meanLuma: 68,
    topBandLuma: 52,
    midBandLuma: 86,
    botBandLuma: 58,
    topSkyBlueRatio: 0.01,
    darkCabinShadowRatio: 0.49,
    centerScreenGlowRatio: 0.09,
    meanSaturation: 34,
  });
  assert.equal(intPred.zone, "interior");
  assert.equal(intPred.shotTag, "int_screen_console");
  assert.ok(intPred.exactBadgeBg.startsWith("ИНТЕРИОР •"));

  // Walkaround video starting outside (0-4s) and entering the cabin interior (6-10s)
  const walkSummary = summarizeClipKeyframesVision([
    { tSec: 1.0, zone: "exterior", shotTag: "ext_side_profile", exactBadgeBg: "ЕКСТЕРИОР • СТРАНИЧЕН ПРОФИЛ", confidence: 0.91 },
    { tSec: 5.0, zone: "interior", shotTag: "int_cockpit", exactBadgeBg: "ИНТЕРИОР • ВОЛАН И ТАБЛО", confidence: 0.94 },
    { tSec: 9.0, zone: "interior", shotTag: "int_front_seats", exactBadgeBg: "ИНТЕРИОР • ПРЕДНИ СЕДАЛКИ", confidence: 0.92 },
  ]);
  assert.equal(walkSummary.isMixedWalkaround, true);
  assert.equal(walkSummary.walkaroundTransitionSec, 3.0);

  const walkClip = makeClip(0, {
    zone: walkSummary.zone,
    shotTag: walkSummary.shotTag,
    exactBadgeBg: walkSummary.exactBadgeBg,
    isMixedWalkaround: true,
    keyframeVisions: [
      { tSec: 1.0, zone: "exterior", shotTag: "ext_side_profile", exactBadgeBg: "ЕКСТЕРИОР • СТРАНИЧЕН ПРОФИЛ", confidence: 0.91 },
      { tSec: 5.0, zone: "interior", shotTag: "int_cockpit", exactBadgeBg: "ИНТЕРИОР • ВОЛАН И ТАБЛО", confidence: 0.94 },
    ],
  });
  assert.equal(resolveClipActiveVisionAtTime(walkClip, 1.4).zone, "exterior");
  assert.equal(resolveClipActiveVisionAtTime(walkClip, 4.8).zone, "interior");
  assert.equal(resolveClipActiveVisionAtTime(walkClip, 4.8).exactBadgeBg, "ИНТЕРИОР • ВОЛАН И ТАБЛО");

  // Interior-aware color grading lifts cabin shadows more than exterior
  const gradeExt = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, walkClip, "exterior");
  const gradeInt = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, walkClip, "interior");
  assert.ok(gradeInt.shadows > gradeExt.shadows + 0.1, "Interior frames get automatic cabin shadow lift");

  // Smart Exterior -> Walkaround -> Interior clip sorting preserves 100% of clips
  const unsorted = [
    makeClip(0, { clipId: "c_int", zone: "interior", shotTag: "int_front_seats" }),
    makeClip(1, {
      clipId: "c_walk",
      zone: "interior",
      shotTag: "int_cockpit",
      isMixedWalkaround: true,
      keyframeVisions: [
        { tSec: 0.5, zone: "exterior", shotTag: "ext_side_profile", exactBadgeBg: "ЕКСТЕРИОР", confidence: 0.9 },
        { tSec: 4.0, zone: "interior", shotTag: "int_cockpit", exactBadgeBg: "ИНТЕРИОР", confidence: 0.9 },
      ],
    }),
    makeClip(2, { clipId: "c_ext", zone: "exterior", shotTag: "ext_front_34" }),
  ];
  const sorted = sortClipsExteriorThenInterior(unsorted);
  assert.deepEqual(
    sorted.map((c) => c.clipId),
    ["c_ext", "c_walk", "c_int"],
  );

  // Script weaves recognized interior features into Bulgarian voiceover
  const scriptWithInterior = buildListingAutoScript(null, "Audi Q8 50 TDI", 64900, [
    makeClip(0, {
      zone: "interior",
      shotTag: "int_cockpit",
      detectedInteriorFeaturesBg: ["Дигитално табло", "Кожен салон"],
    }),
  ]);
  assert.ok(scriptWithInterior.voiceoverText.includes("В интериора ви очакват Дигитално табло, Кожен салон"));
  console.log("   ✔ Video & Interior Vision, walkaround HUD switching, cabin shadow lift & script sync verified.");
}

function testEngineStartupGasAnalyzerAndEngineFirstTimeline() {
  console.log("7. Testing Car Startup & Gas/Throttle DSP Analyzer + Engine-First -> AI-Voice-After sequencing...");
  const sr = 16000;

  // Case A: 0..0.9s silence -> 1.0s V8 Cold Start flare -> 1.6..2.7s V8 idle -> 2.8..4.3s Throttle Gas Rev -> 5.0..6.0s silence
  const durA = 6.0;
  const bufA = new Float32Array(sr * durA);
  for (let i = 0; i < bufA.length; i++) {
    const t = i / sr;
    let s = 0.001 * Math.sin(2 * Math.PI * 55 * t); // quiet pre-start floor
    if (t >= 0.95 && t <= 5.0) {
      // Sustained V8 cylinder firing idle (85 Hz + 170 Hz)
      s += 0.085 * Math.sin(2 * Math.PI * 85 * t) + 0.045 * Math.sin(2 * Math.PI * 170 * t);
      // Cold-start ignition bark at t = 1.05s
      const startFlare = Math.exp(-Math.pow((t - 1.08) / 0.18, 2));
      s +=
        startFlare *
        (0.34 * Math.sin(2 * Math.PI * 360 * t) + 0.24 * Math.sin(2 * Math.PI * 720 * t));
      // Driver presses gas ("подава газ") from ~2.85s peaking at 3.45s with upper harmonic roar
      const revFlare = Math.exp(-Math.pow((t - 3.45) / 0.42, 2));
      s +=
        revFlare *
        (0.52 * Math.sin(2 * Math.PI * 460 * t) +
          0.38 * Math.sin(2 * Math.PI * 1150 * t) +
          0.22 * Math.sin(2 * Math.PI * 1850 * t));
    }
    bufA[i] = s;
  }

  const resA = analyzeEngineStartupAndRevs(bufA, sr, 5.2);
  assert.equal(resA.hasStartup, true, "Must detect car cold startup");
  assert.ok(
    resA.startupSec !== null && resA.startupSec >= 0.7 && resA.startupSec <= 1.15,
    `Expected startupSec ~0.95s, got ${resA.startupSec}`,
  );
  assert.equal(resA.hasThrottleRev, true, "Must detect throttle gas rev");
  assert.ok(
    resA.firstGasSec !== null && resA.firstGasSec >= 2.4 && resA.firstGasSec <= 3.35,
    `Expected firstGasSec ~2.85s, got ${resA.firstGasSec}`,
  );
  assert.ok(
    resA.peakGasSec >= 3.15 && resA.peakGasSec <= 3.75,
    `Expected peakGasSec ~3.45s, got ${resA.peakGasSec}`,
  );
  assert.equal(resA.spliceStartupWindow, null, "Contiguous startup+rev should not need splicing");
  assert.ok(resA.recommendedTrimStartSec >= 0.7, "Leading dead silence stripped");

  // Case B: Long 5.5s flat idle between startup (0.9s) and gas rev (8.4s) -> auto-splices Startup + Rev!
  const durB = 11.0;
  const bufB = new Float32Array(sr * durB);
  for (let i = 0; i < bufB.length; i++) {
    const t = i / sr;
    let s = 0.001 * Math.sin(2 * Math.PI * 55 * t);
    if (t >= 0.9 && t <= 10.2) {
      s += 0.075 * Math.sin(2 * Math.PI * 82 * t) + 0.035 * Math.sin(2 * Math.PI * 164 * t);
      const startFlare = Math.exp(-Math.pow((t - 1.05) / 0.18, 2));
      s += startFlare * (0.35 * Math.sin(2 * Math.PI * 380 * t) + 0.22 * Math.sin(2 * Math.PI * 760 * t));
      const revFlare = Math.exp(-Math.pow((t - 8.5) / 0.48, 2));
      s += revFlare * (0.58 * Math.sin(2 * Math.PI * 520 * t) + 0.42 * Math.sin(2 * Math.PI * 1240 * t));
    }
    bufB[i] = s;
  }
  const resB = analyzeEngineStartupAndRevs(bufB, sr, 5.2);
  assert.equal(resB.hasStartup, true);
  assert.equal(resB.hasThrottleRev, true);
  assert.ok(resB.spliceStartupWindow && resB.spliceRevWindow, "Long idle gap must trigger Startup+Rev splice");

  // Timeline Sequencing Guarantee: Even with ONE short 5.0s clip + 4.5s RS6 engine sound + 10.0s AI Narrator:
  // 1) Engine Sound plays FIRST at 0.0s..4.5s
  // 2) AI Narrator starts AFTER engine sound (>= 4.7s)
  // 3) Video body extends cleanly so 100% of Engine + 100% of AI Narrator plays over visible car video!
  assert.equal(DEFAULT_CAR_SOUND_CONFIG.placement, "intro_hook");
  const singleShortClip = [makeClip(0, { duration: 5.0, trimEndSec: 5.0 })];
  const tlSeq = buildAllClipsTimeline({
    clips: singleShortClip,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: {
      ...DEFAULT_CAR_SOUND_CONFIG,
      enabled: true,
      durationSec: 6.0,
      trimStartSec: 0.9,
      trimEndSec: 5.4, // 4.5s engine startup + rev!
      detectedStartupSec: 0.9,
      detectedFirstGasSec: 2.8,
    },
    ttsDurationSec: 10.0,
    outroEnabled: true,
  });

  assert.ok(tlSeq.carSoundSchedule, "Engine sound must be scheduled");
  assert.equal(tlSeq.carSoundSchedule!.outStart, 0, "Engine sound MUST play FIRST at 0.00s");
  assert.equal(tlSeq.carSoundSchedule!.outEnd, 4.5, "Full 4.5s engine startup + gas rev must play");
  assert.ok(
    tlSeq.narratorStartSec !== null && tlSeq.narratorStartSec >= tlSeq.carSoundSchedule!.outEnd + 0.2,
    `AI Narrator MUST start AFTER engine sound finishes (>=4.7s), got ${tlSeq.narratorStartSec}`,
  );
  assert.ok(
    tlSeq.bodyDurationSec >= tlSeq.narratorStartSec! + 10.0,
    `Video body (${tlSeq.bodyDurationSec}s) must cover full Engine Intro + 10s AI Narrator`,
  );
  console.log("   ✔ Startup & Throttle Gas analyzer + Engine-First -> AI-Voice-After timeline verified.");
}

testAllClipsIncludedGuarantee();
testHumanSpeechVadAndWindRejection();
testCarEnginePeakAndPlacement();
testCarListingAutoMatcherAndScript();
testProColorGradingAutoMatch();
testVideoAndInteriorVisionRecognition();
testEngineStartupGasAnalyzerAndEngineFirstTimeline();
console.log("\n✅ ALL UNIFIED CLIP DIRECTOR STUDIO UNIT TESTS PASSED!");
