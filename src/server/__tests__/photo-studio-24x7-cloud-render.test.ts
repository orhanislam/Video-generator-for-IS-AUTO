import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseTextdbQueueJsonForEncryptedEnvelopes } from "../../../scripts/run-cloud-render-job";
import {
  compactCarSnapshotForCloudEnvelope,
  dispatchDetachedGitHubCloudPhotoJob,
  readPendingGitHubCloudJobs,
  submitDetachedGitHubCloudPhotoRender,
  syncCompletedGitHubCloudRendersToVault,
  untrackPendingGitHubCloudJob,
  type CloudVaultJobRecord,
  type GitHubCloudJobEnvelope,
} from "../../client/github-cloud-render-client";
import {
  decryptEnvelopeFromCloudQueue,
  encryptEnvelopeForCloudQueue,
} from "../../shared/cloud-queue-crypto";
import {
  buildClauseSyncedShotTimeline,
  buildEstimatedTimelineWordTimings,
  normalizeClausePinKey,
} from "../../shared/script-sync";
import type { ClientCarListing } from "../../client/api";
import type { RenderRequest, ScriptSegment, StudioSettings } from "../../shared/types";

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
  return store;
}

function makeTestCar(): ClientCarListing {
  return {
    id: "bazar_24x7_test_1",
    externalId: "24x7_test_1",
    source: "bazar_bg_mirror",
    sourceUrl: "https://bazar.bg/obiava-24x7-test-1",
    title: "BMW M4 Competition xDrive / Керамика / HUD / 360°",
    priceText: "79 900 €",
    priceEur: 79900,
    specs: {
      make: "BMW",
      model: "M4 Competition",
      year: 2022,
      fuel: "Бензин",
      powerHp: 510,
      displacementCc: 2993,
      transmission: "Автоматична",
      bodyType: "Купе",
      mileageKm: 34000,
      color: "Зелен",
      euroStandard: "Евро 6",
      city: "Варна",
    },
    extras: ["Керамични спирачки", "Head-Up дисплей", "360° камери"],
    exteriorExtras: ["Керамични спирачки", "20-цолови джанти"],
    interiorExtras: ["Head-Up дисплей", "360° камери"],
    description: "BMW M4 Competition xDrive",
    dealerName: "IS AUTO Варна",
    dealerCity: "Варна",
    dealerAddress: "Варна, Бизнес парк сграда Б6",
    dealerPhone: "0899 266 666",
    photos: [
      {
        id: "p_front",
        url: "https://example.com/front.jpg",
        localPreviewUrl: "data:image/jpeg;base64," + "A".repeat(12_000),
        index: 0,
        zone: "exterior",
        zoneConfidence: 0.99,
        zoneReason: "verbose",
        shotTag: "ext_front_34",
        exactBadgeBg: "ЕКСТЕРИОР • Преден 3/4 изглед",
        visualDescriptionBg: "Външен преден три-четвърти изглед на BMW M4",
        secondaryShotTags: ["ext_grille", "ext_headlight"],
        visibleFeaturesBg: ["лазерни фарове", "черна решетка"],
        visionVerified: true,
        environment: "outdoor_daylight",
        outdoorScore: 0.95,
        environmentReason: "outdoor",
      },
      {
        id: "p_brakes",
        url: "https://example.com/brakes.jpg",
        index: 1,
        zone: "exterior",
        zoneConfidence: 0.99,
        zoneReason: "verbose",
        shotTag: "ext_brakes",
        exactBadgeBg: "ЕКСТЕРИОР • Керамични спирачки",
        visualDescriptionBg: "Близък план на златни карбон-керамични спирачки",
        secondaryShotTags: ["ext_wheel"],
        visibleFeaturesBg: ["керамични спирачки", "20-цолови джанти"],
        visionVerified: true,
        environment: "outdoor_daylight",
        outdoorScore: 0.95,
        environmentReason: "outdoor",
      },
      {
        id: "p_hud",
        url: "https://example.com/hud.jpg",
        index: 2,
        zone: "interior",
        zoneConfidence: 0.99,
        zoneReason: "verbose",
        shotTag: "int_hud",
        exactBadgeBg: "ИНТЕРИОР • Head-Up дисплей",
        visualDescriptionBg: "Прожекция Head-Up дисплей на предното стъкло",
        visionVerified: true,
        environment: "outdoor_daylight",
        outdoorScore: 0.95,
        environmentReason: "outdoor",
      },
    ],
    isOutdoorDaylight: true,
    outdoorConfidence: 0.95,
    outdoorSummary: "Outdoor",
    carSignature: "sig_bmw_m4_24x7",
    scannedAt: Date.now(),
  };
}

