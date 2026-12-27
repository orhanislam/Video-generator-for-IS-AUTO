import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  buildAllClipsTimeline,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine";
import { DEFAULT_PRO_EDIT_CONFIG } from "../../shared/cinema-pro-fx";
import {
  BUILTIN_PRO_STYLE_PRESETS,
  applyPresetToClipColorGrade,
  applyPresetToProEdit,
  evaluateClipPreExportChecks,
  evaluatePhotoPreExportChecks,
  evaluatePresenterPreExportChecks,
} from "../../shared/pro-editor-presets";

const repoRoot = process.cwd();
const readFile = (relPath: string) => fs.readFileSync(path.join(repoRoot, relPath), "utf8");

console.log("Running Pro Video Editor Suite Tests...");

// 1. Built-in IS AUTO Brand Style Presets apply cleanly to ColorGrade & ProEdit
assert.equal(BUILTIN_PRO_STYLE_PRESETS.length, 3);
const amgPreset = BUILTIN_PRO_STYLE_PRESETS.find((p) => p.id === "isauto_amg_sport")!;
const nextGrade = applyPresetToClipColorGrade(DEFAULT_COLOR_GRADE_CONFIG, amgPreset);
assert.equal(nextGrade.preset, "dark_matte_stealth");
assert.ok(nextGrade.contrastOffset > 0);
const nextProEdit = applyPresetToProEdit(DEFAULT_PRO_EDIT_CONFIG, amgPreset);
assert.equal(nextProEdit.transitionPack, "whip_pan");
assert.equal(nextProEdit.captionStyle, "luxury_glass");
console.log("  ✓ 1. IS AUTO Brand Style Presets apply cleanly to ColorGrade & ProEdit");

// 2. Manual 9:16 crop focus (manualCropXRatio / manualCropYRatio) flows 1:1 into UnifiedRenderTimeline
const mockClip: ClipOpticalSummary = {
  clipIndex: 0,
  clipId: "clip_crop_test",
  filename: "front.mp4",
  duration: 6,
  width: 1920,
  height: 1080,
  orientation: "horizontal",
  meanLuma: 120,
  stdLuma: 35,
  p5Luma: 30,
  p95Luma: 220,
  meanSaturation: 0.35,
  warmthBias: 0,
  sharpnessScore: 80,
  subjectCenterX: 0.5,
  subjectCenterY: 0.52,
  manualCropXRatio: 0.24,
  manualCropYRatio: 0.68,
  subjectWidthRatio: 0.6,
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
  trimEndSec: 4,
  manualTrimLocked: true,
  zone: "exterior",
  shotTag: "ext_front_34",
};

const tl = buildAllClipsTimeline({
  clips: [mockClip],
  voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
  carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
  ttsDurationSec: 4,
  outroEnabled: false,
  speedRampsEnabled: false,
});
assert.equal(tl.segments.length, 1);
assert.equal(tl.segments[0].cropXRatio, 0.24);
assert.equal(tl.segments[0].cropYRatio, 0.68);
console.log("  ✓ 2. Per-clip manualCropXRatio & manualCropYRatio honored 1:1 in UnifiedRenderTimeline");

// 3. Pre-Export Quality Guard checks across all 3 studios
const clipErrChecks = evaluateClipPreExportChecks({
  includedClipsCount: 0,
  totalDurationSec: 0,
  hasTitle: false,
  priceEur: 0,
  voiceMode: "tts_only",
  aiVoiceChoice: "borislav",
  voiceoverText: "",
  carSoundEnabled: true,
  hasCarSoundBuffer: false,
  brandingEnabled: true,
  subtitlesEnabled: true,
  targetFps: 60,
});
assert.ok(clipErrChecks.some((c) => c.id === "no_clips" && c.severity === "error"));
assert.ok(clipErrChecks.some((c) => c.id === "missing_vo" && c.severity === "warn"));
assert.ok(clipErrChecks.some((c) => c.id === "engine_missing" && c.severity === "warn"));
assert.ok(clipErrChecks.some((c) => c.id === "price_missing" && c.severity === "warn"));

const photoOkChecks = evaluatePhotoPreExportChecks({
  slotsCount: 6,
  totalDurationSec: 28,
  hasSyncedVoiceAudio: true,
  priceEur: 24900,
  showSubtitles: true,
  targetFps: 60,
});
assert.ok(photoOkChecks.every((c) => c.severity === "ok"));

const presenterChecks = evaluatePresenterPreExportChecks({
  hasVideo: true,
  durationSec: 32,
  cuesCount: 0,
  cuesNeuralAligned: false,
  hasLinkedCar: false,
  outputFps: 30,
});
assert.ok(presenterChecks.some((c) => c.id === "no_cues" && c.severity === "warn"));
assert.ok(presenterChecks.some((c) => c.id === "no_car_link" && c.severity === "warn"));
console.log("  ✓ 3. Pre-Export Quality Guard verified across Clip, Photo, and Presenter studios");

// 4. End-to-end UI wiring verification across Shell and all 3 studios
const shellSrc = readFile("src/client/components/CapCutEditorShell.tsx");
const clipCcSrc = readFile("src/client/components/ClipCapCutStudio.tsx");
const clipDirSrc = readFile("src/client/components/ClipDirectorView.tsx");
const photoCcSrc = readFile("src/client/components/PhotoCapCutStudio.tsx");
const presenterCcSrc = readFile("src/client/components/PresenterCapCutStudio.tsx");
const cssSrc = readFile("src/client/index.css");

