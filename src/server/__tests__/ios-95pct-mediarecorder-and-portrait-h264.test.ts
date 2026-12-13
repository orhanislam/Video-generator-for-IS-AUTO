import assert from "node:assert/strict";
import { ArrayBufferTarget, Muxer as Mp4Muxer } from "mp4-muxer";
import {
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  buildAllClipsTimeline,
} from "../../shared/clip-director-engine";
import { extractRawAacFramesFromMp4Buffer } from "../../shared/mp4-aac-extractor";
import {
  buildAacLcAudioSpecificConfig,
  hasMp4ValidVideoAndAudioConfigs,
} from "../../shared/webcodecs-audio-mux-guard";
import type { LoadedDirectorClip } from "../../client/clip-analyzer";
import {
  renderFallbackMediaRecorder,
  selectOptimalAacEncoderConfig,
  selectOptimalH264EncoderConfig,
} from "../../client/clip-director-renderer";
import {
  startIosBackgroundRenderKeepAlive,
  stopMediaRecorderSafely,
} from "../../client/ios-background-keepalive";
import {
  __resetInMemoryObjectUrlCacheForTests,
  saveRenderedVideoToVault,
} from "../../client/rendered-videos-store";

async function testPortrait1080x1920IosH264Level50Selection() {
  console.log(
    "1. Testing iOS Safari WebKit 1080x1920 portrait H.264 Level 5.0/5.1 selection (when Level 4.x rejects height=1920 > 1088)...",
  );
  const prevVideoEncoder = (globalThis as any).VideoEncoder;
  try {
    (globalThis as any).VideoEncoder = {
      async isConfigSupported(cfg: VideoEncoderConfig) {
        // Reproduce WebKit portrait H.264 validator rejecting Level 4.0/4.1/4.2 when vertical height > 1088
        const levelHex = cfg.codec.slice(-2).toLowerCase();
        const levelNum = parseInt(levelHex, 16);
        if (cfg.height > 1088 && levelNum < 0x32) {
          return { supported: false };
        }
        return { supported: true };
      },
    };

    const chosen = await selectOptimalH264EncoderConfig(1080, 1920, 30, 43.9);
    assert.ok(
      chosen,
      "selectOptimalH264EncoderConfig must NOT return null on iOS portrait 1080x1920!",
    );
    assert.equal(chosen.codec, "avc1.42e032", "Must select 0-B-frame Constrained Baseline Level 5.0 with realtime latencyMode");
    assert.equal(chosen.latencyMode, "realtime", "Must keep latencyMode='realtime' on iOS");
    assert.equal(chosen.bitrate, 12_500_000, "43.9s timeline must use 12.5 Mbps iOS-safe Cinema bitrate");
    console.log("   ✔ Portrait 1080x1920 selected avc1.42e032 (realtime, 12.5 Mbps) on iOS WebKit.");
  } finally {
    if (prevVideoEncoder === undefined) delete (globalThis as any).VideoEncoder;
    else (globalThis as any).VideoEncoder = prevVideoEncoder;
  }
}

async function testFlexibleAacEncoderDiscovery() {
  console.log("2. Testing flexible AAC AudioEncoder config discovery (128kbps / 44.1kHz fallback)...");
  const prevAudioEncoder = (globalThis as any).AudioEncoder;
  const prevAudioData = (globalThis as any).AudioData;
  try {
    (globalThis as any).AudioData = function MockAudioData() {};
    (globalThis as any).AudioEncoder = {
      async isConfigSupported(cfg: AudioEncoderConfig & { aac?: unknown }) {
        // Simulate mobile AudioToolbox rejecting 192kbps & `aac: { format: 'aac' }` option
        if ((cfg.bitrate || 0) > 128_000 || cfg.aac) {
          return { supported: false };
        }
        return { supported: cfg.sampleRate === 44100 && cfg.numberOfChannels === 2 };
      },
    };

    const aacCfg = await selectOptimalAacEncoderConfig();
    assert.ok(aacCfg, "selectOptimalAacEncoderConfig must find supported 44.1kHz 128kbps AAC config");
    assert.equal(aacCfg.sampleRate, 44100);
    assert.equal(aacCfg.bitrate, 128_000);
    assert.equal(aacCfg.numberOfChannels, 2);
    console.log("   ✔ Flexible AAC config discovery matched 44.1kHz 128kbps stereo cleanly.");
  } finally {
    if (prevAudioEncoder === undefined) delete (globalThis as any).AudioEncoder;
    else (globalThis as any).AudioEncoder = prevAudioEncoder;
    if (prevAudioData === undefined) delete (globalThis as any).AudioData;
    else (globalThis as any).AudioData = prevAudioData;
  }
}

