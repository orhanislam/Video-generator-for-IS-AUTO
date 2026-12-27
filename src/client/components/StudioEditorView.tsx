import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Cloud,
  Cpu,
  Download,
  Eye,
  EyeOff,
  Film,
  Image as ImageIcon,
  Pause,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Shuffle,
  Sparkles,
  Square,
  Tag,
  Trash2,
  Volume2,
  Wind,
} from "lucide-react";
import type {
  BrandingConfig,
  GeminiTextModelChoice,
  HalalAmbienceMode,
  HalalAudioLevel,
  PhotoShotTag,
  PhotoZone,
  RenderedVideoJob,
  ScriptSegment,
  StudioSettings,
  TtsEngineType,
  VideoAspectRatio,
  VideoFramingMode,
  WordTiming,
} from "../../shared/types";
import { TEXT_SCRIPT_MODEL_OPTIONS_BG } from "../../shared/gemini-model-resolver";
import {
  assignSynchronizedPhotosToSegments,
  buildBulgarianScriptWithMeta,
  buildEstimatedTimelineWordTimings,
  buildPreviewPhotoSyncPlan,
  categorizeExtras,
  clearManualTimelineOverrides,
  detectZoneFromBulgarianText,
  inferShotTagFromBulgarianLabel,
  mergeClauseWithNextInSegment,
  removeClauseFromSegment,
  setClauseBadgeOverrideInSegment,
  shiftClauseBoundaryInSegment,
  splitClauseInSegment,
  updateClauseTextInSegment,
  type ScriptHookMeta,
  type ScriptStylePreset,
  type SyncedTimelineSlot,
} from "../../shared/script-sync";
import { groupWordsIntoSubtitlePhrases } from "../../shared/acoustic-subtitle-aligner";
import { calculateCarLeasingQuote, formatBgDec2 } from "../../shared/leasing-calculator";
import {
  buildHalalAudioPreviewWav,
  resolveHalalAudioConfig,
} from "../../shared/halal-natural-audio";
import {
  formatShortZoneBadge,
  inferZoneFromShotTag,
  PHOTO_SHOT_LABELS_BG,
} from "../../shared/photo-shot-tags";
import {
  evaluateCarPriceFreshness,
  formatPriceDeltaEurBg,
  formatPriceEurBg,
} from "../../shared/price-tracker";
import { studioApi, type ClientCarListing, type ClientCarPhoto } from "../api";
import {
  hasDirectGitHubCloudToken,
  isGitHub24x7CloudRenderConfigured,
  readPendingGitHubCloudJobs,
  syncCompletedGitHubCloudRendersToVault,
  type PendingLocalGitHubCloudJob,
} from "../github-cloud-render-client";
import { clearPendingRenderCheckpoint } from "../rendered-videos-store";
import { downloadMediaSafely } from "../video-download";
import { CapCutClassicBanner, useStudioUiMode } from "./CapCutEditorShell";
import {
  OverlayLayoutControls,
  StageOverlayDragLayer,
  type StageDragHandleItem,
} from "./OverlayLayoutControls";
import { PhotoCapCutStudio } from "./PhotoCapCutStudio";
import { PhotoStudioTimeline } from "./PhotoStudioTimeline";
import { extractWaveformPeaksFromAudioBuffer } from "../../shared/pro-timeline-utils";
import {
  DEFAULT_PHOTO_OVERLAY_LAYOUT,
  normalizeVideoOverlayLayout,
  resolvePhotoVideoOverlayLayout,
  type VideoOverlayLayoutConfig,
} from "../../shared/video-overlay-layout";

const EXTERIOR_SHOT_TAG_OPTIONS: Array<{ tag: PhotoShotTag; shortBg: string }> = (
  Object.entries(PHOTO_SHOT_LABELS_BG) as Array<[PhotoShotTag, string]>
)
  .filter(([tag]) => tag.startsWith("ext_"))
  .map(([tag, full]) => ({ tag, shortBg: full.replace(/^Екстериор\s*•\s*/i, "") }));

const INTERIOR_SHOT_TAG_OPTIONS: Array<{ tag: PhotoShotTag; shortBg: string }> = (
  Object.entries(PHOTO_SHOT_LABELS_BG) as Array<[PhotoShotTag, string]>
)
  .filter(([tag]) => tag.startsWith("int_"))
  .map(([tag, full]) => ({ tag, shortBg: full.replace(/^Интериор\s*•\s*/i, "") }));

const LS_STUDIO_RECENT_HOOKS = "isauto_studio_recent_hooks_v1";

function loadRecentHookIds(): string[] {
  try {
    const raw = localStorage.getItem(LS_STUDIO_RECENT_HOOKS);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(-10) : [];
  } catch {
    return [];
  }
}

function saveRecentHookId(hookId: string): string[] {
  const next = [...loadRecentHookIds().filter((id) => id !== hookId), hookId].slice(-10);
  try {
    localStorage.setItem(LS_STUDIO_RECENT_HOOKS, JSON.stringify(next));
  } catch {}
  return next;
}

interface StudioEditorViewProps {
  car: ClientCarListing | null;
  allCars: ClientCarListing[];
  settings: StudioSettings;
  latestJobForCar: RenderedVideoJob | null;
  onSelectCar: (car: ClientCarListing) => void;
  onOpenPricesTab?: () => void;
  onCarUpdated: (car: ClientCarListing) => void;
  onJobCompleted: (job: RenderedVideoJob) => void;
  onSettingsSaved: (settings: StudioSettings) => void;
  onPublishJob: (jobId: string) => Promise<void>;
  resetStudioSignal?: number;
  readyDownloadsCount?: number;
  onClearAllDownloads?: () => Promise<void>;
  onResetVideoStudio?: () => Promise<void>;
  onDeleteJob?: (jobId: string) => Promise<void>;
}

