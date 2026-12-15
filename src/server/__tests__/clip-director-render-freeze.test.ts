import assert from "node:assert/strict";
import {
  createCleanDecoderVideoElement,
  ensureOffscreenVideoHost,
  playVideoWithTimeout,
  type LoadedDirectorClip,
} from "../../client/clip-analyzer";
import {
  flushEncoderWithTimeout,
  seekFastForRender,
  selectOptimalH264EncoderConfig,
  waitForEncoderQueueDrain,
  wakeSingleVideoDecoderOnIos,
} from "../../client/clip-director-renderer";

/**
 * Installs a lightweight DOM & WebKit Low-Power-Mode HTMLVideoElement mock so we can
 * deterministically reproduce the exact iOS Safari 31% (frame 171/3104, K1 -> K2) freeze conditions.
 */
function installMockIosLowPowerDom(opts?: { hangPlayForever?: boolean; requireNonZeroSeekFromMetadata?: boolean }) {
  const hangPlayForever = opts?.hangPlayForever ?? true;
  const requireNonZeroSeek = opts?.requireNonZeroSeekFromMetadata ?? true;

  const elementsById = new Map<string, any>();

  function createMockElement(tag: string): any {
    const listeners = new Map<string, Set<(...args: any[]) => void>>();
    const attrs = new Map<string, string>();
    const children: any[] = [];
    const styleObj: Record<string, string> = {};
    Object.defineProperty(styleObj, "cssText", {
      get() {
        return Object.entries(styleObj)
          .map(([k, v]) => `${k}:${v};`)
          .join("");
      },
      set(raw: string) {
        for (const k of Object.keys(styleObj)) delete styleObj[k];
        for (const part of String(raw || "").split(";")) {
          const idx = part.indexOf(":");
          if (idx > 0) {
            const k = part.slice(0, idx).trim();
            const v = part.slice(idx + 1).trim();
            if (k) styleObj[k] = v;
          }
        }
      },
      enumerable: false,
    });

    const el: any = {
      tagName: tag.toUpperCase(),
      id: "",
      style: styleObj,
      parentElement: null,
      children,
      appendChild(child: any) {
        child.parentElement = el;
        if (!children.includes(child)) children.push(child);
        if (el === body && child.id) elementsById.set(child.id, child);
        return child;
      },
      remove() {
        if (el.parentElement) {
          const idx = el.parentElement.children.indexOf(el);
          if (idx >= 0) el.parentElement.children.splice(idx, 1);
          el.parentElement = null;
        }
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      removeAttribute(k: string) {
        attrs.delete(k);
        if (k === "src") {
          el._src = "";
        }
      },
      addEventListener(type: string, fn: (...args: any[]) => void, options?: { once?: boolean }) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        const wrapped = options?.once
          ? (...a: any[]) => {
              listeners.get(type)?.delete(wrapped);
              fn(...a);
            }
          : fn;
        (wrapped as any).__orig = fn;
        listeners.get(type)!.add(wrapped);
      },
      removeEventListener(type: string, fn: (...args: any[]) => void) {
        const set = listeners.get(type);
        if (!set) return;
        for (const item of Array.from(set)) {
          if (item === fn || (item as any).__orig === fn) {
            set.delete(item);
          }
        }
      },
      dispatchEvent(type: string) {
        const set = listeners.get(type);
        if (!set) return;
        for (const fn of Array.from(set)) {
          fn();
        }
      },
    };

    if (tag === "canvas") {
      el.width = 12;
      el.height = 12;
      el.getContext = () => ({
        clearRect() {},
        drawImage() {},
        fillRect() {},
        getImageData(_x: number, _y: number, w: number, h: number) {
          // Return black/empty pixels when video readyState < 2, or visible car pixels when readyState >= 2
          const buf = new Uint8ClampedArray(w * h * 4);
          return { data: buf };
        },
      });
    }

    if (tag === "video") {
      el._src = "";
      el._currentTime = 0;
      el.duration = 5.4;
      el.readyState = 0;
      el.seeking = false;
      el.error = null;
      el.muted = false;
      el.defaultMuted = false;
      el.playsInline = false;
      el.preload = "metadata";
      el.videoWidth = 1080;
      el.videoHeight = 1920;

      Object.defineProperty(el, "src", {
        get() {
          return el._src;
        },
        set(val: string) {
          el._src = val;
          el.error = null;
        },
      });

      Object.defineProperty(el, "currentTime", {
        configurable: true,
        get() {
          return el._currentTime;
        },
        set(target: number) {
          // Exact iOS WebKit Low Power Mode quirk:
          // Setting currentTime = 0 when currentTime is ALREADY 0 at readyState <= 1 is a total NO-OP!
          if (requireNonZeroSeek && target === 0 && el._currentTime === 0 && el.readyState < 2) {
            return;
          }
          el._currentTime = target;
          el.seeking = true;
          setTimeout(() => {
            el.seeking = false;
            el.readyState = 4;
            el.dispatchEvent("loadeddata");
            el.dispatchEvent("canplay");
            el.dispatchEvent("seeked");
          }, 8);
        },
      });

      el.load = () => {
        if (!el._src) {
          el.readyState = 0;
          return;
        }
        // In iOS Low Power Mode (<=20% battery), load() only fires loadedmetadata at readyState=1!
        setTimeout(() => {
          if (!el._src) return;
          el.readyState = 1;
          el.dispatchEvent("loadedmetadata");
        }, 6);
      };

      el.play = () => {
        if (hangPlayForever) {
          // Exact bug on iOS Safari Low Power Mode after transient user activation expires:
          // play() returns a Promise that NEVER resolves and NEVER rejects!
          return new Promise<void>(() => {});
        }
        return Promise.resolve();
      };

      el.pause = () => {};
    }

    return el;
  }

  const body = createMockElement("body");
  const doc: any = {
    body,
    visibilityState: "visible",
    getElementById(id: string) {
      return elementsById.get(id) || null;
    },
    createElement(tag: string) {
      return createMockElement(tag);
    },
    addEventListener() {},
    removeEventListener() {},
  };

  (globalThis as any).document = doc;
  (globalThis as any).window = globalThis;
  if (!(globalThis.URL as any).createObjectURL) {
    (globalThis.URL as any).createObjectURL = () => `blob:mock/${Math.random().toString(36).slice(2)}`;
  }
  if (!(globalThis.URL as any).revokeObjectURL) {
    (globalThis.URL as any).revokeObjectURL = () => {};
  }

  return { createMockElement, elementsById };
}

