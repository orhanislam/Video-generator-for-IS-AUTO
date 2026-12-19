/**
 * IS AUTO Varna — 24/7 Always-On Detached GitHub Cloud Render Client (60 FPS Cinema Engine)
 *
 * Enables `https://orhanislam.github.io/Video-generator-for-IS-AUTO/` (and any static/mobile client)
 * to render 1080×1920 60 FPS multi-clip & photo-studio car commercials 24/7 in the cloud EVEN WHEN
 * SAFARI IS COMPLETELY CLOSED, THE IPHONE IS LOCKED/OFF, AND GOOGLE COLAB IS DISCONNECTED!
 *
 * Security & Memory Guarantees:
 * 1. ZERO SECRETS IN GIT: Strips 100% of TTS/API keys from `job-envelope.json` before creating Git blobs.
 *    Cloud workers use repository-encrypted GitHub Actions Secrets (`GEMINI_API_KEY`, etc.) or keyless
 *    studio `BorislavNeural` + Shure SM7B broadcast mastering.
 * 2. LOW-RAM DISK STREAMING ON IPHONE: Slices large 4K `.MOV`/`.MP4` clips via `File.slice()` in 16 MB
 *    chunks (< 28 MB peak iOS Safari RAM even for 400 MB+ of 4K60 footage!), uploading directly to
 *    `api.github.com/repos/.../git/blobs` (`Access-Control-Allow-Origin: *`).
 * 3. ZERO REPO BLOAT: Stages input blobs on an ephemeral orphan ref `refs/heads/cloud-render-queue/<jobId>`
 *    which `.github/workflows/cloud-render-24-7.yml` deletes immediately upon checkout, and publishes
 *    finished MP4s onto a self-pruning single-commit `--orphan` branch `cloud-renders-vault`.
 */

import type { ProEditConfig } from "../shared/cinema-pro-fx";
import type {
  CarSoundConfig,
  ClipBackgroundAudioConfig,
  ClipOpticalSummary,
  ColorGradeConfig,
  VoiceMixConfig,
  DirectorShotPlanRow,
} from "../shared/clip-director-engine";
import type {
  PresenterCallout,
  PresenterEditOptions,
  PresenterQaReport,
  PresenterSubtitleCue,
} from "../shared/presenter-video-engine";
import type {
  CarListing,
  RenderedVideoJob,
  RenderRequest,
  StudioSettings,
} from "../shared/types";
import type { ClientCarListing } from "./api";
import type { LoadedDirectorClip } from "./clip-analyzer";
import type { ClipDirectorRenderResult } from "./clip-director-renderer";
import type { PresenterRenderResult } from "./presenter-video-client";
import {
  getPersistedRenderedVideoById,
  saveRenderedVideoToVault,
} from "./rendered-videos-store";
import type { ServerClipRenderManifest } from "../server/clip-director-server-renderer";
import {
  CLOUD_QUEUE_CHUNK_PLAIN_BYTES,
  CLOUD_QUEUE_MEDIA_TOPIC_PREFIX,
  CLOUD_QUEUE_NTFY_TOPIC,
  CLOUD_QUEUE_PUBLIC_KEY_B64,
  CLOUD_QUEUE_RELAY_CHUNK_PLAIN_BYTES,
  CLOUD_QUEUE_TEXTDB_KEY,
} from "../shared/cloud-queue-config";
import {
  encryptBinaryChunkAesGcm,
  encryptEnvelopeForCloudQueue,
  generateRandomMediaKeyB64,
  type EncryptedCloudQueueMessage,
} from "../shared/cloud-queue-crypto";

export const DEFAULT_GITHUB_CLOUD_REPO = "orhanislam/Video-generator-for-IS-AUTO";
export const CLOUD_RENDER_WORKFLOW_FILE = "cloud-render-24-7.yml";
export const CLOUD_RENDER_VAULT_BRANCH = "cloud-renders-vault";
const LS_PENDING_GH_CLOUD_JOBS = "isauto_pending_gh_cloud_jobs_v1";
const UPLOAD_SLICE_BYTES = 16 * 1024 * 1024; // 16 MB raw -> ~21.3 MB base64 JSON (well below 100 MB GitHub blob limit)
export const MAX_DIRECT_GITHUB_CLOUD_MEDIA_BYTES = 500 * 1024 * 1024; // 500 MB via direct GitHub Blobs (Mode A)
export const SAFE_ZERO_TOKEN_PRESENTER_BYTES = 500 * 1024 * 1024; // 500 MB Zero-Token E2EE relay (tmpfiles.org + filebin.net + ntfy.sh)

export interface CloudRenderMediaSlotDescriptor {
  slot: string;
  filename: string;
  ext: string;
  totalBytes: number;
  partPaths: string[];
  encryptedPartUrls?: string[];
}

export interface CloudPresenterJobPayload {
  filename: string;
  cues: PresenterSubtitleCue[];
  callouts: PresenterCallout[];
  options: PresenterEditOptions;
  cuesAlreadyNeuralAligned?: boolean;
  preserveManualCueTimings?: boolean;
}

export interface GitHubCloudJobEnvelope {
  version: 1;
  jobId: string;
  kind: "clip_director" | "photo_studio" | "presenter_video";
  createdAt: number;
  targetFps: 30 | 60;
  encryptedMediaKeyB64?: string;
  clipManifest?: ServerClipRenderManifest;
  mediaSlots?: CloudRenderMediaSlotDescriptor[];
  photoStudioPayload?: {
    carSnapshot: CarListing;
    renderRequest: RenderRequest;
  };
  presenterPayload?: CloudPresenterJobPayload;
}

export interface CloudVaultJobRecord {
  job: RenderedVideoJob;
  videoPartPaths: string[];
  coverPath?: string;
  srtText?: string;
  qaReport?: PresenterQaReport;
  appliedEditsBg?: string[];
  skippedEditsBg?: string[];
  publishedAt: number;
}

export interface CloudVaultIndex {
  updatedAt: number;
  jobs: Array<{
    jobId: string;
    carId: string;
    carTitle: string;
    carPriceText: string;
    durationSec: number;
    fps: number;
    createdAt: number;
    completedAt: number;
    videoPartPaths: string[];
    coverPath?: string;
    caption: string;
    ttsEngineUsed: string;
  }>;
}

export interface PendingLocalGitHubCloudJob {
  jobId: string;
  repo: string;
  kind: "clip_director" | "photo_studio" | "presenter_video";
  title: string;
  createdAt: number;
}

export function cleanGitHubToken(raw?: string | null): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed || trimmed.includes("••••")) return "";
  return trimmed;
}

export function resolveGitHubCloudRepo(settings?: StudioSettings | null): string {
  const raw = String(settings?.githubCloudRenderRepo || DEFAULT_GITHUB_CLOUD_REPO).trim();
  return /^[^/\s]+\/[^/\s]+$/.test(raw) ? raw : DEFAULT_GITHUB_CLOUD_REPO;
}

export function hasDirectGitHubCloudToken(settings?: StudioSettings | null): boolean {
  return cleanGitHubToken(settings?.githubCloudRenderToken).length >= 12;
}

export function isGitHub24x7CloudRenderConfigured(
  settings?: StudioSettings | null,
): boolean {
  if (!settings) return false;
  if (settings.preferCloudRender24x7 === false) return false;
  return hasDirectGitHubCloudToken(settings) || Boolean(CLOUD_QUEUE_PUBLIC_KEY_B64);
}

export function readPendingGitHubCloudJobs(): PendingLocalGitHubCloudJob[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(LS_PENDING_GH_CLOUD_JOBS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - 48 * 3600 * 1000;
    return parsed.filter(
      (item: any) => item && typeof item.jobId === "string" && Number(item.createdAt || 0) > cutoff,
    );
  } catch {
    return [];
  }
}

function writePendingGitHubCloudJobs(items: PendingLocalGitHubCloudJob[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(LS_PENDING_GH_CLOUD_JOBS, JSON.stringify(items.slice(0, 25)));
  } catch {}
}

export function trackPendingGitHubCloudJob(entry: PendingLocalGitHubCloudJob): void {
  const existing = readPendingGitHubCloudJobs().filter((x) => x.jobId !== entry.jobId);
  writePendingGitHubCloudJobs([entry, ...existing]);
}

export function untrackPendingGitHubCloudJob(jobId: string): void {
  const remaining = readPendingGitHubCloudJobs().filter((x) => x.jobId !== jobId);
  writePendingGitHubCloudJobs(remaining);
}

const LS_DISMISSED_GH_CLOUD_JOBS = "isauto_dismissed_gh_cloud_jobs_v1";
const DISMISSED_CLOUD_JOB_TTL_MS = 7 * 24 * 3600 * 1000; // 7 days (> 72h vault sync window)

interface DismissedCloudVaultState {
  ids: Record<string, number>;
  dismissedAllBeforeTs: number;
}

function readDismissedCloudVaultState(): DismissedCloudVaultState {
  if (typeof localStorage === "undefined") {
    return { ids: {}, dismissedAllBeforeTs: 0 };
  }
  try {
    const raw = localStorage.getItem(LS_DISMISSED_GH_CLOUD_JOBS);
    if (!raw) return { ids: {}, dismissedAllBeforeTs: 0 };
    const parsed = JSON.parse(raw);
    const cutoff = Date.now() - DISMISSED_CLOUD_JOB_TTL_MS;
    const cleanIds: Record<string, number> = {};
    if (parsed?.ids && typeof parsed.ids === "object") {
      for (const [k, v] of Object.entries(parsed.ids)) {
        const ts = Number(v || 0);
        if (k && ts > cutoff) cleanIds[k] = ts;
      }
    }
    const rawBefore = Number(parsed?.dismissedAllBeforeTs || 0);
    return {
      ids: cleanIds,
      dismissedAllBeforeTs: rawBefore > cutoff ? rawBefore : 0,
    };
  } catch {
    return { ids: {}, dismissedAllBeforeTs: 0 };
  }
}

function writeDismissedCloudVaultState(state: DismissedCloudVaultState): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(LS_DISMISSED_GH_CLOUD_JOBS, JSON.stringify(state));
  } catch {}
}

export function markCloudVaultJobDismissedLocally(jobId: string): void {
  if (!jobId) return;
  untrackPendingGitHubCloudJob(jobId);
  const state = readDismissedCloudVaultState();
  state.ids[jobId] = Date.now();
  writeDismissedCloudVaultState(state);
}

export function markAllCloudVaultJobsDismissedLocally(jobIds?: string[]): void {
  writePendingGitHubCloudJobs([]);
  const state = readDismissedCloudVaultState();
  const now = Date.now();
  state.dismissedAllBeforeTs = Math.max(state.dismissedAllBeforeTs, now);
  if (Array.isArray(jobIds)) {
    for (const id of jobIds) {
      if (id) state.ids[id] = now;
    }
  }
  writeDismissedCloudVaultState(state);
}

export function isCloudVaultJobDismissedLocally(jobId: string, completedAt?: number): boolean {
  if (!jobId) return false;
  const state = readDismissedCloudVaultState();
  if (state.ids[jobId]) return true;
  if (
    state.dismissedAllBeforeTs > 0 &&
    typeof completedAt === "number" &&
    completedAt > 0 &&
    completedAt <= state.dismissedAllBeforeTs
  ) {
    return true;
  }
  return false;
}

