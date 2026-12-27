/**
 * IS AUTO Varna — Disk-Backed IndexedDB Session Store for Uploaded Video Clips & Car Engine Sound
 *
 * Why chunked `ArrayBuffer` binary storage in `clip_media_binaries` instead of raw `File` handles:
 * - Storing a raw `<input type="file">` `File` reference directly in IndexedDB on iOS Safari / WebKit
 *   stores an external filesystem pointer to Safari's volatile `/tmp/trim.XXXX.MOV` upload directory.
 *   After a page reload or new GitHub Pages deploy, WebKit detaches that external file handle
 *   (`NotReadableError` / `WebKitBlobResource error 1`), while base64 `heroDataUrl` thumbnails survive —
 *   which previously caused saved clips to appear loaded in the UI while rendering as static photos!
 * - Slicing each uploaded video & audio file into pure 8 MB `ArrayBuffer` chunks inside `clip_media_binaries`
 *   stores 100% real owned video bytes inside IndexedDB with < 8 MB peak RAM and ZERO re-serialization on
 *   320ms UI slider/title edits!
 */

import type { ProEditConfig } from "../shared/cinema-pro-fx";
import type {
  CarSoundConfig,
  ClipBackgroundAudioConfig,
  ClipOpticalSummary,
  ColorGradeConfig,
  VoiceMixConfig,
} from "../shared/clip-director-engine";
import type { ShotPlanRow } from "../shared/shot-plan";
import type { LoadedDirectorClip } from "./clip-analyzer";
import { yieldUnthrottledRenderTick } from "./ios-background-keepalive";

const DB_NAME = "isauto_clip_director_session_v1";
const DB_VERSION = 3;
const STORE_NAME = "studio_session";
const BIN_STORE_NAME = "clip_media_binaries";
const UPLOAD_QUEUE_STORE_NAME = "pending_clip_uploads";
const ACTIVE_KEY = "active_workspace";
const CAR_SOUND_BIN_PREFIX = "__car_sound__";
const BINARY_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB per ArrayBuffer chunk
const MAX_SESSION_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

export type PendingClipUploadKind = "video_or_auto" | "car_sound";

export interface PersistedPendingClipUpload {
  queueId: string;
  filename: string;
  mimeType: string;
  fileByteLength: number;
  lastModified: number;
  kind: PendingClipUploadKind;
  enqueuedAt: number;
  stagedAt: number;
  order: number;
}

interface PersistedBinaryManifest {
  binaryId: string;
  name: string;
  type: string;
  lastModified: number;
  totalBytes: number;
  chunkCount: number;
  savedAt: number;
}

export interface PersistedClipItem extends ClipOpticalSummary {
  file?: File;
  hasPersistedBinaryChunks?: boolean;
  fileByteLength?: number;
  fileMimeType?: string;
  thumbDataUrl: string;
  heroDataUrl: string;
}

export interface PersistedClipStudioSession {
  schemaVersion?: number;
  savedAt: number;
  selectedCarId: string | null;
  customTitle: string;
  customPriceEur: number;
  voiceoverText?: string;
  voiceoverManuallyEdited?: boolean;
  shotPlan?: ShotPlanRow[] | null;
  shotPlanVoiceover?: string;
  socialCaption?: string;
  hashtags?: string[];
  clips: PersistedClipItem[];
  carSoundFile: File | null;
  hasPersistedCarSoundChunks?: boolean;
  carSoundSignature?: string;
  carSoundConfig: CarSoundConfig;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  backgroundAudioConfig?: ClipBackgroundAudioConfig;
  proEdit?: ProEditConfig;
}

// Tracks binary payloads already committed to `clip_media_binaries` in this browser tab (`binaryId -> byteLength`)
// so 320ms metadata saves never re-copy video bytes!
const committedBinarySizes = new Map<string, number>();
// Tracks queueIds whose chunks are currently being streamed into `clip_media_binaries` so concurrent
// `saveClipStudioSessionToIdb()` orphan pruning never deletes in-flight upload chunks.
const inProgressStagingBinaryIds = new Set<string>();

function inferCleanVideoOrAudioMime(rawType: string | undefined, filename: string): string {
  const clean = String(rawType || "").trim();
  if (clean && clean !== "application/octet-stream") return clean;
  const lower = String(filename || "").toLowerCase();
  if (lower.endsWith(".mov") || lower.endsWith(".qt")) return "video/quicktime";
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".m4a")) return "audio/mp4";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  return "video/mp4";
}

function buildCarSoundSignature(file: File): string {
  const safeName = String(file.name || "engine").replace(/::/g, "_");
  return `${CAR_SOUND_BIN_PREFIX}_${safeName}_${file.size}_${file.lastModified || 0}`;
}