async function testInViewportDecodeHost() {
  console.log("1. Testing in-viewport 2x2px video decode host (fixes iOS Low Power Mode offscreen suspension)...");
  const { elementsById } = installMockIosLowPowerDom();

  // Pre-seed a legacy offscreen -9999px host and confirm ensureOffscreenVideoHost upgrades it in-place
  const legacy = (globalThis as any).document.createElement("div");
  legacy.id = "is-auto-video-decode-host";
  legacy.style.cssText = "position:fixed;left:-9999px;top:0;width:2px;height:2px;";
  (globalThis as any).document.body.appendChild(legacy);
  elementsById.set(legacy.id, legacy);

  const host = ensureOffscreenVideoHost();
  assert.ok(host, "Host element must exist");
  assert.equal(host.style.left, "0", "Decode host must be inside viewport (left:0, NOT -9999px)");
  console.log("   ✔ Video decode host stays inside viewport so WebKit never throttles offscreen decoders.");
}

async function testPlayVideoWithTimeoutNeverHangs() {
  console.log("2. Testing playVideoWithTimeout against forever-pending iOS Safari play() Promise...");
  installMockIosLowPowerDom({ hangPlayForever: true });
  const hangingVideo = createCleanDecoderVideoElement();

  const t0 = Date.now();
  const played = await playVideoWithTimeout(hangingVideo, 65);
  const elapsed = Date.now() - t0;

  assert.equal(played, false, "Hanging play() must resolve to false on timeout");
  assert.ok(elapsed < 350, `Expected bounded <350ms timeout, took ${elapsed}ms`);
  console.log(`   ✔ Forever-pending video.play() bounded cleanly in ${elapsed}ms.`);
}