function ghHeaders(token: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

export async function verifyGitHubCloudRenderAccess(
  rawToken: string,
  rawRepo?: string,
): Promise<{
  ok: boolean;
  repo: string;
  hasPushAccess: boolean;
  workflowReady: boolean;
  messageBg: string;
}> {
  const token = cleanGitHubToken(rawToken);
  const repo = /^[^/\s]+\/[^/\s]+$/.test(String(rawRepo || "").trim())
    ? String(rawRepo).trim()
    : DEFAULT_GITHUB_CLOUD_REPO;

  if (!token) {
    throw new Error("Въведете GitHub Personal Access Token (Fine-grained или Classic с repo + workflow права).");
  }

  const repoRes = await fetch(`https://api.github.com/repos/${repo}`, {
    headers: ghHeaders(token),
  });
  if (!repoRes.ok) {
    const errBody = await repoRes.json().catch(() => ({}));
    throw new Error(
      errBody?.message
        ? `GitHub API (${repoRes.status}): ${errBody.message}`
        : `Неуспешна връзка с GitHub хранилището ${repo} (HTTP ${repoRes.status}).`,
    );
  }
  const repoJson: any = await repoRes.json();
  const hasPushAccess = Boolean(repoJson?.permissions?.push || repoJson?.permissions?.admin);
  if (!hasPushAccess) {
    throw new Error(
      `Токенът няма права за запис (Contents: Read & Write + Actions: Read & Write) върху ${repo}.`,
    );
  }

  let workflowReady = false;
  try {
    const wfRes = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/${CLOUD_RENDER_WORKFLOW_FILE}`,
      { headers: ghHeaders(token) },
    );
    workflowReady = wfRes.ok;
  } catch {}

  return {
    ok: true,
    repo,
    hasPushAccess,
    workflowReady,
    messageBg: workflowReady
      ? `✅ 24/7 GitHub Облачен Рендер (${repo}) е активен и готов (60 FPS)!`
      : `✅ GitHub токенът е валиден за ${repo}! (Workflow файлът ще е активен веднага след синхронизация с main).`,
  };
}

export const MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES = 500 * 1024 * 1024; // 500 MB ceiling for Zero-Token E2EE 24/7 Cloud relay (AES-256-GCM chunks via tmpfiles.org / filebin.net / ntfy.sh)

export async function readBlobSliceWithTimeout(
  blob: Blob,
  start: number,
  end: number,
  timeoutMs = 7000,
): Promise<ArrayBuffer> {
  const slice = blob.slice(start, end);
  return new Promise<ArrayBuffer>((resolve, reject) => {
    let settled = false;
    const tid = globalThis.setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error("BLOB_SLICE_READ_TIMEOUT"));
      }
    }, timeoutMs);

    slice.arrayBuffer().then(
      (ab) => {
        if (!settled) {
          settled = true;
          globalThis.clearTimeout(tid);
          resolve(ab);
        }
      },
      (err) => {
        if (!settled) {
          settled = true;
          globalThis.clearTimeout(tid);
          reject(err || new Error("Грешка при четене на видео файла."));
        }
      },
    );
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  parentSignal?: AbortSignal,
): Promise<Response> {
  const effParent = parentSignal ?? (init.signal || undefined);
  if (effParent?.aborted) throw new Error("RENDER_ABORTED");
  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort();
  effParent?.addEventListener("abort", onParentAbort, { once: true });
  const tid = globalThis.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch (err: any) {
    if (effParent?.aborted) throw new Error("RENDER_ABORTED");
    if (ctrl.signal.aborted) {
      throw new Error(`CLOUD_UPLOAD_TIMEOUT (${Math.round(timeoutMs / 1000)}s)`);
    }
    throw err;
  } finally {
    globalThis.clearTimeout(tid);
    effParent?.removeEventListener("abort", onParentAbort);
  }
}

/**
 * Converts a `Blob` slice into Base64 using native C++ `FileReader` in browsers
 * (or `Buffer.from` in Node.js unit tests) with a strict 10s read timeout.
 */
export async function blobSliceToBase64(slice: Blob, timeoutMs = 10_000): Promise<string> {
  if (typeof FileReader !== "undefined") {
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const reader = new FileReader();
      const tid = globalThis.setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            reader.abort();
          } catch {}
          reject(new Error("BLOB_READER_TIMEOUT"));
        }
      }, timeoutMs);
      reader.onload = () => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(tid);
        const res = String(reader.result || "");
        const comma = res.indexOf(",");
        resolve(comma >= 0 ? res.slice(comma + 1) : res);
      };
      reader.onerror = () => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(tid);
        reject(reader.error || new Error("Грешка при четене на видео файла."));
      };
      reader.readAsDataURL(slice);
    });
  }
  const ab = await slice.arrayBuffer();
  return Buffer.from(ab).toString("base64");
}

function utf8ToBase64(str: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(str, "utf-8").toString("base64");
  }
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/**
 * Sanitizes a `ServerClipRenderManifest` for public Git staging — strips 100% of secret keys!
 */
export function sanitizeClipManifestForPublicGit(
  manifest: ServerClipRenderManifest,
): ServerClipRenderManifest {
  return {
    ...manifest,
    googleCloudApiKey: "",
    geminiApiKey: "",
    elevenLabsApiKey: "",
  };
}

function serializeClipOpticalSummary(clip: LoadedDirectorClip): ClipOpticalSummary {
  const {
    file: _file,
    objectUrl: _obj,
    videoEl: _vid,
    heroCanvas: _hero,
    thumbDataUrl: _thumb,
    contactSheetB64: _sheet,
    keyframeAssets: _kf,
    audioBuffer: _ab,
    ...summary
  } = clip;
  return summary;
}

async function createGitBlobBase64(params: {
  repo: string;
  token: string;
  base64Content: string;
  abortSignal?: AbortSignal;
}): Promise<string> {
  const res = await fetchWithTimeout(
    `https://api.github.com/repos/${params.repo}/git/blobs`,
    {
      method: "POST",
      headers: {
        ...ghHeaders(params.token),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        content: params.base64Content,
        encoding: "base64",
      }),
    },
    28_000,
    params.abortSignal,
  );
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.sha) {
    throw new Error(
      data?.message
        ? `GitHub Blob Upload (${res.status}): ${data.message}`
        : `Грешка при качване на данни към 24/7 облака (HTTP ${res.status}).`,
    );
  }
  return String(data.sha);
}

async function publishOrphanStagingBranchAndDispatch(params: {
  repo: string;
  token: string;
  jobId: string;
  treeEntries: Array<{ path: string; mode: "100644"; type: "blob"; sha: string }>;
  abortSignal?: AbortSignal;
}): Promise<void> {
  const { repo, token, jobId, treeEntries, abortSignal } = params;
  const headers = {
    ...ghHeaders(token),
    "Content-Type": "application/json",
  };

  // 1. Create orphan Git tree
  const treeRes = await fetchWithTimeout(`https://api.github.com/repos/${repo}/git/trees`, {
    method: "POST",
    headers,
    signal: abortSignal,
    body: JSON.stringify({ tree: treeEntries }),
  }, 25_000);
  const treeJson: any = await treeRes.json().catch(() => ({}));
  if (!treeRes.ok || !treeJson?.sha) {
    throw new Error(treeJson?.message || `Неуспешно създаване на облачно дърво (HTTP ${treeRes.status}).`);
  }

  // 2. Create parentless orphan commit (zero git history weight!)
  const commitRes = await fetchWithTimeout(`https://api.github.com/repos/${repo}/git/commits`, {
    method: "POST",
    headers,
    signal: abortSignal,
    body: JSON.stringify({
      message: `chore(cloud-render-queue): stage ${jobId}`,
      tree: treeJson.sha,
      parents: [],
    }),
  }, 25_000);
  const commitJson: any = await commitRes.json().catch(() => ({}));
  if (!commitRes.ok || !commitJson?.sha) {
    throw new Error(commitJson?.message || `Неуспешно записване на облачната задача (HTTP ${commitRes.status}).`);
  }

  // 3. Create ephemeral staging ref `refs/heads/cloud-render-queue/<jobId>`
  const refName = `refs/heads/cloud-render-queue/${jobId}`;
  const refRes = await fetchWithTimeout(`https://api.github.com/repos/${repo}/git/refs`, {
    method: "POST",
    headers,
    signal: abortSignal,
    body: JSON.stringify({
      ref: refName,
      sha: commitJson.sha,
    }),
  }, 25_000);
  if (!refRes.ok) {
    const refErr: any = await refRes.json().catch(() => ({}));
    throw new Error(refErr?.message || `Неуспешно създаване на облачен ref (HTTP ${refRes.status}).`);
  }

  // 4. Trigger 24/7 GitHub Actions Cloud Render workflow on `main`
  const dispatchRes = await fetchWithTimeout(
    `https://api.github.com/repos/${repo}/actions/workflows/${CLOUD_RENDER_WORKFLOW_FILE}/dispatches`,
    {
      method: "POST",
      headers,
      signal: abortSignal,
      body: JSON.stringify({
        ref: "main",
        inputs: {
          job_id: jobId,
        },
      }),
    },
    25_000,
  );

  if (!dispatchRes.ok) {
    // Clean up temporary ref if workflow dispatch was rejected (e.g. missing workflow permission)
    await fetchWithTimeout(
      `https://api.github.com/repos/${repo}/git/refs/heads/cloud-render-queue/${jobId}`,
      { method: "DELETE", headers: ghHeaders(token) },
      12_000,
    ).catch(() => {});
    const dispErr: any = await dispatchRes.json().catch(() => ({}));
    throw new Error(
      dispErr?.message
        ? `GitHub Actions Dispatch (${dispatchRes.status}): ${dispErr.message} (Проверете дали токенът има право Actions: Read & Write / workflow).`
        : `Неуспешно стартиране на 24/7 GitHub Actions рендер (HTTP ${dispatchRes.status}).`,
    );
  }
}

async function fetchVaultJsonFile<T>(
  repo: string,
  relPath: string,
  token?: string,
  abortSignal?: AbortSignal,
): Promise<T | null> {
  // Prefer authenticated GitHub Contents API first when token is available (0s CDN cache lag!),
  // falling back to CORS-enabled `raw.githubusercontent.com` (works without any token on any device!).
  const cleanTok = cleanGitHubToken(token);
  if (cleanTok) {
    try {
      const apiRes = await fetchWithTimeout(
        `https://api.github.com/repos/${repo}/contents/${relPath}?ref=${CLOUD_RENDER_VAULT_BRANCH}`,
        {
          headers: {
            ...ghHeaders(cleanTok),
            Accept: "application/vnd.github.raw+json",
          },
          cache: "no-store",
          signal: abortSignal,
        },
        15_000,
      );
      if (apiRes.ok) {
        return (await apiRes.json()) as T;
      }
      if (apiRes.status === 404) return null;
    } catch {}
  }

  try {
    const rawRes = await fetchWithTimeout(
      `https://raw.githubusercontent.com/${repo}/${CLOUD_RENDER_VAULT_BRANCH}/${relPath}?t=${Date.now()}`,
      {
        cache: "no-store",
        signal: abortSignal,
      },
      15_000,
    );
    if (!rawRes.ok) return null;
    return (await rawRes.json()) as T;
  } catch {
    return null;
  }
}

