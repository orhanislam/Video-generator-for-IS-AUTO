import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildWebCodecsDecoderCandidateConfigs,
  demuxMp4VideoTrack,
  demuxMp4VideoTrackFromBlob,
  isHevcRaslSample,
  WebCodecsSegmentVideoReader,
} from "../../shared/mp4-video-demuxer";
import {
  buildSortedUniquePtsTableSec,
  resolveCanonicalPtsFrameTarget,
  seekFastForRender,
} from "../../client/clip-director-renderer";
import { MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES } from "../../client/github-cloud-render-client";

function buildLengthPrefixedHevcNalu(nalType: number, bodyBytes: number[]): Uint8Array {
  const hdr0 = (nalType & 0x3f) << 1;
  const hdr1 = 0x01;
  const naluLen = 2 + bodyBytes.length;
  const out = new Uint8Array(4 + naluLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, naluLen, false);
  out[4] = hdr0;
  out[5] = hdr1;
  for (let i = 0; i < bodyBytes.length; i++) {
    out[6 + i] = bodyBytes[i];
  }
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

async function runTests() {
  console.log("=== Eliminate ~2 FPS Stutter / Frame-Freeze Regression Suite ===");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "isauto-eliminate-2fps-"));

  try {
    // ── 1. HEVC Open-GOP RASL (8/9) vs RADL (6/7) Slice Filter ──────────────
    const audNalu = buildLengthPrefixedHevcNalu(35, [0x10]); // AUD
    const seiNalu = buildLengthPrefixedHevcNalu(39, [0x01, 0x02]); // PREFIX_SEI
    const raslN = buildLengthPrefixedHevcNalu(8, [0xaa, 0xbb]); // RASL_N
    const raslR = buildLengthPrefixedHevcNalu(9, [0xcc, 0xdd]); // RASL_R
    const radlN = buildLengthPrefixedHevcNalu(6, [0x11, 0x22]); // RADL_N (decodable!)
    const radlR = buildLengthPrefixedHevcNalu(7, [0x33, 0x44]); // RADL_R (decodable!)
    const trailR = buildLengthPrefixedHevcNalu(1, [0x55, 0x66]); // TRAIL_R
    const craNut = buildLengthPrefixedHevcNalu(21, [0x77, 0x88]); // CRA_NUT

    assert.equal(
      isHevcRaslSample(concatBytes([audNalu, seiNalu, raslN]), 4),
      true,
      "RASL_N (8) preceded by AUD+SEI must be detected as RASL",
    );
    assert.equal(
      isHevcRaslSample(concatBytes([seiNalu, raslR]), 4),
      true,
      "RASL_R (9) must be detected as RASL",
    );
    assert.equal(
      isHevcRaslSample(concatBytes([audNalu, radlN]), 4),
      false,
      "RADL_N (6) is decodable at CRA random access and MUST NOT be skipped",
    );
    assert.equal(
      isHevcRaslSample(concatBytes([seiNalu, radlR]), 4),
      false,
      "RADL_R (7) is decodable reference frame and MUST NOT be skipped",
    );
    assert.equal(isHevcRaslSample(trailR, 4), false);
    assert.equal(isHevcRaslSample(craNut, 4), false);
    console.log("  ✓ HEVC Open-GOP RASL (8/9) vs RADL (6/7) filter verified");

    // ── 2. edts/elst B-Frame Zero-PTS Alignment & Fragmented MP4 (moof/trun) ─
    const bframeMp4 = path.join(tmpDir, "bframe_elst.mp4");
    execFileSync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=360x640:rate=30:duration=1.2",
      "-c:v",
      "libx264",
      "-profile:v",
      "high",
      "-pix_fmt",
      "yuv420p",
      "-bf",
      "4",
      "-g",
      "30",
      bframeMp4,
    ]);
    const bframeTrack = demuxMp4VideoTrack(fs.readFileSync(bframeMp4));
    assert.ok(bframeTrack, "B-frame MP4 must demux cleanly");
    assert.equal(bframeTrack.samples.length, 36);
    assert.ok(
      bframeTrack.minPtsUs <= 1_000,
      `edts/elst B-frame delay compensation must align first frame to ~0us (got ${bframeTrack.minPtsUs}us)`,
    );

    const fragMp4 = path.join(tmpDir, "fragmented_fmp4.mp4");
    execFileSync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=360x640:rate=30:duration=1.0",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-g",
      "15",
      "-movflags",
      "frag_keyframe+empty_moov+default_base_moof",
      fragMp4,
    ]);
    const fragBytes = fs.readFileSync(fragMp4);
    const fragTrackMem = demuxMp4VideoTrack(fragBytes);
    const fragTrackBlob = await demuxMp4VideoTrackFromBlob(new Blob([fragBytes]));
    assert.ok(fragTrackMem && fragTrackMem.samples.length === 30, "In-memory fMP4 moof/trun demux must extract 30 samples");
    assert.ok(fragTrackBlob && fragTrackBlob.samples.length === 30, "Blob-sliced fMP4 moof/trun demux must extract 30 samples");
    assert.ok(
      fragTrackBlob.keyframeDecodeIndices.length >= 2,
      "Fragmented MP4 trun sync flags must detect multiple GOP keyframes",
    );
    console.log("  ✓ edts/elst PTS alignment & fragmented MP4 (moof/traf/trun) demuxing verified");

    // ── 3. Dolby Vision dvh1/dvhe -> hvc1 Primary Mapping & Candidate Tiers ──
    const encodersList = execFileSync("ffmpeg", ["-hide_banner", "-encoders"], {
      encoding: "utf8",
    });
    if (encodersList.includes("libx265")) {
      const hevcPath = path.join(tmpDir, "hevc10.mov");
      execFileSync("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=320x240:rate=30:duration=1.0",
        "-c:v",
        "libx265",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p10le",
        "-tag:v",
        "hvc1",
        hevcPath,
      ]);
      const dvheBuf = Buffer.from(fs.readFileSync(hevcPath));
      let searchPos = 32;
      while (true) {
        const idx = dvheBuf.indexOf(Buffer.from("hvc1", "ascii"), searchPos);
        if (idx < 0) break;
        dvheBuf.write("dvhe", idx, "ascii");
        searchPos = idx + 4;
      }
      const dvheTrack = demuxMp4VideoTrack(dvheBuf);
      assert.ok(dvheTrack, "dvhe 10-bit Dolby Vision track must demux cleanly");
      assert.equal(dvheTrack.codecFourcc, "dvhe");
      assert.ok(
        dvheTrack.webCodecsCodec.startsWith("hvc1."),
        `dvhe with hvcC box must generate hvc1.* primary WebCodecs string (got ${dvheTrack.webCodecsCodec})`,
      );
      const candidates = buildWebCodecsDecoderCandidateConfigs(dvheTrack);
      assert.ok(
        candidates.some((c) => c.codec === "hvc1.2.4.L153.B0"),
        "10-bit Dolby Vision candidate list must include canonical Main 10 fallback hvc1.2.4.L153.B0",
      );
      assert.ok(
        candidates.some((c) => c.hardwareAcceleration === "prefer-software"),
        "Candidate list must include prefer-software fallback tier",
      );
      console.log("  ✓ Dolby Vision dvhe -> hvc1 mapping & Main 10 candidate discovery verified");
    }

    // ── 4. Zero-Drop futureFrames Pool (<16), Multi-GOP Sequential B-Frames & IDR-0 Cascade ─
    const b15Mp4 = path.join(tmpDir, "b15_opengop.mp4");
    execFileSync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=320x568:rate=60:duration=1.5",
      "-c:v",
      "libx264",
      "-profile:v",
      "high",
      "-pix_fmt",
      "yuv420p",
      "-x264-params",
      "bframes=14:b-pyramid=normal:keyint=45:min-keyint=45:scenecut=0",
      b15Mp4,
    ]);
    const b15Bytes = fs.readFileSync(b15Mp4);
    const b15Track = demuxMp4VideoTrack(b15Bytes)!;
    assert.ok(b15Track && b15Track.samples.length === 90);
    assert.ok(b15Track.keyframeDecodeIndices.length >= 2);

    const prevVD = (globalThis as any).VideoDecoder;
    const prevEVC = (globalThis as any).EncodedVideoChunk;
    const prevDoc = (globalThis as any).document;
    try {
      let liveVideoFrames = 0;
      let peakLiveVideoFrames = 0;
      let totalClosedFrames = 0;
      const decodedChunkTimestamps: number[] = [];
      let failFirstMidStreamKeyframeAttempt = true;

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

      (globalThis as any).VideoDecoder = class MockVideoDecoder {
        static async isConfigSupported(cfg: any) {
          return { supported: true, config: cfg };
        }
        state = "unconfigured";
        decodeQueueSize = 0;
        private outputCb: (vf: any) => void;
        private errorCb: (e: Error) => void;
        private reorderBuf: any[] = [];
        private firstChunkSeen = false;

        constructor(init: { output: (vf: any) => void; error: (e: Error) => void }) {
          this.outputCb = init.output;
          this.errorCb = init.error;
        }
        configure() {
          this.state = "configured";
          this.decodeQueueSize = 0;
          this.reorderBuf = [];
          this.firstChunkSeen = false;
        }
        decode(chunk: any) {
          if (this.state !== "configured") return;
          if (!this.firstChunkSeen) {
            this.firstChunkSeen = true;
            // Simulate a broken mid-stream CRA keyframe (> 0) on first attempt to verify cascade back to IDR 0!
            if (chunk.timestamp > 500_000 && failFirstMidStreamKeyframeAttempt) {
              failFirstMidStreamKeyframeAttempt = false;
              queueMicrotask(() => this.errorCb(new Error("SIMULATED_CRA_MISSING_REF")));
              return;
            }
          }
          decodedChunkTimestamps.push(chunk.timestamp);
          this.decodeQueueSize++;
          queueMicrotask(() => {
            if (this.state !== "configured") return;
            this.decodeQueueSize = Math.max(0, this.decodeQueueSize - 1);
            this.reorderBuf.push(chunk.timestamp);
            this.reorderBuf.sort((a, b) => a - b);
            // Simulate a 6-frame B-pyramid DPB reorder depth
            while (this.reorderBuf.length > 6) {
              this.emitFrame(this.reorderBuf.shift()!);
            }
          });
        }
        private emitFrame(ptsUs: number) {
          liveVideoFrames++;
          if (liveVideoFrames > peakLiveVideoFrames) {
            peakLiveVideoFrames = liveVideoFrames;
          }
          if (liveVideoFrames >= 16) {
            this.errorCb(new Error(`HARDWARE_POOL_EXHAUSTED_${liveVideoFrames}`));
            return;
          }
          let closed = false;
          this.outputCb({
            timestamp: ptsUs,
            close() {
              if (!closed) {
                closed = true;
                liveVideoFrames--;
                totalClosedFrames++;
              }
            },
          });
        }
        async flush() {
          while (this.reorderBuf.length > 0 && this.state === "configured") {
            this.emitFrame(this.reorderBuf.shift()!);
          }
        }
        close() {
          this.state = "closed";
          this.reorderBuf = [];
          this.decodeQueueSize = 0;
        }
      };

      (globalThis as any).document = {
        createElement(tag: string) {
          if (tag === "canvas") {
            return {
              width: 320,
              height: 568,
              getContext: () => ({
                save() {},
                restore() {},
                clearRect() {},
                translate() {},
                rotate() {},
                drawImage() {},
                getImageData: () => ({ data: new Uint8Array([120, 130, 140, 255]) }),
                imageSmoothingEnabled: true,
                imageSmoothingQuality: "high",
              }),
            };
          }
          return {};
        },
      };

      // Seek to mid-clip t = 0.90s (triggers simulated CRA failure at keyframe #45 -> cascades back to IDR 0!)
      const reader = await WebCodecsSegmentVideoReader.tryCreate(new Blob([b15Bytes]), 0.9);
      assert.ok(reader, "Reader must cascade back to IDR 0 when mid-stream CRA keyframe fails");
      for (let step = 1; step <= 45; step++) {
        const ok: boolean = await reader.decodeForwardTo(0.9 + step * (0.7 / 60), 0.7);
        assert.equal(ok, true, `Step ${step} must decode without dropping futureFrames`);
      }
      reader.close();
      assert.equal(liveVideoFrames, 0, "All VideoFrames must be closed cleanly with zero leaks");
      assert.ok(
        peakLiveVideoFrames < 16,
        `Peak simultaneous live VideoFrames (${peakLiveVideoFrames}) must stay strictly < 16 hardware pool ceiling`,
      );
      assert.ok(totalClosedFrames > 60);
      console.log(
        `  ✓ Zero-drop backpressure (peakLiveFrames=${peakLiveVideoFrames} < 16) & IDR-0 cascade fallback verified`,
      );
    } finally {
      (globalThis as any).VideoDecoder = prevVD;
      (globalThis as any).EncodedVideoChunk = prevEVC;
      (globalThis as any).document = prevDoc;
    }

    // ── 5. Tier 2 Slow-Mo PTS Deduplication & seekFastForRender No-Hang ──────
    const ptsUs30 = Array.from({ length: 45 }, (_, i) => Math.round((i * 1_000_000) / 30));
    const sortedPts = buildSortedUniquePtsTableSec(ptsUs30);
    assert.equal(sortedPts.length, 45);

    const seenIndices: number[] = [];
    let cacheHits = 0;
    for (let f = 0; f < 90; f++) {
      const srcT = f * (0.7 / 60); // 11.67ms slow-mo steps at 60 FPS
      const target = resolveCanonicalPtsFrameTarget(sortedPts, 1 / 30, srcT, 1.5);
      if (seenIndices.length > 0 && seenIndices[seenIndices.length - 1] === target.frameIndex) {
        cacheHits++;
      } else {
        if (seenIndices.length > 0) {
          assert.equal(
            target.frameIndex,
            seenIndices[seenIndices.length - 1] + 1,
            "Every consecutive 30fps source frame must be visited in exact +1 order without skipping",
          );
        }
        seenIndices.push(target.frameIndex);
      }
    }
    assert.ok(
      cacheHits >= 55,
      `Expected >= 55/90 sub-frame slow-mo cache hits (0ms reuse), got ${cacheHits}`,
    );

    // Mock HTMLVideoElement that snaps currentTime within the same decoded frame WITHOUT entering `seeking = true`
    let mockCurrentTime = 0.102;
    const mockVideo: any = {
      readyState: 4,
      duration: 5.0,
      seeking: false,
      get currentTime() {
        return mockCurrentTime;
      },
      set currentTime(v: number) {
        // Simulates browser snapping sub-frame timestamp without starting an async seek or firing `seeked`
        mockCurrentTime = v;
        this.seeking = false;
      },
      addEventListener() {},
      removeEventListener() {},
    };
    const seekStart = Date.now();
    const seekRes = await seekFastForRender(mockVideo, 0.114, false, undefined, 650);
    const seekElapsedMs = Date.now() - seekStart;
    assert.equal(seekRes, true);
    assert.ok(
      seekElapsedMs < 120,
      `Synchronous non-seeking currentTime snap must settle in ~40ms instead of hanging 650ms (took ${seekElapsedMs}ms)`,
    );
    console.log(
      `  ✓ Tier 2 PTS deduplication (${cacheHits}/90 instant 0ms hits) & ${seekElapsedMs}ms seekFastForRender settle verified`,
    );

    // ── 6. 24/7 Cloud Zero-Token Batch Ceiling >= 45 MB ──────────────────────
    assert.ok(
      MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES >= 45 * 1024 * 1024,
      `Expected MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES >= 45 MB, got ${MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES}`,
    );
    console.log("  ✓ 45 MB Zero-Token 24/7 Cloud batch threshold verified");

    console.log("\nALL ~2 FPS STUTTER ELIMINATION REGRESSION TESTS PASSED!");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error("Eliminate 2FPS stutter test failed:", err);
  process.exit(1);
});