async function testStopMediaRecorderSafelyNeverHangsAt95Percent() {
  console.log(
    "3. Testing stopMediaRecorderSafely against forever-wedged iOS WebKit AVAssetWriter recorder.stop()...",
  );

  let requestedData = false;
  let trackStopped = false;
  const wedgedRecorder = {
    state: "recording",
    onstop: null as ((ev: unknown) => unknown) | null,
    onerror: null as ((ev: unknown) => unknown) | null,
    requestData() {
      requestedData = true;
    },
    stop() {
      // Exact iOS Safari 95% bug: state stays wedged, onstop NEVER fires!
    },
  };
  const mockStream = {
    getTracks: () => [
      {
        stop() {
          trackStopped = true;
        },
      },
    ],
  };

  const t0 = Date.now();
  await stopMediaRecorderSafely(wedgedRecorder, {
    streamsToStop: [mockStream],
    timeoutMs: 180,
  });
  const elapsed = Date.now() - t0;

  assert.equal(requestedData, true, "Must flush final timeslice via requestData() before stop()");
  assert.equal(trackStopped, true, "Must stop MediaStream tracks to nudge EOS & release hardware");
  assert.ok(elapsed < 500, `Expected bounded <500ms stop completion, took ${elapsed}ms`);

  // Also test immediate 0ms unblock when user taps "× Спри" (AbortSignal)
  const abortCtrl = new AbortController();
  setTimeout(() => abortCtrl.abort(), 20);
  const t1 = Date.now();
  await stopMediaRecorderSafely(wedgedRecorder, {
    abortSignal: abortCtrl.signal,
    timeoutMs: 5000,
  });
  assert.ok(Date.now() - t1 < 250, "AbortSignal ('× Спри') must unblock wedged MediaRecorder immediately");
  console.log("   ✔ Wedged WebKit MediaRecorder.stop() & '× Спри' abort resolved with zero freeze.");
}

