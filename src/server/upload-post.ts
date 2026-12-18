import fs from "fs/promises";
import path from "path";
import type {
  CarListing,
  PublishedCarRecord,
  RenderedVideoJob,
  UploadPlatform,
  UploadPostMode,
} from "../shared/types.js";
import { getSofiaTime } from "./sofia-time.js";
import {
  checkDuplicateUploadGuard,
  computeFileSha256,
  readAutopilotConfig,
  readInventory,
  readJobs,
  recordPublishedCarInLedger,
  updateJob,
} from "./storage.js";

const activeUploadLocks = new Set<string>();

function buildSeoSlugFilename(title: string): string {
  const cyrToLat: Record<string, string> = {
    а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z",
    и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p",
    р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch",
    ш: "sh", щ: "sht", ъ: "a", ь: "y", ю: "yu", я: "ya",
  };
  const translit = String(title || "is-auto-varna")
    .toLowerCase()
    .split("")
    .map((ch) => cyrToLat[ch] ?? ch)
    .join("")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `is-auto-varna-${translit || "car"}.mp4`;
}

/**
 * Optional Cloudflare R2 presigned staging via Upload-Post MCP (same zero-bloat optimization used in islamicreels).
 * Gracefully returns null if MCP staging isn't available so direct binary FormData upload takes over.
 */
