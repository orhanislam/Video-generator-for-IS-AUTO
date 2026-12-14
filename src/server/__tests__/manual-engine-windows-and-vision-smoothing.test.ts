import assert from "node:assert/strict";
import {
  buildAllClipsTimeline,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  resolveEffectiveCarSoundWindows,
  smoothKeyframeVisionTimeline,
  summarizeClipKeyframesVision,
  type CarSoundConfig,
  type ClipKeyframeVision,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine";
import type { PhotoShotTag } from "../../shared/types";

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

const STARTUP = { startSec: 0.6, endSec: 2.2 };
const REV = { startSec: 5.4, endSec: 7.8 };

const baseEngine: CarSoundConfig = {
  ...DEFAULT_CAR_SOUND_CONFIG,
  enabled: true,
  filename: "engine.m4a",
  durationSec: 10,
  trimStartSec: 0.5,
  trimEndSec: 8.0,
  placement: "intro_hook",
  spliceStartupWindow: STARTUP,
  spliceRevWindow: REV,
};

function testResolver() {
  console.log("1. resolveEffectiveCarSoundWindows: auto splice / manual start-only / gas-only / both / trim...");
  assert.equal(resolveEffectiveCarSoundWindows(baseEngine).kind, "splice");
  assert.equal(
    resolveEffectiveCarSoundWindows({ ...baseEngine, spliceRevWindow: null }).kind,
    "trim",
    "Auto mode without both windows falls back to the plain trim range",
  );
  const startOnly = resolveEffectiveCarSoundWindows({ ...baseEngine, manualEngineWindows: true, useRevPart: false });
  assert.equal(startOnly.kind, "startup_only");
  assert.deepEqual(startOnly.startup, STARTUP);
  assert.equal(startOnly.rev, null);
  const revOnly = resolveEffectiveCarSoundWindows({ ...baseEngine, manualEngineWindows: true, useStartupPart: false });
  assert.equal(revOnly.kind, "rev_only");
  assert.deepEqual(revOnly.rev, REV);
  assert.equal(
    resolveEffectiveCarSoundWindows({ ...baseEngine, manualEngineWindows: true }).kind,
    "splice",
    "Manual mode with both parts on splices START + GAS",
  );
  // useStartupPart / useRevPart are only honoured in manual mode
  assert.equal(resolveEffectiveCarSoundWindows({ ...baseEngine, useRevPart: false }).kind, "splice");
  // Degenerate (<0.2s) windows are ignored
  assert.equal(
    resolveEffectiveCarSoundWindows({
      ...baseEngine,
      manualEngineWindows: true,
      spliceStartupWindow: { startSec: 1, endSec: 1.1 },
      useRevPart: false,
    }).kind,
    "trim",
  );
  console.log("   ✔ resolver OK");
}

function buildTl(cfg: CarSoundConfig) {
  return buildAllClipsTimeline({
    clips: [makeClip(0), makeClip(1), makeClip(2)],
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: cfg,
    ttsDurationSec: 10,
    outroEnabled: true,
    voiceoverText: "Представяме колата. Двигателят звучи страхотно. Обадете се днес.",
  });
}

function testTimelineSchedule() {
  console.log("2. Timeline engine schedule honours the hand-picked СТАРТ / ГАЗ windows exactly...");
  const startOnly = buildTl({ ...baseEngine, manualEngineWindows: true, useRevPart: false }).carSoundSchedule;
  assert.ok(startOnly?.enabled, "start-only schedule must be enabled");
  assert.equal(startOnly!.phaseKind, "startup_only");
  assert.equal(startOnly!.srcTrimStart, STARTUP.startSec);
  assert.equal(startOnly!.srcTrimEnd, STARTUP.endSec);
  assert.equal(startOnly!.spliceStartupWindow ?? null, null);
  assert.equal(startOnly!.spliceRevWindow ?? null, null);
  assert.equal(startOnly!.gasPhaseOffsetSec ?? null, null, "start-only has no gas phase");
  assert.ok(
    Math.abs(startOnly!.outEnd - startOnly!.outStart - (STARTUP.endSec - STARTUP.startSec)) < 0.06,
    `start-only output length must equal the picked window (${startOnly!.outEnd - startOnly!.outStart}s)`,
  );

  const revOnly = buildTl({ ...baseEngine, manualEngineWindows: true, useStartupPart: false }).carSoundSchedule;
  assert.ok(revOnly?.enabled);
  assert.equal(revOnly!.phaseKind, "rev_only");
  assert.equal(revOnly!.srcTrimStart, REV.startSec);
  assert.equal(revOnly!.srcTrimEnd, REV.endSec);
  assert.equal(revOnly!.gasPhaseOffsetSec, 0, "gas-only: the GAS badge starts immediately");
  assert.ok(Math.abs(revOnly!.outEnd - revOnly!.outStart - (REV.endSec - REV.startSec)) < 0.06);

  const both = buildTl({ ...baseEngine, manualEngineWindows: true }).carSoundSchedule;
  assert.ok(both?.enabled);
  assert.equal(both!.phaseKind, "splice");
  assert.deepEqual(both!.spliceStartupWindow, STARTUP);
  assert.deepEqual(both!.spliceRevWindow, REV);
  assert.ok((both!.gasPhaseOffsetSec ?? 0) > 1.0, "splice: gas phase begins after the startup part");
  console.log("   ✔ timeline schedule OK");
}

const kf = (tSec: number, zone: "exterior" | "interior", confidence: number, shotTag?: PhotoShotTag): ClipKeyframeVision => ({
  tSec,
  zone,
  shotTag: shotTag ?? (zone === "interior" ? "int_cockpit" : "ext_front_34"),
  exactBadgeBg: zone === "interior" ? "ИНТЕРИОР" : "ЕКСТЕРИОР",
  confidence,
});

function testVisionSmoothing() {
  console.log("3. Temporal smoothing removes single-frame classifier glitches but keeps real walkarounds...");
  const glitch = [kf(0, "exterior", 0.86), kf(1, "exterior", 0.84), kf(2, "interior", 0.62), kf(3, "exterior", 0.88), kf(4, "exterior", 0.85)];
  const smoothed = smoothKeyframeVisionTimeline(glitch);
  assert.ok(smoothed.every((k) => k.zone === "exterior"), "isolated low-confidence interior flip must be smoothed away");
  const sumGlitch = summarizeClipKeyframesVision(glitch);
  assert.equal(sumGlitch.zone, "exterior");
  assert.equal(sumGlitch.isMixedWalkaround, false, "a one-frame glitch is NOT a walkaround");

  // Very confident isolated flip is kept (e.g. a genuine quick cut)
  const strong = [kf(0, "exterior", 0.7), kf(1, "interior", 0.97), kf(2, "exterior", 0.7)];
  assert.equal(smoothKeyframeVisionTimeline(strong)[1].zone, "interior");

  // Real walkaround: exterior -> interior that persists
  const walk = [kf(0, "exterior", 0.85), kf(1, "exterior", 0.83), kf(2, "interior", 0.8), kf(3, "interior", 0.86), kf(4, "interior", 0.88)];
  const sumWalk = summarizeClipKeyframesVision(walk);
  assert.equal(sumWalk.isMixedWalkaround, true);
  assert.equal(sumWalk.walkaroundTransitionSec, 1.5);
  assert.equal(sumWalk.zone, "interior");

  // Low-confidence edge keyframe gets fixed
  const edge = [kf(0, "interior", 0.55), kf(1, "exterior", 0.84), kf(2, "exterior", 0.86)];
  assert.equal(smoothKeyframeVisionTimeline(edge)[0].zone, "exterior");

  // Shot-tag flicker inside the same zone
  const tagFlicker = [
    kf(0, "interior", 0.8, "int_cockpit"),
    kf(1, "interior", 0.6, "int_front_seats"),
    kf(2, "interior", 0.82, "int_cockpit"),
  ];
  assert.equal(smoothKeyframeVisionTimeline(tagFlicker)[1].shotTag, "int_cockpit");
  console.log("   ✔ vision smoothing OK");
}

try {
  testResolver();
  testTimelineSchedule();
  testVisionSmoothing();
  console.log("✅ MANUAL ENGINE WINDOWS + VISION SMOOTHING SUITE PASSED");
} catch (err) {
  console.error("❌ MANUAL ENGINE WINDOWS + VISION SMOOTHING SUITE FAILED:", err);
  process.exit(1);
}
