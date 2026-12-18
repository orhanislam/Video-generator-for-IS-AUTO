import type {
  AutopilotConfig,
  CarListing,
  CatalogWatcherConfig,
  CatalogWatcherState,
  PhotoShotTag,
  PhotoZone,
  PublishedCarRecord,
  RenderedVideoJob,
  RenderRequest,
  ScanDiagnostics,
  ScriptSegment,
  StudioSettings,
  TtsEngineType,
  UploadPlatform,
  UploadPostMode,
} from "../shared/types";

export type ClientCarPhoto = CarListing["photos"][number] & {
  localPreviewUrl?: string;
};

export type ClientCarListing = Omit<CarListing, "photos"> & {
  photos: ClientCarPhoto[];
};

export interface BootstrapResponse {
  ok: boolean;
  runtimeMode?: "node_server" | "static_cloud";
  sofiaClock: {
    dateYmd: string;
    timeHm: string;
    timeHms: string;
    fullBulgarianText: string;
  };
  scanState: {
    running: boolean;
    message: string;
    progress: number;
    currentPage?: number;
    totalPages?: number;
  };
  autopilotBusy: boolean;
  watcher?: CatalogWatcherState;
  settings: StudioSettings;
  autopilot: AutopilotConfig;
  inventory: ClientCarListing[];
  diagnostics: ScanDiagnostics | null;
  jobs: RenderedVideoJob[];
  ledger: PublishedCarRecord[];
}

import {
  deletePersistedRenderedVideo,
  mergeJobsWithPersistedVault,
} from "./rendered-videos-store";
import { markCloudVaultJobDismissedLocally } from "./github-cloud-render-client";
import { serverlessStudioApi } from "./serverless-engine";
import {
  detectLicensePlateBoxWithGeminiVision,
  enhanceCarPhotoWithGeminiAi,
  type DetectedLicensePlateBox,
  type GeminiAiPhotoEnhanceResult,
  type PhotoStudioAiQualityTier,
  type PhotoStudioAiSceneId,
} from "../shared/photo-studio-ai";

let runtimeMode: "unknown" | "node_server" | "static_cloud" = "unknown";

async function detectMode(): Promise<"node_server" | "static_cloud"> {
  if (runtimeMode !== "unknown") return runtimeMode;
  if (
    typeof window !== "undefined" &&
    window.location.hostname.endsWith(".github.io")
  ) {
    runtimeMode = "static_cloud";
    return runtimeMode;
  }
  try {
    const res = await fetch("./api/health", { method: "GET" });
    const ct = res.headers.get("content-type") || "";
    if (res.ok && ct.includes("application/json")) {
      runtimeMode = "node_server";
      return runtimeMode;
    }
  } catch {}
  runtimeMode = "static_cloud";
  return runtimeMode;
}

export async function getStudioRuntimeMode(): Promise<"node_server" | "static_cloud"> {
  return detectMode();
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.ok === false) {
    throw new Error(data?.error || `HTTP грешка ${res.status}`);
  }
  return data as T;
}

