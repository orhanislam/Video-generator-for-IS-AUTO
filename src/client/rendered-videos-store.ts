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

import type { ProEditConfig } from "../shared/cinema-pro-fx";
import type {
  CarSoundConfig,
  ClipBackgroundAudioConfig,
  ColorGradeConfig,
  VoiceMixConfig,
  DirectorShotPlanRow,
} from "../shared/clip-director-engine";
import type { RenderedVideoJob, RenderRequest } from "../shared/types";

import type { SanitizedVideoChunk } from "../shared/webcodecs-audio-mux-guard";

const DB_NAME = "isauto_rendered_videos_vault_v1";
const DB_VERSION = 2;
const STORE_VIDEOS = "rendered_videos";
const STORE_CHECKPOINTS = "pending_renders";
const STORE_ENCODED_SEGMENTS = "pending_render_segments";

export const MAX_STORED_VIDEOS = 12;
export const CURRENT_MUX_ENGINE_VERSION = 2;
const MAX_CHECKPOINT_AGE_MS = 12 * 60 * 60 * 1000; // 12 hours
const MAX_AUTO_RESUME_ATTEMPTS = 2;

export type RenderSourceKind = "clip_director" | "photo_studio";

export interface PersistedRenderedVideoRecord {
  id: string;
  source: RenderSourceKind;
  job: RenderedVideoJob;
  videoBlob: Blob;
  coverBlob?: Blob | null;
  /**
   * Raw MP4/WebM ArrayBuffer persisted in IndexedDB so iOS Safari / SFSafariViewController / WKWebView
   * never hits detached IDB external-blob handles ("WebKitBlobResource error 1.").
   */
  videoBytes?: ArrayBuffer;
  videoByteLength?: number;
  videoMimeType?: string;
  coverBytes?: ArrayBuffer | null;
  coverByteLength?: number;
  coverMimeType?: string;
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
  muxEngineVersion?: number;
  startedAt: number;
  updatedAt: number;
  lastPct: number;
  lastStage: string;
  resumeAttempts: number;
  cloudJobId?: string;
  cloudServerUrl?: string;
  selectedCarId: string | null;
  customTitle: string;
  customPriceEur: number;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  voiceoverText: string;
  shotPlan?: DirectorShotPlanRow[];
  socialCaption: string;
  hashtags: string[];
  carSoundConfig: CarSoundConfig;
  backgroundAudioConfig?: ClipBackgroundAudioConfig;
  brandingEnabled: boolean;
  zoneIndicatorEnabled: boolean;
  subtitlesEnabled: boolean;
  outroEnabled: boolean;
  speedRampsEnabled?: boolean;
  proEdit?: ProEditConfig;
  targetFps?: 30 | 60;
}

export interface PendingPhotoRenderCheckpoint {
  kind: "photo_studio";
  checkpointId: string;
  muxEngineVersion?: number;
  startedAt: number;
  updatedAt: number;
  lastPct: number;
  lastStage: string;
  resumeAttempts: number;
  cloudJobId?: string;
  cloudServerUrl?: string;
  carTitle: string;
  request: RenderRequest;
}

export type PendingRenderCheckpoint =
  | PendingClipRenderCheckpoint
  | PendingPhotoRenderCheckpoint;

export interface PersistedEncodedVideoChunk {
  data: ArrayBuffer;
  type: "key" | "delta";
  timestampUs: number;
  rawPresentationTimestampUs?: number;
  durationUs: number;
}

export interface PersistedEncodedSegmentRecord {
  id: string;
  checkpointId: string;
  muxEngineVersion?: number;
  segmentOrder: number;
  startFrame: number;
  endFrameExclusive: number;
  totalFrames: number;
  codec: string;
  avcCDescription?: ArrayBuffer;
  coverBytes?: ArrayBuffer;
  chunks: PersistedEncodedVideoChunk[];
  savedAt: number;
}

export interface HydratedEncodedSegmentsProgress {
  nextStartFrame: number;
  completedSegmentsCount: number;
  avcCDescription: Uint8Array;
  coverBlob?: Blob;
  chunks: SanitizedVideoChunk[];
}

interface CachedObjectUrlEntry {
  savedAt: number;
  videoByteLength: number;
  coverByteLength: number;
  videoBlob: Blob;
  videoUrl: string;
  coverBlob: Blob | null;
  coverUrl?: string;
}

// Reuse created Object URLs & RAM-backed Blobs across repeated bootstrap/hydration calls within the same tab session.
// Keying stability by (savedAt, videoByteLength, coverByteLength) rather than JS Blob reference identity (`===`)
// prevents IndexedDB structured-clone `getAll()` calls from revoking active `blob:` URLs still bound to React UI!
const objectUrlCache = new Map<string, CachedObjectUrlEntry>();
// Track cover-only Object URLs for RAM-trimmed records (`videoBlob.size === 0 && expectedVideoSize > 0`)
// so repeated list scans reuse them and evictions/clears revoke them cleanly.
const trimmedCoverUrlCache = new Map<string, { savedAt: number; byteLength: number; url: string }>();

// Fallback in-process backing store when IndexedDB is unavailable (e.g. restricted private mode or Node tests)
const fallbackVideosStore = new Map<string, PersistedRenderedVideoRecord>();
const fallbackCheckpointStore = new Map<RenderSourceKind, PendingRenderCheckpoint>();
const fallbackEncodedSegmentsStore = new Map<string, PersistedEncodedSegmentRecord>();

export function cleanMediaMimeType(
  rawMime: string | undefined,
  ext: "mp4" | "webm" | "jpg",
): string {
  if (ext === "jpg") return "image/jpeg";
  if (ext === "webm" || rawMime?.toLowerCase().includes("webm")) return "video/webm";
  return "video/mp4";
}

