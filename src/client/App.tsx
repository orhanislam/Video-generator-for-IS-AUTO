import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Camera,
  Car,
  CheckCircle2,
  Clapperboard,
  Clock,
  Download,
  Film,
  FolderKanban,
  Mic,
  Play,
  Radar,
  RotateCcw,
  Sparkles,
  Tag,
  Trash2,
  Upload,
} from "lucide-react";
import type {
  AutopilotConfig,
  CatalogWatcherConfig,
  CatalogWatcherState,
  PublishedCarRecord,
  RenderedVideoJob,
  ScanDiagnostics,
  StudioSettings,
} from "../shared/types";
import {
  evaluateCarPriceFreshness,
  type PrintedPriceMarker,
} from "../shared/price-tracker";
import { studioApi, type ClientCarListing } from "./api";
import { clearClipStudioSessionInIdb } from "./clip-session-store";
import type {
  LiveClipRenderProgress,
  LiveClipUploadProgress,
} from "./components/ClipDirectorView";

const ArchiveAndSettingsView = lazy(() =>
  import("./components/ArchiveAndSettingsView").then((m) => ({
    default: m.ArchiveAndSettingsView,
  })),
);
const AutopilotView = lazy(() =>
  import("./components/AutopilotView").then((m) => ({ default: m.AutopilotView })),
);
const ClipDirectorView = lazy(() =>
  import("./components/ClipDirectorView").then((m) => ({ default: m.ClipDirectorView })),
);
const InventoryView = lazy(() =>
  import("./components/InventoryView").then((m) => ({ default: m.InventoryView })),
);
const IsAutoAiBotView = lazy(() =>
  import("./components/IsAutoAiBotView").then((m) => ({ default: m.IsAutoAiBotView })),
);
const PhotoStudioView = lazy(() =>
  import("./components/PhotoStudioView").then((m) => ({ default: m.PhotoStudioView })),
);
const PresenterVideoView = lazy(() =>
  import("./components/PresenterVideoView").then((m) => ({ default: m.PresenterVideoView })),
);
const PriceChangesView = lazy(() =>
  import("./components/PriceChangesView").then((m) => ({ default: m.PriceChangesView })),
);
const StudioEditorView = lazy(() =>
  import("./components/StudioEditorView").then((m) => ({ default: m.StudioEditorView })),
);
import {
  canAutoResumeCheckpoint,
  clearPendingRenderCheckpoint,
  loadPendingRenderCheckpoint,
  type PendingPhotoRenderCheckpoint,
} from "./rendered-videos-store";
import {
  DEFAULT_GITHUB_CLOUD_REPO,
  pollGitHubCloudRenderJobToCompletion,
  readPendingGitHubCloudJobs,
  syncCompletedGitHubCloudRendersToVault,
  untrackPendingGitHubCloudJob,
} from "./github-cloud-render-client";
import { downloadMediaSafely } from "./video-download";

type StudioTab =
  | "inventory"
  | "prices"
  | "photo_studio"
  | "studio"
  | "presenter"
  | "ai_bot"
  | "autopilot"
  | "archive";

const LS_PRINTED_PRICES = "isauto_price_printed_v1";