export const StudioEditorView: React.FC<StudioEditorViewProps> = ({
  car,
  allCars,
  settings,
  latestJobForCar,
  onSelectCar,
  onOpenPricesTab,
  onCarUpdated,
  onJobCompleted,
  onSettingsSaved,
  onPublishJob,
  resetStudioSignal = 0,
  readyDownloadsCount = 0,
  onClearAllDownloads,
  onResetVideoStudio,
  onDeleteJob,
}) => {
  const [uiMode, setUiMode] = useStudioUiMode();
  const initialScript = car ? buildBulgarianScriptWithMeta(car, "luxury_review") : null;
  const [segments, setSegments] = useState<ScriptSegment[]>(() => initialScript?.segments || []);
  const [activePreset, setActivePreset] = useState<ScriptStylePreset>("luxury_review");
  const [activeHookMeta, setActiveHookMeta] = useState<ScriptHookMeta | null>(
    () => initialScript?.hookMeta || null,
  );
  const [thumbAtlas, setThumbAtlas] = useState<Record<string, string>>({});
  const [thumbsReadyCarId, setThumbsReadyCarId] = useState<string | null>(null);
  const [autoDetectZones, setAutoDetectZones] = useState(true);
  const [showFullDetails, setShowFullDetails] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<VideoAspectRatio>(settings.defaultAspectRatio);
  const [framingMode, setFramingMode] = useState<VideoFramingMode>(settings.defaultFramingMode);
  const [targetFps, setTargetFps] = useState<30 | 60>(
    settings.defaultRenderFps === 30 ? 30 : 60,
  );
  useEffect(() => {
    setTargetFps(settings.defaultRenderFps === 30 ? 30 : 60);
  }, [settings.defaultRenderFps]);
  const [ttsEngine, setTtsEngine] = useState<TtsEngineType>(settings.ttsEngine);
  const [geminiVoiceName, setGeminiVoiceName] = useState<string>(
    settings.geminiVoiceName || "Charon",
  );
  const [geminiTextModel, setGeminiTextModel] = useState<GeminiTextModelChoice>(
    settings.geminiTextModel || "auto_pro",
  );
  useEffect(() => {
    if (settings.geminiTextModel) {
      setGeminiTextModel(settings.geminiTextModel);
    }
  }, [settings.geminiTextModel]);
  const [showPreRenderTextReview, setShowPreRenderTextReview] = useState(false);
  const [lastAiTextModelUsed, setLastAiTextModelUsed] = useState<string>("");
  const [elevenLabsVoiceId, setElevenLabsVoiceId] = useState<string>(
    settings.elevenLabsVoiceId || "pNInz6obpgDQGcFmaJgB",
  );
  const [branding, setBranding] = useState<BrandingConfig>(settings.branding);
  const [classicDragLayoutMode, setClassicDragLayoutMode] = useState(false);

  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [editingApiKey, setEditingApiKey] = useState(false);
  const [loadingScript, setLoadingScript] = useState(false);
  const [reanalyzingPhotos, setReanalyzingPhotos] = useState(false);
  const [previewingAudioId, setPreviewingAudioId] = useState<string | null>(null);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
  const [audioEngineLabel, setAudioEngineLabel] = useState<string>("");
  const halalPreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const halalPreviewUrlRef = useRef<string | null>(null);

  const isStaticCloudMode = studioApi.getRuntimeMode() === "static_cloud";
  const cloud24x7Ready = isStaticCloudMode && isGitHub24x7CloudRenderConfigured(settings);
  const [renderLocation, setRenderLocation] = useState<"cloud_24_7" | "local_device">(() =>
    settings.preferCloudRender24x7 !== false &&
    studioApi.getRuntimeMode() === "static_cloud" &&
    isGitHub24x7CloudRenderConfigured(settings)
      ? "cloud_24_7"
      : "local_device",
  );
  useEffect(() => {
    if (settings.preferCloudRender24x7 === false || !cloud24x7Ready) {
      setRenderLocation("local_device");
    } else {
      setRenderLocation("cloud_24_7");
    }
  }, [settings.preferCloudRender24x7, cloud24x7Ready]);
  const activeCarIdRef = useRef<string | null>(car?.id ?? null);
  activeCarIdRef.current = car?.id ?? null;
  const unmountedRef = useRef(false);
  const reanalyzeReqIdRef = useRef(0);
  const scriptReqIdRef = useRef(0);
  const previewReqIdRef = useRef(0);
  const userEditedCarIdRef = useRef<string | null>(null);
  const aiScriptCacheRef = useRef<
    Map<
      string,
      {
        segments: ScriptSegment[];
        hookMeta: ScriptHookMeta & { modelUsed?: string };
        preset: ScriptStylePreset;
        modelUsed?: string;
      }
    >
  >(new Map());
  const photoUpdateQueueRef = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      reanalyzeReqIdRef.current += 1;
      scriptReqIdRef.current += 1;
      previewReqIdRef.current += 1;
      try {
        halalPreviewAudioRef.current?.pause();
        if (halalPreviewUrlRef.current) {
          URL.revokeObjectURL(halalPreviewUrlRef.current);
          halalPreviewUrlRef.current = null;
        }
      } catch {}
      if (!cloudDetachedSafelyRef.current) {
        try {
          renderAbortRef.current?.abort();
        } catch {}
      }
    };
  }, []);
  useEffect(() => {
    // Invalidate in-flight per-car async requests when user switches to a different car
    reanalyzeReqIdRef.current += 1;
    scriptReqIdRef.current += 1;
    previewReqIdRef.current += 1;
    setReanalyzingPhotos(false);
    setLoadingScript(false);
    setPreviewingAudioId(null);
  }, [car?.id]);
  const [rendering, setRendering] = useState(false);
  const [renderPct, setRenderPct] = useState(0);
  const [renderStatusMsg, setRenderStatusMsg] = useState("");
  const [cloudDetachedSafely, setCloudDetachedSafely] = useState(false);
  const cloudDetachedSafelyRef = useRef(false);
  const [checkingCloudNow, setCheckingCloudNow] = useState(false);
  const [pendingCloudPhotoJobs, setPendingCloudPhotoJobs] = useState<PendingLocalGitHubCloudJob[]>(
    () => readPendingGitHubCloudJobs().filter((j) => j.kind === "photo_studio"),
  );
  const [activeJob, setActiveJob] = useState<RenderedVideoJob | null>(latestJobForCar);
  const [publishing, setPublishing] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "info" | "success" | "error"; text: string } | null>(
    null,
  );

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const renderAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setActiveJob(latestJobForCar);
    setPendingCloudPhotoJobs(
      readPendingGitHubCloudJobs().filter((j) => j.kind === "photo_studio"),
    );
  }, [latestJobForCar]);

  useEffect(() => {
    const refreshPending = () => {
      setPendingCloudPhotoJobs(
        readPendingGitHubCloudJobs().filter((j) => j.kind === "photo_studio"),
      );
    };
    const tid = window.setInterval(refreshPending, 5000);
    return () => window.clearInterval(tid);
  }, []);

  useEffect(() => {
    if (!resetStudioSignal) return;
    renderAbortRef.current?.abort();
    renderAbortRef.current = null;
    void clearPendingRenderCheckpoint("photo_studio");
    setRendering(false);
    setRenderPct(0);
    cloudDetachedSafelyRef.current = false;
    setCloudDetachedSafely(false);
    setRenderStatusMsg("");
    setAudioPreviewUrl(null);
    if (car) {
      const built = buildBulgarianScriptWithMeta(car, "luxury_review");
      setActivePreset("luxury_review");
      setSegments(built.segments);
      setActiveHookMeta(built.hookMeta);
    }
    setBranding(settings.branding);
    setFeedback({
      type: "success",
      text: "Видео Студиото е анулирано и нулирано успешно.",
    });
  }, [resetStudioSignal]);

  useEffect(() => {
    if (!rendering || cloudDetachedSafely || typeof window === "undefined") return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue =
        renderLocation === "cloud_24_7"
          ? "Задачата се качва към 24/7 Облака — изчакайте 2–3 сек. докато стигне 20%."
          : "Локалното видео рендиране е в ход. За да не прекъсне, изчакайте да приключи или използвайте 24/7 Облак.";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [rendering, cloudDetachedSafely, renderLocation]);

  useEffect(() => {
    setBranding(settings.branding);
  }, [settings.branding]);

  useEffect(() => {
    return () => {
      if (halalPreviewUrlRef.current) URL.revokeObjectURL(halalPreviewUrlRef.current);
    };
  }, []);

  useEffect(() => {
    setTtsEngine(settings.ttsEngine);
    if (settings.geminiVoiceName) setGeminiVoiceName(settings.geminiVoiceName);
    if (settings.elevenLabsVoiceId) setElevenLabsVoiceId(settings.elevenLabsVoiceId);
  }, [settings.ttsEngine, settings.geminiVoiceName, settings.elevenLabsVoiceId]);

  const [editingClausePicker, setEditingClausePicker] = useState<{
    segmentId: string;
    pinKey: string;
    spokenClause: string;
  } | null>(null);

  const [undoStack, setUndoStack] = useState<ScriptSegment[][]>([]);
  const [redoStack, setRedoStack] = useState<ScriptSegment[][]>([]);
  const [timelineTimeSec, setTimelineTimeSec] = useState<number>(0);
  const [timelinePlaying, setTimelinePlaying] = useState<boolean>(false);
  const [selectedTimelineSlotIdx, setSelectedTimelineSlotIdx] = useState<number>(0);
  const [monitorMode, setMonitorMode] = useState<"timeline" | "rendered">("timeline");
  const [syncedAudioScriptKey, setSyncedAudioScriptKey] = useState<string>("");
  const [syncedAudioDurationSec, setSyncedAudioDurationSec] = useState<number | null>(null);
  const timelineTimeRef = useRef<number>(0);

  const fullScriptTextKey = useMemo(
    () =>
      segments
        .map((s) => s.text.trim())
        .filter(Boolean)
        .join(" "),
    [segments],
  );

  const hasSyncedVoiceAudio = Boolean(
    audioPreviewUrl &&
      syncedAudioDurationSec &&
      syncedAudioDurationSec > 0.5 &&
      syncedAudioScriptKey === fullScriptTextKey,
  );

  const [voiceWaveformPeaks, setVoiceWaveformPeaks] = useState<number[]>([]);

  useEffect(() => {
    if (!hasSyncedVoiceAudio || !audioPreviewUrl) {
      setVoiceWaveformPeaks([]);
      return;
    }
    let cancelled = false;
    const decodePeaks = async () => {
      try {
        const res = await fetch(audioPreviewUrl);
        if (!res.ok || cancelled) return;
        const arrBuf = await res.arrayBuffer();
        if (cancelled || arrBuf.byteLength === 0) return;
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        try {
          const decoded = await ctx.decodeAudioData(arrBuf.slice(0));
          if (!cancelled) {
            setVoiceWaveformPeaks(extractWaveformPeaksFromAudioBuffer(decoded, 300));
          }
        } finally {
          void ctx.close().catch(() => {});
        }
      } catch {
        // Silently fall back to cadence peaks
      }
    };
    void decodePeaks();
    return () => {
      cancelled = true;
    };
  }, [hasSyncedVoiceAudio, audioPreviewUrl]);

  const [voicePreviewMuted, setVoicePreviewMuted] = useState<boolean>(false);
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.muted = voicePreviewMuted;
    }
  }, [voicePreviewMuted, audioPreviewUrl]);

  const effectiveTimelineDurationOverride = hasSyncedVoiceAudio
    ? syncedAudioDurationSec || undefined
    : undefined;

  const previewSyncSlots = useMemo<SyncedTimelineSlot[]>(
    () =>
      car ? buildPreviewPhotoSyncPlan(car, segments, effectiveTimelineDurationOverride) : [],
    [car, segments, effectiveTimelineDurationOverride],
  );

  const previewWordTimings = useMemo<WordTiming[]>(
    () => buildEstimatedTimelineWordTimings(segments, effectiveTimelineDurationOverride),
    [segments, effectiveTimelineDurationOverride],
  );

  const previewSubtitlePhrases = useMemo(
    () => groupWordsIntoSubtitlePhrases(previewWordTimings, aspectRatio === "9:16" ? 3 : 5),
    [previewWordTimings, aspectRatio],
  );

  const timelineTotalDurSec = useMemo(
    () =>
      previewSyncSlots.length > 0
        ? Math.max(1, previewSyncSlots[previewSyncSlots.length - 1].endSec)
        : 1,
    [previewSyncSlots],
  );

  const hasAnyManualOverrides = useMemo(
    () =>
      segments.some(
        (s) =>
          (s.clausePhotoOverrides && Object.keys(s.clausePhotoOverrides).length > 0) ||
          (s.clauseEndShiftSec && Object.keys(s.clauseEndShiftSec).length > 0) ||
          (s.clauseForcedSplits && Object.keys(s.clauseForcedSplits).length > 0) ||
          (s.clauseMergedWithNext && s.clauseMergedWithNext.length > 0) ||
          (s.clauseBadgeOverrides && Object.keys(s.clauseBadgeOverrides).length > 0),
      ),
    [segments],
  );

  const previewSyncBySegment = useMemo(() => {
    const map = new Map<string, SyncedTimelineSlot[]>();
    for (const slot of previewSyncSlots) {
      const list = map.get(slot.segmentId) || [];
      list.push(slot);
      map.set(slot.segmentId, list);
    }
    return map;
  }, [previewSyncSlots]);

  useEffect(() => {
    timelineTimeRef.current = timelineTimeSec;
  }, [timelineTimeSec]);

  // Clamp selected slot index and playhead whenever slots change (e.g. after split/merge/edit)
  useEffect(() => {
    if (previewSyncSlots.length === 0) return;
    if (selectedTimelineSlotIdx >= previewSyncSlots.length) {
      setSelectedTimelineSlotIdx(previewSyncSlots.length - 1);
    }
    if (timelineTimeRef.current > timelineTotalDurSec) {
      setTimelineTimeSec(0);
    }
  }, [previewSyncSlots.length, timelineTotalDurSec]);

  // Smooth 60fps preview playback loop (locked to real TTS audio when loaded, else estimated clock)
  useEffect(() => {
    if (!timelinePlaying) return;
    let rafId = 0;
    let lastTs = performance.now();

    const findSlotIndexAtTime = (t: number): number => {
      for (let i = 0; i < previewSyncSlots.length; i++) {
        const s = previewSyncSlots[i];
        if (t >= s.startSec && (t < s.endSec || i === previewSyncSlots.length - 1)) {
          return i;
        }
      }
      return Math.max(0, previewSyncSlots.length - 1);
    };

    const tick = (now: number) => {
      const audioEl = audioRef.current;
      let nextTime = timelineTimeRef.current;
      let finished = false;

      if (hasSyncedVoiceAudio && audioEl && !audioEl.paused) {
        nextTime = Math.min(timelineTotalDurSec, audioEl.currentTime);
        if (audioEl.ended || nextTime >= timelineTotalDurSec - 0.02) {
          finished = true;
        }
      } else {
        const dtSec = Math.min(0.12, Math.max(0, (now - lastTs) / 1000));
        lastTs = now;
        nextTime = timelineTimeRef.current + dtSec;
        if (nextTime >= timelineTotalDurSec) {
          nextTime = timelineTotalDurSec;
          finished = true;
        }
      }

      timelineTimeRef.current = nextTime;
      setTimelineTimeSec(nextTime);
      const slotIdx = findSlotIndexAtTime(nextTime);
      setSelectedTimelineSlotIdx((prev) => (prev === slotIdx ? prev : slotIdx));

      if (finished) {
        setTimelinePlaying(false);
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [timelinePlaying, hasSyncedVoiceAudio, previewSyncSlots, timelineTotalDurSec]);

  const hasConfiguredGeminiKey =
    settings.hasGeminiApiKey || (settings.geminiApiKey || "").trim().length >= 12;

  useEffect(() => {
    if (!car) return;
    userEditedCarIdRef.current = null;
    setFeedback(null);
    setAudioPreviewUrl(null);
    setSyncedAudioScriptKey("");
    setSyncedAudioDurationSec(null);
    setEditingClausePicker(null);
    setUndoStack([]);
    setRedoStack([]);
    setTimelinePlaying(false);
    setTimelineTimeSec(0);
    setSelectedTimelineSlotIdx(0);
    setMonitorMode("timeline");

    let cancelled = false;
    const reqCarId = car.id;
    const cachedAi = aiScriptCacheRef.current.get(reqCarId);
    if (cachedAi && cachedAi.segments.length > 0) {
      setActivePreset(cachedAi.preset);
      setSegments(assignSynchronizedPhotosToSegments(car, stripRenderedSegmentTimings(cachedAi.segments)));
      setActiveHookMeta(cachedAi.hookMeta);
      setLastAiTextModelUsed(cachedAi.modelUsed || cachedAi.hookMeta?.modelUsed || "");
    } else {
      // 1. Instant 0ms car-unique luxury Bulgarian baseline while AI researches web articles
      const built = buildBulgarianScriptWithMeta(car, "luxury_review");
      setActivePreset("luxury_review");
      setSegments(built.segments);
      setActiveHookMeta(built.hookMeta);
      setLastAiTextModelUsed(geminiTextModel === "template_bg" ? "template_bg" : "");
      saveRecentHookId(built.hookMeta.hookId);

      // 2. Automatically generate professional luxury AI script + real internet articles for this model
      if (hasConfiguredGeminiKey && geminiTextModel !== "template_bg") {
        const myScriptReqId = ++scriptReqIdRef.current;
        setLoadingScript(true);
        const avoidHookIds = loadRecentHookIds();
        void studioApi
          .generateScript(reqCarId, "luxury_review", {
            randomize: true,
            avoidHookIds,
            geminiTextModel,
          })
          .then((res) => {
            if (
              cancelled ||
              unmountedRef.current ||
              activeCarIdRef.current !== reqCarId ||
              scriptReqIdRef.current !== myScriptReqId ||
              userEditedCarIdRef.current === reqCarId
            ) {
              return;
            }
            if (res.segments?.length > 0 && res.usedGemini) {
              const synced = assignSynchronizedPhotosToSegments(
                car,
                stripRenderedSegmentTimings(res.segments),
              );
              setSegments(synced);
              if (res.hookMeta) {
                setActiveHookMeta(res.hookMeta);
                saveRecentHookId(res.hookMeta.hookId);
                if (res.hookMeta.modelUsed) {
                  setLastAiTextModelUsed(res.hookMeta.modelUsed);
                }
                aiScriptCacheRef.current.set(reqCarId, {
                  segments: synced,
                  hookMeta: res.hookMeta,
                  preset: "luxury_review",
                  modelUsed: res.hookMeta.modelUsed,
                });
              }
            }
          })
          .catch(() => {
            // Keep the clean 0ms luxury baseline if offline or rate-limited
          })
          .finally(() => {
            if (!unmountedRef.current && scriptReqIdRef.current === myScriptReqId) {
              setLoadingScript(false);
            }
          });
      }
    }

    // 3. Load all thumbnails in 1 single batch request (eliminates burst image requests)
    setThumbsReadyCarId(null);
    studioApi
      .getCarThumbnails(car.id)
      .then((res) => {
        if (!cancelled) {
          setThumbAtlas(res.thumbnails || {});
          setThumbsReadyCarId(car.id);
        }
      })
      .catch(() => {
        if (!cancelled) setThumbsReadyCarId(car.id);
      });

    return () => {
      cancelled = true;
    };
  }, [car?.id, hasConfiguredGeminiKey]);

  if (!car) {
    return (
      <div className="panel" style={{ padding: "48px 24px", textAlign: "center" }}>
        <h2 style={{ marginTop: 0 }}>Изберете автомобил за Видео Студиото</h2>
        <p style={{ color: "var(--text-secondary)" }}>
          Изберете кола от секция „Автопарк & Сканер“, за да класифицирате снимките и да генерирате
          синхронизирана видео реклама.
        </p>
      </div>
    );
  }

  const thumbsReady = thumbsReadyCarId === car.id;
  const getThumbSrc = (p: ClientCarPhoto) =>
    thumbAtlas[p.id] || (thumbsReady ? p.localPreviewUrl || p.url : "");
  const exteriorPhotos = car.photos.filter((p) => p.zone === "exterior");
  const interiorPhotos = car.photos.filter((p) => p.zone === "interior");
  const activeCarPhotos = car.photos.filter((p) => !p.excluded);
  const photoById = new Map<string, ClientCarPhoto>(car.photos.map((p) => [p.id, p]));

  const stripRenderedSegmentTimings = (segs: ScriptSegment[]): ScriptSegment[] =>
    segs.map(({ startSec: _s, endSec: _e, durationSec: _d, ...rest }) => rest);

  const enqueuePhotoUpdate = (
    reqCarId: string,
    task: () => Promise<{ car: ClientCarListing }>,
  ): Promise<void> => {
    const next = photoUpdateQueueRef.current
      .catch(() => {})
      .then(async () => {
        try {
          const res = await task();
          onCarUpdated(res.car);
          if (!unmountedRef.current && activeCarIdRef.current === reqCarId) {
            setSegments((prev) => assignSynchronizedPhotosToSegments(res.car, prev));
          }
        } catch (err: any) {
          if (!unmountedRef.current && activeCarIdRef.current === reqCarId) {
            setFeedback({
              type: "error",
              text: err?.message || "Грешка при запазване на промяната по снимката.",
            });
          }
        }
      });
    photoUpdateQueueRef.current = next;
    return next;
  };

  const handlePhotoZoneSwap = async (photo: ClientCarPhoto) => {
    const reqCarId = car.id;
    const nextZone: PhotoZone = photo.zone === "exterior" ? "interior" : "exterior";
    const nextTag: PhotoShotTag = nextZone === "interior" ? "int_cockpit" : "ext_front_34";
    const optimisticCar: ClientCarListing = {
      ...car,
      photos: car.photos.map((p) =>
        p.id === photo.id
          ? {
              ...p,
              zone: nextZone,
              shotTag: nextTag,
              shotLabelBg: PHOTO_SHOT_LABELS_BG[nextTag],
              exactBadgeBg: formatShortZoneBadge(nextZone, nextTag),
              manualOverride: true,
              visionVerified: true,
            }
          : p,
      ),
    };
    onCarUpdated(optimisticCar);
    setSegments((prev) => assignSynchronizedPhotosToSegments(optimisticCar, prev));
    await enqueuePhotoUpdate(reqCarId, () =>
      studioApi.updatePhoto(reqCarId, photo.id, { zone: nextZone, shotTag: nextTag }),
    );
  };

  const handlePhotoShotTagChange = async (photo: ClientCarPhoto, nextTag: PhotoShotTag) => {
    const reqCarId = car.id;
    const nextZone: PhotoZone = inferZoneFromShotTag(nextTag) || photo.zone;
    const nextBadge = formatShortZoneBadge(nextZone, nextTag);
    const optimisticCar: ClientCarListing = {
      ...car,
      photos: car.photos.map((p) =>
        p.id === photo.id
          ? {
              ...p,
              zone: nextZone,
              shotTag: nextTag,
              shotLabelBg: PHOTO_SHOT_LABELS_BG[nextTag],
              exactBadgeBg: nextBadge,
              manualOverride: true,
              visionVerified: true,
            }
          : p,
      ),
    };
    onCarUpdated(optimisticCar);
    setSegments((prev) => assignSynchronizedPhotosToSegments(optimisticCar, prev));
    await enqueuePhotoUpdate(reqCarId, () =>
      studioApi.updatePhoto(reqCarId, photo.id, {
        zone: nextZone,
        shotTag: nextTag,
      }),
    );
  };

  const handlePhotoExcludeToggle = async (photo: ClientCarPhoto) => {
    const reqCarId = car.id;
    const nextExcluded = !photo.excluded;
    const optimisticCar: ClientCarListing = {
      ...car,
      photos: car.photos.map((p) => (p.id === photo.id ? { ...p, excluded: nextExcluded } : p)),
    };
    onCarUpdated(optimisticCar);
    setSegments((prev) => assignSynchronizedPhotosToSegments(optimisticCar, prev));
    await enqueuePhotoUpdate(reqCarId, () =>
      studioApi.updatePhoto(reqCarId, photo.id, { excluded: nextExcluded }),
    );
  };

  const handleEditPhotoBadge = async (photo: ClientCarPhoto) => {
    const reqCarId = car.id;
    const current = formatShortZoneBadge(photo.zone, photo.shotTag, photo.exactBadgeBg);
    const shortCurrent = current.replace(/^(?:ЕКСТЕРИОР|ИНТЕРИОР)\s*•\s*/i, "");
    const edited = window.prompt(
      `Какво точно се вижда на тази снимка? (показва се горе вдясно и се използва за 1:1 синхрон по детайли):`,
      shortCurrent,
    );
    if (edited === null) return;
    const trimmed = edited.trim();
    const inferred = trimmed ? inferShotTagFromBulgarianLabel(trimmed, photo.zone) : null;
    const nextZone = inferred?.zone || photo.zone;
    const nextTag = inferred?.shotTag || photo.shotTag;
    const formatted = formatShortZoneBadge(nextZone, nextTag, trimmed);
    const optimisticCar: ClientCarListing = {
      ...car,
      photos: car.photos.map((p) =>
        p.id === photo.id
          ? {
              ...p,
              zone: nextZone,
              ...(nextTag
                ? { shotTag: nextTag, shotLabelBg: PHOTO_SHOT_LABELS_BG[nextTag] }
                : {}),
              exactBadgeBg: formatted,
              manualOverride: true,
              visionVerified: true,
            }
          : p,
      ),
    };
    onCarUpdated(optimisticCar);
    setSegments((prev) => assignSynchronizedPhotosToSegments(optimisticCar, prev));
    await enqueuePhotoUpdate(reqCarId, () =>
      studioApi.updatePhoto(reqCarId, photo.id, {
        zone: nextZone,
        ...(nextTag ? { shotTag: nextTag } : {}),
        exactBadgeBg: trimmed,
      }),
    );
  };

  const commitSegmentsUpdate = (
    updater: (prev: ScriptSegment[]) => ScriptSegment[],
    options?: { recordUndo?: boolean },
  ) => {
    userEditedCarIdRef.current = car.id;
    const shouldRecord = options?.recordUndo !== false;
    if (shouldRecord) {
      const snapshot = segments;
      setUndoStack((hist) => [...hist.slice(-29), snapshot]);
      setRedoStack([]);
    }
    setSegments((prev) => {
      const nextRaw = stripRenderedSegmentTimings(updater(prev));
      return assignSynchronizedPhotosToSegments(car, nextRaw);
    });
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((hist) => hist.slice(0, -1));
    setRedoStack((hist) => [...hist.slice(-29), segments]);
    setSegments(assignSynchronizedPhotosToSegments(car, stripRenderedSegmentTimings(previous)));
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((hist) => hist.slice(0, -1));
    setUndoStack((hist) => [...hist.slice(-29), segments]);
    setSegments(assignSynchronizedPhotosToSegments(car, stripRenderedSegmentTimings(next)));
  };

  const handlePinClausePhoto = (segmentId: string, pinKey: string, photoId: string | null) => {
    if (!pinKey) return;
    commitSegmentsUpdate((prev) =>
      prev.map((s) => {
        if (s.id !== segmentId) return s;
        const nextOverrides = { ...(s.clausePhotoOverrides || {}) };
        if (photoId) {
          nextOverrides[pinKey] = photoId;
        } else {
          delete nextOverrides[pinKey];
        }
        return {
          ...s,
          clausePhotoOverrides: Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
        };
      }),
    );
    setEditingClausePicker(null);
    setMonitorMode("timeline");
  };

  const handleShiftSlotBoundary = (
    segmentId: string,
    pinKey: string,
    nextShiftSec: number,
    options?: { recordUndo?: boolean },
  ) => {
    commitSegmentsUpdate(
      (prev) =>
        prev.map((s) =>
          s.id === segmentId ? shiftClauseBoundaryInSegment(s, pinKey, nextShiftSec) : s,
        ),
      { recordUndo: options?.recordUndo !== false },
    );
    setMonitorMode("timeline");
  };

  const handleSplitSlot = (
    segmentId: string,
    pinKey: string,
    wordCount: number,
    splitWordIndex?: number,
  ) => {
    commitSegmentsUpdate((prev) =>
      prev.map((s) =>
        s.id === segmentId ? splitClauseInSegment(s, pinKey, wordCount, splitWordIndex) : s,
      ),
    );
    setMonitorMode("timeline");
  };

  const handleMergeSlotWithNext = (
    segmentId: string,
    pinKey: string,
    forcedSplitParentKey?: string,
    nextForcedSplitParentKey?: string,
  ) => {
    commitSegmentsUpdate((prev) =>
      prev.map((s) =>
        s.id === segmentId
          ? mergeClauseWithNextInSegment(
              s,
              pinKey,
              forcedSplitParentKey,
              nextForcedSplitParentKey,
            )
          : s,
      ),
    );
    setMonitorMode("timeline");
  };

  const handleEditSlotClauseText = (
    segmentId: string,
    oldClauseText: string,
    newClauseText: string,
    forcedSplitParentKey?: string,
  ) => {
    commitSegmentsUpdate((prev) =>
      prev.map((s) =>
        s.id === segmentId
          ? updateClauseTextInSegment(
              s,
              oldClauseText,
              newClauseText,
              autoDetectZones,
              forcedSplitParentKey,
            )
          : s,
      ),
    );
    setMonitorMode("timeline");
  };

  const handleRemoveSlotClause = (segmentId: string, clauseText: string) => {
    commitSegmentsUpdate((prev) => {
      const updated = prev
        .map((s) => (s.id === segmentId ? removeClauseFromSegment(s, clauseText) : s))
        .filter((s) => s.text.trim().length > 0);
      return updated.length > 0 ? updated : prev;
    });
    setMonitorMode("timeline");
  };

  const handleSetSlotBadgeOverride = (
    segmentId: string,
    pinKey: string,
    customBadgeBg: string | null,
  ) => {
    commitSegmentsUpdate((prev) =>
      prev.map((s) =>
        s.id === segmentId ? setClauseBadgeOverrideInSegment(s, pinKey, customBadgeBg) : s,
      ),
    );
    setMonitorMode("timeline");
  };

  const handleResetAllManualOverrides = () => {
    commitSegmentsUpdate((prev) => clearManualTimelineOverrides(prev));
    setFeedback({
      type: "info",
      text: "Всички ръчни промени на таймлайна бяха върнати към автоматичен AI синхрон (можете да отмените с Ctrl+Z).",
    });
  };

  const handleSeekTimeline = (
    timeSec: number,
    opts?: { fromScrub?: boolean; keepPlaying?: boolean },
  ) => {
    const clamped = Math.max(0, Math.min(timelineTotalDurSec, timeSec));
    timelineTimeRef.current = clamped;
    setTimelineTimeSec(clamped);
    setMonitorMode("timeline");
    if (hasSyncedVoiceAudio && audioRef.current) {
      try {
        audioRef.current.currentTime = Math.min(
          audioRef.current.duration || clamped,
          clamped,
        );
        if (opts?.keepPlaying && timelinePlaying && audioRef.current.paused) {
          void audioRef.current.play().catch(() => {});
        }
      } catch {}
    }
    const idx = previewSyncSlots.findIndex(
      (s, i) => clamped >= s.startSec && (clamped < s.endSec || i === previewSyncSlots.length - 1),
    );
    if (idx >= 0) setSelectedTimelineSlotIdx(idx);
  };

  const handleSelectTimelineSlot = (slotIndex: number, seekToStart = true) => {
    if (previewSyncSlots.length === 0) return;
    const safeIdx = Math.min(previewSyncSlots.length - 1, Math.max(0, slotIndex));
    setSelectedTimelineSlotIdx(safeIdx);
    setMonitorMode("timeline");
    if (seekToStart) {
      const targetSlot = previewSyncSlots[safeIdx];
      const targetSec = Math.min(
        timelineTotalDurSec,
        targetSlot.startSec + Math.min(0.08, Math.max(0, (targetSlot.endSec - targetSlot.startSec) * 0.15)),
      );
      timelineTimeRef.current = targetSec;
      setTimelineTimeSec(targetSec);
      if (hasSyncedVoiceAudio && audioRef.current) {
        try {
          audioRef.current.currentTime = Math.min(
            audioRef.current.duration || targetSec,
            targetSec,
          );
        } catch {}
      }
    }
  };

  const handleToggleTimelinePlay = () => {
    setMonitorMode("timeline");
    if (timelinePlaying) {
      setTimelinePlaying(false);
      if (audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
      }
      return;
    }
    let startAt = timelineTimeRef.current;
    if (startAt >= timelineTotalDurSec - 0.12) {
      startAt = 0;
      timelineTimeRef.current = 0;
      setTimelineTimeSec(0);
      setSelectedTimelineSlotIdx(0);
    }
    if (hasSyncedVoiceAudio && audioRef.current) {
      try {
        audioRef.current.currentTime = startAt;
        void audioRef.current.play().catch(() => {});
      } catch {}
    }
    setTimelinePlaying(true);
  };

  const handlePlayTimelineWithVoice = async () => {
    setMonitorMode("timeline");
    if (hasSyncedVoiceAudio && audioRef.current) {
      let startAt = timelineTimeRef.current;
      if (startAt >= timelineTotalDurSec - 0.15) {
        startAt = 0;
        timelineTimeRef.current = 0;
        setTimelineTimeSec(0);
        setSelectedTimelineSlotIdx(0);
      }
      try {
        audioRef.current.currentTime = startAt;
        await audioRef.current.play();
        setTimelinePlaying(true);
        return;
      } catch {}
    }
    if (!fullScriptTextKey) return;
    await handlePreviewVoice(fullScriptTextKey, "full_script", true);
  };

  const handleReanalyzePhotosExact = async () => {
    const reqCarId = car.id;
    const myReqId = ++reanalyzeReqIdRef.current;
    setReanalyzingPhotos(true);
    setFeedback(null);
    try {
      const res = await studioApi.reanalyzeCarPhotos(reqCarId);
      onCarUpdated(res.car);
      if (
        !unmountedRef.current &&
        activeCarIdRef.current === reqCarId &&
        reanalyzeReqIdRef.current === myReqId
      ) {
        setSegments((prev) => assignSynchronizedPhotosToSegments(res.car, prev));
        setFeedback({
          type: "success",
          text: `Готово! AI разпозна с висока точност ${res.visionVerifiedCount ?? res.car.photos.length} снимки за горния индикатор.`,
        });
      }
    } catch (err: any) {
      if (
        !unmountedRef.current &&
        activeCarIdRef.current === reqCarId &&
        reanalyzeReqIdRef.current === myReqId
      ) {
        setFeedback({ type: "error", text: err?.message || "Грешка при AI анализ на снимките." });
      }
    } finally {
      if (!unmountedRef.current && reanalyzeReqIdRef.current === myReqId) {
        setReanalyzingPhotos(false);
      }
    }
  };

  const handlePreviewHalalAudio = () => {
    try {
      const cfg = resolveHalalAudioConfig(branding);
      if (!cfg.sfxEnabled && cfg.ambienceMode === "none") {
        setFeedback({
          type: "info",
          text: "Включете Натурални SFX или Природен фонов шум, за да чуете пример.",
        });
        return;
      }
      const wavAb = buildHalalAudioPreviewWav(cfg);
      const blob = new Blob([wavAb], { type: "audio/wav" });
      if (halalPreviewUrlRef.current) URL.revokeObjectURL(halalPreviewUrlRef.current);
      const url = URL.createObjectURL(blob);
      halalPreviewUrlRef.current = url;
      if (halalPreviewAudioRef.current) {
        halalPreviewAudioRef.current.pause();
      }
      const el = new Audio(url);
      halalPreviewAudioRef.current = el;
      void el.play().catch(() => {});
    } catch {}
  };

  const updateBrandingAndPersist = (patch: Partial<BrandingConfig>) => {
    const nextBranding: BrandingConfig = { ...branding, ...patch };
    setBranding(nextBranding);
    void studioApi
      .saveSettings({ branding: nextBranding })
      .then((res) => onSettingsSaved(res.settings))
      .catch(() => {});
  };

  const handleRegenerateScript = async (
    preset: ScriptStylePreset,
    overrideModelChoice?: GeminiTextModelChoice,
  ) => {
    const reqCarId = car.id;
    userEditedCarIdRef.current = null;
    const myScriptReqId = ++scriptReqIdRef.current;
    const chosenModel = overrideModelChoice || geminiTextModel;
    const previousHookText = segments[0]?.text || "";
    const recentIds = loadRecentHookIds();
    const avoidHookIds = activeHookMeta
      ? Array.from(new Set([...recentIds, activeHookMeta.hookId])).slice(-10)
      : recentIds;

    // 1. Immediate 0ms fresh non-repeating Hook & varied Bulgarian script
    const freshBuilt = buildBulgarianScriptWithMeta(car, preset, {
      randomize: true,
      avoidHookIds,
    });
    setActivePreset(preset);
    setUndoStack((hist) => [...hist.slice(-29), segments]);
    setRedoStack([]);
    setSegments(freshBuilt.segments);
    setActiveHookMeta(freshBuilt.hookMeta);
    setAudioPreviewUrl(null);
    setSyncedAudioScriptKey("");
    setSyncedAudioDurationSec(null);
    setTimelinePlaying(false);
    setTimelineTimeSec(0);
    setSelectedTimelineSlotIdx(0);
    setLastAiTextModelUsed(chosenModel === "template_bg" ? "template_bg" : "");
    saveRecentHookId(freshBuilt.hookMeta.hookId);

    // 2. Gemini AI Pro/Flash luxury copy + real internet articles when API key is configured and model !== template_bg
    const hasGemKey =
      settings.hasGeminiApiKey || (settings.geminiApiKey || "").trim().length >= 12;
    if (hasGemKey && chosenModel !== "template_bg") {
      setLoadingScript(true);
      try {
        const res = await studioApi.generateScript(reqCarId, preset, {
          randomize: true,
          avoidHookIds,
          previousHookText,
          geminiTextModel: chosenModel,
        });
        if (
          !unmountedRef.current &&
          activeCarIdRef.current === reqCarId &&
          scriptReqIdRef.current === myScriptReqId &&
          res.segments?.length > 0
        ) {
          const synced = assignSynchronizedPhotosToSegments(
            car,
            stripRenderedSegmentTimings(res.segments),
          );
          setSegments(synced);
          if (res.hookMeta?.modelUsed) {
            setLastAiTextModelUsed(res.hookMeta.modelUsed);
          }
          if (res.hookMeta) {
            setActiveHookMeta(res.hookMeta);
            saveRecentHookId(res.hookMeta.hookId);
            if (res.usedGemini) {
              aiScriptCacheRef.current.set(reqCarId, {
                segments: synced,
                hookMeta: res.hookMeta,
                preset,
                modelUsed: res.hookMeta.modelUsed,
              });
            }
          }
        }
      } catch (err: any) {
        if (!unmountedRef.current && scriptReqIdRef.current === myScriptReqId) {
          setFeedback({
            type: "info",
            text: `AI сценарият временно не отговори (${err?.message || "грешка"}) — показан е резервен луксозен вариант.`,
          });
        }
      } finally {
        if (!unmountedRef.current && scriptReqIdRef.current === myScriptReqId) {
          setLoadingScript(false);
        }
      }
    }
  };

  const handleSegmentTextChange = (segId: string, newText: string) => {
    userEditedCarIdRef.current = car.id;
    const updated = segments.map((s) => {
      if (s.id !== segId) return s;
      const nextZone = autoDetectZones ? detectZoneFromBulgarianText(newText, s.zone) : s.zone;
      return { ...s, text: newText, zone: nextZone };
    });
    setSegments(assignSynchronizedPhotosToSegments(car, stripRenderedSegmentTimings(updated)));
  };

  const handleSegmentZoneFlip = (segId: string) => {
    commitSegmentsUpdate((prev) =>
      prev.map((s) =>
        s.id === segId
          ? {
              ...s,
              zone: s.zone === "exterior" ? "interior" : "exterior",
              label:
                s.zone === "exterior"
                  ? "Интериор и екстри вътре"
                  : "Външна част и визия",
            }
          : s,
      ),
    );
  };

  const handleAddSegment = (zone: PhotoZone) => {
    commitSegmentsUpdate((prev) => [
      ...prev,
      {
        id: `seg_custom_${Date.now()}`,
        order: prev.length,
        label: zone === "interior" ? "Допълнителен интериорен акцент" : "Допълнителен външен акцент",
        zone,
        text:
          zone === "interior"
            ? "Вътре в салона се отличават удобните седалки, мултимедията и безупречната поддръжка."
            : "Отвън автомобилът привлича погледа с оригинални джанти и динамичен профил.",
        assignedPhotoIds: [],
      },
    ]);
  };

  const handleRemoveSegment = (segId: string) => {
    if (segments.length <= 1) return;
    commitSegmentsUpdate((prev) => prev.filter((s) => s.id !== segId));
  };

  const resolveSelectedVoiceParam = () =>
    ttsEngine === "gemini_studio"
      ? geminiVoiceName
      : ttsEngine === "elevenlabs"
        ? elevenLabsVoiceId
        : undefined;

  const persistPendingInlineApiKeyIfPresent = async () => {
    const trimmed = apiKeyDraft.trim();
    if (!trimmed) {
      if (
        ttsEngine !== settings.ttsEngine ||
        geminiVoiceName !== (settings.geminiVoiceName || "Charon") ||
        elevenLabsVoiceId !== (settings.elevenLabsVoiceId || "pNInz6obpgDQGcFmaJgB")
      ) {
        try {
          const res = await studioApi.saveSettings({
            ttsEngine,
            geminiVoiceName,
            elevenLabsVoiceId,
          });
          onSettingsSaved(res.settings);
        } catch {}
      }
      return;
    }
    const patch =
      ttsEngine === "gemini_studio"
        ? { geminiApiKey: trimmed, geminiVoiceName, ttsEngine }
        : ttsEngine === "elevenlabs"
          ? { elevenLabsApiKey: trimmed, elevenLabsVoiceId, ttsEngine }
          : ttsEngine === "google_cloud"
            ? { googleCloudTtsApiKey: trimmed, ttsEngine }
            : { ttsEngine };
    const res = await studioApi.saveSettings(patch);
    onSettingsSaved(res.settings);
    setApiKeyDraft("");
    setEditingApiKey(false);
  };

  const handlePreviewVoice = async (text: string, idKey: string, syncTimeline = false) => {
    const reqCarId = car.id;
    const myPreviewReqId = ++previewReqIdRef.current;
    setPreviewingAudioId(idKey);
    setFeedback(null);
    try {
      await persistPendingInlineApiKeyIfPresent();
      const res = await studioApi.previewTts({
        text,
        engine: ttsEngine,
        voiceName: resolveSelectedVoiceParam(),
        carId: reqCarId,
      });
      if (
        unmountedRef.current ||
        activeCarIdRef.current !== reqCarId ||
        previewReqIdRef.current !== myPreviewReqId
      ) {
        return;
      }
      setAudioPreviewUrl(res.audioDataUrl);
      setAudioEngineLabel(`${res.engineLabel} (${res.durationSec.toFixed(1)} сек.)`);
      if (idKey === "full_script") {
        setSyncedAudioScriptKey(fullScriptTextKey);
        setSyncedAudioDurationSec(res.durationSec);
        setMonitorMode("timeline");
        timelineTimeRef.current = 0;
        setTimelineTimeSec(0);
        setSelectedTimelineSlotIdx(0);
      } else {
        setTimelinePlaying(false);
        setSyncedAudioScriptKey("");
        setSyncedAudioDurationSec(null);
      }
      setTimeout(() => {
        if (
          unmountedRef.current ||
          activeCarIdRef.current !== reqCarId ||
          previewReqIdRef.current !== myPreviewReqId
        ) {
          return;
        }
        if (audioRef.current) {
          audioRef.current.load();
          audioRef.current
            .play()
            .then(() => {
              if (
                unmountedRef.current ||
                activeCarIdRef.current !== reqCarId ||
                previewReqIdRef.current !== myPreviewReqId
              ) {
                return;
              }
              if (idKey === "full_script" || syncTimeline) {
                setTimelinePlaying(true);
              }
            })
            .catch(() => {});
        }
      }, 60);
    } catch (err: any) {
      if (
        !unmountedRef.current &&
        activeCarIdRef.current === reqCarId &&
        previewReqIdRef.current === myPreviewReqId
      ) {
        setFeedback({ type: "error", text: err.message });
      }
    } finally {
      if (!unmountedRef.current && previewReqIdRef.current === myPreviewReqId) {
        setPreviewingAudioId(null);
      }
    }
  };

  const handleSaveInlineApiKey = async () => {
    if (!apiKeyDraft.trim()) return;
    try {
      await persistPendingInlineApiKeyIfPresent();
      setFeedback({
        type: "success",
        text:
          ttsEngine === "gemini_studio"
            ? "Google AI Studio (Gemini — Charon) API ключът е запазен успешно!"
            : ttsEngine === "elevenlabs"
              ? "ElevenLabs Multilingual v2 (Adam) API ключът е запазен успешно!"
              : "Google Cloud TTS API ключът е запазен успешно!",
      });
    } catch (err: any) {
      setFeedback({ type: "error", text: err.message });
    }
  };

  const handleCancelPhotoRender = async () => {
    const wasDetached = cloudDetachedSafelyRef.current || cloudDetachedSafely;
    renderAbortRef.current?.abort();
    renderAbortRef.current = null;
    if (!wasDetached) {
      await clearPendingRenderCheckpoint("photo_studio");
    }
    setRendering(false);
    setRenderPct(0);
    cloudDetachedSafelyRef.current = false;
    setCloudDetachedSafely(false);
    setRenderStatusMsg("");
    setPendingCloudPhotoJobs(
      readPendingGitHubCloudJobs().filter((j) => j.kind === "photo_studio"),
    );
    setFeedback({
      type: "info",
      text: wasDetached
        ? "ℹ️ Изчакването е затворено — видеото продължава да се рендира на 24/7 сървъра и ще се зареди автоматично щом приключи!"
        : "Рендирането беше анулирано.",
    });
  };

  const handleCheckCloudNow = async () => {
    const reqCarId = car.id;
    setCheckingCloudNow(true);
    try {
      const synced = await syncCompletedGitHubCloudRendersToVault(settings);
      if (unmountedRef.current) return;
      setPendingCloudPhotoJobs(
        readPendingGitHubCloudJobs().filter((j) => j.kind === "photo_studio"),
      );
      if (synced.length > 0) {
        for (const j of synced) {
          await studioApi.recordClientJob(j).catch(() => {});
          onJobCompleted(j);
        }
        if (unmountedRef.current || activeCarIdRef.current !== reqCarId) return;
        const forThisCar = synced.find((j) => j.carId === reqCarId) || synced[0];
        if (forThisCar) {
          setActiveJob(forThisCar);
          setMonitorMode("rendered");
        }
        setFeedback({
          type: "success",
          text: `✅ Готово 60 FPS видео от 24/7 Облака е изтеглено и запазено на устройството!`,
        });
      } else if (activeCarIdRef.current === reqCarId) {
        setFeedback({
          type: "info",
          text: "☁️ 24/7 сървърът все още обработва видеото — може да затворите Safari, ще се изтегли автоматично щом приключи.",
        });
      }
    } catch (err: any) {
      if (!unmountedRef.current && activeCarIdRef.current === reqCarId) {
        setFeedback({ type: "error", text: err?.message || "Грешка при проверка на 24/7 Облака." });
      }
    } finally {
      if (!unmountedRef.current) {
        setCheckingCloudNow(false);
      }
    }
  };

  const handleRenderVideo = async () => {
    const reqCarId = car.id;
    setTimelinePlaying(false);
    const abortCtrl = new AbortController();
    renderAbortRef.current = abortCtrl;
    const useCloud24x7 = renderLocation === "cloud_24_7" && cloud24x7Ready;
    let detachedInThisRun = false;
    setRendering(true);
    setRenderPct(4);
    cloudDetachedSafelyRef.current = false;
    setCloudDetachedSafely(false);
    setFeedback(null);
    setRenderStatusMsg(
      useCloud24x7
        ? "☁️ Изпращам снимките и таймлайна към 24/7 Облака (изчакайте 2–3 сек. до 20%)..."
        : ttsEngine === "gemini_studio"
          ? "Синтезиране на студиен глас Charon + Shure SM7B (Google AI Studio)..."
          : ttsEngine === "elevenlabs"
            ? "Синтезиране на студиен глас Adam + Shure SM7B (ElevenLabs Multilingual v2)..."
            : "Синтезиране на българско озвучаване и рендиране на 1080p HD видео...",
    );

    // Poll job progress every 1.4s ONLY in Node server mode (never hammer IndexedDB every 1.4s on mobile Safari!)
    const poll =
      studioApi.getRuntimeMode() === "node_server"
        ? window.setInterval(async () => {
            try {
              const res = await studioApi.getJobs();
              if (unmountedRef.current || activeCarIdRef.current !== reqCarId) return;
              const running = res.jobs.find(
                (j) =>
                  j.carId === reqCarId &&
                  (j.status === "synthesizing_tts" || j.status === "rendering_video"),
              );
              if (running) {
                setRenderPct(running.progress || 0);
                setRenderStatusMsg(`${running.stageMessage} (${running.progress}%)`);
              }
            } catch {}
          }, 1400)
        : null;

    try {
      await persistPendingInlineApiKeyIfPresent();
      const res = await studioApi.renderVideo(
        {
          carId: reqCarId,
          segments,
          aspectRatio,
          framingMode,
          targetFps,
          renderLocation: useCloud24x7 ? "cloud_24_7" : "local_device",
          ttsEngine,
          voiceName: resolveSelectedVoiceParam(),
          branding,
        },
        (pct, stage) => {
          if (unmountedRef.current || activeCarIdRef.current !== reqCarId) return;
          setRenderPct(pct);
          setRenderStatusMsg(`${stage} (${pct}%)`);
          const stageConfirmsCloudHandover =
            stage.includes("В 24/7 ОБЛАКА Е") ||
            stage.includes("В ОБЛАКА Е") ||
            stage.includes("24/7 Облачният сървър") ||
            stage.includes("24/7 GitHub сървърът") ||
            stage.includes("24/7 облачната опашка");
          if (useCloud24x7 && stageConfirmsCloudHandover) {
            detachedInThisRun = true;
            cloudDetachedSafelyRef.current = true;
            setCloudDetachedSafely(true);
            setPendingCloudPhotoJobs(
              readPendingGitHubCloudJobs().filter((j) => j.kind === "photo_studio"),
            );
          }
        },
        abortCtrl.signal,
      );
      onJobCompleted(res.job);
      if (!unmountedRef.current && activeCarIdRef.current === reqCarId) {
        setActiveJob(res.job);
        setMonitorMode("rendered");
        if (Array.isArray(res.job.segments) && res.job.segments.length > 0) {
          setSegments(stripRenderedSegmentTimings(res.job.segments));
        }
        setPendingCloudPhotoJobs(
          readPendingGitHubCloudJobs().filter((j) => j.kind === "photo_studio"),
        );
        setFeedback({
          type: "success",
          text: `Готово! Рендирано ${res.job.aspectRatio} HD видео (${res.job.durationSec.toFixed(1)} сек.) с ${res.job.ttsEngineUsed}.`,
        });
      }
    } catch (err: any) {
      if (unmountedRef.current || activeCarIdRef.current !== reqCarId) {
        // Component unmounted or user switched cars while rendering
      } else if (err?.message === "RENDER_ABORTED" || err?.name === "AbortError" || abortCtrl.signal.aborted) {
        if (!detachedInThisRun) {
          setFeedback({ type: "info", text: "Рендирането беше анулирано." });
        }
      } else if (err?.message === "CLOUD_RENDER_POLL_TIMEOUT") {
        setPendingCloudPhotoJobs(
          readPendingGitHubCloudJobs().filter((j) => j.kind === "photo_studio"),
        );
        setFeedback({
          type: "info",
          text: "☁️ Видеото все още се рендира на 24/7 Облачния сървър! Можете да затворите Safari — ще се изтегли автоматично веднага щом приключи.",
        });
      } else {
        setFeedback({ type: "error", text: err.message });
      }
    } finally {
      if (poll !== null) {
        window.clearInterval(poll);
      }
      if (renderAbortRef.current === abortCtrl) {
        renderAbortRef.current = null;
        if (!unmountedRef.current) {
          setRendering(false);
          setRenderPct(0);
          cloudDetachedSafelyRef.current = false;
          setCloudDetachedSafely(false);
          setRenderStatusMsg("");
        }
      }
    }
  };

  const handlePublishActiveJob = async () => {
    if (!activeJob) return;
    const reqCarId = car.id;
    setPublishing(true);
    setFeedback(null);
    try {
      await onPublishJob(activeJob.id);
      if (!unmountedRef.current && activeCarIdRef.current === reqCarId) {
        setFeedback({
          type: "success",
          text: "Видеото и корицата са качени успешно чрез Upload-Post API и записани в защитния регистър!",
        });
      }
    } catch (err: any) {
      if (!unmountedRef.current && activeCarIdRef.current === reqCarId) {
        setFeedback({ type: "error", text: err.message });
      }
    } finally {
      if (!unmountedRef.current) {
        setPublishing(false);
      }
    }
  };

  const safeActiveSlotIdx =
    previewSyncSlots.length > 0
      ? Math.min(previewSyncSlots.length - 1, Math.max(0, selectedTimelineSlotIdx))
      : -1;
  const activeMonitorSlot =
    previewSyncSlots.find(
      (s, idx) =>
        timelineTimeSec >= s.startSec &&
        (timelineTimeSec < s.endSec || idx === previewSyncSlots.length - 1),
    ) ||
    (safeActiveSlotIdx >= 0 ? previewSyncSlots[safeActiveSlotIdx] : null);
  const activeMonitorPhoto = activeMonitorSlot
    ? photoById.get(activeMonitorSlot.photoId) || null
    : null;
  const activeMonitorPhotoSrc = activeMonitorPhoto
    ? activeMonitorPhoto.localPreviewUrl || getThumbSrc(activeMonitorPhoto) || activeMonitorPhoto.url
    : "";
  const activeMonitorBadgeText =
    activeMonitorSlot && activeMonitorPhoto
      ? formatShortZoneBadge(
          activeMonitorSlot.zone,
          activeMonitorPhoto.shotTag,
          activeMonitorSlot.customBadgeBg || activeMonitorPhoto.exactBadgeBg,
        )
      : "";
  const activeSlotProgress = activeMonitorSlot
    ? Math.max(
        0,
        Math.min(
          1,
          (timelineTimeSec - activeMonitorSlot.startSec) /
            Math.max(0.2, activeMonitorSlot.endSec - activeMonitorSlot.startSec),
        ),
      )
    : 0;
  const monitorKenBurnsScale = 1 + activeSlotProgress * 0.065;
  const activeSubtitlePhrase =
    previewSubtitlePhrases.find(
      (ph) => timelineTimeSec >= ph.startSec - 0.05 && timelineTimeSec <= ph.endSec + 0.15,
    ) ||
    (!timelinePlaying && timelineTimeSec <= 0.06 ? previewSubtitlePhrases[0] || null : null);
  const monitorLeasingQuote = calculateCarLeasingQuote(car);
  const hasCompletedRenderedVideo = Boolean(
    !rendering && activeJob && activeJob.status === "completed" && activeJob.videoUrl,
  );
  const showRenderedVideoInMonitor = hasCompletedRenderedVideo && monitorMode === "rendered";

  if (uiMode === "capcut") {
    return (
      <>
        {audioPreviewUrl && (
          <audio
            ref={audioRef}
            src={audioPreviewUrl}
            style={{ display: "none" }}
            onPlay={() => {
              if (hasSyncedVoiceAudio) setTimelinePlaying(true);
            }}
            onPause={() => {
              if (hasSyncedVoiceAudio) setTimelinePlaying(false);
            }}
            onEnded={() => {
              if (hasSyncedVoiceAudio) setTimelinePlaying(false);
            }}
            onSeeked={(e) => {
              if (hasSyncedVoiceAudio) {
                const t = e.currentTarget.currentTime;
                timelineTimeRef.current = t;
                setTimelineTimeSec(t);
              }
            }}
          />
        )}
        <PhotoCapCutStudio
          car={car}
          allCars={allCars}
          settings={settings}
          segments={segments}
          slots={previewSyncSlots}
          totalDurationSec={timelineTotalDurSec}
          currentTimeSec={timelineTimeSec}
          isPlaying={timelinePlaying}
          hasSyncedVoiceAudio={hasSyncedVoiceAudio}
          voiceWaveformPeaks={voiceWaveformPeaks}
          voicePreviewMuted={voicePreviewMuted}
          onToggleVoicePreviewMute={() => setVoicePreviewMuted((v) => !v)}
          loadingVoicePreview={previewingAudioId === "full_script"}
          selectedSlotIndex={safeActiveSlotIdx}
          activeMonitorSlot={activeMonitorSlot}
          activeMonitorPhotoSrc={activeMonitorPhotoSrc}
          activeMonitorBadgeText={activeMonitorBadgeText}
          monitorKenBurnsScale={monitorKenBurnsScale}
          activeSubtitlePhrase={activeSubtitlePhrase}
          aspectRatio={aspectRatio}
          framingMode={framingMode}
          targetFps={targetFps}
          ttsEngine={ttsEngine}
          geminiVoiceName={geminiVoiceName}
          elevenLabsVoiceId={elevenLabsVoiceId}
          branding={branding}
          activePreset={activePreset}
          activeHookMeta={activeHookMeta}
          loadingScript={loadingScript}
          reanalyzingPhotos={reanalyzingPhotos}
          hasAnyManualOverrides={hasAnyManualOverrides}
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
          rendering={rendering}
          renderPct={renderPct}
          renderStatusMsg={renderStatusMsg}
          renderLocation={renderLocation}
          cloud24x7Ready={cloud24x7Ready}
          cloudDetachedSafely={cloudDetachedSafely}
          pendingCloudPhotoJobs={pendingCloudPhotoJobs}
          checkingCloudNow={checkingCloudNow}
          activeJob={activeJob}
          showRenderedVideoInMonitor={showRenderedVideoInMonitor}
          publishing={publishing}
          feedback={feedback}
          apiKeyDraft={apiKeyDraft}
          editingApiKey={editingApiKey}
          readyDownloadsCount={readyDownloadsCount}
          getThumbSrc={getThumbSrc}
          onSwitchToClassic={() => setUiMode("classic")}
          onSelectCar={onSelectCar}
          onSetMonitorMode={setMonitorMode}
          onSeek={handleSeekTimeline}
          onTogglePlay={handleToggleTimelinePlay}
          onPlayWithVoice={() => void handlePlayTimelineWithVoice()}
          onSelectSlot={handleSelectTimelineSlot}
          onPinSlotPhoto={handlePinClausePhoto}
          onShiftSlotBoundary={handleShiftSlotBoundary}
          onSplitSlot={handleSplitSlot}
          onMergeSlotWithNext={handleMergeSlotWithNext}
          onEditSlotClauseText={handleEditSlotClauseText}
          onRemoveSlotClause={handleRemoveSlotClause}
          onSetSlotBadgeOverride={handleSetSlotBadgeOverride}
          onUpdatePhotoShotTag={(ph, nextTag) => void handlePhotoShotTagChange(ph, nextTag)}
          onSwapPhotoZone={(ph) => void handlePhotoZoneSwap(ph)}
          onTogglePhotoExclude={(ph) => void handlePhotoExcludeToggle(ph)}
          onReanalyzePhotosExact={() => void handleReanalyzePhotosExact()}
          onRegenerateScript={(preset, modelOverride) =>
            void handleRegenerateScript(preset, modelOverride)
          }
          onAddSegment={handleAddSegment}
          onSegmentTextChange={handleSegmentTextChange}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onResetAllManualOverrides={handleResetAllManualOverrides}
          onSetAspectRatio={setAspectRatio}
          onSetFramingMode={setFramingMode}
          onSetTargetFps={setTargetFps}
          onChangeTtsEngine={(nextEngine) => {
            setTtsEngine(nextEngine);
            setEditingApiKey(false);
            void studioApi
              .saveSettings({ ttsEngine: nextEngine })
              .then((res) => onSettingsSaved(res.settings))
              .catch(() => {});
          }}
          onChangeGeminiVoice={(v) => {
            setGeminiVoiceName(v);
            void studioApi
              .saveSettings({ geminiVoiceName: v })
              .then((res) => onSettingsSaved(res.settings))
              .catch(() => {});
          }}
          onChangeElevenLabsVoice={(v) => {
            setElevenLabsVoiceId(v);
            void studioApi
              .saveSettings({ elevenLabsVoiceId: v })
              .then((res) => onSettingsSaved(res.settings))
              .catch(() => {});
          }}
          onSetApiKeyDraft={setApiKeyDraft}
          onSetEditingApiKey={setEditingApiKey}
          onSaveInlineApiKey={() => void handleSaveInlineApiKey()}
          onUpdateBranding={updateBrandingAndPersist}
          onPreviewHalalAudio={handlePreviewHalalAudio}
          onSetRenderLocation={setRenderLocation}
          onCheckCloudNow={() => void handleCheckCloudNow()}
          onRenderVideo={() => void handleRenderVideo()}
          onCancelRender={() => void handleCancelPhotoRender()}
          onPublishActiveJob={() => void handlePublishActiveJob()}
          onDeleteActiveJob={
            onDeleteJob && activeJob
              ? () => {
                  const targetId = activeJob.id;
                  void onDeleteJob(targetId)
                    .then(() => {
                      if (!unmountedRef.current) setActiveJob(null);
                    })
                    .catch(() => {});
                }
              : undefined
          }
          onResetStudio={() => {
            if (onResetVideoStudio) {
              void onResetVideoStudio().catch(() => {});
            } else {
              void handleCancelPhotoRender();
            }
          }}
          onClearAllDownloads={
            onClearAllDownloads
              ? () => {
                  void onClearAllDownloads()
                    .then(() => {
                      if (!unmountedRef.current) setActiveJob(null);
                    })
                    .catch(() => {});
                }
              : undefined
          }
        />
      </>
    );
  }

  const classicShortTitle = car.title.split("/").slice(0, 2).join(" • ").trim();
  const classicSpecsLine = [
    car.specs.year ? `${car.specs.year} г.` : "",
    car.specs.powerHp ? `${car.specs.powerHp} к.с.` : "",
    car.specs.fuel || "",
    car.specs.transmission === "Автоматична" ? "Автоматик" : car.specs.transmission || "",
  ]
    .filter(Boolean)
    .join(" • ");
  const classicBgAddress = (branding.cityAndAddress || "").replace(/Varna/gi, "Варна");
  const classicStageW = aspectRatio === "9:16" ? 1080 : 1920;
  const classicStageH = aspectRatio === "9:16" ? 1920 : 1080;
  const classicNormOverlay = normalizeVideoOverlayLayout(
    branding.overlayLayout,
    DEFAULT_PHOTO_OVERLAY_LAYOUT,
  );
  const classicHasPriceRow = Boolean(
    (branding.showPriceBadge && monitorLeasingQuote.priceBadgeText) || branding.phone,
  );
  const classicHasLeaseRow = Boolean(
    branding.showLeasingBar !== false && monitorLeasingQuote.hasPrice,
  );
  const classicPriceEstH =
    (classicHasPriceRow ? 64 : 0) +
    (classicHasPriceRow && classicHasLeaseRow ? 8 : 0) +
    (classicHasLeaseRow ? 124 : 0);
  const classicTitleEstH =
    60 +
    (classicShortTitle.length > 26 ? 90 : 45) +
    (branding.showSpecsBar && classicSpecsLine ? 46 : 6);
  const classicResolvedLayout = resolvePhotoVideoOverlayLayout({
    W: classicStageW,
    H: classicStageH,
    aspectRatio,
    framingMode,
    layout: branding.overlayLayout,
    titleBlockHeightPx: aspectRatio === "9:16" ? classicTitleEstH : undefined,
    priceBlockHeightPx: aspectRatio === "9:16" ? classicPriceEstH : undefined,
    subtitleBlockHeightPx: branding.showSubtitles ? 152 : 0,
  });
  const classicEffCinemaStage =
    aspectRatio === "16:9" || classicResolvedLayout.effectiveFramingMode === "cinema_stage";
  const classicUpdateOverlayLayout = (patch: Partial<VideoOverlayLayoutConfig>) => {
    const merged = normalizeVideoOverlayLayout(
      { ...(branding.overlayLayout || {}), ...patch },
      DEFAULT_PHOTO_OVERLAY_LAYOUT,
    );
    updateBrandingAndPersist({ overlayLayout: merged });
    if (patch.carVisibilityMode === "car_stage") {
      setFramingMode("cinema_stage");
    } else if (patch.carVisibilityMode === "full_bleed") {
      setFramingMode("full_bleed_pan");
    }
  };
  const classicDragHandles: StageDragHandleItem[] = [
    {
      id: "title",
      label: "Писания / Заглавие",
      yPct: (classicResolvedLayout.titleBlock.topY / classicStageH) * 100,
      centerXPct: (classicResolvedLayout.titleBlock.centerX / classicStageW) * 100,
      offsetXPct: classicNormOverlay.titleOffsetXPct,
      widthPct: Math.min(84, (classicResolvedLayout.titleBlock.width / classicStageW) * 100),
      heightPct: Math.max(7, (classicResolvedLayout.titleBlock.height / classicStageH) * 100),
      color: "#3b82f6",
    },
    {
      id: "car",
      label: "Кола (Нагоре/Надолу)",
      yPct:
        ((classicResolvedLayout.carStage.topY + classicResolvedLayout.carStage.height * 0.36) /
          classicStageH) *
        100,
      centerXPct: 50,
      offsetXPct: 0,
      widthPct: 50,
      heightPct: 11,
      color: "#0ea5e9",
    },
    ...(branding.showPriceBadge || branding.showLeasingBar !== false
      ? [
          {
            id: "price" as const,
            label: "Цени & Лизинг",
            yPct: (classicResolvedLayout.priceBlock.topY / classicStageH) * 100,
            centerXPct: (classicResolvedLayout.priceBlock.centerX / classicStageW) * 100,
            offsetXPct: classicNormOverlay.priceOffsetXPct,
            widthPct: Math.min(78, (classicResolvedLayout.priceBlock.width / classicStageW) * 100),
            heightPct: Math.max(7.5, (classicResolvedLayout.priceBlock.height / classicStageH) * 100),
            color: "#e62e3d",
          },
        ]
      : []),
    ...(branding.showSubtitles
      ? [
          {
            id: "subtitle" as const,
            label: "Субтитри",
            yPct: (classicResolvedLayout.subtitleBlock.topY / classicStageH) * 100,
            centerXPct: (classicResolvedLayout.subtitleBlock.centerX / classicStageW) * 100,
            offsetXPct: classicNormOverlay.subtitleOffsetXPct,
            widthPct: Math.min(74, (classicResolvedLayout.subtitleBlock.width / classicStageW) * 100),
            heightPct: 7.5,
            color: "#eab308",
          },
        ]
      : []),
  ];

  return (
    <>
      <CapCutClassicBanner
        studioName="Снимки от обява"
        onSwitchToCapCut={() => setUiMode("capcut")}
      />
      <div className="studio-workspace">
      <div className="studio-left-col">
        {feedback && <div className={`alert-banner ${feedback.type}`}>{feedback.text}</div>}

        {/* 1. Selected Car Selector & Extracted Real Data */}
        <div className="panel">
          <div className="panel-header">
            <div>
              <h2>1. Избран автомобил от IS AUTO Варна</h2>
              <p>Реални технически данни, екстри и пълно описание от обявата</p>
            </div>
            <select
              id="studio-car-switcher"
              className="form-select"
              style={{ maxWidth: 340 }}
              disabled={rendering}
              value={car.id}
              onChange={(e) => {
                if (rendering) return;
                const found = allCars.find((c) => c.id === e.target.value);
                if (found) onSelectCar(found);
              }}
            >
              {allCars.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.isOutdoorDaylight ? "☀ " : "🏢 "}
                  {c.title.slice(0, 48)} — {c.priceText}
                </option>
              ))}
            </select>
          </div>

          <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 12, alignItems: "center" }}>
              <div>
                <h3 style={{ margin: "0 0 6px", fontSize: 18 }}>{car.title}</h3>
                {(() => {
                  const quote = calculateCarLeasingQuote(car);
                  const priceFresh = evaluateCarPriceFreshness(car);
                  return (
                    <>
                      <div className="specs-row">
                        <span
                          className="spec-chip"
                          style={{ background: "var(--brand-crimson)", color: "#fff", fontWeight: 700 }}
                        >
                          {quote.priceBadgeText}
                        </span>
                        {priceFresh.hasConfirmedPriceChange && car.previousPriceEur && car.priceDeltaEur ? (
                          <span
                            className="spec-chip"
                            style={{
                              background:
                                car.priceDeltaEur < 0
                                  ? "var(--status-emerald-soft)"
                                  : "var(--status-amber-soft)",
                              color:
                                car.priceDeltaEur < 0
                                  ? "var(--status-emerald)"
                                  : "var(--status-amber)",
                              borderColor:
                                car.priceDeltaEur < 0
                                  ? "hsla(154, 64%, 44%, 0.45)"
                                  : "hsla(37, 90%, 55%, 0.45)",
                              fontWeight: 700,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 5,
                            }}
                          >
                            <Tag size={12} />
                            Нова цена ({formatPriceDeltaEurBg(car.priceDeltaEur)} от{" "}
                            {formatPriceEurBg(car.previousPriceEur)}) •{" "}
                            {car.priceChangedAtSofia || priceFresh.relativeTimeBg}
                          </span>
                        ) : !priceFresh.isAutoRenewed && car.listingUpdatedLabel ? (
                          <span
                            className="spec-chip"
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 5,
                              color: "var(--status-sky)",
                            }}
                            title="Последна реална редакция на обявата в isautovarna.mobile.bg"
                          >
                            <CalendarClock size={12} />
                            mobile.bg: {car.listingUpdatedLabel}
                          </span>
                        ) : null}
                        {car.specs.year > 0 && <span className="spec-chip">{car.specs.year} г.</span>}
                        {car.specs.powerHp > 0 && <span className="spec-chip">{car.specs.powerHp} к.с.</span>}
                        {car.specs.displacementCc > 0 && (
                          <span className="spec-chip">{car.specs.displacementCc} куб.см</span>
                        )}
                        {car.specs.fuel && <span className="spec-chip">{car.specs.fuel}</span>}
                        {car.specs.transmission && <span className="spec-chip">{car.specs.transmission}</span>}
                        {car.specs.mileageKm > 0 && (
                          <span className="spec-chip">
                            {car.specs.mileageKm.toLocaleString("bg-BG").replace(/,/g, " ")} км
                          </span>
                        )}
                        {car.specs.color && <span className="spec-chip">Цвят: {car.specs.color}</span>}
                      </div>

                      {quote.hasPrice && (
                        <div className="leasing-offer-strip" style={{ marginTop: 10 }}>
                          <div className="leasing-col">
                            <span className="leasing-label">
                              20% Първоначална вноска ({quote.vatStatusLabel})
                            </span>
                            <strong className="leasing-val">
                              {quote.downPaymentValueText}{" "}
                              <span style={{ fontWeight: 500, color: "var(--text-muted)", fontSize: 11 }}>
                                (Главница: {formatBgDec2(quote.financedPrincipalEur)} €)
                              </span>
                            </strong>
                          </div>
                          <div className="leasing-col highlight">
                            <span className="leasing-label">
                              Месечна вноска ({quote.termMonths} мес. • 15% г.л.п.)
                            </span>
                            <strong className="leasing-val">
                              {quote.monthlyValueText}{" "}
                              <span style={{ fontWeight: 500, color: "var(--text-muted)", fontSize: 11 }}>
                                (точно {formatBgDec2(quote.monthlyInstallmentExactEur)} €)
                              </span>
                            </strong>
                          </div>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>

              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                {onOpenPricesTab && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={onOpenPricesTab}
                    title="Отвори филтъра за сменени цени и печат на A4 табели"
                  >
                    <Tag size={14} /> Цени & Печат
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShowFullDetails((v) => !v)}
                >
                  {showFullDetails ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                  {showFullDetails ? "Скрий описание и екстри" : "Пълно описание и екстри"}
                </button>
              </div>
            </div>

            {showFullDetails && (() => {
              const cleanCat = categorizeExtras([
                ...(car.exteriorExtras || []),
                ...(car.interiorExtras || []),
              ]);
              return (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: 14,
                    paddingTop: 10,
                    borderTop: "1px solid var(--border-subtle)",
                  }}
                >
                  <div>
                    <strong style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                      Външни екстри ({cleanCat.exteriorExtras.length}) & Вътрешни екстри (
                      {cleanCat.interiorExtras.length}):
                    </strong>
                    <div className="specs-row" style={{ marginTop: 8 }}>
                      {cleanCat.exteriorExtras.slice(0, 8).map((ex, i) => (
                        <span key={`e_${i}`} className="spec-chip" style={{ borderLeft: "2px solid var(--brand-crimson)" }}>
                          {ex}
                        </span>
                      ))}
                      {cleanCat.interiorExtras.slice(0, 10).map((ix, i) => (
                        <span key={`i_${i}`} className="spec-chip" style={{ borderLeft: "2px solid var(--status-sky)" }}>
                          {ix}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div>
                    <strong style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                      Текстово описание от обявата:
                    </strong>
                    <pre
                      style={{
                        margin: "8px 0 0",
                        maxHeight: 150,
                        overflowY: "auto",
                        whiteSpace: "pre-wrap",
                        fontSize: 12,
                        color: "var(--text-secondary)",
                        background: "var(--bg-input)",
                        padding: 10,
                        borderRadius: 8,
                      }}
                    >
                      {car.description}
                    </pre>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>

        {/* 2. Classified Exterior vs Interior Photo Trays */}
        <div className="panel">
          <div className="panel-header" style={{ flexWrap: "wrap", gap: 10 }}>
            <div>
              <h2>2. Класификация на снимки: Външни (Екстериор) ↔ Вътрешни (Интериор)</h2>
              <p>
                Точен детайл за всяка снимка (Джанта, Керамични спирачки, Фар, Стоп, Панорама, Волан,
                Километраж, Head-Up, 360° Камера, Седалки, Багажник и др.) — при говор за даден детайл се
                показва точно съответната снимка.
              </p>
            </div>
            <button
              id="btn-reanalyze-photos-exact"
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={reanalyzingPhotos}
              onClick={handleReanalyzePhotosExact}
              title="Използва Gemini HD Vision (или локален CLIP Vision) за точно разпознаване на всички детайли по снимките"
            >
              <Sparkles size={14} />
              {reanalyzingPhotos ? "AI анализ на снимките..." : "AI Точен анализ на снимките"}
            </button>
          </div>
          <div className="panel-body">
            <div className="photo-zones-grid">
              {/* Exterior Tray */}
              <div className="zone-tray">
                <div className="zone-tray-header">
                  <span className="zone-pill exterior">
                    ВЪНШНИ • ЕКСТЕРИОР ({exteriorPhotos.filter((p) => !p.excluded).length})
                  </span>
                  <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    Показват се при говор за външни детайли и двигател
                  </span>
                </div>
                <div className="thumbs-grid">
                  {exteriorPhotos.map((p) => {
                    const src = getThumbSrc(p);
                    const badgeDisplay = formatShortZoneBadge(p.zone, p.shotTag, p.exactBadgeBg);
                    const extraInfo = [
                      p.visualDescriptionBg || p.zoneReason || "",
                      p.visibleFeaturesBg?.length
                        ? `Видими детайли: ${p.visibleFeaturesBg.join(", ")}`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" • ");
                    return (
                      <div key={p.id} className="photo-thumb-wrap">
                        <div
                          className={`photo-thumb-card ${p.excluded ? "excluded" : ""}`}
                          title={`${badgeDisplay}${extraInfo ? ` — ${extraInfo}` : ""}`}
                        >
                          <span className="photo-zone-tag exterior">
                            {p.visionVerified ? "✓ " : ""}
                            {badgeDisplay}
                          </span>
                          {src && <img src={src} alt={badgeDisplay} />}
                          <div className="photo-thumb-overlay">
                            <button
                              type="button"
                              className="thumb-mini-btn"
                              onClick={() => handlePhotoZoneSwap(p)}
                              title="Премести тази снимка във Вътрешни (Интериор)"
                            >
                              <ArrowLeftRight size={11} /> Интериор
                            </button>
                            <button
                              type="button"
                              className="thumb-mini-btn"
                              onClick={() => handleEditPhotoBadge(p)}
                              title="Редактирай точния надпис (автоматично обновява детайла)"
                            >
                              <Pencil size={11} />
                            </button>
                            <button
                              type="button"
                              className="thumb-mini-btn"
                              onClick={() => handlePhotoExcludeToggle(p)}
                              title={p.excluded ? "Включи снимката" : "Изключи снимката"}
                            >
                              {p.excluded ? <EyeOff size={11} /> : <Eye size={11} />}
                            </button>
                          </div>
                        </div>
                        <select
                          className="photo-tag-select"
                          aria-label={`Детайл за снимка ${badgeDisplay}`}
                          value={p.shotTag || "ext_front_34"}
                          onChange={(e) =>
                            void handlePhotoShotTagChange(p, e.target.value as PhotoShotTag)
                          }
                          title="Изберете точния детайл на снимката за 1:1 синхрон с диктора"
                        >
                          <optgroup label="Екстериор детайли">
                            {EXTERIOR_SHOT_TAG_OPTIONS.map((opt) => (
                              <option key={opt.tag} value={opt.tag}>
                                {opt.shortBg}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Премести в Интериор">
                            {INTERIOR_SHOT_TAG_OPTIONS.map((opt) => (
                              <option key={opt.tag} value={opt.tag}>
                                Интериор: {opt.shortBg}
                              </option>
                            ))}
                          </optgroup>
                        </select>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Interior Tray */}
              <div className="zone-tray">
                <div className="zone-tray-header">
                  <span className="zone-pill interior">
                    ВЪТРЕШНИ • ИНТЕРИОР ({interiorPhotos.filter((p) => !p.excluded).length})
                  </span>
                  <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    Показват се при говор за салон и вътрешни екстри
                  </span>
                </div>
                <div className="thumbs-grid">
                  {interiorPhotos.map((p) => {
                    const src = getThumbSrc(p);
                    const badgeDisplay = formatShortZoneBadge(p.zone, p.shotTag, p.exactBadgeBg);
                    const extraInfo = [
                      p.visualDescriptionBg || p.zoneReason || "",
                      p.visibleFeaturesBg?.length
                        ? `Видими детайли: ${p.visibleFeaturesBg.join(", ")}`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" • ");
                    return (
                      <div key={p.id} className="photo-thumb-wrap">
                        <div
                          className={`photo-thumb-card ${p.excluded ? "excluded" : ""}`}
                          title={`${badgeDisplay}${extraInfo ? ` — ${extraInfo}` : ""}`}
                        >
                          <span className="photo-zone-tag interior">
                            {p.visionVerified ? "✓ " : ""}
                            {badgeDisplay}
                          </span>
                          {src && <img src={src} alt={badgeDisplay} />}
                          <div className="photo-thumb-overlay">
                            <button
                              type="button"
                              className="thumb-mini-btn"
                              onClick={() => handlePhotoZoneSwap(p)}
                              title="Премести тази снимка във Външни (Екстериор)"
                            >
                              <ArrowLeftRight size={11} /> Екстериор
                            </button>
                            <button
                              type="button"
                              className="thumb-mini-btn"
                              onClick={() => handleEditPhotoBadge(p)}
                              title="Редактирай точния надпис (автоматично обновява детайла)"
                            >
                              <Pencil size={11} />
                            </button>
                            <button
                              type="button"
                              className="thumb-mini-btn"
                              onClick={() => handlePhotoExcludeToggle(p)}
                              title={p.excluded ? "Включи снимката" : "Изключи снимката"}
                            >
                              {p.excluded ? <EyeOff size={11} /> : <Eye size={11} />}
                            </button>
                          </div>
                        </div>
                        <select
                          className="photo-tag-select"
                          aria-label={`Детайл за снимка ${badgeDisplay}`}
                          value={p.shotTag || "int_cockpit"}
                          onChange={(e) =>
                            void handlePhotoShotTagChange(p, e.target.value as PhotoShotTag)
                          }
                          title="Изберете точния детайл на снимката за 1:1 синхрон с диктора"
                        >
                          <optgroup label="Интериор детайли">
                            {INTERIOR_SHOT_TAG_OPTIONS.map((opt) => (
                              <option key={opt.tag} value={opt.tag}>
                                {opt.shortBg}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Премести в Екстериор">
                            {EXTERIOR_SHOT_TAG_OPTIONS.map((opt) => (
                              <option key={opt.tag} value={opt.tag}>
                                Екстериор: {opt.shortBg}
                              </option>
                            ))}
                          </optgroup>
                        </select>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 3. Synchronized Bulgarian Script & Voice-to-Photo Timeline */}
        <div className="panel">
          <div className="panel-header" style={{ flexWrap: "wrap" }}>
            <div>
              <h2>3. Рекламен сценарий и 1:1 синхронизация Детайл ↔ Снимка</h2>
              <p>
                При споменаване на всеки детайл (джанти, спирачки, фарове, стопове, панорама, волан,
                километраж, 360° камера, Head-Up, озвучаване, седалки, багажник и др.) автоматично се
                показва най-подходящата снимка. Натиснете върху който и да е кадър долу, за да го смените ръчно.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={previewingAudioId === "full_script" || segments.length === 0}
                onClick={() =>
                  handlePreviewVoice(
                    segments
                      .map((s) => s.text.trim())
                      .filter(Boolean)
                      .join(" "),
                    "full_script",
                  )
                }
              >
                <Volume2 size={14} />
                {previewingAudioId === "full_script" ? "Синтез..." : "Чуй целия сценарий"}
              </button>
              <button
                id="btn-new-hook-script"
                type="button"
                className="btn btn-emerald btn-sm"
                disabled={loadingScript}
                onClick={() => handleRegenerateScript(activePreset)}
                title="Генерира изцяло различен начален Hook и нов вариант на сценария при всяко натискане"
              >
                <Shuffle size={14} />
                {loadingScript ? "Търси статии & пише..." : "Нов Луксозен Сценарий"}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${activePreset === "luxury_review" ? "btn-secondary" : "btn-ghost"}`}
                disabled={loadingScript}
                onClick={() => handleRegenerateScript("luxury_review")}
                title="Луксозно ревю с уникални екстри и реални статии за модела"
              >
                <Sparkles size={14} /> Премиум Ревю
              </button>
              <button
                type="button"
                className={`btn btn-sm ${activePreset === "dynamic_reel" ? "btn-secondary" : "btn-ghost"}`}
                disabled={loadingScript}
                onClick={() => handleRegenerateScript("dynamic_reel")}
                title="Динамичен премиум ритъм за Reels/TikTok"
              >
                Динамичен Reel
              </button>
              <button
                type="button"
                className={`btn btn-sm ${activePreset === "leasing_offer" ? "btn-secondary" : "btn-ghost"}`}
                disabled={loadingScript}
                onClick={() => handleRegenerateScript("leasing_offer")}
                title="Нов Лизинг Оферта сценарий"
              >
                Лизинг Оферта
              </button>
            </div>
          </div>

          <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                padding: "10px 12px",
                borderRadius: "var(--radius-sm)",
                background: "var(--bg-input)",
                border: "1px solid var(--border-strong)",
              }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 3, flex: "1 1 240px" }}>
                <label
                  htmlFor="photo-studio-text-model"
                  style={{ fontSize: 12, fontWeight: 700, color: "var(--text-primary)" }}
                >
                  🧠 AI Модел за сценария (Уникални екстри от описанието + Статии от интернет)
                </label>
                <select
                  id="photo-studio-text-model"
                  className="form-select"
                  value={geminiTextModel}
                  onChange={async (e) => {
                    const nextChoice = e.target.value as GeminiTextModelChoice;
                    setGeminiTextModel(nextChoice);
                    try {
                      const res = await studioApi.saveSettings({ geminiTextModel: nextChoice });
                      onSettingsSaved(res.settings);
                    } catch {}
                  }}
                >
                  {TEXT_SCRIPT_MODEL_OPTIONS_BG.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.labelBg}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-emerald btn-sm"
                  disabled={loadingScript}
                  onClick={() => void handleRegenerateScript(activePreset, geminiTextModel)}
                >
                  <Sparkles size={13} />
                  {loadingScript
                    ? "Търси статии & пише с AI..."
                    : geminiTextModel === "template_bg"
                      ? "Обнови с БГ шаблон"
                      : "✨ Напиши луксозен сценарий с AI + Статии"}
                </button>
                {lastAiTextModelUsed && (
                  <span className="tag-badge" style={{ fontSize: 11 }}>
                    Модел: {lastAiTextModelUsed}
                  </span>
                )}
              </div>
            </div>

            {activeHookMeta && (
              <div
                id="active-hook-badge"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  padding: "8px 12px",
                  borderRadius: "var(--radius-sm)",
                  background: "hsla(154, 64%, 20%, 0.16)",
                  border: "1px solid hsla(154, 64%, 44%, 0.3)",
                  fontSize: 12.5,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <span>
                    <strong style={{ color: "var(--status-emerald)" }}>Активен Hook:</strong>{" "}
                    <strong>{activeHookMeta.hookLabelBg}</strong>
                  </span>
                  <span style={{ color: "var(--text-secondary)", fontSize: 12 }}>
                    🎯 Синхрон по детайли:{" "}
                    <strong style={{ color: "var(--status-emerald)" }}>
                      {
                        previewSyncSlots.filter(
                          (s) => s.matchQuality === "exact" || s.matchQuality === "manual",
                        ).length
                      }
                    </strong>{" "}
                    точни / <strong>{previewSyncSlots.length}</strong> общо кадри
                  </span>
                </div>
                {activeHookMeta.articleSources && activeHookMeta.articleSources.length > 0 && (
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 6,
                      fontSize: 11.5,
                      color: "var(--text-secondary)",
                    }}
                  >
                    <strong style={{ color: "#38bdf8" }}>
                      📰 Източници от интернет ({activeHookMeta.articleSources.length}):
                    </strong>
                    {activeHookMeta.articleSources.slice(0, 5).map((src, idx) => (
                      <a
                        key={`${src.url}_${idx}`}
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="tag-badge"
                        style={{
                          fontSize: 11,
                          textDecoration: "none",
                          color: "#7dd3fc",
                          borderColor: "rgba(56, 189, 248, 0.35)",
                        }}
                      >
                        {src.title}
                      </a>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={autoDetectZones}
                  onChange={(e) => setAutoDetectZones(e.target.checked)}
                />
                <span>
                  Автоматично разпознаване на Екстериор ↔ Интериор според думите в текста при писане
                </span>
              </label>

              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => handleAddSegment("exterior")}
                >
                  <Plus size={14} /> + Външна сцена
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => handleAddSegment("interior")}
                >
                  <Plus size={14} /> + Вътрешна сцена
                </button>
              </div>
            </div>

            {audioPreviewUrl && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "8px 12px",
                  borderRadius: 10,
                  background: "var(--bg-elevated)",
                }}
              >
                <span style={{ fontSize: 12.5, fontWeight: 700 }}>{audioEngineLabel}</span>
                <audio
                  ref={audioRef}
                  src={audioPreviewUrl}
                  controls
                  style={{ height: 32, flex: 1 }}
                  onPlay={() => {
                    if (hasSyncedVoiceAudio) setTimelinePlaying(true);
                  }}
                  onPause={() => {
                    if (hasSyncedVoiceAudio) setTimelinePlaying(false);
                  }}
                  onEnded={() => {
                    if (hasSyncedVoiceAudio) setTimelinePlaying(false);
                  }}
                  onSeeked={(e) => {
                    if (hasSyncedVoiceAudio) {
                      const t = e.currentTarget.currentTime;
                      timelineTimeRef.current = t;
                      setTimelineTimeSec(t);
                    }
                  }}
                />
              </div>
            )}

            {/* Interactive Multi-Track Timeline Workbench — Check & Fix Anything Before Render */}
            <PhotoStudioTimeline
              photos={car.photos}
              segments={segments}
              slots={previewSyncSlots}
              totalDurationSec={timelineTotalDurSec}
              currentTimeSec={timelineTimeSec}
              isPlaying={timelinePlaying}
              hasSyncedVoiceAudio={hasSyncedVoiceAudio}
              loadingVoicePreview={previewingAudioId === "full_script"}
              selectedSlotIndex={safeActiveSlotIdx}
              hasAnyManualOverrides={hasAnyManualOverrides}
              canUndo={undoStack.length > 0}
              canRedo={redoStack.length > 0}
              getThumbSrc={getThumbSrc}
              onSeek={handleSeekTimeline}
              onTogglePlay={handleToggleTimelinePlay}
              onPlayWithVoice={() => void handlePlayTimelineWithVoice()}
              onSelectSlot={handleSelectTimelineSlot}
              onPinSlotPhoto={handlePinClausePhoto}
              onShiftSlotBoundary={handleShiftSlotBoundary}
              onSplitSlot={handleSplitSlot}
              onMergeSlotWithNext={handleMergeSlotWithNext}
              onEditSlotClauseText={handleEditSlotClauseText}
              onRemoveSlotClause={handleRemoveSlotClause}
              onSetSlotBadgeOverride={handleSetSlotBadgeOverride}
              onUpdatePhotoShotTag={(ph, nextTag) => void handlePhotoShotTagChange(ph, nextTag)}
              onSwapPhotoZone={(ph) => void handlePhotoZoneSwap(ph)}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onResetAllManualOverrides={handleResetAllManualOverrides}
            />

            <div className="segments-list">
              {segments.map((seg, idx) => {
                const segSlots = previewSyncBySegment.get(seg.id) || [];
                const isPickerOpenForSeg = editingClausePicker?.segmentId === seg.id;
                const activePinKey = isPickerOpenForSeg ? editingClausePicker?.pinKey || "" : "";
                const currentPinnedPhotoId =
                  activePinKey && seg.clausePhotoOverrides
                    ? seg.clausePhotoOverrides[activePinKey]
                    : undefined;

                return (
                  <div key={seg.id} className="segment-card">
                    <div className="segment-card-top">
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <button
                          type="button"
                          className={`zone-pill ${seg.zone}`}
                          style={{ cursor: "pointer" }}
                          onClick={() => handleSegmentZoneFlip(seg.id)}
                          title="Натиснете за превключване Екстериор ↔ Интериор"
                        >
                          <ArrowLeftRight size={12} />
                          {seg.zone === "exterior"
                            ? "ЕКСТЕРИОР (Външна сцена)"
                            : "ИНТЕРИОР (Вътрешна сцена)"}
                        </button>
                        <strong style={{ fontSize: 13.5 }}>
                          Сцена {idx + 1}: {seg.label}
                        </strong>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        {seg.startSec !== undefined && seg.endSec !== undefined && (
                          <span className="timecode-tag">
                            {seg.startSec.toFixed(2)}s – {seg.endSec.toFixed(2)}s
                          </span>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={previewingAudioId === seg.id}
                          onClick={() => handlePreviewVoice(seg.text, seg.id)}
                        >
                          <Volume2 size={14} />
                          {previewingAudioId === seg.id ? "Синтез..." : "Чуй"}
                        </button>
                        {segments.length > 1 && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => handleRemoveSegment(seg.id)}
                            title="Премахни сцена"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </div>

                    <textarea
                      className="segment-textarea"
                      value={seg.text}
                      onChange={(e) => handleSegmentTextChange(seg.id, e.target.value)}
                    />

                    <div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          marginBottom: 4,
                        }}
                      >
                        <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                          🎯 Снимка за всеки споменат детайл ({segSlots.length} кадъра — натиснете кадър за смяна):
                        </span>
                      </div>
                      <div className="detail-sync-strip">
                        {segSlots.map((slot, sIdx) => {
                          const ph = photoById.get(slot.photoId);
                          if (!ph) return null;
                          const src = getThumbSrc(ph);
                          const pinKey = slot.clausePinKey || String(sIdx);
                          const isSelected =
                            editingClausePicker?.segmentId === seg.id &&
                            editingClausePicker?.pinKey === pinKey;
                          const quality = slot.matchQuality || "related";
                          const qualityLabel =
                            quality === "manual"
                              ? "Заключен"
                              : quality === "exact"
                                ? "Точен"
                                : quality === "related"
                                  ? "Близък"
                                  : "Общ";
                          const photoBadge = formatShortZoneBadge(
                            ph.zone,
                            ph.shotTag,
                            slot.customBadgeBg || ph.exactBadgeBg,
                          ).replace(/^(?:ЕКСТЕРИОР|ИНТЕРИОР)\s*•\s*/i, "");
                          const globalSlotIdx = previewSyncSlots.indexOf(slot);

                          return (
                            <button
                              key={`${seg.id}_${sIdx}_${slot.photoId}`}
                              type="button"
                              className={`detail-sync-card match-${quality} ${
                                isSelected || globalSlotIdx === safeActiveSlotIdx ? "active" : ""
                              }`}
                              onClick={() => {
                                if (globalSlotIdx >= 0) {
                                  handleSelectTimelineSlot(globalSlotIdx, true);
                                }
                                setEditingClausePicker(
                                  isSelected
                                    ? null
                                    : {
                                        segmentId: seg.id,
                                        pinKey,
                                        spokenClause: slot.spokenClause,
                                      },
                                );
                              }}
                              title={`„${slot.spokenClause}“ → ${photoBadge}${slot.featureLabelBg ? ` (${slot.featureLabelBg})` : ""}. Натиснете за преглед на таймлайна или избор на друга снимка.`}
                            >
                              <div className="detail-sync-thumb-box">
                                {src && <img src={src} alt={photoBadge} />}
                                <span className={`detail-sync-badge ${quality}`}>
                                  {quality === "manual" ? "📌 " : ""}
                                  {qualityLabel}
                                </span>
                              </div>
                              <div className="detail-sync-clause">„{slot.spokenClause}“</div>
                              <div className="detail-sync-meta">
                                {slot.featureKey ? `${slot.featureLabelBg} → ` : ""}
                                {photoBadge}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {isPickerOpenForSeg && editingClausePicker && (
                      <div className="detail-photo-picker">
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            flexWrap: "wrap",
                          }}
                        >
                          <span style={{ fontSize: 12, fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 5 }}>
                            <Pin size={13} /> Избери точна снимка за: „{editingClausePicker.spokenClause}“
                          </span>
                          <div style={{ display: "flex", gap: 6 }}>
                            {currentPinnedPhotoId && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                style={{ padding: "3px 8px", fontSize: 11 }}
                                onClick={() =>
                                  handlePinClausePhoto(seg.id, editingClausePicker.pinKey, null)
                                }
                              >
                                <RotateCcw size={11} /> Авто (AI)
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ padding: "3px 8px", fontSize: 11 }}
                              onClick={() => setEditingClausePicker(null)}
                            >
                              ✕ Затвори
                            </button>
                          </div>
                        </div>
                        <div className="detail-photo-picker-grid">
                          {activeCarPhotos.map((ph) => {
                            const src = getThumbSrc(ph);
                            const shortLbl = formatShortZoneBadge(
                              ph.zone,
                              ph.shotTag,
                              ph.exactBadgeBg,
                            ).replace(/^(?:ЕКСТЕРИОР|ИНТЕРИОР)\s*•\s*/i, "");
                            return (
                              <button
                                key={ph.id}
                                type="button"
                                className={`detail-picker-item ${currentPinnedPhotoId === ph.id ? "selected" : ""}`}
                                onClick={() =>
                                  handlePinClausePhoto(seg.id, editingClausePicker.pinKey, ph.id)
                                }
                                title={`${ph.zone === "interior" ? "Интериор" : "Екстериор"} • ${shortLbl}`}
                              >
                                {src && <img src={src} alt={shortLbl} />}
                                <span>
                                  {ph.zone === "interior" ? "🔵 " : "🔴 "}
                                  {shortLbl}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Right Sticky Video Monitor & Format / TTS / Branding Controls */}
      <aside className="studio-right-monitor">
        <div className="panel">
          <div className="panel-header">
            <div>
              <h2>Видео Формат, Български TTS & Монитор</h2>
              <p>Автокъща IS AUTO Варна — 1080p HD</p>
            </div>
          </div>

          <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {hasCompletedRenderedVideo && (
              <div className="monitor-mode-tabs">
                <button
                  type="button"
                  className={`monitor-mode-tab ${monitorMode === "timeline" ? "active" : ""}`}
                  onClick={() => setMonitorMode("timeline")}
                >
                  🎬 Преглед на таймлайна
                </button>
                <button
                  type="button"
                  className={`monitor-mode-tab ${monitorMode === "rendered" ? "active" : ""}`}
                  onClick={() => setMonitorMode("rendered")}
                >
                  ✅ Готово HD видео
                </button>
              </div>
            )}

            <div className={`video-monitor-box ${aspectRatio === "9:16" ? "vertical" : "horizontal"}`}>
              {rendering ? (
                <div style={{ padding: 24, textAlign: "center", color: "var(--text-muted)" }}>
                  <Film size={36} style={{ marginBottom: 8, opacity: 0.65 }} />
                  <div style={{ fontWeight: 700, color: "var(--text-secondary)", marginBottom: 4 }}>
                    {renderStatusMsg || "Рендиране на видео..."}
                  </div>
                  <div style={{ fontSize: 12 }}>
                    Плавни Ken Burns движения, субтитри и IS AUTO Варна брандинг
                  </div>
                </div>
              ) : showRenderedVideoInMonitor && activeJob?.videoUrl ? (
                <video
                  key={activeJob.id}
                  src={activeJob.videoUrl}
                  poster={activeJob.coverUrl}
                  controls
                  playsInline
                  preload="auto"
                  onLoadedMetadata={(e) => {
                    e.currentTarget.muted = false;
                    if (e.currentTarget.volume === 0) e.currentTarget.volume = 1;
                  }}
                />
              ) : activeMonitorSlot && activeMonitorPhotoSrc ? (
                <div
                  className={`live-stage-monitor ${
                    classicEffCinemaStage ? "cinema-stage" : "full-bleed"
                  }`}
                >
                  {classicEffCinemaStage ? (
                    <>
                      <img
                        src={activeMonitorPhotoSrc}
                        alt=""
                        className="live-stage-blur-bg"
                        aria-hidden="true"
                      />
                      <div
                        className="live-stage-car-window with-frame"
                        style={{
                          left: `${((classicResolvedLayout.carStage.leftX / classicStageW) * 100).toFixed(2)}%`,
                          top: `${((classicResolvedLayout.carStage.topY / classicStageH) * 100).toFixed(2)}%`,
                          width: `${((classicResolvedLayout.carStage.width / classicStageW) * 100).toFixed(2)}%`,
                          height: `${((classicResolvedLayout.carStage.height / classicStageH) * 100).toFixed(2)}%`,
                        }}
                      >
                        <img
                          src={activeMonitorPhotoSrc}
                          alt={activeMonitorBadgeText}
                          style={{
                            transform: `scale(${monitorKenBurnsScale.toFixed(4)})`,
                          }}
                        />
                      </div>
                    </>
                  ) : (
                    <img
                      src={activeMonitorPhotoSrc}
                      alt={activeMonitorBadgeText}
                      className="live-stage-photo"
                      style={{
                        transform: `translateY(${classicNormOverlay.carOffsetYPct.toFixed(1)}%) scale(${(
                          monitorKenBurnsScale * Math.max(1, classicNormOverlay.carScale)
                        ).toFixed(4)})`,
                      }}
                    />
                  )}
                  <div className="live-stage-vignette" />

                  {/* Writings / Title & Specs Block (positioned 1:1 with classicResolvedLayout.titleBlock) */}
                  <div
                    className="live-stage-top-hud is-wysiwyg"
                    style={{
                      top: `${((classicResolvedLayout.titleBlock.topY / classicStageH) * 100).toFixed(2)}%`,
                      left: `${((classicResolvedLayout.titleBlock.leftX / classicStageW) * 100).toFixed(2)}%`,
                      right: `${(((classicStageW - classicResolvedLayout.titleBlock.rightX) / classicStageW) * 100).toFixed(2)}%`,
                    }}
                  >
                    <div className="live-stage-top-row">
                      <div className="live-stage-brand-col">
                        <span className="live-stage-brand-pill">IS AUTO ВАРНА</span>
                        {aspectRatio === "16:9" &&
                          branding.showPriceBadge &&
                          monitorLeasingQuote.priceBadgeText && (
                            <span className="live-stage-price-pill">
                              {monitorLeasingQuote.priceBadgeText}
                            </span>
                          )}
                      </div>
                      {branding.showZoneIndicator && activeMonitorBadgeText && (
                        <span
                          className={`live-stage-zone-pill ${activeMonitorSlot.zone}`}
                          title="Точен индикатор горе вдясно (променете от таймлайна)"
                        >
                          {activeMonitorBadgeText}
                        </span>
                      )}
                    </div>
                    {classicShortTitle && (
                      <div className="live-stage-car-title">{classicShortTitle}</div>
                    )}
                    {aspectRatio === "9:16" && branding.showSpecsBar && classicSpecsLine && (
                      <div className="live-stage-specs-pill">{classicSpecsLine}</div>
                    )}
                  </div>

                  {/* Price, Contact & Leasing Block (positioned Above or Below Car) */}
                  <div
                    className="live-stage-bottom-hud"
                    style={{
                      top: `${((classicResolvedLayout.priceBlock.topY / classicStageH) * 100).toFixed(2)}%`,
                      bottom: "auto",
                      left: `${((classicResolvedLayout.priceBlock.leftX / classicStageW) * 100).toFixed(2)}%`,
                      right: `${(((classicStageW - classicResolvedLayout.priceBlock.rightX) / classicStageW) * 100).toFixed(2)}%`,
                    }}
                  >
                    {aspectRatio === "9:16" && (
                      <div className="live-stage-offer-row">
                        {branding.showPriceBadge && monitorLeasingQuote.priceBadgeText && (
                          <span className="live-stage-crimson-price">
                            {monitorLeasingQuote.priceBadgeText}
                          </span>
                        )}
                        <span className="live-stage-contact-pill">
                          <strong>{branding.phone}</strong>
                          <span>{classicBgAddress}</span>
                        </span>
                      </div>
                    )}

                    {branding.showLeasingBar !== false && monitorLeasingQuote.hasPrice && (
                      <div className="live-stage-leasing-bar">
                        <span>20%: {monitorLeasingQuote.downPaymentValueText}</span>
                        <strong>• {monitorLeasingQuote.monthlyValueText}</strong>
                      </div>
                    )}

                    {aspectRatio === "16:9" && (
                      <div className="live-stage-specs-pill">
                        {[
                          branding.showSpecsBar ? classicSpecsLine : "",
                          `${branding.phone} • ${classicBgAddress}`,
                        ]
                          .filter(Boolean)
                          .join("  |  ")}
                      </div>
                    )}
                  </div>

                  {/* Dynamic Karaoke Subtitles Block (positioned Above or Below Car) */}
                  {branding.showSubtitles && (activeSubtitlePhrase || classicDragLayoutMode) && (
                    <div
                      style={{
                        position: "absolute",
                        zIndex: 5,
                        pointerEvents: "none",
                        top: `${((classicResolvedLayout.subtitleBlock.topY / classicStageH) * 100).toFixed(2)}%`,
                        left: `${((classicResolvedLayout.subtitleBlock.leftX / classicStageW) * 100).toFixed(2)}%`,
                        width: `${((classicResolvedLayout.subtitleBlock.width / classicStageW) * 100).toFixed(2)}%`,
                        display: "flex",
                        justifyContent: "center",
                      }}
                    >
                      <div className="live-stage-subtitles">
                        {activeSubtitlePhrase ? (
                          activeSubtitlePhrase.words.map((w, wi) => {
                            const isSpokenNow =
                              timelineTimeSec >= w.start - 0.04 && timelineTimeSec <= w.end + 0.08;
                            return (
                              <span
                                key={`${w.start}_${wi}`}
                                className={isSpokenNow ? "live-sub-word active" : "live-sub-word"}
                              >
                                {w.word}
                              </span>
                            );
                          })
                        ) : (
                          <>
                            <span className="live-sub-word active">ПОЗИЦИЯ</span>
                            <span className="live-sub-word">НА</span>
                            <span className="live-sub-word">СУБТИТРИТЕ</span>
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  <StageOverlayDragLayer
                    active={classicDragLayoutMode}
                    handles={classicDragHandles}
                    carOffsetYPct={classicNormOverlay.carOffsetYPct}
                    onUpdateLayout={classicUpdateOverlayLayout}
                  />
                </div>
              ) : (
                <div style={{ padding: 24, textAlign: "center", color: "var(--text-muted)" }}>
                  <Film size={36} style={{ marginBottom: 8, opacity: 0.65 }} />
                  <div style={{ fontWeight: 700, color: "var(--text-secondary)", marginBottom: 4 }}>
                    {`Готов за рендиране (${aspectRatio === "9:16" ? "1080×1920" : "1920×1080"})`}
                  </div>
                  <div style={{ fontSize: 12 }}>
                    Плавни Ken Burns движения, субтитри и IS AUTO Варна брандинг
                  </div>
                </div>
              )}
            </div>

            {!rendering && !showRenderedVideoInMonitor && previewSyncSlots.length > 0 && (
              <div className="live-stage-transport">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleToggleTimelinePlay}
                >
                  {timelinePlaying ? <Pause size={13} /> : <Play size={13} />}
                  {timelinePlaying ? "Пауза" : "Пусни"}
                </button>
                <button
                  type="button"
                  className={`btn ${classicDragLayoutMode ? "btn-primary" : "btn-secondary"} btn-sm`}
                  onClick={() => setClassicDragLayoutMode((v) => !v)}
                  title="Мести с пръст или мишка писанията, цените, субтитрите и колата директно върху екрана"
                >
                  ✋ {classicDragLayoutMode ? "Готово" : "Позиции"}
                </button>
                <div style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={safeActiveSlotIdx <= 0}
                    onClick={() =>
                      handleSelectTimelineSlot(Math.max(0, safeActiveSlotIdx - 1), true)
                    }
                    title="Предишен кадър"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <span style={{ fontSize: 11.5, fontFamily: "var(--font-mono)", fontWeight: 700 }}>
                    #{safeActiveSlotIdx + 1}/{previewSyncSlots.length}
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={safeActiveSlotIdx >= previewSyncSlots.length - 1}
                    onClick={() =>
                      handleSelectTimelineSlot(
                        Math.min(previewSyncSlots.length - 1, safeActiveSlotIdx + 1),
                        true,
                      )
                    }
                    title="Следващ кадър"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
                <span
                  style={{
                    fontSize: 11.5,
                    fontFamily: "var(--font-mono)",
                    color: "var(--text-muted)",
                    marginLeft: "auto",
                  }}
                >
                  {timelineTimeSec.toFixed(1)}s / {timelineTotalDurSec.toFixed(1)}s
                </span>
              </div>
            )}

            {activeJob && activeJob.status === "completed" && activeJob.videoUrl && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    onClick={(e) =>
                      void downloadMediaSafely(
                        {
                          kind: "video",
                          jobId: activeJob.id,
                          url: activeJob.videoUrl,
                          ext: activeJob.videoMimeType?.includes("webm") ? "webm" : "mp4",
                          mimeType: activeJob.videoMimeType,
                          fileName: `IS_AUTO_${car.title || car.id}`,
                        },
                        e,
                      )
                    }
                    className="btn btn-secondary btn-sm"
                    style={{ flex: 1 }}
                  >
                    <Download size={14} /> Изтегли{" "}
                    {activeJob.videoMimeType?.includes("webm") ? "WEBM" : "MP4"} (
                    {activeJob.durationSec.toFixed(1)}s)
                  </button>
                  {activeJob.coverUrl && (
                    <button
                      type="button"
                      onClick={(e) =>
                        void downloadMediaSafely(
                          {
                            kind: "cover",
                            jobId: activeJob.id,
                            url: activeJob.coverUrl,
                            ext: "jpg",
                            mimeType: "image/jpeg",
                            fileName: `IS_AUTO_${car.title || car.id}_cover`,
                          },
                          e,
                        )
                      }
                      className="btn btn-secondary btn-sm"
                      style={{ flex: 1 }}
                    >
                      <ImageIcon size={14} /> Корица JPG
                    </button>
                  )}
                </div>

                <button
                  id="btn-publish-active-video"
                  type="button"
                  className="btn btn-emerald"
                  disabled={publishing || Boolean(activeJob.uploadPostPublished)}
                  onClick={handlePublishActiveJob}
                >
                  <Send size={15} />
                  {activeJob.uploadPostPublished
                    ? `Качено (ID: ${activeJob.uploadPostRequestId})`
                    : publishing
                      ? "Качване към Upload-Post..."
                      : "Качи сега (Upload-Post API)"}
                </button>

                {onDeleteJob && (
                  <button
                    id="btn-delete-active-photo-video"
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{
                      width: "100%",
                      justifyContent: "center",
                      borderColor: "rgba(239, 68, 68, 0.4)",
                      color: "#fca5a5",
                    }}
                    onClick={async () => {
                      const targetId = activeJob.id;
                      try {
                        await onDeleteJob(targetId);
                        if (!unmountedRef.current) {
                          setActiveJob(null);
                          setFeedback({
                            type: "info",
                            text: "Готовото видео беше анулирано и изтрито от устройството.",
                          });
                        }
                      } catch (err: any) {
                        if (!unmountedRef.current) {
                          setFeedback({
                            type: "error",
                            text: err?.message || "Грешка при изтриване на видеото.",
                          });
                        }
                      }
                    }}
                  >
                    <Trash2 size={13} /> Анулирай / Изтрий това видео
                  </button>
                )}
              </div>
            )}

            <div className="form-group">
              <label className="form-label" htmlFor="select-aspect-ratio">
                Видео формат и резолюция
              </label>
              <select
                id="select-aspect-ratio"
                className="form-select"
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value as VideoAspectRatio)}
              >
                <option value="9:16">9:16 Вертикално (1080×1920 TikTok / Reels / Shorts)</option>
                <option value="16:9">16:9 Хоризонтално (1920×1080 YouTube / Уеб)</option>
              </select>
            </div>

            {aspectRatio === "9:16" && (
              <div className="form-group">
                <label className="form-label" htmlFor="select-framing-mode">
                  Кадриране на автомобила (9:16)
                </label>
                <select
                  id="select-framing-mode"
                  className="form-select"
                  value={framingMode}
                  onChange={(e) => setFramingMode(e.target.value as VideoFramingMode)}
                >
                  <option value="cinema_stage">
                    Cinema Stage (Цял автомобил 100% видим + замъглен фон)
                  </option>
                  <option value="full_bleed_pan">
                    Full-Screen Pan (Пълен екран с панорамно движение)
                  </option>
                </select>
              </div>
            )}

            <div className="form-group">
              <label className="form-label" htmlFor="select-photo-target-fps">
                Кадрова честота (FPS гладкост)
              </label>
              <select
                id="select-photo-target-fps"
                className="form-select"
                value={targetFps}
                onChange={(e) => setTargetFps(Number(e.target.value) === 30 ? 30 : 60)}
              >
                <option value={60}>⚡ 60 FPS Ultra Smooth Cinema (Препоръчано)</option>
                <option value={30}>🎬 30 FPS Standard HD</option>
              </select>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="select-tts-engine">
                Българско студийно озвучаване (TTS като в IslamicReels)
              </label>
              <select
                id="select-tts-engine"
                className="form-select"
                value={ttsEngine}
                onChange={async (e) => {
                  const nextEngine = e.target.value as TtsEngineType;
                  setTtsEngine(nextEngine);
                  setEditingApiKey(false);
                  try {
                    const res = await studioApi.saveSettings({ ttsEngine: nextEngine });
                    onSettingsSaved(res.settings);
                  } catch {}
                }}
              >
                <option value="gemini_studio">
                  Google AI Studio / Gemini TTS — Charon + Shure SM7B (Глас №1 от IslamicReels)
                </option>
                <option value="elevenlabs">
                  ElevenLabs Multilingual v2 — Adam + Shure SM7B (Глас №2 от IslamicReels)
                </option>
                <option value="google_free">
                  Борислав Neural — Вграден БГ глас (Резервен №3 — Веднага без ключ)
                </option>
                <option value="google_cloud">
                  Google Cloud Text-to-Speech API (API ключ — bg-BG)
                </option>
              </select>
            </div>

            {ttsEngine === "google_free" && (
              <div
                style={{
                  padding: "9px 11px",
                  borderRadius: 9,
                  background: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                  fontSize: 11.8,
                  lineHeight: 1.45,
                  color: "var(--text-secondary)",
                }}
              >
                💡 За 100% идентичен студиен глас с последните облачни видеа на{" "}
                <strong>IslamicReels</strong> изберете по-горе{" "}
                <strong>Google AI Studio — Charon</strong> (с Вашия <code>GEMINI_API_KEY</code>) или{" "}
                <strong>ElevenLabs v2 — Adam</strong> (с Вашия <code>ELEVENLABS_API_KEY</code>).
              </div>
            )}

            {(ttsEngine === "gemini_studio" ||
              ttsEngine === "elevenlabs" ||
              ttsEngine === "google_cloud") && (
              <div
                style={{
                  padding: 11,
                  borderRadius: 9,
                  background: "var(--bg-input)",
                  border: "1px solid var(--border-strong)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 9,
                }}
              >
                {ttsEngine === "gemini_studio" && (
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label" htmlFor="select-gemini-voice">
                      Студиен глас от Google AI Studio (+ Shure SM7B EQ)
                    </label>
                    <select
                      id="select-gemini-voice"
                      className="form-select"
                      value={geminiVoiceName}
                      onChange={async (e) => {
                        const v = e.target.value;
                        setGeminiVoiceName(v);
                        try {
                          const res = await studioApi.saveSettings({ geminiVoiceName: v });
                          onSettingsSaved(res.settings);
                        } catch {}
                      }}
                    >
                      <option value="Charon">
                        Charon (Дълбок мъжки глас — Основен глас №1 от IslamicReels)
                      </option>
                      <option value="Orus">Orus (Плътен рекламен мъжки глас)</option>
                      <option value="Fenrir">Fenrir (Енергичен мъжки глас)</option>
                      <option value="Puck">Puck (Динамичен младежки глас)</option>
                      <option value="Kore">Kore (Ясен женски студиен глас)</option>
                      <option value="Aoede">Aoede (Топъл женски рекламен глас)</option>
                    </select>
                  </div>
                )}

                {ttsEngine === "elevenlabs" && (
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label" htmlFor="select-elevenlabs-voice">
                      Студиен глас от ElevenLabs Multilingual v2 (+ Shure SM7B EQ)
                    </label>
                    <select
                      id="select-elevenlabs-voice"
                      className="form-select"
                      value={elevenLabsVoiceId}
                      onChange={async (e) => {
                        const v = e.target.value;
                        setElevenLabsVoiceId(v);
                        try {
                          const res = await studioApi.saveSettings({ elevenLabsVoiceId: v });
                          onSettingsSaved(res.settings);
                        } catch {}
                      }}
                    >
                      <option value="pNInz6obpgDQGcFmaJgB">
                        Adam (Дълбок реалистичен глас — Глас №2 от IslamicReels)
                      </option>
                      <option value="nPczCjzI2devNBz1zQrb">
                        Brian (Дълбок кинематографичен мъжки глас)
                      </option>
                      <option value="onwK4e9ZLuTAKqWW03F9">
                        Daniel (Авторитетен дикторски мъжки глас)
                      </option>
                      <option value="N2lVS1w4EtoT3dr4eOWO">
                        Callum (Плътен мъжки рекламен глас)
                      </option>
                      <option value="ErXwobaYiN019PkySvjV">
                        Antoni (Топъл мъжки рекламен глас)
                      </option>
                    </select>
                  </div>
                )}

                {((ttsEngine === "gemini_studio" && settings.hasGeminiApiKey) ||
                  (ttsEngine === "elevenlabs" && settings.hasElevenLabsApiKey) ||
                  (ttsEngine === "google_cloud" && settings.hasGoogleCloudTtsApiKey)) &&
                !editingApiKey ? (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        color: "var(--status-emerald)",
                      }}
                    >
                      ✓ API ключът за{" "}
                      {ttsEngine === "gemini_studio"
                        ? "Google AI Studio (Charon)"
                        : ttsEngine === "elevenlabs"
                          ? "ElevenLabs v2 (Adam)"
                          : "Google Cloud TTS"}{" "}
                      е активен
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setEditingApiKey(true)}
                    >
                      Смени ключ
                    </button>
                  </div>
                ) : (
                  <>
                    <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                      Поставете Вашия{" "}
                      {ttsEngine === "gemini_studio"
                        ? "GEMINI_API_KEY от IslamicReels (aistudio.google.com)"
                        : ttsEngine === "elevenlabs"
                          ? "ELEVENLABS_API_KEY от IslamicReels (elevenlabs.io)"
                          : "Google Cloud TTS API ключ"}
                      :
                    </span>
                    <div style={{ display: "flex", gap: 6 }}>
                      <input
                        type="password"
                        className="form-input"
                        placeholder={ttsEngine === "elevenlabs" ? "sk_..." : "AIzaSy..."}
                        value={apiKeyDraft}
                        onChange={(e) => setApiKeyDraft(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={handleSaveInlineApiKey}
                      >
                        Запази
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={branding.showSubtitles}
                  onChange={(e) => updateBrandingAndPersist({ showSubtitles: e.target.checked })}
                />
                <span>Динамични български субтитри (караоке акцент)</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={branding.showPriceBadge}
                  onChange={(e) => updateBrandingAndPersist({ showPriceBadge: e.target.checked })}
                />
                <span>Показвай цена и ДДС статус (Освободен / Без / С ДДС)</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={branding.showLeasingBar !== false}
                  onChange={(e) =>
                    updateBrandingAndPersist({ showLeasingBar: e.target.checked })
                  }
                />
                <span>Лизинг лента: 20% първоначална + месечна вноска (60 мес.)</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={branding.showZoneIndicator}
                  onChange={(e) =>
                    updateBrandingAndPersist({ showZoneIndicator: e.target.checked })
                  }
                />
                <span>Точен индикатор ЕКСТЕРИОР / ИНТЕРИОР горе вдясно</span>
              </label>
            </div>

            <OverlayLayoutControls
              value={branding.overlayLayout}
              defaultLayout={DEFAULT_PHOTO_OVERLAY_LAYOUT}
              onChange={classicUpdateOverlayLayout}
              onReset={() => classicUpdateOverlayLayout({ ...DEFAULT_PHOTO_OVERLAY_LAYOUT })}
              dragModeActive={classicDragLayoutMode}
              onToggleDragMode={() => setClassicDragLayoutMode((v) => !v)}
              compact
            />

            {/* Salafi Halal Natural SFX & Natural Ambience Controls (100% Zero Music) */}
            <div
              style={{
                padding: 11,
                borderRadius: 10,
                background: "var(--bg-input)",
                border: "1px solid hsla(154, 64%, 44%, 0.32)",
                display: "flex",
                flexDirection: "column",
                gap: 9,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <strong style={{ fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 6, color: "var(--status-emerald)" }}>
                  <Wind size={14} /> Халал Натурално Аудио (0% музика)
                </strong>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ padding: "3px 8px", fontSize: 11.5 }}
                  onClick={handlePreviewHalalAudio}
                  title="Чуй 3-секунден пример: природен фон + затвор на камера + затваряне на врата + лек въздух"
                >
                  <Volume2 size={12} /> Чуй пример
                </button>
              </div>

              <label className="checkbox-row" style={{ fontSize: 12.2 }}>
                <input
                  type="checkbox"
                  checked={branding.halalSfxEnabled !== false}
                  onChange={(e) => updateBrandingAndPersist({ halalSfxEnabled: e.target.checked })}
                />
                <span>Натурални SFX (затвор, врата на кола, лек въздух)</span>
              </label>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" htmlFor="select-halal-ambience" style={{ fontSize: 11.5 }}>
                  Природен фонов шум (без инструменти/тонове)
                </label>
                <select
                  id="select-halal-ambience"
                  className="form-select"
                  value={branding.halalAmbienceMode || "outdoor_breeze"}
                  onChange={(e) =>
                    updateBrandingAndPersist({
                      halalAmbienceMode: e.target.value as HalalAmbienceMode,
                    })
                  }
                >
                  <option value="auto">🤖 Автоматично според кадрите и атмосферата (Екстериор ↔ Интериор)</option>
                  <option value="outdoor_breeze">Лек външен вятър / открит въздух (Препоръчано)</option>
                  <option value="gentle_rain">Тих природен дъжд</option>
                  <option value="cabin_air">Естествен тих въздух (Салон / Шоурум)</option>
                  <option value="none">Без фонов шум (само глас / SFX)</option>
                </select>
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" htmlFor="select-halal-level" style={{ fontSize: 11.5 }}>
                  Интензивност на натуралното аудио
                </label>
                <select
                  id="select-halal-level"
                  className="form-select"
                  value={branding.halalAmbienceLevel || "subtle"}
                  onChange={(e) => {
                    const lvl = e.target.value as HalalAudioLevel;
                    updateBrandingAndPersist({
                      halalAmbienceLevel: lvl,
                      halalSfxLevel: lvl,
                    });
                  }}
                >
                  <option value="subtle">Деликатно (гласът е 100% на преден план)</option>
                  <option value="medium">Умерено (по-осезаеми натурални ефекти)</option>
                </select>
              </div>
            </div>

            {/* Pre-render quick script review & edit right above Render button */}
            {segments.length > 0 && (
              <div
                style={{
                  padding: 11,
                  borderRadius: 10,
                  background: "var(--bg-input)",
                  border: "1px solid hsla(210, 90%, 60%, 0.35)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <strong style={{ fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <Pencil size={13} /> Текст преди рендиране ({segments.length} сцени)
                  </strong>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ padding: "3px 8px", fontSize: 11.5 }}
                      disabled={previewingAudioId === "full_script"}
                      onClick={() =>
                        handlePreviewVoice(
                          segments
                            .map((s) => s.text.trim())
                            .filter(Boolean)
                            .join(" "),
                          "full_script",
                        )
                      }
                    >
                      <Volume2 size={12} /> {previewingAudioId === "full_script" ? "Синтез..." : "Чуй"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ padding: "3px 9px", fontSize: 11.5 }}
                      onClick={() => setShowPreRenderTextReview((v) => !v)}
                    >
                      {showPreRenderTextReview ? "Скрий текста" : "✏️ Редактирай текста"}
                    </button>
                  </div>
                </div>
                {!showPreRenderTextReview ? (
                  <div
                    onClick={() => setShowPreRenderTextReview(true)}
                    style={{
                      fontSize: 12,
                      color: "var(--text-secondary)",
                      lineHeight: 1.45,
                      cursor: "pointer",
                      display: "-webkit-box",
                      WebkitLineClamp: 3,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }}
                    title="Натиснете, за да редактирате текста преди рендиране"
                  >
                    {segments.map((s) => s.text).join(" • ")}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {segments.map((seg, idx) => (
                      <label key={seg.id} className="form-field" style={{ gap: 4 }}>
                        <span style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                          Сцена {idx + 1} ({seg.zone === "interior" ? "ИНТЕРИОР" : "ЕКСТЕРИОР"}):
                        </span>
                        <textarea
                          className="form-textarea"
                          rows={2}
                          value={seg.text}
                          onChange={(e) => handleSegmentTextChange(seg.id, e.target.value)}
                        />
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 24/7 Phone-Independent Cloud vs Fast Local Render Mode */}
            {cloud24x7Ready && (
              <div
                style={{
                  padding: 10,
                  borderRadius: 10,
                  background: "var(--bg-input)",
                  border:
                    renderLocation === "cloud_24_7"
                      ? "1px solid hsla(154, 64%, 44%, 0.45)"
                      : "1px solid var(--border-strong)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${renderLocation === "cloud_24_7" ? "btn-emerald" : "btn-ghost"}`}
                    disabled={rendering}
                    onClick={() => setRenderLocation("cloud_24_7")}
                    style={{ justifyContent: "center", fontSize: 11.5 }}
                  >
                    <Cloud size={13} /> 24/7 Облак
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${renderLocation === "local_device" ? "btn-secondary" : "btn-ghost"}`}
                    disabled={rendering}
                    onClick={() => setRenderLocation("local_device")}
                    style={{ justifyContent: "center", fontSize: 11.5 }}
                  >
                    <Cpu size={13} /> Локално (~15s)
                  </button>
                </div>
                <div style={{ fontSize: 11.5, lineHeight: 1.4, color: "var(--text-secondary)" }}>
                  {renderLocation === "cloud_24_7" ? (
                    <>
                      <strong style={{ color: "var(--status-emerald)" }}>
                        {hasDirectGitHubCloudToken(settings)
                          ? "⚡ Директен 24/7 GitHub сървър"
                          : "☁️ 24/7 Облак активен БЕЗ токен"}
                      </strong>{" "}
                      — изпраща се за ~2 сек., след което можете да затворите Safari или да
                      заключите телефона. Сървърът рендира 1080p • {targetFps} FPS сам и видеото Ви
                      чака готово!
                    </>
                  ) : (
                    <>
                      Бърз рендер директно на това устройство (~15 сек.). Дръжте екрана отворен до
                      приключване.
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Active 24/7 Cloud Job Recovery Monitor (when user returns after closing Safari/iPhone) */}
            {!rendering && pendingCloudPhotoJobs.length > 0 && (
              <div
                style={{
                  padding: 10,
                  borderRadius: 10,
                  background: "hsla(204, 82%, 57%, 0.12)",
                  border: "1px solid hsla(204, 82%, 57%, 0.42)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <strong style={{ fontSize: 12, color: "var(--status-sky)", display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <Cloud size={13} /> Активен 24/7 Облачен Рендер ({pendingCloudPhotoJobs.length})
                  </strong>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ padding: "3px 8px", fontSize: 11 }}
                    disabled={checkingCloudNow}
                    onClick={() => void handleCheckCloudNow()}
                  >
                    <RefreshCw size={11} /> {checkingCloudNow ? "Проверява..." : "Провери сега"}
                  </button>
                </div>
                <div style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                  {pendingCloudPhotoJobs[0].title} — рендира се на 24/7 сървъра и ще се изтегли
                  автоматично щом приключи.
                </div>
              </div>
            )}

            <button
              id="btn-render-video"
              type="button"
              className="btn btn-primary"
              style={{ padding: "12px 18px", fontSize: 14.5 }}
              disabled={rendering || segments.length === 0}
              onClick={handleRenderVideo}
            >
              {renderLocation === "cloud_24_7" && cloud24x7Ready ? (
                <Cloud size={17} />
              ) : (
                <Film size={17} />
              )}
              {rendering
                ? renderLocation === "cloud_24_7" && cloud24x7Ready
                  ? `☁️ 24/7 Облак (${renderPct}%)...`
                  : `Рендиране (${renderPct}%)...`
                : renderLocation === "cloud_24_7" && cloud24x7Ready
                  ? `☁️ Рендирай в 24/7 Облака (${targetFps} FPS HD)`
                  : "Рендирай 1080p HD Видео + Корица"}
            </button>

            {rendering && (
              <div
                style={{
                  padding: "9px 11px",
                  borderRadius: 9,
                  background: cloudDetachedSafely
                    ? "hsla(154, 64%, 20%, 0.22)"
                    : "var(--bg-input)",
                  border: cloudDetachedSafely
                    ? "1px solid hsla(154, 64%, 44%, 0.55)"
                    : "1px solid var(--border-strong)",
                  fontSize: 11.8,
                  lineHeight: 1.45,
                  color: cloudDetachedSafely ? "#bbf7d0" : "var(--text-secondary)",
                }}
              >
                {cloudDetachedSafely ? (
                  <>
                    ✅ <strong>В 24/7 ОБЛАКА Е!</strong> Вече можете спокойно да затворите Safari
                    или да заключите телефона — сървърът рендира 1080p • {targetFps} FPS сам и
                    видеото ще се зареди автоматично!
                  </>
                ) : renderLocation === "cloud_24_7" && cloud24x7Ready ? (
                  <>
                    ⬆️ <strong>Изчакайте 2–3 сек. до 20%</strong>, докато снимките и таймлайнът се
                    изпратят към 24/7 Облака...
                  </>
                ) : (
                  renderStatusMsg || "Рендиране в ход..."
                )}
              </div>
            )}

            {rendering && (
              <button
                id="btn-cancel-photo-render"
                type="button"
                className="btn btn-secondary"
                style={{
                  width: "100%",
                  justifyContent: "center",
                  borderColor: "rgba(239, 68, 68, 0.65)",
                  background: "rgba(239, 68, 68, 0.16)",
                  color: "#fecaca",
                  fontWeight: 800,
                }}
                onClick={() => void handleCancelPhotoRender()}
              >
                <Square size={14} />{" "}
                {cloudDetachedSafely
                  ? "✕ Затвори изчакването (продължава в 24/7 облака)"
                  : "✕ АНУЛИРАЙ РЕНДИРАНЕТО"}
              </button>
            )}

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                id="btn-reset-photo-studio"
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ flex: 1, justifyContent: "center" }}
                onClick={() => {
                  if (onResetVideoStudio) {
                    void onResetVideoStudio().catch(() => {});
                  } else {
                    void handleCancelPhotoRender();
                  }
                }}
                title="Спира активния рендер и нулира настройките и кеша на Видео Студиото"
              >
                <RotateCcw size={13} /> Анулирай Студиото
              </button>

              {onClearAllDownloads && (
                <button
                  id="btn-clear-photo-downloads"
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{
                    flex: 1,
                    justifyContent: "center",
                    borderColor: "rgba(239, 68, 68, 0.42)",
                    color:
                      activeJob || readyDownloadsCount > 0 ? "#fca5a5" : undefined,
                  }}
                  disabled={!activeJob && readyDownloadsCount === 0 && !rendering}
                  onClick={() => {
                    void onClearAllDownloads()
                      .then(() => {
                        if (!unmountedRef.current) setActiveJob(null);
                      })
                      .catch(() => {});
                  }}
                  title="Изтрива и анулира всички готови видеа и изтегляния от устройството"
                >
                  <Trash2 size={13} /> Анулирай Изтеглянията
                  {readyDownloadsCount > 0 ? ` (${readyDownloadsCount})` : ""}
                </button>
              )}
            </div>
          </div>
        </div>
      </aside>
    </div>
    </>
  );
};