export const studioApi = {
  getRuntimeMode: () => runtimeMode,

  bootstrap: async () => {
    const mode = await detectMode();
    if (mode === "static_cloud") {
      return serverlessStudioApi.bootstrap();
    }
    const res = await requestJson<BootstrapResponse>("/api/bootstrap");
    const mergedJobs = await mergeJobsWithPersistedVault(res.jobs || []);
    return { ...res, jobs: mergedJobs, runtimeMode: "node_server" as const };
  },

  scanInventory: async (params?: {
    dealerUrl?: string;
    maxCars?: number;
    proxyUrl?: string;
    mode?: "watch_new" | "full_all_pages";
    strictNoTentOnly?: boolean;
  }) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.scanInventory()
      : requestJson<{
          ok: boolean;
          cars: ClientCarListing[];
          newlyImportedCount?: number;
          diagnostics: ScanDiagnostics;
          watcher?: CatalogWatcherState;
        }>("/api/scan", {
          method: "POST",
          body: JSON.stringify(params || {}),
        }),

  getScanStatus: async () =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.getScanStatus()
      : requestJson<{
          ok: boolean;
          scanState: BootstrapResponse["scanState"];
          watcher?: CatalogWatcherState;
        }>("/api/scan/status"),

  getWatcherStatus: async () =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.getWatcherStatus()
      : requestJson<{ ok: boolean; watcher: CatalogWatcherState }>("/api/watcher/status"),

  saveWatcherConfig: async (patch: Partial<CatalogWatcherConfig>) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.saveWatcherConfig(patch)
      : requestJson<{ ok: boolean; watcher: CatalogWatcherState }>("/api/watcher/config", {
          method: "POST",
          body: JSON.stringify(patch),
        }),

  runWatcherNow: async (params?: {
    mode?: "watch_new" | "full_all_pages";
    strictNoTentOnly?: boolean;
  }) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.runWatcherNow()
      : requestJson<{
          ok: boolean;
          cars: ClientCarListing[];
          newlyImportedCount: number;
          diagnostics: ScanDiagnostics;
          watcher: CatalogWatcherState;
        }>("/api/watcher/run-now", {
          method: "POST",
          body: JSON.stringify(params || {}),
        }),

  checkPricesNow: async () =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.checkPricesNow()
      : requestJson<{
          ok: boolean;
          cars: ClientCarListing[];
          priceChangesCount: number;
          matchedOutdoorCount: number;
          checkedAt: number;
        }>("/api/prices/check", {
          method: "POST",
          body: JSON.stringify({}),
        }),

  importListing: async (params: { url?: string; html?: string }) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.importListing(params)
      : requestJson<{ ok: boolean; car: ClientCarListing; inventory: ClientCarListing[] }>(
          "/api/import-listing",
          {
            method: "POST",
            body: JSON.stringify(params),
          },
        ),

  getCarThumbnails: async (carId: string) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.getCarThumbnails(carId)
      : requestJson<{ ok: boolean; thumbnails: Record<string, string> }>(
          `/api/cars/${encodeURIComponent(carId)}/thumbnails`,
        ),

  updatePhoto: async (
    carId: string,
    photoId: string,
    patch: { zone?: PhotoZone; excluded?: boolean; shotTag?: PhotoShotTag; exactBadgeBg?: string },
  ) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.updatePhoto(carId, photoId, patch)
      : requestJson<{ ok: boolean; car: ClientCarListing }>(
          `/api/cars/${encodeURIComponent(carId)}/photos/${encodeURIComponent(photoId)}`,
          {
            method: "PATCH",
            body: JSON.stringify(patch),
          },
        ),

  reanalyzeCarPhotos: async (carId: string) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.reanalyzeCarPhotos(carId)
      : requestJson<{ ok: boolean; car: ClientCarListing; visionVerifiedCount?: number }>(
          `/api/cars/${encodeURIComponent(carId)}/reanalyze-photos`,
          { method: "POST" },
        ),

  updateCarOutdoor: async (carId: string, isOutdoorDaylight: boolean) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.updateCarOutdoor(carId, isOutdoorDaylight)
      : requestJson<{ ok: boolean; car: ClientCarListing }>(
          `/api/cars/${encodeURIComponent(carId)}/outdoor`,
          {
            method: "PATCH",
            body: JSON.stringify({ isOutdoorDaylight }),
          },
        ),

  generateScript: async (
    carId: string,
    preset?: "dynamic_reel" | "luxury_review" | "leasing_offer",
    options?: {
      variantSeed?: number | string;
      avoidHookIds?: string[];
      previousHookText?: string;
      randomize?: boolean;
      geminiTextModel?: string;
      clipShotTags?: import("../shared/types").PhotoShotTag[];
      analyzedClips?: import("../shared/listing-facts").AnalyzedClipForScript[];
      recognizedInteriorFeaturesBg?: string[];
    },
  ) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.generateScript(carId, preset, options)
      : requestJson<{
          ok: boolean;
          segments: ScriptSegment[];
          hookMeta?: import("../shared/script-sync").ScriptHookMeta & { modelUsed?: string };
          usedGemini?: boolean;
        }>("/api/script/generate", {
          method: "POST",
          body: JSON.stringify({ carId, preset, ...(options || {}) }),
        }),

  syncScript: async (carId: string, segments: ScriptSegment[], autoDetectZones = false) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.syncScript(carId, segments, autoDetectZones)
      : requestJson<{ ok: boolean; segments: ScriptSegment[] }>("/api/script/sync", {
          method: "POST",
          body: JSON.stringify({ carId, segments, autoDetectZones }),
        }),

  previewTts: async (params: {
    text: string;
    engine: TtsEngineType;
    voiceName?: string;
    carId?: string;
  }) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.previewTts(params)
      : requestJson<{
          ok: boolean;
          engineLabel: string;
          durationSec: number;
          audioDataUrl: string;
        }>("/api/tts/preview", {
          method: "POST",
          body: JSON.stringify(params),
        }),

  renderVideo: async (
    payload: RenderRequest,
    onProgress?: (pct: number, stage: string) => void,
    abortSignal?: AbortSignal,
  ) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.renderVideo(payload, onProgress, abortSignal)
      : requestJson<{ ok: boolean; job: RenderedVideoJob }>("/api/render", {
          method: "POST",
          body: JSON.stringify(payload),
          signal: abortSignal,
        }),

  getJobs: async () => {
    if ((await detectMode()) === "static_cloud") {
      return serverlessStudioApi.getJobs();
    }
    const res = await requestJson<{ ok: boolean; jobs: RenderedVideoJob[] }>("/api/jobs");
    const jobs = await mergeJobsWithPersistedVault(res.jobs || []);
    return { ok: true, jobs };
  },

  recordClientJob: async (job: RenderedVideoJob) => serverlessStudioApi.recordClientJob(job),

  deleteJob: async (jobId: string) => {
    if ((await detectMode()) === "static_cloud") {
      return serverlessStudioApi.deleteJob(jobId);
    }
    markCloudVaultJobDismissedLocally(jobId);
    await deletePersistedRenderedVideo(jobId);
    const res = await requestJson<{ ok: boolean; jobs: RenderedVideoJob[] }>(
      `/api/jobs/${encodeURIComponent(jobId)}`,
      { method: "DELETE" },
    );
    const jobs = await mergeJobsWithPersistedVault(res.jobs || []);
    return { ok: true, jobs };
  },

  clearAllJobs: async () => {
    if ((await detectMode()) === "static_cloud") {
      return serverlessStudioApi.clearAllJobs();
    }
    const existing = await requestJson<{ ok: boolean; jobs: RenderedVideoJob[] }>("/api/jobs").catch(
      () => ({ ok: true, jobs: [] as RenderedVideoJob[] }),
    );
    await serverlessStudioApi.clearAllJobs();
    for (const j of existing.jobs || []) {
      await requestJson(`/api/jobs/${encodeURIComponent(j.id)}`, { method: "DELETE" }).catch(
        () => {},
      );
    }
    return { ok: true, jobs: [] as RenderedVideoJob[] };
  },

  publishJob: async (
    jobId: string,
    params?: {
      platforms?: UploadPlatform[];
      postMode?: UploadPostMode;
      caption?: string;
    },
  ) => {
    const mode = await detectMode();
    if (mode === "static_cloud") {
      return serverlessStudioApi.publishJob(jobId, params);
    }
    const isClientOnlyPrefix =
      jobId.startsWith("clip_job_") ||
      jobId.startsWith("job_gh_") ||
      jobId.startsWith("pres_gh_") ||
      jobId.startsWith("presenter_");
    if (!isClientOnlyPrefix) {
      return requestJson<{
        ok: boolean;
        published: boolean;
        requestId?: string;
        jobs: RenderedVideoJob[];
        ledger: PublishedCarRecord[];
        inventory: ClientCarListing[];
      }>(`/api/jobs/${encodeURIComponent(jobId)}/publish`, {
        method: "POST",
        body: JSON.stringify(params || {}),
      });
    }
    try {
      return await requestJson<{
        ok: boolean;
        published: boolean;
        requestId?: string;
        jobs: RenderedVideoJob[];
        ledger: PublishedCarRecord[];
        inventory: ClientCarListing[];
      }>(`/api/jobs/${encodeURIComponent(jobId)}/publish`, {
        method: "POST",
        body: JSON.stringify(params || {}),
      });
    } catch {
      return serverlessStudioApi.publishJob(jobId, params, { skipStaticSeedFetch: true });
    }
  },

  saveSettings: async (patch: Partial<StudioSettings>) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.saveSettings(patch)
      : requestJson<{ ok: boolean; settings: StudioSettings }>("/api/settings", {
          method: "POST",
          body: JSON.stringify(patch),
        }),

  saveAutopilot: async (patch: Partial<AutopilotConfig>) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.saveAutopilot(patch)
      : requestJson<{ ok: boolean; autopilot: AutopilotConfig }>("/api/autopilot/config", {
          method: "POST",
          body: JSON.stringify(patch),
        }),

  runAutopilotNow: async () =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.runAutopilotNow()
      : requestJson<{
          ok: boolean;
          message: string;
          renderedJobs: RenderedVideoJob[];
          autopilot: AutopilotConfig;
          jobs: RenderedVideoJob[];
          ledger: PublishedCarRecord[];
          inventory: ClientCarListing[];
        }>("/api/autopilot/run-now", {
          method: "POST",
        }),

  unlockLedgerCar: async (carId: string) =>
    (await detectMode()) === "static_cloud"
      ? serverlessStudioApi.unlockLedgerCar(carId)
      : requestJson<{
          ok: boolean;
          ledger: PublishedCarRecord[];
          inventory: ClientCarListing[];
        }>(`/api/ledger/${encodeURIComponent(carId)}`, {
          method: "DELETE",
        }),

  analyzeClipsVision: async (payload: {
    clips: import("../shared/vision-recognition").ClipVisionBatchItem[];
    heroFrames?: Array<{ label: string; jpegBase64: string }>;
    catalog?: import("../shared/vision-recognition").CompactCatalogEntryForVision[];
  }) => {
    if ((await detectMode()) === "static_cloud") {
      return null;
    }
    try {
      return await requestJson<{
        ok: boolean;
        results: import("../shared/vision-recognition").GeminiClipVisionResult[];
        carMatch?: import("../shared/vision-recognition").GeminiCarIdentifyResult | null;
        modelUsed?: string | null;
      }>("/api/vision/analyze-clips", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    } catch {
      return null;
    }
  },

  photoStudioAiEnhance: async (payload: {
    imageBase64: string;
    mimeType?: string;
    sceneId: PhotoStudioAiSceneId;
    qualityTier?: PhotoStudioAiQualityTier;
    shotZone?: "exterior" | "interior";
    replaceLicensePlate?: boolean;
    plateText?: string;
    carTitleHint?: string;
    photoDiagnosisPrompt?: string;
    apiKey?: string;
  }): Promise<GeminiAiPhotoEnhanceResult> => {
    const mode = await detectMode();
    if (mode === "node_server") {
      try {
        return await requestJson<GeminiAiPhotoEnhanceResult>("/api/photo-studio/ai-enhance", {
          method: "POST",
          body: JSON.stringify({
            ...payload,
            apiKeyOverride: payload.apiKey,
          }),
        });
      } catch (err: any) {
        // Fallback to direct Gemini call if user supplied a fresh client key
        if (payload.apiKey && payload.apiKey.length >= 12 && !payload.apiKey.includes("••••")) {
          return enhanceCarPhotoWithGeminiAi({
            ...payload,
            apiKey: payload.apiKey,
          });
        }
        return {
          ok: false,
          latencyMs: 0,
          error: err?.message || "Грешка при връзка с AI Studio сървъра",
        };
      }
    }
    const boot = await serverlessStudioApi.bootstrap();
    const resolvedKey =
      (payload.apiKey && !payload.apiKey.includes("••••") ? payload.apiKey : "") ||
      boot.settings.geminiApiKey ||
      "";
    return enhanceCarPhotoWithGeminiAi({
      ...payload,
      apiKey: resolvedKey,
    });
  },

  photoStudioDetectPlate: async (payload: {
    imageBase64: string;
    mimeType?: string;
    apiKey?: string;
  }): Promise<DetectedLicensePlateBox> => {
    const mode = await detectMode();
    if (mode === "node_server") {
      try {
        return await requestJson<DetectedLicensePlateBox & { ok: boolean }>(
          "/api/photo-studio/detect-plate",
          {
            method: "POST",
            body: JSON.stringify({
              imageBase64: payload.imageBase64,
              mimeType: payload.mimeType,
              apiKeyOverride: payload.apiKey,
            }),
          },
        );
      } catch {
        // fall through to direct key if available
      }
    }
    const boot = await serverlessStudioApi.bootstrap();
    const resolvedKey =
      (payload.apiKey && !payload.apiKey.includes("••••") ? payload.apiKey : "") ||
      boot.settings.geminiApiKey ||
      "";
    return detectLicensePlateBoxWithGeminiVision({
      imageBase64: payload.imageBase64,
      mimeType: payload.mimeType,
      apiKey: resolvedKey,
    });
  },
};