export async function probeFileActuallyReadable(
  file: Blob | File | null | undefined,
  timeoutMs = 1800,
): Promise<boolean> {
  if (!file || typeof file.size !== "number" || file.size < 32) return false;
  try {
    const slice = file.slice(0, Math.min(64, file.size));
    const ab = await new Promise<ArrayBuffer | null>((resolve) => {
      let settled = false;
      const tid = globalThis.setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, timeoutMs);
      slice.arrayBuffer().then(
        (buf) => {
          if (!settled) {
            settled = true;
            globalThis.clearTimeout(tid);
            resolve(buf);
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
    return Boolean(ab && ab.byteLength >= Math.min(32, file.size));
  } catch {
    return false;
  }
}

function openSessionDb(timeoutMs = 3500): Promise<IDBDatabase | null> {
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
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
        if (!db.objectStoreNames.contains(BIN_STORE_NAME)) {
          db.createObjectStore(BIN_STORE_NAME);
        }
        if (!db.objectStoreNames.contains(UPLOAD_QUEUE_STORE_NAME)) {
          db.createObjectStore(UPLOAD_QUEUE_STORE_NAME);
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

function idbGet<T>(
  db: IDBDatabase,
  storeName: string,
  key: string,
  timeoutMs = 4500,
): Promise<T | undefined> {
  if (!db.objectStoreNames.contains(storeName)) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    let done = false;
    const finish = (val: T | undefined) => {
      if (!done) {
        done = true;
        globalThis.clearTimeout(tid);
        resolve(val);
      }
    };
    const tid = globalThis.setTimeout(() => finish(undefined), timeoutMs);
    try {
      const tx = db.transaction(storeName, "readonly");
      tx.onabort = () => finish(undefined);
      tx.onerror = () => finish(undefined);
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => finish(req.result as T | undefined);
      req.onerror = () => finish(undefined);
    } catch {
      finish(undefined);
    }
  });
}

function idbPut(
  db: IDBDatabase,
  storeName: string,
  key: string,
  value: unknown,
  timeoutMs = 8000,
): Promise<boolean> {
  if (!db.objectStoreNames.contains(storeName)) return Promise.resolve(false);
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (!done) {
        done = true;
        globalThis.clearTimeout(tid);
        resolve(ok);
      }
    };
    const tid = globalThis.setTimeout(() => finish(false), timeoutMs);
    try {
      const tx = db.transaction(storeName, "readwrite");
      tx.oncomplete = () => finish(true);
      tx.onerror = () => finish(false);
      tx.onabort = () => finish(false);
      const req = tx.objectStore(storeName).put(value, key);
      req.onerror = () => finish(false);
    } catch {
      finish(false);
    }
  });
}

function idbListKeys(
  db: IDBDatabase,
  storeName: string,
  timeoutMs = 3500,
): Promise<string[]> {
  if (!db.objectStoreNames.contains(storeName)) return Promise.resolve([]);
  return new Promise((resolve) => {
    let done = false;
    const finish = (keys: string[]) => {
      if (!done) {
        done = true;
        globalThis.clearTimeout(tid);
        resolve(keys);
      }
    };
    const tid = globalThis.setTimeout(() => finish([]), timeoutMs);
    try {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).getAllKeys();
      req.onsuccess = () =>
        finish(Array.isArray(req.result) ? req.result.map((k) => String(k)) : []);
      req.onerror = () => finish([]);
    } catch {
      finish([]);
    }
  });
}

function idbDeleteKeys(
  db: IDBDatabase,
  storeName: string,
  keys: string[],
  timeoutMs = 4000,
): Promise<void> {
  if (keys.length === 0 || !db.objectStoreNames.contains(storeName)) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        globalThis.clearTimeout(tid);
        resolve();
      }
    };
    const tid = globalThis.setTimeout(finish, timeoutMs);
    try {
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      for (const k of keys) store.delete(k);
      tx.oncomplete = finish;
      tx.onerror = finish;
      tx.onabort = finish;
    } catch {
      finish();
    }
  });
}