async function blobToArrayBufferSafe(
  blob?: Blob | null,
  timeoutMs = 8000,
): Promise<ArrayBuffer | null> {
  if (!blob || blob.size <= 0) return null;
  try {
    if (typeof blob.arrayBuffer === "function") {
      const ab = await new Promise<ArrayBuffer | null>((resolve) => {
        let settled = false;
        const tid = globalThis.setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve(null);
          }
        }, timeoutMs);
        blob.arrayBuffer().then(
          (res) => {
            if (!settled) {
              settled = true;
              globalThis.clearTimeout(tid);
              resolve(res);
            }
          },
          () => {
            if (!settled) {
              settled = true;
              globalThis.clearTimeout(tid);
              resolve(null);
            }
          },
        );
      });
      if (ab) return ab;
    }
  } catch {}
  if (typeof FileReader !== "undefined") {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val: ArrayBuffer | null) => {
        if (!settled) {
          settled = true;
          globalThis.clearTimeout(tid);
          resolve(val);
        }
      };
      const tid = globalThis.setTimeout(() => done(null), timeoutMs);
      try {
        const reader = new FileReader();
        reader.onload = () =>
          done(reader.result instanceof ArrayBuffer ? reader.result : null);
        reader.onerror = () => done(null);
        reader.onabort = () => done(null);
        reader.readAsArrayBuffer(blob);
      } catch {
        done(null);
      }
    });
  }
  return null;
}

function scheduleSafeUrlRevoke(url: string | undefined, immediate = false): void {
  if (!url || !url.startsWith("blob:")) return;
  if (immediate) {
    try {
      URL.revokeObjectURL(url);
    } catch {}
    return;
  }
  // Delay revocation by 90s so any in-flight iOS/Safari download sheet or <video> player finishes cleanly
  const timer = setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {}
  }, 90_000);
  (timer as any)?.unref?.();
}

function resolveRecordBlobsAndUrls(raw: PersistedRenderedVideoRecord): {
  videoBlob: Blob;
  coverBlob: Blob | null;
  videoUrl: string;
  coverUrl?: string;
} {
  const ext: "mp4" | "webm" =
    raw.ext ||
    (raw.videoMimeType?.includes("webm") ||
    raw.videoBlob?.type?.includes("webm") ||
    raw.job?.videoMimeType?.includes("webm")
      ? "webm"
      : "mp4");
  const cleanVideoMime = cleanMediaMimeType(
    raw.videoMimeType || raw.videoBlob?.type || raw.job?.videoMimeType,
    ext,
  );
  const expectedVideoSize =
    raw.videoByteLength ??
    raw.videoBytes?.byteLength ??
    raw.videoBlob?.size ??
    0;
  const expectedCoverSize =
    raw.coverByteLength ??
    raw.coverBytes?.byteLength ??
    raw.coverBlob?.size ??
    0;

  const existing = objectUrlCache.get(raw.id);
  if (
    existing &&
    existing.savedAt === (raw.savedAt || 0) &&
    existing.videoByteLength === expectedVideoSize &&
    existing.coverByteLength === expectedCoverSize &&
    existing.videoUrl
  ) {
    return {
      videoBlob: existing.videoBlob,
      coverBlob: existing.coverBlob,
      videoUrl: existing.videoUrl,
      coverUrl: existing.coverUrl,
    };
  }

  // Prefer live RAM-backed Blob from fallbackVideosStore or materialize a pure RAM Blob from ArrayBuffer
  const inRam = fallbackVideosStore.get(raw.id);
  let videoBlob: Blob;
  if (
    inRam?.videoBlob &&
    inRam.savedAt === raw.savedAt &&
    inRam.videoBlob.size === expectedVideoSize
  ) {
    videoBlob = inRam.videoBlob;
  } else if (raw.videoBytes && raw.videoBytes.byteLength > 0) {
    videoBlob = new Blob([raw.videoBytes], { type: cleanVideoMime });
  } else if (raw.videoBlob && raw.videoBlob.size > 0) {
    videoBlob = raw.videoBlob;
  } else {
    videoBlob = new Blob([], { type: cleanVideoMime });
  }

  let coverBlob: Blob | null = null;
  if (
    inRam?.coverBlob &&
    inRam.savedAt === raw.savedAt &&
    inRam.coverBlob.size === expectedCoverSize
  ) {
    coverBlob = inRam.coverBlob;
  } else if (raw.coverBytes && raw.coverBytes.byteLength > 0) {
    coverBlob = new Blob([raw.coverBytes], { type: "image/jpeg" });
  } else if (raw.coverBlob && raw.coverBlob.size > 0) {
    coverBlob = raw.coverBlob;
  }

  // On mobile Safari, older records (>2 newest) are intentionally RAM-trimmed during list scans
  // while remaining safely on disk in IndexedDB (`expectedVideoSize > 0`, `videoBlob.size === 0`).
  // Never replace a live cached blob or cache a broken 0-byte blob URL — hydrate on demand via getPersistedRenderedVideoById!
  if (videoBlob.size === 0 && expectedVideoSize > 0) {
    if (existing && existing.videoBlob.size > 0 && existing.videoUrl) {
      let resolvedCoverUrl = existing.coverUrl;
      if (!resolvedCoverUrl && coverBlob && coverBlob.size > 0) {
        resolvedCoverUrl =
          typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
            ? URL.createObjectURL(coverBlob)
            : `memory://cover/${raw.id}.jpg`;
        existing.coverBlob = coverBlob;
        existing.coverUrl = resolvedCoverUrl;
        existing.coverByteLength = coverBlob.size;
      }
      return {
        videoBlob: existing.videoBlob,
        coverBlob: existing.coverBlob || coverBlob,
        videoUrl: existing.videoUrl,
        coverUrl: resolvedCoverUrl || raw.posterDataUrl || undefined,
      };
    }

    let coverUrl: string | undefined = raw.posterDataUrl || undefined;
    if (coverBlob && coverBlob.size > 0) {
      const cachedTrimmed = trimmedCoverUrlCache.get(raw.id);
      if (
        cachedTrimmed &&
        cachedTrimmed.savedAt === (raw.savedAt || 0) &&
        cachedTrimmed.byteLength === coverBlob.size
      ) {
        coverUrl = cachedTrimmed.url;
      } else {
        if (cachedTrimmed) {
          scheduleSafeUrlRevoke(cachedTrimmed.url, false);
        }
        if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
          coverUrl = URL.createObjectURL(coverBlob);
          trimmedCoverUrlCache.set(raw.id, {
            savedAt: raw.savedAt || 0,
            byteLength: coverBlob.size,
            url: coverUrl,
          });
        } else if (!coverUrl) {
          coverUrl = `memory://cover/${raw.id}.jpg`;
        }
      }
    }
    return {
      videoBlob,
      coverBlob,
      videoUrl: "",
      coverUrl,
    };
  }

  let coverUrl: string | undefined = raw.posterDataUrl || undefined;
  if (coverBlob && coverBlob.size > 0) {
    if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      coverUrl = URL.createObjectURL(coverBlob);
    } else if (!coverUrl) {
      coverUrl = `memory://cover/${raw.id}.jpg`;
    }
  }

  if (existing) {
    scheduleSafeUrlRevoke(existing.videoUrl, false);
    scheduleSafeUrlRevoke(existing.coverUrl, false);
  }
  const staleTrimmedCover = trimmedCoverUrlCache.get(raw.id);
  if (staleTrimmedCover) {
    trimmedCoverUrlCache.delete(raw.id);
    scheduleSafeUrlRevoke(staleTrimmedCover.url, false);
  }

  let videoUrl = "";
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    videoUrl = URL.createObjectURL(videoBlob);
  } else {
    videoUrl = `memory://video/${raw.id}.${ext}`;
  }

  objectUrlCache.set(raw.id, {
    savedAt: raw.savedAt || 0,
    videoByteLength: videoBlob.size,
    coverByteLength: coverBlob?.size || 0,
    videoBlob,
    videoUrl,
    coverBlob,
    coverUrl,
  });

  return { videoBlob, coverBlob, videoUrl, coverUrl };
}

