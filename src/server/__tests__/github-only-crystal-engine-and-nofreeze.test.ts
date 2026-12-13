import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { ArrayBufferTarget, Muxer } from "mp4-muxer";
import {
  analyzeEngineStartupAndRevs,
  buildAllClipsTimeline,
  classifyClipEngineAudioEvent,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  enforceStartupBeforeRevClipOrder,
  sortClipsExteriorThenInterior,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine";
import {
  analyzeVideoAtmosphereForAudio,
  synthesizeHalalStudioAtmosphereStereo,
} from "../../shared/halal-natural-audio";
import { demuxMp4VideoTrack } from "../../shared/mp4-video-demuxer";
import {
  buildAvcDecoderConfigRecord,
  createVideoChunkSanitizer,
} from "../../shared/webcodecs-audio-mux-guard";
import {
  seekFastForRender,
  selectOptimalH264EncoderConfig,
} from "../../client/clip-director-renderer";

function makeClipMeta(
  overrides: Partial<ClipOpticalSummary> & { clipIndex: number; clipId: string },
): ClipOpticalSummary {
  const { clipIndex, clipId, ...rest } = overrides;
  return {
    clipIndex,
    clipId,
    filename: rest.filename || `${clipId}.MOV`,
    duration: rest.duration ?? 4.2,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: 132,
    stdLuma: 44,
    p5Luma: 18,
    p95Luma: 230,
    meanSaturation: 54,
    warmthBias: 2,
    sharpnessScore: 30,
    subjectCenterX: 0.5,
    subjectCenterY: 0.52,
    subjectWidthRatio: 0.66,
    recommendedFraming: "smart_crop",
    autoExposureOffset: 0,
    autoTempOffset: 0,
    autoShadowsLift: 0,
    autoHighlightsRecover: 0,
    hasAudioTrack: true,
    hasHumanSpeech: false,
    speechRatio: 0,
    speechIntervals: [],
    peakAudioDb: -10,
    audioRole: rest.audioRole ?? "broll",
    included: true,
    trimStartSec: 0,
    trimEndSec: rest.duration ?? 4.2,
    zone: rest.zone ?? "exterior",
    shotTag: rest.shotTag ?? "ext_front_34",
    ...rest,
  };
}

async function testNoFreezeH264DemuxerAvcCAndSeekSettle(): Promise<void> {
  console.log(
    "1. Testing 0-B-frame H.264 Level 5.0 selection, ISO-14496-15 High-Profile avcC extension, MP4 demuxer, and non-canceling iOS video seek...",
  );

  // 1a. Verify 0-B-frame Constrained Baseline Level 5.0 (`avc1.42e032`) is chosen first on iOS portrait 1080x1920
  const prevVE = (globalThis as any).VideoEncoder;
  try {
    (globalThis as any).VideoEncoder = {
      async isConfigSupported() {
        return { supported: true };
      },
    };
    const cfg = await selectOptimalH264EncoderConfig(1080, 1920, 30, 32.0);
    assert.ok(cfg);
    assert.equal(
      cfg.codec,
      "avc1.42e032",
      "Must prioritize 0-B-frame Constrained Baseline Level 5.0 so Apple VTCompressionSession never emits out-of-order B-frame PTS!",
    );
    assert.equal(cfg.latencyMode, "realtime");
    assert.equal(cfg.bitrate, 16_000_000);
  } finally {
    if (prevVE === undefined) delete (globalThis as any).VideoEncoder;
    else (globalThis as any).VideoEncoder = prevVE;
  }

  // 1b. Verify High-Profile SPS (profile_idc = 100 = 0x64) includes mandatory 4-byte ISO/IEC 14496-15 extension in avcC!
  const fakeHighProfileSps = new Uint8Array([0x67, 0x64, 0x00, 0x32, 0xac, 0xd9, 0x40]);
  const fakePps = new Uint8Array([0x68, 0xeb, 0xe3, 0xcb, 0x22, 0xc0]);
  const avcCHigh = buildAvcDecoderConfigRecord(fakeHighProfileSps, fakePps);
  // 6 header + 2 spsLen + 7 sps + 1 ppsCnt + 2 ppsLen + 6 pps + 4 High-Profile ext = 28 bytes
  assert.equal(
    avcCHigh.byteLength,
    28,
    "High-Profile avcC record MUST append the mandatory 4-byte chroma/bit-depth extension for Apple VideoToolbox",
  );
  assert.equal(avcCHigh[24], 0xfd, "chroma_format_idc=1 (4:2:0) byte");
  assert.equal(avcCHigh[25], 0xf8, "bit_depth_luma_minus8=0 byte");
  assert.equal(avcCHigh[26], 0xf8, "bit_depth_chroma_minus8=0 byte");
  assert.equal(avcCHigh[27], 0x00, "numOfSequenceParameterSetExt=0 byte");

  // Baseline SPS (profile_idc = 66 = 0x42) must NOT append High-Profile extension
  const fakeBaselineSps = new Uint8Array([0x67, 0x42, 0xe0, 0x32, 0xda, 0x01]);
  const avcCBase = buildAvcDecoderConfigRecord(fakeBaselineSps, fakePps);
  assert.equal(avcCBase.byteLength, 23);

  // 1c. Verify VideoChunkSanitizer produces strictly monotonic PTS (zero duplicate timestamps even if B-frames arrive!)
  const sanitizer = createVideoChunkSanitizer({
    container: "mp4",
    width: 1080,
    height: 1920,
    fps: 30,
    codec: "avc1.42e032",
  });
  const annexBIdr = new Uint8Array([
    0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xe0, 0x32, 0xda, 0x01,
    0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c, 0x80,
    0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21,
  ]);
  const annexBP = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x41, 0x9a, 0x22, 0x11]);

  // Simulate out-of-order PTS: 0 -> 66666 -> 33333 -> 100000
  const emittedPts = [
    sanitizer.sanitize({ data: annexBIdr, type: "key", timestamp: 0, duration: 33333 }).timestampUs,
    sanitizer.sanitize({ data: annexBP, type: "delta", timestamp: 66666, duration: 33333 }).timestampUs,
    sanitizer.sanitize({ data: annexBP, type: "delta", timestamp: 33333, duration: 33333 }).timestampUs,
    sanitizer.sanitize({ data: annexBP, type: "delta", timestamp: 100000, duration: 33333 }).timestampUs,
  ];
  assert.equal(emittedPts.length, 4);
  for (let i = 1; i < emittedPts.length; i++) {
    assert.ok(
      emittedPts[i] > emittedPts[i - 1],
      `Emitted PTS must be strictly increasing (zero 0-delta stts freeze!), got ${emittedPts.join(", ")}`,
    );
  }

  // 1d. Verify pure TypeScript ISO-BMFF MP4 Video Demuxer parses real muxed MP4 buffers accurately!
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: "avc", width: 1080, height: 1920 },
    fastStart: "in-memory",
  });
  const muxSanitizer = createVideoChunkSanitizer({
    container: "mp4",
    width: 1080,
    height: 1920,
    fps: 30,
    codec: "avc1.42e032",
  });
  for (let f = 0; f < 15; f++) {
    const isKey = f % 5 === 0;
    const clean = muxSanitizer.sanitize({
      data: isKey ? annexBIdr : annexBP,
      type: isKey ? "key" : "delta",
      timestamp: f * 33333,
      duration: 33333,
    });
    muxer.addVideoChunkRaw(
      clean.data,
      clean.type,
      clean.timestampUs,
      clean.durationUs,
      clean.meta as EncodedVideoChunkMetadata | undefined,
    );
  }
  muxer.finalize();

  const demuxed = demuxMp4VideoTrack(target.buffer);
  assert.ok(demuxed, "demuxMp4VideoTrack must parse valid H.264 MP4 container");
  assert.equal(demuxed.samples.length, 15, "Must extract all 15 video samples");
  assert.equal(demuxed.codedWidth, 1080);
  assert.equal(demuxed.codedHeight, 1920);
  assert.equal(demuxed.isHdrOrDolbyVision, false);
  assert.ok(
    demuxed.webCodecsCodec.startsWith("avc1."),
    `Expected avc1.* codec string, got ${demuxed.webCodecsCodec}`,
  );
  assert.equal(demuxed.samples[0].isKeyframe, true);
  assert.equal(demuxed.samples[5].isKeyframe, true);
  assert.equal(demuxed.samples[1].isKeyframe, false);

  // 1e. Verify `seekFastForRender` waits for an in-flight slow 4K GOP seek (`video.seeking === true`) instead of canceling at 95ms!
  let currentT = 0;
  let isSeeking = true;
  const listeners = new Map<string, Set<() => void>>();
  const mockSlow4kVideo = {
    duration: 10.0,
    readyState: 4,
    get currentTime() {
      return currentT;
    },
    set currentTime(val: number) {
      isSeeking = true;
      setTimeout(() => {
        currentT = val;
        isSeeking = false;
        for (const fn of listeners.get("seeked") || []) fn();
      }, 175); // 175ms realistic 4K60 HEVC GOP decode (would have been killed by old 95ms timeout!)
    },
    get seeking() {
      return isSeeking;
    },
    addEventListener(ev: string, fn: () => void) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
    },
    removeEventListener(ev: string, fn: () => void) {
      listeners.get(ev)?.delete(fn);
    },
  } as unknown as HTMLVideoElement;

  // Complete an in-flight seek after 120ms, then perform the new seek (175ms) -> total ~295ms, ZERO frame drop!
  setTimeout(() => {
    currentT = 1.0;
    isSeeking = false;
    for (const fn of listeners.get("seeked") || []) fn();
  }, 120);

  await seekFastForRender(mockSlow4kVideo, 1.033);
  assert.ok(
    Math.abs(mockSlow4kVideo.currentTime - 1.033) < 0.002,
    `Expected mockSlow4kVideo to finish seeking to 1.033s instead of aborting early onto static frame 0, got ${mockSlow4kVideo.currentTime}`,
  );
  console.log("   ✔ H.264 0-B-frame codec, High-Profile avcC, MP4 demuxer, and non-canceling 4K GOP seek verified!");
}

