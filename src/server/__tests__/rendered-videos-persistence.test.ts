import assert from "node:assert/strict";
import {
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
} from "../../shared/clip-director-engine";
import type { RenderedVideoJob } from "../../shared/types";
import {
  __resetInMemoryObjectUrlCacheForTests,
  canAutoResumeCheckpoint,
  clearPendingRenderCheckpoint,
  deletePersistedRenderedVideo,
  getCachedLiveVideoBlob,
  getLatestPersistedClipDirectorVideo,
  getPersistedRenderedVideoById,
  loadPendingRenderCheckpoint,
  loadPersistedRenderedVideos,
  MAX_STORED_VIDEOS,
  mergeJobsWithPersistedVault,
  savePendingRenderCheckpoint,
  saveRenderedVideoToVault,
  updatePendingRenderCheckpointProgress,
} from "../../client/rendered-videos-store";
import {
  downloadMediaSafely,
  isIosOrIpadOsDevice,
  sanitizeDownloadFilename,
} from "../../client/video-download";

const revokedUrls = new Set<string>();
let createdUrlSeq = 0;

function installMockUrlRegistry() {
  (globalThis.URL as any).createObjectURL = (_b: Blob) => {
    createdUrlSeq += 1;
    return `blob:https://s-auto-varna-studio.static.hf.space/mock_${createdUrlSeq}`;
  };
  (globalThis.URL as any).revokeObjectURL = (u: string) => {
    revokedUrls.add(u);
  };
}

/**
 * Clone stored IDB values just like a real browser's structured-clone engine so `getAll()`
 * NEVER returns identical JS object/Blob references (`===`).
 */