function revokeCachedObjectUrls(id: string, immediate = false): void {
  const existing = objectUrlCache.get(id);
  if (existing) {
    objectUrlCache.delete(id);
    scheduleSafeUrlRevoke(existing.videoUrl, immediate);
    scheduleSafeUrlRevoke(existing.coverUrl, immediate);
  }
  const trimmedCover = trimmedCoverUrlCache.get(id);
  if (trimmedCover) {
    trimmedCoverUrlCache.delete(id);
    scheduleSafeUrlRevoke(trimmedCover.url, immediate);
  }
}

function revokeAllCachedObjectUrls(immediate = false): void {
  for (const id of Array.from(objectUrlCache.keys())) {
    revokeCachedObjectUrls(id, immediate);
  }
  for (const id of Array.from(trimmedCoverUrlCache.keys())) {
    revokeCachedObjectUrls(id, immediate);
  }
}

/**
 * Synchronous 0ms RAM-backed video Blob lookup by job ID.
 * Crucial on iOS Safari / SFSafariViewController so `navigator.share({ files })` runs inside
 * the user's synchronous tap gesture without losing transient user activation!
 */
export function getCachedLiveVideoBlob(jobId?: string | null): Blob | null {
  if (!jobId) return null;
  const cached = objectUrlCache.get(jobId);
  if (cached?.videoBlob && cached.videoBlob.size > 0) return cached.videoBlob;
  const fb = fallbackVideosStore.get(jobId);
  if (fb?.videoBlob && fb.videoBlob.size > 0) return fb.videoBlob;
  if (fb?.videoBytes && fb.videoBytes.byteLength > 0) {
    return new Blob([fb.videoBytes], {
      type: cleanMediaMimeType(fb.videoMimeType, fb.ext || "mp4"),
    });
  }
  return null;
}