async function testMediaRecorderFallbackWithSuspendedVsUnlockedAudioContext() {
  console.log(
    "4. Reproducing exact 95% ('Записвам видео 43.1s / 43.9s...') MediaRecorder fallback with suspended vs tap-unlocked AudioContext...",
  );

  const prevDoc = (globalThis as any).document;
  const prevWin = (globalThis as any).window;
  const prevMediaRecorder = (globalThis as any).MediaRecorder;
  const prevAudioCtx = (globalThis as any).AudioContext;
  const prevCreateUrl = globalThis.URL.createObjectURL;
  const prevRevokeUrl = globalThis.URL.revokeObjectURL;

  try {
    (globalThis.URL as any).createObjectURL = () => "blob:mock/url";
    (globalThis.URL as any).revokeObjectURL = () => {};

    const createMockCanvas = () => ({
      width: 1080,
      height: 1920,
      getContext: () => ({
        fillStyle: "",
        strokeStyle: "",
        font: "",
        globalAlpha: 1,
        lineWidth: 1,
        textAlign: "left",
        textBaseline: "top",
        lineJoin: "round",
        shadowColor: "",
        shadowBlur: 0,
        shadowOffsetY: 0,
        imageSmoothingEnabled: true,
        imageSmoothingQuality: "high",
        save() {},
        restore() {},
        clearRect() {},
        fillRect() {},
        beginPath() {},
        roundRect() {},
        arc() {},
        fill() {},
        stroke() {},
        fillText() {},
        strokeText() {},
        drawImage() {},
        translate() {},
        scale() {},
        measureText: (txt: string) => ({ width: txt.length * 10 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        getImageData: (_x: number, _y: number, w: number, h: number) => {
          const data = new Uint8ClampedArray(w * h * 4);
          data.fill(128);
          return { data };
        },
        canvas: { width: 1080, height: 1920 },
      }),
      captureStream: () => {
        const tracks: Array<{ kind: string; stop: () => void }> = [
          { kind: "video", stop() {} },
        ];
        return {
          getTracks: () => tracks,
          getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
          getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
          addTrack(tr: { kind: string; stop: () => void }) {
            tracks.push(tr);
          },
        };
      },
      toBlob(cb: (b: Blob | null) => void) {
        cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" }));
      },
    });

    const mockDoc: any = {
      visibilityState: "visible",
      body: { appendChild() {} },
      addEventListener() {},
      removeEventListener() {},
      getElementById: () => null,
      createElement(tag: string) {
        if (tag === "canvas") return createMockCanvas();
        return {
          style: {},
          muted: true,
          defaultMuted: true,
          playsInline: true,
          preload: "auto",
          readyState: 4,
          videoWidth: 1080,
          videoHeight: 1920,
          duration: 1.0,
          currentTime: 0.1,
          seeking: false,
          setAttribute() {},
          removeAttribute() {},
          addEventListener() {},
          removeEventListener() {},
          appendChild() {},
          remove() {},
          play: () => Promise.resolve(),
          pause() {},
          load() {},
        };
      },
    };

    let recordedStreamsAudioTrackCounts: number[] = [];

    // Mock WebKit MediaRecorder that HANGS FOREVER on stop() if a suspended audio track was attached!
    class MockWebKitMediaRecorder {
      static isTypeSupported(m: string) {
        return m.startsWith("video/mp4");
      }
      state = "inactive";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private stream: any;
      private hangOnStop: boolean;

      constructor(stream: any, _opts?: any) {
        this.stream = stream;
        const audioTracks = stream.getAudioTracks ? stream.getAudioTracks() : [];
        recordedStreamsAudioTrackCounts.push(audioTracks.length);
        // Simulate WebKit AVAssetWriter hanging on stop() whenever a suspended 0-sample audio track is attached,
        // AND even when wedged for 100% safety verification!
        this.hangOnStop = audioTracks.some((t: any) => t.__fromSuspendedCtx === true);
      }

      start(_timeslice?: number) {
        this.state = "recording";
        setTimeout(() => {
          this.ondataavailable?.({
            data: new Blob([new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])], {
              type: "video/mp4",
            }),
          });
        }, 15);
      }

      requestData() {
        this.ondataavailable?.({
          data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "video/mp4" }),
        });
      }

      stop() {
        if (this.hangOnStop) {
          // Wedged forever (exact iOS Safari bug!)
          return;
        }
        this.state = "inactive";
        setTimeout(() => this.onstop?.(), 10);
      }
    }

    // Case A: Suspended AudioContext (gesture expired!) -> must NOT attach dead audio track!
    class SuspendedIosAudioContext {
      state = "suspended";
      sampleRate = 48000;
      destination = {};
      resume() {
        return new Promise<void>(() => {}); // Hangs forever without user tap
      }
      close() {
        this.state = "closed";
        return Promise.resolve();
      }
      createMediaStreamDestination() {
        return {
          stream: {
            getAudioTracks: () => [{ kind: "audio", __fromSuspendedCtx: true, stop() {} }],
            getTracks: () => [{ kind: "audio", __fromSuspendedCtx: true, stop() {} }],
          },
          disconnect() {},
        };
      }
      createBufferSource() {
        return { buffer: null, connect() {}, start() {}, stop() {}, disconnect() {} };
      }
    }

    (globalThis as any).document = mockDoc;
    (globalThis as any).window = globalThis;
    (globalThis as any).MediaRecorder = MockWebKitMediaRecorder;
    (globalThis as any).AudioContext = SuspendedIosAudioContext;

    const fakeClip: LoadedDirectorClip = {
      clipIndex: 0,
      clipId: "clip_0",
      filename: "rs6.mov",
      file: new File([new Uint8Array([1, 2])], "rs6.mov", { type: "video/quicktime" }),
      objectUrl: "blob:mock/rs6",
      videoEl: mockDoc.createElement("video"),
      heroCanvas: createMockCanvas() as any,
      thumbDataUrl: "",
      contactSheetB64: "",
      keyframeAssets: [],
      audioBuffer: null,
      duration: 0.25,
      width: 1080,
      height: 1920,
      orientation: "vertical",
      meanLuma: 110,
      stdLuma: 30,
      p5Luma: 20,
      p95Luma: 220,
      meanSaturation: 50,
      warmthBias: 0,
      sharpnessScore: 80,
      subjectCenterX: 0.5,
      subjectWidthRatio: 0.6,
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
      trimEndSec: 0.12,
      zone: "exterior",
    };

    const shortTimeline = {
      ...buildAllClipsTimeline({
        clips: [fakeClip],
        voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, aiVoiceChoice: "none" },
        carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
        ttsDurationSec: 0,
        outroEnabled: false,
        speedRampsEnabled: false,
      }),
      bodyDurationSec: 0.1,
      outroDurationSec: 0,
      totalDurationSec: 0.1,
    };

    const fakeMasterAudio: AudioBuffer = {
      sampleRate: 48000,
      length: 4800,
      duration: 0.1,
      numberOfChannels: 2,
      getChannelData: () => new Float32Array(4800),
      copyFromChannel() {},
      copyToChannel() {},
    };

    const seenStages: Array<{ pct: number; stage: string }> = [];
    const resSuspended = await renderFallbackMediaRecorder(
      {
        clips: [fakeClip],
        timeline: shortTimeline,
        selectedCar: null,
        customTitle: "Audi RS6 4.0TFSI",
        customPriceEur: 98900,
        colorGrade: { ...DEFAULT_COLOR_GRADE_CONFIG, preset: "none", autoMatchClips: false },
        voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
        voiceoverText: "",
        carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
        carSoundRawBuffer: null,
        brandingEnabled: true,
        subtitlesEnabled: false,
        outroEnabled: false,
        onProgress: (pct, stage) => seenStages.push({ pct, stage }),
      },
      fakeMasterAudio,
      [],
      null,
    );

    assert.equal(
      recordedStreamsAudioTrackCounts[0],
      0,
      "Must NEVER attach a suspended 0-sample AudioContext track to WebKit MediaRecorder!",
    );
    assert.ok(resSuspended.blob.size > 0, "MediaRecorder fallback must output non-empty MP4 blob");
    assert.ok(
      seenStages.some((s) => s.pct === 97 && s.stage.includes("Финализирам записаното видео")),
      "Must advance progress to 97% finalization stage instead of sticking at 95%",
    );

    // Case B: Tap-unlocked keepAliveSession AudioContext (state === 'running') -> MUST attach live audio track!
    class UnlockedTapAudioContext {
      state = "running";
      sampleRate = 48000;
      destination = {};
      closeCalled = false;
      resume() {
        return Promise.resolve();
      }
      close() {
        this.closeCalled = true;
        this.state = "closed";
        return Promise.resolve();
      }
      createGain() {
        return { gain: { value: 0 }, connect() {} };
      }
      createOscillator() {
        return { frequency: { value: 19 }, connect() {}, start() {}, stop() {} };
      }
      createMediaStreamDestination() {
        return {
          stream: {
            getAudioTracks: () => [{ kind: "audio", __fromSuspendedCtx: false, stop() {} }],
            getTracks: () => [{ kind: "audio", __fromSuspendedCtx: false, stop() {} }],
          },
          disconnect() {},
        };
      }
      createBufferSource() {
        return { buffer: null, connect() {}, start() {}, stop() {}, disconnect() {} };
      }
    }

    (globalThis as any).AudioContext = UnlockedTapAudioContext;
    recordedStreamsAudioTrackCounts = [];
    const keepAlive = startIosBackgroundRenderKeepAlive("Audi RS6 4.0TFSI");
    const unlockedCtx = keepAlive.getUnlockedAudioContext() as unknown as UnlockedTapAudioContext;
    assert.ok(unlockedCtx && unlockedCtx.state === "running", "Keep-alive must expose unlocked running AudioContext");

    const resUnlocked = await renderFallbackMediaRecorder(
      {
        clips: [fakeClip],
        timeline: shortTimeline,
        selectedCar: null,
        customTitle: "Audi RS6 4.0TFSI",
        customPriceEur: 98900,
        colorGrade: { ...DEFAULT_COLOR_GRADE_CONFIG, preset: "none", autoMatchClips: false },
        voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
        voiceoverText: "",
        carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
        carSoundRawBuffer: null,
        brandingEnabled: true,
        subtitlesEnabled: false,
        outroEnabled: false,
        keepAliveSession: keepAlive,
      },
      fakeMasterAudio,
      [],
      null,
    );

    assert.equal(
      recordedStreamsAudioTrackCounts[0],
      1,
      "Tap-unlocked running AudioContext must attach live stereo audio track (preserving RS6 engine sound + voice)!",
    );
    assert.equal(
      unlockedCtx.closeCalled,
      false,
      "MediaRecorder fallback must NOT prematurely close keepAliveSession's shared AudioContext",
    );
    assert.ok(resUnlocked.blob.size > 0);
    keepAlive.release();
    assert.equal(unlockedCtx.closeCalled, true, "keepAlive.release() must close shared AudioContext cleanly");

    console.log(
      "   ✔ Suspended AudioContext starvation prevented AND tap-unlocked AudioContext audio preserved!",
    );
  } finally {
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
    if (prevWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWin;
    if (prevMediaRecorder === undefined) delete (globalThis as any).MediaRecorder;
    else (globalThis as any).MediaRecorder = prevMediaRecorder;
    if (prevAudioCtx === undefined) delete (globalThis as any).AudioContext;
    else (globalThis as any).AudioContext = prevAudioCtx;
    globalThis.URL.createObjectURL = prevCreateUrl;
    globalThis.URL.revokeObjectURL = prevRevokeUrl;
  }
}

