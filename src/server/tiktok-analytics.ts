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
  type TikTokAccountOverview,
  type TikTokAnalyticsSnapshot,
  type TikTokVideoMetric,
} from "../shared/isauto-bot-engine.js";

const execFileAsync = promisify(execFile);

const DATA_SNAPSHOT_PATH = path.resolve(process.cwd(), "data", "tiktok-analytics.json");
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
  const rawCookies = normalizeCookiesToNetscape(
    params?.cookiesTxt || process.env.ISAUTO_TIKTOK_COOKIES_TXT || process.env.TIKTOK_COOKIES_TXT || "",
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
