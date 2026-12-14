#!/usr/bin/env tsx
/**
 * IS AUTO Varna — 24/7 Headless Cloud 60 FPS Cinema Render Runner
 *
 * Executed inside `.github/workflows/cloud-render-24-7.yml` (or any cloud worker):
 * 1. Reassembles chunked 4K `.MOV` / `.MP4` media slots from `--staging-dir`
 * 2. Renders 1080×1920 @ 60 FPS Cinema MP4 + Cover JPEG (Multi-Clip Director or Photo Studio)
 * 3. Packages output into `--vault-dir/jobs/<jobId>/` (auto-splitting MP4s > 65 MB into 60 MB parts
 *    so GitHub's 100 MB per-file push limit is NEVER hit!) and prunes older vault jobs (> 10).
 */

import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  CloudVaultIndex,
  CloudVaultJobRecord,
  GitHubCloudJobEnvelope,
} from "../src/client/github-cloud-render-client.js";
import { renderStandaloneServerClipJob } from "../src/server/clip-director-server-renderer.js";
import { renderCarCommercialVideo } from "../src/server/video-renderer.js";
import type { RenderedVideoJob } from "../src/shared/types.js";

const MAX_SINGLE_VAULT_FILE_BYTES = 65 * 1024 * 1024; // 65 MB threshold
const VAULT_PART_CHUNK_BYTES = 60 * 1024 * 1024; // 60 MB chunks
const MAX_VAULT_JOBS_RETAINED = 10;

function parseArg(flag: string): string {
  const prefix = `--${flag}=`;
  const match = process.argv.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length).trim() : "";
}

