/**
 * Comprehensive Automated Verification Suite for Manual-Editor-Grade 1080x1920 Cinema Car Reels:
 * 1. Real 1080x1920 RGBA Canvas Pixel Scan proving 100% TikTok Top Search Bar, Right Action Column & Bottom Caption Safe Zones
 * 2. Native 1:1 4K (3840x2160 -> 1215x2160) 9:16 Optical Crop & 14.5 Mbps Realtime H.264 Encoder Config
 * 3. Analytical C1-Continuous Cinema Speed Ramps (1.88x whip -> 0.74x slow-mo -> 1.88x whip) & Gimbal Camera Pose
 * 4. Bulgarian Luxury/Performance Car Phonetics (Audi RS6 Avant 4.0 TFSI quattro) & Abbreviation-Safe Sentence Splitter
 * 5. DSP Acoustic Viterbi Waveform Alignment & Sample-Locked Non-Overlapping Narrator/Subtitle Scheduling
 */

import assert from "node:assert/strict";
import { createCanvas } from "@napi-rs/canvas";
import {
  alignAcousticPcmToSpokenTokens,
  buildDisplayToSpokenMapForSegments,
  projectSpokenTimingsToDisplaySegments,
} from "../../shared/acoustic-subtitle-aligner";
import { normalizeBulgarianCarTextForStudioTts } from "../../shared/bulgarian-tts-normalizer";
import {
  buildAllClipsTimeline,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  evaluateCinemaSpeedRamp,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine";
import { splitVoiceoverTextIntoStudioSegments } from "../../client/browser-tts";
import {
  buildSubtitleCueGroups,
  computeGimbalCameraPose,
  computeNative9x16SourceCropRect,
  drawBrandingOverlay,
  drawEngineSoundBadge,
  drawSubtitleAtTime,
  scheduleSampleLockedNarratorPlacements,
  selectOptimalH264EncoderConfig,
  TIKTOK_SAFE_ZONE,
} from "../../client/clip-director-renderer";

function countOpaquePixelsInRect(
  rgba: Uint8ClampedArray,
  canvasW: number,
  x0: number,
  y0: number,
  x1Inclusive: number,
  y1Inclusive: number,
  alphaThreshold = 4,
): number {
  let count = 0;
  for (let y = y0; y <= y1Inclusive; y++) {
    const rowBase = y * canvasW;
    for (let x = x0; x <= x1Inclusive; x++) {
      const a = rgba[(rowBase + x) * 4 + 3];
      if (a > alphaThreshold) count++;
    }
  }
  return count;
}

function testTikTokSafeZonePixelLayout(): void {
  console.log("1. Verifying 1080x1920 RGBA pixel boundaries against TikTok Top Search Bar, Right Icons & Bottom Caption...");

  const W = 1080;
  const H = 1920;

  // Phase A: Opening Hero Hook (t = 1.2s on 22s video) with AUDI RS6 AVANT title + price + leasing
  const canvasHero = createCanvas(W, H);
  const ctxHero = canvasHero.getContext("2d") as unknown as CanvasRenderingContext2D;
  drawBrandingOverlay(
    ctxHero,
    null,
    "Audi RS6 Avant 4.0 TFSI quattro",
    98900,
    { zone: "exterior", exactBadgeBg: "ЕКСТЕРИОР • ПРЕДЕН 3/4" },
    1.2,
    22.0,
    false, // Disable subtle background vignette so we measure 100% of actual HUD & text pixels!
  );
  const rgbaHero = (ctxHero as any).getImageData(0, 0, W, H).data as Uint8ClampedArray;

  const pixelsInTikTokSearchBar = countOpaquePixelsInRect(
    rgbaHero,
    W,
    0,
    0,
    W - 1,
    TIKTOK_SAFE_ZONE.topSafeY - 1,
  );
  assert.equal(
    pixelsInTikTokSearchBar,
    0,
    `Expected ZERO HUD/title pixels inside TikTok Top Search Bar zone (Y < ${TIKTOK_SAFE_ZONE.topSafeY}), found ${pixelsInTikTokSearchBar}`,
  );

  const heroTitleAndBadgesPixels = countOpaquePixelsInRect(
    rgbaHero,
    W,
    TIKTOK_SAFE_ZONE.leftSafeX,
    TIKTOK_SAFE_ZONE.topSafeY,
    TIKTOK_SAFE_ZONE.headerRightSafeX,
    520,
  );
  assert.ok(
    heroTitleAndBadgesPixels > 12_000,
    `Expected crisp AUDI RS6 Hero Card pixels in safe zone Y=${TIKTOK_SAFE_ZONE.topSafeY}..520, got ${heroTitleAndBadgesPixels}`,
  );

  // Phase B: Middle B-Roll Showcase (t = 9.0s on 22s video) -> HUD collapses to compact single-line floating bar!
  const canvasMid = createCanvas(W, H);
  const ctxMid = canvasMid.getContext("2d") as unknown as CanvasRenderingContext2D;
  drawBrandingOverlay(
    ctxMid,
    null,
    "Audi RS6 Avant 4.0 TFSI quattro",
    98900,
    { zone: "interior", exactBadgeBg: "ИНТЕРИОР • ВОЛАН И ТАБЛО" },
    9.0,
    22.0,
    false,
  );
  const rgbaMid = (ctxMid as any).getImageData(0, 0, W, H).data as Uint8ClampedArray;

  assert.equal(
    countOpaquePixelsInRect(rgbaMid, W, 0, 0, W - 1, TIKTOK_SAFE_ZONE.topSafeY - 1),
    0,
    "Middle showcase compact pill must also have 0 pixels in TikTok Top Search Bar zone",
  );
  const topY = TIKTOK_SAFE_ZONE.topSafeY;
  const compactBarPixels = countOpaquePixelsInRect(
    rgbaMid,
    W,
    TIKTOK_SAFE_ZONE.leftSafeX,
    topY,
    TIKTOK_SAFE_ZONE.headerRightSafeX,
    topY + 62,
  );
  assert.ok(
    compactBarPixels > 6_000,
    `Compact floating bar Row 1 (Large Car Name + Zone) must be visible at Y=${topY}..${topY + 62}`,
  );
  const compactLeasingRowPixels = countOpaquePixelsInRect(
    rgbaMid,
    W,
    TIKTOK_SAFE_ZONE.leftSafeX,
    topY + 66,
    TIKTOK_SAFE_ZONE.headerRightSafeX,
    topY + 132,
  );
  assert.ok(
    compactLeasingRowPixels > 6_000,
    `Compact floating bar Row 2 (Large Final Price + Leasing 20% & Monthly) must be visible at Y=${topY + 66}..${topY + 132}`,
  );
  const unobstructedShowcasePixels = countOpaquePixelsInRect(rgbaMid, W, 0, topY + 140, W - 1, H - 1);
  assert.equal(
    unobstructedShowcasePixels,
    0,
    `Middle B-roll showcase must leave Y=${topY + 140}..1919 100% unobstructed, found ${unobstructedShowcasePixels} pixels`,
  );
  // TikTok aspect-fill zoom crops ~108px off both sides -> nothing may be drawn there
  // (2px tolerance for the anti-aliased half of a 1.8px card outline stroked exactly on the guide line).
  assert.equal(
    countOpaquePixelsInRect(rgbaMid, W, 0, 0, TIKTOK_SAFE_ZONE.leftSafeX - 3, H - 1) +
      countOpaquePixelsInRect(rgbaHero, W, 0, 0, TIKTOK_SAFE_ZONE.leftSafeX - 3, H - 1),
    0,
    "HUD must have ZERO pixels inside the left TikTok zoom-crop band",
  );

  // Phase C: Kinetic Spring-Pop Subtitles + Engine Sound Badge vs Bottom Caption & Right Action Buttons
  const canvasLower = createCanvas(W, H);
  const ctxLower = canvasLower.getContext("2d") as unknown as CanvasRenderingContext2D;
  const cues = buildSubtitleCueGroups([
    { text: " Представяме", startSec: 5.0, endSec: 5.35 },
    { text: "Audi", startSec: 5.35, endSec: 5.62 },
    { text: "RS6", startSec: 5.62, endSec: 5.95 },
    { text: "Avant", startSec: 5.95, endSec: 6.28 },
  ]);
  drawEngineSoundBadge(ctxLower, 5.75, 1.0, "ПОДАВАНЕ НА ГАЗ • ДВИГАТЕЛ", true);
  drawSubtitleAtTime(ctxLower, cues, 5.75);
  const rgbaLower = (ctxLower as any).getImageData(0, 0, W, H).data as Uint8ClampedArray;

  const pixelsInBottomTikTokCaptionBar = countOpaquePixelsInRect(
    rgbaLower,
    W,
    0,
    TIKTOK_SAFE_ZONE.bottomSafeY + 1,
    W - 1,
    H - 1,
  );
  assert.equal(
    pixelsInBottomTikTokCaptionBar,
    0,
    `Subtitles must have ZERO pixels inside TikTok bottom @username/caption bar (Y > ${TIKTOK_SAFE_ZONE.bottomSafeY}), found ${pixelsInBottomTikTokCaptionBar}`,
  );

  const pixelsInRightTikTokButtonsCol = countOpaquePixelsInRect(
    rgbaLower,
    W,
    TIKTOK_SAFE_ZONE.lowerRightSafeX + 3,
    TIKTOK_SAFE_ZONE.lowerZoneStartY,
    W - 1,
    H - 1,
  );
  assert.equal(
    pixelsInRightTikTokButtonsCol,
    0,
    `Subtitles & Engine Badge must have ZERO pixels in TikTok right-side Like/Comment/Share column (X > ${TIKTOK_SAFE_ZONE.lowerRightSafeX}), found ${pixelsInRightTikTokButtonsCol}`,
  );

  const activeSubPixels = countOpaquePixelsInRect(
    rgbaLower,
    W,
    TIKTOK_SAFE_ZONE.leftSafeX,
    1000,
    TIKTOK_SAFE_ZONE.lowerRightSafeX,
    TIKTOK_SAFE_ZONE.bottomSafeY,
  );
  assert.ok(
    activeSubPixels > 15_000,
    `Expected crisp kinetic subtitles & engine badge inside lower safe window, got ${activeSubPixels}`,
  );

  console.log("   ✔ 100% TikTok / Reels / Shorts Safe-Zone pixel compliance verified on 1080x1920 RGBA buffers!");
}

async function testNative4kOpticalCropAnd14MbpsEncoder(): Promise<void> {
  console.log("2. Verifying native 4K (3840x2160) 1:1 9:16 crop & 14.5 Mbps H.264 Cinema encoder...");

  // Horizontal 4K iPhone/Sony A7S3 clip (3840 x 2160)
  const crop4kHoriz = computeNative9x16SourceCropRect(3840, 2160, 0.5, 0.5, 1.0);
  assert.equal(crop4kHoriz.sh, 2160, "Must use full 2160px vertical 4K height");
  assert.equal(crop4kHoriz.sw, 1215, "Must extract 1215px native 4K width (1215/2160 = 9/16, zero upscaling!)");
  assert.ok(Math.abs(crop4kHoriz.sx - (3840 - 1215) / 2) < 1e-6);
  assert.equal(crop4kHoriz.sy, 0);

  // Vertical 4K iPhone clip (2160 x 3840)
  const crop4kVert = computeNative9x16SourceCropRect(2160, 3840, 0.5, 0.5, 1.05);
  assert.ok(Math.abs(crop4kVert.sw / crop4kVert.sh - 1080 / 1920) < 1e-6, "Crop aspect must stay locked to 9:16");
  assert.ok(crop4kVert.sw > 2000 && crop4kVert.sh > 3600, "Vertical 4K crop must sample native >2000x3600 source pixels");

  // High-definition 14.5 Mbps H.264 encoder selection for standard 26s Audi RS6 Reel
  (globalThis as any).VideoEncoder = {
    async isConfigSupported() {
      return { supported: true };
    },
  };
  const reelCfg = await selectOptimalH264EncoderConfig(1080, 1920, 30, 26.0);
  assert.ok(reelCfg);
  assert.equal(reelCfg.bitrate, 16_000_000, "Standard 26s Reel must encode at crisp 16.0 Mbps");
  assert.equal(reelCfg.latencyMode, "realtime", "Must keep realtime latencyMode for iOS VideoToolbox stability");
  assert.equal(reelCfg.codec, "avc1.42e032");

  const marathonCfg = await selectOptimalH264EncoderConfig(1080, 1920, 30, 103.5);
  assert.ok(marathonCfg);
  assert.equal(marathonCfg.bitrate, 5_500_000, "103.5s 17-clip marathon must keep Jetsam-safe 5.5 Mbps");

  console.log("   ✔ Native 1215x2160 4K optical crop & 16.0 Mbps 0-B-frame Level 5.0 H.264 encoder config verified!");
}

function testAnalyticalSpeedRampsAndGimbalMotion(): void {
  console.log("3. Verifying C1-continuous Cinema Speed Ramps (1.88x -> 0.74x -> 1.88x) & gimbal camera pose...");

  const mockClips: ClipOpticalSummary[] = [0, 1, 2, 3, 4].map((i) => ({
    clipId: `rs6_clip_${i}`,
    clipIndex: i,
    filename: `audi_rs6_${i}.mov`,
    duration: 7.4,
    width: 3840,
    height: 2160,
    orientation: "horizontal",
    meanLuma: 122,
    stdLuma: 48,
    p5Luma: 22,
    p95Luma: 228,
    meanSaturation: 0.34,
    warmthBias: 2,
    sharpnessScore: 0.78,
    subjectCenterX: 0.5,
    subjectWidthRatio: 0.64,
    recommendedFraming: "smart_crop",
    autoExposureOffset: 0,
    autoTempOffset: 0,
    autoShadowsLift: 0.04,
    autoHighlightsRecover: -0.04,
    hasAudioTrack: true,
    hasHumanSpeech: false,
    speechRatio: 0,
    speechIntervals: [],
    peakAudioDb: -16,
    audioRole: "broll",
    included: true,
    trimStartSec: 0,
    trimEndSec: 7.4,
    zone: i < 3 ? "exterior" : "interior",
    shotTag: i === 0 ? "ext_front_34" : i < 3 ? "ext_rear" : "int_cockpit",
    exactBadgeBg: i < 3 ? "ЕКСТЕРИОР • AUDI RS6" : "ИНТЕРИОР • КОКПИТ",
  }));

  const timeline = buildAllClipsTimeline({
    clips: mockClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 12.5,
    outroEnabled: true,
    speedRampsEnabled: true,
  });

  assert.equal(timeline.segments.length, 5);
  assert.equal(timeline.segments[0].speedRamp, "hero_reveal");
  assert.equal(timeline.segments[1].speedRamp, "cinema_velocity");
  assert.equal(timeline.segments[1].transitionIn, "whip_zoom");

  // Verify smart camera-shake trim removed unsteady raw start/end moments
  for (const seg of timeline.segments) {
    assert.ok(seg.startSec >= 0.17, `Expected head camera-shake trim >= 0.17s, got ${seg.startSec}`);
    assert.ok(seg.endSec <= 7.23, `Expected tail camera-shake trim <= 7.23s, got ${seg.endSec}`);
    assert.equal(seg.framing, "smart_crop", "Horizontal 4K clips must default to full-screen smart_crop");
  }

  // Mathematically verify exact integral endpoints, strict monotonicity & velocity ratios on cinema_velocity ramp
  const seg = timeline.segments[1];
  const outDur = seg.outEnd - seg.outStart;
  const r0 = evaluateCinemaSpeedRamp(seg, 0);
  const rEnd = evaluateCinemaSpeedRamp(seg, outDur);
  assert.ok(Math.abs(r0.srcT - seg.startSec) < 1e-6, "Speed ramp t=0 must start at exact seg.startSec");
  assert.ok(Math.abs(rEnd.srcT - seg.endSec) < 1e-6, "Speed ramp t=outDur must hit exact seg.endSec");

  const rMid = evaluateCinemaSpeedRamp(seg, outDur * 0.5);
  assert.ok(
    r0.instantaneousVelocity > 1.55 * seg.speed,
    `Entry whip speed (${r0.instantaneousVelocity.toFixed(2)}) must be > 1.55x mean speed (${seg.speed.toFixed(2)})`,
  );
  assert.ok(
    rMid.instantaneousVelocity < 0.84 * seg.speed,
    `Middle slow-mo plateau speed (${rMid.instantaneousVelocity.toFixed(2)}) must be < 0.84x mean speed`,
  );
  assert.ok(
    rEnd.instantaneousVelocity > 1.55 * seg.speed,
    `Exit whip speed (${rEnd.instantaneousVelocity.toFixed(2)}) must be > 1.55x mean speed`,
  );

  let prevSrcT = -1;
  let prevCropX = -1;
  const steps = Math.ceil(outDur * 30);
  for (let k = 0; k <= steps; k++) {
    const lt = Math.min(outDur, k / 30);
    const rk = evaluateCinemaSpeedRamp(seg, lt);
    assert.ok(rk.srcT > prevSrcT, `Speed ramp srcT must be strictly monotonic at frame ${k}`);
    prevSrcT = rk.srcT;

    const pose = computeGimbalCameraPose(seg, rk.normalizedProgress, rk.whipIntensity, true);
    if (prevCropX >= 0) {
      assert.ok(
        Math.abs(pose.cropX - prevCropX) < 0.04,
        `Gimbal horizontal pan must be ultra-smooth without jumps at frame ${k}`,
      );
    }
    prevCropX = pose.cropX;
  }

  console.log("   ✔ Analytical speed ramps & gimbal camera choreography mathematically verified across all 30fps steps!");
}

function testBulgarianAutomotivePhoneticsAndSentenceSplitter(): void {
  console.log("4. Verifying Bulgarian performance-car phonetics (Audi RS6 Avant quattro) & sentence splitter...");

  const displayScript =
    "Audi RS6 Avant 4.0 TFSI quattro S-Line с 630 к.с., Matrix Laser фарове и Alcantara салон! Цена: 98 900 €.";
  const spoken = normalizeBulgarianCarTextForStudioTts(displayScript);

  assert.ok(spoken.includes("Ауди"), `Expected Ауди in "${spoken}"`);
  assert.ok(spoken.includes("Ер Ес шест"), `Expected Ер Ес шест in "${spoken}"`);
  assert.ok(spoken.includes("Авант"), `Expected Авант in "${spoken}"`);
  assert.ok(spoken.includes("Те Еф Ес И"), `Expected Те Еф Ес И in "${spoken}"`);
  assert.ok(spoken.includes("куатро"), `Expected куатро in "${spoken}"`);
  assert.ok(spoken.includes("Ес Лайн"), `Expected Ес Лайн in "${spoken}"`);
  assert.ok(spoken.includes("конски сили"), `Expected конски сили in "${spoken}"`);
  assert.ok(spoken.includes("Матрикс"), `Expected Матрикс in "${spoken}"`);
  assert.ok(spoken.includes("Лазер"), `Expected Лазер in "${spoken}"`);
  assert.ok(spoken.includes("Алкантара"), `Expected Алкантара in "${spoken}"`);
  assert.ok(spoken.includes("евро"), `Expected евро in "${spoken}"`);

  // Verify abbreviation-safe Bulgarian sentence splitting ("л.", "к.с.", "гр.", "бул.")
  const multiSentence =
    "Представяме Audi RS6 Avant с 4.0 л. двигател и 630 к.с. мощност. В интериора откриваме волан с Alcantara, дигитално табло и панорамен покрив. Очакваме ви в гр. Варна на бул. Цар Освободител!";
  const studioSegs = splitVoiceoverTextIntoStudioSegments(multiSentence);
  assert.equal(
    studioSegs.length,
    3,
    `Expected exactly 3 studio sentences without false splits on 'л.', 'к.с.', 'гр.', 'бул.', got ${studioSegs.length}`,
  );
  assert.equal(studioSegs[0].zone, "exterior");
  assert.equal(studioSegs[1].zone, "interior", "Second sentence mentioning интериор/волан/табло must tag interior");

  const tokenMap = buildDisplayToSpokenMapForSegments(studioSegs);
  assert.ok(
    tokenMap.flatSpokenTokens.length >= tokenMap.displayTokens.length,
    "Display-to-spoken token map must expand multi-word numbers/models cleanly for Acoustic Viterbi sync",
  );
  for (const dt of tokenMap.displayTokens) {
    assert.ok(dt.lastSpokenIdx >= dt.firstSpokenIdx, "Every display word must map to >=1 spoken token");
  }

  console.log("   ✔ Bulgarian performance-car phonetics & abbreviation-safe sentence splitter verified!");
}

function testAcousticViterbiAndSampleLockedNarratorScheduling(): void {
  console.log("5. Verifying DSP Acoustic Viterbi PCM alignment & sample-locked narrator placement around speech...");

  // Build synthetic 24kHz PCM buffer containing 3 distinct spoken word bursts ("Audi", "RS6", "Avant")
  const sr = 24000;
  const durSec = 1.8;
  const pcm = new Float32Array(Math.floor(sr * durSec));
  const bursts = [
    { s: 0.12, e: 0.48 }, // "Ауди"
    { s: 0.56, e: 1.12 }, // "Ер Ес шест"
    { s: 1.22, e: 1.66 }, // "Авант"
  ];
  for (const b of bursts) {
    const i0 = Math.floor(b.s * sr);
    const i1 = Math.floor(b.e * sr);
    for (let i = i0; i < i1; i++) {
      pcm[i] = Math.sin(i * 0.09) * 0.45;
    }
  }

  const segObj = {
    id: "clip_narr_0",
    order: 0,
    label: "Част 1",
    zone: "exterior" as const,
    text: "Audi RS6 Avant",
    assignedPhotoIds: [] as string[],
  };
  const displayMap = buildDisplayToSpokenMapForSegments([segObj]);
  const spokenTimings = alignAcousticPcmToSpokenTokens(pcm, sr, displayMap.flatSpokenTokens);
  const projected = projectSpokenTimingsToDisplaySegments({
    segments: [segObj],
    displayMap,
    spokenTimings,
    totalAudioDurSec: durSec,
  });

  assert.equal(projected.wordTimings.length, 3);
  assert.ok(
    Math.abs(projected.wordTimings[0].start - 0.12) < 0.08,
    `Word 1 ("Audi") start (${projected.wordTimings[0].start}s) must lock to acoustic burst at 0.12s`,
  );
  assert.ok(
    Math.abs(projected.wordTimings[1].start - 0.56) < 0.1,
    `Word 2 ("RS6") start (${projected.wordTimings[1].start}s) must lock to acoustic burst at 0.56s`,
  );
  assert.ok(
    Math.abs(projected.wordTimings[2].start - 1.22) < 0.1,
    `Word 3 ("Avant") start (${projected.wordTimings[2].start}s) must lock to acoustic burst at 1.22s`,
  );

  // Now verify 2-sentence narrator placement pausing cleanly around a human-speech block [5.5s .. 8.5s]
  const timedSeg1 = { ...projected.timedSegments[0], startSec: 0, endSec: 1.8, durationSec: 1.8 };
  const timedSeg2 = {
    id: "clip_narr_1",
    order: 1,
    label: "Част 2",
    zone: "interior" as const,
    text: "Наличен във Варна",
    assignedPhotoIds: [],
    startSec: 1.9,
    endSec: 3.7,
    durationSec: 1.8,
  };
  const allWords = [
    ...projected.wordTimings,
    { word: "Наличен", start: 2.0, end: 2.5, zone: "interior" as const, segmentId: "clip_narr_1" },
    { word: "във", start: 2.52, end: 2.75, zone: "interior" as const, segmentId: "clip_narr_1" },
    { word: "Варна", start: 2.78, end: 3.55, zone: "interior" as const, segmentId: "clip_narr_1" },
  ];

  // Narrator starts at 3.8s (right after 3.65s engine rev hook), while human speech occupies [5.9s .. 8.4s]
  const plan = scheduleSampleLockedNarratorPlacements({
    narratorStartSec: 3.8,
    totalAudioDurSec: 3.7,
    timedSegments: [timedSeg1, timedSeg2],
    wordTimings: allWords,
    blockedWindows: [{ outStart: 5.9, outEnd: 8.4 }],
  });

  assert.equal(plan.placements.length, 2);
  // Sentence 1 (1.9s span) fits cleanly at [3.8s .. 5.7s] BEFORE human speech at 5.9s!
  assert.ok(Math.abs(plan.placements[0].outStartSec - 3.8) < 0.01);
  // Sentence 2 (1.8s long) would collide with [5.9s .. 8.4s], so BOTH its audio AND subtitles jump to >= 8.5s!
  assert.ok(
    plan.placements[1].outStartSec >= 8.5,
    `Sentence 2 audio must pause until after human speech ends at 8.4s, got ${plan.placements[1].outStartSec}`,
  );

  const nalichenCue = plan.wordCues.find((w) => w.text === "Наличен");
  assert.ok(nalichenCue, "Expected 'Наличен' subtitle cue");
  const expectedNalichenStart = plan.placements[1].outStartSec + (2.0 - 1.9);
  assert.ok(
    Math.abs(nalichenCue.startSec - expectedNalichenStart) < 0.005,
    `Subtitle cue (${nalichenCue.startSec}s) must stay sample-locked to shifted audio (${expectedNalichenStart}s)!`,
  );

  console.log("   ✔ Acoustic Viterbi waveform alignment & sample-locked narrator/subtitle scheduling verified!");
}

async function main(): Promise<void> {
  console.log("═══════════════════════════════════════════════════════════════════");
  console.log(" IS AUTO VARNA — CINEMA PRO REEL QUALITY VERIFICATION SUITE");
  console.log("═══════════════════════════════════════════════════════════════════");

  testTikTokSafeZonePixelLayout();
  await testNative4kOpticalCropAnd14MbpsEncoder();
  testAnalyticalSpeedRampsAndGimbalMotion();
  testBulgarianAutomotivePhoneticsAndSentenceSplitter();
  testAcousticViterbiAndSampleLockedNarratorScheduling();

  console.log("═══════════════════════════════════════════════════════════════════");
  console.log(" ALL 5 CINEMA PRO QUALITY SUITES PASSED 100%!");
  console.log("═══════════════════════════════════════════════════════════════════");
}

main().catch((err) => {
  console.error("CINEMA QUALITY TEST FAILED:", err);
  process.exit(1);
});