function testReversedAudioAndClipsAlwaysPlayStartupFirstThenGasRevSecond(): void {
  console.log(
    "2. Testing reversed Engine Audio & Multi-Clip Uploads -> ALWAYS Engine Startup FIRST, Throttle/Gas Rev SECOND...",
  );

  // 2a. Single audio track where Gas Rev was recorded FIRST (1.1s..3.1s), followed by silence, and Cold Startup LATER (5.6s..8.6s)!
  const sr = 16000;
  const durSec = 9.0;
  const reversedPcm = new Float32Array(sr * durSec);

  for (let i = 0; i < reversedPcm.length; i++) {
    const t = i / sr;
    let s = 0.0008 * Math.sin(2 * Math.PI * 50 * t);

    // 1.1s..3.1s: High-RPM Throttle Gas Rev (recorded FIRST, then engine shuts off at 3.2s)
    if (t >= 1.1 && t <= 3.1) {
      const env = Math.sin(((t - 1.1) / 2.0) * Math.PI);
      const rpm = 360 + 520 * Math.max(0, Math.min(1, (t - 1.1) / 1.3));
      s +=
        env *
        (0.22 * Math.sin(2 * Math.PI * 140 * t) +
          0.52 * Math.sin(2 * Math.PI * rpm * t) +
          0.46 * Math.sin(2 * Math.PI * 2100 * t) +
          0.32 * Math.sin(2 * Math.PI * 3300 * t));
    }

    // 5.6s..8.8s: True Cold Startup (starter crank -> 5.74s ignition bark -> steady 84Hz V8 cylinder idle!)
    if (t >= 5.6 && t <= 8.8) {
      // Steady low-frequency V8 cylinder combustion idle (84Hz + 168Hz)
      s += 0.085 * Math.sin(2 * Math.PI * 84 * t) + 0.045 * Math.sin(2 * Math.PI * 168 * t);
      // Cold-start ignition flare at 5.74s
      const flare = Math.exp(-Math.pow((t - 5.74) / 0.17, 2));
      s +=
        flare *
        (0.38 * Math.sin(2 * Math.PI * 330 * t) +
          0.28 * Math.sin(2 * Math.PI * 740 * t) +
          0.16 * Math.sin(2 * Math.PI * 1450 * t));
    }

    reversedPcm[i] = s;
  }

  const analysis = analyzeEngineStartupAndRevs(reversedPcm, sr, 5.6);
  assert.equal(analysis.hasStartup, true, "Must detect cold startup at ~5.6s even in the last third of the file");
  assert.ok(
    analysis.startupSec !== null && analysis.startupSec >= 5.2 && analysis.startupSec <= 5.85,
    `Expected startupSec around ~5.5s, got ${analysis.startupSec}s`,
  );
  assert.equal(analysis.hasThrottleRev, true, "Must ALSO detect the earlier gas rev at 1.1s..3.1s");
  assert.ok(
    analysis.spliceStartupWindow && analysis.spliceRevWindow,
    "Reversed raw recording (Gas Rev before Startup) MUST construct dual-window splice to invert order into [1. Startup -> 2. Gas Rev]!",
  );
  assert.ok(
    analysis.spliceStartupWindow!.startSec >= 5.2 && analysis.spliceRevWindow!.endSec <= analysis.startupSec! + 0.05,
    `spliceStartupWindow (${JSON.stringify(analysis.spliceStartupWindow)}) must point to 5.6s startup (PLAYED FIRST) and spliceRevWindow (${JSON.stringify(analysis.spliceRevWindow)}) to 1.1..3.1s rev (PLAYED SECOND)!`,
  );

  // 2b. Verify classifyClipEngineAudioEvent distinguishes a pure Startup clip vs a pure Gas Rev clip vs quiet Walkaround clip
  const startupOnlyPcm = reversedPcm.slice(Math.floor(5.0 * sr), Math.floor(8.8 * sr));
  const revOnlyPcm = reversedPcm.slice(Math.floor(0.5 * sr), Math.floor(3.6 * sr));
  const quietWalkPcm = new Float32Array(sr * 4).fill(0.002);

  const clsStartup = classifyClipEngineAudioEvent(startupOnlyPcm, sr, "IMG_6201.MOV");
  const clsRev = classifyClipEngineAudioEvent(revOnlyPcm, sr, "IMG_6202.MOV");
  const clsQuiet = classifyClipEngineAudioEvent(quietWalkPcm, sr, "IMG_6203.MOV");

  assert.equal(clsStartup.engineEventRole, "startup", `Expected startup clip role, got ${clsStartup.engineEventRole}`);
  assert.equal(clsRev.engineEventRole, "rev", `Expected rev clip role, got ${clsRev.engineEventRole}`);
  assert.equal(clsQuiet.engineEventRole, "none", "Quiet outdoor walkaround clip must stay 'none'");

  // 2c. Multi-clip upload in REVERSED order: [Clip 0 = Gas Rev, Clip 1 = Exterior Walkaround, Clip 2 = Engine Startup (even inside cockpit!)]
  const reversedClips: ClipOpticalSummary[] = [
    makeClipMeta({
      clipIndex: 0,
      clipId: "clip_gas_first",
      zone: "exterior",
      shotTag: "ext_exhaust",
      audioRole: "car_sound",
      engineEventRole: "rev",
      duration: 2.6,
    }),
    makeClipMeta({
      clipIndex: 1,
      clipId: "clip_walk",
      zone: "exterior",
      shotTag: "ext_front_34",
      audioRole: "broll",
      engineEventRole: "none",
      duration: 3.4,
    }),
    makeClipMeta({
      clipIndex: 2,
      clipId: "clip_ignition_button",
      zone: "interior",
      shotTag: "int_cockpit",
      audioRole: "car_sound",
      engineEventRole: "startup",
      duration: 2.2,
    }),
  ];

  const orderedUpload = enforceStartupBeforeRevClipOrder(reversedClips);
  assert.equal(orderedUpload[0].clipId, "clip_ignition_button", "Startup clip MUST be placed BEFORE Gas Rev clip on upload");
  assert.equal(orderedUpload[1].clipId, "clip_gas_first", "Gas Rev clip MUST follow Startup clip");

  const sortedWalkaround = sortClipsExteriorThenInterior(reversedClips);
  const startupPos = sortedWalkaround.findIndex((c) => c.clipId === "clip_ignition_button");
  const revPos = sortedWalkaround.findIndex((c) => c.clipId === "clip_gas_first");
  assert.ok(
    startupPos >= 0 && revPos > startupPos,
    `sortClipsExteriorThenInterior must NEVER put Gas Rev (${revPos}) before Engine Startup (${startupPos})!`,
  );

  // Even if raw unsorted `reversedClips` are passed directly into `buildAllClipsTimeline`, Startup STILL plays before Gas Rev,
  // AND AI Narrator waits until after the opening Startup + Gas Rev clips finish!
  const timeline = buildAllClipsTimeline({
    clips: reversedClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 8.0,
    outroEnabled: true,
  });
  assert.equal(timeline.segments[0].clipId, "clip_ignition_button", "Timeline segment 0 MUST be Engine Startup");
  assert.equal(timeline.segments[1].clipId, "clip_gas_first", "Timeline segment 1 MUST be Throttle/Gas Rev");
  assert.equal(timeline.segments[0].speed, 1.0, "Engine Startup clip must keep 1.0x pitch");
  assert.equal(timeline.segments[1].speed, 1.0, "Engine Gas Rev clip must keep 1.0x pitch");
  assert.equal(timeline.segments[0].keepOriginalAudio, true);
  assert.equal(timeline.segments[1].keepOriginalAudio, true);
  assert.ok(
    timeline.narratorStartSec !== null && timeline.narratorStartSec >= 4.8,
    `AI Narrator (${timeline.narratorStartSec}s) must start AFTER opening Startup (2.2s) + Gas Rev (2.6s) clips finish!`,
  );
  console.log("   ✔ Engine Startup FIRST -> Throttle/Gas Rev SECOND -> AI Narrator THIRD verified across audio & multi-clip timelines!");
}

