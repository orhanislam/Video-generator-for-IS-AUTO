import assert from "node:assert/strict";
import { ArrayBufferTarget, Muxer as Mp4Muxer } from "mp4-muxer";
import {
  demuxMp4VideoTrack,
  demuxMp4VideoTrackFromBlob,
  WebCodecsSegmentVideoReader,
} from "../../shared/mp4-video-demuxer";
import {
  createAudioChunkSanitizer,
  createVideoChunkSanitizer,
  hasMp4ValidVideoAndAudioConfigs,
} from "../../shared/webcodecs-audio-mux-guard";
import { probeFileActuallyReadable } from "../../client/clip-session-store";
import { seekFastForRender } from "../../client/clip-director-renderer";

async function testDiskSlicedDemuxerAndVideoFramePoolSafety(): Promise<void> {
  console.log("1. Testing disk-sliced Blob MP4/MOV demuxer & 16-frame hardware VideoFrame pool safety...");

  const target = new ArrayBufferTarget();
  const muxer = new Mp4Muxer({
    target,
    video: { codec: "avc", width: 1080, height: 1920, frameRate: 30 },
    fastStart: "in-memory",
  });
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

  // Create 90 frames (3.0 seconds @ 30fps) with IDR keyframes at 0 and 60
  for (let f = 0; f < 90; f++) {
    const isKey = f % 60 === 0;
    const clean = sanitizer.sanitize({
      data: isKey ? annexBIdr : annexBP,
      type: isKey ? "key" : "delta",
      timestamp: Math.round((f * 1_000_000) / 30),
      duration: Math.round(1_000_000 / 30),
    });
    muxer.addVideoChunkRaw(
      clean.data,
      clean.type,
      clean.timestampUs,
      clean.durationUs,
      clean.meta as any,
    );
  }
  muxer.finalize();

  const memTrack = demuxMp4VideoTrack(target.buffer);
  assert.ok(memTrack);
  assert.equal(memTrack.samples.length, 90);

  const blob = new Blob([target.buffer], { type: "video/mp4" });
  const slicedTrack = await demuxMp4VideoTrackFromBlob(blob);
  assert.ok(slicedTrack, "demuxMp4VideoTrackFromBlob must demux via Blob.slice() headers");
  assert.equal(slicedTrack.samples.length, 90);
  assert.equal(slicedTrack.maxPtsUs, memTrack.maxPtsUs);
  assert.ok(
    slicedTrack.meanSampleDurationUs >= 30_000 && slicedTrack.meanSampleDurationUs <= 36_000,
    `Expected ~33333us sample duration, got ${slicedTrack.meanSampleDurationUs}`,
  );

  // Simulate strict 16-frame hardware VideoFrame pool limit while seeking mid-GOP to t = 1.60s (frame 48 after keyframe 0!)
  // Previously, holding >16 unclosed VideoFrames in `pendingFrames` deadlocked hardware decoders!
  const prevVD = (globalThis as any).VideoDecoder;
  const prevEVC = (globalThis as any).EncodedVideoChunk;
  const prevDoc = (globalThis as any).document;

  let activeOpenVideoFrames = 0;
  let peakSimultaneousOpenVideoFrames = 0;
  const paintedTimestampsUs: number[] = [];

  try {
    (globalThis as any).EncodedVideoChunk = class MockEncodedVideoChunk {
      type: string;
      timestamp: number;
      duration: number;
      data: Uint8Array;
      constructor(init: any) {
        this.type = init.type;
        this.timestamp = init.timestamp;
        this.duration = init.duration;
        this.data = init.data;
      }
    };

    (globalThis as any).VideoDecoder = class MockPoolLimitedHardwareDecoder {
      state = "unconfigured";
      decodeQueueSize = 0;
      private outputCb: (vf: any) => void;
      private dpbBuffer: any[] = [];

      static async isConfigSupported() {
        return { supported: true };
      }

      constructor(init: { output: (vf: any) => void; error: (e: Error) => void }) {
        this.outputCb = init.output;
      }

      configure() {
        this.state = "configured";
      }

      decode(chunk: any) {
        this.decodeQueueSize++;
        // Realistic 4-frame DPB delay + STRICT 16-frame hardware VideoFrame pool ceiling!
        this.dpbBuffer.push(chunk);
        setTimeout(() => {
          this.decodeQueueSize = Math.max(0, this.decodeQueueSize - 1);
          if (this.state !== "configured") return;
          while (this.dpbBuffer.length > 4) {
            if (activeOpenVideoFrames >= 16) {
              // Simulate real Chrome/Safari hardware pool stall when 16 VideoFrames are unclosed!
              return;
            }
            const ready = this.dpbBuffer.shift()!;
            activeOpenVideoFrames++;
            if (activeOpenVideoFrames > peakSimultaneousOpenVideoFrames) {
              peakSimultaneousOpenVideoFrames = activeOpenVideoFrames;
            }
            let closed = false;
            this.outputCb({
              timestamp: ready.timestamp,
              close() {
                if (!closed) {
                  closed = true;
                  activeOpenVideoFrames--;
                }
              },
            });
          }
        }, 1);
      }

      async flush() {
        while (this.dpbBuffer.length > 0 && activeOpenVideoFrames < 16) {
          const ready = this.dpbBuffer.shift()!;
          activeOpenVideoFrames++;
          if (activeOpenVideoFrames > peakSimultaneousOpenVideoFrames) {
            peakSimultaneousOpenVideoFrames = activeOpenVideoFrames;
          }
          let closed = false;
          this.outputCb({
            timestamp: ready.timestamp,
            close() {
              if (!closed) {
                closed = true;
                activeOpenVideoFrames--;
              }
            },
          });
        }
      }

      close() {
        this.state = "closed";
        this.dpbBuffer.length = 0;
      }
    };

    (globalThis as any).document = {
      createElement(tag: string) {
        assert.equal(tag, "canvas");
        return {
          width: 1080,
          height: 1920,
          getContext() {
            return {
              save() {},
              restore() {},
              clearRect() {},
              translate() {},
              rotate() {},
              drawImage(vf: any) {
                paintedTimestampsUs.push(vf.timestamp);
              },
            };
          },
        };
      },
    };

    // Seek directly to mid-GOP 1.60s (48 frames past keyframe 0!) and step forward to 2.95s (end of clip!)
    const reader = await WebCodecsSegmentVideoReader.tryCreate(blob, 1.6);
    if (!reader) {
      throw new Error("Reader must initialize cleanly at mid-GOP 1.60s without exhausting 16-frame pool");
    }

    for (let t = 1.633; t <= 2.96; t += 1 / 30) {
      const stepOk: boolean = await reader.decodeForwardTo(t);
      assert.equal(stepOk, true, `decodeForwardTo(${t.toFixed(3)}) must advance cleanly`);
    }
    reader.close();

    assert.equal(activeOpenVideoFrames, 0, "Zero leaked VideoFrames after reader.close()");
    assert.ok(
      peakSimultaneousOpenVideoFrames <= 6,
      `Expected peak simultaneous open VideoFrames <= 6 (well under 16-frame hardware ceiling), got ${peakSimultaneousOpenVideoFrames}`,
    );
    assert.ok(
      paintedTimestampsUs.length >= 35,
      `Expected >= 35 distinct painted frames from 1.60s..2.96s, got ${paintedTimestampsUs.length}`,
    );
    for (let i = 1; i < paintedTimestampsUs.length; i++) {
      assert.ok(
        paintedTimestampsUs[i] > paintedTimestampsUs[i - 1],
        `Painted frame PTS must advance strictly forward (${paintedTimestampsUs[i - 1]} -> ${paintedTimestampsUs[i]})!`,
      );
    }
  } finally {
    if (prevVD === undefined) delete (globalThis as any).VideoDecoder;
    else (globalThis as any).VideoDecoder = prevVD;
    if (prevEVC === undefined) delete (globalThis as any).EncodedVideoChunk;
    else (globalThis as any).EncodedVideoChunk = prevEVC;
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
  }

  console.log(
    `   ✔ Mid-GOP seek (1.60s..2.96s) painted ${paintedTimestampsUs.length} moving frames with peak pool = ${peakSimultaneousOpenVideoFrames}/16 frames!`,
  );
}

