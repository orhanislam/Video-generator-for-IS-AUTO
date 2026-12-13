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

import type {
  CarSoundConfig,
  ClipBackgroundAudioConfig,
  ClipOpticalSummary,
  ColorGradeConfig,
  VoiceMixConfig,
} from "../shared/clip-director-engine";
import type { LoadedDirectorClip } from "./clip-analyzer";

const DB_NAME = "isauto_clip_director_session_v1";
const DB_VERSION = 2;
const STORE_NAME = "studio_session";
const BIN_STORE_NAME = "clip_media_binaries";
const ACTIVE_KEY = "active_workspace";
const CAR_SOUND_BIN_PREFIX = "__car_sound__";
const BINARY_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB per ArrayBuffer chunk
const MAX_SESSION_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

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
  clips: PersistedClipItem[];
  carSoundFile: File | null;
  hasPersistedCarSoundChunks?: boolean;
  carSoundSignature?: string;
  carSoundConfig: CarSoundConfig;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  backgroundAudioConfig?: ClipBackgroundAudioConfig;
}

// Tracks binary payloads already committed to `clip_media_binaries` in this browser tab (`binaryId -> byteLength`)
// so 320ms metadata saves never re-copy video bytes!
const committedBinarySizes = new Map<string, number>();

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
  return `${CAR_SOUND_BIN_PREFIX}_${file.name}_${file.size}_${file.lastModified || 0}`;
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
): Promise<boolean> {
  if (!db.objectStoreNames.contains(BIN_STORE_NAME) || !file || file.size < 16) {
    return false;
  }
  if (committedBinarySizes.get(binaryId) === file.size) {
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
    return true;
  }

  const totalBytes = file.size;
  const chunkCount = Math.max(1, Math.ceil(totalBytes / BINARY_CHUNK_BYTES));

  for (let idx = 0; idx < chunkCount; idx++) {
    const start = idx * BINARY_CHUNK_BYTES;
    const end = Math.min(totalBytes, start + BINARY_CHUNK_BYTES);
    let chunkAb: ArrayBuffer;
    try {
      chunkAb = await file.slice(start, end).arrayBuffer();
    } catch {
      return false;
    }
    if (chunkAb.byteLength !== end - start) {
      return false;
    }
    const ok = await idbPut(db, BIN_STORE_NAME, `${binaryId}::chunk_${idx}`, chunkAb);
    if (!ok) return false;
  }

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
    const sep = key.indexOf("::");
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
  if ((schemaVersion ?? 1) >= 3) {
    return { voiceConfig, backgroundAudioConfig };
  }
  const migratedVoice: VoiceMixConfig =
    voiceConfig && (!voiceConfig.aiVoiceChoice || voiceConfig.aiVoiceChoice === "borislav")
      ? { ...voiceConfig, aiVoiceChoice: "photo_studio" }
      : voiceConfig;
  const migratedBg: ClipBackgroundAudioConfig | undefined = backgroundAudioConfig
    ? {
        ...backgroundAudioConfig,
        level:
          !backgroundAudioConfig.level || backgroundAudioConfig.level === "subtle"
            ? "medium"
            : backgroundAudioConfig.level,
      }
    : undefined;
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

export async function saveClipStudioSessionToIdb(params: {
  selectedCarId: string | null;
  customTitle: string;
  customPriceEur: number;
  clips: LoadedDirectorClip[];
  carSoundFile: File | null;
  carSoundConfig: CarSoundConfig;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  backgroundAudioConfig?: ClipBackgroundAudioConfig;
}): Promise<void> {
  const db = await openSessionDb();
  if (!db) return;

  try {
    // If workspace is completely empty, clear stored session & binary chunks so old clips never resurrect unwanted
    if (params.clips.length === 0 && !params.carSoundFile && !params.carSoundConfig.enabled) {
      committedBinarySizes.clear();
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
      return;
    }

    const activeBinaryIds = new Set<string>();
    const serializedClips: PersistedClipItem[] = [];

    for (const c of params.clips) {
      activeBinaryIds.add(c.clipId);
      const persistedBin = await persistFileAsBinaryChunks(db, c.clipId, c.file);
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

    await pruneOrphanBinaryChunks(db, activeBinaryIds);

    const record: PersistedClipStudioSession = {
      schemaVersion: 5,
      savedAt: Date.now(),
      selectedCarId: params.selectedCarId,
      customTitle: params.customTitle,
      customPriceEur: params.customPriceEur,
      clips: serializedClips,
      carSoundFile: hasPersistedCarSoundChunks ? null : params.carSoundFile,
      hasPersistedCarSoundChunks,
      carSoundSignature,
      carSoundConfig: params.carSoundConfig,
      colorGrade: params.colorGrade,
      voiceConfig: params.voiceConfig,
      backgroundAudioConfig: params.backgroundAudioConfig,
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
  clips: LoadedDirectorClip[];
  expiredClipNames?: string[];
  carSoundFile: File | null;
  carSoundConfig: CarSoundConfig;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  backgroundAudioConfig?: ClipBackgroundAudioConfig;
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
    if ((!raw.clips || raw.clips.length === 0) && !hasAnySavedSound) {
      return null;
    }

    const hydratedClips: LoadedDirectorClip[] = [];
    const expiredClipNames: string[] = [];
    const isLegacyV1 = (raw.schemaVersion ?? 1) < 2;

    for (let i = 0; i < (raw.clips || []).length; i++) {
      const item = raw.clips[i];
      if (!item) continue;

      // 1. Primary path: reconstruct pure byte-backed File from `clip_media_binaries` ArrayBuffer chunks
      let hydratedFile = await restoreFileFromBinaryChunks(
        db,
        item.clipId,
        item.filename || `clip_${i + 1}.mp4`,
      );

      // 2. Legacy v1..v3 migration path: verify if raw `item.file` is still readable, and migrate immediately!
      if (!hydratedFile && item.file) {
        const readable = await probeFileActuallyReadable(item.file);
        if (readable) {
          hydratedFile = item.file;
          void persistFileAsBinaryChunks(db, item.clipId, item.file).catch(() => {});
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
      !restoredCarSoundFile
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
      clips: hydratedClips,
      expiredClipNames: expiredClipNames.length > 0 ? expiredClipNames : undefined,
      carSoundFile: restoredCarSoundFile,
      carSoundConfig: raw.carSoundConfig,
      colorGrade: raw.colorGrade,
      voiceConfig: migrated.voiceConfig,
      backgroundAudioConfig: migrated.backgroundAudioConfig,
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
  const db = await openSessionDb();
  if (!db) return;
  try {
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