async function reassembleSlotParts(
  stagingDir: string,
  partPaths: string[],
  destPath: string,
): Promise<void> {
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  const outHandle = await fs.open(destPath, "w");
  try {
    for (const relPart of partPaths) {
      const partFull = path.join(stagingDir, relPart);
      const bytes = await fs.readFile(partFull);
      await outHandle.write(bytes);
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
  const stat = await fs.stat(srcMp4Path);
  const jobVaultDir = path.join(vaultDir, "jobs", jobId);
  await fs.mkdir(jobVaultDir, { recursive: true });

  if (stat.size <= MAX_SINGLE_VAULT_FILE_BYTES) {
    const rel = `jobs/${jobId}/video.mp4`;
    await fs.copyFile(srcMp4Path, path.join(vaultDir, rel));
    return [rel];
  }

  // Split > 65 MB video into 60 MB parts so git push succeeds 100% reliably on GitHub!
  const partPaths: string[] = [];
  const inHandle = await fs.open(srcMp4Path, "r");
  try {
    let offset = 0;
    let partIdx = 0;
    const buf = Buffer.allocUnsafe(4 * 1024 * 1024); // 4 MB copy window
    while (offset < stat.size) {
      const partTargetLen = Math.min(VAULT_PART_CHUNK_BYTES, stat.size - offset);
      const rel = `jobs/${jobId}/video.mp4.part${String(partIdx).padStart(3, "0")}`;
      const partFull = path.join(vaultDir, rel);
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

async function pruneAndSaveVaultIndex(
  vaultDir: string,
  index: CloudVaultIndex,
): Promise<void> {
  index.jobs.sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
  const kept = index.jobs.slice(0, MAX_VAULT_JOBS_RETAINED);
  const removed = index.jobs.slice(MAX_VAULT_JOBS_RETAINED);

  for (const oldJob of removed) {
    if (!oldJob.jobId) continue;
    const oldDir = path.join(vaultDir, "jobs", oldJob.jobId);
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

async function main(): Promise<void> {
  const stagingDir = path.resolve(parseArg("staging-dir") || ".cloud-job-staging");
  const vaultDir = path.resolve(parseArg("vault-dir") || ".cloud-renders-vault");
  const explicitJobId = parseArg("job-id");

  const envelopePath = path.join(stagingDir, "job-envelope.json");
  if (!fsSync.existsSync(envelopePath)) {
    throw new Error(`Липсва job-envelope.json в ${stagingDir}`);
  }

  const envelope = JSON.parse(
    await fs.readFile(envelopePath, "utf-8"),
  ) as GitHubCloudJobEnvelope;
  const jobId = explicitJobId || envelope.jobId;
  if (!jobId) {
    throw new Error("Липсва jobId в облачната задача.");
  }

  console.log(
    `[24/7-cloud-render] Стартирам ${envelope.kind} рендер за задача ${jobId} (${envelope.targetFps || 60} FPS)...`,
  );

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), `isauto_ghcloud_${Date.now()}_`));

  try {
    let completedJob: RenderedVideoJob;

    if (envelope.kind === "clip_director") {
      if (!envelope.clipManifest) {
        throw new Error("Липсва clipManifest за видео клип рендер.");
      }

      const uploadedSlots = new Map<string, string>();
      const reassembledDir = path.join(workDir, "input_media");
      for (const slotDesc of envelope.mediaSlots || []) {
        const cleanExt = slotDesc.ext?.startsWith(".") ? slotDesc.ext : `.${slotDesc.ext || "mp4"}`;
        const destFile = path.join(reassembledDir, `${slotDesc.slot}${cleanExt}`);
        console.log(
          `[24/7-cloud-render] Сглобявам ${slotDesc.slot} (${slotDesc.partPaths.length} части, ${Math.round((slotDesc.totalBytes || 0) / (1024 * 1024) * 10) / 10} MB)...`,
        );
        await reassembleSlotParts(stagingDir, slotDesc.partPaths, destFile);
        uploadedSlots.set(slotDesc.slot, destFile);
      }

      const hydratedManifest = {
        ...envelope.clipManifest,
        targetFps: envelope.targetFps === 30 ? (30 as const) : (60 as const),
        // Inject encrypted GitHub Actions Repository Secrets (never stored in Git!)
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
    } else if (envelope.kind === "photo_studio") {
      const payload = envelope.photoStudioPayload;
      if (!payload?.carSnapshot || !payload?.renderRequest) {
        throw new Error("Липсва photoStudioPayload за фото студио рендер.");
      }
      completedJob = await renderCarCommercialVideo(
        payload.carSnapshot,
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
      await fs.copyFile(completedJob.coverFilePath, path.join(vaultDir, coverRelPath));
    }

    const sanitizedJob: RenderedVideoJob = {
      ...completedJob,
      id: jobId,
      fps: completedJob.fps || envelope.targetFps || 60,
      status: "completed",
      progress: 100,
      videoFilePath: undefined,
      coverFilePath: undefined,
      videoUrl: undefined,
      coverUrl: undefined,
      audioUrl: undefined,
      videoParts: videoPartPaths,
      cloudProvider: "github_actions",
      completedAt: Date.now(),
    };

    const record: CloudVaultJobRecord = {
      job: sanitizedJob,
      videoPartPaths,
      coverPath: coverRelPath,
      publishedAt: Date.now(),
    };

    const jobRecordPath = path.join(vaultDir, "jobs", jobId, "job.json");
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

    console.log(
      `[24/7-cloud-render] ✅ Готово! ${jobId} (${sanitizedJob.durationSec}s @ ${sanitizedJob.fps} FPS, ${videoPartPaths.length} част/и) е записано в ${vaultDir}.`,
    );
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    console.error(`[24/7-cloud-render] ❌ Грешка при задача ${jobId}:`, errMsg);
    try {
      const failedRecord: CloudVaultJobRecord = {
        job: {
          id: jobId,
          carId: envelope.clipManifest?.selectedCarId || "cloud_error",
          carTitle: envelope.clipManifest?.customTitle || "IS AUTO Варна",
          carPriceText: "",
          carSignature: `sig_err_${jobId}`,
          sourceUrl: "https://isautovarna.mobile.bg",
          aspectRatio: "9:16",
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
      const failPath = path.join(vaultDir, "jobs", jobId, "job.json");
      await fs.mkdir(path.dirname(failPath), { recursive: true });
      await fs.writeFile(failPath, JSON.stringify(failedRecord, null, 2), "utf-8");
    } catch {}
    process.exitCode = 1;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

main();
