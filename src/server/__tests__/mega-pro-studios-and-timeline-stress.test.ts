import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildAllClipsTimeline,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  evaluateCinemaSpeedRamp,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine.js";
import {
  enhanceCarPhotoWithGeminiAi,
} from "../../shared/photo-studio-ai.js";
import {
  BUILTIN_PRO_STYLE_PRESETS,
} from "../../shared/pro-editor-presets.js";
import {
  buildProRulerTicks,
  computeClipSplitSourceTime,
  computeSlotSplitWordCountAtTime,
  extractWaveformPeaksFromAudioBuffer,
  extractWaveformPeaksFromChannelData,
  findMagneticSnapTarget,
  formatProTimecode,
  formatRulerLabel,
  normalizeLoopRange,
} from "../../shared/pro-timeline-utils.js";

function makeClip(
  idx: number,
  duration: number,
  overrides?: Partial<ClipOpticalSummary>,
): ClipOpticalSummary {
  return {
    clipIndex: idx,
    clipId: `clip_mega_${idx}`,
    filename: `clip_${idx}.mp4`,
    duration,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: 126,
    stdLuma: 46,
    p5Luma: 16,
    p95Luma: 238,
    meanSaturation: 42,
    warmthBias: 0,
    sharpnessScore: 0.85,
    subjectCenterX: 0.5,
    subjectCenterY: 0.5,
    subjectWidthRatio: 0.82,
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
    trimEndSec: duration,
    zone: "exterior",
    zoneConfidence: 0.95,
    shotTag: "ext_front_34",
    shotLabelBg: "Екстериор",
    exactBadgeBg: "ЕКСТЕРИОР • ОТПРЕД",
    ...overrides,
  };
}