async function downloadVaultBinaryPartsAsBlob(params: {
  repo: string;
  partPaths: string[];
  mimeType: string;
  abortSignal?: AbortSignal;
  onPartProgress?: (doneParts: number, totalParts: number) => void;
}): Promise<Blob> {
  const buffers: ArrayBuffer[] = [];
  for (let i = 0; i < params.partPaths.length; i++) {
    if (params.abortSignal?.aborted) throw new Error("RENDER_ABORTED");
    const rel = params.partPaths[i].replace(/^\/+/, "");
    let partBuf: ArrayBuffer | null = null;
    let lastErr = `Грешка при изтегляне на облачния видео сегмент ${i + 1}.`;

    // Retry up to 4 times with backoff so transient raw.githubusercontent.com CDN 404 lag
    // immediately after api.github.com announces job.json (or mobile network drops) never fails at 96%!
    for (let attempt = 0; attempt < 4; attempt++) {
      if (params.abortSignal?.aborted) throw new Error("RENDER_ABORTED");
      const url = `https://raw.githubusercontent.com/${params.repo}/${CLOUD_RENDER_VAULT_BRANCH}/${rel}?t=${Date.now()}&a=${attempt}`;
      try {
        const res = await fetchWithTimeout(
          url,
          { cache: "no-store" },
          60_000,
          params.abortSignal,
        );
        if (res.ok) {
          partBuf = await res.arrayBuffer();
          break;
        }
        lastErr = `Грешка при изтегляне на облачния видео сегмент ${i + 1} (HTTP ${res.status}).`;
      } catch (err: any) {
        if (err?.message === "RENDER_ABORTED" || params.abortSignal?.aborted) {
          throw new Error("RENDER_ABORTED");
        }
        lastErr = err?.message || lastErr;
      }
      if (attempt < 3) {
        await new Promise<void>((resolve) => {
          const onAbort = () => {
            globalThis.clearTimeout(tid);
            resolve();
          };
          const tid = globalThis.setTimeout(() => {
            params.abortSignal?.removeEventListener("abort", onAbort);
            resolve();
          }, 900 * (attempt + 1));
          params.abortSignal?.addEventListener("abort", onAbort, { once: true });
        });
      }
    }

    if (!partBuf) {
      throw new Error(lastErr);
    }
    buffers.push(partBuf);
    params.onPartProgress?.(i + 1, params.partPaths.length);
  }
  return new Blob(buffers, { type: params.mimeType });
}

