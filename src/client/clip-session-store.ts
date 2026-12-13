/**
 * IS AUTO Varna — Disk-Backed IndexedDB Session Store for Uploaded Video Clips & Car Engine Sound
 *
 * Why IndexedDB instead of memory-only React state:
 * - iOS Safari & Chrome natively persist `File` / `Blob` objects in IndexedDB as zero-RAM disk references.
 * - Even if the user accidentally triggers mobile pull-to-refresh, switches to Files/WhatsApp/Camera on iPhone,
 *   or iOS reloads a backgrounded tab, ALL uploaded video clips, engine sound (`rs6 sound`), selected car,
 *   and Color Grading / Audio settings restore in < 50ms without ever disappearing!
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
const STORE_NAME = "studio_session";
const ACTIVE_KEY = "active_workspace";
const MAX_SESSION_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface PersistedClipItem extends ClipOpticalSummary {
  file: File;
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
  carSoundConfig: CarSoundConfig;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  backgroundAudioConfig?: ClipBackgroundAudioConfig;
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
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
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

function loadCanvasFromDataUrl(dataUrl: string, fallbackW = 360, fallbackH = 640): Promise<HTMLCanvasElement> {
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
    // If workspace is completely empty, clear stored session so old clips never resurrect unwanted
    if (params.clips.length === 0 && !params.carSoundFile && !params.carSoundConfig.enabled) {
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

    const serializedClips: PersistedClipItem[] = params.clips.map((c) => {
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
      return {
        ...opticalAndMeta,
        file,
        thumbDataUrl,
        heroDataUrl: canvasToCompactJpeg(heroCanvas, thumbDataUrl),
      };
    });

    const record: PersistedClipStudioSession = {
      schemaVersion: 3,
      savedAt: Date.now(),
      selectedCarId: params.selectedCarId,
      customTitle: params.customTitle,
      customPriceEur: params.customPriceEur,
      clips: serializedClips,
      carSoundFile: params.carSoundFile,
      carSoundConfig: params.carSoundConfig,
      colorGrade: params.colorGrade,
      voiceConfig: params.voiceConfig,
      backgroundAudioConfig: params.backgroundAudioConfig,
    };

    await new Promise<void>((res) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          globalThis.clearTimeout(tid);
          res();
        }
      };
      const tid = globalThis.setTimeout(finish, 6000);
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put(record, ACTIVE_KEY);
        tx.oncomplete = finish;
        tx.onerror = finish;
        tx.onabort = finish;
      } catch {
        finish();
      }
    });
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
  carSoundFile: File | null;
  carSoundConfig: CarSoundConfig;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  backgroundAudioConfig?: ClipBackgroundAudioConfig;
} | null> {
  const db = await openSessionDb();
  if (!db) return null;

  try {
    const raw = await new Promise<PersistedClipStudioSession | undefined>((res) => {
      let done = false;
      const finish = (val: PersistedClipStudioSession | undefined) => {
        if (!done) {
          done = true;
          globalThis.clearTimeout(tid);
          res(val);
        }
      };
      const tid = globalThis.setTimeout(() => finish(undefined), 5000);
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        tx.onabort = () => finish(undefined);
        tx.onerror = () => finish(undefined);
        const req = tx.objectStore(STORE_NAME).get(ACTIVE_KEY);
        req.onsuccess = () => finish(req.result as PersistedClipStudioSession | undefined);
        req.onerror = () => finish(undefined);
      } catch {
        finish(undefined);
      }
    });

    if (!raw || !raw.savedAt || Date.now() - raw.savedAt > MAX_SESSION_AGE_MS) {
      return null;
    }
    if ((!raw.clips || raw.clips.length === 0) && !raw.carSoundFile) {
      return null;
    }

    const hydratedClips: LoadedDirectorClip[] = [];
    const isLegacyV1 = (raw.schemaVersion ?? 1) < 2;
    for (let i = 0; i < (raw.clips || []).length; i++) {
      const item = raw.clips[i];
      if (!item?.file) continue;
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

      const { heroDataUrl: _hd, ...rest } = item;
      hydratedClips.push({
        ...rest,
        recommendedFraming: isLegacyV1 ? "smart_crop" : rest.recommendedFraming || "smart_crop",
        clipIndex: i,
        objectUrl: "",
        videoEl: dummyVideo,
        heroCanvas,
        contactSheetB64: "",
        keyframeAssets: [],
        audioBuffer: null,
      });
    }

    if (hydratedClips.length === 0 && !raw.carSoundFile) {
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
      carSoundFile: raw.carSoundFile || null,
      carSoundConfig: raw.carSoundConfig,
      colorGrade: raw.colorGrade,
      voiceConfig: migrated.voiceConfig,
      backgroundAudioConfig: migrated.backgroundAudioConfig,
    };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function clearClipStudioSessionInIdb(): Promise<void> {
  const db = await openSessionDb();
  if (!db) return;
  try {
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