export function getCachedLiveCoverBlob(jobId?: string | null): Blob | null {
  if (!jobId) return null;
  const cached = objectUrlCache.get(jobId);
  if (cached?.coverBlob && cached.coverBlob.size > 0) return cached.coverBlob;
  const fb = fallbackVideosStore.get(jobId);
  if (fb?.coverBlob && fb.coverBlob.size > 0) return fb.coverBlob;
  if (fb?.coverBytes && fb.coverBytes.byteLength > 0) {
    return new Blob([fb.coverBytes], { type: "image/jpeg" });
  }
  return null;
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

function openVaultDb(timeoutMs = 3500): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) {
        if (db) {
          try {
            db.close();
          } catch {}
        }
        return;
      }
      settled = true;
      globalThis.clearTimeout(tid);
      resolve(db);
    };
    const tid = globalThis.setTimeout(() => finish(null), timeoutMs);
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
        if (!db.objectStoreNames.contains(STORE_ENCODED_SEGMENTS)) {
          db.createObjectStore(STORE_ENCODED_SEGMENTS, { keyPath: "id" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        try {
          db.onversionchange = () => {
            try {
              db.close();
            } catch {}
          };
        } catch {}
        finish(db);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

function isCompactMobileRamBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true;
  const maxTouch = Number((navigator as any).maxTouchPoints || 0);
  if (maxTouch > 1 && /Mac/i.test(ua)) return true;
  return false;
}

function readSingleRawRecordFromDb(
  db: IDBDatabase,
  id: string,
  timeoutMs = 4500,
): Promise<PersistedRenderedVideoRecord | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (rec: PersistedRenderedVideoRecord | null) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(tid);
      resolve(rec);
    };
    const tid = globalThis.setTimeout(() => finish(null), timeoutMs);
    try {
      const tx = db.transaction(STORE_VIDEOS, "readonly");
      tx.onabort = () => finish(null);
      tx.onerror = () => finish(null);
      const req = tx.objectStore(STORE_VIDEOS).get(id);
      req.onsuccess = () => {
        finish((req.result as PersistedRenderedVideoRecord | undefined) || null);
      };
      req.onerror = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

function readAllRawRecordsFromDb(
  db: IDBDatabase,
  timeoutMs = 5000,
): Promise<PersistedRenderedVideoRecord[]> {
  const mobileCap = isCompactMobileRamBrowser();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (list: PersistedRenderedVideoRecord[]) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(tid);
      resolve(list);
    };
    const tid = globalThis.setTimeout(() => finish([]), timeoutMs);
    try {
      const tx = db.transaction(STORE_VIDEOS, "readonly");
      tx.onabort = () => finish([]);
      tx.onerror = () => finish([]);
      const store = tx.objectStore(STORE_VIDEOS);

      if (!mobileCap) {
        const req = store.getAll();
        req.onsuccess = () => {
          const list = Array.isArray(req.result)
            ? (req.result as PersistedRenderedVideoRecord[])
            : [];
          list.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
          finish(list);
        };
        req.onerror = () => finish([]);
        return;
      }

      // On iOS/mobile Safari, stream one record at a time via cursor and keep at most the
      // 2 newest video binary buffers in RAM (older records stay safely on disk in IndexedDB
      // and hydrate on-demand via readSingleRawRecordFromDb when opened/downloaded).
      const list: PersistedRenderedVideoRecord[] = [];
      const curReq = store.openCursor();
      curReq.onsuccess = () => {
        const cursor = curReq.result;
        if (!cursor) {
          list.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
          // Release heavy ArrayBuffers on older mobile records beyond the 2 newest
          for (let i = 2; i < list.length; i++) {
            const old = list[i];
            list[i] = {
              ...old,
              videoBytes: undefined,
              videoBlob: new Blob([], { type: cleanMediaMimeType(old.videoMimeType, old.ext) }),
            };
          }
          finish(list);
          return;
        }
        const rec = cursor.value as PersistedRenderedVideoRecord | undefined;
        if (rec?.id) {
          // Keep payload while collecting, then trim older ArrayBuffers once sorted
          // If already holding > 4 heavy items during cursor scan, evict oldest immediately to stay low-RAM
          list.push(rec);
          if (list.length > 4) {
            list.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
            for (let i = 2; i < list.length; i++) {
              if (list[i].videoBytes) {
                list[i] = {
                  ...list[i],
                  videoBytes: undefined,
                  videoBlob: new Blob([], {
                    type: cleanMediaMimeType(list[i].videoMimeType, list[i].ext),
                  }),
                };
              }
            }
          }
        }
        cursor.continue();
      };
      curReq.onerror = () => finish(list);
    } catch {
      finish([]);
    }
  });
}

function deleteRecordInDb(db: IDBDatabase, id: string, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(tid);
      resolve();
    };
    const tid = globalThis.setTimeout(finish, timeoutMs);
    try {
      const tx = db.transaction(STORE_VIDEOS, "readwrite");
      tx.objectStore(STORE_VIDEOS).delete(id);
      tx.oncomplete = finish;
      tx.onerror = finish;
      tx.onabort = finish;
    } catch {
      finish();
    }
  });
}

function putRecordInDb(
  db: IDBDatabase,
  record: Omit<PersistedRenderedVideoRecord, "videoBlob"> & { videoBlob?: Blob },
  timeoutMs = 8000,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(tid);
      resolve(ok);
    };
    const tid = globalThis.setTimeout(() => finish(false), timeoutMs);
    try {
      const tx = db.transaction(STORE_VIDEOS, "readwrite");
      const req = tx.objectStore(STORE_VIDEOS).put(record);
      req.onerror = () => finish(false);
      tx.oncomplete = () => finish(true);
      tx.onerror = () => finish(false);
      tx.onabort = () => finish(false);
    } catch {
      finish(false);
    }
  });
}

function hydrateVideoRecord(rec: PersistedRenderedVideoRecord): HydratedRenderedVideo {
  const { videoBlob, coverBlob, videoUrl, coverUrl } = resolveRecordBlobsAndUrls(rec);
  const cleanVideoMime = cleanMediaMimeType(
    rec.videoMimeType || rec.job.videoMimeType || videoBlob.type,
    rec.ext,
  );
  const fallbackServerVideoUrl =
    rec.job.videoUrl && !rec.job.videoUrl.startsWith("blob:") ? rec.job.videoUrl : undefined;
  const hydratedJob: RenderedVideoJob = {
    ...rec.job,
    status: "completed",
    progress: 100,
    stageMessage: "Готово!",
    videoUrl: videoUrl || fallbackServerVideoUrl,
    videoMimeType: cleanVideoMime,
    coverUrl: coverUrl || rec.job.coverUrl,
  };
  return {
    ...rec,
    videoBlob,
    coverBlob,
    videoMimeType: cleanVideoMime,
    videoUrl,
    coverUrl,
    job: hydratedJob,
  };
}