function testIphone16ProMaxCrystalPresetAndZeroEngineWindNoise(): void {
  console.log(
    "3. Testing iPhone 16 Pro Max 48kHz Crystal default preset & 0.0% synthetic wind noise during engine solo...",
  );

  assert.equal(
    DEFAULT_CAR_SOUND_CONFIG.preset,
    "iphone_16_pro_crystal",
    "Default car sound preset must be iphone_16_pro_crystal for unmuffled 48kHz True Stereo clarity",
  );
  assert.ok(
    DEFAULT_CAR_SOUND_CONFIG.noiseCleanup <= 0.2,
    "Default noiseCleanup must be ultra-gentle so V8 cylinder idle never pumps",
  );

  // Verify synthetic wind/rain bed drops to exact 0.0 inside active engine window [0.0s .. 4.0s]
  const sr = 48000;
  const totalSamples = sr * 7;
  const shots = [
    { zone: "exterior" as const, startSec: 0, endSec: 4.0, shotTag: "ext_exhaust" as const },
    { zone: "exterior" as const, startSec: 4.0, endSec: 7.0, shotTag: "ext_front_34" as const },
  ];
  const atmos = analyzeVideoAtmosphereForAudio({
    requestedMode: "outdoor_breeze",
    shots,
    hasEngineIntro: true,
  });
  const stereo = synthesizeHalalStudioAtmosphereStereo({
    totalSamples,
    sampleRate: sr,
    shots,
    atmosphere: atmos,
    sfxEnabled: false,
    level: "medium",
    engineWindows: [{ startSec: 0.0, endSec: 4.0 }],
  });

  // Sample strictly inside solo engine window [0.5s .. 3.5s] -> synthetic wind RMS must be 0.0!
  let sumSqDuringEngine = 0;
  const s0 = Math.round(0.5 * sr);
  const s1 = Math.round(3.5 * sr);
  for (let i = s0; i < s1; i++) {
    sumSqDuringEngine += stereo.left[i] * stereo.left[i] + stereo.right[i] * stereo.right[i];
  }
  const engineWindowSyntheticNoiseRms = Math.sqrt(sumSqDuringEngine / ((s1 - s0) * 2));
  assert.ok(
    engineWindowSyntheticNoiseRms < 1e-6,
    `Expected ZERO synthetic wind noise over iPhone 16 Pro Max engine solo, got RMS=${engineWindowSyntheticNoiseRms}`,
  );
  console.log("   ✔ iPhone 16 Pro Max 48kHz Crystal preset & 0.000000 synthetic wind RMS during engine solo verified!");
}

