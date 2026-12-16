import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ArrayBufferTarget as Mp4ArrayBufferTarget, Muxer as Mp4Muxer } from "mp4-muxer";
import {
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
} from "../../shared/clip-director-engine";
import { demuxMp4VideoTrack } from "../../shared/mp4-video-demuxer";
import type { RenderedVideoJob } from "../../shared/types";
import {
  buildAvcDecoderConfigRecord,
  createVideoChunkSanitizer,
  finalizeMp4VideoChunksForMuxer,
  type SanitizedVideoChunk,
} from "../../shared/webcodecs-audio-mux-guard";
import {
  clearClipStudioSessionInIdb,
  restoreClipStudioSessionFromIdb,
  saveClipStudioSessionToIdb,
} from "../../client/clip-session-store";
import {
  __resetInMemoryObjectUrlCacheForTests,
  clearAllPersistedRenderedVideosAndCheckpoints,
  CURRENT_MUX_ENGINE_VERSION,
  loadEncodedRenderSegments,
  loadPendingRenderCheckpoint,
  loadPersistedRenderedVideos,
  saveEncodedRenderSegment,
  savePendingRenderCheckpoint,
  saveRenderedVideoToVault,
} from "../../client/rendered-videos-store";

function simulateClone<T>(val: T): T {
  if (val === null || val === undefined || typeof val !== "object") return val;
  if (val instanceof ArrayBuffer) return val.slice(0) as unknown as T;
  if (ArrayBuffer.isView(val)) {
    const view = val as unknown as ArrayBufferView;
    return new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength)) as unknown as T;
  }
  if (typeof Blob !== "undefined" && val instanceof Blob) {
    return val.slice(0, val.size, val.type) as unknown as T;
  }
  if (Array.isArray(val)) return val.map((x) => simulateClone(x)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    out[k] = simulateClone(v);
  }
  return out as T;
}

function installFullMockIndexedDb() {
  const databases = new Map<
    string,
    {
      version: number;
      stores: Map<string, { keyPath?: string; data: Map<string, unknown> }>;
    }
  >();

  (globalThis.URL as any).createObjectURL = (_b: Blob) =>
    `blob:https://orhanislam.github.io/${Math.random().toString(36).slice(2)}`;
  (globalThis.URL as any).revokeObjectURL = (_u: string) => {};

  if (typeof (globalThis as any).document === "undefined") {
    (globalThis as any).document = {
      createElement(tag: string) {
        if (tag === "canvas") {
          return {
            width: 0,
            height: 0,
            getContext: () => ({ fillStyle: "", fillRect() {}, drawImage() {} }),
          };
        }
        return {
          muted: false,
          defaultMuted: false,
          playsInline: false,
          preload: "",
          setAttribute() {},
        };
      },
    };
  }
  if (typeof (globalThis as any).Image === "undefined") {
    (globalThis as any).Image = class MockImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = 100;
      naturalHeight = 100;
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    };
  }

  (globalThis as any).indexedDB = {
    open(name: string, version = 1) {
      const req: any = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        let dbRec = databases.get(name);
        const isUpgrade = !dbRec || dbRec.version < version;
        if (!dbRec) {
          dbRec = { version, stores: new Map() };
          databases.set(name, dbRec);
        } else {
          dbRec.version = version;
        }

        const dbObj: any = {
          objectStoreNames: {
            contains: (s: string) => dbRec!.stores.has(s),
          },
          createObjectStore(storeName: string, opts?: { keyPath?: string }) {
            if (!dbRec!.stores.has(storeName)) {
              dbRec!.stores.set(storeName, { keyPath: opts?.keyPath, data: new Map() });
            }
            return {};
          },
          transaction(_storeNames: string | string[], _mode?: string) {
            const tx: any = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              _scheduled: false,
              _touch() {
                if (this._scheduled) return;
                this._scheduled = true;
                queueMicrotask(() => this.oncomplete?.());
              },
              objectStore(s: string) {
                const st = dbRec!.stores.get(s)!;
                return {
                  put(val: any, explicitKey?: string) {
                    const key = String(
                      explicitKey !== undefined ? explicitKey : st.keyPath ? val[st.keyPath] : "",
                    );
                    st.data.set(key, simulateClone(val));
                    tx._touch();
                    const r: any = { onsuccess: null };
                    queueMicrotask(() => r.onsuccess?.());
                    return r;
                  },
                  get(key: string) {
                    const raw = st.data.get(String(key));
                    const r: any = {
                      result: raw === undefined ? undefined : simulateClone(raw),
                      onsuccess: null,
                    };
                    queueMicrotask(() => {
                      r.onsuccess?.();
                      tx._touch();
                    });
                    return r;
                  },
                  getAll() {
                    const r: any = {
                      result: Array.from(st.data.values()).map((v) => simulateClone(v)),
                      onsuccess: null,
                    };
                    queueMicrotask(() => {
                      r.onsuccess?.();
                      tx._touch();
                    });
                    return r;
                  },
                  getAllKeys() {
                    const r: any = {
                      result: Array.from(st.data.keys()),
                      onsuccess: null,
                    };
                    queueMicrotask(() => {
                      r.onsuccess?.();
                      tx._touch();
                    });
                    return r;
                  },
                  delete(key: string) {
                    st.data.delete(String(key));
                    tx._touch();
                    const r: any = { onsuccess: null };
                    queueMicrotask(() => r.onsuccess?.());
                    return r;
                  },
                  clear() {
                    st.data.clear();
                    tx._touch();
                    const r: any = { onsuccess: null };
                    queueMicrotask(() => r.onsuccess?.());
                    return r;
                  },
                };
              },
            };
            return tx;
          },
          close() {},
        };

        req.result = dbObj;
        if (isUpgrade && typeof req.onupgradeneeded === "function") {
          req.onupgradeneeded();
        }
        req.onsuccess?.();
      });
      return req;
    },
  };

  return databases;
}