async function testZeroTimestampWebKitNoOpSeekFix() {
  console.log("3. Testing seekFastForRender zero-timestamp (startSec=0) iOS Low Power Mode no-op fix...");
  installMockIosLowPowerDom({ requireNonZeroSeekFromMetadata: true });
  const video = createCleanDecoderVideoElement();
  video.src = "blob:mock/clip2";
  (video as any).readyState = 1; // Stuck at HAVE_METADATA with currentTime === 0

  const t0 = Date.now();
  const ok = await seekFastForRender(video, 0, true, undefined, 600);
  const elapsed = Date.now() - t0;

  assert.equal(ok, true, "seekFastForRender(v, 0, true) must nudge currentTime > 0 and succeed");
  assert.ok(video.currentTime > 0, "currentTime must be nudged to 0.001s to wake AVFoundation");
  assert.ok(elapsed < 250, `Expected instant seek (<250ms), took ${elapsed}ms`);
  console.log(`   ✔ Zero-timestamp Clip K2 cut-boundary seek decoded frame 0 in ${elapsed}ms.`);
}

async function testClipK1ToClipK2TransitionNeverFreezesAt31Percent() {
  console.log("4. Simulating exact 17-clip K1 -> K2 transition at 31% (frame 171/3104) in iOS Low Power Mode...");
  installMockIosLowPowerDom({ hangPlayForever: true, requireNonZeroSeekFromMetadata: true });

  // Clip K2 starts with a previously released/emptied videoEl (just like after analyzeUploadedClip!)
  const releasedVideoEl = createCleanDecoderVideoElement();
  releasedVideoEl.removeAttribute("src");
  releasedVideoEl.remove();

  const heroCanvas = (globalThis as any).document.createElement("canvas");
  const mockClip2: LoadedDirectorClip = {
    clipIndex: 1,
    clipId: "clip_1_interior",
    filename: "IMG_6240_interior.MOV",
    file: new File([new Uint8Array([0, 1, 2, 3])], "IMG_6240_interior.MOV", { type: "video/quicktime" }),
    objectUrl: "",
    videoEl: releasedVideoEl,
    heroCanvas,
    thumbDataUrl: "",
    contactSheetB64: "",
    keyframeAssets: [],
    audioBuffer: null,
    duration: 5.4,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: 78,
    stdLuma: 35,
    p5Luma: 12,
    p95Luma: 190,
    meanSaturation: 45,
    warmthBias: 0,
    sharpnessScore: 80,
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
    peakAudioDb: -24,
    audioRole: "broll",
    included: true,
    trimStartSec: 0,
    trimEndSec: 5.4,
    zone: "interior",
  };

  const t0 = Date.now();
  await wakeSingleVideoDecoderOnIos(mockClip2, 0);
  const elapsed = Date.now() - t0;

  assert.notEqual(
    mockClip2.videoEl,
    releasedVideoEl,
    "Waking a released clip must mount a brand-new clean <video> element",
  );
  assert.ok(mockClip2.objectUrl.startsWith("blob:"), "Fresh blob: URL must be attached to Clip K2");
  assert.equal(mockClip2.videoEl.readyState, 4, "Clip K2 decoder must reach readyState=4 via metadata nudge");
  assert.ok(elapsed < 900, `Clip K2 wake must complete well under 900ms even if play() hangs, took ${elapsed}ms`);
  console.log(`   ✔ Clip K1 -> K2 transition woke fresh decoder & passed frame 171 in ${elapsed}ms!`);
}