async function persistFileAsBinaryChunks(
  db: IDBDatabase,
  binaryId: string,
  file: File,
  opts?: {
    abortSignal?: AbortSignal;
    onProgress?: (bytesDone: number, totalBytes: number) => void;
  },
): Promise<boolean> {
  if (opts?.abortSignal?.aborted) return false;
  if (!db.objectStoreNames.contains(BIN_STORE_NAME) || !file || file.size < 16) {
    return false;
  }
  if (committedBinarySizes.get(binaryId) === file.size) {
    opts?.onProgress?.(file.size, file.size);
    return true;
  }

  const existingManifest = await idbGet<PersistedBinaryManifest>(
    db,
    BIN_STORE_NAME,
    `${binaryId}::manifest`,
  );
  if (
    existingManifest &&
    existingManifest.totalBytes === file.size &&
    existingManifest.chunkCount > 0
  ) {
    committedBinarySizes.set(binaryId, file.size);
    opts?.onProgress?.(file.size, file.size);
    return true;
  }

  const totalBytes = file.size;
  const chunkCount = Math.max(1, Math.ceil(totalBytes / BINARY_CHUNK_BYTES));

  for (let idx = 0; idx < chunkCount; idx++) {
    if (opts?.abortSignal?.aborted) return false;
    const start = idx * BINARY_CHUNK_BYTES;
    const end = Math.min(totalBytes, start + BINARY_CHUNK_BYTES);
    let chunkAb: ArrayBuffer;
    try {
      chunkAb = await file.slice(start, end).arrayBuffer();
    } catch {
      return false;
    }
    if (opts?.abortSignal?.aborted) return false;
    if (chunkAb.byteLength !== end - start) {
      return false;
    }
    const ok = await idbPut(db, BIN_STORE_NAME, `${binaryId}::chunk_${idx}`, chunkAb);
    if (!ok) return false;
    opts?.onProgress?.(end, totalBytes);
    if (chunkCount > 1 && idx + 1 < chunkCount) {
      await yieldUnthrottledRenderTick(opts?.abortSignal);
    }
  }

  if (opts?.abortSignal?.aborted) return false;

  const manifest: PersistedBinaryManifest = {
    binaryId,
    name: file.name || `${binaryId}.mp4`,
    type: inferCleanVideoOrAudioMime(file.type, file.name),
    lastModified: file.lastModified || Date.now(),
    totalBytes,
    chunkCount,
    savedAt: Date.now(),
  };
  const manifestOk = await idbPut(db, BIN_STORE_NAME, `${binaryId}::manifest`, manifest);
  if (manifestOk) {
    committedBinarySizes.set(binaryId, totalBytes);
    opts?.onProgress?.(totalBytes, totalBytes);
  }
  return manifestOk;
}

async function restoreFileFromBinaryChunks(
  db: IDBDatabase,
  binaryId: string,
  fallbackFilename: string,
): Promise<File | null> {
  if (!db.objectStoreNames.contains(BIN_STORE_NAME)) return null;
  const manifest = await idbGet<PersistedBinaryManifest>(
    db,
    BIN_STORE_NAME,
    `${binaryId}::manifest`,
  );
  if (!manifest || manifest.chunkCount <= 0 || manifest.totalBytes <= 0) {
    return null;
  }

  const parts: BlobPart[] = [];
  let loadedBytes = 0;
  for (let idx = 0; idx < manifest.chunkCount; idx++) {
    const chunkAb = await idbGet<ArrayBuffer>(
      db,
      BIN_STORE_NAME,
      `${binaryId}::chunk_${idx}`,
      6000,
    );
    if (!chunkAb || !(chunkAb instanceof ArrayBuffer) || chunkAb.byteLength === 0) {
      return null;
    }
    parts.push(chunkAb);
    loadedBytes += chunkAb.byteLength;
  }

  if (loadedBytes !== manifest.totalBytes) {
    return null;
  }

  const filename = manifest.name || fallbackFilename || "clip.mp4";
  const mime = inferCleanVideoOrAudioMime(manifest.type, filename);
  committedBinarySizes.set(binaryId, manifest.totalBytes);
  return new File(parts, filename, {
    type: mime,
    lastModified: manifest.lastModified || Date.now(),
  });
}

async function pruneOrphanBinaryChunks(
  db: IDBDatabase,
  activeBinaryIds: Set<string>,
): Promise<void> {
  const allKeys = await idbListKeys(db, BIN_STORE_NAME);
  const toDelete: string[] = [];
  for (const key of allKeys) {
    const sep = key.lastIndexOf("::");
    const prefix = sep >= 0 ? key.slice(0, sep) : key;
    if (!activeBinaryIds.has(prefix)) {
      toDelete.push(key);
      committedBinarySizes.delete(prefix);
    }
  }
  if (toDelete.length > 0) {
    await idbDeleteKeys(db, BIN_STORE_NAME, toDelete);
  }
}

async function deleteBinaryChunksForId(db: IDBDatabase, binaryId: string): Promise<void> {
  committedBinarySizes.delete(binaryId);
  const allKeys = await idbListKeys(db, BIN_STORE_NAME);
  const prefix = `${binaryId}::`;
  const toDelete = allKeys.filter((k) => k.startsWith(prefix));
  if (toDelete.length > 0) {
    await idbDeleteKeys(db, BIN_STORE_NAME, toDelete);
  }
}