function parseLengthPrefixedNalTypes(payload: Uint8Array): number[] {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const types: number[] = [];
  let off = 0;
  while (off + 4 <= payload.byteLength) {
    const len = view.getUint32(off, false);
    if (len === 0 || off + 4 + len > payload.byteLength) break;
    types.push(payload[off + 4] & 0x1f);
    off += 4 + len;
  }
  return types;
}

async function runTests() {
  console.log("=== iOS Safari B-Frame ctts / 57600Hz Timescale / In-Band SPS-PPS / Studio Cancel & Reset Test ===");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "isauto-ios-bframe-test-"));
  try {
    // 1. Encode a real 24-frame 360x640 30fps High-Profile H.264 MP4 WITH B-frames (-bf 2 -g 12)
    // and smoothly changing RGB colors across all 24 frames so any frozen frame is immediately caught!
    const srcBframeMp4 = path.join(tmpDir, "src_bframe_high.mp4");
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=360x640:rate=30:duration=0.8",
        "-c:v",
        "libx264",
        "-profile:v",
        "high",
        "-pix_fmt",
        "yuv420p",
        "-bf",
        "2",
        "-g",
        "12",
        "-keyint_min",
        "12",
        "-sc_threshold",
        "0",
        srcBframeMp4,
      ],
      { stdio: "pipe" },
    );

    const srcBytes = new Uint8Array(fs.readFileSync(srcBframeMp4));
    const demuxed = demuxMp4VideoTrack(srcBytes.buffer);
    assert.ok(demuxed, "demuxMp4VideoTrack must parse High-Profile B-frame MP4");
    assert.equal(demuxed.samples.length, 24, "Expected 24 video samples at 30fps * 0.8s");
    assert.ok(
      demuxed.description && demuxed.description.byteLength >= 15,
      "Expected valid avcC description record",
    );

    // Verify the source decode-order stream genuinely has out-of-order B-frame presentation timestamps!
    let sawOutOfOrderPts = false;
    for (let i = 1; i < demuxed.samples.length; i++) {
      if (demuxed.samples[i].ptsUs < demuxed.samples[i - 1].ptsUs) {
        sawOutOfOrderPts = true;
        break;
      }
    }
    assert.equal(
      sawOutOfOrderPts,
      true,
      "Test fixture must contain out-of-order B-frame PTS in decode order",
    );

    // 2. Run all 24 chunks through createVideoChunkSanitizer + simulate an updated avcC on keyframe #12
    const sanitizer = createVideoChunkSanitizer({
      container: "mp4",
      width: 360,
      height: 640,
      fps: 30,
      codec: demuxed.webCodecsCodec,
    });

    // Extract original SPS & PPS from demuxed.description, and craft a slightly different valid avcC (extra trailing zero padding on PPS)
    // to simulate Apple VTCompressionSession emitting a refreshed avcC on the 2nd GOP keyframe!
    const origAvcC = demuxed.description;
    const spsLen = (origAvcC[6] << 8) | origAvcC[7];
    const origSps = origAvcC.subarray(8, 8 + spsLen);
    const ppsOff = 8 + spsLen;
    const ppsLen = (origAvcC[ppsOff + 1] << 8) | origAvcC[ppsOff + 2];
    const origPps = origAvcC.subarray(ppsOff + 3, ppsOff + 3 + ppsLen);
    // Append harmless RBSP filler byte to PPS copy so byte-equality differs from chunk 0's avcC
    const slightlyModifiedPps = new Uint8Array(origPps.byteLength + 1);
    slightlyModifiedPps.set(origPps, 0);
    slightlyModifiedPps[origPps.byteLength] = 0x00;
    const changedAvcC = buildAvcDecoderConfigRecord(origSps, slightlyModifiedPps);

    const minPtsUs = demuxed.minPtsUs || 0;
    const collected: SanitizedVideoChunk[] = [];
    let emittedMetaCount = 0;
    for (let i = 0; i < demuxed.samples.length; i++) {
      const s = demuxed.samples[i];
      const samplePayload = srcBytes.subarray(s.offset, s.offset + s.size);
      const meta =
        i === 0
          ? {
              decoderConfig: {
                codec: demuxed.webCodecsCodec,
                codedWidth: 360,
                codedHeight: 640,
                description: origAvcC,
              },
            }
          : s.isKeyframe
            ? {
                decoderConfig: {
                  codec: demuxed.webCodecsCodec,
                  codedWidth: 360,
                  codedHeight: 640,
                  description: changedAvcC,
                },
              }
            : undefined;

      const clean = sanitizer.sanitize({
        data: samplePayload,
        type: s.isKeyframe ? "key" : "delta",
        timestamp: s.ptsUs - minPtsUs,
        duration: s.durationUs,
        meta,
      });
      if (clean.meta?.decoderConfig) {
        emittedMetaCount++;
      }
      if (i > 0 && s.isKeyframe) {
        const nalTypes = parseLengthPrefixedNalTypes(clean.data);
        assert.ok(
          nalTypes.includes(7) && nalTypes.includes(8),
          `Subsequent keyframe #${i} with updated avcC must receive in-band SPS (7) & PPS (8), got NAL types [${nalTypes.join(",")}]`,
        );
      }
      collected.push(clean);
    }

    assert.equal(
      emittedMetaCount,
      1,
      "decoderConfig metadata must be emitted to mp4-muxer strictly ONCE so stsd avcC never mutates mid-stream",
    );

    // 3. Finalize B-frame PTS/DTS/CTTS and mux into Mp4Muxer WITHOUT frameRate: 30 (using 57600Hz timescale)
    const finalized = finalizeMp4VideoChunksForMuxer(collected, 30);
    assert.equal(finalized.length, 24);
    let positiveCttsCount = 0;
    for (const vc of finalized) {
      assert.ok(vc.muxCtsOffsetUs >= 0, `ctts offset must be non-negative u32, got ${vc.muxCtsOffsetUs}`);
      if (vc.muxCtsOffsetUs > 0) positiveCttsCount++;
    }
    assert.ok(positiveCttsCount > 0, "B-frame stream must produce positive ctts composition offsets");

    const muxTarget = new Mp4ArrayBufferTarget();
    const muxer = new Mp4Muxer({
      target: muxTarget,
      video: { codec: "avc", width: 360, height: 640 },
      fastStart: "in-memory",
    });
    for (const vc of finalized) {
      muxer.addVideoChunkRaw(
        vc.data,
        vc.type,
        vc.muxPtsUs,
        vc.durationUs,
        vc.meta as any,
        vc.muxCtsOffsetUs,
      );
    }
    muxer.finalize();

    const outMp4Path = path.join(tmpDir, "ios_muxed_nofreeze.mp4");
    fs.writeFileSync(outMp4Path, Buffer.from(muxTarget.buffer));

    // 4. Verify with ffprobe: timescale === 57600, 24 decoded frames, strictly monotonic DTS (no 0-delta stts!), PTS >= DTS
    const probeJson = JSON.parse(
      execFileSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-select_streams",
          "v:0",
          "-count_frames",
          "-show_entries",
          "stream=codec_name,profile,width,height,time_base,nb_read_frames:packet=pts,dts,duration",
          "-of",
          "json",
          outMp4Path,
        ],
        { encoding: "utf8" },
      ),
    );

    const vStream = probeJson.streams?.[0];
    assert.ok(vStream, "Muxed MP4 must have a valid H.264 video stream");
    assert.equal(vStream.codec_name, "h264");
    assert.equal(
      vStream.time_base,
      "1/57600",
      `Video track mdhd timescale MUST be 1/57600 (never 1/30!), got ${vStream.time_base}`,
    );
    assert.equal(
      Number(vStream.nb_read_frames),
      24,
      `All 24 B-frame H.264 frames must decode cleanly, got ${vStream.nb_read_frames}`,
    );

    const packets: Array<{ pts: number; dts: number; duration: number }> = probeJson.packets || [];
    assert.equal(packets.length, 24, "Expected 24 MP4 video packets");
    for (let i = 0; i < packets.length; i++) {
      assert.ok(
        packets[i].pts >= packets[i].dts,
        `Packet #${i} PTS (${packets[i].pts}) must be >= DTS (${packets[i].dts}) for unsigned ctts v0`,
      );
      if (i > 0) {
        const dtsDelta = packets[i].dts - packets[i - 1].dts;
        assert.ok(
          dtsDelta > 1500,
          `Packet #${i} stts DTS delta must be strictly positive (~1920 ticks at 57600Hz, NEVER 0!), got ${dtsDelta}`,
        );
      }
    }

    // Decode all 24 frames to raw RGB24 via ffmpeg with strict error detection and verify frame motion!
    const rawRgb = execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-xerror",
        "-i",
        outMp4Path,
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    const frameBytes = 360 * 640 * 3;
    assert.equal(rawRgb.byteLength, frameBytes * 24, "ffmpeg must output all 24 RGB24 frames");

    let distinctTransitions = 0;
    for (let f = 1; f < 24; f++) {
      let diffSum = 0;
      const baseA = (f - 1) * frameBytes;
      const baseB = f * frameBytes;
      for (let p = 0; p < frameBytes; p += 97) {
        diffSum += Math.abs(rawRgb[baseB + p] - rawRgb[baseA + p]);
      }
      const meanDiff = diffSum / Math.ceil(frameBytes / 97);
      if (meanDiff > 1.5) distinctTransitions++;
    }
    assert.equal(
      distinctTransitions,
      23,
      `Every single consecutive frame transition (23/23) must visibly move (no frozen frames!), got ${distinctTransitions}/23`,
    );
    console.log("  ✓ Real High-Profile B-Frame H.264 + 57600Hz timescale + ctts + in-band SPS/PPS verified (24/24 moving frames, 0 freeze)");

    // 5. Verify pre-v2 checkpoint auto-invalidation + full clear/cancel of Downloads & Video Studio IndexedDB stores
    const idbMap = installFullMockIndexedDb();
    __resetInMemoryObjectUrlCacheForTests(true);

    // Inject a legacy pre-v2 checkpoint (simulating old frozen H.264 segments cached on user's iPhone)
    await savePendingRenderCheckpoint({
      kind: "clip_director",
      checkpointId: "legacy_cp_v1",
      startedAt: Date.now() - 5000,
      updatedAt: Date.now() - 5000,
      lastPct: 48,
      lastStage: "Legacy frozen segment",
      resumeAttempts: 0,
      selectedCarId: null,
      customTitle: "Legacy Audi",
      customPriceEur: 35000,
      colorGrade: DEFAULT_COLOR_GRADE_CONFIG,
      voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
      voiceoverText: "Тест",
      socialCaption: "",
      hashtags: [],
      carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
      brandingEnabled: true,
      zoneIndicatorEnabled: true,
      subtitlesEnabled: true,
      outroEnabled: true,
    });
    // Downgrade stored record's muxEngineVersion in raw mock DB to 1 to simulate pre-fix iPhone state
    const vaultDb = idbMap.get("isauto_rendered_videos_vault_v1");
    assert.ok(vaultDb, "Vault DB must exist");
    const cpStore = vaultDb.stores.get("pending_renders")!;
    const rawStoredCp = cpStore.data.get("clip_director") as any;
    rawStoredCp.muxEngineVersion = 1;
    cpStore.data.set("clip_director", rawStoredCp);

    const loadedLegacyCp = await loadPendingRenderCheckpoint("clip_director");
    assert.equal(
      loadedLegacyCp,
      null,
      "Pre-v2 pending render checkpoint must be auto-purged so old frozen H.264 chunks never resurrect",
    );

    // Save a fresh v2 checkpoint, encoded segment, rendered video, AND uploaded Clip Studio session
    await savePendingRenderCheckpoint({
      kind: "clip_director",
      checkpointId: "fresh_cp_v2",
      startedAt: Date.now(),
      updatedAt: Date.now(),
      lastPct: 55,
      lastStage: "Fresh v2 render",
      resumeAttempts: 0,
      selectedCarId: "car_1",
      customTitle: "Fresh BMW M5",
      customPriceEur: 89000,
      colorGrade: DEFAULT_COLOR_GRADE_CONFIG,
      voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
      voiceoverText: "Тест",
      socialCaption: "",
      hashtags: [],
      carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
      brandingEnabled: true,
      zoneIndicatorEnabled: true,
      subtitlesEnabled: true,
      outroEnabled: true,
    });
    const loadedV2Cp = await loadPendingRenderCheckpoint("clip_director");
    assert.ok(loadedV2Cp, "v2 checkpoint must load cleanly");
    assert.equal(loadedV2Cp.muxEngineVersion, CURRENT_MUX_ENGINE_VERSION);

    await saveEncodedRenderSegment({
      checkpointId: "fresh_cp_v2",
      segmentOrder: 0,
      startFrame: 0,
      endFrameExclusive: 30,
      totalFrames: 90,
      codec: demuxed.webCodecsCodec,
      avcCDescription: origAvcC,
      chunks: [
        {
          data: new Uint8Array([0, 0, 0, 2, 0x65, 0x88]),
          type: "key",
          timestampUs: 0,
          rawPresentationTimestampUs: 0,
          durationUs: 33333,
        },
      ],
    });
    const segsBeforeClear = await loadEncodedRenderSegments({
      checkpointId: "fresh_cp_v2",
      expectedTotalFrames: 90,
      expectedCodec: demuxed.webCodecsCodec,
      width: 360,
      height: 640,
    });
    assert.ok(segsBeforeClear, "v2 encoded segment must load cleanly");
    assert.equal(segsBeforeClear.completedSegmentsCount, 1);

    const sampleJob: RenderedVideoJob = {
      id: "clip_job_test_cancel_1",
      carId: "car_1",
      carTitle: "BMW M5 Competition",
      carPriceText: "89 000 €",
      carSignature: "sig_bmw",
      sourceUrl: "https://isautovarna.mobile.bg",
      aspectRatio: "9:16",
      framingMode: "cinema_stage",
      ttsEngineUsed: "SM7B Master",
      createdAt: Date.now(),
      status: "completed",
      progress: 100,
      stageMessage: "Готово",
      durationSec: 18.4,
      segments: [],
      wordTimings: [],
      caption: "IS AUTO Varna",
      isAutopilot: false,
    };
    await saveRenderedVideoToVault({
      source: "clip_director",
      job: sampleJob,
      videoBlob: new Blob([muxTarget.buffer], { type: "video/mp4" }),
    });
    assert.equal((await loadPersistedRenderedVideos()).length, 1);

    // Save a Clip Studio session with binary clip data
    const fakeClipFile = new File([srcBytes], "iphone_clip_1.mov", { type: "video/quicktime" });
    await saveClipStudioSessionToIdb({
      selectedCarId: "car_1",
      customTitle: "BMW M5",
      customPriceEur: 89000,
      clips: [
        {
          clipId: "clip_1",
          clipIndex: 0,
          filename: "iphone_clip_1.mov",
          durationSec: 4.2,
          trimStartSec: 0,
          trimEndSec: 3.5,
          width: 1080,
          height: 1920,
          included: true,
          zone: "exterior",
          shotTag: "ext_front_34",
          shotLabelBg: "Предна 3/4",
          exactBadgeBg: "ЕКСТЕРИОР • ПРЕДНА ЧАСТ",
          hasHumanSpeech: false,
          speechConfidence: 0,
          speechSegments: [],
          audioRole: "auto",
          meanLuma: 120,
          contrast: 48,
          saturation: 35,
          warmth: 4,
          motionScore: 22,
          sharpnessScore: 74,
          steadinessScore: 85,
          recommendedGradePreset: "luxury_auto_cinema",
          file: fakeClipFile,
          objectUrl: "blob:mock_clip_1",
          videoEl: {} as HTMLVideoElement,
          thumbDataUrl: "data:image/jpeg;base64,AA==",
          heroDataUrl: "data:image/jpeg;base64,AA==",
        } as any,
      ],
      carSoundFile: null,
      carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
      colorGrade: DEFAULT_COLOR_GRADE_CONFIG,
      voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
      backgroundAudioConfig: DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
    });
    assert.ok(await restoreClipStudioSessionFromIdb(), "Clip Studio session must be saved");

    // Execute BOTH full cancel/clear operations (Downloads + Video Studio)
    await clearAllPersistedRenderedVideosAndCheckpoints();
    await clearClipStudioSessionInIdb();

    assert.equal(
      (await loadPersistedRenderedVideos()).length,
      0,
      "All persisted rendered videos (downloads) must be 0 after clearAllPersistedRenderedVideosAndCheckpoints",
    );
    assert.equal(
      await loadPendingRenderCheckpoint("clip_director"),
      null,
      "Pending clip_director checkpoint must be null after clear",
    );
    assert.equal(
      await loadPendingRenderCheckpoint("photo_studio"),
      null,
      "Pending photo_studio checkpoint must be null after clear",
    );
    assert.equal(
      await loadEncodedRenderSegments({
        checkpointId: "fresh_cp_v2",
        expectedTotalFrames: 90,
        expectedCodec: demuxed.webCodecsCodec,
        width: 360,
        height: 640,
      }),
      null,
      "Encoded render segments must be null after clear",
    );
    assert.equal(
      await restoreClipStudioSessionFromIdb(),
      null,
      "Clip Studio session & binary chunks must be null after clearClipStudioSessionInIdb",
    );
    console.log("  ✓ Pre-v2 checkpoint auto-purge + 100% Downloads & Video Studio IndexedDB reset verified");

    // 6. Verify source-level invariants across renderers & UI views
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    const clipRendererSrc = fs.readFileSync(
      path.join(repoRoot, "src/client/clip-director-renderer.ts"),
      "utf8",
    );
    const photoRendererSrc = fs.readFileSync(
      path.join(repoRoot, "src/client/browser-video-renderer.ts"),
      "utf8",
    );
    const demuxerSrc = fs.readFileSync(
      path.join(repoRoot, "src/shared/mp4-video-demuxer.ts"),
      "utf8",
    );
    const appSrc = fs.readFileSync(path.join(repoRoot, "src/client/App.tsx"), "utf8");
    const clipViewSrc = fs.readFileSync(
      path.join(repoRoot, "src/client/components/ClipDirectorView.tsx"),
      "utf8",
    );
    const studioViewSrc = fs.readFileSync(
      path.join(repoRoot, "src/client/components/StudioEditorView.tsx"),
      "utf8",
    );
    const archiveViewSrc = fs.readFileSync(
      path.join(repoRoot, "src/client/components/ArchiveAndSettingsView.tsx"),
      "utf8",
    );

    assert.ok(
      !/new Mp4Muxer\(\{[\s\S]{0,240}?frameRate:/m.test(clipRendererSrc) &&
        !/new Mp4Muxer\(\{[\s\S]{0,240}?frameRate:/m.test(photoRendererSrc),
      "Mp4Muxer must NEVER be configured with frameRate: 30 (forces 30Hz timescale & 0-delta stts freeze)",
    );
    assert.ok(
      clipRendererSrc.includes("finalizeMp4VideoChunksForMuxer") &&
        photoRendererSrc.includes("finalizeMp4VideoChunksForMuxer"),
      "Both Clip Director and Photo Studio renderers must finalize MP4 chunks with ctts offsets",
    );
    assert.ok(
      clipRendererSrc.includes("getOrCreateTinyUnlockMp4BlobUrl"),
      "iOS pre-blessed <video> shells must play a valid tiny MP4 source inside user tap gesture",
    );
    assert.ok(
      clipRendererSrc.includes("const beforeSeekTime = video.currentTime") &&
        !clipRendererSrc.includes("Math.abs(video.currentTime - clamped) < 0.025"),
      "seekFastForRender must never short-circuit on synchronous video.currentTime before WebKit decodes the target frame",
    );
    assert.ok(
      clipRendererSrc.includes("skipHdrDolbyVision: false") &&
        demuxerSrc.includes("stripDolbyVisionRpuNalusFromHevcSample") &&
        !clipRendererSrc.includes("await advanceVideoForwardViaPlay("),
      "iOS 10-bit HDR/Dolby Vision clips must decode via Tier 1 WebCodecs with RPU NALU stripping (never play/pause overshoot oscillation)",
    );
    assert.ok(
      /framesToPreRoll\s*\*\s*(?:2[2-9]|[3-9]\d)/.test(demuxerSrc) &&
        !demuxerSrc.includes("drainInFlightUntilTarget(380, 10)"),
      "WebCodecsSegmentVideoReader must scale GOP pre-roll timeout by framesToPreRoll instead of 10ms idle cutoff",
    );
    assert.ok(
      appSrc.includes("btn-banner-clear-all-downloads") &&
        appSrc.includes("btn-banner-reset-studio") &&
        clipViewSrc.includes("btn-reset-clip-studio") &&
        clipViewSrc.includes("btn-clear-downloads-studio") &&
        clipViewSrc.includes("btn-abort-clip-render") &&
        studioViewSrc.includes("btn-cancel-photo-render") &&
        archiveViewSrc.includes("btn-archive-clear-all-downloads"),
      "All Cancel/Reset buttons for Downloads & Video Studio must be wired across App, ClipDirectorView, StudioEditorView, and ArchiveAndSettingsView",
    );
    console.log("  ✓ Source-level iOS WebKit & Cancel/Reset UI invariants verified");
    console.log("ALL iOS NO-FREEZE & STUDIO/DOWNLOADS CANCEL TESTS PASSED!");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
