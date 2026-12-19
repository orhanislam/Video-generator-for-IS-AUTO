import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Cloud,
  Download,
  FileText,
  Film,
  KeyRound,
  Mic,
  Pause,
  Play,
  Plus,
  ShieldCheck,
  Sliders,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  Wrench,
} from "lucide-react";
import type { TikTokCaptionStyleId } from "../../shared/cinema-pro-fx";
import { isLowMemoryMobileBrowser } from "../../shared/neural-ctc-forced-aligner";
import {
  applyIsAutoBulgarianGlossary,
  DEFAULT_PRESENTER_EDIT_OPTIONS,
  drawPresenterOverlayFrame,
  evaluatePresenterDiagnostics,
  formatPresenterCuesToSrt,
  parseSrtToPresenterCues,
  resizePresenterCueOnTimeline,
  resolveEffectivePresenterEdits,
  resolvePresenterOutputSpec,
  resolvePresenterPreviewTimeSec,
  retimeEditedCueWords,
  sanitizeGeminiApiKey,
  selectActivePresenterCueAndWord,
  shiftPresenterCuesByOffset,
  shouldAcceptPresenterVideoTimeUpdate,
  type PresenterAutoToggle,
  type PresenterCallout,
  type PresenterEditOptions,
  type PresenterSubtitleCase,
  type PresenterSubtitleCue,
  type PresenterVideoDiagnostics,
} from "../../shared/presenter-video-engine";
import type { RenderedVideoJob, StudioSettings } from "../../shared/types";
import type { ClientCarListing } from "../api";
import {
  cleanGitHubToken,
  hasDirectGitHubCloudToken,
  MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES,
  pollGitHubCloudPresenterJobToCompletion,
  readPendingGitHubCloudJobs,
  resolveGitHubCloudRepo,
  submitAndPollGitHubCloudPresenterRender,
  untrackPendingGitHubCloudJob,
} from "../github-cloud-render-client";
import {
  startIosBackgroundRenderKeepAlive,
  type BackgroundKeepAliveSession,
} from "../ios-background-keepalive";
import {
  alignPresenterCuesWithNeuralCtc,
  extractPresenterAudioWaveform,
  renderPresenterVideo,
  transcribePresenterVideo,
  uploadAndDiagnosePresenterVideo,
  type PresenterRenderResult,
} from "../presenter-video-client";
import { downloadMediaSafely } from "../video-download";
import { CapCutClassicBanner, useStudioUiMode } from "./CapCutEditorShell";
import {
  OverlayLayoutControls,
  StageOverlayDragLayer,
  type StageDragHandleItem,
} from "./OverlayLayoutControls";
import { PresenterCapCutStudio } from "./PresenterCapCutStudio";
import { SubtitleTimelineEditor } from "./SubtitleTimelineEditor";
import {
  DEFAULT_PRESENTER_OVERLAY_LAYOUT,
  isDefaultOverlayLayout,
  normalizeVideoOverlayLayout,
  resolvePresenterOverlayLayout,
  type VideoOverlayLayoutConfig,
} from "../../shared/video-overlay-layout";

interface PresenterVideoViewProps {
  selectedCar: ClientCarListing | null;
  inventory: ClientCarListing[];
  settings: StudioSettings | null;
  onSaveSettings?: (patch: Partial<StudioSettings>) => Promise<void> | void;
  onJobCompleted: (job: RenderedVideoJob) => void;
  onNotify?: (msg: string) => void;
}

function fmtSec(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = Math.floor(safe / 60);
  const s = (safe % 60).toFixed(1).padStart(4, "0");
  return `${m}:${s}`;
}

function detectInitialRuntimeMode(): "node_server" | "static_cloud" {
  if (typeof window === "undefined") return "node_server";
  const host = window.location.hostname || "";
  if (host.endsWith(".github.io") || window.location.protocol === "file:") {
    return "static_cloud";
  }
  return "node_server";
}

const BufferedSecInput: React.FC<{
  value: number;
  step?: string;
  min?: string;
  className?: string;
  disabled?: boolean;
  onCommit: (val: number) => void;
}> = ({ value, step = "0.05", min = "0", className, disabled, onCommit }) => {
  const [draft, setDraft] = useState(() => String(Number(value.toFixed(2))));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(String(Number(value.toFixed(2))));
    }
  }, [value]);

  const commitDraft = () => {
    const trimmed = draft.trim();
    if (trimmed !== "") {
      const parsed = Number(trimmed.replace(",", "."));
      if (Number.isFinite(parsed) && parsed >= 0) {
        onCommit(parsed);
        setDraft(String(Number(parsed.toFixed(2))));
        return;
      }
    }
    setDraft(String(Number(value.toFixed(2))));
  };

  return (
    <input
      type="number"
      step={step}
      min={min}
      className={className}
      disabled={disabled}
      value={draft}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const inputType = (e.nativeEvent as InputEvent | undefined)?.inputType;
        if (!inputType && raw.trim() !== "") {
          const parsed = Number(raw.replace(",", "."));
          if (Number.isFinite(parsed) && parsed >= 0) {
            onCommit(parsed);
          }
        }
      }}
      onBlur={() => {
        focusedRef.current = false;
        commitDraft();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          focusedRef.current = false;
          setDraft(String(Number(value.toFixed(2))));
          e.currentTarget.blur();
        }
      }}
    />
  );
};

