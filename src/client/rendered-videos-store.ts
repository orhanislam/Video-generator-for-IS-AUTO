/**
 * IS AUTO Varna — Disk-Backed IndexedDB Vault for Finished Rendered Videos & Interrupted Render Checkpoints
 *
 * Solves browser close / tab reload / mobile backgrounding during or after video rendering:
 * 1. Persists finished MP4/WebM `Blob` + cover JPEG `Blob` directly on disk in IndexedDB (zero RAM overhead)
 *    for BOTH the Unified Video Clip Renderer (`ClipDirectorView`) and the Listing Photo Studio (`StudioEditorView`).
 * 2. Hydrates fresh `blob:` Object URLs automatically whenever the user reopens the browser so finished videos
 *    never disappear from the Studio player, the top Quick-Access bar, or the "Видеа & Настройки" archive.
 * 3. Records a `PendingRenderCheckpoint` the instant a render starts so if the user completely closes the browser
 *    before 100%, reopening the browser automatically resumes and finishes the video without losing progress.
 */

import type {
  CarSoundConfig,
  ColorGradeConfig,
  VoiceMixConfig,
} from "../shared/clip-director-engine";
import type { RenderedVideoJob, RenderRequest } from "../shared/types";

const DB_NAME = "isauto_rendered_videos_vault_v1";
const DB_VERSION = 1;
const STORE_VIDEOS = "rendered_videos";
const STORE_CHECKPOINTS = "pending_renders";

export const MAX_STORED_VIDEOS = 12;
const MAX_CHECKPOINT_AGE_MS = 12 * 60 * 60 * 1000; // 12 hours
const MAX_AUTO_RESUME_ATTEMPTS = 2;

export type RenderSourceKind = "clip_director" | "photo_studio";

export interface PersistedRenderedVideoRecord {
  id: string;
  source: RenderSourceKind;
  job: RenderedVideoJob;
  videoBlob: Blob;
  coverBlob?: Blob | null;
  posterDataUrl?: string;
  ext: "mp4" | "webm";
  sizeMb: number;
  clipsRenderedCount?: number;
  hadHumanSpeech?: boolean;
  hadCarSound?: boolean;
  hashtags?: string[];
  savedAt: number;
}

export interface HydratedRenderedVideo extends PersistedRenderedVideoRecord {
  videoUrl: string;
  coverUrl?: string;
  job: RenderedVideoJob;
}

export interface PendingClipRenderCheckpoint {
  kind: "clip_director";
  checkpointId: string;
  startedAt: number;
  updatedAt: number;
  lastPct: number;
  lastStage: string;
  resumeAttempts: number;
  selectedCarId: string | null;
  customTitle: string;
  customPriceEur: number;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  voiceoverText: string;
  socialCaption: string;
  hashtags: string[];
  carSoundConfig: CarSoundConfig;
  brandingEnabled: boolean;
  zoneIndicatorEnabled: boolean;
  subtitlesEnabled: boolean;
  outroEnabled: boolean;
}

export interface PendingPhotoRenderCheckpoint {
  kind: "photo_studio";
  checkpointId: string;
  startedAt: number;
  updatedAt: number;
  lastPct: number;
  lastStage: string;
  resumeAttempts: number;
  carTitle: string;
  request: RenderRequest;
}

export type PendingRenderCheckpoint =
  | PendingClipRenderCheckpoint
  | PendingPhotoRenderCheckpoint;

// Reuse created Object URLs across repeated bootstrap/hydration calls within the same tab session
const objectUrlCache = new Map<
  string,
  { videoBlob: Blob; videoUrl: string; coverBlob?: Blob | null; coverUrl?: string }
>();

// Fallback in-process backing store when IndexedDB is unavailable (e.g. restricted private mode or Node tests)
const fallbackVideosStore = new Map<string, PersistedRenderedVideoRecord>();
const fallbackCheckpointStore = new Map<RenderSourceKind, PendingRenderCheckpoint>();

