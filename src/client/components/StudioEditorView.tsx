import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  EyeOff,
  Film,
  Image as ImageIcon,
  Pencil,
  Plus,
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
  PhotoZone,
  RenderedVideoJob,
  ScriptSegment,
  StudioSettings,
  TtsEngineType,
  VideoAspectRatio,
  VideoFramingMode,
} from "../../shared/types";
import { TEXT_SCRIPT_MODEL_OPTIONS_BG } from "../../shared/gemini-model-resolver";
import {
  assignSynchronizedPhotosToSegments,
  buildBulgarianScriptWithMeta,
  categorizeExtras,
  detectZoneFromBulgarianText,
  type ScriptHookMeta,
  type ScriptStylePreset,
} from "../../shared/script-sync";
import { calculateCarLeasingQuote, formatBgDec2 } from "../../shared/leasing-calculator";
import {
  buildHalalAudioPreviewWav,
  resolveHalalAudioConfig,
} from "../../shared/halal-natural-audio";
import { formatShortZoneBadge } from "../../shared/photo-shot-tags";
import {
  evaluateCarPriceFreshness,
  formatPriceDeltaEurBg,
  formatPriceEurBg,
} from "../../shared/price-tracker";
import { studioApi, type ClientCarListing, type ClientCarPhoto } from "../api";
import { clearPendingRenderCheckpoint } from "../rendered-videos-store";
import { downloadMediaSafely } from "../video-download";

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
  const initialScript = car ? buildBulgarianScriptWithMeta(car, "dynamic_reel") : null;
  const [segments, setSegments] = useState<ScriptSegment[]>(() => initialScript?.segments || []);
  const [activePreset, setActivePreset] = useState<ScriptStylePreset>("dynamic_reel");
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

  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [editingApiKey, setEditingApiKey] = useState(false);
  const [loadingScript, setLoadingScript] = useState(false);
  const [reanalyzingPhotos, setReanalyzingPhotos] = useState(false);
  const [previewingAudioId, setPreviewingAudioId] = useState<string | null>(null);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
  const [audioEngineLabel, setAudioEngineLabel] = useState<string>("");
  const halalPreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const halalPreviewUrlRef = useRef<string | null>(null);

  const [rendering, setRendering] = useState(false);
  const [renderStatusMsg, setRenderStatusMsg] = useState("");
  const [activeJob, setActiveJob] = useState<RenderedVideoJob | null>(latestJobForCar);
  const [publishing, setPublishing] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "info" | "success" | "error"; text: string } | null>(
    null,
  );

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const renderAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setActiveJob(latestJobForCar);
  }, [latestJobForCar]);

  useEffect(() => {
    if (!resetStudioSignal) return;
    renderAbortRef.current?.abort();
    renderAbortRef.current = null;
    void clearPendingRenderCheckpoint("photo_studio");
    setRendering(false);
    setRenderStatusMsg("");
    setAudioPreviewUrl(null);
    if (car) {
      const built = buildBulgarianScriptWithMeta(car, "dynamic_reel");
      setActivePreset("dynamic_reel");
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
    if (!rendering || typeof window === "undefined") return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue =
        "Видеото се рендира в момента. Ако затворите браузъра, рендирането ще продължи при следващо отваряне.";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [rendering]);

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

  useEffect(() => {
    if (!car) return;
    setFeedback(null);
    setAudioPreviewUrl(null);
    // 1. Instant 0ms car-unique Bulgarian script & photo sync (each car gets its own distinct hook!)
    const built = buildBulgarianScriptWithMeta(car, "dynamic_reel");
    setActivePreset("dynamic_reel");
    setSegments(built.segments);
    setActiveHookMeta(built.hookMeta);
    saveRecentHookId(built.hookMeta.hookId);

    // 2. Load all thumbnails in 1 single batch request (eliminates burst image requests)
    let cancelled = false;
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
  }, [car?.id]);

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
  const photoById = new Map<string, ClientCarPhoto>(car.photos.map((p) => [p.id, p]));

  const handlePhotoZoneSwap = async (photo: ClientCarPhoto) => {
    const nextZone: PhotoZone = photo.zone === "exterior" ? "interior" : "exterior";
    const optimisticCar: ClientCarListing = {
      ...car,
      photos: car.photos.map((p) => (p.id === photo.id ? { ...p, zone: nextZone } : p)),
    };
    onCarUpdated(optimisticCar);
    setSegments((prev) => assignSynchronizedPhotosToSegments(optimisticCar, prev));
    try {
      const res = await studioApi.updatePhoto(car.id, photo.id, { zone: nextZone });
      onCarUpdated(res.car);
      setSegments((prev) => assignSynchronizedPhotosToSegments(res.car, prev));
    } catch {}
  };

  const handlePhotoExcludeToggle = async (photo: ClientCarPhoto) => {
    const nextExcluded = !photo.excluded;
    const optimisticCar: ClientCarListing = {
      ...car,
      photos: car.photos.map((p) => (p.id === photo.id ? { ...p, excluded: nextExcluded } : p)),
    };
    onCarUpdated(optimisticCar);
    setSegments((prev) => assignSynchronizedPhotosToSegments(optimisticCar, prev));
    try {
      const res = await studioApi.updatePhoto(car.id, photo.id, { excluded: nextExcluded });
      onCarUpdated(res.car);
      setSegments((prev) => assignSynchronizedPhotosToSegments(res.car, prev));
    } catch {}
  };

  const handleEditPhotoBadge = async (photo: ClientCarPhoto) => {
    const current = formatShortZoneBadge(photo.zone, photo.shotTag, photo.exactBadgeBg);
    const shortCurrent = current.replace(/^(?:ЕКСТЕРИОР|ИНТЕРИОР)\s*•\s*/i, "");
    const edited = window.prompt(
      `Какво точно се вижда на тази снимка? (показва се горе вдясно до ${photo.zone === "interior" ? "ИНТЕРИОР" : "ЕКСТЕРИОР"}):`,
      shortCurrent,
    );
    if (edited === null) return;
    const formatted = formatShortZoneBadge(photo.zone, photo.shotTag, edited.trim());
    const optimisticCar: ClientCarListing = {
      ...car,
      photos: car.photos.map((p) =>
        p.id === photo.id ? { ...p, exactBadgeBg: formatted, visionVerified: true } : p,
      ),
    };
    onCarUpdated(optimisticCar);
    try {
      const res = await studioApi.updatePhoto(car.id, photo.id, { exactBadgeBg: edited.trim() });
      onCarUpdated(res.car);
    } catch {}
  };

  const handleReanalyzePhotosExact = async () => {
    setReanalyzingPhotos(true);
    setFeedback(null);
    try {
      const res = await studioApi.reanalyzeCarPhotos(car.id);
      onCarUpdated(res.car);
      setSegments((prev) => assignSynchronizedPhotosToSegments(res.car, prev));
      setFeedback({
        type: "success",
        text: `Готово! AI разпозна с висока точност ${res.visionVerifiedCount ?? res.car.photos.length} снимки за горния индикатор.`,
      });
    } catch (err: any) {
      setFeedback({ type: "error", text: err?.message || "Грешка при AI анализ на снимките." });
    } finally {
      setReanalyzingPhotos(false);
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
    setSegments(freshBuilt.segments);
    setActiveHookMeta(freshBuilt.hookMeta);
    setAudioPreviewUrl(null);
    setLastAiTextModelUsed(chosenModel === "template_bg" ? "template_bg" : "");
    saveRecentHookId(freshBuilt.hookMeta.hookId);

    // 2. Gemini AI Pro/Flash creative Bulgarian copy when API key is configured and model !== template_bg
    const hasGemKey =
      settings.hasGeminiApiKey || (settings.geminiApiKey || "").trim().length >= 12;
    if (hasGemKey && chosenModel !== "template_bg") {
      setLoadingScript(true);
      try {
        const res = await studioApi.generateScript(car.id, preset, {
          randomize: true,
          avoidHookIds,
          previousHookText,
          geminiTextModel: chosenModel,
        });
        if (res.segments?.length > 0) {
          setSegments(res.segments);
          if (res.hookMeta?.modelUsed) {
            setLastAiTextModelUsed(res.hookMeta.modelUsed);
          }
          if (res.hookMeta) {
            setActiveHookMeta(res.hookMeta);
            saveRecentHookId(res.hookMeta.hookId);
          }
        }
      } catch {
        // Keep the fresh 0ms randomized script
      } finally {
        setLoadingScript(false);
      }
    }
  };

  const handleSegmentTextChange = (segId: string, newText: string) => {
    const updated = segments.map((s) => {
      if (s.id !== segId) return s;
      const nextZone = autoDetectZones ? detectZoneFromBulgarianText(newText, s.zone) : s.zone;
      return { ...s, text: newText, zone: nextZone };
    });
    setSegments(assignSynchronizedPhotosToSegments(car, updated));
  };

  const handleSegmentZoneFlip = (segId: string) => {
    const updated: ScriptSegment[] = segments.map((s) =>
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
    );
    setSegments(assignSynchronizedPhotosToSegments(car, updated));
  };

  const handleAddSegment = (zone: PhotoZone) => {
    const next: ScriptSegment[] = [
      ...segments,
      {
        id: `seg_custom_${Date.now()}`,
        order: segments.length,
        label: zone === "interior" ? "Допълнителен интериорен акцент" : "Допълнителен външен акцент",
        zone,
        text:
          zone === "interior"
            ? "Вътре в салона се отличават удобните седалки, мултимедията и безупречната поддръжка."
            : "Отвън автомобилът привлича погледа с оригинални джанти и динамичен профил.",
        assignedPhotoIds: [],
      },
    ];
    setSegments(assignSynchronizedPhotosToSegments(car, next));
  };

  const handleRemoveSegment = (segId: string) => {
    if (segments.length <= 1) return;
    const next = segments.filter((s) => s.id !== segId);
    setSegments(assignSynchronizedPhotosToSegments(car, next));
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

  const handlePreviewVoice = async (text: string, idKey: string) => {
    setPreviewingAudioId(idKey);
    setFeedback(null);
    try {
      await persistPendingInlineApiKeyIfPresent();
      const res = await studioApi.previewTts({
        text,
        engine: ttsEngine,
        voiceName: resolveSelectedVoiceParam(),
        carId: car.id,
      });
      setAudioPreviewUrl(res.audioDataUrl);
      setAudioEngineLabel(`${res.engineLabel} (${res.durationSec.toFixed(1)} сек.)`);
      setTimeout(() => {
        if (audioRef.current) {
          audioRef.current.load();
          audioRef.current.play().catch(() => {});
        }
      }, 60);
    } catch (err: any) {
      setFeedback({ type: "error", text: err.message });
    } finally {
      setPreviewingAudioId(null);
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
    renderAbortRef.current?.abort();
    renderAbortRef.current = null;
    await clearPendingRenderCheckpoint("photo_studio");
    setRendering(false);
    setRenderStatusMsg("");
    setFeedback({ type: "info", text: "Рендирането беше анулирано." });
  };

  const handleRenderVideo = async () => {
    const abortCtrl = new AbortController();
    renderAbortRef.current = abortCtrl;
    setRendering(true);
    setFeedback(null);
    setRenderStatusMsg(
      ttsEngine === "gemini_studio"
        ? "Синтезиране на студиен глас Charon + Shure SM7B (Google AI Studio)..."
        : ttsEngine === "elevenlabs"
          ? "Синтезиране на студиен глас Adam + Shure SM7B (ElevenLabs Multilingual v2)..."
          : "Синтезиране на българско озвучаване и рендиране на 1080p HD видео...",
    );

    // Poll job progress every 1.4s while rendering (Node server mode)
    const poll = window.setInterval(async () => {
      try {
        const res = await studioApi.getJobs();
        const running = res.jobs.find(
          (j) =>
            j.carId === car.id &&
            (j.status === "synthesizing_tts" || j.status === "rendering_video"),
        );
        if (running) {
          setRenderStatusMsg(`${running.stageMessage} (${running.progress}%)`);
        }
      } catch {}
    }, 1400);

    try {
      await persistPendingInlineApiKeyIfPresent();
      const res = await studioApi.renderVideo(
        {
          carId: car.id,
          segments,
          aspectRatio,
          framingMode,
          targetFps,
          ttsEngine,
          voiceName: resolveSelectedVoiceParam(),
          branding,
        },
        (pct, stage) => {
          setRenderStatusMsg(`${stage} (${pct}%)`);
        },
        abortCtrl.signal,
      );
      setActiveJob(res.job);
      setSegments(res.job.segments);
      onJobCompleted(res.job);
      setFeedback({
        type: "success",
        text: `Готово! Рендирано ${res.job.aspectRatio} HD видео (${res.job.durationSec.toFixed(1)} сек.) с ${res.job.ttsEngineUsed}.`,
      });
    } catch (err: any) {
      if (err?.message === "RENDER_ABORTED" || err?.name === "AbortError" || abortCtrl.signal.aborted) {
        setFeedback({ type: "info", text: "Рендирането беше анулирано." });
      } else {
        setFeedback({ type: "error", text: err.message });
      }
    } finally {
      window.clearInterval(poll);
      if (renderAbortRef.current === abortCtrl) {
        renderAbortRef.current = null;
      }
      setRendering(false);
      setRenderStatusMsg("");
    }
  };

  const handlePublishActiveJob = async () => {
    if (!activeJob) return;
    setPublishing(true);
    setFeedback(null);
    try {
      await onPublishJob(activeJob.id);
      setFeedback({
        type: "success",
        text: "Видеото и корицата са качени успешно чрез Upload-Post API и записани в защитния регистър!",
      });
    } catch (err: any) {
      setFeedback({ type: "error", text: err.message });
    } finally {
      setPublishing(false);
    }
  };

  return (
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
              value={car.id}
              onChange={(e) => {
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
                Точен етикет за горния индикатор на всеки кадър (Преден 3/4, Профил, Задна част, Волан,
                Километраж, Мултимедия, Предни/Задни седалки, Багажник). Натиснете моливчето за ръчна корекция.
              </p>
            </div>
            <button
              id="btn-reanalyze-photos-exact"
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={reanalyzingPhotos}
              onClick={handleReanalyzePhotosExact}
              title="Използва Gemini Vision за максимално точно разпознаване какво се показва на всяка снимка"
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
                    Показват се при говор за визия и двигател
                  </span>
                </div>
                <div className="thumbs-grid">
                  {exteriorPhotos.map((p) => {
                    const src = getThumbSrc(p);
                    const badgeDisplay = formatShortZoneBadge(p.zone, p.shotTag, p.exactBadgeBg);
                    return (
                      <div
                        key={p.id}
                        className={`photo-thumb-card ${p.excluded ? "excluded" : ""}`}
                        title={`${badgeDisplay}${p.zoneReason ? ` — ${p.zoneReason}` : ""}`}
                      >
                        <span className="photo-zone-tag exterior">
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
                            title="Редактирай точния надпис за горния индикатор"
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
                    Показват се при говор за салон и екстри вътре
                  </span>
                </div>
                <div className="thumbs-grid">
                  {interiorPhotos.map((p) => {
                    const src = getThumbSrc(p);
                    const badgeDisplay = formatShortZoneBadge(p.zone, p.shotTag, p.exactBadgeBg);
                    return (
                      <div
                        key={p.id}
                        className={`photo-thumb-card ${p.excluded ? "excluded" : ""}`}
                        title={`${badgeDisplay}${p.zoneReason ? ` — ${p.zoneReason}` : ""}`}
                      >
                        <span className="photo-zone-tag interior">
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
                            title="Редактирай точния надпис за горния индикатор"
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
              <h2>3. Рекламен сценарий и синхронизация Глас ↔ Снимки</h2>
              <p>
                При говор за външната част се показват само външните снимки; при говор за интериора —
                само вътрешните (и обратното).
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
                {loadingScript ? "Пише нов Hook..." : "Нов Hook / Сценарий"}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${activePreset === "dynamic_reel" ? "btn-secondary" : "btn-ghost"}`}
                disabled={loadingScript}
                onClick={() => handleRegenerateScript("dynamic_reel")}
                title="Нов вирусен TikTok/Reels Hook"
              >
                <Sparkles size={14} /> TikTok Hook
              </button>
              <button
                type="button"
                className={`btn btn-sm ${activePreset === "luxury_review" ? "btn-secondary" : "btn-ghost"}`}
                disabled={loadingScript}
                onClick={() => handleRegenerateScript("luxury_review")}
                title="Нов Премиум Ревю Hook"
              >
                Премиум Ревю
              </button>
              <button
                type="button"
                className={`btn btn-sm ${activePreset === "leasing_offer" ? "btn-secondary" : "btn-ghost"}`}
                disabled={loadingScript}
                onClick={() => handleRegenerateScript("leasing_offer")}
                title="Нов Лизинг Оферта Hook"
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
                  🧠 AI Модел за рекламния текст (Точен цвят + Обяснение кое кое е)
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
                    ? "Пише с AI..."
                    : geminiTextModel === "template_bg"
                      ? "Обнови с БГ шаблон"
                      : "✨ Напиши с избрания AI модел"}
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
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "8px 12px",
                  borderRadius: "var(--radius-sm)",
                  background: "hsla(154, 64%, 20%, 0.16)",
                  border: "1px solid hsla(154, 64%, 44%, 0.3)",
                  fontSize: 12.5,
                }}
              >
                <span>
                  <strong style={{ color: "var(--status-emerald)" }}>Активен Hook:</strong>{" "}
                  <strong>{activeHookMeta.hookLabelBg}</strong>
                </span>
                <span style={{ color: "var(--text-secondary)", fontSize: 12 }}>
                  Всяко натискане на „Нов Hook / Сценарий“ създава различен вариант без повторение
                </span>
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
                />
              </div>
            )}

            <div className="segments-list">
              {segments.map((seg, idx) => (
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
                          ? "ЕКСТЕРИОР (Само външни снимки)"
                          : "ИНТЕРИОР (Само вътрешни снимки)"}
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

                  <div className="segment-filmstrip">
                    <span style={{ fontSize: 11.5, color: "var(--text-muted)", marginRight: 4, whiteSpace: "nowrap" }}>
                      Кадри по време на гласа:
                    </span>
                    {seg.assignedPhotoIds.map((pid) => {
                      const ph = photoById.get(pid);
                      if (!ph) return null;
                      const src = getThumbSrc(ph);
                      if (!src) return null;
                      return (
                        <img
                          key={pid}
                          src={src}
                          alt={seg.zone}
                          title={`${ph.zone === "exterior" ? "Външна" : "Вътрешна"} снимка`}
                        />
                      );
                    })}
                  </div>
                </div>
              ))}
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
            <div className={`video-monitor-box ${aspectRatio === "9:16" ? "vertical" : "horizontal"}`}>
              {!rendering && activeJob && activeJob.status === "completed" && activeJob.videoUrl ? (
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
              ) : (
                <div style={{ padding: 24, textAlign: "center", color: "var(--text-muted)" }}>
                  <Film size={36} style={{ marginBottom: 8, opacity: 0.65 }} />
                  <div style={{ fontWeight: 700, color: "var(--text-secondary)", marginBottom: 4 }}>
                    {rendering
                      ? renderStatusMsg || "Рендиране на видео..."
                      : `Готов за рендиране (${aspectRatio === "9:16" ? "1080×1920" : "1920×1080"})`}
                  </div>
                  <div style={{ fontSize: 12 }}>
                    Плавни Ken Burns движения, субтитри и IS AUTO Варна брандинг
                  </div>
                </div>
              )}
            </div>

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
                    onClick={() => {
                      const targetId = activeJob.id;
                      setActiveJob(null);
                      void onDeleteJob(targetId);
                      setFeedback({
                        type: "info",
                        text: "Готовото видео беше анулирано и изтрито от устройството.",
                      });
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
                  onChange={(e) => setBranding({ ...branding, showSubtitles: e.target.checked })}
                />
                <span>Динамични български субтитри (караоке акцент)</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={branding.showPriceBadge}
                  onChange={(e) => setBranding({ ...branding, showPriceBadge: e.target.checked })}
                />
                <span>Показвай цена и ДДС статус (Освободен / Без / С ДДС)</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={branding.showLeasingBar !== false}
                  onChange={(e) =>
                    setBranding({ ...branding, showLeasingBar: e.target.checked })
                  }
                />
                <span>Лизинг лента: 20% първоначална + месечна вноска (60 мес.)</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={branding.showZoneIndicator}
                  onChange={(e) =>
                    setBranding({ ...branding, showZoneIndicator: e.target.checked })
                  }
                />
                <span>Точен индикатор ЕКСТЕРИОР / ИНТЕРИОР горе вдясно</span>
              </label>
            </div>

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

            <button
              id="btn-render-video"
              type="button"
              className="btn btn-primary"
              style={{ padding: "12px 18px", fontSize: 14.5 }}
              disabled={rendering || segments.length === 0}
              onClick={handleRenderVideo}
            >
              <Film size={17} />
              {rendering ? "Рендиране в ход..." : "Рендирай 1080p HD Видео + Корица"}
            </button>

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
                <Square size={14} /> ✕ АНУЛИРАЙ РЕНДИРАНЕТО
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
                    void onResetVideoStudio();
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
                    setActiveJob(null);
                    void onClearAllDownloads();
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
  );
};
