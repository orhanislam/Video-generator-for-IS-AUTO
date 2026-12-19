#!/usr/bin/env tsx
/**
 * IS AUTO Varna — 24/7 Headless Cloud 60 FPS Cinema Render Runner
 *
 * Supports TWO execution modes inside `.github/workflows/cloud-render-24-7.yml`:
 * - Mode A (Direct Staged Branch): `--job-id=<id> --staging-dir=.cloud-job-staging --vault-dir=.cloud-renders-vault`
 * - Mode B (Zero-Token E2EE Queue): `--poll-e2ee-queue --vault-dir=.cloud-renders-vault`
 *   Polls `ntfy.sh` E2EE queue, decrypts job envelopes with `CLOUD_QUEUE_PRIVATE_KEY_JWK` (ECDH P-256 + AES-256-GCM),
 *   downloads & decrypts AES-256-GCM media chunks, renders 1080×1920 @ 60 FPS, and publishes to `cloud-renders-vault`.
 */

import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  CloudVaultIndex,
  CloudVaultJobRecord,
  GitHubCloudJobEnvelope,
} from "../src/client/github-cloud-render-client.js";
import { renderStandaloneServerClipJob } from "../src/server/clip-director-server-renderer.js";
import { renderStandaloneServerPresenterJob } from "../src/server/presenter-video-processor.js";
import {
  assertSafeExternalHttpUrlWithDns,
  assertSafeIdToken,
  assertSafeMediaExt,
  assertSafeMediaFileMagic,
  readBoundedResponseBuffer,
  resolvePathInsideDir,
} from "../src/server/security.js";
import { renderCarCommercialVideo } from "../src/server/video-renderer.js";
import {
  CLOUD_QUEUE_NTFY_TOPIC,
  CLOUD_QUEUE_TEXTDB_KEY,
} from "../src/shared/cloud-queue-config.js";
import {
  decryptBinaryChunkAesGcm,
  decryptEnvelopeFromCloudQueue,
  type EncryptedCloudQueueMessage,
} from "../src/shared/cloud-queue-crypto.js";
import type { PresenterQaReport } from "../src/shared/presenter-video-engine.js";
import type { RenderedVideoJob } from "../src/shared/types.js";

const MAX_SINGLE_VAULT_FILE_BYTES = 65 * 1024 * 1024; // 65 MB threshold
const VAULT_PART_CHUNK_BYTES = 60 * 1024 * 1024; // 60 MB chunks
const MAX_VAULT_JOBS_RETAINED = 10;
const MAX_RELAY_PART_BYTES = 32 * 1024 * 1024; // 32 MB per encrypted relay chunk
const MAX_RELAY_HTML_BYTES = 1 * 1024 * 1024; // 1 MB for tmpfiles.org HTML resolver
const MAX_SLOT_TOTAL_BYTES = 350 * 1024 * 1024; // 350 MB per media slot
const MAX_JOB_TOTAL_MEDIA_BYTES = 600 * 1024 * 1024; // 600 MB per job
const MAX_MEDIA_SLOTS_PER_JOB = 40;
const MAX_PARTS_PER_SLOT = 80;
const MAX_RELAY_REDIRECTS = 5;

function parseArg(flag: string): string {
  const prefix = `--${flag}=`;
  const match = process.argv.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length).trim() : "";
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(`--${flag}`);
}

async function fetchBoundedWithSafeRedirects(
  startUrl: string,
  headers: Record<string, string>,
  timeoutMs: number,
  maxBytes: number,
  label: string,
): Promise<Buffer> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= MAX_RELAY_REDIRECTS; hop++) {
    await assertSafeExternalHttpUrlWithDns(currentUrl, { label });
    const res = await fetch(currentUrl, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (loc) {
        try {
          await res.body?.cancel();
        } catch {}
        if (hop >= MAX_RELAY_REDIRECTS) {
          throw new Error(`Твърде много пренасочвания за ${label}.`);
        }
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
    }
    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {}
      throw new Error(`HTTP ${res.status}`);
    }
    return readBoundedResponseBuffer(res, maxBytes, label);
  }
  throw new Error(`Неуспешно пренасочване за ${label}.`);
}

async function reassembleSlotParts(
  stagingDir: string,
  partPaths: string[],
  destPath: string,
  budget: { remainingBytes: number },
): Promise<void> {
  if (partPaths.length > MAX_PARTS_PER_SLOT) {
    throw new Error(`Твърде много части за медиен слот (${partPaths.length}).`);
  }
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  const outHandle = await fs.open(destPath, "w");
  let slotBytes = 0;
  let checkedMagic = false;
  try {
    for (const relPart of partPaths) {
      const partFull = resolvePathInsideDir(stagingDir, relPart);
      const bytes = await fs.readFile(partFull);
      slotBytes += bytes.byteLength;
      budget.remainingBytes -= bytes.byteLength;
      if (slotBytes > MAX_SLOT_TOTAL_BYTES || budget.remainingBytes < 0) {
        throw new Error("Общият размер на медийните файлове надвишава допустимия лимит.");
      }
      if (!checkedMagic && bytes.byteLength > 0) {
        assertSafeMediaFileMagic(bytes, "сглобен медиен файл");
        checkedMagic = true;
      }
      await outHandle.write(bytes);
    }
  } finally {
    await outHandle.close();
  }
}