async function testExtractRawAacFramesAndIndexedDbOnAbortSafety() {
  console.log("5. Testing extractRawAacFramesFromMp4Buffer round-trip & Safari IndexedDB tx.onabort immunity...");

  // Build an MP4 with AAC track via Mp4Muxer and extract raw AAC frames back out
  const target = new ArrayBufferTarget();
  const muxer = new Mp4Muxer({
    target,
    audio: { codec: "aac", numberOfChannels: 2, sampleRate: 48000 },
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });
  const asc = buildAacLcAudioSpecificConfig(48000, 2);
  const frameDurUs = Math.round((1024 / 48000) * 1_000_000);
  for (let i = 0; i < 5; i++) {
    muxer.addAudioChunkRaw(
      new Uint8Array([0x21, 0x10, 0x04, 0x60, i]),
      "key",
      i * frameDurUs,
      frameDurUs,
      i === 0
        ? ({
            decoderConfig: {
              codec: "mp4a.40.2",
              sampleRate: 48000,
              numberOfChannels: 2,
              description: asc,
            },
          } as any)
        : undefined,
    );
  }
  muxer.finalize();

  const extracted = extractRawAacFramesFromMp4Buffer(target.buffer);
  assert.ok(extracted, "extractRawAacFramesFromMp4Buffer must extract AAC track from MP4");
  assert.equal(extracted.sampleRate, 48000);
  assert.equal(extracted.numberOfChannels, 2);
  assert.equal(extracted.frames.length, 5);
  assert.deepEqual(Array.from(extracted.audioSpecificConfig), Array.from(asc));

  // Verify extracted AAC frames mux cleanly alongside H.264 video and pass MP4 header validation
  const avTarget = new ArrayBufferTarget();
  const avMuxer = new Mp4Muxer({
    target: avTarget,
    video: { codec: "avc", width: 1080, height: 1920 },
    audio: {
      codec: "aac",
      numberOfChannels: extracted.numberOfChannels,
      sampleRate: extracted.sampleRate,
    },
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });
  const avcC = new Uint8Array([1, 0x42, 0xe0, 0x32, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0xe0, 0x32, 1, 0, 2, 0x68, 0xce]);
  avMuxer.addVideoChunkRaw(
    new Uint8Array([0, 0, 0, 4, 0x65, 1, 2, 3]),
    "key",
    0,
    33333,
    {
      decoderConfig: {
        codec: "avc1.42e032",
        codedWidth: 1080,
        codedHeight: 1920,
        description: avcC,
      },
    } as any,
  );
  extracted.frames.forEach((frame, idx) => {
    avMuxer.addAudioChunkRaw(
      frame,
      "key",
      idx * frameDurUs,
      frameDurUs,
      idx === 0
        ? ({
            decoderConfig: {
              codec: "mp4a.40.2",
              sampleRate: extracted.sampleRate,
              numberOfChannels: extracted.numberOfChannels,
              description: extracted.audioSpecificConfig,
            },
          } as any)
        : undefined,
    );
  });
  avMuxer.finalize();
  assert.equal(
    hasMp4ValidVideoAndAudioConfigs(new Uint8Array(avTarget.buffer), {
      hasVideo: true,
      hasAudio: true,
    }),
    true,
    "Re-muxed H.264 + extracted raw AAC MP4 must have valid avcC and esds descriptors",
  );

  // Simulate iOS Safari IndexedDB QuotaExceededError firing ONLY `tx.onabort` (never `tx.oncomplete` or `tx.onerror`)!
  __resetInMemoryObjectUrlCacheForTests(true);
  const prevIdb = (globalThis as any).indexedDB;
  try {
    (globalThis as any).indexedDB = {
      open() {
        const req: any = {
          result: {
            objectStoreNames: { contains: () => true },
            close() {},
            transaction(_store: string, mode: string) {
              const tx: any = {
                oncomplete: null,
                onerror: null,
                onabort: null,
                objectStore() {
                  return {
                    getAll() {
                      const r: any = { result: [], onsuccess: null, onerror: null };
                      setTimeout(() => r.onsuccess?.(), 5);
                      return r;
                    },
                    put() {
                      const r: any = { onsuccess: null, onerror: null };
                      if (mode === "readwrite") {
                        // Fire ONLY tx.onabort (exact Safari QuotaExceeded abort behavior!)
                        setTimeout(() => tx.onabort?.(), 8);
                      }
                      return r;
                    },
                    delete() {
                      setTimeout(() => tx.oncomplete?.(), 5);
                      return {};
                    },
                  };
                },
              };
              return tx;
            },
          },
          onsuccess: null,
          onerror: null,
          onblocked: null,
          onupgradeneeded: null,
        };
        setTimeout(() => req.onsuccess?.(), 5);
        return req;
      },
    };

    const t0 = Date.now();
    const saved = await saveRenderedVideoToVault({
      source: "clip_director",
      job: {
        id: "clip_job_rs6_abort_test",
        carId: "rs6",
        carTitle: "Audi RS6 4.0TFSI",
        carPriceText: "98 900 €",
        carSignature: "sig_rs6",
        sourceUrl: "https://isautovarna.mobile.bg",
        aspectRatio: "9:16",
        framingMode: "cinema_stage",
        ttsEngineUsed: "SM7B • 17 клипа",
        status: "completed",
        progress: 100,
        stageMessage: "Готово!",
        segments: [],
        wordTimings: [],
        durationSec: 43.9,
        videoMimeType: "video/mp4",
        caption: "Audi RS6",
        createdAt: Date.now(),
        completedAt: Date.now(),
        isAutopilot: false,
      },
      videoBlob: new Blob([new Uint8Array(avTarget.buffer)], { type: "video/mp4" }),
      ext: "mp4",
      clipsRenderedCount: 17,
      hadCarSound: true,
    });
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 500, `saveRenderedVideoToVault must resolve immediately on tx.onabort (took ${elapsed}ms)`);
    assert.ok(saved.videoBlob.size > 0, "Fallback in-RAM video Blob must remain intact for instant iOS download");
    assert.ok(saved.videoUrl.length > 0, "Playable videoUrl must be returned even when Safari aborts IDB quota write");
    console.log("   ✔ Raw AAC extraction & Safari IndexedDB tx.onabort immunity verified!");
  } finally {
    if (prevIdb === undefined) delete (globalThis as any).indexedDB;
    else (globalThis as any).indexedDB = prevIdb;
  }
}

async function runAll() {
  console.log("=== Running iOS 95% (43.1s/43.9s) Freeze & Portrait H.264 Regression Tests ===");
  await testPortrait1080x1920IosH264Level50Selection();
  await testFlexibleAacEncoderDiscovery();
  await testStopMediaRecorderSafelyNeverHangsAt95Percent();
  await testMediaRecorderFallbackWithSuspendedVsUnlockedAudioContext();
  await testExtractRawAacFramesAndIndexedDbOnAbortSafety();
  console.log("\n✅ ALL iOS 95% FREEZE & PORTRAIT 1080x1920 H.264 REGRESSION TESTS PASSED!");
}

runAll().catch((err) => {
  console.error("❌ REGRESSION TEST FAILED:", err);
  process.exit(1);
});