async function testWebCodecsRealtimeH264AndQueueWatchdogs() {
  console.log("5. Testing WebCodecs H.264 latencyMode='realtime' config & wedged encodeQueueSize watchdog...");

  // Mock VideoEncoder.isConfigSupported to verify realtime Constrained Baseline is preferred over B-frame High Profile
  const checkedConfigs: VideoEncoderConfig[] = [];
  (globalThis as any).VideoEncoder = {
    async isConfigSupported(cfg: VideoEncoderConfig) {
      checkedConfigs.push(cfg);
      return { supported: true };
    },
  };

  const chosenLong = await selectOptimalH264EncoderConfig(1080, 1920, 30, 103.5);
  assert.ok(chosenLong, "Expected optimal H.264 config for 103.5s 17-clip timeline");
  assert.equal(chosenLong.latencyMode, "realtime", "Must enforce latencyMode='realtime' to disable B-frame stalls");
  assert.equal(chosenLong.codec, "avc1.42e032", "Must prefer 0-B-frame Constrained Baseline Level 5.0 over B-frame High Profile");
  assert.equal(chosenLong.bitrate, 5_500_000, "103.5s timeline must use Jetsam-safe 5.5 Mbps adaptive bitrate");

  // Test wedged VideoEncoder queue (encodeQueueSize stuck at 9 forever) -> must NOT spin forever!
  const wedgedEncoder = {
    encodeQueueSize: 9,
    state: "configured",
  };
  const t0 = Date.now();
  await assert.rejects(
    () => waitForEncoderQueueDrain(wedgedEncoder, 8, () => null, undefined, 90),
    /WEBCODECS_ENCODER_QUEUE_STALLED/,
    "Stalled VideoEncoder queue must trip watchdog instead of freezing at 31%",
  );
  assert.ok(Date.now() - t0 < 400, "Queue stall watchdog must trigger promptly");

  // Test AbortSignal immediate cancellation during queue drain
  const abortCtrl = new AbortController();
  setTimeout(() => abortCtrl.abort(), 20);
  await assert.rejects(
    () => waitForEncoderQueueDrain(wedgedEncoder, 8, () => null, abortCtrl.signal, 5000),
    /RENDER_ABORTED/,
    "Cancel button must immediately abort a draining encoder queue",
  );

  // Test wedged encoder.flush() timeout
  const wedgedFlushEncoder = {
    state: "configured",
    flush: () => new Promise<void>(() => {}),
  };
  await assert.rejects(
    () => flushEncoderWithTimeout(wedgedFlushEncoder, undefined, 80),
    /WEBCODECS_ENCODER_FLUSH_TIMEOUT/,
    "Wedged encoder.flush() must time out cleanly instead of hanging at 96%",
  );

  delete (globalThis as any).VideoEncoder;
  console.log("   ✔ Realtime H.264 config, queue-stall watchdog, abort cancellation & flush timeout verified.");
}

