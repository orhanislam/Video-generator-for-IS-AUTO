/**
 * IS AUTO Varna — Persistent AI Narrator (TTS) Cache
 *
 * Gemini / ElevenLabs / Piper narration can take 5..60 seconds to synthesize on an iPhone. Previously the
 * render pipeline gave TTS a hard 22-second budget and silently rendered the clip WITHOUT a narrator when the
 * engine was slower — which is exactly the "TTS не говори нищо в клипа" bug.
 *
 * This cache stores the final mastered narrator PCM + sample-locked word timings, keyed by
 * (text + voice choice + engine + voice id), in memory AND in IndexedDB, so:
 * - "Преслушай" preview → render reuses the exact same audio instantly (0 network calls),
 * - an iOS Safari reload / checkpoint resume never has to re-synthesize the voice,
 * - re-rendering the same car with the same script is instant.
 */

import type { ScriptSegment, WordTiming } from "../shared/types";

export interface CachedNarration {
  pcm: Float32Array;
  sampleRate: number;
  label: string;
  wordTimings: WordTiming[];
  timedSegments: ScriptSegment[];
  savedAt: number;
}

const DB_NAME = "is-auto-tts-narration-cache";
const DB_VERSION = 1;
const STORE = "narrations";
const MAX_ENTRIES = 24;
const MAX_AGE_MS = 21 * 24 * 60 * 60 * 1000;

const memoryCache = new Map<string, CachedNarration>();

function fnv1a(str: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}_${str.length}`;
}

export function buildNarrationCacheKey(parts: {
  text: string;
  voiceChoice: string;
  engine?: string;
  voiceName?: string;
  elevenLabsVoiceId?: string;
  googleCloudVoiceName?: string;
  hasGeminiKey?: boolean;
  hasElevenLabsKey?: boolean;
  hasGoogleCloudKey?: boolean;
  hasPrebundledMap?: boolean;
}): string {
  const normText = String(parts.text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return `tts_v3_pure_bg::${fnv1a(
    [
      normText,
      parts.voiceChoice,
      parts.engine || "",
      parts.voiceName || "",
      parts.elevenLabsVoiceId || "",
      parts.googleCloudVoiceName || "",
      parts.hasGeminiKey ? "g" : "",
      parts.hasElevenLabsKey ? "e" : "",
      parts.hasGoogleCloudKey ? "c" : "",
      parts.hasPrebundledMap ? "p" : "",
    ].join("§"),
  )}`;
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const done = (db: IDBDatabase | null) => {
      if (settled) {
        if (db) {
          try {
            db.close();
          } catch {}
        }
        return;
      }
      settled = true;
      resolve(db);
    };
    const timer = setTimeout(() => done(null), 2500);
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE);
        }
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        done(req.result);
      };
      req.onerror = () => {
        clearTimeout(timer);
        done(null);
      };
      req.onblocked = () => {
        clearTimeout(timer);
        done(null);
      };
    } catch {
      clearTimeout(timer);
      done(null);
    }
  });
}

export async function loadCachedNarration(key: string): Promise<CachedNarration | null> {
  const mem = memoryCache.get(key);
  if (mem) {
    memoryCache.delete(key);
    memoryCache.set(key, mem);
    return mem;
  }
  const db = await openDb();
  if (!db) return null;
  try {
    const rec = await new Promise<any>((resolve) => {
      try {
        const tx = db.transaction(STORE, "readonly");
        const req = tx.objectStore(STORE).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (!rec || !rec.pcm || !rec.sampleRate) return null;
    if (Date.now() - Number(rec.savedAt || 0) > MAX_AGE_MS) return null;
    const pcm = rec.pcm instanceof Float32Array ? rec.pcm : new Float32Array(rec.pcm);
    if (pcm.length < rec.sampleRate * 0.3) return null;
    const entry: CachedNarration = {
      pcm,
      sampleRate: Number(rec.sampleRate),
      label: String(rec.label || "AI диктор"),
      wordTimings: Array.isArray(rec.wordTimings) ? rec.wordTimings : [],
      timedSegments: Array.isArray(rec.timedSegments) ? rec.timedSegments : [],
      savedAt: Number(rec.savedAt || Date.now()),
    };
    memoryCache.delete(key);
    memoryCache.set(key, entry);
    if (memoryCache.size > 8) {
      const firstKey = memoryCache.keys().next().value;
      if (firstKey && firstKey !== key) memoryCache.delete(firstKey);
    }
    return entry;
  } finally {
    try {
      db.close();
    } catch {}
  }
}

export async function saveCachedNarration(key: string, entry: CachedNarration): Promise<void> {
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  if (memoryCache.size > 8) {
    const firstKey = memoryCache.keys().next().value;
    if (firstKey && firstKey !== key) memoryCache.delete(firstKey);
  }
  const db = await openDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE, "readwrite");
        const store = tx.objectStore(STORE);
        store.put(
          {
            pcm: entry.pcm,
            sampleRate: entry.sampleRate,
            label: entry.label,
            wordTimings: entry.wordTimings,
            timedSegments: entry.timedSegments,
            savedAt: entry.savedAt,
          },
          key,
        );
        // Evict oldest entries by `savedAt` (not lexicographical hash order) beyond MAX_ENTRIES
        const entries: Array<{ key: IDBValidKey; savedAt: number }> = [];
        const curReq = store.openCursor();
        curReq.onsuccess = () => {
          try {
            const cursor = curReq.result;
            if (cursor) {
              entries.push({
                key: cursor.key,
                savedAt: Number((cursor.value as { savedAt?: number } | undefined)?.savedAt || 0),
              });
              cursor.continue();
              return;
            }
            if (entries.length > MAX_ENTRIES) {
              entries.sort((a, b) => a.savedAt - b.savedAt);
              const toDelete = entries.length - MAX_ENTRIES;
              let deleted = 0;
              for (const item of entries) {
                if (deleted >= toDelete) break;
                if (item.key !== key) {
                  store.delete(item.key);
                  deleted++;
                }
              }
            }
          } catch {}
        };
        curReq.onerror = () => {};
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  } finally {
    try {
      db.close();
    } catch {}
  }
}

export function clearNarrationMemoryCache(): void {
  memoryCache.clear();
}
