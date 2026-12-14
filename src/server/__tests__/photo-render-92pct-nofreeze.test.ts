import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseNtfyQueueLinesForEncryptedEnvelopes } from "../../../scripts/run-cloud-render-job";
import { flushPhotoEncoderWithTimeout } from "../../client/browser-video-renderer";
import {
  compactCarSnapshotForCloudEnvelope,
  pollGitHubCloudRenderJobToCompletion,
} from "../../client/github-cloud-render-client";
import {
  decryptEnvelopeFromCloudQueue,
  encryptEnvelopeForCloudQueue,
} from "../../shared/cloud-queue-crypto";

async function runTests() {
  console.log("Running Photo Studio 92% Render Freeze Regression Tests...");
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

  // ── 1. ntfy.sh >4KB attachment.url E2EE Photo Studio Envelope Parsing ─────
  const kp = await globalThis.crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const pubB64 = Buffer.from(
    await globalThis.crypto.subtle.exportKey("raw", kp.publicKey),
  ).toString("base64");
  const privJwk = JSON.stringify(
    await globalThis.crypto.subtle.exportKey("jwk", kp.privateKey),
  );

  // Simulate a >4 KB photo_studio envelope converted by ntfy.sh into attachment.json
  const largePhotoPayload = {
    version: 1,
    jobId: "job_gh_bazar_54937103_2002",
    kind: "photo_studio",
    targetFps: 60,
    padding: "X".repeat(8000),
  };
  const olderRetryPayload = {
    version: 1,
    jobId: "job_gh_bazar_54937103_1001",
    kind: "photo_studio",
    targetFps: 60,
    padding: "Y".repeat(8000),
  };
  const inlineSmallPayload = {
    version: 1,
    jobId: "clip_job_gh_inline_3003",
    kind: "clip_director",
    targetFps: 60,
  };

  const encOlder = await encryptEnvelopeForCloudQueue(olderRetryPayload, pubB64);
  const encLatest = await encryptEnvelopeForCloudQueue(largePhotoPayload, pubB64);
  const encInline = await encryptEnvelopeForCloudQueue(inlineSmallPayload, pubB64);

  const attachmentsMap = new Map<string, string>([
    ["https://ntfy.sh/file/old1001.json", JSON.stringify(encOlder)],
    ["https://ntfy.sh/file/latest2002.json", JSON.stringify(encLatest)],
  ]);

  const nowSec = 1_797_259_000;
  const rawNtfyLines = [
    JSON.stringify({
      id: "old1001",
      time: nowSec - 300,
      event: "message",
      message: "You received a file: attachment.json",
      attachment: {
        name: "attachment.json",
        type: "application/json",
        size: 27607,
        expires: nowSec + 7200,
        url: "https://ntfy.sh/file/old1001.json",
      },
    }),
    JSON.stringify({
      id: "expired999",
      time: nowSec - 15000,
      event: "message",
      message: "You received a file: attachment.json",
      attachment: {
        name: "attachment.json",
        type: "application/json",
        size: 27607,
        expires: nowSec - 100,
        url: "https://ntfy.sh/file/expired999.json",
      },
    }),
    JSON.stringify({
      id: "latest2002",
      time: nowSec - 20,
      event: "message",
      message: "You received a file: attachment.json",
      attachment: {
        name: "attachment.json",
        type: "application/json",
        size: 27607,
        expires: nowSec + 10000,
        url: "https://ntfy.sh/file/latest2002.json",
      },
    }),
    JSON.stringify({
      id: "inline3003",
      time: nowSec - 5,
      event: "message",
      message: JSON.stringify(encInline),
    }),
  ];

  let expiredFetched = false;
  const parsedQueue = await parseNtfyQueueLinesForEncryptedEnvelopes({
    rawLines: rawNtfyLines,
    processedIds: new Set<string>(),
    nowUnixSec: nowSec,
    fetchAttachmentText: async (url) => {
      if (url.includes("expired999")) expiredFetched = true;
      return attachmentsMap.get(url) ?? null;
    },
  });

  assert.equal(expiredFetched, false, "Expired ntfy attachments must be skipped without HTTP fetch");
  assert.deepEqual(
    parsedQueue.map((m) => m.id),
    [
      "clip_job_gh_inline_3003",
      "job_gh_bazar_54937103_2002",
      "job_gh_bazar_54937103_1001",
    ],
    "Both inline <4KB and attachment >=4KB ntfy E2EE jobs must be extracted in newest-first order",
  );

  const decryptedLatest = await decryptEnvelopeFromCloudQueue<typeof largePhotoPayload>(
    parsedQueue[1],
    privJwk,
  );
  assert.equal(decryptedLatest.jobId, "job_gh_bazar_54937103_2002");
  console.log("  ✓ ntfy.sh >4KB attachment.url E2EE queue parsing & newest-first ordering verified");

  // ── 2. Bounded maxWaitMs on pollGitHubCloudRenderJobToCompletion (no 92% infinite hang) ─
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response("Not Found", { status: 404 })) as unknown as typeof fetch;

    await assert.rejects(
      () =>
        pollGitHubCloudRenderJobToCompletion({
          repo: "orhanislam/Video-generator-for-IS-AUTO",
          jobId: "job_gh_never_exists_123",
          maxWaitMs: 12_000,
        }),
      /CLOUD_RENDER_POLL_TIMEOUT/,
      "pollGitHubCloudRenderJobToCompletion must time out cleanly instead of spinning forever at 92%",
    );
  } finally {
    globalThis.fetch = origFetch;
  }
  console.log("  ✓ pollGitHubCloudRenderJobToCompletion bounded timeout (no infinite 92% hang) verified");

  // ── 3. flushPhotoEncoderWithTimeout prevents WebCodecs 92-97% flush wedge ─
  const wedgedEncoder = {
    state: "configured",
    flush: () => new Promise<void>(() => {}), // never resolves
  };
  await assert.rejects(
    () => flushPhotoEncoderWithTimeout(wedgedEncoder, undefined, 60),
    /WEBCODECS_ENCODER_FLUSH_TIMEOUT/,
    "Wedged photo VideoEncoder.flush() must time out cleanly",
  );

  const abortCtrl = new AbortController();
  setTimeout(() => abortCtrl.abort(), 15);
  await assert.rejects(
    () => flushPhotoEncoderWithTimeout(wedgedEncoder, abortCtrl.signal, 5000),
    /RENDER_ABORTED/,
    "Aborted photo VideoEncoder.flush() must reject immediately with RENDER_ABORTED",
  );
  console.log("  ✓ flushPhotoEncoderWithTimeout timeout & abort guards verified");

  // ── 4. compactCarSnapshotForCloudEnvelope strips base64 localPreviewUrl bloat ─
  const compacted = compactCarSnapshotForCloudEnvelope({
    id: "bazar_54937103",
    externalId: "54937103",
    source: "bazar_bg_mirror",
    sourceUrl: "https://bazar.bg/obiava-54937103",
    title: "Audi Q3 40TFSI Quattro",
    priceText: "32 900 EUR",
    priceEur: 32900,
    specs: {
      make: "Audi",
      model: "Q3",
      year: 2021,
      fuel: "Бензин",
      powerHp: 190,
      displacementCc: 2000,
      transmission: "Автоматична",
      bodyType: "Джип",
      mileageKm: 88000,
      color: "Сив",
      euroStandard: "Евро 6",
      city: "Варна",
    },
    extras: ["Quattro"],
    exteriorExtras: ["LED фарове"],
    interiorExtras: ["Virtual Cockpit"],
    description: "Перфектно състояние",
    dealerName: "IS AUTO",
    dealerCity: "Варна",
    dealerAddress: "Варна, Бизнес парк сграда Б6",
    dealerPhone: "0899 266 666",
    photos: [
      {
        id: "p1",
        url: "https://mobistatic4.focus.bg/mobile/photosorg/559/2/big1/test.webp",
        localPreviewUrl: "data:image/jpeg;base64," + "A".repeat(25_000),
        localCachePath: "/tmp/cache/p1.jpg",
        index: 0,
        zone: "exterior",
        zoneConfidence: 0.98,
        zoneReason: "Verbose diagnostic text not needed in cloud payload",
        shotTag: "ext_front_34",
        environment: "outdoor_daylight",
        outdoorScore: 0.95,
        environmentReason: "Verbose outdoor reason not needed in cloud payload",
      },
    ],
    isOutdoorDaylight: true,
    outdoorConfidence: 0.95,
    outdoorSummary: "Outdoor",
    carSignature: "sig_audi_q3",
    scannedAt: Date.now(),
  });
  assert.equal((compacted.photos[0] as any).localPreviewUrl, undefined);
  assert.equal(compacted.photos[0].localCachePath, undefined);
  assert.equal(compacted.photos[0].zoneReason, "");
  assert.equal(
    compacted.photos[0].url,
    "https://mobistatic4.focus.bg/mobile/photosorg/559/2/big1/test.webp",
  );
  assert.ok(JSON.stringify(compacted).length < 2000, "Compacted snapshot must strip 25KB base64 preview");
  console.log("  ✓ compactCarSnapshotForCloudEnvelope strips base64 preview bloat (<60KB keepalive-safe)");

  // ── 5. Verify cloud-render-24-7.yml precheck handles attachment.url ───────
  const wfText = fs.readFileSync(
    path.join(repoRoot, ".github/workflows/cloud-render-24-7.yml"),
    "utf8",
  );
  assert.ok(
    wfText.includes('outer.get("attachment")') &&
      wfText.includes('att_url.startswith("https://ntfy.sh/file/")'),
    "cloud-render-24-7.yml precheck must fetch >4KB ntfy attachment.url envelopes",
  );
  console.log("  ✓ cloud-render-24-7.yml precheck ntfy attachment support verified");

  console.log("ALL PHOTO STUDIO 92% NO-FREEZE REGRESSION TESTS PASSED!");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