function makeTestSettings(): StudioSettings {
  return {
    dealerUrl: "https://isautovarna.mobile.bg",
    mobileBgProxyUrl: "",
    maxScanCars: 18,
    strictOutdoorOnly: true,
    ttsEngine: "gemini_studio",
    googleCloudTtsApiKey: "",
    googleCloudVoiceName: "bg-BG-Standard-A",
    geminiApiKey: "",
    geminiVoiceName: "Charon",
    geminiTextModel: "auto_pro",
    elevenLabsApiKey: "",
    elevenLabsVoiceId: "pNInz6obpgDQGcFmaJgB",
    githubCloudRenderToken: "", // Zero-token mode!
    githubCloudRenderRepo: "orhanislam/Video-generator-for-IS-AUTO",
    preferCloudRender24x7: true,
    defaultRenderFps: 60,
    defaultAspectRatio: "9:16",
    defaultFramingMode: "cinema_stage",
    branding: {
      dealerTitle: "IS AUTO ВАРНА",
      dealerSubtitle: "ВНОС • ПРОДАЖБА",
      cityAndAddress: "Варна, Бизнес парк сграда Б6",
      phone: "0899 266 666",
      showPriceBadge: true,
      showSpecsBar: true,
      showLeasingBar: true,
      showZoneIndicator: true,
      showSubtitles: true,
      accentColor: "#e62e3d",
      halalSfxEnabled: true,
      halalSfxLevel: "subtle",
      halalAmbienceMode: "outdoor_breeze",
      halalAmbienceLevel: "subtle",
    },
  };
}