export async function fetchEncryptedRelayPartBytes(url: string): Promise<Uint8Array> {
  const isNtfy = /^https:\/\/ntfy\.sh\/file\//i.test(url);
  const isTmpfiles = /^https:\/\/tmpfiles\.org\//i.test(url);
  const isFilebin = /^https:\/\/filebin\.net\//i.test(url);
  if (!isNtfy && !isTmpfiles && !isFilebin) {
    throw new Error(`Невалиден URL за криптиран медиен сегмент: ${url}`);
  }

  let lastErr = "Грешка при изтегляне на криптиран сегмент.";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      let targetUrl = url;
      const headers: Record<string, string> = {
        "User-Agent": "is-auto-24-7-cloud-renderer",
      };

      if (isTmpfiles && !/^https:\/\/tmpfiles\.org\/dl\//i.test(url)) {
        // Resolve the signed /dl/<token>/... direct link from the tmpfiles.org page
        const htmlBuf = await fetchBoundedWithSafeRedirects(
          url,
          headers,
          25_000,
          MAX_RELAY_HTML_BYTES,
          "tmpfiles.org страница",
        );
        const html = htmlBuf.toString("utf-8");
        const dlMatch = html.match(/https?:\/\/tmpfiles\.org\/dl\/[^"'\s<>]+/i);
        if (!dlMatch?.[0]) {
          throw new Error("tmpfiles.org не съдържа валиден линк за изтегляне.");
        }
        targetUrl = dlMatch[0].replace(/^http:\/\//i, "https://");
      } else if (isFilebin) {
        headers.Cookie = "verified=2024-05-24";
      }

      const buf = await fetchBoundedWithSafeRedirects(
        targetUrl,
        headers,
        90_000,
        MAX_RELAY_PART_BYTES,
        "криптиран медиен сегмент",
      );
      if (buf.byteLength < 28) {
        throw new Error(`Празен или повреден сегмент (${buf.byteLength} bytes)`);
      }
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch (err: any) {
      lastErr = err?.message || String(err);
      if (/Забранен|Непозволен|Невалиден|надвишава лимита/i.test(lastErr)) {
        throw new Error(lastErr);
      }
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      }
    }
  }
  throw new Error(lastErr);
}

export async function downloadAndDecryptSlotParts(
  encryptedPartUrls: string[],
  mediaKeyB64: string,
  destPath: string,
  budget: { remainingBytes: number } = { remainingBytes: MAX_JOB_TOTAL_MEDIA_BYTES },
): Promise<void> {
  if (encryptedPartUrls.length > MAX_PARTS_PER_SLOT) {
    throw new Error(`Твърде много криптирани части (${encryptedPartUrls.length}).`);
  }
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  const outHandle = await fs.open(destPath, "w");
  let slotBytes = 0;
  let checkedMagic = false;
  try {
    for (let i = 0; i < encryptedPartUrls.length; i++) {
      const url = encryptedPartUrls[i];
      const cipherBytes = await fetchEncryptedRelayPartBytes(url);
      const plain = await decryptBinaryChunkAesGcm(cipherBytes, mediaKeyB64);
      slotBytes += plain.byteLength;
      budget.remainingBytes -= plain.byteLength;
      if (slotBytes > MAX_SLOT_TOTAL_BYTES || budget.remainingBytes < 0) {
        throw new Error("Общият размер на декриптираната медия надвишава допустимия лимит.");
      }
      if (!checkedMagic && plain.byteLength > 0) {
        assertSafeMediaFileMagic(plain, "декриптиран медиен файл");
        checkedMagic = true;
      }
      await outHandle.write(plain);
    }
  } finally {
    await outHandle.close();
  }
}

async function packageRenderedMp4IntoVault(
  srcMp4Path: string,
  vaultDir: string,
  jobId: string,
): Promise<string[]> {
  const safeJobId = assertSafeIdToken(jobId, "jobId");
  const stat = await fs.stat(srcMp4Path);
  const jobVaultDir = resolvePathInsideDir(path.join(vaultDir, "jobs"), safeJobId);
  await fs.mkdir(jobVaultDir, { recursive: true });

  if (stat.size <= MAX_SINGLE_VAULT_FILE_BYTES) {
    const rel = `jobs/${safeJobId}/video.mp4`;
    await fs.copyFile(srcMp4Path, resolvePathInsideDir(vaultDir, rel));
    return [rel];
  }

  const partPaths: string[] = [];
  const inHandle = await fs.open(srcMp4Path, "r");
  try {
    let offset = 0;
    let partIdx = 0;
    const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
    while (offset < stat.size) {
      const partTargetLen = Math.min(VAULT_PART_CHUNK_BYTES, stat.size - offset);
      const rel = `jobs/${safeJobId}/video.mp4.part${String(partIdx).padStart(3, "0")}`;
      const partFull = resolvePathInsideDir(vaultDir, rel);
      const outHandle = await fs.open(partFull, "w");
      try {
        let writtenInPart = 0;
        while (writtenInPart < partTargetLen) {
          const toRead = Math.min(buf.length, partTargetLen - writtenInPart);
          const { bytesRead } = await inHandle.read(buf, 0, toRead, offset + writtenInPart);
          if (bytesRead <= 0) break;
          await outHandle.write(buf.subarray(0, bytesRead));
          writtenInPart += bytesRead;
        }
        offset += writtenInPart;
      } finally {
        await outHandle.close();
      }
      partPaths.push(rel);
      partIdx++;
    }
  } finally {
    await inHandle.close();
  }
  return partPaths;
}

async function readOrInitVaultIndex(vaultDir: string): Promise<CloudVaultIndex> {
  const indexPath = path.join(vaultDir, "index.json");
  try {
    const raw = await fs.readFile(indexPath, "utf-8");
    const parsed = JSON.parse(raw) as CloudVaultIndex;
    if (parsed && Array.isArray(parsed.jobs)) return parsed;
  } catch {}
  return { updatedAt: Date.now(), jobs: [] };
}

async function readProcessedQueueIds(vaultDir: string): Promise<Set<string>> {
  const p = path.join(vaultDir, "processed-queue.json");
  try {
    const raw = await fs.readFile(p, "utf-8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.processedJobIds)) {
      return new Set(parsed.processedJobIds.map((x: unknown) => String(x)));
    }
  } catch {}
  return new Set<string>();
}

async function recordProcessedQueueId(vaultDir: string, jobId: string): Promise<void> {
  const existing = Array.from(await readProcessedQueueIds(vaultDir));
  const next = [jobId, ...existing.filter((x) => x !== jobId)].slice(0, 200);
  await fs.mkdir(vaultDir, { recursive: true });
  await fs.writeFile(
    path.join(vaultDir, "processed-queue.json"),
    JSON.stringify({ updatedAt: Date.now(), processedJobIds: next }, null, 2),
    "utf-8",
  );
}

async function pruneAndSaveVaultIndex(
  vaultDir: string,
  index: CloudVaultIndex,
): Promise<void> {
  index.jobs.sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
  const kept = index.jobs.slice(0, MAX_VAULT_JOBS_RETAINED);
  const removed = index.jobs.slice(MAX_VAULT_JOBS_RETAINED);
  const jobsRoot = path.join(vaultDir, "jobs");

  for (const oldJob of removed) {
    if (!oldJob.jobId) continue;
    let safeOldId: string;
    try {
      safeOldId = assertSafeIdToken(oldJob.jobId, "oldJob.jobId");
    } catch {
      continue;
    }
    const oldDir = resolvePathInsideDir(jobsRoot, safeOldId);
    await fs.rm(oldDir, { recursive: true, force: true }).catch(() => {});
  }

  const nextIndex: CloudVaultIndex = {
    updatedAt: Date.now(),
    jobs: kept,
  };
  await fs.mkdir(vaultDir, { recursive: true });
  await fs.writeFile(
    path.join(vaultDir, "index.json"),
    JSON.stringify(nextIndex, null, 2),
    "utf-8",
  );
}

export async function publishCompletedServerJobToVault(params: {
  completedJob: RenderedVideoJob;
  vaultDir: string;
  jobIdOverride?: string;
  targetFps?: number;
  srtText?: string;
  qaReport?: PresenterQaReport;
  appliedEditsBg?: string[];
  skippedEditsBg?: string[];
}): Promise<RenderedVideoJob> {
  const { completedJob, vaultDir } = params;
  const jobId = assertSafeIdToken(params.jobIdOverride || completedJob.id, "jobId");
  if (!completedJob.videoFilePath || !fsSync.existsSync(completedJob.videoFilePath)) {
    throw new Error("Рендерът завърши, но изходният MP4 файл не беше открит.");
  }

  const videoPartPaths = await packageRenderedMp4IntoVault(
    completedJob.videoFilePath,
    vaultDir,
    jobId,
  );

  let coverRelPath: string | undefined;
  if (completedJob.coverFilePath && fsSync.existsSync(completedJob.coverFilePath)) {
    coverRelPath = `jobs/${jobId}/cover.jpg`;
    await fs.copyFile(completedJob.coverFilePath, resolvePathInsideDir(vaultDir, coverRelPath));
  }

  const sanitizedJob: RenderedVideoJob = {
    ...completedJob,
    id: jobId,
    fps: completedJob.fps || params.targetFps || 60,
    status: "completed",
    progress: 100,
    videoFilePath: undefined,
    coverFilePath: undefined,
    videoUrl: undefined,
    coverUrl: undefined,
    audioUrl: undefined,
    videoParts: videoPartPaths,
    cloudProvider: "github_actions",
    completedAt: completedJob.completedAt || Date.now(),
  };

  const record: CloudVaultJobRecord = {
    job: sanitizedJob,
    videoPartPaths,
    coverPath: coverRelPath,
    ...(params.srtText !== undefined ? { srtText: params.srtText } : {}),
    ...(params.qaReport ? { qaReport: params.qaReport } : {}),
    ...(params.appliedEditsBg ? { appliedEditsBg: params.appliedEditsBg } : {}),
    ...(params.skippedEditsBg ? { skippedEditsBg: params.skippedEditsBg } : {}),
    publishedAt: Date.now(),
  };

  const jobRecordPath = resolvePathInsideDir(path.join(vaultDir, "jobs"), jobId, "job.json");
  await fs.mkdir(path.dirname(jobRecordPath), { recursive: true });
  await fs.writeFile(jobRecordPath, JSON.stringify(record, null, 2), "utf-8");

  const index = await readOrInitVaultIndex(vaultDir);
  index.jobs = [
    {
      jobId,
      carId: sanitizedJob.carId,
      carTitle: sanitizedJob.carTitle,
      carPriceText: sanitizedJob.carPriceText,
      durationSec: sanitizedJob.durationSec,
      fps: sanitizedJob.fps || 60,
      createdAt: sanitizedJob.createdAt,
      completedAt: sanitizedJob.completedAt || Date.now(),
      videoPartPaths,
      coverPath: coverRelPath,
      caption: sanitizedJob.caption,
      ttsEngineUsed: sanitizedJob.ttsEngineUsed,
    },
    ...index.jobs.filter((j) => j.jobId !== jobId),
  ];
  await pruneAndSaveVaultIndex(vaultDir, index);
  await recordProcessedQueueId(vaultDir, jobId);

  console.log(
    `[24/7-cloud-render] ✅ Готово! ${jobId} (${sanitizedJob.durationSec}s @ ${sanitizedJob.fps} FPS, ${videoPartPaths.length} част/и) е записано в ${vaultDir}.`,
  );
  return sanitizedJob;
}

async function hydrateEnvelopeMediaSlots(
  envelope: GitHubCloudJobEnvelope,
  workDir: string,
  stagingDir?: string,
): Promise<Map<string, string>> {
  const slots = Array.isArray(envelope.mediaSlots) ? envelope.mediaSlots : [];
  if (slots.length > MAX_MEDIA_SLOTS_PER_JOB) {
    throw new Error(`Твърде много медийни слотове (${slots.length} > ${MAX_MEDIA_SLOTS_PER_JOB}).`);
  }
  const budget = { remainingBytes: MAX_JOB_TOTAL_MEDIA_BYTES };
  const uploadedSlots = new Map<string, string>();
  const reassembledDir = path.join(workDir, "input_media");
  for (const slotDesc of slots) {
    const safeSlot = assertSafeIdToken(slotDesc.slot, "slot", 64);
    const cleanExt = assertSafeMediaExt(slotDesc.ext, ".mp4");
    const destFile = resolvePathInsideDir(reassembledDir, `${safeSlot}${cleanExt}`);
    if (slotDesc.encryptedPartUrls && slotDesc.encryptedPartUrls.length > 0) {
      if (!envelope.encryptedMediaKeyB64) {
        throw new Error(`Липсва encryptedMediaKeyB64 за слот ${safeSlot}.`);
      }
      console.log(
        `[24/7-cloud-render] Изтеглям и декриптирам ${safeSlot} (${slotDesc.encryptedPartUrls.length} части)...`,
      );
      await downloadAndDecryptSlotParts(
        slotDesc.encryptedPartUrls,
        envelope.encryptedMediaKeyB64,
        destFile,
        budget,
      );
    } else {
      if (!stagingDir) {
        throw new Error(`Липсва stagingDir за слот ${safeSlot}.`);
      }
      console.log(
        `[24/7-cloud-render] Сглобявам ${safeSlot} (${slotDesc.partPaths.length} части, ${Math.round(((slotDesc.totalBytes || 0) / (1024 * 1024)) * 10) / 10} MB)...`,
      );
      await reassembleSlotParts(stagingDir, slotDesc.partPaths, destFile, budget);
    }
    uploadedSlots.set(safeSlot, destFile);
  }
  return uploadedSlots;
}

export async function executeCloudJobEnvelope(params: {
  envelope: GitHubCloudJobEnvelope;
  vaultDir: string;
  stagingDir?: string;
  jobIdOverride?: string;
}): Promise<void> {
  const { envelope, vaultDir, stagingDir } = params;
  const rawJobId = params.jobIdOverride || envelope.jobId;
  if (!rawJobId) {
    throw new Error("Липсва jobId в облачната задача.");
  }
  const jobId = assertSafeIdToken(rawJobId, "jobId");

  console.log(
    `[24/7-cloud-render] Стартирам ${envelope.kind} рендер за задача ${jobId} (${envelope.targetFps || 60} FPS)...`,
  );

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), `isauto_ghcloud_${Date.now()}_`));

  try {
    let completedJob: RenderedVideoJob;
    let presenterSrtText: string | undefined;
    let presenterQaReport: PresenterQaReport | undefined;
    let presenterAppliedEditsBg: string[] | undefined;
    let presenterSkippedEditsBg: string[] | undefined;

    if (envelope.kind === "clip_director") {
      if (!envelope.clipManifest) {
        throw new Error("Липсва clipManifest за видео клип рендер.");
      }

      const uploadedSlots = await hydrateEnvelopeMediaSlots(envelope, workDir, stagingDir);

      const hydratedManifest = {
        ...envelope.clipManifest,
        targetFps: envelope.targetFps === 30 ? (30 as const) : (60 as const),
        geminiApiKey: process.env.GEMINI_API_KEY || "",
        elevenLabsApiKey: process.env.ELEVENLABS_API_KEY || "",
        googleCloudApiKey: process.env.GOOGLE_CLOUD_TTS_API_KEY || "",
      };

      completedJob = await renderStandaloneServerClipJob({
        jobId,
        manifest: hydratedManifest,
        uploadedSlots,
        stagingDir: path.join(workDir, "ffmpeg_work"),
        onJobTrack: (j) => {
          console.log(`[24/7-cloud-render] [${j.progress}%] ${j.stageMessage}`);
        },
      });
    } else if (envelope.kind === "presenter_video") {
      const payload = envelope.presenterPayload;
      if (!payload) {
        throw new Error("Липсва presenterPayload за 24/7 презентатор рендер.");
      }
      const uploadedSlots = await hydrateEnvelopeMediaSlots(envelope, workDir, stagingDir);
      const sourceFilePath =
        uploadedSlots.get("presenter_source") || Array.from(uploadedSlots.values())[0];
      if (!sourceFilePath) {
        throw new Error("Липсва видео файл (presenter_source) за 24/7 презентатор рендер.");
      }

      const out = await renderStandaloneServerPresenterJob({
        jobId,
        sourceFilePath,
        filename: payload.filename || path.basename(sourceFilePath),
        cues: payload.cues || [],
        callouts: payload.callouts || [],
        options: {
          ...(payload.options || {}),
          targetFps: envelope.targetFps === 30 ? 30 : 60,
        },
        cuesAlreadyNeuralAligned: Boolean(payload.cuesAlreadyNeuralAligned),
        preserveManualCueTimings: Boolean(payload.preserveManualCueTimings),
        cloudProvider: "github_actions",
        saveToLocalDb: false,
        workRootDir: path.join(workDir, "presenter_work"),
        createdAt: envelope.createdAt || Date.now(),
        onProgress: (pct, msg) => {
          console.log(`[24/7-cloud-render] [${pct}%] ${msg}`);
        },
      });
      completedJob = out.completedJob;
      presenterSrtText = out.srtText;
      presenterQaReport = out.qaReport;
      presenterAppliedEditsBg = out.appliedEditsBg;
      presenterSkippedEditsBg = out.skippedEditsBg;
    } else if (envelope.kind === "photo_studio") {
      const payload = envelope.photoStudioPayload;
      if (!payload?.carSnapshot || !payload?.renderRequest) {
        throw new Error("Липсва photoStudioPayload за фото студио рендер.");
      }
      const safeSnapshot = {
        ...payload.carSnapshot,
        photos: Array.isArray(payload.carSnapshot.photos)
          ? payload.carSnapshot.photos.map(({ localCachePath: _ignored, ...p }) => p)
          : [],
      };
      completedJob = await renderCarCommercialVideo(
        safeSnapshot,
        {
          ...payload.renderRequest,
          targetFps: envelope.targetFps === 30 ? 30 : 60,
        },
        (j) => {
          console.log(`[24/7-cloud-render] [${j.progress}%] ${j.stageMessage}`);
        },
        jobId,
      );
    } else {
      throw new Error(`Непознат вид задача: ${(envelope as any).kind}`);
    }

    await publishCompletedServerJobToVault({
      completedJob,
      vaultDir,
      jobIdOverride: jobId,
      targetFps: envelope.targetFps || 60,
      srtText: presenterSrtText,
      qaReport: presenterQaReport,
      appliedEditsBg: presenterAppliedEditsBg,
      skippedEditsBg: presenterSkippedEditsBg,
    });
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    console.error(`[24/7-cloud-render] ❌ Грешка при задача ${jobId}:`, errMsg);
    try {
      const failedRecord: CloudVaultJobRecord = {
        job: {
          id: jobId,
          carId:
            envelope.clipManifest?.selectedCarId ||
            (envelope.kind === "presenter_video" ? `presenter_${jobId}` : "cloud_error"),
          carTitle:
            envelope.presenterPayload?.options?.carTitle ||
            envelope.presenterPayload?.filename ||
            envelope.clipManifest?.customTitle ||
            envelope.photoStudioPayload?.carSnapshot?.title ||
            "IS AUTO Варна",
          carPriceText: envelope.presenterPayload?.options?.carPriceText || "",
          carSignature: `sig_err_${jobId}`,
          sourceUrl: "https://isautovarna.mobile.bg",
          aspectRatio: envelope.presenterPayload?.options?.aspectRatio || "9:16",
          framingMode: "cinema_stage",
          fps: envelope.targetFps || 60,
          ttsEngineUsed: "24/7 Облачен Рендер",
          status: "failed",
          progress: 0,
          stageMessage: `Грешка: ${errMsg}`,
          error: errMsg,
          segments: [],
          wordTimings: [],
          durationSec: 0,
          caption: "",
          createdAt: envelope.createdAt || Date.now(),
          isAutopilot: false,
          cloudProvider: "github_actions",
        },
        videoPartPaths: [],
        publishedAt: Date.now(),
      };
      const failPath = resolvePathInsideDir(path.join(vaultDir, "jobs"), jobId, "job.json");
      await fs.mkdir(path.dirname(failPath), { recursive: true });
      await fs.writeFile(failPath, JSON.stringify(failedRecord, null, 2), "utf-8");
      await recordProcessedQueueId(vaultDir, jobId);
    } catch {}
    throw err;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function resolveWireEntryToEncryptedEnvelope(
  candidate: any,
  fetchRefText?: (url: string) => Promise<string | null>,
): Promise<EncryptedCloudQueueMessage | null> {
  if (!candidate || typeof candidate !== "object") return null;
  if (candidate.k === "p256" && typeof candidate.id === "string" && candidate.id) {
    try {
      assertSafeIdToken(candidate.id, "envelope.id");
      return candidate as EncryptedCloudQueueMessage;
    } catch {
      return null;
    }
  }
  if (
    candidate.k === "p256ref" &&
    typeof candidate.id === "string" &&
    candidate.id &&
    typeof candidate.u === "string" &&
    candidate.u
  ) {
    try {
      assertSafeIdToken(candidate.id, "envelope.id");
    } catch {
      return null;
    }
    const rawText = fetchRefText
      ? await fetchRefText(candidate.u)
      : new TextDecoder().decode(await fetchEncryptedRelayPartBytes(candidate.u));
    if (rawText && rawText.trim().startsWith("{")) {
      const parsed = JSON.parse(rawText.trim()) as EncryptedCloudQueueMessage;
      if (parsed && parsed.k === "p256" && typeof parsed.id === "string" && parsed.id) {
        try {
          assertSafeIdToken(parsed.id, "envelope.id");
          return parsed;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export async function parseTextdbQueueJsonForEncryptedEnvelopes(params: {
  rawText: string;
  processedIds: ReadonlySet<string>;
  fetchRefText?: (url: string) => Promise<string | null>;
  onExpiredRefId?: (expiredJobId: string) => void;
}): Promise<EncryptedCloudQueueMessage[]> {
  const trimmed = String(params.rawText || "").trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return [];
  let parsed: any;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  const items: any[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.items)
      ? parsed.items
      : [];

  const pending: EncryptedCloudQueueMessage[] = [];
  const seen = new Set<string>();
  const nowMs = Date.now();
  for (const item of items) {
    const itemId = typeof item?.id === "string" ? item.id : "";
    if (!itemId || params.processedIds.has(itemId) || seen.has(itemId)) continue;
    try {
      assertSafeIdToken(itemId, "itemId");
    } catch {
      continue;
    }
    try {
      const env = await resolveWireEntryToEncryptedEnvelope(item, params.fetchRefText);
      if (env && !params.processedIds.has(env.id) && !seen.has(env.id)) {
        seen.add(env.id);
        pending.push(env);
      }
    } catch (err: any) {
      const msg = String(err?.message || err || "");
      const itemTs = Number(item?.ts || 0);
      const isTooOld = itemTs > 0 && nowMs - itemTs > 3.5 * 3600 * 1000;
      const isGone = /\bHTTP\s+(?:404|410)\b/i.test(msg) || /не съдържа валиден линк/i.test(msg);
      if (item?.k === "p256ref" && (isGone || isTooOld)) {
        params.onExpiredRefId?.(itemId);
      }
      console.warn(
        `[24/7-cloud-render] Не успях да изтегля p256ref обвивка за ${itemId}:`,
        msg,
      );
    }
  }
  return pending;
}

export async function parseNtfyQueueLinesForEncryptedEnvelopes(params: {
  rawLines: string[];
  processedIds: ReadonlySet<string>;
  nowUnixSec?: number;
  fetchAttachmentText?: (url: string) => Promise<string | null>;
  onExpiredRefId?: (expiredJobId: string) => void;
}): Promise<EncryptedCloudQueueMessage[]> {
  const nowSec = params.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const nowMs = nowSec * 1000;
  const fetchAttachment =
    params.fetchAttachmentText ??
    (async (url: string): Promise<string | null> => {
      try {
        const bytes = await fetchEncryptedRelayPartBytes(url);
        return new TextDecoder().decode(bytes);
      } catch {
        return null;
      }
    });

  const pendingNewestFirst: EncryptedCloudQueueMessage[] = [];
  const seenInBatch = new Set<string>();

  // Walk newest -> oldest so the user's latest active render attempt is always processed #1
  for (let i = params.rawLines.length - 1; i >= 0; i--) {
    const line = params.rawLines[i]?.trim();
    if (!line) continue;
    let candId = "";
    let candidate: any = null;
    try {
      const outer = JSON.parse(line);
      if (outer?.event && outer.event !== "message") continue;

      if (typeof outer?.message === "string" && outer.message.trim().startsWith("{")) {
        candidate = JSON.parse(outer.message.trim());
      } else if (!outer?.event && (outer?.k === "p256" || outer?.k === "p256ref") && typeof outer?.id === "string") {
        candidate = outer;
      } else if (
        outer?.attachment &&
        typeof outer.attachment === "object" &&
        typeof outer.attachment.url === "string" &&
        /^https:\/\/ntfy\.sh\/file\/[a-zA-Z0-9._-]+$/i.test(outer.attachment.url)
      ) {
        // Payloads > 4 KB (e.g. photo_studio car snapshots & multi-clip manifests) are stored
        // by ntfy.sh as file attachments with outer.message = "You received a file: attachment.json"
        const attExpires = Number(outer.attachment.expires || 0);
        if (attExpires > 0 && attExpires < nowSec - 5) {
          continue;
        }
        const attText = await fetchAttachment(outer.attachment.url);
        if (attText && attText.trim().startsWith("{")) {
          candidate = JSON.parse(attText.trim());
        }
      }

      candId = typeof candidate?.id === "string" ? candidate.id : "";
      if (!candId || params.processedIds.has(candId) || seenInBatch.has(candId)) {
        continue;
      }
      try {
        assertSafeIdToken(candId, "candId");
      } catch {
        continue;
      }

      const env = await resolveWireEntryToEncryptedEnvelope(
        candidate,
        params.fetchAttachmentText,
      );
      if (
        env &&
        env.k === "p256" &&
        typeof env.id === "string" &&
        env.id &&
        !params.processedIds.has(env.id) &&
        !seenInBatch.has(env.id)
      ) {
        seenInBatch.add(env.id);
        pendingNewestFirst.push(env);
      }
    } catch (err: any) {
      if (candidate?.k === "p256ref" && candId) {
        const msg = String(err?.message || err || "");
        const itemTs = Number(candidate?.ts || 0);
        const isTooOld = itemTs > 0 && nowMs - itemTs > 3.5 * 3600 * 1000;
        const isGone = /\bHTTP\s+(?:404|410)\b/i.test(msg) || /не съдържа валиден линк/i.test(msg);
        if (isGone || isTooOld) {
          params.onExpiredRefId?.(candId);
        }
      }
    }
  }

  return pendingNewestFirst;
}

async function pollAndRenderE2eeQueue(vaultDir: string): Promise<number> {
  const privKeyJwk = (process.env.CLOUD_QUEUE_PRIVATE_KEY_JWK || "").trim();
  if (!privKeyJwk) {
    throw new Error("Липсва CLOUD_QUEUE_PRIVATE_KEY_JWK secret за декриптиране на E2EE опашката.");
  }
  const queueAuthSecret = (process.env.CLOUD_QUEUE_AUTH_SECRET || "").trim();
  if (!queueAuthSecret) {
    console.warn(
      "[24/7-cloud-render] ⚠️ CLOUD_QUEUE_AUTH_SECRET не е зададен — E2EE опашката приема неподписани заявки (препоръчително е да зададете CLOUD_QUEUE_AUTH_SECRET).",
    );
  }

  const [processedIds, vaultIndex] = await Promise.all([
    readProcessedQueueIds(vaultDir),
    readOrInitVaultIndex(vaultDir),
  ]);
  for (const j of vaultIndex.jobs) {
    if (j.jobId) processedIds.add(j.jobId);
  }

  const pendingMessages: EncryptedCloudQueueMessage[] = [];
  const seenIds = new Set<string>();
  const expiredRefIds = new Set<string>();

  // Channel 1 (Primary CORS-safe browser queue): textdb.dev
  try {
    const textdbRes = await fetch(
      `https://textdb.dev/api/data/${CLOUD_QUEUE_TEXTDB_KEY}?t=${Date.now()}`,
      {
        headers: { "User-Agent": "is-auto-24-7-cloud-renderer" },
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (textdbRes.ok) {
      const rawBuf = await readBoundedResponseBuffer(textdbRes, 4 * 1024 * 1024, "textdb опашка");
      const rawText = rawBuf.toString("utf-8");
      const fromTextdb = await parseTextdbQueueJsonForEncryptedEnvelopes({
        rawText,
        processedIds,
        onExpiredRefId: (deadId) => {
          expiredRefIds.add(deadId);
        },
      });
      for (const m of fromTextdb) {
        if (!seenIds.has(m.id)) {
          seenIds.add(m.id);
          pendingMessages.push(m);
        }
      }
    }
  } catch (err: any) {
    console.warn("[24/7-cloud-render] Предупреждение при четене на textdb опашката:", err?.message || err);
  }

  // Channel 2 (Backup queue): ntfy.sh — ALWAYS check BEFORE marking Channel 1 expired IDs as processed!
  try {
    const res = await fetch(`https://ntfy.sh/${CLOUD_QUEUE_NTFY_TOPIC}/json?poll=1&since=6h`, {
      headers: { "User-Agent": "is-auto-24-7-cloud-renderer" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      const rawBuf = await readBoundedResponseBuffer(res, 4 * 1024 * 1024, "ntfy опашка");
      const rawLines = rawBuf.toString("utf-8").split(/\r?\n/).filter(Boolean);
      const fromNtfy = await parseNtfyQueueLinesForEncryptedEnvelopes({
        rawLines,
        processedIds,
        onExpiredRefId: (deadId) => {
          expiredRefIds.add(deadId);
        },
      });
      for (const m of fromNtfy) {
        if (!seenIds.has(m.id)) {
          seenIds.add(m.id);
          pendingMessages.push(m);
        }
      }
    }
  } catch (err: any) {
    console.warn("[24/7-cloud-render] Предупреждение при четене на ntfy опашката:", err?.message || err);
  }

  // Persist permanently expired p256ref entries ONLY if neither Channel 1 nor Channel 2 had a valid copy
  for (const deadId of expiredRefIds) {
    if (!seenIds.has(deadId)) {
      console.log(
        `[24/7-cloud-render] Маркирам изтекла p256ref задача ${deadId} като обработена (изтекъл временен буфер).`,
      );
      await recordProcessedQueueId(vaultDir, deadId);
      processedIds.add(deadId);
    }
  }

  if (pendingMessages.length === 0) {
    console.log("[24/7-cloud-render] Няма нови чакащи задачи в E2EE облачната опашка.");
    return 0;
  }

  console.log(
    `[24/7-cloud-render] Открити са ${pendingMessages.length} нови E2EE задачи за 60 FPS рендиране!`,
  );

  let renderedCount = 0;
  const renderedPhotoPayloadFingerprints = new Set<string>();

  for (const encMsg of pendingMessages) {
    if (renderedCount >= 3) break;
    let safeEncId: string;
    try {
      safeEncId = assertSafeIdToken(encMsg.id, "encMsg.id");
    } catch {
      console.warn(`[24/7-cloud-render] Пропускам E2EE задача с невалидно ID.`);
      continue;
    }
    try {
      const envelope = await decryptEnvelopeFromCloudQueue<GitHubCloudJobEnvelope>(
        encMsg,
        privKeyJwk,
        {
          authSecret: queueAuthSecret || undefined,
          maxAgeMs: 6.5 * 3600 * 1000,
        },
      );
      let photoPayloadFp: string | null = null;
      if (envelope.kind === "photo_studio" && envelope.photoStudioPayload) {
        photoPayloadFp = JSON.stringify({
          carId: envelope.photoStudioPayload.carSnapshot?.id,
          fps: envelope.targetFps || 60,
          req: envelope.photoStudioPayload.renderRequest,
        });
        if (renderedPhotoPayloadFingerprints.has(photoPayloadFp)) {
          console.log(
            `[24/7-cloud-render] Маркирам по-стар дублиран опит ${safeEncId} като обработен (най-новият вече е рендиран).`,
          );
          await recordProcessedQueueId(vaultDir, safeEncId);
          continue;
        }
      }

      await executeCloudJobEnvelope({
        envelope,
        vaultDir,
        jobIdOverride: safeEncId,
      });
      if (photoPayloadFp) {
        renderedPhotoPayloadFingerprints.add(photoPayloadFp);
      }
      renderedCount++;
    } catch (jobErr: any) {
      const errMsg = jobErr?.message || String(jobErr);
      console.error(`[24/7-cloud-render] Пропускам неуспешна E2EE задача ${safeEncId}:`, errMsg);
      try {
        const failPath = resolvePathInsideDir(path.join(vaultDir, "jobs"), safeEncId, "job.json");
        if (!fsSync.existsSync(failPath)) {
          const failedRecord: CloudVaultJobRecord = {
            job: {
              id: safeEncId,
              carId: "cloud_error",
              carTitle: "IS AUTO Варна",
              carPriceText: "",
              carSignature: `sig_err_${safeEncId}`,
              sourceUrl: "https://isautovarna.mobile.bg",
              aspectRatio: "9:16",
              framingMode: "cinema_stage",
              fps: 60,
              ttsEngineUsed: "24/7 Облачен Рендер",
              status: "failed",
              progress: 0,
              stageMessage: `Грешка в облачната опашка: ${errMsg}`,
              error: errMsg,
              segments: [],
              wordTimings: [],
              durationSec: 0,
              caption: "",
              createdAt: Date.now(),
              isAutopilot: false,
              cloudProvider: "github_actions",
            },
            videoPartPaths: [],
            publishedAt: Date.now(),
          };
          await fs.mkdir(path.dirname(failPath), { recursive: true });
          await fs.writeFile(failPath, JSON.stringify(failedRecord, null, 2), "utf-8");
        }
      } catch {}
      await recordProcessedQueueId(vaultDir, safeEncId);
    }
  }
  return renderedCount;
}

async function main(): Promise<void> {
  const vaultDir = path.resolve(parseArg("vault-dir") || ".cloud-renders-vault");

  if (hasFlag("poll-e2ee-queue")) {
    await pollAndRenderE2eeQueue(vaultDir);
    return;
  }

  const stagingDir = path.resolve(parseArg("staging-dir") || ".cloud-job-staging");
  const explicitJobId = parseArg("job-id");
  const envelopePath = path.join(stagingDir, "job-envelope.json");
  if (!fsSync.existsSync(envelopePath)) {
    throw new Error(`Липсва job-envelope.json в ${stagingDir}`);
  }
  const envelope = JSON.parse(
    await fs.readFile(envelopePath, "utf-8"),
  ) as GitHubCloudJobEnvelope;

  await executeCloudJobEnvelope({
    envelope,
    vaultDir,
    stagingDir,
    jobIdOverride: explicitJobId || envelope.jobId,
  });
}

const isMainModule =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  main().catch((err) => {
    console.error("[24/7-cloud-render] Фатална грешка:", err?.message || err);
    process.exit(1);
  });
}