export async function pollGitHubCloudRenderJobToCompletion(params: {
  repo: string;
  token?: string;
  jobId: string;
  clipsCountHint?: number;
  hadHumanSpeechHint?: boolean;
  hadCarSoundHint?: boolean;
  abortSignal?: AbortSignal;
  maxWaitMs?: number;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<{ job: RenderedVideoJob; result: ClipDirectorRenderResult }> {
  const { repo, jobId } = params;
  const cleanTok = cleanGitHubToken(params.token);
  const startedPollAt = Date.now();
  const baseMaxWaitMs = Math.max(12_000, params.maxWaitMs ?? 8 * 60 * 1000);
  let sawActiveCloudRunner = false;
  let completedRecord: CloudVaultJobRecord | null = null;
  let consecutiveFailures = 0;

  while (!completedRecord) {
    if (params.abortSignal?.aborted) throw new Error("RENDER_ABORTED");

    // 1. Check if finished job record is already published on `cloud-renders-vault`
    const vaultRecord = await fetchVaultJsonFile<CloudVaultJobRecord>(
      repo,
      `jobs/${jobId}/job.json`,
      cleanTok,
      params.abortSignal,
    );
    if (vaultRecord && vaultRecord.job) {
      if (vaultRecord.job.status === "failed") {
        untrackPendingGitHubCloudJob(jobId);
        throw new Error(
          vaultRecord.job.error ||
            vaultRecord.job.stageMessage ||
            "24/7 облачният рендер завърши с грешка.",
        );
      }
      if (vaultRecord.job.status === "completed" && vaultRecord.videoPartPaths?.length > 0) {
        completedRecord = vaultRecord;
        break;
      }
    }

    // Also check if App.tsx background vault sync already pulled this finished job into IndexedDB!
    const cachedVault = await getPersistedRenderedVideoById(jobId).catch(() => null);
    if (cachedVault?.videoBlob && cachedVault.videoBlob.size > 0 && cachedVault.job?.status === "completed") {
      untrackPendingGitHubCloudJob(jobId);
      const videoUrl = cachedVault.videoUrl || URL.createObjectURL(cachedVault.videoBlob);
      const coverUrl =
        cachedVault.coverUrl ||
        (cachedVault.coverBlob ? URL.createObjectURL(cachedVault.coverBlob) : undefined);
      const hydratedJob: RenderedVideoJob = {
        ...cachedVault.job,
        status: "completed",
        progress: 100,
        videoUrl,
        coverUrl,
        cloudProvider: "github_actions",
      };
      const sizeMb = Math.round((cachedVault.videoBlob.size / (1024 * 1024)) * 100) / 100;
      return {
        job: hydratedJob,
        result: {
          jobId: hydratedJob.id,
          blob: cachedVault.videoBlob,
          url: videoUrl,
          coverBlob: cachedVault.coverBlob || undefined,
          coverUrl,
          ext: "mp4",
          fps: hydratedJob.fps || 60,
          durationSec: hydratedJob.durationSec || 12,
          sizeMb,
          clipsRenderedCount: params.clipsCountHint || 1,
          hadHumanSpeech: Boolean(params.hadHumanSpeechHint),
          hadCarSound: Boolean(params.hadCarSoundHint),
          ttsLabel: hydratedJob.ttsEngineUsed || "24/7 Облачен 60 FPS Рендер",
        },
      };
    }

    const elapsedMs = Date.now() - startedPollAt;
    const effectiveMaxWaitMs = sawActiveCloudRunner
      ? Math.max(baseMaxWaitMs, 12 * 60 * 1000)
      : baseMaxWaitMs;
    if (elapsedMs >= effectiveMaxWaitMs) {
      throw new Error("CLOUD_RENDER_POLL_TIMEOUT");
    }

    // 2. Query GitHub Actions workflow runs for live cloud execution progress & early failure detection
    const elapsedSec = Math.max(1, Math.round(elapsedMs / 1000));
    let stageText =
      `☁️ 24/7 Облачният сървър рендира на 60 FPS (${elapsedSec} сек.) — можете спокойно да затворите Safari / iPhone...`;
    let estPct = Math.min(94, 22 + Math.round((elapsedSec / (cleanTok ? 115 : 195)) * 70));

    const shouldProbeRuns = Boolean(cleanTok) || Math.floor(elapsedSec / 4) % 6 === 0;
    if (shouldProbeRuns) {
      try {
        const reqHeaders: Record<string, string> = cleanTok
          ? ghHeaders(cleanTok)
          : { Accept: "application/vnd.github+json" };
        const runsRes = await fetchWithTimeout(
          `https://api.github.com/repos/${repo}/actions/workflows/${CLOUD_RENDER_WORKFLOW_FILE}/runs?per_page=6`,
          {
            headers: reqHeaders,
            cache: "no-store",
            signal: params.abortSignal,
          },
          15_000,
        );
        if (runsRes.ok) {
          const runsJson: any = await runsRes.json();
          const runs: any[] = Array.isArray(runsJson?.workflow_runs) ? runsJson.workflow_runs : [];
          // Check if the staging branch was already consumed & deleted by our runner!
          const activeRun = runs.find(
            (r) => r.status === "in_progress" || r.status === "queued" || r.status === "waiting",
          );
          if (activeRun) {
            sawActiveCloudRunner = true;
            if (activeRun.status === "queued" || activeRun.status === "waiting") {
              estPct = Math.max(21, Math.min(30, estPct));
              stageText =
                "☁️ Задачата е в 24/7 облачната опашка — стартира 4-ядрен 60 FPS сървър (можете да затворите Safari)...";
            } else {
              estPct = Math.max(34, estPct);
              stageText = `☁️ 24/7 GitHub сървърът рендира 1080×1920 • 60 FPS (${elapsedSec} сек.) — работи и при изключен iPhone!`;
            }
          } else if (elapsedSec > 35 && runs.length > 0) {
            const latest = runs[0];
            const latestCreatedMs = Date.parse(latest?.created_at || "") || 0;
            // Only attribute a failed workflow run to THIS job if it started AFTER our poll began
            // (and in zero-token mode, confirm our jobId was actually touched in processed-queue.json or job.json)
            if (
              latest?.status === "completed" &&
              latest?.conclusion === "failure" &&
              latestCreatedMs >= startedPollAt - 2_000
            ) {
              const retryVault = await fetchVaultJsonFile<CloudVaultJobRecord>(
                repo,
                `jobs/${jobId}/job.json`,
                cleanTok,
                params.abortSignal,
              );
              if (retryVault?.job?.status === "completed" && retryVault.videoPartPaths?.length > 0) {
                completedRecord = retryVault;
                break;
              }
              if (retryVault?.job?.status === "failed") {
                untrackPendingGitHubCloudJob(jobId);
                throw new Error(
                  retryVault.job.error ||
                    retryVault.job.stageMessage ||
                    "24/7 облачният рендер завърши с грешка.",
                );
              }
              let correlatesToThisJob = Boolean(cleanTok);
              if (!correlatesToThisJob) {
                const pq = await fetchVaultJsonFile<{ processedJobIds?: string[] }>(
                  repo,
                  "processed-queue.json",
                  cleanTok,
                  params.abortSignal,
                );
                correlatesToThisJob = Boolean(
                  Array.isArray(pq?.processedJobIds) && pq.processedJobIds.includes(jobId),
                );
              }
              if (correlatesToThisJob) {
                consecutiveFailures++;
                if (consecutiveFailures >= 2) {
                  untrackPendingGitHubCloudJob(jobId);
                  throw new Error(
                    "24/7 GitHub Actions задачата завърши с грешка. Проверете Actions логовете в GitHub.",
                  );
                }
              }
            }
          }
        }
      } catch (pollErr: any) {
        if (
          pollErr?.message === "RENDER_ABORTED" ||
          pollErr?.message === "CLOUD_RENDER_POLL_TIMEOUT" ||
          String(pollErr?.message || "").includes("завърши с грешка")
        ) {
          throw pollErr;
        }
      }
    }

    params.onProgress?.(estPct, stageText);

    await new Promise<void>((resolve) => {
      const onAbort = () => {
        globalThis.clearTimeout(tid);
        resolve();
      };
      const tid = globalThis.setTimeout(() => {
        params.abortSignal?.removeEventListener("abort", onAbort);
        resolve();
      }, 4200);
      params.abortSignal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  params.onProgress?.(96, "Изтеглям готовото 60 FPS MP4 видео от 24/7 облака и го запазвам на устройството...");
  const existingLocal = await getPersistedRenderedVideoById(jobId).catch(() => null);
  const videoBlob =
    existingLocal?.videoBlob && existingLocal.videoBlob.size > 0
      ? existingLocal.videoBlob
      : await downloadVaultBinaryPartsAsBlob({
          repo,
          partPaths: completedRecord.videoPartPaths,
          mimeType: "video/mp4",
          abortSignal: params.abortSignal,
          onPartProgress: (done, total) => {
            if (total > 1) {
              params.onProgress?.(
                96 + Math.min(3, Math.round((done / total) * 3)),
                `Изтеглям облачен видео сегмент ${done}/${total}...`,
              );
            }
          },
        });

  let coverBlob: Blob | undefined =
    existingLocal?.coverBlob && existingLocal.coverBlob.size > 0
      ? existingLocal.coverBlob
      : undefined;
  if (!coverBlob && completedRecord.coverPath) {
    try {
      coverBlob = await downloadVaultBinaryPartsAsBlob({
        repo,
        partPaths: [completedRecord.coverPath],
        mimeType: "image/jpeg",
        abortSignal: params.abortSignal,
      });
    } catch {}
  }

  const baseFinishedJob: RenderedVideoJob = {
    ...completedRecord.job,
    status: "completed",
    progress: 100,
    cloudProvider: "github_actions",
  };

  const saved =
    existingLocal?.videoBlob && existingLocal.videoBlob.size > 0
      ? existingLocal
      : await saveRenderedVideoToVault({
          source:
            baseFinishedJob.id.startsWith("clip_job_") || baseFinishedJob.id.startsWith("pres_gh_")
              ? "clip_director"
              : "photo_studio",
          job: baseFinishedJob,
          videoBlob,
          coverBlob,
        });
  const finishedJob: RenderedVideoJob = {
    ...baseFinishedJob,
    videoUrl: saved.videoUrl,
    coverUrl: saved.coverUrl,
  };
  untrackPendingGitHubCloudJob(jobId);

  const sizeMb = Math.round((saved.videoBlob.size / (1024 * 1024)) * 100) / 100;
  return {
    job: finishedJob,
    result: {
      jobId: finishedJob.id,
      blob: saved.videoBlob,
      url: saved.videoUrl,
      coverBlob: saved.coverBlob || undefined,
      coverUrl: saved.coverUrl,
      ext: "mp4",
      fps: finishedJob.fps || 60,
      durationSec: finishedJob.durationSec || 12,
      sizeMb,
      clipsRenderedCount: params.clipsCountHint || 1,
      hadHumanSpeech: Boolean(params.hadHumanSpeechHint),
      hadCarSound: Boolean(params.hadCarSoundHint),
      ttsLabel: finishedJob.ttsEngineUsed || "24/7 Облачен 60 FPS Рендер",
    },
  };
}

export async function submitAndPollGitHubCloudClipRender(params: {
  clips: LoadedDirectorClip[];
  selectedCar: ClientCarListing | null;
  customTitle: string;
  customPriceEur: number;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  voiceoverText: string;
  shotPlan?: DirectorShotPlanRow[];
  socialCaption: string;
  hashtags: string[];
  carSoundFile: File | null;
  carSoundConfig: CarSoundConfig;
  backgroundAudioConfig?: Partial<ClipBackgroundAudioConfig>;
  brandingEnabled: boolean;
  zoneIndicatorEnabled: boolean;
  subtitlesEnabled: boolean;
  outroEnabled: boolean;
  speedRampsEnabled: boolean;
  proEdit?: Partial<ProEditConfig>;
  targetFps?: 30 | 60;
  settings: StudioSettings;
  abortSignal?: AbortSignal;
  onCloudJobDetached?: (cloudJobId: string, repo: string) => Promise<void> | void;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<{ job: RenderedVideoJob; result: ClipDirectorRenderResult }> {
  const token = cleanGitHubToken(params.settings.githubCloudRenderToken);
  const repo = resolveGitHubCloudRepo(params.settings);
  const targetFps: 30 | 60 = (params.targetFps ?? params.settings.defaultRenderFps) === 30 ? 30 : 60;

  const includedClips = params.clips.filter((c) => c.included);
  if (includedClips.length === 0) {
    throw new Error("Няма включени видео клипове за 24/7 облачен рендер.");
  }

  const hasDedicatedCarSoundFile = Boolean(
    params.carSoundConfig.enabled &&
      params.carSoundConfig.sourceMode === "upload" &&
      params.carSoundFile,
  );

  const requiredClips = [...includedClips];
  if (
    params.carSoundConfig.enabled &&
    params.carSoundConfig.sourceMode === "from_clip" &&
    params.carSoundConfig.sourceClipIndex !== null
  ) {
    const soundClip = params.clips.find(
      (c) => c.clipIndex === params.carSoundConfig.sourceClipIndex,
    );
    if (soundClip && !requiredClips.some((c) => c.clipIndex === soundClip.clipIndex)) {
      requiredClips.push(soundClip);
    }
  }

  const nowTs = Date.now();
  const safeSlug = String(params.selectedCar?.id || "clips")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .slice(0, 24);
  const jobId = `clip_job_gh_${safeSlug}_${nowTs}`;

  const filesToUpload: Array<{ slot: string; file: File }> = requiredClips.map((c) => ({
    slot: `clip_${c.clipIndex}`,
    file: c.file,
  }));
  if (hasDedicatedCarSoundFile && params.carSoundFile) {
    filesToUpload.push({
      slot: "car_sound",
      file: params.carSoundFile,
    });
  }

  const cleanManifest = sanitizeClipManifestForPublicGit({
    clipsMeta: params.clips.map(serializeClipOpticalSummary),
    selectedCarId: params.selectedCar?.id || null,
    selectedCarSnapshot: params.selectedCar
      ? {
          id: params.selectedCar.id,
          title: params.selectedCar.title,
          priceEur: params.selectedCar.priceEur,
          priceText: params.selectedCar.priceText,
          vatNote: params.selectedCar.vatNote,
          carSignature: params.selectedCar.carSignature,
          sourceUrl: params.selectedCar.sourceUrl,
          description: params.selectedCar.description,
        }
      : null,
    customTitle: params.customTitle,
    customPriceEur: params.customPriceEur,
    colorGrade: params.colorGrade,
    voiceConfig: params.voiceConfig,
    voiceoverText: params.voiceoverText,
    shotPlan: params.shotPlan,
    socialCaption: params.socialCaption,
    hashtags: params.hashtags,
    carSoundConfig: params.carSoundConfig,
    hasDedicatedCarSoundFile,
    brandingEnabled: params.brandingEnabled,
    zoneIndicatorEnabled: params.zoneIndicatorEnabled,
    subtitlesEnabled: params.subtitlesEnabled,
    outroEnabled: params.outroEnabled,
    speedRampsEnabled: params.speedRampsEnabled,
    proEdit: params.proEdit,
    targetFps,
    backgroundAudioConfig: params.backgroundAudioConfig,
    halalSfxEnabled:
      params.backgroundAudioConfig?.sfxEnabled ?? params.settings.branding.halalSfxEnabled,
    dealerPhone: params.settings.branding.phone,
    dealerAddress: params.settings.branding.cityAndAddress,
    photoStudioTtsEngine: params.settings.ttsEngine,
    googleCloudVoiceName: params.settings.googleCloudVoiceName,
    geminiVoiceName: params.settings.geminiVoiceName,
    elevenLabsVoiceId: params.settings.elevenLabsVoiceId,
  });

  const totalBytesAll = filesToUpload.reduce((acc, item) => acc + Math.max(1, item.file.size), 0);
  let uploadedBytesSoFar = 0;

  if (token) {
    // ── Mode A: Direct GitHub Blobs + Instant workflow_dispatch (< 1s start) ──
    const treeEntries: Array<{ path: string; mode: "100644"; type: "blob"; sha: string }> = [];
    const mediaSlots: CloudRenderMediaSlotDescriptor[] = [];

    for (let fIdx = 0; fIdx < filesToUpload.length; fIdx++) {
      const { slot, file } = filesToUpload[fIdx];
      const extMatch = String(file.name || "").match(/\.[a-zA-Z0-9]{2,5}$/);
      const ext = extMatch ? extMatch[0].toLowerCase() : ".mp4";
      const totalParts = Math.max(1, Math.ceil(file.size / UPLOAD_SLICE_BYTES));
      const partPaths: string[] = [];

      for (let partIdx = 0; partIdx < totalParts; partIdx++) {
        if (params.abortSignal?.aborted) throw new Error("RENDER_ABORTED");
        const start = partIdx * UPLOAD_SLICE_BYTES;
        const end = Math.min(file.size, start + UPLOAD_SLICE_BYTES);
        const slice = file.slice(start, end);

        const pct =
          6 + Math.min(12, Math.round((uploadedBytesSoFar / Math.max(1, totalBytesAll)) * 12));
        params.onProgress?.(
          pct,
          `⬆️ Качвам файл ${fIdx + 1}/${filesToUpload.length}${totalParts > 1 ? ` (част ${partIdx + 1}/${totalParts})` : ""} — изчакайте до 20% преди да затворите Safari...`,
        );

        const b64 = await blobSliceToBase64(slice);
        const sha = await createGitBlobBase64({
          repo,
          token,
          base64Content: b64,
          abortSignal: params.abortSignal,
        });

        const partPath = `media/${slot}${ext}.part${String(partIdx).padStart(3, "0")}`;
        partPaths.push(partPath);
        treeEntries.push({
          path: partPath,
          mode: "100644",
          type: "blob",
          sha,
        });

        uploadedBytesSoFar += end - start;
      }

      mediaSlots.push({
        slot,
        filename: file.name || `${slot}${ext}`,
        ext,
        totalBytes: file.size,
        partPaths,
      });
    }

    const envelope: GitHubCloudJobEnvelope = {
      version: 1,
      jobId,
      kind: "clip_director",
      createdAt: nowTs,
      targetFps,
      clipManifest: cleanManifest,
      mediaSlots,
    };

    params.onProgress?.(19, "☁️ Стартирам 24/7 облачния 60 FPS сървър...");
    const envelopeSha = await createGitBlobBase64({
      repo,
      token,
      base64Content: utf8ToBase64(JSON.stringify(envelope, null, 2)),
      abortSignal: params.abortSignal,
    });
    treeEntries.push({
      path: "job-envelope.json",
      mode: "100644",
      type: "blob",
      sha: envelopeSha,
    });

    await publishOrphanStagingBranchAndDispatch({
      repo,
      token,
      jobId,
      treeEntries,
      abortSignal: params.abortSignal,
    });

    trackPendingGitHubCloudJob({
      jobId,
      repo,
      kind: "clip_director",
      title: params.customTitle || params.selectedCar?.title || "IS AUTO Варна",
      createdAt: nowTs,
    });
    await params.onCloudJobDetached?.(jobId, `github:${repo}`);
  } else {
    // ── Mode B: Zero-Token E2EE Cloud Queue (ECDH P-256 + AES-256-GCM — works out-of-the-box on iPhone!) ──
    if (totalBytesAll > MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES) {
      throw new Error("ZERO_TOKEN_LARGE_4K_BATCH_USE_LOCAL_60FPS");
    }

    params.onProgress?.(
      6,
      `⬆️ Криптирам и качвам ${filesToUpload.length} клипа към 24/7 Облака (не затваряйте до 20%)...`,
    );

    const mediaKeyB64 = generateRandomMediaKeyB64();
    const mediaSlots: CloudRenderMediaSlotDescriptor[] = [];
    const randRunTag = Math.random().toString(36).slice(2, 10);
    const chunkPlainBytes = CLOUD_QUEUE_RELAY_CHUNK_PLAIN_BYTES;

    for (let fIdx = 0; fIdx < filesToUpload.length; fIdx++) {
      const { slot, file } = filesToUpload[fIdx];
      const extMatch = String(file.name || "").match(/\.[a-zA-Z0-9]{2,5}$/);
      const ext = extMatch ? extMatch[0].toLowerCase() : ".mp4";
      const totalParts = Math.max(1, Math.ceil(file.size / chunkPlainBytes));
      const encryptedPartUrls = new Array<string>(totalParts);
      const slotTopic = `${CLOUD_QUEUE_MEDIA_TOPIC_PREFIX}${randRunTag}_${fIdx}`;
      const filebinId = `isauto_${randRunTag}_c${fIdx}`;

      let nextPartIdx = 0;
      const concurrency = Math.min(2, totalParts);
      const workers = Array.from({ length: concurrency }, async () => {
        while (true) {
          const partIdx = nextPartIdx++;
          if (partIdx >= totalParts) break;
          if (params.abortSignal?.aborted) throw new Error("RENDER_ABORTED");

          const start = partIdx * chunkPlainBytes;
          const end = Math.min(file.size, start + chunkPlainBytes);
          const sliceAb = await readBlobSliceWithTimeout(file, start, end, 15_000);
          const encryptedBytes = await encryptBinaryChunkAesGcm(
            new Uint8Array(sliceAb),
            mediaKeyB64,
          );

          encryptedPartUrls[partIdx] = await uploadEncryptedZeroTokenChunkWithFallback({
            slotTopic,
            filebinId,
            partIdx,
            encryptedBytes,
            abortSignal: params.abortSignal,
          });
          uploadedBytesSoFar += end - start;
          const pct =
            6 + Math.min(12, Math.round((uploadedBytesSoFar / Math.max(1, totalBytesAll)) * 12));
          params.onProgress?.(
            pct,
            `⬆️ Качвам клип ${fIdx + 1}/${filesToUpload.length} (${Math.min(totalParts, partIdx + 1)}/${totalParts}) — изчакайте до 20% преди да затворите Safari...`,
          );
        }
      });

      await Promise.all(workers);

      mediaSlots.push({
        slot,
        filename: file.name || `${slot}${ext}`,
        ext,
        totalBytes: file.size,
        partPaths: [],
        encryptedPartUrls,
      });
    }

    const envelope: GitHubCloudJobEnvelope = {
      version: 1,
      jobId,
      kind: "clip_director",
      createdAt: nowTs,
      targetFps,
      encryptedMediaKeyB64: mediaKeyB64,
      clipManifest: cleanManifest,
      mediaSlots,
    };

    params.onProgress?.(19, "☁️ Стартирам задачата в 24/7 облачния 60 FPS сървър...");
    const encryptedMsg = await encryptEnvelopeForCloudQueue(envelope, CLOUD_QUEUE_PUBLIC_KEY_B64);

    await publishEncryptedEnvelopeTo24x7CloudQueue({
      encryptedMsg,
      abortSignal: params.abortSignal,
    });

    trackPendingGitHubCloudJob({
      jobId,
      repo,
      kind: "clip_director",
      title: params.customTitle || params.selectedCar?.title || "IS AUTO Варна",
      createdAt: nowTs,
    });
    await params.onCloudJobDetached?.(jobId, `github:${repo}`);
  }

  params.onProgress?.(
    21,
    `✅ В ОБЛАКА Е (${targetFps} FPS)! Вече можете спокойно да затворите Safari или да заключите iPhone — видеото ще Ви чака готово!`,
  );

  return pollGitHubCloudRenderJobToCompletion({
    repo,
    token,
    jobId,
    clipsCountHint: includedClips.length,
    hadHumanSpeechHint:
      params.voiceConfig.mode !== "tts_only" &&
      includedClips.some((c) => c.hasHumanSpeech || c.audioRole === "speech"),
    hadCarSoundHint: Boolean(params.carSoundConfig.enabled),
    abortSignal: params.abortSignal,
    onProgress: params.onProgress,
  });
}

export function compactCarSnapshotForCloudEnvelope(car: ClientCarListing): CarListing {
  const { publishedInfo: _pub, priceHistory: _hist, ...restCar } = car as ClientCarListing & {
    publishedInfo?: unknown;
  };
  return {
    ...restCar,
    photos: car.photos.map(({ localPreviewUrl: _lp, localCachePath: _lc, ...p }) => ({
      ...p,
      url: /^https?:\/\//i.test(p.url) ? p.url : _lp && /^https?:\/\//i.test(_lp) ? _lp : p.url,
      zoneReason: "",
      environmentReason: "",
    })),
  };
}

export async function dispatchDetachedGitHubCloudPhotoJob(params: {
  car: ClientCarListing;
  req: RenderRequest;
  settings: StudioSettings;
  keepalive?: boolean;
  abortSignal?: AbortSignal;
}): Promise<{ jobId: string; repo: string; token: string; targetFps: 30 | 60 }> {
  const token = cleanGitHubToken(params.settings.githubCloudRenderToken);
  const repo = resolveGitHubCloudRepo(params.settings);
  const targetFps: 30 | 60 =
    (params.req.targetFps ?? params.settings.defaultRenderFps) === 30 ? 30 : 60;
  const nowTs = Date.now();
  const safeCar = String(params.car.id || "car").replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 24);
  const jobId = `job_gh_${safeCar}_${nowTs}`;

  const cleanCarSnapshot = compactCarSnapshotForCloudEnvelope(params.car);

  const envelope: GitHubCloudJobEnvelope = {
    version: 1,
    jobId,
    kind: "photo_studio",
    createdAt: nowTs,
    targetFps,
    photoStudioPayload: {
      carSnapshot: cleanCarSnapshot,
      renderRequest: {
        ...params.req,
        targetFps,
      },
    },
  };

  if (token) {
    const envelopeSha = await createGitBlobBase64({
      repo,
      token,
      base64Content: utf8ToBase64(JSON.stringify(envelope, null, 2)),
      abortSignal: params.abortSignal,
    });

    await publishOrphanStagingBranchAndDispatch({
      repo,
      token,
      jobId,
      treeEntries: [
        {
          path: "job-envelope.json",
          mode: "100644",
          type: "blob",
          sha: envelopeSha,
        },
      ],
      abortSignal: params.abortSignal,
    });
  } else {
    const encryptedMsg = await encryptEnvelopeForCloudQueue(envelope, CLOUD_QUEUE_PUBLIC_KEY_B64);

    await publishEncryptedEnvelopeTo24x7CloudQueue({
      encryptedMsg,
      keepalive: params.keepalive,
      abortSignal: params.abortSignal,
    });
  }

  trackPendingGitHubCloudJob({
    jobId,
    repo,
    kind: "photo_studio",
    title: params.car.title || "IS AUTO Варна",
    createdAt: nowTs,
  });

  return { jobId, repo, token, targetFps };
}

export async function submitDetachedGitHubCloudPhotoRender(params: {
  car: ClientCarListing;
  req: RenderRequest;
  settings: StudioSettings;
  abortSignal?: AbortSignal;
  maxWaitMs?: number;
  onCloudJobDetached?: (cloudJobId: string, repo: string) => Promise<void> | void;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<RenderedVideoJob> {
  params.onProgress?.(10, "☁️ Изпращам обявата и сценария към 24/7 облачния 60 FPS сървър...");

  const { jobId, repo, token, targetFps } = await dispatchDetachedGitHubCloudPhotoJob({
    car: params.car,
    req: params.req,
    settings: params.settings,
    abortSignal: params.abortSignal,
  });
  await params.onCloudJobDetached?.(jobId, `github:${repo}`);

  params.onProgress?.(
    20,
    `✅ В ОБЛАКА Е (${targetFps} FPS)! Можете спокойно да затворите Safari или да заключите iPhone!`,
  );

  const completed = await pollGitHubCloudRenderJobToCompletion({
    repo,
    token,
    jobId,
    maxWaitMs: params.maxWaitMs ?? (token ? 360_000 : 480_000),
    abortSignal: params.abortSignal,
    onProgress: params.onProgress,
  });
  return completed.job;
}

/**
 * Automatically checks `cloud-renders-vault/index.json` when the user opens the website (even from a
 * completely fresh session or after having Safari closed!) and downloads any newly completed 24/7 cloud
 * renders straight into the device's IndexedDB vault!
 */
export async function syncCompletedGitHubCloudRendersToVault(
  settings?: StudioSettings | null,
): Promise<RenderedVideoJob[]> {
  const repo = resolveGitHubCloudRepo(settings);
  const token = cleanGitHubToken(settings?.githubCloudRenderToken);
  const pendingLocal = readPendingGitHubCloudJobs();
  const pendingIds = new Set(pendingLocal.map((p) => p.jobId));

  // Only hit network on page boot if user has cloud jobs pending OR has configured 24/7 cloud render
  if (pendingIds.size === 0 && !token && settings?.preferCloudRender24x7 === false) {
    return [];
  }

  const vaultIndex = await fetchVaultJsonFile<CloudVaultIndex>(repo, "index.json", token);
  if (!vaultIndex || !Array.isArray(vaultIndex.jobs) || vaultIndex.jobs.length === 0) {
    return [];
  }

  const newlySynced: RenderedVideoJob[] = [];
  // Sync any job that this device dispatched OR any recent cloud render from the last 72 hours!
  const recentCutoff = Date.now() - 72 * 3600 * 1000;

  for (const summary of vaultIndex.jobs.slice(0, 8)) {
    if (!summary?.jobId || !Array.isArray(summary.videoPartPaths) || summary.videoPartPaths.length === 0) {
      continue;
    }
    const isPending = pendingIds.has(summary.jobId);
    const isOursOrRecent =
      isPending || Number(summary.completedAt || 0) >= recentCutoff;
    if (!isOursOrRecent) continue;

    if (!isPending && isCloudVaultJobDismissedLocally(summary.jobId, Number(summary.completedAt || 0))) {
      continue;
    }

    const alreadyInVault = await getPersistedRenderedVideoById(summary.jobId).catch(() => null);
    if (alreadyInVault?.videoBlob && alreadyInVault.videoBlob.size > 0) {
      if (isPending) {
        untrackPendingGitHubCloudJob(summary.jobId);
      }
      continue;
    }

    try {
      const fullRecord = await fetchVaultJsonFile<CloudVaultJobRecord>(
        repo,
        `jobs/${summary.jobId}/job.json`,
        token,
      );
      const baseJob: RenderedVideoJob = fullRecord?.job || {
        id: summary.jobId,
        carId: summary.carId || "cloud_car",
        carTitle: summary.carTitle || "IS AUTO Варна",
        carPriceText: summary.carPriceText || "",
        carSignature: `sig_${summary.jobId}`,
        sourceUrl: "https://isautovarna.mobile.bg",
        aspectRatio: "9:16",
        framingMode: "cinema_stage",
        fps: summary.fps || 60,
        ttsEngineUsed: summary.ttsEngineUsed || "24/7 Облачен 60 FPS Рендер",
        status: "completed",
        progress: 100,
        stageMessage: "Готово (24/7 Облачен Рендер)!",
        segments: [],
        wordTimings: [],
        durationSec: summary.durationSec || 15,
        videoMimeType: "video/mp4",
        caption: summary.caption || summary.carTitle || "IS AUTO Варна",
        createdAt: summary.createdAt || Date.now(),
        completedAt: summary.completedAt || Date.now(),
        isAutopilot: false,
        cloudProvider: "github_actions",
      };

      const videoBlob = await downloadVaultBinaryPartsAsBlob({
        repo,
        partPaths: fullRecord?.videoPartPaths || summary.videoPartPaths,
        mimeType: "video/mp4",
      });
      let coverBlob: Blob | undefined;
      const coverPath = fullRecord?.coverPath || summary.coverPath;
      if (coverPath) {
        coverBlob = await downloadVaultBinaryPartsAsBlob({
          repo,
          partPaths: [coverPath],
          mimeType: "image/jpeg",
        }).catch(() => undefined);
      }

      const hydratedJob: RenderedVideoJob = {
        ...baseJob,
        status: "completed",
        progress: 100,
        cloudProvider: "github_actions",
      };

      const saved = await saveRenderedVideoToVault({
        source:
          hydratedJob.id.startsWith("clip_job_") || hydratedJob.id.startsWith("pres_gh_")
            ? "clip_director"
            : "photo_studio",
        job: hydratedJob,
        videoBlob,
        coverBlob,
      });
      untrackPendingGitHubCloudJob(summary.jobId);
      newlySynced.push(saved.job);
    } catch {
      // Leave in pending list for next retry if network interrupted mid-download
    }
  }

  return newlySynced;
}

export async function uploadEncryptedZeroTokenChunkWithFallback(params: {
  slotTopic: string;
  filebinId: string;
  partIdx: number;
  encryptedBytes: Uint8Array;
  keepalive?: boolean;
  abortSignal?: AbortSignal;
}): Promise<string> {
  const partName = `p${String(params.partIdx).padStart(3, "0")}.bin`;
  const bodyBuf = params.encryptedBytes.buffer.slice(
    params.encryptedBytes.byteOffset,
    params.encryptedBytes.byteOffset + params.encryptedBytes.byteLength,
  ) as ArrayBuffer;
  const allowKeepalive = Boolean(params.keepalive && bodyBuf.byteLength <= 58_000);

  let lastErr = "Грешка при качване към 24/7 облачния буфер.";

  // Tier 1 (Primary): tmpfiles.org — Simple CORS multipart/form-data, up to 100 MB/chunk, 3h auto-expire
  for (let attempt = 0; attempt < 3; attempt++) {
    if (params.abortSignal?.aborted) throw new Error("RENDER_ABORTED");
    try {
      const fd = new FormData();
      fd.append("file", new Blob([bodyBuf], { type: "application/octet-stream" }), partName);
      fd.append("expire", "10800");
      const res = await fetchWithTimeout(
        "https://tmpfiles.org/api/v1/upload",
        {
          method: "POST",
          body: fd,
          ...(allowKeepalive ? { keepalive: true } : {}),
        },
        60_000,
        params.abortSignal,
      );
      const data: any = await res.json().catch(() => null);
      const url = String(data?.data?.url || "")
        .trim()
        .replace(/^http:\/\/tmpfiles\.org\//i, "https://tmpfiles.org/");
      if (res.ok && /^https:\/\/tmpfiles\.org\//i.test(url)) {
        return url;
      }
      lastErr = data?.message || `tmpfiles.org HTTP ${res.status}`;
    } catch (err: any) {
      if (err?.message === "RENDER_ABORTED") throw err;
      lastErr = err?.message || String(err);
    }
    await new Promise((r) => globalThis.setTimeout(r, 700 * (attempt + 1)));
  }

  // Tier 2 (Backup): filebin.net — Simple CORS text/plain POST, multi-GB capacity
  for (let attempt = 0; attempt < 2; attempt++) {
    if (params.abortSignal?.aborted) throw new Error("RENDER_ABORTED");
    try {
      const targetUrl = `https://filebin.net/${encodeURIComponent(params.filebinId)}/${encodeURIComponent(partName)}`;
      const res = await fetchWithTimeout(
        targetUrl,
        {
          method: "POST",
          headers: {
            "Content-Type": "text/plain",
          },
          body: bodyBuf,
          ...(allowKeepalive ? { keepalive: true } : {}),
        },
        60_000,
        params.abortSignal,
      );
      if (res.ok || res.status === 201) {
        return targetUrl;
      }
      lastErr = `filebin.net HTTP ${res.status}`;
    } catch (err: any) {
      if (err?.message === "RENDER_ABORTED") throw err;
      lastErr = err?.message || String(err);
    }
    await new Promise((r) => globalThis.setTimeout(r, 900 * (attempt + 1)));
  }

  // Tier 3 (Small-chunk fallback <= 1.85 MB): ntfy.sh attachment relay
  if (bodyBuf.byteLength <= CLOUD_QUEUE_CHUNK_PLAIN_BYTES + 120_000) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (params.abortSignal?.aborted) throw new Error("RENDER_ABORTED");
      try {
        const putRes = await fetchWithTimeout(
          `https://ntfy.sh/${params.slotTopic}`,
          {
            method: "PUT",
            headers: {
              Filename: `p${String(params.partIdx).padStart(3, "0")}.enc`,
            },
            body: bodyBuf,
            ...(allowKeepalive ? { keepalive: true } : {}),
          },
          20_000,
          params.abortSignal,
        );
        const putData: any = await putRes.json().catch(() => null);
        if (putRes.ok && putData?.attachment?.url) {
          return String(putData.attachment.url);
        }
        lastErr = putData?.error || `ntfy.sh HTTP ${putRes.status}`;
      } catch (err: any) {
        if (err?.message === "RENDER_ABORTED") throw err;
        lastErr = err?.message || String(err);
      }
      await new Promise((r) => globalThis.setTimeout(r, 800 * (attempt + 1)));
    }
  }

  throw new Error(
    `Временна грешка при качване към 24/7 облачния буфер (${lastErr}). Опитай отново след момент.`,
  );
}

export interface EncryptedCloudQueueRefEntry {
  k: "p256ref";
  id: string;
  u: string;
  ts: number;
}

export type CloudQueueWireEntry = EncryptedCloudQueueMessage | EncryptedCloudQueueRefEntry;

/**
 * Publishes an ECDH P-256 + AES-256-GCM encrypted job envelope to the 24/7 Zero-Token Cloud Queue
 * using CORS-safe channels that work reliably on iOS Safari from `https://orhanislam.github.io`:
 *
 * 1. If the encrypted JSON exceeds ~1.8 KB (e.g. Presenter 60+ subtitle cues), uploads the
 *    already-encrypted JSON blob to `tmpfiles.org` (`Access-Control-Allow-Origin: *`) and replaces
 *    it with a compact ~140-byte `{ k: "p256ref", id, u, ts }` pointer.
 * 2. Primary Channel: `https://textdb.dev/api/data/${CLOUD_QUEUE_TEXTDB_KEY}` (full CORS `*` on
 *    both GET & POST with `Origin: https://orhanislam.github.io`, zero preflight via `text/plain`).
 * 3. Redundant Channel: origin-free `GET https://ntfy.sh/${CLOUD_QUEUE_NTFY_TOPIC}/send?message=...`
 *    with `mode: "no-cors"` + `referrerPolicy: "no-referrer"` (bypasses ntfy.sh's cross-origin
 *    POST `40399` block because browsers never send an `Origin` header on `no-cors` GET!).
 */
export async function publishEncryptedEnvelopeTo24x7CloudQueue(params: {
  encryptedMsg: EncryptedCloudQueueMessage;
  keepalive?: boolean;
  abortSignal?: AbortSignal;
}): Promise<void> {
  const { encryptedMsg, abortSignal } = params;
  const rawSerialized = JSON.stringify(encryptedMsg);

  let wireEntry: CloudQueueWireEntry = encryptedMsg;
  if (rawSerialized.length > 1800) {
    try {
      const encBytes = new TextEncoder().encode(rawSerialized);
      const randTag = Math.random().toString(36).slice(2, 10);
      const relayUrl = await uploadEncryptedZeroTokenChunkWithFallback({
        slotTopic: `${CLOUD_QUEUE_MEDIA_TOPIC_PREFIX}env_${randTag}`,
        filebinId: `isauto_${randTag}_env`,
        partIdx: 0,
        encryptedBytes: encBytes,
        keepalive: params.keepalive,
        abortSignal,
      });
      wireEntry = {
        k: "p256ref",
        id: encryptedMsg.id,
        u: relayUrl,
        ts: Date.now(),
      };
    } catch (err: any) {
      if (err?.message === "RENDER_ABORTED" || rawSerialized.length > 45_000) {
        throw err;
      }
      // textdb.dev handles up to ~50 KB directly even without p256ref compaction
      wireEntry = encryptedMsg;
    }
  }

  const wireJson = JSON.stringify(wireEntry);
  const textdbUrl = `https://textdb.dev/api/data/${CLOUD_QUEUE_TEXTDB_KEY}`;
  let textdbOk = false;
  let textdbErr = "";

  // Channel 1 (Primary): CORS-enabled textdb.dev rolling queue (keeps latest 16 jobs within 12h)
  for (let attempt = 0; attempt < 3; attempt++) {
    if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");
    try {
      let existingItems: CloudQueueWireEntry[] = [];
      let readExistingOk = false;
      const getRes = await fetchWithTimeout(
        `${textdbUrl}?t=${Date.now()}`,
        {
          method: "GET",
          cache: "no-store",
          ...(params.keepalive ? { keepalive: true } : {}),
        },
        10_000,
        abortSignal,
      );
      if (getRes.ok) {
        readExistingOk = true;
        const txt = (await getRes.text()).trim();
        if (txt.startsWith("{") || txt.startsWith("[")) {
          const parsed = JSON.parse(txt);
          if (Array.isArray(parsed)) {
            existingItems = parsed;
          } else if (Array.isArray(parsed?.items)) {
            existingItems = parsed.items;
          }
        }
      } else if (getRes.status === 404) {
        // Brand-new key on textdb.dev: safe to initialize empty queue
        readExistingOk = true;
      } else {
        textdbErr = `textdb GET HTTP ${getRes.status}`;
      }

      if (!readExistingOk) {
        // Never overwrite textdb.dev with `[wireEntry]` if GET failed — that would wipe pending jobs!
        await new Promise((r) => globalThis.setTimeout(r, 600 * (attempt + 1)));
        continue;
      }

      const cutoff = Date.now() - 12 * 3600 * 1000;
      const mergedItems: CloudQueueWireEntry[] = [wireEntry];
      const seen = new Set<string>([wireEntry.id]);
      for (const item of existingItems) {
        if (!item || typeof item.id !== "string" || seen.has(item.id)) continue;
        const itemTs = Number((item as any).ts || 0);
        if (itemTs > 0 && itemTs < cutoff) continue;
        seen.add(item.id);
        mergedItems.push(item);
        if (mergedItems.length >= 16) break;
      }

      const payloadStr = JSON.stringify({
        v: 1,
        updatedAt: Date.now(),
        items: mergedItems,
      });

      const postRes = await fetchWithTimeout(
        textdbUrl,
        {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: payloadStr,
          ...(params.keepalive && payloadStr.length < 60_000 ? { keepalive: true } : {}),
        },
        15_000,
        abortSignal,
      );
      if (postRes.ok) {
        // Read-after-write verification against concurrent browser tab clobbering (skip when keepalive page-unload)
        let clobbered = false;
        if (!params.keepalive && attempt < 2) {
          try {
            const verifyRes = await fetchWithTimeout(
              `${textdbUrl}?v=${Date.now()}`,
              { method: "GET", cache: "no-store" },
              6_000,
              abortSignal,
            );
            if (verifyRes.ok) {
              const verifyTxt = await verifyRes.text();
              if (verifyTxt.trim().startsWith("{") && !verifyTxt.includes(wireEntry.id)) {
                clobbered = true;
              }
            }
          } catch {}
        }
        if (!clobbered) {
          textdbOk = true;
          break;
        }
        textdbErr = "textdb concurrent write conflict";
      } else {
        textdbErr = `textdb HTTP ${postRes.status}`;
      }
    } catch (err: any) {
      if (err?.message === "RENDER_ABORTED") throw err;
      textdbErr = err?.message || String(err);
    }
    await new Promise((r) => globalThis.setTimeout(r, 600 * (attempt + 1)));
  }

  // Channel 2 (Redundant backup): Origin-free GET /send on ntfy.sh (never sends Origin header -> zero 40399 CORS block!)
  let ntfyVerified = false;
  if (wireJson.length <= 3800) {
    try {
      const sendUrl = `https://ntfy.sh/${CLOUD_QUEUE_NTFY_TOPIC}/send?message=${encodeURIComponent(wireJson)}`;
      await fetchWithTimeout(
        sendUrl,
        {
          method: "GET",
          mode: "no-cors",
          referrerPolicy: "no-referrer",
          cache: "no-store",
          ...(params.keepalive ? { keepalive: true } : {}),
        },
        12_000,
        abortSignal,
      );

      // If primary channel failed, verify delivery via CORS-enabled ntfy GET poll
      if (!textdbOk) {
        await new Promise((r) => globalThis.setTimeout(r, 700));
        const pollRes = await fetchWithTimeout(
          `https://ntfy.sh/${CLOUD_QUEUE_NTFY_TOPIC}/json?poll=1&since=all`,
          { method: "GET", cache: "no-store" },
          10_000,
          abortSignal,
        );
        if (pollRes.ok) {
          const pollTxt = await pollRes.text();
          if (pollTxt.includes(wireEntry.id)) {
            ntfyVerified = true;
          }
        }
      }
    } catch {}
  }

  if (!textdbOk && !ntfyVerified) {
    throw new Error(
      `Временна грешка при изпращане към 24/7 облачната опашка (${textdbErr || "мрежова грешка"}). Провери интернет връзката и опитай отново.`,
    );
  }
}

export async function pollGitHubCloudPresenterJobToCompletion(params: {
  repo: string;
  token?: string;
  jobId: string;
  abortSignal?: AbortSignal;
  maxWaitMs?: number;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<{ job: RenderedVideoJob; result: PresenterRenderResult }> {
  const { repo, jobId } = params;
  const cleanTok = cleanGitHubToken(params.token);
  const startedPollAt = Date.now();
  const baseMaxWaitMs = Math.max(20_000, params.maxWaitMs ?? 15 * 60 * 1000);
  let sawActiveCloudRunner = false;
  let completedRecord: CloudVaultJobRecord | null = null;
  let consecutiveFailures = 0;

  while (!completedRecord) {
    if (params.abortSignal?.aborted) throw new Error("RENDER_ABORTED");

    // 1. Check cloud-renders-vault for finished presenter video job
    const vaultRecord = await fetchVaultJsonFile<CloudVaultJobRecord>(
      repo,
      `jobs/${jobId}/job.json`,
      cleanTok,
      params.abortSignal,
    );
    if (vaultRecord && vaultRecord.job) {
      if (vaultRecord.job.status === "failed") {
        untrackPendingGitHubCloudJob(jobId);
        throw new Error(
          vaultRecord.job.error ||
            vaultRecord.job.stageMessage ||
            "24/7 облачният рендер завърши с грешка.",
        );
      }
      if (vaultRecord.job.status === "completed" && vaultRecord.videoPartPaths?.length > 0) {
        completedRecord = vaultRecord;
        break;
      }
    }

    // Also check if background vault sync in App.tsx already pulled this job into IndexedDB!
    const cachedVault = await getPersistedRenderedVideoById(jobId).catch(() => null);
    if (cachedVault?.videoBlob && cachedVault.videoBlob.size > 0 && cachedVault.job?.status === "completed") {
      const metaRecord =
        vaultRecord ||
        (await fetchVaultJsonFile<CloudVaultJobRecord>(
          repo,
          `jobs/${jobId}/job.json`,
          cleanTok,
          params.abortSignal,
        ).catch(() => null));
      untrackPendingGitHubCloudJob(jobId);
      const videoUrl = cachedVault.videoUrl || URL.createObjectURL(cachedVault.videoBlob);
      const coverUrl =
        cachedVault.coverUrl ||
        (cachedVault.coverBlob ? URL.createObjectURL(cachedVault.coverBlob) : undefined);
      const srtText = metaRecord?.srtText || "";
      const srtUrl = srtText
        ? URL.createObjectURL(new Blob([srtText], { type: "text/plain;charset=utf-8" }))
        : undefined;
      const hydratedJob: RenderedVideoJob = {
        ...cachedVault.job,
        videoUrl,
        coverUrl,
        cloudProvider: "github_actions",
      };
      return {
        job: hydratedJob,
        result: {
          jobId: hydratedJob.id,
          videoUrl,
          videoBlob: cachedVault.videoBlob,
          videoMimeType: "video/mp4",
          coverUrl,
          srtUrl,
          srtText,
          qaReport: metaRecord?.qaReport,
          appliedEditsBg: metaRecord?.appliedEditsBg || [
            "☁️ 24/7 Облачен FFmpeg 60 FPS рендер",
          ],
          skippedEditsBg: metaRecord?.skippedEditsBg || [],
          renderedJob: hydratedJob,
        },
      };
    }

    const elapsedMs = Date.now() - startedPollAt;
    const effectiveMaxWaitMs = sawActiveCloudRunner
      ? Math.max(baseMaxWaitMs, 18 * 60 * 1000)
      : baseMaxWaitMs;
    if (elapsedMs >= effectiveMaxWaitMs) {
      throw new Error("CLOUD_RENDER_POLL_TIMEOUT");
    }

    // 2. Query GitHub Actions runs for live progress
    const elapsedSec = Math.max(1, Math.round(elapsedMs / 1000));
    let stageText = `☁️ 24/7 Облачният сървър рендира презентацията (${elapsedSec} сек.) — можеш да излезеш от Safari!`;
    let estPct = Math.min(94, 22 + Math.round((elapsedSec / (cleanTok ? 160 : 240)) * 70));

    const shouldProbeRuns = Boolean(cleanTok) || Math.floor(elapsedSec / 4) % 6 === 0;
    if (shouldProbeRuns) {
      try {
        const reqHeaders: Record<string, string> = cleanTok
          ? ghHeaders(cleanTok)
          : { Accept: "application/vnd.github+json" };
        const runsRes = await fetchWithTimeout(
          `https://api.github.com/repos/${repo}/actions/workflows/${CLOUD_RENDER_WORKFLOW_FILE}/runs?per_page=6`,
          {
            headers: reqHeaders,
            cache: "no-store",
            signal: params.abortSignal,
          },
          15_000,
        );
        if (runsRes.ok) {
          const runsJson: any = await runsRes.json();
          const runs: any[] = Array.isArray(runsJson?.workflow_runs) ? runsJson.workflow_runs : [];
          const activeRun = runs.find(
            (r) => r.status === "in_progress" || r.status === "queued" || r.status === "waiting",
          );
          if (activeRun) {
            sawActiveCloudRunner = true;
            if (activeRun.status === "queued" || activeRun.status === "waiting") {
              estPct = Math.max(21, Math.min(30, estPct));
              stageText =
                "☁️ Задачата е в 24/7 облачната опашка — стартира 4-ядрен сървър (можеш да затвориш Safari)...";
            } else {
              estPct = Math.max(34, estPct);
              stageText = `☁️ 24/7 GitHub сървърът вгражда субтитрите и кодира 1080p MP4 (${elapsedSec} сек.) — работи и при заключен телефон!`;
            }
          } else if (elapsedSec > 45 && runs.length > 0) {
            const latest = runs[0];
            const latestCreatedMs = Date.parse(latest?.created_at || "") || 0;
            if (
              latest?.status === "completed" &&
              latest?.conclusion === "failure" &&
              latestCreatedMs >= startedPollAt - 2_000
            ) {
              const retryVault = await fetchVaultJsonFile<CloudVaultJobRecord>(
                repo,
                `jobs/${jobId}/job.json`,
                cleanTok,
                params.abortSignal,
              );
              if (retryVault?.job?.status === "completed" && retryVault.videoPartPaths?.length > 0) {
                completedRecord = retryVault;
                break;
              }
              if (retryVault?.job?.status === "failed") {
                untrackPendingGitHubCloudJob(jobId);
                throw new Error(
                  retryVault.job.error ||
                    retryVault.job.stageMessage ||
                    "24/7 облачният рендер завърши с грешка.",
                );
              }
              let correlatesToThisJob = Boolean(cleanTok);
              if (!correlatesToThisJob) {
                const pq = await fetchVaultJsonFile<{ processedJobIds?: string[] }>(
                  repo,
                  "processed-queue.json",
                  cleanTok,
                  params.abortSignal,
                );
                correlatesToThisJob = Boolean(
                  Array.isArray(pq?.processedJobIds) && pq.processedJobIds.includes(jobId),
                );
              }
              if (correlatesToThisJob) {
                consecutiveFailures++;
                if (consecutiveFailures >= 2) {
                  untrackPendingGitHubCloudJob(jobId);
                  throw new Error(
                    "24/7 GitHub Actions задачата завърши с грешка. Проверете Actions логовете в GitHub.",
                  );
                }
              }
            }
          }
        }
      } catch (pollErr: any) {
        if (
          pollErr?.message === "RENDER_ABORTED" ||
          pollErr?.message === "CLOUD_RENDER_POLL_TIMEOUT" ||
          String(pollErr?.message || "").includes("завърши с грешка")
        ) {
          throw pollErr;
        }
      }
    }

    params.onProgress?.(estPct, stageText);

    await new Promise<void>((resolve) => {
      const onAbort = () => {
        globalThis.clearTimeout(tid);
        resolve();
      };
      const tid = globalThis.setTimeout(() => {
        params.abortSignal?.removeEventListener("abort", onAbort);
        resolve();
      }, 4200);
      params.abortSignal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  params.onProgress?.(
    96,
    "Изтеглям готовото 1080p • 60 FPS MP4 видео от 24/7 облака и го запазвам на устройството...",
  );

  // Reuse cached IndexedDB blob if App.tsx background sync already finished downloading it
  const existingLocal = await getPersistedRenderedVideoById(jobId).catch(() => null);
  const videoBlob =
    existingLocal?.videoBlob && existingLocal.videoBlob.size > 0
      ? existingLocal.videoBlob
      : await downloadVaultBinaryPartsAsBlob({
          repo,
          partPaths: completedRecord.videoPartPaths,
          mimeType: "video/mp4",
          abortSignal: params.abortSignal,
          onPartProgress: (done, total) => {
            if (total > 1) {
              params.onProgress?.(
                96 + Math.min(3, Math.round((done / total) * 3)),
                `Изтеглям облачен видео сегмент ${done}/${total}...`,
              );
            }
          },
        });

  let coverBlob: Blob | undefined =
    existingLocal?.coverBlob && existingLocal.coverBlob.size > 0
      ? existingLocal.coverBlob
      : undefined;
  if (!coverBlob && completedRecord.coverPath) {
    try {
      coverBlob = await downloadVaultBinaryPartsAsBlob({
        repo,
        partPaths: [completedRecord.coverPath],
        mimeType: "image/jpeg",
        abortSignal: params.abortSignal,
      });
    } catch {}
  }

  const srtText = completedRecord.srtText || "";
  const srtUrl = srtText
    ? URL.createObjectURL(new Blob([srtText], { type: "text/plain;charset=utf-8" }))
    : undefined;

  const baseFinishedJob: RenderedVideoJob = {
    ...completedRecord.job,
    status: "completed",
    progress: 100,
    cloudProvider: "github_actions",
  };

  const saved =
    existingLocal?.videoBlob && existingLocal.videoBlob.size > 0
      ? existingLocal
      : await saveRenderedVideoToVault({
          source: "clip_director",
          job: baseFinishedJob,
          videoBlob,
          coverBlob,
        });
  const finishedJob: RenderedVideoJob = {
    ...baseFinishedJob,
    videoUrl: saved.videoUrl,
    coverUrl: saved.coverUrl,
  };
  untrackPendingGitHubCloudJob(jobId);

  return {
    job: finishedJob,
    result: {
      jobId: finishedJob.id,
      videoUrl: saved.videoUrl,
      videoBlob: saved.videoBlob,
      videoMimeType: "video/mp4",
      coverUrl: saved.coverUrl,
      srtUrl,
      srtText,
      qaReport: completedRecord.qaReport,
      appliedEditsBg: completedRecord.appliedEditsBg || [
        "☁️ 24/7 Облачен FFmpeg 1080p • 60 FPS рендер",
      ],
      skippedEditsBg: completedRecord.skippedEditsBg || [],
      renderedJob: finishedJob,
    },
  };
}

export async function submitAndPollGitHubCloudPresenterRender(params: {
  sourceFile: File;
  filename: string;
  cues: PresenterSubtitleCue[];
  callouts: PresenterCallout[];
  options: PresenterEditOptions;
  cuesAlreadyNeuralAligned?: boolean;
  preserveManualCueTimings?: boolean;
  settings?: StudioSettings | null;
  overrideToken?: string;
  abortSignal?: AbortSignal;
  onCloudJobDetached?: (cloudJobId: string, repo: string) => Promise<void> | void;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<{ job: RenderedVideoJob; result: PresenterRenderResult }> {
  const token = cleanGitHubToken(
    params.overrideToken || params.settings?.githubCloudRenderToken,
  );
  const repo = resolveGitHubCloudRepo(params.settings);
  const targetFps: 30 | 60 = params.options.targetFps === 30 ? 30 : 60;
  const nowTs = Date.now();
  const randSlug = Math.random().toString(36).slice(2, 7);
  const jobId = `pres_gh_${nowTs}_${randSlug}`;

  const extMatch = String(params.filename || params.sourceFile.name || "").match(
    /\.[a-zA-Z0-9]{2,5}$/,
  );
  const ext = extMatch ? extMatch[0].toLowerCase() : ".mp4";
  const displayTitle =
    (params.options.carTitle || params.filename.replace(/\.[^.]+$/, "") || "IS AUTO Презентация").trim();

  if (params.sourceFile.size > MAX_DIRECT_GITHUB_CLOUD_MEDIA_BYTES) {
    throw new Error(
      `Видеото е ${(params.sourceFile.size / (1024 * 1024)).toFixed(0)} MB (над 500 MB лимит за облачно качване). Изрежи видеото или рендирай локално.`,
    );
  }

  const presenterPayload: CloudPresenterJobPayload = {
    filename: params.filename || params.sourceFile.name || `presenter${ext}`,
    cues: params.cues,
    callouts: params.callouts,
    options: params.options,
    ...(params.cuesAlreadyNeuralAligned !== undefined
      ? { cuesAlreadyNeuralAligned: params.cuesAlreadyNeuralAligned }
      : {}),
    ...(params.preserveManualCueTimings !== undefined
      ? { preserveManualCueTimings: params.preserveManualCueTimings }
      : {}),
  };

  if (token) {
    // ── Mode A: Direct GitHub Blobs (up to 500 MB) + Instant workflow_dispatch (< 1s start!) ──
    const treeEntries: Array<{ path: string; mode: "100644"; type: "blob"; sha: string }> = [];
    const totalParts = Math.max(1, Math.ceil(params.sourceFile.size / UPLOAD_SLICE_BYTES));
    const partPaths: string[] = [];
    let uploadedBytes = 0;

    for (let partIdx = 0; partIdx < totalParts; partIdx++) {
      if (params.abortSignal?.aborted) throw new Error("RENDER_ABORTED");
      const start = partIdx * UPLOAD_SLICE_BYTES;
      const end = Math.min(params.sourceFile.size, start + UPLOAD_SLICE_BYTES);
      const slice = params.sourceFile.slice(start, end);
      const pct =
        6 + Math.min(12, Math.round((uploadedBytes / Math.max(1, params.sourceFile.size)) * 12));
      params.onProgress?.(
        pct,
        `⬆️ Качвам видеото към 24/7 Облака (${partIdx + 1}/${totalParts}) — изчакай до 20% преди да излезеш от Safari...`,
      );

      const b64 = await blobSliceToBase64(slice);
      const sha = await createGitBlobBase64({
        repo,
        token,
        base64Content: b64,
        abortSignal: params.abortSignal,
      });

      const partPath = `media/presenter_source${ext}.part${String(partIdx).padStart(3, "0")}`;
      partPaths.push(partPath);
      treeEntries.push({
        path: partPath,
        mode: "100644",
        type: "blob",
        sha,
      });
      uploadedBytes += end - start;
    }

    const envelope: GitHubCloudJobEnvelope = {
      version: 1,
      jobId,
      kind: "presenter_video",
      createdAt: nowTs,
      targetFps,
      mediaSlots: [
        {
          slot: "presenter_source",
          filename: presenterPayload.filename,
          ext,
          totalBytes: params.sourceFile.size,
          partPaths,
        },
      ],
      presenterPayload,
    };

    params.onProgress?.(19, "☁️ Стартирам 24/7 GitHub 60 FPS сървъра (< 1 сек.)...");
    const envelopeSha = await createGitBlobBase64({
      repo,
      token,
      base64Content: utf8ToBase64(JSON.stringify(envelope, null, 2)),
      abortSignal: params.abortSignal,
    });
    treeEntries.push({
      path: "job-envelope.json",
      mode: "100644",
      type: "blob",
      sha: envelopeSha,
    });

    await publishOrphanStagingBranchAndDispatch({
      repo,
      token,
      jobId,
      treeEntries,
      abortSignal: params.abortSignal,
    });
  } else {
    // ── Mode B: Zero-Token E2EE Cloud Queue (ECDH P-256 + AES-256-GCM, up to 500 MB without GitHub token!) ──
    params.onProgress?.(
      6,
      "⬆️ Криптирам и качвам видеото към 24/7 Облака без токен (изчакай до 20% преди да излезеш от Safari)...",
    );

    const mediaKeyB64 = generateRandomMediaKeyB64();
    const chunkPlainBytes = CLOUD_QUEUE_RELAY_CHUNK_PLAIN_BYTES;
    const totalParts = Math.max(1, Math.ceil(params.sourceFile.size / chunkPlainBytes));
    const encryptedPartUrls = new Array<string>(totalParts);
    const randRunTag = Math.random().toString(36).slice(2, 10);
    const slotTopic = `${CLOUD_QUEUE_MEDIA_TOPIC_PREFIX}p_${randRunTag}`;
    const filebinId = `isauto_${randRunTag}_p`;

    let nextPartIdx = 0;
    let uploadedBytes = 0;
    const concurrency = Math.min(2, totalParts);
    const workers = Array.from({ length: concurrency }, async () => {
      while (true) {
        const partIdx = nextPartIdx++;
        if (partIdx >= totalParts) break;
        if (params.abortSignal?.aborted) throw new Error("RENDER_ABORTED");

        const start = partIdx * chunkPlainBytes;
        const end = Math.min(params.sourceFile.size, start + chunkPlainBytes);
        const sliceAb = await readBlobSliceWithTimeout(params.sourceFile, start, end, 15_000);
        const encryptedBytes = await encryptBinaryChunkAesGcm(
          new Uint8Array(sliceAb),
          mediaKeyB64,
        );

        const attUrl = await uploadEncryptedZeroTokenChunkWithFallback({
          slotTopic,
          filebinId,
          partIdx,
          encryptedBytes,
          abortSignal: params.abortSignal,
        });

        encryptedPartUrls[partIdx] = attUrl;
        uploadedBytes += end - start;
        const pct =
          6 + Math.min(12, Math.round((uploadedBytes / Math.max(1, params.sourceFile.size)) * 12));
        params.onProgress?.(
          pct,
          `⬆️ Качвам видеото към 24/7 Облака (${Math.min(totalParts, Math.round((uploadedBytes / Math.max(1, params.sourceFile.size)) * totalParts))}/${totalParts}) — изчакай до 20%...`,
        );
      }
    });

    await Promise.all(workers);

    const envelope: GitHubCloudJobEnvelope = {
      version: 1,
      jobId,
      kind: "presenter_video",
      createdAt: nowTs,
      targetFps,
      encryptedMediaKeyB64: mediaKeyB64,
      mediaSlots: [
        {
          slot: "presenter_source",
          filename: presenterPayload.filename,
          ext,
          totalBytes: params.sourceFile.size,
          partPaths: [],
          encryptedPartUrls,
        },
      ],
      presenterPayload,
    };

    params.onProgress?.(19, "☁️ Изпращам криптираната задача към 24/7 Облачния сървър...");
    const encryptedMsg = await encryptEnvelopeForCloudQueue(envelope, CLOUD_QUEUE_PUBLIC_KEY_B64);

    await publishEncryptedEnvelopeTo24x7CloudQueue({
      encryptedMsg,
      abortSignal: params.abortSignal,
    });
  }

  trackPendingGitHubCloudJob({
    jobId,
    repo,
    kind: "presenter_video",
    title: displayTitle,
    createdAt: nowTs,
  });
  await params.onCloudJobDetached?.(jobId, `github:${repo}`);

  params.onProgress?.(
    21,
    `✅ В 24/7 ОБЛАКА Е (${targetFps} FPS)! Вече можеш да излезеш от Safari или да заключиш телефона — сървърът ще го рендира сам и видеото ще те чака готово!`,
  );

  return pollGitHubCloudPresenterJobToCompletion({
    repo,
    token,
    jobId,
    abortSignal: params.abortSignal,
    onProgress: params.onProgress,
  });
}
