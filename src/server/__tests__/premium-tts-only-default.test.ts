import assert from "node:assert/strict";
import { migrateLegacyClipSessionAudioAndVoice } from "../../client/clip-session-store.js";
import {
  buildAllClipsTimeline,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  isHumanSpeechAllowedInVoiceMode,
  isTtsOnlyVoiceMode,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine.js";

function makeClip(
  idx: number,
  overrides: Partial<ClipOpticalSummary> = {},
): ClipOpticalSummary {
  return {
    clipIndex: idx,
    clipId: `clip_${idx}`,
    filename: `isauto_${idx + 1}.mp4`,
    duration: 5.0,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: 118,
    stdLuma: 48,
    p5Luma: 16,
    p95Luma: 235,
    meanSaturation: 0.28,
    warmthBias: 2,
    sharpnessScore: 22,
    subjectCenterX: 0.5,
    subjectCenterY: 0.52,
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
    peakAudioDb: -14,
    audioRole: "broll",
    included: true,
    trimStartSec: 0,
    trimEndSec: 5.0,
    zone: "exterior",
    shotTag: "ext_front_34",
    ...overrides,
  };
}

function testDefaultIsPremiumTtsOnly(): void {
  console.log("1. Testing default VoiceMixConfig is Premium TTS Only (tts_only + photo_studio)...");
  assert.equal(
    DEFAULT_VOICE_MIX_CONFIG.mode,
    "tts_only",
    "DEFAULT_VOICE_MIX_CONFIG.mode must default to 'tts_only'",
  );
  assert.equal(
    DEFAULT_VOICE_MIX_CONFIG.aiVoiceChoice,
    "photo_studio",
    "DEFAULT_VOICE_MIX_CONFIG.aiVoiceChoice must default to 'photo_studio' (Premium Studio TTS)",
  );
  assert.equal(isTtsOnlyVoiceMode(DEFAULT_VOICE_MIX_CONFIG.mode), true);
  assert.equal(isHumanSpeechAllowedInVoiceMode(DEFAULT_VOICE_MIX_CONFIG.mode), false);
  assert.equal(isHumanSpeechAllowedInVoiceMode("human_only"), true);
  assert.equal(isHumanSpeechAllowedInVoiceMode("smart_human_first"), true);
  console.log("   ✔ Default voice config is strictly Premium TTS Only ('tts_only' + 'photo_studio').");
}

function testTtsOnlyMutesAllClipVoicesAndKeepsSemanticShotSync(): void {
  console.log("2. Testing tts_only mutes background voices/chatter in clips, prevents TTS ducking, and keeps semantic shot sync...");
  const clips: ClipOpticalSummary[] = [
    makeClip(0, {
      zone: "exterior",
      shotTag: "ext_front_34",
      hasHumanSpeech: true,
      audioRole: "speech",
      speechRatio: 0.68,
      speechIntervals: [{ startSec: 0.3, endSec: 4.2, peakDb: -8, avgDb: -15 }],
    }),
    makeClip(1, {
      zone: "interior",
      shotTag: "int_cockpit",
      hasHumanSpeech: true,
      audioRole: "speech",
      speechRatio: 0.52,
      speechIntervals: [{ startSec: 0.5, endSec: 3.8, peakDb: -9, avgDb: -16 }],
    }),
    makeClip(2, {
      zone: "exterior",
      shotTag: "ext_rear",
      hasHumanSpeech: false,
      audioRole: "broll",
    }),
  ];

  const voiceoverText =
    "Автокъща ИС АУТО Варна представя този впечатляващ автомобил с елегантен външен дизайн.\n\n" +
    "Влизаме вътре в интериора с дигитален кокпит и луксозен салон.\n\n" +
    "Предлага се с гъвкав лизинг и очакваме ви във Варна.";

  const tl = buildAllClipsTimeline({
    clips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 11.5,
    outroEnabled: true,
    speedRampsEnabled: true,
    voiceoverText,
  });

  assert.equal(tl.speechWindows.length, 0, "tts_only must emit ZERO speechWindows");
  assert.equal(tl.narratorDuckWindows.length, 0, "tts_only must NEVER duck Premium TTS for clip speech");
  assert.equal(tl.narratorStartSec, 0.1, "Premium TTS must start immediately at 0.1s when no engine intro exists");

  for (const seg of tl.segments) {
    assert.equal(
      seg.hasHumanSpeech,
      false,
      `Segment ${seg.idx} (clip ${seg.clipIndex}) must have hasHumanSpeech=false in tts_only mode`,
    );
    assert.equal(
      seg.keepOriginalAudio,
      false,
      `Non-engine segment ${seg.idx} (clip ${seg.clipIndex}) must mute original audio in tts_only mode`,
    );
    assert.notEqual(seg.audioRole, "speech", "No segment may take audioRole='speech' in tts_only mode");
  }

  // Verify semantic interior shot sync remained active (interior clip aligned with interior speech clause!)
  const interiorSeg = tl.segments.find((s) => s.clipIndex === 1);
  assert.ok(interiorSeg, "Interior clip must be present in timeline");
  assert.ok(
    interiorSeg.outStart >= 1.5,
    `Semantic shot sync must align interior clip with interior TTS clause (got outStart=${interiorSeg.outStart}s)`,
  );
  console.log("   ✔ All clip chatter muted, zero speech ducking, and semantic Exterior/Interior shot sync active!");
}

function testTtsOnlyPreservesDedicatedEngineIntroBeforeNarrator(): void {
  console.log("3. Testing tts_only still preserves dedicated Engine Startup/Rev intro before Premium TTS...");
  const clips: ClipOpticalSummary[] = [
    makeClip(0, {
      filename: "engine_startup.mp4",
      duration: 3.2,
      trimEndSec: 3.2,
      audioRole: "car_sound",
      engineEventRole: "startup",
      optimalStartSec: 0,
      optimalEndSec: 2.4,
      zone: "exterior",
      shotTag: "ext_rear",
    }),
    makeClip(1, {
      filename: "walkaround_with_lot_chatter.mp4",
      hasHumanSpeech: true,
      audioRole: "speech",
      speechIntervals: [{ startSec: 0.4, endSec: 4.0, peakDb: -10, avgDb: -17 }],
      zone: "exterior",
      shotTag: "ext_front_34",
    }),
  ];

  const tl = buildAllClipsTimeline({
    clips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 8.5,
    outroEnabled: true,
    voiceoverText: "Погледнете този спортен автомобил в Автокъща ИС АУТО Варна.",
  });

  const engineSeg = tl.segments.find((s) => s.clipIndex === 0)!;
  const walkaroundSeg = tl.segments.find((s) => s.clipIndex === 1)!;
  assert.equal(engineSeg.keepOriginalAudio, true, "Dedicated engine clip must keep crystal engine audio");
  assert.equal(walkaroundSeg.keepOriginalAudio, false, "Walkaround chatter clip must stay muted in tts_only");
  assert.equal(tl.speechWindows.length, 0, "Zero human speech windows in tts_only");
  assert.ok(
    tl.narratorStartSec !== null && tl.narratorStartSec >= engineSeg.outEnd,
    `Premium TTS (${tl.narratorStartSec}s) must start AFTER opening engine sound (${engineSeg.outEnd}s)`,
  );
  console.log("   ✔ Dedicated engine intro preserved first -> Premium TTS speaks cleanly right after!");
}

function testUserSelectedHumanModesForIsAutoPresenterVideos(): void {
  console.log("4. Testing explicit 'human_only' and 'smart_human_first' modes for IS AUTO presenter videos...");
  const presenterClips: ClipOpticalSummary[] = [
    makeClip(0, {
      filename: "isauto_presenter_intro.mp4",
      hasHumanSpeech: true,
      audioRole: "speech",
      speechIntervals: [{ startSec: 0.2, endSec: 4.6, peakDb: -7, avgDb: -14 }],
    }),
    makeClip(1, {
      filename: "isauto_broll.mp4",
      hasHumanSpeech: false,
      audioRole: "broll",
    }),
  ];

  // Mode A: human_only ("Видео с човек — само гласът на човека")
  const humanOnlyTl = buildAllClipsTimeline({
    clips: presenterClips,
    voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, mode: "human_only" },
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 0,
    outroEnabled: true,
  });
  const hoPresenter = humanOnlyTl.segments.find((s) => s.clipIndex === 0)!;
  assert.equal(hoPresenter.hasHumanSpeech, true, "human_only must preserve presenter speech");
  assert.equal(hoPresenter.keepOriginalAudio, true, "human_only must keep presenter original audio");
  assert.equal(hoPresenter.speed, 1.0, "Presenter clip must stay at natural 1.0x speed");
  assert.equal(humanOnlyTl.narratorStartSec, null, "human_only must disable AI narrator completely");
  assert.ok(humanOnlyTl.speechWindows.length >= 1, "human_only must map speechWindows");

  // Mode B: smart_human_first ("Видео с човек + Премиум TTS микс")
  const mixTl = buildAllClipsTimeline({
    clips: presenterClips,
    voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, mode: "smart_human_first" },
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 8,
    outroEnabled: true,
  });
  const mixPresenter = mixTl.segments.find((s) => s.clipIndex === 0)!;
  assert.equal(mixPresenter.hasHumanSpeech, true);
  assert.equal(mixPresenter.keepOriginalAudio, true);
  assert.ok(mixTl.speechWindows.length >= 1);
  assert.ok(
    mixTl.narratorDuckWindows.some((d) => d.gainLinear <= 0.06),
    "smart_human_first must duck AI narrator while presenter speaks",
  );
  console.log("   ✔ Both 'human_only' and 'smart_human_first' presenter modes work accurately when selected!");
}

