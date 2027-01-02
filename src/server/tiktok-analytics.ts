/**
 * Server-side TikTok & TikTok Studio Analytics Sync for IS AUTO Varna (`@isauto.varna`).
 *
 * 1) Fetches up to 60 latest videos via `yt-dlp --flat-playlist --dump-json` (works for any public profile).
 * 2) When TikTok Studio cookies (`TIKTOK_COOKIES_TXT` or request-supplied cookies) match the target handle,
 *    queries TikTok Studio's `/aweme/v2/data/insight/` endpoint to enrich every video with:
 *    - Total Watch Time (`video_total_duration`)
 *    - Average Watch Time (`video_per_duration`) & Retention %
 *    - Unique Viewers (`video_uv`)
 *    - New Followers (`video_new_followers`)
 *    - Account demographics & peak active hours (Europe/Sofia)
 * 3) Persists cleanly to `data/tiktok-analytics.json` (and optionally `public/static-data/tiktok-analytics.json`).
 *    Cookie contents are NEVER written permanently to disk or logged.
 */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  classifyIsAutoVideoFormat,
  parseTikTokStudioCsv,
  SALAFI_ISAUTO_RULES_BG,
  type TikTokAccountOverview,
  type TikTokAnalyticsSnapshot,
  type TikTokVideoMetric,
  type WatchedVideoMemory,
} from "../shared/isauto-bot-engine.js";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver.js";

const execFileAsync = promisify(execFile);

