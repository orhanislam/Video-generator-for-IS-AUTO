/**
 * IS AUTO Varna — iOS Safari & Mobile Background Rendering Keep-Alive + WebKit Deadlock Guards
 *
 * Solves two root iOS WebKit problems:
 * 1. THE 4% / 5% AUTO-RESUME DEADLOCK:
 *    On iOS Safari (WebKit), calling `await audioCtx.resume()` outside a synchronous user-tap gesture
 *    (such as inside `useEffect` when reopening Safari to auto-resume an interrupted render, OR after
 *    async IndexedDB / network `await`s expire WebKit's ~1s transient user activation) returns a Promise
 *    that NEVER resolves and NEVER rejects — freezing progress permanently at 4%.
 *    - `resumeAudioContextWithTimeout` bounds `ctx.resume()` strictly to 180ms.
 *    - `decodeAudioBufferGestureFree` decodes MP3/WAV/AAC/M4A via `OfflineAudioContext` (zero hardware
 *      CoreAudio output session, zero user-gesture requirement, zero 4-AudioContext WebKit limit, and
 *      strict timeout guard even in iOS Low Power Mode at <=20% battery).
 *    - `yieldUnthrottledRenderTick` uses `MessageChannel` when `document.visibilityState !== "visible"`
 *      so backgrounded WebCodecs frame loops NEVER hit WebKit/Chromium's 1,000ms `setTimeout` clamp!
 *
 * 2. CONTINUOUS BACKGROUND RENDERING WHEN SAFARI IS MINIMIZED / LOCKED / SWITCHED AWAY:
 *    - `IosBackgroundRenderKeepAlive` unlocks an in-DOM `<audio loop playsinline>` playing a non-zero
 *      `-74 dBFS` 19 Hz sub-audible WAV stream synchronously inside the user's "Рендирай" tap gesture
 *      (defeating CoreAudio's zero-PCM silence suppressor while remaining 100% physically inaudible),
 *      publishes live percentage updates (`"Рендиране: 48% • Audi RS6..."`) to iOS Lock Screen / Dynamic
 *      Island via `navigator.mediaSession`, and provides a live 384×216 floating Picture-in-Picture (PiP)
 *      progress monitor so iOS keeps WebKit + VideoToolbox H.264 hardware encoding running unthrottled
 *      even when the user switches away from Safari!
 */

export function awaitWithTimeout<T>(
  promise: PromiseLike<T>,
  timeoutMs: number,
  fallbackValue: T,
): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const tid = globalThis.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallbackValue);
      }
    }, Math.max(10, timeoutMs));

    Promise.resolve(promise).then(
      (val) => {
        if (!settled) {
          settled = true;
          globalThis.clearTimeout(tid);
          resolve(val);
        }
      },
      () => {
        if (!settled) {
          settled = true;
          globalThis.clearTimeout(tid);
          resolve(fallbackValue);
        }
      },
    );
  });
}

/**
 * Deadlock-proof wrapper around `AudioContext.resume()`.
 * Never blocks longer than `timeoutMs` (default 180ms) if iOS WebKit refuses to resume without a tap gesture.
 */
export async function resumeAudioContextWithTimeout(
  ctx: { readonly state?: string; resume?: () => Promise<void> } | null | undefined,
  timeoutMs = 180,
): Promise<boolean> {
  if (!ctx || typeof ctx.resume !== "function") return false;
  if (ctx.state === "running") return true;
  try {
    const ok = await awaitWithTimeout(
      ctx.resume().then(
        () => true,
        () => false,
      ),
      timeoutMs,
      false,
    );
    return ok && ctx.state === "running";
  } catch {
    return false;
  }
}