export const PresenterVideoView: React.FC<PresenterVideoViewProps> = ({
  selectedCar,
  inventory,
  settings,
  onSaveSettings,
  onJobCompleted,
  onNotify,
}) => {
  const [uiMode, setUiMode] = useStudioUiMode();
  const [runtimeMode, setRuntimeMode] = useState<"node_server" | "static_cloud">(
    detectInitialRuntimeMode,
  );
  const [renderLocation, setRenderLocation] = useState<"cloud_24_7" | "local_device">(
    "cloud_24_7",
  );
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [filename, setFilename] = useState<string>("");
  const [sourceUrl, setSourceUrl] = useState<string>("");
  const [diagnostics, setDiagnostics] = useState<PresenterVideoDiagnostics | null>(null);

  const [options, setOptions] = useState<PresenterEditOptions>(() => ({
    ...DEFAULT_PRESENTER_EDIT_OPTIONS,
    carTitle: selectedCar?.title || "",
    carPriceText: selectedCar?.priceText || "",
  }));

  const [cues, setCues] = useState<PresenterSubtitleCue[]>([]);
  const [selectedCueId, setSelectedCueId] = useState<string | null>(null);
  const [waveformPeaks, setWaveformPeaks] = useState<number[]>([]);
  const [cueUndoStack, setCueUndoStack] = useState<PresenterSubtitleCue[][]>([]);
  const [cueRedoStack, setCueRedoStack] = useState<PresenterSubtitleCue[][]>([]);
  const [callouts, setCallouts] = useState<PresenterCallout[]>([]);
  const [syncOffsetSec, setSyncOffsetSec] = useState<number>(0);
  const [cuesNeuralAligned, setCuesNeuralAligned] = useState<boolean>(false);
  const [hasManualTimingEdits, setHasManualTimingEdits] = useState<boolean>(false);
  const [aligningNeural, setAligningNeural] = useState<boolean>(false);
  const [alignStatus, setAlignStatus] = useState<string>("");
  const [showSafeZoneGuide, setShowSafeZoneGuide] = useState(false);
  const [classicDragLayoutMode, setClassicDragLayoutMode] = useState(false);
  const updatePresenterOverlayLayout = useCallback((patch: Partial<VideoOverlayLayoutConfig>) => {
    setOptions((prev) => {
      const merged = normalizeVideoOverlayLayout(
        { ...(prev.overlayLayout || {}), ...patch },
        DEFAULT_PRESENTER_OVERLAY_LAYOUT,
      );
      const enableBadge =
        patch.titlePlacement !== undefined ||
        patch.titleYPct !== undefined ||
        patch.titleOffsetXPct !== undefined;
      return {
        ...prev,
        ...(enableBadge && !prev.showTopBrandBadge ? { showTopBrandBadge: true } : {}),
        overlayLayout: merged,
      };
    });
  }, []);
  const activeSessionIdRef = useRef<string | null>(null);
  const cuesMutationSeqRef = useRef<number>(0);
  const cueUndoStackRef = useRef<PresenterSubtitleCue[][]>([]);
  const cueRedoStackRef = useRef<PresenterSubtitleCue[][]>([]);
  cueUndoStackRef.current = cueUndoStack;
  cueRedoStackRef.current = cueRedoStack;
  const isLowRamMobile = useMemo(() => isLowMemoryMobileBrowser(), []);

  const [uploading, setUploading] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeStatus, setTranscribeStatus] = useState("");
  const [transcribeModel, setTranscribeModel] = useState<string>("");
  const [rendering, setRendering] = useState(false);
  const [renderProgress, setRenderProgress] = useState(0);
  const [renderStage, setRenderStage] = useState("");
  const [renderResult, setRenderResult] = useState<PresenterRenderResult | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [inlineGeminiKey, setInlineGeminiKey] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const [showInlineKeyBox, setShowInlineKeyBox] = useState(false);
  const [activeCloudJob, setActiveCloudJob] = useState<{
    jobId: string;
    title: string;
    progress: number;
    stage: string;
    detached: boolean;
  } | null>(null);
  const [canPip, setCanPip] = useState(false);
  const [pipActive, setPipActive] = useState(false);

  // Live video + kinetic canvas preview state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const srtInputRef = useRef<HTMLInputElement | null>(null);
  const keepAliveRef = useRef<BackgroundKeepAliveSession | null>(null);
  const renderAbortRef = useRef<AbortController | null>(null);
  const cloudReconnectAbortRef = useRef<AbortController | null>(null);
  const activeCloudJobIdRef = useRef<string | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const transcribeGenRef = useRef<number>(0);
  const windowScrubReleaseCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      transcribeGenRef.current += 1;
      windowScrubReleaseCleanupRef.current?.();
      windowScrubReleaseCleanupRef.current = null;
    };
  }, []);

  // Authoritative scrub/seek playhead & iOS Safari AVPlayer sync refs
  const displayTimeRef = useRef<number>(0);
  const pendingSeekSecRef = useRef<number | null>(null);
  const lastIssuedSeekTargetRef = useRef<number>(-1);
  const lastSeekIssuedMsRef = useRef<number>(0);
  const isScrubbingRef = useRef<boolean>(false);
  const wasPlayingBeforeScrubRef = useRef<boolean>(false);
  const isPlayingRef = useRef<boolean>(false);
  const isPrimingVideoRef = useRef<boolean>(false);
  const hasPrimedVideoRef = useRef<boolean>(false);
  const hasStaleZeroRetriedRef = useRef<boolean>(false);
  const videoDurationRef = useRef<number>(0);
  const rvfcTimeRef = useRef<number | null>(null);
  const rvfcWallMsRef = useRef<number>(0);
  const lastUiTimeSyncMsRef = useRef<number>(0);
  const lastNativeRangeInputMsRef = useRef<number>(0);
  const lastDrawnKeyRef = useRef<string>("");
  const overlayConfigVersionRef = useRef<number>(0);
  const prevBlobSourceUrlRef = useRef<string>("");

  // Live snapshot refs so synchronous scrub/seek redraws never read stale React closures
  const cuesRef = useRef<PresenterSubtitleCue[]>(cues);
  const calloutsRef = useRef<PresenterCallout[]>(callouts);
  const optionsRef = useRef<PresenterEditOptions>(options);
  const showSafeZoneGuideRef = useRef<boolean>(showSafeZoneGuide);
  cuesRef.current = cues;
  calloutsRef.current = callouts;
  optionsRef.current = options;
  showSafeZoneGuideRef.current = showSafeZoneGuide;

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [videoDurationSec, setVideoDurationSec] = useState<number>(0);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    const prev = prevBlobSourceUrlRef.current;
    if (prev && prev !== sourceUrl && prev.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(prev);
      } catch {}
    }
    prevBlobSourceUrlRef.current = sourceUrl.startsWith("blob:") ? sourceUrl : "";
  }, [sourceUrl]);

  const prevRenderResultRef = useRef<PresenterRenderResult | null>(null);

  const revokeRenderResultBlobUrls = (res: PresenterRenderResult | null) => {
    if (!res) return;
    if (res.srtUrl && res.srtUrl.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(res.srtUrl);
      } catch {}
    }
    if (
      res.videoUrl &&
      res.videoUrl.startsWith("blob:") &&
      res.videoUrl !== res.renderedJob?.videoUrl
    ) {
      try {
        URL.revokeObjectURL(res.videoUrl);
      } catch {}
    }
    if (
      res.coverUrl &&
      res.coverUrl.startsWith("blob:") &&
      res.coverUrl !== res.renderedJob?.coverUrl
    ) {
      try {
        URL.revokeObjectURL(res.coverUrl);
      } catch {}
    }
  };

  useEffect(() => {
    const prev = prevRenderResultRef.current;
    if (prev && prev !== renderResult) {
      revokeRenderResultBlobUrls(prev);
    }
    prevRenderResultRef.current = renderResult;
  }, [renderResult]);

  useEffect(() => {
    return () => {
      renderAbortRef.current?.abort();
      cloudReconnectAbortRef.current?.abort();
      keepAliveRef.current?.release();
      keepAliveRef.current = null;
      revokeRenderResultBlobUrls(prevRenderResultRef.current);
      prevRenderResultRef.current = null;
      if (prevBlobSourceUrlRef.current.startsWith("blob:")) {
        try {
          URL.revokeObjectURL(prevBlobSourceUrlRef.current);
        } catch {}
        prevBlobSourceUrlRef.current = "";
      }
    };
  }, []);

  const hasDirectGhToken = useMemo(() => hasDirectGitHubCloudToken(settings), [settings]);
  const effectiveGhToken = useMemo(
    () => cleanGitHubToken(settings?.githubCloudRenderToken),
    [settings?.githubCloudRenderToken],
  );

  // Auto-reconnect to any in-flight 24/7 Cloud Presenter render when Safari reopens or returns from background!
  useEffect(() => {
    const resumePendingCloudJob = () => {
      const pendingList = readPendingGitHubCloudJobs().filter(
        (j) => j.kind === "presenter_video",
      );
      const latest = pendingList[0];
      if (!latest) return;
      if (activeCloudJobIdRef.current === latest.jobId) return;

      activeCloudJobIdRef.current = latest.jobId;
      cloudReconnectAbortRef.current?.abort();
      const ctrl = new AbortController();
      cloudReconnectAbortRef.current = ctrl;

      setActiveCloudJob({
        jobId: latest.jobId,
        title: latest.title || "IS AUTO Презентация",
        progress: 24,
        stage:
          "☁️ Свързвам се с активния 24/7 облачен рендер (продължава на сървъра независимо от телефона)...",
        detached: true,
      });

      const repo = latest.repo || resolveGitHubCloudRepo(settings);
      void pollGitHubCloudPresenterJobToCompletion({
        repo,
        token: effectiveGhToken || undefined,
        jobId: latest.jobId,
        abortSignal: ctrl.signal,
        onProgress: (pct, stage) => {
          setActiveCloudJob((prev) =>
            prev && prev.jobId === latest.jobId
              ? { ...prev, progress: pct, stage, detached: true }
              : prev,
          );
        },
      })
        .then((completed) => {
          if (activeCloudJobIdRef.current === latest.jobId) {
            activeCloudJobIdRef.current = null;
          }
          setActiveCloudJob(null);
          setRenderResult(completed.result);
          onJobCompleted(completed.job);
          onNotify?.(
            `🎉 24/7 Облачният рендер завърши! ${completed.result.qaReport ? `${completed.result.qaReport.resolution} @ ${completed.result.qaReport.fps} FPS • QA ${completed.result.qaReport.score}/100` : "Готово 1080p MP4"} — можеш да го изтеглиш веднага!`,
          );
        })
        .catch((err: any) => {
          if (activeCloudJobIdRef.current === latest.jobId) {
            activeCloudJobIdRef.current = null;
          }
          if (err?.message === "RENDER_ABORTED" || ctrl.signal.aborted) return;
          setActiveCloudJob(null);
          if (err?.message !== "CLOUD_RENDER_POLL_TIMEOUT") {
            setErrorMsg(err?.message || "Грешка при 24/7 облачния рендер.");
          }
        });
    };

    resumePendingCloudJob();

    const onVis = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        resumePendingCloudJob();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      cloudReconnectAbortRef.current?.abort();
      activeCloudJobIdRef.current = null;
    };
  }, [effectiveGhToken, settings?.githubCloudRenderRepo]);

  const cleanLocalGeminiKey = useMemo(
    () => sanitizeGeminiApiKey(inlineGeminiKey) || sanitizeGeminiApiKey(settings?.geminiApiKey),
    [inlineGeminiKey, settings?.geminiApiKey],
  );
  const hasUsableGeminiKey = useMemo(
    () =>
      Boolean(cleanLocalGeminiKey) ||
      (runtimeMode === "node_server" && Boolean(settings?.hasGeminiApiKey)),
    [cleanLocalGeminiKey, runtimeMode, settings?.hasGeminiApiKey],
  );

  // Sync car title/price if user switches linked car and hasn't typed custom values
  const handleSelectLinkedCar = (carId: string) => {
    const car = inventory.find((c) => c.id === carId) || null;
    setOptions((prev) => ({
      ...prev,
      carTitle: car ? car.title : "",
      carPriceText: car ? car.priceText : "",
    }));
  };

  // Re-evaluate diagnostics whenever target aspectRatio changes
  const activeDiagnostics = useMemo(() => {
    if (!diagnostics) return null;
    return evaluatePresenterDiagnostics(diagnostics, options.aspectRatio);
  }, [diagnostics, options.aspectRatio]);

  const effectiveEdits = useMemo(
    () => resolveEffectivePresenterEdits(activeDiagnostics, options, cues.length),
    [activeDiagnostics, options, cues.length],
  );

  const outputSpec = useMemo(
    () => resolvePresenterOutputSpec(options, activeDiagnostics?.durationSec ?? 30),
    [options, activeDiagnostics?.durationSec],
  );

  const effectiveDurationSec = Math.max(
    0.1,
    videoDurationSec > 0.1 ? videoDurationSec : (activeDiagnostics?.durationSec ?? 0.1),
  );

  const getEffectiveDurationSec = useCallback((): number => {
    const vid = videoRef.current;
    const vidDur = vid && Number.isFinite(vid.duration) && vid.duration > 0.1 ? vid.duration : 0;
    if (vidDur > 0) return vidDur;
    if (videoDurationRef.current > 0.1) return videoDurationRef.current;
    return Math.max(0.1, activeDiagnostics?.durationSec ?? 0.1);
  }, [activeDiagnostics?.durationSec]);

  const getAuthoritativePreviewTimeSec = useCallback((): number => {
    const vid = videoRef.current;
    if (!vid) return displayTimeRef.current;
    return resolvePresenterPreviewTimeSec({
      videoCurrentTime: vid.currentTime,
      videoPaused: vid.paused,
      videoSeeking: vid.seeking,
      videoReadyState: vid.readyState,
      isScrubbing: isScrubbingRef.current,
      displayTimeSec: displayTimeRef.current,
      pendingSeekSec: pendingSeekSecRef.current,
      rvfcMediaTimeSec: rvfcTimeRef.current,
      rvfcAgeMs: rvfcWallMsRef.current > 0 ? performance.now() - rvfcWallMsRef.current : Infinity,
    });
  }, []);

  const drawOverlayAtTime = useCallback(
    (timeSec: number, opts?: { force?: boolean; previewWhenPaused?: boolean }) => {
      const canvas = overlayCanvasRef.current;
      if (!canvas) return;
      const vid = videoRef.current;
      const optionsNow = optionsRef.current;
      const cuesNow = cuesRef.current;
      const calloutsNow = calloutsRef.current;
      const showGuideNow = showSafeZoneGuideRef.current;

      const targetW = optionsNow.aspectRatio === "16:9" ? 960 : 540;
      const targetH = optionsNow.aspectRatio === "16:9" ? 540 : 960;
      let resized = false;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
        resized = true;
      }

      const safeT = Number.isFinite(timeSec) ? Math.max(0, timeSec) : 0;
      const previewFallback =
        opts?.previewWhenPaused ?? (!isScrubbingRef.current && (vid ? vid.paused : true));

      const effectivePreviewCues: ReadonlyArray<PresenterSubtitleCue> =
        cuesNow.length > 0
          ? cuesNow
          : optionsNow.subtitlesEnabled &&
              previewFallback &&
              !isDefaultOverlayLayout(optionsNow.overlayLayout, DEFAULT_PRESENTER_OVERLAY_LAYOUT)
            ? [
                {
                  id: "__layout_preview__",
                  startSec: 0,
                  endSec: 99999,
                  text: "ПОЗИЦИЯ НА СУБТИТРИТЕ",
                  words: [
                    { text: "ПОЗИЦИЯ", startSec: 0, endSec: 0.5, isHighlight: true },
                    { text: "НА", startSec: 0.5, endSec: 0.8 },
                    { text: "СУБТИТРИТЕ", startSec: 0.8, endSec: 1.4 },
                  ],
                },
              ]
            : cuesNow;

      const sel =
        optionsNow.subtitlesEnabled && effectivePreviewCues.length > 0
          ? selectActivePresenterCueAndWord(effectivePreviewCues, safeT, {
              previewFirstWhenPaused: previewFallback,
            })
          : null;
      let cuePopStep = 99;
      let wordPopStep = 99;
      if (sel && !sel.isPausedPreviewFallback) {
        const cueAge = Math.max(0, safeT - sel.cue.startSec);
        cuePopStep = cueAge < 0.095 ? Math.round(cueAge * 60) : 99;
        const activeWord = sel.cue.words[sel.activeWordIndex];
        if (activeWord) {
          const wAge = Math.max(0, safeT - activeWord.startSec);
          wordPopStep = wAge < 0.12 ? Math.round(wAge * 60) : 99;
        }
      }
      const calloutIdx = calloutsNow.findIndex(
        (c) => safeT >= c.startSec && safeT <= c.endSec && c.text.trim().length > 0,
      );
      let calloutStep = 99;
      if (calloutIdx !== -1) {
        const coAge = Math.max(0, safeT - calloutsNow[calloutIdx].startSec);
        calloutStep = coAge < 0.17 ? Math.round(coAge * 60) : 99;
      }

      const drawKey = `${overlayConfigVersionRef.current}|${targetW}x${targetH}|${sel ? sel.cueIndex : -1}:${sel ? sel.activeWordIndex : -1}:${sel?.isPausedPreviewFallback ? 1 : 0}:${cuePopStep}:${wordPopStep}|${calloutIdx}:${calloutStep}|${showGuideNow ? 1 : 0}`;
      if (!opts?.force && !resized && drawKey === lastDrawnKeyRef.current) {
        return;
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      try {
        ctx.clearRect(0, 0, targetW, targetH);
        drawPresenterOverlayFrame({
          ctx: ctx as any,
          width: targetW,
          height: targetH,
          timeSec: safeT,
          cues: effectivePreviewCues,
          callouts: calloutsNow,
          options: optionsNow,
          showSafeZoneGuide: showGuideNow,
          previewFirstWhenPaused: previewFallback,
        });
        lastDrawnKeyRef.current = drawKey;
      } catch {
        // Keep preview loop alive even if a transient canvas error occurs
      }
    },
    [],
  );

  const flushVideoSeek = useCallback(
    (targetSec: number, opts?: { fast?: boolean; force?: boolean }) => {
      const vid = videoRef.current;
      if (!vid) return;
      const dur = getEffectiveDurationSec();
      const maxSeekable = Math.max(0, dur - 0.02);
      const clamped = Math.max(0, Math.min(maxSeekable, Number.isFinite(targetSec) ? targetSec : 0));
      pendingSeekSecRef.current = clamped;

      if (vid.readyState < 1) {
        if (vid.networkState === HTMLMediaElement.NETWORK_EMPTY) {
          try {
            vid.load();
          } catch {}
        }
        return;
      }

      const now = performance.now();
      // While iOS Safari AVPlayer has an active hardware seek in flight, coalesce instead of cancelling it!
      if (!opts?.force && vid.seeking && now - lastSeekIssuedMsRef.current < 450) {
        return;
      }

      lastSeekIssuedMsRef.current = now;
      lastIssuedSeekTargetRef.current = clamped;
      try {
        const anyVid = vid as HTMLVideoElement & { fastSeek?: (time: number) => void };
        if (opts?.fast && typeof anyVid.fastSeek === "function" && Math.abs(vid.currentTime - clamped) > 0.25) {
          anyVid.fastSeek(clamped);
        } else {
          vid.currentTime = clamped;
        }
      } catch {
        try {
          vid.currentTime = clamped;
        } catch {}
      }
    },
    [getEffectiveDurationSec],
  );

  const primeVideoForIosSeeking = useCallback(
    (vid: HTMLVideoElement) => {
      if (hasPrimedVideoRef.current || isPrimingVideoRef.current || vid.readyState >= 2 || !vid.paused) {
        return;
      }
      hasPrimedVideoRef.current = true;
      isPrimingVideoRef.current = true;
      const prevMuted = vid.muted;
      try {
        vid.muted = true;
        const p = vid.play();
        if (p && typeof p.then === "function") {
          void p
            .then(() => {
              if (!isPlayingRef.current) {
                try {
                  vid.pause();
                } catch {}
              }
              vid.muted = prevMuted;
              isPrimingVideoRef.current = false;
              if (pendingSeekSecRef.current !== null) {
                flushVideoSeek(pendingSeekSecRef.current, {
                  fast: isScrubbingRef.current,
                  force: true,
                });
              }
            })
            .catch(() => {
              vid.muted = prevMuted;
              isPrimingVideoRef.current = false;
            });
        } else {
          vid.muted = prevMuted;
          isPrimingVideoRef.current = false;
        }
      } catch {
        vid.muted = prevMuted;
        isPrimingVideoRef.current = false;
      }
    },
    [flushVideoSeek],
  );

  const seekTo = useCallback(
    (sec: number, opts?: { fromScrub?: boolean }) => {
      const dur = getEffectiveDurationSec();
      const target = Math.max(0, Math.min(dur, Number.isFinite(sec) ? sec : 0));
      displayTimeRef.current = target;
      pendingSeekSecRef.current = target;
      hasStaleZeroRetriedRef.current = false;
      rvfcTimeRef.current = null;
      lastUiTimeSyncMsRef.current = performance.now();
      setCurrentTime(target);
      // Immediately repaint subtitle canvas at the exact target second (0ms lag on iOS Safari!)
      drawOverlayAtTime(target, {
        force: true,
        previewWhenPaused: !opts?.fromScrub && (videoRef.current ? videoRef.current.paused : true),
      });
      flushVideoSeek(target, { fast: Boolean(opts?.fromScrub) });
    },
    [drawOverlayAtTime, flushVideoSeek, getEffectiveDurationSec],
  );

  const finishScrub = useCallback(() => {
    if (!isScrubbingRef.current) return;
    isScrubbingRef.current = false;
    const target = displayTimeRef.current;
    const vid = videoRef.current;
    const shouldResume = wasPlayingBeforeScrubRef.current;
    wasPlayingBeforeScrubRef.current = false;

    if (vid && (Math.abs(vid.currentTime - target) > 0.04 || vid.seeking || pendingSeekSecRef.current !== null)) {
      flushVideoSeek(target, { fast: false, force: true });
    }
    drawOverlayAtTime(target, {
      force: true,
      previewWhenPaused: !shouldResume && (vid ? vid.paused : true),
    });
    if (shouldResume && vid && vid.paused) {
      void vid.play().catch(() => {});
    }
  }, [drawOverlayAtTime, flushVideoSeek]);

  const handleTimelineSeek = useCallback(
    (sec: number, opts?: { fromScrub?: boolean }) => {
      if (opts?.fromScrub && !isScrubbingRef.current) {
        const vid = videoRef.current;
        isScrubbingRef.current = true;
        wasPlayingBeforeScrubRef.current = Boolean(vid && !vid.paused);
        if (vid && !vid.paused) {
          try {
            vid.pause();
          } catch {}
        }
        if (vid && vid.readyState < 2) {
          primeVideoForIosSeeking(vid);
        }
      }
      seekTo(sec, opts);
    },
    [primeVideoForIosSeeking, seekTo],
  );

  const handleScrubStart = useCallback(
    (clientX?: number, inputEl?: HTMLInputElement | null) => {
      const vid = videoRef.current;
      if (!isScrubbingRef.current) {
        isScrubbingRef.current = true;
        wasPlayingBeforeScrubRef.current = Boolean(vid && !vid.paused);
        if (vid && !vid.paused) {
          try {
            vid.pause();
          } catch {}
        }
        // Always release scrub even if finger/pointer lifts outside the range slider on iPhone
        windowScrubReleaseCleanupRef.current?.();
        const onWindowRelease = () => {
          windowScrubReleaseCleanupRef.current?.();
          windowScrubReleaseCleanupRef.current = null;
          finishScrub();
        };
        windowScrubReleaseCleanupRef.current = () => {
          window.removeEventListener("pointerup", onWindowRelease);
          window.removeEventListener("pointercancel", onWindowRelease);
          window.removeEventListener("touchend", onWindowRelease);
          window.removeEventListener("touchcancel", onWindowRelease);
        };
        window.addEventListener("pointerup", onWindowRelease, { once: true });
        window.addEventListener("pointercancel", onWindowRelease, { once: true });
        window.addEventListener("touchend", onWindowRelease, { once: true });
        window.addEventListener("touchcancel", onWindowRelease, { once: true });
      }
      if (vid && vid.readyState < 2) {
        primeVideoForIosSeeking(vid);
      }
      // On iOS Safari, tapping directly on the range track away from the thumb can be ignored natively;
      // detect far track taps and jump immediately while preserving smooth native drag when grabbing the thumb!
      if (typeof clientX === "number" && inputEl) {
        const rect = inputEl.getBoundingClientRect();
        if (rect.width > 12) {
          const dur = getEffectiveDurationSec();
          const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
          const tappedSec = ratio * dur;
          if (Math.abs(tappedSec - displayTimeRef.current) > dur * 0.04) {
            seekTo(tappedSec, { fromScrub: true });
          }
        }
      }
    },
    [finishScrub, getEffectiveDurationSec, primeVideoForIosSeeking, seekTo],
  );

  const handleScrubTrackMove = useCallback(
    (clientX: number, inputEl: HTMLInputElement | null) => {
      if (!isScrubbingRef.current || !inputEl) return;
      // When native `<input type="range">` input events are firing cleanly, let them drive exact value
      if (performance.now() - lastNativeRangeInputMsRef.current < 45) return;
      const rect = inputEl.getBoundingClientRect();
      if (rect.width <= 12) return;
      const dur = getEffectiveDurationSec();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      seekTo(ratio * dur, { fromScrub: true });
    },
    [getEffectiveDurationSec, seekTo],
  );

  const togglePlay = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    isScrubbingRef.current = false;
    wasPlayingBeforeScrubRef.current = false;
    if (vid.paused) {
      const desired = displayTimeRef.current;
      if (desired > 0.05 && Math.abs(vid.currentTime - desired) > 0.12 && vid.readyState >= 1) {
        try {
          vid.currentTime = Math.min(Math.max(0, getEffectiveDurationSec() - 0.02), desired);
        } catch {}
      }
      pendingSeekSecRef.current = null;
      void vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  }, [getEffectiveDurationSec]);

  // Repaint overlay immediately whenever subtitles, styles, callouts, aspect ratio, or safe-zone toggle changes
  useEffect(() => {
    overlayConfigVersionRef.current += 1;
    lastDrawnKeyRef.current = "";
    if (sourceUrl && !rendering) {
      drawOverlayAtTime(getAuthoritativePreviewTimeSec(), { force: true });
    }
  }, [sourceUrl, cues, callouts, options, showSafeZoneGuide, rendering, uiMode, drawOverlayAtTime, getAuthoritativePreviewTimeSec]);

  // Video element lifecycle (iOS Safari load/seek recovery, rVFC frame-lock, and 60fps overlay loop)
  useEffect(() => {
    if (!sourceUrl || rendering) return;
    const vid = videoRef.current;
    if (!vid) return;

    let rafId = 0;
    let rvfcCancelled = false;
    let rvfcHandleId = 0;
    const anyVid = vid as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    };

    const syncMetadataAndPendingSeek = () => {
      if (Number.isFinite(vid.duration) && vid.duration > 0.1) {
        videoDurationRef.current = vid.duration;
        setVideoDurationSec(vid.duration);
      }
      if (pendingSeekSecRef.current !== null && vid.readyState >= 1) {
        flushVideoSeek(pendingSeekSecRef.current, { fast: isScrubbingRef.current, force: true });
      }
      drawOverlayAtTime(getAuthoritativePreviewTimeSec(), { force: true });
    };

    const onSeeked = () => {
      const pending = pendingSeekSecRef.current;
      if (pending !== null) {
        // Retry once if iOS Safari fired a stale `seeked` at 0.0s when targeting > 0.5s
        if (!hasStaleZeroRetriedRef.current && pending > 0.5 && vid.currentTime < 0.15) {
          hasStaleZeroRetriedRef.current = true;
          flushVideoSeek(pending, { fast: false, force: true });
          drawOverlayAtTime(pending, { force: true });
          return;
        }
        // If user dragged further while previous seek was in flight, flush the newer target now!
        if (Math.abs(pending - lastIssuedSeekTargetRef.current) > 0.06) {
          flushVideoSeek(pending, { fast: isScrubbingRef.current, force: true });
          drawOverlayAtTime(pending, { force: true });
          return;
        }
        pendingSeekSecRef.current = null;
        if (!isScrubbingRef.current) {
          const landed = Number.isFinite(vid.currentTime) ? vid.currentTime : pending;
          // Accept landed frame if close to target; otherwise preserve target if Safari silently stayed at 0
          if (Math.abs(landed - pending) <= 0.6 || pending <= 0.35) {
            displayTimeRef.current = landed;
            setCurrentTime(landed);
          }
        }
      } else if (!isScrubbingRef.current && !isPrimingVideoRef.current) {
        const landed = Number.isFinite(vid.currentTime) ? vid.currentTime : 0;
        if (!(vid.paused && displayTimeRef.current > 0.35 && landed < 0.08)) {
          displayTimeRef.current = landed;
          setCurrentTime(landed);
        }
      }
      drawOverlayAtTime(getAuthoritativePreviewTimeSec(), { force: true });
    };

    const onTimeUpdate = () => {
      if (
        !shouldAcceptPresenterVideoTimeUpdate({
          videoCurrentTime: vid.currentTime,
          videoPaused: vid.paused,
          videoSeeking: vid.seeking,
          isScrubbing: isScrubbingRef.current,
          isPriming: isPrimingVideoRef.current,
          pendingSeekSec: pendingSeekSecRef.current,
          displayTimeSec: displayTimeRef.current,
        })
      ) {
        return;
      }
      const t = Number.isFinite(vid.currentTime) ? Math.max(0, vid.currentTime) : 0;
      displayTimeRef.current = t;
      lastUiTimeSyncMsRef.current = performance.now();
      setCurrentTime(t);
      drawOverlayAtTime(t);
    };

    const onPlay = () => {
      if (isPrimingVideoRef.current) return;
      isPlayingRef.current = true;
      setIsPlaying(true);
    };

    const onPause = () => {
      if (isPrimingVideoRef.current) return;
      isPlayingRef.current = false;
      setIsPlaying(false);
      if (!isScrubbingRef.current && pendingSeekSecRef.current === null) {
        const t = getAuthoritativePreviewTimeSec();
        displayTimeRef.current = t;
        setCurrentTime(t);
        drawOverlayAtTime(t, { force: true });
      }
    };

    const onEnded = () => {
      if (isPrimingVideoRef.current) return;
      isPlayingRef.current = false;
      setIsPlaying(false);
      const t = getEffectiveDurationSec();
      displayTimeRef.current = t;
      setCurrentTime(t);
      drawOverlayAtTime(t, { force: true });
    };

    vid.addEventListener("loadedmetadata", syncMetadataAndPendingSeek);
    vid.addEventListener("loadeddata", syncMetadataAndPendingSeek);
    vid.addEventListener("canplay", syncMetadataAndPendingSeek);
    vid.addEventListener("seeked", onSeeked);
    vid.addEventListener("timeupdate", onTimeUpdate);
    vid.addEventListener("play", onPlay);
    vid.addEventListener("pause", onPause);
    vid.addEventListener("ended", onEnded);

    if (vid.readyState === 0) {
      try {
        vid.load();
      } catch {}
    } else {
      syncMetadataAndPendingSeek();
    }

    if (typeof anyVid.requestVideoFrameCallback === "function") {
      const onRvfcFrame = (nowMs: number, meta: { mediaTime: number }) => {
        if (rvfcCancelled) return;
        rvfcTimeRef.current = meta.mediaTime;
        rvfcWallMsRef.current = nowMs;
        if (!isScrubbingRef.current && pendingSeekSecRef.current === null && !vid.paused) {
          displayTimeRef.current = meta.mediaTime;
          drawOverlayAtTime(meta.mediaTime);
        }
        try {
          rvfcHandleId = anyVid.requestVideoFrameCallback!(onRvfcFrame);
        } catch {}
      };
      try {
        rvfcHandleId = anyVid.requestVideoFrameCallback(onRvfcFrame);
      } catch {}
    }

    const renderLoop = (nowMs: number) => {
      try {
        const isVisible = (overlayCanvasRef.current?.getClientRects().length ?? 0) > 0;
        if (!isVisible) {
          if (!vid.paused) {
            try {
              vid.pause();
            } catch {}
          }
        } else {
          const t = getAuthoritativePreviewTimeSec();
          if (!isScrubbingRef.current && pendingSeekSecRef.current === null && !vid.paused) {
            displayTimeRef.current = t;
            if (nowMs - lastUiTimeSyncMsRef.current >= 65) {
              lastUiTimeSyncMsRef.current = nowMs;
              setCurrentTime(t);
            }
          }
          if (!vid.paused || isScrubbingRef.current || pendingSeekSecRef.current !== null) {
            drawOverlayAtTime(t);
          }
        }
      } catch {
        // Never allow an exception to terminate the preview rAF loop
      }
      rafId = requestAnimationFrame(renderLoop);
    };
    rafId = requestAnimationFrame(renderLoop);

    return () => {
      rvfcCancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (rvfcHandleId) {
        try {
          anyVid.cancelVideoFrameCallback?.(rvfcHandleId);
        } catch {}
      }
      vid.removeEventListener("loadedmetadata", syncMetadataAndPendingSeek);
      vid.removeEventListener("loadeddata", syncMetadataAndPendingSeek);
      vid.removeEventListener("canplay", syncMetadataAndPendingSeek);
      vid.removeEventListener("seeked", onSeeked);
      vid.removeEventListener("timeupdate", onTimeUpdate);
      vid.removeEventListener("play", onPlay);
      vid.removeEventListener("pause", onPause);
      vid.removeEventListener("ended", onEnded);
    };
  }, [
    sourceUrl,
    rendering,
    uiMode,
    drawOverlayAtTime,
    flushVideoSeek,
    getAuthoritativePreviewTimeSec,
    getEffectiveDurationSec,
  ]);

  const runTranscriptionForSession = async (args: {
    mode: "node_server" | "static_cloud";
    sid: string;
    file: File | null;
    durationSec: number;
    overrideApiKey?: string;
    carTitle?: string;
    carPriceText?: string;
    maxWordsPerCue?: number;
    guardMutationSeq?: number;
  }): Promise<{
    cues: PresenterSubtitleCue[];
    callouts: PresenterCallout[];
    engineSoundRanges: Array<{ startSec: number; endSec: number }>;
    modelUsed: string;
    neuralAligned?: boolean;
  }> => {
    const myGen = ++transcribeGenRef.current;
    const isStillCurrent = () =>
      isMountedRef.current &&
      transcribeGenRef.current === myGen &&
      (!activeSessionIdRef.current || activeSessionIdRef.current === args.sid);

    setErrorMsg("");
    setTranscribing(true);
    setTranscribeStatus("🎧 Извличам аудио вълната за Neural CTC (ms) синхрон...");
    try {
      const res = await transcribePresenterVideo({
        mode: args.mode,
        sessionId: args.sid,
        file: args.file,
        durationSec: args.durationSec,
        geminiApiKey: sanitizeGeminiApiKey(args.overrideApiKey) || cleanLocalGeminiKey || undefined,
        carTitle: args.carTitle ?? options.carTitle,
        carPriceText: args.carPriceText ?? options.carPriceText,
        maxWordsPerCue: args.maxWordsPerCue ?? options.maxWordsPerCue,
        onStatus: (msg) => {
          if (isStillCurrent()) setTranscribeStatus(msg);
        },
      });
      // Never overwrite manually imported .srt or user timeline edits if background auto-transcribe finished late
      if (
        !isStillCurrent() ||
        (typeof args.guardMutationSeq === "number" &&
          cuesMutationSeqRef.current !== args.guardMutationSeq)
      ) {
        return res;
      }
      setCues(res.cues);
      setSelectedCueId(res.cues[0]?.id ?? null);
      setCueUndoStack([]);
      setCueRedoStack([]);
      setSyncOffsetSec(0);
      setCuesNeuralAligned(Boolean(res.neuralAligned));
      setHasManualTimingEdits(false);
      if (res.callouts.length > 0) setCallouts(res.callouts);
      if (res.engineSoundRanges.length > 0) {
        setOptions((prev) => ({
          ...prev,
          protectedEngineRanges: res.engineSoundRanges,
        }));
      }
      setTranscribeModel(res.modelUsed);
      setShowInlineKeyBox(false);

      // Jump live preview to cue #1 when paused near 0:00 so subtitles are visibly showcased immediately
      if (res.cues.length > 0) {
        window.setTimeout(() => {
          if (!isStillCurrent()) return;
          const vid = videoRef.current;
          if (vid && vid.paused && !isScrubbingRef.current && displayTimeRef.current < 0.25) {
            const targetT = Math.min(
              Math.max(0, getEffectiveDurationSec()),
              res.cues[0].startSec + 0.06,
            );
            seekTo(targetT);
          }
        }, 60);
      }

      onNotify?.(
        `✨ Генерирани ${res.cues.length} синхронизирани БГ субтитри (${res.modelUsed}) + IS AUTO Речник.`,
      );
      return res;
    } catch (err: any) {
      if (isStillCurrent()) {
        const msg = err?.message || "Грешка при автоматичната транскрипция.";
        setErrorMsg(msg);
        if (/API|ключ|key/i.test(msg)) {
          setShowInlineKeyBox(true);
        }
      }
      throw err;
    } finally {
      if (isMountedRef.current && transcribeGenRef.current === myGen) {
        setTranscribing(false);
        setTranscribeStatus("");
      }
    }
  };

  const handleVideoFileChosen = async (file: File) => {
    setErrorMsg("");
    setRenderResult(null);
    setUploading(true);
    try {
      const res = await uploadAndDiagnosePresenterVideo(file, options.aspectRatio);
      displayTimeRef.current = 0;
      pendingSeekSecRef.current = null;
      lastIssuedSeekTargetRef.current = -1;
      isScrubbingRef.current = false;
      wasPlayingBeforeScrubRef.current = false;
      isPlayingRef.current = false;
      hasPrimedVideoRef.current = false;
      isPrimingVideoRef.current = false;
      hasStaleZeroRetriedRef.current = false;
      videoDurationRef.current = res.diagnostics.durationSec;
      rvfcTimeRef.current = null;
      rvfcWallMsRef.current = 0;
      lastDrawnKeyRef.current = "";
      activeSessionIdRef.current = res.sessionId;
      cuesMutationSeqRef.current += 1;
      const autoTranscribeSeq = cuesMutationSeqRef.current;

      setRuntimeMode(res.mode);
      setSessionId(res.sessionId);
      setSourceFile(file);
      setFilename(res.filename);
      setSourceUrl(res.sourceUrl);
      setDiagnostics(res.diagnostics);
      setVideoDurationSec(res.diagnostics.durationSec);
      setCues([]);
      setSelectedCueId(null);
      setCueUndoStack([]);
      setCueRedoStack([]);
      setWaveformPeaks(res.waveformPeaks ?? []);
      setSyncOffsetSec(0);
      setCuesNeuralAligned(false);
      setHasManualTimingEdits(false);
      setCallouts([]);
      setTranscribeModel("");
      setCurrentTime(0);
      setIsPlaying(false);
      // Auto-match aspect ratio to source portrait/landscape cleanly if user hasn't forced one
      setOptions((prev) => ({
        ...prev,
        aspectRatio: res.diagnostics.isPortrait ? "9:16" : prev.aspectRatio,
        protectedEngineRanges: [],
      }));

      // Extract lightweight audio waveform in the background when server-mode skipped browser audio decode
      if ((!res.waveformPeaks || res.waveformPeaks.length === 0) && res.diagnostics.hasAudio) {
        const targetSid = res.sessionId;
        void extractPresenterAudioWaveform(file, 480).then((peaks) => {
          if (activeSessionIdRef.current === targetSid && peaks.length > 0) {
            setWaveformPeaks(peaks);
          }
        });
      }

      onNotify?.(
        `✅ Видеото е диагностицирано (${res.diagnostics.displayWidth}×${res.diagnostics.displayHeight}, ${res.diagnostics.durationSec.toFixed(1)} сек.).`,
      );

      // Automatically generate Bulgarian subtitles right away if audio + Gemini key are available!
      const canAutoTranscribe =
        res.diagnostics.hasAudio &&
        (Boolean(cleanLocalGeminiKey) ||
          (res.mode === "node_server" && Boolean(settings?.hasGeminiApiKey)));
      if (canAutoTranscribe && options.subtitlesEnabled) {
        void runTranscriptionForSession({
          mode: res.mode,
          sid: res.sessionId,
          file,
          durationSec: res.diagnostics.durationSec,
          guardMutationSeq: autoTranscribeSeq,
        }).catch(() => {});
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Грешка при качване и диагностика на видеото.");
    } finally {
      setUploading(false);
    }
  };

  const handleAutoTranscribe = async () => {
    if (!sessionId || !activeDiagnostics) return;
    if (!hasUsableGeminiKey) {
      setShowInlineKeyBox(true);
      setErrorMsg(
        "За автоматични БГ субтитри въведи своя Gemini API ключ по-долу (или импортирай .srt файл / добави реплики ръчно).",
      );
      return;
    }
    try {
      await runTranscriptionForSession({
        mode: runtimeMode,
        sid: sessionId,
        file: sourceFile,
        durationSec: activeDiagnostics.durationSec,
      });
    } catch {
      // errorMsg already set
    }
  };

  const pushCueUndo = useCallback((snapshot: PresenterSubtitleCue[]) => {
    const nextUndo = [...cueUndoStackRef.current.slice(-34), snapshot];
    cueUndoStackRef.current = nextUndo;
    cueRedoStackRef.current = [];
    setCueUndoStack(nextUndo);
    setCueRedoStack([]);
  }, []);

  const handleUndoCues = useCallback(() => {
    const prevUndo = cueUndoStackRef.current;
    if (prevUndo.length === 0) return;
    const restored = prevUndo[prevUndo.length - 1];
    const nextUndo = prevUndo.slice(0, -1);
    const nextRedo = [...cueRedoStackRef.current.slice(-34), cuesRef.current];
    cueUndoStackRef.current = nextUndo;
    cueRedoStackRef.current = nextRedo;
    cuesMutationSeqRef.current += 1;
    setCueUndoStack(nextUndo);
    setCueRedoStack(nextRedo);
    setCues(restored);
    setHasManualTimingEdits(true);
  }, []);

  const handleRedoCues = useCallback(() => {
    const prevRedo = cueRedoStackRef.current;
    if (prevRedo.length === 0) return;
    const restored = prevRedo[prevRedo.length - 1];
    const nextRedo = prevRedo.slice(0, -1);
    const nextUndo = [...cueUndoStackRef.current.slice(-34), cuesRef.current];
    cueUndoStackRef.current = nextUndo;
    cueRedoStackRef.current = nextRedo;
    cuesMutationSeqRef.current += 1;
    setCueUndoStack(nextUndo);
    setCueRedoStack(nextRedo);
    setCues(restored);
    setHasManualTimingEdits(true);
  }, []);

  const handleTimelineCuesChange = useCallback(
    (nextCues: PresenterSubtitleCue[], opts?: { recordUndoFrom?: PresenterSubtitleCue[] }) => {
      cuesMutationSeqRef.current += 1;
      if (opts?.recordUndoFrom) {
        pushCueUndo(opts.recordUndoFrom);
      }
      setCues(nextCues);
      setHasManualTimingEdits(true);
      setCuesNeuralAligned(false);
    },
    [pushCueUndo],
  );

  const handleNeuralAlignCues = async () => {
    if (!sessionId || !activeDiagnostics || cues.length === 0) return;
    const reqSessionId = sessionId;
    const reqMutationSeq = cuesMutationSeqRef.current;
    setErrorMsg("");
    setAligningNeural(true);
    setAlignStatus("🎯 Зареждам OmniASR Neural CTC за ms синхронизация...");
    const prevSnapshot = cuesRef.current;
    try {
      const res = await alignPresenterCuesWithNeuralCtc({
        mode: runtimeMode,
        sessionId: reqSessionId,
        file: sourceFile,
        cues,
        durationSec: activeDiagnostics.durationSec,
        onStatus: (msg) => {
          if (activeSessionIdRef.current === reqSessionId) {
            setAlignStatus(msg);
          }
        },
      });
      if (
        (activeSessionIdRef.current && activeSessionIdRef.current !== reqSessionId) ||
        cuesMutationSeqRef.current !== reqMutationSeq
      ) {
        return;
      }
      cuesMutationSeqRef.current += 1;
      pushCueUndo(prevSnapshot);
      setCues(res.cues);
      setSyncOffsetSec(0);
      setCuesNeuralAligned(res.neuralAligned);
      setHasManualTimingEdits(false);
      if (res.neuralAligned) {
        setTranscribeModel((prev) =>
          prev
            ? prev.includes("Neural CTC")
              ? prev
              : `${prev.split("•")[0].trim()} • Neural CTC (ms)`
            : "OmniASR Neural CTC (ms)",
        );
      }
      onNotify?.(
        `🎯 ${res.cues.length} субтитри заключени по гласа (${res.engineLabel} • ${(res.alignedMs / 1000).toFixed(1)}s).`,
      );
    } catch (err: any) {
      if (!activeSessionIdRef.current || activeSessionIdRef.current === reqSessionId) {
        setErrorMsg(err?.message || "Грешка при Neural CTC синхронизация на субтитрите.");
      }
    } finally {
      if (!activeSessionIdRef.current || activeSessionIdRef.current === reqSessionId) {
        setAligningNeural(false);
        setAlignStatus("");
      }
    }
  };

  const handleSaveInlineGeminiKey = async () => {
    const clean = sanitizeGeminiApiKey(inlineGeminiKey);
    if (!clean) {
      setErrorMsg("Моля, постави валиден Gemini API ключ (започва с AIza...).");
      return;
    }
    setSavingKey(true);
    setErrorMsg("");
    try {
      if (onSaveSettings) {
        await onSaveSettings({ geminiApiKey: clean });
      }
      setShowInlineKeyBox(false);
      onNotify?.("🔑 Gemini API ключът е запазен! Стартирам автоматично генериране на БГ субтитри...");
      if (sessionId && activeDiagnostics?.hasAudio) {
        await runTranscriptionForSession({
          mode: runtimeMode,
          sid: sessionId,
          file: sourceFile,
          durationSec: activeDiagnostics.durationSec,
          overrideApiKey: clean,
        });
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Грешка при запазване на Gemini API ключа.");
    } finally {
      setSavingKey(false);
    }
  };

  const handleShiftSubtitlesSync = (deltaSec: number) => {
    if (cues.length === 0) return;
    cuesMutationSeqRef.current += 1;
    pushCueUndo(cuesRef.current);
    setCues((prev) =>
      shiftPresenterCuesByOffset(prev, deltaSec, activeDiagnostics?.durationSec),
    );
    setSyncOffsetSec((prev) => Number((prev + deltaSec).toFixed(2)));
    setHasManualTimingEdits(true);
  };

  const handleResetSubtitlesSync = () => {
    if (cues.length === 0 || syncOffsetSec === 0) return;
    cuesMutationSeqRef.current += 1;
    pushCueUndo(cuesRef.current);
    setCues((prev) =>
      shiftPresenterCuesByOffset(prev, -syncOffsetSec, activeDiagnostics?.durationSec),
    );
    setSyncOffsetSec(0);
    setHasManualTimingEdits(false);
  };

  const handleImportSrtFile = async (file: File) => {
    try {
      setErrorMsg("");
      const text = await file.text();
      const parsed = parseSrtToPresenterCues(text);
      if (parsed.length === 0) {
        throw new Error("Не са намерени валидни субтитри в този .srt файл.");
      }
      cuesMutationSeqRef.current += 1;
      if (cuesRef.current.length > 0) pushCueUndo(cuesRef.current);
      setCues(parsed);
      setSelectedCueId(parsed[0]?.id ?? null);
      setSyncOffsetSec(0);
      setCuesNeuralAligned(false);
      setHasManualTimingEdits(false);
      seekTo(parsed[0].startSec + 0.05);
      onNotify?.(
        `📥 Импортирани ${parsed.length} реплики от ${file.name}. Натисни „🎯 Neural Синхрон (ms)“ за ms точност.`,
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Грешка при импорт на .srt файл.");
    }
  };

  const handleDownloadSrt = () => {
    if (cues.length === 0) return;
    const srt = formatPresenterCuesToSrt(cues);
    const blob = new Blob([srt], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `IS_AUTO_${(options.carTitle || filename || "subtitles").replace(/[^\p{L}\p{N}_-]+/gu, "_")}.srt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const handleApplyGlossaryAll = () => {
    cuesMutationSeqRef.current += 1;
    pushCueUndo(cuesRef.current);
    setCues((prev) =>
      prev.map((c) => retimeEditedCueWords(c, applyIsAutoBulgarianGlossary(c.text))),
    );
    onNotify?.("🔧 Приложен е IS AUTO Автомобилен Речник върху всички субтитри.");
  };

  const handleCueTextChange = (cueId: string, newText: string) => {
    cuesMutationSeqRef.current += 1;
    setCues((prev) =>
      prev.map((c) => (c.id === cueId ? retimeEditedCueWords(c, newText) : c)),
    );
    setCuesNeuralAligned(false);
  };

  const handleCueTimeChange = (cueId: string, field: "startSec" | "endSec", val: number) => {
    if (!Number.isFinite(val) || val < 0) return;
    cuesMutationSeqRef.current += 1;
    pushCueUndo(cuesRef.current);
    setCues((prev) =>
      resizePresenterCueOnTimeline({
        cues: prev,
        cueId,
        edge: field === "startSec" ? "start" : "end",
        targetTimeSec: val,
        durationSec: getEffectiveDurationSec(),
        snapThresholdSec: 0,
        sortByTime: true,
      }).cues,
    );
    setHasManualTimingEdits(true);
    setCuesNeuralAligned(false);
  };

  const handleAddManualCue = (customStartSec?: number) => {
    const dur = getEffectiveDurationSec();
    const rawStart = typeof customStartSec === "number" ? customStartSec : currentTime;
    const startSec = Number(Math.max(0, Math.min(Math.max(0, dur - 0.5), rawStart)).toFixed(2));
    const endSec = Number(Math.min(dur, startSec + 2.0).toFixed(2));
    const newCue = retimeEditedCueWords(
      {
        id: `cue_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        startSec,
        endSec: Math.max(startSec + 0.5, endSec),
        text: "Нов субтитър тук",
        words: [],
      },
      "Нов субтитър тук",
    );
    cuesMutationSeqRef.current += 1;
    pushCueUndo(cuesRef.current);
    setCues((prev) => [...prev, newCue].sort((a, b) => a.startSec - b.startSec));
    setSelectedCueId(newCue.id);
    setHasManualTimingEdits(true);
    setCuesNeuralAligned(false);
  };

  const handleDeleteCue = (cueId: string) => {
    cuesMutationSeqRef.current += 1;
    pushCueUndo(cuesRef.current);
    setCues((prev) => prev.filter((c) => c.id !== cueId));
    setSelectedCueId((prevSel) => (prevSel === cueId ? null : prevSel));
    setHasManualTimingEdits(true);
  };

  const handleAddCallout = () => {
    const startSec = Number(currentTime.toFixed(1));
    const endSec = Number(
      Math.min(activeDiagnostics?.durationSec || startSec + 4, startSec + 3.2).toFixed(1),
    );
    setCallouts((prev) =>
      [
        ...prev,
        {
          id: `callout_${Date.now()}`,
          startSec,
          endSec: Math.max(startSec + 1.5, endSec),
          text: options.carPriceText ? `ЦЕНА: ${options.carPriceText}` : "РЕАЛНИ КМ • БЕЗ УДАР",
        },
      ].sort((a, b) => a.startSec - b.startSec),
    );
  };

  const handleCancelRender = () => {
    renderAbortRef.current?.abort();
    keepAliveRef.current?.release();
    keepAliveRef.current = null;
    setPipActive(false);
    setCanPip(false);
  };

  const handleDismissCloudMonitor = (jobId: string) => {
    cloudReconnectAbortRef.current?.abort();
    renderAbortRef.current?.abort();
    untrackPendingGitHubCloudJob(jobId);
    if (activeCloudJobIdRef.current === jobId) {
      activeCloudJobIdRef.current = null;
    }
    setActiveCloudJob(null);
    onNotify?.("ℹ️ Следенето на облачната задача е затворено (сървърът все пак ще я запази във „Видеа & Настройки“, ако завърши).");
  };

  const handleTogglePip = async () => {
    const ka = keepAliveRef.current;
    if (!ka) return;
    const active = await ka.togglePictureInPicture();
    setPipActive(active);
  };

  const handleStartRender = async () => {
    if (!sessionId || !activeDiagnostics || !sourceUrl) return;
    setErrorMsg("");
    setRenderResult(null);

    const use24x7Cloud = runtimeMode === "static_cloud" && renderLocation === "cloud_24_7";

    // Zero-Token E2EE Cloud Queue supports up to 500 MB without any GitHub token!
    if (use24x7Cloud && sourceFile && sourceFile.size > MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES) {
      const sizeMb = (sourceFile.size / (1024 * 1024)).toFixed(1);
      setErrorMsg(
        `Видеото е ${sizeMb} MB (над 500 MB облачен лимит) — превключи на „📱 На телефона“ за директен рендер без качване.`,
      );
      return;
    }

    // Pause live preview <video> immediately so no competing hardware decoder steals GPU/CPU
    try {
      videoRef.current?.pause();
    } catch {}

    // CRITICAL FOR IPHONE SAFARI: Start Background Keep-Alive SYNCHRONOUSLY inside user tap BEFORE any await!
    keepAliveRef.current?.release();
    const keepAlive = startIosBackgroundRenderKeepAlive(
      options.carTitle || filename || "IS AUTO Презентация",
      { mode: use24x7Cloud ? "upload" : "render" },
    );
    keepAliveRef.current = keepAlive;
    setCanPip(!use24x7Cloud && keepAlive.canRequestPip());
    setPipActive(false);

    const abortCtrl = new AbortController();
    renderAbortRef.current = abortCtrl;

    let cuesForRender = cues;
    let calloutsForRender = callouts;
    let optionsForRender = options;
    let cuesAlignedForRender = cuesNeuralAligned;
    let preserveManualForRender = hasManualTimingEdits;

    // Never silently render an empty-subtitle video when subtitlesEnabled is checked!
    if (options.subtitlesEnabled && cuesForRender.length === 0) {
      if (activeDiagnostics.hasAudio && hasUsableGeminiKey) {
        setRendering(true);
        setRenderProgress(4);
        setRenderStage("✨ Автоматично генериране на Neural CTC (ms) БГ субтитри (AI)...");
        keepAlive.updateProgress(4, "Генериране на БГ субтитри (AI)...", options.carTitle);
        try {
          const tr = await runTranscriptionForSession({
            mode: runtimeMode,
            sid: sessionId,
            file: sourceFile,
            durationSec: activeDiagnostics.durationSec,
          });
          cuesForRender = tr.cues;
          cuesAlignedForRender = Boolean(tr.neuralAligned);
          preserveManualForRender = false;
          if (tr.callouts.length > 0 && calloutsForRender.length === 0) {
            calloutsForRender = tr.callouts;
          }
          if (tr.engineSoundRanges.length > 0) {
            optionsForRender = { ...options, protectedEngineRanges: tr.engineSoundRanges };
          }
        } catch {
          keepAlive.release();
          keepAliveRef.current = null;
          renderAbortRef.current = null;
          setCanPip(false);
          setPipActive(false);
          setRendering(false);
          return;
        }
      } else if (!use24x7Cloud) {
        keepAlive.release();
        keepAliveRef.current = null;
        renderAbortRef.current = null;
        setCanPip(false);
        setPipActive(false);
        setShowInlineKeyBox(true);
        setErrorMsg(
          "Все още няма генерирани субтитри! Въведи Gemini API ключ за „✨ Авто БГ Субтитри (AI)“, импортирай .srt файл, добави реплики ръчно или изключи „Вгради субтитрите във видеото“.",
        );
        return;
      }
    }

    setRendering(true);
    setRenderProgress(6);
    setRenderStage(
      use24x7Cloud
        ? `☁️ Подготвям качването към 24/7 Облачния ${outputSpec.fps} FPS сървър...`
        : `Инициализация на ${outputSpec.width}×${outputSpec.height} • ${outputSpec.fps} FPS рендер...`,
    );
    let completedSuccessfully = false;
    try {
      let res: PresenterRenderResult;
      if (use24x7Cloud && sourceFile) {
        const cloudTitle =
          (optionsForRender.carTitle || filename.replace(/\.[^.]+$/, "") || "IS AUTO Презентация").trim();
        const cloudOut = await submitAndPollGitHubCloudPresenterRender({
          sourceFile,
          filename: filename || sourceFile.name,
          cues: cuesForRender,
          callouts: calloutsForRender,
          options: optionsForRender,
          cuesAlreadyNeuralAligned: cuesAlignedForRender,
          preserveManualCueTimings: preserveManualForRender,
          settings,
          overrideToken: effectiveGhToken || undefined,
          abortSignal: abortCtrl.signal,
          onCloudJobDetached: (cloudJobId) => {
            activeCloudJobIdRef.current = cloudJobId;
            setActiveCloudJob({
              jobId: cloudJobId,
              title: cloudTitle,
              progress: 21,
              stage:
                "✅ В 24/7 ОБЛАКА Е! Вече можеш да излезеш от Safari или да заключиш телефона — сървърът ще го рендира сам!",
              detached: true,
            });
            onNotify?.(
              "☁️ Видеото е качено в 24/7 Облака! Вече можеш да излезеш от Safari — сървърът рендира независимо от телефона!",
            );
          },
          onProgress: (pct, stage) => {
            setRenderProgress(pct);
            setRenderStage(stage);
            keepAlive.updateProgress(pct, stage, cloudTitle);
            if (activeCloudJobIdRef.current) {
              setActiveCloudJob((prev) =>
                prev ? { ...prev, progress: pct, stage, detached: pct >= 20 } : prev,
              );
            }
          },
        });
        activeCloudJobIdRef.current = null;
        setActiveCloudJob(null);
        res = cloudOut.result;
      } else {
        res = await renderPresenterVideo({
          mode: runtimeMode,
          sessionId,
          sourceUrl,
          sourceFile,
          diagnostics: activeDiagnostics,
          cues: cuesForRender,
          callouts: calloutsForRender,
          options: optionsForRender,
          cuesAlreadyNeuralAligned: cuesAlignedForRender,
          preserveManualCueTimings: preserveManualForRender,
          keepAliveSession: keepAlive,
          abortSignal: abortCtrl.signal,
          onProgress: (p) => {
            setRenderProgress(p.progress);
            setRenderStage(p.stageMessage);
          },
        });
      }

      completedSuccessfully = true;
      keepAlive.markCompleted(optionsForRender.carTitle || filename || "IS AUTO Презентация");
      setRenderResult(res);
      if (res.renderedJob) {
        onJobCompleted(res.renderedJob);
      }
      onNotify?.(
        `🎉 Готово! ${res.qaReport ? `${res.qaReport.resolution} @ ${res.qaReport.fps} FPS ` : ""}видеото${cuesForRender.length > 0 && optionsForRender.subtitlesEnabled ? ` с ${cuesForRender.length} вградени IS AUTO субтитри` : ""} е готово за изтегляне${res.qaReport ? ` (QA ${res.qaReport.score}/100)` : ""}.`,
      );
    } catch (err: any) {
      const wasDetachedCloudJob = Boolean(activeCloudJobIdRef.current);
      activeCloudJobIdRef.current = null;
      if (err?.message === "RENDER_ABORTED" || abortCtrl.signal.aborted) {
        onNotify?.(
          wasDetachedCloudJob
            ? "ℹ️ Изчакването е затворено, но задачата продължава на 24/7 сървъра."
            : "⏹️ Обработката беше спряна.",
        );
      } else if (err?.message === "CLOUD_RENDER_POLL_TIMEOUT") {
        onNotify?.(
          "☁️ 24/7 Облачният сървър все още обработва презентацията — можеш спокойно да затвориш Safari, видеото ще се изтегли автоматично веднага щом приключи!",
        );
      } else {
        setErrorMsg(err?.message || "Грешка при рендирането на видеото.");
      }
    } finally {
      renderAbortRef.current = null;
      setRendering(false);
      setPipActive(false);
      setCanPip(false);
      if (completedSuccessfully) {
        window.setTimeout(() => {
          keepAlive.release();
          if (keepAliveRef.current === keepAlive) keepAliveRef.current = null;
        }, 2500);
      } else {
        keepAlive.release();
        if (keepAliveRef.current === keepAlive) keepAliveRef.current = null;
      }
    }
  };

  const activeCueId = useMemo(() => {
    const sel = selectActivePresenterCueAndWord(cues, currentTime);
    return sel?.cue.id || null;
  }, [cues, currentTime]);

  const toggleButtonGroup = (
    label: string,
    value: PresenterAutoToggle,
    onChange: (v: PresenterAutoToggle) => void,
    autoDetected: boolean,
  ) => (
    <div className="presenter-toggle-row">
      <div>
        <div className="presenter-toggle-label">{label}</div>
        <div className="presenter-toggle-hint">
          {value === "auto"
            ? autoDetected
              ? "Авто: ВКЛ (диагностиката засече нужда)"
              : "Авто: ПРОПУСКА СЕ (вече е чисто)"
            : value === "on"
              ? "Принудително ВКЛ"
              : "Изключено ръчно"}
        </div>
      </div>
      <div className="presenter-tri-toggle">
        {(["auto", "on", "off"] as PresenterAutoToggle[]).map((m) => (
          <button
            key={m}
            type="button"
            className={`btn btn-sm ${value === m ? "btn-primary" : "btn-ghost"}`}
            onClick={() => onChange(m)}
          >
            {m === "auto" ? "Авто" : m === "on" ? "Вкл" : "Изкл"}
          </button>
        ))}
      </div>
    </div>
  );

  const dropzoneDisabled = uploading || rendering;

  if (uiMode === "capcut") {
    return (
      <>
        <input
          ref={fileInputRef}
          type="file"
          disabled={dropzoneDisabled}
          accept="video/mp4,video/quicktime,video/webm,video/*,.mp4,.mov,.m4v,.webm"
          style={{ display: "none" }}
          onChange={(e) => {
            if (dropzoneDisabled) {
              e.currentTarget.value = "";
              return;
            }
            const f = e.target.files?.[0];
            if (f) void handleVideoFileChosen(f);
            e.currentTarget.value = "";
          }}
        />
        <input
          ref={srtInputRef}
          type="file"
          accept=".srt,text/plain"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleImportSrtFile(f);
            e.currentTarget.value = "";
          }}
        />
        <PresenterCapCutStudio
          runtimeMode={runtimeMode}
          renderLocation={renderLocation}
          sourceUrl={sourceUrl}
          filename={filename}
          uploading={uploading}
          diagnostics={activeDiagnostics}
          inventory={inventory}
          options={options}
          cues={cues}
          selectedCueId={selectedCueId}
          activeCueId={activeCueId}
          callouts={callouts}
          waveformPeaks={waveformPeaks}
          effectiveDurationSec={effectiveDurationSec}
          currentTime={currentTime}
          isPlaying={isPlaying}
          showSafeZoneGuide={showSafeZoneGuide}
          syncOffsetSec={syncOffsetSec}
          cuesNeuralAligned={cuesNeuralAligned}
          hasManualTimingEdits={hasManualTimingEdits}
          hasUsableGeminiKey={hasUsableGeminiKey}
          transcribing={transcribing}
          transcribeStatus={transcribeStatus}
          transcribeModel={transcribeModel}
          aligningNeural={aligningNeural}
          alignStatus={alignStatus}
          rendering={rendering}
          renderProgress={renderProgress}
          renderStage={renderStage}
          renderResult={renderResult}
          activeCloudJob={activeCloudJob}
          canPip={canPip}
          pipActive={pipActive}
          errorMsg={errorMsg}
          inlineGeminiKey={inlineGeminiKey}
          savingKey={savingKey}
          canUndo={cueUndoStack.length > 0}
          canRedo={cueRedoStack.length > 0}
          outputSpecLabelBg={outputSpec.labelBg}
          outputFps={outputSpec.fps}
          videoRef={videoRef}
          overlayCanvasRef={overlayCanvasRef}
          onSwitchToClassic={() => setUiMode("classic")}
          onPickVideoFile={() => {
            if (!dropzoneDisabled) fileInputRef.current?.click();
          }}
          onPickSrtFile={() => srtInputRef.current?.click()}
          onSelectLinkedCar={handleSelectLinkedCar}
          onSetOptions={setOptions}
          onSetShowSafeZoneGuide={setShowSafeZoneGuide}
          onTogglePlay={togglePlay}
          onSeek={handleTimelineSeek}
          onScrubEnd={finishScrub}
          onSelectCue={setSelectedCueId}
          onCuesChange={handleTimelineCuesChange}
          onCalloutsChange={setCallouts}
          onAddCueAtTime={(t) => handleAddManualCue(t)}
          onDeleteCue={handleDeleteCue}
          onEditCueText={handleCueTextChange}
          onAddCallout={handleAddCallout}
          onUndo={handleUndoCues}
          onRedo={handleRedoCues}
          onAutoTranscribe={() => void handleAutoTranscribe()}
          onNeuralAlign={() => void handleNeuralAlignCues()}
          onApplyGlossary={handleApplyGlossaryAll}
          onDownloadSrt={handleDownloadSrt}
          onShiftSync={handleShiftSubtitlesSync}
          onResetSync={handleResetSubtitlesSync}
          onSetInlineGeminiKey={setInlineGeminiKey}
          onSaveInlineGeminiKey={() => void handleSaveInlineGeminiKey()}
          onSetRenderLocation={setRenderLocation}
          onStartRender={() => void handleStartRender()}
          onCancelRender={handleCancelRender}
          onTogglePip={() => void handleTogglePip()}
          onDismissCloudMonitor={handleDismissCloudMonitor}
          onReportError={setErrorMsg}
        />
      </>
    );
  }

  const classicStageW = options.aspectRatio === "16:9" ? 1920 : 1080;
  const classicStageH = options.aspectRatio === "16:9" ? 1080 : 1920;
  const classicNormOverlay = normalizeVideoOverlayLayout(
    options.overlayLayout,
    DEFAULT_PRESENTER_OVERLAY_LAYOUT,
  );
  const classicResolvedLayout = resolvePresenterOverlayLayout({
    width: classicStageW,
    height: classicStageH,
    faceProtectionShift: options.faceProtectionShift,
    layout: options.overlayLayout,
  });
  const classicVideoStyle: React.CSSProperties | undefined =
    classicNormOverlay.carVisibilityMode === "car_stage"
      ? {
          position: "absolute",
          left: `${((classicResolvedLayout.carStage.leftX / classicStageW) * 100).toFixed(2)}%`,
          top: `${((classicResolvedLayout.carStage.topY / classicStageH) * 100).toFixed(2)}%`,
          width: `${((classicResolvedLayout.carStage.width / classicStageW) * 100).toFixed(2)}%`,
          height: `${((classicResolvedLayout.carStage.height / classicStageH) * 100).toFixed(2)}%`,
          objectFit: "contain",
        }
      : Math.abs(classicNormOverlay.carOffsetYPct) >= 0.2 ||
          Math.abs(classicNormOverlay.carScale - 1) >= 0.01
        ? {
            transform: `translateY(${classicNormOverlay.carOffsetYPct.toFixed(1)}%) scale(${Math.max(
              1,
              classicNormOverlay.carScale,
            ).toFixed(3)})`,
          }
        : undefined;
  const classicDragHandles: StageDragHandleItem[] = [
    {
      id: "car",
      label: "Видео / Кола (Нагоре/Надолу)",
      yPct:
        ((classicResolvedLayout.carStage.topY + classicResolvedLayout.carStage.height * 0.4) /
          classicStageH) *
        100,
      centerXPct: 50,
      offsetXPct: 0,
      widthPct: 50,
      heightPct: 11,
      color: "#0ea5e9",
    },
    {
      id: "title",
      label: "Бадж IS AUTO / Цена",
      yPct: (classicResolvedLayout.brandBadgeTopY / classicStageH) * 100,
      centerXPct: (classicResolvedLayout.brandBadgeCenterX / classicStageW) * 100,
      offsetXPct: classicNormOverlay.titleOffsetXPct,
      widthPct: 68,
      heightPct: 6.5,
      color: "#3b82f6",
    },
    {
      id: "price",
      label: "Инфо-табелки (Callouts)",
      yPct: (classicResolvedLayout.calloutTopY / classicStageH) * 100,
      centerXPct: (classicResolvedLayout.calloutCenterX / classicStageW) * 100,
      offsetXPct: classicNormOverlay.priceOffsetXPct,
      widthPct: 64,
      heightPct: 6.5,
      color: "#e62e3d",
    },
    ...(options.subtitlesEnabled
      ? [
          {
            id: "subtitle" as const,
            label: "Субтитри",
            yPct: Math.max(
              4,
              ((classicResolvedLayout.subtitleCenterY - 52) / classicStageH) * 100,
            ),
            centerXPct: (classicResolvedLayout.subtitleCenterX / classicStageW) * 100,
            offsetXPct: classicNormOverlay.subtitleOffsetXPct,
            widthPct: 72,
            heightPct: 7.5,
            color: "#eab308",
          },
        ]
      : []),
  ];

  return (
    <>
      <CapCutClassicBanner
        studioName="Презентатор & Субтитри"
        onSwitchToCapCut={() => setUiMode("capcut")}
      />
      <div className="presenter-studio-root">
      {/* Header Banner */}
      <div className="panel presenter-header-panel">
        <div className="presenter-header-top">
          <div>
            <div className="presenter-kicker">
              <Mic size={14} /> IS AUTO ПРЕЗЕНТАТОР & СУБТИТРИ СТУДИО
            </div>
            <h2 style={{ margin: "4px 0 4px", fontSize: 20 }}>
              Професионални Субтитри & Умна Обработка на Видео с Презентатор
            </h2>
            <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>
              Качи видео, в което човек обяснява за автомобила — системата го диагностицира автоматично,
              обработва <strong>само каквото е нужно</strong> и вгражда кристални IS AUTO субтитри в TikTok/Reels Safe-Zone.
            </p>
          </div>

          <div className="presenter-badges">
            <span className="presenter-pill presenter-pill-halal">
              <ShieldCheck size={14} /> 100% Халал Аудио (0% музика)
            </span>
            <span className="presenter-pill presenter-pill-smart">
              <Wrench size={14} /> Диагностичен режим
            </span>
          </div>
        </div>

        {/* Upload Dropzone + Optional Linked Car */}
        <div className="presenter-upload-bar">
          <div
            className={`presenter-dropzone ${dragOver && !dropzoneDisabled ? "dragover" : ""}`}
            aria-disabled={dropzoneDisabled}
            style={dropzoneDisabled ? { opacity: 0.6, cursor: "not-allowed" } : undefined}
            onDragOver={(e) => {
              e.preventDefault();
              if (!dropzoneDisabled) setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (dropzoneDisabled) return;
              const f = e.dataTransfer.files?.[0];
              if (f) void handleVideoFileChosen(f);
            }}
            onClick={() => {
              if (!dropzoneDisabled) fileInputRef.current?.click();
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              disabled={dropzoneDisabled}
              accept="video/mp4,video/quicktime,video/webm,video/*,.mp4,.mov,.m4v,.webm"
              style={{ display: "none" }}
              onChange={(e) => {
                if (dropzoneDisabled) {
                  e.currentTarget.value = "";
                  return;
                }
                const f = e.target.files?.[0];
                if (f) void handleVideoFileChosen(f);
                e.currentTarget.value = "";
              }}
            />
            <Upload size={20} style={{ color: "var(--brand-crimson)", flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>
                {uploading
                  ? "Качване и автоматична диагностика (ffprobe, звук, паузи, треперене)..."
                  : filename
                    ? `Заредено: ${filename} (кликни за смяна)`
                    : "Пусни видео с презентатор тук или кликни за избор (MP4 / MOV / iPhone HEVC)"}
              </div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Запазва естествения говор 1.0× • Автоматично открива HDR, шум, паузи и треперене
              </div>
            </div>
          </div>

          <div className="presenter-car-link">
            <label style={{ fontSize: 11.5, color: "var(--text-secondary)", fontWeight: 600 }}>
              Свържи с обява (по избор, за точен AI контекст и бадж):
            </label>
            <select
              className="studio-select"
              value={inventory.find((c) => c.title === options.carTitle)?.id || ""}
              onChange={(e) => handleSelectLinkedCar(e.target.value)}
            >
              <option value="">— Без обява (свободно видео) —</option>
              {inventory.slice(0, 80).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title} {c.priceText ? `(${c.priceText})` : ""}
                </option>
              ))}
            </select>
          </div>
        </div>

        {errorMsg && !sourceUrl && (
          <div className="presenter-error-banner" role="alert">
            ⚠️ {errorMsg}
          </div>
        )}
      </div>

      {/* Persistent 24/7 Cloud Job Monitor (survives closing Safari / phone lock!) */}
      {activeCloudJob && !rendering && (
        <div
          className="panel"
          style={{
            padding: 14,
            border: "1px solid rgba(56, 189, 248, 0.45)",
            background: "linear-gradient(135deg, rgba(14, 165, 233, 0.14), rgba(15, 23, 42, 0.72))",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              flexWrap: "wrap",
              marginBottom: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Cloud size={18} style={{ color: "#38bdf8", flexShrink: 0 }} />
              <div>
                <div style={{ fontWeight: 700, fontSize: 14 }}>
                  ☁️ Активен 24/7 Облачен Рендер: {activeCloudJob.title}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  Работи независимо от телефона — можеш да затвориш Safari и да се върнеш по-късно.
                </div>
              </div>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => handleDismissCloudMonitor(activeCloudJob.jobId)}
            >
              ✕ Скрий
            </button>
          </div>
          <div style={{ fontSize: 12.5, marginBottom: 6 }}>{activeCloudJob.stage}</div>
          <div className="progress-bar-track">
            <div
              className="progress-bar-fill"
              style={{ width: `${Math.max(10, activeCloudJob.progress)}%` }}
            />
          </div>
        </div>
      )}

      {/* Standalone Ready Cloud Video Card (shown when returning to Safari after 24/7 cloud finish!) */}
      {!sourceUrl && renderResult && (
        <div className="panel" style={{ padding: 16 }}>
          <div className="presenter-result-card" style={{ marginTop: 0 }}>
            <div className="presenter-result-header">
              <CheckCircle2 size={18} style={{ color: "var(--status-emerald)" }} />
              <strong>
                ☁️ Готово видео от 24/7 Облачния Сървър!
                {renderResult.qaReport ? ` • QA ${renderResult.qaReport.score}/100` : ""}
              </strong>
            </div>

            {renderResult.qaReport && (
              <div className="presenter-qa-grid">
                <span>📐 {renderResult.qaReport.resolution}</span>
                <span>🎞️ {renderResult.qaReport.fps} FPS</span>
                <span>
                  💎 {renderResult.qaReport.videoBitrateMbps} Mbps{" "}
                  {renderResult.qaReport.codec.toUpperCase()}
                </span>
                <span>🔊 {renderResult.qaReport.integratedLufs?.toFixed(1) ?? "-14.0"} LUFS</span>
                <span>⬛ {renderResult.qaReport.blackFramesCount} черни</span>
                <span>✅ 100% Халал</span>
              </div>
            )}

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={(e) => {
                  const actualFps = Math.round(renderResult.qaReport?.fps || 60);
                  void downloadMediaSafely(
                    {
                      kind: "video",
                      jobId: renderResult.jobId,
                      blob: renderResult.videoBlob,
                      url: renderResult.videoUrl,
                      ext: "mp4",
                      mimeType: renderResult.videoMimeType || "video/mp4",
                      fileName: `IS_AUTO_Presenter_${renderResult.renderedJob?.carTitle || renderResult.jobId}_1080p_${actualFps}fps`,
                    },
                    e,
                  ).then((dl) => {
                    if (!dl.ok && dl.error) setErrorMsg(dl.error);
                  });
                }}
              >
                <Download size={14} /> Изтегли 1080p •{" "}
                {Math.round(renderResult.qaReport?.fps || 60)} FPS MP4
              </button>
              {renderResult.srtUrl && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    const a = document.createElement("a");
                    a.href = renderResult.srtUrl!;
                    a.download = `IS_AUTO_${renderResult.jobId}.srt`;
                    a.click();
                  }}
                >
                  <FileText size={14} /> Изтегли .SRT
                </button>
              )}
            </div>

            <video
              src={renderResult.videoUrl}
              poster={renderResult.coverUrl}
              controls
              playsInline
              style={{
                marginTop: 10,
                width: "100%",
                maxHeight: 380,
                borderRadius: 10,
                background: "#05070b",
              }}
            />
          </div>
        </div>
      )}

      {/* Main 2-Column Workspace (shown once a video is loaded) */}
      {sourceUrl && activeDiagnostics && (
        <div className="presenter-workspace-grid">
          {/* LEFT RAIL: Sticky Live Preview + Export/Render Box on Desktop (unwraps cleanly on Mobile) */}
          <div className="presenter-left-rail">
            {/* Live Video + Kinetic Subtitle Canvas Preview */}
            <div className="panel presenter-preview-col presenter-mobile-order-preview">
              <div className="presenter-section-head">
                <strong>
                  <Film size={15} /> Жив Преглед на Субтитрите
                </strong>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${options.aspectRatio === "9:16" ? "btn-primary" : "btn-ghost"}`}
                    onClick={() => setOptions((p) => ({ ...p, aspectRatio: "9:16" }))}
                  >
                    9:16 Reels
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${options.aspectRatio === "16:9" ? "btn-primary" : "btn-ghost"}`}
                    onClick={() => setOptions((p) => ({ ...p, aspectRatio: "16:9" }))}
                  >
                    16:9 YouTube
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${classicDragLayoutMode ? "btn-primary" : "btn-secondary"}`}
                    onClick={() => setClassicDragLayoutMode((v) => !v)}
                    title="Мести с пръст или мишка баджа, табелките, субтитрите и колата"
                  >
                    ✋ {classicDragLayoutMode ? "Готово" : "Позиции"}
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${showSafeZoneGuide ? "btn-primary" : "btn-secondary"}`}
                    onClick={() => setShowSafeZoneGuide((v) => !v)}
                    title="Покажи червените TikTok / Reels UI забранени зони"
                  >
                    📐 Safe-Zone
                  </button>
                </div>
              </div>

              <div
                className={`presenter-stage ${options.aspectRatio === "16:9" ? "ratio-16-9" : "ratio-9-16"}`}
                onClick={() => {
                  if (!classicDragLayoutMode) togglePlay();
                }}
              >
                <video
                  ref={videoRef}
                  src={sourceUrl}
                  playsInline
                  preload="auto"
                  className="presenter-stage-video"
                  style={classicVideoStyle}
                />
                <canvas ref={overlayCanvasRef} className="presenter-stage-overlay" />
                <StageOverlayDragLayer
                  active={classicDragLayoutMode}
                  handles={classicDragHandles}
                  carOffsetYPct={classicNormOverlay.carOffsetYPct}
                  onUpdateLayout={updatePresenterOverlayLayout}
                />
              </div>

              {/* Playback Controls */}
              <div className="presenter-player-controls">
                <button type="button" className="btn btn-secondary btn-sm" onClick={togglePlay}>
                  {isPlaying ? <Pause size={14} /> : <Play size={14} />}
                  {isPlaying ? "Пауза" : "Пусни"}
                </button>
                <input
                  type="range"
                  className="presenter-seek-slider"
                  aria-label="Превърти видеото"
                  min={0}
                  max={effectiveDurationSec}
                  step={0.05}
                  value={Math.min(effectiveDurationSec, Math.max(0, currentTime))}
                  onPointerDown={(e) => handleScrubStart(e.clientX, e.currentTarget)}
                  onTouchStart={(e) => {
                    if (!isScrubbingRef.current) {
                      handleScrubStart(e.touches?.[0]?.clientX, e.currentTarget);
                    }
                  }}
                  onPointerMove={(e) => {
                    if (isScrubbingRef.current && (e.buttons > 0 || e.pointerType !== "mouse")) {
                      handleScrubTrackMove(e.clientX, e.currentTarget);
                    }
                  }}
                  onTouchMove={(e) => {
                    const touch = e.touches?.[0];
                    if (touch && isScrubbingRef.current) {
                      handleScrubTrackMove(touch.clientX, e.currentTarget);
                    }
                  }}
                  onInput={(e) => {
                    lastNativeRangeInputMsRef.current = performance.now();
                    seekTo(Number(e.currentTarget.value), { fromScrub: isScrubbingRef.current });
                  }}
                  onChange={(e) => {
                    lastNativeRangeInputMsRef.current = performance.now();
                    const val = Number(e.currentTarget.value);
                    if (Math.abs(val - displayTimeRef.current) > 0.005 || isScrubbingRef.current) {
                      seekTo(val, { fromScrub: isScrubbingRef.current });
                    }
                  }}
                  onPointerUp={finishScrub}
                  onPointerCancel={finishScrub}
                  onTouchEnd={finishScrub}
                  onTouchCancel={finishScrub}
                  onBlur={finishScrub}
                  style={{ flex: 1 }}
                />
                <span className="presenter-time-readout">
                  {fmtSec(currentTime)} / {fmtSec(effectiveDurationSec)}
                </span>
              </div>

              {/* Live Subtitle Status Strip right below preview */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                  padding: "7px 10px",
                  borderRadius: 8,
                  background:
                    cues.length > 0 && options.subtitlesEnabled
                      ? "rgba(16, 185, 129, 0.12)"
                      : "rgba(245, 158, 11, 0.12)",
                  border:
                    cues.length > 0 && options.subtitlesEnabled
                      ? "1px solid rgba(16, 185, 129, 0.35)"
                      : "1px solid rgba(245, 158, 11, 0.35)",
                  fontSize: 12,
                }}
              >
                <span>
                  {transcribing
                    ? transcribeStatus || "⏳ AI транскрибира говора и заключва субтитрите (Neural CTC ms)..."
                    : aligningNeural
                      ? alignStatus || "🎯 Neural CTC синхронизира всяка дума с гласа (ms)..."
                      : !options.subtitlesEnabled
                        ? "ℹ️ Субтитрите са изключени (отметка вдясно)"
                        : cues.length > 0
                          ? `✅ Субтитри готови: ${cues.length} реплики${
                              hasManualTimingEdits
                                ? syncOffsetSec !== 0
                                  ? ` (✋ ръчен таймлайн • ${syncOffsetSec > 0 ? "+" : ""}${syncOffsetSec.toFixed(2)}s)`
                                  : " (✋ ръчен таймлайн)"
                                : cuesNeuralAligned
                                  ? " (🎯 Neural CTC ms синхрон)"
                                  : isLowRamMobile && runtimeMode === "static_cloud"
                                    ? " (5ms преглед • ☁️ 24/7 Облакът ще заключи с Neural CTC)"
                                    : " (5ms авто-синхрон)"
                            }`
                          : "⚠️ Все още няма генерирани субтитри"}
                </span>
                {options.subtitlesEnabled && cues.length === 0 && !transcribing && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!activeDiagnostics.hasAudio}
                    onClick={() => void handleAutoTranscribe()}
                  >
                    <Sparkles size={13} /> Генерирай субтитри
                  </button>
                )}
              </div>
            </div>

            {/* Export, Telemetry & 24/7 Cloud Render Panel */}
            <div className="panel presenter-render-panel presenter-mobile-order-render">
              {/* Quick Telemetry Chips */}
              <div className="presenter-telemetry-chips">
                <span>📐 {activeDiagnostics.displayWidth}×{activeDiagnostics.displayHeight}</span>
                <span>🎞️ {activeDiagnostics.fps} FPS</span>
                <span>{activeDiagnostics.isHdr ? "🌈 HDR (ще се тонмапне)" : "🎨 SDR BT.709"}</span>
                {typeof activeDiagnostics.integratedLufs === "number" && (
                  <span>🔊 {activeDiagnostics.integratedLufs.toFixed(1)} LUFS</span>
                )}
                {activeDiagnostics.totalTrimmableSilenceSec > 0 && (
                  <span>✂️ -{activeDiagnostics.totalTrimmableSilenceSec.toFixed(1)}s паузи</span>
                )}
              </div>

              {/* Render Trigger & Progress */}
              <div className="presenter-render-box">
                {errorMsg && (
                  <div className="presenter-error-banner" role="alert" style={{ marginBottom: 10 }}>
                    ⚠️ {errorMsg}
                  </div>
                )}

              {/* 24/7 Phone-Independent Cloud vs On-Device Render Mode (static_cloud mode) */}
              {runtimeMode === "static_cloud" && (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    padding: "10px 11px",
                    marginBottom: 10,
                    borderRadius: 10,
                    background:
                      renderLocation === "cloud_24_7"
                        ? "rgba(14, 165, 233, 0.12)"
                        : "rgba(15, 23, 42, 0.55)",
                    border:
                      renderLocation === "cloud_24_7"
                        ? "1px solid rgba(56, 189, 248, 0.38)"
                        : "1px solid rgba(148, 163, 184, 0.22)",
                  }}
                >
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className={`btn btn-sm ${renderLocation === "cloud_24_7" ? "btn-primary" : "btn-ghost"}`}
                      disabled={rendering}
                      onClick={() => setRenderLocation("cloud_24_7")}
                      style={{ flex: "1 1 175px", justifyContent: "center" }}
                    >
                      <Cloud size={14} /> 24/7 Облак (независим от телефона)
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${renderLocation === "local_device" ? "btn-primary" : "btn-ghost"}`}
                      disabled={rendering}
                      onClick={() => setRenderLocation("local_device")}
                      style={{ flex: "1 1 135px", justifyContent: "center" }}
                    >
                      <Smartphone size={14} /> На телефона
                    </button>
                  </div>

                  {renderLocation === "cloud_24_7" ? (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        flexWrap: "wrap",
                        fontSize: 11.5,
                        color: "var(--text-secondary)",
                      }}
                    >
                      <span>
                        {hasDirectGhToken ? (
                          <>
                            ⚡ <strong style={{ color: "var(--status-emerald)" }}>Директен 24/7 GitHub сървър</strong>{" "}
                            (&lt;1 сек. старт • до 500 MB • работи и при затворен Safari!)
                          </>
                        ) : (
                          <>
                            ☁️ <strong style={{ color: "var(--status-emerald)" }}>24/7 Облак активен БЕЗ токен</strong>{" "}
                            (до 500 MB • E2EE криптиран • автоматичен старт до ~2 мин. и при затворен Safari / заключен iPhone!)
                          </>
                        )}
                      </span>
                    </div>
                  ) : (
                    <div style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                      📱 Рендира директно на iPhone без качване (изисква отворен Safari или плаващ прозорец PiP).
                    </div>
                  )}
                </div>
              )}

              {/* Export Resolution, FPS & Max-Quality Selector */}
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  padding: "9px 10px",
                  marginBottom: 10,
                  borderRadius: 10,
                  background: "rgba(15, 23, 42, 0.55)",
                  border: "1px solid rgba(148, 163, 184, 0.22)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className={`btn btn-sm ${options.targetFps === 60 ? "btn-primary" : "btn-ghost"}`}
                      disabled={rendering}
                      onClick={() => setOptions((p) => ({ ...p, targetFps: 60 }))}
                    >
                      ⚡ 60 FPS • 1080p
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${options.targetFps === 30 ? "btn-primary" : "btn-ghost"}`}
                      disabled={rendering}
                      onClick={() => setOptions((p) => ({ ...p, targetFps: 30 }))}
                    >
                      30 FPS • 1080p
                    </button>
                  </div>

                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className={`btn btn-sm ${options.qualityPreset === "max" ? "btn-primary" : "btn-ghost"}`}
                      disabled={rendering}
                      onClick={() => setOptions((p) => ({ ...p, qualityPreset: "max" }))}
                      title="Най-високо качество: H.264 до 24 Mbps / CRF 14 + AAC 256kbps 48kHz"
                    >
                      💎 Макс качество
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${options.qualityPreset === "balanced" ? "btn-primary" : "btn-ghost"}`}
                      disabled={rendering}
                      onClick={() => setOptions((p) => ({ ...p, qualityPreset: "balanced" }))}
                      title="По-малък файл с много добро качество"
                    >
                      Балансиран
                    </button>
                  </div>
                </div>

                <div style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                  🎯 Изход за сваляне: <strong>{outputSpec.labelBg}</strong>
                </div>
              </div>

              <button
                id="btn-presenter-render"
                type="button"
                className="btn btn-primary"
                style={{ width: "100%", justifyContent: "center", padding: "12px 16px", fontSize: 14.5 }}
                disabled={rendering || transcribing}
                onClick={() => void handleStartRender()}
              >
                {runtimeMode === "static_cloud" && renderLocation === "cloud_24_7" ? (
                  <Cloud size={16} />
                ) : (
                  <Sparkles size={16} />
                )}
                {rendering
                  ? runtimeMode === "static_cloud" && renderLocation === "cloud_24_7"
                    ? `☁️ 24/7 Облак (${renderProgress}%)...`
                    : `Обработка ${outputSpec.fps} FPS (${renderProgress}%)...`
                  : transcribing
                    ? "AI генерира БГ субтитри (5ms синхрон)..."
                    : runtimeMode === "static_cloud" && renderLocation === "cloud_24_7"
                      ? `☁️ Рендирай в 24/7 Облака • 1080p ${outputSpec.fps} FPS MP4`
                      : cues.length === 0 && options.subtitlesEnabled
                        ? `🎬 Генерирай Субтитри + 1080p ${outputSpec.fps} FPS MP4`
                        : `🎬 Обработи 1080p • ${outputSpec.fps} FPS (${outputSpec.qualityPreset === "max" ? "Макс" : "Бал."} MP4 + SRT)`}
              </button>

              {rendering && (
                <div style={{ marginTop: 10 }}>
                  <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 }}>
                    {renderStage}
                  </div>
                  <div className="progress-bar-track">
                    <div
                      className="progress-bar-fill"
                      style={{ width: `${Math.max(5, renderProgress)}%` }}
                    />
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      flexWrap: "wrap",
                      marginTop: 8,
                    }}
                  >
                    {canPip && (
                      <button
                        type="button"
                        className={`btn btn-sm ${pipActive ? "btn-primary" : "btn-secondary"}`}
                        onClick={() => void handleTogglePip()}
                        title="Отваря малък плаващ прозорец, за да продължи Safari на 100% скорост и във фон"
                      >
                        📺 {pipActive ? "PiP активен (във фон)" : "Плаващ прозорец (PiP във фон)"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={handleCancelRender}
                    >
                      {runtimeMode === "static_cloud" &&
                      renderLocation === "cloud_24_7" &&
                      renderProgress >= 20
                        ? "✕ Затвори екрана (облакът продължава)"
                        : "✕ Откажи"}
                    </button>
                  </div>
                  {runtimeMode === "static_cloud" && (
                    <div
                      style={{
                        marginTop: 6,
                        fontSize: 11,
                        color: "var(--text-secondary)",
                        lineHeight: 1.4,
                      }}
                    >
                      {renderLocation === "cloud_24_7" ? (
                        renderProgress < 20 ? (
                          <>
                            ⬆️ <strong>Изчакай до 20%</strong> видеото да се качи към 24/7 Облака —
                            след това можеш спокойно да затвориш Safari или да заключиш телефона!
                          </>
                        ) : (
                          <>
                            ✅ <strong>Видеото вече се рендира на 24/7 облачния сървър!</strong>{" "}
                            Можеш да излезеш от Safari — като се върнеш, готовият 1080p • 60 FPS MP4
                            ще те чака тук и във „Видеа & Настройки“.
                          </>
                        )
                      ) : (
                        <>
                          💡 За максимална скорост на iPhone дръж Safari отворен (или включи{" "}
                          <strong>Плаващ прозорец PiP</strong>). За рендер при затворен Safari
                          използвай <strong>☁️ 24/7 Облак</strong>.
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Finished Result & QA Scorecard */}
              {renderResult && (
                <div className="presenter-result-card">
                  <div className="presenter-result-header">
                    <CheckCircle2 size={16} style={{ color: "var(--status-emerald)" }} />
                    <strong>
                      Готово видео!
                      {renderResult.qaReport ? ` • QA ${renderResult.qaReport.score}/100` : ""}
                    </strong>
                  </div>

                  {renderResult.qaReport && (
                    <div className="presenter-qa-grid">
                      <span>📐 {renderResult.qaReport.resolution}</span>
                      <span>🎞️ {renderResult.qaReport.fps} FPS</span>
                      <span>
                        💎 {renderResult.qaReport.videoBitrateMbps} Mbps{" "}
                        {renderResult.qaReport.codec.toUpperCase()}
                      </span>
                      <span>🔊 {renderResult.qaReport.integratedLufs?.toFixed(1) ?? "-14.0"} LUFS</span>
                      <span>⬛ {renderResult.qaReport.blackFramesCount} черни</span>
                      <span>✅ 100% Халал</span>
                    </div>
                  )}

                  <div className="presenter-summary-lists">
                    <div>
                      <strong>Приложено:</strong> {renderResult.appliedEditsBg.join(" • ")}
                    </div>
                    {renderResult.skippedEditsBg.length > 0 && (
                      <div style={{ color: "var(--text-secondary)" }}>
                        <strong>Пропуснато (не беше нужно):</strong>{" "}
                        {renderResult.skippedEditsBg.join(" • ")}
                      </div>
                    )}
                  </div>

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={(e) => {
                        const isWebm = Boolean(renderResult.videoMimeType?.includes("webm"));
                        const actualFps = Math.round(
                          renderResult.qaReport?.fps || options.targetFps || 60,
                        );
                        void downloadMediaSafely(
                          {
                            kind: "video",
                            jobId: renderResult.jobId,
                            blob: renderResult.videoBlob,
                            url: renderResult.videoUrl,
                            ext: isWebm ? "webm" : "mp4",
                            mimeType:
                              renderResult.videoMimeType || (isWebm ? "video/webm" : "video/mp4"),
                            fileName: `IS_AUTO_Presenter_${options.carTitle || filename || renderResult.jobId}_1080p_${actualFps}fps`,
                          },
                          e,
                        ).then((dl) => {
                          if (!dl.ok && dl.error) {
                            setErrorMsg(dl.error);
                          }
                        });
                      }}
                    >
                      <Download size={14} /> Изтегли 1080p •{" "}
                      {Math.round(renderResult.qaReport?.fps || options.targetFps || 60)} FPS{" "}
                      {renderResult.videoMimeType?.includes("webm") ? "Видео" : "MP4"}
                    </button>

                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        if (renderResult.srtUrl) {
                          const a = document.createElement("a");
                          a.href = renderResult.srtUrl;
                          a.download = `IS_AUTO_${(options.carTitle || renderResult.jobId).replace(/[^\p{L}\p{N}_-]+/gu, "_")}.srt`;
                          a.click();
                        } else {
                          handleDownloadSrt();
                        }
                      }}
                    >
                      <FileText size={14} /> Изтегли .SRT
                    </button>
                  </div>

                  <video
                    src={renderResult.videoUrl}
                    poster={renderResult.coverUrl}
                    controls
                    playsInline
                    style={{
                      marginTop: 10,
                      width: "100%",
                      maxHeight: 340,
                      borderRadius: 10,
                      background: "#05070b",
                    }}
                  />
                </div>
              )}
              </div>
            </div>
          </div>

          {/* RIGHT: Interactive Subtitle Timeline + Subtitle Style + Cue Editor + Diagnostics */}
          <div className="presenter-controls-col">
            {/* 0. Visual Interactive Drag-and-Drop Subtitle Timeline */}
            <div className="presenter-mobile-order-timeline">
              <SubtitleTimelineEditor
                cues={cues}
                callouts={callouts}
                durationSec={effectiveDurationSec}
                currentTime={currentTime}
                isPlaying={isPlaying}
                selectedCueId={selectedCueId}
                onSelectCue={setSelectedCueId}
                onCuesChange={handleTimelineCuesChange}
                onCalloutsChange={setCallouts}
                onSeek={handleTimelineSeek}
                onScrubEnd={finishScrub}
                onTogglePlay={togglePlay}
                onAddCueAtTime={(t) => handleAddManualCue(t)}
                onDeleteCue={handleDeleteCue}
                onEditCueText={handleCueTextChange}
                onUndo={handleUndoCues}
                onRedo={handleRedoCues}
                canUndo={cueUndoStack.length > 0}
                canRedo={cueRedoStack.length > 0}
                waveformPeaks={waveformPeaks}
                silenceRanges={activeDiagnostics.silenceRanges}
                hasManualTimingEdits={hasManualTimingEdits}
                timelineKey={sessionId || sourceUrl}
                disabled={rendering}
              />
            </div>

            {/* 1. AI Subtitles & Style Card */}
            <div className="panel presenter-mobile-order-subtitles" style={{ padding: 16 }}>
              <div className="presenter-section-head">
                <strong>
                  <Wand2 size={15} /> Професионални БГ Субтитри
                </strong>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button
                    id="btn-presenter-transcribe"
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={transcribing || !activeDiagnostics.hasAudio}
                    onClick={() => void handleAutoTranscribe()}
                  >
                    <Sparkles size={14} />
                    {transcribing
                      ? "AI транскрибира на български..."
                      : "✨ Авто БГ Субтитри (AI)"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => srtInputRef.current?.click()}
                  >
                    📥 Импорт .SRT
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setShowInlineKeyBox((v) => !v)}
                    title="Настрой Gemini API ключ за автоматична БГ транскрипция"
                  >
                    <KeyRound size={13} /> {hasUsableGeminiKey ? "✓ Gemini ключ" : "Добави Gemini ключ"}
                  </button>
                  <input
                    ref={srtInputRef}
                    type="file"
                    accept=".srt,text/plain"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleImportSrtFile(f);
                      e.currentTarget.value = "";
                    }}
                  />
                  {cues.length > 0 && (
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={aligningNeural || transcribing || !activeDiagnostics.hasAudio}
                        onClick={() => void handleNeuralAlignCues()}
                        title="Заключи всяка дума към реалния глас с OmniASR Neural CTC (ms точност) — идеално след редакция или импорт на .SRT"
                      >
                        {aligningNeural ? "⏳ Neural Синхрон..." : "🎯 Neural Синхрон (ms)"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={handleApplyGlossaryAll}
                        title="Поправи автомобилни термини (AMG, 4MATIC, к.с., €)"
                      >
                        🔧 Авто Речник
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={handleDownloadSrt}
                      >
                        📤 .SRT
                      </button>
                    </>
                  )}
                </div>
              </div>

              {(!hasUsableGeminiKey || showInlineKeyBox) && (
                <div
                  style={{
                    marginBottom: 12,
                    padding: "10px 12px",
                    borderRadius: 10,
                    background: "rgba(56, 189, 248, 0.08)",
                    border: "1px solid rgba(56, 189, 248, 0.32)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                    🔑 Постави <strong>Gemini API ключ</strong> (от Google AI Studio, започва с{" "}
                    <code>AIza...</code>) за мигновени автоматични БГ субтитри с точност до дума:
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <input
                      type="password"
                      className="studio-input"
                      style={{ flex: "1 1 220px" }}
                      placeholder="AIzaSy..."
                      value={inlineGeminiKey}
                      onChange={(e) => setInlineGeminiKey(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={savingKey || transcribing}
                      onClick={() => void handleSaveInlineGeminiKey()}
                    >
                      {savingKey ? "Записвам..." : "Запази и Генерирай Субтитри"}
                    </button>
                  </div>
                </div>
              )}

              {aligningNeural && alignStatus && (
                <div style={{ fontSize: 12, color: "#38bdf8", marginBottom: 10 }}>
                  {alignStatus}
                </div>
              )}

              {transcribeModel && !aligningNeural && (
                <div style={{ fontSize: 12, color: "var(--status-emerald)", marginBottom: 10 }}>
                  ✅ Транскрибирано с {transcribeModel} • {cues.length} реплики • Приложен IS AUTO Автомобилен Речник
                </div>
              )}

              {/* Style & Formatting Controls */}
              <div className="presenter-style-grid">
                <div>
                  <label className="presenter-mini-label">Стил субтитри (IS AUTO)</label>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {(
                      [
                        { id: "capcut_pro", label: "🔥 Pro Pop" },
                        { id: "luxury_glass", label: "💎 Luxury Glass" },
                        { id: "minimal_editorial", label: "🎬 Minimal" },
                      ] as Array<{ id: TikTokCaptionStyleId; label: string }>
                    ).map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        className={`btn btn-sm ${options.captionStyle === s.id ? "btn-primary" : "btn-secondary"}`}
                        onClick={() => setOptions((p) => ({ ...p, captionStyle: s.id }))}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="presenter-mini-label">Регистър на буквите</label>
                  <div style={{ display: "flex", gap: 6 }}>
                    {(
                      [
                        { id: "upper", label: "ГЛАВНИ" },
                        { id: "smart", label: "Умен" },
                        { id: "sentence", label: "Нормален" },
                      ] as Array<{ id: PresenterSubtitleCase; label: string }>
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className={`btn btn-sm ${options.subtitleCase === m.id ? "btn-primary" : "btn-ghost"}`}
                        onClick={() => setOptions((p) => ({ ...p, subtitleCase: m.id }))}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="presenter-checkbox-row">
                <label>
                  <input
                    type="checkbox"
                    checked={options.subtitlesEnabled}
                    onChange={(e) =>
                      setOptions((p) => ({ ...p, subtitlesEnabled: e.target.checked }))
                    }
                  />{" "}
                  Вгради субтитрите във видеото
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={options.faceProtectionShift}
                    onChange={(e) =>
                      setOptions((p) => ({ ...p, faceProtectionShift: e.target.checked }))
                    }
                  />{" "}
                  Защита на лицето (по-ниско в Safe-Zone)
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={options.showTopBrandBadge}
                    onChange={(e) =>
                      setOptions((p) => ({ ...p, showTopBrandBadge: e.target.checked }))
                    }
                  />{" "}
                  Горен бадж „IS AUTO • ВАРНА“
                </label>
              </div>

              {options.showTopBrandBadge && (
                <div className="presenter-brand-inputs">
                  <input
                    type="text"
                    className="studio-input"
                    placeholder="Модел (напр. Mercedes GLE 400d 4MATIC)"
                    value={options.carTitle}
                    onChange={(e) => setOptions((p) => ({ ...p, carTitle: e.target.value }))}
                  />
                  <input
                    type="text"
                    className="studio-input"
                    placeholder="Цена (напр. 64 900 €)"
                    value={options.carPriceText}
                    onChange={(e) => setOptions((p) => ({ ...p, carPriceText: e.target.value }))}
                  />
                </div>
              )}

              <div style={{ margin: "10px 0 14px" }}>
                <OverlayLayoutControls
                  value={options.overlayLayout}
                  defaultLayout={DEFAULT_PRESENTER_OVERLAY_LAYOUT}
                  onChange={updatePresenterOverlayLayout}
                  onReset={() =>
                    updatePresenterOverlayLayout({ ...DEFAULT_PRESENTER_OVERLAY_LAYOUT })
                  }
                  titleSectionLabel="🏷️ Бадж (IS AUTO • Модел & Цена)"
                  priceSectionLabel="📌 Инфо-табелки (Callouts)"
                  subtitleSectionLabel="💬 Субтитри"
                  dragModeActive={classicDragLayoutMode}
                  onToggleDragMode={() => setClassicDragLayoutMode((v) => !v)}
                  compact
                />
              </div>

              {/* Interactive Subtitle Cue List */}
              <div className="presenter-cue-header">
                <span>Списък на репликите ({cues.length} реплики)</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => handleAddManualCue()}
                >
                  <Plus size={13} /> Добави реплика
                </button>
              </div>

              {cues.length > 0 && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                    flexWrap: "wrap",
                    padding: "7px 9px",
                    marginBottom: 8,
                    borderRadius: 8,
                    background: "rgba(15, 23, 42, 0.55)",
                    border: "1px solid rgba(148, 163, 184, 0.22)",
                    fontSize: 11.5,
                  }}
                >
                  <span style={{ color: "var(--text-secondary)", fontWeight: 600 }}>
                    ⏱️ Синхрон с гласа:{" "}
                    <strong
                      style={{
                        color:
                          hasManualTimingEdits || syncOffsetSec !== 0
                            ? "#38bdf8"
                            : "var(--status-emerald)",
                      }}
                    >
                      {hasManualTimingEdits
                        ? syncOffsetSec !== 0
                          ? `✋ Ръчен (${syncOffsetSec > 0 ? "+" : ""}${syncOffsetSec.toFixed(2)}s)`
                          : "✋ Ръчен таймлайн"
                        : syncOffsetSec === 0
                          ? cuesNeuralAligned
                            ? "🎯 Neural CTC (ms)"
                            : isLowRamMobile && runtimeMode === "static_cloud"
                              ? "5ms • ☁️ Облак Neural CTC"
                              : "5ms авто"
                          : `${syncOffsetSec > 0 ? "+" : ""}${syncOffsetSec.toFixed(2)}s`}
                    </strong>
                  </span>
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => handleShiftSubtitlesSync(-0.25)}
                      title="Измести всички субтитри с 0.25 сек. по-рано"
                    >
                      -0.25s
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => handleShiftSubtitlesSync(-0.05)}
                      title="Измести всички субтитри с 0.05 сек. по-рано"
                    >
                      -0.05s
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => handleShiftSubtitlesSync(0.05)}
                      title="Измести всички субтитри с 0.05 сек. по-късно"
                    >
                      +0.05s
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => handleShiftSubtitlesSync(0.25)}
                      title="Измести всички субтитри с 0.25 сек. по-късно"
                    >
                      +0.25s
                    </button>
                    {syncOffsetSec !== 0 && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={handleResetSubtitlesSync}
                        title="Върни оригиналния синхрон"
                      >
                        ↺ 0.00s
                      </button>
                    )}
                  </div>
                </div>
              )}

              {cues.length === 0 ? (
                <div className="presenter-empty-cues">
                  Натисни <strong>„✨ Авто БГ Субтитри (AI)“</strong> за автоматична транскрипция с
                  точност до дума, импортирай <code>.srt</code> или добави реплики ръчно.
                </div>
              ) : (
                <div className="presenter-cue-list">
                  {cues.map((cue, idx) => {
                    const isActive = cue.id === activeCueId;
                    const isSelected = cue.id === selectedCueId;
                    return (
                      <div
                        key={cue.id}
                        className={`presenter-cue-item ${isActive ? "active" : ""} ${isSelected ? "selected" : ""}`}
                        onClick={() => setSelectedCueId(cue.id)}
                      >
                        <button
                          type="button"
                          className="presenter-cue-index"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedCueId(cue.id);
                            seekTo(cue.startSec + 0.03);
                          }}
                          title="Прескочи към този таб във видеото и таймлайна"
                        >
                          #{idx + 1}
                        </button>
                        <BufferedSecInput
                          step="0.05"
                          min="0"
                          className="presenter-cue-time"
                          disabled={rendering || transcribing}
                          value={cue.startSec}
                          onCommit={(val) => handleCueTimeChange(cue.id, "startSec", val)}
                        />
                        <span style={{ opacity: 0.45 }}>→</span>
                        <BufferedSecInput
                          step="0.05"
                          min="0"
                          className="presenter-cue-time"
                          disabled={rendering || transcribing}
                          value={cue.endSec}
                          onCommit={(val) => handleCueTimeChange(cue.id, "endSec", val)}
                        />
                        <input
                          type="text"
                          className="presenter-cue-text"
                          value={cue.text}
                          onFocus={() => {
                            setSelectedCueId(cue.id);
                            seekTo(cue.startSec + 0.05);
                          }}
                          onChange={(e) => handleCueTextChange(cue.id, e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteCue(cue.id);
                          }}
                          title="Изтрий репликата"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Fact Callout Pills */}
              <div className="presenter-cue-header" style={{ marginTop: 14 }}>
                <span>Акцентни инфо-табелки (Callouts — {callouts.length})</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={handleAddCallout}>
                  <Plus size={13} /> Добави табелка
                </button>
              </div>
              {callouts.length > 0 && (
                <div className="presenter-cue-list" style={{ maxHeight: 140 }}>
                  {callouts.map((co) => (
                    <div key={co.id} className="presenter-cue-item">
                      <BufferedSecInput
                        step="0.2"
                        min="0"
                        className="presenter-cue-time"
                        disabled={rendering}
                        value={co.startSec}
                        onCommit={(val) =>
                          setCallouts((prev) =>
                            prev
                              .map((x) => {
                                if (x.id !== co.id) return x;
                                const durLimit = Math.max(0.5, getEffectiveDurationSec() || 3600);
                                const nextStart = Number(
                                  Math.max(0, Math.min(durLimit - 0.25, val)).toFixed(2),
                                );
                                const nextEnd = Number(
                                  Math.min(durLimit, Math.max(x.endSec, nextStart + 0.25)).toFixed(2),
                                );
                                return { ...x, startSec: nextStart, endSec: nextEnd };
                              })
                              .sort((a, b) => a.startSec - b.startSec),
                          )
                        }
                      />
                      <span style={{ opacity: 0.45 }}>→</span>
                      <BufferedSecInput
                        step="0.2"
                        min="0"
                        className="presenter-cue-time"
                        disabled={rendering}
                        value={co.endSec}
                        onCommit={(val) =>
                          setCallouts((prev) =>
                            prev
                              .map((x) => {
                                if (x.id !== co.id) return x;
                                const durLimit = Math.max(0.5, getEffectiveDurationSec() || 3600);
                                const nextEnd = Number(
                                  Math.max(x.startSec + 0.25, Math.min(durLimit, val)).toFixed(2),
                                );
                                return { ...x, endSec: nextEnd };
                              })
                              .sort((a, b) => a.startSec - b.startSec),
                          )
                        }
                      />
                      <input
                        type="text"
                        className="presenter-cue-text"
                        value={co.text}
                        onChange={(e) =>
                          setCallouts((prev) =>
                            prev.map((x) =>
                              x.id === co.id ? { ...x, text: e.target.value } : x,
                            ),
                          )
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setCallouts((prev) => prev.filter((x) => x.id !== co.id))}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 2. Diagnostic-First Video & Audio Processing Card */}
            <div className="panel presenter-mobile-order-diagnostics" style={{ padding: 16 }}>
              <div className="presenter-section-head">
                <strong>
                  <Sliders size={15} /> Интелигентна Обработка („Само ако е нужно“)
                </strong>
                <span style={{ fontSize: 12, color: "var(--status-emerald)", fontWeight: 700 }}>
                  {effectiveEdits.appliedSummaryBg.length} активни •{" "}
                  {effectiveEdits.skippedSummaryBg.length} пропуснати
                </span>
              </div>

              {/* Diagnostic findings list */}
              <div className="presenter-diag-list">
                {activeDiagnostics.recommendations.map((rec) => (
                  <div key={rec.id} className={`presenter-diag-item sev-${rec.severity}`}>
                    <div className="presenter-diag-title">
                      <span>{rec.severity === "fix" ? "🔧" : rec.severity === "info" ? "ℹ️" : "✅"}</span>
                      <strong>{rec.labelBg}</strong>
                    </div>
                    <div className="presenter-diag-detail">{rec.detailBg}</div>
                  </div>
                ))}
              </div>

              {/* Manual Overrides */}
              <div className="presenter-overrides-box">
                <div className="presenter-toggle-row">
                  <div>
                    <div className="presenter-toggle-label">
                      IS AUTO Speech EQ + Компресор + -14 LUFS (100% Халал)
                    </div>
                    <div className="presenter-toggle-hint">
                      Изчиства бученето (90Hz/260Hz), подсилва яснотата на гласа (2.8kHz) — 0% музика
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={options.audioMastering}
                    onChange={(e) =>
                      setOptions((p) => ({ ...p, audioMastering: e.target.checked }))
                    }
                  />
                </div>

                {toggleButtonGroup(
                  "Умни срезове на паузи (Smart Jump-Cuts)",
                  options.autoTrimSilences,
                  (v) => setOptions((p) => ({ ...p, autoTrimSilences: v })),
                  activeDiagnostics.needsSilenceTrim,
                )}
                {toggleButtonGroup(
                  "Почистване на вятър / уличен шум",
                  options.autoDenoise,
                  (v) => setOptions((p) => ({ ...p, autoDenoise: v })),
                  activeDiagnostics.needsDenoise,
                )}
                {toggleButtonGroup(
                  "Face-Safe Стабилизация (≤10% кроп, 0% черни ъгли)",
                  options.autoStabilize,
                  (v) => setOptions((p) => ({ ...p, autoStabilize: v })),
                  activeDiagnostics.needsStabilization,
                )}
                {toggleButtonGroup(
                  "HDR → SDR & Фина цветокорекция (защита на кожата)",
                  options.autoColorAndHdr,
                  (v) => setOptions((p) => ({ ...p, autoColorAndHdr: v })),
                  activeDiagnostics.needsHdrTonemap || activeDiagnostics.needsColorBoost,
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
    </>
  );
};
