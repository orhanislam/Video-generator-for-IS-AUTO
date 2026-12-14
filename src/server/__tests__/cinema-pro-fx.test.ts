import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  buildZeroDriftTransitionSchedule,
  DEFAULT_PRO_EDIT_CONFIG,
  evaluateCinemaColorScienceRgb,
  generateCinemaCubeLutText,
  normalizeProEditConfig,
} from "../../shared/cinema-pro-fx.js";
import {
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  resolveEffectiveColorGrade,
  type ClipOpticalSummary,
  type DirectorCutSegment,
} from "../../shared/clip-director-engine.js";
import {
  detectServerFfmpegFilters,
  renderStandaloneServerClipJob,
  type ServerClipRenderManifest,
} from "../clip-director-server-renderer.js";

const execFileAsync = promisify(execFile);

function makeSyntheticClipMeta(
  idx: number,
  zone: "exterior" | "interior",
  shotTag: ClipOpticalSummary["shotTag"],
  duration: number,
): ClipOpticalSummary {
  return {
    clipIndex: idx,
    clipId: `syn_clip_${idx}`,
    filename: `clip_${idx}.mp4`,
    duration,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: zone === "interior" ? 95 : 135,
    stdLuma: 42,
    p5Luma: 14,
    p95Luma: 238,
    meanSaturation: 45,
    warmthBias: 0,
    sharpnessScore: 0.78,
    subjectCenterX: 0.5,
    subjectCenterY: 0.52,
    subjectWidthRatio: 0.85,
    recommendedFraming: "smart_crop",
    autoExposureOffset: 0,
    autoTempOffset: 0,
    autoShadowsLift: 0,
    autoHighlightsRecover: 0,
    hasAudioTrack: false,
    hasHumanSpeech: false,
    speechRatio: 0,
    speechIntervals: [],
    peakAudioDb: -60,
    audioRole: "broll",
    included: true,
    trimStartSec: 0,
    trimEndSec: duration,
    zone,
    zoneConfidence: 0.95,
    shotTag,
    shotLabelBg: zone === "interior" ? "Интериор" : "Екстериор",
    exactBadgeBg: zone === "interior" ? "ИНТЕРИОР • САЛОН" : "ЕКСТЕРИОР • КУПЕ",
  };
}

