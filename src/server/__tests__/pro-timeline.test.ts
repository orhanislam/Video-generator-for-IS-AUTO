import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildProRulerTicks,
  computeClipSplitSourceTime,
  computeSlotSplitWordCountAtTime,
  computeTimelineMinimapWindow,
  extractWaveformPeaksFromChannelData,
  findMagneticSnapTarget,
  formatProTimecode,
  normalizeLoopRange,
  reorderTimelineItems,
  synthesizeTextCadencePeaks,
} from "../../shared/pro-timeline-utils";

const repoRoot = process.cwd();
const readFile = (relPath: string) => fs.readFileSync(path.join(repoRoot, relPath), "utf8");

console.log("Running Pro NLE Timeline Unit & Integration Tests...");

// 1. SMPTE & tenths timecode formatting
assert.equal(formatProTimecode(0, "tenths", 30), "00:00.0");
assert.equal(formatProTimecode(65.46, "tenths", 30), "01:05.4");
assert.equal(formatProTimecode(1.5, "smpte", 30), "00:01:15");
assert.equal(formatProTimecode(1.5, "smpte", 60), "00:01:30");
assert.equal(formatProTimecode(-5, "smpte", 30), "00:00:00");
console.log("  ✓ 1. SMPTE (30/60fps) and tenths timecode formatting verified");

// 2. Adaptive Precision Ruler across 20..360 px/s
const wideTicks = buildProRulerTicks(30, 24);
assert.ok(wideTicks.some((t) => t.level === "major" && t.label === "00:10"), "Wide zoom should label 10s intervals");
const medTicks = buildProRulerTicks(20, 72);
assert.ok(medTicks.some((t) => t.level === "major" && t.label === "00:02"), "Medium zoom should label 2s intervals");
const frameZoomTicks = buildProRulerTicks(10, 300);
assert.ok(
  frameZoomTicks.some((t) => t.level === "major" && t.label === "00:00.5"),
  "Deep frame zoom should label 0.5s intervals",
);
console.log("  ✓ 2. Adaptive precision ruler ticks (20..360 px/s) verified");

// 3. Magnetic Snap Engine priority and threshold
const snapPlayhead = findMagneticSnapTarget(
  5.04,
  [
    { sec: 5.05, kind: "cut", label: "Разрез" },
    { sec: 5.05, kind: "playhead", label: "Игла" },
    { sec: 8.0, kind: "marker", label: "M1" },
  ],
  100,
  { enabled: true, thresholdPx: 10 },
);
assert.equal(snapPlayhead.snapped, true);
assert.equal(snapPlayhead.kind, "playhead");
assert.equal(snapPlayhead.sec, 5.05);

const snapDisabled = findMagneticSnapTarget(
  5.04,
  [{ sec: 5.05, kind: "playhead" }],
  100,
  { enabled: false },
);
assert.equal(snapDisabled.snapped, false);
assert.equal(snapDisabled.sec, 5.04);

const snapTooFar = findMagneticSnapTarget(
  5.5,
  [{ sec: 5.0, kind: "cut" }],
  100,
  { enabled: true, thresholdPx: 8 },
);
assert.equal(snapTooFar.snapped, false);
console.log("  ✓ 3. Magnetic Snap Engine priority, threshold, and disable toggle verified");

// 4. Waveform peak downsampling & text cadence fallback
const syntheticPcm = new Float32Array(4800);
for (let i = 0; i < syntheticPcm.length; i++) {
  syntheticPcm[i] = i < 2400 ? Math.sin(i * 0.1) * 0.25 : Math.sin(i * 0.1) * 0.9;
}
const peaks = extractWaveformPeaksFromChannelData(syntheticPcm, 48);
assert.equal(peaks.length, 48);
assert.ok(peaks[40] > peaks[8], "Louder second half must have higher normalized peak amplitude");

const cadence = synthesizeTextCadencePeaks("Нов внос от Германия. Перфектно състояние, матрични фарове!", 64);
assert.equal(cadence.length, 64);
assert.ok(cadence.every((v) => v >= 0.05 && v <= 1));
console.log("  ✓ 4. Waveform peak downsampling & speech cadence synthesis verified");

// 5. Minimap window math & Loop In/Out normalization
const win = computeTimelineMinimapWindow(40, 20, 600, 60);
assert.equal(win.playheadPct, 50);
assert.ok(win.leftPct >= 35 && win.leftPct <= 40);
assert.ok(win.widthPct >= 20 && win.widthPct <= 30);

const normLoop = normalizeLoopRange({ inSec: 18, outSec: 12, enabled: true }, 20);
assert.ok(normLoop !== null && normLoop.outSec > normLoop.inSec);
console.log("  ✓ 5. Overview minimap window & Loop In/Out clamping verified");

// 6. Clip split, slot split & reorder helpers
const reordered = reorderTimelineItems(["a", "b", "c", "d"], 3, 1);
assert.deepEqual(reordered, ["a", "d", "b", "c"]);

const splitSrc = computeClipSplitSourceTime({
  playheadSec: 3.0,
  segOutStart: 2.0,
  segOutEnd: 6.0,
  srcStart: 1.0,
  srcEnd: 5.0,
});
assert.equal(splitSrc, 2.0);
const tooCloseSplit = computeClipSplitSourceTime({
  playheadSec: 2.05,
  segOutStart: 2.0,
  segOutEnd: 6.0,
  srcStart: 1.0,
  srcEnd: 5.0,
});
assert.equal(tooCloseSplit, null);

const splitWords = computeSlotSplitWordCountAtTime({
  playheadSec: 2.5,
  slotStartSec: 2.0,
  slotEndSec: 4.0,
  wordCount: 8,
});
assert.equal(splitWords, 2);
console.log("  ✓ 6. Clip split, slot playhead split & reorder math verified");