/**
 * Saves a finished rendered video + cover + metadata to IndexedDB disk storage using raw ArrayBuffer bytes
 * (eliminating iOS WebKit's `WebKitBlobResource error 1` on IDB-stored Blobs).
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
  const cleanVideoMime = cleanMediaMimeType(
    params.videoBlob.type || params.job.videoMimeType,
    ext,
  );

  // Extract pure ArrayBuffer bytes so IndexedDB never stores fragile WebKit Blob handles
  // and so our live RAM Blob has a clean standard MIME ("video/mp4" or "video/webm").
  const videoBytes = await blobToArrayBufferSafe(params.videoBlob);
  const pureRamVideoBlob = videoBytes
    ? new Blob([videoBytes], { type: cleanVideoMime })
    : params.videoBlob;

  const coverBytes =
    params.coverBlob && params.coverBlob.size > 0
      ? await blobToArrayBufferSafe(params.coverBlob)
      : null;
  const pureRamCoverBlob = coverBytes
    ? new Blob([coverBytes], { type: "image/jpeg" })
    : params.coverBlob || null;

  const sizeMb = Math.round((pureRamVideoBlob.size / (1024 * 1024)) * 10) / 10;
  const savedAt = params.job.completedAt || Date.now();

  const memoryRecord: PersistedRenderedVideoRecord = {
    id: params.job.id,
    source: params.source,
    job: stripTransientBlobUrlsFromJob({
      ...params.job,
      videoMimeType: cleanVideoMime,
    }),
    videoBlob: pureRamVideoBlob,
    coverBlob: pureRamCoverBlob,
    videoBytes: videoBytes || undefined,
    videoByteLength: pureRamVideoBlob.size,
    videoMimeType: cleanVideoMime,
    coverBytes,
    coverByteLength: pureRamCoverBlob?.size || 0,
    coverMimeType: pureRamCoverBlob ? "image/jpeg" : undefined,
    posterDataUrl: params.posterDataUrl,
    ext,
    sizeMb,
    clipsRenderedCount: params.clipsRenderedCount,
    hadHumanSpeech: params.hadHumanSpeech,
    hadCarSound: params.hadCarSound,
    hashtags: params.hashtags,
    savedAt,
  };

  fallbackVideosStore.set(memoryRecord.id, memoryRecord);
  if (fallbackVideosStore.size > MAX_STORED_VIDEOS) {
    const sortedFallback = Array.from(fallbackVideosStore.values()).sort(
      (a, b) => b.savedAt - a.savedAt,
    );
    for (const old of sortedFallback.slice(MAX_STORED_VIDEOS)) {
      revokeCachedObjectUrls(old.id, false);
      fallbackVideosStore.delete(old.id);
    }
  }

  // Persist raw ArrayBuffer payload into IndexedDB (omit Blob wrapper when ArrayBuffer succeeded)
  const idbRecord: Omit<PersistedRenderedVideoRecord, "videoBlob"> & { videoBlob?: Blob } =
    videoBytes
      ? {
          ...memoryRecord,
          videoBlob: undefined,
          coverBlob: coverBytes ? undefined : memoryRecord.coverBlob,
        }
      : memoryRecord;

  const db = await openVaultDb();
  if (db) {
    try {
      const existing = await readAllRawRecordsFromDb(db);
      // Trim excess older entries before writing
      const others = existing.filter((r) => r.id !== memoryRecord.id);
      if (others.length >= MAX_STORED_VIDEOS) {
        for (const old of others.slice(MAX_STORED_VIDEOS - 1)) {
          revokeCachedObjectUrls(old.id, false);
          fallbackVideosStore.delete(old.id);
          await deleteRecordInDb(db, old.id);
        }
      }

      let wrote = await putRecordInDb(db, idbRecord);
      if (!wrote) {
        // Quota tight on device: progressively evict oldest videos until write succeeds
        const remainingOldestFirst = others
          .slice(0, MAX_STORED_VIDEOS - 1)
          .sort((a, b) => a.savedAt - b.savedAt);
        for (const victim of remainingOldestFirst) {
          revokeCachedObjectUrls(victim.id, false);
          fallbackVideosStore.delete(victim.id);
          await deleteRecordInDb(db, victim.id);
          wrote = await putRecordInDb(db, idbRecord);
          if (wrote) break;
        }
      }
    } finally {
      db.close();
    }
  }

  return hydrateVideoRecord(memoryRecord);
}

let inFlightLoadPersistedPromise: Promise<HydratedRenderedVideo[]> | null = null;

/**
 * Loads all persisted rendered videos from IndexedDB (sorted newest first) with stable, un-revoked playable `blob:` URLs.
 * Deduplicates concurrent startup calls so mobile Safari never loads the vault twice in parallel.
 */
export async function loadPersistedRenderedVideos(): Promise<HydratedRenderedVideo[]> {
  if (inFlightLoadPersistedPromise) return inFlightLoadPersistedPromise;
  const run = (async () => {
    const db = await openVaultDb();
    let records: PersistedRenderedVideoRecord[] = [];
    if (db) {
      try {
        records = await readAllRawRecordsFromDb(db);
      } finally {
        db.close();
      }
    }

    // Merge persisted IDB records with any live in-process RAM records
    const byId = new Map<string, PersistedRenderedVideoRecord>();
    for (const r of records) {
      const hasPayload = Boolean(
        (r?.videoBytes && r.videoBytes.byteLength > 0) ||
        (r?.videoBlob && r.videoBlob.size > 0) ||
        (typeof r?.videoByteLength === "number" && r.videoByteLength > 0),
      );
      if (r?.id && hasPayload) {
        byId.set(r.id, r);
      }
    }
    for (const [id, r] of fallbackVideosStore.entries()) {
      if (!byId.has(id) && (r?.videoBlob || r?.videoBytes)) {
        byId.set(id, r);
      }
    }

    return Array.from(byId.values())
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
      .map(hydrateVideoRecord);
  })();
  inFlightLoadPersistedPromise = run;
  try {
    return await run;
  } finally {
    if (inFlightLoadPersistedPromise === run) {
      inFlightLoadPersistedPromise = null;
    }
  }
}

