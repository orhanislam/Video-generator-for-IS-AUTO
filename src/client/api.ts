import type {
  AutopilotConfig,
  CarListing,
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
  };
  autopilotBusy: boolean;
  settings: StudioSettings;
  autopilot: AutopilotConfig;
  inventory: ClientCarListing[];
  diagnostics: ScanDiagnostics | null;
  jobs: RenderedVideoJob[];
  ledger: PublishedCarRecord[];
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
  bootstrap: () => requestJson<BootstrapResponse>("/api/bootstrap"),

  scanInventory: (params?: { dealerUrl?: string; maxCars?: number; proxyUrl?: string }) =>
    requestJson<{ ok: boolean; cars: ClientCarListing[]; diagnostics: ScanDiagnostics }>(
      "/api/scan",
      {
        method: "POST",
        body: JSON.stringify(params || {}),
      },
    ),

  getScanStatus: () =>
    requestJson<{ ok: boolean; scanState: BootstrapResponse["scanState"] }>("/api/scan/status"),

  importListing: (params: { url?: string; html?: string }) =>
    requestJson<{ ok: boolean; car: ClientCarListing; inventory: ClientCarListing[] }>(
      "/api/import-listing",
      {
        method: "POST",
        body: JSON.stringify(params),
      },
    ),

  getCarThumbnails: (carId: string) =>
    requestJson<{ ok: boolean; thumbnails: Record<string, string> }>(
      `/api/cars/${encodeURIComponent(carId)}/thumbnails`,
    ),

  updatePhoto: (
    carId: string,
    photoId: string,
    patch: { zone?: PhotoZone; excluded?: boolean },
  ) =>
    requestJson<{ ok: boolean; car: ClientCarListing }>(
      `/api/cars/${encodeURIComponent(carId)}/photos/${encodeURIComponent(photoId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    ),

  updateCarOutdoor: (carId: string, isOutdoorDaylight: boolean) =>
    requestJson<{ ok: boolean; car: ClientCarListing }>(
      `/api/cars/${encodeURIComponent(carId)}/outdoor`,
      {
        method: "PATCH",
        body: JSON.stringify({ isOutdoorDaylight }),
      },
    ),

  generateScript: (carId: string, preset?: "dynamic_reel" | "luxury_review" | "leasing_offer") =>
    requestJson<{ ok: boolean; segments: ScriptSegment[] }>("/api/script/generate", {
      method: "POST",
      body: JSON.stringify({ carId, preset }),
    }),

  syncScript: (carId: string, segments: ScriptSegment[], autoDetectZones = false) =>
    requestJson<{ ok: boolean; segments: ScriptSegment[] }>("/api/script/sync", {
      method: "POST",
      body: JSON.stringify({ carId, segments, autoDetectZones }),
    }),

  previewTts: (params: { text: string; engine: TtsEngineType; voiceName?: string }) =>
    requestJson<{
      ok: boolean;
      engineLabel: string;
      durationSec: number;
      audioDataUrl: string;
    }>("/api/tts/preview", {
      method: "POST",
      body: JSON.stringify(params),
    }),

  renderVideo: (payload: RenderRequest) =>
    requestJson<{ ok: boolean; job: RenderedVideoJob }>("/api/render", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getJobs: () => requestJson<{ ok: boolean; jobs: RenderedVideoJob[] }>("/api/jobs"),

  publishJob: (
    jobId: string,
    params?: {
      platforms?: UploadPlatform[];
      postMode?: UploadPostMode;
      caption?: string;
    },
  ) =>
    requestJson<{
      ok: boolean;
      published: boolean;
      requestId?: string;
      jobs: RenderedVideoJob[];
      ledger: PublishedCarRecord[];
      inventory: ClientCarListing[];
    }>(`/api/jobs/${encodeURIComponent(jobId)}/publish`, {
      method: "POST",
      body: JSON.stringify(params || {}),
    }),

  saveSettings: (patch: Partial<StudioSettings>) =>
    requestJson<{ ok: boolean; settings: StudioSettings }>("/api/settings", {
      method: "POST",
      body: JSON.stringify(patch),
    }),

  saveAutopilot: (patch: Partial<AutopilotConfig>) =>
    requestJson<{ ok: boolean; autopilot: AutopilotConfig }>("/api/autopilot/config", {
      method: "POST",
      body: JSON.stringify(patch),
    }),

  runAutopilotNow: () =>
    requestJson<{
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

  unlockLedgerCar: (carId: string) =>
    requestJson<{
      ok: boolean;
      ledger: PublishedCarRecord[];
      inventory: ClientCarListing[];
    }>(`/api/ledger/${encodeURIComponent(carId)}`, {
      method: "DELETE",
    }),
};