function createOfflineDecoderContext(sampleRate = 44100): OfflineAudioContext | null {
  const OffCtx =
    (globalThis as unknown as { OfflineAudioContext?: typeof OfflineAudioContext })
      .OfflineAudioContext ||
    (globalThis as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;
  if (!OffCtx) return null;
  try {
    return new OffCtx(1, 1, sampleRate);
  } catch {
    try {
      return new OffCtx(1, 128, 44100);
    } catch {
      return null;
    }
  }
}

export function createGestureFreeAudioBuffer(
  numberOfChannels: number,
  length: number,
  sampleRate: number,
): AudioBuffer {
  const safeCh = Math.max(1, numberOfChannels);
  const safeLen = Math.max(1, length);
  if (typeof AudioBuffer === "function") {
    try {
      return new AudioBuffer({
        numberOfChannels: safeCh,
        length: safeLen,
        sampleRate,
      });
    } catch {}
  }
  const off = createOfflineDecoderContext(sampleRate);
  if (off) {
    return off.createBuffer(safeCh, safeLen, sampleRate);
  }
  const Ctx =
    (globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext ||
    (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) {
    throw new Error("WebAudio API is unavailable in this environment.");
  }
  const ctx = new Ctx();
  try {
    return ctx.createBuffer(safeCh, safeLen, sampleRate);
  } finally {
    void ctx.close().catch(() => {});
  }
}

/**
 * Decodes compressed audio (MP3, WAV, AAC, M4A) WITHOUT creating a hardware output `AudioContext`
 * and WITHOUT requiring a user gesture on iOS Safari / Low Power Mode.
 */
export async function decodeAudioBufferGestureFree(
  rawBuffer: ArrayBuffer,
  timeoutMs = 9000,
  preferredSampleRate = 44100,
): Promise<AudioBuffer> {
  if (!rawBuffer || rawBuffer.byteLength < 8) {
    throw new Error("Empty audio buffer passed to decodeAudioBufferGestureFree.");
  }

  const runDecodeOn = (ctx: BaseAudioContext, buf: ArrayBuffer): Promise<AudioBuffer> =>
    new Promise<AudioBuffer>((resolve, reject) => {
      let settled = false;
      const tid = globalThis.setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error("AUDIO_DECODE_TIMEOUT"));
        }
      }, Math.max(250, timeoutMs));

      const onOk = (decoded: AudioBuffer) => {
        if (!settled) {
          settled = true;
          globalThis.clearTimeout(tid);
          resolve(decoded);
        }
      };
      const onErr = (err: unknown) => {
        if (!settled) {
          settled = true;
          globalThis.clearTimeout(tid);
          reject(err instanceof Error ? err : new Error(String(err || "decodeAudioData failed")));
        }
      };

      try {
        const p = ctx.decodeAudioData(buf, onOk, onErr);
        if (p && typeof p.then === "function") {
          p.then(onOk, onErr);
        }
      } catch (err) {
        onErr(err);
      }
    });

  // Tier 1: Pure in-memory OfflineAudioContext (zero hardware output unit, zero gesture requirement!)
  const off = createOfflineDecoderContext(preferredSampleRate);
  if (off) {
    try {
      // Keep a copy only if fallback might be needed
      const slice = rawBuffer.slice(0);
      return await runDecodeOn(off, slice);
    } catch (offErr: any) {
      if (offErr?.message === "AUDIO_DECODE_TIMEOUT") {
        throw offErr;
      }
      // Fall through to AudioContext fallback only for exotic CoreAudio containers
    }
  }

  // Tier 2: Bounded hardware AudioContext fallback (strictly closed immediately in finally)
  const Ctx =
    (globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext ||
    (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) {
    throw new Error("No WebAudio decoder available.");
  }
  const liveCtx = new Ctx();
  try {
    return await runDecodeOn(liveCtx, rawBuffer.slice(0));
  } finally {
    void liveCtx.close().catch(() => {});
  }
}

let sharedYieldChannel: MessageChannel | null = null;
let nextChannelWaiterId = 1;
const pendingChannelWaiters = new Map<number, () => void>();

function ensureYieldChannel(): MessageChannel | null {
  if (sharedYieldChannel) return sharedYieldChannel;
  if (typeof MessageChannel === "undefined") return null;
  try {
    const mc = new MessageChannel();
    mc.port1.onmessage = (ev: MessageEvent) => {
      const id = Number(ev.data);
      const waiter = pendingChannelWaiters.get(id);
      if (waiter) {
        pendingChannelWaiters.delete(id);
        waiter();
      }
    };
    (mc.port1 as unknown as { unref?: () => void }).unref?.();
    (mc.port2 as unknown as { unref?: () => void }).unref?.();
    sharedYieldChannel = mc;
    return mc;
  } catch {
    return null;
  }
}

/**
 * Yields to the browser event loop WITHOUT triggering Safari/Chrome's 1,000ms background-tab `setTimeout` clamp.
 * - When tab is visible: uses `setTimeout(r, 0)` so React UI & touch gestures stay silky smooth.
 * - When tab is hidden/minimized: uses `MessageChannel` (`< 0.1ms` macrotask, unthrottled while media keep-alive runs!).
 */