export async function getPersistedRenderedVideoById(
  jobId: string,
): Promise<HydratedRenderedVideo | null> {
  if (!jobId) return null;
  const fb = fallbackVideosStore.get(jobId);
  if (fb && ((fb.videoBytes && fb.videoBytes.byteLength > 0) || (fb.videoBlob && fb.videoBlob.size > 0))) {
    return hydrateVideoRecord(fb);
  }
  const db = await openVaultDb();
  if (db) {
    try {
      const single = await readSingleRawRecordFromDb(db, jobId);
      if (
        single &&
        ((single.videoBytes && single.videoBytes.byteLength > 0) ||
          (single.videoBlob && single.videoBlob.size > 0))
      ) {
        return hydrateVideoRecord(single);
      }
    } finally {
      db.close();
    }
  }
  return null;
}

export async function getLatestPersistedClipDirectorVideo(): Promise<HydratedRenderedVideo | null> {
  const all = await loadPersistedRenderedVideos();
  return all.find((v) => v.source === "clip_director") || null;
}

export async function deletePersistedRenderedVideo(jobId: string): Promise<void> {
  fallbackVideosStore.delete(jobId);
  revokeCachedObjectUrls(jobId, true);
  const db = await openVaultDb();
  if (!db) return;
  try {
    await deleteRecordInDb(db, jobId);
  } finally {
    db.close();
  }
}

/**
 * Completely wipes ALL saved rendered videos ("изтеглянията"), cover thumbnails, pending auto-resume
 * checkpoints, and partial H.264 segments from both memory and IndexedDB (`isauto_rendered_videos_vault_v1`).
 */
export async function clearAllPersistedRenderedVideosAndCheckpoints(): Promise<void> {
  revokeAllCachedObjectUrls(true);
  fallbackVideosStore.clear();
  fallbackCheckpointStore.clear();
  fallbackEncodedSegmentsStore.clear();

  const db = await openVaultDb();
  if (!db) return;
  try {
    const stores = [STORE_VIDEOS, STORE_CHECKPOINTS, STORE_ENCODED_SEGMENTS].filter((s) =>
      db.objectStoreNames.contains(s),
    );
    if (stores.length === 0) return;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          globalThis.clearTimeout(tid);
          resolve();
        }
      };
      const tid = globalThis.setTimeout(finish, 4500);
      try {
        const tx = db.transaction(stores, "readwrite");
        for (const s of stores) {
          tx.objectStore(s).clear();
        }
        tx.oncomplete = finish;
        tx.onerror = finish;
        tx.onabort = finish;
      } catch {
        finish();
      }
    });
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
      const nonBlobServerVideoUrl =
        j.videoUrl && !j.videoUrl.startsWith("blob:") ? j.videoUrl : undefined;
      merged.push({
        ...j,
        ...hit.job,
        videoUrl: hit.job.videoUrl || nonBlobServerVideoUrl,
        uploadPostPublished: j.uploadPostPublished ?? hit.job.uploadPostPublished,
        uploadPostRequestId: j.uploadPostRequestId ?? hit.job.uploadPostRequestId,
        uploadPostPlatforms: j.uploadPostPlatforms ?? hit.job.uploadPostPlatforms,
        uploadPostPublishedAt: j.uploadPostPublishedAt ?? hit.job.uploadPostPublishedAt,
        uploadPostError: j.uploadPostError ?? hit.job.uploadPostError,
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
  const stamped: PendingRenderCheckpoint = {
    ...checkpoint,
    muxEngineVersion: checkpoint.muxEngineVersion ?? CURRENT_MUX_ENGINE_VERSION,
  };
  fallbackCheckpointStore.set(stamped.kind, stamped);
  const db = await openVaultDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          globalThis.clearTimeout(tid);
          resolve();
        }
      };
      const tid = globalThis.setTimeout(finish, 3000);
      try {
        const tx = db.transaction(STORE_CHECKPOINTS, "readwrite");
        tx.objectStore(STORE_CHECKPOINTS).put(stamped, stamped.kind);
        tx.oncomplete = finish;
        tx.onerror = finish;
        tx.onabort = finish;
      } catch {
        finish();
      }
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
  extra?: {
    resetAttempts?: boolean;
    cloudJobId?: string;
    cloudServerUrl?: string;
  },
): Promise<void> {
  const existing = await loadPendingRenderCheckpoint(kind, { incrementAttempt: false });
  if (!existing) return;
  const updated: PendingRenderCheckpoint = {
    ...existing,
    updatedAt: Date.now(),
    lastPct: pct,
    lastStage: stage,
    ...(extra?.resetAttempts ? { resumeAttempts: 0 } : {}),
    ...(extra?.cloudJobId !== undefined ? { cloudJobId: extra.cloudJobId } : {}),
    ...(extra?.cloudServerUrl !== undefined ? { cloudServerUrl: extra.cloudServerUrl } : {}),
  };
  await savePendingRenderCheckpoint(updated);
}

