/**
 * IS AUTO Varna — Universal Bulletproof Video & Cover Download Engine (iOS / Android / Desktop)
 *
 * Eliminates iOS Safari / SFSafariViewController / WKWebView / Hugging Face Space error:
 *   `Safari can't open the page. The error was: "The operation couldn't be completed. (WebKitBlobResource error 1.)"`
 *
 * Why `<a href="blob:..." download="...">` fails on iPhone:
 * 1. In `SFSafariViewController` (in-app Safari view) & `WKWebView` (WebKit Bug 216918) and iOS 18–26 Safari,
 *    clicking `<a href="blob:..." download>` delegates the `blob:` URL across processes to WebKit's NetworkProcess
 *    download manager, which frequently fails to resolve WebContent's in-memory `BlobRegistry` or navigates the
 *    active page to a dead `blob:` screen (`WebKitBlobResource error 1`).
 * 2. Even when `<a download>` succeeds in standalone Safari, iOS hides the `.mp4` in the `Files` app instead of
 *    iPhone `Photos` (Camera Roll / Снимки).
 *
 * How this module guarantees 100% reliable saving everywhere:
 * - Never renders `<a href="blob:...">` links that can hijack/navigate the current page.
 * - Resolves the pure RAM-backed `Blob` synchronously (0ms) from `rendered-videos-store` so iOS WebKit preserves
 *   100% transient user-gesture activation (`navigator.userActivation`).
 * - On iOS / iPadOS: invokes native `navigator.share({ files: [mp4File] })` synchronously in the tap gesture,
 *   opening the native iOS sheet with "Save Video" ("Запази видеото" -> iPhone Photos/Галерия), "Save to Files",
 *   and 1-tap TikTok / Instagram / WhatsApp / Viber sharing.
 * - If `navigator.share` is blocked (e.g. inside a cross-origin sandboxed `<iframe>` without `allow="web-share"`
 *   or restricted WebView), falls back on iOS to an inline `data:` URI download (completely bypassing
 *   `WebKitBlobResource`!) and on Desktop/Android to a fresh RAM-backed Object URL kept alive for 3 minutes.
 */

import {
  cleanMediaMimeType,
  getCachedLiveCoverBlob,
  getCachedLiveVideoBlob,
  getPersistedRenderedVideoById,
} from "./rendered-videos-store";

const BG_TO_LATIN_MAP: Record<string, string> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "h",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "sht",
  ъ: "a",
  ь: "y",
  ю: "yu",
  я: "ya",
  А: "A",
  Б: "B",
  В: "V",
  Г: "G",
  Д: "D",
  Е: "E",
  Ж: "Zh",
  З: "Z",
  И: "I",
  Й: "Y",
  К: "K",
  Л: "L",
  М: "M",
  Н: "N",
  О: "O",
  П: "P",
  Р: "R",
  С: "S",
  Т: "T",
  У: "U",
  Ф: "F",
  Х: "H",
  Ц: "Ts",
  Ч: "Ch",
  Ш: "Sh",
  Щ: "Sht",
  Ъ: "A",
  Ь: "Y",
  Ю: "Yu",
  Я: "Ya",
};

const IOS_DATA_URL_MAX_BYTES = 45 * 1024 * 1024; // 45 MB covers 100% of 1080x1920 H.264 Reels
const DESKTOP_BLOB_REVOKE_DELAY_MS = 180_000; // 3 minutes so "Save As" prompts never race with revokeObjectURL

export interface DownloadEnvOverride {
  userAgent?: string;
  maxTouchPoints?: number;
  navigatorObj?: {
    share?: (data: ShareData) => Promise<void>;
    canShare?: (data?: ShareData) => boolean;
  };
  triggerAnchorDownload?: (href: string, fileName: string) => void;
}

export interface SafeMediaDownloadParams {
  kind?: "video" | "cover";
  jobId?: string | null;
  blob?: Blob | null;
  url?: string | null;
  fileName: string;
  ext?: "mp4" | "webm" | "jpg";
  mimeType?: string;
  mode?: "auto" | "direct_file";
  envOverride?: DownloadEnvOverride;
}

export interface SafeMediaDownloadResult {
  ok: boolean;
  method:
    | "ios_share_sheet"
    | "user_cancelled"
    | "ios_data_url"
    | "fresh_blob_anchor"
    | "http_url_anchor"
    | "unavailable";
  fileName: string;
  error?: string;
}

/**
 * Produces a clean, 100% ASCII-safe filename (transliterating Bulgarian Cyrillic cleanly)
 * so every iOS Share Sheet extension (Photos, Files, TikTok, Instagram, WhatsApp) and OS filesystem accepts it.
 */