function createOrReuseObjectUrls(rec: PersistedRenderedVideoRecord): {
  videoUrl: string;
  coverUrl?: string;
} {
  const existing = objectUrlCache.get(rec.id);
  if (
    existing &&
    existing.videoBlob === rec.videoBlob &&
    existing.coverBlob === (rec.coverBlob || null)
  ) {
    return { videoUrl: existing.videoUrl, coverUrl: existing.coverUrl };
  }
  if (existing) {
    try {
      if (existing.videoUrl.startsWith("blob:")) URL.revokeObjectURL(existing.videoUrl);
      if (existing.coverUrl?.startsWith("blob:")) URL.revokeObjectURL(existing.coverUrl);
    } catch {}
  }

  let videoUrl = "";
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    videoUrl = URL.createObjectURL(rec.videoBlob);
  } else {
    videoUrl = `memory://video/${rec.id}.${rec.ext}`;
  }

  let coverUrl: string | undefined = rec.posterDataUrl || undefined;
  if (rec.coverBlob && rec.coverBlob.size > 0) {
    if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      coverUrl = URL.createObjectURL(rec.coverBlob);
    } else if (!coverUrl) {
      coverUrl = `memory://cover/${rec.id}.jpg`;
    }
  }

  objectUrlCache.set(rec.id, {
    videoBlob: rec.videoBlob,
    videoUrl,
    coverBlob: rec.coverBlob || null,
    coverUrl,
  });
  return { videoUrl, coverUrl };
}

function revokeCachedObjectUrls(id: string): void {
  const existing = objectUrlCache.get(id);
  if (!existing) return;
  objectUrlCache.delete(id);
  try {
    if (existing.videoUrl.startsWith("blob:")) URL.revokeObjectURL(existing.videoUrl);
    if (existing.coverUrl?.startsWith("blob:")) URL.revokeObjectURL(existing.coverUrl);
  } catch {}
}

function stripTransientBlobUrlsFromJob(job: RenderedVideoJob): RenderedVideoJob {
  return {
    ...job,
    videoUrl: job.videoUrl?.startsWith("blob:") || job.videoUrl?.startsWith("memory://")
      ? undefined
      : job.videoUrl,
    coverUrl: job.coverUrl?.startsWith("blob:") || job.coverUrl?.startsWith("memory://")
      ? undefined
      : job.coverUrl,
  };
}

function openVaultDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_VIDEOS)) {
          db.createObjectStore(STORE_VIDEOS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_CHECKPOINTS)) {
          db.createObjectStore(STORE_CHECKPOINTS);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readAllRawRecordsFromDb(db: IDBDatabase): Promise<PersistedRenderedVideoRecord[]> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_VIDEOS, "readonly");
      const req = tx.objectStore(STORE_VIDEOS).getAll();
      req.onsuccess = () => {
        const list = Array.isArray(req.result)
          ? (req.result as PersistedRenderedVideoRecord[])
          : [];
        list.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
        resolve(list);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

function deleteRecordInDb(db: IDBDatabase, id: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_VIDEOS, "readwrite");
      tx.objectStore(STORE_VIDEOS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function putRecordInDb(db: IDBDatabase, record: PersistedRenderedVideoRecord): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_VIDEOS, "readwrite");
      tx.objectStore(STORE_VIDEOS).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function hydrateVideoRecord(rec: PersistedRenderedVideoRecord): HydratedRenderedVideo {
  const { videoUrl, coverUrl } = createOrReuseObjectUrls(rec);
  const hydratedJob: RenderedVideoJob = {
    ...rec.job,
    status: "completed",
    progress: 100,
    stageMessage: "Готово!",
    videoUrl,
    videoMimeType:
      rec.job.videoMimeType ||
      rec.videoBlob.type ||
      (rec.ext === "webm" ? "video/webm" : "video/mp4"),
    coverUrl: coverUrl || rec.job.coverUrl,
  };
  return {
    ...rec,
    videoUrl,
    coverUrl,
    job: hydratedJob,
  };
}

/**
 * Saves a finished rendered video Blob + cover Blob + metadata to IndexedDB disk storage.
 * Automatically evicts older videos beyond `MAX_STORED_VIDEOS` (or on tight mobile storage quota).
 */
export async function saveRenderedVideoToVault(params: {
  source: RenderSourceKind;
  job: RenderedVideoJob;
  videoBlob: Blob;
  coverBlob?: Blob | null;
  posterDataUrl?: string;
  ext?: "mp4" | "webm";
  clipsRenderedCount?: number;
  hadHumanSpeech?: boolean;
  hadCarSound?: boolean;
  hashtags?: string[];
}): Promise<HydratedRenderedVideo> {
  const ext: "mp4" | "webm" =
    params.ext ||
    (params.videoBlob.type.includes("webm") || params.job.videoMimeType?.includes("webm")
      ? "webm"
      : "mp4");
  const sizeMb = Math.round((params.videoBlob.size / (1024 * 1024)) * 10) / 10;

  const record: PersistedRenderedVideoRecord = {
    id: params.job.id,
    source: params.source,
    job: stripTransientBlobUrlsFromJob(params.job),
    videoBlob: params.videoBlob,
    coverBlob: params.coverBlob || null,
    posterDataUrl: params.posterDataUrl,
    ext,
    sizeMb,
    clipsRenderedCount: params.clipsRenderedCount,
    hadHumanSpeech: params.hadHumanSpeech,
    hadCarSound: params.hadCarSound,
    hashtags: params.hashtags,
    savedAt: params.job.completedAt || Date.now(),
  };

  fallbackVideosStore.set(record.id, record);
  if (fallbackVideosStore.size > MAX_STORED_VIDEOS) {
    const sortedFallback = Array.from(fallbackVideosStore.values()).sort(
      (a, b) => b.savedAt - a.savedAt,
    );
    for (const old of sortedFallback.slice(MAX_STORED_VIDEOS)) {
      fallbackVideosStore.delete(old.id);
    }
  }

  const db = await openVaultDb();
  if (db) {
    try {
      const existing = await readAllRawRecordsFromDb(db);
      // Trim excess older entries before writing
      const others = existing.filter((r) => r.id !== record.id);
      if (others.length >= MAX_STORED_VIDEOS) {
        for (const old of others.slice(MAX_STORED_VIDEOS - 1)) {
          revokeCachedObjectUrls(old.id);
          fallbackVideosStore.delete(old.id);
          await deleteRecordInDb(db, old.id);
        }
      }

      let wrote = await putRecordInDb(db, record);
      if (!wrote) {
        // Quota tight on device: progressively evict oldest videos until write succeeds
        const remainingOldestFirst = others
          .slice(0, MAX_STORED_VIDEOS - 1)
          .sort((a, b) => a.savedAt - b.savedAt);
        for (const victim of remainingOldestFirst) {
          revokeCachedObjectUrls(victim.id);
          fallbackVideosStore.delete(victim.id);
          await deleteRecordInDb(db, victim.id);
          wrote = await putRecordInDb(db, record);
          if (wrote) break;
        }
      }
    } finally {
      db.close();
    }
  }

  return hydrateVideoRecord(record);
}

/**
 * Loads all persisted rendered videos from IndexedDB (sorted newest first) with fresh playable `blob:` URLs.
 */
export async function loadPersistedRenderedVideos(): Promise<HydratedRenderedVideo[]> {
  const db = await openVaultDb();
  let records: PersistedRenderedVideoRecord[] = [];
  if (db) {
    try {
      records = await readAllRawRecordsFromDb(db);
    } finally {
      db.close();
    }
  }

  // Merge any in-process records that might not be in IDB (e.g. private browsing / tests)
  const byId = new Map<string, PersistedRenderedVideoRecord>();
  for (const r of records) {
    if (r?.id && r?.videoBlob) byId.set(r.id, r);
  }
  for (const [id, r] of fallbackVideosStore.entries()) {
    if (!byId.has(id) && r?.videoBlob) byId.set(id, r);
  }

  return Array.from(byId.values())
    .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
    .map(hydrateVideoRecord);
}

export async function getPersistedRenderedVideoById(
  jobId: string,
): Promise<HydratedRenderedVideo | null> {
  const all = await loadPersistedRenderedVideos();
  return all.find((v) => v.id === jobId) || null;
}

export async function getLatestPersistedClipDirectorVideo(): Promise<HydratedRenderedVideo | null> {
  const all = await loadPersistedRenderedVideos();
  return all.find((v) => v.source === "clip_director") || null;
}

export async function deletePersistedRenderedVideo(jobId: string): Promise<void> {
  fallbackVideosStore.delete(jobId);
  revokeCachedObjectUrls(jobId);
  const db = await openVaultDb();
  if (!db) return;
  try {
    await deleteRecordInDb(db, jobId);
  } finally {
    db.close();
  }
}

/**
 * Merges persisted IndexedDB video blobs (`videoUrl`, `coverUrl`) into a list of `RenderedVideoJob`s,
 * AND includes any persisted videos (e.g. from `ClipDirectorView`) that were not yet in `localStorage` jobs.
 */
export async function mergeJobsWithPersistedVault(
  rawJobs: RenderedVideoJob[],
): Promise<RenderedVideoJob[]> {
  const persisted = await loadPersistedRenderedVideos();
  const persistedById = new Map(persisted.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const merged: RenderedVideoJob[] = [];

  for (const j of rawJobs) {
    seen.add(j.id);
    const hit = persistedById.get(j.id);
    if (hit) {
      merged.push({
        ...j,
        ...hit.job,
        uploadPostPublished: j.uploadPostPublished ?? hit.job.uploadPostPublished,
        uploadPostRequestId: j.uploadPostRequestId ?? hit.job.uploadPostRequestId,
      });
    } else if (j.videoUrl?.startsWith("blob:")) {
      merged.push({
        ...j,
        videoUrl: undefined,
        coverUrl: j.coverUrl?.startsWith("blob:") ? undefined : j.coverUrl,
      });
    } else {
      merged.push(j);
    }
  }

  for (const p of persisted) {
    if (!seen.has(p.id)) {
      merged.push(p.job);
    }
  }

  merged.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return merged;
}

// ============================================================================
// PENDING RENDER CHECKPOINTS (FOR AUTOMATIC RESUME AFTER BROWSER CLOSE)
// ============================================================================

export async function savePendingRenderCheckpoint(
  checkpoint: PendingRenderCheckpoint,
): Promise<void> {
  fallbackCheckpointStore.set(checkpoint.kind, checkpoint);
  const db = await openVaultDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_CHECKPOINTS, "readwrite");
      tx.objectStore(STORE_CHECKPOINTS).put(checkpoint, checkpoint.kind);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  } finally {
    db.close();
  }
}