export async function clearEncodedRenderSegments(checkpointId?: string): Promise<void> {
  for (const [k, rec] of Array.from(fallbackEncodedSegmentsStore.entries())) {
    if (!checkpointId || rec.checkpointId === checkpointId) {
      fallbackEncodedSegmentsStore.delete(k);
    }
  }
  const db = await openVaultDb();
  if (!db) return;
  try {
    if (!db.objectStoreNames.contains(STORE_ENCODED_SEGMENTS)) return;
    const all = await new Promise<PersistedEncodedSegmentRecord[]>((resolve) => {
      let done = false;
      const finish = (val: PersistedEncodedSegmentRecord[]) => {
        if (!done) {
          done = true;
          globalThis.clearTimeout(tid);
          resolve(val);
        }
      };
      const tid = globalThis.setTimeout(() => finish([]), 4000);
      try {
        const tx = db.transaction(STORE_ENCODED_SEGMENTS, "readonly");
        tx.onabort = () => finish([]);
        tx.onerror = () => finish([]);
        const req = tx.objectStore(STORE_ENCODED_SEGMENTS).getAll();
        req.onsuccess = () =>
          finish(Array.isArray(req.result) ? (req.result as PersistedEncodedSegmentRecord[]) : []);
        req.onerror = () => finish([]);
      } catch {
        finish([]);
      }
    });
    const toDelete = all.filter((r) => !checkpointId || r.checkpointId === checkpointId);
    if (toDelete.length === 0) return;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          globalThis.clearTimeout(tid);
          resolve();
        }
      };
      const tid = globalThis.setTimeout(finish, 4000);
      try {
        const tx = db.transaction(STORE_ENCODED_SEGMENTS, "readwrite");
        const store = tx.objectStore(STORE_ENCODED_SEGMENTS);
        for (const r of toDelete) {
          store.delete(r.id);
        }
        tx.oncomplete = finish;
        tx.onerror = finish;
        tx.onabort = finish;
      } catch {
        finish();
      }
    });
  } finally {
    db.close();
  }
}

export async function saveEncodedRenderSegment(params: {
  checkpointId: string;
  segmentOrder: number;
  startFrame: number;
  endFrameExclusive: number;
  totalFrames: number;
  codec: string;
  avcCDescription?: Uint8Array | null;
  coverBlob?: Blob | null;
  chunks: SanitizedVideoChunk[];
}): Promise<void> {
  if (!params.checkpointId || params.chunks.length === 0) return;
  const serializedChunks: PersistedEncodedVideoChunk[] = params.chunks.map((c) => ({
    data: c.data.buffer.slice(c.data.byteOffset, c.data.byteOffset + c.data.byteLength) as ArrayBuffer,
    type: c.type,
    timestampUs: c.timestampUs,
    rawPresentationTimestampUs: c.rawPresentationTimestampUs,
    durationUs: c.durationUs,
  }));
  const avcCAb =
    params.avcCDescription && params.avcCDescription.byteLength > 0
      ? (params.avcCDescription.buffer.slice(
          params.avcCDescription.byteOffset,
          params.avcCDescription.byteOffset + params.avcCDescription.byteLength,
        ) as ArrayBuffer)
      : undefined;
  const coverAb =
    params.coverBlob && params.coverBlob.size > 0
      ? (await blobToArrayBufferSafe(params.coverBlob)) || undefined
      : undefined;

  const record: PersistedEncodedSegmentRecord = {
    id: `${params.checkpointId}::seg_${params.segmentOrder}`,
    checkpointId: params.checkpointId,
    muxEngineVersion: CURRENT_MUX_ENGINE_VERSION,
    segmentOrder: params.segmentOrder,
    startFrame: params.startFrame,
    endFrameExclusive: params.endFrameExclusive,
    totalFrames: params.totalFrames,
    codec: params.codec,
    avcCDescription: avcCAb,
    coverBytes: coverAb,
    chunks: serializedChunks,
    savedAt: Date.now(),
  };

  fallbackEncodedSegmentsStore.set(record.id, record);
  const db = await openVaultDb();
  if (!db) return;
  try {
    if (!db.objectStoreNames.contains(STORE_ENCODED_SEGMENTS)) return;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          globalThis.clearTimeout(tid);
          resolve();
        }
      };
      const tid = globalThis.setTimeout(finish, 5000);
      try {
        const tx = db.transaction(STORE_ENCODED_SEGMENTS, "readwrite");
        tx.objectStore(STORE_ENCODED_SEGMENTS).put(record);
        tx.oncomplete = finish;
        tx.onerror = finish;
        tx.onabort = finish;
      } catch {
        finish();
      }
    });
  } finally {
    db.close();
  }
}