async function stageMediaViaUploadPostMcp(params: {
  buffer: Buffer;
  filename: string;
  contentType: "video/mp4" | "image/jpeg";
  mediaType: "video" | "image";
  apiKey: string;
}): Promise<string | null> {
  try {
    const initRes = await fetch("https://mcp.upload-post.com/mcp", {
      method: "POST",
      headers: {
        Authorization: `ApiKey ${params.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "is-auto-varna-studio", version: "1.0" },
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!initRes.ok) return null;
    const sessionId = initRes.headers.get("mcp-session-id");

    const createRes = await fetch("https://mcp.upload-post.com/mcp", {
      method: "POST",
      headers: {
        Authorization: `ApiKey ${params.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(sessionId ? { "mcp-session-id": sessionId } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "create_media_upload",
          arguments: {
            filename: params.filename,
            contentType: params.contentType,
            contentLength: params.buffer.length,
            mediaType: params.mediaType,
          },
        },
      }),
      signal: AbortSignal.timeout(12_000),
    });

    const createTxt = await createRes.text();
    const m = createTxt.match(/data:\s*(\{.*\})/);
    if (!m) return null;
    const parsed = JSON.parse(m[1])?.result?.structuredContent?.result;
    if (!parsed?.upload_url || !parsed?.upload_id) return null;

    const putRes = await fetch(parsed.upload_url, {
      method: "PUT",
      headers: { "Content-Type": params.contentType },
      body: new Uint8Array(params.buffer),
      signal: AbortSignal.timeout(60_000),
    });
    if (!putRes.ok) return null;

    const compRes = await fetch("https://mcp.upload-post.com/mcp", {
      method: "POST",
      headers: {
        Authorization: `ApiKey ${params.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(sessionId ? { "mcp-session-id": sessionId } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "complete_media_upload",
          arguments: { uploadId: parsed.upload_id },
        },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const compTxt = await compRes.text();
    const cm = compTxt.match(/data:\s*(\{.*\})/);
    if (!cm) return null;
    return JSON.parse(cm[1])?.result?.structuredContent?.result?.media_url || null;
  } catch {
    return null;
  }
}

export interface UploadPostPublishResult {
  published: boolean;
  alreadyPublished?: boolean;
  status?: number;
  requestId?: string;
  error?: string;
}

/**
 * Publishes a rendered IS AUTO Varna video + cover thumbnail to TikTok / Instagram / YouTube
 * via Upload-Post API (`POST https://api.upload-post.com/api/upload`, `Authorization: Apikey <KEY>`)
 * with strict multi-key anti-duplicate protection so the same car or video is NEVER uploaded twice.
 */
export async function publishJobToUploadPost(params: {
  jobId: string;
  apiKey?: string;
  user?: string;
  platforms?: UploadPlatform[];
  postMode?: UploadPostMode;
  captionOverride?: string;
  scheduleSlotKey?: string;
  forceBypassDuplicate?: boolean;
}): Promise<UploadPostPublishResult> {
  const jobs = await readJobs();
  const job = jobs.find((j) => j.id === params.jobId);
  if (!job) {
    return { published: false, error: "Видеото не беше намерено в архива." };
  }
  if (job.status !== "completed" || !job.videoFilePath) {
    return { published: false, error: "Видеото все още не е завършено." };
  }

  const lockKey = `${job.carId}::${job.id}`;
  if (activeUploadLocks.has(lockKey) || activeUploadLocks.has(job.carId)) {
    return {
      published: false,
      error: "В момента вече тече качване за този автомобил. Моля, изчакайте.",
    };
  }

  // Acquire in-flight upload lock synchronously BEFORE any await to eliminate TOCTOU duplicate uploads
  activeUploadLocks.add(lockKey);
  activeUploadLocks.add(job.carId);

  try {
    // 1. Strict Anti-Duplicate Guard (Car ID, External ID, Physical Car Signature, URL, Video SHA-256, and Job Flag)
    if (!params.forceBypassDuplicate) {
      if (job.uploadPostPublished && job.uploadPostRequestId) {
        return {
          published: false,
          alreadyPublished: true,
          requestId: job.uploadPostRequestId,
          error: `Това видео вече е качено (Request ID: ${job.uploadPostRequestId}).`,
        };
      }

      const inventory = await readInventory();
      const car: CarListing | undefined = inventory.find((c) => c.id === job.carId);
      const videoSha256 = job.videoSha256 || (await computeFileSha256(job.videoFilePath));

      const dupCheck = await checkDuplicateUploadGuard({
        carId: job.carId,
        externalId: car?.externalId,
        carSignature: job.carSignature || car?.carSignature,
        sourceUrl: job.sourceUrl || car?.sourceUrl,
        videoSha256,
      });

      if (dupCheck.blocked) {
        return {
          published: false,
          alreadyPublished: true,
          requestId: dupCheck.record?.requestId,
          error: dupCheck.reason,
        };
      }
    }

    const cfg = await readAutopilotConfig();
    const rawKeyInput =
      typeof params.apiKey === "string"
        ? params.apiKey
        : params.apiKey === undefined
          ? cfg.uploadPostApiKey
          : "";
    const rawKey = String(rawKeyInput || "")
      .trim()
      .replace(/^Apikey\s+/i, "");
    const rawUserInput =
      typeof params.user === "string"
        ? params.user
        : params.user === undefined
          ? cfg.uploadPostUser
          : "";
    const userHandle = String(rawUserInput || "").trim();
    const validPlatforms: UploadPlatform[] = Array.isArray(params.platforms)
      ? params.platforms.filter((p): p is UploadPlatform => typeof p === "string" && p.trim().length > 0)
      : [];
    const platforms: UploadPlatform[] =
      validPlatforms.length > 0
        ? validPlatforms
        : cfg.uploadPostPlatforms.length > 0
          ? cfg.uploadPostPlatforms
          : ["tiktok"];
    const postMode: UploadPostMode = params.postMode || cfg.postMode || "DIRECT_POST";

    if (!rawKey) {
      return {
        published: false,
        error: "Липсва Upload-Post API ключ. Въведете го в секция Автопилот.",
      };
    }
    if (!userHandle) {
      return {
        published: false,
        error: "Липсва Upload-Post потребител (user). Въведете го в секция Автопилот.",
      };
    }

    const videoBuffer = await fs.readFile(job.videoFilePath);
    const coverBuffer = job.coverFilePath
      ? await fs.readFile(job.coverFilePath).catch(() => null)
      : null;

    const seoFilename = buildSeoSlugFilename(job.carTitle);
    const captionSource =
      typeof params.captionOverride === "string" && params.captionOverride.trim()
        ? params.captionOverride
        : job.caption || job.carTitle || "";
    const captionText = String(captionSource).slice(0, 2200);

    // Try fast R2 edge staging first (optional), falling back automatically to direct multipart FormData Blob
    const stagedCoverUrl = coverBuffer
      ? await stageMediaViaUploadPostMcp({
          buffer: coverBuffer,
          filename: `${job.id}_cover.jpg`,
          contentType: "image/jpeg",
          mediaType: "image",
          apiKey: rawKey,
        })
      : null;

    const form = new FormData();
    form.append("user", userHandle);
    form.append("title", captionText);
    form.append("tiktok_description", captionText);

    for (const platform of platforms) {
      form.append("platform[]", String(platform));
    }

    if (postMode === "MEDIA_UPLOAD") {
      form.append("post_mode", "MEDIA_UPLOAD");
      form.append("tiktokPostMode", "MEDIA_UPLOAD");
      form.append("upload_to_draft", "true");
      form.append("privacy_level", "SELF_ONLY");
    } else if (postMode === "SELF_ONLY") {
      form.append("post_mode", "DIRECT_POST");
      form.append("tiktokPostMode", "DIRECT_POST");
      form.append("privacy_level", "SELF_ONLY");
      form.append("tiktok_privacy_level", "SELF_ONLY");
    } else {
      form.append("post_mode", "DIRECT_POST");
      form.append("tiktokPostMode", "DIRECT_POST");
      form.append("privacy_level", "PUBLIC_TO_EVERYONE");
      form.append("tiktok_privacy_level", "PUBLIC_TO_EVERYONE");
    }

    form.append("disable_duet", "false");
    form.append("disable_comment", "false");
    form.append("disable_stitch", "false");
    form.append("cover_timestamp", "0");
    form.append("video_cover_timestamp_ms", "0");

    // Always attach binary video MP4 and cover image fields per Upload-Post API spec
    const videoBlob = new Blob([new Uint8Array(videoBuffer)], { type: "video/mp4" });
    form.append("video", videoBlob, seoFilename);

    if (coverBuffer) {
      const coverBlob = new Blob([new Uint8Array(coverBuffer)], { type: "image/jpeg" });
      form.append("cover", coverBlob, `${path.parse(seoFilename).name}-cover.jpg`);
      form.append("tiktok_cover", coverBlob, `${path.parse(seoFilename).name}-cover.jpg`);
    }
    if (stagedCoverUrl) {
      form.append("cover_image_url", stagedCoverUrl);
      form.append("tiktok_cover_image_url", stagedCoverUrl);
      form.append("tiktokCoverImageUrl", stagedCoverUrl);
    }

    const res = await fetch("https://api.upload-post.com/api/upload", {
      method: "POST",
      headers: {
        Authorization: `Apikey ${rawKey}`,
      },
      body: form,
      signal: AbortSignal.timeout(120_000),
    });

    const json: any = await res.json().catch(() => null);
    if (!res.ok || (json && json.success === false)) {
      const errMsg =
        json?.message ||
        json?.error ||
        `Upload-Post API върна HTTP ${res.status}`;
      await updateJob(job.id, (j) => {
        j.uploadPostError = errMsg;
      });
      return {
        published: false,
        status: res.status,
        error: errMsg,
      };
    }

    const requestId = String(
      json?.request_id ||
        json?.id ||
        json?.results?.tiktok?.publish_id ||
        `up_${Date.now()}`,
    );

    const sofiaNow = getSofiaTime();
    const inventory = await readInventory();
    const car = inventory.find((c) => c.id === job.carId);
    const videoSha256 = job.videoSha256 || (await computeFileSha256(job.videoFilePath));

    const record: PublishedCarRecord = {
      carId: job.carId,
      externalId: car?.externalId || job.carId,
      carSignature: job.carSignature || car?.carSignature || job.carId,
      carTitle: job.carTitle,
      sourceUrl: job.sourceUrl,
      jobId: job.id,
      videoSha256,
      platforms,
      postMode,
      requestId,
      publishedAt: Date.now(),
      publishedAtSofia: sofiaNow.fullBulgarianText,
      scheduleSlotKey: params.scheduleSlotKey || job.scheduleSlotKey,
    };

    await recordPublishedCarInLedger(record);
    await updateJob(job.id, (j) => {
      j.uploadPostPublished = true;
      j.uploadPostRequestId = requestId;
      j.uploadPostPlatforms = platforms;
      j.uploadPostPublishedAt = record.publishedAt;
      j.uploadPostError = undefined;
    });

    return {
      published: true,
      status: res.status,
      requestId,
    };
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    await updateJob(job.id, (j) => {
      j.uploadPostError = errMsg;
    });
    return {
      published: false,
      error: `Грешка при връзка с Upload-Post API: ${errMsg}`,
    };
  } finally {
    activeUploadLocks.delete(lockKey);
    activeUploadLocks.delete(job.carId);
  }
}
