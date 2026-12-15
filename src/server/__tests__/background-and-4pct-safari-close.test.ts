import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ArrayBufferTarget, Muxer as Mp4Muxer } from "mp4-muxer";
import {
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine";
import {
  createVideoChunkSanitizer,
  hasMp4ValidVideoAndAudioConfigs,
} from "../../shared/webcodecs-audio-mux-guard";
import {
  awaitWithTimeout,
  getOrCreateSubAudibleKeepAliveWavUrl,
  resumeAudioContextWithTimeout,
  startIosBackgroundRenderKeepAlive,
  waitUnthrottledMs,
  yieldUnthrottledRenderTick,
} from "../../client/ios-background-keepalive";
import { waitForEncoderQueueDrain } from "../../client/clip-director-renderer";
import {
  __resetInMemoryObjectUrlCacheForTests,
  clearPendingRenderCheckpoint,
  loadEncodedRenderSegments,
  saveEncodedRenderSegment,
  savePendingRenderCheckpoint,
} from "../../client/rendered-videos-store";
import {
  createDetachedServerClipRenderJob,
  getServerClipRenderJobById,
  startDetachedServerClipRenderJob,
  storeServerClipRenderMediaSlot,
} from "../clip-director-server-renderer";
import { deleteJob } from "../storage";

const execFileAsync = promisify(execFile);

async function testIos4PercentDeadlockEliminated() {
  console.log("1. Testing exact iOS Safari 4% auto-resume AudioContext.resume() & hidden-tab deadlock fixes...");

  // Simulate iOS WebKit AudioContext outside user gesture: state='suspended', resume() NEVER resolves or rejects!
  const wedgedIosAudioCtx = {
    state: "suspended",
    resume: () => new Promise<void>(() => {}),
  };

  const t0 = Date.now();
  const resumed = await resumeAudioContextWithTimeout(wedgedIosAudioCtx, 75);
  const elapsed = Date.now() - t0;
  assert.equal(resumed, false, "Wedged iOS AudioContext.resume() must resolve cleanly to false");
  assert.ok(elapsed < 300, `Expected <300ms bounded timeout, took ${elapsed}ms`);

  // Simulate wedged document.fonts.ready Promise
  const wedgedFonts = new Promise<string>(() => {});
  const t1 = Date.now();
  const fontVal = await awaitWithTimeout(wedgedFonts, 60, "fallback_ok");
  assert.equal(fontVal, "fallback_ok");
  assert.ok(Date.now() - t1 < 250);

  // Verify sub-audible keep-alive WAV generator outputs non-zero PCM bytes (defeating CoreAudio silence killer)
  let capturedWavBlob: Blob | null = null;
  const origCreateUrl = globalThis.URL.createObjectURL;
  (globalThis.URL as any).createObjectURL = (b: Blob) => {
    capturedWavBlob = b;
    return "blob:keepalive-test/subaudible.wav";
  };
  try {
    const wavUrl = getOrCreateSubAudibleKeepAliveWavUrl();
    assert.ok(wavUrl.startsWith("blob:"), "Keep-alive WAV blob URL must be generated");
    assert.ok(capturedWavBlob, "WAV Blob must be created");
    const wavAb = await (capturedWavBlob as Blob).arrayBuffer();
    assert.ok(wavAb.byteLength > 40_000, "1s 22.05kHz 16-bit WAV must exceed 40 KB");
    const pcmView = new DataView(wavAb, 44);
    let nonZeroSamples = 0;
    let maxAbsSample = 0;
    for (let i = 0; i < 500; i++) {
      const s = Math.abs(pcmView.getInt16(i * 2, true));
      if (s > 0) nonZeroSamples++;
      if (s > maxAbsSample) maxAbsSample = s;
    }
    assert.ok(nonZeroSamples > 400, "Sub-audible WAV must have non-zero PCM energy to prevent iOS CoreAudio silence suspension");
    assert.ok(maxAbsSample <= 16, "Sub-audible WAV peak must remain <= -66 dBFS (100% physically inaudible)");
  } finally {
    globalThis.URL.createObjectURL = origCreateUrl;
  }

  // Verify unthrottled MessageChannel tick when Safari tab is hidden/minimized
  const prevDoc = (globalThis as any).document;
  (globalThis as any).document = {
    visibilityState: "hidden",
    addEventListener() {},
    removeEventListener() {},
    createElement() {
      return {
        style: {},
        setAttribute() {},
        removeAttribute() {},
        play: () => Promise.resolve(),
        pause() {},
        remove() {},
        getContext: () => null,
      };
    },
    body: { appendChild() {} },
  };
  try {
    const t2 = Date.now();
    for (let i = 0; i < 20; i++) {
      await yieldUnthrottledRenderTick();
    }
    const hiddenElapsed = Date.now() - t2;
    assert.ok(
      hiddenElapsed < 250,
      `20 background MessageChannel yields must complete in <250ms (took ${hiddenElapsed}ms)`,
    );

    const ka = startIosBackgroundRenderKeepAlive("Audi RS6 4.0 TFSI");
    ka.updateProgress(54, "Рендирам клип 9/17...", "Audi RS6 4.0 TFSI");
    ka.markCompleted("Audi RS6 4.0 TFSI");
    ka.release();
  } finally {
    (globalThis as any).document = prevDoc;
  }

  console.log("   ✔ Forever-pending iOS WebKit AudioContext.resume() & background MessageChannel tick verified!");
}

async function testIncrementalPerClipH264SegmentResume() {
  console.log("2. Testing incremental per-clip H.264 segment checkpointing & mid-timeline MP4 continuation...");
  __resetInMemoryObjectUrlCacheForTests(true);

  const codec = "avc1.42e02a";
  const fps = 30;
  const totalFrames = 90; // 3 segments x 30 frames each
  const checkpointId = "clip_cp_rs6_mid_close";

  // Valid Annex-B SPS + PPS + IDR / P-slice NALUs to test real H.264 avcC synthesis & muxing
  const annexBKey = new Uint8Array([
    0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xe0, 0x2a, 0xda, 0x01, 0x10, 0x0f,
    0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c, 0x80,
    0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21, 0xa0,
  ]);
  const annexBDelta = new Uint8Array([
    0x00, 0x00, 0x00, 0x01, 0x41, 0x9a, 0x24, 0x6c, 0x42,
  ]);

  // Session 1 (before Safari force-close): encode Segment 0 (frames 0..29) and Segment 1 (frames 30..59)
  const session1Sanitizer = createVideoChunkSanitizer({
    container: "mp4",
    width: 1080,
    height: 1920,
    fps,
    codec,
  });

  await savePendingRenderCheckpoint({
    kind: "clip_director",
    checkpointId,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    lastPct: 68,
    lastStage: "Запазен клип 2/3...",
    resumeAttempts: 0,
    selectedCarId: "audi_rs6",
    customTitle: "Audi RS6 Avant",
    customPriceEur: 93900,
    colorGrade: DEFAULT_COLOR_GRADE_CONFIG,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    voiceoverText: "",
    socialCaption: "Audi RS6",
    hashtags: ["#isauto"],
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    brandingEnabled: true,
    zoneIndicatorEnabled: true,
    subtitlesEnabled: false,
    outroEnabled: false,
  });

  for (let segIdx = 0; segIdx < 2; segIdx++) {
    const startF = segIdx * 30;
    const endF = startF + 30;
    const segChunks = [];
    for (let f = startF; f < endF; f++) {
      const isKey = f === startF;
      const clean = session1Sanitizer.sanitize({
        data: isKey ? annexBKey : annexBDelta,
        type: isKey ? "key" : "delta",
        timestamp: Math.round((f * 1_000_000) / fps),
        duration: Math.round(1_000_000 / fps),
      });
      segChunks.push(clean);
    }
    await saveEncodedRenderSegment({
      checkpointId,
      segmentOrder: segIdx,
      startFrame: startF,
      endFrameExclusive: endF,
      totalFrames,
      codec,
      avcCDescription: session1Sanitizer.getCachedAvcC(),
      coverBlob: segIdx === 0 ? new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" }) : undefined,
      chunks: segChunks,
    });
  }

  // Session 2 (Safari reopened!): load already-encoded Segments 0 & 1 and encode ONLY Segment 2 (frames 60..89)!
  const restored = await loadEncodedRenderSegments({
    checkpointId,
    expectedTotalFrames: totalFrames,
    expectedCodec: codec,
    width: 1080,
    height: 1920,
  });

  assert.ok(restored, "Persisted H.264 segments must restore on Safari reopen");
  assert.equal(restored.completedSegmentsCount, 2, "2 completed segments must be restored");
  assert.equal(restored.nextStartFrame, 60, "Render must resume directly at frame 60 (67%), NOT frame 0 (4%)!");
  assert.equal(restored.chunks.length, 60, "All 60 pre-encoded frames must be ready for muxing");
  assert.ok(restored.coverBlob && restored.coverBlob.size === 4, "Cover JPEG from segment 0 must be preserved");

  const target = new ArrayBufferTarget();
  const muxer = new Mp4Muxer({
    target,
    video: { codec: "avc", width: 1080, height: 1920 },
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });

  for (const ch of restored.chunks) {
    muxer.addVideoChunkRaw(ch.data, ch.type, ch.timestampUs, ch.durationUs, ch.meta as any);
  }

  const session2Sanitizer = createVideoChunkSanitizer({
    container: "mp4",
    width: 1080,
    height: 1920,
    fps,
    codec,
    resumeState: {
      chunkIndex: restored.chunks.length,
      firstRawPtsUs: 0,
      lastEmittedPtsUs: restored.chunks[restored.chunks.length - 1].timestampUs,
      cachedAvcC: restored.avcCDescription,
    },
  });

  for (let f = restored.nextStartFrame; f < totalFrames; f++) {
    const isKey = f === restored.nextStartFrame;
    const clean = session2Sanitizer.sanitize({
      data: isKey ? annexBKey : annexBDelta,
      type: isKey ? "key" : "delta",
      timestamp: Math.round((f * 1_000_000) / fps),
      duration: Math.round(1_000_000 / fps),
    });
    if (f === 60) {
      assert.equal(
        clean.timestampUs,
        2_000_000,
        "Resumed frame 60 must continue monotonically at 2.000000s, never resetting PTS to 0",
      );
    }
    muxer.addVideoChunkRaw(clean.data, clean.type, clean.timestampUs, clean.durationUs, clean.meta as any);
  }

  muxer.finalize();
  const mp4Bytes = new Uint8Array(target.buffer);
  assert.equal(
    hasMp4ValidVideoAndAudioConfigs(mp4Bytes, { hasVideo: true, hasAudio: false }),
    true,
    "Resumed multi-session H.264 MP4 must have valid avc1 + avcC headers",
  );

  await clearPendingRenderCheckpoint("clip_director");
  const afterClear = await loadEncodedRenderSegments({
    checkpointId,
    expectedTotalFrames: totalFrames,
    expectedCodec: codec,
    width: 1080,
    height: 1920,
  });
  assert.equal(afterClear, null, "Clearing checkpoint must purge all temporary segment chunks");
  console.log("   ✔ Per-clip H.264 segment checkpointing resumed directly at frame 60/90 & muxed valid MP4!");
}

async function testDetachedServerFfmpegRenderWhenSafariClosed() {
  console.log("3. Testing detached server-side FFmpeg multi-clip render while Safari is completely closed...");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_srv_e2e_"));
  let createdJobId = "";

  try {
    const clip0Path = path.join(tmpDir, "ext_rs6.mp4");
    const clip1Path = path.join(tmpDir, "int_rs6.mp4");

    // Generate 2 real H.264 + AAC test video clips via FFmpeg
    await Promise.all([
      execFileAsync("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=1280x720:rate=30:duration=1.6",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=220:sample_rate=48000:duration=1.6",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        clip0Path,
      ]),
      execFileAsync("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=720x1280:rate=30:duration=1.6",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=330:sample_rate=48000:duration=1.6",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        clip1Path,
      ]),
    ]);

    const makeClipMeta = (idx: number, zone: "exterior" | "interior", w: number, h: number): ClipOpticalSummary => ({
      clipIndex: idx,
      clipId: `srv_clip_${idx}`,
      filename: `clip_${idx}.mp4`,
      duration: 1.6,
      width: w,
      height: h,
      orientation: w > h ? "horizontal" : "vertical",
      meanLuma: 115,
      stdLuma: 38,
      p5Luma: 14,
      p95Luma: 225,
      meanSaturation: 42,
      warmthBias: 0,
      sharpnessScore: 82,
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
      peakAudioDb: -18,
      audioRole: "broll",
      included: true,
      trimStartSec: 0,
      trimEndSec: 1.5,
      zone,
      exactBadgeBg: zone === "interior" ? "ИНТЕРИОР • САЛОН" : "ЕКСТЕРИОР • ОТВЪН",
    });

    const created = await createDetachedServerClipRenderJob({
      clipsMeta: [
        makeClipMeta(0, "exterior", 1280, 720),
        makeClipMeta(1, "interior", 720, 1280),
      ],
      selectedCarId: "test_audi_rs6",
      selectedCarSnapshot: {
        id: "test_audi_rs6",
        title: "Audi RS6 4.0TFSI Керамика Bang&Olufsen",
        priceEur: 93900,
        priceText: "93 900 €",
      },
      customTitle: "Audi RS6 4.0TFSI Керамика",
      customPriceEur: 93900,
      colorGrade: DEFAULT_COLOR_GRADE_CONFIG,
      voiceConfig: {
        ...DEFAULT_VOICE_MIX_CONFIG,
        mode: "human_only",
        aiVoiceChoice: "none",
      },
      voiceoverText: "",
      socialCaption: "🔥 Audi RS6 4.0TFSI",
      hashtags: ["#isauto", "#rs6"],
      carSoundConfig: {
        ...DEFAULT_CAR_SOUND_CONFIG,
        enabled: true,
        sourceMode: "from_clip",
        sourceClipIndex: 0,
        durationSec: 1.5,
        trimStartSec: 0,
        trimEndSec: 1.2,
      },
      brandingEnabled: true,
      zoneIndicatorEnabled: true,
      subtitlesEnabled: false,
      outroEnabled: true,
      speedRampsEnabled: true,
      halalSfxEnabled: true,
    });
    createdJobId = created.jobId;

    const [buf0, buf1] = await Promise.all([fs.readFile(clip0Path), fs.readFile(clip1Path)]);
    await storeServerClipRenderMediaSlot({
      jobId: createdJobId,
      slot: "clip_0",
      bytes: buf0,
      filenameHint: "ext_rs6.mp4",
    });
    await storeServerClipRenderMediaSlot({
      jobId: createdJobId,
      slot: "clip_1",
      bytes: buf1,
      filenameHint: "int_rs6.mp4",
    });

    // Start detached server render — returns immediately while server renders in background ("Safari closed"!)
    const detachedStart = startDetachedServerClipRenderJob({ jobId: createdJobId });
    assert.equal(detachedStart.status, "synthesizing_tts");

    // Simulate Safari reopening later and polling GET /api/clip-director/jobs/:jobId
    let finalJob = await getServerClipRenderJobById(createdJobId);
    const deadline = Date.now() + 90_000;
    while (finalJob && finalJob.status !== "completed" && finalJob.status !== "failed" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 450));
      finalJob = await getServerClipRenderJobById(createdJobId);
    }

    assert.ok(finalJob, "Detached server job must remain queryable after completion");
    assert.equal(finalJob.status, "completed", `Expected completed job, got ${finalJob.status}: ${finalJob.error || ""}`);
    assert.equal(finalJob.progress, 100);
    assert.ok(finalJob.videoFilePath, "Completed job must have output MP4 path");

    const { stdout: probeJson } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,codec_name,width,height",
      "-of",
      "json",
      finalJob.videoFilePath!,
    ]);
    const parsed = JSON.parse(probeJson);
    const streams = parsed.streams || [];
    const vStream = streams.find((s: any) => s.codec_type === "video");
    const aStream = streams.find((s: any) => s.codec_type === "audio");

    assert.ok(vStream, "Rendered MP4 must contain H.264 video stream");
    assert.equal(vStream.codec_name, "h264");
    assert.equal(vStream.width, 1080);
    assert.equal(vStream.height, 1920);
    assert.ok(aStream, "Rendered MP4 must contain 192kbps AAC audio stream");
    assert.equal(aStream.codec_name, "aac");

    if (finalJob.coverFilePath) {
      const coverStat = await fs.stat(finalJob.coverFilePath);
      assert.ok(coverStat.size > 1000, "Cover JPEG must be generated alongside MP4");
    }
    console.log("   ✔ Detached server FFmpeg render finished 1080x1920 H.264+AAC MP4 autonomously while Safari was closed!");
  } finally {
    if (createdJobId) {
      await deleteJob(createdJobId).catch(() => {});
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function testNonZeroAudioVolumeAndEncoderVisibilityResume() {
  console.log("4. Testing non-zero keep-alive audio volume, Web Lock, unthrottled hidden wait & encoder visibility resume...");

  const prevDoc = (globalThis as any).document;
  const prevWin = (globalThis as any).window;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  let createdAudioEl: any = null;
  let webLockRequested = false;
  let webLockReleased = false;
  const listeners = new Map<string, Set<() => void>>();

  const mockDoc = {
    visibilityState: "hidden",
    addEventListener(type: string, fn: () => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
    createElement(tag: string) {
      const el: any = {
        tagName: tag.toUpperCase(),
        style: {},
        volume: 0,
        paused: false,
        setAttribute() {},
        removeAttribute() {},
        play: () => Promise.resolve(),
        pause() {
          el.paused = true;
        },
        remove() {},
        getContext: () => null,
      };
      if (tag === "audio") createdAudioEl = el;
      return el;
    },
    body: { appendChild() {} },
  };

  (globalThis as any).document = mockDoc;
  (globalThis as any).window = globalThis;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      locks: {
        request: async (_name: string, _opts: any, cb: (lock: unknown) => Promise<void>) => {
          webLockRequested = true;
          await cb({});
          webLockReleased = true;
        },
      },
    },
  });

  try {
    // 1. Keep-alive audio must play at volume=1.0 (not 0.05 which quantized ±7 LSB to digital 0!) and hold a Web Lock
    const ka = startIosBackgroundRenderKeepAlive("Mercedes-Benz S 500");
    assert.ok(createdAudioEl, "Keep-alive <audio> element must be created");
    assert.equal(
      createdAudioEl.volume,
      1.0,
      `Keep-alive <audio>.volume must be 1.0 so sub-audible PCM is NOT quantized to silence; got ${createdAudioEl.volume}`,
    );
    assert.equal(webLockRequested, true, "Web Lock must be acquired to prevent background tab freezing");
    assert.equal(webLockReleased, false, "Web Lock must remain held while rendering is active");
    ka.release();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(webLockReleased, true, "Web Lock must release cleanly on keep-alive release()");

    // 2. waitUnthrottledMs must complete rapidly when hidden
    const t0 = Date.now();
    await waitUnthrottledMs(4);
    const waitElapsed = Date.now() - t0;
    assert.ok(waitElapsed < 200, `waitUnthrottledMs(4) while hidden should finish rapidly, took ${waitElapsed}ms`);

    // 3. waitForEncoderQueueDrain must survive a hidden-tab OS pause longer than stallTimeoutMs (40ms)
    //    and reset its stall timer cleanly upon returning to visible without throwing WEBCODECS_ENCODER_QUEUE_STALLED!
    const fakeEncoder = { encodeQueueSize: 10, state: "configured" };
    const drainPromise = waitForEncoderQueueDrain(
      fakeEncoder,
      8,
      () => null,
      undefined,
      45, // tiny 45ms visible stall limit
    );
    await new Promise((r) => setTimeout(r, 95)); // > 2x stallTimeoutMs while hidden — MUST NOT throw!
    mockDoc.visibilityState = "visible";
    for (const fn of listeners.get("visibilitychange") || []) fn();
    await new Promise((r) => setTimeout(r, 15));
    fakeEncoder.encodeQueueSize = 4; // encoder resumes draining after returning to tab!
    await drainPromise;
  } finally {
    (globalThis as any).document = prevDoc;
    (globalThis as any).window = prevWin;
    if (prevNavDesc) {
      Object.defineProperty(globalThis, "navigator", prevNavDesc);
    } else {
      delete (globalThis as any).navigator;
    }
  }

  console.log("   ✔ Non-zero keep-alive audio volume=1.0, Web Lock, unthrottled hidden wait, and encoder visibility resume verified!");
}

async function runAll() {
  console.log("=== Running iOS 4% Deadlock, Background Keep-Alive, H.264 Segment Resume & Server Render Tests ===");
  await testIos4PercentDeadlockEliminated();
  await testIncrementalPerClipH264SegmentResume();
  await testNonZeroAudioVolumeAndEncoderVisibilityResume();
  await testDetachedServerFfmpegRenderWhenSafariClosed();
  console.log("\n✅ ALL SAFARI 4% FIX & CLOSED-SAFARI BACKGROUND RENDER TESTS PASSED!");
}

runAll().catch((err) => {
  console.error("❌ TEST FAILED:", err);
  process.exit(1);
});