export async function loadEncodedRenderSegments(params: {
  checkpointId: string;
  expectedTotalFrames: number;
  expectedCodec: string;
  width: number;
  height: number;
}): Promise<HydratedEncodedSegmentsProgress | null> {
  if (!params.checkpointId) return null;
  let records: PersistedEncodedSegmentRecord[] = [];
  const db = await openVaultDb();
  if (db) {
    try {
      if (db.objectStoreNames.contains(STORE_ENCODED_SEGMENTS)) {
        records = await new Promise<PersistedEncodedSegmentRecord[]>((resolve) => {
          let done = false;
          const finish = (val: PersistedEncodedSegmentRecord[]) => {
            if (!done) {
              done = true;
              globalThis.clearTimeout(tid);
              resolve(val);
            }
          };
          const tid = globalThis.setTimeout(() => finish([]), 5000);
          try {
            const tx = db.transaction(STORE_ENCODED_SEGMENTS, "readonly");
            tx.onabort = () => finish([]);
            tx.onerror = () => finish([]);
            const req = tx.objectStore(STORE_ENCODED_SEGMENTS).getAll();
            req.onsuccess = () =>
              finish(
                Array.isArray(req.result) ? (req.result as PersistedEncodedSegmentRecord[]) : [],
              );
            req.onerror = () => finish([]);
          } catch {
            finish([]);
          }
        });
      }
    } finally {
      db.close();
    }
  }

  const byId = new Map<string, PersistedEncodedSegmentRecord>();
  for (const r of records) {
    if (
      r?.checkpointId === params.checkpointId &&
      (r.muxEngineVersion ?? 1) >= CURRENT_MUX_ENGINE_VERSION
    ) {
      byId.set(r.id, r);
    }
  }
  for (const r of fallbackEncodedSegmentsStore.values()) {
    if (
      r.checkpointId === params.checkpointId &&
      (r.muxEngineVersion ?? 1) >= CURRENT_MUX_ENGINE_VERSION &&
      !byId.has(r.id)
    ) {
      byId.set(r.id, r);
    }
  }

  const ordered = Array.from(byId.values()).sort((a, b) => a.segmentOrder - b.segmentOrder);
  if (ordered.length === 0) return null;

  // Validate contiguous frame chain starting strictly at frame 0 with matching totalFrames & codec
  const first = ordered[0];
  if (
    first.segmentOrder !== 0 ||
    first.startFrame !== 0 ||
    first.totalFrames !== params.expectedTotalFrames ||
    first.codec !== params.expectedCodec ||
    !first.avcCDescription ||
    first.avcCDescription.byteLength < 7
  ) {
    return null;
  }

  const avcCDescription = new Uint8Array(first.avcCDescription);
  const allChunks: SanitizedVideoChunk[] = [];
  let expectedFrameCursor = 0;
  let completedSegmentsCount = 0;
  let coverBlob: Blob | undefined;

  for (let i = 0; i < ordered.length; i++) {
    const seg = ordered[i];
    if (
      seg.segmentOrder !== i ||
      seg.startFrame !== expectedFrameCursor ||
      seg.endFrameExclusive <= seg.startFrame ||
      seg.totalFrames !== params.expectedTotalFrames ||
      seg.codec !== params.expectedCodec ||
      !Array.isArray(seg.chunks) ||
      seg.chunks.length === 0
    ) {
      break;
    }

    if (!coverBlob && seg.coverBytes && seg.coverBytes.byteLength > 0) {
      coverBlob = new Blob([seg.coverBytes], { type: "image/jpeg" });
    }

    for (let cIdx = 0; cIdx < seg.chunks.length; cIdx++) {
      const ch = seg.chunks[cIdx];
      const isGlobalFirstChunk = allChunks.length === 0;
      allChunks.push({
        data: new Uint8Array(ch.data),
        type: ch.type,
        timestampUs: ch.timestampUs,
        rawPresentationTimestampUs: ch.rawPresentationTimestampUs,
        durationUs: ch.durationUs,
        ...(isGlobalFirstChunk
          ? {
              meta: {
                decoderConfig: {
                  codec: params.expectedCodec,
                  codedWidth: params.width,
                  codedHeight: params.height,
                  description: new Uint8Array(avcCDescription),
                  colorSpace: {
                    primaries: "bt709",
                    transfer: "bt709",
                    matrix: "bt709",
                    fullRange: false,
                  },
                },
              },
            }
          : {}),
      });
    }

    expectedFrameCursor = seg.endFrameExclusive;
    completedSegmentsCount++;
  }

  if (completedSegmentsCount === 0 || allChunks.length === 0 || expectedFrameCursor <= 0) {
    return null;
  }

  return {
    nextStartFrame: expectedFrameCursor,
    completedSegmentsCount,
    avcCDescription,
    coverBlob,
    chunks: allChunks,
  };
}

export async function clearPendingRenderCheckpoint(kind: RenderSourceKind): Promise<void> {
  fallbackCheckpointStore.delete(kind);
  if (kind === "clip_director") {
    await clearEncodedRenderSegments();
  }
  const db = await openVaultDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          globalThis.clearTimeout(tid);
          resolve();
        }
      };
      const tid = globalThis.setTimeout(finish, 3000);
      try {
        const tx = db.transaction(STORE_CHECKPOINTS, "readwrite");
        tx.objectStore(STORE_CHECKPOINTS).delete(kind);
        tx.oncomplete = finish;
        tx.onerror = finish;
        tx.onabort = finish;
      } catch {
        finish();
      }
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
        let done = false;
        const finish = (val: PendingRenderCheckpoint | undefined) => {
          if (!done) {
            done = true;
            globalThis.clearTimeout(tid);
            resolve(val);
          }
        };
        const tid = globalThis.setTimeout(() => finish(undefined), 3000);
        try {
          const tx = db.transaction(STORE_CHECKPOINTS, "readonly");
          tx.onabort = () => finish(undefined);
          tx.onerror = () => finish(undefined);
          const req = tx.objectStore(STORE_CHECKPOINTS).get(kind);
          req.onsuccess = () => finish(req.result as PendingRenderCheckpoint | undefined);
          req.onerror = () => finish(undefined);
        } catch {
          finish(undefined);
        }
      });
    } finally {
      db.close();
    }
  }
  if (!raw) {
    raw = fallbackCheckpointStore.get(kind);
  }
  if (!raw || raw.kind !== kind) return null;

  // Discard stale pre-v2 mux checkpoints automatically so pre-fix frozen segments never resurrect on iOS Safari!
  if (
    !raw.startedAt ||
    Date.now() - raw.startedAt > MAX_CHECKPOINT_AGE_MS ||
    (!raw.cloudJobId && (raw.muxEngineVersion ?? 1) < CURRENT_MUX_ENGINE_VERSION)
  ) {
    await clearPendingRenderCheckpoint(kind);
    return null;
  }

  if (opts?.incrementAttempt) {
    const nextAttempts = (raw.resumeAttempts || 0) + 1;
    const maxAllowed = raw.cloudJobId ? 25 : MAX_AUTO_RESUME_ATTEMPTS;
    if (nextAttempts > maxAllowed) {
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
  if (cp.cloudJobId) return (cp.resumeAttempts || 0) <= 25;
  return (cp.resumeAttempts || 0) <= MAX_AUTO_RESUME_ATTEMPTS;
}

/**
 * Test-only helper to simulate closing and reopening the browser (clears in-memory Object URL caches
 * while optionally keeping or resetting fallback simulated storage).
 */
export function __resetInMemoryObjectUrlCacheForTests(clearDiskFallback = false): void {
  revokeAllCachedObjectUrls(true);
  if (clearDiskFallback) {
    fallbackVideosStore.clear();
    fallbackCheckpointStore.clear();
    fallbackEncodedSegmentsStore.clear();
  }
}