export function yieldUnthrottledRenderTick(abortSignal?: AbortSignal): Promise<void> {
  if (abortSignal?.aborted) return Promise.resolve();
  const isHidden =
    typeof document !== "undefined" && document.visibilityState !== "visible";
  if (isHidden) {
    const mc = ensureYieldChannel();
    if (mc) {
      return new Promise<void>((resolve) => {
        let done = false;
        const cid = nextChannelWaiterId++;
        const finish = () => {
          if (!done) {
            done = true;
            pendingChannelWaiters.delete(cid);
            resolve();
          }
        };
        const safetyTid = globalThis.setTimeout(finish, 60);
        const waiter = () => {
          globalThis.clearTimeout(safetyTid);
          finish();
        };
        pendingChannelWaiters.set(cid, waiter);
        try {
          mc.port2.postMessage(cid);
        } catch {
          pendingChannelWaiters.delete(cid);
          globalThis.clearTimeout(safetyTid);
          finish();
        }
      });
    }
  }
  return new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0));
}

let sharedTimerWorker: Worker | null = null;
let sharedTimerWorkerFailed = false;
let nextWorkerTimerId = 1;
const workerTimerCallbacks = new Map<number, () => void>();

function ensureTimerWorker(): Worker | null {
  if (sharedTimerWorker) return sharedTimerWorker;
  if (sharedTimerWorkerFailed) return null;
  if (
    typeof Worker !== "function" ||
    typeof Blob !== "function" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    sharedTimerWorkerFailed = true;
    return null;
  }
  try {
    const src = `
      const timers = new Map();
      self.postMessage({ ready: true });
      self.onmessage = (e) => {
        const msg = e.data;
        if (!msg) return;
        if (msg.cmd === "set") {
          const tid = setTimeout(() => {
            timers.delete(msg.id);
            self.postMessage(msg.id);
          }, Math.max(0, msg.ms || 0));
          timers.set(msg.id, tid);
        } else if (msg.cmd === "clear") {
          const tid = timers.get(msg.id);
          if (tid !== undefined) {
            clearTimeout(tid);
            timers.delete(msg.id);
          }
        }
      };
    `;
    const url = URL.createObjectURL(new Blob([src], { type: "application/javascript" }));
    let urlRevoked = false;
    const revokeWorkerUrl = () => {
      if (urlRevoked) return;
      urlRevoked = true;
      try {
        URL.revokeObjectURL(url);
      } catch {}
    };
    const worker = new Worker(url);
    worker.onmessage = (ev: MessageEvent) => {
      if (ev.data && typeof ev.data === "object" && (ev.data as { ready?: boolean }).ready) {
        revokeWorkerUrl();
        return;
      }
      const id = Number(ev.data);
      const cb = workerTimerCallbacks.get(id);
      if (cb) {
        workerTimerCallbacks.delete(id);
        cb();
      }
    };
    worker.onerror = () => {
      revokeWorkerUrl();
      sharedTimerWorkerFailed = true;
      sharedTimerWorker = null;
      const pending = Array.from(workerTimerCallbacks.values());
      workerTimerCallbacks.clear();
      for (const cb of pending) {
        try {
          cb();
        } catch {}
      }
    };
    sharedTimerWorker = worker;
    return worker;
  } catch {
    sharedTimerWorkerFailed = true;
    return null;
  }
}

/**
 * Schedules a timeout that bypasses Chrome/Safari's 1,000ms–60,000ms background-tab `setTimeout` clamp
 * by using a dedicated Blob Web Worker timer (or `MessageChannel` for <= 4ms waits) whenever the tab is hidden.
 * Returns a cancellation function.
 */
export function scheduleUnthrottledTimeout(cb: () => void, ms: number): () => void {
  const safeMs = Math.max(0, Number.isFinite(ms) ? Math.round(ms) : 0);
  const isHidden =
    typeof document !== "undefined" && document.visibilityState !== "visible";

  if (isHidden) {
    const worker = ensureTimerWorker();
    if (worker) {
      const id = nextWorkerTimerId++;
      let cancelled = false;
      workerTimerCallbacks.set(id, () => {
        if (!cancelled) cb();
      });
      try {
        worker.postMessage({ cmd: "set", id, ms: safeMs });
        return () => {
          if (cancelled) return;
          cancelled = true;
          workerTimerCallbacks.delete(id);
          try {
            worker.postMessage({ cmd: "clear", id });
          } catch {}
        };
      } catch {
        workerTimerCallbacks.delete(id);
      }
    }

    if (safeMs <= 8) {
      const mc = ensureYieldChannel();
      if (mc) {
        let cancelled = false;
        let fired = false;
        const cid = nextChannelWaiterId++;
        const run = () => {
          if (cancelled || fired) return;
          fired = true;
          pendingChannelWaiters.delete(cid);
          globalThis.clearTimeout(safetyTid);
          cb();
        };
        const safetyTid = globalThis.setTimeout(run, 60);
        pendingChannelWaiters.set(cid, run);
        try {
          mc.port2.postMessage(cid);
          return () => {
            cancelled = true;
            pendingChannelWaiters.delete(cid);
            globalThis.clearTimeout(safetyTid);
          };
        } catch {
          pendingChannelWaiters.delete(cid);
          globalThis.clearTimeout(safetyTid);
        }
      }
    }
  }

  const tid = globalThis.setTimeout(cb, safeMs);
  return () => {
    globalThis.clearTimeout(tid);
  };
}

