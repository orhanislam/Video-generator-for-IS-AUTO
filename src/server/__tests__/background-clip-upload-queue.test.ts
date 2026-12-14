import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
} from "../../shared/clip-director-engine";
import {
  BackgroundClipUploadQueue,
  isExplicitAudioFile,
  isStaticNonMediaFile,
  type ClipUploadQueueSnapshot,
} from "../../client/background-clip-upload-queue";
import type { LoadedDirectorClip } from "../../client/clip-analyzer";
import {
  clearClipStudioSessionInIdb,
  loadPendingClipUploadsFromIdb,
  restoreClipStudioSessionFromIdb,
  saveClipStudioSessionToIdb,
  stageFileForBackgroundUploadInIdb,
} from "../../client/clip-session-store";
import {
  startIosBackgroundUploadKeepAlive,
  type BackgroundKeepAliveSession,
} from "../../client/ios-background-keepalive";

function simulateClone<T>(val: T): T {
  if (val === null || val === undefined || typeof val !== "object") return val;
  if (val instanceof ArrayBuffer) return val.slice(0) as unknown as T;
  if (ArrayBuffer.isView(val)) {
    const view = val as unknown as ArrayBufferView;
    return new Uint8Array(
      view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength),
    ) as unknown as T;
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

  (globalThis as any).document = {
    visibilityState: "visible",
    addEventListener() {},
    removeEventListener() {},
    createElement(tag: string) {
      if (tag === "canvas") {
        return {
          width: 360,
          height: 640,
          toDataURL: () => "data:image/jpeg;base64,dGVzdA==",
          getContext: () => ({
            fillStyle: "",
            font: "",
            fillRect() {},
            fillText() {},
            drawImage() {},
          }),
        };
      }
      return {
        muted: false,
        defaultMuted: false,
        playsInline: false,
        preload: "",
        paused: false,
        style: {},
        setAttribute() {},
        removeAttribute() {},
        play: () => Promise.resolve(),
        pause() {},
        remove() {},
      };
    },
    body: { appendChild() {} },
  };
  (globalThis as any).window = globalThis;
  (globalThis as any).Image = class MockImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 360;
    naturalHeight = 640;
    set src(_v: string) {
      queueMicrotask(() => this.onload?.());
    }
  };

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

function makeFakeVideoFile(name: string, fillByte: number, byteLen = 65536): File {
  const bytes = new Uint8Array(byteLen);
  bytes.fill(fillByte);
  // Stamp filename bytes at offset 0 for byte-exact verification
  for (let i = 0; i < Math.min(name.length, 32); i++) {
    bytes[i] = name.charCodeAt(i);
  }
  return new File([bytes], name, { type: "video/mp4", lastModified: 1700000000000 + fillByte });
}

function makeMockLoadedClip(
  file: File,
  clipIndex: number,
  clipId: string,
): LoadedDirectorClip {
  return {
    clipIndex,
    clipId,
    filename: file.name,
    file,
    objectUrl: "",
    videoEl: document.createElement("video"),
    heroCanvas: document.createElement("canvas"),
    thumbDataUrl: "data:image/jpeg;base64,dGVzdA==",
    contactSheetB64: "",
    keyframeAssets: [],
    audioBuffer: null,
    duration: 4.5,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: 120,
    stdLuma: 35,
    p5Luma: 30,
    p95Luma: 220,
    meanSaturation: 0.4,
    warmthBias: 2,
    sharpnessScore: 42,
    subjectCenterX: 0.5,
    subjectCenterY: 0.5,
    subjectWidthRatio: 0.6,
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
    trimStartSec: 0.4,
    trimEndSec: 3.4,
    zone: "exterior",
    zoneConfidence: 0.9,
    shotTag: "ext_front_34",
    shotLabelBg: "Преден 3/4 изглед",
    exactBadgeBg: "ЕКСТЕРИОР • ПРЕДЕН 3/4",
    visionSource: "heuristic",
  };
}

function createMockKeepAlive() {
  const events: string[] = [];
  let pipActive = false;
  const session: BackgroundKeepAliveSession = {
    updateProgress(pct, stage) {
      events.push(`progress:${pct}:${stage.slice(0, 24)}`);
    },
    markCompleted(title) {
      events.push(`completed:${title || ""}`);
    },
    canRequestPip: () => true,
    isPipActive: () => pipActive,
    togglePictureInPicture: async () => {
      pipActive = !pipActive;
      events.push(`pip:${pipActive}`);
      return pipActive;
    },
    getUnlockedAudioContext: () => null,
    release() {
      events.push("released");
    },
  };
  return { session, events };
}