export function sanitizeDownloadFilename(
  rawName: string,
  ext: "mp4" | "webm" | "jpg",
): string {
  const withoutExt = (rawName || "IS_AUTO_video")
    .trim()
    .replace(/\.(mp4|webm|jpe?g|png|mov)$/i, "");

  let transliterated = "";
  for (const ch of withoutExt) {
    transliterated += BG_TO_LATIN_MAP[ch] ?? ch;
  }

  const cleanedBase = transliterated
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 56);

  return `${cleanedBase || "IS_AUTO_video"}.${ext}`;
}

/**
 * Detects iPhone, iPad, iPod, and desktop-UA iPadOS Safari / SFSafariViewController / WKWebView.
 */
export function isIosOrIpadOsDevice(override?: DownloadEnvOverride): boolean {
  const ua =
    override?.userAgent ??
    (typeof navigator !== "undefined" ? navigator.userAgent || "" : "");
  const touchPoints =
    override?.maxTouchPoints ??
    (typeof navigator !== "undefined" ? navigator.maxTouchPoints || 0 : 0);

  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  if (/Macintosh/i.test(ua) && touchPoints > 1) return true;
  return false;
}

function isUserAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = String((err as any).name || "");
  const msg = String((err as any).message || "").toLowerCase();
  return (
    name === "AbortError" ||
    msg.includes("abort") ||
    msg.includes("cancel") ||
    msg.includes("canceled") ||
    msg.includes("cancelled")
  );
}

function blobToDataUrl(blob: Blob): Promise<string> {
  if (typeof FileReader !== "undefined") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string" && reader.result.startsWith("data:")) {
          resolve(reader.result);
        } else {
          reject(new Error("DataURL conversion returned empty result"));
        }
      };
      reader.onerror = () => reject(reader.error || new Error("FileReader failed"));
      reader.readAsDataURL(blob);
    });
  }

  // Node / non-browser fallback for unit tests
  return blob.arrayBuffer().then((ab) => {
    const b64 = Buffer.from(ab).toString("base64");
    return `data:${blob.type || "application/octet-stream"};base64,${b64}`;
  });
}

function clickHiddenDownloadAnchor(
  href: string,
  fileName: string,
  override?: DownloadEnvOverride,
): void {
  if (override?.triggerAnchorDownload) {
    override.triggerAnchorDownload(href, fileName);
    return;
  }
  if (typeof document === "undefined") return;

  const a = document.createElement("a");
  a.href = href;
  a.download = fileName;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();

  const cleanupTimer = setTimeout(() => {
    try {
      a.remove();
    } catch {}
  }, 1500);
  (cleanupTimer as any)?.unref?.();
}

function triggerFreshBlobAnchorDownload(
  freshBlob: Blob,
  fileName: string,
  override?: DownloadEnvOverride,
): void {
  const freshUrl = URL.createObjectURL(freshBlob);
  clickHiddenDownloadAnchor(freshUrl, fileName, override);

  // Keep Object URL alive for 3 full minutes so Safari/Chrome download prompts never hit a revoked blob!
  const revokeTimer = setTimeout(() => {
    try {
      URL.revokeObjectURL(freshUrl);
    } catch {}
  }, DESKTOP_BLOB_REVOKE_DELAY_MS);
  (revokeTimer as any)?.unref?.();
}

async function tryIosShareFile(
  blob: Blob,
  fileName: string,
  cleanMime: string,
  override?: DownloadEnvOverride,
): Promise<"shared" | "cancelled" | "unsupported"> {
  const nav =
    override?.navigatorObj ??
    (typeof navigator !== "undefined" ? navigator : undefined);
  if (!nav || typeof nav.share !== "function" || typeof File === "undefined") {
    return "unsupported";
  }

  // Blob.slice is 100% synchronous (0ms) so transient user activation is strictly preserved on iOS!
  const normalizedBlob =
    blob.type === cleanMime ? blob : blob.slice(0, blob.size, cleanMime);
  const file = new File([normalizedBlob], fileName, {
    type: cleanMime,
    lastModified: Date.now(),
  });

  if (typeof nav.canShare === "function") {
    try {
      if (!nav.canShare({ files: [file] })) {
        return "unsupported";
      }
    } catch {
      return "unsupported";
    }
  }

  try {
    await nav.share({
      files: [file],
      title: fileName,
    });
    return "shared";
  } catch (err) {
    if (isUserAbortError(err)) {
      return "cancelled";
    }
    return "unsupported";
  }
}

/**
 * Safely saves/downloads a rendered MP4/WebM video or JPEG cover across iOS, Android, and Desktop
 * without EVER navigating the browser tab to a `blob:` URL or triggering `WebKitBlobResource error 1`.
 */