/**
 * Waits `ms` milliseconds without getting clamped to 1,000ms–60,000ms when the tab is backgrounded.
 * Resolves immediately if `abortSignal` fires.
 */
export function waitUnthrottledMs(ms: number, abortSignal?: AbortSignal): Promise<void> {
  if (abortSignal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    let cancelTimer: (() => void) | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      abortSignal?.removeEventListener("abort", finish);
      cancelTimer?.();
      cancelTimer = null;
      resolve();
    };
    abortSignal?.addEventListener("abort", finish, { once: true });
    cancelTimer = scheduleUnthrottledTimeout(finish, ms);
  });
}

let cachedSubAudibleWavUrl: string | null = null;

/**
 * Generates a 1.0-second 22050 Hz mono 16-bit PCM WAV containing a `-68 dBFS` (`±12 / 32767`)
 * 19 Hz sub-audible sine wave with zero DC offset.
 * - 100% physically inaudible to human ears on speakers & AirPods
 * - Played at `audioEl.volume = 1.0` so CoreAudio/AudioFlinger NEVER quantizes it to digital 0 (silence)!
 */
export function getOrCreateSubAudibleKeepAliveWavUrl(): string {
  if (cachedSubAudibleWavUrl) return cachedSubAudibleWavUrl;
  const sampleRate = 22050;
  const numSamples = sampleRate; // 1.0s seamless integer cycle for 19.0 Hz
  const dataBytes = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeAscii = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  const twoPiF = (2 * Math.PI * 19) / sampleRate;
  for (let i = 0; i < numSamples; i++) {
    // Amplitude 12 out of 32767 (~ -68.7 dBFS, peak <= 13 with ±1 LSB dither) — inaudible yet strictly non-zero
    const dither = (i & 1) === 0 ? 1 : -1;
    const sample = Math.round(Math.sin(i * twoPiF) * 12) + dither;
    view.setInt16(44 + i * 2, sample, true);
  }

  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    cachedSubAudibleWavUrl = URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
    return cachedSubAudibleWavUrl;
  }
  return "";
}

export interface MediaRecorderStopLike {
  readonly state?: string;
  requestData?: () => void;
  stop: () => void;
  addEventListener?: (
    type: string,
    listener: () => void,
    options?: { once?: boolean },
  ) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
  onstop?: ((ev: any) => any) | null;
  onerror?: ((ev: any) => any) | null;
}

/**
 * Stops a `MediaRecorder` without risking the notorious iOS Safari WebKit `95%` deadlock
 * inside `MediaRecorderPrivateAVAssetWriter::stopRecording` / `finishWritingWithCompletionHandler:`.
 *
 * Safeguards:
 * 1. Flushes any buffered media via `requestData()` before `stop()`.
 * 2. Resolves immediately if `recorder.state === "inactive"` or `stop()` throws `InvalidStateError`.
 * 3. Listens to `stop`, `error`, AND `abortSignal` (so tapping "× Спри" unblocks in 0ms).
 * 4. Nudges `MediaStreamTrack.stop()` after 650ms if WebKit `AVAssetWriter` is waiting on live track EOS,
 *    and enforces a hard upper timeout (`timeoutMs`, default 2200ms) so rendering can NEVER hang at 95–98%.
 */