function canvasToCompactJpeg(canvas: HTMLCanvasElement, fallbackUrl: string): string {
  try {
    if (canvas && canvas.width > 0 && canvas.height > 0) {
      return canvas.toDataURL("image/jpeg", 0.92);
    }
  } catch {}
  return fallbackUrl;
}

export function migrateLegacyClipSessionAudioAndVoice(
  schemaVersion: number | undefined,
  voiceConfig: VoiceMixConfig,
  backgroundAudioConfig?: ClipBackgroundAudioConfig,
): {
  voiceConfig: VoiceMixConfig;
  backgroundAudioConfig?: ClipBackgroundAudioConfig;
} {
  const ver = schemaVersion ?? 1;
  if (ver >= 6) {
    return { voiceConfig, backgroundAudioConfig };
  }

  let migratedVoice: VoiceMixConfig = voiceConfig;
  if (migratedVoice) {
    const upgradeVoiceChoice =
      !migratedVoice.aiVoiceChoice || migratedVoice.aiVoiceChoice === "borislav";
    // Legacy v1..v5 defaulted to `smart_human_first`; upgrade untouched default sessions to `tts_only`
    // while preserving explicit human-only or custom narrator choices (and preserving v6+ user choices!).
    const upgradeModeToTtsOnly =
      !migratedVoice.mode || migratedVoice.mode === "smart_human_first";

    if (upgradeVoiceChoice || upgradeModeToTtsOnly) {
      migratedVoice = {
        ...migratedVoice,
        ...(upgradeVoiceChoice ? { aiVoiceChoice: "photo_studio" } : {}),
        ...(upgradeModeToTtsOnly ? { mode: "tts_only" } : {}),
      };
    }
  }

  const migratedBg: ClipBackgroundAudioConfig | undefined =
    ver < 3 && backgroundAudioConfig
      ? {
          ...backgroundAudioConfig,
          level:
            !backgroundAudioConfig.level || backgroundAudioConfig.level === "subtle"
              ? "medium"
              : backgroundAudioConfig.level,
        }
      : backgroundAudioConfig;

  return {
    voiceConfig: migratedVoice,
    backgroundAudioConfig: migratedBg,
  };
}

function loadCanvasFromDataUrl(
  dataUrl: string,
  fallbackW = 360,
  fallbackH = 640,
): Promise<HTMLCanvasElement> {
  return new Promise((resolve) => {
    const canvas = document.createElement("canvas");
    if (!dataUrl) {
      canvas.width = fallbackW;
      canvas.height = fallbackH;
      resolve(canvas);
      return;
    }
    const img = new Image();
    img.onload = () => {
      canvas.width = Math.max(120, img.naturalWidth || fallbackW);
      canvas.height = Math.max(120, img.naturalHeight || fallbackH);
      const ctx = canvas.getContext("2d");
      ctx?.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas);
    };
    img.onerror = () => {
      canvas.width = fallbackW;
      canvas.height = fallbackH;
      resolve(canvas);
    };
    img.src = dataUrl;
  });
}

type SaveClipSessionParams = {
  selectedCarId: string | null;
  customTitle: string;
  customPriceEur: number;
  voiceoverText?: string;
  voiceoverManuallyEdited?: boolean;
  shotPlan?: ShotPlanRow[] | null;
  shotPlanVoiceover?: string;
  socialCaption?: string;
  hashtags?: string[];
  clips: LoadedDirectorClip[];
  carSoundFile: File | null;
  carSoundConfig: CarSoundConfig;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  backgroundAudioConfig?: ClipBackgroundAudioConfig;
  proEdit?: ProEditConfig;
};

let sessionIdbMutationChain: Promise<void> = Promise.resolve();
let queuedSaveParams: SaveClipSessionParams | null = null;
let queuedSaveDrainPromise: Promise<void> | null = null;

function enqueueSessionIdbOp(fn: () => Promise<void>): Promise<void> {
  const next = sessionIdbMutationChain.then(fn, fn);
  sessionIdbMutationChain = next.catch(() => {});
  return next;
}

export function saveClipStudioSessionToIdb(params: SaveClipSessionParams): Promise<void> {
  queuedSaveParams = params;
  if (!queuedSaveDrainPromise) {
    queuedSaveDrainPromise = enqueueSessionIdbOp(async () => {
      try {
        while (queuedSaveParams) {
          const nextParams = queuedSaveParams;
          queuedSaveParams = null;
          await saveClipStudioSessionToIdbImpl(nextParams);
        }
      } finally {
        queuedSaveDrainPromise = null;
        if (queuedSaveParams) {
          void saveClipStudioSessionToIdb(queuedSaveParams);
        }
      }
    });
  }
  return queuedSaveDrainPromise;
}