async function runTests() {
  console.log("Running 24/7 Photo Studio Cloud Render End-to-End Tests...");
  installMemoryLocalStorage();
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const car = makeTestCar();
  const settings = makeTestSettings();

  const segText = "Отвън впечатлява с керамични спирачки и динамична предница.";
  const seg: ScriptSegment = {
    id: "seg_ext_1",
    order: 0,
    label: "Екстериор",
    zone: "exterior",
    text: segText,
    assignedPhotoIds: ["p_brakes", "p_front"],
    clausePhotoOverrides: {
      [normalizeClausePinKey("Отвън впечатлява с керамични спирачки")]: "p_hud",
    },
    clauseEndShiftSec: {
      [normalizeClausePinKey("Отвън впечатлява с керамични спирачки")]: 0.35,
    },
    clauseBadgeOverrides: {
      [normalizeClausePinKey("Отвън впечатлява с керамични спирачки")]: "M Carbon Ceramic",
    },
  };
  const renderReq: RenderRequest = {
    carId: car.id,
    segments: [seg],
    aspectRatio: "9:16",
    framingMode: "cinema_stage",
    targetFps: 60,
    renderLocation: "cloud_24_7",
    ttsEngine: "gemini_studio",
    voiceName: "Charon",
    branding: settings.branding,
  };

  // ── 1. Verify compactCarSnapshotForCloudEnvelope preserves ALL rich detail tags & strips base64 ─
  const compacted = compactCarSnapshotForCloudEnvelope(car);
  assert.equal((compacted.photos[0] as any).localPreviewUrl, undefined);
  assert.equal(compacted.photos[0].visualDescriptionBg, car.photos[0].visualDescriptionBg);
  assert.deepEqual(compacted.photos[0].secondaryShotTags, ["ext_grille", "ext_headlight"]);
  assert.deepEqual(compacted.photos[0].visibleFeaturesBg, ["лазерни фарове", "черна решетка"]);
  assert.equal(compacted.photos[0].visionVerified, true);
  console.log("  ✓ 1. Cloud envelope preserves rich Gemini detail tags while stripping base64 bloat");

  // ── 2. Full E2EE round-trip: Browser -> textdb.dev (p256ref) -> Worker decrypt -> Timeline parity ─
  const kp = await globalThis.crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const pubB64 = Buffer.from(
    await globalThis.crypto.subtle.exportKey("raw", kp.publicKey),
  ).toString("base64");
  const privJwk = JSON.stringify(await globalThis.crypto.subtle.exportKey("jwk", kp.privateKey));

  const mockEnvelope: GitHubCloudJobEnvelope = {
    version: 1,
    jobId: "job_gh_bazar_24x7_test_1_9999",
    kind: "photo_studio",
    createdAt: Date.now(),
    targetFps: 60,
    photoStudioPayload: {
      carSnapshot: compacted,
      renderRequest: renderReq,
    },
  };
  const encMsg = await encryptEnvelopeForCloudQueue(mockEnvelope, pubB64);
  const refUrl = "https://tmpfiles.org/dl/123456/p000.bin";
  const textdbPayload = JSON.stringify({
    v: 1,
    updatedAt: Date.now(),
    items: [{ k: "p256ref", id: encMsg.id, u: refUrl, ts: Date.now() }],
  });

  const parsedPending = await parseTextdbQueueJsonForEncryptedEnvelopes({
    rawText: textdbPayload,
    processedIds: new Set<string>(),
    fetchRefText: async (u) => (u === refUrl ? JSON.stringify(encMsg) : null),
  });
  assert.equal(parsedPending.length, 1);
  const decrypted = await decryptEnvelopeFromCloudQueue<GitHubCloudJobEnvelope>(
    parsedPending[0],
    privJwk,
  );
  assert.equal(decrypted.kind, "photo_studio");
  assert.equal(decrypted.targetFps, 60);
  const cloudSeg = decrypted.photoStudioPayload!.renderRequest.segments[0];
  assert.deepEqual(cloudSeg.clausePhotoOverrides, seg.clausePhotoOverrides);
  assert.deepEqual(cloudSeg.clauseEndShiftSec, seg.clauseEndShiftSec);
  assert.deepEqual(cloudSeg.clauseBadgeOverrides, seg.clauseBadgeOverrides);

  // Verify the server-side timeline engine honors the decrypted overrides 1:1
  const timedCloudSeg: ScriptSegment = { ...cloudSeg, startSec: 0, endSec: 5.0, durationSec: 5.0 };
  const cloudWords = buildEstimatedTimelineWordTimings([timedCloudSeg]);
  const cloudSlots = buildClauseSyncedShotTimeline(
    decrypted.photoStudioPayload!.carSnapshot,
    [timedCloudSeg],
    cloudWords,
  );
  assert.ok(cloudSlots.length >= 2);
  assert.equal(cloudSlots[0].photoId, "p_hud", "Pinned photo override must survive 24/7 cloud decrypt");
  assert.equal(cloudSlots[0].customBadgeBg, "M Carbon Ceramic", "Custom HUD badge must survive 24/7 cloud decrypt");
  assert.ok(
    typeof cloudSlots[0].endShiftSec === "number" && cloudSlots[0].endShiftSec > 0,
    "Cut boundary shift must survive 24/7 cloud decrypt",
  );
  console.log("  ✓ 2. Full E2EE p256ref round-trip preserves 100% of timeline pins, cut shifts & custom HUD badges");

  // ── 3. Immediate dispatch on button press + Close Safari + Reopen Auto-Download Simulation ─
  const origFetch = globalThis.fetch;
  let postedTextdbBody = "";
  let uploadedTmpfilesBody = "";
  let dispatchedJobId = "";
  let vaultPublished = false;
  const fakeMp4Bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);

  try {
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(typeof input === "string" ? input : input?.url || "");
      const method = String(init?.method || "GET").toUpperCase();

      if (url.includes("tmpfiles.org/api/v1/upload") && method === "POST") {
        uploadedTmpfilesBody = "uploaded_encrypted_blob";
        return new Response(
          JSON.stringify({ status: "success", data: { url: "https://tmpfiles.org/12345/p000.bin" } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("textdb.dev/api/data/") && method === "GET") {
        return new Response(postedTextdbBody || JSON.stringify({ v: 1, items: [] }), { status: 200 });
      }
      if (url.includes("textdb.dev/api/data/") && method === "POST") {
        postedTextdbBody = String(init?.body || "");
        return new Response("OK", { status: 200 });
      }
      if (url.includes("ntfy.sh/")) {
        return new Response("", { status: 200 });
      }
      if (url.includes("/cloud-renders-vault/index.json")) {
        if (!vaultPublished) return new Response("Not Found", { status: 404 });
        return new Response(
          JSON.stringify({
            updatedAt: Date.now(),
            jobs: [
              {
                jobId: dispatchedJobId,
                carId: car.id,
                carTitle: car.title,
                carPriceText: car.priceText,
                durationSec: 42.5,
                fps: 60,
                createdAt: Date.now() - 180_000,
                completedAt: Date.now(),
                videoPartPaths: [`jobs/${dispatchedJobId}/video.mp4`],
                caption: "BMW M4",
                ttsEngineUsed: "Google AI Studio TTS (Charon)",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes(`/cloud-renders-vault/jobs/${dispatchedJobId}/job.json`)) {
        if (!vaultPublished) return new Response("Not Found", { status: 404 });
        const rec: CloudVaultJobRecord = {
          job: {
            id: dispatchedJobId,
            carId: car.id,
            carTitle: car.title,
            carPriceText: car.priceText,
            carSignature: car.carSignature,
            sourceUrl: car.sourceUrl,
            aspectRatio: "9:16",
            framingMode: "cinema_stage",
            fps: 60,
            ttsEngineUsed: "Google AI Studio TTS (Charon)",
            status: "completed",
            progress: 100,
            stageMessage: "Готово!",
            segments: [seg],
            wordTimings: [],
            durationSec: 42.5,
            videoMimeType: "video/mp4",
            caption: "BMW M4",
            createdAt: Date.now() - 180_000,
            completedAt: Date.now(),
            isAutopilot: false,
            cloudProvider: "github_actions",
          },
          videoPartPaths: [`jobs/${dispatchedJobId}/video.mp4`],
          publishedAt: Date.now(),
        };
        return new Response(JSON.stringify(rec), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes(`/cloud-renders-vault/jobs/${dispatchedJobId}/video.mp4`)) {
        return new Response(fakeMp4Bytes, { status: 200, headers: { "Content-Type": "video/mp4" } });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    // 3a. Simulate user pressing Render and closing Safari IMMEDIATELY after seeing 20% ("В ОБЛАКА Е!")
    const abortOnClose = new AbortController();
    const progressLog: Array<{ pct: number; stage: string }> = [];
    let detachedCallbackFired = false;

    await assert.rejects(
      () =>
        submitDetachedGitHubCloudPhotoRender({
          car,
          req: renderReq,
          settings,
          abortSignal: abortOnClose.signal,
          onCloudJobDetached: (cid) => {
            dispatchedJobId = cid;
            detachedCallbackFired = true;
          },
          onProgress: (pct, stage) => {
            progressLog.push({ pct, stage });
            if (pct >= 20) {
              // Simulate user closing Safari / locking iPhone right at 20%!
              abortOnClose.abort();
            }
          },
        }),
      /RENDER_ABORTED/,
    );

    assert.equal(detachedCallbackFired, true, "onCloudJobDetached must fire immediately after upload");
    assert.ok(dispatchedJobId.startsWith("job_gh_"), `Expected job_gh_* id, got ${dispatchedJobId}`);
    assert.ok(uploadedTmpfilesBody.length > 0, "Oversized encrypted photo envelope must upload via tmpfiles p256ref");
    assert.ok(postedTextdbBody.includes(dispatchedJobId), "24/7 textdb queue must contain dispatched jobId");
    assert.ok(
      progressLog.some((p) => p.pct === 20 && p.stage.includes("В ОБЛАКА Е")),
      "UI must confirm 'В ОБЛАКА Е' at 20% so user knows it's safe to close Safari",
    );
    assert.ok(
      readPendingGitHubCloudJobs().some((j) => j.jobId === dispatchedJobId),
      "Job must remain tracked in localStorage after user closes Safari!",
    );

    // 3b. Simulate 24/7 GitHub Actions server finishing while iPhone was locked/off!
    vaultPublished = true;

    // User reopens Safari -> App.tsx runs syncCompletedGitHubCloudRendersToVault
    const syncedJobs = await syncCompletedGitHubCloudRendersToVault(settings);
    assert.equal(syncedJobs.length, 1, "Reopening Safari must auto-download finished 24/7 cloud MP4");
    assert.equal(syncedJobs[0].id, dispatchedJobId);
    assert.equal(syncedJobs[0].status, "completed");
    assert.equal(syncedJobs[0].cloudProvider, "github_actions");
    assert.equal(
      readPendingGitHubCloudJobs().some((j) => j.jobId === dispatchedJobId),
      false,
      "Completed job must be untracked after vault sync",
    );

    // Also verify dispatchDetachedGitHubCloudPhotoJob standalone
    const direct = await dispatchDetachedGitHubCloudPhotoJob({ car, req: renderReq, settings });
    assert.ok(direct.jobId.startsWith("job_gh_"));
    untrackPendingGitHubCloudJob(direct.jobId);
  } finally {
    globalThis.fetch = origFetch;
  }
  console.log("  ✓ 3. Immediate 24/7 cloud dispatch -> Safari close at 20% -> Reopen auto-download verified!");

  // ── 4. Static Architecture Audits (prevent regression back to pagehide-only dispatch!) ───
  const serverlessSrc = fs.readFileSync(
    path.join(repoRoot, "src/client/serverless-engine.ts"),
    "utf8",
  );
  const tier2CloudIdx = serverlessSrc.indexOf("IMMEDIATE Detached 24/7 GitHub Actions Cloud Render");
  const tier3LocalIdx = serverlessSrc.indexOf("Instant On-Device 60 FPS WebCodecs Engine");
  assert.ok(
    tier2CloudIdx > 0 && tier3LocalIdx > 0 && tier2CloudIdx < tier3LocalIdx,
    "serverless-engine.ts MUST run immediate detached 24/7 Cloud dispatch BEFORE local WebCodecs in cloud_24_7 mode",
  );

  const appSrc = fs.readFileSync(path.join(repoRoot, "src/client/App.tsx"), "utf8");
  assert.ok(
    appSrc.includes("checkpointAgeMs <= 12 * 60 * 1000"),
    "App.tsx must keep active 24/7 cloud jobs alive for full 12-minute window (not abandon after 3 minutes)",
  );

  const studioSrc = fs.readFileSync(
    path.join(repoRoot, "src/client/components/StudioEditorView.tsx"),
    "utf8",
  );
  assert.ok(
    studioSrc.includes('renderLocation === "cloud_24_7"') &&
      studioSrc.includes("cloudDetachedSafely") &&
      studioSrc.includes("В 24/7 ОБЛАКА Е"),
    "StudioEditorView.tsx must expose 24/7 Cloud mode toggle & safe-to-close confirmation",
  );

  const wfSrc = fs.readFileSync(
    path.join(repoRoot, ".github/workflows/cloud-render-24-7.yml"),
    "utf8",
  );
  assert.ok(
    wfSrc.includes("PYMERGE") && wfSrc.includes("processed-queue.json"),
    "cloud-render-24-7.yml must safely merge index.json & processed-queue.json across concurrent cloud renders",
  );

  const ttsSrc = fs.readFileSync(path.join(repoRoot, "src/server/tts-engine.ts"), "utf8");
  assert.ok(
    ttsSrc.includes('effectiveEngine = cleanGeminiKey ? "gemini_studio" : "google_free"'),
    "tts-engine.ts must fall back to server GEMINI_API_KEY (Charon) when ElevenLabs/Google Cloud key is absent in 24/7 cloud",
  );
  console.log("  ✓ 4. All 24/7 architecture guards (immediate dispatch, 12m window, UI, workflow merge, TTS fallback) verified!");

  console.log("\n✅ ALL 24/7 PHOTO STUDIO CLOUD RENDER TESTS PASSED!");
}

runTests().catch((err) => {
  console.error("❌ 24/7 CLOUD RENDER TEST FAILED:", err);
  process.exit(1);
});
