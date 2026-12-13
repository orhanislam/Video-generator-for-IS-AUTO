import assert from "node:assert/strict";
import {
  buildAllClipsTimeline,
  buildExpandedAudioShotsFromClipTimeline,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine.js";
import {
  analyzeVideoAtmosphereForAudio,
  buildHalalAudioPreviewWav,
  buildHalalSfxCuesFromShots,
  stampHalalFoleySfx,
  synthesizeHalalStudioAtmosphereStereo,
  type HalalSfxKind,
  type TimelineShotForAudio,
} from "../../shared/halal-natural-audio.js";

function computeRms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function computeHighFreqDiffRms(buf: Float32Array): number {
  if (buf.length < 2) return 0;
  let sum = 0;
  for (let i = 1; i < buf.length; i++) {
    const d = buf[i] - buf[i - 1];
    sum += d * d;
  }
  return Math.sqrt(sum / (buf.length - 1));
}

function makeDummyClip(overrides: Partial<ClipOpticalSummary> & { clipIndex: number }): ClipOpticalSummary {
  const { clipIndex, ...rest } = overrides;
  return {
    clipIndex,
    clipId: `clip_${clipIndex}`,
    filename: rest.filename || `clip_${clipIndex}.mp4`,
    duration: overrides.duration ?? 4.0,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: overrides.meanLuma ?? 138,
    stdLuma: 44,
    p5Luma: 18,
    p95Luma: 232,
    meanSaturation: overrides.meanSaturation ?? 58,
    warmthBias: overrides.warmthBias ?? 4,
    sharpnessScore: 28,
    subjectCenterX: 0.5,
    subjectCenterY: 0.52,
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
    peakAudioDb: -18,
    audioRole: "broll",
    included: true,
    trimStartSec: 0,
    trimEndSec: overrides.duration ?? 4.0,
    zone: rest.zone ?? "exterior",
    shotTag: rest.shotTag ?? "ext_front_34",
    ...rest,
  };
}

async function runTests() {
  // 1. Automatic Atmosphere Selection from Visual Frames & Color Grade
  const sunnyAtmos = analyzeVideoAtmosphereForAudio({
    requestedMode: "auto",
    clips: [
      makeDummyClip({ clipIndex: 0, zone: "exterior", meanLuma: 148, meanSaturation: 64, warmthBias: 5 }),
      makeDummyClip({ clipIndex: 1, zone: "interior", meanLuma: 96, meanSaturation: 36, warmthBias: 1 }),
    ],
    colorGradePreset: "luxury_auto_cinema",
  });
  assert.equal(sunnyAtmos.resolvedExteriorMode, "outdoor_breeze");
  assert.equal(sunnyAtmos.tone, "bright_daylight");
  assert.equal(sunnyAtmos.dynamicZoneCrossfade, true);

  const goldenAtmos = analyzeVideoAtmosphereForAudio({
    requestedMode: "auto",
    clips: [
      makeDummyClip({ clipIndex: 0, zone: "exterior", meanLuma: 142, warmthBias: 16 }),
    ],
    colorGradePreset: "golden_sunset_warm",
  });
  assert.equal(goldenAtmos.resolvedExteriorMode, "outdoor_breeze");
  assert.equal(goldenAtmos.tone, "golden_warm");

  const rainyAtmos = analyzeVideoAtmosphereForAudio({
    requestedMode: "auto",
    clips: [
      makeDummyClip({ clipIndex: 0, zone: "exterior", meanLuma: 104, meanSaturation: 34, warmthBias: -13 }),
      makeDummyClip({ clipIndex: 1, zone: "interior", meanLuma: 88, meanSaturation: 30, warmthBias: -8 }),
    ],
  });
  assert.equal(rainyAtmos.resolvedExteriorMode, "gentle_rain");
  assert.equal(rainyAtmos.tone, "cool_overcast_rain");
  assert.equal(rainyAtmos.dynamicZoneCrossfade, true);

  const stealthStudioAtmos = analyzeVideoAtmosphereForAudio({
    requestedMode: "auto",
    clips: [
      makeDummyClip({ clipIndex: 0, zone: "exterior", meanLuma: 72, meanSaturation: 42, warmthBias: -2 }),
    ],
    colorGradePreset: "dark_matte_stealth",
  });
  assert.equal(stealthStudioAtmos.resolvedExteriorMode, "cabin_air");
  assert.equal(stealthStudioAtmos.tone, "stealth_moody");

  const allInteriorAtmos = analyzeVideoAtmosphereForAudio({
    requestedMode: "auto",
    clips: [
      makeDummyClip({ clipIndex: 0, zone: "interior", shotTag: "int_cockpit" }),
      makeDummyClip({ clipIndex: 1, zone: "interior", shotTag: "int_front_seats" }),
      makeDummyClip({ clipIndex: 2, zone: "interior", shotTag: "int_rear_seats" }),
      makeDummyClip({ clipIndex: 3, zone: "exterior", shotTag: "ext_front_34" }),
    ],
  });
  assert.equal(allInteriorAtmos.resolvedExteriorMode, "cabin_air");
  console.log("✔ Test 1 passed: Automatic background noise & tone selection matches sunny, golden, rainy, stealth, and cabin frames");

  // 2. Frame- & Shot-Tag-Specific SFX Selection + Engine Intro Coordination
  const detailedShots: TimelineShotForAudio[] = [
    { zone: "exterior", startSec: 0, endSec: 2.2, shotTag: "ext_front_34" },
    {
      zone: "exterior",
      startSec: 2.2,
      endSec: 4.1,
      shotTag: "ext_wheel",
      transitionIn: "whip_zoom",
      speedRamp: "cinema_velocity",
    },
    { zone: "interior", startSec: 4.1, endSec: 6.0, shotTag: "int_cockpit" },
    { zone: "interior", startSec: 6.0, endSec: 7.9, shotTag: "int_screen_console" },
    { zone: "interior", startSec: 7.9, endSec: 9.8, shotTag: "int_front_seats" },
    { zone: "exterior", startSec: 9.8, endSec: 11.6, shotTag: "ext_rear" },
    { zone: "interior", startSec: 11.6, endSec: 13.5, shotTag: "int_trunk" },
  ];

  const cuesNoEngine = buildHalalSfxCuesFromShots(detailedShots, 15.9, {
    outroStartSec: 13.5,
  });
  assert.equal(cuesNoEngine[0].kind, "intro_shutter", "Expected opening intro_shutter when no engine intro plays");
  assert.ok(cuesNoEngine.some((c) => c.kind === "whip_air_whoosh"), "Expected whip_air_whoosh on whip_zoom speed-ramp cut");
  assert.ok(cuesNoEngine.some((c) => c.kind === "car_door_close"), "Expected car_door_close entering cabin");
  assert.ok(cuesNoEngine.some((c) => c.kind === "latch_click"), "Expected latch_click on multimedia screen cut");
  assert.ok(cuesNoEngine.some((c) => c.kind === "leather_brush"), "Expected leather_brush on leather seats cut");
  assert.ok(cuesNoEngine.some((c) => c.kind === "trunk_hatch_close"), "Expected trunk_hatch_close entering trunk");

  // With Engine Startup/Gas Rev at 0.0..4.0s: intro_shutter at 0.03s must be suppressed so cold start is 100% pure!
  const cuesWithEngine = buildHalalSfxCuesFromShots(detailedShots, 15.9, {
    engineWindows: [{ startSec: 0, endSec: 3.9 }],
    outroStartSec: 13.5,
  });
  assert.ok(
    !cuesWithEngine.some((c) => c.kind === "intro_shutter" && c.timeSec < 0.2),
    "intro_shutter must be suppressed when car engine cold-start plays at 0.0s",
  );
  const whipDuringEngine = cuesWithEngine.find((c) => c.kind === "whip_air_whoosh");
  assert.ok(
    whipDuringEngine && (whipDuringEngine.gainScale ?? 1) <= 0.3,
    "SFX occurring inside solo engine rev window must be attenuated so exhaust roar stays pure",
  );
  console.log("✔ Test 2 passed: Shot-tag-matched SFX selection (shutter, whip air, door, latch, leather, trunk) & engine startup coordination verified");

  // 3. Single-Clip Continuous Walkaround Expansion (1 clip moving Exterior -> Interior!)
  const walkaroundClip = makeDummyClip({
    clipIndex: 0,
    duration: 7.2,
    trimStartSec: 0,
    trimEndSec: 7.2,
    zone: "exterior",
    shotTag: "ext_front_34",
    isMixedWalkaround: true,
    walkaroundTransitionSec: 3.4,
    keyframeVisions: [
      { tSec: 0.6, zone: "exterior", shotTag: "ext_front_34", exactBadgeBg: "ЕКСТЕРИОР", confidence: 0.91 },
      { tSec: 4.1, zone: "interior", shotTag: "int_cockpit", exactBadgeBg: "ИНТЕРИОР • КОКПИТ", confidence: 0.93 },
      { tSec: 6.2, zone: "interior", shotTag: "int_screen_console", exactBadgeBg: "ИНТЕРИОР • ЕКРАН", confidence: 0.89 },
    ],
  });
  const singleTimeline = buildAllClipsTimeline({
    clips: [walkaroundClip],
    voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, mode: "human_only", aiVoiceChoice: "none" },
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 0,
    outroEnabled: false,
    speedRampsEnabled: true,
  });
  assert.equal(singleTimeline.segments.length, 1);

  const expandedWalkaround = buildExpandedAudioShotsFromClipTimeline(singleTimeline, [walkaroundClip]);
  assert.ok(expandedWalkaround.length >= 2, `Expected single walkaround clip to expand into >=2 audio sub-shots, got ${expandedWalkaround.length}`);
  assert.equal(expandedWalkaround[0].zone, "exterior");
  assert.ok(expandedWalkaround.some((s) => s.zone === "interior"));

  const walkaroundCues = buildHalalSfxCuesFromShots(expandedWalkaround, singleTimeline.totalDurationSec);
  assert.ok(
    walkaroundCues.some((c) => c.kind === "car_door_close"),
    "Single-clip walkaround (Exterior -> Interior) must trigger car_door_close foley at walkaround transition!",
  );
  console.log("✔ Test 3 passed: Single-clip continuous walkaround accurately splits across Cinema Speed Ramps and fires car_door_close");

  // 4. Stereo Mid/Side Synthesis, Exterior <-> Interior Cabin Insulation, Engine/Voice Ducking & Mono Compatibility
  const sr = 48000;
  const durSec = 9.0;
  const totalSamples = sr * durSec;
  const zoneShots: TimelineShotForAudio[] = [
    { zone: "exterior", startSec: 0, endSec: 3.0, shotTag: "ext_front_34" },
    { zone: "interior", startSec: 3.0, endSec: 6.0, shotTag: "int_cockpit" },
    { zone: "exterior", startSec: 6.0, endSec: 9.0, shotTag: "ext_rear" },
  ];

  // Voice speaks from 6.5s..7.8s; Engine roars from 0.2s..1.6s
  const voiceRef = new Float32Array(totalSamples);
  for (let i = Math.round(6.5 * sr); i < Math.round(7.8 * sr); i++) {
    voiceRef[i] = 0.22 * ((i % 97) / 48.5 - 1);
  }

  const rainPlan = analyzeVideoAtmosphereForAudio({
    requestedMode: "gentle_rain",
    dynamicZoneCrossfade: true,
    shots: zoneShots,
  });

  const stereo = synthesizeHalalStudioAtmosphereStereo({
    totalSamples,
    sampleRate: sr,
    shots: zoneShots,
    atmosphere: rainPlan,
    sfxEnabled: false, // test pure ambience physics first
    level: "medium",
    voiceReferencePcm: voiceRef,
    engineWindows: [{ startSec: 0.2, endSec: 1.6 }],
  });

  assert.equal(stereo.hasOutput, true);
  assert.equal(stereo.left.length, totalSamples);
  assert.equal(stereo.right.length, totalSamples);

  // Verify Exterior open rain (2.0..2.7s) vs Interior insulated cabin rain (4.0..5.2s):
  // Inside the closed car cabin, high-frequency rain splash must be physically muffled!
  const extRainSlice = stereo.left.subarray(Math.round(2.0 * sr), Math.round(2.7 * sr));
  const intCabinSlice = stereo.left.subarray(Math.round(4.0 * sr), Math.round(5.2 * sr));
  const extHf = computeHighFreqDiffRms(extRainSlice);
  const intHf = computeHighFreqDiffRms(intCabinSlice);
  assert.ok(
    intHf < extHf * 0.55,
    `Interior cabin glass must muffle high-frequency outdoor rain (intHf=${intHf.toFixed(5)} vs extHf=${extHf.toFixed(5)})`,
  );

  // Verify Engine Ducking (0.6..1.3s inside engine rev vs 2.0..2.7s open pause)
  const duringEngineRms = computeRms(stereo.left.subarray(Math.round(0.6 * sr), Math.round(1.3 * sr)));
  const openExteriorRms = computeRms(extRainSlice);
  assert.ok(
    duringEngineRms < openExteriorRms * 0.4,
    `Background noise must duck cleanly during solo engine rev (${duringEngineRms.toFixed(5)} vs ${openExteriorRms.toFixed(5)})`,
  );

  // Verify Voice Ducking (6.8..7.5s during speech vs 8.2..8.7s post-speech pause)
  const duringVoiceRms = computeRms(stereo.left.subarray(Math.round(6.8 * sr), Math.round(7.5 * sr)));
  const afterVoiceRms = computeRms(stereo.left.subarray(Math.round(8.15 * sr), Math.round(8.6 * sr)));
  assert.ok(
    duringVoiceRms < afterVoiceRms * 0.82,
    `Background noise must duck under active voice (${duringVoiceRms.toFixed(5)} vs ${afterVoiceRms.toFixed(5)})`,
  );

  // Verify True Stereo Width + 100% Phase-Coherent Mono Collapse on Phone Speakers
  const monoCollapsed = new Float32Array(extRainSlice.length);
  const sideDiff = new Float32Array(extRainSlice.length);
  const extRightSlice = stereo.right.subarray(Math.round(2.0 * sr), Math.round(2.7 * sr));
  for (let i = 0; i < extRainSlice.length; i++) {
    monoCollapsed[i] = 0.5 * (extRainSlice[i] + extRightSlice[i]);
    sideDiff[i] = 0.5 * (extRainSlice[i] - extRightSlice[i]);
  }
  const monoRms = computeRms(monoCollapsed);
  const sideRms = computeRms(sideDiff);
  assert.ok(sideRms > 0.002, "Expected genuine stereo spatial air width (L != R)");
  assert.ok(
    monoRms > openExteriorRms * 0.85,
    `Mono collapse must preserve >=85% energy with zero comb cancellation (mono=${monoRms}, L=${openExteriorRms})`,
  );
  console.log("✔ Test 4 passed: Exterior<->Interior cabin glass muffling, engine/voice ducking, and M/S mono-compatible stereo verified");

  // 5. Strict 100% Salafi Halal Non-Musical Verification on ALL 7 Foley SFX Impulses & Auto Preview WAV
  const allKinds: HalalSfxKind[] = [
    "intro_shutter",
    "car_door_close",
    "trunk_hatch_close",
    "air_whoosh",
    "whip_air_whoosh",
    "latch_click",
    "leather_brush",
  ];
  for (const kind of allKinds) {
    const buf = new Float32Array(Math.round(sr * 0.35));
    stampHalalFoleySfx(buf, sr, 64, kind, 0.5, 0x12345678);
    const rms = computeRms(buf);
    assert.ok(rms > 0.001, `SFX ${kind} must produce audible physical foley energy`);
    let peak = 0;
    for (let i = 0; i < buf.length; i++) {
      const a = Math.abs(buf[i]);
      if (a > peak) peak = a;
    }
    assert.ok(peak < 0.96, `SFX ${kind} must never clip (peak=${peak})`);

    // Autocorrelation check across musical pitch frequencies (220..880 Hz) -> must NOT be a sustained musical tone!
    const e0 = buf.reduce((acc, v) => acc + v * v, 0) || 1;
    for (const hz of [220, 330, 440, 587.33, 659.25]) {
      const lag = Math.round(sr / hz);
      // Check correlation 3 periods out (sustained periodic oscillation detector)
      const lag3 = lag * 3;
      let dot = 0;
      for (let i = 0; i < buf.length - lag3; i++) dot += buf[i] * buf[i + lag3];
      const corr3 = Math.abs(dot / e0);
      assert.ok(
        corr3 < 0.25,
        `SFX ${kind} must be 100% non-musical damped/aperiodic foley (3-period corr at ${hz}Hz = ${corr3})`,
      );
    }
  }

  const autoPreviewWav = buildHalalAudioPreviewWav(
    {
      sfxEnabled: true,
      ambienceMode: "auto",
      sfxLevel: "subtle",
      ambienceLevel: "subtle",
      dynamicZoneCrossfade: true,
    },
    44100,
    {
      clips: [
        makeDummyClip({ clipIndex: 0, zone: "exterior", meanLuma: 145 }),
        makeDummyClip({ clipIndex: 1, zone: "interior", meanLuma: 92 }),
      ],
      colorGradePreset: "luxury_auto_cinema",
    },
  );
  assert.ok(autoPreviewWav.byteLength > 44 + 44100 * 3 * 2);
  console.log("✔ Test 5 passed: All 7 Halal foley SFX impulses & Auto-Atmosphere WAV preview verified (zero musical tones, zero clipping)");
}

runTests().catch((err) => {
  console.error("❌ Atmosphere-aware SFX & ambience test failed:", err);
  process.exit(1);
});