assert.ok(
  shellSrc.includes("ProShortcutsModal") && shellSrc.includes("useCompositionGridGuide"),
  "CapCutEditorShell must wire ProShortcutsModal and export useCompositionGridGuide",
);
assert.ok(
  clipCcSrc.includes("ProColorGradingLab") &&
    clipCcSrc.includes("ProBeforeAfterHandle") &&
    clipCcSrc.includes("ProAudioMixerPanel") &&
    clipCcSrc.includes("ProBrandPresetsPanel") &&
    clipCcSrc.includes("ProPreExportChecklist") &&
    clipCcSrc.includes("ProCoverPickerCard") &&
    clipCcSrc.includes("ProCompositionGridOverlay") &&
    clipDirSrc.includes("duplicateClip") &&
    clipDirSrc.includes("handleUpdateClipGradeOverride") &&
    clipDirSrc.includes("handleUpdateClipManualCrop"),
  "Clip Director must wire all 7 Pro Video Editor modules",
);
assert.ok(
  photoCcSrc.includes("ProBrandPresetsPanel") &&
    photoCcSrc.includes("ProPreExportChecklist") &&
    photoCcSrc.includes("ProCoverPickerCard") &&
    photoCcSrc.includes("ProCompositionGridOverlay"),
  "Photo Studio must wire Style Presets, Preflight, Cover Picker, and 3x3 Grid",
);
assert.ok(
  presenterCcSrc.includes("ProPreExportChecklist") &&
    presenterCcSrc.includes("ProCoverPickerCard") &&
    presenterCcSrc.includes("ProCompositionGridOverlay"),
  "Presenter Studio must wire Preflight, Cover Picker, and 3x3 Grid",
);
assert.ok(
  cssSrc.includes(".cc-pro-grid-overlay") &&
    cssSrc.includes(".cc-pro-ba-divider") &&
    cssSrc.includes(".cc-pro-mixer-ch") &&
    cssSrc.includes(".cc-pro-preflight") &&
    cssSrc.includes(".cc-pro-shortcuts-card"),
  "index.css must include all Pro Video Editor CSS rules",
);
console.log("  ✓ 4. All 7 Pro Video Editor modules wired end-to-end across Shell & all 3 studios");

// 5. Regression guards for live Before/After canvas & CORS-safe Cover Picker
const coverGenSrc = readFile("src/client/pro-cover-generator.ts");
assert.ok(
  clipCcSrc.includes("beforeAfterCanvasRef") &&
    clipCcSrc.includes('className="cc-pro-ba-raw-layer"') &&
    !clipCcSrc.includes('<img\n              src={activeClip.thumbDataUrl}\n              alt=""\n              className="cc-pro-ba-raw-layer"'),
  "Before/After must render a live ungraded video frame canvas instead of a static thumbDataUrl image",
);
assert.ok(
  coverGenSrc.includes("canExportMedia") &&
    photoCcSrc.includes("stagePhotoImgRef") &&
    photoCcSrc.includes("tryLoadCorsImg"),
  "Cover Picker must probe for CORS canvas tainting and fall back cleanly across photo sources",
);
console.log("  ✓ 5. Live Before/After canvas and CORS-safe Cover Picker regression guards verified");

// 6. Manual crop focus parity across startup_and_rev engine splices, continuation cuts, and client renderer
const engineClipWithManualCrop: ClipOpticalSummary = {
  ...mockClip,
  clipId: "clip_engine_manual",
  audioRole: "car_sound",
  engineEventRole: "startup_and_rev",
  engineSpliceStartupWindow: { startSec: 0.4, endSec: 2.0 },
  engineSpliceRevWindow: { startSec: 3.0, endSec: 4.8 },
  trimStartSec: 0,
  trimEndSec: 6,
  manualTrimLocked: false,
  manualCropXRatio: 0.18,
  manualCropYRatio: 0.84,
};
const tlEngine = buildAllClipsTimeline({
  clips: [engineClipWithManualCrop],
  carSoundConfig: { ...DEFAULT_CAR_SOUND_CONFIG, enabled: false },
  voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
  ttsDurationSec: 6,
  outroEnabled: false,
  speedRampsEnabled: false,
});
assert.ok(tlEngine.segments.length >= 2, "startup_and_rev clip should produce startup and rev segments");
assert.equal(tlEngine.segments[0].cropXRatio, 0.18);
assert.equal(tlEngine.segments[0].cropYRatio, 0.84);
assert.equal(tlEngine.segments[1].cropXRatio, 0.18);
assert.equal(tlEngine.segments[1].cropYRatio, 0.84);

const tlLong = buildAllClipsTimeline({
  clips: [
    {
      ...mockClip,
      duration: 3.0,
      trimStartSec: 0,
      trimEndSec: 3.0,
      manualCropXRatio: 0.2,
      manualCropYRatio: 0.85,
    },
  ],
  carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
  voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
  ttsDurationSec: 12,
  outroEnabled: false,
  speedRampsEnabled: false,
});
assert.ok(tlLong.segments.length >= 2, "Long target duration should generate continuation cut segments");
for (const s of tlLong.segments) {
  assert.equal(s.cropXRatio, 0.2, "Continuation cuts must preserve manualCropXRatio");
  assert.equal(s.cropYRatio, 0.85, "Continuation cuts must preserve manualCropYRatio");
}

const clipRendererSrc = readFile("src/client/clip-director-renderer.ts");
assert.ok(
  !clipRendererSrc.includes("Math.max(0.22, Math.min(0.78, seg.cropYRatio"),
  "Client renderer must honor the full 0.12..0.88 manualCropYRatio range without narrowing to 0.22..0.78",
);
console.log("  ✓ 6. Manual crop parity across startup_and_rev, continuation cuts & client renderer verified");

console.log("\n✅ ALL PRO VIDEO EDITOR SUITE TESTS PASSED!");
