/**
 * IS AUTO Varna — Detached Cloud / Server Multi-Clip Render Client
 *
 * When the Web Studio is running on a Node.js / Docker server (`node_server`) OR the user has
 * configured a `cloudRenderServerUrl` in Settings, uploads the included clips + engine sound to
 * `/api/clip-director/jobs`, detaches the server render (`HTTP 202`), and records `cloudJobId`
 * in IndexedDB so the user can completely close Safari or lock/power-off their iPhone while the
 * server finishes rendering 100% autonomously.
 *
 * Upon reopening Safari, automatically reconnects to `GET /api/clip-director/jobs/:jobId` and
 * downloads the finished 1080x1920 MP4 + Cover JPEG straight into the device's IndexedDB vault!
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
import type { RenderedVideoJob, StudioSettings } from "../shared/types";
import { getStudioRuntimeMode, type ClientCarListing } from "./api";
import type { LoadedDirectorClip } from "./clip-analyzer";
import type { ClipDirectorRenderResult } from "./clip-director-renderer";

export interface CloudRenderHealthInfo {
  baseUrl: string;
  gpuAccelerated: boolean;
  videoEncoder: string;
  gpuName: string | null;
  defaultFps: number;
  proFx?: {
    lut3d: boolean;
    cas: boolean;
    vidstab: boolean;
    xfade: boolean;
    rifeGpu: boolean;
  } | null;
  source: "custom_url" | "colab_auto_tunnel" | "same_origin_server";
}

function normalizeBaseUrl(raw?: string | null): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  return trimmed.replace(/\/+$/, "");
}

export async function probeCloudRenderServerHealth(
  rawUrl: string,
  timeoutMs = 2600,
): Promise<Omit<CloudRenderHealthInfo, "source"> | null> {
  const baseUrl = normalizeBaseUrl(rawUrl);
  if (!baseUrl) return null;
  try {
    const res = await fetch(`${baseUrl}/api/health`, {
      method: "GET",
      cache: "no-store",
      ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? { signal: AbortSignal.timeout(timeoutMs) }
        : {}),
    });
    const ct = res.headers.get("content-type") || "";
    if (!res.ok || !ct.includes("application/json")) return null;
    const data = await res.json().catch(() => null);
    if (!data || data.ok === false) return null;
    return {
      baseUrl,
      gpuAccelerated: Boolean(data.gpuAccelerated),
      videoEncoder: String(data.videoEncoder || (data.gpuAccelerated ? "h264_nvenc" : "libx264")),
      gpuName: data.gpuName ? String(data.gpuName) : null,
      defaultFps: Number(data.defaultFps) || 60,
      proFx: data.proFx || null,
    };
  } catch {
    return null;
  }
}

export async function discoverAutoRegisteredColabGpuServer(
  repoSlug = "orhanislam/Video-generator-for-IS-AUTO",
): Promise<CloudRenderHealthInfo | null> {
  const cleanRepo = String(repoSlug || "orhanislam/Video-generator-for-IS-AUTO").trim();
  if (!cleanRepo.includes("/")) return null;
  try {
    const res = await fetch(
      `https://raw.githubusercontent.com/${cleanRepo}/cloud-renders-vault/gpu-worker.json?t=${Date.now()}`,
      {
        cache: "no-store",
        ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? { signal: AbortSignal.timeout(2200) }
          : {}),
      },
    );
    if (!res.ok) return null;
    const info = await res.json().catch(() => null);
    const tunnelUrl = normalizeBaseUrl(info?.url);
    if (!tunnelUrl) return null;
    const probed = await probeCloudRenderServerHealth(tunnelUrl, 2600);
    if (!probed) return null;
    return { ...probed, source: "colab_auto_tunnel" };
  } catch {
    return null;
  }
}

export async function resolveReachableCloudRenderServerInfo(
  settings?: StudioSettings | null,
): Promise<CloudRenderHealthInfo | null> {
  const customUrl = normalizeBaseUrl(settings?.cloudRenderServerUrl);
  if (customUrl) {
    const probed = await probeCloudRenderServerHealth(customUrl, 2800);
    if (probed) {
      return { ...probed, source: "custom_url" };
    }
  }

  // Auto-discover any live Google Colab NVIDIA T4 GPU worker registered on `cloud-renders-vault/gpu-worker.json`!
  const autoColab = await discoverAutoRegisteredColabGpuServer(
    settings?.githubCloudRenderRepo || "orhanislam/Video-generator-for-IS-AUTO",
  );
  if (autoColab) {
    return autoColab;
  }

  const mode = await getStudioRuntimeMode();
  if (mode === "node_server") {
    const localProbed = await probeCloudRenderServerHealth(".", 1800);
    return {
      baseUrl: "",
      gpuAccelerated: Boolean(localProbed?.gpuAccelerated),
      videoEncoder: localProbed?.videoEncoder || "libx264",
      gpuName: localProbed?.gpuName || null,
      defaultFps: localProbed?.defaultFps || 60,
      proFx: localProbed?.proFx || null,
      source: "same_origin_server",
    };
  }
  return null;
}

export async function resolveReachableCloudRenderBaseUrl(
  settings?: StudioSettings | null,
): Promise<string | null> {
  const info = await resolveReachableCloudRenderServerInfo(settings);
  return info ? info.baseUrl : null;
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

function resolveMediaUrl(baseUrl: string, maybeRelativeUrl?: string): string {
  if (!maybeRelativeUrl) return "";
  if (/^https?:\/\//i.test(maybeRelativeUrl)) return maybeRelativeUrl;
  if (!baseUrl) return maybeRelativeUrl;
  return `${baseUrl}${maybeRelativeUrl.startsWith("/") ? "" : "/"}${maybeRelativeUrl}`;
}

export async function pollCloudClipRenderJobToCompletion(params: {
  serverBaseUrl: string;
  jobId: string;
  clipsCountHint: number;
  hadHumanSpeechHint: boolean;
  hadCarSoundHint: boolean;
  abortSignal?: AbortSignal;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<{ job: RenderedVideoJob; result: ClipDirectorRenderResult }> {
  const base = normalizeBaseUrl(params.serverBaseUrl);
  const statusUrl = `${base}/api/clip-director/jobs/${encodeURIComponent(params.jobId)}`;

  let finishedJob: RenderedVideoJob | null = null;
  let consecutiveNetworkErrors = 0;

  class CloudRenderFatalError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "CloudRenderFatalError";
    }
  }

  while (!finishedJob) {
    if (params.abortSignal?.aborted) {
      throw new Error("RENDER_ABORTED");
    }

    try {
      const res = await fetch(statusUrl, {
        cache: "no-store",
        ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? { signal: AbortSignal.timeout(8000) }
          : {}),
      });
      if (res.status === 404) {
        throw new CloudRenderFatalError("CLOUD_JOB_NOT_FOUND");
      }
      const data = await res.json();
      if (!res.ok || data?.ok === false || !data?.job) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      consecutiveNetworkErrors = 0;
      const job = data.job as RenderedVideoJob;

      if (job.status === "failed") {
        throw new CloudRenderFatalError(
          job.error || job.stageMessage || "Сървърното рендиране завърши с грешка.",
        );
      }

      if (job.status === "completed" && job.videoUrl) {
        finishedJob = job;
        break;
      }

      const pct = Math.max(18, Math.min(97, Math.round(job.progress || 25)));
      params.onProgress?.(
        pct,
        job.stageMessage ||
          "Сървърът рендира във фонов режим (можете спокойно да затворите Safari)...",
      );
    } catch (err: any) {
      if (
        err instanceof CloudRenderFatalError ||
        err?.message === "RENDER_ABORTED" ||
        err?.message === "CLOUD_JOB_NOT_FOUND"
      ) {
        throw err;
      }
      consecutiveNetworkErrors++;
      if (consecutiveNetworkErrors > 25) {
        throw err;
      }
    }

    await new Promise<void>((resolve) => {
      const onAbort = () => {
        globalThis.clearTimeout(tid);
        resolve();
      };
      const tid = globalThis.setTimeout(() => {
        params.abortSignal?.removeEventListener("abort", onAbort);
        resolve();
      }, 1400);
      params.abortSignal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  params.onProgress?.(98, "Изтеглям готовото 1080×1920 MP4 видео от сървъра и го запазвам на устройството...");
  const fullVideoUrl = resolveMediaUrl(base, finishedJob.videoUrl);
  const videoRes = await fetch(fullVideoUrl, { signal: params.abortSignal });
  if (!videoRes.ok) {
    throw new Error(`Неуспешно изтегляне на готовото видео (HTTP ${videoRes.status}).`);
  }
  const videoBytes = await videoRes.arrayBuffer();
  const videoBlob = new Blob([videoBytes], { type: "video/mp4" });

  let coverBlob: Blob | undefined;
  if (finishedJob.coverUrl) {
    try {
      const coverRes = await fetch(resolveMediaUrl(base, finishedJob.coverUrl), {
        signal: params.abortSignal,
      });
      if (coverRes.ok) {
        const coverBytes = await coverRes.arrayBuffer();
        if (coverBytes.byteLength > 64) {
          coverBlob = new Blob([coverBytes], { type: "image/jpeg" });
        }
      }
    } catch {}
  }

  const sizeMb = Math.round((videoBlob.size / (1024 * 1024)) * 100) / 100;
  return {
    job: finishedJob,
    result: {
      jobId: finishedJob.id,
      blob: videoBlob,
      url: URL.createObjectURL(videoBlob),
      coverBlob,
      coverUrl: coverBlob ? URL.createObjectURL(coverBlob) : undefined,
      ext: "mp4",
      fps: finishedJob.fps || 60,
      durationSec: finishedJob.durationSec || 10,
      sizeMb,
      clipsRenderedCount: params.clipsCountHint,
      hadHumanSpeech: params.hadHumanSpeechHint,
      hadCarSound: params.hadCarSoundHint,
      ttsLabel: finishedJob.ttsEngineUsed || "Сървърен SM7B Диктор",
    },
  };
}

export async function submitAndPollCloudClipRender(params: {
  serverBaseUrl: string;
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
  onCloudJobDetached?: (cloudJobId: string, serverBaseUrl: string) => Promise<void> | void;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<{ job: RenderedVideoJob; result: ClipDirectorRenderResult }> {
  const base = normalizeBaseUrl(params.serverBaseUrl);
  const hasDedicatedCarSoundFile = Boolean(
    params.carSoundConfig.enabled &&
      params.carSoundConfig.sourceMode === "upload" &&
      params.carSoundFile,
  );

  params.onProgress?.(6, "Свързване със сървъра за фоново рендиране (работи при затворен Safari)...");

  const createRes = await fetch(`${base}/api/clip-director/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: params.abortSignal,
    body: JSON.stringify({
      clipsMeta: params.clips.map(serializeClipOpticalSummary),
      selectedCarId: params.selectedCar?.id || null,
      selectedCarSnapshot: params.selectedCar
        ? {
            id: params.selectedCar.id,
            title: params.selectedCar.title,
            priceEur: params.selectedCar.priceEur,
            priceText: params.selectedCar.priceText,
            vatNote: params.selectedCar.vatNote,
            description: params.selectedCar.description,
            carSignature: params.selectedCar.carSignature,
            sourceUrl: params.selectedCar.sourceUrl,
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
      targetFps: params.targetFps ?? params.settings.defaultRenderFps ?? 60,
      backgroundAudioConfig: params.backgroundAudioConfig,
      halalSfxEnabled:
        params.backgroundAudioConfig?.sfxEnabled ?? params.settings.branding.halalSfxEnabled,
      dealerPhone: params.settings.branding.phone,
      dealerAddress: params.settings.branding.cityAndAddress,
      photoStudioTtsEngine: params.settings.ttsEngine,
      googleCloudApiKey: params.settings.googleCloudTtsApiKey,
      googleCloudVoiceName: params.settings.googleCloudVoiceName,
      geminiApiKey: params.settings.geminiApiKey,
      geminiVoiceName: params.settings.geminiVoiceName,
      elevenLabsApiKey: params.settings.elevenLabsApiKey,
      elevenLabsVoiceId: params.settings.elevenLabsVoiceId,
    }),
  });

  const createdData = await createRes.json().catch(() => ({}));
  if (!createRes.ok || !createdData?.jobId) {
    throw new Error(createdData?.error || "Неуспешно стартиране на сървърната задача.");
  }

  const jobId = String(createdData.jobId);
  const includedClips = params.clips.filter((c) => c.included);
  // Also include clip referenced by carSoundConfig.sourceClipIndex even if excluded visually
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

  const totalUploads = requiredClips.length + (hasDedicatedCarSoundFile ? 1 : 0);
  let doneUploads = 0;

  for (const clip of requiredClips) {
    if (params.abortSignal?.aborted) throw new Error("RENDER_ABORTED");
    const pct = 6 + Math.round((doneUploads / Math.max(1, totalUploads)) * 12);
    params.onProgress?.(
      pct,
      `Качвам клип ${doneUploads + 1}/${totalUploads} към сървъра (след това можете да затворите Safari)...`,
    );

    const putRes = await fetch(
      `${base}/api/clip-director/jobs/${encodeURIComponent(jobId)}/media/clip_${clip.clipIndex}?filename=${encodeURIComponent(clip.filename)}`,
      {
        method: "PUT",
        headers: {
          "Content-Type": clip.file.type || "application/octet-stream",
        },
        body: clip.file,
        signal: params.abortSignal,
      },
    );
    if (!putRes.ok) {
      const errJson = await putRes.json().catch(() => ({}));
      throw new Error(errJson?.error || `Грешка при качване на клип ${clip.clipIndex + 1}`);
    }
    doneUploads++;
  }

  if (hasDedicatedCarSoundFile && params.carSoundFile) {
    if (params.abortSignal?.aborted) throw new Error("RENDER_ABORTED");
    params.onProgress?.(18, "Качвам звука на двигателя към сървъра...");
    const putSound = await fetch(
      `${base}/api/clip-director/jobs/${encodeURIComponent(jobId)}/media/car_sound?filename=${encodeURIComponent(params.carSoundFile.name)}`,
      {
        method: "PUT",
        headers: {
          "Content-Type": params.carSoundFile.type || "application/octet-stream",
        },
        body: params.carSoundFile,
        signal: params.abortSignal,
      },
    );
    if (!putSound.ok) {
      const errJson = await putSound.json().catch(() => ({}));
      throw new Error(errJson?.error || "Грешка при качване на звука на двигателя");
    }
  }

  // Persist cloudJobId into IndexedDB BEFORE starting detached render so closing Safari 1ms later still reconnects!
  await params.onCloudJobDetached?.(jobId, base);

  const startRes = await fetch(
    `${base}/api/clip-director/jobs/${encodeURIComponent(jobId)}/start`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: params.abortSignal,
    },
  );
  if (!startRes.ok) {
    const errJson = await startRes.json().catch(() => ({}));
    throw new Error(errJson?.error || "Неуспешно пускане на фоновия сървърен рендер.");
  }

  params.onProgress?.(
    20,
    "✅ Клиповете са на сървъра! Можете да затворите Safari — рендирането продължава автоматично!",
  );

  return pollCloudClipRenderJobToCompletion({
    serverBaseUrl: base,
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