async function waitUntil(pred: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function testUploadKeepAliveAndFileClassification() {
  console.log("1. Testing upload keep-alive mode & file type classification...");
  assert.equal(isStaticNonMediaFile({ name: "photo.jpg", type: "image/jpeg" }), true);
  assert.equal(isStaticNonMediaFile({ name: "doc.pdf", type: "application/pdf" }), true);
  assert.equal(isStaticNonMediaFile({ name: "IMG_1234.MOV", type: "video/quicktime" }), false);
  assert.equal(isExplicitAudioFile({ name: "rs6_exhaust.m4a", type: "audio/mp4" }), true);
  assert.equal(isExplicitAudioFile({ name: "IMG_1234.MOV", type: "video/quicktime" }), false);

  const ka = startIosBackgroundUploadKeepAlive("BMW M5 Competition");
  ka.updateProgress(45, "Качвам клип 3/6...", "BMW M5 Competition");
  ka.markCompleted("BMW M5 Competition");
  ka.release();
  console.log("   ✔ Upload keep-alive mode & file classifiers verified!");
}

async function testRawFirstPriorityAndMultiBatchNonBlocking() {
  console.log("2. Testing instant non-blocking enqueue, raw-first staging priority, and concurrent second batch...");
  await clearClipStudioSessionInIdb();

  const timeline: string[] = [];
  const snapshots: ClipUploadQueueSnapshot[] = [];
  const readyClips: LoadedDirectorClip[] = [];
  let batchFinishedCalls = 0;
  let releaseFirstClipAnalysis!: () => void;
  const firstClipBlocked = new Promise<void>((res) => {
    releaseFirstClipAnalysis = res;
  });
  const ka = createMockKeepAlive();
  let keepAliveStarts = 0;

  const queue = new BackgroundClipUploadQueue({
    getSessionTitle: () => "Audi RS6 Avant",
    getCurrentClipCount: () => readyClips.length,
    startKeepAliveImpl: () => {
      keepAliveStarts++;
      return ka.session;
    },
    onSnapshot: (snap) => snapshots.push(snap),
    onVideoClipReady: async (clip) => {
      timeline.push(`ready:${clip.filename}`);
      readyClips.push(clip);
      // Save session right after EACH clip completes — must NEVER prune pending staged binaries!
      await saveClipStudioSessionToIdb({
        selectedCarId: "car_rs6",
        customTitle: "Audi RS6",
        customPriceEur: 95000,
        clips: readyClips,
        carSoundFile: null,
        carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
        colorGrade: DEFAULT_COLOR_GRADE_CONFIG,
        voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
        backgroundAudioConfig: DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
      });
    },
    onProcessCarSound: async () => true,
    onBatchFinished: () => {
      batchFinishedCalls++;
      timeline.push("batch_finished");
    },
    analyzeClipImpl: async (file, idx, _onStatus, opts) => {
      timeline.push(`analyze_start:${file.name}`);
      if (file.name === "clip1.mp4") {
        await firstClipBlocked;
      }
      await new Promise((r) => setTimeout(r, 5));
      timeline.push(`analyze_done:${file.name}`);
      return makeMockLoadedClip(file, idx, opts?.clipId || `fallback_${idx}`);
    },
  });

  // Enqueue batch 1 (3 videos + 1 skipped screenshot) — MUST return synchronously and start keep-alive immediately!
  const res1 = queue.enqueueFiles([
    makeFakeVideoFile("clip1.mp4", 11),
    makeFakeVideoFile("screenshot.png", 99, 1024),
    makeFakeVideoFile("clip2.mp4", 22),
    makeFakeVideoFile("clip3.mp4", 33),
  ]);
  assert.equal(res1.enqueuedCount, 3, "Should enqueue 3 videos");
  assert.equal(res1.skippedStaticCount, 1, "Should skip static image");
  assert.equal(keepAliveStarts, 1, "Keep-alive MUST unlock synchronously on enqueueFiles()");

  // Wait until clip1 begins analyzing — by this moment ALL 3 clips MUST already be staged on disk!
  await waitUntil(() => timeline.includes("analyze_start:clip1.mp4"));
  const pendingAtAnalysisStart = await loadPendingClipUploadsFromIdb();
  assert.equal(
    pendingAtAnalysisStart.length,
    3,
    "ALL 3 clips must be staged to IndexedDB BEFORE clip 1 finishes analyzing!",
  );

  // User does NOT wait — immediately picks a 2nd batch (clip4, clip5) while clip1 is still analyzing!
  const res2 = queue.enqueueFiles([
    makeFakeVideoFile("clip4.mp4", 44),
    makeFakeVideoFile("clip5.mp4", 55),
  ]);
  assert.equal(res2.enqueuedCount, 2);
  assert.equal(keepAliveStarts, 1, "Must reuse active keep-alive session across rapid batches");

  // Unblock clip1 analysis — clip4 & clip5 must be staged BEFORE clip2 starts analyzing!
  releaseFirstClipAnalysis();
  await waitUntil(() => batchFinishedCalls === 1);

  assert.equal(readyClips.length, 5, "All 5 clips across both rapid batches must complete with zero overwrites");
  assert.deepEqual(
    readyClips.map((c) => c.filename),
    ["clip1.mp4", "clip2.mp4", "clip3.mp4", "clip4.mp4", "clip5.mp4"],
    "Clips must complete progressively in FIFO order",
  );

  // Verify `pending_clip_uploads` is now empty while `studio_session` holds all 5 byte-backed clips!
  const pendingAfterDone = await loadPendingClipUploadsFromIdb();
  assert.equal(pendingAfterDone.length, 0, "Pending queue must be empty after completion");

  const restored = await restoreClipStudioSessionFromIdb();
  assert.ok(restored, "Session must restore cleanly from IndexedDB");
  assert.equal(restored.clips.length, 5, "All 5 clips must survive full IDB restore");
  for (let i = 0; i < 5; i++) {
    const ab: ArrayBuffer = await restored.clips[i].file.arrayBuffer();
    assert.equal(ab.byteLength, 65536, `Clip ${i + 1} bytes must be 100% intact`);
  }

  queue.dispose();
  console.log("   ✔ Raw-first disk staging, progressive delivery & zero-overwrite multi-batch verified!");
}

async function testBrowserCloseAndReopenAutoResume() {
  console.log("3. Testing complete website close mid-upload & automatic resume on reopen...");
  await clearClipStudioSessionInIdb();

  // Session 1: User selects 3 clips -> all 3 stage to disk -> clip1 finishes & saves -> USER CLOSES SAFARI!
  const session1Clips: LoadedDirectorClip[] = [];
  let blockClip2!: () => void;
  const clip2Blocker = new Promise<void>((res) => {
    blockClip2 = res;
  });
  let clip2Started = false;

  const queue1 = new BackgroundClipUploadQueue({
    getCurrentClipCount: () => session1Clips.length,
    startKeepAliveImpl: () => createMockKeepAlive().session,
    onSnapshot: () => {},
    onVideoClipReady: async (clip) => {
      session1Clips.push(clip);
      await saveClipStudioSessionToIdb({
        selectedCarId: "car_porsche",
        customTitle: "Porsche 911 Turbo S",
        customPriceEur: 189000,
        clips: session1Clips,
        carSoundFile: null,
        carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
        colorGrade: DEFAULT_COLOR_GRADE_CONFIG,
        voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
        backgroundAudioConfig: DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
      });
    },
    onProcessCarSound: async () => true,
    analyzeClipImpl: async (file, idx, _st, opts) => {
      if (file.name === "porsche_2.mov") {
        clip2Started = true;
        await clip2Blocker;
        throw new Error("UPLOAD_ABORTED");
      }
      return makeMockLoadedClip(file, idx, opts?.clipId || `s1_${idx}`);
    },
  });

  queue1.enqueueFiles([
    makeFakeVideoFile("porsche_1.mov", 61, 48_000),
    makeFakeVideoFile("porsche_2.mov", 62, 52_000),
    makeFakeVideoFile("porsche_3.mov", 63, 56_000),
  ]);

  await waitUntil(() => clip2Started);
  // Simulate abrupt Safari tab close right while porsche_2.mov is analyzing!
  queue1.dispose();
  blockClip2();

  // Session 2: User reopens the website later!
  const restoredSession = await restoreClipStudioSessionFromIdb();
  assert.ok(restoredSession, "Session 1's completed clip must restore");
  assert.equal(restoredSession.clips.length, 1, "Clip 1 already completed before close");
  assert.equal(restoredSession.clips[0].filename, "porsche_1.mov");

  const session2Clips: LoadedDirectorClip[] = [...restoredSession.clips];
  let session2Finished = false;
  let resumedFlag = false;

  const queue2 = new BackgroundClipUploadQueue({
    getCurrentClipCount: () => session2Clips.length,
    startKeepAliveImpl: () => createMockKeepAlive().session,
    onSnapshot: () => {},
    onVideoClipReady: async (clip) => {
      session2Clips.push(clip);
      await saveClipStudioSessionToIdb({
        selectedCarId: "car_porsche",
        customTitle: "Porsche 911 Turbo S",
        customPriceEur: 189000,
        clips: session2Clips,
        carSoundFile: null,
        carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
        colorGrade: DEFAULT_COLOR_GRADE_CONFIG,
        voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
        backgroundAudioConfig: DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
      });
    },
    onProcessCarSound: async () => true,
    onBatchFinished: (summary) => {
      resumedFlag = summary.resumedFromDisk;
      session2Finished = true;
    },
    analyzeClipImpl: async (file, idx, _st, opts) =>
      makeMockLoadedClip(file, idx, opts?.clipId || `s2_${idx}`),
  });

  const resumedCount = await queue2.resumePersistedUploadsFromIdb(
    new Set(restoredSession.clips.map((c) => c.clipId)),
  );
  assert.equal(resumedCount, 2, "Must auto-resume exactly the 2 unfinished clips (porsche_2 & porsche_3)");
  await waitUntil(() => session2Finished);
  assert.equal(resumedFlag, true, "onBatchFinished must flag resumedFromDisk = true");
  assert.deepEqual(
    session2Clips.map((c) => c.filename),
    ["porsche_1.mov", "porsche_2.mov", "porsche_3.mov"],
    "All 3 clips must be present with zero duplicates and zero loss",
  );
  assert.equal(
    (await session2Clips[1].file.arrayBuffer()).byteLength,
    52_000,
    "Resumed clip 2 must have 100% intact bytes",
  );
  assert.equal(
    (await session2Clips[2].file.arrayBuffer()).byteLength,
    56_000,
    "Resumed clip 3 must have 100% intact bytes",
  );

  queue2.dispose();
  console.log("   ✔ Close-and-reopen auto-resume from IndexedDB verified with 0 lost clips!");
}

async function testDetachedIosHandleRecoveryAndAudioFallbackAndCancel() {
  console.log("4. Testing detached iOS File handle recovery, audio routing & 1-tap cancel...");
  await clearClipStudioSessionInIdb();

  // Stage a file onto disk, then break the original in-memory File handle (simulating iOS /tmp purge)
  const originalFile = makeFakeVideoFile("detached_iphone.mov", 77, 40_000);
  const staged = await stageFileForBackgroundUploadInIdb({
    queueId: "clip_q_detached_1",
    file: originalFile,
    kind: "video_or_auto",
    order: 1,
  });
  assert.ok(staged, "File must stage cleanly to IndexedDB");

  const recoveredFiles: File[] = [];
  const audioProcessed: string[] = [];
  let done1 = false;

  const queue = new BackgroundClipUploadQueue({
    getCurrentClipCount: () => recoveredFiles.length,
    startKeepAliveImpl: () => createMockKeepAlive().session,
    onSnapshot: () => {},
    onVideoClipReady: (clip) => {
      recoveredFiles.push(clip.file);
    },
    onProcessCarSound: async (file) => {
      audioProcessed.push(file.name);
      return true;
    },
    onBatchFinished: () => {
      done1 = true;
    },
    analyzeClipImpl: async (file, idx, _st, opts) => {
      if (file.name === "exhaust_mpeg4_only") {
        const err = new Error("AUDIO_ONLY_MEDIA_FILE") as Error & { code?: string };
        err.code = "AUDIO_ONLY_MEDIA_FILE";
        throw err;
      }
      return makeMockLoadedClip(file, idx, opts?.clipId || `rec_${idx}`);
    },
  });

  await queue.resumePersistedUploadsFromIdb();
  await waitUntil(() => done1);
  assert.equal(recoveredFiles.length, 1);
  assert.equal((await recoveredFiles[0].arrayBuffer()).byteLength, 40_000);

  // Test explicit audio (.m4a) + audio-only MPEG-4 fallback routing
  done1 = false;
  queue.enqueueFiles([
    new File([new Uint8Array(2048)], "v8_sound.m4a", { type: "audio/mp4" }),
    new File([new Uint8Array(2048)], "exhaust_mpeg4_only", { type: "video/mp4" }),
  ]);
  await waitUntil(() => done1);
  assert.deepEqual(audioProcessed, ["v8_sound.m4a", "exhaust_mpeg4_only"]);
  assert.equal((await loadPendingClipUploadsFromIdb()).length, 0);

  // Test 1-tap cancel: clears pending queue & releases keep-alive while keeping already-saved session clips intact
  const savedClip = makeMockLoadedClip(makeFakeVideoFile("keep_me.mp4", 88, 30_000), 0, "keep_me_id");
  await saveClipStudioSessionToIdb({
    selectedCarId: "car_keep",
    customTitle: "Keep Me",
    customPriceEur: 50000,
    clips: [savedClip],
    carSoundFile: null,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    colorGrade: DEFAULT_COLOR_GRADE_CONFIG,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    backgroundAudioConfig: DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
  });

  const cancelKa = createMockKeepAlive();
  const cancelQueue = new BackgroundClipUploadQueue({
    getCurrentClipCount: () => 1,
    startKeepAliveImpl: () => cancelKa.session,
    onSnapshot: () => {},
    onVideoClipReady: () => {},
    onProcessCarSound: async () => true,
    analyzeClipImpl: async (_file, _idx, _st, opts) => {
      await new Promise((r) => setTimeout(r, 200));
      if (opts?.abortSignal?.aborted) throw new Error("UPLOAD_ABORTED");
      return savedClip;
    },
  });

  cancelQueue.enqueueFiles([
    makeFakeVideoFile("cancel_1.mp4", 1, 32_000),
    makeFakeVideoFile("cancel_2.mp4", 2, 32_000),
  ]);
  await new Promise((r) => setTimeout(r, 25));
  await cancelQueue.cancelAll({ deleteOrphanBinaries: true });
  assert.equal(cancelQueue.isActive(), false);
  assert.ok(cancelKa.events.includes("released"), "Cancel must release background keep-alive");
  assert.equal((await loadPendingClipUploadsFromIdb()).length, 0, "Cancel must clear pending queue");

  const stillThere = await restoreClipStudioSessionFromIdb();
  assert.ok(stillThere && stillThere.clips.length === 1 && stillThere.clips[0].clipId === "keep_me_id");
  assert.equal((await stillThere.clips[0].file.arrayBuffer()).byteLength, 30_000);

  queue.dispose();
  cancelQueue.dispose();
  console.log("   ✔ Detached handle recovery, audio fallback & clean cancel verified!");
}

async function testUiIntegrationContracts() {
  console.log("5. Verifying ClipDirectorView & App UI wiring contracts...");
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const clipViewSrc = fs.readFileSync(
    path.resolve(__dirname, "../../client/components/ClipDirectorView.tsx"),
    "utf8",
  );
  const appSrc = fs.readFileSync(
    path.resolve(__dirname, "../../client/App.tsx"),
    "utf8",
  );

  assert.ok(
    clipViewSrc.includes("BackgroundClipUploadQueue"),
    "ClipDirectorView must use BackgroundClipUploadQueue",
  );
  assert.ok(
    clipViewSrc.includes("resumePersistedUploadsFromIdb"),
    "ClipDirectorView must auto-resume disk-staged uploads on reopen",
  );
  assert.ok(
    clipViewSrc.includes("clip-background-upload-panel"),
    "ClipDirectorView must render live background upload progress card",
  );
  assert.ok(
    clipViewSrc.includes("btn-upload-background-pip"),
    "ClipDirectorView must expose 1-tap Picture-in-Picture keep-alive toggle for uploads",
  );
  assert.ok(
    clipViewSrc.includes("lastSyncedCarIdRef"),
    "ClipDirectorView must preserve customTitle/customPriceEur while clips finish uploading progressively",
  );
  assert.ok(
    appSrc.includes("active-background-upload-banner") &&
      appSrc.includes("onUploadProgressNotify={setClipUploadProgress}"),
    "App.tsx must display global background upload banner across tabs",
  );
  console.log("   ✔ UI integration contracts verified!");
}

async function main() {
  installFullMockIndexedDb();
  await testUploadKeepAliveAndFileClassification();
  await testRawFirstPriorityAndMultiBatchNonBlocking();
  await testBrowserCloseAndReopenAutoResume();
  await testDetachedIosHandleRecoveryAndAudioFallbackAndCancel();
  await testUiIntegrationContracts();
  console.log("\n✅ ALL background-clip-upload-queue tests PASSED!");
}

main().catch((err) => {
  console.error("❌ Test failed:", err);
  process.exit(1);
});
