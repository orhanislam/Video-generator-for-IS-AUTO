import React, { useEffect, useMemo, useRef, useState } from "react";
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
  resolveEffectivePresenterEdits,
  resolvePresenterOutputSpec,
  retimeEditedCueWords,
  sanitizeGeminiApiKey,
  selectActivePresenterCueAndWord,
  shiftPresenterCuesByOffset,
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
  SAFE_ZERO_TOKEN_PRESENTER_BYTES,
  submitAndPollGitHubCloudPresenterRender,
  untrackPendingGitHubCloudJob,
  verifyGitHubCloudRenderAccess,
} from "../github-cloud-render-client";
import {
  startIosBackgroundRenderKeepAlive,
  type BackgroundKeepAliveSession,
} from "../ios-background-keepalive";
import {
  alignPresenterCuesWithNeuralCtc,
  renderPresenterVideo,
  transcribePresenterVideo,
  uploadAndDiagnosePresenterVideo,
  type PresenterRenderResult,
} from "../presenter-video-client";
import { downloadMediaSafely } from "../video-download";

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

export const PresenterVideoView: React.FC<PresenterVideoViewProps> = ({
  selectedCar,
  inventory,
  settings,
  onSaveSettings,
  onJobCompleted,
  onNotify,
}) => {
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
  const [callouts, setCallouts] = useState<PresenterCallout[]>([]);
  const [syncOffsetSec, setSyncOffsetSec] = useState<number>(0);
  const [cuesNeuralAligned, setCuesNeuralAligned] = useState<boolean>(false);
  const [hasManualTimingEdits, setHasManualTimingEdits] = useState<boolean>(false);
  const [aligningNeural, setAligningNeural] = useState<boolean>(false);
  const [alignStatus, setAlignStatus] = useState<string>("");
  const [showSafeZoneGuide, setShowSafeZoneGuide] = useState(false);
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
  const [inlineGhToken, setInlineGhToken] = useState("");
  const [savingGhToken, setSavingGhToken] = useState(false);
  const [showInlineGhTokenBox, setShowInlineGhTokenBox] = useState(false);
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
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    return () => {
      renderAbortRef.current?.abort();
      cloudReconnectAbortRef.current?.abort();
      keepAliveRef.current?.release();
      keepAliveRef.current = null;
    };
  }, []);

  const hasDirectGhToken = useMemo(
    () => Boolean(cleanGitHubToken(inlineGhToken)) || hasDirectGitHubCloudToken(settings),
    [inlineGhToken, settings],
  );
  const effectiveGhToken = useMemo(
    () => cleanGitHubToken(inlineGhToken) || cleanGitHubToken(settings?.githubCloudRenderToken),
    [inlineGhToken, settings?.githubCloudRenderToken],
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

  // Real-time 60fps overlay canvas rendering synced to <video> currentTime
  useEffect(() => {
    let rafId = 0;
    const renderLoop = () => {
      const vid = videoRef.current;
      const canvas = overlayCanvasRef.current;
      if (vid && canvas) {
        const t = vid.currentTime || 0;
        const targetW = options.aspectRatio === "16:9" ? 960 : 540;
        const targetH = options.aspectRatio === "16:9" ? 540 : 960;
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.clearRect(0, 0, targetW, targetH);
          drawPresenterOverlayFrame({
            ctx: ctx as any,
            width: targetW,
            height: targetH,
            timeSec: t,
            cues,
            callouts,
            options,
            showSafeZoneGuide,
            previewFirstWhenPaused: vid.paused,
          });
        }
      }
      rafId = requestAnimationFrame(renderLoop);
    };
    if (sourceUrl && !rendering) {
      rafId = requestAnimationFrame(renderLoop);
    }
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [sourceUrl, cues, callouts, options, showSafeZoneGuide, rendering]);

  const runTranscriptionForSession = async (args: {
    mode: "node_server" | "static_cloud";
    sid: string;
    file: File | null;
    durationSec: number;
    overrideApiKey?: string;
    carTitle?: string;
    carPriceText?: string;
    maxWordsPerCue?: number;
  }): Promise<{
    cues: PresenterSubtitleCue[];
    callouts: PresenterCallout[];
    engineSoundRanges: Array<{ startSec: number; endSec: number }>;
    modelUsed: string;
    neuralAligned?: boolean;
  }> => {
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
        onStatus: (msg) => setTranscribeStatus(msg),
      });
      setCues(res.cues);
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
          const vid = videoRef.current;
          if (vid && vid.paused && vid.currentTime < 0.25) {
            const targetT = Math.min(
              Math.max(0, vid.duration || res.cues[0].endSec),
              res.cues[0].startSec + 0.06,
            );
            vid.currentTime = targetT;
            setCurrentTime(targetT);
          }
        }, 60);
      }

      onNotify?.(
        `✨ Генерирани ${res.cues.length} синхронизирани БГ субтитри (${res.modelUsed}) + IS AUTO Речник.`,
      );
      return res;
    } catch (err: any) {
      const msg = err?.message || "Грешка при автоматичната транскрипция.";
      setErrorMsg(msg);
      if (/API|ключ|key/i.test(msg)) {
        setShowInlineKeyBox(true);
      }
      throw err;
    } finally {
      setTranscribing(false);
      setTranscribeStatus("");
    }
  };

  const handleVideoFileChosen = async (file: File) => {
    setErrorMsg("");
    setRenderResult(null);
    setUploading(true);
    try {
      const res = await uploadAndDiagnosePresenterVideo(file, options.aspectRatio);
      setRuntimeMode(res.mode);
      setSessionId(res.sessionId);
      setSourceFile(file);
      setFilename(res.filename);
      setSourceUrl(res.sourceUrl);
      setDiagnostics(res.diagnostics);
      setCues([]);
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

  const handleNeuralAlignCues = async () => {
    if (!sessionId || !activeDiagnostics || cues.length === 0) return;
    setErrorMsg("");
    setAligningNeural(true);
    setAlignStatus("🎯 Зареждам OmniASR Neural CTC за ms синхронизация...");
    try {
      const res = await alignPresenterCuesWithNeuralCtc({
        mode: runtimeMode,
        sessionId,
        file: sourceFile,
        cues,
        durationSec: activeDiagnostics.durationSec,
        onStatus: (msg) => setAlignStatus(msg),
      });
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
      setErrorMsg(err?.message || "Грешка при Neural CTC синхронизация на субтитрите.");
    } finally {
      setAligningNeural(false);
      setAlignStatus("");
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

  const handleSaveInlineGhToken = async () => {
    const clean = cleanGitHubToken(inlineGhToken);
    if (!clean) {
      setErrorMsg("Моля, постави валиден GitHub Personal Access Token (ghp_... или github_pat_...).");
      return;
    }
    setSavingGhToken(true);
    setErrorMsg("");
    try {
      const repo = resolveGitHubCloudRepo(settings);
      const verified = await verifyGitHubCloudRenderAccess(clean, repo);
      if (onSaveSettings) {
        await onSaveSettings({
          githubCloudRenderToken: clean,
          githubCloudRenderRepo: repo,
          preferCloudRender24x7: true,
        });
      }
      setShowInlineGhTokenBox(false);
      setRenderLocation("cloud_24_7");
      onNotify?.(verified.messageBg);
    } catch (err: any) {
      setErrorMsg(err?.message || "Неуспешна проверка на GitHub токена.");
    } finally {
      setSavingGhToken(false);
    }
  };

  const handleShiftSubtitlesSync = (deltaSec: number) => {
    if (cues.length === 0) return;
    setCues((prev) =>
      shiftPresenterCuesByOffset(prev, deltaSec, activeDiagnostics?.durationSec),
    );
    setSyncOffsetSec((prev) => Number((prev + deltaSec).toFixed(2)));
    setHasManualTimingEdits(true);
  };

  const handleResetSubtitlesSync = () => {
    if (cues.length === 0 || syncOffsetSec === 0) return;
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
      setCues(parsed);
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
    setCues((prev) =>
      prev.map((c) => retimeEditedCueWords(c, applyIsAutoBulgarianGlossary(c.text))),
    );
    onNotify?.("🔧 Приложен е IS AUTO Автомобилен Речник върху всички субтитри.");
  };

  const handleCueTextChange = (cueId: string, newText: string) => {
    setCues((prev) =>
      prev.map((c) => (c.id === cueId ? retimeEditedCueWords(c, newText) : c)),
    );
    setCuesNeuralAligned(false);
  };

  const handleCueTimeChange = (cueId: string, field: "startSec" | "endSec", val: number) => {
    if (!Number.isFinite(val) || val < 0) return;
    setCues((prev) =>
      prev.map((c) => {
        if (c.id !== cueId) return c;
        const startSec = field === "startSec" ? val : c.startSec;
        const endSec = field === "endSec" ? Math.max(startSec + 0.15, val) : Math.max(startSec + 0.15, c.endSec);
        return retimeEditedCueWords({ ...c, startSec, endSec }, c.text);
      }),
    );
    setHasManualTimingEdits(true);
  };

  const handleAddManualCue = () => {
    const startSec = Number(currentTime.toFixed(2));
    const endSec = Number(
      Math.min(activeDiagnostics?.durationSec || startSec + 3, startSec + 2.5).toFixed(2),
    );
    const newCue = retimeEditedCueWords(
      {
        id: `cue_${Date.now()}`,
        startSec,
        endSec: Math.max(startSec + 0.5, endSec),
        text: "Нов субтитър тук",
        words: [],
      },
      "Нов субтитър тук",
    );
    setCues((prev) => [...prev, newCue].sort((a, b) => a.startSec - b.startSec));
    setHasManualTimingEdits(true);
  };

  const handleDeleteCue = (cueId: string) => {
    setCues((prev) => prev.filter((c) => c.id !== cueId));
  };

  const handleAddCallout = () => {
    const startSec = Number(currentTime.toFixed(1));
    const endSec = Number(
      Math.min(activeDiagnostics?.durationSec || startSec + 4, startSec + 3.2).toFixed(1),
    );
    setCallouts((prev) => [
      ...prev,
      {
        id: `callout_${Date.now()}`,
        startSec,
        endSec: Math.max(startSec + 1.5, endSec),
        text: options.carPriceText ? `ЦЕНА: ${options.carPriceText}` : "РЕАЛНИ КМ • БЕЗ УДАР",
      },
    ]);
  };

  const seekTo = (sec: number) => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.currentTime = Math.max(0, Math.min(vid.duration || sec, sec));
    setCurrentTime(vid.currentTime);
  };

  const togglePlay = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      void vid.play();
    } else {
      vid.pause();
    }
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

    // Pre-flight check for large (>45 MB) zero-token cloud uploads: prompt inline GitHub token immediately
    if (
      use24x7Cloud &&
      sourceFile &&
      !hasDirectGhToken &&
      sourceFile.size > MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES
    ) {
      const sizeMb = (sourceFile.size / (1024 * 1024)).toFixed(1);
      setShowInlineGhTokenBox(true);
      setErrorMsg(
        `Видеото е ${sizeMb} MB — за 24/7 Облачен рендер на видеа над 45 MB (до 500 MB, <1 сек. старт) въведи своя GitHub токен веднъж по-долу, или превключи на „📱 На телефона“.`,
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
      if (err?.message === "RENDER_ABORTED" || abortCtrl.signal.aborted) {
        onNotify?.(
          activeCloudJobIdRef.current
            ? "ℹ️ Изчакването е затворено, но задачата продължава на 24/7 сървъра."
            : "⏹️ Обработката беше спряна.",
        );
      } else if (err?.message === "PRESENTER_CLOUD_NEEDS_GITHUB_TOKEN") {
        setShowInlineGhTokenBox(true);
        const sizeMb = sourceFile ? (sourceFile.size / (1024 * 1024)).toFixed(1) : "";
        setErrorMsg(
          `Безплатният буфер без токен има лимит за големи файлове (${sizeMb} MB). Постави GitHub токен веднъж по-долу за 24/7 Облачен рендер до 500 MB (<1 сек. старт), или превключи на „📱 На телефона“.`,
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

  return (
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
            className={`presenter-dropzone ${dragOver ? "dragover" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const f = e.dataTransfer.files?.[0];
              if (f) void handleVideoFileChosen(f);
            }}
            onClick={() => fileInputRef.current?.click()}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/quicktime,video/webm,video/*,.mp4,.mov,.m4v,.webm"
              style={{ display: "none" }}
              onChange={(e) => {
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

        {errorMsg && (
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
          {/* LEFT: Live Video + Kinetic Subtitle Canvas Preview */}
          <div className="panel presenter-preview-col">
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
              onClick={togglePlay}
            >
              <video
                ref={videoRef}
                src={sourceUrl}
                playsInline
                preload="auto"
                className="presenter-stage-video"
                onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => setIsPlaying(false)}
              />
              <canvas ref={overlayCanvasRef} className="presenter-stage-overlay" />
            </div>

            {/* Playback Controls */}
            <div className="presenter-player-controls">
              <button type="button" className="btn btn-secondary btn-sm" onClick={togglePlay}>
                {isPlaying ? <Pause size={14} /> : <Play size={14} />}
                {isPlaying ? "Пауза" : "Пусни"}
              </button>
              <input
                type="range"
                min={0}
                max={Math.max(0.1, activeDiagnostics.durationSec)}
                step={0.05}
                value={currentTime}
                onChange={(e) => seekTo(Number(e.target.value))}
                style={{ flex: 1 }}
              />
              <span className="presenter-time-readout">
                {fmtSec(currentTime)} / {fmtSec(activeDiagnostics.durationSec)}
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
                            syncOffsetSec !== 0
                              ? ` (синхрон ${syncOffsetSec > 0 ? "+" : ""}${syncOffsetSec.toFixed(2)}s)`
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
                        ) : sourceFile && sourceFile.size > SAFE_ZERO_TOKEN_PRESENTER_BYTES ? (
                          <>
                            ☁️ Видеото е{" "}
                            <strong>{(sourceFile.size / (1024 * 1024)).toFixed(1)} MB</strong> — за
                            мигновен 24/7 Облачен рендер (до 500 MB) добави GitHub токен веднъж.
                          </>
                        ) : (
                          <>
                            ☁️ <strong style={{ color: "var(--status-emerald)" }}>24/7 Облак активен</strong>{" "}
                            (без токен • работи и при затворен Safari / заключен iPhone!)
                          </>
                        )}
                      </span>
                      {!hasDirectGhToken && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setShowInlineGhTokenBox((v) => !v)}
                        >
                          <KeyRound size={12} />{" "}
                          {showInlineGhTokenBox ? "Скрий" : "🔑 GitHub токен (до 500 MB)"}
                        </button>
                      )}
                    </div>
                  ) : (
                    <div style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                      📱 Рендира директно на iPhone без качване (изисква отворен Safari или плаващ прозорец PiP).
                    </div>
                  )}

                  {renderLocation === "cloud_24_7" &&
                    !hasDirectGhToken &&
                    (showInlineGhTokenBox ||
                      Boolean(sourceFile && sourceFile.size > MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES)) && (
                      <div
                        style={{
                          padding: "9px 10px",
                          borderRadius: 8,
                          background: "rgba(15, 23, 42, 0.72)",
                          border: "1px solid rgba(56, 189, 248, 0.35)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 6,
                        }}
                      >
                        <div style={{ fontSize: 11.5, color: "var(--text-secondary)", lineHeight: 1.45 }}>
                          🔑 Постави <strong>GitHub Token</strong> (<code>repo</code> +{" "}
                          <code>workflow</code>) <strong>само веднъж</strong> — запазва се на
                          телефона и отключва неограничен 24/7 облачен 60 FPS рендер до{" "}
                          <strong>500 MB</strong> със старт под 1 сек.:
                        </div>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <input
                            type="password"
                            className="studio-input"
                            style={{ flex: "1 1 200px" }}
                            placeholder="ghp_... или github_pat_..."
                            value={inlineGhToken}
                            onChange={(e) => setInlineGhToken(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={savingGhToken}
                            onClick={() => void handleSaveInlineGhToken()}
                          >
                            {savingGhToken ? "Проверявам..." : "Запази за 24/7 Облак"}
                          </button>
                        </div>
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

          {/* RIGHT: Diagnostics + Subtitle Style + Interactive Cue Editor */}
          <div className="presenter-controls-col">
            {/* 1. AI Subtitles & Style Card */}
            <div className="panel" style={{ padding: 16 }}>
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

              {errorMsg && (
                <div className="presenter-error-banner" role="alert" style={{ marginBottom: 10 }}>
                  ⚠️ {errorMsg}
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

              {/* Interactive Subtitle Cue List */}
              <div className="presenter-cue-header">
                <span>Редактор на субтитрите ({cues.length} реплики)</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={handleAddManualCue}>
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
                    <strong style={{ color: syncOffsetSec === 0 ? "var(--status-emerald)" : "#38bdf8" }}>
                      {syncOffsetSec === 0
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
                    return (
                      <div
                        key={cue.id}
                        className={`presenter-cue-item ${isActive ? "active" : ""}`}
                      >
                        <button
                          type="button"
                          className="presenter-cue-index"
                          onClick={() => seekTo(cue.startSec)}
                          title="Прескочи към този момент във видеото"
                        >
                          #{idx + 1}
                        </button>
                        <input
                          type="number"
                          step="0.1"
                          min="0"
                          className="presenter-cue-time"
                          value={cue.startSec}
                          onChange={(e) =>
                            handleCueTimeChange(cue.id, "startSec", Number(e.target.value))
                          }
                        />
                        <span style={{ opacity: 0.45 }}>→</span>
                        <input
                          type="number"
                          step="0.1"
                          min="0"
                          className="presenter-cue-time"
                          value={cue.endSec}
                          onChange={(e) =>
                            handleCueTimeChange(cue.id, "endSec", Number(e.target.value))
                          }
                        />
                        <input
                          type="text"
                          className="presenter-cue-text"
                          value={cue.text}
                          onFocus={() => seekTo(cue.startSec + 0.05)}
                          onChange={(e) => handleCueTextChange(cue.id, e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => handleDeleteCue(cue.id)}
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
                      <input
                        type="number"
                        step="0.2"
                        min="0"
                        className="presenter-cue-time"
                        value={co.startSec}
                        onChange={(e) =>
                          setCallouts((prev) =>
                            prev.map((x) =>
                              x.id === co.id ? { ...x, startSec: Number(e.target.value) } : x,
                            ),
                          )
                        }
                      />
                      <span style={{ opacity: 0.45 }}>→</span>
                      <input
                        type="number"
                        step="0.2"
                        min="0"
                        className="presenter-cue-time"
                        value={co.endSec}
                        onChange={(e) =>
                          setCallouts((prev) =>
                            prev.map((x) =>
                              x.id === co.id ? { ...x, endSec: Number(e.target.value) } : x,
                            ),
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
            <div className="panel" style={{ padding: 16 }}>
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
  );
};