async function main() {
  console.log("1️⃣  Testing 3D .cube LUT color science invariants...");
  const cinemaGrade = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG);
  assert.deepEqual(
    evaluateCinemaColorScienceRgb(0, 0, 0, cinemaGrade, {
      presetId: "luxury_auto_cinema",
      cinemaLutEnabled: true,
    }),
    [0, 0, 0],
    "Pure black must stay locked to [0,0,0]",
  );
  assert.deepEqual(
    evaluateCinemaColorScienceRgb(1, 1, 1, cinemaGrade, {
      presetId: "luxury_auto_cinema",
      cinemaLutEnabled: true,
    }),
    [1, 1, 1],
    "Pure white car paint specular must stay locked to [1,1,1]",
  );

  // Dealership neon grass/foliage should lose garish green saturation under cinema 3D LUT
  const [gR0, gG0, gB0] = evaluateCinemaColorScienceRgb(0.28, 0.72, 0.24, cinemaGrade, {
    presetId: "luxury_auto_cinema",
    cinemaLutEnabled: false,
  });
  const [gR1, gG1, gB1] = evaluateCinemaColorScienceRgb(0.28, 0.72, 0.24, cinemaGrade, {
    presetId: "luxury_auto_cinema",
    cinemaLutEnabled: true,
  });
  const sat0 = Math.max(gR0, gG0, gB0) - Math.min(gR0, gG0, gB0);
  const sat1 = Math.max(gR1, gG1, gB1) - Math.min(gR1, gG1, gB1);
  assert.ok(sat1 < sat0, `Expected 3D LUT foliage rolloff (${sat1.toFixed(3)} < ${sat0.toFixed(3)})`);

  const cubeText = generateCinemaCubeLutText(cinemaGrade, {
    size: 17,
    presetId: "luxury_auto_cinema",
    cinemaLutEnabled: true,
  });
  const cubeLines = cubeText.trim().split("\n");
  assert.equal(cubeLines[1], "LUT_3D_SIZE 17");
  assert.equal(cubeLines.length, 4 + 17 * 17 * 17, "Expected exact 4 header lines + 4913 RGB entries");
  console.log("   ✔ 3D .cube LUT math, white/black lock, foliage rolloff & 4,913-entry format passed.");

  console.log("2️⃣  Testing zero-drift transition scheduler across all 5 packs...");
  const sampleSegs: DirectorCutSegment[] = [
    {
      idx: 0,
      clipIndex: 0,
      clipId: "c0",
      startSec: 0,
      endSec: 2.0,
      speed: 1,
      speedRamp: "hero_reveal",
      zone: "exterior",
      shotTag: "ext_front_34",
      framing: "smart_crop",
      cropXRatio: 0.5,
      shotLabelBg: "Екстериор",
      overlayCaption: null,
      audioRole: "broll",
      hasHumanSpeech: false,
      keepOriginalAudio: false,
      outStart: 0,
      outEnd: 2.0,
      transitionIn: "none",
    },
    {
      idx: 1,
      clipIndex: 1,
      clipId: "c1",
      startSec: 0,
      endSec: 2.0,
      speed: 1,
      speedRamp: "cinema_velocity",
      zone: "exterior",
      shotTag: "ext_wheel",
      framing: "smart_crop",
      cropXRatio: 0.5,
      shotLabelBg: "Джанти",
      overlayCaption: null,
      audioRole: "broll",
      hasHumanSpeech: false,
      keepOriginalAudio: false,
      outStart: 2.0,
      outEnd: 4.0,
      transitionIn: "whip_zoom",
    },
    {
      idx: 2,
      clipIndex: 2,
      clipId: "c2",
      startSec: 0,
      endSec: 2.0,
      speed: 1,
      speedRamp: "gentle_settle",
      zone: "interior",
      shotTag: "int_dashboard",
      framing: "smart_crop",
      cropXRatio: 0.5,
      shotLabelBg: "Интериор",
      overlayCaption: null,
      audioRole: "broll",
      hasHumanSpeech: false,
      keepOriginalAudio: false,
      outStart: 4.0,
      outEnd: 6.0,
      transitionIn: "whip_zoom",
    },
  ];
  const autoSched = buildZeroDriftTransitionSchedule({
    segments: sampleSegs,
    outroDurationSec: 2.0,
    pack: "pro_auto",
    speedRampsEnabled: true,
  });
  assert.equal(autoSched.boundaries.length, 3);
  assert.equal(autoSched.boundaries[0].xfade, "zoomin", "Detail wheel shot should get zoomin");
  assert.equal(autoSched.boundaries[1].xfade, "hblur", "Exterior -> Interior should get optical hblur");
  assert.equal(autoSched.boundaries[2].xfade, "fadeblack", "Final clip -> Outro should get fadeblack");
  assert.ok(autoSched.segmentTailPadSec[0] > 0 && autoSched.segmentTailPadSec[1] > 0);

  const hardSched = buildZeroDriftTransitionSchedule({
    segments: sampleSegs,
    outroDurationSec: 2.0,
    pack: "hard_cut",
    speedRampsEnabled: true,
  });
  assert.deepEqual(hardSched.segmentTailPadSec, [0, 0, 0]);
  assert.deepEqual(normalizeProEditConfig(null), DEFAULT_PRO_EDIT_CONFIG);
  console.log("   ✔ Zero-drift transition planner verified for pro_auto, zone switch, detail & hard_cut.");

  console.log("3️⃣  Probing server FFmpeg Pro FX filter support...");
  const fxCap = await detectServerFfmpegFilters();
  console.log("   ✔ Detected FFmpeg capabilities:", {
    lut3d: fxCap.hasLut3d,
    cas: fxCap.hasCas,
    vidstab: fxCap.hasVidstab,
    xfade: fxCap.hasXfade,
    tmix: fxCap.hasTmix,
    framerate: fxCap.hasFramerate,
    rifeGpu: fxCap.hasRifeGpu,
  });
  assert.equal(fxCap.hasLut3d, true, "FFmpeg must support lut3d");
  assert.equal(fxCap.hasXfade, true, "FFmpeg must support xfade");

  console.log("4️⃣  Running FULL end-to-end 1080x1920 @ 60 FPS Pro FX server clip render...");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto-pro-fx-e2e-"));
  const stagingDir = path.join(tmpDir, "staging");
  await fs.mkdir(stagingDir, { recursive: true });

  const c0 = path.join(tmpDir, "clip0.mp4");
  const c1 = path.join(tmpDir, "clip1.mp4");
  const c2 = path.join(tmpDir, "clip2.mp4");
  try {
    await Promise.all([
      execFileAsync("ffmpeg", [
        "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1080x1920:r=30:d=2.4",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", c0,
      ]),
      execFileAsync("ffmpeg", [
        "-y", "-v", "error", "-f", "lavfi", "-i", "smptehdbars=s=1080x1920:r=30:d=2.4",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", c1,
      ]),
      execFileAsync("ffmpeg", [
        "-y", "-v", "error", "-f", "lavfi", "-i", "mandelbrot=s=1080x1920:r=30:maxiter=40", "-t", "2.4",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", c2,
      ]),
    ]);

    const jobId = `test_pro_fx_${Date.now()}`;
    const manifest: ServerClipRenderManifest = {
      clipsMeta: [
        makeSyntheticClipMeta(0, "exterior", "ext_front_34", 2.4),
        makeSyntheticClipMeta(1, "exterior", "ext_wheel", 2.4),
        makeSyntheticClipMeta(2, "interior", "int_dashboard", 2.4),
      ],
      selectedCarId: null,
      customTitle: "BMW M4 Competition 2024",
      customPriceEur: 74900,
      colorGrade: { ...DEFAULT_COLOR_GRADE_CONFIG, preset: "teal_orange_commercial" },
      voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, aiVoiceChoice: "none" },
      voiceoverText: "",
      socialCaption: "BMW M4 Competition — IS AUTO Варна",
      hashtags: ["#ISAUTO", "#BMWM4", "#Varna"],
      carSoundConfig: { ...DEFAULT_CAR_SOUND_CONFIG, enabled: false },
      brandingEnabled: true,
      zoneIndicatorEnabled: true,
      subtitlesEnabled: true,
      outroEnabled: true,
      speedRampsEnabled: true,
      proEdit: {
        transitionPack: "pro_auto",
        cinemaLutEnabled: true,
        stabilizationMode: "smooth",
        motionBlurOnRamps: true,
        rifeSlowMoEnabled: true,
        captionStyle: "capcut_pro",
        dynamicCameraMotion: true,
      },
      targetFps: 60,
    };

    const uploadedSlots = new Map<string, string>([
      ["clip_0", c0],
      ["clip_1", c1],
      ["clip_2", c2],
    ]);

    const t0 = Date.now();
    const job = await renderStandaloneServerClipJob({
      jobId,
      manifest,
      uploadedSlots,
      stagingDir,
      onJobTrack: (j) => {
        if (j.stageMessage) {
          console.log(`   [${j.progress}%] ${j.stageMessage}`);
        }
      },
    });
    const wallSec = ((Date.now() - t0) / 1000).toFixed(1);
    assert.equal(job.status, "completed", `Expected completed render, got ${job.status}: ${job.error || ""}`);
    assert.ok(job.videoFilePath, "Expected rendered videoFilePath");
    assert.ok(job.coverFilePath, "Expected rendered coverFilePath");

    const probeOut = await execFileAsync("ffprobe", [
      "-v", "error",
      "-show_entries", "stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels,duration",
      "-show_entries", "format=duration,size",
      "-of", "json",
      job.videoFilePath,
    ]);
    const parsed = JSON.parse(probeOut.stdout);
    const vStream = parsed.streams.find((s: any) => s.codec_type === "video");
    const aStream = parsed.streams.find((s: any) => s.codec_type === "audio");
    assert.ok(vStream, "Expected video stream");
    assert.ok(aStream, "Expected 48kHz AAC stereo audio stream");
    assert.equal(vStream.width, 1080);
    assert.equal(vStream.height, 1920);
    assert.equal(vStream.r_frame_rate, "60/1");
    assert.equal(aStream.codec_name, "aac");
    assert.equal(Number(aStream.sample_rate), 48000);
    const actualDur = Number(parsed.format.duration);
    const drift = Math.abs(actualDur - (job.durationSec || 0));
    assert.ok(
      drift < 0.06,
      `Expected zero-drift xfade duration (${actualDur.toFixed(3)}s vs timeline ${job.durationSec}s, drift=${drift.toFixed(3)}s)`,
    );
    const coverStat = await fs.stat(job.coverFilePath);
    assert.ok(coverStat.size > 5_000, "Expected non-empty cover JPEG");

    console.log(
      `   ✔ Real 1080×1920 @ 60 FPS Pro FX render PASSED in ${wallSec}s! Duration=${actualDur.toFixed(3)}s (drift=${drift.toFixed(3)}s), size=${(Number(parsed.format.size) / (1024 * 1024)).toFixed(2)} MB`,
    );

    // Clean up test output from renders dir + jobs ledger
    await fs.rm(job.videoFilePath, { force: true }).catch(() => {});
    await fs.rm(job.coverFilePath, { force: true }).catch(() => {});
    const { deleteJob } = await import("../storage.js");
    await deleteJob(jobId).catch(() => {});
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  console.log("\n✅ ALL PRO TIKTOK CINEMA FX TESTS PASSED!");
}

main().catch((err) => {
  console.error("❌ Pro Cinema FX test failed:", err);
  process.exit(1);
});
