/**
 * Regression tests for deep codebase bug audit fixes:
 *  1. Zombie re-download block for deleted/cleared 24/7 Cloud & Autopilot videos
 *  2. Transient CDN 404 retry inside cloud vault binary part downloader
 *  3. Expired p256ref queue entry detection (stops infinite 1-minute GitHub Actions loops)
 *  4. Concurrent cloud-renders-vault publish merge (PYMERGE) in `.github/workflows/autopilot.yml`
 *  5. Split-slot text edit preserving `clauseForcedSplits` & pins + dangling conjunction cleanup
 *  6. Resilient renderer guards (photo 404 fallback, gapless shots, workingPhotos, FFmpeg EPIPE,
 *     StudioEditorView stale closure & mobile IDB poll gate, PresenterVideoView timeout, App clip checkpoint clear)
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isCloudVaultJobDismissedLocally,
  markAllCloudVaultJobsDismissedLocally,
  markCloudVaultJobDismissedLocally,
  syncCompletedGitHubCloudRendersToVault,
  trackPendingGitHubCloudJob,
} from "../../client/github-cloud-render-client.js";
import { __resetInMemoryObjectUrlCacheForTests } from "../../client/rendered-videos-store.js";
import { parseTextdbQueueJsonForEncryptedEnvelopes } from "../../../scripts/run-cloud-render-job.js";
import {
  buildPreviewPhotoSyncPlan,
  removeClauseFromSegment,
  splitClauseInSegment,
  updateClauseTextInSegment,
} from "../../shared/script-sync.js";
import type { ClassifiedPhoto, ScriptSegment, StudioSettings } from "../../shared/types.js";

function installMockLocalStorage() {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  };
  return store;
}

function makeDummySettings(): StudioSettings {
  return {
    dealerUrl: "https://isautovarna.mobile.bg",
    mobileBgProxyUrl: "",
    maxScanCars: 50,
    strictOutdoorOnly: true,
    ttsEngine: "gemini_studio",
    googleCloudTtsApiKey: "",
    googleCloudVoiceName: "bg-BG-Standard-A",
    geminiApiKey: "",
    geminiVoiceName: "Charon",
    geminiTextModel: "auto_pro",
    elevenLabsApiKey: "",
    elevenLabsVoiceId: "pNInz6obpgDQGcFmaJgB",
    defaultAspectRatio: "9:16",
    defaultFramingMode: "cinema_stage",
    defaultRenderFps: 60,
    preferCloudRender24x7: true,
    githubCloudRenderRepo: "orhanislam/Video-generator-for-IS-AUTO",
    branding: {
      dealerTitle: "IS AUTO",
      dealerSubtitle: "Варна",
      cityAndAddress: "гр. Варна",
      phone: "0888 000 000",
      showPriceBadge: true,
      showSpecsBar: true,
      showLeasingBar: true,
      showZoneIndicator: true,
      showSubtitles: true,
      accentColor: "#e11d48",
      halalSfxEnabled: true,
      halalAmbienceMode: "auto",
      halalAmbienceLevel: "subtle",
    },
  };
}

async function testZombieRedownloadBlockedAndCdn404Retry() {
  installMockLocalStorage();
  __resetInMemoryObjectUrlCacheForTests(true);

  const now = Date.now();
  const jobDeletedId = `job_gh_deleted_${now}`;
  const jobFreshId = `job_gh_fresh_${now + 5000}`;

  // Mark jobDeletedId deleted locally -> must be skipped by syncCompletedGitHubCloudRendersToVault!
  markCloudVaultJobDismissedLocally(jobDeletedId);
  assert.equal(isCloudVaultJobDismissedLocally(jobDeletedId, now), true);

  let videoFetchAttempts = 0;
  const origFetch = globalThis.fetch;
  try {
    (globalThis as any).fetch = async (urlInput: any) => {
      const url = String(urlInput);
      if (url.includes("/index.json")) {
        return new Response(
          JSON.stringify({
            updatedAt: now + 6000,
            jobs: [
              {
                jobId: jobDeletedId,
                carId: "car_old",
                carTitle: "Deleted Car",
                carPriceText: "20 000 €",
                durationSec: 12,
                fps: 60,
                createdAt: now - 10_000,
                completedAt: now,
                videoPartPaths: [`jobs/${jobDeletedId}/video.mp4`],
                caption: "Deleted",
                ttsEngineUsed: "Charon",
              },
              {
                jobId: jobFreshId,
                carId: "car_fresh",
                carTitle: "Fresh Car",
                carPriceText: "35 000 €",
                durationSec: 15,
                fps: 60,
                createdAt: now + 1000,
                completedAt: now + 5000,
                videoPartPaths: [`jobs/${jobFreshId}/video.mp4`],
                caption: "Fresh",
                ttsEngineUsed: "Charon",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes(`jobs/${jobDeletedId}/`)) {
        throw new Error("Should NEVER re-download locally deleted cloud job!");
      }
      if (url.includes(`jobs/${jobFreshId}/job.json`)) {
        return new Response("Not Found", { status: 404 });
      }
      if (url.includes(`jobs/${jobFreshId}/video.mp4`)) {
        videoFetchAttempts++;
        // Simulate Fastly raw.githubusercontent.com CDN 404 lag on attempt #1, then 200 on attempt #2!
        if (videoFetchAttempts === 1) {
          return new Response("Not Found", { status: 404 });
        }
        return new Response(new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]), {
          status: 200,
          headers: { "Content-Type": "video/mp4" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    const synced = await syncCompletedGitHubCloudRendersToVault(makeDummySettings());
    assert.equal(synced.length, 1, "Only the non-deleted fresh cloud video should sync");
    assert.equal(synced[0].id, jobFreshId);
    assert.equal(
      videoFetchAttempts,
      2,
      "downloadVaultBinaryPartsAsBlob must retry transient HTTP 404 and succeed on attempt 2",
    );

    // Test "Clear All Downloads" blocks older vault items but still allows brand-new renders completed later
    markAllCloudVaultJobsDismissedLocally([jobFreshId]);
    assert.equal(isCloudVaultJobDismissedLocally("any_old_autopilot_job", now - 60_000), true);
    assert.equal(
      isCloudVaultJobDismissedLocally("brand_new_future_job", Date.now() + 60_000),
      false,
    );

    // Explicitly re-tracking a job as pending overrides dismissal
    trackPendingGitHubCloudJob({
      jobId: jobDeletedId,
      repo: "orhanislam/Video-generator-for-IS-AUTO",
      kind: "photo_studio",
      title: "Explicit Retry",
      createdAt: Date.now(),
    });
  } finally {
    globalThis.fetch = origFetch;
  }

  console.log("  ✅ 1. Zombie re-download block & CDN 404 retry passed");
}

async function testExpiredP256RefDetection() {
  const expiredIds: string[] = [];
  const rawQueue = JSON.stringify({
    v: 1,
    updatedAt: Date.now(),
    items: [
      {
        k: "p256ref",
        id: "job_gh_expired_404",
        u: "https://tmpfiles.org/12345/dead.bin",
        ts: Date.now() - 10 * 60 * 1000,
      },
      {
        k: "p256ref",
        id: "job_gh_too_old_5h",
        u: "https://tmpfiles.org/67890/old.bin",
        ts: Date.now() - 5 * 3600 * 1000,
      },
      {
        k: "p256ref",
        id: "job_gh_transient_timeout",
        u: "https://tmpfiles.org/11111/flaky.bin",
        ts: Date.now() - 5 * 60 * 1000,
      },
    ],
  });

  const pending = await parseTextdbQueueJsonForEncryptedEnvelopes({
    rawText: rawQueue,
    processedIds: new Set<string>(),
    onExpiredRefId: (id) => expiredIds.push(id),
    fetchRefText: async (url) => {
      if (url.includes("dead.bin")) throw new Error("tmpfiles.org page HTTP 404");
      if (url.includes("old.bin")) throw new Error("fetch timeout");
      throw new Error("network ECONNRESET");
    },
  });

  assert.equal(pending.length, 0);
  assert.ok(expiredIds.includes("job_gh_expired_404"), "HTTP 404 p256ref must be marked expired");
  assert.ok(expiredIds.includes("job_gh_too_old_5h"), ">3.5h old failing p256ref must be marked expired");
  assert.ok(
    !expiredIds.includes("job_gh_transient_timeout"),
    "Fresh transient network error must NOT be prematurely discarded",
  );
  console.log("  ✅ 2. Expired p256ref detection passed");
}

function testAutopilotWorkflowPymerge() {
  const wfPath = path.resolve(process.cwd(), ".github/workflows/autopilot.yml");
  const wfText = fs.readFileSync(wfPath, "utf-8");
  assert.ok(wfText.includes("PYMERGE"), "autopilot.yml must contain PYMERGE vault merge block");

  // Extract the bash run block of the Publish step containing PYMERGE and validate with bash -n AND run PYMERGE live
  const match = wfText.match(
    /- name: Publish rendered[\s\S]*?run: \|\n([\s\S]*?)\n\s+- name: Upload rendered/,
  );
  assert.ok(match?.[1], "Could not extract autopilot publish shell step");
  const dedentedBash = match[1]
    .split("\n")
    .map((line) => (line.startsWith("          ") ? line.slice(10) : line))
    .join("\n");

  execFileSync("bash", ["-n"], { input: dedentedBash, stdio: ["pipe", "pipe", "pipe"] });

  const pyMatch = dedentedBash.match(/<< 'PYMERGE'\n([\s\S]*?)\nPYMERGE/);
  assert.ok(pyMatch?.[1], "Could not extract PYMERGE python body from autopilot.yml");

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "isauto_autopilot_merge_"));
  try {
    const liveDir = path.join(tmpRoot, "live");
    const localDir = path.join(tmpRoot, "local");
    fs.mkdirSync(path.join(liveDir, "jobs"), { recursive: true });
    fs.mkdirSync(path.join(localDir, "jobs"), { recursive: true });

    fs.writeFileSync(
      path.join(liveDir, "index.json"),
      JSON.stringify({
        updatedAt: 2000,
        jobs: [{ jobId: "job_gh_user_photo_1", completedAt: 2000 }],
      }),
    );
    fs.writeFileSync(
      path.join(liveDir, "processed-queue.json"),
      JSON.stringify({ updatedAt: 2000, processedJobIds: ["job_gh_user_photo_1"] }),
    );
    fs.writeFileSync(
      path.join(localDir, "index.json"),
      JSON.stringify({
        updatedAt: 3000,
        jobs: [{ jobId: "autopilot_car_1", completedAt: 3000 }],
      }),
    );
    fs.writeFileSync(
      path.join(localDir, "processed-queue.json"),
      JSON.stringify({ updatedAt: 3000, processedJobIds: ["autopilot_car_1"] }),
    );

    execFileSync("python3", ["-c", pyMatch[1]], {
      env: { ...process.env, LIVE_DIR: liveDir, LOCAL_DIR: localDir },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const mergedIndex = JSON.parse(fs.readFileSync(path.join(localDir, "index.json"), "utf-8"));
    const mergedPq = JSON.parse(
      fs.readFileSync(path.join(localDir, "processed-queue.json"), "utf-8"),
    );
    assert.deepEqual(
      mergedIndex.jobs.map((j: any) => j.jobId),
      ["autopilot_car_1", "job_gh_user_photo_1"],
      "Both concurrently published autopilot and user cloud jobs must survive merge",
    );
    assert.ok(mergedPq.processedJobIds.includes("job_gh_user_photo_1"));
    assert.ok(mergedPq.processedJobIds.includes("autopilot_car_1"));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  console.log("  ✅ 3. autopilot.yml PYMERGE syntax & concurrent merge passed");
}

function testSplitTextEditPreservesSplitAndDanglingConjunctionCleanup() {
  const photos: ClassifiedPhoto[] = [
    {
      id: "p_front",
      index: 0,
      url: "https://example.com/1.jpg",
      zone: "exterior",
      zoneConfidence: 0.99,
      zoneReason: "front",
      environment: "outdoor_daylight",
      outdoorScore: 0.95,
      environmentReason: "outdoor",
      shotTag: "ext_front_34",
      visionVerified: true,
    },
    {
      id: "p_headlight",
      index: 1,
      url: "https://example.com/2.jpg",
      zone: "exterior",
      zoneConfidence: 0.99,
      zoneReason: "headlight",
      environment: "outdoor_daylight",
      outdoorScore: 0.95,
      environmentReason: "outdoor",
      shotTag: "ext_headlight",
      visionVerified: true,
    },
    {
      id: "p_wheel",
      index: 2,
      url: "https://example.com/3.jpg",
      zone: "exterior",
      zoneConfidence: 0.99,
      zoneReason: "wheel",
      environment: "outdoor_daylight",
      outdoorScore: 0.95,
      environmentReason: "outdoor",
      shotTag: "ext_wheel",
      visionVerified: true,
    },
  ];

  let seg: ScriptSegment = {
    id: "seg_1",
    order: 0,
    label: "Екстериор",
    zone: "exterior",
    text: "Уникален премиум автомобил в перфектно състояние.",
    assignedPhotoIds: ["p_front", "p_headlight", "p_wheel"],
  };

  // Step 1: Preview -> 1 slot, then manually split into 2 slots
  const beforeSplit = buildPreviewPhotoSyncPlan({ photos }, [seg]);
  assert.equal(beforeSplit.length, 1);
  seg = splitClauseInSegment(seg, beforeSplit[0].clausePinKey || "", beforeSplit[0].wordCount || 6);

  const afterSplit = buildPreviewPhotoSyncPlan({ photos }, [seg]);
  assert.equal(afterSplit.length, 2, "Manual split should produce 2 slots");
  const parentKey = afterSplit[0].forcedSplitParentKey;
  assert.ok(parentKey, "Split slots must carry forcedSplitParentKey");

  // Pin distinct photos to both split halves
  seg = {
    ...seg,
    clausePhotoOverrides: {
      [afterSplit[0].clausePinKey!]: "p_headlight",
      [afterSplit[1].clausePinKey!]: "p_wheel",
    },
  };

  // Step 2: Edit text of the FIRST split half (even changing word count!)
  seg = updateClauseTextInSegment(
    seg,
    afterSplit[0].spokenClause,
    "Спортна визия с матрични фарове",
    false,
    parentKey,
  );

  const afterEdit = buildPreviewPhotoSyncPlan({ photos }, [seg]);
  assert.equal(
    afterEdit.length,
    2,
    "Editing text on a manually split slot must preserve the 2-slot split instead of collapsing!",
  );
  assert.equal(afterEdit[0].photoId, "p_headlight", "First half pin must survive text edit");
  assert.equal(afterEdit[1].photoId, "p_wheel", "Second half pin must survive text edit");

  // Step 3: Dangling conjunction cleanup when deleting second clause of "X и Y."
  const conjSeg: ScriptSegment = {
    id: "seg_2",
    order: 1,
    label: "Детайли",
    zone: "exterior",
    text: "21-цолови джанти и керамични спирачки.",
    assignedPhotoIds: ["p_wheel"],
  };
  const cleaned = removeClauseFromSegment(conjSeg, "керамични спирачки.");
  assert.equal(
    cleaned.text,
    "21-цолови джанти.",
    "Deleting second half of 'X и Y.' must strip dangling trailing 'и'",
  );

  console.log("  ✅ 4. Split-slot text edit & dangling conjunction cleanup passed");
}

function testRendererAndUiHardeningInvariants() {
  const serverRenderer = fs.readFileSync(
    path.resolve(process.cwd(), "src/server/video-renderer.ts"),
    "utf-8",
  );
  assert.ok(
    serverRenderer.includes("preparePhotoSafe") && serverRenderer.includes("resolveFallbackSlide"),
    "server video-renderer must catch broken photo URLs with fallback",
  );
  assert.ok(
    serverRenderer.includes("photos: workingPhotos"),
    "server video-renderer must pass Vision-verified workingPhotos to Halal audio mixer",
  );
  assert.ok(
    serverRenderer.includes('ff.stdin.on("error"'),
    "server video-renderer must handle ff.stdin EPIPE errors safely",
  );

  const browserRenderer = fs.readFileSync(
    path.resolve(process.cwd(), "src/client/browser-video-renderer.ts"),
    "utf-8",
  );
  assert.ok(
    browserRenderer.includes("pickLoadedFallbackSlide"),
    "browser video-renderer must fall back to loaded slides without black-frame gaps",
  );
  assert.ok(
    browserRenderer.includes("photos: workingPhotos"),
    "browser video-renderer must pass Vision-verified workingPhotos to Halal audio mixer",
  );

  const studioEditor = fs.readFileSync(
    path.resolve(process.cwd(), "src/client/components/StudioEditorView.tsx"),
    "utf-8",
  );
  assert.ok(
    studioEditor.includes("if (!detachedInThisRun)"),
    "StudioEditorView catch block must check non-stale detachedInThisRun instead of React state",
  );
  assert.ok(
    studioEditor.includes('studioApi.getRuntimeMode() === "node_server"'),
    "StudioEditorView must gate 1.4s getJobs polling to node_server mode",
  );

  const presenterView = fs.readFileSync(
    path.resolve(process.cwd(), "src/client/components/PresenterVideoView.tsx"),
    "utf-8",
  );
  assert.ok(
    presenterView.includes('err?.message === "CLOUD_RENDER_POLL_TIMEOUT"'),
    "PresenterVideoView must handle CLOUD_RENDER_POLL_TIMEOUT gracefully",
  );

  const appTsx = fs.readFileSync(path.resolve(process.cwd(), "src/client/App.tsx"), "utf-8");
  assert.ok(
    appTsx.includes('loadPendingRenderCheckpoint("clip_director")') &&
      appTsx.includes('clearPendingRenderCheckpoint("clip_director")'),
    "App.tsx runVaultSync must clear synced clip_director cloud checkpoints",
  );

  const vaultStore = fs.readFileSync(
    path.resolve(process.cwd(), "src/client/rendered-videos-store.ts"),
    "utf-8",
  );
  assert.ok(
    vaultStore.includes("r?.videoByteLength === \"number\" && r.videoByteLength > 0"),
    "rendered-videos-store must retain RAM-trimmed mobile disk records (>2 videos)",
  );

  console.log("  ✅ 5. Renderer & UI hardening invariants passed");
}

async function runAll() {
  console.log("🔍 Running Deep Codebase Bug Audit Regression Tests...");
  await testZombieRedownloadBlockedAndCdn404Retry();
  await testExpiredP256RefDetection();
  testAutopilotWorkflowPymerge();
  testSplitTextEditPreservesSplitAndDanglingConjunctionCleanup();
  testRendererAndUiHardeningInvariants();
  console.log("🎉 All codebase audit regression tests PASSED!");
}

runAll().catch((err) => {
  console.error("❌ Codebase audit regression test failed:", err);
  process.exit(1);
});