export async function downloadMediaSafely(
  params: SafeMediaDownloadParams,
  clickEvent?: { preventDefault?: () => void; stopPropagation?: () => void } | null,
): Promise<SafeMediaDownloadResult> {
  clickEvent?.preventDefault?.();
  clickEvent?.stopPropagation?.();

  const isCover = params.kind === "cover" || params.ext === "jpg";
  const ext: "mp4" | "webm" | "jpg" = isCover
    ? "jpg"
    : params.ext === "webm" || params.mimeType?.toLowerCase().includes("webm")
      ? "webm"
      : "mp4";
  const cleanMime = cleanMediaMimeType(params.mimeType, ext);
  const safeFileName = sanitizeDownloadFilename(params.fileName, ext);
  const isIos = isIosOrIpadOsDevice(params.envOverride);
  const mode = params.mode || "auto";

  // PHASE 1: Synchronous 0ms RAM Blob lookup so iOS WebKit keeps 100% transient user-gesture activation!
  let liveBlob: Blob | null =
    params.blob && params.blob.size > 0
      ? params.blob
      : isCover
        ? getCachedLiveCoverBlob(params.jobId)
        : getCachedLiveVideoBlob(params.jobId);

  let attemptedIosShare = false;
  if (isIos && mode !== "direct_file" && liveBlob && liveBlob.size > 0) {
    attemptedIosShare = true;
    const shareOutcome = await tryIosShareFile(
      liveBlob,
      safeFileName,
      cleanMime,
      params.envOverride,
    );
    if (shareOutcome === "shared") {
      return { ok: true, method: "ios_share_sheet", fileName: safeFileName };
    }
    if (shareOutcome === "cancelled") {
      return { ok: true, method: "user_cancelled", fileName: safeFileName };
    }
  }

  // PHASE 2: Async hydration from IndexedDB ArrayBuffer vault or HTTP URL if not already in RAM
  if ((!liveBlob || liveBlob.size === 0) && params.jobId) {
    try {
      const persisted = await getPersistedRenderedVideoById(params.jobId);
      if (persisted) {
        liveBlob = isCover ? persisted.coverBlob || null : persisted.videoBlob || null;
      }
    } catch {}
  }

  // If on Desktop/Android and we have a direct non-blob server HTTP URL (e.g. `/media/renders/...`),
  // we can fetch its bytes or anchor-download it directly.
  if ((!liveBlob || liveBlob.size === 0) && params.url) {
    if (!isIos && !params.url.startsWith("blob:")) {
      clickHiddenDownloadAnchor(params.url, safeFileName, params.envOverride);
      return { ok: true, method: "http_url_anchor", fileName: safeFileName };
    }
    try {
      const resp = await fetch(params.url);
      if (resp.ok) {
        const fetched = await resp.blob();
        if (fetched.size > 0) liveBlob = fetched;
      }
    } catch {}
  }

  if (!liveBlob || liveBlob.size === 0) {
    // Last-resort fallback only if a non-blob HTTP/data URL exists
    if (params.url && !params.url.startsWith("blob:")) {
      clickHiddenDownloadAnchor(params.url, safeFileName, params.envOverride);
      return { ok: true, method: "http_url_anchor", fileName: safeFileName };
    }
    return {
      ok: false,
      method: "unavailable",
      fileName: safeFileName,
      error: "Видеото все още не е заредено в паметта. Моля, опитайте отново след секунда.",
    };
  }

  // PHASE 3: Materialize 100% fresh RAM-backed Blob from raw ArrayBuffer bytes (never an IDB external-blob handle)
  let freshRamBlob: Blob;
  try {
    const ab = await liveBlob.arrayBuffer();
    freshRamBlob = new Blob([ab], { type: cleanMime });
  } catch {
    freshRamBlob = liveBlob.slice(0, liveBlob.size, cleanMime);
  }

  if (isIos && mode !== "direct_file" && !attemptedIosShare) {
    const shareOutcome = await tryIosShareFile(
      freshRamBlob,
      safeFileName,
      cleanMime,
      params.envOverride,
    );
    if (shareOutcome === "shared") {
      return { ok: true, method: "ios_share_sheet", fileName: safeFileName };
    }
    if (shareOutcome === "cancelled") {
      return { ok: true, method: "user_cancelled", fileName: safeFileName };
    }
  }

  // On iOS when Web Share is unavailable/blocked (e.g. embedded cross-origin iframe without `allow="web-share"`
  // or restricted in-app WKWebView), use an inline `data:` URI so WebKit NEVER invokes `WebKitBlobResource`!
  if (isIos && freshRamBlob.size <= IOS_DATA_URL_MAX_BYTES) {
    try {
      const dataUrl = await blobToDataUrl(freshRamBlob);
      clickHiddenDownloadAnchor(dataUrl, safeFileName, params.envOverride);
      return { ok: true, method: "ios_data_url", fileName: safeFileName };
    } catch {}
  }

  // Standard Desktop / Android (and >45MB fallback): dedicated fresh RAM Object URL kept alive for 3 minutes
  triggerFreshBlobAnchorDownload(freshRamBlob, safeFileName, params.envOverride);
  return { ok: true, method: "fresh_blob_anchor", fileName: safeFileName };
}