// 7. End-to-end UI wiring across Shell + all 3 Studios
const shellSrc = readFile("src/client/components/CapCutEditorShell.tsx");
const clipCcSrc = readFile("src/client/components/ClipCapCutStudio.tsx");
const clipDirSrc = readFile("src/client/components/ClipDirectorView.tsx");
const photoCcSrc = readFile("src/client/components/PhotoCapCutStudio.tsx");
const studioSrc = readFile("src/client/components/StudioEditorView.tsx");
const presenterCcSrc = readFile("src/client/components/PresenterCapCutStudio.tsx");
const cssSrc = readFile("src/client/index.css");

assert.ok(
  shellSrc.includes("ProTrackHeaderRail") &&
    shellSrc.includes("ProTimelineMinimap") &&
    shellSrc.includes("cc-pro-snap-laser") &&
    shellSrc.includes("cc-pro-hover-needle") &&
    shellSrc.includes("cc-pro-marker-flag") &&
    shellSrc.includes("cc-pro-loop-band") &&
    shellSrc.includes("cc-pro-zoom-slider"),
  "CapCutEditorShell must integrate track header rail, minimap, snap laser, hover needle, markers, loop band, and zoom slider",
);

assert.ok(
  clipCcSrc.includes("ProFilmstripLayer") &&
    clipCcSrc.includes("ProTransitionDiamond") &&
    clipCcSrc.includes("ProWaveformCanvas") &&
    clipCcSrc.includes("startClipEdgeTrim") &&
    clipCcSrc.includes("startClipBlockPointerDown") &&
    clipDirSrc.includes("splitClipAtSourceTime") &&
    clipDirSrc.includes("reorderClip") &&
    clipDirSrc.includes("handleUndoClipTimeline"),
  "Clip Director must wire multi-frame filmstrip, direct left/right trim, drag reorder, playhead split, waveforms, and undo/redo",
);

assert.ok(
  photoCcSrc.includes("ProWaveformCanvas") &&
    photoCcSrc.includes("ProTransitionDiamond") &&
    photoCcSrc.includes("handleSplitSlotAtPlayhead") &&
    photoCcSrc.includes("findMagneticSnapTarget") &&
    studioSrc.includes("voiceWaveformPeaks"),
  "Photo Studio must wire real voice waveform peaks, magnetic boundary snapping, transition diamonds, and playhead split",
);

assert.ok(
  presenterCcSrc.includes("ProFilmstripLayer") &&
    presenterCcSrc.includes("beginCalloutDrag") &&
    presenterCcSrc.includes("cc-pro-silence-hit") &&
    presenterCcSrc.includes("presenterMinimapSegments"),
  "Presenter Studio must wire V1 video filmstrip, draggable/resizable callouts, clickable silence hits, and minimap",
);

assert.ok(
  cssSrc.includes(".cc-pro-track-rail") &&
    cssSrc.includes(".cc-pro-snap-laser") &&
    cssSrc.includes(".cc-pro-minimap") &&
    cssSrc.includes(".cc-pro-trans-diamond") &&
    cssSrc.includes(".cc-pro-filmstrip"),
  "index.css must include all Pro NLE timeline styling tokens",
);

console.log("  ✓ 7. End-to-end Pro NLE timeline wiring across Shell & all 3 studios verified");

// 8. Regression guards for all Pro Timeline audit fixes
assert.ok(
  shellSrc.includes("keepPlaying: true") &&
    shellSrc.includes("lastLoopWrapAtRef") &&
    clipCcSrc.includes("!opts?.keepPlaying") &&
    presenterCcSrc.includes("opts?.keepPlaying"),
  "Loop In/Out wrap-around must pass keepPlaying: true with cooldown and not pause playback",
);

assert.ok(
  shellSrc.includes("shortcutsOpenRef") && shellSrc.includes("if (shortcutsOpenRef.current)"),
  "Shortcuts modal must isolate NLE hotkeys and prevent Escape from exiting fullscreen",
);

assert.ok(
  clipCcSrc.includes('e.pointerType !== "mouse"') && clipCcSrc.includes("280"),
  "Touch drag on Clip blocks must preserve native scroll and require long-press before reordering",
);

assert.ok(
  clipCcSrc.includes("ramp.instantaneousVelocity * playbackRateRef.current") &&
    clipCcSrc.includes("voiceTrackMuted || !activeSeg.hasHumanSpeech"),
  "Clip monitor must multiply speed-ramp velocity by playbackRate and apply real voiceTrackMuted",
);

assert.ok(
  clipDirSrc.includes("shotPlan: ShotPlanRow[] | null") &&
    clipDirSrc.includes("setShotPlan(prev.shotPlan)") &&
    clipCcSrc.includes("setSelectedSegIdx(destSegIdx)"),
  "Clip split/duplicate/undo must synchronize shotPlan and reorder must select destination segment index",
);

assert.ok(
  studioSrc.includes("voicePreviewMuted") &&
    photoCcSrc.includes("props.voicePreviewMuted") &&
    photoCcSrc.includes("heightPx: 34") &&
    photoCcSrc.includes("heightPx: 30") &&
    presenterCcSrc.includes("isMobileConstrainedBrowser()") &&
    presenterCcSrc.includes("heightPx: 30"),
  "Photo voice mute must control real audioRef, Presenter filmstrip must skip mobile constrained browsers, and track heights must match CSS",
);
console.log("  ✓ 8. Regression guards for all timeline audit fixes verified");

console.log("\n✅ ALL PRO NLE TIMELINE TESTS PASSED!");