export async function stopMediaRecorderSafely(
  recorder: MediaRecorderStopLike | null | undefined,
  opts?: {
    streamsToStop?: Array<
      { getTracks?: () => Array<{ stop?: () => void }> } | null | undefined
    >;
    abortSignal?: AbortSignal;
    timeoutMs?: number;
  },
): Promise<void> {
  const stopAllTracks = () => {
    for (const s of opts?.streamsToStop || []) {
      try {
        s?.getTracks?.().forEach((tr) => {
          try {
            tr.stop?.();
          } catch {}
        });
      } catch {}
    }
  };

  if (!recorder || recorder.state === "inactive") {
    stopAllTracks();
    return;
  }

  const maxWaitMs = Math.max(120, opts?.timeoutMs ?? 2200);
  const trackNudgeMs = Math.min(650, Math.max(60, Math.floor(maxWaitMs * 0.4)));

  await new Promise<void>((resolve) => {
    let settled = false;
    const prevOnStop = recorder.onstop;
    const prevOnError = recorder.onerror;

    const finish = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(hardTid);
      globalThis.clearTimeout(nudgeTid);
      try {
        recorder.removeEventListener?.("stop", finish);
        recorder.removeEventListener?.("error", finish);
      } catch {}
      opts?.abortSignal?.removeEventListener("abort", finish);
      recorder.onstop = prevOnStop ?? null;
      recorder.onerror = prevOnError ?? null;
      stopAllTracks();
      resolve();
    };

    const nudgeTid = globalThis.setTimeout(() => {
      if (!settled) {
        stopAllTracks();
      }
    }, trackNudgeMs);

    const hardTid = globalThis.setTimeout(finish, maxWaitMs);

    if (typeof recorder.addEventListener === "function") {
      recorder.addEventListener("stop", finish, { once: true });
      recorder.addEventListener("error", finish, { once: true });
    }
    recorder.onstop = (ev: unknown) => {
      try {
        prevOnStop?.(ev);
      } catch {}
      finish();
    };
    recorder.onerror = (ev: unknown) => {
      try {
        prevOnError?.(ev);
      } catch {}
      finish();
    };
    opts?.abortSignal?.addEventListener("abort", finish, { once: true });

    try {
      if (recorder.state === "recording" || recorder.state === "paused") {
        recorder.requestData?.();
      }
    } catch {}

    try {
      if (recorder.state !== "inactive") {
        recorder.stop();
      } else {
        finish();
      }
    } catch {
      finish();
    }
  });
}

export interface BackgroundKeepAliveSession {
  updateProgress: (pct: number, stage: string, title?: string) => void;
  markCompleted: (title?: string) => void;
  canRequestPip: () => boolean;
  isPipActive: () => boolean;
  togglePictureInPicture: () => Promise<boolean>;
  getUnlockedAudioContext: () => AudioContext | null;
  release: () => void;
}

type WebKitPipVideoElement = HTMLVideoElement & {
  webkitSupportsPresentationMode?: (mode: "picture-in-picture" | "inline") => boolean;
  webkitPresentationMode?: string;
  webkitSetPresentationMode?: (mode: "picture-in-picture" | "inline") => void;
};

export interface BackgroundKeepAliveOptions {
  mode?: "render" | "upload";
}

/**
 * Starts an iOS-compatible Background Keep-Alive session (for rendering OR clip uploading).
 * IMPORTANT: Call synchronously inside the user tap / file-picker `onChange` handler
 * BEFORE any `await` so iOS Safari grants `AVAudioSession` background playback + PiP capability!
 */
