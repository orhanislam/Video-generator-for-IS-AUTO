/**
 * Exhaustive End-to-End Verification Suite for IS AUTO Varna Video Studio:
 *
 * 1. Semantic Frame/Shot Recognition (`int_camera_screen` 360° camera, `int_hud` Head-Up Display,
 *    `int_cockpit`, `int_sunroof`, `int_gauges`, `ext_front_34`) & Exact Voiceover Timestamp Placement
 *    (both across scrambled multi-clip uploads AND intra-clip multi-keyframe subwindow slicing!).
 * 2. Cold-Start Ignition ALWAYS at `0.00s` + Immediate Throttle/Gas Rev With Exhaust Overrun Crackles
 *    + Transient-Protected Engine Audio Cleaner (`>= 8 dB` background wind/hiss reduction with `>= 98%`
 *    preservation of sharp exhaust crackle pops).
 * 3. Crystal-Clear Cyrillic Typography (zero horizontal letter squishing, zero mid-word chopping,
 *    proper bold font registration) & Always-Visible **Лизинг (20%)**, **Месечна цена (`/ мес.`)**, and
 *    **Крайна цена (`КРАЙНА ЦЕНА: ... € С ДДС`)** across Hero, Middle 2-Row Compact Header, Outro & Photo Studio.
 * 4. $C^2$-Smooth Quintic Cinema Speed Ramps (zero acceleration jerk at plateau boundaries) &
 *    Linear-Light White-Point-Normalized Filmic Color Grading (pure white stays crisp `>= 248/255` neutral white,
 *    dark tire/leather texture stays uncrushed `>= 19/255`, glossy black cars are never washed out to grey).
 * 5. Real Multi-Clip `1080x1920` H.264 + 48kHz Stereo AAC `.mp4` Server Render + `ffprobe` Stream Audit +
 *    Full-Frame PNG Extraction & Pixel Verification across all timeline phases.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";

import {
  analyzeEngineStartupAndRevs,
  applyTransientProtectedEngineCleaner,
  buildAllClipsTimeline,
  buildListingAutoScript,
  classifyVideoFrameOpticalInterior,
  COLOR_GRADE_PRESETS,
  computePerClipAutoMatch,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  evaluateCinemaSpeedRamp,
  resolveEffectiveColorGrade,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine.js";
import { normalizeBulgarianCarTextForStudioTts } from "../../shared/bulgarian-tts-normalizer.js";
import { calculateCarLeasingQuote } from "../../shared/leasing-calculator.js";
import { formatShortZoneBadge, PHOTO_SHOT_LABELS_BG } from "../../shared/photo-shot-tags.js";
import {
  buildClauseSyncedShotTimeline,
  detectVisualFeatureFromText,
} from "../../shared/script-sync.js";
import type { ClassifiedPhoto, ScriptSegment, WordTiming } from "../../shared/types.js";
import { applyColorGradeCpuFallback } from "../../client/color-grading-gpu.js";
import {
  buildSubtitleCueGroups,
  drawBrandingOverlay,
  drawEngineSoundBadge,
  drawOutroCard,
  drawSubtitleAtTime,
  TIKTOK_SAFE_ZONE,
} from "../../client/clip-director-renderer.js";
import {
  createDetachedServerClipRenderJob,
  getServerClipRenderJobById,
  startDetachedServerClipRenderJob,
  storeServerClipRenderMediaSlot,
} from "../clip-director-server-renderer.js";
import { deleteJob } from "../storage.js";

const execFileAsync = promisify(execFile);
const W = 1080;
const H = 1920;

function makeBaseClip(
  clipIndex: number,
  overrides: Partial<ClipOpticalSummary> = {},
): ClipOpticalSummary {
  return {
    clipId: `clip_${clipIndex}`,
    clipIndex,
    filename: `clip_${clipIndex}.mp4`,
    duration: 4.2,
    width: 1920,
    height: 1080,
    orientation: "horizontal",
    meanLuma: 124,
    stdLuma: 44,
    p5Luma: 18,
    p95Luma: 226,
    meanSaturation: 46,
    warmthBias: 0,
    sharpnessScore: 84,
    subjectCenterX: 0.5,
    subjectCenterY: 0.52,
    subjectWidthRatio: 0.68,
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
    engineEventRole: "none",
    included: true,
    trimStartSec: 0,
    trimEndSec: 4.2,
    autoTrimApplied: true,
    zone: "exterior",
    shotTag: "ext_front_34",
    exactBadgeBg: "ЕКСТЕРИОР • ОТПРЕД",
    ...overrides,
  };
}

function countVisiblePixels(
  rgba: Uint8ClampedArray,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  let count = 0;
  const maxX = Math.min(width - 1, x1);
  for (let y = Math.max(0, y0); y <= y1; y++) {
    for (let x = Math.max(0, x0); x <= maxX; x++) {
      const a = rgba[(y * width + x) * 4 + 3];
      if (a > 24) count++;
    }
  }
  return count;
}

// ============================================================================
// 1. SEMANTIC FRAME RECOGNITION & EXACT VOICEOVER TIMESTAMP PLACEMENT
// ============================================================================
function testSemanticFrameRecognitionAndVoiceoverPlacement(): void {
  console.log("1. Testing semantic frame recognition (360° camera, Head-Up Display, interior/exterior) & exact voiceover placement...");

  assert.equal(PHOTO_SHOT_LABELS_BG.int_hud, "Интериор • Head-Up Дисплей");
  assert.equal(formatShortZoneBadge("interior", "int_hud"), "ИНТЕРИОР • HEAD-UP ДИСПЛЕЙ");

  // 1a. Optical spatial classifier distinguishes Exterior, Cockpit, 360° Camera, Head-Up Display, Sunroof & Gauges
  const predExt = classifyVideoFrameOpticalInterior({
    meanLuma: 145,
    topBandLuma: 192,
    midBandLuma: 130,
    botBandLuma: 92,
    topSkyBlueRatio: 0.42,
    darkCabinShadowRatio: 0.09,
    centerScreenGlowRatio: 0.01,
    meanSaturation: 52,
  });
  assert.equal(predExt.zone, "exterior");
  assert.equal(predExt.shotTag, "ext_front_34");

  const pred360 = classifyVideoFrameOpticalInterior({
    meanLuma: 76,
    topBandLuma: 48,
    midBandLuma: 98,
    botBandLuma: 58,
    topSkyBlueRatio: 0.01,
    darkCabinShadowRatio: 0.46,
    centerScreenGlowRatio: 0.11,
    meanSaturation: 42,
    camera360SplitGuideRatio: 0.041,
    hudProjectionRatio: 0.002,
  });
  assert.equal(pred360.zone, "interior");
  assert.equal(pred360.shotTag, "int_camera_screen", "360° split bird's-eye guides must classify as int_camera_screen");

  const predHud = classifyVideoFrameOpticalInterior({
    meanLuma: 74,
    topBandLuma: 82,
    midBandLuma: 72,
    botBandLuma: 46,
    topSkyBlueRatio: 0.02,
    darkCabinShadowRatio: 0.44,
    centerScreenGlowRatio: 0.02,
    meanSaturation: 38,
    camera360SplitGuideRatio: 0.002,
    hudProjectionRatio: 0.036,
  });
  assert.equal(predHud.zone, "interior");
  assert.equal(predHud.shotTag, "int_hud", "Floating cyan/green windshield digits must classify as int_hud");

  const predSunroof = classifyVideoFrameOpticalInterior({
    meanLuma: 102,
    topBandLuma: 148,
    midBandLuma: 88,
    botBandLuma: 52,
    topSkyBlueRatio: 0.16,
    darkCabinShadowRatio: 0.38,
    centerScreenGlowRatio: 0.01,
    meanSaturation: 32,
    sunroofSkyApertureRatio: 0.22,
  });
  assert.equal(predSunroof.zone, "interior");
  assert.equal(predSunroof.shotTag, "int_sunroof");

  // 1b. Text feature detection & conjunction splitting ("360-градусови камери и Head-Up дисплей")
  const feat360 = detectVisualFeatureFromText("360-градусови камери за паркиране", "exterior");
  assert.equal(feat360.zone, "interior");
  assert.equal(feat360.featureKey, "camera_screen");
  assert.equal(feat360.preferredTags[0], "int_camera_screen");

  const featRearCam = detectVisualFeatureFromText("задни камери с висока резолюция", "exterior");
  assert.equal(featRearCam.zone, "interior", "Rear camera must NOT be stolen by exterior rear_ext!");
  assert.equal(featRearCam.featureKey, "camera_screen");

  const featHud = detectVisualFeatureFromText("проекционен Head-Up дисплей на предното стъкло", "exterior");
  assert.equal(featHud.zone, "interior");
  assert.equal(featHud.featureKey, "head_up");
  assert.equal(featHud.preferredTags[0], "int_hud");

  // Clause-synced Photo Studio timeline must split conjunction-joined "360-градусови камери и Head-Up дисплей"
  const mockPhotos: ClassifiedPhoto[] = [
    {
      id: "p_ext",
      index: 0,
      url: "",
      zone: "exterior",
      zoneConfidence: 0.95,
      zoneReason: "test",
      shotTag: "ext_front_34",
      environment: "outdoor_daylight",
      outdoorScore: 0.9,
      environmentReason: "test",
    },
    {
      id: "p_360",
      index: 1,
      url: "",
      zone: "interior",
      zoneConfidence: 0.95,
      zoneReason: "test",
      shotTag: "int_camera_screen",
      environment: "outdoor_daylight",
      outdoorScore: 0.9,
      environmentReason: "test",
    },
    {
      id: "p_hud",
      index: 2,
      url: "",
      zone: "interior",
      zoneConfidence: 0.95,
      zoneReason: "test",
      shotTag: "int_hud",
      environment: "outdoor_daylight",
      outdoorScore: 0.9,
      environmentReason: "test",
    },
  ];
  const segConj: ScriptSegment = {
    id: "seg_int",
    order: 0,
    label: "Интериор",
    zone: "interior",
    text: "В интериора ви очакват 360-градусови камери и Head-Up дисплей.",
    assignedPhotoIds: ["p_360", "p_hud"],
    startSec: 0,
    endSec: 4.0,
  };
  const wordsConj: WordTiming[] = [
    { word: "В", start: 0.0, end: 0.15, segmentId: "seg_int", zone: "interior" },
    { word: "интериора", start: 0.15, end: 0.65, segmentId: "seg_int", zone: "interior" },
    { word: "ви", start: 0.65, end: 0.8, segmentId: "seg_int", zone: "interior" },
    { word: "очакват", start: 0.8, end: 1.25, segmentId: "seg_int", zone: "interior" },
    { word: "360-градусови", start: 1.25, end: 1.95, segmentId: "seg_int", zone: "interior" },
    { word: "камери", start: 1.95, end: 2.35, segmentId: "seg_int", zone: "interior" },
    { word: "и", start: 2.4, end: 2.52, segmentId: "seg_int", zone: "interior" },
    { word: "Head-Up", start: 2.52, end: 3.1, segmentId: "seg_int", zone: "interior" },
    { word: "дисплей.", start: 3.1, end: 3.9, segmentId: "seg_int", zone: "interior" },
  ];
  const photoShots = buildClauseSyncedShotTimeline({ photos: mockPhotos }, [segConj], wordsConj);
  assert.ok(photoShots.length >= 2, `Expected conjunction split into >=2 shots, got ${photoShots.length}`);
  assert.equal(photoShots[0].photoId, "p_360", "First half of conjunction must display 360° camera frame");
  assert.equal(photoShots[1].photoId, "p_hud", "Second half of conjunction right at 'и' must switch to Head-Up Display frame");

  // 1c. Scrambled multi-clip Director timeline must reorder Startup(0.00s) -> Rev -> Exterior -> Cockpit -> 360° Camera -> HUD
  const scrambledClips: ClipOpticalSummary[] = [
    makeBaseClip(0, {
      filename: "clip0_hud.mp4",
      zone: "interior",
      shotTag: "int_hud",
      exactBadgeBg: "ИНТЕРИОР • HEAD-UP",
      duration: 3.2,
      trimEndSec: 3.2,
    }),
    makeBaseClip(1, {
      filename: "clip1_rev.mp4",
      zone: "exterior",
      shotTag: "ext_exhaust",
      audioRole: "car_sound",
      engineEventRole: "rev",
      duration: 2.2,
      trimEndSec: 2.2,
      optimalStartSec: 0.1,
      optimalEndSec: 2.1,
    }),
    makeBaseClip(2, {
      filename: "clip2_360.mp4",
      zone: "interior",
      shotTag: "int_camera_screen",
      exactBadgeBg: "ИНТЕРИОР • 360° КАМЕРА",
      duration: 3.2,
      trimEndSec: 3.2,
    }),
    makeBaseClip(3, {
      filename: "clip3_exterior.mp4",
      zone: "exterior",
      shotTag: "ext_front_34",
      exactBadgeBg: "ЕКСТЕРИОР • ОТПРЕД",
      duration: 3.6,
      trimEndSec: 3.6,
    }),
    makeBaseClip(4, {
      filename: "clip4_startup.mp4",
      zone: "exterior",
      shotTag: "ext_rear",
      audioRole: "car_sound",
      engineEventRole: "startup",
      duration: 1.8,
      trimEndSec: 1.8,
      optimalStartSec: 0.0,
      optimalEndSec: 1.6,
    }),
    makeBaseClip(5, {
      filename: "clip5_cockpit.mp4",
      zone: "interior",
      shotTag: "int_cockpit",
      exactBadgeBg: "ИНТЕРИОР • ВОЛАН И ТАБЛО",
      duration: 3.2,
      trimEndSec: 3.2,
    }),
  ];

  const timedSegments: ScriptSegment[] = [
    {
      id: "s0",
      order: 0,
      label: "Екстериор",
      zone: "exterior",
      text: "Представяме Audi RS6 Avant със спортен екстериор.",
      assignedPhotoIds: [],
      startSec: 0.0,
      endSec: 2.6,
    },
    {
      id: "s1",
      order: 1,
      label: "Интериор",
      zone: "interior",
      text: "В интериора има кожен волан, 360-градусови камери и Head-Up дисплей.",
      assignedPhotoIds: [],
      startSec: 2.6,
      endSec: 9.2,
    },
  ];
  const wordTimings: WordTiming[] = [
    { word: "Представяме", start: 0.0, end: 0.7, segmentId: "s0", zone: "exterior" },
    { word: "Audi", start: 0.7, end: 1.1, segmentId: "s0", zone: "exterior" },
    { word: "RS6", start: 1.1, end: 1.5, segmentId: "s0", zone: "exterior" },
    { word: "екстериор.", start: 1.5, end: 2.6, segmentId: "s0", zone: "exterior" },
    { word: "В", start: 2.6, end: 2.75, segmentId: "s1", zone: "interior" },
    { word: "интериора", start: 2.75, end: 3.3, segmentId: "s1", zone: "interior" },
    { word: "има", start: 3.3, end: 3.55, segmentId: "s1", zone: "interior" },
    { word: "кожен", start: 3.55, end: 3.95, segmentId: "s1", zone: "interior" },
    { word: "волан,", start: 3.95, end: 4.6, segmentId: "s1", zone: "interior" },
    { word: "360-градусови", start: 4.7, end: 5.7, segmentId: "s1", zone: "interior" },
    { word: "камери", start: 5.7, end: 6.6, segmentId: "s1", zone: "interior" },
    { word: "и", start: 6.65, end: 6.8, segmentId: "s1", zone: "interior" },
    { word: "Head-Up", start: 6.8, end: 7.8, segmentId: "s1", zone: "interior" },
    { word: "дисплей.", start: 7.8, end: 9.2, segmentId: "s1", zone: "interior" },
  ];

  // Engine opening = 1.6s (startup) + 2.0s (rev) = 3.6s -> narrator starts at ~3.82s
  const tl = buildAllClipsTimeline({
    clips: scrambledClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 9.2,
    outroEnabled: true,
    speedRampsEnabled: true,
    voiceoverText: timedSegments.map((s) => s.text).join("\n\n"),
    timedSegments,
    wordTimings,
  });

  assert.equal(tl.includedClipIndices.length, 6, "100% of enabled clips must be included");
  assert.equal(tl.segments[0].clipIndex, 4, "Segment 0 at 0.00s MUST be Cold-Start Ignition clip");
  assert.equal(tl.segments[0].outStart, 0, "Cold-Start MUST start at exact 0.00s");
  assert.equal(tl.segments[1].clipIndex, 1, "Segment 1 immediately after Cold-Start MUST be Gas Rev + Crackles clip");

  const narratorOffset = tl.narratorStartSec ?? 3.82;
  assert.ok(
    narratorOffset >= tl.segments[1].outEnd,
    `AI narrator (${narratorOffset}s) must start AFTER Startup + Gas Rev finish (${tl.segments[1].outEnd}s)`,
  );

  // Spoken midpoint timestamps on output timeline:
  const tSpokenExt = narratorOffset + 1.3;
  const tSpokenCockpit = narratorOffset + 3.7;
  const tSpoken360 = narratorOffset + 5.7;
  const tSpokenHud = narratorOffset + 8.0;

  const segAt = (t: number) => tl.segments.find((s) => t >= s.outStart && t < s.outEnd);
  assert.equal(segAt(tSpokenExt)?.clipIndex, 3, `Expected Exterior clip during exterior speech at ${tSpokenExt.toFixed(2)}s`);
  assert.equal(segAt(tSpokenCockpit)?.clipIndex, 5, `Expected Cockpit clip during 'кожен волан' at ${tSpokenCockpit.toFixed(2)}s`);
  assert.equal(segAt(tSpoken360)?.clipIndex, 2, `Expected 360° Camera clip during '360-градусови камери' at ${tSpoken360.toFixed(2)}s`);
  assert.equal(segAt(tSpokenHud)?.clipIndex, 0, `Expected Head-Up Display clip during 'Head-Up дисплей' at ${tSpokenHud.toFixed(2)}s`);

  // 1d. Intra-clip multi-keyframe subwindow slicing: single 10s interior walkaround clip showing Cockpit -> 360° -> HUD
  const multiFeatureSingleInteriorClip = makeBaseClip(1, {
    filename: "cabin_walkaround.mp4",
    duration: 10.5,
    trimEndSec: 10.5,
    zone: "interior",
    shotTag: "int_cockpit",
    keyframeVisions: [
      { tSec: 1.1, zone: "interior", shotTag: "int_cockpit", exactBadgeBg: "ИНТЕРИОР • КОКПИТ", confidence: 0.88 },
      { tSec: 4.8, zone: "interior", shotTag: "int_camera_screen", exactBadgeBg: "ИНТЕРИОР • 360° КАМЕРА", confidence: 0.92 },
      { tSec: 8.6, zone: "interior", shotTag: "int_hud", exactBadgeBg: "ИНТЕРИОР • HEAD-UP", confidence: 0.91 },
    ],
  });
  const extClipOnly = makeBaseClip(0, {
    filename: "ext_walk.mp4",
    duration: 4.0,
    trimEndSec: 4.0,
    zone: "exterior",
    shotTag: "ext_front_34",
  });

  const tlIntra = buildAllClipsTimeline({
    clips: [extClipOnly, multiFeatureSingleInteriorClip],
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 9.2,
    outroEnabled: false,
    speedRampsEnabled: true,
    voiceoverText: timedSegments.map((s) => s.text).join("\n\n"),
    timedSegments,
    wordTimings,
  });

  const seg360Intra = tlIntra.segments.find((s) => s.shotTag === "int_camera_screen");
  const segHudIntra = tlIntra.segments.find((s) => s.shotTag === "int_hud");
  assert.ok(seg360Intra, "Single walkaround clip must produce a subwindow segment tagged int_camera_screen");
  assert.ok(segHudIntra, "Single walkaround clip must produce a subwindow segment tagged int_hud");
  assert.ok(
    seg360Intra.startSec <= 4.8 && seg360Intra.endSec >= 4.8,
    `360° camera subwindow [${seg360Intra.startSec}, ${seg360Intra.endSec}] must bracket the t=4.8s 360° keyframe!`,
  );
  assert.ok(
    segHudIntra.startSec <= 8.6 && segHudIntra.endSec >= 8.6,
    `HUD subwindow [${segHudIntra.startSec}, ${segHudIntra.endSec}] must bracket the t=8.6s Head-Up keyframe!`,
  );
  assert.ok(seg360Intra.outStart < segHudIntra.outStart, "360° camera subwindow must play before HUD subwindow matching spoken order");

  // Verify buildListingAutoScript injects recognized 360° & HUD features into generated script
  const listingScript = buildListingAutoScript(null, "BMW X5 M50d", 64900, [
    extClipOnly,
    scrambledClips[0],
    scrambledClips[2],
  ]);
  assert.ok(
    listingScript.voiceoverText.includes("360-градусови камери") &&
      listingScript.voiceoverText.includes("Head-Up дисплей"),
    `Auto script must mention recognized 360° camera & HUD features, got: "${listingScript.voiceoverText}"`,
  );

  console.log("   ✔ Semantic frame recognition & exact spoken-timestamp placement (multi-clip + intra-clip subwindows) verified!");
}

// ============================================================================
// 2. COLD-START AT 0.00s + GAS REV WITH MULTI-POP CRACKLES + CLEANED AUDIO
// ============================================================================
function testColdStartAtZeroAndGasCracklesCleaner(): void {
  console.log("2. Testing Cold-Start at 0.00s, immediate Gas Rev preserving multi-pop exhaust crackles & transient-protected noise cleaner...");

  const sr = 48000;
  const durSec = 8.4;
  const totalSamples = Math.round(sr * durSec);
  const engineRaw = new Float32Array(totalSamples);

  // Deterministic PRNG so test is 100% repeatable
  let seed = 0x15a070;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff - 0.5;
  };

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sr;
    // Steady background wind/mic hiss floor (~0.026 peak)
    let sample = rand() * 0.048;

    // Cold-start starter crank (0.55..0.92s) + V8 ignition bark (0.92..1.75s)
    if (t >= 0.55 && t < 0.92) {
      const crankPulse = 0.5 + 0.5 * Math.sin(2 * Math.PI * 5.8 * (t - 0.55));
      sample += crankPulse * (0.16 * Math.sin(2 * Math.PI * 165 * t) + rand() * 0.14);
    } else if (t >= 0.92 && t < 1.85) {
      const env = Math.exp(-(t - 0.92) * 1.9);
      sample +=
        env *
        (0.55 * Math.sin(2 * Math.PI * 82 * t) +
          0.32 * Math.sin(2 * Math.PI * 164 * t) +
          0.18 * Math.sin(2 * Math.PI * 328 * t));
    } else if (t >= 1.85 && t < 4.7) {
      // Quiet V8 idle gap
      sample += 0.08 * Math.sin(2 * Math.PI * 52 * t) + 0.04 * Math.sin(2 * Math.PI * 104 * t);
    }

    // Aggressive Throttle Rev (4.7..6.0s, peaking at ~5.55s)
    if (t >= 4.7 && t < 6.05) {
      const u = (t - 4.7) / 1.35;
      const env = Math.sin(Math.PI * Math.pow(u, 0.72));
      const rpmHz = 85 + 215 * Math.sin(Math.PI * Math.min(1, u * 1.12));
      sample +=
        env *
        (0.62 * Math.sin(2 * Math.PI * rpmHz * t) +
          0.38 * Math.sin(2 * Math.PI * rpmHz * 2 * t) +
          0.26 * Math.sin(2 * Math.PI * rpmHz * 3.5 * t));
    }

    // 5 Discrete High-Crest Exhaust Overrun Crackles & Pops spaced ~245ms apart (6.18s .. 7.22s)!
    const crackleTimes = [6.18, 6.43, 6.67, 6.94, 7.18];
    for (const ct of crackleTimes) {
      const dt = t - ct;
      if (dt >= 0 && dt < 0.026) {
        const popEnv = Math.exp(-dt * 175);
        const popBurst =
          0.74 * Math.sin(2 * Math.PI * 2450 * dt) +
          0.52 * Math.sin(2 * Math.PI * 4150 * dt) +
          rand() * 0.45;
        sample += popEnv * popBurst;
      }
    }

    engineRaw[i] = Math.max(-0.98, Math.min(0.98, sample));
  }

  const analysis = analyzeEngineStartupAndRevs(engineRaw, sr);
  assert.equal(analysis.hasStartup, true, "Must detect Cold-Start ignition");
  assert.equal(analysis.hasThrottleRev, true, "Must detect Throttle/Gas rev");
  assert.ok(analysis.spliceStartupWindow, "Must build spliceStartupWindow across long idle gap");
  assert.ok(analysis.spliceRevWindow, "Must build spliceRevWindow across long idle gap");
  assert.ok(
    analysis.spliceRevWindow!.endSec >= 7.18,
    `Rev splice end (${analysis.spliceRevWindow!.endSec}s) MUST bridge 245ms inter-pop gaps and keep all 5 overrun crackles out to 7.18s!`,
  );

  // Single clip with REVERSED order (Rev first at 0.8..2.6s, Startup later at 5.2..6.8s) must be split & reordered so Startup is at 0.00s!
  const reversedSingleEngineClip = makeBaseClip(0, {
    filename: "single_rev_then_start.mp4",
    duration: 7.5,
    trimEndSec: 7.5,
    audioRole: "car_sound",
    engineEventRole: "startup_and_rev",
    engineSpliceStartupWindow: { startSec: 5.2, endSec: 6.8 },
    engineSpliceRevWindow: { startSec: 0.8, endSec: 2.8 },
  });
  const brollAfter = makeBaseClip(1, { filename: "broll.mp4", duration: 3.5, trimEndSec: 3.5 });
  const tlReversed = buildAllClipsTimeline({
    clips: [brollAfter, reversedSingleEngineClip],
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 3.0,
    outroEnabled: false,
    speedRampsEnabled: true,
  });

  assert.equal(tlReversed.segments[0].engineEventRole, "startup", "Segment 0 at 0.00s must be the split Startup window");
  assert.equal(tlReversed.segments[0].outStart, 0, "Cold-Start must begin at exact 0.00s");
  assert.equal(tlReversed.segments[0].startSec, 5.2, "Segment 0 must slice the 5.2..6.8s startup window");
  assert.equal(tlReversed.segments[1].engineEventRole, "rev", "Segment 1 immediately after must be the split Gas Rev + Crackles window");
  assert.equal(tlReversed.segments[1].startSec, 0.8, "Segment 1 must slice the 0.8..2.8s gas rev + crackles window");

  // Verify Transient-Protected Engine Audio Cleaner removes background hiss/wind while preserving >=98% of crackle peaks!
  const measureWindowRms = (buf: Float32Array, s0: number, s1: number): number => {
    const i0 = Math.round(s0 * sr);
    const i1 = Math.min(buf.length, Math.round(s1 * sr));
    let sumSq = 0;
    for (let i = i0; i < i1; i++) sumSq += buf[i] * buf[i];
    return Math.sqrt(sumSq / Math.max(1, i1 - i0));
  };
  const measurePeakInWindow = (buf: Float32Array, s0: number, s1: number): number => {
    const i0 = Math.round(s0 * sr);
    const i1 = Math.min(buf.length, Math.round(s1 * sr));
    let pk = 0;
    for (let i = i0; i < i1; i++) {
      const a = Math.abs(buf[i]);
      if (a > pk) pk = a;
    }
    return pk;
  };

  const rawWindRms = measureWindowRms(engineRaw, 0.05, 0.45);
  const rawCracklePeak = measurePeakInWindow(engineRaw, 6.17, 7.22);

  const cleaned = Float32Array.from(engineRaw);
  applyTransientProtectedEngineCleaner([cleaned], sr, DEFAULT_CAR_SOUND_CONFIG.noiseCleanup);

  const cleanWindRms = measureWindowRms(cleaned, 0.05, 0.45);
  const cleanCracklePeak = measurePeakInWindow(cleaned, 6.17, 7.22);
  const noiseDropDb = 20 * Math.log10(rawWindRms / Math.max(1e-7, cleanWindRms));
  const crackleRetention = cleanCracklePeak / Math.max(1e-7, rawCracklePeak);

  assert.ok(
    noiseDropDb >= 8.0,
    `Expected >= 8.0 dB steady background wind/hiss reduction at default noiseCleanup, got ${noiseDropDb.toFixed(2)} dB`,
  );
  assert.ok(
    crackleRetention >= 0.98,
    `Exhaust overrun crackle transient peaks must retain >= 98% amplitude, got ${(crackleRetention * 100).toFixed(1)}%`,
  );

  console.log(
    `   ✔ Cold-Start @ 0.00s -> Gas+Crackles verified! Wind/hiss cleaned by -${noiseDropDb.toFixed(1)} dB while retaining ${(crackleRetention * 100).toFixed(1)}% of crackle snap!`,
  );
}

// ============================================================================
// 3. CYRILLIC TYPOGRAPHY + ALWAYS-VISIBLE LEASING, MONTHLY & FINAL PRICE
// ============================================================================
function testCyrillicTypographyAndLeasingFinalPrices(): void {
  console.log("3. Testing Cyrillic typography, phonetic normalizer & always-visible Leasing + Monthly + Final Price...");

  // 3a. Phonetic normalizer: zero double "градусови градусови" & clean Head-Up Display Bg speech
  const normSpeech = normalizeBulgarianCarTextForStudioTts(
    "Разполага с 360-градусови камери, 360° изглед и Head-Up Display (HUD).",
  );
  assert.ok(!/градусови\s+градусови/iu.test(normSpeech), `Must NOT repeat 'градусови': "${normSpeech}"`);
  assert.ok(/триста и шестдесет градусови/iu.test(normSpeech), `Expected 'триста и шестдесет градусови' in "${normSpeech}"`);
  assert.ok(/хед ъп дисплей/iu.test(normSpeech), `Expected 'хед ъп дисплей' in "${normSpeech}"`);

  // 3b. Leasing & Final Price calculator across excl_vat, incl_vat, vat_exempt, and standard cars
  const quoteExclVat = calculateCarLeasingQuote({
    priceEur: 49900,
    priceText: "49 900 € Без ДДС",
    vatNote: "excl_vat",
  });
  assert.equal(quoteExclVat.finalPriceRoundedEur, 49900);
  assert.equal(quoteExclVat.finalPriceBadgeText, "КРАЙНА ЦЕНА: 49 900 € БЕЗ ДДС");
  assert.equal(quoteExclVat.netPriceSubText, "");
  assert.equal(quoteExclVat.downPaymentRoundedEur, 11976);
  assert.ok(quoteExclVat.monthlyValueText.includes("/ мес."));

  const quoteInclVat = calculateCarLeasingQuote({
    priceEur: 60000,
    priceText: "60 000 € с ДДС",
    vatNote: "incl_vat",
  });
  assert.equal(quoteInclVat.finalPriceBadgeText, "КРАЙНА ЦЕНА: 60 000 € С ДДС");
  assert.equal(quoteInclVat.netPriceSubText, "");

  const quoteStandard = calculateCarLeasingQuote({
    priceEur: 34900,
    priceText: "34 900 €",
  });
  assert.equal(quoteStandard.finalPriceBadgeText, "КРАЙНА ЦЕНА: 34 900 €");
  assert.equal(quoteStandard.downPaymentRoundedEur, 6980);

  // 3c. Pixel audit across Opening Hero Card, Middle 2-Row Compact Header, and Outro Card
  const testCar: any = {
    id: "rs6_test",
    title: "Audi RS6 Avant 4.0 TFSI quattro Matrix Head-Up 360",
    priceEur: 79900,
    priceText: "79 900 € Без ДДС",
    vatNote: "excl_vat",
  };

  // Hero Card (t = 1.4s)
  const heroC = createCanvas(W, H);
  const heroCtx = heroC.getContext("2d") as unknown as CanvasRenderingContext2D;
  drawBrandingOverlay(
    heroCtx,
    testCar,
    testCar.title,
    79900,
    { zone: "exterior", exactBadgeBg: "ЕКСТЕРИОР • ОТПРЕД" },
    1.4,
    22.0,
    false,
  );
  const heroRgba = (heroCtx as unknown as SKRSContext2D).getImageData(0, 0, W, H).data;
  assert.equal(
    countVisiblePixels(heroRgba, W, 0, 0, W - 1, TIKTOK_SAFE_ZONE.topSafeY - 1),
    0,
    "Hero HUD must never enter TikTok Top Search Bar",
  );
  assert.ok(
    countVisiblePixels(
      heroRgba,
      W,
      TIKTOK_SAFE_ZONE.leftSafeX,
      TIKTOK_SAFE_ZONE.topSafeY + 60,
      TIKTOK_SAFE_ZONE.headerRightSafeX,
      TIKTOK_SAFE_ZONE.topSafeY + 420,
    ) > 14_000,
    "Hero Card must render crisp Final Price pill + Net Price tag + full-width Leasing 20% & Monthly bar",
  );

  // Middle 2-Row Compact Floating Header (t = 10.0s on 22.0s video)
  const midC = createCanvas(W, H);
  const midCtx = midC.getContext("2d") as unknown as CanvasRenderingContext2D;
  drawBrandingOverlay(
    midCtx,
    testCar,
    testCar.title,
    79900,
    { zone: "interior", exactBadgeBg: "ИНТЕРИОР • 360° КАМЕРА" },
    10.0,
    22.0,
    false,
  );
  const midRgba = (midCtx as unknown as SKRSContext2D).getImageData(0, 0, W, H).data;
  assert.ok(
    countVisiblePixels(
      midRgba,
      W,
      TIKTOK_SAFE_ZONE.leftSafeX,
      TIKTOK_SAFE_ZONE.topSafeY,
      TIKTOK_SAFE_ZONE.headerRightSafeX,
      TIKTOK_SAFE_ZONE.topSafeY + 62,
    ) > 8_000,
    "Middle Header Row 1 must clearly show Large Car Name + Zone",
  );
  assert.ok(
    countVisiblePixels(
      midRgba,
      W,
      TIKTOK_SAFE_ZONE.leftSafeX,
      TIKTOK_SAFE_ZONE.topSafeY + 66,
      TIKTOK_SAFE_ZONE.headerRightSafeX,
      TIKTOK_SAFE_ZONE.topSafeY + 132,
    ) > 8_000,
    "Middle Header Row 2 must clearly show Large Final Price + Leasing 20% + Monthly Installment",
  );
  assert.equal(
    countVisiblePixels(midRgba, W, 0, TIKTOK_SAFE_ZONE.topSafeY + 140, W - 1, H - 1),
    0,
    "Middle Header must keep the rest of the frame 100% clear for the car",
  );

  // Outro Card
  const outroC = createCanvas(W, H);
  const outroCtx = outroC.getContext("2d") as unknown as CanvasRenderingContext2D;
  drawOutroCard(
    outroCtx,
    testCar,
    testCar.title,
    79900,
    "+359 899 123 456",
    "гр. Варна, Бизнес Парк, сгр. Б6",
    1.2,
    2.4,
  );
  const outroRgba = (outroCtx as unknown as SKRSContext2D).getImageData(0, 0, W, H).data;
  assert.ok(
    countVisiblePixels(outroRgba, W, 100, 760, 980, 1140) > 90_000,
    "Outro Card must render full Final Price pill + Leasing 20% & Monthly box",
  );

  // Kinetic Subtitle long-word dynamic font fitting (zero squishing, zero overflow outside lower safe zone!)
  const subC = createCanvas(W, H);
  const subCtx = subC.getContext("2d") as unknown as CanvasRenderingContext2D;
  const cues = buildSubtitleCueGroups([
    { text: "360-ГРАДУСОВИ", startSec: 5.0, endSec: 5.5 },
    { text: "КАМЕРИ", startSec: 5.5, endSec: 5.9 },
    { text: "HEAD-UP", startSec: 5.9, endSec: 6.3 },
  ]);
  drawEngineSoundBadge(subCtx, 5.2, 1.0, "ПОДАВАНЕ НА ГАЗ • CRACKLES", true);
  drawSubtitleAtTime(subCtx, cues, 5.2);
  const subRgba = (subCtx as unknown as SKRSContext2D).getImageData(0, 0, W, H).data;
  assert.equal(
    countVisiblePixels(
      subRgba,
      W,
      TIKTOK_SAFE_ZONE.lowerRightSafeX + 3,
      TIKTOK_SAFE_ZONE.lowerZoneStartY,
      W - 1,
      H - 1,
    ),
    0,
    "Subtitles must stay strictly clear of TikTok right action column",
  );

  console.log("   ✔ Crisp Cyrillic typography & always-visible Final Price + Leasing 20% + Monthly Installment verified!");
}

// ============================================================================
// 4. C2-SMOOTH SPEED RAMPS & LINEAR-LIGHT WHITE-POINT-NORMALIZED COLOR GRADING
// ============================================================================
function testC2SmoothSpeedRampsAndLinearLightColorGrading(): void {
  console.log("4. Testing C2-smooth quintic speed ramps (zero jerk) & linear-light white-point-normalized color grading...");

  // 4a. Numerical acceleration continuity check across all 3 speed-ramp styles
  for (const style of ["cinema_velocity", "hero_reveal", "gentle_settle"] as const) {
    const seg = {
      startSec: 0.4,
      endSec: 4.0,
      outStart: 0.0,
      outEnd: 3.2,
      speed: (4.0 - 0.4) / 3.2,
      speedRamp: style,
      hasHumanSpeech: false,
      audioRole: "broll" as const,
    };
    const outDur = seg.outEnd - seg.outStart;
    const N = 320;
    const dt = outDur / N;
    const srcTs: number[] = [];
    for (let i = 0; i <= N; i++) {
      srcTs.push(evaluateCinemaSpeedRamp(seg, i * dt).srcT);
    }

    assert.ok(Math.abs(srcTs[0] - seg.startSec) < 1e-6, `${style}: exact startSec`);
    assert.ok(Math.abs(srcTs[N] - seg.endSec) < 1e-6, `${style}: exact endSec`);

    // Verify strict monotonicity and bounded continuous finite-difference acceleration & jerk!
    let maxAccelStep = 0;
    let prevAccel: number | null = null;
    for (let i = 1; i < N; i++) {
      assert.ok(srcTs[i] > srcTs[i - 1], `${style}: strictly monotonic at step ${i}`);
      const accel = (srcTs[i + 1] - 2 * srcTs[i] + srcTs[i - 1]) / (dt * dt);
      if (prevAccel !== null) {
        const accelJump = Math.abs(accel - prevAccel);
        if (accelJump > maxAccelStep) maxAccelStep = accelJump;
      }
      prevAccel = accel;
    }
    // With C2-continuous velocity (C3 position), acceleration step across dt=0.01s is tiny (< 0.35),
    // whereas C1-kinked cosine had discontinuous acceleration jumps!
    assert.ok(
      maxAccelStep < 0.45,
      `Expected C2-smooth velocity with zero acceleration kink on ${style}, got maxAccelStep=${maxAccelStep.toFixed(4)}`,
    );
  }

  // 4b. Dynamic-range-aware computePerClipAutoMatch protects black & white cars
  const glossyBlackCarInSun = computePerClipAutoMatch({
    meanLuma: 76,
    p5Luma: 8,
    p95Luma: 226,
    warmthBias: 2,
  });
  assert.equal(
    glossyBlackCarInSun.autoExposureOffset,
    0,
    "Glossy black car with healthy p95=226 highlights must NOT receive exposure boost that washes black paint to grey",
  );

  const alpineWhiteCar = computePerClipAutoMatch({
    meanLuma: 182,
    p5Luma: 18,
    p95Luma: 242,
    warmthBias: -2,
  });
  assert.ok(
    Math.abs(alpineWhiteCar.autoExposureOffset) <= 0.03,
    `Alpine white car with anchored dark tires (p5=18) must not be globally darkened, got ${alpineWhiteCar.autoExposureOffset}`,
  );
  assert.ok(
    alpineWhiteCar.autoHighlightsRecover < 0,
    "Clipped specular highlights on white car (p95=242) must recover cleanly via autoHighlightsRecover",
  );

  // 4c. Linear-Light Color Grading Pixel Accuracy (applyColorGradeCpuFallback == WebGL shader 1:1)
  const patchW = 240;
  const patchH = 60;
  const srcC = createCanvas(patchW, patchH);
  const srcCtx = srcC.getContext("2d");

  // 6 test swatches across X: [0: Pure Black 0, 1: Dark Detail 24, 2: Mid-Grey 118, 3: Warm Skin 198/148/124, 4: Crimson Paint 215/36/46, 5: Pure White 255]
  const swatches: Array<[number, number, number]> = [
    [0, 0, 0],
    [24, 24, 24],
    [118, 118, 118],
    [198, 148, 124],
    [215, 36, 46],
    [255, 255, 255],
  ];
  swatches.forEach(([r, g, b], idx) => {
    srcCtx.fillStyle = `rgb(${r}, ${g}, ${b})`;
    srcCtx.fillRect(idx * 40, 0, 40, patchH);
  });

  const dstC = createCanvas(patchW, patchH);
  const dstCtx = dstC.getContext("2d");
  // Test center tone response (vignette=0 so outer swatch columns aren't darkened by elliptical corner vignette)
  const grade = resolveEffectiveColorGrade({
    ...DEFAULT_COLOR_GRADE_CONFIG,
    preset: "luxury_auto_cinema",
    vignetteOffset: -0.2,
  });
  assert.ok(COLOR_GRADE_PRESETS.luxury_auto_cinema);

  applyColorGradeCpuFallback(
    srcC as unknown as HTMLCanvasElement,
    dstCtx as unknown as CanvasRenderingContext2D,
    patchW,
    patchH,
    grade,
  );
  const gradedData = dstCtx.getImageData(0, 0, patchW, patchH).data;
  const sampleSwatch = (idx: number): [number, number, number] => {
    const px = idx * 40 + 20;
    const py = 30;
    const off = (py * patchW + px) * 4;
    return [gradedData[off], gradedData[off + 1], gradedData[off + 2]];
  };

  const [bR, bG, bB] = sampleSwatch(0);
  assert.ok(bR <= 2 && bG <= 2 && bB <= 2, `Pure black [0,0,0] must stay true black [<=2], got [${bR},${bG},${bB}]`);

  const [dR, dG, dB] = sampleSwatch(1);
  assert.ok(
    dR >= 19 && dG >= 19 && dB >= 19,
    `Dark tire/leather detail [24,24,24] must NOT be crushed to black, expected >=19, got [${dR},${dG},${dB}]`,
  );

  const [mR, mG, mB] = sampleSwatch(2);
  assert.ok(
    mR >= 112 && mR <= 128 && Math.abs(mR - mB) <= 5,
    `Mid-grey [118,118,118] must maintain balanced studio exposure, got [${mR},${mG},${mB}]`,
  );

  const [skR, skG, skB] = sampleSwatch(3);
  assert.ok(
    skR > skG && skG > skB && skR - skB <= 92,
    `Human skin tone [198,148,124] must stay natural without radioactive orange oversaturation, got [${skR},${skG},${skB}]`,
  );

  const [wR, wG, wB] = sampleSwatch(5);
  assert.ok(
    wR >= 250 && wG >= 250 && wB >= 250,
    `Pure white car paint [255,255,255] MUST stay crisp showroom white (>=250, NEVER 210 grey!), got [${wR},${wG},${wB}]`,
  );
  assert.ok(
    Math.max(wR, wG, wB) - Math.min(wR, wG, wB) <= 3,
    `Pure white car paint must stay neutral without yellow/blue cast, got [${wR},${wG},${wB}]`,
  );

  console.log(
    `   ✔ C2 speed ramps & linear-light color science verified! White=[${wR},${wG},${wB}], DarkDetail=[${dR},${dG},${dB}], Mid=[${mR},${mG},${mB}]`,
  );
}

// ============================================================================
// 5. REAL MULTI-CLIP 1080x1920 MP4 SERVER RENDER + FFPROBE + PNG EXTRACTION
// ============================================================================
async function writeMono48kWavFile(samples: Float32Array, wavPath: string): Promise<void> {
  const sr = 48000;
  const dataLen = samples.length * 2;
  const buf = Buffer.allocUnsafe(44 + dataLen);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataLen, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataLen, 40);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(s < 0 ? s * 32768 : s * 32767), 44 + i * 2);
  }
  await fs.writeFile(wavPath, buf);
}

async function createIllustratedTestClipMp4(params: {
  outPath: string;
  width: number;
  height: number;
  durationSec: number;
  drawScene: (ctx: SKRSContext2D, w: number, h: number) => void;
  audioSamples48k: Float32Array;
}): Promise<void> {
  const { outPath, width, height, durationSec, drawScene, audioSamples48k } = params;
  const pngPath = `${outPath}.scene.png`;
  const wavPath = `${outPath}.audio.wav`;

  const c = createCanvas(width, height);
  const ctx = c.getContext("2d");
  drawScene(ctx, width, height);
  await fs.writeFile(pngPath, c.toBuffer("image/png"));
  await writeMono48kWavFile(audioSamples48k, wavPath);

  try {
    // Animate subtle horizontal motion via zoompan/crop over a wider canvas or clean loop so motion & speed-ramp blending run on real textures
    await execFileAsync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-loop",
      "1",
      "-framerate",
      "30",
      "-t",
      durationSec.toFixed(2),
      "-i",
      pngPath,
      "-i",
      wavPath,
      "-vf",
      `scale=${Math.round(width * 1.12)}:${Math.round(height * 1.12)},crop=${width}:${height}:'(in_w-out_w)*(0.5+0.42*sin(2*PI*t/${durationSec.toFixed(2)}))':'(in_h-out_h)*0.5',format=yuv420p`,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-crf",
      "15",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-shortest",
      outPath,
    ]);
  } finally {
    await fs.unlink(pngPath).catch(() => {});
    await fs.unlink(wavPath).catch(() => {});
  }
}

async function testRealEndToEndMultiClip1080x1920Render(): Promise<void> {
  console.log("5. Rendering real 6-clip 1080x1920 H.264+AAC MP4 (Cold-Start -> Gas+Crackles -> Exterior -> Cockpit -> 360° Camera -> HUD -> Outro)...");

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_full_e2e_"));
  let jobId = "";

  try {
    const sr = 48000;
    const makeQuietRoomTone = (sec: number) => {
      const n = Math.round(sr * sec);
      const a = new Float32Array(n);
      for (let i = 0; i < n; i++) a[i] = Math.sin(i * 0.013) * 0.002;
      return a;
    };

    // Cold-Start audio (1.6s)
    const startAudio = new Float32Array(Math.round(sr * 1.8));
    for (let i = 0; i < startAudio.length; i++) {
      const t = i / sr;
      if (t < 0.38) {
        const crank = 0.5 + 0.5 * Math.sin(2 * Math.PI * 6 * t);
        startAudio[i] = crank * 0.24 * Math.sin(2 * Math.PI * 170 * t);
      } else {
        const env = Math.exp(-(t - 0.38) * 1.5);
        startAudio[i] =
          env * (0.62 * Math.sin(2 * Math.PI * 84 * t) + 0.32 * Math.sin(2 * Math.PI * 168 * t));
      }
    }

    // Throttle Gas Rev + 4 Exhaust Overrun Crackles audio (2.2s)
    const revAudio = new Float32Array(Math.round(sr * 2.3));
    for (let i = 0; i < revAudio.length; i++) {
      const t = i / sr;
      let s = 0;
      if (t < 1.15) {
        const u = t / 1.15;
        const env = Math.sin(Math.PI * Math.pow(u, 0.75));
        const hz = 92 + 210 * Math.sin(Math.PI * u);
        s += env * (0.64 * Math.sin(2 * Math.PI * hz * t) + 0.34 * Math.sin(2 * Math.PI * hz * 2 * t));
      }
      for (const ct of [1.26, 1.50, 1.74, 1.98]) {
        const dt = t - ct;
        if (dt >= 0 && dt < 0.025) {
          s += Math.exp(-dt * 170) * (0.78 * Math.sin(2 * Math.PI * 2600 * dt) + 0.48 * Math.sin(2 * Math.PI * 4400 * dt));
        }
      }
      revAudio[i] = Math.max(-0.96, Math.min(0.96, s));
    }

    // Create 6 distinct visual clips uploaded in SCRAMBLED order to prove semantic reordering in real MP4!
    // Slot 0: Head-Up Display (HUD)
    const pHud = path.join(tmpDir, "0_hud.mp4");
    await createIllustratedTestClipMp4({
      outPath: pHud,
      width: 1080,
      height: 1920,
      durationSec: 2.6,
      audioSamples48k: makeQuietRoomTone(2.6),
      drawScene: (ctx, w, h) => {
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, "#101b2d");
        g.addColorStop(0.55, "#17263c");
        g.addColorStop(1, "#0b0f17");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
        // Asphalt perspective road lines through windshield
        ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.moveTo(w * 0.44, h * 0.46);
        ctx.lineTo(w * 0.12, h * 0.78);
        ctx.moveTo(w * 0.56, h * 0.46);
        ctx.lineTo(w * 0.88, h * 0.78);
        ctx.stroke();
        // Glowing Cyan/Green Head-Up Display Projection Box on Windshield (center Y ~ 760..1080)
        ctx.strokeStyle = "rgba(52, 211, 153, 0.85)";
        ctx.lineWidth = 5;
        ctx.strokeRect(240, 740, 600, 320);
        ctx.fillStyle = "rgba(16, 185, 129, 0.14)";
        ctx.fillRect(240, 740, 600, 320);
        ctx.fillStyle = "#34d399";
        ctx.font = '900 112px "StudioSansBold", "Roboto", sans-serif';
        ctx.textAlign = "center";
        ctx.fillText("94 km/h", w / 2, 890);
        ctx.fillStyle = "#38bdf8";
        ctx.font = '800 42px "StudioSansBold", "Roboto", sans-serif';
        ctx.fillText("HEAD-UP DISPLAY • NAVI 250m", w / 2, 995);
        // Lower dashboard cowl
        ctx.fillStyle = "#111622";
        ctx.fillRect(0, 1240, w, h - 1240);
      },
    });

    // Slot 1: Exhaust Gas Rev + Crackles
    const pRev = path.join(tmpDir, "1_rev_crackles.mp4");
    await createIllustratedTestClipMp4({
      outPath: pRev,
      width: 1080,
      height: 1920,
      durationSec: 2.3,
      audioSamples48k: revAudio,
      drawScene: (ctx, w, h) => {
        ctx.fillStyle = "#161c28";
        ctx.fillRect(0, 0, w, h);
        // Rear diffuser & twin RS oval exhaust tips
        ctx.fillStyle = "#f8fafc";
        ctx.fillRect(90, 560, 900, 420); // Alpine White rear bumper!
        ctx.fillStyle = "#1e2430";
        ctx.fillRect(110, 960, 860, 250);
        ctx.strokeStyle = "#cbd5e1";
        ctx.lineWidth = 16;
        ctx.beginPath();
        ctx.ellipse(290, 1085, 105, 62, 0, 0, Math.PI * 2);
        ctx.ellipse(790, 1085, 105, 62, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#ef4444";
        ctx.fillRect(130, 650, 290, 56);
        ctx.fillRect(660, 650, 290, 56);
      },
    });

    // Slot 2: 360° Bird's-Eye Surround Camera Screen
    const p360 = path.join(tmpDir, "2_cam360.mp4");
    await createIllustratedTestClipMp4({
      outPath: p360,
      width: 1080,
      height: 1920,
      durationSec: 2.6,
      audioSamples48k: makeQuietRoomTone(2.6),
      drawScene: (ctx, w, h) => {
        ctx.fillStyle = "#121620";
        ctx.fillRect(0, 0, w, h);
        // Center Infotainment Bezel (Y = 640..1180)
        ctx.fillStyle = "#0b1320";
        ctx.strokeStyle = "#475569";
        ctx.lineWidth = 10;
        ctx.fillRect(95, 640, 890, 520);
        ctx.strokeRect(95, 640, 890, 520);
        // Left pane: Bird's-eye top-down 360° car + green/yellow parking grid
        ctx.fillStyle = "#1e293b";
        ctx.fillRect(115, 665, 360, 470);
        ctx.strokeStyle = "#22c55e";
        ctx.lineWidth = 5;
        ctx.strokeRect(185, 730, 220, 340);
        ctx.fillStyle = "#f8fafc";
        ctx.fillRect(235, 790, 120, 220); // Top-down white car icon
        // Right pane: Reversing camera with yellow trajectory lines
        ctx.fillStyle = "#334155";
        ctx.fillRect(495, 665, 470, 470);
        ctx.strokeStyle = "#facc15";
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.moveTo(610, 1110);
        ctx.lineTo(665, 830);
        ctx.moveTo(855, 1110);
        ctx.lineTo(795, 830);
        ctx.stroke();
        ctx.fillStyle = "#38bdf8";
        ctx.font = '900 38px "StudioSansBold", "Roboto", sans-serif';
        ctx.textAlign = "center";
        ctx.fillText("360° КАМЕРИ • SURROUND VIEW", 730, 740);
      },
    });

    // Slot 3: Exterior Showroom Alpine White + Glossy Black Car (tests real FFmpeg color grading accuracy!)
    const pExt = path.join(tmpDir, "3_exterior_white.mp4");
    await createIllustratedTestClipMp4({
      outPath: pExt,
      width: 1080,
      height: 1920,
      durationSec: 2.8,
      audioSamples48k: makeQuietRoomTone(2.8),
      drawScene: (ctx, w, h) => {
        const sky = ctx.createLinearGradient(0, 0, 0, h * 0.58);
        sky.addColorStop(0, "#1d4ed8");
        sky.addColorStop(1, "#93c5fd");
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h * 0.58);
        ctx.fillStyle = "#334155";
        ctx.fillRect(0, h * 0.58, w, h * 0.42);
        // Pure White Car Hood/Body (RGB 252,252,253) + Deep Charcoal Grille (RGB 26,28,34)
        ctx.fillStyle = "#fcfcfd";
        ctx.fillRect(130, 720, 820, 380);
        ctx.fillStyle = "#1a1c22";
        ctx.fillRect(270, 840, 540, 210);
        // Matrix LED Headlights
        ctx.fillStyle = "#e0f2fe";
        ctx.fillRect(150, 790, 105, 52);
        ctx.fillRect(825, 790, 105, 52);
      },
    });

    // Slot 4: Cold-Start Ignition Clip (MUST be moved to 0.00s!)
    const pStart = path.join(tmpDir, "4_cold_start.mp4");
    await createIllustratedTestClipMp4({
      outPath: pStart,
      width: 1080,
      height: 1920,
      durationSec: 1.8,
      audioSamples48k: startAudio,
      drawScene: (ctx, w, h) => {
        ctx.fillStyle = "#0f141f";
        ctx.fillRect(0, 0, w, h);
        // Red START ENGINE STOP button + tachometer needle
        ctx.beginPath();
        ctx.arc(w / 2, 920, 195, 0, Math.PI * 2);
        ctx.fillStyle = "#b91c1c";
        ctx.fill();
        ctx.lineWidth = 16;
        ctx.strokeStyle = "#e2e8f0";
        ctx.stroke();
        ctx.fillStyle = "#ffffff";
        ctx.font = '900 54px "StudioSansBold", "Roboto", sans-serif';
        ctx.textAlign = "center";
        ctx.fillText("START", w / 2, 905);
        ctx.fillText("ENGINE", w / 2, 970);
      },
    });

    // Slot 5: Interior Leather Cockpit & Steering Wheel
    const pCockpit = path.join(tmpDir, "5_cockpit.mp4");
    await createIllustratedTestClipMp4({
      outPath: pCockpit,
      width: 1080,
      height: 1920,
      durationSec: 2.6,
      audioSamples48k: makeQuietRoomTone(2.6),
      drawScene: (ctx, w, h) => {
        ctx.fillStyle = "#181c26";
        ctx.fillRect(0, 0, w, h);
        // Leather quilted seats & sport steering wheel ring
        ctx.fillStyle = "#292524";
        ctx.fillRect(90, 680, 900, 540);
        ctx.strokeStyle = "#e2e8f0";
        ctx.lineWidth = 28;
        ctx.beginPath();
        ctx.arc(380, 920, 175, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#38bdf8";
        ctx.fillRect(620, 780, 310, 160);
      },
    });

    const clipsMeta: ClipOpticalSummary[] = [
      makeBaseClip(0, {
        filename: "0_hud.mp4",
        width: 1080,
        height: 1920,
        orientation: "vertical",
        duration: 2.6,
        trimEndSec: 2.6,
        zone: "interior",
        shotTag: "int_hud",
        exactBadgeBg: "ИНТЕРИОР • HEAD-UP",
      }),
      makeBaseClip(1, {
        filename: "1_rev_crackles.mp4",
        width: 1080,
        height: 1920,
        orientation: "vertical",
        duration: 2.3,
        trimEndSec: 2.3,
        zone: "exterior",
        shotTag: "ext_exhaust",
        exactBadgeBg: "ЕКСТЕРИОР • АУСПУХ",
        audioRole: "car_sound",
        engineEventRole: "rev",
        optimalStartSec: 0,
        optimalEndSec: 2.15,
      }),
      makeBaseClip(2, {
        filename: "2_cam360.mp4",
        width: 1080,
        height: 1920,
        orientation: "vertical",
        duration: 2.6,
        trimEndSec: 2.6,
        zone: "interior",
        shotTag: "int_camera_screen",
        exactBadgeBg: "ИНТЕРИОР • 360° КАМЕРА",
      }),
      makeBaseClip(3, {
        filename: "3_exterior_white.mp4",
        width: 1080,
        height: 1920,
        orientation: "vertical",
        duration: 2.8,
        trimEndSec: 2.8,
        zone: "exterior",
        shotTag: "ext_front_34",
        exactBadgeBg: "ЕКСТЕРИОР • ОТПРЕД",
      }),
      makeBaseClip(4, {
        filename: "4_cold_start.mp4",
        width: 1080,
        height: 1920,
        orientation: "vertical",
        duration: 1.8,
        trimEndSec: 1.8,
        zone: "exterior",
        shotTag: "ext_engine",
        exactBadgeBg: "ЕКСТЕРИОР • СТАРТ",
        audioRole: "car_sound",
        engineEventRole: "startup",
        optimalStartSec: 0,
        optimalEndSec: 1.65,
      }),
      makeBaseClip(5, {
        filename: "5_cockpit.mp4",
        width: 1080,
        height: 1920,
        orientation: "vertical",
        duration: 2.6,
        trimEndSec: 2.6,
        zone: "interior",
        shotTag: "int_cockpit",
        exactBadgeBg: "ИНТЕРИОР • КОКПИТ",
      }),
    ];

    const voiceoverScript = [
      "Погледнете този Audi RS6 Avant в Автокъща ИС АУТО Варна със спортен екстериор и Matrix фарове.",
      "В интериора разполагате с мултифункционален кожен волан, 360-градусови камери и Head-Up дисплей.",
    ].join("\n\n");

    const created = await createDetachedServerClipRenderJob({
      clipsMeta,
      selectedCarId: "test_rs6_excl_vat",
      selectedCarSnapshot: {
        id: "test_rs6_excl_vat",
        title: "Audi RS6 Avant 4.0 TFSI quattro",
        priceEur: 79900,
        priceText: "79 900 € Без ДДС",
        vatNote: "excl_vat",
      },
      customTitle: "Audi RS6 Avant 4.0 TFSI quattro",
      customPriceEur: 79900,
      colorGrade: DEFAULT_COLOR_GRADE_CONFIG,
      voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
      voiceoverText: voiceoverScript,
      socialCaption: "🔥 Audi RS6 Avant 4.0 TFSI quattro",
      hashtags: ["#isauto", "#varna", "#audirs6"],
      carSoundConfig: {
        ...DEFAULT_CAR_SOUND_CONFIG,
        enabled: false, // Uses clip_4 (Cold-Start) at 0.00s + clip_1 (Gas+Crackles) right after!
      },
      brandingEnabled: true,
      zoneIndicatorEnabled: true,
      subtitlesEnabled: true,
      outroEnabled: true,
      speedRampsEnabled: true,
      halalSfxEnabled: true,
      targetFps: 30,
      dealerPhone: "+359 899 123 456",
      dealerAddress: "гр. Варна, Бизнес Парк, сгр. Б6",
    });
    jobId = created.jobId;

    const slotFiles = [pHud, pRev, p360, pExt, pStart, pCockpit];
    for (let i = 0; i < slotFiles.length; i++) {
      const bytes = await fs.readFile(slotFiles[i]);
      await storeServerClipRenderMediaSlot({
        jobId,
        slot: `clip_${i}`,
        bytes,
        filenameHint: path.basename(slotFiles[i]),
      });
    }

    startDetachedServerClipRenderJob({ jobId });

    let finalJob = await getServerClipRenderJobById(jobId);
    const deadline = Date.now() + 260_000;
    while (
      finalJob &&
      finalJob.status !== "completed" &&
      finalJob.status !== "failed" &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 350));
      finalJob = await getServerClipRenderJobById(jobId);
    }

    assert.ok(finalJob, "Server render job must exist");
    assert.equal(
      finalJob.status,
      "completed",
      `Expected completed MP4 render, got ${finalJob.status} (${finalJob.progress}% ${finalJob.stageMessage}): ${finalJob.error || ""}`,
    );
    assert.ok(finalJob.videoFilePath, "Rendered MP4 file path must be present");

    // Probe rendered MP4 streams
    const { stdout: probeOut } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration,size:stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels",
      "-of",
      "json",
      finalJob.videoFilePath!,
    ]);
    const probe = JSON.parse(probeOut);
    const vStream = (probe.streams || []).find((s: any) => s.codec_type === "video");
    const aStream = (probe.streams || []).find((s: any) => s.codec_type === "audio");

    assert.ok(vStream, "Output MP4 must contain H.264 video stream");
    assert.equal(vStream.codec_name, "h264");
    assert.equal(vStream.width, 1080);
    assert.equal(vStream.height, 1920);
    assert.equal(vStream.r_frame_rate, "30/1");

    assert.ok(aStream, "Output MP4 must contain 48kHz stereo AAC audio stream");
    assert.equal(aStream.codec_name, "aac");
    assert.equal(Number(aStream.sample_rate), 48000);
    assert.equal(Number(aStream.channels), 2);

    // Decode rendered MP4 audio track & verify Cold-Start energy at 0.0..1.6s AND Crackles energy at 1.7..3.7s!
    const renderedPcmPath = path.join(tmpDir, "rendered_audio.f32");
    await execFileAsync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-i",
      finalJob.videoFilePath!,
      "-f",
      "f32le",
      "-ac",
      "1",
      "-ar",
      "48000",
      renderedPcmPath,
    ]);
    const pcmBytes = await fs.readFile(renderedPcmPath);
    const renderedPcm = new Float32Array(
      pcmBytes.buffer.slice(pcmBytes.byteOffset, pcmBytes.byteOffset + pcmBytes.byteLength),
    );
    let startupPeak = 0;
    for (let i = 0; i < Math.min(renderedPcm.length, Math.round(1.5 * 48000)); i++) {
      const a = Math.abs(renderedPcm[i]);
      if (a > startupPeak) startupPeak = a;
    }
    let revCracklePeak = 0;
    for (
      let i = Math.round(1.7 * 48000);
      i < Math.min(renderedPcm.length, Math.round(3.7 * 48000));
      i++
    ) {
      const a = Math.abs(renderedPcm[i]);
      if (a > revCracklePeak) revCracklePeak = a;
    }
    assert.ok(startupPeak > 0.12, `Rendered MP4 must play Cold-Start right from 0.00s, got peak=${startupPeak.toFixed(3)}`);
    assert.ok(revCracklePeak > 0.15, `Rendered MP4 must play Gas Rev + Crackles right after Cold-Start, got peak=${revCracklePeak.toFixed(3)}`);

    // Extract 6 key PNG frames across all phases for visual & pixel verification!
    const actualTotalDur = Number(finalJob.durationSec || probe.format?.duration || 16.0);
    const actualBodyDur = Math.max(8.0, actualTotalDur - 2.4);
    const inferredTtsDur = Math.max(0, actualBodyDur - 3.8 - 0.42);
    const expectedTl = buildAllClipsTimeline({
      clips: clipsMeta,
      voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
      carSoundConfig: { ...DEFAULT_CAR_SOUND_CONFIG, enabled: false },
      ttsDurationSec: inferredTtsDur,
      outroEnabled: true,
      speedRampsEnabled: true,
      voiceoverText: voiceoverScript,
    });

    const inspectDir = process.env.SAVE_INSPECT_DIR || path.join(tmpDir, "frames");
    await fs.mkdir(inspectDir, { recursive: true });

    const segStart = expectedTl.segments[0];
    const segRev = expectedTl.segments[1];
    const segExt = expectedTl.segments.find((s) => s.clipIndex === 3 && !s.isContinuationCut)!;
    const seg360 = expectedTl.segments.find((s) => s.clipIndex === 2 && !s.isContinuationCut)!;
    const segHud = expectedTl.segments.find((s) => s.clipIndex === 0 && !s.isContinuationCut)!;

    assert.equal(segStart.clipIndex, 4, "Real MP4 Seg 0 must be Cold-Start");
    assert.equal(segRev.clipIndex, 1, "Real MP4 Seg 1 must be Gas Rev + Crackles");
    assert.ok(segExt.outStart < seg360.outStart, "Exterior must precede 360° Camera");
    assert.ok(seg360.outStart < segHud.outStart, "360° Camera must precede Head-Up Display");

    const samplePoints = [
      { name: "frame_01_cold_start_hero.png", t: (segStart.outStart + segStart.outEnd) * 0.5 },
      { name: "frame_02_gas_crackles.png", t: (segRev.outStart + segRev.outEnd) * 0.5 },
      { name: "frame_03_exterior_white_car.png", t: (segExt.outStart + segExt.outEnd) * 0.5 },
      { name: "frame_03b_middle_compact_2row_hud.png", t: Math.min(actualBodyDur - 5.2, Math.max(6.2, actualBodyDur * 0.5)) },
      { name: "frame_04_interior_360_camera.png", t: (seg360.outStart + seg360.outEnd) * 0.5 },
      { name: "frame_05_interior_head_up_hud.png", t: (segHud.outStart + segHud.outEnd) * 0.5 },
      { name: "frame_06_outro_leasing_final_price.png", t: Math.max(0.5, actualTotalDur - 1.2) },
    ];

    for (const sp of samplePoints) {
      const outPng = path.join(inspectDir, sp.name);
      await execFileAsync("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-ss",
        sp.t.toFixed(2),
        "-i",
        finalJob.videoFilePath!,
        "-frames:v",
        "1",
        outPng,
      ]);
      const st = await fs.stat(outPng);
      assert.ok(st.size > 15_000, `Extracted frame ${sp.name} at t=${sp.t.toFixed(2)}s must be non-blank (${st.size} bytes)`);
    }

    console.log(
      `   ✔ Real 6-clip 1080x1920 MP4 rendered (${expectedTl.totalDurationSec.toFixed(2)}s), Cold-Start + Crackles audio & all 6 visual phase PNGs verified!`,
    );
  } finally {
    if (jobId) {
      await deleteJob(jobId).catch(() => {});
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function runAll(): Promise<void> {
  console.log("═══════════════════════════════════════════════════════════════════════════");
  console.log(" IS AUTO VARNA — FULL VISION, ENGINE CRACKLES, HUD, SPEED-RAMP & COLOR SUITE");
  console.log("═══════════════════════════════════════════════════════════════════════════");
  testSemanticFrameRecognitionAndVoiceoverPlacement();
  testColdStartAtZeroAndGasCracklesCleaner();
  testCyrillicTypographyAndLeasingFinalPrices();
  testC2SmoothSpeedRampsAndLinearLightColorGrading();
  await testRealEndToEndMultiClip1080x1920Render();
  console.log("═══════════════════════════════════════════════════════════════════════════");
  console.log(" ✅ ALL 5 END-TO-END RENDER, VISION, AUDIO, TYPOGRAPHY & COLOR SUITES PASSED!");
  console.log("═══════════════════════════════════════════════════════════════════════════");
}

runAll().catch((err) => {
  console.error("❌ FULL VIDEO SUITE FAILED:", err);
  process.exit(1);
});
