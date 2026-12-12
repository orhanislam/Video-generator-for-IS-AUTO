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
                    st.data.set(key, val);
                    queueMicrotask(() => tx.oncomplete?.());
                    return {};
                  },
                  get(key: string) {
                    const getReq: any = { result: st.data.get(String(key)), onsuccess: null };
                    queueMicrotask(() => getReq.onsuccess?.());
                    return getReq;
                  },
                  getAll() {
                    const allReq: any = {
                      result: Array.from(st.data.values()),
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
  console.log("=== Testing IndexedDB Rendered Videos Vault & Browser-Close Auto-Resume ===");
  installMockIndexedDb();
  __resetInMemoryObjectUrlCacheForTests(true);

  // 1. Save a Clip Director video + Photo Studio video, then simulate full browser close & reopen!
  console.log("1. Verifying finished videos survive full browser close & reopen...");
  const mp4Bytes1 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  const coverBytes1 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const clipJob = makeSampleJob("clip_job_rs6_1", "Audi RS6 Avant 4.0 TFSI", 1_700_000_100_000);
  await saveRenderedVideoToVault({
    source: "clip_director",
    job: clipJob,
    videoBlob: new Blob([mp4Bytes1], { type: "video/mp4" }),
    coverBlob: new Blob([coverBytes1], { type: "image/jpeg" }),
    ext: "mp4",
    clipsRenderedCount: 5,
    hadHumanSpeech: true,
    hadCarSound: true,
    hashtags: ["#isauto", "#rs6"],
  });

  const photoJob = makeSampleJob("job_eqs_2", "Mercedes-Benz EQS 580 4MATIC", 1_700_000_200_000);
  await saveRenderedVideoToVault({
    source: "photo_studio",
    job: photoJob,
    videoBlob: new Blob([mp4Bytes1], { type: "video/mp4" }),
    coverBlob: new Blob([coverBytes1], { type: "image/jpeg" }),
    ext: "mp4",
  });

  // Simulate closing the browser: wipe 100% of in-memory Object URL caches & fallback RAM maps
  // (leaving ONLY what was persisted into IndexedDB on disk!)
  __resetInMemoryObjectUrlCacheForTests(true);

  const restoredAll = await loadPersistedRenderedVideos();
  assert.equal(restoredAll.length, 2, "Both rendered videos must restore from IndexedDB after browser reopen");
  assert.equal(restoredAll[0].id, "job_eqs_2", "Newest video must appear first");
  assert.equal(restoredAll[1].id, "clip_job_rs6_1");

  const latestClip = await getLatestPersistedClipDirectorVideo();
  assert.ok(latestClip, "Latest Clip Director video must restore directly into ClipDirectorView");
  assert.equal(latestClip.clipsRenderedCount, 5);
  assert.equal(latestClip.videoBlob.size, mp4Bytes1.byteLength);
  assert.ok(latestClip.videoUrl.startsWith("blob:"), "Fresh playable blob: URL must be generated on reopen");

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
  console.log("   ✔ Finished videos & fresh playable blob: URLs survive browser close/reopen!");

  // 2. Test interrupted render checkpoint & automatic resume lifecycle
  console.log("2. Verifying interrupted mid-render checkpoint & auto-resume safety guard...");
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

  // 3. Test deletion and MAX_STORED_VIDEOS rolling cap
  console.log("3. Verifying video deletion and rolling storage cap...");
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

  console.log("\n✅ ALL RENDERED VIDEO PERSISTENCE & AUTO-RESUME TESTS PASSED!");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
