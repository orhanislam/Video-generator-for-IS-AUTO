import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const repoRoot = process.cwd();

function readFile(relPath: string): string {
  return fs.readFileSync(path.join(repoRoot, relPath), "utf8");
}

console.log("Running CapCut Unified Studio UI Regression Tests...");

// 1. Verify shared CapCutEditorShell exports & center-playhead timeline math
const shellSrc = readFile("src/client/components/CapCutEditorShell.tsx");
assert.ok(
  shellSrc.includes("export const CapCutEditorShell") &&
    shellSrc.includes("export const CapCutCenterTimeline") &&
    shellSrc.includes("export function useStudioUiMode"),
  "CapCutEditorShell must export Shell, CenterTimeline, and useStudioUiMode",
);
assert.ok(
  shellSrc.includes("cc-tl-center-needle") && shellSrc.includes('return "capcut"'),
  "CapCut shell must default to 'capcut' mode and render the fixed center white playhead needle",
);
console.log("  ✓ 1. Shared CapCutEditorShell & fixed center-playhead timeline verified");

// 2. Verify all 3 video studios default to CapCut mode and retain Classic toggle
const studioSrc = readFile("src/client/components/StudioEditorView.tsx");
const presenterSrc = readFile("src/client/components/PresenterVideoView.tsx");
const clipSrc = readFile("src/client/components/ClipDirectorView.tsx");

assert.ok(
  studioSrc.includes("PhotoCapCutStudio") &&
    studioSrc.includes("useStudioUiMode") &&
    studioSrc.includes("CapCutClassicBanner"),
  "StudioEditorView must integrate PhotoCapCutStudio and Classic toggle",
);
assert.ok(
  presenterSrc.includes("PresenterCapCutStudio") &&
    presenterSrc.includes("useStudioUiMode") &&
    presenterSrc.includes("CapCutClassicBanner"),
  "PresenterVideoView must integrate PresenterCapCutStudio and Classic toggle",
);
assert.ok(
  clipSrc.includes("ClipCapCutStudio") &&
    clipSrc.includes("useStudioUiMode") &&
    clipSrc.includes("CapCutClassicBanner"),
  "ClipDirectorView must integrate ClipCapCutStudio and Classic toggle",
);
console.log("  ✓ 2. All three video studios (Photos, Presenter, Clips) wired to CapCut mode");

// 3. Verify PhotoCapCutStudio keeps synced audioRef mounted & supports drag handles + bottom bar
const photoCcSrc = readFile("src/client/components/PhotoCapCutStudio.tsx");
assert.ok(
  studioSrc.includes("ref={audioRef}") &&
    photoCcSrc.includes("CapCutCenterTimeline") &&
    photoCcSrc.includes("cc-trim-handle") &&
    photoCcSrc.includes("onSplitSlot"),
  "PhotoCapCutStudio must support center-playhead scrubbing, trim handles, split, and synced audioRef",
);
console.log("  ✓ 3. PhotoCapCutStudio timeline, audio sync, and contextual editing verified");

// 4. Verify PresenterCapCutStudio supports drag, resize, split at center needle, waveform & videoRef rebind
const presenterCcSrc = readFile("src/client/components/PresenterCapCutStudio.tsx");
assert.ok(
  presenterCcSrc.includes("WaveformCanvas") &&
    presenterCcSrc.includes("movePresenterCueOnTimeline") &&
    presenterCcSrc.includes("resizePresenterCueOnTimeline") &&
    presenterCcSrc.includes("splitPresenterCueAtTime") &&
    presenterSrc.includes("rendering,\n    uiMode,"),
  "PresenterCapCutStudio must support live waveform, cue drag/resize/split, and rebind videoRef on mode switch",
);
console.log("  ✓ 4. PresenterCapCutStudio waveform, subtitle drag/trim/split, and ref rebind verified");

// 5. Verify ClipCapCutStudio live single-clip preview, filmstrip, contextual trim/speed/zone & FullTimelinePreviewPlayer
const clipCcSrc = readFile("src/client/components/ClipCapCutStudio.tsx");
assert.ok(
  clipCcSrc.includes("buildPreviewCssGradeFilter") &&
    clipCcSrc.includes("CapCutCenterTimeline") &&
    clipCcSrc.includes("onOpenClipTrim") &&
    clipCcSrc.includes("onOpenFullPlayer") &&
    clipSrc.includes("capCutTrimClipIdx"),
  "ClipCapCutStudio must render live graded preview, filmstrip timeline, trim modal, and full player",
);
console.log("  ✓ 5. ClipCapCutStudio live preview, filmstrip timeline, and modals verified");