async function saveClipStudioSessionToIdbImpl(params: SaveClipSessionParams): Promise<void> {
  const db = await openSessionDb();
  if (!db) return;

  try {
    // Always preserve binary chunks belonging to clips currently waiting in `pending_clip_uploads`
    // or actively streaming into IndexedDB right now!
    const pendingUploadKeys = await idbListKeys(db, UPLOAD_QUEUE_STORE_NAME);

    // If workspace is completely empty, clear stored session & orphan binary chunks so old clips never resurrect unwanted
    if (
      params.clips.length === 0 &&
      !params.carSoundFile &&
      !params.carSoundConfig.enabled &&
      !params.voiceoverManuallyEdited
    ) {
      const keepPending = new Set<string>([...pendingUploadKeys, ...inProgressStagingBinaryIds]);
      if (keepPending.size === 0) {
        committedBinarySizes.clear();
      }
      await pruneOrphanBinaryChunks(db, keepPending);
      await new Promise<void>((res) => {
        let done = false;
        const finish = () => {
          if (!done) {
            done = true;
            globalThis.clearTimeout(tid);
            res();
          }
        };
        const tid = globalThis.setTimeout(finish, 3500);
        try {
          const tx = db.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).delete(ACTIVE_KEY);
          tx.oncomplete = finish;
          tx.onerror = finish;
          tx.onabort = finish;
        } catch {
          finish();
        }
      });
      return;
    }

    const activeBinaryIds = new Set<string>([...pendingUploadKeys, ...inProgressStagingBinaryIds]);
    const persistedBinaryStatus = new Map<string, boolean>();
    const serializedClips: PersistedClipItem[] = [];

    for (const c of params.clips) {
      const binaryId = c.sourceBinaryId || c.clipId;
      activeBinaryIds.add(binaryId);
      let persistedBin = persistedBinaryStatus.get(binaryId);
      if (persistedBin === undefined) {
        persistedBin = await persistFileAsBinaryChunks(db, binaryId, c.file);
        persistedBinaryStatus.set(binaryId, persistedBin);
      }
      const {
        file,
        objectUrl: _o,
        videoEl: _v,
        heroCanvas,
        thumbDataUrl,
        contactSheetB64: _cs,
        keyframeAssets: _kf,
        audioBuffer: _ab,
        ...opticalAndMeta
      } = c;

      serializedClips.push({
        ...opticalAndMeta,
        sourceBinaryId: binaryId !== c.clipId ? binaryId : opticalAndMeta.sourceBinaryId,
        // Omit fragile external File pointer once raw ArrayBuffer chunks are safely in `clip_media_binaries`!
        ...(persistedBin ? {} : { file }),
        hasPersistedBinaryChunks: persistedBin,
        fileByteLength: file?.size || 0,
        fileMimeType: inferCleanVideoOrAudioMime(file?.type, file?.name || c.filename),
        thumbDataUrl,
        heroDataUrl: canvasToCompactJpeg(heroCanvas, thumbDataUrl),
      });
    }

    let hasPersistedCarSoundChunks = false;
    let carSoundSignature: string | undefined;
    if (params.carSoundFile) {
      carSoundSignature = buildCarSoundSignature(params.carSoundFile);
      activeBinaryIds.add(carSoundSignature);
      hasPersistedCarSoundChunks = await persistFileAsBinaryChunks(
        db,
        carSoundSignature,
        params.carSoundFile,
      );
    }

    // Re-read pending queue right before pruning in case new files were staged concurrently while saving!
    const freshPendingKeys = await idbListKeys(db, UPLOAD_QUEUE_STORE_NAME);
    for (const qk of freshPendingKeys) activeBinaryIds.add(qk);
    for (const sid of inProgressStagingBinaryIds) activeBinaryIds.add(sid);

    await pruneOrphanBinaryChunks(db, activeBinaryIds);

    const record: PersistedClipStudioSession = {
      schemaVersion: 6,
      savedAt: Date.now(),
      selectedCarId: params.selectedCarId,
      customTitle: params.customTitle,
      customPriceEur: params.customPriceEur,
      voiceoverText: params.voiceoverText,
      voiceoverManuallyEdited: params.voiceoverManuallyEdited,
      shotPlan: params.shotPlan ?? null,
      shotPlanVoiceover: params.shotPlanVoiceover,
      socialCaption: params.socialCaption,
      hashtags: params.hashtags,
      clips: serializedClips,
      carSoundFile: hasPersistedCarSoundChunks ? null : params.carSoundFile,
      hasPersistedCarSoundChunks,
      carSoundSignature,
      carSoundConfig: params.carSoundConfig,
      colorGrade: params.colorGrade,
      voiceConfig: params.voiceConfig,
      backgroundAudioConfig: params.backgroundAudioConfig,
      proEdit: params.proEdit,
    };

    await idbPut(db, STORE_NAME, ACTIVE_KEY, record, 6000);
  } catch {
    // Ignore quota/private-mode IndexedDB errors gracefully
  } finally {
    db.close();
  }
}