async function main() {
  console.log("=== MEGA SUITE 2: Pro NLE Timeline, Clip/Photo/Presenter Studios & AI Photo Studio ===");

  // ---------------------------------------------------------------------------
  // 1. Pro Timeline Ruler Carry-Over, Timecodes, Magnetic Snap & Loop Fuzzing
  // ---------------------------------------------------------------------------
  console.log("1️⃣  Testing Pro Timeline ruler minute carry-over, stereo waveforms & 250x loop fuzzing...");
  assert.equal(formatRulerLabel(59.99, false), "01:00", "59.99s must carry over to 01:00 instead of 00:60");
  assert.equal(formatRulerLabel(59.96, true), "01:00", "59.96s sub-second rounds cleanly to 01:00 instead of 00:59.0 or 00:60");
  assert.equal(formatRulerLabel(59.89, true), "00:59.9", "59.89s sub-second formats as 00:59.9");
  assert.equal(formatRulerLabel(119.999, false), "02:00", "119.999s must carry over to 02:00");
  assert.equal(formatRulerLabel(0, false), "00:00");
  assert.equal(formatProTimecode(61.5, "smpte", 60), "01:01:30");

  const ticks = buildProRulerTicks(65, 120);
  for (const tick of ticks) {
    if (tick.label) {
      assert.ok(
        !/:60(?:\.|$)/.test(tick.label),
        `Ruler tick at ${tick.sec}s emitted invalid 60-second label "${tick.label}"`,
      );
    }
  }

  // Stereo AudioBuffer waveform mixing: Channel 0 silent, Channel 1 loud 440Hz sine wave
  const ch0Silent = new Float32Array(4800);
  const ch1RightOnly = new Float32Array(4800);
  for (let i = 0; i < ch1RightOnly.length; i++) {
    ch1RightOnly[i] = 0.88 * Math.sin((2 * Math.PI * 440 * i) / 48000);
  }
  const fakeStereoAudioBuffer = {
    numberOfChannels: 2,
    length: 4800,
    duration: 0.1,
    sampleRate: 48000,
    getChannelData: (ch: number) => (ch === 0 ? ch0Silent : ch1RightOnly),
    copyFromChannel: () => {},
    copyToChannel: () => {},
  } as unknown as AudioBuffer;
  const stereoPeaks = extractWaveformPeaksFromAudioBuffer(fakeStereoAudioBuffer, 64);
  assert.equal(stereoPeaks.length, 64);
  const maxStereoPeak = Math.max(...stereoPeaks);
  assert.ok(
    maxStereoPeak > 0.5,
    `Right-channel-only stereo audio must produce visible waveform peaks (> 0.5), got ${maxStereoPeak}`,
  );
  const mixedDirect = extractWaveformPeaksFromChannelData(ch0Silent, 32, ch1RightOnly);
  assert.equal(mixedDirect.length, 32);
  assert.ok(Math.max(...mixedDirect) > 0.5);

  // 250-iteration property fuzzing of normalizeLoopRange
  const oddInputs: Array<[number, number, number, number | undefined]> = [
    [Number.NaN, 5, 20, 0.5],
    [4, Number.NaN, 20, 0.5],
    [15, 3, 20, 0.5], // inverted inSec > outSec -> auto-swapped!
    [-10, 999, 12, 0.5],
    [2, 2.01, 0.6, 0.5], // minSpanSec (0.5) > 0.5 * durationSec
    [0, 0, 1.0, 0.5],
  ];
  for (let i = 0; i < 250; i++) {
    const dur = i < oddInputs.length ? oddInputs[i][2] : Math.max(0.6, ((i * 17) % 40) * 0.75);
    const rawIn = i < oddInputs.length ? oddInputs[i][0] : ((i * 31) % 50) - 10;
    const rawOut = i < oddInputs.length ? oddInputs[i][1] : ((i * 13) % 50) - 5;
    const minSpan = i < oddInputs.length ? oddInputs[i][3] : 0.4;
    const res = normalizeLoopRange({ inSec: rawIn, outSec: rawOut, enabled: true }, dur, minSpan);
    assert.ok(res !== null);
    assert.ok(Number.isFinite(res.inSec) && Number.isFinite(res.outSec));
    assert.ok(res.inSec >= 0 && res.outSec <= dur + 1e-9);
    assert.ok(res.outSec > res.inSec, `outSec (${res.outSec}) must strictly exceed inSec (${res.inSec})`);
  }

  // Inverted loop range specifically preserves [3, 15]
  const swappedLoop = normalizeLoopRange({ inSec: 15, outSec: 3, enabled: true }, 20, 0.5);
  assert.deepEqual(swappedLoop, { inSec: 3, outSec: 15, enabled: true });

  // Magnetic snap verification
  const snap = findMagneticSnapTarget(4.97, [{ sec: 5.0, kind: "cut" }], 100, { thresholdPx: 8 });
  assert.equal(snap.snapped, true);
  assert.equal(snap.sec, 5.0);
  console.log("   ✔ Ruler carry-over, stereo waveform peaks, magnetic snap & 250x loop fuzzing passed.");

  // ---------------------------------------------------------------------------
  // 2. Non-Linear Speed-Ramp Playhead Split & Word-Slot Split Accuracy
  // ---------------------------------------------------------------------------
  console.log("2️⃣  Testing non-linear speed-ramp playhead split & Photo Studio word-slot split...");
  for (const style of ["hero_reveal", "cinema_velocity", "gentle_settle"] as const) {
    const outDur = 4.0;
    const srcStart = 2.0;
    const srcEnd = 8.0;
    for (const u of [0.2, 0.35, 0.5, 0.72, 0.85]) {
      const ramp = evaluateCinemaSpeedRamp(
        {
          startSec: srcStart,
          endSec: srcEnd,
          outStart: 0,
          outEnd: outDur,
          speed: 1.5,
          speedRamp: style,
          hasHumanSpeech: false,
          audioRole: "broll",
        },
        u * outDur,
      );
      assert.ok(ramp.normalizedProgress >= 0 && ramp.normalizedProgress <= 1);
      assert.ok(ramp.srcT > srcStart && ramp.srcT < srcEnd);
    }
  }
  const linearSplit = computeClipSplitSourceTime({
    playheadSec: 3.5,
    segOutStart: 2.0,
    segOutEnd: 5.0,
    srcStart: 10.0,
    srcEnd: 16.0,
    minFragmentSec: 0.25,
  });
  assert.equal(linearSplit, 13.0);

  const slotWordSplit = computeSlotSplitWordCountAtTime({
    playheadSec: 4.0,
    slotStartSec: 2.0,
    slotEndSec: 6.0,
    wordCount: 10,
  });
  assert.equal(slotWordSplit, 5, "Midpoint playhead on 10-word slot must split at word 5");
  console.log("   ✔ Non-linear speed-ramp & word-slot playhead splits verified.");

  // ---------------------------------------------------------------------------
  // 3. Clip Director Engine: Sub-0.25s Tight Trim Guard & Manual Crop Preservation
  // ---------------------------------------------------------------------------
  console.log("3️⃣  Testing Clip Director sub-0.25s manual trim clamp & manual crop preservation...");

  // Case A: User manually trimmed a 14s clip tightly to [2.00s .. 2.15s] (span 0.15s <= 0.25s)
  const tightClip = makeClip(0, 14.0, {
    trimStartSec: 2.0,
    trimEndSec: 2.15,
    manualCropXRatio: 0.18,
    manualCropYRatio: 0.74,
  });
  const tightTimeline = buildAllClipsTimeline({
    clips: [tightClip],
    voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, mode: "human_only" },
    carSoundConfig: { ...DEFAULT_CAR_SOUND_CONFIG, enabled: false },
    ttsDurationSec: 0,
    outroEnabled: false,
  });
  assert.ok(tightTimeline.segments.length >= 1);
  for (const seg of tightTimeline.segments) {
    assert.ok(
      seg.endSec <= 2.35,
      `Tight manual trim [2.0, 2.15] must clamp to ~2.30s instead of exploding to 14.0s (got endSec=${seg.endSec})`,
    );
    assert.equal(seg.cropXRatio, 0.18, "manualCropXRatio must be preserved");
    assert.equal(seg.cropYRatio, 0.74, "manualCropYRatio must be preserved");
  }

  // Case B: Spliced startup_and_rev engine clip + Pass-3 B-roll continuation cuts preserve manualCropX/Y!
  const engineSpliceClip = makeClip(0, 18.0, {
    audioRole: "car_sound",
    engineEventRole: "startup_and_rev",
    engineSpliceStartupWindow: { startSec: 1.0, endSec: 2.4 },
    engineSpliceRevWindow: { startSec: 11.0, endSec: 13.5 },
    manualCropXRatio: 0.27,
    manualCropYRatio: 0.69,
  });
  const brollLongClip = makeClip(1, 12.0, {
    zone: "interior",
    shotTag: "int_cockpit",
    shotLabelBg: "Интериор • Волан",
    exactBadgeBg: "ИНТЕРИОР • ВОЛАН",
    manualCropXRatio: 0.81,
    manualCropYRatio: 0.31,
    sourceBinaryId: "shared_idb_blob_0",
  });

  const multiTimeline = buildAllClipsTimeline({
    clips: [engineSpliceClip, brollLongClip],
    voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, mode: "tts_only" },
    carSoundConfig: { ...DEFAULT_CAR_SOUND_CONFIG, enabled: true, placement: "synced_clip" },
    ttsDurationSec: 14.5,
    outroEnabled: false,
    voiceoverText:
      "Чуйте този двигател отвън. Вътре в кокпита ви посреща спортен волан, дигитално табло и премиум озвучаване.",
  });

  const clip0Segs = multiTimeline.segments.filter((s) => s.clipIndex === 0);
  const clip1Segs = multiTimeline.segments.filter((s) => s.clipIndex === 1);
  assert.ok(clip0Segs.length >= 2, `Expected >= 2 spliced startup+rev segments, got ${clip0Segs.length}`);
  for (const s of clip0Segs) {
    assert.equal(s.cropXRatio, 0.27, `Spliced engine cut lost manualCropXRatio: ${s.cropXRatio}`);
    assert.equal(s.cropYRatio, 0.69, `Spliced engine cut lost manualCropYRatio: ${s.cropYRatio}`);
  }
  assert.ok(clip1Segs.length >= 1);
  for (const s of clip1Segs) {
    assert.equal(s.cropXRatio, 0.81, `B-roll cut lost manualCropXRatio: ${s.cropXRatio}`);
    assert.equal(s.cropYRatio, 0.31, `B-roll cut lost manualCropYRatio: ${s.cropYRatio}`);
  }
  console.log("   ✔ Tight sub-0.25s trim guard & manualCropX/Y preservation on spliced/continuation cuts verified.");

  // ---------------------------------------------------------------------------
  // 4. Built-in Presets Framing Consistency & AI Photo Studio Interior Routing / Thought Filtering
  // ---------------------------------------------------------------------------
  console.log("4️⃣  Testing Pro Style Presets framing parity & AI Photo Studio interior scene routing...");
  const amgPreset = BUILTIN_PRO_STYLE_PRESETS.find((p) => p.id === "isauto_amg_sport");
  assert.ok(amgPreset, "isauto_amg_sport preset must exist");
  assert.equal(amgPreset.photoFramingMode, "full_bleed_pan");
  assert.equal(
    amgPreset.photoLayout?.carVisibilityMode,
    "full_bleed",
    "isauto_amg_sport photoLayout.carVisibilityMode must match full_bleed_pan",
  );

  for (const preset of BUILTIN_PRO_STYLE_PRESETS) {
    if (preset.photoFramingMode === "full_bleed_pan" && preset.photoLayout?.carVisibilityMode) {
      assert.notEqual(
        preset.photoLayout.carVisibilityMode,
        "car_stage",
        `Preset ${preset.id} has contradictory full_bleed_pan + car_stage`,
      );
    }
  }

  // Mock Gemini image generation endpoint to verify:
  // 1) shotZone === "interior" automatically routes to INTERIOR prompt even if exterior sceneId was selected
  // 2) Gemini 2.5 `thought: true` intermediate image parts are ignored in favor of the final non-thought output image
  const origFetch = globalThis.fetch;
  let capturedPromptText = "";
  const thoughtPngB64 = Buffer.alloc(600, 0x41).toString("base64");
  const finalPngB64 = Buffer.alloc(600, 0x5a).toString("base64");

  globalThis.fetch = (async (_url, init) => {
    const bodyObj = JSON.parse(String(init?.body || "{}"));
    const parts = bodyObj?.contents?.[0]?.parts || [];
    const textPart = parts.find((p: any) => typeof p.text === "string");
    if (textPart) capturedPromptText = textPart.text;

    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, inlineData: { mimeType: "image/png", data: thoughtPngB64 } },
                { inlineData: { mimeType: "image/png", data: finalPngB64 } },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const aiRes = await enhanceCarPhotoWithGeminiAi({
      apiKey: "test-photo-ai-key",
      imageBase64: Buffer.from("FAKE_JPEG_INPUT").toString("base64"),
      mimeType: "image/jpeg",
      sceneId: "sunset_varna_promenade", // Exterior scene left selected by user!
      shotZone: "interior", // Interior photo!
    });
    assert.ok(
      /INTERIOR|CABIN|dashboard|upholstery/i.test(capturedPromptText),
      `Interior shotZone must route to interior_detail_pro prompt instead of sunset beach! Got: "${capturedPromptText.slice(0, 180)}"`,
    );
    assert.equal(
      aiRes.imageBase64,
      finalPngB64,
      "Must select final non-thought image part instead of intermediate thought=true draft!",
    );
  } finally {
    globalThis.fetch = origFetch;
  }
  console.log("   ✔ Preset framing parity, interior AI scene auto-routing & Gemini thought-part filtering verified.");

  // ---------------------------------------------------------------------------
  // 5. Cross-Studio Source Invariants (Cyrillic Shortcuts, Track Locks & Standalone Zone Badge)
  // ---------------------------------------------------------------------------
  console.log("5️⃣  Verifying Cyrillic e.code shortcuts, track-lock guards & standalone zoneIndicatorEnabled...");
  const repoRoot = process.cwd();
  const readSrc = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

  const shellSrc = readSrc("src/client/components/CapCutEditorShell.tsx");
  const photoStudioSrc = readSrc("src/client/components/PhotoStudioView.tsx");
  const photoCcSrc = readSrc("src/client/components/PhotoCapCutStudio.tsx");
  const clipCcSrc = readSrc("src/client/components/ClipCapCutStudio.tsx");
  const presenterCcSrc = readSrc("src/client/components/PresenterCapCutStudio.tsx");
  const clipSessionSrc = readSrc("src/client/clip-session-store.ts");
  const browserClipRendererSrc = readSrc("src/client/clip-director-renderer.ts");
  const serverClipRendererSrc = readSrc("src/server/clip-director-server-renderer.ts");

  for (const keyCode of ["KeyZ", "KeyY", "KeyS", "KeyB", "KeyJ", "KeyK", "KeyL", "KeyM", "KeyI", "KeyO"]) {
    assert.ok(
      shellSrc.includes(`"${keyCode}"`),
      `CapCutEditorShell must match physical e.code "${keyCode}" for Bulgarian Cyrillic keyboard support`,
    );
  }
  assert.ok(
    photoStudioSrc.includes('"KeyZ"') && photoStudioSrc.includes('"KeyY"'),
    "PhotoStudioView must match physical e.code KeyZ/KeyY for Bulgarian Cyrillic keyboard support",
  );
  assert.ok(
    photoCcSrc.includes("disabled: photoTrackLocked") &&
      clipCcSrc.includes("videoTrackLocked") &&
      presenterCcSrc.includes("subsTrackLocked"),
    "All 3 CapCut studios must enforce track locks on contextual mutating actions",
  );
  assert.ok(
    clipCcSrc.includes("const hasEngineTrack = Boolean(carSoundRawBuffer);") &&
      !clipCcSrc.includes("const [engineTrackMuted, setEngineTrackMuted]"),
    "ClipCapCutStudio must keep A2 Engine track visible when muted with a single source of truth",
  );
  assert.ok(
    clipSessionSrc.includes("sourceBinaryId"),
    "clip-session-store must deduplicate 8MB IndexedDB binary chunks via sourceBinaryId across split/duplicated clips",
  );
  assert.ok(
    browserClipRendererSrc.includes("input.brandingEnabled || input.zoneIndicatorEnabled !== false") &&
      serverClipRendererSrc.includes("params.brandingEnabled || params.zoneIndicatorEnabled") &&
      serverClipRendererSrc.includes("if (params.zoneIndicatorEnabled && seg)"),
    "Both browser and server clip renderers (including HUD cache key) must render standalone zoneIndicatorEnabled when brandingEnabled is OFF",
  );
  console.log("   ✔ Cross-studio Cyrillic shortcuts, track locks, IndexedDB dedup & standalone zone badge verified.");

  console.log("\n✅ MEGA SUITE 2 PASSED 100%!");
}

main().catch((err) => {
  console.error("❌ MEGA SUITE 2 FAILED:", err);
  process.exit(1);
});