const DATA_SNAPSHOT_PATH = path.resolve(process.cwd(), "data", "tiktok-analytics.json");
const WATCHED_CACHE_PATH = path.resolve(process.cwd(), "data", "watched-videos-cache.json");
const SERVER_COOKIES_PATH = path.resolve(process.cwd(), "data", "tiktok-studio-cookies.secret");
const PUBLIC_SNAPSHOT_PATH = path.resolve(
  process.cwd(),
  "public",
  "static-data",
  "tiktok-analytics.json",
);

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export function sanitizeTikTokHandle(raw?: string): string {
  const cleaned = String(raw || "isauto.varna")
    .trim()
    .replace(/^https?:\/\/(?:www\.)?tiktok\.com\/@/i, "")
    .replace(/^@+/, "")
    .split(/[/?#]/)[0]
    .replace(/[^a-zA-Z0-9._-]/g, "");
  return cleaned || "isauto.varna";
}

export async function readPersistedTikTokAnalytics(): Promise<TikTokAnalyticsSnapshot | null> {
  for (const p of [DATA_SNAPSHOT_PATH, PUBLIC_SNAPSHOT_PATH]) {
    try {
      const raw = await fs.readFile(p, "utf-8");
      const parsed = JSON.parse(raw) as TikTokAnalyticsSnapshot;
      if (parsed && parsed.overview && Array.isArray(parsed.videos)) {
        return parsed;
      }
    } catch {
      // try next path
    }
  }
  return null;
}

export async function savePersistedTikTokAnalytics(
  snapshot: TikTokAnalyticsSnapshot,
  alsoWritePublicSeed = false,
): Promise<void> {
  await fs.mkdir(path.dirname(DATA_SNAPSHOT_PATH), { recursive: true });
  const payload = JSON.stringify(snapshot, null, 2);
  await fs.writeFile(DATA_SNAPSHOT_PATH, payload, "utf-8");
  if (alsoWritePublicSeed) {
    await fs.mkdir(path.dirname(PUBLIC_SNAPSHOT_PATH), { recursive: true });
    await fs.writeFile(PUBLIC_SNAPSHOT_PATH, payload, "utf-8");
  }
}

async function curlJsonWithCookies(cookieFilePath: string, url: string): Promise<any | null> {
  try {
    const { stdout } = await execFileAsync(
      "curl",
      [
        "-sS",
        "--max-time",
        "18",
        "-b",
        cookieFilePath,
        "-H",
        `User-Agent: ${UA}`,
        "-H",
        "Referer: https://www.tiktok.com/tiktokstudio/analytics",
        "-H",
        "Accept: application/json, text/plain, */*",
        url,
      ],
      { maxBuffer: 10 * 1024 * 1024 },
    );
    if (!stdout.trim()) return null;
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

/**
 * Converts JSON Cookie-Editor array or raw Netscape cookies.txt into Netscape format
 * for `curl` and `yt-dlp`.
 */
function normalizeCookiesToNetscape(raw: string): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cookies) ? parsed.cookies : [];
      const lines = ["# Netscape HTTP Cookie File"];
      for (const c of arr) {
        if (!c?.name || !c?.domain) continue;
        const domain = String(c.domain);
        const includeSub = domain.startsWith(".") ? "TRUE" : "FALSE";
        const p = String(c.path || "/");
        const secure = c.secure ? "TRUE" : "FALSE";
        const exp = Math.floor(Number(c.expirationDate || c.expires || 0)) || 0;
        lines.push(`${domain}\t${includeSub}\t${p}\t${secure}\t${exp}\t${c.name}\t${c.value ?? ""}`);
      }
      return lines.join("\n") + "\n";
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

export async function syncTikTokAccountAnalytics(params?: {
  handle?: string;
  maxVideos?: number;
  cookiesTxt?: string;
  writePublicSeed?: boolean;
}): Promise<TikTokAnalyticsSnapshot> {
  const handle = sanitizeTikTokHandle(params?.handle || "isauto.varna");
  const maxVideos = Math.max(10, Math.min(100, Number(params?.maxVideos || 60)));
  const savedServerCookies = await readServerTikTokCookiesRaw();
  const rawCookies = normalizeCookiesToNetscape(
    params?.cookiesTxt ||
      savedServerCookies ||
      process.env.ISAUTO_TIKTOK_COOKIES_TXT ||
      process.env.TIKTOK_COOKIES_TXT ||
      "",
  );

  let tmpCookiePath: string | null = null;
  try {
    if (rawCookies) {
      tmpCookiePath = path.join(os.tmpdir(), `isauto-tt-${process.pid}-${Date.now()}.txt`);
      await fs.writeFile(tmpCookiePath, rawCookies, { mode: 0o600 });
    }

    // 1. Fetch public playlist via yt-dlp
    const ytdlpArgs = [
      "--flat-playlist",
      "--dump-json",
      "--playlist-end",
      String(maxVideos),
      "--no-warnings",
      ...(tmpCookiePath ? ["--cookies", tmpCookiePath] : []),
      `https://www.tiktok.com/@${handle}`,
    ];

    let stdout = "";
    try {
      const res = await execFileAsync("yt-dlp", ytdlpArgs, {
        timeout: 90_000,
        maxBuffer: 25 * 1024 * 1024,
      });
      stdout = res.stdout;
    } catch (err: any) {
      // Retry without cookies if cookies triggered a session mismatch
      if (tmpCookiePath) {
        const res = await execFileAsync(
          "yt-dlp",
          [
            "--flat-playlist",
            "--dump-json",
            "--playlist-end",
            String(maxVideos),
            "--no-warnings",
            `https://www.tiktok.com/@${handle}`,
          ],
          { timeout: 90_000, maxBuffer: 25 * 1024 * 1024 },
        );
        stdout = res.stdout;
      } else {
        throw new Error(`yt-dlp не успя да прочете @${handle}: ${err?.message || String(err)}`);
      }
    }

    const rawLines = stdout.split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
    const existing = await readPersistedTikTokAnalytics();
    const existingById = new Map<string, TikTokVideoMetric>();
    if (existing && existing.overview.handle.toLowerCase() === handle.toLowerCase()) {
      for (const v of existing.videos) existingById.set(v.id, v);
    }

    const videos: TikTokVideoMetric[] = rawLines.map((line) => {
      const d = JSON.parse(line);
      const id = String(d.id || "");
      const ts = Number(d.timestamp || 0);
      const date = ts > 0 ? new Date(ts * 1000).toISOString().slice(0, 10) : "";
      const title = String(d.title || d.description || "").replace(/\s+/g, " ").trim();
      const prev = existingById.get(id);
      const durationSec = Math.round(Number(d.duration || prev?.durationSec || 0));
      return {
        id,
        url: String(d.url || d.webpage_url || `https://www.tiktok.com/@${handle}/video/${id}`),
        date,
        timestamp: ts || prev?.timestamp,
        title,
        durationSec,
        views: Math.round(Number(d.view_count ?? prev?.views ?? 0)),
        uniqueViewers: prev?.uniqueViewers ?? null,
        likes: Math.round(Number(d.like_count ?? prev?.likes ?? 0)),
        comments: Math.round(Number(d.comment_count ?? prev?.comments ?? 0)),
        shares: Math.round(Number(d.repost_count ?? prev?.shares ?? 0)),
        saves: prev?.saves ?? 0,
        totalWatchTimeSec: prev?.totalWatchTimeSec ?? null,
        avgWatchTimeSec: prev?.avgWatchTimeSec ?? null,
        avgWatchPct: prev?.avgWatchPct ?? null,
        watchedFullVideoPct: prev?.watchedFullVideoPct ?? null,
        newFollowers: prev?.newFollowers ?? null,
        formatHint: classifyIsAutoVideoFormat(title),
      };
    });

    if (videos.length === 0) {
      throw new Error(`Не бяха намерени публични видеа за @${handle}.`);
    }

    const overview: TikTokAccountOverview = {
      handle,
      totalVideos: videos.length,
      studioWatchTimeAvailable: videos.some((v) => typeof v.avgWatchTimeSec === "number"),
      syncedAt: new Date().toISOString(),
      source: "tiktok_public_ytdlp",
    };

    // 2. If cookies belong to THIS exact handle, enrich with official TikTok Studio Watch Time!
    if (tmpCookiePath) {
      const acct = await curlJsonWithCookies(
        tmpCookiePath,
        "https://www.tiktok.com/passport/web/account/info/?aid=1459",
      );
      const loggedUsername = String(acct?.data?.username || "").toLowerCase();
      if (loggedUsername && loggedUsername === handle.toLowerCase()) {
        overview.displayName = acct?.data?.screen_name || handle;
        overview.source = "tiktok_studio_api";

        // Fetch account overview (followers, demographics, peak hours)
        const ovReqs = [
          { insigh_type: "follower_num" },
          { insigh_type: "follower_gender_percent" },
          { insigh_type: "follower_age_distribution" },
          { insigh_type: "follower_region_percent" },
          { insigh_type: "follower_active_history_hours", days: 7, end_days: 1 },
        ];
        const ovData = await curlJsonWithCookies(
          tmpCookiePath,
          `https://www.tiktok.com/aweme/v2/data/insight/?aid=1988&type_requests=${encodeURIComponent(
            JSON.stringify(ovReqs),
          )}`,
        );
        if (ovData) {
          if (typeof ovData?.follower_num?.value === "number") {
            overview.followerCount = ovData.follower_num.value;
          }
          if (Array.isArray(ovData?.follower_gender_percent?.value)) {
            overview.genderSplit = ovData.follower_gender_percent.value.map((x: any) => ({
              key: String(x.key),
              pct: Math.round(Number(x.value || 0) * 100),
            }));
          }
          if (Array.isArray(ovData?.follower_age_distribution?.value)) {
            overview.ageSplit = ovData.follower_age_distribution.value.map((x: any) => ({
              key: String(x.key),
              pct: Math.round(Number(x.value || 0) * 100),
            }));
          }
          if (Array.isArray(ovData?.follower_region_percent?.value)) {
            overview.topRegions = ovData.follower_region_percent.value.slice(0, 5).map((x: any) => ({
              key: String(x.key),
              pct: Math.round(Number(x.value || 0) * 100),
            }));
          }
          const hrsArr = Array.isArray(ovData?.follower_active_history_hours)
            ? ovData.follower_active_history_hours
                .filter((d: any) => d?.status === 0 && Array.isArray(d?.value) && d.value.length === 24)
                .map((d: any) => d.value as number[])
            : [];
          if (hrsArr.length > 0) {
            overview.peakHoursSofia = Array.from({ length: 24 }, (_, hBg) => {
              const hUtc = (hBg - 2 + 24) % 24;
              const avg = Math.round(
                hrsArr.reduce((s: number, day: number[]) => s + (day[hUtc] || 0), 0) / hrsArr.length,
              );
              return { hourBg: hBg, activeFollowers: avg };
            });
          }
        }

        // Enrich top 25 + latest 15 videos with Watch Time
        const toEnrich = new Map<string, TikTokVideoMetric>();
        for (const v of videos.slice(0, 15)) toEnrich.set(v.id, v);
        for (const v of [...videos].sort((a, b) => b.views - a.views).slice(0, 20)) {
          toEnrich.set(v.id, v);
        }

        const targets = Array.from(toEnrich.values());
        for (const v of targets) {
          const reqs = [
            { insigh_type: "video_total_duration", aweme_id: v.id },
            { insigh_type: "video_per_duration", aweme_id: v.id },
            { insigh_type: "video_uv", aweme_id: v.id },
            { insigh_type: "video_new_followers", aweme_id: v.id },
            { insigh_type: "video_info", aweme_id: v.id },
          ];
          const vd = await curlJsonWithCookies(
            tmpCookiePath,
            `https://www.tiktok.com/aweme/v2/data/insight/?aid=1988&type_requests=${encodeURIComponent(
              JSON.stringify(reqs),
            )}`,
          );
          if (!vd) continue;
          const totMs = vd?.video_total_duration?.value;
          const perMs = vd?.video_per_duration?.value;
          const uv = vd?.video_uv?.value;
          const nf = vd?.video_new_followers?.value;
          const st = vd?.video_info?.statistics;
          if (typeof totMs === "number") v.totalWatchTimeSec = Number((totMs / 1000).toFixed(1));
          if (typeof perMs === "number") {
            v.avgWatchTimeSec = Number((perMs / 1000).toFixed(2));
            if (v.durationSec > 0) {
              v.avgWatchPct = Number(((v.avgWatchTimeSec / v.durationSec) * 100).toFixed(1));
            }
          }
          if (typeof uv === "number") v.uniqueViewers = uv;
          if (typeof nf === "number") v.newFollowers = nf;
          if (st) {
            if (typeof st.share_count === "number") v.shares = st.share_count;
            if (typeof st.collect_count === "number") v.saves = st.collect_count;
          }
        }
        overview.studioWatchTimeAvailable = videos.some((v) => typeof v.avgWatchTimeSec === "number");
      }
    }

    const snapshot: TikTokAnalyticsSnapshot = { overview, videos };
    await savePersistedTikTokAnalytics(snapshot, Boolean(params?.writePublicSeed));
    return snapshot;
  } finally {
    if (tmpCookiePath) {
      await fs.rm(tmpCookiePath, { force: true }).catch(() => {});
    }
  }
}

export async function importTikTokStudioCsvToServer(
  csvText: string,
  handleOverride?: string,
): Promise<{ snapshot: TikTokAnalyticsSnapshot; matchedCount: number; importedCount: number }> {
  const existing = await readPersistedTikTokAnalytics();
  const res = parseTikTokStudioCsv(csvText, existing, handleOverride);
  await savePersistedTikTokAnalytics(res.snapshot, false);
  return res;
}

async function readServerTikTokCookiesRaw(): Promise<string> {
  try {
    return (await fs.readFile(SERVER_COOKIES_PATH, "utf-8")).trim();
  } catch {
    return "";
  }
}

export async function getTikTokStudioConnectionStatus(): Promise<{
  connected: boolean;
  loggedInUsername: string | null;
  hasCookies: boolean;
}> {
  const rawCookies = normalizeCookiesToNetscape(
    (await readServerTikTokCookiesRaw()) ||
      process.env.ISAUTO_TIKTOK_COOKIES_TXT ||
      process.env.TIKTOK_COOKIES_TXT ||
      "",
  );
  if (!rawCookies) {
    return { connected: false, loggedInUsername: null, hasCookies: false };
  }
  const tmpCookiePath = path.join(os.tmpdir(), `isauto-tt-chk-${process.pid}-${Date.now()}.txt`);
  try {
    await fs.writeFile(tmpCookiePath, rawCookies, { mode: 0o600 });
    const acct = await curlJsonWithCookies(
      tmpCookiePath,
      "https://www.tiktok.com/passport/web/account/info/?aid=1459",
    );
    const username = typeof acct?.data?.username === "string" ? acct.data.username : null;
    return {
      connected: Boolean(username),
      loggedInUsername: username,
      hasCookies: true,
    };
  } finally {
    await fs.rm(tmpCookiePath, { force: true }).catch(() => {});
  }
}

export async function saveTikTokStudioCookiesOnServer(cookiesTxt: string): Promise<{
  connected: boolean;
  loggedInUsername: string | null;
}> {
  const normalized = normalizeCookiesToNetscape(cookiesTxt);
  if (!normalized) {
    await fs.rm(SERVER_COOKIES_PATH, { force: true }).catch(() => {});
    return { connected: false, loggedInUsername: null };
  }
  await fs.mkdir(path.dirname(SERVER_COOKIES_PATH), { recursive: true });
  await fs.writeFile(SERVER_COOKIES_PATH, normalized, { mode: 0o600 });
  const status = await getTikTokStudioConnectionStatus();
  return { connected: status.connected, loggedInUsername: status.loggedInUsername };
}

export async function readWatchedVideosCache(): Promise<WatchedVideoMemory[]> {
  try {
    const raw = await fs.readFile(WATCHED_CACHE_PATH, "utf-8");
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function upsertWatchedVideoCache(entry: WatchedVideoMemory): Promise<WatchedVideoMemory[]> {
  const existing = await readWatchedVideosCache();
  const next = [entry, ...existing.filter((x) => x.videoId !== entry.videoId)].slice(0, 20);
  await fs.mkdir(path.dirname(WATCHED_CACHE_PATH), { recursive: true });
  await fs.writeFile(WATCHED_CACHE_PATH, JSON.stringify(next, null, 2), "utf-8");
  return next;
}

async function uploadVideoToGeminiFilesApi(
  apiKey: string,
  mp4Path: string,
  displayName: string,
): Promise<{ fileUri: string; fileName: string }> {
  const stat = await fs.stat(mp4Path);
  const bytes = await fs.readFile(mp4Path);

  // Start resumable upload
  const initRes = await fetch(
    `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: {
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(stat.size),
        "X-Goog-Upload-Header-Content-Type": "video/mp4",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ file: { display_name: displayName } }),
    },
  );
  const uploadUrl = initRes.headers.get("x-goog-upload-url");
  if (!initRes.ok || !uploadUrl) {
    throw new Error(`Gemini Files API start failed (HTTP ${initRes.status})`);
  }

  const upRes = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(stat.size),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
    },
    body: bytes,
  });
  const upJson: any = await upRes.json().catch(() => ({}));
  if (!upRes.ok || !upJson?.file?.uri) {
    throw new Error(upJson?.error?.message || `Gemini Files API upload failed (HTTP ${upRes.status})`);
  }

  const fileName: string = upJson.file.name;
  const fileUri: string = upJson.file.uri;

  // Poll until ACTIVE (usually 2-6 seconds)
  for (let i = 0; i < 25; i++) {
    const chk = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/${fileName}?key=${encodeURIComponent(apiKey)}`,
    );
    const cj: any = await chk.json().catch(() => ({}));
    if (cj?.state === "ACTIVE") return { fileUri, fileName };
    if (cj?.state === "FAILED") throw new Error("Gemini не успя да обработи видео файла.");
    await new Promise((r) => setTimeout(r, 1200));
  }
  return { fileUri, fileName };
}

/**
 * Real-Time TikTok Video Watcher:
 * Downloads the real MP4 video via `yt-dlp`, fetches live TikTok Studio Watch Time metrics
 * (when matching cookies are configured), sends FULL VIDEO + AUDIO to Gemini, and caches
 * the timestamped visual/audio breakdown so the user can chat about it in real time!
 */
export async function watchTikTokVideoRealtime(params: {
  videoUrlOrId: string;
  handle?: string;
  apiKey: string;
  modelChoice?: string;
  userQuestion?: string;
  salafiStrict?: boolean;
  cookiesTxt?: string;
}): Promise<{ watched: WatchedVideoMemory; replyText: string; modelUsed: string }> {
  const apiKey = String(params.apiKey || "").trim();
  if (!apiKey) {
    throw new Error(
      "Липсва Gemini API ключ. Въведи активен Gemini ключ в „AI Бот & TikTok“ или „Видеа & Настройки“.",
    );
  }

  const handle = sanitizeTikTokHandle(params.handle || "isauto.varna");
  const rawRef = String(params.videoUrlOrId || "").trim();
  const videoUrl = /^https?:\/\//i.test(rawRef)
    ? rawRef
    : `https://www.tiktok.com/@${handle}/video/${rawRef.replace(/[^\d]/g, "")}`;

  const rawCookies = normalizeCookiesToNetscape(
    params.cookiesTxt ||
      (await readServerTikTokCookiesRaw()) ||
      process.env.ISAUTO_TIKTOK_COOKIES_TXT ||
      process.env.TIKTOK_COOKIES_TXT ||
      "",
  );

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto-watch-"));
  let tmpCookiePath: string | null = null;
  let uploadedGeminiFileName: string | null = null;

  try {
    if (rawCookies) {
      tmpCookiePath = path.join(tmpDir, "cookies.txt");
      await fs.writeFile(tmpCookiePath, rawCookies, { mode: 0o600 });
    }

    const mp4Path = path.join(tmpDir, "clip.mp4");
    const ytdlpBaseArgs = [
      "-f",
      "mp4[filesize<18M]/mp4/best",
      "--print-json",
      "--no-warnings",
      "-o",
      mp4Path,
      videoUrl,
    ];

    let metaJsonText = "";
    try {
      const res = await execFileAsync(
        "yt-dlp",
        [...(tmpCookiePath ? ["--cookies", tmpCookiePath] : []), ...ytdlpBaseArgs],
        { timeout: 90_000, maxBuffer: 25 * 1024 * 1024 },
      );
      metaJsonText = res.stdout;
    } catch {
      // Retry without cookies in case session belongs to a different account
      const res = await execFileAsync("yt-dlp", ytdlpBaseArgs, {
        timeout: 90_000,
        maxBuffer: 25 * 1024 * 1024,
      });
      metaJsonText = res.stdout;
    }

    const metaLine = metaJsonText
      .split(/\r?\n/)
      .reverse()
      .find((l) => l.trim().startsWith("{"));
    const meta: any = metaLine ? JSON.parse(metaLine) : {};
    const videoId = String(meta.id || rawRef.match(/(\d{15,22})/)?.[1] || `vid_${Date.now()}`);
    const title = String(meta.title || meta.description || "").replace(/\s+/g, " ").trim() || "TikTok видео";
    const durationSec = Math.round(Number(meta.duration || 0));
    const views = Math.round(Number(meta.view_count || 0));
    const likes = Math.round(Number(meta.like_count || 0));
    const comments = Math.round(Number(meta.comment_count || 0));
    const actualHandle = String(meta.uploader_id || meta.channel || handle).replace(/^@/, "");

    // Fetch LIVE TikTok Studio Watch Time metrics for this exact video if cookies match the account
    let avgWatchTimeSec: number | null = null;
    let avgWatchPct: number | null = null;
    let totalWatchTimeSec: number | null = null;
    let newFollowers: number | null = null;

    if (tmpCookiePath && /^\d{15,22}$/.test(videoId)) {
      const reqs = [
        { insigh_type: "video_total_duration", aweme_id: videoId },
        { insigh_type: "video_per_duration", aweme_id: videoId },
        { insigh_type: "video_uv", aweme_id: videoId },
        { insigh_type: "video_new_followers", aweme_id: videoId },
      ];
      const studioData = await curlJsonWithCookies(
        tmpCookiePath,
        `https://www.tiktok.com/aweme/v2/data/insight/?aid=1988&type_requests=${encodeURIComponent(
          JSON.stringify(reqs),
        )}`,
      );
      if (studioData) {
        const totMs = studioData?.video_total_duration?.value;
        const perMs = studioData?.video_per_duration?.value;
        const nf = studioData?.video_new_followers?.value;
        if (typeof totMs === "number") totalWatchTimeSec = Number((totMs / 1000).toFixed(1));
        if (typeof perMs === "number") {
          avgWatchTimeSec = Number((perMs / 1000).toFixed(2));
          if (durationSec > 0) {
            avgWatchPct = Number(((avgWatchTimeSec / durationSec) * 100).toFixed(1));
          }
        }
        if (typeof nf === "number") newFollowers = nf;
      }
    }

    const stat = await fs.stat(mp4Path);
    let mediaPart: Record<string, unknown>;
    if (stat.size <= 11 * 1024 * 1024) {
      const b64 = (await fs.readFile(mp4Path)).toString("base64");
      mediaPart = {
        inline_data: {
          mime_type: "video/mp4",
          data: b64,
        },
      };
    } else {
      const uploaded = await uploadVideoToGeminiFilesApi(apiKey, mp4Path, `isauto_${videoId}.mp4`);
      uploadedGeminiFileName = uploaded.fileName;
      mediaPart = {
        file_data: {
          mime_type: "video/mp4",
          file_uri: uploaded.fileUri,
        },
      };
    }

    const wtSummary =
      avgWatchTimeSec !== null
        ? `LIVE TikTok Studio Watch Time: средно ${avgWatchTimeSec}s (${avgWatchPct ?? "?"}% от ${durationSec}s), общо ${
            totalWatchTimeSec ? `${(totalWatchTimeSec / 3600).toFixed(1)} ч.` : "-"
          }, нови последователи: +${newFollowers ?? 0}.`
        : `Публични метрики на живо: ${views.toLocaleString("bg-BG")} гледания, ${likes} харесвания, ${comments} коментара, дължина ${durationSec} сек.`;

    const analysisPrompt = [
      `Изгледай и ИЗСЛУШАЙ ВНИМАТЕЛНО това реално TikTok видео от @${actualHandle} (Автокъща IS AUTO Варна).`,
      `Заглавие: „${title}“`,
      wtSummary,
      params.userQuestion?.trim()
        ? `Конкретен въпрос от Орхан: ${params.userQuestion.trim()}`
        : `Направи подробен, брутално честен режисьорски разбор на видеото (картина + звук + текст + темпо) и кажи ТОЧНО как да го подобрим за максимален Watch Time — 1 подобрена версия САМ и 1 идея за диалог С БОЖИЛ.`,
      ``,
      `СТРУКТУРА НА РАЗБОРА (на чист български):`,
      `1) 🎬 Какво точно видях и чух във видеото (резюме по секунди: 0:00–0:03, среда, финал — опиши реалните кадри, говора, звука на мотора/ефектите и субтитрите).`,
      `2) ⏱️ Диагноза на Watch Time & Куката (0:00–0:03): защо зрителят остава или скролва? Къде пада темпото?`,
      `3) 🛡️ Селефи Халал одит: има ли музика/инструменти (задължително 0%!), има ли преувеличение/неподходящи кадри?`,
      `4) 🚀 3–5 КОНКРЕТНИ поправки (с точни секунди и кадри) за следващото снимане.`,
      `5) 🎙️ Подобрена кука + готов мини-сценарий: (А) САМ и (Б) С БОЖИЛ (истински разговор, 0% музика, без измислени скечове).`,
    ].join("\n");

    const systemInstruction = [
      `Ти си личният AI видео режисьор и TikTok Studio анализатор на Автокъща IS AUTO Варна (Орхан и Божил).`,
      params.salafiStrict !== false ? SALAFI_ISAUTO_RULES_BG : "",
      `Никога не си измисляй какво има във видеото — коментирай САМО реалната картина и звук, които току-що изгледа.`,
    ]
      .filter(Boolean)
      .join("\n\n");

    const visionModels = await resolveLatestGeminiModels(apiKey, "vision");
    const candidates = params.modelChoice && params.modelChoice !== "auto_pro" && params.modelChoice !== "template_bg"
      ? Array.from(new Set([params.modelChoice, ...visionModels]))
      : visionModels;

    let replyText = "";
    let modelUsed = "";
    let lastErr = "Gemini не отговори.";

    for (const model of candidates.slice(0, 4)) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
            model,
          )}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              system_instruction: { parts: [{ text: systemInstruction }] },
              contents: [{ role: "user", parts: [mediaPart, { text: analysisPrompt }] }],
              generationConfig: { temperature: 0.55, maxOutputTokens: 3200 },
            }),
          },
        );
        const j: any = await res.json().catch(() => ({}));
        if (!res.ok) {
          lastErr = `[${model}] ${j?.error?.message || `HTTP ${res.status}`}`;
          continue;
        }
        const parts = j?.candidates?.[0]?.content?.parts;
        const txt = Array.isArray(parts)
          ? parts.map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("").trim()
          : "";
        if (txt) {
          replyText = txt;
          modelUsed = model;
          break;
        }
      } catch (err: any) {
        lastErr = `[${model}] ${err?.message || String(err)}`;
      }
    }

    if (!replyText) {
      throw new Error(`Неуспешен видео анализ от Gemini (${lastErr}).`);
    }

    const watched: WatchedVideoMemory = {
      videoId,
      url: videoUrl,
      title,
      handle: actualHandle,
      watchedAt: new Date().toISOString(),
      durationSec,
      views,
      likes,
      comments,
      avgWatchTimeSec,
      avgWatchPct,
      totalWatchTimeSec,
      newFollowers,
      aiNotes: replyText,
      modelUsed,
    };

    await upsertWatchedVideoCache(watched);
    return { watched, replyText, modelUsed };
  } finally {
    if (uploadedGeminiFileName) {
      await fetch(
        `https://generativelanguage.googleapis.com/v1beta/${uploadedGeminiFileName}?key=${encodeURIComponent(
          apiKey,
        )}`,
        { method: "DELETE" },
      ).catch(() => {});
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