export async function updatePendingRenderCheckpointProgress(
  kind: RenderSourceKind,
  pct: number,
  stage: string,
): Promise<void> {
  const existing = await loadPendingRenderCheckpoint(kind, { incrementAttempt: false });
  if (!existing) return;
  const updated: PendingRenderCheckpoint = {
    ...existing,
    updatedAt: Date.now(),
    lastPct: pct,
    lastStage: stage,
  };
  await savePendingRenderCheckpoint(updated);
}

export async function clearPendingRenderCheckpoint(kind: RenderSourceKind): Promise<void> {
  fallbackCheckpointStore.delete(kind);
  const db = await openVaultDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_CHECKPOINTS, "readwrite");
      tx.objectStore(STORE_CHECKPOINTS).delete(kind);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  } finally {
    db.close();
  }
}

export async function loadPendingRenderCheckpoint<K extends RenderSourceKind>(
  kind: K,
  opts?: { incrementAttempt?: boolean },
): Promise<
  | (K extends "clip_director" ? PendingClipRenderCheckpoint : PendingPhotoRenderCheckpoint)
  | null
> {
  const db = await openVaultDb();
  let raw: PendingRenderCheckpoint | undefined;
  if (db) {
    try {
      raw = await new Promise<PendingRenderCheckpoint | undefined>((resolve) => {
        const tx = db.transaction(STORE_CHECKPOINTS, "readonly");
        const req = tx.objectStore(STORE_CHECKPOINTS).get(kind);
        req.onsuccess = () => resolve(req.result as PendingRenderCheckpoint | undefined);
        req.onerror = () => resolve(undefined);
      });
    } finally {
      db.close();
    }
  }
  if (!raw) {
    raw = fallbackCheckpointStore.get(kind);
  }
  if (!raw || raw.kind !== kind) return null;

  if (!raw.startedAt || Date.now() - raw.startedAt > MAX_CHECKPOINT_AGE_MS) {
    await clearPendingRenderCheckpoint(kind);
    return null;
  }

  if (opts?.incrementAttempt) {
    const nextAttempts = (raw.resumeAttempts || 0) + 1;
    if (nextAttempts > MAX_AUTO_RESUME_ATTEMPTS) {
      // Exceeded safe automatic retry count — return record with exceeded attempts so UI can offer manual 1-click resume
      return { ...raw, resumeAttempts: nextAttempts } as any;
    }
    const bumped: PendingRenderCheckpoint = {
      ...raw,
      resumeAttempts: nextAttempts,
      updatedAt: Date.now(),
    };
    await savePendingRenderCheckpoint(bumped);
    return bumped as any;
  }

  return raw as any;
}

export function canAutoResumeCheckpoint(cp: PendingRenderCheckpoint): boolean {
  return (cp.resumeAttempts || 0) <= MAX_AUTO_RESUME_ATTEMPTS;
}

/**
 * Test-only helper to simulate closing and reopening the browser (clears in-memory Object URL caches
 * while optionally keeping or resetting fallback simulated storage).
 */
export function __resetInMemoryObjectUrlCacheForTests(clearDiskFallback = false): void {
  for (const id of Array.from(objectUrlCache.keys())) {
    revokeCachedObjectUrls(id);
  }
  if (clearDiskFallback) {
    fallbackVideosStore.clear();
    fallbackCheckpointStore.clear();
  }
}