async function testNearEndSeekRejectsStale0001SeekedAndNudgesDirectlyToTarget() {
  console.log("6. Regression: near-end shot (8.5s) rejects stale 0.001s seeked event, handles NaN duration & wakes directly to 8.5s...");
  installMockIosLowPowerDom({ hangPlayForever: false, requireNonZeroSeekFromMetadata: true });

  // 6A: Stale `seeked` event arriving at currentTime=0.001 while seeking to 8.5s must be IGNORED!
  const staleVideo: any = createCleanDecoderVideoElement();
  staleVideo.src = "blob:mock/shot6";
  staleVideo.duration = 11.2;
  staleVideo.readyState = 4;
  let assignedTimes: number[] = [];
  let staleFiredOnce = false;
  let realCurrentTime = 0.001;
  Object.defineProperty(staleVideo, "currentTime", {
    get() {
      return realCurrentTime;
    },
    set(target: number) {
      assignedTimes.push(target);
      if (!staleFiredOnce && target > 5) {
        staleFiredOnce = true;
        // Simulate a stale queued `seeked` from the earlier 0.001s nudge firing FIRST!
        staleVideo.seeking = false;
        realCurrentTime = 0.001;
        setTimeout(() => {
          staleVideo.dispatchEvent("seeked");
        }, 4);
        return;
      }
      staleVideo.seeking = true;
      setTimeout(() => {
        realCurrentTime = target;
        staleVideo.seeking = false;
        staleVideo.readyState = 4;
        staleVideo.dispatchEvent("seeked");
      }, 10);
    },
  });

  const okStale = await seekFastForRender(staleVideo, 8.5, true, undefined, 900);
  assert.equal(okStale, true, "seekFastForRender must recover from stale 0.001s seeked and land at 8.5s");
  assert.ok(
    Math.abs(staleVideo.currentTime - 8.5) <= 0.1,
    `Expected currentTime near 8.5s after ignoring stale 0.001s seeked, got ${staleVideo.currentTime}s`,
  );
  assert.ok(
    assignedTimes.filter((x) => Math.abs(x - 8.5) <= 0.1).length >= 2,
    "Expected retry seek to 8.5s after rejecting stale 0.001s seeked",
  );

  // 6B: Unknown/NaN video.duration must NEVER clamp 8.5s down to 0.96s!
  const nanDurVideo = createCleanDecoderVideoElement();
  nanDurVideo.src = "blob:mock/nan_dur";
  (nanDurVideo as any).duration = Number.NaN;
  (nanDurVideo as any).readyState = 1;
  const okNan = await seekFastForRender(nanDurVideo, 8.5, true, undefined, 600);
  assert.equal(okNan, true, "seekFastForRender must succeed even if video.duration is NaN");
  assert.ok(
    Math.abs(nanDurVideo.currentTime - 8.5) <= 0.1,
    `Expected 8.5s NOT clamped to 0.96s when duration is NaN, got ${nanDurVideo.currentTime}s`,
  );

  // 6C: wakeSingleVideoDecoderOnIos(clip, 8.5) must nudge directly to 8.5s (NEVER to 0.001s!)
  const releasedEl = createCleanDecoderVideoElement();
  releasedEl.removeAttribute("src");
  releasedEl.remove();

  // Spy on video elements created by document.createElement("video")
  const origCreate = (globalThis as any).document.createElement;
  const wakeSeeks: number[] = [];
  (globalThis as any).document.createElement = (tag: string) => {
    const el = origCreate(tag);
    if (tag === "video") {
      el.duration = 11.2;
      const origDesc = Object.getOwnPropertyDescriptor(el, "currentTime")!;
      Object.defineProperty(el, "currentTime", {
        get() {
          return origDesc.get!.call(el);
        },
        set(val: number) {
          wakeSeeks.push(val);
          origDesc.set!.call(el, val);
        },
      });
    } else if (tag === "canvas") {
      el.getContext = () => ({
        clearRect() {},
        drawImage() {},
        fillRect() {},
        getImageData(_x: number, _y: number, w: number, h: number) {
          // Return non-black pixels when video readyState >= 2 so probeSourceHasVisiblePixels passes
          const buf = new Uint8ClampedArray(w * h * 4);
          for (let i = 0; i < buf.length; i += 4) {
            buf[i] = 110;
            buf[i + 1] = 120;
            buf[i + 2] = 130;
            buf[i + 3] = 255;
          }
          return { data: buf };
        },
      });
    }
    return el;
  };

  const nearEndClip: LoadedDirectorClip = {
    clipIndex: 5,
    clipId: "clip_5_shot6",
    filename: "IMG_6245_shot6.MOV",
    file: new File([new Uint8Array([0, 1, 2, 3])], "IMG_6245_shot6.MOV", { type: "video/quicktime" }),
    objectUrl: "",
    videoEl: releasedEl,
    heroCanvas: (globalThis as any).document.createElement("canvas"),
    thumbDataUrl: "",
    contactSheetB64: "",
    keyframeAssets: [],
    audioBuffer: null,
    duration: 11.2,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: 115,
    stdLuma: 35,
    p5Luma: 12,
    p95Luma: 190,
    meanSaturation: 45,
    warmthBias: 0,
    sharpnessScore: 80,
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
    peakAudioDb: -24,
    audioRole: "broll",
    included: true,
    trimStartSec: 8.5,
    trimEndSec: 10.9,
    manualTrimLocked: true,
    zone: "interior",
  };

  await wakeSingleVideoDecoderOnIos(nearEndClip, 8.5);
  assert.ok(
    wakeSeeks.every((t) => t > 1.0),
    `wakeSingleVideoDecoderOnIos(clip, 8.5) must NEVER issue a 0.001s seek! Saw: [${wakeSeeks.join(", ")}]`,
  );
  assert.ok(
    Math.abs(nearEndClip.videoEl.currentTime - 8.5) <= 0.1,
    `Expected woken videoEl.currentTime near 8.5s, got ${nearEndClip.videoEl.currentTime}s`,
  );
  console.log("   ✔ Near-end seek rejected stale 0.001s seeked, avoided NaN clamping, and woke directly at 8.5s.");
}

async function runAll() {
  console.log("=== Running iOS 31% Multi-Clip Render Freeze Regression Tests ===");
  await testInViewportDecodeHost();
  await testPlayVideoWithTimeoutNeverHangs();
  await testZeroTimestampWebKitNoOpSeekFix();
  await testClipK1ToClipK2TransitionNeverFreezesAt31Percent();
  await testWebCodecsRealtimeH264AndQueueWatchdogs();
  await testNearEndSeekRejectsStale0001SeekedAndNudgesDirectlyToTarget();
  console.log("\n✅ ALL iOS 31% MULTI-CLIP RENDER FREEZE REGRESSION TESTS PASSED!");
}

runAll().catch((err) => {
  console.error("❌ REGRESSION TEST FAILED:", err);
  process.exit(1);
});