export async function restoreClipStudioSessionFromIdb(): Promise<{
  selectedCarId: string | null;
  customTitle: string;
  customPriceEur: number;
  voiceoverText?: string;
  voiceoverManuallyEdited?: boolean;
  shotPlan?: ShotPlanRow[] | null;
  shotPlanVoiceover?: string;
  socialCaption?: string;
  hashtags?: string[];
  clips: LoadedDirectorClip[];
  expiredClipNames?: string[];
  carSoundFile: File | null;
  carSoundConfig: CarSoundConfig;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  backgroundAudioConfig?: ClipBackgroundAudioConfig;
  proEdit?: ProEditConfig;
  needsVisionAndAudioUpgrade?: boolean;
} | null> {
  const db = await openSessionDb();
  if (!db) return null;

  try {
    const raw = await idbGet<PersistedClipStudioSession>(db, STORE_NAME, ACTIVE_KEY, 5000);

    if (!raw || !raw.savedAt || Date.now() - raw.savedAt > MAX_SESSION_AGE_MS) {
      return null;
    }
    const hasAnySavedSound = Boolean(raw.carSoundFile || raw.hasPersistedCarSoundChunks);
    const hasSavedManualScript = Boolean(
      raw.voiceoverManuallyEdited && (raw.voiceoverText || "").trim(),
    );
    if ((!raw.clips || raw.clips.length === 0) && !hasAnySavedSound && !hasSavedManualScript) {
      return null;
    }

    const hydratedClips: LoadedDirectorClip[] = [];
    const expiredClipNames: string[] = [];
    const isLegacyV1 = (raw.schemaVersion ?? 1) < 2;
    const restoredFilesByBinaryId = new Map<string, File>();

    for (let i = 0; i < (raw.clips || []).length; i++) {
      const item = raw.clips[i];
      if (!item) continue;

      const binaryId = item.sourceBinaryId || item.clipId;
      // 1. Primary path: reconstruct pure byte-backed File from `clip_media_binaries` ArrayBuffer chunks
      let hydratedFile: File | null = restoredFilesByBinaryId.get(binaryId) ?? null;
      if (!hydratedFile) {
        hydratedFile = await restoreFileFromBinaryChunks(
          db,
          binaryId,
          item.filename || `clip_${i + 1}.mp4`,
        );
        if (!hydratedFile && item.sourceBinaryId && item.sourceBinaryId !== item.clipId) {
          hydratedFile = await restoreFileFromBinaryChunks(
            db,
            item.clipId,
            item.filename || `clip_${i + 1}.mp4`,
          );
        }
        if (hydratedFile) {
          restoredFilesByBinaryId.set(binaryId, hydratedFile);
        }
      }

      // 2. Legacy v1..v3 migration path: verify if raw `item.file` is still readable, and migrate immediately!
      if (!hydratedFile && item.file) {
        const readable = await probeFileActuallyReadable(item.file);
        if (readable) {
          hydratedFile = item.file;
          restoredFilesByBinaryId.set(binaryId, hydratedFile);
          await persistFileAsBinaryChunks(db, binaryId, item.file).catch(() => {});
        }
      }

      if (!hydratedFile) {
        // Legacy iOS WebKit detached external File handle: NEVER hydrate a broken 0-byte stub disguised as a clip!
        expiredClipNames.push(item.filename || `Клип ${i + 1}`);
        continue;
      }

      const heroCanvas = await loadCanvasFromDataUrl(
        item.heroDataUrl || item.thumbDataUrl,
        item.orientation === "horizontal" ? 1440 : 810,
        item.orientation === "horizontal" ? 810 : 1440,
      );
      const dummyVideo = document.createElement("video");
      dummyVideo.muted = true;
      dummyVideo.defaultMuted = true;
      dummyVideo.playsInline = true;
      dummyVideo.preload = "auto";
      dummyVideo.setAttribute("playsinline", "true");
      dummyVideo.setAttribute("webkit-playsinline", "true");

      const {
        heroDataUrl: _hd,
        file: _rawFile,
        hasPersistedBinaryChunks: _hpb,
        fileByteLength: _fbl,
        fileMimeType: _fmt,
        ...rest
      } = item;
      hydratedClips.push({
        ...rest,
        file: hydratedFile,
        recommendedFraming: isLegacyV1
          ? "smart_crop"
          : rest.recommendedFraming || "smart_crop",
        clipIndex: hydratedClips.length,
        objectUrl: "",
        videoEl: dummyVideo,
        heroCanvas,
        contactSheetB64: "",
        keyframeAssets: [],
        audioBuffer: null,
      });
    }

    let restoredCarSoundFile: File | null = null;
    if (raw.carSoundSignature) {
      restoredCarSoundFile = await restoreFileFromBinaryChunks(
        db,
        raw.carSoundSignature,
        raw.carSoundConfig?.filename || "engine_sound.m4a",
      );
    }
    if (!restoredCarSoundFile && raw.carSoundFile) {
      if (await probeFileActuallyReadable(raw.carSoundFile)) {
        restoredCarSoundFile = raw.carSoundFile;
      }
    }

    if (
      hydratedClips.length === 0 &&
      expiredClipNames.length === 0 &&
      !restoredCarSoundFile &&
      !hasSavedManualScript
    ) {
      return null;
    }

    const migrated = migrateLegacyClipSessionAudioAndVoice(
      raw.schemaVersion,
      raw.voiceConfig,
      raw.backgroundAudioConfig,
    );

    return {
      selectedCarId: raw.selectedCarId,
      customTitle: raw.customTitle || "",
      customPriceEur: raw.customPriceEur || 0,
      voiceoverText: raw.voiceoverText,
      voiceoverManuallyEdited: raw.voiceoverManuallyEdited,
      shotPlan: raw.shotPlan ?? null,
      shotPlanVoiceover: raw.shotPlanVoiceover,
      socialCaption: raw.socialCaption,
      hashtags: raw.hashtags,
      clips: hydratedClips,
      expiredClipNames: expiredClipNames.length > 0 ? expiredClipNames : undefined,
      carSoundFile: restoredCarSoundFile,
      carSoundConfig: raw.carSoundConfig,
      colorGrade: raw.colorGrade,
      voiceConfig: migrated.voiceConfig,
      backgroundAudioConfig: migrated.backgroundAudioConfig,
      proEdit: raw.proEdit,
      needsVisionAndAudioUpgrade: (raw.schemaVersion ?? 1) < 5,
    };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function clearClipStudioSessionInIdb(): Promise<void> {
  committedBinarySizes.clear();
  inProgressStagingBinaryIds.clear();
  const db = await openSessionDb();
  if (!db) return;
  try {
    const pendingKeys = await idbListKeys(db, UPLOAD_QUEUE_STORE_NAME);
    if (pendingKeys.length > 0) {
      await idbDeleteKeys(db, UPLOAD_QUEUE_STORE_NAME, pendingKeys);
    }
    await pruneOrphanBinaryChunks(db, new Set());
    await new Promise<void>((res) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          globalThis.clearTimeout(tid);
          res();
        }
      };
      const tid = globalThis.setTimeout(finish, 3500);
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).delete(ACTIVE_KEY);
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

/**
 * Stage a freshly selected video/audio File directly into disk-backed IndexedDB (`clip_media_binaries`
 * + `pending_clip_uploads`) BEFORE running slow 4K frame seeking & audio decoding.
 *
 * Because sequential 8 MB flash writes complete 10–20× faster than video/audio analysis, once this
 * resolves the clip is permanently locked on disk and automatically resumes even if Safari is closed!
 */
export async function stageFileForBackgroundUploadInIdb(params: {
  queueId: string;
  file: File;
  kind: PendingClipUploadKind;
  order: number;
  enqueuedAt?: number;
  abortSignal?: AbortSignal;
  onProgress?: (bytesDone: number, totalBytes: number) => void;
}): Promise<PersistedPendingClipUpload | null> {
  if (params.abortSignal?.aborted || !params.file || params.file.size < 16) {
    return null;
  }
  const db = await openSessionDb();
  if (!db) return null;

  inProgressStagingBinaryIds.add(params.queueId);
  try {
    const ok = await persistFileAsBinaryChunks(db, params.queueId, params.file, {
      abortSignal: params.abortSignal,
      onProgress: params.onProgress,
    });
    if (!ok || params.abortSignal?.aborted) {
      await deleteBinaryChunksForId(db, params.queueId).catch(() => {});
      return null;
    }

    const entry: PersistedPendingClipUpload = {
      queueId: params.queueId,
      filename: params.file.name || `${params.queueId}.mp4`,
      mimeType: inferCleanVideoOrAudioMime(params.file.type, params.file.name),
      fileByteLength: params.file.size,
      lastModified: params.file.lastModified || Date.now(),
      kind: params.kind,
      enqueuedAt: params.enqueuedAt || Date.now(),
      stagedAt: Date.now(),
      order: params.order,
    };

    const metaOk = await idbPut(db, UPLOAD_QUEUE_STORE_NAME, params.queueId, entry, 6000);
    if (!metaOk) {
      await deleteBinaryChunksForId(db, params.queueId).catch(() => {});
      return null;
    }
    return entry;
  } catch {
    return null;
  } finally {
    inProgressStagingBinaryIds.delete(params.queueId);
    db.close();
  }
}

/**
 * Re-hydrates a previously staged File from `clip_media_binaries` (used when Safari detaches
 * the original `/tmp` File handle while backgrounded, or when resuming after reopening the site).
 */
export async function restoreStagedUploadFileFromIdb(
  queueId: string,
  fallbackFilename: string,
): Promise<File | null> {
  const db = await openSessionDb();
  if (!db) return null;
  try {
    return await restoreFileFromBinaryChunks(db, queueId, fallbackFilename);
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/**
 * Loads all staged-but-not-yet-analyzed clips from `pending_clip_uploads` sorted by selection order.
 * Automatically cleans up expired or incomplete entries left behind by an abrupt crash.
 */
export async function loadPendingClipUploadsFromIdb(): Promise<
  Array<{ entry: PersistedPendingClipUpload; file: File }>
> {
  const db = await openSessionDb();
  if (!db) return [];
  try {
    const keys = await idbListKeys(db, UPLOAD_QUEUE_STORE_NAME);
    if (keys.length === 0) return [];

    const now = Date.now();
    const staleKeys: string[] = [];
    const results: Array<{ entry: PersistedPendingClipUpload; file: File }> = [];

    for (const key of keys) {
      const entry = await idbGet<PersistedPendingClipUpload>(db, UPLOAD_QUEUE_STORE_NAME, key);
      if (!entry || !entry.queueId || now - (entry.stagedAt || entry.enqueuedAt || 0) > MAX_SESSION_AGE_MS) {
        staleKeys.push(key);
        continue;
      }
      const hydrated = await restoreFileFromBinaryChunks(db, entry.queueId, entry.filename);
      if (!hydrated) {
        staleKeys.push(key);
        continue;
      }
      results.push({ entry, file: hydrated });
    }

    if (staleKeys.length > 0) {
      await idbDeleteKeys(db, UPLOAD_QUEUE_STORE_NAME, staleKeys);
      for (const sk of staleKeys) {
        await deleteBinaryChunksForId(db, sk).catch(() => {});
      }
    }

    results.sort((a, b) => (a.entry.order - b.entry.order) || (a.entry.enqueuedAt - b.entry.enqueuedAt));
    return results;
  } catch {
    return [];
  } finally {
    db.close();
  }
}

/**
 * Marks a pending upload item as completed (removing it from `pending_clip_uploads`).
 * Keeps its binary chunks in `clip_media_binaries` by default because the clip is now owned by
 * `studio_session` under the same `clipId === queueId` (0ms duplicate disk copy!).
 * Pass `{ deleteBinary: true }` when an item failed or was routed to car sound under a separate key.
 */
export async function markPendingClipUploadCompletedInIdb(
  queueId: string,
  opts?: { deleteBinary?: boolean },
): Promise<void> {
  const db = await openSessionDb();
  if (!db) return;
  try {
    await idbDeleteKeys(db, UPLOAD_QUEUE_STORE_NAME, [queueId]);
    if (opts?.deleteBinary) {
      await deleteBinaryChunksForId(db, queueId);
    }
  } catch {
    // ignore
  } finally {
    db.close();
  }
}

/**
 * Clears all pending upload queue entries (e.g. when user clicks "Спри качването").
 * When `deleteOrphanBinaries` is true, frees binary chunks of cancelled pending items while
 * preserving binaries of already-completed clips in `studio_session`.
 */
export function clearPendingClipUploadsInIdb(opts?: {
  deleteOrphanBinaries?: boolean;
}): Promise<void> {
  return enqueueSessionIdbOp(async () => {
    const db = await openSessionDb();
    if (!db) return;
    try {
      const pendingKeys = await idbListKeys(db, UPLOAD_QUEUE_STORE_NAME);
      if (pendingKeys.length > 0) {
        await idbDeleteKeys(db, UPLOAD_QUEUE_STORE_NAME, pendingKeys);
      }
      if (opts?.deleteOrphanBinaries) {
        const session = await idbGet<PersistedClipStudioSession>(db, STORE_NAME, ACTIVE_KEY);
        const keepIds = new Set<string>(inProgressStagingBinaryIds);
        for (const c of session?.clips || []) {
          if (c?.clipId) keepIds.add(c.clipId);
        }
        if (session?.carSoundSignature) {
          keepIds.add(session.carSoundSignature);
        }
        await pruneOrphanBinaryChunks(db, keepIds);
      }
    } catch {
      // ignore
    } finally {
      db.close();
    }
  });
}