function loadPrintedPriceMap(): Record<string, PrintedPriceMarker> {
  try {
    const raw = localStorage.getItem(LS_PRINTED_PRICES);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

const SofiaClockChip: React.FC<{ initialTime: string }> = React.memo(({ initialTime }) => {
  const [timeText, setTimeText] = useState(initialTime || "--:--:--");
  useEffect(() => {
    if (initialTime && initialTime !== "--:--:--") {
      setTimeText(initialTime);
    }
  }, [initialTime]);
  useEffect(() => {
    const update = () => {
      const nowSofia = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Sofia",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(new Date());
      setTimeText(nowSofia);
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="sofia-clock-chip" title="Часова зона Europe/Sofia">
      <Clock size={14} />
      <span>София:</span>
      <strong>{timeText}</strong>
    </div>
  );
});

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<StudioTab>(() => {
    if (typeof window !== "undefined") {
      const q = new URLSearchParams(window.location.search).get("tab");
      const h = window.location.hash.replace(/^#/, "");
      if (q === "photos" || q === "photo_studio" || h === "photo-studio" || h === "photos") {
        return "photo_studio";
      }
      if (q === "presenter" || q === "subtitles" || h === "presenter" || h === "subtitles") {
        return "presenter";
      }
      if (q === "bot" || q === "ai_bot" || h === "bot" || h === "ai-bot") {
        return "ai_bot";
      }
    }
    return "inventory";
  });
  const [inlineRendererOpen, setInlineRendererOpen] = useState(false);
  const [studioSourceMode, setStudioSourceMode] = useState<
    "video_clips" | "listing_photos" | "presenter_video"
  >("video_clips");
  const [loading, setLoading] = useState(true);
  const [globalError, setGlobalError] = useState("");
  const [runtimeMode, setRuntimeMode] = useState<"node_server" | "static_cloud">("static_cloud");

  const [sofiaTimeText, setSofiaTimeText] = useState("--:--:--");
  const [scanState, setScanState] = useState<{
    running: boolean;
    message: string;
    progress: number;
    currentPage?: number;
    totalPages?: number;
  }>({ running: false, message: "Готов", progress: 0 });
  const [autopilotBusy, setAutopilotBusy] = useState(false);

  const [settings, setSettings] = useState<StudioSettings | null>(null);
  const [autopilot, setAutopilot] = useState<AutopilotConfig | null>(null);
  const [watcher, setWatcher] = useState<CatalogWatcherState | null>(null);
  const [inventory, setInventory] = useState<ClientCarListing[]>([]);
  const [diagnostics, setDiagnostics] = useState<ScanDiagnostics | null>(null);
  const [jobs, setJobs] = useState<RenderedVideoJob[]>([]);
  const [ledger, setLedger] = useState<PublishedCarRecord[]>([]);
  const [selectedCarId, setSelectedCarId] = useState<string | null>(null);
  const [printedMap, setPrintedMap] = useState<Record<string, PrintedPriceMarker>>(() =>
    loadPrintedPriceMap(),
  );
  const [clipRenderProgress, setClipRenderProgress] = useState<LiveClipRenderProgress | null>(null);
  const [clipUploadProgress, setClipUploadProgress] = useState<LiveClipUploadProgress | null>(null);
  const [photoResumeProgress, setPhotoResumeProgress] = useState<{
    active: boolean;
    pct: number;
    stage: string;
    title: string;
  } | null>(null);
  const [manualPhotoCheckpoint, setManualPhotoCheckpoint] =
    useState<PendingPhotoRenderCheckpoint | null>(null);
  const [quickVideoPreviewOpen, setQuickVideoPreviewOpen] = useState(false);
  const [dismissedReadyJobId, setDismissedReadyJobId] = useState<string | null>(null);
  const [studioResetNonce, setStudioResetNonce] = useState(0);
  const [globalNotice, setGlobalNotice] = useState("");

  const lastWatcherCheckedRef = useRef<number | undefined>(undefined);
  const photoResumeCheckedRef = useRef(false);
  const photoResumeAbortRef = useRef<AbortController | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const showTemporaryNotice = (text: string) => {
    setGlobalNotice(text);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setGlobalNotice("");
      noticeTimerRef.current = null;
    }, 4500);
  };

  // Cleanup global timers and in-flight abort controllers on unmount
  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
      photoResumeAbortRef.current?.abort();
      photoResumeAbortRef.current = null;
    };
  }, []);

  // Keep sofiaTimeText live while viewing Autopilot (SofiaClockChip ticks independently in topbar)
  useEffect(() => {
    if (activeTab !== "autopilot") return;
    const updateSofia = () => {
      setSofiaTimeText(
        new Intl.DateTimeFormat("en-GB", {
          timeZone: "Europe/Sofia",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        }).format(new Date()),
      );
    };
    updateSofia();
    const timer = window.setInterval(updateSofia, 15_000);
    return () => window.clearInterval(timer);
  }, [activeTab]);

  const showEmbeddedClipDirector =
    (activeTab === "inventory" && inlineRendererOpen) ||
    (activeTab === "studio" && studioSourceMode === "video_clips");
  const showPresenterStudio =
    activeTab === "presenter" ||
    (activeTab === "studio" && studioSourceMode === "presenter_video");

  // Lazy-mount heavy video & photo studios ONLY when visited (prevents iOS Safari OOM when opening ?tab=photos
  // without loading hidden ClipDirectorView + 100-400 MB of saved video clips in background!)
  const [hasMountedClipDirector, setHasMountedClipDirector] = useState(
    () => activeTab === "inventory" || activeTab === "studio",
  );
  const [hasMountedPhotoStudio, setHasMountedPhotoStudio] = useState(
    () => activeTab === "photo_studio",
  );
  const [hasMountedPresenterStudio, setHasMountedPresenterStudio] = useState(
    () => activeTab === "presenter",
  );

  useEffect(() => {
    if (activeTab === "photo_studio" && !hasMountedPhotoStudio) {
      setHasMountedPhotoStudio(true);
    }
    if (showPresenterStudio && !hasMountedPresenterStudio) {
      setHasMountedPresenterStudio(true);
    }
    if ((showEmbeddedClipDirector || activeTab === "inventory" || activeTab === "studio") && !hasMountedClipDirector) {
      setHasMountedClipDirector(true);
    }
  }, [
    activeTab,
    showEmbeddedClipDirector,
    showPresenterStudio,
    hasMountedClipDirector,
    hasMountedPhotoStudio,
    hasMountedPresenterStudio,
  ]);

  const loadBootstrap = async () => {
    try {
      const data = await studioApi.bootstrap();
      if (data.runtimeMode) setRuntimeMode(data.runtimeMode);
      setSofiaTimeText(data.sofiaClock.timeHms);
      setScanState(data.scanState);
      setAutopilotBusy(data.autopilotBusy);
      setWatcher(data.watcher || null);
      if (data.watcher?.lastCheckedAt) {
        lastWatcherCheckedRef.current = data.watcher.lastCheckedAt;
      }
      setSettings(data.settings);
      setAutopilot(data.autopilot);
      setInventory(data.inventory);
      setDiagnostics(data.diagnostics);
      setJobs(data.jobs);
      setLedger(data.ledger);

      setSelectedCarId((prev) => {
        if (prev) return prev;
        if (data.inventory.length > 0) {
          const firstOutdoor = data.inventory.find((c) => c.isOutdoorDaylight) || data.inventory[0];
          return firstOutdoor.id;
        }
        return null;
      });
    } catch (err: any) {
      setGlobalError(err?.message || "Грешка при връзка със сървъра");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadBootstrap();
  }, []);

  const handleSaveSettings = async (patch: Partial<StudioSettings>) => {
    const res = await studioApi.saveSettings(patch);
    setSettings(res.settings);
  };

  const handleCancelPhotoResumeRender = () => {
    photoResumeAbortRef.current?.abort();
    photoResumeAbortRef.current = null;
    setManualPhotoCheckpoint(null);
    setPhotoResumeProgress(null);
    void clearPendingRenderCheckpoint("photo_studio");
  };

  const executePhotoCheckpointResume = async (cp: PendingPhotoRenderCheckpoint) => {
    const abortCtrl = new AbortController();
    photoResumeAbortRef.current = abortCtrl;
    setManualPhotoCheckpoint(null);
    setPhotoResumeProgress({
      active: true,
      pct: Math.max(5, cp.lastPct || 8),
      stage: cp.cloudJobId
        ? "☁️ Свързвам се с 24/7 Облака за изтегляне на готовото 60 FPS видео..."
        : "Автоматично довършвам прекъснатото рендиране след отваряне на браузъра...",
      title: cp.carTitle || "IS AUTO Варна",
    });
    try {
      let finishedJob: RenderedVideoJob | null = null;
      if (cp.cloudJobId && cp.cloudServerUrl?.startsWith("github:")) {
        const ghRepo = cp.cloudServerUrl.slice("github:".length) || DEFAULT_GITHUB_CLOUD_REPO;
        const checkpointAgeMs = Math.max(
          0,
          Date.now() - Number(cp.startedAt || cp.updatedAt || Date.now()),
        );
        try {
          const isPotentiallyStillRunningInCloud = checkpointAgeMs <= 12 * 60 * 1000;
          const completed = await pollGitHubCloudRenderJobToCompletion({
            repo: ghRepo,
            token: settings?.githubCloudRenderToken,
            jobId: cp.cloudJobId,
            maxWaitMs: isPotentiallyStillRunningInCloud ? 360_000 : 20_000,
            abortSignal: abortCtrl.signal,
            onProgress: (pct, stage) => {
              setPhotoResumeProgress({
                active: true,
                pct,
                stage,
                title: cp.carTitle || "IS AUTO Варна",
              });
            },
          });
          await clearPendingRenderCheckpoint("photo_studio");
          await studioApi.recordClientJob(completed.job).catch(() => {});
          finishedJob = completed.job;
        } catch (cloudResumeErr: any) {
          if (
            cloudResumeErr?.message === "RENDER_ABORTED" ||
            cloudResumeErr?.name === "AbortError" ||
            abortCtrl.signal.aborted
          ) {
            throw cloudResumeErr;
          }
          // If the 24/7 cloud job is still within its 12-minute render window and only polling timed out,
          // DO NOT untrack it or launch a duplicate local render — background vault sync will auto-deliver it!
          if (
            cloudResumeErr?.message === "CLOUD_RENDER_POLL_TIMEOUT" &&
            checkpointAgeMs <= 12 * 60 * 1000
          ) {
            showTemporaryNotice(
              "☁️ 24/7 Облачният рендер все още работи на сървъра — видеото ще се изтегли автоматично веднага щом приключи.",
            );
            return;
          }
          // Genuinely expired (>12 min) or explicitly failed cloud job -> untrack stale cloudJobId and finish locally
          untrackPendingGitHubCloudJob(cp.cloudJobId);
        }
      }
      if (!finishedJob) {
        const res = await studioApi.renderVideo(
          { ...cp.request, renderLocation: "local_device" },
          (pct, stage) => {
            setPhotoResumeProgress({
              active: true,
              pct,
              stage,
              title: cp.carTitle || "IS AUTO Варна",
            });
          },
          abortCtrl.signal,
        );
        finishedJob = res.job;
      }
      setJobs((prev) => [finishedJob, ...prev.filter((j) => j.id !== finishedJob.id)]);
      setDismissedReadyJobId(null);
      setQuickVideoPreviewOpen(true);
    } catch (err: any) {
      if (
        err?.message !== "RENDER_ABORTED" &&
        err?.name !== "AbortError" &&
        !abortCtrl.signal.aborted
      ) {
        setGlobalError(err?.message || "Грешка при довършване на прекъснатото видео.");
      }
    } finally {
      if (photoResumeAbortRef.current === abortCtrl) {
        photoResumeAbortRef.current = null;
      }
      setPhotoResumeProgress(null);
    }
  };

  // Auto-resume interrupted Photo Studio render if user closed browser mid-render
  useEffect(() => {
    if (loading || photoResumeCheckedRef.current) return;
    photoResumeCheckedRef.current = true;
    if (runtimeMode !== "static_cloud") return;
    void (async () => {
      const cp = await loadPendingRenderCheckpoint("photo_studio", { incrementAttempt: true });
      if (!cp) return;
      if ((Boolean(cp.cloudJobId) || (cp.lastPct || 0) >= 20) && canAutoResumeCheckpoint(cp)) {
        await executePhotoCheckpointResume(cp);
      } else {
        setManualPhotoCheckpoint(cp);
      }
    })();
  }, [loading, runtimeMode]);

  // Auto-sync finished 24/7 GitHub Cloud renders into IndexedDB vault whenever the user opens or returns to Safari!
  useEffect(() => {
    if (loading || !settings) return;
    let cancelled = false;
    let syncing = false;
    const runVaultSync = async () => {
      if (syncing || cancelled) return;
      syncing = true;
      try {
        const synced = await syncCompletedGitHubCloudRendersToVault(settings);
        if (cancelled) return;
        if (synced.length > 0) {
          const syncedIds = new Set(synced.map((s) => s.id));
          for (const job of synced) {
            await studioApi.recordClientJob(job).catch(() => {});
          }
          if (cancelled) return;
          // Clear matching photo_studio / clip_director cloud checkpoints once the rendered MP4 arrives in IndexedDB
          const [pendingPhotoCp, pendingClipCp] = await Promise.all([
            loadPendingRenderCheckpoint("photo_studio").catch(() => null),
            loadPendingRenderCheckpoint("clip_director").catch(() => null),
          ]);
          if (cancelled) return;
          if (pendingPhotoCp?.cloudJobId && syncedIds.has(pendingPhotoCp.cloudJobId)) {
            await clearPendingRenderCheckpoint("photo_studio").catch(() => {});
            if (!cancelled) setManualPhotoCheckpoint(null);
          }
          if (pendingClipCp?.cloudJobId && syncedIds.has(pendingClipCp.cloudJobId)) {
            await clearPendingRenderCheckpoint("clip_director").catch(() => {});
          }
          if (cancelled) return;
          setJobs((prev) => {
            return [...synced, ...prev.filter((j) => !syncedIds.has(j.id))];
          });
          setDismissedReadyJobId(null);
          showTemporaryNotice(
            `✅ ${synced.length === 1 ? "Готово 60 FPS видео от 24/7 Облака е изтеглено" : `${synced.length} готови 60 FPS видеа от 24/7 Облака са изтеглени`} и запазени на устройството!`,
          );
        }
      } catch {
      } finally {
        syncing = false;
      }
    };

    void runVaultSync();

    const onVisChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void runVaultSync();
      }
    };
    document.addEventListener("visibilitychange", onVisChange);

    const intervalId = window.setInterval(() => {
      if (readPendingGitHubCloudJobs().length > 0) {
        void runVaultSync();
      }
    }, 20_000);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisChange);
      window.clearInterval(intervalId);
    };
  }, [
    loading,
    settings?.githubCloudRenderToken,
    settings?.githubCloudRenderRepo,
    settings?.preferCloudRender24x7,
  ]);

  // Poll active server-side in-flight renders when user reopens browser mid-render in node_server mode
  const hasInFlightServerJob = useMemo(
    () =>
      jobs.some(
        (j) =>
          j.status === "queued" ||
          j.status === "synthesizing_tts" ||
          j.status === "rendering_video",
      ),
    [jobs],
  );

  useEffect(() => {
    if (!hasInFlightServerJob || runtimeMode !== "node_server") return;
    let cancelled = false;
    let inFlight = false;
    const poll = window.setInterval(async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      try {
        const res = await studioApi.getJobs();
        if (!cancelled) setJobs(res.jobs);
      } catch {
      } finally {
        inFlight = false;
      }
    }, 1600);
    return () => {
      cancelled = true;
      window.clearInterval(poll);
    };
  }, [hasInFlightServerJob, runtimeMode]);

  // Fast 1.2s progress poll while active multi-page scan / watcher cycle is running
  useEffect(() => {
    if (!scanState.running || runtimeMode !== "node_server") return;
    let cancelled = false;
    let inFlight = false;
    const poll = window.setInterval(async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      try {
        const st = await studioApi.getScanStatus();
        if (cancelled) return;
        setScanState(st.scanState);
        if (st.watcher) setWatcher(st.watcher);
        if (!st.scanState.running) {
          await loadBootstrap();
        }
      } catch {
      } finally {
        inFlight = false;
      }
    }, 1200);
    return () => {
      cancelled = true;
      window.clearInterval(poll);
    };
  }, [scanState.running, runtimeMode]);

  // Continuous background watcher live-refresh:
  // IMPORTANT: Pause heavy background bootstrap.json re-fetches while user has the Video Clip Renderer
  // or Photo Studio open so mobile Safari never spikes RAM or interrupts scrolling/editing!
  useEffect(() => {
    if (loading || !watcher?.enabled || showEmbeddedClipDirector || activeTab === "photo_studio") {
      return;
    }
    let cancelled = false;
    let inFlight = false;
    const intervalMs = runtimeMode === "node_server" ? 20_000 : 90_000;
    const timer = window.setInterval(async () => {
      if (scanState.running || inFlight || cancelled) return;
      inFlight = true;
      try {
        if (runtimeMode === "node_server") {
          const st = await studioApi.getWatcherStatus();
          if (cancelled) return;
          setWatcher(st.watcher);
          if (st.watcher.running) {
            setScanState({
              running: true,
              message: st.watcher.message,
              progress: st.watcher.progress,
              currentPage: st.watcher.currentPage,
              totalPages: st.watcher.totalPages,
            });
          } else if (
            st.watcher.lastCheckedAt &&
            st.watcher.lastCheckedAt !== lastWatcherCheckedRef.current
          ) {
            lastWatcherCheckedRef.current = st.watcher.lastCheckedAt;
            await loadBootstrap();
          }
        } else {
          const fresh = await studioApi.runWatcherNow({ mode: "watch_new" });
          if (cancelled) return;
          setWatcher(fresh.watcher);
          const checkedChanged = Boolean(
            fresh.watcher?.lastCheckedAt &&
              fresh.watcher.lastCheckedAt !== lastWatcherCheckedRef.current,
          );
          if (checkedChanged) {
            lastWatcherCheckedRef.current = fresh.watcher.lastCheckedAt;
          }
          if (
            checkedChanged ||
            fresh.newlyImportedCount > 0 ||
            fresh.cars.length !== inventory.length
          ) {
            setInventory(fresh.cars);
            setDiagnostics(fresh.diagnostics);
          }
        }
      } catch {
      } finally {
        inFlight = false;
      }
    }, intervalMs);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    loading,
    runtimeMode,
    watcher?.enabled,
    scanState.running,
    inventory.length,
    showEmbeddedClipDirector,
    activeTab,
  ]);

  const handleRunWatcherScan = async (mode: "watch_new" | "full_all_pages") => {
    setGlobalError("");
    setScanState({
      running: true,
      message:
        mode === "full_all_pages"
          ? "Прелистване на всички страници и разпознаване БЕЗ шатра..."
          : "Проверка на всички страници за нови обяви БЕЗ шатра...",
      progress: 5,
    });
    try {
      const res = await studioApi.runWatcherNow({
        mode,
        strictNoTentOnly: watcher?.strictNoTentOnly ?? true,
      });
      setInventory(res.cars);
      if (res.diagnostics) setDiagnostics(res.diagnostics);
      if (res.watcher) {
        setWatcher(res.watcher);
        if (res.watcher.lastCheckedAt) {
          lastWatcherCheckedRef.current = res.watcher.lastCheckedAt;
        }
      }
      setScanState({
        running: false,
        message: res.watcher?.message || "Готов",
        progress: 100,
      });
      if (!selectedCarId && res.cars.length > 0) {
        const firstOutdoor = res.cars.find((c) => c.isOutdoorDaylight) || res.cars[0];
        setSelectedCarId(firstOutdoor.id);
      }
    } catch (err: any) {
      setScanState({ running: false, message: "Грешка", progress: 0 });
      setGlobalError(err?.message || "Грешка при прелистване и сканиране");
    }
  };

  const handleSaveWatcherConfig = async (patch: Partial<CatalogWatcherConfig>) => {
    setGlobalError("");
    try {
      const res = await studioApi.saveWatcherConfig(patch);
      setWatcher(res.watcher);
    } catch (err: any) {
      setGlobalError(err?.message || "Грешка при запазване на настройките на скенера");
    }
  };

  const handleSelectCarForClips = (car: ClientCarListing) => {
    setSelectedCarId(car.id);
    setActiveTab("inventory");
    setInlineRendererOpen(true);
    window.requestAnimationFrame(() => {
      const el = document.getElementById("inline-clip-director-anchor");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      } else {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    });
  };

  const handleSelectCarForStudio = (car: ClientCarListing) => {
    setSelectedCarId(car.id);
    setStudioSourceMode("listing_photos");
    setActiveTab("studio");
  };

  const handleQuickRenderCar = async (car: ClientCarListing) => {
    setSelectedCarId(car.id);
    setStudioSourceMode("listing_photos");
    setActiveTab("studio");
  };

  const handleImportListing = async (params: { url?: string; html?: string }) => {
    const res = await studioApi.importListing(params);
    setInventory(res.inventory);
    setSelectedCarId(res.car.id);
    setInlineRendererOpen(true);
    setActiveTab("inventory");
  };

  const handleToggleOutdoorManual = async (carId: string, isOutdoor: boolean) => {
    setGlobalError("");
    try {
      const res = await studioApi.updateCarOutdoor(carId, isOutdoor);
      setInventory((prev) => prev.map((c) => (c.id === carId ? res.car : c)));
    } catch (err: any) {
      setGlobalError(err?.message || "Грешка при промяна на статуса БЕЗ шатра");
    }
  };

  const handlePublishJob = async (jobId: string) => {
    const res = await studioApi.publishJob(jobId);
    setJobs(res.jobs);
    setLedger(res.ledger);
    setInventory(res.inventory);
  };

  const handleDeleteJob = async (jobId: string) => {
    setGlobalError("");
    try {
      const res = await studioApi.deleteJob(jobId);
      setJobs(res.jobs);
      if (quickVideoPreviewOpen) {
        setQuickVideoPreviewOpen(false);
      }
      showTemporaryNotice("🗑️ Готовото видео беше анулирано и изтрито от устройството.");
    } catch (err: any) {
      setGlobalError(err?.message || "Грешка при изтриване на видеото.");
      throw err;
    }
  };

  const handleClearAllDownloads = async () => {
    setGlobalError("");
    photoResumeAbortRef.current?.abort();
    photoResumeAbortRef.current = null;
    clipRenderProgress?.onCancel?.();
    setPhotoResumeProgress(null);
    setManualPhotoCheckpoint(null);
    setQuickVideoPreviewOpen(false);
    setDismissedReadyJobId(null);
    try {
      const res = await studioApi.clearAllJobs();
      setJobs(res.jobs);
      showTemporaryNotice("✅ Всички изтегляния и запазени готови видеа са анулирани и изчистени.");
    } catch (err: any) {
      setGlobalError(err?.message || "Грешка при изчистване на запазените видеа.");
      throw err;
    }
  };

  const handleResetEntireVideoStudio = async () => {
    setGlobalError("");
    photoResumeAbortRef.current?.abort();
    photoResumeAbortRef.current = null;
    clipRenderProgress?.onCancel?.();
    setPhotoResumeProgress(null);
    setManualPhotoCheckpoint(null);
    setClipRenderProgress(null);
    try {
      await Promise.all([
        clearClipStudioSessionInIdb(),
        clearPendingRenderCheckpoint("clip_director"),
        clearPendingRenderCheckpoint("photo_studio"),
      ]);
      setStudioResetNonce((n) => n + 1);
      showTemporaryNotice("✅ Видео Студиото беше анулирано и нулирано напълно.");
    } catch (err: any) {
      setGlobalError(err?.message || "Грешка при нулиране на Видео Студиото.");
      throw err;
    }
  };

  const persistPrintedMap = (next: Record<string, PrintedPriceMarker>) => {
    setPrintedMap(next);
    try {
      localStorage.setItem(LS_PRINTED_PRICES, JSON.stringify(next));
    } catch {}
  };

  const handleTogglePrinted = (car: ClientCarListing) => {
    const cur = printedMap[car.id];
    const next = { ...printedMap };
    if (cur && cur.printedPriceEur === car.priceEur) {
      delete next[car.id];
    } else {
      next[car.id] = { printedAt: Date.now(), printedPriceEur: car.priceEur };
    }
    persistPrintedMap(next);
  };

  const handleMarkManyPrinted = (cars: ClientCarListing[]) => {
    const next = { ...printedMap };
    const now = Date.now();
    for (const c of cars) {
      if (c.priceEur > 0) {
        next[c.id] = { printedAt: now, printedPriceEur: c.priceEur };
      }
    }
    persistPrintedMap(next);
  };

  const handleCheckPricesNow = async () => {
    setGlobalError("");
    const res = await studioApi.checkPricesNow();
    setInventory(res.cars);
    return {
      priceChangesCount: res.priceChangesCount,
      matchedOutdoorCount: res.matchedOutdoorCount,
      checkedAt: res.checkedAt,
    };
  };

  const selectedCar =
    inventory.find((c) => c.id === selectedCarId) ||
    inventory.find((c) => c.isOutdoorDaylight) ||
    inventory[0] ||
    null;

  const latestJobForSelectedCar =
    (selectedCar && jobs.find((j) => j.carId === selectedCar.id && j.status === "completed")) ||
    null;

  const readyVideoJobs = useMemo(
    () => jobs.filter((j) => j.status === "completed" && Boolean(j.videoUrl)),
    [jobs],
  );
  const latestReadyVideoJob = readyVideoJobs[0] || null;

  const activeInFlightServerJob = useMemo(
    () =>
      jobs.find(
        (j) =>
          j.status === "queued" ||
          j.status === "synthesizing_tts" ||
          j.status === "rendering_video",
      ) || null,
    [jobs],
  );

  const activeTopRenderBanner = useMemo(() => {
    if (photoResumeProgress?.active) {
      return {
        title: photoResumeProgress.title,
        pct: photoResumeProgress.pct,
        stage: photoResumeProgress.stage,
        canTogglePip: false,
        pipActive: false,
        onTogglePip: undefined as (() => void) | undefined,
        onCancel: handleCancelPhotoResumeRender,
      };
    }
    if (
      clipRenderProgress?.active &&
      (clipRenderProgress.autoResumed || !showEmbeddedClipDirector)
    ) {
      return {
        title: clipRenderProgress.title,
        pct: clipRenderProgress.pct,
        stage: clipRenderProgress.stage,
        canTogglePip: Boolean(
          clipRenderProgress.canTogglePip && !clipRenderProgress.isServerDetached,
        ),
        pipActive: Boolean(clipRenderProgress.pipActive),
        onTogglePip: clipRenderProgress.onTogglePip,
        onCancel: clipRenderProgress.onCancel,
      };
    }
    if (activeInFlightServerJob) {
      return {
        title: activeInFlightServerJob.carTitle,
        pct: activeInFlightServerJob.progress || 15,
        stage: activeInFlightServerJob.stageMessage || "Рендиране на сървъра...",
        canTogglePip: false,
        pipActive: false,
        onTogglePip: undefined as (() => void) | undefined,
        onCancel: undefined as (() => void) | undefined,
      };
    }
    return null;
  }, [photoResumeProgress, clipRenderProgress, showEmbeddedClipDirector, activeInFlightServerJob]);

  const outdoorReadyCount = inventory.filter((c) => c.isOutdoorDaylight && !c.publishedInfo).length;

  const priceChangesToPrintCount = useMemo(() => {
    return inventory.filter(
      (c) => c.isOutdoorDaylight && evaluateCarPriceFreshness(c, printedMap).needsNewPrint,
    ).length;
  }, [inventory, printedMap]);

  const isCapCutTab = activeTab === "studio" || activeTab === "presenter";

  return (
    <div className={`studio-shell ${isCapCutTab ? "capcut-studio-active" : ""}`}>
      <header className="studio-topbar no-print">
        <div className="brand-identity">
          <div className="isauto-emblem" aria-hidden="true">
            <span className="is-red">IS</span>
            <span>AUTO</span>
            <span className="varna-tag">ВАРНА</span>
          </div>
          <div className="brand-heading">
            <h1>Автокъща IS AUTO — Видео Студио & Автопилот</h1>
            <p>Обяви + Вграден Видео & Интериор Рендер • Pro Color Grading • БГ Озвучаване</p>
          </div>
        </div>

        <nav className="studio-nav" aria-label="Основна навигация">
          <button
            id="nav-inventory"
            type="button"
            className={`nav-tab ${activeTab === "inventory" ? "active" : ""}`}
            onClick={() => setActiveTab("inventory")}
          >
            <Car size={16} />
            Автопарк & Рендер
            <span className="nav-badge">{inventory.filter((c) => c.isOutdoorDaylight).length}</span>
          </button>

          <button
            id="nav-prices"
            type="button"
            className={`nav-tab ${activeTab === "prices" ? "active" : ""}`}
            onClick={() => setActiveTab("prices")}
            title="Филтър за сменени цени в isautovarna.mobile.bg (БЕЗ шатра) и печат на нови ценови табели"
          >
            <Tag size={16} />
            Цени & Печат
            {priceChangesToPrintCount > 0 && (
              <span className="nav-badge nav-badge-amber">{priceChangesToPrintCount}</span>
            )}
          </button>

          <button
            id="nav-photo-studio"
            type="button"
            className={`nav-tab ${activeTab === "photo_studio" ? "active" : ""}`}
            onClick={() => setActiveTab("photo_studio")}
            title="AI Фото Студио — Автоматично маскиране (Кола/Небе/Път), Pro Color Grading и HD/ZIP изтегляне"
          >
            <Camera size={16} />
            Фото Студио
          </button>

          <button
            id="nav-studio"
            type="button"
            className={`nav-tab ${activeTab === "studio" ? "active" : ""}`}
            onClick={() => setActiveTab("studio")}
          >
            <Clapperboard size={16} />
            Видео Студио
          </button>

          <button
            id="nav-presenter"
            type="button"
            className={`nav-tab ${activeTab === "presenter" ? "active" : ""}`}
            onClick={() => setActiveTab("presenter")}
            title="Видео с презентатор: професионални БГ субтитри, диагностика и интелигентна обработка (100% Халал)"
          >
            <Mic size={16} />
            Презентатор & Субтитри
          </button>

          <button
            id="nav-ai-bot"
            type="button"
            className={`nav-tab ${activeTab === "ai_bot" ? "active" : ""}`}
            onClick={() => setActiveTab("ai_bot")}
            title="AI Бот за сценарии (сам и с Божил) + анализ на TikTok видеа и Watch Time (100% Селефи Халал)"
          >
            <Sparkles size={16} />
            AI Бот & TikTok
          </button>

          <button
            id="nav-autopilot"
            type="button"
            className={`nav-tab ${activeTab === "autopilot" ? "active" : ""}`}
            onClick={() => setActiveTab("autopilot")}
          >
            <Bot size={16} />
            Автопилот
          </button>

          <button
            id="nav-archive"
            type="button"
            className={`nav-tab ${activeTab === "archive" ? "active" : ""}`}
            onClick={() => setActiveTab("archive")}
          >
            <FolderKanban size={16} />
            Видеа & Настройки
            <span className="nav-badge">{jobs.length}</span>
          </button>
        </nav>

        <div className="topbar-telemetry">
          <button
            type="button"
            className={`autopilot-pill ${watcher?.enabled ? "on" : "off"}`}
            onClick={() => setActiveTab("inventory")}
            title={watcher?.message || "Постоянен скенер за нови обяви БЕЗ шатра"}
          >
            <Radar size={13} />
            {scanState.running
              ? `Стр. ${scanState.currentPage || 1}/${scanState.totalPages || "?"}`
              : watcher?.enabled
                ? "БЕЗ шатра ON"
                : "Скенер OFF"}
          </button>

          <SofiaClockChip initialTime={sofiaTimeText} />

          <button
            type="button"
            className={`autopilot-pill ${autopilot?.enabled ? "on" : "off"}`}
            onClick={() => setActiveTab("autopilot")}
            title="Статус на Автопилота"
          >
            <span className="status-dot" />
            {autopilot?.enabled ? "Autopilot ON" : "Autopilot OFF"}
          </button>
        </div>
      </header>

      <main className="studio-main">
        {globalError && <div className="alert-banner error no-print">{globalError}</div>}
        {globalNotice && <div className="alert-banner success no-print">{globalNotice}</div>}

        {loading || !settings || !autopilot ? (
          <div className="panel" style={{ padding: 48, textAlign: "center", color: "var(--text-secondary)" }}>
            Зареждане на IS AUTO Варна Видео Студио...
          </div>
        ) : (
          <>
            {/* Live Background Clip Upload Progress Banner (persists across tabs & auto-resumes on reopen!) */}
            {clipUploadProgress?.active &&
              (clipUploadProgress.resumedFromDisk || !showEmbeddedClipDirector) && (
                <div
                  id="active-background-upload-banner"
                  className="panel no-print"
                  style={{
                    marginBottom: 16,
                    padding: "14px 18px",
                    borderColor: clipUploadProgress.allStagedOnDisk
                      ? "hsla(154, 64%, 44%, 0.55)"
                      : "var(--status-sky)",
                    background: clipUploadProgress.allStagedOnDisk
                      ? "linear-gradient(135deg, rgba(16, 185, 129, 0.13), rgba(15, 23, 42, 0.94))"
                      : "linear-gradient(135deg, rgba(14, 165, 233, 0.12), rgba(15, 23, 42, 0.94))",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 12,
                      flexWrap: "wrap",
                      marginBottom: 8,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700 }}>
                      <Upload
                        size={16}
                        style={{
                          color: clipUploadProgress.allStagedOnDisk
                            ? "var(--status-emerald)"
                            : "var(--status-sky)",
                        }}
                      />
                      <span>
                        Фоново качване на клипове ({clipUploadProgress.completedCount}/
                        {clipUploadProgress.totalCount}) — {clipUploadProgress.pct}%
                      </span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      {clipUploadProgress.canTogglePip && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={clipUploadProgress.onTogglePip}
                        >
                          <Film size={13} />{" "}
                          {clipUploadProgress.pipActive ? "Скрий фонов PiP" : "Фонов PiP режим"}
                        </button>
                      )}
                      <button
                        id="btn-banner-cancel-upload"
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{
                          borderColor: "rgba(239, 68, 68, 0.65)",
                          background: "rgba(239, 68, 68, 0.16)",
                          color: "#fecaca",
                          fontWeight: 700,
                        }}
                        onClick={clipUploadProgress.onCancel}
                      >
                        ✕ Спри качването
                      </button>
                    </div>
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--text-secondary)", marginBottom: 8 }}>
                    {clipUploadProgress.stage}
                  </div>
                  <div className="progress-bar-track">
                    <div
                      className="progress-bar-fill"
                      style={{
                        width: `${Math.max(4, clipUploadProgress.pct)}%`,
                        background: clipUploadProgress.allStagedOnDisk
                          ? "linear-gradient(90deg, #10b981, #34d399)"
                          : undefined,
                      }}
                    />
                  </div>
                </div>
              )}

            {/* Live Auto-Resumed / Background Render Progress Banner */}
            {activeTopRenderBanner && (
              <div
                id="active-background-render-banner"
                className="panel no-print"
                style={{
                  marginBottom: 16,
                  padding: "14px 18px",
                  borderColor: "var(--status-sky)",
                  background:
                    "linear-gradient(135deg, rgba(14, 165, 233, 0.12), rgba(15, 23, 42, 0.94))",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 12,
                    flexWrap: "wrap",
                    marginBottom: 8,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700 }}>
                    <Film size={16} style={{ color: "var(--status-sky)" }} />
                    <span>
                      Рендира се видео: „{activeTopRenderBanner.title}“ ({activeTopRenderBanner.pct}
                      %)
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    {activeTopRenderBanner.canTogglePip && activeTopRenderBanner.onTogglePip && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={activeTopRenderBanner.onTogglePip}
                      >
                        <Film size={13} />{" "}
                        {activeTopRenderBanner.pipActive ? "Скрий фонов PiP" : "Фонов PiP режим"}
                      </button>
                    )}
                    {activeTopRenderBanner.onCancel && (
                      <button
                        id="btn-banner-cancel-render"
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{
                          borderColor: "rgba(239, 68, 68, 0.65)",
                          background: "rgba(239, 68, 68, 0.16)",
                          color: "#fecaca",
                          fontWeight: 700,
                        }}
                        onClick={activeTopRenderBanner.onCancel}
                      >
                        ✕ Анулирай рендера
                      </button>
                    )}
                  </div>
                </div>
                <div style={{ fontSize: 12.5, color: "var(--text-secondary)", marginBottom: 8 }}>
                  {activeTopRenderBanner.stage}
                </div>
                <div className="progress-bar-track">
                  <div
                    className="progress-bar-fill"
                    style={{ width: `${Math.max(4, activeTopRenderBanner.pct)}%` }}
                  />
                </div>
              </div>
            )}

            {/* 1-Click Manual Resume Banner (only if an interrupted Photo Studio render exceeded auto-retry limit) */}
            {manualPhotoCheckpoint && !photoResumeProgress?.active && (
              <div
                className="panel no-print"
                style={{
                  marginBottom: 16,
                  padding: "14px 18px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 12,
                  borderColor: "var(--status-amber)",
                }}
              >
                <div>
                  <strong>
                    Открито е незавършено видео от предходното затваряне на браузъра:
                  </strong>{" "}
                  <span>„{manualPhotoCheckpoint.carTitle}“</span>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void executePhotoCheckpointResume(manualPhotoCheckpoint)}
                  >
                    <Play size={14} /> Довърши видеото сега
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setManualPhotoCheckpoint(null);
                      void clearPendingRenderCheckpoint("photo_studio");
                    }}
                  >
                    ✕ Анулирай
                  </button>
                </div>
              </div>
            )}

            {/* Always-Visible Ready Rendered Video Quick-Access Banner (survives browser close & reopen!) */}
            {activeTab !== "archive" &&
              activeTab !== "photo_studio" &&
              activeTab !== "studio" &&
              activeTab !== "presenter" &&
              latestReadyVideoJob &&
              latestReadyVideoJob.id !== dismissedReadyJobId && (
                <div
                  id="ready-rendered-video-banner"
                  className="panel no-print"
                  style={{
                    marginBottom: 16,
                    padding: "14px 18px",
                    borderColor: "hsla(154, 64%, 44%, 0.55)",
                    background:
                      "linear-gradient(135deg, rgba(16, 185, 129, 0.13), rgba(13, 17, 26, 0.96))",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 14,
                      flexWrap: "wrap",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 12,
                        minWidth: 240,
                        flex: "1 1 260px",
                      }}
                    >
                      {latestReadyVideoJob.coverUrl && (
                        <img
                          src={latestReadyVideoJob.coverUrl}
                          alt={latestReadyVideoJob.carTitle}
                          style={{
                            width: 44,
                            height: 64,
                            objectFit: "cover",
                            borderRadius: 8,
                            border: "1px solid rgba(255,255,255,0.18)",
                            flexShrink: 0,
                          }}
                        />
                      )}
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                            color: "var(--status-emerald)",
                            fontSize: 12.5,
                            fontWeight: 800,
                            marginBottom: 2,
                          }}
                        >
                          <CheckCircle2 size={15} />
                          ГОТОВО РЕНДИРАНО ВИДЕО (ЗАПАЗЕНО НА УСТРОЙСТВОТО)
                        </div>
                        <div
                          style={{
                            fontWeight: 800,
                            fontSize: 15,
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {latestReadyVideoJob.carTitle}
                        </div>
                        <div
                          style={{
                            fontSize: 12,
                            color: "var(--text-secondary)",
                            marginTop: 2,
                          }}
                        >
                          {latestReadyVideoJob.aspectRatio} HD •{" "}
                          {latestReadyVideoJob.durationSec.toFixed(1)} сек.
                          {latestReadyVideoJob.carPriceText
                            ? ` • ${latestReadyVideoJob.carPriceText}`
                            : ""}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setQuickVideoPreviewOpen((v) => !v)}
                      >
                        <Play size={14} />{" "}
                        {quickVideoPreviewOpen ? "Скрий плеъра" : "Гледай видеото"}
                      </button>

                      {latestReadyVideoJob.videoUrl && (
                        <button
                          type="button"
                          onClick={(e) =>
                            void downloadMediaSafely(
                              {
                                kind: "video",
                                jobId: latestReadyVideoJob.id,
                                url: latestReadyVideoJob.videoUrl,
                                ext: latestReadyVideoJob.videoMimeType?.includes("webm")
                                  ? "webm"
                                  : "mp4",
                                mimeType: latestReadyVideoJob.videoMimeType,
                                fileName: `IS_AUTO_${
                                  latestReadyVideoJob.carTitle || latestReadyVideoJob.id
                                }`,
                              },
                              e,
                            )
                          }
                          className="btn btn-primary btn-sm"
                        >
                          <Download size={14} /> Изтегли{" "}
                          {latestReadyVideoJob.videoMimeType?.includes("webm") ? "WEBM" : "MP4"}
                        </button>
                      )}

                      <button
                        id="btn-banner-delete-ready-video"
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{
                          borderColor: "rgba(239, 68, 68, 0.42)",
                          color: "#fca5a5",
                        }}
                        onClick={() => void handleDeleteJob(latestReadyVideoJob.id).catch(() => {})}
                        title="Изтрий това готово видео от устройството"
                      >
                        <Trash2 size={14} /> Изтрий видеото
                      </button>

                      <button
                        id="btn-banner-clear-all-downloads"
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{
                          borderColor: "rgba(239, 68, 68, 0.55)",
                          color: "#fecaca",
                        }}
                        onClick={() => void handleClearAllDownloads().catch(() => {})}
                        title="Анулирай и изчисти всички запазени готови видеа и изтегляния"
                      >
                        ✕ Анулирай изтеглянията ({readyVideoJobs.length})
                      </button>

                      <button
                        id="btn-banner-reset-studio"
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => void handleResetEntireVideoStudio().catch(() => {})}
                        title="Анулирай и нулирай напълно Видео Студиото (клипове, звук, рендери и кеш)"
                      >
                        <RotateCcw size={14} /> Анулирай Студиото
                      </button>

                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setActiveTab("archive")}
                      >
                        <FolderKanban size={14} /> Всички видеа ({readyVideoJobs.length})
                      </button>

                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setQuickVideoPreviewOpen(false);
                          setDismissedReadyJobId(latestReadyVideoJob.id);
                        }}
                        title="Скрий известието (видеото остава във „Видеа & Настройки“)"
                      >
                        ✕
                      </button>
                    </div>
                  </div>

                  {quickVideoPreviewOpen && latestReadyVideoJob.videoUrl && (
                    <div
                      style={{
                        marginTop: 14,
                        paddingTop: 14,
                        borderTop: "1px solid rgba(255,255,255,0.1)",
                        display: "flex",
                        justifyContent: "center",
                      }}
                    >
                      <video
                        src={latestReadyVideoJob.videoUrl}
                        poster={latestReadyVideoJob.coverUrl}
                        controls
                        playsInline
                        preload="auto"
                        onLoadedMetadata={(e) => {
                          e.currentTarget.muted = false;
                          if (e.currentTarget.volume === 0) e.currentTarget.volume = 1;
                        }}
                        style={{
                          maxHeight: 460,
                          maxWidth: "100%",
                          borderRadius: 12,
                          background: "#050609",
                        }}
                      />
                    </div>
                  )}
                </div>
              )}

            {activeTab === "studio" && (
              <div className="panel studio-mode-switcher compact-capcut" style={{ marginBottom: 10 }}>
                <button
                  id="btn-studio-mode-clips"
                  type="button"
                  className={`studio-mode-btn ${studioSourceMode === "video_clips" ? "active" : ""}`}
                  onClick={() => setStudioSourceMode("video_clips")}
                >
                  <Film size={15} />
                  <div>
                    <strong>Видео Клипове</strong>
                    <span>Премиум БГ TTS • Звук двигател • Pro Color Grading</span>
                  </div>
                </button>
                <button
                  id="btn-studio-mode-photos"
                  type="button"
                  className={`studio-mode-btn ${studioSourceMode === "listing_photos" ? "active" : ""}`}
                  onClick={() => setStudioSourceMode("listing_photos")}
                >
                  <Clapperboard size={15} />
                  <div>
                    <strong>Снимки от Обява</strong>
                    <span>Синхронизация на снимки от обявата + БГ диктор</span>
                  </div>
                </button>
                <button
                  id="btn-studio-mode-presenter"
                  type="button"
                  className={`studio-mode-btn ${studioSourceMode === "presenter_video" ? "active" : ""}`}
                  onClick={() => setStudioSourceMode("presenter_video")}
                >
                  <Mic size={15} />
                  <div>
                    <strong>Презентатор</strong>
                    <span>AI БГ субтитри • Умна обработка • 100% Халал</span>
                  </div>
                </button>
              </div>
            )}

            <Suspense
              fallback={
                <div className="panel" style={{ padding: 36, textAlign: "center", color: "var(--text-secondary)" }}>
                  Зареждане на модула...
                </div>
              }
            >
              {/* Single persistent embedded ClipDirectorView: mounts ONLY once Автопарк or Видео Студио is visited (never on ?tab=photos!) */}
              {hasMountedClipDirector && (
                <div
                  style={{
                    display: showEmbeddedClipDirector ? "block" : "none",
                    marginBottom: activeTab === "inventory" && inlineRendererOpen ? 22 : 0,
                  }}
                >
                  <ClipDirectorView
                    selectedCar={selectedCar}
                    inventory={inventory}
                    settings={settings}
                    onSelectCar={(c) => setSelectedCarId(c ? c.id : null)}
                    onSaveSettings={handleSaveSettings}
                    embeddedInInventory={activeTab === "inventory"}
                    onCollapseInline={() => setInlineRendererOpen(false)}
                    onAutoRestoreInline={(restoredCarId) => {
                      if (restoredCarId) setSelectedCarId(restoredCarId);
                      setInlineRendererOpen(true);
                    }}
                    onJobCompleted={(job) => {
                      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
                      setDismissedReadyJobId(null);
                    }}
                    onRenderProgressNotify={setClipRenderProgress}
                    onUploadProgressNotify={setClipUploadProgress}
                    resetStudioSignal={studioResetNonce}
                    readyDownloadsCount={readyVideoJobs.length}
                    onClearAllDownloads={handleClearAllDownloads}
                    onDeleteJob={handleDeleteJob}
                  />
                </div>
              )}

              {/* Persistent Photo Studio instance: mounts ONLY once Фото Студио is opened, then survives tab switches */}
              {hasMountedPhotoStudio && (
                <div style={{ display: activeTab === "photo_studio" ? "block" : "none" }}>
                  <PhotoStudioView
                    selectedCar={selectedCar}
                    settings={settings}
                    isActive={activeTab === "photo_studio"}
                    onNotify={showTemporaryNotice}
                  />
                </div>
              )}

              {/* Persistent Presenter Video & Subtitles Studio: survives tab switches */}
              {hasMountedPresenterStudio && (
                <div style={{ display: showPresenterStudio ? "block" : "none" }}>
                  <PresenterVideoView
                    selectedCar={selectedCar}
                    inventory={inventory}
                    settings={settings}
                    onSaveSettings={handleSaveSettings}
                    onJobCompleted={(job) => {
                      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
                      setDismissedReadyJobId(null);
                    }}
                    onNotify={showTemporaryNotice}
                  />
                </div>
              )}

              {activeTab === "photo_studio" || activeTab === "presenter" ? null : activeTab === "inventory" ? (
                <InventoryView
                  inventory={inventory}
                  diagnostics={diagnostics}
                  watcher={watcher}
                  runtimeMode={runtimeMode}
                  scanState={scanState}
                  printedMap={printedMap}
                  activeSelectedCarId={selectedCar?.id || null}
                  inlineRendererOpen={inlineRendererOpen}
                  onToggleInlineRenderer={() => setInlineRendererOpen((v) => !v)}
                  onOpenPricesTab={() => setActiveTab("prices")}
                  onRunWatcherScan={handleRunWatcherScan}
                  onSaveWatcherConfig={handleSaveWatcherConfig}
                  onSelectCarForClips={handleSelectCarForClips}
                  onSelectCarForStudio={handleSelectCarForStudio}
                  onQuickRenderCar={handleQuickRenderCar}
                  onImportListing={handleImportListing}
                  onToggleOutdoorManual={handleToggleOutdoorManual}
                />
              ) : activeTab === "prices" ? (
                <PriceChangesView
                  inventory={inventory}
                  runtimeMode={runtimeMode}
                  printedMap={printedMap}
                  onTogglePrinted={handleTogglePrinted}
                  onMarkManyPrinted={handleMarkManyPrinted}
                  onCheckPricesNow={handleCheckPricesNow}
                  onSelectCarForStudio={handleSelectCarForStudio}
                />
              ) : activeTab === "studio" ? (
                studioSourceMode === "listing_photos" ? (
                  <StudioEditorView
                    car={selectedCar}
                    allCars={inventory}
                    settings={settings}
                    latestJobForCar={latestJobForSelectedCar}
                    onSelectCar={(c) => setSelectedCarId(c.id)}
                    onOpenPricesTab={() => setActiveTab("prices")}
                    onCarUpdated={(updated) =>
                      setInventory((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
                    }
                    onJobCompleted={(job) => {
                      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
                      setDismissedReadyJobId(null);
                    }}
                    onSettingsSaved={(s) => setSettings(s)}
                    onPublishJob={handlePublishJob}
                    resetStudioSignal={studioResetNonce}
                    readyDownloadsCount={readyVideoJobs.length}
                    onClearAllDownloads={handleClearAllDownloads}
                    onResetVideoStudio={handleResetEntireVideoStudio}
                    onDeleteJob={handleDeleteJob}
                  />
                ) : null
              ) : activeTab === "ai_bot" ? (
                <IsAutoAiBotView
                  inventory={inventory}
                  selectedCar={selectedCar}
                  settings={settings}
                  runtimeMode={runtimeMode}
                  onSelectCar={(c) => setSelectedCarId(c ? c.id : null)}
                  onSaveSettings={handleSaveSettings}
                  onNotify={showTemporaryNotice}
                />
              ) : activeTab === "autopilot" ? (
                <AutopilotView
                  autopilot={autopilot}
                  sofiaTimeText={sofiaTimeText}
                  autopilotBusy={autopilotBusy}
                  ledger={ledger}
                  outdoorReadyCount={outdoorReadyCount}
                  onSaveAutopilot={async (patch) => {
                    const res = await studioApi.saveAutopilot(patch);
                    setAutopilot(res.autopilot);
                  }}
                  onRunAutopilotNow={async () => {
                    const res = await studioApi.runAutopilotNow();
                    setAutopilot(res.autopilot);
                    setJobs(res.jobs);
                    setLedger(res.ledger);
                    setInventory(res.inventory);
                    setDismissedReadyJobId(null);
                    if (!res.ok) throw new Error(res.message);
                  }}
                  onUnlockCar={async (carId) => {
                    const res = await studioApi.unlockLedgerCar(carId);
                    setLedger(res.ledger);
                    setInventory(res.inventory);
                  }}
                />
              ) : (
                <ArchiveAndSettingsView
                  jobs={jobs}
                  settings={settings}
                  onSaveSettings={handleSaveSettings}
                  onPublishJob={handlePublishJob}
                  onDeleteJob={handleDeleteJob}
                  onClearAllJobs={handleClearAllDownloads}
                  onResetVideoStudio={handleResetEntireVideoStudio}
                />
              )}
            </Suspense>
          </>
        )}
      </main>
    </div>
  );
};