async function testSavedClipReadabilityProbeAndOpusMp4MuxGuard(): Promise<void> {
  console.log("2. Testing saved clip binary readability guard & MP4 AAC/Opus mux validation...");

  const validBlob = new Blob([new Uint8Array(128).fill(0x42)], { type: "video/mp4" });
  const emptyDetachedBlob = new Blob([], { type: "video/mp4" });
  assert.equal(await probeFileActuallyReadable(validBlob), true);
  assert.equal(await probeFileActuallyReadable(emptyDetachedBlob), false);
  assert.equal(await probeFileActuallyReadable(null), false);

  // Verify MP4 + Opus (`Opus` / `dOps`) mux validation passes cleanly (preventing 96% discard on Chromium!)
  const target = new ArrayBufferTarget();
  const muxer = new Mp4Muxer({
    target,
    video: { codec: "avc", width: 1080, height: 1920, frameRate: 30 },
    audio: { codec: "opus", numberOfChannels: 2, sampleRate: 48000 },
    fastStart: "in-memory",
  });
  const vSan = createVideoChunkSanitizer({
    container: "mp4",
    width: 1080,
    height: 1920,
    fps: 30,
    codec: "avc1.42e032",
  });
  const aSan = createAudioChunkSanitizer({
    container: "mp4",
    audioCodec: "opus",
    sampleRate: 48000,
    channels: 2,
  });

  const annexBIdr = new Uint8Array([
    0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xe0, 0x32, 0xda, 0x01,
    0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c, 0x80,
    0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21,
  ]);
  const vc = vSan.sanitize({ data: annexBIdr, type: "key", timestamp: 0, duration: 33333 });
  muxer.addVideoChunkRaw(vc.data, vc.type, vc.timestampUs, vc.durationUs, vc.meta as any);

  const ac = aSan.sanitize({
    data: new Uint8Array([0xfc, 0xff, 0xfe]),
    type: "key",
    timestamp: 0,
    duration: 20000,
  });
  muxer.addAudioChunkRaw(ac.data, ac.type, ac.timestampUs, ac.durationUs, ac.meta as any);
  muxer.finalize();

  const mp4Bytes = new Uint8Array(target.buffer);
  assert.equal(
    hasMp4ValidVideoAndAudioConfigs(mp4Bytes, {
      hasVideo: true,
      hasAudio: true,
      audioCodec: "opus",
    }),
    true,
    "MP4 with H.264 + Opus (`dOps`) must pass header validation so 30fps H.264 frames are never discarded at 96%",
  );

  // Verify `seekFastForRender` does NOT prematurely resolve synchronously before async media thread flips `video.seeking`
  let currentT = 0;
  let seeking = false;
  const seekListeners = new Set<() => void>();
  const asyncFlippingVideo = {
    duration: 8.0,
    readyState: 4,
    get currentTime() {
      return currentT;
    },
    set currentTime(val: number) {
      // Simulate WebKit/Chromium async media IPC flipping `seeking = true` 4ms AFTER currentTime setter returns!
      setTimeout(() => {
        seeking = true;
      }, 4);
      setTimeout(() => {
        currentT = val;
        seeking = false;
        for (const fn of seekListeners) fn();
      }, 45);
    },
    get seeking() {
      return seeking;
    },
    addEventListener(ev: string, fn: () => void) {
      if (ev === "seeked") seekListeners.add(fn);
    },
    removeEventListener(ev: string, fn: () => void) {
      if (ev === "seeked") seekListeners.delete(fn);
    },
  } as unknown as HTMLVideoElement;

  const seekDone = await seekFastForRender(asyncFlippingVideo, 1.25, false);
  assert.equal(seekDone, true);
  assert.equal(
    asyncFlippingVideo.currentTime,
    1.25,
    "seekFastForRender must wait for the async seek to actually reach 1.25s instead of returning at t=0ms!",
  );

  console.log("   ✔ Saved clip readability probe, MP4 Opus/AAC guard & async seek settle verified!");
}

async function main(): Promise<void> {
  await testDiskSlicedDemuxerAndVideoFramePoolSafety();
  await testSavedClipReadabilityProbeAndOpusMp4MuxGuard();
  console.log("\n✅ ALL SAVED-CLIPS & REAL VIDEO MOTION REGRESSION TESTS PASSED!");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("❌ saved-clips-video-motion test failed:", err);
    process.exit(1);
  });