function simulateIdbStructuredClone<T>(val: T): T {
  if (val === null || val === undefined || typeof val !== "object") return val;
  if (val instanceof ArrayBuffer) {
    return val.slice(0) as unknown as T;
  }
  if (typeof Blob !== "undefined" && val instanceof Blob) {
    // Return a brand-new Blob wrapper instance (`cloned !== val`), matching real Safari/Chrome IDB!
    return val.slice(0, val.size, val.type) as unknown as T;
  }
  if (Array.isArray(val)) {
    return val.map((item) => simulateIdbStructuredClone(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    out[k] = simulateIdbStructuredClone(v);
  }
  return out as T;
}

/**
 * Minimal disk-simulating IndexedDB mock so we can verify real IDB transaction persistence
 * even when all in-memory JS caches are wiped (simulating closing & reopening Safari/Chrome).
 */
function installMockIndexedDb() {
  const databases = new Map<
    string,
    {
      version: number;
      stores: Map<string, { keyPath?: string; data: Map<string, unknown> }>;
    }
  >();

  const fakeIdb = {
    open(name: string, version = 1) {
      const req: any = {
        result: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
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
              dbRec!.stores.set(storeName, {
                keyPath: opts?.keyPath,
                data: new Map(),
              });
            }
            return {};
          },
          transaction(storeName: string, _mode?: string) {
            const tx: any = {
              oncomplete: null,
              onerror: null,
              objectStore(s: string) {
                const st = dbRec!.stores.get(s)!;
                return {
                  put(val: any, explicitKey?: string) {
                    const key = String(
                      explicitKey !== undefined
                        ? explicitKey
                        : st.keyPath
                          ? val[st.keyPath]
                          : "",
                    );
                    st.data.set(key, simulateIdbStructuredClone(val));
                    queueMicrotask(() => tx.oncomplete?.());
                    return {};
                  },
                  get(key: string) {
                    const raw = st.data.get(String(key));
                    const getReq: any = {
                      result: raw === undefined ? undefined : simulateIdbStructuredClone(raw),
                      onsuccess: null,
                    };
                    queueMicrotask(() => getReq.onsuccess?.());
                    return getReq;
                  },
                  getAll() {
                    const allReq: any = {
                      result: Array.from(st.data.values()).map((v) =>
                        simulateIdbStructuredClone(v),
                      ),
                      onsuccess: null,
                    };
                    queueMicrotask(() => allReq.onsuccess?.());
                    return allReq;
                  },
                  delete(key: string) {
                    st.data.delete(String(key));
                    queueMicrotask(() => tx.oncomplete?.());
                    return {};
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

  (globalThis as any).indexedDB = fakeIdb;
}

function makeSampleJob(id: string, title: string, createdAt: number): RenderedVideoJob {
  return {
    id,
    carId: "bazar_1001",
    carTitle: title,
    carPriceText: "45 900 €",
    carSignature: `sig_${id}`,
    sourceUrl: "https://isautovarna.mobile.bg",
    aspectRatio: "9:16",
    framingMode: "cinema_stage",
    ttsEngineUsed: "Борислав Neural (BG) • 4 клипа",
    status: "completed",
    progress: 100,
    stageMessage: "Готово!",
    segments: [],
    wordTimings: [],
    durationSec: 26.4,
    videoUrl: `blob:https://orhanislam.github.io/${id}`,
    videoMimeType: "video/mp4",
    coverUrl: `blob:https://orhanislam.github.io/${id}_cover`,
    caption: `🔥 ${title}\n#isauto #варна`,
    createdAt,
    completedAt: createdAt,
    isAutopilot: false,
  };
}

async function runTests() {
  console.log("=== Testing IndexedDB Rendered Videos Vault, iOS WebKitBlobResource Fix & Auto-Resume ===");
  installMockUrlRegistry();
  installMockIndexedDb();
  __resetInMemoryObjectUrlCacheForTests(true);
  revokedUrls.clear();

  // 1. Save a Clip Director video + immediately run mergeJobsWithPersistedVault (exact sequence after render!)
  //    Verify hydrated.videoUrl is NEVER prematurely revoked!
  console.log("1. Verifying active blob: URLs are NEVER revoked on post-render merge & survive reopen...");
  const mp4Bytes1 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  const coverBytes1 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const clipJob = makeSampleJob("clip_job_rs6_1", "Audi RS6 Avant 4.0 TFSI Нов внос", 1_700_000_100_000);
  const hydratedClip = await saveRenderedVideoToVault({
    source: "clip_director",
    job: clipJob,
    videoBlob: new Blob([mp4Bytes1], { type: "video/mp4;codecs=avc1.42E01E,mp4a.40.2" }),
    coverBlob: new Blob([coverBytes1], { type: "image/jpeg" }),
    ext: "mp4",
    clipsRenderedCount: 5,
    hadHumanSpeech: true,
    hadCarSound: true,
    hashtags: ["#isauto", "#rs6"],
  });

  // Immediately simulate `studioApi.recordClientJob(hydrated.job)` -> `mergeJobsWithPersistedVault`
  const immediateMerge = await mergeJobsWithPersistedVault([hydratedClip.job]);
  assert.equal(
    revokedUrls.has(hydratedClip.videoUrl),
    false,
    "CRITICAL REGRESSION GUARD: hydrated.videoUrl must NEVER be revoked by mergeJobsWithPersistedVault (causes WebKitBlobResource error 1)!",
  );
  assert.equal(
    immediateMerge[0].videoUrl,
    hydratedClip.videoUrl,
    "Same stable Object URL must be reused across components in the same session",
  );
  assert.equal(
    hydratedClip.job.videoMimeType,
    "video/mp4",
    "Codec parameters must be stripped so iOS Share Sheet & Photos accept video/mp4",
  );
  assert.ok(
    getCachedLiveVideoBlob("clip_job_rs6_1"),
    "Synchronous 0ms RAM Blob lookup must succeed immediately for iOS user-gesture share",
  );

  const photoJob = makeSampleJob("job_eqs_2", "Mercedes-Benz EQS 580 4MATIC", 1_700_000_200_000);
  await saveRenderedVideoToVault({
    source: "photo_studio",
    job: photoJob,
    videoBlob: new Blob([mp4Bytes1], { type: "video/mp4" }),
    coverBlob: new Blob([coverBytes1], { type: "image/jpeg" }),
    ext: "mp4",
  });

  // Simulate closing the browser: wipe 100% of in-memory Object URL caches & fallback RAM maps
  // (leaving ONLY raw ArrayBuffer bytes persisted into IndexedDB on disk!)
  __resetInMemoryObjectUrlCacheForTests(true);
  revokedUrls.clear();

  const restoredAll = await loadPersistedRenderedVideos();
  assert.equal(restoredAll.length, 2, "Both rendered videos must restore from IndexedDB ArrayBuffer after browser reopen");
  assert.equal(restoredAll[0].id, "job_eqs_2", "Newest video must appear first");
  assert.equal(restoredAll[1].id, "clip_job_rs6_1");

  const latestClip = await getLatestPersistedClipDirectorVideo();
  assert.ok(latestClip, "Latest Clip Director video must restore directly into ClipDirectorView");
  assert.equal(latestClip.clipsRenderedCount, 5);
  assert.equal(latestClip.videoBlob.size, mp4Bytes1.byteLength);
  assert.ok(latestClip.videoUrl.startsWith("blob:"), "Fresh playable blob: URL must be generated on reopen");
  assert.equal(
    revokedUrls.has(latestClip.videoUrl),
    false,
    "Restored blob: URL must remain un-revoked across repeated hydrations",
  );

  // Verify localStorage jobs with stale blob: URLs are re-hydrated cleanly + missing clip jobs appended
  const staleLocalStorageJobs: RenderedVideoJob[] = [
    {
      ...photoJob,
      videoUrl: "blob:https://stale-closed-session/123",
      coverUrl: "blob:https://stale-closed-session/456",
    },
  ];
  const mergedJobs = await mergeJobsWithPersistedVault(staleLocalStorageJobs);
  assert.equal(mergedJobs.length, 2, "mergeJobsWithPersistedVault must include both Photo Studio and Clip Director videos");
  assert.ok(
    mergedJobs[0].videoUrl && mergedJobs[0].videoUrl !== "blob:https://stale-closed-session/123",
    "Stale blob: URL must be replaced by fresh valid IndexedDB blob: URL",
  );
  assert.ok(mergedJobs[1].videoUrl?.startsWith("blob:"), "Clip Director job must also have valid blob: URL");
  console.log("   ✔ Active blob: URLs stay un-revoked & raw ArrayBuffer videos survive browser close/reopen!");

  // 2. Test iOS SFSafariViewController / Mobile Safari / Sandboxed iframe / Desktop safe download engine
  console.log("2. Verifying iOS SFSafariViewController, iframe fallback & Desktop video downloads...");
  assert.equal(
    sanitizeDownloadFilename("IS_AUTO_Audi RS6 Нов внос Варна!.mp4", "mp4"),
    "IS_AUTO_Audi_RS6_Nov_vnos_Varna.mp4",
  );
  assert.equal(
    isIosOrIpadOsDevice({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1",
    }),
    true,
  );
  assert.equal(
    isIosOrIpadOsDevice({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
      maxTouchPoints: 5,
    }),
    true,
    "iPadOS desktop-class UA must be detected as iOS/iPadOS",
  );

  // 2a. iPhone SFSafariViewController with native Web Share API -> opens iOS Save Video / Files sheet synchronously
  let preventedDefault = false;
  let sharedFiles: File[] = [];
  const iosShareRes = await downloadMediaSafely(
    {
      kind: "video",
      jobId: "clip_job_rs6_1",
      fileName: "IS_AUTO_Audi RS6 Нов внос",
      ext: "mp4",
      mimeType: "video/mp4;codecs=avc1.42E01E",
      envOverride: {
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15",
        navigatorObj: {
          canShare: (d) => Boolean(d?.files && d.files.length > 0 && d.files[0].type === "video/mp4"),
          share: async (d) => {
            sharedFiles = (d.files || []) as File[];
          },
        },
      },
    },
    {
      preventDefault: () => {
        preventedDefault = true;
      },
    },
  );
  assert.equal(preventedDefault, true, "Click event must always preventDefault to stop blob: page navigation");
  assert.equal(iosShareRes.ok, true);
  assert.equal(iosShareRes.method, "ios_share_sheet");
  assert.equal(sharedFiles.length, 1);
  assert.equal(sharedFiles[0].name, "IS_AUTO_Audi_RS6_Nov_vnos.mp4");
  assert.equal(sharedFiles[0].type, "video/mp4");
  assert.equal(sharedFiles[0].size, mp4Bytes1.byteLength);

  // 2b. iPhone inside cross-origin iframe / restricted WKWebView where navigator.share throws NotAllowedError
  //     -> must fall back to inline `data:video/mp4;base64,...` completely bypassing WebKitBlobResource!
  let capturedFallbackHref = "";
  let capturedFallbackName = "";
  const iosIframeRes = await downloadMediaSafely({
    kind: "video",
    jobId: "clip_job_rs6_1",
    fileName: "IS_AUTO_Audi RS6",
    ext: "mp4",
    envOverride: {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15",
      navigatorObj: {
        canShare: () => true,
        share: async () => {
          const e = new Error("Permission policy blocked web-share in iframe");
          (e as any).name = "NotAllowedError";
          throw e;
        },
      },
      triggerAnchorDownload: (href, name) => {
        capturedFallbackHref = href;
        capturedFallbackName = name;
      },
    },
  });
  assert.equal(iosIframeRes.ok, true);
  assert.equal(iosIframeRes.method, "ios_data_url");
  assert.ok(
    capturedFallbackHref.startsWith("data:video/mp4;base64,"),
    "iOS fallback must use data: URI so WebKitBlobResource error 1 is impossible even inside WKWebView/iframe",
  );
  assert.equal(capturedFallbackName, "IS_AUTO_Audi_RS6.mp4");

  // 2c. Desktop Chrome / Windows / macOS -> must trigger direct fresh RAM Blob download (not macOS Share popover)
  let desktopHref = "";
  const desktopRes = await downloadMediaSafely({
    kind: "video",
    jobId: "clip_job_rs6_1",
    fileName: "IS_AUTO_Audi RS6",
    ext: "mp4",
    envOverride: {
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/134.0.0.0",
      maxTouchPoints: 0,
      triggerAnchorDownload: (href) => {
        desktopHref = href;
      },
    },
  });
  assert.equal(desktopRes.ok, true);
  assert.equal(desktopRes.method, "fresh_blob_anchor");
  assert.ok(desktopHref.startsWith("blob:"), "Desktop must use fresh RAM blob: URL");
  assert.equal(
    revokedUrls.has(desktopHref),
    false,
    "Fresh download blob: URL must NOT be revoked synchronously before browser Save As prompt completes",
  );
  console.log("   ✔ iOS Share Sheet, iOS WebKitBlobResource-free data: fallback, and Desktop download verified!");

  // 3. Test interrupted render checkpoint & automatic resume lifecycle
  console.log("3. Verifying interrupted mid-render checkpoint & auto-resume safety guard...");
  await savePendingRenderCheckpoint({
    kind: "clip_director",
    checkpointId: "cp_test_1",
    startedAt: Date.now(),
    updatedAt: Date.now(),
    lastPct: 10,
    lastStage: "Стартиране...",
    resumeAttempts: 0,
    selectedCarId: "bazar_1001",
    customTitle: "BMW M5 Competition",
    customPriceEur: 89900,
    colorGrade: DEFAULT_COLOR_GRADE_CONFIG,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    voiceoverText: "Автокъща ИС АУТО Варна представя BMW M5.",
    socialCaption: "🔥 BMW M5 Competition",
    hashtags: ["#isauto", "#bmw"],
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    brandingEnabled: true,
    zoneIndicatorEnabled: true,
    subtitlesEnabled: true,
    outroEnabled: true,
  });

  await updatePendingRenderCheckpointProgress("clip_director", 48, "Рендирам кадър 320/660...");

  // Simulate user closing browser at 48% and reopening
  __resetInMemoryObjectUrlCacheForTests(true);

  const reopen1 = await loadPendingRenderCheckpoint("clip_director", { incrementAttempt: true });
  assert.ok(reopen1, "Interrupted checkpoint must be detected upon browser reopen");
  assert.equal(reopen1.lastPct, 48);
  assert.equal(reopen1.customTitle, "BMW M5 Competition");
  assert.equal(reopen1.resumeAttempts, 1);
  assert.equal(canAutoResumeCheckpoint(reopen1), true, "First reopen must auto-resume automatically");

  const reopen2 = await loadPendingRenderCheckpoint("clip_director", { incrementAttempt: true });
  assert.ok(reopen2);
  assert.equal(reopen2.resumeAttempts, 2);
  assert.equal(canAutoResumeCheckpoint(reopen2), true, "Second reopen must also allow auto-resume");

  const reopen3 = await loadPendingRenderCheckpoint("clip_director", { incrementAttempt: true });
  assert.ok(reopen3);
  assert.equal(reopen3.resumeAttempts, 3);
  assert.equal(
    canAutoResumeCheckpoint(reopen3),
    false,
    "Third consecutive interrupted attempt must switch to manual 1-click resume to prevent crash loops",
  );

  await clearPendingRenderCheckpoint("clip_director");
  __resetInMemoryObjectUrlCacheForTests(true);
  const afterClear = await loadPendingRenderCheckpoint("clip_director", { incrementAttempt: true });
  assert.equal(afterClear, null, "Cleared checkpoint must stay deleted after completion");
  console.log("   ✔ Interrupted render checkpoint saves progress, auto-resumes on reopen, and clears on completion!");

  // 4. Test deletion and MAX_STORED_VIDEOS rolling cap
  console.log("4. Verifying video deletion and rolling storage cap...");
  await deletePersistedRenderedVideo("clip_job_rs6_1");
  __resetInMemoryObjectUrlCacheForTests(true);
  assert.equal(await getPersistedRenderedVideoById("clip_job_rs6_1"), null);

  for (let i = 0; i < MAX_STORED_VIDEOS + 3; i++) {
    const j = makeSampleJob(`job_cap_${i}`, `Car #${i}`, 1_700_100_000_000 + i * 1000);
    await saveRenderedVideoToVault({
      source: "photo_studio",
      job: j,
      videoBlob: new Blob([mp4Bytes1], { type: "video/mp4" }),
    });
  }
  __resetInMemoryObjectUrlCacheForTests(true);
  const capped = await loadPersistedRenderedVideos();
  assert.equal(
    capped.length,
    MAX_STORED_VIDEOS,
    `Vault must cap stored videos at MAX_STORED_VIDEOS (${MAX_STORED_VIDEOS})`,
  );
  assert.equal(capped[0].id, `job_cap_${MAX_STORED_VIDEOS + 2}`, "Newest video must be kept");
  console.log("   ✔ Deletion and rolling storage cap verified!");

  console.log("\n✅ ALL RENDERED VIDEO PERSISTENCE, iOS WEBKIT DOWNLOAD & AUTO-RESUME TESTS PASSED!");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
