import assert from "node:assert/strict";
import {
  analyzeEngineStartupAndRevs,
  buildAllClipsTimeline,
  buildListingAutoScript,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  detectSpeechIntervalsFromSamples,
  selectBestClipSubwindow,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine";
import { buildDeterministicBulgarianScript } from "../../shared/script-sync";
import type { CarListing } from "../../shared/types";
import { splitVoiceoverTextIntoStudioSegments } from "../../client/browser-tts";
import { computeGimbalCameraPose } from "../../client/clip-director-renderer";

function normalizeBulgarianTextKey(raw: string): string {
  return String(raw || "").trim().replace(/\s+/g, " ");
}

function makeSampleRs6Car(): CarListing {
  return {
    id: "isauto_rs6_avant_2021",
    externalId: "rs6_2021",
    source: "mobile_bg",
    sourceUrl: "https://isautovarna.mobile.bg/obiava-rs6",
    title: "Audi RS6 Avant 4.0 TFSI quattro / Matrix Laser / Ceramic / Panorama",
    priceText: "98 900 €",
    priceEur: 98900,
    vatNote: "",
    dealerName: "IS AUTO Varna",
    dealerCity: "Варна",
    dealerAddress: "Варна, Бизнес парк сграда Б6",
    dealerPhone: "0899 266 666",
    specs: {
      make: "Audi",
      model: "RS6 Avant",
      year: 2021,
      fuel: "Бензин",
      powerHp: 600,
      displacementCc: 3996,
      transmission: "Автоматична",
      bodyType: "Комби",
      mileageKm: 54000,
      color: "Черен",
      euroStandard: "Евро 6",
      city: "Варна",
    },
    exteriorExtras: ["Matrix LED фарове", "Алуминиеви джанти 22", "Панорамен покрив"],
    interiorExtras: ["RS спортен салон с кожа", "Дигитално табло Virtual Cockpit", "Bang & Olufsen аудио"],
    extras: [
      "Matrix LED фарове",
      "Алуминиеви джанти 22",
      "Панорамен покрив",
      "RS спортен салон с кожа",
      "Дигитално табло Virtual Cockpit",
      "Bang & Olufsen аудио",
    ],
    description: "Безупречно състояние, пълна сервизна история.",
    photos: [],
    isOutdoorDaylight: true,
    outdoorConfidence: 0.96,
    outdoorSummary: "Дневна светлина на открито",
    scannedAt: Date.now(),
    carSignature: "sig_rs6_2021",
  };
}

function testPhotoStudioVoiceAndPrebundledSegmentParity(): void {
  console.log("1. Testing 1:1 Photo Studio script & pre-bundled BorislavNeural segment parity...");
  const car = makeSampleRs6Car();
  const photoStudioSegs = buildDeterministicBulgarianScript(car, "luxury_review");
  assert.equal(photoStudioSegs.length, 3, "Photo Studio generates 3 natural conversational scenes");

  // Simulate staticBundle.tts map keyed by normalized Photo Studio segment texts across all 3 presets (matching scripts/build-static-tts-pack.ts)
  const fakePrebundledTtsMap: Record<string, { audio: string; words: [] }> = {};
  for (const preset of ["luxury_review", "dynamic_reel", "leasing_offer"] as const) {
    for (const s of buildDeterministicBulgarianScript(car, preset)) {
      fakePrebundledTtsMap[normalizeBulgarianTextKey(s.text)] = {
        audio: "data:audio/mpeg;base64,SUQz",
        words: [],
      };
    }
  }

  const clipScript = buildListingAutoScript(car);
  const splitSegs = splitVoiceoverTextIntoStudioSegments(
    clipScript.voiceoverText,
    fakePrebundledTtsMap,
  );

  assert.equal(
    splitSegs.length,
    photoStudioSegs.length,
    "Clip Director voiceover must split into the exact 3 Photo Studio paragraphs instead of 7 choppy single sentences",
  );
  for (let i = 0; i < splitSegs.length; i++) {
    const normKey = normalizeBulgarianTextKey(splitSegs[i].text);
    assert.ok(
      Boolean(fakePrebundledTtsMap[normKey]),
      `Segment ${i + 1} ("${normKey}") must hit 100% of Photo Studio's prebundled TTS map!`,
    );
  }

  // Even if paragraph breaks were collapsed into spaces in textarea, greedy prebundledTtsMap partition still hits 100%!
  const collapsedSingleLine = clipScript.voiceoverText.replace(/\s+/g, " ");
  const recoveredSegs = splitVoiceoverTextIntoStudioSegments(
    collapsedSingleLine,
    fakePrebundledTtsMap,
  );
  assert.equal(recoveredSegs.length, 3, "Greedy prebundled partition recovers all 3 studio scenes");
  for (const seg of recoveredSegs) {
    assert.ok(Boolean(fakePrebundledTtsMap[normalizeBulgarianTextKey(seg.text)]));
  }

  // Verify unmodulated loud engine roar B-roll does NOT false-trigger human speech VAD
  const sr = 16000;
  const engineBroll = new Float32Array(sr * 4);
  for (let i = 0; i < engineBroll.length; i++) {
    const t = i / sr;
    engineBroll[i] =
      0.32 * Math.sin(2 * Math.PI * 92 * t) +
      0.21 * Math.sin(2 * Math.PI * 340 * t) +
      0.14 * Math.sin(2 * Math.PI * 820 * t);
  }
  const vadEngine = detectSpeechIntervalsFromSamples(engineBroll, sr);
  assert.equal(
    vadEngine.hasHumanSpeech,
    false,
    "Unmodulated car engine roar in B-roll must NOT false-trigger human speech interruptions over AI narrator",
  );
  console.log("   ✔ 100% Photo Studio script & BorislavNeural segment parity + VAD engine rejection verified!");
}

function testSixtySecondRs6StartupAndPeakAnchoredRevSplicer(): void {
  console.log("2. Testing 60s RS6 audio analyzer: mic-click rejection, cold startup, best gas rev & peak-anchored crackle tail...");
  const sr = 16000;
  const durSec = 60.0;
  const pcm = new Float32Array(sr * durSec);

  for (let i = 0; i < pcm.length; i++) {
    const t = i / sr;
    let s = 0.0012 * Math.sin(2 * Math.PI * 52 * t);

    // 0.28s: brief accidental phone handling bump (returns immediately to silence -> must NOT be chosen as car startup!)
    if (t >= 0.26 && t <= 0.34) {
      const clickEnv = Math.exp(-Math.pow((t - 0.29) / 0.018, 2));
      s += clickEnv * (0.42 * Math.sin(2 * Math.PI * 6100 * t) + 0.12 * Math.sin(2 * Math.PI * 220 * t));
    }

    // 1.00s..58.5s: Real V8 engine starts at ~1.0s and runs continuously
    if (t >= 1.0 && t <= 58.5) {
      // Steady V8 cylinder firing idle (84 Hz + 168 Hz)
      s += 0.072 * Math.sin(2 * Math.PI * 84 * t) + 0.036 * Math.sin(2 * Math.PI * 168 * t);

      // 1.08s: Cold-start starter crank -> V8 ignition bark flare
      const coldFlare = Math.exp(-Math.pow((t - 1.12) / 0.19, 2));
      s +=
        coldFlare *
        (0.36 * Math.sin(2 * Math.PI * 340 * t) +
          0.26 * Math.sin(2 * Math.PI * 760 * t) +
          0.15 * Math.sin(2 * Math.PI * 1480 * t));

      // 7.3s: Early weak/short gas tap (like in IMG_6259.png!)
      if (t >= 7.15 && t <= 7.85) {
        const weakTap = Math.exp(-Math.pow((t - 7.45) / 0.16, 2));
        s += weakTap * (0.24 * Math.sin(2 * Math.PI * 410 * t) + 0.16 * Math.sin(2 * Math.PI * 920 * t));
      }

      // 49.6s..55.4s: Massive 4.4s V8 throttle climb peaking at 54.0s + RS6 overrun exhaust crackles at 54.2..55.1s!
      if (t >= 49.6 && t <= 54.4) {
        const climb = Math.exp(-Math.pow((t - 54.0) / 1.45, 2));
        const rpmFreq = 320 + 420 * Math.max(0, Math.min(1, (t - 49.6) / 4.4));
        s +=
          climb *
          (0.34 * Math.sin(2 * Math.PI * 135 * t) +
            0.56 * Math.sin(2 * Math.PI * rpmFreq * t) +
            0.46 * Math.sin(2 * Math.PI * (rpmFreq * 2.3) * t) +
            0.34 * Math.sin(2 * Math.PI * 2450 * t));
      }
      // Discrete RS6 exhaust pops & bangs on overrun (54.22s, 54.48s, 54.76s, 55.02s)
      for (const popT of [54.22, 54.48, 54.76, 55.02]) {
        if (Math.abs(t - popT) <= 0.08) {
          const popEnv = Math.exp(-Math.pow((t - popT) / 0.028, 2));
          s +=
            popEnv *
            (0.44 * Math.sin(2 * Math.PI * 1650 * t) + 0.36 * Math.sin(2 * Math.PI * 2950 * t));
        }
      }
    }

    pcm[i] = s;
  }

  const res = analyzeEngineStartupAndRevs(pcm, sr, 5.6);
  assert.equal(res.hasStartup, true, "Must detect cold V8 startup");
  assert.ok(
    res.startupSec !== null && res.startupSec >= 0.78 && res.startupSec <= 1.15,
    `Expected real startup around ~1.0s (rejecting 0.29s mic click!), got ${res.startupSec}s`,
  );
  assert.equal(res.hasThrottleRev, true, "Must detect throttle gas revs");
  assert.ok(
    res.peakGasSec >= 53.5 && res.peakGasSec <= 54.4,
    `Expected best rev peak around 54.0s (not 7.45s weak tap!), got ${res.peakGasSec}s`,
  );
  assert.ok(
    res.spliceStartupWindow && res.spliceRevWindow,
    "Long idle gap between 1.0s startup and 54.0s rev must trigger dual-window splice",
  );

  // CRITICAL REGRESSION CHECK: spliceRevWindow MUST include the 54.0s peak AND exhaust crackles after 54.0s!
  const rv = res.spliceRevWindow!;
  assert.ok(
    rv.startSec <= res.peakGasSec - 1.2,
    `Rev splice start (${rv.startSec}s) must capture RPM climb leading into ${res.peakGasSec}s peak`,
  );
  assert.ok(
    rv.endSec >= 54.75,
    `Rev splice end (${rv.endSec}s) MUST NOT truncate before 54.0s peak and must include overrun crackles!`,
  );
  assert.ok(
    res.selectedGasStartSec != null && res.selectedGasStartSec >= 50.0,
    `Selected gas marker (${res.selectedGasStartSec}s) must point to the 51-55s highlight, not the 7.3s weak blip`,
  );
  assert.ok(
    res.summaryBg.includes("Най-добра газ"),
    `Summary should report chosen best gas window: "${res.summaryBg}"`,
  );
  console.log(`   ✔ 60s RS6 splice verified: Startup [${res.spliceStartupWindow!.startSec}s..${res.spliceStartupWindow!.endSec}s] + Rev [${rv.startSec}s..${rv.endSec}s] (peak ${res.peakGasSec}s)!`);
}

function testSmartClipSubwindowTrimmerAnd9x16Framing(): void {
  console.log("3. Testing quality-guided B-roll subwindow trimmer & wide 9:16 subject-centered framing...");

  // 9.0s raw phone clip:
  // - 0.0..2.4s: blurry + violent camera shake (score ~0.28, motionScore ~0.36)
  // - 3.6..6.2s: razor-sharp, smooth gimbal glide centered on low-slung RS6 at (0.64, 0.59) (score ~0.95, motion ~0.07)
  // - 7.4..9.0s: cameraman drops phone at end (score ~0.25, motionScore ~0.41)
  const rawClip: ClipOpticalSummary = {
    clipIndex: 0,
    clipId: "rs6_front_walk",
    filename: "IMG_6201.MOV",
    duration: 9.0,
    width: 3840,
    height: 2160,
    orientation: "horizontal",
    meanLuma: 124,
    stdLuma: 46,
    p5Luma: 18,
    p95Luma: 232,
    meanSaturation: 54,
    warmthBias: 2,
    sharpnessScore: 28,
    subjectCenterX: 0.5,
    subjectCenterY: 0.52,
    subjectWidthRatio: 0.66,
    recommendedFraming: "smart_crop",
    autoExposureOffset: 0,
    autoTempOffset: 0,
    autoShadowsLift: 0.04,
    autoHighlightsRecover: -0.04,
    hasAudioTrack: true,
    hasHumanSpeech: false,
    speechRatio: 0,
    speechIntervals: [],
    peakAudioDb: -22,
    audioRole: "broll",
    included: true,
    trimStartSec: 0,
    trimEndSec: 9.0,
    qualityTimeline: [
      { tSec: 0.25, score: 0.24, sharpness: 9, motionScore: 0.39, centerX: 0.31, centerY: 0.41 },
      { tSec: 1.25, score: 0.31, sharpness: 12, motionScore: 0.34, centerX: 0.42, centerY: 0.46 },
      { tSec: 2.35, score: 0.38, sharpness: 15, motionScore: 0.29, centerX: 0.51, centerY: 0.51 },
      { tSec: 3.6, score: 0.94, sharpness: 38, motionScore: 0.065, centerX: 0.63, centerY: 0.59 },
      { tSec: 4.8, score: 0.97, sharpness: 41, motionScore: 0.072, centerX: 0.64, centerY: 0.59 },
      { tSec: 6.0, score: 0.93, sharpness: 37, motionScore: 0.068, centerX: 0.65, centerY: 0.58 },
      { tSec: 7.4, score: 0.33, sharpness: 13, motionScore: 0.35, centerX: 0.77, centerY: 0.72 },
      { tSec: 8.7, score: 0.21, sharpness: 8, motionScore: 0.44, centerX: 0.82, centerY: 0.75 },
    ],
  };

  const sub = selectBestClipSubwindow(rawClip, 2.35, { ignoreAutoTrimBounds: true });
  assert.ok(
    sub.startSec >= 3.2 && sub.endSec <= 6.4,
    `Expected smart trimmer to select crisp steady window inside [3.2s..6.4s] instead of shaky 0.32s start, got [${sub.startSec}s..${sub.endSec}s]`,
  );
  assert.ok(
    Math.abs(sub.cropXRatio - 0.64) <= 0.05 && Math.abs(sub.cropYRatio - 0.59) <= 0.05,
    `Expected 2D car framing centroid ~(0.64, 0.59), got (${sub.cropXRatio}, ${sub.cropYRatio})`,
  );

  // Verify buildAllClipsTimeline uses the smart subwindow & passes cropXRatio + cropYRatio into segments
  const seventeenClips: ClipOpticalSummary[] = Array.from({ length: 17 }, (_, idx) => ({
    ...rawClip,
    clipIndex: idx,
    clipId: `rs6_clip_${idx}`,
  }));
  const tl = buildAllClipsTimeline({
    clips: seventeenClips,
    voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, aiVoiceChoice: "none" },
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 0,
    outroEnabled: false,
  });
  assert.equal(tl.segments.length, 17, "All 17/17 clips must remain included");
  assert.ok(
    tl.segments[0].startSec >= 3.2 && tl.segments[0].endSec <= 6.4,
    `Timeline segment 0 must cut the optimal sharp window, got [${tl.segments[0].startSec}..${tl.segments[0].endSec}]`,
  );

  // Verify horizontal 16:9 9:16 gimbal pose preserves wide vertical car view (zoomFactor <= 1.075) and centers around cropYRatio
  const poseMid = computeGimbalCameraPose(tl.segments[0], 0.5, 0, true);
  assert.ok(
    poseMid.zoomFactor <= 1.055,
    `Horizontal 16:9 clip zoomFactor (${poseMid.zoomFactor}) must stay wide so bumpers/wheels aren't over-cropped`,
  );
  assert.ok(
    Math.abs(poseMid.cropY - (tl.segments[0].cropYRatio ?? 0.52)) <= 0.03,
    `Gimbal pose cropY (${poseMid.cropY}) must track car vertical centroid (${tl.segments[0].cropYRatio})`,
  );
  console.log(`   ✔ Smart trimmer picked [${sub.startSec}s..${sub.endSec}s] @ (${sub.cropXRatio}, ${sub.cropYRatio}) with wide 9:16 pose zoom=${poseMid.zoomFactor.toFixed(3)}!`);
}

testPhotoStudioVoiceAndPrebundledSegmentParity();
testSixtySecondRs6StartupAndPeakAnchoredRevSplicer();
testSmartClipSubwindowTrimmerAnd9x16Framing();
console.log("\n✅ ALL NATURAL VOICE, 4-BAND ENGINE SLICER & SMART VIDEO TRIMMING TESTS PASSED!");