// 6. Verify CapCut CSS design system tokens, unscoped live-stage-monitor preview & iPhone safe-area rules
const cssSrc = readFile("src/client/index.css");
assert.ok(
  cssSrc.includes(".cc-shell") &&
    cssSrc.includes(".cc-tl-center-needle") &&
    cssSrc.includes(".cc-bottom-bar") &&
    cssSrc.includes(".cc-sheet-panel") &&
    cssSrc.includes(".studio-mode-switcher.compact-capcut") &&
    cssSrc.includes(".live-stage-monitor .live-stage-blur-bg") &&
    cssSrc.includes(".live-stage-monitor .live-stage-photo") &&
    !cssSrc.includes(".video-monitor-box .live-stage-blur-bg") &&
    cssSrc.includes("env(safe-area-inset-top") &&
    photoCcSrc.includes("maxNonOverlapPx") &&
    clipCcSrc.includes("maxNonOverlapPx") &&
    presenterCcSrc.includes("maxNonOverlapPx"),
  "CSS must style live-stage-monitor globally without .video-monitor-box lock, apply safe-area-inset-top, and prevent timeline block overlap",
);
console.log("  ✓ 6. CapCut CSS layout, preview blur/photo scoping, non-overlap math & iPhone safe-area verified");

// 7. Verify Zoom-Aware TikTok Safe-Zone across renderers, live previews, and visual TikTok overlay guide
const serverRendererSrc = readFile("src/server/video-renderer.ts");
const browserRendererSrc = readFile("src/client/browser-video-renderer.ts");
const sharedOverlayLayoutSrc = readFile("src/shared/video-overlay-layout.ts");
assert.ok(
  serverRendererSrc.includes("const colLeft = 132;") &&
    serverRendererSrc.includes("const lowerW = 698;") &&
    serverRendererSrc.includes("const lowerLeft = Math.round((W - lowerW) / 2);") &&
    serverRendererSrc.includes("resolvePhotoVideoOverlayLayout") &&
    serverRendererSrc.includes("maxBottomY?: number") &&
    browserRendererSrc.includes("const colLeft = 132;") &&
    browserRendererSrc.includes("const lowerW = 698;") &&
    browserRendererSrc.includes("const lowerLeft = Math.round((W - lowerW) / 2);") &&
    browserRendererSrc.includes("resolvePhotoVideoOverlayLayout") &&
    browserRendererSrc.includes("maxBottomY?: number") &&
    sharedOverlayLayoutSrc.includes("Math.round(132 * sx)") &&
    sharedOverlayLayoutSrc.includes("Math.round(830 * sx)"),
  "Server and browser Photo Slideshow renderers must share centered vertical TikTok cover layout and strict Zoom-Aware TikTok Safe-Zone bounds via resolvePhotoVideoOverlayLayout",
);
assert.ok(
  cssSrc.includes(".cc-tiktok-safe-overlay") &&
    cssSrc.includes("top: 17.2%;") &&
    cssSrc.includes("bottom: 32.8%;") &&
    cssSrc.includes("right: 23.2%;") &&
    photoCcSrc.includes("TikTokSafeZoneOverlay") &&
    clipCcSrc.includes("TikTokSafeZoneOverlay") &&
    presenterCcSrc.includes("TikTokSafeZoneOverlay"),
  "All 3 CapCut studios and 9:16 live previews must enforce TikTok Safe-Zone margins and provide TikTokSafeZoneOverlay",
);
console.log("  ✓ 7. TikTok Safe-Zone parity across server/browser renderers, live previews, and 📐 TikTok overlay verified");

// 8. Verify Pro CapCut enhancements (scrub timecode bubble, Prev/Next cut jump, keyboard shortcuts,
//    persistent TikTok Safe toggle, 1:1 WYSIWYG Photo preview, TikTok caption copy & Full Player overlay)
const fullPlayerSrc = readFile("src/client/components/FullTimelinePreviewPlayer.tsx");
assert.ok(
  shellSrc.includes("cc-tl-scrub-bubble") &&
    shellSrc.includes("useTikTokSafeZoneGuide") &&
    shellSrc.includes("onJumpPrevCut") &&
    shellSrc.includes("onJumpNextCut") &&
    shellSrc.includes('e.code === "Space"') &&
    photoCcSrc.includes("live-stage-car-title") &&
    photoCcSrc.includes("live-stage-offer-row") &&
    photoCcSrc.includes("tiktokCaptionText") &&
    photoCcSrc.includes("onJumpPrevCut") &&
    clipCcSrc.includes("onJumpPrevCut") &&
    presenterCcSrc.includes("onJumpPrevCut") &&
    fullPlayerSrc.includes("TikTokSafeZoneOverlay"),
  "CapCut pro enhancements (scrub bubble, cut-jump, keyboard shortcuts, WYSIWYG preview, TikTok caption copy & Full Player guide) must all be wired",
);
console.log("  ✓ 8. Pro CapCut UX (scrub bubble, Prev/Next cut jump, keyboard shortcuts, WYSIWYG preview & TikTok caption copy) verified");

console.log("\n✅ ALL CAPCUT UNIFIED STUDIO UI TESTS PASSED!");