export function startIosBackgroundRenderKeepAlive(
  initialTitle: string,
  opts?: BackgroundKeepAliveOptions,
): BackgroundKeepAliveSession {
  const mode: "render" | "upload" = opts?.mode === "upload" ? "upload" : "render";
  if (typeof document === "undefined" || typeof window === "undefined") {
    return {
      updateProgress: () => {},
      markCompleted: () => {},
      canRequestPip: () => false,
      isPipActive: () => false,
      togglePictureInPicture: async () => false,
      getUnlockedAudioContext: () => null,
      release: () => {},
    };
  }

  let released = false;
  let currentTitle = initialTitle || "IS AUTO Варна";
  let currentPct = mode === "upload" ? 2 : 4;
  let currentStage =
    mode === "upload"
      ? "Подготовка за фоново качване на клиповете..."
      : "Подготовка за фоново рендиране...";

  // 1. Sub-audible <audio loop> element unlocked synchronously inside user tap!
  // IMPORTANT: Keep `volume = 1.0` because the WAV itself is already `-68.7 dBFS` (±12 LSB).
  // Lowering `volume` (e.g. 0.05) quantized ±12 LSB down to 0 LSB (digital silence), causing Safari/Chrome to freeze the tab!
  let audioEl: HTMLAudioElement | null = null;
  try {
    const wavUrl = getOrCreateSubAudibleKeepAliveWavUrl();
    if (wavUrl) {
      audioEl = document.createElement("audio");
      audioEl.src = wavUrl;
      audioEl.loop = true;
      audioEl.preload = "auto";
      audioEl.volume = 1.0;
      audioEl.setAttribute("playsinline", "true");
      audioEl.setAttribute("webkit-playsinline", "true");
      audioEl.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0.01;pointer-events:none;";
      document.body?.appendChild(audioEl);
      // Fire synchronously without awaiting so transient user activation is captured immediately
      void audioEl.play().catch(() => {});
    }
  } catch {}

  // 2. WebAudio Oscillator backup unlocked synchronously inside user tap (48kHz studio clock, fire-and-forget resume)
  let keepAliveCtx: AudioContext | null = null;
  let keepAliveOsc: OscillatorNode | null = null;
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) {
      try {
        keepAliveCtx = new Ctx({ sampleRate: 48000 });
      } catch {
        keepAliveCtx = new Ctx();
      }
      void resumeAudioContextWithTimeout(keepAliveCtx, 150);
      const gain = keepAliveCtx.createGain();
      // 0.0003 ≈ ±10 LSB (-70.4 dBFS): 100% physically inaudible yet strictly non-zero in 16-bit CoreAudio/AudioFlinger
      gain.gain.value = 0.0003;
      keepAliveOsc = keepAliveCtx.createOscillator();
      keepAliveOsc.frequency.value = 19;
      keepAliveOsc.connect(gain);
      gain.connect(keepAliveCtx.destination);
      keepAliveOsc.start();
    }
  } catch {}

  // 2b. Acquire a Web Lock while rendering/uploading so Chromium's Lifecycle Freezer never suspends or discards the tab!
  let releaseWebLock: (() => void) | null = null;
  try {
    const navLocks = (navigator as unknown as {
      locks?: {
        request?: (
          name: string,
          opts: { mode?: "exclusive" | "shared"; ifAvailable?: boolean },
          cb: (lock: unknown) => Promise<void>,
        ) => Promise<unknown>;
      };
    }).locks;
    if (navLocks && typeof navLocks.request === "function") {
      const lockName = `isauto_bg_${mode}_keepalive_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      void navLocks
        .request(lockName, { mode: "exclusive" }, () => {
          if (released) return Promise.resolve();
          return new Promise<void>((resolve) => {
            releaseWebLock = resolve;
          });
        })
        .catch(() => {});
    }
  } catch {}

  // 3. Screen Wake Lock while tab is visible
  let wakeSentinel: { release?: () => Promise<void> } | null = null;
  const acquireWake = () => {
    try {
      const navAny = navigator as unknown as {
        wakeLock?: { request?: (kind: "screen") => Promise<{ release?: () => Promise<void> }> };
      };
      if (!released && navAny?.wakeLock?.request && document.visibilityState === "visible") {
        void Promise.resolve(navAny.wakeLock.request("screen"))
          .then((s) => {
            if (!s) return;
            if (released || document.visibilityState !== "visible") {
              void s.release?.().catch(() => {});
              return;
            }
            if (wakeSentinel && wakeSentinel !== s) {
              void wakeSentinel.release?.().catch(() => {});
            }
            wakeSentinel = s;
          })
          .catch(() => {});
      }
    } catch {}
  };
  acquireWake();

  // 4. Live 384x216 Picture-in-Picture (PiP) Progress Monitor Canvas + <video>
  let pipCanvas: HTMLCanvasElement | null = null;
  let pipCtx: CanvasRenderingContext2D | null = null;
  let pipVideo: WebKitPipVideoElement | null = null;
  let pipStream: MediaStream | null = null;

  const paintPipMonitor = (pct: number, stage: string, title: string, completed = false) => {
    if (!pipCanvas || !pipCtx) return;
    const w = pipCanvas.width;
    const h = pipCanvas.height;
    pipCtx.fillStyle = "#080b12";
    pipCtx.fillRect(0, 0, w, h);

    // Top crimson/sky/emerald accent bar
    const activeColor = mode === "upload" ? "#0ea5e9" : "#e62e3d";
    pipCtx.fillStyle = completed ? "#10b981" : activeColor;
    pipCtx.fillRect(0, 0, w, 6);

    pipCtx.fillStyle = "#f8fafc";
    pipCtx.font = "800 16px -apple-system, BlinkMacSystemFont, sans-serif";
    pipCtx.fillText(
      mode === "upload" ? "IS AUTO ВАРНА • ФОНОВО КАЧВАНЕ" : "IS AUTO ВАРНА • ФОНОВ РЕНДЕР",
      20,
      34,
    );

    const shortTitle = (title || "IS AUTO").slice(0, 32);
    pipCtx.fillStyle = "#cbd5e1";
    pipCtx.font = "600 14px -apple-system, BlinkMacSystemFont, sans-serif";
    pipCtx.fillText(shortTitle, 20, 60);

    // Big percentage readout
    pipCtx.fillStyle = completed ? "#34d399" : "#ffffff";
    pipCtx.font = "900 44px -apple-system, BlinkMacSystemFont, sans-serif";
    pipCtx.fillText(
      completed ? (mode === "upload" ? "100% КАЧЕНИ" : "100% ГОТОВО") : `${Math.round(pct)}%`,
      20,
      114,
    );

    // Progress bar track + fill
    const barX = 20;
    const barY = 134;
    const barW = w - 40;
    const barH = 14;
    pipCtx.fillStyle = "rgba(255, 255, 255, 0.14)";
    pipCtx.fillRect(barX, barY, barW, barH);
    pipCtx.fillStyle = completed ? "#10b981" : activeColor;
    pipCtx.fillRect(barX, barY, Math.round((barW * Math.max(4, Math.min(100, pct))) / 100), barH);

    pipCtx.fillStyle = "#94a3b8";
    pipCtx.font = "500 12px -apple-system, BlinkMacSystemFont, sans-serif";
    const statusLine = completed
      ? mode === "upload"
        ? "Клиповете са качени! Върнете се в Safari."
        : "Видеото е запазено! Върнете се в Safari за изтегляне."
      : (
          stage ||
          (mode === "upload" ? "Качване във фонов режим..." : "Рендиране във фонов режим...")
        ).slice(0, 46);
    pipCtx.fillText(statusLine, 20, 176);
  };

  try {
    const c = document.createElement("canvas");
    c.width = 384;
    c.height = 216;
    const cCtx = c.getContext("2d");
    if (cCtx && typeof c.captureStream === "function") {
      pipCanvas = c;
      pipCtx = cCtx;
      paintPipMonitor(currentPct, currentStage, currentTitle, false);
      pipStream = c.captureStream(4);
      const v = document.createElement("video") as WebKitPipVideoElement;
      v.muted = true;
      v.defaultMuted = true;
      v.playsInline = true;
      v.autoplay = true;
      v.setAttribute("playsinline", "true");
      v.setAttribute("webkit-playsinline", "true");
      v.style.cssText =
        "position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1;";
      v.srcObject = pipStream;
      document.body?.appendChild(v);
      pipVideo = v;
      void v.play().catch(() => {});
    }
  } catch {}

  const updateMediaSession = (pct: number, title: string, completed = false) => {
    try {
      const ms = (navigator as unknown as { mediaSession?: MediaSession }).mediaSession;
      if (!ms) return;
      if (typeof MediaMetadata !== "undefined") {
        ms.metadata = new MediaMetadata({
          title: completed
            ? mode === "upload"
              ? `✅ КАЧЕНИ (100%) • ${title}`
              : `✅ ГОТОВО (100%) • ${title}`
            : mode === "upload"
              ? `Качване: ${Math.round(pct)}% • ${title}`
              : `Рендиране: ${Math.round(pct)}% • ${title}`,
          artist: "IS AUTO Варна • Видео Студио",
          album: completed
            ? mode === "upload"
              ? "Клиповете са готови в Студиото"
              : "Готово за изтегляне"
            : mode === "upload"
              ? "Качва се автоматично във фон"
              : "Работи във фонов режим",
        });
      }
      ms.playbackState = "playing";
    } catch {}
  };
  updateMediaSession(currentPct, currentTitle, false);

  const onVisibilityChange = () => {
    if (released) return;
    if (document.visibilityState === "visible") {
      acquireWake();
      if (audioEl && audioEl.paused) {
        void audioEl.play().catch(() => {});
      }
      if (keepAliveCtx && keepAliveCtx.state === "suspended") {
        void resumeAudioContextWithTimeout(keepAliveCtx, 150);
      }
    } else {
      // Ensure audio keep-alive keeps playing when user minimizes Safari or locks screen
      if (audioEl && audioEl.paused) {
        void audioEl.play().catch(() => {});
      }
      if (keepAliveCtx && keepAliveCtx.state === "suspended") {
        void resumeAudioContextWithTimeout(keepAliveCtx, 150);
      }
      paintPipMonitor(currentPct, currentStage, currentTitle, false);
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);

  let lastPipPaintAt = 0;

  const canRequestPip = (): boolean => {
    if (released || !pipVideo) return false;
    if (
      typeof pipVideo.webkitSupportsPresentationMode === "function" &&
      pipVideo.webkitSupportsPresentationMode("picture-in-picture")
    ) {
      return true;
    }
    const docAny = document as Document & { pictureInPictureEnabled?: boolean };
    return Boolean(
      docAny.pictureInPictureEnabled && typeof pipVideo.requestPictureInPicture === "function",
    );
  };

  const isPipActive = (): boolean => {
    if (!pipVideo) return false;
    if (pipVideo.webkitPresentationMode === "picture-in-picture") return true;
    return typeof document !== "undefined" && document.pictureInPictureElement === pipVideo;
  };

  const togglePictureInPicture = async (): Promise<boolean> => {
    if (released || !pipVideo) return false;
    try {
      if (audioEl && audioEl.paused) {
        void audioEl.play().catch(() => {});
      }
      if (pipVideo.paused) {
        await awaitWithTimeout(pipVideo.play(), 300, undefined);
      }
      if (isPipActive()) {
        if (typeof pipVideo.webkitSetPresentationMode === "function") {
          pipVideo.webkitSetPresentationMode("inline");
        } else if (typeof document.exitPictureInPicture === "function") {
          await awaitWithTimeout(document.exitPictureInPicture(), 500, undefined);
        }
        return false;
      }
      paintPipMonitor(currentPct, currentStage, currentTitle, false);
      if (
        typeof pipVideo.webkitSupportsPresentationMode === "function" &&
        pipVideo.webkitSupportsPresentationMode("picture-in-picture") &&
        typeof pipVideo.webkitSetPresentationMode === "function"
      ) {
        pipVideo.webkitSetPresentationMode("picture-in-picture");
        return true;
      }
      if (typeof pipVideo.requestPictureInPicture === "function") {
        await awaitWithTimeout(pipVideo.requestPictureInPicture(), 800, null);
        return isPipActive();
      }
    } catch {}
    return false;
  };

  return {
    updateProgress(pct: number, stage: string, title?: string) {
      if (released) return;
      currentPct = pct;
      currentStage = stage;
      if (title) currentTitle = title;
      const now = Date.now();
      if (now - lastPipPaintAt >= 350 || pct >= 99) {
        lastPipPaintAt = now;
        paintPipMonitor(currentPct, currentStage, currentTitle, pct >= 100);
        updateMediaSession(currentPct, currentTitle, pct >= 100);
      }
    },
    markCompleted(title?: string) {
      if (released) return;
      if (title) currentTitle = title;
      currentPct = 100;
      currentStage =
        mode === "upload"
          ? "Готово! Всички клипове са качени."
          : "Готово! Видеото е запазено.";
      paintPipMonitor(100, currentStage, currentTitle, true);
      updateMediaSession(100, currentTitle, true);
    },
    canRequestPip,
    isPipActive,
    togglePictureInPicture,
    getUnlockedAudioContext() {
      if (released || !keepAliveCtx || keepAliveCtx.state === "closed") return null;
      return keepAliveCtx;
    },
    release() {
      if (released) return;
      released = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (releaseWebLock) {
        try {
          releaseWebLock();
        } catch {}
        releaseWebLock = null;
      }
      try {
        if (isPipActive() && pipVideo) {
          if (typeof pipVideo.webkitSetPresentationMode === "function") {
            pipVideo.webkitSetPresentationMode("inline");
          } else if (typeof document.exitPictureInPicture === "function") {
            void document.exitPictureInPicture().catch(() => {});
          }
        }
      } catch {}
      try {
        pipStream?.getTracks().forEach((t) => t.stop());
      } catch {}
      try {
        if (pipVideo) {
          pipVideo.pause();
          pipVideo.srcObject = null;
          pipVideo.remove();
        }
      } catch {}
      try {
        if (audioEl) {
          audioEl.pause();
          audioEl.removeAttribute("src");
          audioEl.remove();
        }
      } catch {}
      try {
        keepAliveOsc?.stop();
      } catch {}
      void wakeSentinel?.release?.().catch(() => {});
      void keepAliveCtx?.close?.().catch(() => {});
      try {
        const ms = (navigator as unknown as { mediaSession?: MediaSession }).mediaSession;
        if (ms) ms.playbackState = "none";
      } catch {}
    },
  };
}

/**
 * Starts an iOS-compatible Background Upload Keep-Alive session so clip staging, IndexedDB persistence,
 * and video/audio analysis continue seamlessly even when the user leaves Safari or locks their phone.
 */
export function startIosBackgroundUploadKeepAlive(
  initialTitle: string,
): BackgroundKeepAliveSession {
  return startIosBackgroundRenderKeepAlive(initialTitle, { mode: "upload" });
}