function testLegacySessionMigrationToTtsOnly(): void {
  console.log("5. Testing v1..v5 -> v6 IndexedDB session migration to Premium TTS Only...");
  // Legacy v5 session that had old default smart_human_first + borislav
  const migratedV5 = migrateLegacyClipSessionAudioAndVoice(
    5,
    { ...DEFAULT_VOICE_MIX_CONFIG, mode: "smart_human_first", aiVoiceChoice: "borislav" },
    { ...DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG, level: "medium" },
  );
  assert.equal(migratedV5.voiceConfig.mode, "tts_only", "v5 default smart_human_first must migrate to tts_only");
  assert.equal(migratedV5.voiceConfig.aiVoiceChoice, "photo_studio", "v5 default borislav must migrate to photo_studio");

  // Legacy v5 session where user explicitly selected human_only must remain human_only!
  const preservedHumanV5 = migrateLegacyClipSessionAudioAndVoice(
    5,
    { ...DEFAULT_VOICE_MIX_CONFIG, mode: "human_only", aiVoiceChoice: "photo_studio" },
    { ...DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG, level: "medium" },
  );
  assert.equal(preservedHumanV5.voiceConfig.mode, "human_only", "Explicit human_only choice must be preserved");

  // Fresh v6 session where user intentionally chose smart_human_first must be preserved!
  const preservedMixV6 = migrateLegacyClipSessionAudioAndVoice(
    6,
    { ...DEFAULT_VOICE_MIX_CONFIG, mode: "smart_human_first", aiVoiceChoice: "gemini_male" },
    { ...DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG, level: "subtle" },
  );
  assert.equal(preservedMixV6.voiceConfig.mode, "smart_human_first", "v6 explicit smart_human_first must be preserved");
  assert.equal(preservedMixV6.voiceConfig.aiVoiceChoice, "gemini_male");
  console.log("   ✔ IndexedDB v1..v5 -> v6 migration upgrades old defaults while preserving explicit choices!");
}

testDefaultIsPremiumTtsOnly();
testTtsOnlyMutesAllClipVoicesAndKeepsSemanticShotSync();
testTtsOnlyPreservesDedicatedEngineIntroBeforeNarrator();
testUserSelectedHumanModesForIsAutoPresenterVideos();
testLegacySessionMigrationToTtsOnly();

console.log("\n✅ ALL PREMIUM TTS ONLY DEFAULT & HUMAN-VIDEO OPT-IN TESTS PASSED!");