async function testPureGitHubOnlyArchitecture(): Promise<void> {
  console.log("4. Verifying 100% GitHub-only architecture (zero Hugging Face Space deployments or .hf.space endpoints)...");
  const root = process.cwd();

  const filesMustHaveZeroHfSpace = [
    ".github/workflows/deploy-github-pages.yml",
    ".github/workflows/watch-new-listings.yml",
    "scripts/deploy-github-pages.mjs",
    "scripts/watch-and-sync-catalog.ts",
    "scripts/reanalyze-inventory.ts",
    "src/client/api.ts",
    "src/client/browser-tts.ts",
    "package.json",
  ];

  for (const rel of filesMustHaveZeroHfSpace) {
    const content = await fs.readFile(path.join(root, rel), "utf-8");
    assert.ok(
      !content.includes(".hf.space"),
      `${rel} must NOT contain any .hf.space server URL!`,
    );
    assert.ok(
      !content.includes("deploy-hf-space"),
      `${rel} must NOT invoke deploy-hf-space.mjs!`,
    );
    assert.ok(
      !content.includes("HF_TOKEN"),
      `${rel} must NOT depend on HF_TOKEN!`,
    );
  }

  let hfDeployScriptExists = true;
  try {
    await fs.access(path.join(root, "scripts/deploy-hf-space.mjs"));
  } catch {
    hfDeployScriptExists = false;
  }
  assert.equal(hfDeployScriptExists, false, "Legacy scripts/deploy-hf-space.mjs must be removed");
  console.log("   ✔ 100% pure GitHub-only workflows, scripts, API client, and browser TTS verified!");
}

async function main(): Promise<void> {
  await testNoFreezeH264DemuxerAvcCAndSeekSettle();
  testReversedAudioAndClipsAlwaysPlayStartupFirstThenGasRevSecond();
  testIphone16ProMaxCrystalPresetAndZeroEngineWindNoise();
  await testPureGitHubOnlyArchitecture();
  console.log("\n✅ ALL GITHUB-ONLY, CRYSTAL 48KHZ ENGINE, STARTUP-BEFORE-GAS & ZERO-FREEZE VIDEO TESTS PASSED!");
}

main().catch((err) => {
  console.error("❌ github-only-crystal-engine-and-nofreeze test failed:", err);
  process.exit(1);
});
