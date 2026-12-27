import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Car,
  Check,
  CheckCircle2,
  Clapperboard,
  ChevronUp,
  Cloud,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Film,
  Gauge,
  Mic,
  Palette,
  Pencil,
  Play,
  RotateCcw,
  Save,
  Scissors,
  Search,
  Sliders,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Tv,
  Upload,
  Volume2,
  Wand2,
  Wind,
} from "lucide-react";
import {
  buildAnalyzedClipsForScript,
  buildAnalyzedClipsSignature,
  buildClipShotLabelsBg,
  collectClipShotTags,
  getAnalyzedClipsZoneSummary,
} from "../../shared/listing-facts.js";
import {
  DEFAULT_PRO_EDIT_CONFIG,
  normalizeProEditConfig,
  PRO_TRANSITION_PACK_SPECS,
  TIKTOK_CAPTION_STYLE_SPECS,
  VIDEO_MOTION_BLUR_SPECS,
  VIDEO_STABILIZATION_SPECS,
  type ProEditConfig,
  type ProTransitionPackId,
  type TikTokCaptionStyleId,
  type VideoMotionBlurMode,
  type VideoStabilizationMode,
} from "../../shared/cinema-pro-fx";
import {
  analyzeEngineStartupAndRevs,
  buildAllClipsTimeline,
  buildExpandedAudioShotsFromClipTimeline,
  buildListingAutoScript,
  calcEffectiveEngineIntroDurationSec,
  COLOR_GRADE_PRESETS,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  enforceStartupBeforeRevClipOrder,
  hasCustomClipGradeOverride,
  matchCarListingsFromHints,
  resolveEffectiveColorGrade,
  selectBestClipSubwindow,
  sortClipsExteriorThenInterior,
  type AiVoiceChoice,
  type DirectorShotPlanRow,
  type CarListingMatch,
  type CarSoundConfig,
  type CarSoundPlacement,
  type CarSoundPresetId,
  type ClipAudioRole,
  type ClipBackgroundAudioConfig,
  type ColorGradeConfig,
  type ColorGradePresetId,
  type PerClipGradeOverride,
  type VoiceMixConfig,
  type VoiceMixMode,
} from "../../shared/clip-director-engine";
import {
  assignClipToShotRow,
  alignScriptTextToClips,
  buildAutoShotPlan,
  clearShotPlanRowSpeed,
  clearShotPlanRowTrim,
  computeSpeechMatchedTrimWindow,
  duplicateShotPlanRow,
  estimateRowSpeechDurationSec,
  findLiveSegmentForShotRow,
  isEngineIntroRow,
  joinShotPlanText,
  moveShotPlanRow,
  normalizeShotPlanSingleClipPerRow,
  preserveShotPlanUserEdits,
  pruneShotPlan,
  removeShotPlanRow,
  resolveShotRowNarrationWindow,
  setShotPlanRowSpeed,
  setShotPlanRowSpeedAndResizeTrim,
  setShotPlanRowTrim,
  syncShotPlanEngineIntroRow,
  toEngineShotPlan,
  type ShotPlanRow,
} from "../../shared/shot-plan";
import { ClipTrimPlayer, type ShotNarrationAudioSlice } from "./ClipTrimPlayer";
import {
  FullTimelinePreviewPlayer,
  type FullNarrationBundle,
} from "./FullTimelinePreviewPlayer";
import { ShotPlanEditor } from "./ShotPlanEditor";
import { SuperProStabilizerPanel } from "./SuperProStabilizerPanel";
import { CapCutClassicBanner, useStudioUiMode } from "./CapCutEditorShell";
import { ClipCapCutStudio } from "./ClipCapCutStudio";
import { reorderTimelineItems } from "../../shared/pro-timeline-utils";
import { OverlayLayoutControls } from "./OverlayLayoutControls";
import { DEFAULT_CLIP_OVERLAY_LAYOUT } from "../../shared/video-overlay-layout";
import {
  analyzeVideoAtmosphereForAudio,
  buildHalalAudioPreviewWav,
  buildHalalSfxCuesFromShots,
} from "../../shared/halal-natural-audio";
import { calculateCarLeasingQuote } from "../../shared/leasing-calculator";
import { TEXT_SCRIPT_MODEL_OPTIONS_BG } from "../../shared/gemini-model-resolver";
import {
  formatShortZoneBadge,
  inferZoneFromShotTag,
  PHOTO_SHOT_LABELS_BG,
} from "../../shared/photo-shot-tags";
import {
  detectZoneFromBulgarianText,
  generateBulgarianScriptWithGeminiChoice,
  resolveExactSpokenCarColorBg,
  type ScriptStylePreset,
} from "../../shared/script-sync";
import type {
  CarListing,
  GeminiTextModelChoice,
  HalalAmbienceMode,
  HalalAudioLevel,
  PhotoShotTag,
  PhotoZone,
  RenderedVideoJob,
  StudioSettings,
} from "../../shared/types";
import { studioApi, type ClientCarListing } from "../api";
import {
  decodeMediaAudioFromFile,
  extractRawSplicedCarSoundBuffer,
  playAudioBufferAudition,
  processCarEngineSoundBuffer,
  stopAudioAudition,
} from "../audio-fx-engine";
import {
  BackgroundClipUploadQueue,
  IDLE_UPLOAD_QUEUE_SNAPSHOT,
  type ClipUploadQueueSnapshot,
} from "../background-clip-upload-queue";
import {
  normalizeSpokenBulgarianForBrowserTts,
  synthesizeClipDirectorStudioNarration,
} from "../browser-tts";
import {
  autoIdentifyCarAndInteriorFromClips,
  ensureClipAudioBuffer,
  isMobileConstrainedBrowser,
  reanalyzeClipOptimalTrim,
  reanalyzeRestoredClipMetadata,
  refineClipWithNeuralClipVision,
  releaseVideoElementDecoder,
  type LoadedDirectorClip,
} from "../clip-analyzer";
import {
  primeFirstClipVideoDecoderForRender,
  renderUnifiedClipVideo,
  type ClipDirectorRenderResult,
} from "../clip-director-renderer";
import {
  pollCloudClipRenderJobToCompletion,
  resolveReachableCloudRenderServerInfo,
  submitAndPollCloudClipRender,
  type CloudRenderHealthInfo,
} from "../cloud-clip-render-client";
import {
  DEFAULT_GITHUB_CLOUD_REPO,
  hasDirectGitHubCloudToken,
  isGitHub24x7CloudRenderConfigured,
  MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES,
  pollGitHubCloudRenderJobToCompletion,
  submitAndPollGitHubCloudClipRender,
  verifyGitHubCloudRenderAccess,
} from "../github-cloud-render-client";
import {
  clearClipStudioSessionInIdb,
  restoreClipStudioSessionFromIdb,
  saveClipStudioSessionToIdb,
} from "../clip-session-store";
import { renderGradeSplitPreview, WebGlColorGrader } from "../color-grading-gpu";
import {
  awaitWithTimeout,
  startIosBackgroundRenderKeepAlive,
  type BackgroundKeepAliveSession,
} from "../ios-background-keepalive";
import {
  canAutoResumeCheckpoint,
  clearPendingRenderCheckpoint,
  getLatestPersistedClipDirectorVideo,
  loadPendingRenderCheckpoint,
  savePendingRenderCheckpoint,
  saveRenderedVideoToVault,
  updatePendingRenderCheckpointProgress,
  type PendingClipRenderCheckpoint,
} from "../rendered-videos-store";
import { loadStaticCarBundle } from "../serverless-engine";
import { downloadMediaSafely } from "../video-download";

const COLAB_GPU_NOTEBOOK_URL =
  "https://colab.research.google.com/github/orhanislam/Video-generator-for-IS-AUTO/blob/main/colab/IS_AUTO_Colab_GPU_60FPS_Worker.ipynb";
const GITHUB_NEW_TOKEN_URL =
  "https://github.com/settings/tokens/new?scopes=repo,workflow&description=IS+AUTO+24-7+Cloud+60FPS+Render";

export interface LiveClipRenderProgress {
  active: boolean;
  pct: number;
  stage: string;
  title: string;
  autoResumed?: boolean;
  canTogglePip?: boolean;
  pipActive?: boolean;
  isServerDetached?: boolean;
  onTogglePip?: () => void;
  onCancel?: () => void;
}

export interface LiveClipUploadProgress {
  active: boolean;
  pct: number;
  stage: string;
  totalCount: number;
  stagedOnDiskCount: number;
  completedCount: number;
  allStagedOnDisk: boolean;
  resumedFromDisk: boolean;
  canTogglePip: boolean;
  pipActive: boolean;
  onTogglePip: () => void;
  onCancel: () => void;
}

interface ClipDirectorViewProps {
  selectedCar: ClientCarListing | null;
  inventory: ClientCarListing[];
  settings: StudioSettings;
  onSelectCar: (car: ClientCarListing | null) => void;
  onSaveSettings?: (patch: Partial<StudioSettings>) => Promise<void>;
  embeddedInInventory?: boolean;
  onCollapseInline?: () => void;
  onAutoRestoreInline?: (restoredCarId: string | null) => void;
  onJobCompleted?: (job: RenderedVideoJob) => void;
  onRenderProgressNotify?: (progress: LiveClipRenderProgress | null) => void;
  onUploadProgressNotify?: (progress: LiveClipUploadProgress | null) => void;
  resetStudioSignal?: number;
  readyDownloadsCount?: number;
  onClearAllDownloads?: () => Promise<void>;
  onDeleteJob?: (jobId: string) => Promise<void>;
}

const PRESET_ORDER: ColorGradePresetId[] = [
  "natural_vivid_clear",
  "luxury_auto_cinema",
  "teal_orange_commercial",
  "dark_matte_stealth",
  "clean_showroom_daylight",
  "golden_sunset_warm",
  "natural_auto_fix",
  "none",
];

const CAR_SOUND_PRESETS: Array<{ id: CarSoundPresetId; label: string; desc: string }> = [
  {
    id: "iphone_16_pro_crystal",
    label: "iPhone 16 Pro Max • Кристален 48kHz",
    desc: "100% реален True Stereo звук (32Hz–19.8kHz) без заглушаване и реверб",
  },
  { id: "clean_studio", label: "Чист Студиен", desc: "Без вятър, плътен тон и кристален рев" },
  { id: "amg_deep_bass", label: "AMG / V8 Бас", desc: "Дълбок нисък гръм и топъл аналогов обем" },
  { id: "sport_crackle", label: "Спорт / Crackle", desc: "Остри пукоти, висока динамика и атака" },
  { id: "raw_denoised", label: "Натурален Изчистен", desc: "Само шумопотискане и чист баланс" },
];

const QUICK_SHOT_TAG_OPTIONS: Array<{ tag: PhotoShotTag; label: string }> = [
  { tag: "ext_front_34", label: "☀ Екстериор • Преден 3/4 изглед" },
  { tag: "ext_front_hero", label: "☀ Екстериор • Предна част и фарове" },
  { tag: "ext_side_profile", label: "☀ Екстериор • Страничен профил" },
  { tag: "ext_rear", label: "☀ Екстериор • Задна част и стопове" },
  { tag: "ext_wheel", label: "☀ Екстериор • Алуминиеви джанти" },
  { tag: "ext_brakes", label: "☀ Екстериор • Керамични спирачки / Апарати" },
  { tag: "ext_headlight", label: "☀ Екстериор • Предни фарове" },
  { tag: "ext_grille", label: "☀ Екстериор • Предна решетка" },
  { tag: "ext_taillight", label: "☀ Екстериор • Задни стопове" },
  { tag: "ext_mirror", label: "☀ Екстериор • Странични огледала" },
  { tag: "ext_roof", label: "☀ Екстериор • Панорамен покрив" },
  { tag: "ext_engine", label: "☀ Екстериор • Двигател" },
  { tag: "ext_exhaust", label: "☀ Екстериор • Ауспуси и дифузьор" },
  { tag: "int_cockpit", label: "🛋️ Интериор • Волан и табло" },
  { tag: "int_hud", label: "🛋️ Интериор • Head-Up Дисплей (HUD)" },
  { tag: "int_gauges", label: "🛋️ Интериор • Дигитално табло / Уреди" },
  { tag: "int_screen_console", label: "🛋️ Интериор • Мултимедия и екран" },
  { tag: "int_camera_screen", label: "🛋️ Интериор • Камера 360° / Парктроник" },
  { tag: "int_front_seats", label: "🛋️ Интериор • Предни седалки / Салон" },
  { tag: "int_rear_seats", label: "🛋️ Интериор • Задни седалки" },
  { tag: "int_gear_climate", label: "🛋️ Интериор • Скоростен лост и конзола" },
  { tag: "int_climate", label: "🛋️ Интериор • Климатроник" },
  { tag: "int_ambient", label: "🛋️ Интериор • Амбиентно осветление" },
  { tag: "int_audio", label: "🛋️ Интериор • Премиум озвучаване" },
  { tag: "int_door_panel", label: "🛋️ Интериор • Врата и бутони" },
  { tag: "int_sunroof", label: "🛋️ Интериор • Панорамен покрив отвътре" },
  { tag: "int_trunk", label: "🛋️ Интериор • Багажник" },
];

function drawWaveformCanvas(
  canvas: HTMLCanvasElement,
  buffer: AudioBuffer,
  config: CarSoundConfig,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = "#0b0e14";
  ctx.fillRect(0, 0, w, h);

  const data = buffer.getChannelData(0);
  const dur = Math.max(0.01, buffer.duration);
  const validWin = (wnd: { startSec: number; endSec: number } | null | undefined) =>
    wnd && wnd.endSec > wnd.startSec ? wnd : null;
  const isManual = Boolean(config.manualEngineWindows);
  const rawStart = validWin(config.spliceStartupWindow);
  const rawRev = validWin(config.spliceRevWindow);
  const startupOff = isManual && config.useStartupPart === false;
  const revOff = isManual && config.useRevPart === false;
  // Manual mode always shows both hand-picked windows (switched-off parts drawn greyed out).
  const hasSplice = isManual ? Boolean(rawStart || rawRev) : Boolean(rawStart && rawRev);
  const spStart = rawStart || { startSec: -1, endSec: -1 };
  const spRev = rawRev || { startSec: -1, endSec: -1 };

  const startRatio = Math.max(0, Math.min(1, config.trimStartSec / dur));
  const endRatio = Math.max(startRatio, Math.min(1, config.trimEndSec / dur));

  if (hasSplice) {
    if (rawStart) {
      const s0 = Math.max(0, Math.min(1, spStart.startSec / dur)) * w;
      const s1 = Math.max(0, Math.min(1, spStart.endSec / dur)) * w;
      ctx.fillStyle = startupOff ? "rgba(148, 163, 184, 0.10)" : "rgba(56, 189, 248, 0.16)";
      ctx.fillRect(s0, 0, Math.max(2, s1 - s0), h);
    }
    if (rawRev) {
      const r0 = Math.max(0, Math.min(1, spRev.startSec / dur)) * w;
      const r1 = Math.max(0, Math.min(1, spRev.endSec / dur)) * w;
      ctx.fillStyle = revOff ? "rgba(148, 163, 184, 0.10)" : "rgba(230, 46, 61, 0.18)";
      ctx.fillRect(r0, 0, Math.max(2, r1 - r0), h);
    }
  } else {
    const selX0 = startRatio * w;
    const selX1 = endRatio * w;
    ctx.fillStyle = "rgba(230, 46, 61, 0.16)";
    ctx.fillRect(selX0, 0, Math.max(2, selX1 - selX0), h);
  }

  const bars = 128;
  const blockSize = Math.max(1, Math.floor(data.length / bars));
  const barW = w / bars;

  for (let i = 0; i < bars; i++) {
    let peak = 0;
    const base = i * blockSize;
    for (let j = 0; j < blockSize; j += 4) {
      const v = Math.abs(data[base + j] || 0);
      if (v > peak) peak = v;
    }
    const bh = Math.max(4, Math.min(h - 24, peak * (h - 20)));
    const x = i * barW;
    const tSec = ((i + 0.5) / bars) * dur;
    let barColor = "#3a4559";
    if (hasSplice) {
      if (tSec >= spStart.startSec && tSec <= spStart.endSec) {
        barColor = startupOff ? "#4b5567" : "#38bdf8";
      } else if (tSec >= spRev.startSec && tSec <= spRev.endSec) {
        barColor = revOff ? "#4b5567" : "#e62e3d";
      }
    } else if (tSec >= config.trimStartSec && tSec <= config.trimEndSec) {
      barColor = "#e62e3d";
    }
    ctx.fillStyle = barColor;
    ctx.fillRect(x + 1, 14 + (h - 18 - bh) / 2, Math.max(1.5, barW - 2), bh);
  }

  if (!hasSplice) {
    const selX0 = startRatio * w;
    const selX1 = endRatio * w;
    ctx.fillStyle = "#f8c448";
    ctx.fillRect(selX0, 0, 2, h);
    ctx.fillRect(Math.max(0, selX1 - 2), 0, 2, h);
  }

  // Draw detected Startup ("СТАРТ") and Throttle Gas ("ГАЗ") pins right onto the waveform!
  const drawMarkerPin = (sec: number, label: string, color: string, yTop: number) => {
    const mx = Math.max(2, Math.min(w - 2, (sec / dur) * w));
    ctx.fillStyle = color;
    ctx.fillRect(mx - 1, 0, 2, h);
    ctx.font = "700 11px Manrope, sans-serif";
    const tw = ctx.measureText(label).width + 10;
    const bx = Math.max(2, Math.min(w - tw - 2, mx + 3));
    ctx.fillStyle = "rgba(11, 14, 20, 0.9)";
    ctx.fillRect(bx, yTop, tw, 16);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.strokeRect(bx, yTop, tw, 16);
    ctx.fillStyle = color;
    ctx.textBaseline = "middle";
    ctx.fillText(label, bx + 5, yTop + 8.5);
  };

  if (isManual) {
    // Hand-picked windows: label the exact selected [🔑 Старт] and [🔥 Газ] ranges.
    if (rawStart) {
      drawMarkerPin(
        spStart.startSec,
        `${startupOff ? "✕ " : ""}СТАРТ ${spStart.startSec.toFixed(2)}–${spStart.endSec.toFixed(2)}s`,
        startupOff ? "#94a3b8" : "#38bdf8",
        3,
      );
    }
    if (rawRev) {
      drawMarkerPin(
        spRev.startSec,
        `${revOff ? "✕ " : ""}ГАЗ ${spRev.startSec.toFixed(2)}–${spRev.endSec.toFixed(2)}s`,
        revOff ? "#94a3b8" : "#fde047",
        rawStart && Math.abs(spRev.startSec - spStart.startSec) < dur * 0.3 ? 21 : 3,
      );
    }
    return;
  }

  if (config.detectedStartupSec != null) {
    drawMarkerPin(
      config.detectedStartupSec,
      `СТАРТ ${config.detectedStartupSec.toFixed(1)}s`,
      "#38bdf8",
      3,
    );
  }
  if (config.detectedFirstGasSec != null) {
    drawMarkerPin(
      config.detectedFirstGasSec,
      `ГАЗ ${config.detectedFirstGasSec.toFixed(1)}s`,
      "#fde047",
      config.detectedStartupSec != null &&
        Math.abs(config.detectedFirstGasSec - config.detectedStartupSec) < dur * 0.16
        ? 21
        : 3,
    );
  }
}

export const ClipDirectorView: React.FC<ClipDirectorViewProps> = ({
  selectedCar,
  inventory,
  settings,
  onSelectCar,
  onSaveSettings,
  embeddedInInventory = false,
  onCollapseInline,
  onAutoRestoreInline,
  onJobCompleted,
  onRenderProgressNotify,
  onUploadProgressNotify,
  resetStudioSignal = 0,
  readyDownloadsCount = 0,
  onClearAllDownloads,
  onDeleteJob,
}) => {
  const [uiMode, setUiMode] = useStudioUiMode();
  const capCutClipsInputRef = useRef<HTMLInputElement | null>(null);
  const capCutEngineInputRef = useRef<HTMLInputElement | null>(null);
  const [capCutTrimClipIdx, setCapCutTrimClipIdx] = useState<number | null>(null);

  // Listing picker & auto-match state
  const [listingSearch, setListingSearch] = useState("");
  const [showListingDropdown, setShowListingDropdown] = useState(false);
  const [autoMatches, setAutoMatches] = useState<CarListingMatch[]>([]);
  const [autoMatchStatus, setAutoMatchStatus] = useState("");
  const [matchingCar, setMatchingCar] = useState(false);

  // Car title / price (automatically synced from selectedCar, editable)
  const [customTitle, setCustomTitle] = useState(selectedCar?.title || "");
  const [customPriceEur, setCustomPriceEur] = useState(selectedCar?.priceEur || 0);
  const lastSyncedCarIdRef = useRef<string | null>(selectedCar?.id || null);

  // Uploaded clips state (ALL clips included by default + Exterior/Interior recognized!)
  const [clips, setClips] = useState<LoadedDirectorClip[]>([]);
  const clipsRef = useRef<LoadedDirectorClip[]>([]);
  useEffect(() => {
    clipsRef.current = clips;
  }, [clips]);
  const analysisAbortGenRef = useRef(0);
  const [analyzingMsg, setAnalyzingMsg] = useState("");
  const [uploadQueueSnap, setUploadQueueSnap] = useState<ClipUploadQueueSnapshot>(
    IDLE_UPLOAD_QUEUE_SNAPSHOT,
  );
  const uploadQueueRef = useRef<BackgroundClipUploadQueue | null>(null);
  const [visionBusy, setVisionBusy] = useState(false);
  const [smartTrimBusy, setSmartTrimBusy] = useState(false);
  const [previewClipIdx, setPreviewClipIdx] = useState(0);
  const [clipPlayerCollapsed, setClipPlayerCollapsed] = useState(false);
  const [shotTrimModalRowIdx, setShotTrimModalRowIdx] = useState<number | null>(null);
  const [fullPlayerOpen, setFullPlayerOpen] = useState(false);
  const playerNarrationCacheRef = useRef<{ key: string; bundle: FullNarrationBundle } | null>(null);
  const [syncedNarration, setSyncedNarration] = useState<{
    key: string;
    bundle: FullNarrationBundle;
  } | null>(null);
  const playerNarrationPendingRef = useRef<{
    key: string;
    promise: Promise<FullNarrationBundle | null>;
  } | null>(null);
  const clipPlayerRef = useRef<HTMLDivElement | null>(null);
  const sessionHydratedRef = useRef(false);
  const skipNextAutoScriptSyncRef = useRef(false);

  // Color Grading state + interactive split-screen slider
  const [colorGrade, setColorGrade] = useState<ColorGradeConfig>(DEFAULT_COLOR_GRADE_CONFIG);
  const [splitRatio, setSplitRatio] = useState(0.48);
  const [showFineGradeSliders, setShowFineGradeSliders] = useState(false);
  const [gradeEditScope, setGradeEditScope] = useState<"all" | "clip">("all");
  const gradePreviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sharedGraderRef = useRef<WebGlColorGrader | null>(null);

  // Premium TTS & optional Human Voice state (defaults strictly to Premium TTS Only — 1:1 with Photo Studio!)
  const [voiceConfig, setVoiceConfig] = useState<VoiceMixConfig>(() => ({
    ...DEFAULT_VOICE_MIX_CONFIG,
  }));
  const [voiceoverText, setVoiceoverText] = useState("");
  const [voiceoverManuallyEdited, setVoiceoverManuallyEdited] = useState(false);
  const voiceoverManuallyEditedRef = useRef(false);
  const [scriptEditorMode, setScriptEditorMode] = useState<"scenes" | "full">("scenes");
  const [geminiTextModel, setGeminiTextModel] = useState<GeminiTextModelChoice>(
    settings.geminiTextModel || "auto_pro",
  );
  useEffect(() => {
    if (settings.geminiTextModel) {
      setGeminiTextModel(settings.geminiTextModel);
    }
  }, [settings.geminiTextModel]);
  const [aiScriptStyle, setAiScriptStyle] = useState<ScriptStylePreset>("luxury_review");
  const [generatingAiScript, setGeneratingAiScript] = useState(false);
  const [aiScriptNotice, setAiScriptNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const autoScriptGenReqIdRef = useRef(0);
  const lastAutoGeneratedClipSigRef = useRef("");
  const [lastAuditionedVoiceLabel, setLastAuditionedVoiceLabel] = useState("");
  const [inlineGeminiKeyDraft, setInlineGeminiKeyDraft] = useState("");
  const [showInlineGeminiKeyInput, setShowInlineGeminiKeyInput] = useState(false);
  const [showPhoneticPreview, setShowPhoneticPreview] = useState(false);

  const applyManualVoiceoverEdit = (nextText: string) => {
    voiceoverManuallyEditedRef.current = true;
    setVoiceoverManuallyEdited(true);
    setVoiceoverText(nextText);
  };

  // ── "Сценарий по кадри": user-confirmed shot ↔ narration plan (applied at render time) ──
  const [shotPlan, setShotPlanRaw] = useState<ShotPlanRow[] | null>(null);
  const [shotPlanVoiceover, setShotPlanVoiceoverRaw] = useState("");
  const shotPlanRef = useRef<ShotPlanRow[] | null>(null);
  const shotPlanVoiceoverRef = useRef("");
  shotPlanRef.current = shotPlan;
  shotPlanVoiceoverRef.current = shotPlanVoiceover;

  const setShotPlan = (
    updater: ShotPlanRow[] | null | ((prev: ShotPlanRow[] | null) => ShotPlanRow[] | null),
  ) => {
    const next = typeof updater === "function" ? updater(shotPlanRef.current) : updater;
    shotPlanRef.current = next;
    setShotPlanRaw(next);
  };
  const setShotPlanVoiceover = (nextVo: string) => {
    shotPlanVoiceoverRef.current = nextVo;
    setShotPlanVoiceoverRaw(nextVo);
  };

  const collapseWs = (t: string) => t.replace(/\s+/g, " ").trim();
  /** The plan only drives the render while it still describes exactly the current voiceover. */
  const isShotPlanActive =
    Boolean(shotPlan && shotPlan.length > 0) &&
    collapseWs(shotPlanVoiceover) === collapseWs(voiceoverText);

  const splitVoiceoverIntoThreeScenes = (rawText: string): [string, string, string] => {
    const paragraphs = rawText
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (paragraphs.length >= 3) {
      return [paragraphs[0], paragraphs[1], paragraphs.slice(2).join(" ")];
    }
    if (paragraphs.length === 2) {
      const p1LooksClosing =
        /(?:цена\s*:|лизинг|първоначална\s+вноска|месечна\s+вноска|очакваме\s+ви|бизнес\s+парк|сграда\s+[бb]\s*6|под\s+капака\s+и\s+на\s+пътя|техническите\s+данни|за\s+динамиката\s+се\s+грижат)/iu.test(
          paragraphs[1],
        );
      if (p1LooksClosing) {
        if (detectZoneFromBulgarianText(paragraphs[0], "exterior") === "interior") {
          return ["", paragraphs[0], paragraphs[1]];
        }
        return [paragraphs[0], "", paragraphs[1]];
      }
      return [paragraphs[0], paragraphs[1], ""];
    }
    return [paragraphs[0] || "", "", ""];
  };

  const updateVoiceoverSceneAt = (sceneIdx: 0 | 1 | 2, nextSceneText: string) => {
    const scenes = splitVoiceoverIntoThreeScenes(voiceoverText);
    scenes[sceneIdx] = nextSceneText;
    const joined = scenes
      .map((s) => s.trim())
      .filter((s, idx) => s.length > 0 || idx === sceneIdx)
      .join("\n\n");
    applyManualVoiceoverEdit(joined);
  };

  const [voiceAuditionState, setVoiceAuditionState] = useState<
    "idle" | "synthesizing" | "playing"
  >("idle");
  const [socialCaption, setSocialCaption] = useState("");
  const [hashtags, setHashtags] = useState<string[]>(["#isauto", "#isautovarna", "#варна"]);

  // Car Engine / Exhaust Sound FX state
  const [carSoundConfig, setCarSoundConfig] = useState<CarSoundConfig>(DEFAULT_CAR_SOUND_CONFIG);
  const [carSoundFile, setCarSoundFile] = useState<File | null>(null);
  const [carSoundRawBuffer, setCarSoundRawBuffer] = useState<AudioBuffer | null>(null);
  const [carSoundLoading, setCarSoundLoading] = useState(false);
  const [carSoundNotice, setCarSoundNotice] = useState("");
  const [auditionState, setAuditionState] = useState<
    "idle" | "raw" | "fx" | "processing" | "startup" | "rev"
  >("idle");
  // Which hand-picked engine window a tap on the waveform moves ("🔑 Старт" or "🔥 Газ")
  const [engineTapTarget, setEngineTapTarget] = useState<"startup" | "rev">("startup");
  const waveformCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Frame- & Atmosphere-Aware Halal Background Noise + Photo-Studio SFX state (0% music)
  const [backgroundAudioConfig, setBackgroundAudioConfig] = useState<ClipBackgroundAudioConfig>(
    () => ({
      ...DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
      sfxEnabled: settings.branding.halalSfxEnabled !== false,
      ambienceMode: settings.branding.halalAmbienceMode === "none" ? "none" : "auto",
      level: settings.branding.halalAmbienceLevel || "subtle",
    }),
  );
  const [atmosPreviewPlaying, setAtmosPreviewPlaying] = useState(false);
  const atmosPreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const atmosPreviewUrlRef = useRef<string | null>(null);

  // Branding, Speed Ramps, 60 FPS & 24/7 Cloud / Colab GPU controls
  const [brandingEnabled, setBrandingEnabled] = useState(true);
  const [zoneIndicatorEnabled, setZoneIndicatorEnabled] = useState(true);
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(true);
  const [outroEnabled, setOutroEnabled] = useState(true);
  const [speedRampsEnabled, setSpeedRampsEnabled] = useState(true);
  const [proEdit, setProEdit] = useState<ProEditConfig>(() => ({ ...DEFAULT_PRO_EDIT_CONFIG }));
  const [showProFxPanel, setShowProFxPanel] = useState(false);
  const [targetFps, setTargetFps] = useState<30 | 60>(
    settings.defaultRenderFps === 30 ? 30 : 60,
  );
  useEffect(() => {
    setTargetFps(settings.defaultRenderFps === 30 ? 30 : 60);
  }, [settings.defaultRenderFps]);

  const [liveCloudInfo, setLiveCloudInfo] = useState<CloudRenderHealthInfo | null>(null);
  const [showQuickCloudSetup, setShowQuickCloudSetup] = useState(false);
  const [quickGhToken, setQuickGhToken] = useState(settings.githubCloudRenderToken || "");
  const [quickColabUrl, setQuickColabUrl] = useState(settings.cloudRenderServerUrl || "");
  const [quickCloudSaving, setQuickCloudSaving] = useState(false);
  const [quickCloudStatus, setQuickCloudStatus] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  useEffect(() => {
    setQuickGhToken(settings.githubCloudRenderToken || "");
    setQuickColabUrl(settings.cloudRenderServerUrl || "");
  }, [settings.githubCloudRenderToken, settings.cloudRenderServerUrl]);

  useEffect(() => {
    let cancelled = false;
    void resolveReachableCloudRenderServerInfo(settings)
      .then((info) => {
        if (!cancelled) setLiveCloudInfo(info);
      })
      .catch(() => {
        if (!cancelled) setLiveCloudInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [settings.cloudRenderServerUrl, settings.githubCloudRenderRepo]);

  const handleSaveQuickCloudSetup = async () => {
    if (!onSaveSettings) return;
    setQuickCloudSaving(true);
    setQuickCloudStatus(null);
    try {
      const notes: string[] = [];
      if (quickGhToken && !quickGhToken.includes("••••")) {
        const verified = await verifyGitHubCloudRenderAccess(
          quickGhToken,
          settings.githubCloudRenderRepo || DEFAULT_GITHUB_CLOUD_REPO,
        );
        notes.push(verified.messageBg);
      }
      await onSaveSettings({
        preferCloudRender24x7: true,
        defaultRenderFps: targetFps,
        githubCloudRenderToken: quickGhToken,
        cloudRenderServerUrl: quickColabUrl.trim(),
      });
      const freshGpu = await resolveReachableCloudRenderServerInfo({
        ...settings,
        cloudRenderServerUrl: quickColabUrl.trim(),
      }).catch(() => null);
      setLiveCloudInfo(freshGpu);
      if (freshGpu) {
        notes.unshift(
          freshGpu.gpuAccelerated
            ? `⚡ Свързан ${freshGpu.gpuName || "NVIDIA T4 GPU"} (${freshGpu.videoEncoder})`
            : `☁️ Свързан облачен сървър (${freshGpu.videoEncoder})`,
        );
      }
      setQuickCloudStatus({
        ok: true,
        text: notes.join(" • ") || "✅ 24/7 Облачните настройки са запазени!",
      });
    } catch (err: any) {
      setQuickCloudStatus({
        ok: false,
        text: err?.message || "Грешка при запазване на 24/7 облачния достъп.",
      });
    } finally {
      setQuickCloudSaving(false);
    }
  };

  // Render progress, auto-resume, background PiP & cloud-detached output state
  const [rendering, setRendering] = useState(false);
  const [isAutoResumedRender, setIsAutoResumedRender] = useState(false);
  const [isServerDetachedRender, setIsServerDetachedRender] = useState(false);
  const [pipSupported, setPipSupported] = useState(false);
  const [pipActive, setPipActive] = useState(false);
  const [renderPct, setRenderPct] = useState(0);
  const [renderStage, setRenderStage] = useState("");
  const [renderError, setRenderError] = useState("");
  const [renderResult, setRenderResult] = useState<ClipDirectorRenderResult | null>(null);
  const [copiedCaption, setCopiedCaption] = useState(false);
  const [manualResumeCheckpoint, setManualResumeCheckpoint] =
    useState<PendingClipRenderCheckpoint | null>(null);
  const [pendingAutoResumePayload, setPendingAutoResumePayload] = useState<{
    checkpoint: PendingClipRenderCheckpoint;
    clips: LoadedDirectorClip[];
    carSoundRawBuffer: AudioBuffer | null;
  } | null>(null);
  const renderAbortRef = useRef<AbortController | null>(null);
  const activeKeepAliveRef = useRef<BackgroundKeepAliveSession | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const isServerDetachedRenderRef = useRef<boolean>(false);
  isServerDetachedRenderRef.current = isServerDetachedRender;
  const auditionGenRef = useRef<number>(0);

  const cancelAllAuditions = () => {
    auditionGenRef.current += 1;
    stopAudioAudition();
  };

  // Live snapshot ref so background upload callbacks always read fresh React state without stale closures
  const latestStateRef = useRef({
    selectedCar,
    inventory,
    settings,
    customTitle,
    customPriceEur,
    voiceoverText,
    voiceoverManuallyEdited,
    geminiTextModel,
    aiScriptStyle,
    visionBusy,
    outroEnabled,
    speedRampsEnabled,
    uploadQueueActive: uploadQueueSnap.active,
    shotPlan,
    shotPlanVoiceover,
    socialCaption,
    hashtags,
    carSoundFile,
    carSoundConfig,
    carSoundRawBuffer,
    colorGrade,
    voiceConfig,
    backgroundAudioConfig,
    proEdit,
    onUploadProgressNotify,
    onRenderProgressNotify,
  });
  latestStateRef.current = {
    selectedCar,
    inventory,
    settings,
    customTitle,
    customPriceEur,
    voiceoverText,
    voiceoverManuallyEdited,
    geminiTextModel,
    aiScriptStyle,
    visionBusy,
    outroEnabled,
    speedRampsEnabled,
    uploadQueueActive: uploadQueueSnap.active,
    shotPlan,
    shotPlanVoiceover,
    socialCaption,
    hashtags,
    carSoundFile,
    carSoundConfig,
    carSoundRawBuffer,
    colorGrade,
    voiceConfig,
    backgroundAudioConfig,
    proEdit,
    onUploadProgressNotify,
    onRenderProgressNotify,
  };

  const generateClipScriptRef = useRef<
    (params: {
      targetClips: LoadedDirectorClip[];
      targetCar: ClientCarListing | null;
      trigger: "auto_after_analysis" | "manual_click";
      overrideModel?: GeminiTextModelChoice;
      overrideStyle?: ScriptStylePreset;
      fallbackTitle?: string;
      fallbackPriceEur?: number;
      forceRefresh?: boolean;
    }) => Promise<void>
  >(async () => {});

  // Warn desktop users only when closing during local browser render OR during the brief ~1-2s raw file staging copy.
  // Once `allStagedOnDisk === true`, all selected clips are locked in IndexedDB so leaving/closing loses ZERO clips!
  useEffect(() => {
    const needsRenderWarn = rendering && !isServerDetachedRender;
    const needsUploadStagingWarn = uploadQueueSnap.active && !uploadQueueSnap.allStagedOnDisk;
    if ((!needsRenderWarn && !needsUploadStagingWarn) || typeof window === "undefined") return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = needsUploadStagingWarn
        ? "Избраните клипове се запазват на устройството (1–2 сек.). Изчакайте секунда, за да продължат сами във фон."
        : "Видеото се рендира в момента. Завършените клипове са запазени и рендирането ще продължи автоматично.";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [
    rendering,
    isServerDetachedRender,
    uploadQueueSnap.active,
    uploadQueueSnap.allStagedOnDisk,
  ]);

  // Auto-restore finished video, uploaded clips, engine sound & any interrupted/cloud render from IndexedDB!
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let hydratedClipIdsForResume = new Set<string>();
      let restoredCarIdForResume: string | null = null;
      try {
        const [saved, latestSavedVideo, pendingCp] = await Promise.all([
          restoreClipStudioSessionFromIdb(),
          getLatestPersistedClipDirectorVideo(),
          loadPendingRenderCheckpoint("clip_director", { incrementAttempt: true }),
        ]);
        if (cancelled) return;
        restoredCarIdForResume = pendingCp?.selectedCarId ?? null;

        if (latestSavedVideo) {
          setRenderResult({
            jobId: latestSavedVideo.id,
            blob: latestSavedVideo.videoBlob,
            url: latestSavedVideo.videoUrl,
            coverBlob: latestSavedVideo.coverBlob || undefined,
            coverUrl: latestSavedVideo.coverUrl,
            ext: latestSavedVideo.ext,
            durationSec: latestSavedVideo.job.durationSec,
            sizeMb: latestSavedVideo.sizeMb,
            clipsRenderedCount: latestSavedVideo.clipsRenderedCount || saved?.clips.length || 1,
            hadHumanSpeech: Boolean(latestSavedVideo.hadHumanSpeech),
            hadCarSound: Boolean(latestSavedVideo.hadCarSound),
            ttsLabel: latestSavedVideo.job.ttsEngineUsed,
          });
          if (latestSavedVideo.hashtags?.length) {
            setHashtags(latestSavedVideo.hashtags);
          }
        }

        if (!saved) {
          if (pendingCp?.cloudJobId) {
            onAutoRestoreInline?.(pendingCp.selectedCarId || null);
            setPendingAutoResumePayload({
              checkpoint: pendingCp,
              clips: [],
              carSoundRawBuffer: null,
            });
            return;
          }
          if (pendingCp) {
            await clearPendingRenderCheckpoint("clip_director");
          }
          if (latestSavedVideo) {
            onAutoRestoreInline?.(latestSavedVideo.job.carId || null);
          }
          return;
        }
        restoredCarIdForResume = pendingCp?.selectedCarId ?? saved.selectedCarId;
        hydratedClipIdsForResume = new Set((saved.clips || []).map((c) => c.clipId));

        const targetRestoreCarId = pendingCp?.selectedCarId ?? saved.selectedCarId;
        if (
          saved.clips.length > 0 ||
          saved.expiredClipNames?.length ||
          saved.carSoundFile ||
          latestSavedVideo ||
          pendingCp
        ) {
          onAutoRestoreInline?.(targetRestoreCarId);
        }
        if (saved.expiredClipNames && saved.expiredClipNames.length > 0) {
          setRenderError(
            `⚠️ Браузърът (iOS Safari) беше изчистил временния видео файл за ${saved.expiredClipNames.length} стар запазен клип преди обновяването. Изберете видео клиповете отново еднократно — новият формат вече запазва пълните видео байтове завинаги!`,
          );
        }

        let hydratedClips = saved.clips;
        if (saved.clips.length > 0) {
          if (!pendingCp) {
            const targetSpan =
              saved.clips.length >= 14
                ? 1.95
                : saved.clips.length >= 9
                  ? 2.35
                  : saved.clips.length >= 6
                    ? 2.85
                    : 3.5;
            hydratedClips = saved.clips.map((c) => {
              const untouched =
                c.trimStartSec <= 0.03 && Math.abs((c.trimEndSec || c.duration) - c.duration) <= 0.06;
              if (
                !c.manualTrimLocked &&
                ((saved.voiceConfig?.mode ?? "tts_only") === "tts_only"
                  ? c.audioRole !== "car_sound"
                  : !c.hasHumanSpeech && c.audioRole === "broll") &&
                c.duration >= 2.4 &&
                (untouched || c.autoTrimApplied)
              ) {
                const sub = selectBestClipSubwindow(c, targetSpan, {
                  ignoreAutoTrimBounds: true,
                });
                return {
                  ...c,
                  trimStartSec: sub.startSec,
                  trimEndSec: sub.endSec,
                  optimalStartSec: sub.startSec,
                  optimalEndSec: sub.endSec,
                  subjectCenterX: sub.cropXRatio,
                  subjectCenterY: sub.cropYRatio,
                  autoTrimApplied: true,
                };
              }
              return c;
            });
          }
          setClips(hydratedClips);
          setPreviewClipIdx(0);
        }

        if (pendingCp) {
          const isLegacyFlatVo = (pendingCp.voiceoverText || "").trim().startsWith("Вижте отблизо ");
          if (!isLegacyFlatVo) {
            skipNextAutoScriptSyncRef.current = true;
            if (targetRestoreCarId) {
              lastSyncedCarIdRef.current = targetRestoreCarId;
            }
            voiceoverManuallyEditedRef.current = Boolean(saved.voiceoverManuallyEdited);
            setVoiceoverManuallyEdited(Boolean(saved.voiceoverManuallyEdited));
            setVoiceoverText(pendingCp.voiceoverText || "");
          }
          setColorGrade(pendingCp.colorGrade || saved.colorGrade);
          setVoiceConfig(pendingCp.voiceConfig || saved.voiceConfig);
          if (pendingCp.backgroundAudioConfig || saved.backgroundAudioConfig) {
            setBackgroundAudioConfig((prev) => ({
              ...prev,
              ...(saved.backgroundAudioConfig || {}),
              ...(pendingCp.backgroundAudioConfig || {}),
            }));
          }
          if (pendingCp.customTitle) setCustomTitle(pendingCp.customTitle);
          else if (saved.customTitle) setCustomTitle(saved.customTitle);
          if (pendingCp.customPriceEur > 0) setCustomPriceEur(pendingCp.customPriceEur);
          else if (saved.customPriceEur > 0) setCustomPriceEur(saved.customPriceEur);
          setSocialCaption(pendingCp.socialCaption || "");
          if (pendingCp.hashtags?.length) setHashtags(pendingCp.hashtags);
          setBrandingEnabled(pendingCp.brandingEnabled);
          setZoneIndicatorEnabled(pendingCp.zoneIndicatorEnabled);
          setSubtitlesEnabled(pendingCp.subtitlesEnabled);
          setOutroEnabled(pendingCp.outroEnabled);
          if (typeof pendingCp.speedRampsEnabled === "boolean") {
            setSpeedRampsEnabled(pendingCp.speedRampsEnabled);
          }
          if (pendingCp.proEdit || saved.proEdit) {
            setProEdit(normalizeProEditConfig(pendingCp.proEdit || saved.proEdit));
          }
        } else {
          if (saved.colorGrade) setColorGrade(saved.colorGrade);
          if (saved.voiceConfig) setVoiceConfig(saved.voiceConfig);
          if (saved.backgroundAudioConfig) {
            setBackgroundAudioConfig((prev) => ({ ...prev, ...saved.backgroundAudioConfig }));
          }
          if (saved.proEdit) {
            setProEdit(normalizeProEditConfig(saved.proEdit));
          }
          if (saved.customTitle) setCustomTitle(saved.customTitle);
          if (saved.customPriceEur > 0) setCustomPriceEur(saved.customPriceEur);
          const hasRestoredShotPlan = Boolean(saved.shotPlan && saved.shotPlan.length > 0);
          if (hasRestoredShotPlan) {
            const restoredSoundCfgForPlan = saved.carSoundConfig || DEFAULT_CAR_SOUND_CONFIG;
            setShotPlan(
              syncShotPlanEngineIntroRow(
                normalizeShotPlanSingleClipPerRow(saved.shotPlan!),
                hydratedClips,
                restoredSoundCfgForPlan,
              ),
            );
            setShotPlanVoiceover(saved.shotPlanVoiceover || saved.voiceoverText || "");
          }
          const hasRestoredClipScript =
            hydratedClips.length > 0 && !saved.needsVisionAndAudioUpgrade && Boolean((saved.voiceoverText || "").trim());
          if (
            (saved.voiceoverManuallyEdited || hasRestoredShotPlan || hasRestoredClipScript) &&
            (saved.voiceoverText || "").trim()
          ) {
            skipNextAutoScriptSyncRef.current = true;
            if (targetRestoreCarId) {
              lastSyncedCarIdRef.current = targetRestoreCarId;
            }
            if (saved.voiceoverManuallyEdited) {
              voiceoverManuallyEditedRef.current = true;
              setVoiceoverManuallyEdited(true);
            } else if (hasRestoredClipScript) {
              const restoredOrdered = sortClipsExteriorThenInterior(hydratedClips).filter(
                (c) => c.included !== false,
              );
              const stSnap = latestStateRef.current;
              lastAutoGeneratedClipSigRef.current = [
                targetRestoreCarId || saved.customTitle || "",
                saved.customPriceEur || 0,
                stSnap.geminiTextModel,
                stSnap.aiScriptStyle,
                buildAnalyzedClipsSignature(restoredOrdered),
              ].join("|");
            }
            setVoiceoverText(saved.voiceoverText!);
            if (saved.socialCaption) setSocialCaption(saved.socialCaption);
            if (saved.hashtags?.length) setHashtags(saved.hashtags);
          }
        }
        let restoredSoundBuffer: AudioBuffer | null = null;
        let effectiveSoundCfg = pendingCp?.carSoundConfig || saved.carSoundConfig;
        if (pendingCp && saved.shotPlan && saved.shotPlan.length > 0) {
          setShotPlan(
            syncShotPlanEngineIntroRow(
              normalizeShotPlanSingleClipPerRow(saved.shotPlan),
              hydratedClips,
              effectiveSoundCfg || DEFAULT_CAR_SOUND_CONFIG,
            ),
          );
          setShotPlanVoiceover(saved.shotPlanVoiceover || pendingCp.voiceoverText || saved.voiceoverText || "");
        }
        if (saved.carSoundFile) {
          setCarSoundFile(saved.carSoundFile);
          setCarSoundConfig(effectiveSoundCfg);
          const decoded = await decodeMediaAudioFromFile(saved.carSoundFile, {
            allowRealtimeElementFallback: false,
          });
          if (!cancelled && decoded) {
            restoredSoundBuffer = decoded.buffer;
            setCarSoundRawBuffer(decoded.buffer);

            // Auto-upgrade cached engine sound analysis with 4-band Startup (incl. 0.00s Cold-Start) + Peak-Anchored Best Gas Rev splicer!
            const hadTruncatedSplice =
              effectiveSoundCfg.spliceRevWindow != null &&
              effectiveSoundCfg.detectedPeakGasSec != null &&
              effectiveSoundCfg.spliceRevWindow.endSec < effectiveSoundCfg.detectedPeakGasSec;
            if (
              !effectiveSoundCfg.manualEngineWindows &&
              (!pendingCp ||
                saved.needsVisionAndAudioUpgrade ||
                hadTruncatedSplice ||
                !effectiveSoundCfg.analysisSummaryBg?.includes("Най-добра газ"))
            ) {
              const freshAnalysis = analyzeEngineStartupAndRevs(
                decoded.monoSamples,
                decoded.sampleRate,
                5.6,
              );
              effectiveSoundCfg = {
                ...effectiveSoundCfg,
                durationSec: Math.round(decoded.durationSec * 100) / 100,
                trimStartSec: freshAnalysis.recommendedTrimStartSec,
                trimEndSec: freshAnalysis.recommendedTrimEndSec,
                detectedStartupSec: freshAnalysis.startupSec,
                detectedIgnitionPeakSec: freshAnalysis.ignitionPeakSec,
                detectedFirstGasSec:
                  freshAnalysis.selectedGasStartSec ?? freshAnalysis.firstGasSec,
                detectedPeakGasSec: freshAnalysis.peakGasSec,
                detectedRevs: freshAnalysis.revMoments,
                analysisSummaryBg: freshAnalysis.summaryBg,
                spliceStartupWindow: freshAnalysis.spliceStartupWindow,
                spliceRevWindow: freshAnalysis.spliceRevWindow,
              };
              setCarSoundConfig(effectiveSoundCfg);
            }
            if (effectiveSoundCfg.analysisSummaryBg) {
              setCarSoundNotice(
                `✅ Звук „${effectiveSoundCfg.filename}“: ${effectiveSoundCfg.analysisSummaryBg}`,
              );
            }
          }
        } else if (
          effectiveSoundCfg?.enabled &&
          effectiveSoundCfg.sourceMode === "from_clip" &&
          effectiveSoundCfg.sourceClipIndex !== null &&
          hydratedClips[effectiveSoundCfg.sourceClipIndex]
        ) {
          setCarSoundConfig(effectiveSoundCfg);
          const clipBuf = await ensureClipAudioBuffer(
            hydratedClips[effectiveSoundCfg.sourceClipIndex],
          );
          if (!cancelled && clipBuf) {
            restoredSoundBuffer = clipBuf;
            setCarSoundRawBuffer(clipBuf);
            if (
              !pendingCp &&
              !effectiveSoundCfg.manualEngineWindows &&
              (saved.needsVisionAndAudioUpgrade || !effectiveSoundCfg.spliceStartupWindow)
            ) {
              const ch0 = clipBuf.getChannelData(0);
              let mono: Float32Array = ch0;
              if (clipBuf.numberOfChannels > 1) {
                const ch1 = clipBuf.getChannelData(1);
                mono = new Float32Array(clipBuf.length);
                for (let k = 0; k < clipBuf.length; k++) {
                  mono[k] = (ch0[k] + ch1[k]) * 0.5;
                }
              }
              const freshAnalysis = analyzeEngineStartupAndRevs(mono, clipBuf.sampleRate, 5.6);
              effectiveSoundCfg = {
                ...effectiveSoundCfg,
                durationSec: Math.round(clipBuf.duration * 100) / 100,
                trimStartSec: freshAnalysis.recommendedTrimStartSec,
                trimEndSec: freshAnalysis.recommendedTrimEndSec,
                detectedStartupSec: freshAnalysis.startupSec,
                detectedIgnitionPeakSec: freshAnalysis.ignitionPeakSec,
                detectedFirstGasSec:
                  freshAnalysis.selectedGasStartSec ?? freshAnalysis.firstGasSec,
                detectedPeakGasSec: freshAnalysis.peakGasSec,
                detectedRevs: freshAnalysis.revMoments,
                analysisSummaryBg: freshAnalysis.summaryBg,
                spliceStartupWindow: freshAnalysis.spliceStartupWindow,
                spliceRevWindow: freshAnalysis.spliceRevWindow,
              };
              setCarSoundConfig(effectiveSoundCfg);
            }
          }
        }

        // Sequentially upgrade legacy (< v5) restored clips so already-saved clips get sharp heroCanvas,
        // accurate 360°/HUD optical zone tags, and 0.00s cold-start engine event recognition without re-uploading!
        if (!cancelled && saved.needsVisionAndAudioUpgrade && hydratedClips.length > 0) {
          const upgradeGen = analysisAbortGenRef.current;
          const sourceSoundClipId =
            effectiveSoundCfg?.enabled &&
            effectiveSoundCfg.sourceMode === "from_clip" &&
            effectiveSoundCfg.sourceClipIndex !== null
              ? hydratedClips[effectiveSoundCfg.sourceClipIndex]?.clipId || null
              : null;

          const refreshedList: LoadedDirectorClip[] = [];
          for (let idx = 0; idx < hydratedClips.length; idx++) {
            if (cancelled || analysisAbortGenRef.current !== upgradeGen) break;
            const c = hydratedClips[idx];
            setAnalyzingMsg(
              `Обновявам анализа на запазен клип ${idx + 1}/${hydratedClips.length} (${c.filename})...`,
            );
            const patch = await reanalyzeRestoredClipMetadata(c);
            refreshedList.push({ ...c, ...patch });
          }
          setAnalyzingMsg("");

          if (
            !cancelled &&
            analysisAbortGenRef.current === upgradeGen &&
            refreshedList.length === hydratedClips.length
          ) {
            hydratedClips = enforceStartupBeforeRevClipOrder(refreshedList).map((c, idx) => ({
              ...c,
              clipIndex: idx,
            }));
            if (sourceSoundClipId) {
              const newSrcIdx = hydratedClips.findIndex((c) => c.clipId === sourceSoundClipId);
              if (newSrcIdx >= 0 && newSrcIdx !== effectiveSoundCfg.sourceClipIndex) {
                effectiveSoundCfg = { ...effectiveSoundCfg, sourceClipIndex: newSrcIdx };
                setCarSoundConfig(effectiveSoundCfg);
              }
            }
            sessionHydratedRef.current = true;
            setClips(hydratedClips);

            if (!voiceoverManuallyEditedRef.current) {
              const restoredCar =
                (targetRestoreCarId ? inventory.find((c) => c.id === targetRestoreCarId) : null) ||
                selectedCar;
              void generateClipScriptRef.current({
                targetClips: hydratedClips,
                targetCar: restoredCar,
                trigger: "auto_after_analysis",
                fallbackTitle: saved.customTitle,
                fallbackPriceEur: saved.customPriceEur,
              });
            }
          }
        }

        if (!cancelled && pendingCp) {
          const hasIncludedClips = hydratedClips.some((c) => c.included);
          const hasCloudOrSegmentProgress =
            Boolean(pendingCp.cloudJobId) || (pendingCp.lastPct || 0) >= 20;
          if (!hasIncludedClips && !pendingCp.cloudJobId) {
            await clearPendingRenderCheckpoint("clip_director");
          } else if (hasCloudOrSegmentProgress && canAutoResumeCheckpoint(pendingCp)) {
            setPendingAutoResumePayload({
              checkpoint: {
                ...pendingCp,
                carSoundConfig: effectiveSoundCfg,
              },
              clips: hydratedClips,
              carSoundRawBuffer: restoredSoundBuffer,
            });
          } else {
            setManualResumeCheckpoint({
              ...pendingCp,
              carSoundConfig: effectiveSoundCfg,
            });
          }
        }
      } finally {
        if (!cancelled) {
          sessionHydratedRef.current = true;
          // Auto-resume any clips that were staged to IndexedDB before Safari/browser closed!
          void getOrCreateUploadQueue()
            .resumePersistedUploadsFromIdb(hydratedClipIdsForResume)
            .then((resumedCount) => {
              if (!cancelled && resumedCount > 0) {
                onAutoRestoreInline?.(restoredCarIdForResume);
              }
            })
            .catch(() => {});
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Auto-persist uploaded clips, edited voiceover script, shot-plan markings & engine sound to disk-backed IndexedDB (zero RAM copy!)
  useEffect(() => {
    if (!sessionHydratedRef.current) return;
    const tid = window.setTimeout(() => {
      void saveClipStudioSessionToIdb({
        selectedCarId: selectedCar?.id || null,
        customTitle,
        customPriceEur,
        voiceoverText,
        voiceoverManuallyEdited,
        shotPlan,
        shotPlanVoiceover,
        socialCaption,
        hashtags,
        clips,
        carSoundFile,
        carSoundConfig,
        colorGrade,
        voiceConfig,
        backgroundAudioConfig,
        proEdit,
      });
    }, 320);
    return () => window.clearTimeout(tid);
  }, [
    clips,
    carSoundFile,
    carSoundConfig,
    selectedCar?.id,
    customTitle,
    customPriceEur,
    voiceoverText,
    voiceoverManuallyEdited,
    shotPlan,
    shotPlanVoiceover,
    socialCaption,
    hashtags,
    colorGrade,
    voiceConfig,
    backgroundAudioConfig,
    proEdit,
  ]);

  // Sync car listing data + analyzed clips into title, price & professional Bulgarian script.
  // NEVER clobber manual edits, confirmed shot plans, or AI clip-analyzed scripts with Photo Studio prebundled keys —
  // ONLY reset when `selectedCar.id` actively switches to a different car!
  useEffect(() => {
    if (skipNextAutoScriptSyncRef.current) {
      skipNextAutoScriptSyncRef.current = false;
      return;
    }
    let cancelled = false;
    if (selectedCar) {
      const carChanged = lastSyncedCarIdRef.current !== selectedCar.id;
      if (carChanged) {
        lastSyncedCarIdRef.current = selectedCar.id;
        lastAutoGeneratedClipSigRef.current = "";
        autoScriptGenReqIdRef.current += 1;
        setCustomTitle(selectedCar.title);
        setCustomPriceEur(selectedCar.priceEur || 0);
        latestStateRef.current.customTitle = selectedCar.title;
        latestStateRef.current.customPriceEur = selectedCar.priceEur || 0;
        voiceoverManuallyEditedRef.current = false;
        setVoiceoverManuallyEdited(false);
        setShotPlan(null);
        setShotPlanVoiceover("");
        setAiScriptNotice(null);
      }
      const hasLockedShotPlan = Boolean(shotPlanRef.current && shotPlanRef.current.length > 0);
      if (carChanged || (!voiceoverManuallyEditedRef.current && !hasLockedShotPlan)) {
        const currentClips = clipsRef.current;
        if (currentClips.length === 0) {
          // 0 clips uploaded yet -> instant Photo Studio listing parity
          const auto = buildListingAutoScript(selectedCar, "", 0, [], undefined, aiScriptStyle);
          setVoiceoverText(auto.voiceoverText);
          setSocialCaption(auto.socialCaptionBg);
          setHashtags(auto.hashtags);

          void loadStaticCarBundle(selectedCar.id)
            .then((bundle) => {
              if (
                cancelled ||
                !bundle?.tts ||
                clipsRef.current.length > 0 ||
                voiceoverManuallyEditedRef.current ||
                (shotPlanRef.current && shotPlanRef.current.length > 0)
              ) {
                return;
              }
              const ttsKeys = Object.keys(bundle.tts);
              if (ttsKeys.length === 0) return;
              const aligned = buildListingAutoScript(
                selectedCar,
                "",
                0,
                [],
                ttsKeys,
                aiScriptStyle,
              );
              if (aligned.voiceoverText && aligned.voiceoverText !== auto.voiceoverText) {
                setVoiceoverText((prev) =>
                  prev === auto.voiceoverText &&
                  clipsRef.current.length === 0 &&
                  !voiceoverManuallyEditedRef.current &&
                  !(shotPlanRef.current && shotPlanRef.current.length > 0)
                    ? aligned.voiceoverText
                    : prev,
                );
              }
            })
            .catch(() => {});
        } else {
          // Clips exist: NEVER overwrite with Photo Studio prebundled keys!
          // If an upload/vision batch is still actively running, show instant clip-grounded baseline
          // while waiting for `onBatchFinished` + vision analysis to trigger the full professional AI pass.
          const isAnalyzingNow =
            latestStateRef.current.uploadQueueActive || latestStateRef.current.visionBusy;
          const effCarTitle = carChanged ? selectedCar.title : customTitle || selectedCar.title;
          const effCarPrice = carChanged
            ? selectedCar.priceEur || 0
            : customPriceEur || selectedCar.priceEur || 0;
          if (isAnalyzingNow) {
            if (carChanged || !lastAutoGeneratedClipSigRef.current) {
              const ordered = sortClipsExteriorThenInterior(currentClips);
              const auto = buildListingAutoScript(
                selectedCar,
                effCarTitle,
                effCarPrice,
                ordered,
                undefined,
                aiScriptStyle,
              );
              setVoiceoverText(auto.voiceoverText);
              setSocialCaption(auto.socialCaptionBg);
              setHashtags(auto.hashtags);
            }
          } else {
            void generateClipScriptRef.current({
              targetClips: currentClips,
              targetCar: selectedCar,
              trigger: "auto_after_analysis",
              fallbackTitle: effCarTitle,
              fallbackPriceEur: effCarPrice,
            });
          }
        }
      }
    } else {
      lastSyncedCarIdRef.current = null;
    }
    return () => {
      cancelled = true;
    };
  }, [selectedCar?.id, clips.length]);

  // If any clip finished analyzing while iPhone screen was locked and WebKit drew a blank video frame,
  // silently refresh its crisp thumbnail & optical zone tags the instant the user returns to Safari!
  useEffect(() => {
    if (typeof document === "undefined") return;
    let refreshing = false;
    const refreshLockedClipsIfNeeded = async () => {
      if (refreshing || document.visibilityState !== "visible") return;
      const targets = clipsRef.current.filter((c) => c.needsVisualFrameRefresh);
      if (targets.length === 0) return;
      refreshing = true;
      const myGen = analysisAbortGenRef.current;
      try {
        for (const clip of targets) {
          if (analysisAbortGenRef.current !== myGen || document.visibilityState !== "visible") break;
          const patch = await reanalyzeRestoredClipMetadata(clip);
          if (analysisAbortGenRef.current !== myGen) break;
          if (Object.keys(patch).length > 0) {
            setClips((prev) => {
              const next = prev.map((c) =>
                c.clipId === clip.clipId ? { ...c, ...patch, needsVisualFrameRefresh: false } : c,
              );
              clipsRef.current = next;
              return next;
            });
          }
        }
      } finally {
        refreshing = false;
      }
    };
    const onVis = () => {
      if (document.visibilityState === "visible") {
        void refreshLockedClipsIfNeeded();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  // Dispose WebGL preview grader, upload queue, render controllers, clip decoders & audio audition on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      uploadQueueRef.current?.dispose();
      uploadQueueRef.current = null;
      latestStateRef.current.onUploadProgressNotify?.(null);
      if (!isServerDetachedRenderRef.current) {
        try {
          renderAbortRef.current?.abort();
        } catch {}
        renderAbortRef.current = null;
        latestStateRef.current.onRenderProgressNotify?.(null);
      }
      try {
        activeKeepAliveRef.current?.release();
      } catch {}
      activeKeepAliveRef.current = null;
      cancelAllAuditions();
      for (const c of clipsRef.current) {
        releaseVideoElementDecoder(c.videoEl, c.objectUrl);
      }
      if (atmosPreviewAudioRef.current) {
        try {
          atmosPreviewAudioRef.current.pause();
        } catch {}
        atmosPreviewAudioRef.current = null;
      }
      if (atmosPreviewUrlRef.current) {
        try {
          URL.revokeObjectURL(atmosPreviewUrlRef.current);
        } catch {}
        atmosPreviewUrlRef.current = null;
      }
      sharedGraderRef.current?.dispose();
      sharedGraderRef.current = null;
    };
  }, []);

  // Re-render live WebGL Before/After Color Grading split-screen whenever grade/clip/split changes
  const activePreviewClip =
    clips.find((c) => c.clipIndex === previewClipIdx) || clips[0] || null;

  const activePreviewResolvedGrade = useMemo(() => {
    if (!activePreviewClip) return null;
    return resolveEffectiveColorGrade(
      colorGrade,
      activePreviewClip,
      activePreviewClip.zone,
      activePreviewClip.shotTag,
    );
  }, [activePreviewClip, colorGrade]);

  useEffect(() => {
    const target = gradePreviewCanvasRef.current;
    if (!target || !activePreviewClip || !activePreviewResolvedGrade) return;
    if (!sharedGraderRef.current) {
      sharedGraderRef.current = new WebGlColorGrader(target.width, target.height);
    }
    renderGradeSplitPreview(
      activePreviewClip.heroCanvas,
      target,
      activePreviewResolvedGrade,
      splitRatio,
      sharedGraderRef.current,
      {
        enabled: proEdit.cinemaLutEnabled,
        presetId: activePreviewResolvedGrade.presetId || colorGrade.preset,
      },
    );
  }, [activePreviewClip, activePreviewResolvedGrade, colorGrade.preset, splitRatio, proEdit.cinemaLutEnabled]);

  // Redraw car engine waveform + Startup & Gas markers whenever buffer or config changes
  useEffect(() => {
    if (!waveformCanvasRef.current || !carSoundRawBuffer) return;
    drawWaveformCanvas(
      waveformCanvasRef.current,
      carSoundRawBuffer,
      carSoundConfig,
    );
  }, [
    carSoundRawBuffer,
    carSoundConfig.trimStartSec,
    carSoundConfig.trimEndSec,
    carSoundConfig.detectedStartupSec,
    carSoundConfig.detectedFirstGasSec,
    carSoundConfig.spliceStartupWindow,
    carSoundConfig.spliceRevWindow,
    carSoundConfig.manualEngineWindows,
    carSoundConfig.useStartupPart,
    carSoundConfig.useRevPart,
  ]);

  const currentNarrationCacheKey = useMemo(() => {
    if (voiceConfig.mode === "human_only" || voiceConfig.aiVoiceChoice === "none") return "";
    const text = (
      isShotPlanActive && shotPlan && shotPlan.length > 0
        ? joinShotPlanText(shotPlan)
        : voiceoverText
    ).trim();
    if (!text) return "";
    return [
      text,
      voiceConfig.aiVoiceChoice,
      settings.ttsEngine,
      settings.googleCloudVoiceName,
      settings.geminiVoiceName,
      settings.elevenLabsVoiceId,
      selectedCar?.id || "",
    ].join("::");
  }, [
    isShotPlanActive,
    selectedCar?.id,
    settings.elevenLabsVoiceId,
    settings.geminiVoiceName,
    settings.googleCloudVoiceName,
    settings.ttsEngine,
    shotPlan,
    voiceConfig.aiVoiceChoice,
    voiceConfig.mode,
    voiceoverText,
  ]);

  const activeSyncedNarrationBundle =
    syncedNarration && currentNarrationCacheKey && syncedNarration.key === currentNarrationCacheKey
      ? syncedNarration.bundle
      : null;

  // Estimate TTS duration for visual timeline preview (immediately upgraded to real TTS once synthesized!)
  const estTtsDur = useMemo(() => {
    if (voiceConfig.mode === "human_only" || voiceConfig.aiVoiceChoice === "none") return 0;
    if (activeSyncedNarrationBundle && activeSyncedNarrationBundle.durationSec > 0.2) {
      return activeSyncedNarrationBundle.durationSec;
    }
    const words = voiceoverText.trim().split(/\s+/).filter(Boolean).length;
    return words > 0 ? Math.max(2.5, Math.round((words / 2.45) * 10) / 10) : 0;
  }, [activeSyncedNarrationBundle, voiceConfig.mode, voiceConfig.aiVoiceChoice, voiceoverText]);

  // Live reactive unified timeline (GUARANTEES 100% of enabled clips & semantic voiceover shot sync!)
  const timeline = useMemo(
    () =>
      buildAllClipsTimeline({
        clips,
        voiceConfig,
        carSoundConfig,
        ttsDurationSec: estTtsDur,
        outroEnabled,
        speedRampsEnabled,
        voiceoverText,
        shotPlan: isShotPlanActive ? toEngineShotPlan(shotPlan || [], clips) : undefined,
        wordTimings:
          activeSyncedNarrationBundle && activeSyncedNarrationBundle.wordTimings.length > 0
            ? activeSyncedNarrationBundle.wordTimings
            : undefined,
      }),
    [
      activeSyncedNarrationBundle,
      clips,
      voiceConfig,
      carSoundConfig,
      estTtsDur,
      outroEnabled,
      speedRampsEnabled,
      voiceoverText,
      shotPlan,
      isShotPlanActive,
    ],
  );

  // Live Frame- & Atmosphere-Aware Audio Plan + Synchronized Foley SFX Cues
  const expandedAudioShots = useMemo(
    () => buildExpandedAudioShotsFromClipTimeline(timeline, clips),
    [timeline, clips],
  );

  const liveAtmospherePlan = useMemo(
    () =>
      analyzeVideoAtmosphereForAudio({
        requestedMode: backgroundAudioConfig.ambienceMode,
        dynamicZoneCrossfade: backgroundAudioConfig.dynamicZoneCrossfade,
        clips,
        shots: expandedAudioShots,
        colorGradePreset: colorGrade.preset,
        temperatureOffset: colorGrade.temperatureOffset,
        contextText: [customTitle, selectedCar?.title, selectedCar?.description]
          .filter(Boolean)
          .join(" "),
        hasEngineIntro: Boolean(
          timeline.carSoundSchedule &&
            carSoundConfig.enabled &&
            timeline.carSoundSchedule.outStart < 0.38,
        ),
        hasHumanSpeech: timeline.speechWindows.length > 0,
      }),
    [
      backgroundAudioConfig.ambienceMode,
      backgroundAudioConfig.dynamicZoneCrossfade,
      clips,
      expandedAudioShots,
      colorGrade.preset,
      colorGrade.temperatureOffset,
      customTitle,
      selectedCar?.title,
      selectedCar?.description,
      timeline.carSoundSchedule,
      timeline.speechWindows.length,
      carSoundConfig.enabled,
    ],
  );

  const liveSfxCues = useMemo(() => {
    if (!backgroundAudioConfig.sfxEnabled || timeline.totalDurationSec <= 0.4) return [];
    return buildHalalSfxCuesFromShots(expandedAudioShots, timeline.totalDurationSec, {
      engineWindows:
        timeline.carSoundSchedule && carSoundConfig.enabled
          ? [
              {
                startSec: timeline.carSoundSchedule.outStart,
                endSec: timeline.carSoundSchedule.outEnd,
              },
            ]
          : [],
      speechWindows: timeline.speechWindows.map((sw) => ({
        startSec: sw.outStart,
        endSec: sw.outEnd,
      })),
      outroStartSec:
        outroEnabled && timeline.outroDurationSec > 0 ? timeline.bodyDurationSec : null,
    });
  }, [
    backgroundAudioConfig.sfxEnabled,
    expandedAudioShots,
    timeline.totalDurationSec,
    timeline.carSoundSchedule,
    timeline.speechWindows,
    timeline.outroDurationSec,
    timeline.bodyDurationSec,
    carSoundConfig.enabled,
    outroEnabled,
  ]);

  const handlePreviewAtmosphereAndSfx = () => {
    if (atmosPreviewPlaying && atmosPreviewAudioRef.current) {
      try {
        atmosPreviewAudioRef.current.pause();
      } catch {}
      atmosPreviewAudioRef.current = null;
      setAtmosPreviewPlaying(false);
      return;
    }
    if (
      !backgroundAudioConfig.sfxEnabled &&
      liveAtmospherePlan.resolvedExteriorMode === "none"
    ) {
      return;
    }
    stopAudioAudition();
    setAuditionState("idle");
    setVoiceAuditionState("idle");
    try {
      const wavBuf = buildHalalAudioPreviewWav(
        {
          sfxEnabled: backgroundAudioConfig.sfxEnabled,
          sfxLevel: backgroundAudioConfig.level,
          ambienceMode: backgroundAudioConfig.ambienceMode,
          ambienceLevel: backgroundAudioConfig.level,
          dynamicZoneCrossfade: backgroundAudioConfig.dynamicZoneCrossfade,
        },
        44100,
        {
          shots: expandedAudioShots,
          clips,
          colorGradePreset: colorGrade.preset,
        },
      );
      const blob = new Blob([wavBuf], { type: "audio/wav" });
      const url = URL.createObjectURL(blob);
      if (atmosPreviewUrlRef.current) {
        try {
          URL.revokeObjectURL(atmosPreviewUrlRef.current);
        } catch {}
      }
      atmosPreviewUrlRef.current = url;
      if (atmosPreviewAudioRef.current) {
        try {
          atmosPreviewAudioRef.current.pause();
        } catch {}
      }
      const el = new Audio(url);
      atmosPreviewAudioRef.current = el;
      setAtmosPreviewPlaying(true);
      el.onended = () => setAtmosPreviewPlaying(false);
      el.onerror = () => setAtmosPreviewPlaying(false);
      void el.play().catch(() => setAtmosPreviewPlaying(false));
    } catch {
      setAtmosPreviewPlaying(false);
    }
  };

  // Instant listing search results over ALL 155+ IS AUTO Varna cars
  const filteredListings = useMemo(() => {
    const q = listingSearch.trim();
    if (!q) return inventory.slice(0, 14);
    const ranked = matchCarListingsFromHints(inventory, { queryText: q }, 16);
    if (ranked.length > 0) {
      const byId = new Map(inventory.map((c) => [c.id, c]));
      return ranked.map((m) => byId.get(m.carId)).filter(Boolean) as ClientCarListing[];
    }
    const low = q.toLowerCase();
    return inventory
      .filter((c) =>
        `${c.title} ${c.specs.make} ${c.specs.model} ${c.specs.year} ${c.priceText}`
          .toLowerCase()
          .includes(low),
      )
      .slice(0, 16);
  }, [inventory, listingSearch]);

  const speechClipCount = useMemo(
    () => clips.filter((c) => c.included && (c.audioRole === "speech" || c.hasHumanSpeech)).length,
    [clips],
  );
  const includedClipsCount = useMemo(() => clips.filter((c) => c.included).length, [clips]);
  const includedClipsTotalBytes = useMemo(
    () => clips.filter((c) => c.included).reduce((sum, c) => sum + (c.file?.size || 0), 0),
    [clips],
  );
  const exteriorClipsCount = useMemo(
    () => clips.filter((c) => c.included && (c.zone || "exterior") === "exterior").length,
    [clips],
  );
  const interiorClipsCount = useMemo(
    () => clips.filter((c) => c.included && c.zone === "interior").length,
    [clips],
  );
  const walkaroundClipsCount = useMemo(
    () => clips.filter((c) => c.included && c.isMixedWalkaround).length,
    [clips],
  );
  const allDetectedInteriorFeatures = useMemo(
    () =>
      Array.from(
        new Set(
          clips
            .filter((c) => c.included)
            .flatMap((c) => c.detectedInteriorFeaturesBg || [])
            .filter(Boolean),
        ),
      ),
    [clips],
  );

  // Background Neural CLIP Vision refinement on newly uploaded clips (zero API key needed!)
  const runBackgroundClipNeuralVision = async (targetClips: LoadedDirectorClip[]) => {
    const myGen = analysisAbortGenRef.current;
    setVisionBusy(true);
    try {
      for (const clip of targetClips) {
        if (renderAbortRef.current || analysisAbortGenRef.current !== myGen) break;
        const patch = await refineClipWithNeuralClipVision(clip);
        if (renderAbortRef.current || analysisAbortGenRef.current !== myGen) break;
        if (patch) {
          const next = clipsRef.current.map((c) =>
            c.clipId === clip.clipId && !c.manualZoneOverride ? { ...c, ...patch } : c,
          );
          clipsRef.current = next;
          setClips(next);
        }
      }
      if (
        clipsRef.current.length > 0 &&
        !renderAbortRef.current &&
        analysisAbortGenRef.current === myGen &&
        !voiceoverManuallyEditedRef.current &&
        !(shotPlanRef.current && shotPlanRef.current.length > 0)
      ) {
        const fresh = latestStateRef.current;
        await generateClipScriptRef.current({
          targetClips: clipsRef.current,
          targetCar: fresh.selectedCar,
          trigger: "auto_after_analysis",
          fallbackTitle: fresh.customTitle,
          fallbackPriceEur: fresh.customPriceEur,
        });
      }
    } finally {
      setVisionBusy(false);
    }
  };

  const handleUploadCarSoundRef = useRef<
    (file: File | null, opts?: { silentOnFail?: boolean }) => Promise<boolean>
  >(async () => false);
  const handleUseClipAsCarSoundRef = useRef<(clip: LoadedDirectorClip) => Promise<void>>(
    async () => {},
  );

  const handleToggleUploadPip = async () => {
    await uploadQueueRef.current?.togglePictureInPicture();
  };

  const handleCancelClipUpload = async () => {
    analysisAbortGenRef.current += 1;
    await uploadQueueRef.current?.cancelAll({ deleteOrphanBinaries: true });
    setAnalyzingMsg("");
    setCarSoundNotice("⏹️ Фоновото качване на клиповете беше спряно.");
  };

  function getOrCreateUploadQueue(): BackgroundClipUploadQueue {
    if (uploadQueueRef.current) return uploadQueueRef.current;

    const queue = new BackgroundClipUploadQueue({
      getSessionTitle: () =>
        latestStateRef.current.customTitle ||
        latestStateRef.current.selectedCar?.title ||
        "IS AUTO Варна",
      getCurrentClipCount: () => clipsRef.current.length,
      onSnapshot: (snap) => {
        setUploadQueueSnap(snap);
        setAnalyzingMsg(snap.active ? snap.statusMessage : "");
        const notify = latestStateRef.current.onUploadProgressNotify;
        if (!notify) return;
        if (snap.active) {
          notify({
            active: true,
            pct: snap.overallPct,
            stage: snap.statusMessage,
            totalCount: snap.totalCount,
            stagedOnDiskCount: snap.stagedOnDiskCount,
            completedCount: snap.completedCount,
            allStagedOnDisk: snap.allStagedOnDisk,
            resumedFromDisk: snap.resumedFromDisk,
            canTogglePip: snap.canTogglePip,
            pipActive: snap.pipActive,
            onTogglePip: () => void handleToggleUploadPip(),
            onCancel: () => void handleCancelClipUpload(),
          });
        } else {
          notify(null);
        }
      },
      onVideoClipReady: async (analyzed) => {
        const hadNoClips = clipsRef.current.length === 0;
        const st = latestStateRef.current;
        const prevSourceClipId =
          st.carSoundConfig.sourceMode === "from_clip" && st.carSoundConfig.sourceClipIndex !== null
            ? clipsRef.current[st.carSoundConfig.sourceClipIndex]?.clipId
            : undefined;
        const withoutDup = clipsRef.current.filter((c) => c.clipId !== analyzed.clipId);
        const merged = enforceStartupBeforeRevClipOrder([...withoutDup, analyzed]).map(
          (c, idx) => ({
            ...c,
            clipIndex: idx,
          }),
        );
        clipsRef.current = merged;
        setClips(merged);
        if (hadNoClips) {
          setPreviewClipIdx(0);
        }

        let effectiveCarSoundConfig = st.carSoundConfig;
        if (prevSourceClipId) {
          const remappedIdx = merged.findIndex((c) => c.clipId === prevSourceClipId);
          const nextIdx = remappedIdx >= 0 ? remappedIdx : null;
          if (nextIdx !== st.carSoundConfig.sourceClipIndex) {
            effectiveCarSoundConfig = { ...st.carSoundConfig, sourceClipIndex: nextIdx };
            latestStateRef.current.carSoundConfig = effectiveCarSoundConfig;
            setCarSoundConfig((prev) =>
              prev.sourceMode === "from_clip" ? { ...prev, sourceClipIndex: nextIdx } : prev,
            );
          }
        }

        // Auto-attach a combined reversed (gas-before-ignition) clip to the Engine Startup -> Gas Rev splicer!
        if (
          !effectiveCarSoundConfig.enabled &&
          !st.carSoundRawBuffer &&
          analyzed.engineEventRole === "startup_and_rev" &&
          analyzed.audioBuffer &&
          analyzed.engineStartupSec != null &&
          analyzed.engineRevSec != null &&
          analyzed.engineRevSec < analyzed.engineStartupSec
        ) {
          const placed = merged.find((c) => c.clipId === analyzed.clipId) || analyzed;
          void handleUseClipAsCarSoundRef.current(placed);
        }

        // Write-ahead durability: commit `studio_session` immediately BEFORE removing `pending_clip_uploads`
        // (0ms binary copy since raw chunks are already committed under `clipId === queueId`!).
        await saveClipStudioSessionToIdb({
          selectedCarId: st.selectedCar?.id || null,
          customTitle: st.customTitle,
          customPriceEur: st.customPriceEur,
          voiceoverText: st.voiceoverText,
          voiceoverManuallyEdited: st.voiceoverManuallyEdited,
          shotPlan: st.shotPlan,
          shotPlanVoiceover: st.shotPlanVoiceover,
          socialCaption: st.socialCaption,
          hashtags: st.hashtags,
          clips: merged,
          carSoundFile: st.carSoundFile,
          carSoundConfig: effectiveCarSoundConfig,
          colorGrade: st.colorGrade,
          voiceConfig: st.voiceConfig,
          backgroundAudioConfig: st.backgroundAudioConfig,
          proEdit: st.proEdit,
        });
      },
      onProcessCarSound: (file, opts) => handleUploadCarSoundRef.current(file, opts),
      onError: (msg) => setRenderError(msg),
      onBatchFinished: async ({ completedClips, loadedAudioCount, resumedFromDisk }) => {
        const st = latestStateRef.current;
        const latestClips = clipsRef.current;

        if (completedClips.length > 0) {
          setCarSoundNotice(
            resumedFromDisk
              ? `✅ Автоматично довършени ${completedClips.length} ${completedClips.length === 1 ? "клип" : "клипа"} от фоновата опашка!`
              : `✅ Всички ${completedClips.length} ${completedClips.length === 1 ? "клип са качени" : "клипа са качени"} и запазени на устройството!`,
          );
        } else if (loadedAudioCount > 0 && resumedFromDisk) {
          setCarSoundNotice("✅ Звукът на двигателя беше довършен автоматично от фоновата опашка!");
        }

        if (completedClips.length === 0 || latestClips.length === 0) return;

        // Immediately show a clip-grounded preview script while deep vision analysis runs
        // (NEVER overwrite with stale Photo Studio prebundled TTS keys!)
        if (!voiceoverManuallyEditedRef.current && !(shotPlanRef.current && shotPlanRef.current.length > 0)) {
          const orderedNow = sortClipsExteriorThenInterior(latestClips);
          const auto = buildListingAutoScript(
            st.selectedCar,
            st.customTitle,
            st.customPriceEur,
            orderedNow,
            undefined,
            st.aiScriptStyle,
          );
          setVoiceoverText(auto.voiceoverText);
          setSocialCaption(auto.socialCaptionBg);
          setHashtags(auto.hashtags);
        }

        // Immediately run fast local filename match against the 155+ live listings if no car chosen yet
        if (!st.selectedCar && st.inventory.length > 0) {
          const quickMatches = matchCarListingsFromHints(
            st.inventory,
            { filenames: latestClips.map((c) => c.filename) },
            5,
          );
          if (quickMatches.length > 0) {
            setAutoMatches(quickMatches);
            setAutoMatchStatus(`Открити ${quickMatches.length} възможни обяви по имената на клиповете.`);
          }
        }

        // Auto-upgrade Exterior/Interior/360°/HUD/Ambient shot recognition in the background,
        // then automatically generate the professional script tailored 1:1 to the analyzed clips!
        // Works with BOTH client-stored GEMINI_API_KEY (Static Cloud) AND server-stored GEMINI_API_KEY (Node Server / iPhone)!
        const cleanGemKey = (st.settings.geminiApiKey || "").trim();
        const hasDirectKey = cleanGemKey.length >= 12 && !cleanGemKey.includes("••••");
        const hasServerKey = Boolean(st.settings.hasGeminiApiKey);
        if (hasDirectKey || hasServerKey) {
          const myGen = analysisAbortGenRef.current;
          setVisionBusy(true);
          if (!voiceoverManuallyEditedRef.current && !(shotPlanRef.current && shotPlanRef.current.length > 0)) {
            setAiScriptNotice({
              ok: true,
              text: `🔍 Анализирам ${latestClips.length} клипа кадър по кадър, след което ще генерирам професионален сценарий по тях...`,
            });
          }
          let finalAnalyzedClips = latestClips;
          try {
            const res = await autoIdentifyCarAndInteriorFromClips(
              latestClips,
              st.inventory,
              hasDirectKey ? cleanGemKey : "",
              {
                forceReanalyze: false,
                serverProxyAnalyze: hasServerKey ? studioApi.analyzeClipsVision : undefined,
                skipCarMatching: Boolean(st.selectedCar),
              },
            );
            if (analysisAbortGenRef.current !== myGen) return;
            if (res.matches.length > 0) {
              setAutoMatches(res.matches);
              setAutoMatchStatus(res.detectedSummaryBg);
            } else if (res.usedGeminiVision && res.detectedSummaryBg) {
              setAutoMatchStatus(res.detectedSummaryBg);
            }
            if (Object.keys(res.clipVisionPatches).length > 0) {
              const curCarSound = latestStateRef.current.carSoundConfig;
              const prevSourceClipId =
                curCarSound.sourceMode === "from_clip" && curCarSound.sourceClipIndex !== null
                  ? clipsRef.current[curCarSound.sourceClipIndex]?.clipId
                  : undefined;
              const snapshotIdxById = new Map(latestClips.map((c) => [c.clipId, c.clipIndex]));
              finalAnalyzedClips = enforceStartupBeforeRevClipOrder(
                clipsRef.current.map((c) => {
                  const snapIdx = snapshotIdxById.get(c.clipId);
                  const p = snapIdx !== undefined ? res.clipVisionPatches[snapIdx] : undefined;
                  return p && !c.manualZoneOverride ? { ...c, ...p } : c;
                }),
              ).map((c, idx) => ({ ...c, clipIndex: idx }));
              clipsRef.current = finalAnalyzedClips;
              setClips(finalAnalyzedClips);
              if (prevSourceClipId) {
                const remappedIdx = finalAnalyzedClips.findIndex((c) => c.clipId === prevSourceClipId);
                const nextIdx = remappedIdx >= 0 ? remappedIdx : null;
                if (nextIdx !== curCarSound.sourceClipIndex) {
                  latestStateRef.current.carSoundConfig = { ...curCarSound, sourceClipIndex: nextIdx };
                  setCarSoundConfig((prev) =>
                    prev.sourceMode === "from_clip" ? { ...prev, sourceClipIndex: nextIdx } : prev,
                  );
                }
              }
            } else {
              finalAnalyzedClips = clipsRef.current;
            }
          } finally {
            setVisionBusy(false);
          }

          if (
            analysisAbortGenRef.current === myGen &&
            finalAnalyzedClips.length > 0 &&
            !voiceoverManuallyEditedRef.current &&
            !(shotPlanRef.current && shotPlanRef.current.length > 0)
          ) {
            const fresh = latestStateRef.current;
            await generateClipScriptRef.current({
              targetClips: finalAnalyzedClips,
              targetCar: fresh.selectedCar,
              trigger: "auto_after_analysis",
              fallbackTitle: fresh.customTitle,
              fallbackPriceEur: fresh.customPriceEur,
            });
          }
        } else if (!isMobileConstrainedBrowser()) {
          void runBackgroundClipNeuralVision(completedClips);
        } else {
          // Mobile without Gemini key: Tier-1 optical analysis is already complete -> generate clip-driven script now!
          const fresh = latestStateRef.current;
          await generateClipScriptRef.current({
            targetClips: latestClips,
            targetCar: fresh.selectedCar,
            trigger: "auto_after_analysis",
            fallbackTitle: fresh.customTitle,
            fallbackPriceEur: fresh.customPriceEur,
          });
        }
      },
    });

    uploadQueueRef.current = queue;
    return queue;
  }

  // Non-blocking multi-clip & engine-audio upload: immediately enqueues files, unlocks iOS background keep-alive
  // synchronously inside the picker change gesture, stages raw bytes to IndexedDB first, and analyzes progressively!
  const handleAddClips = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setRenderError("");
    const result = getOrCreateUploadQueue().enqueueFiles(fileList);
    if (result.enqueuedCount === 0 && result.skippedStaticCount > 0) {
      setRenderError(
        "Изберете видео клип (.mp4, .mov) или аудио файл със звук на двигателя (MPEG-4, M4A, MP3, WAV).",
      );
    }
  };

  // Non-blocking dedicated Car Engine Sound upload through the same disk-staged background queue
  const handleEnqueueCarSound = (file: File | null) => {
    if (!file) return;
    setRenderError("");
    getOrCreateUploadQueue().enqueueFiles([file], { forceKind: "car_sound" });
  };

  const handleAutoIdentifyCarAndInterior = async () => {
    const snapshotClips = clipsRef.current;
    if (!snapshotClips.length) {
      setAutoMatchStatus("Първо качете поне 1 видео клип на колата.");
      return;
    }
    const myGen = analysisAbortGenRef.current;
    setMatchingCar(true);
    setAutoMatchStatus("Gemini HD Vision / SigLIP 2 анализира всеки кадър и интериора...");
    try {
      const cleanGemKey = (settings.geminiApiKey || "").trim();
      const hasDirectKey = cleanGemKey.length >= 12 && !cleanGemKey.includes("••••");
      const res = await autoIdentifyCarAndInteriorFromClips(
        snapshotClips,
        inventory,
        hasDirectKey ? cleanGemKey : "",
        {
          forceReanalyze: true,
          serverProxyAnalyze: settings.hasGeminiApiKey ? studioApi.analyzeClipsVision : undefined,
          onStatus: (msg) => {
            if (analysisAbortGenRef.current === myGen) setAutoMatchStatus(msg);
          },
        },
      );
      if (analysisAbortGenRef.current !== myGen) return;
      setAutoMatches(res.matches);
      setAutoMatchStatus(res.detectedSummaryBg);

      let updatedClips = clipsRef.current;
      if (Object.keys(res.clipVisionPatches).length > 0) {
        const curCarSound = latestStateRef.current.carSoundConfig;
        const prevSourceClipId =
          curCarSound.sourceMode === "from_clip" && curCarSound.sourceClipIndex !== null
            ? clipsRef.current[curCarSound.sourceClipIndex]?.clipId
            : undefined;
        const snapshotIdxById = new Map(snapshotClips.map((c) => [c.clipId, c.clipIndex]));
        updatedClips = enforceStartupBeforeRevClipOrder(
          clipsRef.current.map((c) => {
            const snapIdx = snapshotIdxById.get(c.clipId);
            const patch = snapIdx !== undefined ? res.clipVisionPatches[snapIdx] : undefined;
            return patch && !c.manualZoneOverride ? { ...c, ...patch } : c;
          }),
        ).map((c, idx) => ({ ...c, clipIndex: idx }));
        clipsRef.current = updatedClips;
        setClips(updatedClips);
        if (prevSourceClipId) {
          const remappedIdx = updatedClips.findIndex((c) => c.clipId === prevSourceClipId);
          const nextIdx = remappedIdx >= 0 ? remappedIdx : null;
          if (nextIdx !== curCarSound.sourceClipIndex) {
            latestStateRef.current.carSoundConfig = { ...curCarSound, sourceClipIndex: nextIdx };
            setCarSoundConfig((prev) =>
              prev.sourceMode === "from_clip" ? { ...prev, sourceClipIndex: nextIdx } : prev,
            );
          }
        }
      }

      const freshSelectedCar = latestStateRef.current.selectedCar;
      let matchedCar = freshSelectedCar;
      let switchedCar = false;
      if (res.matches.length > 0 && res.matches[0].score >= 82) {
        const found = inventory.find((c) => c.id === res.matches[0].carId);
        if (found) {
          switchedCar = found.id !== freshSelectedCar?.id;
          matchedCar = found;
          if (switchedCar) {
            lastSyncedCarIdRef.current = found.id;
            setCustomTitle(found.title);
            setCustomPriceEur(found.priceEur || 0);
            latestStateRef.current.customTitle = found.title;
            latestStateRef.current.customPriceEur = found.priceEur || 0;
            setShotPlan(null);
            setShotPlanVoiceover("");
          }
          onSelectCar(found);
        }
      }

      if (analysisAbortGenRef.current !== myGen) return;
      if (switchedCar || !voiceoverManuallyEditedRef.current) {
        if (switchedCar) {
          voiceoverManuallyEditedRef.current = false;
          setVoiceoverManuallyEdited(false);
        }
        lastAutoGeneratedClipSigRef.current = "";
        const fresh = latestStateRef.current;
        await generateClipScriptRef.current({
          targetClips: updatedClips,
          targetCar: matchedCar,
          trigger: "auto_after_analysis",
          forceRefresh: true,
          fallbackTitle: switchedCar
            ? matchedCar?.title || ""
            : fresh.customTitle || matchedCar?.title || "",
          fallbackPriceEur: switchedCar
            ? matchedCar?.priceEur || 0
            : fresh.customPriceEur || matchedCar?.priceEur || 0,
        });
      }
    } catch (err: any) {
      if (analysisAbortGenRef.current === myGen) {
        setAutoMatchStatus(err?.message || "Грешка при автоматичното разпознаване.");
      }
    } finally {
      setMatchingCar(false);
    }
  };

  const updateClip = (clipIndex: number, patch: Partial<LoadedDirectorClip>) => {
    clipsRef.current = clipsRef.current.map((c) =>
      c.clipIndex === clipIndex ? { ...c, ...patch } : c,
    );
    setClips((prev) => {
      const next = prev.map((c) => (c.clipIndex === clipIndex ? { ...c, ...patch } : c));
      clipsRef.current = next;
      return next;
    });
  };

  const refreshLocalClipScriptAfterTagEdit = () => {
    autoScriptGenReqIdRef.current += 1;
    lastAutoGeneratedClipSigRef.current = "";
    if (voiceoverManuallyEditedRef.current || (shotPlanRef.current && shotPlanRef.current.length > 0)) {
      return;
    }
    const ordered = sortClipsExteriorThenInterior(clipsRef.current);
    const auto = buildListingAutoScript(
      selectedCar,
      customTitle,
      customPriceEur,
      ordered,
      undefined,
      aiScriptStyle,
    );
    setVoiceoverText(auto.voiceoverText);
    setSocialCaption(auto.socialCaptionBg);
    setHashtags(auto.hashtags);
  };

  const handleToggleClipZone = (clip: LoadedDirectorClip) => {
    const nextZone: PhotoZone = (clip.zone || "exterior") === "exterior" ? "interior" : "exterior";
    const nextTag: PhotoShotTag = nextZone === "interior" ? "int_cockpit" : "ext_front_34";
    updateClip(clip.clipIndex, {
      zone: nextZone,
      shotTag: nextTag,
      shotLabelBg: PHOTO_SHOT_LABELS_BG[nextTag],
      exactBadgeBg: formatShortZoneBadge(nextZone, nextTag),
      isMixedWalkaround: false,
      manualZoneOverride: true,
      visionSource: "manual",
    });
    refreshLocalClipScriptAfterTagEdit();
  };

  const handleChangeClipShotTag = (clip: LoadedDirectorClip, nextTag: PhotoShotTag) => {
    const nextZone: PhotoZone = inferZoneFromShotTag(nextTag) || "exterior";
    updateClip(clip.clipIndex, {
      zone: nextZone,
      shotTag: nextTag,
      shotLabelBg: PHOTO_SHOT_LABELS_BG[nextTag],
      exactBadgeBg: formatShortZoneBadge(nextZone, nextTag),
      isMixedWalkaround: false,
      manualZoneOverride: true,
      visionSource: "manual",
    });
    refreshLocalClipScriptAfterTagEdit();
  };

  const handleEditCustomClipBadge = (clip: LoadedDirectorClip) => {
    const cur = clip.exactBadgeBg || formatShortZoneBadge(clip.zone || "exterior", clip.shotTag);
    const entered = window.prompt(
      "Редактирай точния надпис за горния индикатор (ЕКСТЕРИОР / ИНТЕРИОР):",
      cur,
    );
    if (!entered || !entered.trim()) return;
    const trimmed = entered.trim();
    const detectedZone: PhotoZone = /^интериор/i.test(trimmed)
      ? "interior"
      : /^екстериор/i.test(trimmed)
        ? "exterior"
        : clip.zone || "exterior";
    updateClip(clip.clipIndex, {
      zone: detectedZone,
      exactBadgeBg: formatShortZoneBadge(detectedZone, clip.shotTag, trimmed),
      manualZoneOverride: true,
      visionSource: "manual",
    });
    refreshLocalClipScriptAfterTagEdit();
  };

  const handleSortExteriorToInterior = () => {
    const currentClips = clipsRef.current;
    if (currentClips.length < 2) return;
    const curCarSound = latestStateRef.current.carSoundConfig;
    const prevSourceId =
      curCarSound.sourceMode === "from_clip" && curCarSound.sourceClipIndex !== null
        ? currentClips[curCarSound.sourceClipIndex]?.clipId
        : null;
    const sorted = sortClipsExteriorThenInterior(currentClips);
    clipsRef.current = sorted;
    setClips(sorted);
    if (prevSourceId) {
      const nextIdx = sorted.findIndex((c) => c.clipId === prevSourceId);
      const nextCarSound = {
        ...curCarSound,
        sourceClipIndex: nextIdx >= 0 ? nextIdx : null,
      };
      latestStateRef.current.carSoundConfig = nextCarSound;
      setCarSoundConfig((prev) => ({
        ...prev,
        sourceClipIndex: nextIdx >= 0 ? nextIdx : null,
      }));
    }
  };

  // ── Shot plan handlers ───────────────────────────────────────────────────────────────────
  const commitShotPlanText = (rows: ShotPlanRow[]) => {
    const joined = joinShotPlanText(rows);
    applyManualVoiceoverEdit(joined);
    setShotPlanVoiceover(joined);
  };

  const handleBuildShotPlan = () => {
    if (!voiceoverText.trim()) {
      setAiScriptNotice({
        ok: false,
        text: "Няма сценарий за диктора — първо генерирай или въведи текст.",
      });
      return;
    }
    const rows = buildAutoShotPlan({
      clips,
      voiceConfig,
      carSoundConfig,
      ttsDurationSec: estTtsDur,
      outroEnabled,
      speedRampsEnabled,
      voiceoverText,
    });
    if (rows.length === 0) {
      setAiScriptNotice({ ok: false, text: "Няма клипове, към които да се вържат думите." });
      return;
    }
    setShotPlan(preserveShotPlanUserEdits(shotPlanRef.current, rows));
    setShotPlanVoiceover(voiceoverText);
  };

  /** Rewrites the narration so it only talks about what the uploaded clips show, then binds text ↔ clips. */
  const handleAlignTextToClips = () => {
    if (!voiceoverText.trim()) {
      setAiScriptNotice({
        ok: false,
        text: "Няма сценарий за диктора — първо генерирай или въведи текст.",
      });
      return;
    }
    const res = alignScriptTextToClips({
      clips,
      voiceConfig,
      carSoundConfig,
      ttsDurationSec: estTtsDur,
      outroEnabled,
      speedRampsEnabled,
      voiceoverText,
      powerHp: selectedCar?.specs?.powerHp ?? null,
    });
    if (res.rows.length === 0) {
      setAiScriptNotice({ ok: false, text: "Няма клипове, към които да се вържат думите." });
      return;
    }
    applyManualVoiceoverEdit(res.voiceoverText);
    setShotPlan(preserveShotPlanUserEdits(shotPlanRef.current, res.rows));
    setShotPlanVoiceover(res.voiceoverText);
    const parts: string[] = [];
    if (res.deduplicated.length)
      parts.push(`Премахнати дублирани: ${res.deduplicated.length}`);
    if (res.reordered)
      parts.push("Подреден ред: Екстериор → Интериор → Цена и финал");
    if (res.removed.length)
      parts.push(`Премахнати (няма кадър): ${res.removed.map((t) => `„${t}“`).join(" ")}`);
    if (res.added.length) parts.push(`Добавени (за кадри без текст): ${res.added.join(" ")}`);
    if (res.unrecognizedClips)
      parts.push(`${res.unrecognizedClips} клип(а) не са разпознати — избери ги ръчно.`);
    if (res.mismatches)
      parts.push(`${res.mismatches} кадъра още не съвпадат — смени клипа им ръчно.`);
    setAiScriptNotice({
      ok: res.mismatches === 0,
      text: parts.length
        ? `Текстът е подравнен към клиповете. ${parts.join(" • ")}`
        : "Текстът вече съвпада с всички клипове — нищо не е променено.",
    });
  };

  const handleShotPlanTextChange = (rowIndex: number, text: string) => {
    if (!shotPlan) return;
    const next = shotPlan.map((r, i) => (i === rowIndex ? { ...r, text } : r));
    setShotPlan(next);
    commitShotPlanText(next);
  };

  const handleShotPlanMove = (rowIndex: number, dir: -1 | 1) => {
    if (!shotPlan) return;
    const next = moveShotPlanRow(shotPlan, rowIndex, dir);
    setShotPlan(next);
    commitShotPlanText(next);
  };

  const handleShotPlanClipChange = (rowIndex: number, clipId: string) => {
    if (!shotPlan || !clipId) return;
    // Allow reusing/duplicating the same clip across multiple rows so every detail shows the exact right footage
    const next = assignClipToShotRow(shotPlan, rowIndex, clipId);
    setShotPlan(next);
  };

  const handleShotPlanDuplicateRow = (rowIndex: number) => {
    if (!shotPlan) return;
    const next = duplicateShotPlanRow(shotPlan, rowIndex);
    setShotPlan(next);
    commitShotPlanText(next);
  };

  const handleShotPlanRemoveRow = (rowIndex: number) => {
    if (!shotPlan || shotPlan.length <= 1) return;
    const next = removeShotPlanRow(shotPlan, rowIndex);
    setShotPlan(next);
    commitShotPlanText(next);
  };

  const handleShotPlanResetRowText = (rowIndex: number) => {
    if (!shotPlan) return;
    const next = shotPlan.map((r, i) => (i === rowIndex ? { ...r, text: r.autoText } : r));
    setShotPlan(next);
    commitShotPlanText(next);
  };

  const getSinglePrimaryShotPlanRowIndex = (
    plan: ShotPlanRow[] | null,
    clipId: string,
  ): number | null => {
    if (!plan || plan.length === 0 || !clipId) return null;
    let foundIdx: number | null = null;
    for (let i = 0; i < plan.length; i++) {
      // Keep Engine Intro row trims/speeds completely independent of the underlying clip's global defaults
      if (isEngineIntroRow(plan[i])) continue;
      if (plan[i].clipIds[0] === clipId) {
        if (foundIdx !== null) return null; // clip reused across multiple rows — keep per-row trims independent
        foundIdx = i;
      }
    }
    return foundIdx;
  };

  const handleShotPlanRowTrimChange = (
    rowIndex: number,
    nextStartSec: number,
    nextEndSec: number,
    opts: { manualLocked: boolean; autoTrimApplied: boolean },
  ) => {
    const curPlan = shotPlanRef.current;
    const row = curPlan?.[rowIndex];
    setShotPlan((prev) => {
      if (!prev || !prev[rowIndex]) return prev;
      return opts.manualLocked
        ? setShotPlanRowTrim(prev, rowIndex, nextStartSec, nextEndSec)
        : clearShotPlanRowTrim(prev, rowIndex);
    });
    // Mirror single-use spoken row trim back onto the clip so Docked Player matches and markings survive voiceover edits
    if (row && !isEngineIntroRow(row) && getSinglePrimaryShotPlanRowIndex(curPlan, row.clipIds[0]) === rowIndex) {
      const targetClip = clipsRef.current.find((c) => c.clipId === row.clipIds[0]);
      if (targetClip) {
        updateClip(targetClip.clipIndex, {
          trimStartSec: nextStartSec,
          trimEndSec: nextEndSec,
          manualTrimLocked: opts.manualLocked,
          autoTrimApplied: opts.autoTrimApplied,
        });
      }
    }
  };

  const handleShotPlanClearRowTrim = (rowIndex: number) => {
    const curPlan = shotPlanRef.current;
    const row = curPlan?.[rowIndex];
    setShotPlan((prev) => (prev ? clearShotPlanRowTrim(prev, rowIndex) : prev));
    if (row && !isEngineIntroRow(row) && getSinglePrimaryShotPlanRowIndex(curPlan, row.clipIds[0]) === rowIndex) {
      const targetClip = clipsRef.current.find((c) => c.clipId === row.clipIds[0]);
      if (targetClip) {
        const dur = Math.max(0.4, targetClip.duration || 0.4);
        const optS =
          targetClip.optimalStartSec != null
            ? Math.max(0, Math.min(dur - 0.3, targetClip.optimalStartSec))
            : 0;
        const optE =
          targetClip.optimalEndSec != null && targetClip.optimalEndSec > optS + 0.3
            ? Math.min(dur, targetClip.optimalEndSec)
            : dur;
        updateClip(targetClip.clipIndex, {
          trimStartSec: Math.round(optS * 10) / 10,
          trimEndSec: Math.round(optE * 10) / 10,
          manualTrimLocked: false,
          autoTrimApplied: targetClip.optimalStartSec != null && targetClip.optimalEndSec != null,
        });
      }
    }
  };

  const focusClipInPlayer = (clipIdx: number) => {
    setPreviewClipIdx(clipIdx);
    setClipPlayerCollapsed(false);
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        clipPlayerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
  };

  const handleClipTrimChange = (
    clipIdx: number,
    nextStartSec: number,
    nextEndSec: number,
    opts: { manualLocked: boolean; autoTrimApplied: boolean },
  ) => {
    const targetClip = clipsRef.current.find((c) => c.clipIndex === clipIdx);
    updateClip(clipIdx, {
      trimStartSec: nextStartSec,
      trimEndSec: nextEndSec,
      manualTrimLocked: opts.manualLocked,
      autoTrimApplied: opts.autoTrimApplied,
    });
    // Also keep single-use shotPlan row trim synced so stale row trims never override newer Docked Player edits!
    if (targetClip && shotPlanRef.current && shotPlanRef.current.length > 0) {
      const singleRowIdx = getSinglePrimaryShotPlanRowIndex(shotPlanRef.current, targetClip.clipId);
      if (singleRowIdx !== null) {
        setShotPlan((prev) => {
          if (!prev || !prev[singleRowIdx]) return prev;
          return opts.manualLocked
            ? setShotPlanRowTrim(prev, singleRowIdx, nextStartSec, nextEndSec)
            : clearShotPlanRowTrim(prev, singleRowIdx);
        });
      }
    }
  };

  const handleShotPlanRowSpeedChange = (rowIndex: number, speed: number | undefined) => {
    const curPlan = shotPlanRef.current;
    if (!curPlan || !curPlan[rowIndex]) return;
    const row = curPlan[rowIndex];
    const isIntro = isEngineIntroRow(row);
    const mainClip = clipsRef.current.find((c) => c.clipId === row.clipIds[0]);
    let nextPlan: ShotPlanRow[];
    if (!mainClip) {
      nextPlan =
        typeof speed === "number"
          ? setShotPlanRowSpeed(curPlan, rowIndex, speed)
          : clearShotPlanRowSpeed(curPlan, rowIndex);
    } else {
      const cachedNar = isIntro ? null : playerNarrationCacheRef.current?.bundle;
      const cachedWin = cachedNar
        ? resolveShotRowNarrationWindow(curPlan, rowIndex, cachedNar.durationSec, cachedNar.wordTimings)
        : null;
      const speechDur = isIntro
        ? (calcEffectiveEngineIntroDurationSec(carSoundConfig) || row.engineSoundDurationSec || 4.5)
        : cachedWin
          ? Math.max(0.3, Math.round((cachedWin.endSec - cachedWin.startSec) * 100) / 100)
          : estimateRowSpeechDurationSec(row.text);
      nextPlan = setShotPlanRowSpeedAndResizeTrim(
        curPlan,
        rowIndex,
        speed,
        mainClip.duration,
        speechDur,
      );
    }
    setShotPlan(nextPlan);
    if (!isIntro && mainClip && getSinglePrimaryShotPlanRowIndex(curPlan, mainClip.clipId) === rowIndex) {
      const nextRow = nextPlan[rowIndex];
      const patch: Partial<LoadedDirectorClip> = { customSpeed: speed };
      if (
        nextRow &&
        typeof nextRow.trimStartSec === "number" &&
        typeof nextRow.trimEndSec === "number" &&
        nextRow.trimEndSec > nextRow.trimStartSec + 0.25
      ) {
        patch.trimStartSec = nextRow.trimStartSec;
        patch.trimEndSec = nextRow.trimEndSec;
        patch.manualTrimLocked = true;
        patch.autoTrimApplied = false;
      }
      updateClip(mainClip.clipIndex, patch);
    }
  };

  const handleClipSpeedChange = (clipIdx: number, speed: number | undefined) => {
    const targetClip = clipsRef.current[clipIdx];
    if (!targetClip) {
      updateClip(clipIdx, { customSpeed: speed });
      return;
    }
    // Look up spoken duration for this clip if available so changing speed immediately resizes its red marker
    const resolvedSpeed = typeof speed === "number" && Number.isFinite(speed) ? speed : 1.0;
    const curPlan = shotPlanRef.current;
    const singleRowIdx = getSinglePrimaryShotPlanRowIndex(curPlan, targetClip.clipId);
    let speechDur = 0;
    if (curPlan && curPlan.length > 0) {
      const rIdx =
        singleRowIdx !== null
          ? singleRowIdx
          : curPlan.findIndex((r) => !isEngineIntroRow(r) && r.clipIds.includes(targetClip.clipId));
      if (rIdx >= 0) {
        const cachedNar = playerNarrationCacheRef.current?.bundle;
        const cachedWin = cachedNar
          ? resolveShotRowNarrationWindow(curPlan, rIdx, cachedNar.durationSec, cachedNar.wordTimings)
          : null;
        const slotDur = cachedWin
          ? Math.max(0.3, Math.round((cachedWin.endSec - cachedWin.startSec) * 100) / 100)
          : estimateRowSpeechDurationSec(curPlan[rIdx].text);
        speechDur = slotDur / Math.max(1, curPlan[rIdx].clipIds.length);
      }
    }
    if (speechDur <= 0.1) {
      const seg = timeline.segments.find((s) => s.clipId === targetClip.clipId && s.narrationText);
      if (seg?.narrationText) {
        speechDur = estimateRowSpeechDurationSec(seg.narrationText);
      }
    }
    if (speechDur > 0.1) {
      const win = computeSpeechMatchedTrimWindow({
        clipDurationSec: targetClip.duration,
        speechDurationSec: speechDur,
        speed: resolvedSpeed,
        anchorStartSec: targetClip.trimStartSec,
      });
      updateClip(clipIdx, {
        customSpeed: speed,
        trimStartSec: win.startSec,
        trimEndSec: win.endSec,
        manualTrimLocked: true,
        autoTrimApplied: false,
      });
      if (singleRowIdx !== null && curPlan) {
        setShotPlan((prev) => {
          if (!prev || !prev[singleRowIdx]) return prev;
          const withSpeed =
            typeof speed === "number"
              ? setShotPlanRowSpeed(prev, singleRowIdx, speed)
              : clearShotPlanRowSpeed(prev, singleRowIdx);
          return setShotPlanRowTrim(withSpeed, singleRowIdx, win.startSec, win.endSec);
        });
      }
      return;
    }
    updateClip(clipIdx, { customSpeed: speed });
    if (singleRowIdx !== null && curPlan) {
      setShotPlan((prev) => {
        if (!prev || !prev[singleRowIdx]) return prev;
        return typeof speed === "number"
          ? setShotPlanRowSpeed(prev, singleRowIdx, speed)
          : clearShotPlanRowSpeed(prev, singleRowIdx);
      });
    }
  };

  const findAdjacentPlayableShotRow = (fromIdx: number, dir: -1 | 1): number | null => {
    if (!shotPlan || shotPlan.length === 0) return null;
    for (let i = fromIdx + dir; i >= 0 && i < shotPlan.length; i += dir) {
      const mainId = shotPlan[i].clipIds[0];
      if (mainId && clips.some((c) => c.clipId === mainId)) {
        return i;
      }
    }
    return null;
  };

  // Shared cached Bulgarian AI narrator synthesis for both ClipTrimPlayer (per-shot voiceover) and FullTimelinePreviewPlayer
  const loadFullNarrationForPlayer = async (): Promise<FullNarrationBundle | null> => {
    if (voiceConfig.mode === "human_only" || voiceConfig.aiVoiceChoice === "none") {
      return null;
    }
    const text = (
      isShotPlanActive && shotPlan && shotPlan.length > 0
        ? joinShotPlanText(shotPlan)
        : voiceoverText
    ).trim();
    if (!text) return null;

    const cacheKey = [
      text,
      voiceConfig.aiVoiceChoice,
      settings.ttsEngine,
      settings.googleCloudVoiceName,
      settings.geminiVoiceName,
      settings.elevenLabsVoiceId,
      selectedCar?.id || "",
    ].join("::");

    if (playerNarrationCacheRef.current?.key === cacheKey) {
      const cached = playerNarrationCacheRef.current;
      setSyncedNarration((prev) => (prev?.key === cached.key ? prev : cached));
      return cached.bundle;
    }
    if (playerNarrationPendingRef.current?.key === cacheKey) {
      return playerNarrationPendingRef.current.promise;
    }

    const promise = (async (): Promise<FullNarrationBundle | null> => {
      const staticBundle = selectedCar
        ? await loadStaticCarBundle(selectedCar.id).catch(() => null)
        : null;
      const res = await synthesizeClipDirectorStudioNarration({
        text,
        voiceChoice: voiceConfig.aiVoiceChoice,
        photoStudioEngine: settings.ttsEngine,
        prebundledTtsMap: staticBundle?.tts,
        googleCloudKey: settings.googleCloudTtsApiKey,
        googleCloudVoiceName: settings.googleCloudVoiceName,
        geminiKey: settings.geminiApiKey,
        geminiVoiceName: settings.geminiVoiceName,
        elevenLabsKey: settings.elevenLabsApiKey,
        elevenLabsVoiceId: settings.elevenLabsVoiceId,
      });
      if (!res.audioBuffer) {
        if (res.errorDetail) throw new Error(res.errorDetail);
        return null;
      }
      const bundle: FullNarrationBundle = {
        audioBuffer: res.audioBuffer,
        durationSec: res.durationSec || res.audioBuffer.duration,
        wordTimings: res.wordTimings || [],
        label: res.label,
      };
      const entry = { key: cacheKey, bundle };
      playerNarrationCacheRef.current = entry;
      setSyncedNarration(entry);
      setLastAuditionedVoiceLabel(res.label);
      return bundle;
    })();

    playerNarrationPendingRef.current = { key: cacheKey, promise };
    try {
      return await promise;
    } finally {
      if (playerNarrationPendingRef.current?.promise === promise) {
        playerNarrationPendingRef.current = null;
      }
    }
  };

  const loadShotNarrationSlice = async (
    rowsForSlice: ReadonlyArray<Pick<ShotPlanRow, "text" | "kind">>,
    rowIdx: number,
  ): Promise<ShotNarrationAudioSlice | null> => {
    const bundle = await loadFullNarrationForPlayer();
    if (!bundle) return null;
    const win = resolveShotRowNarrationWindow(
      rowsForSlice,
      rowIdx,
      bundle.durationSec,
      bundle.wordTimings,
    );
    if (!win) return null;
    return {
      audioBuffer: bundle.audioBuffer,
      startSec: win.startSec,
      endSec: win.endSec,
      label: bundle.label,
    };
  };

  const loadEngineIntroAudioSlice = async (): Promise<ShotNarrationAudioSlice | null> => {
    if (carSoundRawBuffer && carSoundConfig.enabled) {
      const spliced = await extractRawSplicedCarSoundBuffer(carSoundRawBuffer, carSoundConfig);
      const buf = spliced || carSoundRawBuffer;
      if (buf && buf.duration > 0.05) {
        return {
          audioBuffer: buf,
          startSec: 0,
          endSec: Math.round(buf.duration * 100) / 100,
          label: "Звук на двигателя",
        };
      }
    }
    const introRow = shotPlanRef.current?.find((r) => isEngineIntroRow(r));
    const introClip = introRow ? clipsRef.current.find((c) => c.clipId === introRow.clipIds[0]) : null;
    if (introClip) {
      const clipBuf = await ensureClipAudioBuffer(introClip);
      if (clipBuf && clipBuf.duration > 0.05) {
        const s =
          typeof introRow?.trimStartSec === "number"
            ? Math.max(0, Math.min(clipBuf.duration - 0.1, introRow.trimStartSec))
            : 0;
        const e =
          typeof introRow?.trimEndSec === "number" && introRow.trimEndSec > s + 0.1
            ? Math.min(clipBuf.duration, introRow.trimEndSec)
            : Math.min(clipBuf.duration, s + Math.min(6.8, clipBuf.duration));
        return {
          audioBuffer: clipBuf,
          startSec: Math.round(s * 100) / 100,
          endSec: Math.round(e * 100) / 100,
          label: "Звук на двигателя",
        };
      }
    }
    return null;
  };

  // Keep the plan consistent when clips are removed after it was built
  useEffect(() => {
    setShotPlan((prev) => {
      if (!prev) return prev;
      const ids = new Set(clips.map((c) => c.clipId));
      const needsPrune = prev.some((r) => r.clipIds.some((id) => !ids.has(id)));
      return needsPrune ? pruneShotPlan(prev, ids) : prev;
    });
  }, [clips]);

  // Keep Row #0 ("🔥 Звук на двигателя (Интро)") synchronized with carSoundConfig & opening car_sound clips
  // (also automatically adds Row #0 when reloading an existing saved session!)
  const hasEngineIntroInPlan = Boolean(shotPlan && shotPlan.length > 0 && isEngineIntroRow(shotPlan[0]));
  const shotPlanCount = shotPlan?.length ?? 0;
  useEffect(() => {
    setShotPlan((prev) => {
      if (!prev || prev.length === 0) return prev;
      return syncShotPlanEngineIntroRow(prev, clips, carSoundConfig, {
        fallbackBufferDurSec: carSoundRawBuffer?.duration ?? null,
      });
    });
  }, [
    clips,
    shotPlanCount,
    hasEngineIntroInPlan,
    carSoundRawBuffer?.duration,
    carSoundConfig.enabled,
    carSoundConfig.placement,
    carSoundConfig.durationSec,
    carSoundConfig.trimStartSec,
    carSoundConfig.trimEndSec,
    carSoundConfig.manualEngineWindows,
    carSoundConfig.useStartupPart,
    carSoundConfig.useRevPart,
    carSoundConfig.spliceStartupWindow?.startSec,
    carSoundConfig.spliceStartupWindow?.endSec,
    carSoundConfig.spliceRevWindow?.startSec,
    carSoundConfig.spliceRevWindow?.endSec,
  ]);

  // Close shot-trim modal automatically if its row no longer exists
  useEffect(() => {
    if (shotTrimModalRowIdx !== null && (!shotPlan || !shotPlan[shotTrimModalRowIdx])) {
      setShotTrimModalRowIdx(null);
    }
  }, [shotPlan, shotTrimModalRowIdx]);

  const shotPlanMissingClipCount = useMemo(() => {
    if (!shotPlan) return 0;
    const inPlan = new Set(shotPlan.flatMap((r) => r.clipIds));
    return clips.filter((c) => c.included && !inPlan.has(c.clipId)).length;
  }, [shotPlan, clips]);

  // Pro NLE Timeline Undo/Redo Stack (up to 25 snapshots for trim, split, reorder, speed, delete)
  type ClipTimelineHistoryEntry = {
    clips: LoadedDirectorClip[];
    carSoundConfig: CarSoundConfig;
    shotPlan: ShotPlanRow[] | null;
  };
  const clipUndoStackRef = useRef<ClipTimelineHistoryEntry[]>([]);
  const clipRedoStackRef = useRef<ClipTimelineHistoryEntry[]>([]);
  const [, setClipHistoryTick] = useState(0);

  const sweepEvictedHistoryClipUrls = (evictedEntries: readonly ClipTimelineHistoryEntry[]) => {
    for (const entry of evictedEntries) {
      for (const c of entry.clips) {
        if (c.objectUrl && !isUrlStillReferenced(c.objectUrl, clipsRef.current)) {
          releaseVideoElementDecoder(c.videoEl, c.objectUrl);
        }
      }
    }
  };

  const pushClipUndoSnapshot = () => {
    const snap: ClipTimelineHistoryEntry = {
      clips: clipsRef.current.map((c) => ({ ...c })),
      carSoundConfig: { ...latestStateRef.current.carSoundConfig },
      shotPlan: shotPlanRef.current ? shotPlanRef.current.map((r) => ({ ...r, clipIds: [...r.clipIds] })) : null,
    };
    const evictedUndo =
      clipUndoStackRef.current.length > 24
        ? clipUndoStackRef.current.slice(0, clipUndoStackRef.current.length - 24)
        : [];
    const evictedRedo = clipRedoStackRef.current;
    clipUndoStackRef.current = [...clipUndoStackRef.current.slice(-24), snap];
    clipRedoStackRef.current = [];
    if (evictedUndo.length > 0 || evictedRedo.length > 0) {
      sweepEvictedHistoryClipUrls([...evictedUndo, ...evictedRedo]);
    }
    setClipHistoryTick((n) => n + 1);
  };

  const handleUndoClipTimeline = () => {
    if (clipUndoStackRef.current.length === 0) return;
    const prev = clipUndoStackRef.current[clipUndoStackRef.current.length - 1];
    clipUndoStackRef.current = clipUndoStackRef.current.slice(0, -1);
    clipRedoStackRef.current = [
      ...clipRedoStackRef.current.slice(-24),
      {
        clips: clipsRef.current.map((c) => ({ ...c })),
        carSoundConfig: { ...latestStateRef.current.carSoundConfig },
        shotPlan: shotPlanRef.current ? shotPlanRef.current.map((r) => ({ ...r, clipIds: [...r.clipIds] })) : null,
      },
    ];
    const reindexed = prev.clips.map((c, i) => ({ ...c, clipIndex: i }));
    clipsRef.current = reindexed;
    setClips(reindexed);
    latestStateRef.current.carSoundConfig = prev.carSoundConfig;
    setCarSoundConfig(prev.carSoundConfig);
    setShotPlan(prev.shotPlan);
    setClipHistoryTick((n) => n + 1);
  };

  const handleRedoClipTimeline = () => {
    if (clipRedoStackRef.current.length === 0) return;
    const next = clipRedoStackRef.current[clipRedoStackRef.current.length - 1];
    clipRedoStackRef.current = clipRedoStackRef.current.slice(0, -1);
    clipUndoStackRef.current = [
      ...clipUndoStackRef.current.slice(-24),
      {
        clips: clipsRef.current.map((c) => ({ ...c })),
        carSoundConfig: { ...latestStateRef.current.carSoundConfig },
        shotPlan: shotPlanRef.current ? shotPlanRef.current.map((r) => ({ ...r, clipIds: [...r.clipIds] })) : null,
      },
    ];
    const reindexed = next.clips.map((c, i) => ({ ...c, clipIndex: i }));
    clipsRef.current = reindexed;
    setClips(reindexed);
    latestStateRef.current.carSoundConfig = next.carSoundConfig;
    setCarSoundConfig(next.carSoundConfig);
    setShotPlan(next.shotPlan);
    setClipHistoryTick((n) => n + 1);
  };

  const isUrlStillReferenced = (url: string, remainingClips: LoadedDirectorClip[]) => {
    if (!url) return false;
    if (remainingClips.some((c) => c.objectUrl === url)) return true;
    for (const h of clipUndoStackRef.current) {
      if (h.clips.some((c) => c.objectUrl === url)) return true;
    }
    for (const h of clipRedoStackRef.current) {
      if (h.clips.some((c) => c.objectUrl === url)) return true;
    }
    return false;
  };

  const remapCarSoundSourceClip = (
    currentClips: LoadedDirectorClip[],
    reindexed: LoadedDirectorClip[],
  ) => {
    const curCarSound = latestStateRef.current.carSoundConfig;
    if (curCarSound.sourceMode === "from_clip" && curCarSound.sourceClipIndex !== null) {
      const movedClipId = currentClips[curCarSound.sourceClipIndex]?.clipId;
      const newSourceIdx = reindexed.findIndex((c) => c.clipId === movedClipId);
      const nextCarSound = {
        ...curCarSound,
        sourceClipIndex: newSourceIdx >= 0 ? newSourceIdx : null,
      };
      latestStateRef.current.carSoundConfig = nextCarSound;
      setCarSoundConfig((prev) => ({
        ...prev,
        sourceClipIndex: newSourceIdx >= 0 ? newSourceIdx : null,
      }));
    }
  };

  const syncShotPlanOrderWithClips = (reindexed: LoadedDirectorClip[]) => {
    if (!shotPlanRef.current || shotPlanRef.current.length === 0) return;
    const rankByClipId = new Map<string, number>();
    reindexed.forEach((c, idx) => rankByClipId.set(c.clipId, idx));
    setShotPlan((prev) => {
      if (!prev || prev.length <= 1) return prev;
      const introRows = prev.filter((r) => isEngineIntroRow(r));
      const bodyRows = prev.filter((r) => !isEngineIntroRow(r));
      const sortedBody = [...bodyRows].sort((a, b) => {
        const ra = a.clipIds.reduce(
          (min, id) => Math.min(min, rankByClipId.get(id) ?? Number.MAX_SAFE_INTEGER),
          Number.MAX_SAFE_INTEGER,
        );
        const rb = b.clipIds.reduce(
          (min, id) => Math.min(min, rankByClipId.get(id) ?? Number.MAX_SAFE_INTEGER),
          Number.MAX_SAFE_INTEGER,
        );
        return ra - rb;
      });
      return [...introRows, ...sortedBody];
    });
  };

  const reorderClip = (fromIdx: number, toIdx: number) => {
    const currentClips = clipsRef.current;
    if (
      fromIdx === toIdx ||
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= currentClips.length ||
      toIdx >= currentClips.length
    ) {
      return;
    }
    pushClipUndoSnapshot();
    const reindexed = reorderTimelineItems(currentClips, fromIdx, toIdx).map((c, i) => ({
      ...c,
      clipIndex: i,
    }));
    clipsRef.current = reindexed;
    setClips(reindexed);
    remapCarSoundSourceClip(currentClips, reindexed);
    syncShotPlanOrderWithClips(reindexed);
  };

  const splitClipAtSourceTime = (clipIndex: number, splitSrcSec: number) => {
    const currentClips = clipsRef.current;
    const arrIdx = currentClips.findIndex((c) => c.clipIndex === clipIndex);
    if (arrIdx < 0) return;
    const orig = currentClips[arrIdx];
    const startSec = Math.max(0, orig.trimStartSec ?? 0);
    const endSec = Math.min(orig.duration, orig.trimEndSec > startSec ? orig.trimEndSec : orig.duration);
    if (splitSrcSec - startSec < 0.35 || endSec - splitSrcSec < 0.35) return;

    pushClipUndoSnapshot();
    const splitRounded = Number(splitSrcSec.toFixed(2));
    const sharedBinaryId = orig.sourceBinaryId || orig.clipId;
    const leftClip: LoadedDirectorClip = {
      ...orig,
      trimStartSec: startSec,
      trimEndSec: splitRounded,
      manualTrimLocked: true,
      autoTrimApplied: false,
    };
    const rightClip: LoadedDirectorClip = {
      ...orig,
      clipId: `${orig.clipId}_sp_${Date.now().toString(36)}`,
      sourceBinaryId: sharedBinaryId,
      trimStartSec: splitRounded,
      trimEndSec: endSec,
      manualTrimLocked: true,
      autoTrimApplied: false,
    };
    const next = [...currentClips];
    next.splice(arrIdx, 1, leftClip, rightClip);
    const reindexed = next.map((c, i) => ({ ...c, clipIndex: i }));
    clipsRef.current = reindexed;
    setClips(reindexed);
    remapCarSoundSourceClip(currentClips, reindexed);

    // Keep active Shot Plan synchronized and split narration proportionally instead of repeating it twice!
    if (shotPlanRef.current && shotPlanRef.current.length > 0) {
      const ratio = Math.max(0.15, Math.min(0.85, (splitRounded - startSec) / Math.max(0.7, endSec - startSec)));
      setShotPlan((prev) => {
        if (!prev) return prev;
        const rowIdx = prev.findIndex((r) => !isEngineIntroRow(r) && r.clipIds.includes(orig.clipId));
        if (rowIdx < 0) return prev;
        const origRow = prev[rowIdx];
        const rawWords = (origRow.text || "").trim().split(/\s+/).filter(Boolean);
        let leftText = origRow.text || "";
        let rightText = "";
        if (rawWords.length >= 2) {
          const splitWordIdx = Math.max(1, Math.min(rawWords.length - 1, Math.round(rawWords.length * ratio)));
          leftText = rawWords.slice(0, splitWordIdx).join(" ");
          rightText = rawWords.slice(splitWordIdx).join(" ");
        }
        const nextRows = [...prev];
        nextRows[rowIdx] = {
          ...origRow,
          text: leftText,
          autoText: leftText,
          trimStartSec: startSec,
          trimEndSec: splitRounded,
        };
        nextRows.splice(rowIdx + 1, 0, {
          ...origRow,
          id: `${origRow.id}_sp_${Date.now().toString(36)}`,
          clipIds: [rightClip.clipId],
          text: rightText,
          autoText: rightText,
          trimStartSec: splitRounded,
          trimEndSec: endSec,
        });
        return nextRows;
      });
    }
  };

  const handleDirectTimelineTrimClip = (
    clipIdx: number,
    nextStartSec: number,
    nextEndSec: number,
    opts?: { recordUndo?: boolean },
  ) => {
    if (opts?.recordUndo) {
      pushClipUndoSnapshot();
    }
    handleClipTrimChange(clipIdx, nextStartSec, nextEndSec, {
      manualLocked: true,
      autoTrimApplied: false,
    });
  };

  const duplicateClip = (clipIndex: number) => {
    const currentClips = clipsRef.current;
    const arrIdx = currentClips.findIndex((c) => c.clipIndex === clipIndex);
    if (arrIdx < 0) return;
    pushClipUndoSnapshot();
    const orig = currentClips[arrIdx];
    const copy: LoadedDirectorClip = {
      ...orig,
      clipId: `${orig.clipId}_dup_${Date.now().toString(36)}`,
      sourceBinaryId: orig.sourceBinaryId || orig.clipId,
      manualTrimLocked: true,
    };
    const next = [...currentClips];
    next.splice(arrIdx + 1, 0, copy);
    const reindexed = next.map((c, i) => ({ ...c, clipIndex: i }));
    clipsRef.current = reindexed;
    setClips(reindexed);
    remapCarSoundSourceClip(currentClips, reindexed);

    // Keep active Shot Plan synchronized as visual B-roll without duplicating the spoken sentence!
    if (shotPlanRef.current && shotPlanRef.current.length > 0) {
      setShotPlan((prev) => {
        if (!prev) return prev;
        const rowIdx = prev.findIndex((r) => !isEngineIntroRow(r) && r.clipIds.includes(orig.clipId));
        if (rowIdx < 0) return prev;
        const origRow = prev[rowIdx];
        const nextRows = [...prev];
        nextRows.splice(rowIdx + 1, 0, {
          ...origRow,
          id: `${origRow.id}_dup_${Date.now().toString(36)}`,
          clipIds: [copy.clipId],
          text: "",
          autoText: "",
        });
        return nextRows;
      });
    }
  };

  const handleUpdateClipGradeOverride = (
    clipIndex: number,
    override: LoadedDirectorClip["customGradeOverride"],
  ) => {
    updateClip(clipIndex, { customGradeOverride: override });
  };

  const handleApplyClipGradeToAll = (clipIndex: number) => {
    const target = clipsRef.current.find((c) => c.clipIndex === clipIndex);
    if (!target) return;
    pushClipUndoSnapshot();
    const ov = target.customGradeOverride ? { ...target.customGradeOverride } : undefined;
    const next = clipsRef.current.map((c) => ({ ...c, customGradeOverride: ov ? { ...ov } : undefined }));
    clipsRef.current = next;
    setClips(next);
  };

  const handleUpdateClipManualCrop = (
    clipIndex: number,
    cropX: number | undefined,
    cropY: number | undefined,
  ) => {
    updateClip(clipIndex, {
      manualCropXRatio: cropX,
      manualCropYRatio: cropY,
    });
  };

  const moveClip = (idx: number, dir: -1 | 1) => {
    const currentClips = clipsRef.current;
    const target = idx + dir;
    if (target < 0 || target >= currentClips.length) return;
    pushClipUndoSnapshot();
    const next = [...currentClips];
    const tmp = next[idx];
    next[idx] = next[target];
    next[target] = tmp;
    const reindexed = next.map((c, i) => ({ ...c, clipIndex: i }));
    clipsRef.current = reindexed;
    setClips(reindexed);
    remapCarSoundSourceClip(currentClips, reindexed);
    syncShotPlanOrderWithClips(reindexed);
  };

  const removeClip = (clipIndex: number) => {
    const currentClips = clipsRef.current;
    const target = currentClips.find((c) => c.clipIndex === clipIndex);
    pushClipUndoSnapshot();
    const curCarSound = latestStateRef.current.carSoundConfig;
    const prevSourceClipId =
      curCarSound.sourceMode === "from_clip" && curCarSound.sourceClipIndex !== null
        ? currentClips[curCarSound.sourceClipIndex]?.clipId
        : undefined;
    const next = currentClips
      .filter((c) => c.clipIndex !== clipIndex)
      .map((c, i) => ({ ...c, clipIndex: i }));
    if (target && !isUrlStillReferenced(target.objectUrl, next)) {
      releaseVideoElementDecoder(target.videoEl, target.objectUrl);
    }
    clipsRef.current = next;
    analysisAbortGenRef.current += 1;
    autoScriptGenReqIdRef.current += 1;
    lastAutoGeneratedClipSigRef.current = "";
    setClips(next);
    if (prevSourceClipId) {
      const remappedIdx = next.findIndex((c) => c.clipId === prevSourceClipId);
      const nextCarSound =
        remappedIdx >= 0
          ? { ...curCarSound, sourceClipIndex: remappedIdx }
          : { ...curCarSound, sourceClipIndex: null, enabled: false };
      latestStateRef.current.carSoundConfig = nextCarSound;
      setCarSoundConfig((prev) =>
        prev.sourceMode === "from_clip"
          ? remappedIdx >= 0
            ? { ...prev, sourceClipIndex: remappedIdx }
            : { ...prev, sourceClipIndex: null, enabled: false }
          : prev,
      );
      if (remappedIdx < 0) {
        cancelAllAuditions();
        setAuditionState("idle");
        setCarSoundRawBuffer(null);
      }
    }
    if (previewClipIdx >= next.length) setPreviewClipIdx(Math.max(0, next.length - 1));
  };

  const handleClearAllClips = () => {
    analysisAbortGenRef.current += 1;
    autoScriptGenReqIdRef.current += 1;
    lastAutoGeneratedClipSigRef.current = "";
    void uploadQueueRef.current?.cancelAll({ deleteOrphanBinaries: true });
    cancelAllAuditions();
    setAuditionState("idle");
    setVoiceAuditionState("idle");
    const releasedUrls = new Set<string>();
    const releaseOnce = (c: LoadedDirectorClip) => {
      if (c.objectUrl && releasedUrls.has(c.objectUrl)) return;
      if (c.objectUrl) releasedUrls.add(c.objectUrl);
      releaseVideoElementDecoder(c.videoEl, c.objectUrl);
    };
    for (const c of clipsRef.current) releaseOnce(c);
    for (const h of clipUndoStackRef.current) h.clips.forEach(releaseOnce);
    for (const h of clipRedoStackRef.current) h.clips.forEach(releaseOnce);
    clipUndoStackRef.current = [];
    clipRedoStackRef.current = [];
    setClipHistoryTick((n) => n + 1);
    clipsRef.current = [];
    setClips([]);
    setPreviewClipIdx(0);
    setShotPlan(null);
    setShotPlanVoiceover("");
    setShotTrimModalRowIdx(null);
    setAnalyzingMsg("");
    setSmartTrimBusy(false);
    setVisionBusy(false);
    setManualResumeCheckpoint(null);
    setPendingAutoResumePayload(null);
    setRenderError("");
    const curCarSound = latestStateRef.current.carSoundConfig;
    const nextCarSoundConfig: CarSoundConfig =
      curCarSound.sourceMode === "from_clip"
        ? { ...DEFAULT_CAR_SOUND_CONFIG }
        : curCarSound;
    if (curCarSound.sourceMode === "from_clip") {
      latestStateRef.current.carSoundConfig = nextCarSoundConfig;
      setCarSoundRawBuffer(null);
      setCarSoundNotice("");
      setCarSoundConfig(nextCarSoundConfig);
    }
    void clearPendingRenderCheckpoint("clip_director");
    if (!carSoundFile && !voiceoverManuallyEditedRef.current) {
      void clearClipStudioSessionInIdb();
    } else {
      void saveClipStudioSessionToIdb({
        selectedCarId: selectedCar?.id || null,
        customTitle,
        customPriceEur,
        voiceoverText,
        voiceoverManuallyEdited,
        shotPlan: null,
        shotPlanVoiceover: "",
        socialCaption,
        hashtags,
        clips: [],
        carSoundFile,
        carSoundConfig: nextCarSoundConfig,
        colorGrade,
        voiceConfig,
        backgroundAudioConfig,
        proEdit,
      });
    }
  };

  // Smart 1-click optical & motion-steadiness auto-trimming across all uploaded B-roll clips!
  const handleSmartAutoTrimAllClips = async () => {
    const sourceClips = clipsRef.current;
    if (!sourceClips.length || smartTrimBusy) return;
    const myGen = analysisAbortGenRef.current;
    setSmartTrimBusy(true);
    const targetSpan =
      sourceClips.length >= 14 ? 1.95 : sourceClips.length >= 9 ? 2.35 : sourceClips.length >= 6 ? 2.85 : 3.5;
    try {
      const patchesById = new Map<string, Partial<LoadedDirectorClip>>();
      for (let i = 0; i < sourceClips.length; i++) {
        if (analysisAbortGenRef.current !== myGen) return;
        const c = sourceClips[i];
        setAnalyzingMsg(
          `✂️ Изрязвам най-острия и стабилен момент в Клип ${i + 1} / ${sourceClips.length} (${c.filename})...`,
        );
        const patch = await reanalyzeClipOptimalTrim(c, targetSpan, {
          ignoreHumanSpeech: voiceConfig.mode === "tts_only",
        });
        if (analysisAbortGenRef.current !== myGen) return;
        patchesById.set(c.clipId, { ...patch, manualTrimLocked: false });
      }
      if (analysisAbortGenRef.current === myGen) {
        const merged = clipsRef.current.map((c, idx) => {
          const patch = patchesById.get(c.clipId);
          return patch ? { ...c, ...patch, clipIndex: idx } : { ...c, clipIndex: idx };
        });
        clipsRef.current = merged;
        setClips(merged);
      }
    } finally {
      setAnalyzingMsg("");
      setSmartTrimBusy(false);
    }
  };

  // Save inline GEMINI_API_KEY directly from Panel 4 (unlocks Gemini 2.5 Pro scripts + unified Charon SM7B TTS!)
  const handleSaveInlineGeminiKey = async () => {
    const trimmed = inlineGeminiKeyDraft.trim();
    if (trimmed.length < 12) {
      setAiScriptNotice({
        ok: false,
        text: "Поставете валиден GEMINI_API_KEY (започващ с AIza...).",
      });
      return;
    }
    try {
      await onSaveSettings?.({
        geminiApiKey: trimmed,
        geminiTextModel,
      });
      lastAutoGeneratedClipSigRef.current = "";
      setInlineGeminiKeyDraft("");
      setShowInlineGeminiKeyInput(false);
      setAiScriptNotice({
        ok: true,
        text: "✅ GEMINI_API_KEY е запазен! Отключени са Gemini 2.5 Pro за текстовете и единният студиен глас Charon SM7B за цялото видео.",
      });
    } catch (err: any) {
      setAiScriptNotice({
        ok: false,
        text: err?.message || "Грешка при запазване на GEMINI_API_KEY.",
      });
    }
  };

  // Unified professional Bulgarian script generator grounded strictly in the analyzed uploaded clips!
  // Triggered BOTH automatically once clip analysis completes (`auto_after_analysis`) AND on manual button click (`manual_click`).
  const generateProfessionalScriptFromAnalyzedClips = async (params: {
    targetClips: LoadedDirectorClip[];
    targetCar: ClientCarListing | null;
    trigger: "auto_after_analysis" | "manual_click";
    overrideModel?: GeminiTextModelChoice;
    overrideStyle?: ScriptStylePreset;
    fallbackTitle?: string;
    fallbackPriceEur?: number;
    forceRefresh?: boolean;
  }) => {
    const latest = latestStateRef.current;
    const chosenModel = params.overrideModel || latest.geminiTextModel;
    const chosenStyle = params.overrideStyle || latest.aiScriptStyle;
    const targetCar = params.targetCar;
    const orderedClips = sortClipsExteriorThenInterior(params.targetClips);
    const activeClips = orderedClips.filter((c) => c.included !== false);
    const analyzedClips = buildAnalyzedClipsForScript(activeClips);
    const zoneSummary = getAnalyzedClipsZoneSummary(analyzedClips);

    if (params.trigger === "auto_after_analysis") {
      if (
        activeClips.length === 0 ||
        voiceoverManuallyEditedRef.current ||
        (shotPlanRef.current && shotPlanRef.current.length > 0)
      ) {
        return;
      }
    }

    const effTitle = (
      params.fallbackTitle ||
      latest.customTitle ||
      targetCar?.title ||
      "IS AUTO Варна"
    ).trim();
    const effPrice =
      (params.fallbackPriceEur && params.fallbackPriceEur > 0 ? params.fallbackPriceEur : 0) ||
      (latest.customPriceEur > 0 ? latest.customPriceEur : 0) ||
      (targetCar?.priceEur || 0);

    const clipSig = buildAnalyzedClipsSignature(activeClips);
    const fullAutoSig = [
      targetCar?.id || effTitle,
      String(effPrice),
      chosenModel,
      chosenStyle,
      clipSig,
    ].join("::");

    if (
      params.trigger === "auto_after_analysis" &&
      !params.forceRefresh &&
      lastAutoGeneratedClipSigRef.current === fullAutoSig
    ) {
      return;
    }

    const clipCountLabel =
      analyzedClips.length === 1 ? "1 анализиран клип" : `${analyzedClips.length} анализирани клипа`;
    const zoneBreakdown =
      zoneSummary.exteriorClipCount > 0 && zoneSummary.interiorClipCount > 0
        ? `${zoneSummary.exteriorClipCount} екст. / ${zoneSummary.interiorClipCount} инт.`
        : zoneSummary.exteriorClipCount > 0
          ? `${zoneSummary.exteriorClipCount} екстериор`
          : `${zoneSummary.interiorClipCount} интериор`;

    const syncExistingShotPlan = (nextText: string) => {
      if (!shotPlanRef.current || shotPlanRef.current.length === 0 || activeClips.length === 0) {
        return;
      }
      const estDur = Math.max(
        4,
        Math.round((nextText.trim().split(/\s+/).filter(Boolean).length / 2.45) * 10) / 10,
      );
      const rows = buildAutoShotPlan({
        clips: params.targetClips,
        voiceConfig: latest.voiceConfig,
        carSoundConfig: latest.carSoundConfig,
        ttsDurationSec: estDur,
        outroEnabled: latest.outroEnabled,
        speedRampsEnabled: latest.speedRampsEnabled,
        voiceoverText: nextText,
      });
      if (rows.length > 0) {
        setShotPlan(preserveShotPlanUserEdits(shotPlanRef.current, rows));
        setShotPlanVoiceover(nextText);
      }
    };

    const reqId = ++autoScriptGenReqIdRef.current;
    const latestSettings = latest.settings;
    const cleanGemKey = (latestSettings.geminiApiKey || "").trim();
    const hasRawBrowserGemKey = cleanGemKey.length >= 12 && !cleanGemKey.includes("••••");
    const hasServerGemKey = Boolean(latestSettings.hasGeminiApiKey);
    const canCallGeminiAi =
      chosenModel !== "template_bg" &&
      (hasRawBrowserGemKey || (hasServerGemKey && Boolean(targetCar)));

    if (params.trigger === "manual_click") {
      setAiScriptNotice(null);
      if (chosenModel !== "template_bg" && !hasRawBrowserGemKey && !hasServerGemKey) {
        setShowInlineGeminiKeyInput(true);
        setAiScriptNotice({
          ok: false,
          text: "Поставете Вашия GEMINI_API_KEY по-долу — ще отключи Gemini 2.5 Pro за текстовете И единния студиен глас Charon SM7B за цялото видео!",
        });
        return;
      }
    }

    // Build instant deterministic clip-grounded baseline (NEVER mix Photo Studio prebundled TTS keys when clips exist!)
    const prebundledKeys =
      activeClips.length === 0 && targetCar
        ? await loadStaticCarBundle(targetCar.id)
            .then((b) => (b?.tts ? Object.keys(b.tts) : undefined))
            .catch(() => undefined)
        : undefined;
    if (autoScriptGenReqIdRef.current !== reqId) return;

    const localBaseline = buildListingAutoScript(
      targetCar,
      effTitle,
      effPrice,
      activeClips,
      prebundledKeys,
      chosenStyle,
    );

    if (chosenModel === "template_bg" || !canCallGeminiAi) {
      if (params.trigger === "auto_after_analysis") {
        if (voiceoverManuallyEditedRef.current || (shotPlanRef.current && shotPlanRef.current.length > 0)) {
          return;
        }
        setVoiceoverText(localBaseline.voiceoverText);
        setSocialCaption(localBaseline.socialCaptionBg);
        setHashtags(localBaseline.hashtags);
        lastAutoGeneratedClipSigRef.current = fullAutoSig;
        setAiScriptNotice({
          ok: true,
          text:
            analyzedClips.length > 0
              ? `✅ Професионалният сценарий е генериран по ${clipCountLabel} (${zoneBreakdown}).`
              : "✅ Сценарият е обновен по обявата и интериора.",
        });
      } else {
        voiceoverManuallyEditedRef.current = false;
        setVoiceoverManuallyEdited(false);
        setVoiceoverText(localBaseline.voiceoverText);
        setSocialCaption(localBaseline.socialCaptionBg);
        setHashtags(localBaseline.hashtags);
        lastAutoGeneratedClipSigRef.current = fullAutoSig;
        syncExistingShotPlan(localBaseline.voiceoverText);
        setAiScriptNotice({
          ok: true,
          text:
            analyzedClips.length > 0
              ? !canCallGeminiAi && chosenModel !== "template_bg"
                ? `✅ Сценарият е генериран по ${clipCountLabel} (${zoneBreakdown}) в локален БГ режим (изберете обява или добавете локален GEMINI_API_KEY за Gemini AI).`
                : `✅ Сценарият е обновен строго по ${clipCountLabel} (${zoneBreakdown}).`
              : "✅ Сценарият е обновен по обявата и интериора (изчистен от „металическа боя“ и с обяснени екстри).",
        });
      }
      return;
    }

    // When auto-generating after clip analysis, immediately show the clip-grounded baseline so UI is 100% synced at 0ms while Gemini writes!
    if (params.trigger === "auto_after_analysis") {
      setVoiceoverText(localBaseline.voiceoverText);
      setSocialCaption(localBaseline.socialCaptionBg);
      setHashtags(localBaseline.hashtags);
      setAiScriptNotice({
        ok: true,
        text: `✨ Анализирани ${clipCountLabel} (${zoneBreakdown}) — AI (${chosenModel}) пише професионалния сценарий по тях...`,
      });
    }

    setGeneratingAiScript(true);
    try {
      let modelUsed = chosenModel;
      let nextSegmentsText = "";

      const detectedInteriorFromClips = Array.from(
        new Set(activeClips.flatMap((c) => c.detectedInteriorFeaturesBg || []).filter(Boolean)),
      );
      const mergedIntExtras = Array.from(
        new Set([...(targetCar?.interiorExtras || []), ...detectedInteriorFromClips]),
      );
      const clipShotLabelsBg = buildClipShotLabelsBg(activeClips);
      const previousHook =
        params.trigger === "manual_click"
          ? splitVoiceoverIntoThreeScenes(latest.voiceoverText)[0]
          : undefined;

      if (hasRawBrowserGemKey) {
        const promptCar = targetCar
          ? {
              ...targetCar,
              title: effTitle || targetCar.title,
              priceEur: effPrice || targetCar.priceEur,
              interiorExtras: mergedIntExtras,
            }
          : {
              title: effTitle,
              priceText: effPrice > 0 ? `${effPrice} EUR` : "По запитване",
              priceEur: effPrice > 0 ? effPrice : 0,
              vatNote: "",
              description: "",
              specs: {
                make: effTitle.split(/\s+/)[0] || "IS AUTO",
                model: effTitle.split(/\s+/).slice(1).join(" ") || effTitle,
                year: 0,
                fuel: "",
                powerHp: 0,
                displacementCc: 0,
                transmission: "",
                bodyType: "",
                mileageKm: 0,
                color: "",
                euroStandard: "",
                city: "Варна",
              },
              extras: mergedIntExtras,
              exteriorExtras: [],
              interiorExtras: mergedIntExtras,
              photos: [],
            };

        const generated = await generateBulgarianScriptWithGeminiChoice({
          car: promptCar,
          apiKey: cleanGemKey,
          modelChoice: chosenModel,
          preset: chosenStyle,
          previousHookText: previousHook,
          recognizedInteriorFeaturesBg: detectedInteriorFromClips,
          recognizedClipShotsBg: clipShotLabelsBg,
          analyzedClips: analyzedClips.length > 0 ? analyzedClips : undefined,
          throwOnError: true,
        });
        if (generated) {
          modelUsed = (generated.modelUsed || chosenModel) as GeminiTextModelChoice;
          nextSegmentsText = generated.segments
            .map((s) => s.text.trim())
            .filter(Boolean)
            .join("\n\n");
        }
      } else if (targetCar) {
        const res = await studioApi.generateScript(targetCar.id, chosenStyle, {
          randomize: params.trigger === "manual_click",
          previousHookText: previousHook,
          geminiTextModel: chosenModel,
          clipShotTags: collectClipShotTags(activeClips),
          analyzedClips: analyzedClips.length > 0 ? analyzedClips : undefined,
          recognizedInteriorFeaturesBg:
            detectedInteriorFromClips.length > 0 ? detectedInteriorFromClips : undefined,
        });
        modelUsed = (res.hookMeta?.modelUsed || chosenModel) as GeminiTextModelChoice;
        nextSegmentsText = (res.segments || [])
          .map((s) => s.text.trim())
          .filter(Boolean)
          .join("\n\n");
      }

      if (autoScriptGenReqIdRef.current !== reqId) return;
      if (
        params.trigger === "auto_after_analysis" &&
        (voiceoverManuallyEditedRef.current || (shotPlanRef.current && shotPlanRef.current.length > 0))
      ) {
        return;
      }

      if (nextSegmentsText) {
        if (params.trigger === "auto_after_analysis") {
          setVoiceoverText(nextSegmentsText);
          setSocialCaption(localBaseline.socialCaptionBg);
          setHashtags(localBaseline.hashtags);
        } else {
          applyManualVoiceoverEdit(nextSegmentsText);
          if (!latest.socialCaption.trim()) {
            setSocialCaption(localBaseline.socialCaptionBg);
          }
          if (latest.hashtags.length === 0) {
            setHashtags(localBaseline.hashtags);
          }
          syncExistingShotPlan(nextSegmentsText);
        }
        lastAutoGeneratedClipSigRef.current = fullAutoSig;
        const exactColor = targetCar ? resolveExactSpokenCarColorBg(targetCar) : "";
        setAiScriptNotice({
          ok: true,
          text:
            analyzedClips.length > 0
              ? `✨ Професионален сценарий от ${modelUsed} по ${clipCountLabel} (${zoneBreakdown})${exactColor ? ` • Цвят: „${exactColor}“` : ""} — можете свободно да редактирате текста преди рендиране!`
              : `✨ Написано с ${modelUsed}${exactColor ? ` • Цвят: „${exactColor}“` : ""} — можете свободно да редактирате текста преди рендиране!`,
        });
      }
    } catch (err: any) {
      if (autoScriptGenReqIdRef.current !== reqId) return;
      if (params.trigger === "auto_after_analysis") {
        // Keep the clip-grounded local baseline gracefully without disrupting the user
        lastAutoGeneratedClipSigRef.current = fullAutoSig;
        setAiScriptNotice({
          ok: true,
          text: `✅ Генериран е сценарий по ${clipCountLabel} (${zoneBreakdown}) в локален БГ режим (AI: ${String(err?.message || err || "неуспешна връзка").slice(0, 110)}).`,
        });
      } else {
        setAiScriptNotice({
          ok: false,
          text: `Грешка от AI модела: ${String(err?.message || err || "неуспешна връзка").slice(0, 180)}`,
        });
      }
    } finally {
      if (autoScriptGenReqIdRef.current === reqId) {
        setGeneratingAiScript(false);
      }
    }
  };

  generateClipScriptRef.current = generateProfessionalScriptFromAnalyzedClips;

  // Generate natural Bulgarian script with the user's chosen AI model (Gemini 2.5 Pro / Auto Pro / Flash / BG Template)
  const handleGenerateAiVoiceoverScript = async (
    overrideChoice?: GeminiTextModelChoice,
    overrideStyle?: ScriptStylePreset,
  ) => {
    await generateProfessionalScriptFromAnalyzedClips({
      targetClips: clipsRef.current,
      targetCar: selectedCar,
      trigger: "manual_click",
      overrideModel: overrideChoice,
      overrideStyle,
      fallbackTitle: customTitle,
      fallbackPriceEur: customPriceEur,
      forceRefresh: true,
    });
  };

  // Audition Photo-Studio-grade Bulgarian AI Narrator right inside Panel 4!
  const handleAuditionNarratorVoice = async () => {
    if (voiceAuditionState !== "idle") {
      cancelAllAuditions();
      setVoiceAuditionState("idle");
      return;
    }
    const text = voiceoverText.trim();
    if (!text || voiceConfig.aiVoiceChoice === "none") return;
    cancelAllAuditions();
    const myAuditionGen = auditionGenRef.current;
    setAuditionState("idle");
    setVoiceAuditionState("synthesizing");
    try {
      const staticBundle = selectedCar
        ? await loadStaticCarBundle(selectedCar.id).catch(() => null)
        : null;
      if (!isMountedRef.current || auditionGenRef.current !== myAuditionGen) return;
      const res = await synthesizeClipDirectorStudioNarration({
        text,
        voiceChoice: voiceConfig.aiVoiceChoice,
        photoStudioEngine: settings.ttsEngine,
        prebundledTtsMap: staticBundle?.tts,
        googleCloudKey: settings.googleCloudTtsApiKey,
        googleCloudVoiceName: settings.googleCloudVoiceName,
        geminiKey: settings.geminiApiKey,
        geminiVoiceName: settings.geminiVoiceName,
        elevenLabsKey: settings.elevenLabsApiKey,
        elevenLabsVoiceId: settings.elevenLabsVoiceId,
      });
      if (!isMountedRef.current || auditionGenRef.current !== myAuditionGen) return;
      if (!res.audioBuffer) {
        setVoiceAuditionState("idle");
        if (res.errorDetail) {
          setRenderError(res.errorDetail);
        }
        return;
      }
      setLastAuditionedVoiceLabel(res.label);
      setVoiceAuditionState("playing");
      await playAudioBufferAudition(res.audioBuffer, 0, res.audioBuffer.duration, () => {
        if (isMountedRef.current && auditionGenRef.current === myAuditionGen) {
          setVoiceAuditionState("idle");
        }
      });
    } catch (err: any) {
      if (isMountedRef.current && auditionGenRef.current === myAuditionGen) {
        setVoiceAuditionState("idle");
        setRenderError(err?.message || "Грешка при синтеза на гласа.");
      }
    }
  };

  // Re-analyze already-loaded Car Engine Sound buffer for optimal Startup + Best Throttle Gas Rev splice
  const handleReanalyzeCarSound = () => {
    if (!carSoundRawBuffer) return;
    cancelAllAuditions();
    setAuditionState("idle");
    const chCount = Math.max(1, carSoundRawBuffer.numberOfChannels);
    const len = carSoundRawBuffer.length;
    const mono = new Float32Array(len);
    for (let ch = 0; ch < chCount; ch++) {
      const data = carSoundRawBuffer.getChannelData(ch);
      const scale = 1 / chCount;
      for (let i = 0; i < len; i++) mono[i] += data[i] * scale;
    }
    const analysis = analyzeEngineStartupAndRevs(mono, carSoundRawBuffer.sampleRate, 5.6);
    setCarSoundConfig((prev) => ({
      ...prev,
      enabled: true,
      durationSec: Math.round(carSoundRawBuffer.duration * 100) / 100,
      trimStartSec: analysis.recommendedTrimStartSec,
      trimEndSec: analysis.recommendedTrimEndSec,
      placement: "intro_hook",
      detectedStartupSec: analysis.startupSec,
      detectedIgnitionPeakSec: analysis.ignitionPeakSec,
      detectedFirstGasSec: analysis.selectedGasStartSec ?? analysis.firstGasSec,
      detectedPeakGasSec: analysis.peakGasSec,
      detectedRevs: analysis.revMoments,
      analysisSummaryBg: analysis.summaryBg,
      spliceStartupWindow: analysis.spliceStartupWindow,
      spliceRevWindow: analysis.spliceRevWindow,
      manualEngineWindows: false,
      useStartupPart: true,
      useRevPart: true,
    }));
    setCarSoundNotice(`✅ Преанализиран и изрязан двигател: ${analysis.summaryBg}!`);
  };

  // Load dedicated Car Engine / Exhaust Sound file (MPEG-4, M4A, MP4, MOV, MP3, WAV, Voice Memos, extensionless iOS downloads)
  const handleUploadCarSound = async (
    file: File | null,
    opts?: { silentOnFail?: boolean },
  ): Promise<boolean> => {
    if (!file) return false;
    cancelAllAuditions();
    setAuditionState("idle");
    if (!opts?.silentOnFail) {
      setRenderError("");
      setCarSoundNotice("");
    }
    setCarSoundLoading(true);
    try {
      const decoded = await decodeMediaAudioFromFile(file);
      if (!decoded) {
        if (!opts?.silentOnFail) {
          setRenderError(
            `Не успях да извлека аудио от „${file.name}“. Проверете дали файлът съдържа звукова пътека (MPEG-4, M4A, MP4, MOV, MP3, WAV).`,
          );
        }
        return false;
      }
      const analysis = analyzeEngineStartupAndRevs(
        decoded.monoSamples,
        decoded.sampleRate,
        5.6,
      );
      setCarSoundFile(file);
      setCarSoundRawBuffer(decoded.buffer);
      setCarSoundConfig((prev) => ({
        ...prev,
        enabled: true,
        sourceMode: "upload",
        sourceClipIndex: null,
        filename: file.name,
        durationSec: Math.round(decoded.durationSec * 100) / 100,
        trimStartSec: analysis.recommendedTrimStartSec,
        trimEndSec: analysis.recommendedTrimEndSec,
        placement: "intro_hook",
        detectedStartupSec: analysis.startupSec,
        detectedIgnitionPeakSec: analysis.ignitionPeakSec,
        detectedFirstGasSec: analysis.selectedGasStartSec ?? analysis.firstGasSec,
        detectedPeakGasSec: analysis.peakGasSec,
        detectedRevs: analysis.revMoments,
        analysisSummaryBg: analysis.summaryBg,
        spliceStartupWindow: analysis.spliceStartupWindow,
        spliceRevWindow: analysis.spliceRevWindow,
        manualEngineWindows: false,
        useStartupPart: true,
        useRevPart: true,
      }));
      setRenderError("");
      setCarSoundNotice(
        `✅ Звукът на двигателя „${file.name}“ е анализиран: ${analysis.summaryBg}!`,
      );
      return true;
    } finally {
      setCarSoundLoading(false);
    }
  };

  // Extract Car Engine Sound directly from one of the uploaded video clips!
  const handleUseClipAsCarSound = async (clip: LoadedDirectorClip) => {
    cancelAllAuditions();
    setAuditionState("idle");
    setCarSoundLoading(true);
    try {
      const audioBuf = await ensureClipAudioBuffer(clip);
      if (!isMountedRef.current) return;
      // Resolve live clip index by clipId so concurrent reorders/deletions never write a stale index
      const liveIdx = clipsRef.current.findIndex((c) => c.clipId === clip.clipId);
      if (liveIdx < 0) return;
      const liveClip = clipsRef.current[liveIdx];
      if (!audioBuf) {
        setRenderError(`Клип ${liveIdx + 1} (${liveClip.filename}) няма аудио пътека.`);
        return;
      }
      const mono = audioBuf.getChannelData(0);
      const analysis = analyzeEngineStartupAndRevs(
        mono,
        audioBuf.sampleRate,
        5.6,
      );
      setCarSoundFile(null);
      setCarSoundRawBuffer(audioBuf);
      setCarSoundConfig((prev) => ({
        ...prev,
        enabled: true,
        sourceMode: "from_clip",
        sourceClipIndex: liveIdx,
        filename: `Клип ${liveIdx + 1} (${liveClip.filename})`,
        durationSec: Math.round(audioBuf.duration * 100) / 100,
        trimStartSec: analysis.recommendedTrimStartSec,
        trimEndSec: analysis.recommendedTrimEndSec,
        placement: "intro_hook",
        detectedStartupSec: analysis.startupSec,
        detectedIgnitionPeakSec: analysis.ignitionPeakSec,
        detectedFirstGasSec: analysis.selectedGasStartSec ?? analysis.firstGasSec,
        detectedPeakGasSec: analysis.peakGasSec,
        detectedRevs: analysis.revMoments,
        analysisSummaryBg: analysis.summaryBg,
        spliceStartupWindow: analysis.spliceStartupWindow,
        spliceRevWindow: analysis.spliceRevWindow,
        manualEngineWindows: false,
        useStartupPart: true,
        useRevPart: true,
      }));
      setCarSoundNotice(
        `✅ Звукът от Клип ${liveIdx + 1} е анализиран: ${analysis.summaryBg}!`,
      );
      updateClip(liveIdx, { audioRole: "car_sound" });
    } finally {
      if (isMountedRef.current) {
        setCarSoundLoading(false);
      }
    }
  };

  handleUploadCarSoundRef.current = handleUploadCarSound;
  handleUseClipAsCarSoundRef.current = handleUseClipAsCarSound;

  // Audition Raw Spliced Highlight vs FX-Processed Car Engine Sound right inside the UI!
  const handleAuditionCarSound = async (mode: "raw" | "fx") => {
    if (!carSoundRawBuffer) return;
    if (auditionState === mode || (mode === "fx" && auditionState === "processing")) {
      cancelAllAuditions();
      setAuditionState("idle");
      return;
    }
    cancelAllAuditions();
    const myAuditionGen = auditionGenRef.current;
    setVoiceAuditionState("idle");
    if (mode === "raw") {
      setAuditionState("raw");
      try {
        const rawSliced = await extractRawSplicedCarSoundBuffer(carSoundRawBuffer, carSoundConfig);
        if (!isMountedRef.current || auditionGenRef.current !== myAuditionGen) return;
        await playAudioBufferAudition(rawSliced, 0, rawSliced.duration, () => {
          if (isMountedRef.current && auditionGenRef.current === myAuditionGen) {
            setAuditionState("idle");
          }
        });
      } catch {
        if (isMountedRef.current && auditionGenRef.current === myAuditionGen) {
          setAuditionState("idle");
        }
      }
    } else {
      setAuditionState("processing");
      try {
        const processed = await processCarEngineSoundBuffer(carSoundRawBuffer, carSoundConfig);
        if (!isMountedRef.current || auditionGenRef.current !== myAuditionGen) return;
        setAuditionState("fx");
        await playAudioBufferAudition(processed, 0, processed.duration, () => {
          if (isMountedRef.current && auditionGenRef.current === myAuditionGen) {
            setAuditionState("idle");
          }
        });
      } catch (err: any) {
        if (isMountedRef.current && auditionGenRef.current === myAuditionGen) {
          setAuditionState("idle");
          setRenderError(err?.message || "Грешка при аудио обработката.");
        }
      }
    }
  };

  // ── Manual "🔑 Старт на двигателя" + "🔥 Подаване на газ" window picker ────────────────────────────────
  const buildManualEngineWindows = (prev: CarSoundConfig): CarSoundConfig => {
    const dur = Math.max(0.6, prev.durationSec || carSoundRawBuffer?.duration || 0);
    const r2 = (v: number) => Math.round(v * 100) / 100;
    const fit = (startSec: number, len: number) => {
      const st = Math.max(0, Math.min(startSec, dur - 0.35));
      return { startSec: r2(st), endSec: r2(Math.min(dur, st + len)) };
    };
    const validOrNull = (wnd: { startSec: number; endSec: number } | null | undefined) =>
      wnd && wnd.endSec > wnd.startSec + 0.2 ? wnd : null;
    const startup =
      validOrNull(prev.spliceStartupWindow) ||
      fit(prev.detectedStartupSec ?? prev.trimStartSec ?? 0, 1.8);
    const rev =
      validOrNull(prev.spliceRevWindow) ||
      fit(
        prev.detectedFirstGasSec != null && prev.detectedFirstGasSec >= startup.endSec - 0.2
          ? prev.detectedFirstGasSec
          : startup.endSec + 0.2 < dur - 0.6
            ? startup.endSec + 0.2
            : Math.max(0, dur - 3.2),
        3.2,
      );
    return {
      ...prev,
      manualEngineWindows: true,
      useStartupPart: prev.manualEngineWindows ? prev.useStartupPart !== false : true,
      useRevPart: prev.manualEngineWindows ? prev.useRevPart !== false : true,
      spliceStartupWindow: startup,
      spliceRevWindow: rev,
    };
  };

  const describeManualEngineSelection = (cfg: CarSoundConfig): string => {
    const st = cfg.spliceStartupWindow;
    const rv = cfg.spliceRevWindow;
    const parts: string[] = [];
    if (st && cfg.useStartupPart !== false) {
      parts.push(`🔑 Старт ${st.startSec.toFixed(2)}s–${st.endSec.toFixed(2)}s`);
    }
    if (rv && cfg.useRevPart !== false) {
      parts.push(`🔥 Газ ${rv.startSec.toFixed(2)}s–${rv.endSec.toFixed(2)}s`);
    }
    return `✋ Ръчно избрано: ${parts.join(" → ") || "—"}`;
  };

  const updateManualEngineWindow = (
    part: "startup" | "rev",
    patch: { startSec?: number; endSec?: number; moveStartTo?: number },
  ) => {
    setCarSoundConfig((prev) => {
      const base = buildManualEngineWindows(prev);
      const dur = Math.max(0.6, base.durationSec || carSoundRawBuffer?.duration || 0);
      const key = part === "startup" ? "spliceStartupWindow" : "spliceRevWindow";
      const cur = base[key]!;
      let st = cur.startSec;
      let en = cur.endSec;
      if (patch.moveStartTo != null) {
        const len = en - st;
        st = Math.max(0, Math.min(patch.moveStartTo, dur - 0.35));
        en = Math.min(dur, st + len);
      }
      if (patch.startSec != null) st = Math.max(0, Math.min(patch.startSec, dur - 0.35));
      if (patch.endSec != null) en = Math.min(dur, patch.endSec);
      if (en < st + 0.3) {
        if (patch.startSec != null) en = Math.min(dur, st + 0.3);
        else st = Math.max(0, en - 0.3);
      }
      const next: CarSoundConfig = {
        ...base,
        [key]: { startSec: Math.round(st * 100) / 100, endSec: Math.round(en * 100) / 100 },
        ...(part === "startup" ? { useStartupPart: true } : { useRevPart: true }),
      };
      return { ...next, analysisSummaryBg: describeManualEngineSelection(next) };
    });
  };

  const toggleManualEnginePart = (part: "startup" | "rev", use: boolean) => {
    setCarSoundConfig((prev) => {
      const base = buildManualEngineWindows(prev);
      let useStartupPart = part === "startup" ? use : base.useStartupPart !== false;
      let useRevPart = part === "rev" ? use : base.useRevPart !== false;
      // At least one part must stay audible.
      if (!useStartupPart && !useRevPart) {
        if (part === "startup") useRevPart = true;
        else useStartupPart = true;
      }
      const next: CarSoundConfig = { ...base, useStartupPart, useRevPart };
      return { ...next, analysisSummaryBg: describeManualEngineSelection(next) };
    });
  };

  const handleWaveformTap = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!carSoundRawBuffer) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const tapSec = ratio * carSoundRawBuffer.duration;
    updateManualEngineWindow(engineTapTarget, { moveStartTo: tapSec });
  };

  const handleAuditionEnginePart = async (part: "startup" | "rev") => {
    if (!carSoundRawBuffer) return;
    if (auditionState === part) {
      cancelAllAuditions();
      setAuditionState("idle");
      return;
    }
    cancelAllAuditions();
    const myAuditionGen = auditionGenRef.current;
    setVoiceAuditionState("idle");
    const cfg = buildManualEngineWindows(carSoundConfig);
    const wnd = part === "startup" ? cfg.spliceStartupWindow : cfg.spliceRevWindow;
    if (!wnd) return;
    setAuditionState(part);
    try {
      await playAudioBufferAudition(carSoundRawBuffer, wnd.startSec, wnd.endSec, () => {
        if (isMountedRef.current && auditionGenRef.current === myAuditionGen) {
          setAuditionState("idle");
        }
      });
    } catch {
      if (isMountedRef.current && auditionGenRef.current === myAuditionGen) {
        setAuditionState("idle");
      }
    }
  };

  const handleToggleBackgroundPip = async () => {
    const ka = activeKeepAliveRef.current;
    if (!ka) return;
    const active = await ka.togglePictureInPicture();
    setPipActive(active);
  };

  const handleCancelRender = async () => {
    const wasDetached = isServerDetachedRenderRef.current || isServerDetachedRender;
    renderAbortRef.current?.abort();
    renderAbortRef.current = null;
    activeKeepAliveRef.current?.release();
    activeKeepAliveRef.current = null;
    setPipActive(false);
    setPipSupported(false);
    setIsServerDetachedRender(false);
    setManualResumeCheckpoint(null);
    setPendingAutoResumePayload(null);
    if (!wasDetached) {
      await clearPendingRenderCheckpoint("clip_director");
    }
    setRendering(false);
    setIsAutoResumedRender(false);
    setRenderPct(0);
    setRenderStage("");
    onRenderProgressNotify?.(null);
    setCarSoundNotice(
      wasDetached
        ? "ℹ️ Изчакването е затворено — видеото продължава да се рендира на 24/7 сървъра и ще се зареди автоматично щом приключи!"
        : "⏹️ Рендирането беше анулирано.",
    );
  };

  const handleResetEntireClipStudio = async (opts?: { silentNotice?: boolean }) => {
    analysisAbortGenRef.current += 1;
    autoScriptGenReqIdRef.current += 1;
    lastAutoGeneratedClipSigRef.current = "";
    await uploadQueueRef.current?.cancelAll({ deleteOrphanBinaries: true });
    renderAbortRef.current?.abort();
    renderAbortRef.current = null;
    activeKeepAliveRef.current?.release();
    activeKeepAliveRef.current = null;
    cancelAllAuditions();
    setAuditionState("idle");
    setVoiceAuditionState("idle");
    if (atmosPreviewAudioRef.current) {
      try {
        atmosPreviewAudioRef.current.pause();
      } catch {}
      atmosPreviewAudioRef.current = null;
    }
    if (atmosPreviewUrlRef.current) {
      try {
        URL.revokeObjectURL(atmosPreviewUrlRef.current);
      } catch {}
      atmosPreviewUrlRef.current = null;
    }
    setAtmosPreviewPlaying(false);

    for (const c of clipsRef.current) {
      releaseVideoElementDecoder(c.videoEl, c.objectUrl);
    }
    for (const entry of [...clipUndoStackRef.current, ...clipRedoStackRef.current]) {
      for (const c of entry.clips) {
        releaseVideoElementDecoder(c.videoEl, c.objectUrl);
      }
    }
    clipUndoStackRef.current = [];
    clipRedoStackRef.current = [];
    setClipHistoryTick((n) => n + 1);
    clipsRef.current = [];
    setClips([]);
    setPreviewClipIdx(0);
    setCarSoundFile(null);
    setCarSoundRawBuffer(null);
    setCarSoundLoading(false);
    setCarSoundConfig(DEFAULT_CAR_SOUND_CONFIG);
    setColorGrade(DEFAULT_COLOR_GRADE_CONFIG);
    setVoiceConfig({
      ...DEFAULT_VOICE_MIX_CONFIG,
    });
    setBackgroundAudioConfig({
      ...DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
      sfxEnabled: settings.branding.halalSfxEnabled !== false,
      ambienceMode: settings.branding.halalAmbienceMode === "none" ? "none" : "auto",
      level: settings.branding.halalAmbienceLevel || "subtle",
    });
    setAnalyzingMsg("");
    setVisionBusy(false);
    setSmartTrimBusy(false);
    setShotPlan(null);
    setShotPlanVoiceover("");
    setShotTrimModalRowIdx(null);
    setMatchingCar(false);
    setAutoMatches([]);
    setAutoMatchStatus("");
    setManualResumeCheckpoint(null);
    setPendingAutoResumePayload(null);
    setPipActive(false);
    setPipSupported(false);
    setIsServerDetachedRender(false);
    setIsAutoResumedRender(false);
    setRendering(false);
    setRenderPct(0);
    setRenderStage("");
    setRenderError("");
    setRenderResult(null);
    onRenderProgressNotify?.(null);

    const cleanAuto = buildListingAutoScript(
      selectedCar,
      selectedCar?.title || "",
      selectedCar?.priceEur || 0,
      [],
    );
    voiceoverManuallyEditedRef.current = false;
    setVoiceoverManuallyEdited(false);
    setAiScriptNotice(null);
    setLastAuditionedVoiceLabel("");
    setCustomTitle(selectedCar?.title || "");
    setCustomPriceEur(selectedCar?.priceEur || 0);
    setVoiceoverText(cleanAuto.voiceoverText);
    setSocialCaption(cleanAuto.socialCaptionBg);
    setHashtags(cleanAuto.hashtags);

    await Promise.all([
      clearClipStudioSessionInIdb(),
      clearPendingRenderCheckpoint("clip_director"),
    ]);

    if (!opts?.silentNotice) {
      setCarSoundNotice(
        "✅ Видео Студиото е анулирано и нулирано напълно (клипове, звук, активен рендер и кеш са изчистени).",
      );
    }
  };

  const handleDeleteCurrentRenderedVideo = async () => {
    const cur = renderResult;
    try {
      if (cur?.jobId && onDeleteJob) {
        await onDeleteJob(cur.jobId);
      } else if (cur?.url && cur.url.startsWith("blob:")) {
        try {
          URL.revokeObjectURL(cur.url);
        } catch {}
      }
      if (isMountedRef.current) {
        setRenderResult(null);
        setCarSoundNotice("🗑️ Готовото видео беше анулирано и изтрито от устройството.");
      }
    } catch (err: any) {
      if (isMountedRef.current) {
        setRenderError(err?.message || "Грешка при изтриване на видеото.");
      }
    }
  };

  const handleCancelAllDownloadsFromClipStudio = async () => {
    try {
      if (rendering || manualResumeCheckpoint) {
        await handleCancelRender();
      }
      if (onClearAllDownloads) {
        await onClearAllDownloads();
      }
      if (isMountedRef.current) {
        setRenderResult(null);
        setCarSoundNotice(
          "✅ Всички изтегляния и запазени готови видеа бяха анулирани и изчистени от устройството.",
        );
      }
    } catch (err: any) {
      if (isMountedRef.current) {
        setRenderError(err?.message || "Грешка при изчистване на изтеглянията.");
      }
    }
  };

  useEffect(() => {
    if (!resetStudioSignal) return;
    void handleResetEntireClipStudio({ silentNotice: true });
  }, [resetStudioSignal]);

  const runClipRenderWithPersistence = async (override?: {
    isAutoResume?: boolean;
    checkpoint?: PendingClipRenderCheckpoint;
    clips?: LoadedDirectorClip[];
    carSoundRawBuffer?: AudioBuffer | null;
    preUnlockedKeepAlive?: BackgroundKeepAliveSession | null;
  }) => {
    const cp = override?.checkpoint;
    const activeClips =
      override?.clips !== undefined
        ? override.clips
        : clipsRef.current.length > 0
          ? clipsRef.current
          : clips;
    const activeIncluded = activeClips.filter((c) => c.included);
    if (activeIncluded.length === 0 && !cp?.cloudJobId) {
      override?.preUnlockedKeepAlive?.release();
      setRenderError("Качете и включете поне 1 видео клип преди рендиране.");
      return;
    }

    const targetCarId = cp ? cp.selectedCarId : selectedCar?.id || null;
    const targetCar =
      (targetCarId ? inventory.find((c) => c.id === targetCarId) : null) ||
      (!cp ? selectedCar : null) ||
      null;
    const effTitle = (cp ? cp.customTitle : customTitle) || targetCar?.title || "IS AUTO Варна";
    const effPriceEur = (cp ? cp.customPriceEur : customPriceEur) || targetCar?.priceEur || 0;
    const effColorGrade = cp ? cp.colorGrade : colorGrade;
    const effVoiceCfg = cp ? cp.voiceConfig : voiceConfig;
    const effVoiceover = cp ? cp.voiceoverText : voiceoverText;
    const latestShotPlan = shotPlanRef.current ?? shotPlan;
    const latestShotPlanVo = shotPlanVoiceoverRef.current || shotPlanVoiceover;
    const latestShotPlanActive =
      Boolean(latestShotPlan && latestShotPlan.length > 0) &&
      collapseWs(latestShotPlanVo) === collapseWs(effVoiceover);
    const effShotPlan: DirectorShotPlanRow[] | undefined = cp
      ? cp.shotPlan
      : latestShotPlanActive
        ? toEngineShotPlan(latestShotPlan || [], activeClips)
        : undefined;
    const effCaption = cp ? cp.socialCaption : socialCaption;
    const effHashtags = cp?.hashtags?.length ? cp.hashtags : hashtags;
    const effCarSoundCfg = cp ? cp.carSoundConfig : carSoundConfig;
    const effCarSoundBuf =
      override?.carSoundRawBuffer !== undefined ? override.carSoundRawBuffer : carSoundRawBuffer;
    const effBgAudioCfg: ClipBackgroundAudioConfig = cp?.backgroundAudioConfig
      ? { ...backgroundAudioConfig, ...cp.backgroundAudioConfig }
      : backgroundAudioConfig;
    const effBranding = cp ? cp.brandingEnabled : brandingEnabled;
    const effZoneInd = cp ? cp.zoneIndicatorEnabled : zoneIndicatorEnabled;
    const effSubtitles = cp ? cp.subtitlesEnabled : subtitlesEnabled;
    const effOutro = cp ? cp.outroEnabled : outroEnabled;
    const effSpeedRamps =
      typeof cp?.speedRampsEnabled === "boolean" ? cp.speedRampsEnabled : speedRampsEnabled;
    const effProEdit = normalizeProEditConfig(cp?.proEdit || proEdit);
    const effTargetFps: 30 | 60 = (cp?.targetFps ?? targetFps) === 30 ? 30 : 60;

    const effWords = effVoiceover.trim().split(/\s+/).filter(Boolean).length;
    const effEstTtsDur =
      effVoiceCfg.mode === "human_only" || effVoiceCfg.aiVoiceChoice === "none"
        ? 0
        : effWords > 0
          ? Math.max(2.5, Math.round((effWords / 2.45) * 10) / 10)
          : 0;
    const effTimeline =
      activeIncluded.length > 0
        ? buildAllClipsTimeline({
            clips: activeClips,
            voiceConfig: effVoiceCfg,
            carSoundConfig: effCarSoundCfg,
            ttsDurationSec: effEstTtsDur,
            outroEnabled: effOutro,
            speedRampsEnabled: effSpeedRamps,
            voiceoverText: effVoiceover,
            shotPlan: effShotPlan,
          })
        : null;

    stopAudioAudition();
    if (atmosPreviewAudioRef.current) {
      try {
        atmosPreviewAudioRef.current.pause();
      } catch {}
      atmosPreviewAudioRef.current = null;
      setAtmosPreviewPlaying(false);
    }
    setManualResumeCheckpoint(null);
    const abortCtrl = new AbortController();
    renderAbortRef.current = abortCtrl;

    const keepAlive =
      override?.preUnlockedKeepAlive || startIosBackgroundRenderKeepAlive(effTitle);
    activeKeepAliveRef.current = keepAlive;
    const canPipNow = keepAlive.canRequestPip();
    setPipSupported(canPipNow);
    setPipActive(keepAlive.isPipActive());

    const autoResumed = Boolean(override?.isAutoResume);
    const initialPct = autoResumed && cp?.lastPct ? Math.max(5, Math.min(95, cp.lastPct)) : 5;
    const initStage = autoResumed
      ? cp?.cloudJobId
        ? "☁️ Свързвам се с 24/7 облака / сървъра за изтегляне на фоновото видео..."
        : "Автоматично довършвам рендирането от последния запазен клип..."
      : `Стартирам рендер 1080×1920 • ${effTargetFps} FPS Cinema Pro (SM7B глас + Speed Ramps)...`;

    const activeCheckpointId = cp?.checkpointId || `clip_cp_${Date.now()}`;

    const emitProgressBanner = (
      pct: number,
      stage: string,
      serverDetached = false,
    ) => {
      setRenderPct(pct);
      setRenderStage(stage);
      setPipActive(keepAlive.isPipActive());
      onRenderProgressNotify?.({
        active: true,
        pct,
        stage,
        title: effTitle,
        autoResumed,
        canTogglePip: keepAlive.canRequestPip(),
        pipActive: keepAlive.isPipActive(),
        isServerDetached: serverDetached,
        onTogglePip: () => void handleToggleBackgroundPip(),
        onCancel: () => void handleCancelRender(),
      });
    };

    setIsAutoResumedRender(autoResumed);
    setIsServerDetachedRender(Boolean(cp?.cloudJobId));
    setRendering(true);
    setRenderError("");
    emitProgressBanner(initialPct, initStage, Boolean(cp?.cloudJobId));

    // Persist lightweight checkpoint JSON immediately (<5ms), while saving heavy clip blobs non-blockingly
    // so iOS Safari's user-gesture window NEVER expires before frame 0!
    if (!cp) {
      await savePendingRenderCheckpoint({
        kind: "clip_director",
        checkpointId: activeCheckpointId,
        startedAt: Date.now(),
        updatedAt: Date.now(),
        lastPct: initialPct,
        lastStage: initStage,
        resumeAttempts: 0,
        selectedCarId: targetCarId,
        customTitle: effTitle,
        customPriceEur: effPriceEur,
        colorGrade: effColorGrade,
        voiceConfig: effVoiceCfg,
        voiceoverText: effVoiceover,
        shotPlan: effShotPlan,
        socialCaption: effCaption,
        hashtags: effHashtags,
        carSoundConfig: effCarSoundCfg,
        backgroundAudioConfig: effBgAudioCfg,
        brandingEnabled: effBranding,
        zoneIndicatorEnabled: effZoneInd,
        subtitlesEnabled: effSubtitles,
        outroEnabled: effOutro,
        speedRampsEnabled: effSpeedRamps,
        proEdit: effProEdit,
        targetFps: effTargetFps,
      });
      void saveClipStudioSessionToIdb({
        selectedCarId: targetCarId,
        customTitle: effTitle,
        customPriceEur: effPriceEur,
        voiceoverText: effVoiceover,
        voiceoverManuallyEdited: voiceoverManuallyEditedRef.current,
        shotPlan: latestShotPlan,
        shotPlanVoiceover: latestShotPlanVo,
        socialCaption: effCaption,
        hashtags: effHashtags,
        clips: activeClips,
        carSoundFile,
        carSoundConfig: effCarSoundCfg,
        colorGrade: effColorGrade,
        voiceConfig: effVoiceCfg,
        backgroundAudioConfig: effBgAudioCfg,
        proEdit: effProEdit,
      });
    }

    let lastCpUpdateAt = 0;
    let detachedCloudStillRunning = false;
    try {
      let res: ClipDirectorRenderResult | null = null;
      let serverCompletedJob: RenderedVideoJob | null = null;
      const hadHumanSpeechHint =
        effVoiceCfg.mode !== "tts_only" &&
        activeIncluded.some((c) => c.hasHumanSpeech || c.audioRole === "speech");

      // Path A: Reconnect to an already-detached 24/7 GitHub Cloud or Colab/Node server render after reopening Safari!
      if (cp?.cloudJobId) {
        try {
          setIsServerDetachedRender(true);
          if (cp.cloudServerUrl?.startsWith("github:")) {
            detachedCloudStillRunning = true;
            const ghRepo = cp.cloudServerUrl.slice("github:".length) || DEFAULT_GITHUB_CLOUD_REPO;
            const attached = await pollGitHubCloudRenderJobToCompletion({
              repo: ghRepo,
              token: settings.githubCloudRenderToken,
              jobId: cp.cloudJobId,
              clipsCountHint: activeIncluded.length || 1,
              hadHumanSpeechHint,
              hadCarSoundHint: Boolean(effCarSoundCfg.enabled),
              abortSignal: abortCtrl.signal,
              onProgress: (pct, stage) => {
                keepAlive.updateProgress(pct, stage, effTitle);
                emitProgressBanner(pct, stage, true);
              },
            });
            res = attached.result;
            serverCompletedJob = attached.job;
            detachedCloudStillRunning = false;
          } else {
            const attached = await pollCloudClipRenderJobToCompletion({
              serverBaseUrl: cp.cloudServerUrl || settings.cloudRenderServerUrl || "",
              jobId: cp.cloudJobId,
              clipsCountHint: activeIncluded.length || 1,
              hadHumanSpeechHint,
              hadCarSoundHint: Boolean(effCarSoundCfg.enabled),
              abortSignal: abortCtrl.signal,
              onProgress: (pct, stage) => {
                keepAlive.updateProgress(pct, stage, effTitle);
                emitProgressBanner(pct, stage, true);
              },
            });
            res = attached.result;
            serverCompletedJob = attached.job;
          }
        } catch (cloudResumeErr: any) {
          if (cloudResumeErr?.message === "RENDER_ABORTED") throw cloudResumeErr;
          if (String(cloudResumeErr?.message || "").includes("завърши с грешка")) {
            detachedCloudStillRunning = false;
          }
          if (activeIncluded.length === 0 || detachedCloudStillRunning) throw cloudResumeErr;
          // If ephemeral server restarted and lost in-flight job, seamlessly fall through to fresh render!
          setIsServerDetachedRender(false);
        }
      }

      // Path B1: Priority 1 — Live Google Colab NVIDIA T4 GPU (`h264_nvenc` 60 FPS) or Custom Cloud Server
      if (!res && settings.preferCloudRender24x7 !== false && activeIncluded.length > 0) {
        const serverInfo = await awaitWithTimeout(
          resolveReachableCloudRenderServerInfo(settings).catch(() => null),
          2400,
          null,
        );
        if (serverInfo !== null) {
          setLiveCloudInfo(serverInfo);
          try {
            const submitted = await submitAndPollCloudClipRender({
              serverBaseUrl: serverInfo.baseUrl,
              clips: activeClips,
              selectedCar: targetCar,
              customTitle: effTitle,
              customPriceEur: effPriceEur,
              colorGrade: effColorGrade,
              voiceConfig: effVoiceCfg,
              voiceoverText: effVoiceover,
              shotPlan: effShotPlan,
              socialCaption: effCaption,
              hashtags: effHashtags,
              carSoundFile,
              carSoundConfig: effCarSoundCfg,
              backgroundAudioConfig: effBgAudioCfg,
              brandingEnabled: effBranding,
              zoneIndicatorEnabled: effZoneInd,
              subtitlesEnabled: effSubtitles,
              outroEnabled: effOutro,
              speedRampsEnabled: effSpeedRamps,
              proEdit: effProEdit,
              targetFps: effTargetFps,
              settings,
              abortSignal: abortCtrl.signal,
              onCloudJobDetached: async (cloudJobId, serverBaseUrl) => {
                setIsServerDetachedRender(true);
                const gpuLabel = serverInfo.gpuAccelerated
                  ? `⚡ ${serverInfo.gpuName || "Colab NVIDIA GPU"} рендира на ${effTargetFps} FPS`
                  : `☁️ Облачният сървър рендира на ${effTargetFps} FPS`;
                await updatePendingRenderCheckpointProgress(
                  "clip_director",
                  20,
                  `${gpuLabel} (работи и при затворен Safari)...`,
                  { resetAttempts: true, cloudJobId, cloudServerUrl: serverBaseUrl },
                );
              },
              onProgress: (pct, stage) => {
                keepAlive.updateProgress(pct, stage, effTitle);
                emitProgressBanner(pct, stage, true);
              },
            });
            res = submitted.result;
            serverCompletedJob = {
              ...submitted.job,
              fps: submitted.job.fps || effTargetFps,
              cloudProvider: serverInfo.gpuAccelerated ? "colab_gpu" : "node_server",
            };
          } catch (cloudSubmitErr: any) {
            if (cloudSubmitErr?.message === "RENDER_ABORTED") throw cloudSubmitErr;
            console.warn(
              "[clip-director] GPU/Node cloud server render unavailable, checking 24/7 GitHub Cloud:",
              cloudSubmitErr,
            );
            setIsServerDetachedRender(false);
          }
        }
      }

      // Path B2: Priority 2 — 24/7 Always-On GitHub Actions Cloud Render Server (continues even when Safari & iPhone are OFF!)
      if (!res && isGitHub24x7CloudRenderConfigured(settings) && activeIncluded.length > 0) {
        try {
          const submittedGh = await submitAndPollGitHubCloudClipRender({
            clips: activeClips,
            selectedCar: targetCar,
            customTitle: effTitle,
            customPriceEur: effPriceEur,
            colorGrade: effColorGrade,
            voiceConfig: effVoiceCfg,
            voiceoverText: effVoiceover,
            shotPlan: effShotPlan,
            socialCaption: effCaption,
            hashtags: effHashtags,
            carSoundFile,
            carSoundConfig: effCarSoundCfg,
            backgroundAudioConfig: effBgAudioCfg,
            brandingEnabled: effBranding,
            zoneIndicatorEnabled: effZoneInd,
            subtitlesEnabled: effSubtitles,
            outroEnabled: effOutro,
            speedRampsEnabled: effSpeedRamps,
            proEdit: effProEdit,
            targetFps: effTargetFps,
            settings,
            abortSignal: abortCtrl.signal,
            onCloudJobDetached: async (cloudJobId, repoRef) => {
              detachedCloudStillRunning = true;
              setIsServerDetachedRender(true);
              await updatePendingRenderCheckpointProgress(
                "clip_director",
                20,
                `☁️ 24/7 Облачният сървър рендира на ${effTargetFps} FPS (можете да затворите Safari или да изключите iPhone)...`,
                { resetAttempts: true, cloudJobId, cloudServerUrl: repoRef },
              );
            },
            onProgress: (pct, stage) => {
              keepAlive.updateProgress(pct, stage, effTitle);
              emitProgressBanner(pct, stage, true);
            },
          });
          res = submittedGh.result;
          serverCompletedJob = {
            ...submittedGh.job,
            fps: submittedGh.job.fps || effTargetFps,
            cloudProvider: "github_actions",
          };
          detachedCloudStillRunning = false;
        } catch (ghCloudErr: any) {
          if (ghCloudErr?.message === "RENDER_ABORTED") throw ghCloudErr;
          if (String(ghCloudErr?.message || "").includes("завърши с грешка")) {
            detachedCloudStillRunning = false;
          }
          if (detachedCloudStillRunning) {
            // Job is already running 24/7 in GitHub Cloud — preserve checkpoint so reopening Safari auto-downloads it!
            throw ghCloudErr;
          }
          console.warn(
            "[clip-director] 24/7 GitHub Cloud unavailable before dispatch, falling back to local 60 FPS WebCodecs:",
            ghCloudErr,
          );
          setIsServerDetachedRender(false);
        }
      }

      // Path C: Priority 3 — Fixed Local Hardware-Accelerated 60 FPS WebCodecs Engine + Background Keep-Alive/PiP!
      if (!res) {
        if (!effTimeline) {
          throw new Error("Липсват видео клипове за довършване на рендирането.");
        }
        const staticBundle = targetCar
          ? await loadStaticCarBundle(targetCar.id).catch(() => null)
          : null;
        res = await renderUnifiedClipVideo({
          clips: activeClips,
          timeline: effTimeline,
          selectedCar: targetCar,
          customTitle: effTitle,
          customPriceEur: effPriceEur,
          colorGrade: effColorGrade,
          voiceConfig: effVoiceCfg,
          voiceoverText: effVoiceover,
          shotPlan: effShotPlan,
          carSoundConfig: effCarSoundCfg,
          carSoundRawBuffer: effCarSoundBuf || null,
          brandingEnabled: effBranding,
          zoneIndicatorEnabled: effZoneInd,
          subtitlesEnabled: effSubtitles,
          outroEnabled: effOutro,
          speedRampsEnabled: effSpeedRamps,
          proEdit: effProEdit,
          targetFps: effTargetFps,
          backgroundAudioConfig: effBgAudioCfg,
          halalSfxEnabled: effBgAudioCfg.sfxEnabled,
          dealerPhone: settings.branding.phone,
          dealerAddress: settings.branding.cityAndAddress,
          photoStudioTtsEngine: settings.ttsEngine,
          googleCloudApiKey: settings.googleCloudTtsApiKey,
          googleCloudVoiceName: settings.googleCloudVoiceName,
          geminiApiKey: settings.geminiApiKey,
          geminiVoiceName: settings.geminiVoiceName,
          elevenLabsApiKey: settings.elevenLabsApiKey,
          elevenLabsVoiceId: settings.elevenLabsVoiceId,
          prebundledTtsMap: staticBundle?.tts,
          checkpointId: activeCheckpointId,
          keepAliveSession: keepAlive,
          abortSignal: abortCtrl.signal,
          onBeforeVideoEncode: () => {
            sharedGraderRef.current?.dispose();
            sharedGraderRef.current = null;
          },
          onSegmentCheckpointed: (pct, stage) => {
            lastCpUpdateAt = Date.now();
            void updatePendingRenderCheckpointProgress("clip_director", pct, stage, {
              resetAttempts: true,
            });
          },
          onProgress: (pct, stage) => {
            emitProgressBanner(pct, stage, false);
            const now = Date.now();
            if (now - lastCpUpdateAt > 1800) {
              lastCpUpdateAt = now;
              void updatePendingRenderCheckpointProgress("clip_director", pct, stage);
            }
          },
        });
      }

      const fullCaption = `${effCaption}\n\n${effHashtags.join(" ")}`.trim() || effTitle;
      const priceText =
        targetCar?.priceText ||
        (effPriceEur > 0
          ? `${effPriceEur.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ")} €`
          : "");
      const jobId =
        serverCompletedJob?.id || `clip_job_${targetCar?.id || "custom"}_${Date.now()}`;
      const nowTs = Date.now();
      const jobRecord: RenderedVideoJob = serverCompletedJob || {
        id: jobId,
        carId: targetCar?.id || "custom_clips",
        carTitle: effTitle,
        carPriceText: priceText,
        carSignature: targetCar?.carSignature || `sig_clip_${nowTs}`,
        sourceUrl: targetCar?.sourceUrl || "https://isautovarna.mobile.bg",
        aspectRatio: "9:16",
        framingMode: "cinema_stage",
        fps: res.fps || effTargetFps,
        ttsEngineUsed: `${res.ttsLabel} • ${res.clipsRenderedCount} клипа`,
        status: "completed",
        progress: 100,
        stageMessage: "Готово!",
        segments: [],
        wordTimings: [],
        durationSec: Number(res.durationSec.toFixed(2)),
        videoMimeType: res.ext === "webm" ? "video/webm" : "video/mp4",
        caption: fullCaption,
        createdAt: nowTs,
        completedAt: nowTs,
        isAutopilot: false,
      };

      const posterFallback =
        activeClips.find((c) => c.included)?.thumbDataUrl || activePreviewClip?.thumbDataUrl;
      const hydrated = await saveRenderedVideoToVault({
        source: "clip_director",
        job: jobRecord,
        videoBlob: res.blob,
        coverBlob: res.coverBlob || null,
        posterDataUrl: posterFallback,
        ext: res.ext,
        clipsRenderedCount: res.clipsRenderedCount,
        hadHumanSpeech: res.hadHumanSpeech,
        hadCarSound: res.hadCarSound,
        hashtags: effHashtags,
      });
      await clearPendingRenderCheckpoint("clip_director");
      await studioApi.recordClientJob(hydrated.job).catch(() => {});

      // Replace transient URL with vault-managed URL so it stays valid across tabs
      if (res.url && res.url !== hydrated.videoUrl && res.url.startsWith("blob:")) {
        try {
          URL.revokeObjectURL(res.url);
        } catch {}
      }
      if (res.coverUrl && res.coverUrl !== hydrated.coverUrl && res.coverUrl.startsWith("blob:")) {
        try {
          URL.revokeObjectURL(res.coverUrl);
        } catch {}
      }

      setRenderResult({
        ...res,
        fps: res.fps || effTargetFps,
        jobId: hydrated.id,
        blob: hydrated.videoBlob,
        coverBlob: hydrated.coverBlob || res.coverBlob,
        url: hydrated.videoUrl,
        coverUrl: hydrated.coverUrl || posterFallback,
      });
      onJobCompleted?.(hydrated.job);
    } catch (err: any) {
      if (renderAbortRef.current === abortCtrl && err?.message !== "RENDER_ABORTED") {
        if (!detachedCloudStillRunning) {
          await clearPendingRenderCheckpoint("clip_director");
          setRenderError(err?.message || "Възникна грешка при рендирането на видеото.");
        } else {
          setRenderError(
            "☁️ Рендирането продължава в 24/7 Облака! При следващо отваряне на сайта готовото 60 FPS видео ще се изтегли автоматично.",
          );
        }
      }
    } finally {
      keepAlive.release();
      if (activeKeepAliveRef.current === keepAlive) {
        activeKeepAliveRef.current = null;
      }
      if (renderAbortRef.current === abortCtrl) {
        setPipActive(false);
        setPipSupported(false);
        setIsServerDetachedRender(false);
        renderAbortRef.current = null;
        setRendering(false);
        setIsAutoResumedRender(false);
        onRenderProgressNotify?.(null);
      }
    }
  };

  // Execute full 1080x1920 Unified Studio Render — unlock iOS background keep-alive & Clip 1 video decoder SYNCHRONOUSLY inside user tap!
  const handleStartRender = async () => {
    primeFirstClipVideoDecoderForRender(clips, timeline);
    const preUnlockedKeepAlive = startIosBackgroundRenderKeepAlive(
      customTitle || selectedCar?.title || "IS AUTO Варна",
    );
    await runClipRenderWithPersistence({ preUnlockedKeepAlive });
  };

  // Trigger automatic resume once clips + checkpoint are hydrated on browser reopen
  useEffect(() => {
    if (!pendingAutoResumePayload) return;
    const payload = pendingAutoResumePayload;
    setPendingAutoResumePayload(null);
    void runClipRenderWithPersistence({
      isAutoResume: true,
      checkpoint: payload.checkpoint,
      clips: payload.clips,
      carSoundRawBuffer: payload.carSoundRawBuffer,
    });
  }, [pendingAutoResumePayload]);

  const handleCopyCaption = async () => {
    const fullText = `${socialCaption}\n\n${hashtags.join(" ")}`.trim();
    try {
      await navigator.clipboard.writeText(fullText);
      setCopiedCaption(true);
      window.setTimeout(() => setCopiedCaption(false), 2000);
    } catch {}
  };

  const selectedCarQuote = useMemo(() => {
    if (selectedCar) return calculateCarLeasingQuote(selectedCar);
    if (customPriceEur > 0) {
      return calculateCarLeasingQuote({
        priceEur: customPriceEur,
        priceText: `${customPriceEur} €`,
      });
    }
    return null;
  }, [selectedCar, customPriceEur]);

  const selectedCarHero =
    selectedCar?.photos.find((p) => p.zone === "exterior" && !p.excluded) || selectedCar?.photos[0];

  if (uiMode === "capcut") {
    const trimModalClip =
      capCutTrimClipIdx !== null
        ? clips.find((c) => c.clipIndex === capCutTrimClipIdx) || null
        : null;
    return (
      <div id="inline-clip-director-anchor" className="clip-director-root">
        <input
          ref={capCutClipsInputRef}
          type="file"
          multiple
          style={{ display: "none" }}
          onChange={(e) => {
            handleAddClips(e.target.files);
            e.target.value = "";
          }}
        />
        <input
          ref={capCutEngineInputRef}
          type="file"
          style={{ display: "none" }}
          onChange={(e) => {
            handleEnqueueCarSound(e.target.files?.[0] || null);
            e.target.value = "";
          }}
        />

        {manualResumeCheckpoint && !rendering && (
          <div
            className="alert-banner info"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 8,
              fontSize: 12.5,
              padding: "9px 12px",
              marginBottom: 8,
            }}
          >
            <div>
              <strong>Открито е незавършено видео при затваряне на браузъра</strong> (
              {manualResumeCheckpoint.customTitle || "IS AUTO Варна"})
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  primeFirstClipVideoDecoderForRender(clips, timeline);
                  const preUnlockedKeepAlive = startIosBackgroundRenderKeepAlive(
                    manualResumeCheckpoint.customTitle ||
                      customTitle ||
                      selectedCar?.title ||
                      "IS AUTO Варна",
                  );
                  void runClipRenderWithPersistence({
                    isAutoResume: true,
                    checkpoint: manualResumeCheckpoint,
                    clips,
                    carSoundRawBuffer,
                    preUnlockedKeepAlive,
                  });
                }}
              >
                <Play size={13} /> Довърши видеото
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void handleCancelRender()}
              >
                Откажи
              </button>
            </div>
          </div>
        )}

        <ClipCapCutStudio
          selectedCar={selectedCar}
          inventory={inventory}
          customTitle={customTitle}
          customPriceEur={customPriceEur}
          clips={clips}
          timeline={timeline}
          shotPlan={shotPlan}
          isShotPlanActive={isShotPlanActive}
          colorGrade={colorGrade}
          voiceConfig={voiceConfig}
          voiceoverText={voiceoverText}
          voiceAuditionState={voiceAuditionState}
          generatingAiScript={generatingAiScript}
          carSoundConfig={carSoundConfig}
          carSoundRawBuffer={carSoundRawBuffer}
          carSoundLoading={carSoundLoading}
          carSoundNotice={carSoundNotice}
          auditionState={auditionState}
          proEdit={proEdit}
          speedRampsEnabled={speedRampsEnabled}
          brandingEnabled={brandingEnabled}
          zoneIndicatorEnabled={zoneIndicatorEnabled}
          subtitlesEnabled={subtitlesEnabled}
          outroEnabled={outroEnabled}
          targetFps={targetFps}
          smartTrimBusy={smartTrimBusy}
          matchingCar={matchingCar}
          uploadQueueSnap={uploadQueueSnap}
          rendering={rendering}
          renderPct={renderPct}
          renderStage={renderStage}
          renderError={renderError}
          isServerDetachedRender={isServerDetachedRender}
          pipSupported={pipSupported}
          pipActive={pipActive}
          renderResult={renderResult}
          socialCaption={socialCaption}
          hashtags={hashtags}
          copiedCaption={copiedCaption}
          readyDownloadsCount={readyDownloadsCount}
          embeddedInInventory={embeddedInInventory}
          onCollapseInline={onCollapseInline}
          onSwitchToClassic={() => setUiMode("classic")}
          onSelectCar={onSelectCar}
          onSetCustomTitle={setCustomTitle}
          onSetCustomPriceEur={setCustomPriceEur}
          onAutoIdentifyCar={() => void handleAutoIdentifyCarAndInterior()}
          onPickClips={() => capCutClipsInputRef.current?.click()}
          onPickCarSound={() => capCutEngineInputRef.current?.click()}
          onSmartAutoTrimAll={() => void handleSmartAutoTrimAllClips()}
          onSortExteriorToInterior={handleSortExteriorToInterior}
          onClearAllClips={handleClearAllClips}
          onToggleClipInclude={(clip) => updateClip(clip.clipIndex, { included: !clip.included })}
          onToggleClipZone={handleToggleClipZone}
          onChangeClipShotTag={handleChangeClipShotTag}
          onMoveClip={moveClip}
          onReorderClip={reorderClip}
          onTrimClip={handleDirectTimelineTrimClip}
          onSplitClipAtTime={splitClipAtSourceTime}
          onDuplicateClip={duplicateClip}
          onUpdateClipGradeOverride={handleUpdateClipGradeOverride}
          onApplyClipGradeToAll={handleApplyClipGradeToAll}
          onUpdateClipManualCrop={handleUpdateClipManualCrop}
          canUndo={clipUndoStackRef.current.length > 0}
          canRedo={clipRedoStackRef.current.length > 0}
          onUndo={handleUndoClipTimeline}
          onRedo={handleRedoClipTimeline}
          onRemoveClip={removeClip}
          onChangeClipSpeed={handleClipSpeedChange}
          onOpenClipTrim={(clipIdx) => setCapCutTrimClipIdx(clipIdx)}
          onUseClipAsCarSound={(clip) => void handleUseClipAsCarSound(clip)}
          onOpenFullPlayer={() => setFullPlayerOpen(true)}
          onBuildShotPlan={handleBuildShotPlan}
          onAlignTextToClips={handleAlignTextToClips}
          onOpenShotTrimModal={(rowIdx) => setShotTrimModalRowIdx(rowIdx)}
          onSetVoiceConfig={setVoiceConfig}
          onEditVoiceover={applyManualVoiceoverEdit}
          onGenerateAiScript={() => void handleGenerateAiVoiceoverScript()}
          onAuditionVoice={() => void handleAuditionNarratorVoice()}
          onSetCarSoundConfig={setCarSoundConfig}
          onAuditionCarSound={(m) => void handleAuditionCarSound(m)}
          onSetColorGrade={setColorGrade}
          onSetProEdit={setProEdit}
          onSetSpeedRampsEnabled={setSpeedRampsEnabled}
          onSetBrandingEnabled={setBrandingEnabled}
          onSetZoneIndicatorEnabled={setZoneIndicatorEnabled}
          onSetSubtitlesEnabled={setSubtitlesEnabled}
          onSetOutroEnabled={setOutroEnabled}
          onSetTargetFps={setTargetFps}
          onToggleUploadPip={() => void handleToggleUploadPip()}
          onCancelUpload={() => void handleCancelClipUpload()}
          onStartRender={() => void handleStartRender()}
          onCancelRender={() => void handleCancelRender()}
          onToggleBackgroundPip={() => void handleToggleBackgroundPip()}
          onResetStudio={() => void handleResetEntireClipStudio()}
          onClearAllDownloads={() => void handleCancelAllDownloadsFromClipStudio()}
          onDeleteRenderedVideo={() => void handleDeleteCurrentRenderedVideo()}
          onCopyCaption={() => void handleCopyCaption()}
        />

        {/* Precision Clip Trim Modal opened from CapCut 'Изрежи' */}
        {trimModalClip && (
          <ClipTrimPlayer
            mode="modal"
            clip={trimModalClip}
            colorGrade={colorGrade}
            trimStartSec={trimModalClip.trimStartSec}
            trimEndSec={trimModalClip.trimEndSec}
            isManualLocked={Boolean(trimModalClip.manualTrimLocked)}
            onTrimChange={(nextStart, nextEnd, opts) =>
              handleClipTrimChange(trimModalClip.clipIndex, nextStart, nextEnd, opts)
            }
            onDurationResolved={(realDur) =>
              updateClip(trimModalClip.clipIndex, { duration: realDur })
            }
            onResetAuto={() =>
              updateClip(trimModalClip.clipIndex, {
                manualTrimLocked: false,
                trimStartSec: trimModalClip.optimalStartSec ?? 0,
                trimEndSec: trimModalClip.optimalEndSec ?? trimModalClip.duration,
              })
            }
            speed={trimModalClip.customSpeed}
            onSpeedChange={(nextSpeed) =>
              handleClipSpeedChange(trimModalClip.clipIndex, nextSpeed)
            }
            onOpenFullPlayer={() => {
              setCapCutTrimClipIdx(null);
              setFullPlayerOpen(true);
            }}
            onClose={() => setCapCutTrimClipIdx(null)}
          />
        )}

        {/* Shot Plan Row Trim Modal */}
        {shotTrimModalRowIdx !== null &&
          shotPlan &&
          shotPlan[shotTrimModalRowIdx] &&
          (() => {
            const modalRow = shotPlan[shotTrimModalRowIdx];
            const isModalEngineIntro = isEngineIntroRow(modalRow);
            const modalClip = clips.find((c) => c.clipId === modalRow.clipIds[0]);
            if (!modalClip) return null;
            const hasRowTrim =
              typeof modalRow.trimStartSec === "number" &&
              typeof modalRow.trimEndSec === "number" &&
              modalRow.trimEndSec > modalRow.trimStartSec + 0.25;
            const cachedModalNar = isModalEngineIntro
              ? null
              : playerNarrationCacheRef.current?.bundle;
            const cachedModalWin = cachedModalNar
              ? resolveShotRowNarrationWindow(
                  shotPlan,
                  shotTrimModalRowIdx,
                  cachedModalNar.durationSec,
                  cachedModalNar.wordTimings,
                )
              : null;
            const estDur = isModalEngineIntro
              ? Math.max(
                  0.5,
                  calcEffectiveEngineIntroDurationSec(carSoundConfig) ||
                    modalRow.engineSoundDurationSec ||
                    4.5,
                )
              : cachedModalWin
                ? Math.max(
                    0.3,
                    Math.round((cachedModalWin.endSec - cachedModalWin.startSec) * 100) / 100,
                  )
                : Math.max(0.5, estimateRowSpeechDurationSec(modalRow.text));
            const modalEffectiveSpeed =
              typeof modalRow.speed === "number" && Number.isFinite(modalRow.speed)
                ? modalRow.speed
                : !isModalEngineIntro &&
                    typeof modalClip.customSpeed === "number" &&
                    Number.isFinite(modalClip.customSpeed)
                  ? modalClip.customSpeed
                  : 1.0;
            const liveModalSeg = !hasRowTrim
              ? findLiveSegmentForShotRow(timeline.segments, shotPlan, shotTrimModalRowIdx)
              : null;
            const modalSpeechDefault =
              !hasRowTrim && !liveModalSeg
                ? computeSpeechMatchedTrimWindow({
                    clipDurationSec: modalClip.duration,
                    speechDurationSec: estDur,
                    speed: modalEffectiveSpeed,
                    anchorCenterSec:
                      modalRow.autoTrimStartSec != null && modalRow.autoTrimEndSec != null
                        ? (modalRow.autoTrimStartSec + modalRow.autoTrimEndSec) / 2
                        : modalClip.optimalStartSec != null && modalClip.optimalEndSec != null
                          ? (modalClip.optimalStartSec + modalClip.optimalEndSec) / 2
                          : undefined,
                  })
                : null;
            const initialStart = hasRowTrim
              ? modalRow.trimStartSec!
              : !isModalEngineIntro && modalClip.manualTrimLocked
                ? modalClip.trimStartSec
                : (liveModalSeg?.startSec ??
                    modalSpeechDefault?.startSec ??
                    modalRow.autoTrimStartSec ??
                    modalClip.trimStartSec);
            const initialEnd = hasRowTrim
              ? modalRow.trimEndSec!
              : !isModalEngineIntro && modalClip.manualTrimLocked
                ? modalClip.trimEndSec
                : (liveModalSeg?.endSec ??
                    modalSpeechDefault?.endSec ??
                    modalRow.autoTrimEndSec ??
                    modalClip.trimEndSec);
            const prevRowIdx = findAdjacentPlayableShotRow(shotTrimModalRowIdx, -1);
            const nextRowIdx = findAdjacentPlayableShotRow(shotTrimModalRowIdx, 1);
            return (
              <ClipTrimPlayer
                mode="modal"
                clip={modalClip}
                colorGrade={colorGrade}
                trimStartSec={initialStart}
                trimEndSec={initialEnd}
                isManualLocked={
                  hasRowTrim || (!isModalEngineIntro && Boolean(modalClip.manualTrimLocked))
                }
                onTrimChange={(nextStart, nextEnd, opts) =>
                  handleShotPlanRowTrimChange(shotTrimModalRowIdx, nextStart, nextEnd, opts)
                }
                onDurationResolved={(realDur) =>
                  updateClip(modalClip.clipIndex, { duration: realDur })
                }
                onResetAuto={() => handleShotPlanClearRowTrim(shotTrimModalRowIdx)}
                speed={modalRow.speed}
                autoSpeed={
                  isModalEngineIntro
                    ? modalRow.autoSpeed
                    : (modalRow.autoSpeed ?? modalClip.customSpeed)
                }
                onSpeedChange={(nextSpeed) =>
                  handleShotPlanRowSpeedChange(shotTrimModalRowIdx, nextSpeed)
                }
                shotContext={{
                  rowNumber: shotTrimModalRowIdx + 1,
                  narrationText: isModalEngineIntro ? "" : modalRow.text,
                  estimatedDurationSec: estDur,
                  isEngineIntro: isModalEngineIntro,
                }}
                shotNavigation={{
                  currentIndex: shotTrimModalRowIdx,
                  totalCount: shotPlan.length,
                  hasPrev: prevRowIdx !== null,
                  hasNext: nextRowIdx !== null,
                  onPrev: () => {
                    if (prevRowIdx !== null) setShotTrimModalRowIdx(prevRowIdx);
                  },
                  onNext: () => {
                    if (nextRowIdx !== null) setShotTrimModalRowIdx(nextRowIdx);
                  },
                }}
                onLoadShotNarration={
                  isModalEngineIntro
                    ? carSoundRawBuffer || modalClip.hasAudioTrack
                      ? loadEngineIntroAudioSlice
                      : undefined
                    : () => loadShotNarrationSlice(shotPlan, shotTrimModalRowIdx)
                }
                onOpenFullPlayer={() => {
                  setShotTrimModalRowIdx(null);
                  setFullPlayerOpen(true);
                }}
                onClose={() => setShotTrimModalRowIdx(null)}
              />
            );
          })()}

        {/* Full Synchronized Preview Player Modal */}
        {fullPlayerOpen && includedClipsCount > 0 && timeline.segments.length > 0 && (
          <FullTimelinePreviewPlayer
            timeline={timeline}
            clips={clips}
            shotPlan={isShotPlanActive ? shotPlan : null}
            colorGrade={colorGrade}
            voiceConfig={voiceConfig}
            voiceoverText={voiceoverText}
            carSoundConfig={carSoundConfig}
            carSoundRawBuffer={carSoundRawBuffer}
            outroEnabled={outroEnabled}
            customTitle={customTitle}
            customPriceEur={customPriceEur}
            selectedCar={selectedCar}
            zoneIndicatorEnabled={zoneIndicatorEnabled}
            subtitlesEnabled={subtitlesEnabled}
            brandingEnabled={brandingEnabled}
            proEdit={proEdit}
            onUpdateProEdit={setProEdit}
            initialNarrationBundle={activeSyncedNarrationBundle}
            onLoadFullNarration={loadFullNarrationForPlayer}
            onEditShotRow={(rowIdx) => {
              if (shotPlan && shotPlan[rowIdx]) {
                setFullPlayerOpen(false);
                setShotTrimModalRowIdx(rowIdx);
              }
            }}
            onEditClip={(clipIdx) => {
              setFullPlayerOpen(false);
              setCapCutTrimClipIdx(clipIdx);
            }}
            onClose={() => setFullPlayerOpen(false)}
          />
        )}
      </div>
    );
  }

  return (
    <div id="inline-clip-director-anchor" className="clip-director-root">
      <CapCutClassicBanner
        studioName="Видео клипове"
        onSwitchToCapCut={() => setUiMode("capcut")}
      />
      {/* Top Unified Context Strip */}
      <div className="panel clip-hero-bar">
        <div className="clip-hero-left">
          <div>
            <h2 style={{ margin: 0, fontSize: 18, display: "flex", alignItems: "center", gap: 8 }}>
              <Film size={19} style={{ color: "var(--brand-crimson)" }} />
              Вграден Видео & Клип Рендер — Всички Клипове • Екстериор & Интериор AI • Глас • Звук на Колата • Pro Color Grading
            </h2>
            <p style={{ margin: "2px 0 0", fontSize: 12.5, color: "var(--text-secondary)" }}>
              {embeddedInInventory
                ? `Вграден директно на една и съща страница с всички ${inventory.length} обяви по-долу — избери кола от картите долу или качи клипове тук.`
                : `Обединен рендер на IS AUTO Варна — автоматично разпознава външните кадри и интериора във всяко видео.`}
            </p>
          </div>
        </div>
        <div className="clip-hero-badges">
          <span className="spec-chip" style={{ color: "var(--status-emerald)", fontWeight: 700 }}>
            <CheckCircle2 size={13} /> {includedClipsCount}/{clips.length} клипа
          </span>
          {exteriorClipsCount > 0 && (
            <span className="spec-chip" style={{ color: "var(--brand-crimson)", fontWeight: 700 }}>
              <Sun size={13} /> {exteriorClipsCount} Екстериор
            </span>
          )}
          {interiorClipsCount > 0 && (
            <span className="spec-chip" style={{ color: "var(--status-sky)", fontWeight: 700 }}>
              🛋️ {interiorClipsCount} Интериор
            </span>
          )}
          {voiceConfig.mode === "tts_only" ? (
            <span className="spec-chip" style={{ color: "var(--status-sky)", fontWeight: 700 }}>
              <Volume2 size={13} /> Само Премиум TTS
            </span>
          ) : (
            speechClipCount > 0 && (
              <span className="spec-chip" style={{ color: "var(--status-emerald)", fontWeight: 700 }}>
                <Mic size={13} /> {speechClipCount} с говор
              </span>
            )
          )}
          {carSoundConfig.enabled && carSoundRawBuffer && (
            <span className="spec-chip" style={{ color: "var(--status-amber)", fontWeight: 700 }}>
              <Gauge size={13} /> Звук двигател FX
            </span>
          )}
          <button
            id="btn-reset-clip-studio-top"
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void handleResetEntireClipStudio()}
            title="Анулира текущия рендер/анализ и изчиства качените клипове, звука на двигателя и кеша на Видео Студиото"
          >
            <RotateCcw size={13} /> Анулирай Студиото
          </button>
          {(Boolean(renderResult) || readyDownloadsCount > 0 || rendering) && (
            <button
              id="btn-clear-downloads-top"
              type="button"
              className="btn btn-ghost btn-sm"
              style={{
                borderColor: "rgba(239, 68, 68, 0.5)",
                color: "#fca5a5",
              }}
              onClick={() => void handleCancelAllDownloadsFromClipStudio()}
              title="Анулира и изтрива всички запазени готови видеа и изтегляния от устройството"
            >
              <Trash2 size={13} /> Анулирай Изтеглянията
              {readyDownloadsCount > 0 ? ` (${readyDownloadsCount})` : ""}
            </button>
          )}
          {embeddedInInventory && onCollapseInline && (
            <button
              id="btn-collapse-inline-renderer"
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onCollapseInline}
              title="Свий панела за рендер (качените клипове се запазват)"
            >
              <ChevronUp size={15} /> Свий панела
            </button>
          )}
        </div>
      </div>

      {renderError && <div className="alert-banner error">{renderError}</div>}
      {carSoundNotice && <div className="alert-banner success">{carSoundNotice}</div>}

      <div className="clip-director-grid">
        {/* LEFT COLUMN: Workflow Controls */}
        <div className="clip-director-main">
          {/* 1. CAR LISTING PICKER & AUTO-MATCHER (Unified with Обявите!) */}
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2>1. Кола от обявите на IS AUTO Варна</h2>
                <p>
                  Избери директно от обявите{embeddedInInventory ? " по-долу на страницата" : ""} или
                  разпознай автоматично колата и интериора от качените видеа
                </p>
              </div>
              <button
                id="btn-auto-find-car"
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={matchingCar || clips.length === 0}
                onClick={() => void handleAutoIdentifyCarAndInterior()}
                title="Разпознава колата от обявите, външните клипове и детайлите в интериора"
              >
                <Wand2 size={14} />
                {matchingCar ? "AI анализира..." : "AI Разпознай Кола & Интериор"}
              </button>
            </div>

            <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="listing-search-wrap">
                <div className="search-input-box">
                  <Search size={15} style={{ color: "var(--text-muted)" }} />
                  <input
                    id="clip-listing-search"
                    type="text"
                    className="form-input"
                    style={{ border: "none", background: "transparent", padding: "6px 4px" }}
                    placeholder={`Търси кола сред ${inventory.length} обяви (напр. Mercedes EQS, BMW X5, Porsche, 2022)...`}
                    value={listingSearch}
                    onFocus={() => setShowListingDropdown(true)}
                    onChange={(e) => {
                      setListingSearch(e.target.value);
                      setShowListingDropdown(true);
                    }}
                  />
                  {listingSearch && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setListingSearch("")}
                    >
                      ✕
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setShowListingDropdown((v) => !v)}
                  >
                    {showListingDropdown ? "Скрий списъка" : "Покажи обявите"}
                  </button>
                </div>

                {showListingDropdown && (
                  <div className="listing-dropdown-panel">
                    {filteredListings.length === 0 ? (
                      <div style={{ padding: 14, color: "var(--text-muted)", fontSize: 13 }}>
                        Няма намерени обяви за „{listingSearch}“.
                      </div>
                    ) : (
                      filteredListings.map((car) => {
                        const thumb =
                          car.photos.find((p) => p.zone === "exterior" && !p.excluded) ||
                          car.photos[0];
                        const isSelected = selectedCar?.id === car.id;
                        return (
                          <button
                            key={car.id}
                            type="button"
                            className={`listing-option-row ${isSelected ? "selected" : ""}`}
                            onClick={() => {
                              onSelectCar(car);
                              setShowListingDropdown(false);
                              setListingSearch("");
                            }}
                          >
                            {thumb && (
                              <img
                                src={thumb.localPreviewUrl || thumb.url}
                                alt=""
                                className="listing-option-thumb"
                              />
                            )}
                            <div className="listing-option-info">
                              <div className="listing-option-title">{car.title}</div>
                              <div className="listing-option-meta">
                                {car.specs.year > 0 ? `${car.specs.year} г.` : ""}{" "}
                                {car.specs.powerHp > 0 ? `• ${car.specs.powerHp} к.с.` : ""}{" "}
                                {car.specs.fuel ? `• ${car.specs.fuel}` : ""}
                              </div>
                            </div>
                            <span className="listing-option-price">{car.priceText}</span>
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {autoMatchStatus && (
                <div className="alert-banner info" style={{ padding: "8px 12px", fontSize: 12.5 }}>
                  <span>{autoMatchStatus}</span>
                </div>
              )}
              {autoMatches.length > 0 && (
                <div className="auto-match-strip">
                  {autoMatches.slice(0, 4).map((m) => (
                    <button
                      key={m.carId}
                      type="button"
                      className={`match-pill ${selectedCar?.id === m.carId ? "active" : ""}`}
                      onClick={() => {
                        const car = inventory.find((c) => c.id === m.carId);
                        if (car) onSelectCar(car);
                      }}
                    >
                      <Car size={13} />
                      <span>{m.title.slice(0, 36)}</span>
                      <strong>{m.priceText}</strong>
                      <span className="match-score">{m.score}%</span>
                    </button>
                  ))}
                </div>
              )}

              {selectedCar ? (
                <div className="selected-car-banner">
                  {selectedCarHero && (
                    <img
                      src={selectedCarHero.localPreviewUrl || selectedCarHero.url}
                      alt={selectedCar.title}
                      className="selected-car-thumb"
                    />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 4 }}>
                      {selectedCar.title}
                    </div>
                    <div className="specs-row">
                      {selectedCarQuote?.hasPrice && (
                        <span
                          className="spec-chip"
                          style={{ background: "var(--brand-crimson)", color: "#fff", fontWeight: 700 }}
                        >
                          {selectedCarQuote.priceBadgeText}
                        </span>
                      )}
                      {selectedCarQuote?.hasPrice && (
                        <span className="spec-chip" style={{ color: "var(--status-amber)" }}>
                          20%: {selectedCarQuote.downPaymentValueText} • ~{selectedCarQuote.monthlyValueText}
                        </span>
                      )}
                      {selectedCar.specs.year > 0 && (
                        <span className="spec-chip">{selectedCar.specs.year} г.</span>
                      )}
                      {selectedCar.specs.powerHp > 0 && (
                        <span className="spec-chip">{selectedCar.specs.powerHp} к.с.</span>
                      )}
                      {selectedCar.specs.fuel && (
                        <span className="spec-chip">{selectedCar.specs.fuel}</span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => onSelectCar(null)}
                    title="Премахни обвързаната обява"
                  >
                    Свободен режим
                  </button>
                </div>
              ) : (
                <div className="two-col-form">
                  <label className="form-field">
                    <span>Заглавие върху видеото (по избор)</span>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="напр. BMW X5 30d M-Pack 2022"
                      value={customTitle}
                      onChange={(e) => setCustomTitle(e.target.value)}
                    />
                  </label>
                  <label className="form-field">
                    <span>Цена в € (за лизинг етикет)</span>
                    <input
                      type="number"
                      className="form-input"
                      placeholder="49900"
                      value={customPriceEur || ""}
                      onChange={(e) => setCustomPriceEur(Number(e.target.value) || 0)}
                    />
                  </label>
                </div>
              )}
            </div>
          </section>

          {/* 2. ALL VIDEO CLIPS + EXTERIOR & INTERIOR VISION RECOGNITION */}
          <section className="panel">
            <div className="panel-header" style={{ flexWrap: "wrap", gap: 10 }}>
              <div>
                <h2>2. Всички видео клипове — Разпознаване на Видеа & Интериор (100% в рендера)</h2>
                <p>
                  Автоматично разпознава Външни кадри (Екстериор), Интериор (волан, табло, мултимедия, седалки), говор и звук на двигателя (MPEG-4 / M4A / MP3 / WAV)
                </p>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                {clips.length > 0 && (
                  <button
                    id="btn-clear-all-clips"
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={handleClearAllClips}
                    title="Изчисти качените клипове за нов проект"
                  >
                    <Trash2 size={14} /> Изчисти ({clips.length})
                  </button>
                )}
                {clips.length > 0 && (
                  <button
                    id="btn-smart-trim-all-clips"
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={smartTrimBusy}
                    onClick={() => void handleSmartAutoTrimAllClips()}
                    title="Анализира остротата, стабилността и позицията на колата във всеки клип и изрязва най-добрите моменти без треперене"
                  >
                    <Scissors size={14} />{" "}
                    {smartTrimBusy ? "Изрязвам..." : "Авто-изрежи най-добрите моменти"}
                  </button>
                )}
                {clips.length >= 2 && (
                  <button
                    id="btn-sort-ext-to-int"
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleSortExteriorToInterior}
                    title="Подрежда автоматично първо Външните видеа (Екстериор), после Преходните и след това Интериора (запазва 100% от клиповете)"
                  >
                    <Sparkles size={14} /> Подреди: Екстериор → Интериор
                  </button>
                )}
                <label
                  className="btn btn-secondary btn-sm"
                  style={{
                    cursor: "pointer",
                    borderColor: "var(--status-amber)",
                    color: "var(--status-amber)",
                    fontWeight: 700,
                  }}
                  title="Качи аудио или MPEG-4 файл със звук на двигателя директно от iPhone Downloads / Файлове"
                >
                  <Gauge size={14} /> {carSoundLoading ? "Зареждам звук..." : "Качи звук на двигателя"}
                  <input
                    id="top-car-sound-input"
                    type="file"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      handleEnqueueCarSound(e.target.files?.[0] || null);
                      e.target.value = "";
                    }}
                  />
                </label>
                <label className="btn btn-primary btn-sm" style={{ cursor: "pointer" }}>
                  <Upload size={14} />{" "}
                  {uploadQueueSnap.active ? "Добави още клипове (+)" : "Добави видео клипове"}
                  <input
                    id="clip-files-input"
                    type="file"
                    multiple
                    style={{ display: "none" }}
                    onChange={(e) => {
                      handleAddClips(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>
            </div>

            <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {carSoundNotice && (
                <div className="alert-banner success" style={{ fontSize: 12.5 }}>
                  {carSoundNotice}
                </div>
              )}

              {uploadQueueSnap.active && (
                <div
                  id="clip-background-upload-panel"
                  style={{
                    border: uploadQueueSnap.allStagedOnDisk
                      ? "1px solid hsla(154, 64%, 44%, 0.55)"
                      : "1px solid rgba(56, 189, 248, 0.5)",
                    background: uploadQueueSnap.allStagedOnDisk
                      ? "linear-gradient(135deg, rgba(16, 185, 129, 0.12), rgba(13, 17, 26, 0.94))"
                      : "linear-gradient(135deg, rgba(14, 165, 233, 0.12), rgba(15, 23, 42, 0.94))",
                    borderRadius: 12,
                    padding: "12px 14px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 10,
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: 1 }}>
                      <strong
                        style={{
                          fontSize: 13,
                          color: uploadQueueSnap.allStagedOnDisk
                            ? "var(--status-emerald)"
                            : "var(--status-sky)",
                        }}
                      >
                        {uploadQueueSnap.allStagedOnDisk
                          ? `✅ Всички ${uploadQueueSnap.totalCount} файла са запазени — качването продължава само във фон (${uploadQueueSnap.overallPct}%)`
                          : `💾 Запазвам на устройството (${uploadQueueSnap.stagedOnDiskCount}/${uploadQueueSnap.totalCount}) — ${uploadQueueSnap.overallPct}%`}
                      </strong>
                      <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                        {uploadQueueSnap.allStagedOnDisk
                          ? "Можете спокойно да излезете от сайта, да добавите още клипове или да редактирате настройките. При затваряне на Safari незавършените клипове се довършват сами при следващо отваряне."
                          : "Изчакайте 1–2 сек. файловете да се заключат на устройството — след това можете спокойно да излезете от сайта или да изберете още клипове."}
                      </span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      {uploadQueueSnap.canTogglePip && (
                        <button
                          id="btn-upload-background-pip"
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void handleToggleUploadPip()}
                          title="Отвори малък плаващ прозорец на iPhone, за да не паузира iOS качването докато сте в друго приложение"
                        >
                          <Film size={13} />{" "}
                          {uploadQueueSnap.pipActive ? "Скрий фонов PiP" : "Фонов PiP режим"}
                        </button>
                      )}
                      <button
                        id="btn-cancel-clip-upload"
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{
                          borderColor: "rgba(239, 68, 68, 0.55)",
                          color: "#fecaca",
                        }}
                        onClick={() => void handleCancelClipUpload()}
                        title="Спри текущата фонова опашка за качване"
                      >
                        <Square size={12} /> Спри качването
                      </button>
                    </div>
                  </div>

                  <div className="progress-bar-track">
                    <div
                      className="progress-bar-fill"
                      style={{
                        width: `${Math.max(4, uploadQueueSnap.overallPct)}%`,
                        background: uploadQueueSnap.allStagedOnDisk
                          ? "linear-gradient(90deg, #10b981, #34d399)"
                          : undefined,
                      }}
                    />
                  </div>

                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 6,
                      fontSize: 11.5,
                    }}
                  >
                    {uploadQueueSnap.items.map((item) => {
                      const badge =
                        item.status === "completed"
                          ? "✅ Готов"
                          : item.status === "failed"
                            ? "❌ Грешка"
                            : item.status === "analyzing"
                              ? "🔍 Анализ..."
                              : item.status === "staged"
                                ? "🔒 Запазен"
                                : item.status === "staging"
                                  ? `💾 ${item.stagePct}%`
                                  : "⏳ Опашка";
                      return (
                        <span
                          key={item.queueId}
                          className="spec-chip"
                          style={{
                            borderColor:
                              item.status === "completed"
                                ? "hsla(154, 64%, 44%, 0.45)"
                                : item.status === "analyzing"
                                  ? "rgba(56, 189, 248, 0.55)"
                                  : item.stagedOnDisk
                                    ? "rgba(52, 211, 153, 0.35)"
                                    : undefined,
                            color:
                              item.status === "completed"
                                ? "var(--status-emerald)"
                                : item.status === "failed"
                                  ? "#fca5a5"
                                  : "var(--text-primary)",
                          }}
                          title={`${item.filename} (${item.sizeMb} MB) — ${item.message}`}
                        >
                          {item.filename.slice(0, 22)}
                          {item.filename.length > 22 ? "…" : ""} • {badge}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {!uploadQueueSnap.active && (analyzingMsg || visionBusy) && (
                <div className="alert-banner info" style={{ fontSize: 12.5 }}>
                  <Sparkles size={15} />{" "}
                  {analyzingMsg ||
                    "Gemini HD Vision / SigLIP 2 разпознава кадър по кадър какво се показва..."}
                </div>
              )}

              {clips.length > 0 && (
                <div className="video-zones-summary-bar">
                  <span className="zone-pill exterior">
                    ☀ ВЪНШНИ • ЕКСТЕРИОР ({exteriorClipsCount})
                  </span>
                  <span className="zone-pill interior">
                    🛋️ ВЪТРЕШНИ • ИНТЕРИОР ({interiorClipsCount})
                  </span>
                  {walkaroundClipsCount > 0 && (
                    <span className="spec-chip" style={{ color: "var(--status-amber)", fontWeight: 700 }}>
                      🔄 {walkaroundClipsCount} преход Отвън → Интериор
                    </span>
                  )}
                  {allDetectedInteriorFeatures.length > 0 && (
                    <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                      Разпознат интериор: <strong>{allDetectedInteriorFeatures.join(" • ")}</strong>
                    </span>
                  )}
                </div>
              )}

              {clips.length === 0 ? (
                <label
                  className="clip-dropzone"
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.dataTransfer?.files?.length) {
                      handleAddClips(e.dataTransfer.files);
                    }
                  }}
                >
                  <Upload size={30} style={{ color: "var(--brand-crimson)" }} />
                  <strong>
                    {uploadQueueSnap.active
                      ? "Клиповете се качват във фонов режим — можете да добавите още или да излезете от сайта"
                      : "Пусни всичките си видео клипове и звук на двигателя тук или кликни за избор"}
                  </strong>
                  <span>
                    Поддържа фоново качване без чакане (MP4, MOV, MPEG-4 аудио, M4A, MP3, WAV, iPhone Downloads)
                  </span>
                  <input
                    id="clip-dropzone-input"
                    type="file"
                    multiple
                    style={{ display: "none" }}
                    onChange={(e) => {
                      handleAddClips(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </label>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {activePreviewClip &&
                    (() => {
                      const narratedSlots: Array<{ clipIds: string[]; text: string; speed: number }> = [];
                      if (isShotPlanActive && shotPlan && shotPlan.length > 0) {
                        for (const r of shotPlan) {
                          if (r.text.trim()) {
                            narratedSlots.push({
                              clipIds: [...r.clipIds],
                              text: r.text.trim(),
                              speed: r.autoSpeed ?? 1.0,
                            });
                          }
                        }
                      } else {
                        const slotMap = new Map<number, { clipIds: string[]; text: string; speed: number }>();
                        for (const seg of timeline.segments) {
                          if (seg.narrationSlot !== undefined && seg.narrationText) {
                            let entry = slotMap.get(seg.narrationSlot);
                            if (!entry) {
                              entry = {
                                clipIds: [],
                                text: seg.narrationText.trim(),
                                speed: seg.speed,
                              };
                              slotMap.set(seg.narrationSlot, entry);
                              narratedSlots.push(entry);
                            }
                            if (!entry.clipIds.includes(seg.clipId)) {
                              entry.clipIds.push(seg.clipId);
                            }
                          }
                        }
                      }
                      const matchedSlotIdx = narratedSlots.findIndex((s) =>
                        s.clipIds.includes(activePreviewClip.clipId),
                      );
                      const matchedSlot = matchedSlotIdx >= 0 ? narratedSlots[matchedSlotIdx] : null;
                      const canNarrateDocked =
                        Boolean(matchedSlot) &&
                        voiceConfig.mode !== "human_only" &&
                        voiceConfig.aiVoiceChoice !== "none";
                      const cachedNar = playerNarrationCacheRef.current?.bundle;
                      const cachedWin =
                        canNarrateDocked && cachedNar && matchedSlotIdx >= 0
                          ? resolveShotRowNarrationWindow(
                              narratedSlots,
                              matchedSlotIdx,
                              cachedNar.durationSec,
                              cachedNar.wordTimings,
                            )
                          : null;
                      const rawSlotSpeechDur = cachedWin
                        ? Math.max(0.3, Math.round((cachedWin.endSec - cachedWin.startSec) * 100) / 100)
                        : matchedSlot
                          ? estimateRowSpeechDurationSec(matchedSlot.text)
                          : 0;
                      const dockedSpeechDur =
                        matchedSlot && matchedSlot.clipIds.length > 1
                          ? Math.max(0.3, Math.round((rawSlotSpeechDur / matchedSlot.clipIds.length) * 100) / 100)
                          : rawSlotSpeechDur;
                      const isDockedManualTrim =
                        Boolean(activePreviewClip.manualTrimLocked) ||
                        (activePreviewClip.autoTrimApplied === false &&
                          !(
                            activePreviewClip.trimStartSec <= 0.03 &&
                            Math.abs(
                              (activePreviewClip.trimEndSec || activePreviewClip.duration) -
                                activePreviewClip.duration,
                            ) <= 0.06
                          ));
                      const liveDockedSeg = !isDockedManualTrim
                        ? timeline.segments.find((s) => s.clipId === activePreviewClip.clipId) ?? null
                        : null;
                      const dockedSpeechDefault =
                        !isDockedManualTrim && !liveDockedSeg && canNarrateDocked && dockedSpeechDur > 0.1
                          ? computeSpeechMatchedTrimWindow({
                              clipDurationSec: activePreviewClip.duration,
                              speechDurationSec: dockedSpeechDur,
                              speed: activePreviewClip.customSpeed ?? 1.0,
                              anchorCenterSec:
                                activePreviewClip.optimalStartSec != null &&
                                activePreviewClip.optimalEndSec != null
                                  ? (activePreviewClip.optimalStartSec + activePreviewClip.optimalEndSec) / 2
                                  : undefined,
                            })
                          : null;
                      return (
                        <ClipTrimPlayer
                          clip={activePreviewClip}
                          clips={clips}
                          activeClipIndex={activePreviewClip.clipIndex}
                          onSelectClipIndex={(idx) => setPreviewClipIdx(idx)}
                          colorGrade={colorGrade}
                          trimStartSec={
                            isDockedManualTrim
                              ? activePreviewClip.trimStartSec
                              : (liveDockedSeg?.startSec ??
                                  dockedSpeechDefault?.startSec ??
                                  activePreviewClip.trimStartSec)
                          }
                          trimEndSec={
                            isDockedManualTrim
                              ? activePreviewClip.trimEndSec
                              : (liveDockedSeg?.endSec ??
                                  dockedSpeechDefault?.endSec ??
                                  activePreviewClip.trimEndSec)
                          }
                          isManualLocked={isDockedManualTrim}
                          onTrimChange={(nextStart, nextEnd, opts) =>
                            handleClipTrimChange(activePreviewClip.clipIndex, nextStart, nextEnd, opts)
                          }
                          onDurationResolved={(realDur) =>
                            updateClip(activePreviewClip.clipIndex, { duration: realDur })
                          }
                          speed={activePreviewClip.customSpeed}
                          autoSpeed={matchedSlot?.speed}
                          onSpeedChange={(nextSpeed) =>
                            handleClipSpeedChange(activePreviewClip.clipIndex, nextSpeed)
                          }
                          shotContext={
                            canNarrateDocked && matchedSlot
                              ? {
                                  rowNumber: matchedSlotIdx + 1,
                                  narrationText: matchedSlot.text,
                                  estimatedDurationSec: dockedSpeechDur,
                                }
                              : undefined
                          }
                          onLoadShotNarration={
                            canNarrateDocked
                              ? () => loadShotNarrationSlice(narratedSlots, matchedSlotIdx)
                              : undefined
                          }
                          onOpenFullPlayer={
                            includedClipsCount > 0 ? () => setFullPlayerOpen(true) : undefined
                          }
                          mode="docked"
                          collapsed={
                            clipPlayerCollapsed ||
                            shotTrimModalRowIdx !== null ||
                            fullPlayerOpen
                          }
                          onToggleCollapse={() => setClipPlayerCollapsed((v) => !v)}
                          containerRef={clipPlayerRef}
                        />
                      );
                    })()}

                  <div className="clips-list">
                    {clips.map((clip, i) => {
                      const isInterior = clip.zone === "interior";
                      const badgeText =
                        clip.exactBadgeBg ||
                        formatShortZoneBadge(clip.zone || "exterior", clip.shotTag);
                      const isManualClipTrim =
                        Boolean(clip.manualTrimLocked) ||
                        (clip.autoTrimApplied === false &&
                          !(
                            clip.trimStartSec <= 0.03 &&
                            Math.abs((clip.trimEndSec || clip.duration) - clip.duration) <= 0.06
                          ));
                      return (
                        <div
                          key={clip.clipId}
                          className={`clip-row-card ${!clip.included ? "muted" : ""} ${previewClipIdx === i ? "preview-active" : ""}`}
                        >
                          <div
                            className="clip-row-thumb-wrap"
                            onClick={() => focusClipInPlayer(i)}
                            title="Кликни, за да гледаш този клип в плеъра и да избереш от–до секунди"
                          >
                            <img src={clip.thumbDataUrl} alt={clip.filename} className="clip-row-thumb" />
                            <span className="clip-row-play-overlay" aria-hidden="true">
                              <span className="clip-row-play-circle">
                                <Play size={13} fill="currentColor" />
                              </span>
                            </span>
                            <span className="clip-num-badge">#{i + 1}</span>
                            <span className={`clip-zone-corner ${isInterior ? "interior" : "exterior"}`}>
                              {isInterior ? "ИНТЕРИОР" : "ЕКСТЕРИОР"}
                            </span>
                            <span className="clip-dur-badge">{clip.duration.toFixed(1)}s</span>
                          </div>

                          <div className="clip-row-body">
                            <div className="clip-row-top">
                              <label className="clip-include-check">
                                <input
                                  type="checkbox"
                                  checked={clip.included}
                                  onChange={(e) => {
                                    updateClip(i, { included: e.target.checked });
                                    refreshLocalClipScriptAfterTagEdit();
                                  }}
                                />
                                <strong title={clip.filename}>{clip.filename}</strong>
                              </label>
                              <div className="clip-row-badges">
                                <span
                                  className={`clip-vision-pill ${isInterior ? "interior" : "exterior"}`}
                                  title={`Разпознато чрез ${
                                    clip.visionSource === "gemini_vision"
                                      ? `Gemini HD Vision${clip.visionModelUsed ? ` (${clip.visionModelUsed})` : ""}`
                                      : clip.visionSource === "siglip2_neural"
                                        ? "SigLIP 2 Vision AI (384px)"
                                        : clip.visionSource === "clip_neural"
                                          ? "CLIP Vision AI"
                                          : clip.visionSource === "manual"
                                            ? "ръчен избор"
                                            : "оптичен анализ"
                                  }${clip.visionDescriptionBg ? ` — ${clip.visionDescriptionBg}` : ""}`}
                                >
                                  {isInterior ? "🛋️ " : "☀ "}
                                  {badgeText}
                                  {clip.zoneConfidence ? ` (${Math.round(clip.zoneConfidence * 100)}%)` : ""}
                                </span>

                                {clip.isMixedWalkaround && (
                                  <span className="clip-walkaround-pill">
                                    🔄 Преход към интериор ({clip.walkaroundTransitionSec?.toFixed(1) || "~"}s)
                                  </span>
                                )}

                                {clip.hasHumanSpeech ? (
                                  voiceConfig.mode === "tts_only" ? (
                                    <span
                                      className="clip-audio-pill"
                                      title="Открит е говор в клипа, но е заглушен по подразбиране (режим «Само Премиум TTS»). Изберете «Видео с човек» в Секция 4 или натиснете «Говор», ако снимате видео с човек."
                                    >
                                      🔇 Говор заглушен (TTS)
                                    </span>
                                  ) : (
                                    <span className="clip-speech-pill">
                                      <Mic size={11} /> Говор (
                                      {clip.speechIntervals[0]?.startSec.toFixed(1)}s–
                                      {clip.speechIntervals[clip.speechIntervals.length - 1]?.endSec.toFixed(1)}s)
                                    </span>
                                  )
                                ) : clip.engineEventRole === "startup" ? (
                                  <span className="clip-speech-pill" title="Открито запалване на двигателя (автоматично се поставя преди подаване на газ)">
                                    🔑 Запалване (48kHz)
                                  </span>
                                ) : clip.engineEventRole === "rev" ? (
                                  <span className="clip-speech-pill" title="Открито подаване на газ (автоматично се поставя след запалване)">
                                    🔥 Подаване на газ (48kHz)
                                  </span>
                                ) : clip.engineEventRole === "startup_and_rev" ? (
                                  <span className="clip-speech-pill" title="Открити запалване и подаване на газ (подредени: 1. Запалване → 2. Газ)">
                                    🔑+🔥 Запалване → Газ (48kHz)
                                  </span>
                                ) : clip.hasAudioTrack ? (
                                  <span className="clip-audio-pill">🔊 Аудио</span>
                                ) : (
                                  <span className="clip-audio-pill">🔇 Без звук</span>
                                )}
                              </div>
                            </div>

                            {clip.visionDescriptionBg && (
                              <div
                                style={{
                                  fontSize: 11.5,
                                  color: "rgba(226, 232, 240, 0.78)",
                                  marginTop: 2,
                                  marginBottom: 4,
                                  lineHeight: 1.35,
                                }}
                                title="AI визуално описание на кадъра (2-стъпково HD разпознаване)"
                              >
                                👁️ {clip.visionDescriptionBg}
                              </div>
                            )}

                            {/* Interior / Exterior Vision Controls + Audio Role + Trim */}
                            <div className="clip-row-controls">
                              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  onClick={() => handleToggleClipZone(clip)}
                                  title="Смени Екстериор ↔ Интериор с 1 клик"
                                >
                                  <ArrowLeftRight size={12} />{" "}
                                  {isInterior ? "Към Екстериор" : "Към Интериор"}
                                </button>

                                <select
                                  aria-label="Точен кадър (Екстериор / Интериор)"
                                  className="clip-shot-select"
                                  value={clip.shotTag || (isInterior ? "int_cockpit" : "ext_front_34")}
                                  onChange={(e) =>
                                    handleChangeClipShotTag(clip, e.target.value as PhotoShotTag)
                                  }
                                >
                                  {QUICK_SHOT_TAG_OPTIONS.map((opt) => (
                                    <option key={opt.tag} value={opt.tag}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>

                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  onClick={() => handleEditCustomClipBadge(clip)}
                                  title="Редактирай точния надпис за горния индикатор"
                                >
                                  <Pencil size={12} />
                                </button>
                              </div>

                              <div className="role-segment-group">
                                {(
                                  [
                                    { id: "speech", label: "🎙️ Говор" },
                                    { id: "broll", label: "🎬 Кадър" },
                                    { id: "car_sound", label: "🏎️ Двигател" },
                                  ] as Array<{ id: ClipAudioRole; label: string }>
                                ).map((r) => (
                                  <button
                                    key={r.id}
                                    type="button"
                                    className={`role-chip ${clip.audioRole === r.id ? "active" : ""}`}
                                    onClick={() => {
                                      updateClip(i, { audioRole: r.id });
                                      if (r.id === "speech" && voiceConfig.mode === "tts_only") {
                                        setVoiceConfig((prev) => ({
                                          ...prev,
                                          mode: "smart_human_first",
                                        }));
                                        setCarSoundNotice(
                                          `🎙️ Включен е гласът на човека за Клип ${i + 1} (режим „Видео с човек + Премиум TTS“). Можете да изберете „Само гласът на човека“ или обратно „Само Премиум TTS“ в Секция 4.`,
                                        );
                                      }
                                      if (
                                        r.id === "car_sound" &&
                                        (clip.hasAudioTrack || Boolean(clip.audioBuffer))
                                      ) {
                                        void handleUseClipAsCarSound(clip);
                                      }
                                    }}
                                  >
                                    {r.label}
                                  </button>
                                ))}
                              </div>

                              <div className="clip-trim-inputs">
                                <button
                                  type="button"
                                  id={`btn-watch-trim-clip-${i}`}
                                  className={`btn btn-sm ${previewClipIdx === i && !clipPlayerCollapsed ? "btn-primary" : "btn-secondary"}`}
                                  style={{ padding: "3px 8px", fontSize: 11.5 }}
                                  onClick={() => focusClipInPlayer(i)}
                                  title="Отвори клипа в плеъра отгоре и избери точно от коя до коя секунда"
                                >
                                  <Play size={11} fill="currentColor" /> Гледай / Изрежи
                                </button>
                                <label>
                                  От
                                  <input
                                    type="number"
                                    step="0.1"
                                    min={0}
                                    max={Math.max(0, clip.duration - 0.3)}
                                    value={clip.trimStartSec}
                                    onChange={(e) => {
                                      const nextS = Math.max(
                                        0,
                                        Math.min(clip.trimEndSec - 0.3, Number(e.target.value) || 0),
                                      );
                                      handleClipTrimChange(i, nextS, clip.trimEndSec, {
                                        manualLocked: true,
                                        autoTrimApplied: false,
                                      });
                                    }}
                                  />
                                  s
                                </label>
                                <label>
                                  До
                                  <input
                                    type="number"
                                    step="0.1"
                                    min={0.3}
                                    max={clip.duration}
                                    value={clip.trimEndSec}
                                    onChange={(e) => {
                                      const nextE = Math.max(
                                        clip.trimStartSec + 0.3,
                                        Math.min(clip.duration, Number(e.target.value) || clip.duration),
                                      );
                                      handleClipTrimChange(i, clip.trimStartSec, nextE, {
                                        manualLocked: true,
                                        autoTrimApplied: false,
                                      });
                                    }}
                                  />
                                  s
                                </label>
                                {isManualClipTrim && (
                                  <span
                                    title="Заключено ръчно изрязване — рендерът ще използва точно тези секунди"
                                    style={{
                                      fontSize: 10.5,
                                      fontWeight: 700,
                                      color: "var(--status-emerald)",
                                    }}
                                  >
                                    🔒
                                  </span>
                                )}
                              </div>

                            <div className="clip-order-btns">
                              {(clip.hasAudioTrack || Boolean(clip.audioBuffer)) && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  title="Използвай звука от този клип като обработен звук на колата"
                                  onClick={() => void handleUseClipAsCarSound(clip)}
                                >
                                  <Gauge size={13} />
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                disabled={i === 0}
                                onClick={() => moveClip(i, -1)}
                                title="Премести нагоре"
                              >
                                <ArrowUp size={13} />
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                disabled={i === clips.length - 1}
                                onClick={() => moveClip(i, 1)}
                                title="Премести надолу"
                              >
                                <ArrowDown size={13} />
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => removeClip(i)}
                                title="Премахни клипа"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* 3. PROFESSIONAL COLOR GRADING STUDIO (Per-Clip Unique Natural Vivid & Clear Calibration) */}
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Palette size={17} style={{ color: "var(--brand-crimson)" }} />
                  3. Професионален Color Grading (Уникален естествен филтър за всеки кадър)
                </h2>
                <p>
                  Всеки отделен клип се калибрира уникално по светлина, мъгла, цвят и острота — естествена картина с изпъкващ чист цвят и висока яснота
                </p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setColorGrade(DEFAULT_COLOR_GRADE_CONFIG);
                  if (clipsRef.current.some((c) => hasCustomClipGradeOverride(c.customGradeOverride))) {
                    const cleared = clipsRef.current.map((c) =>
                      c.customGradeOverride ? { ...c, customGradeOverride: undefined } : c,
                    );
                    clipsRef.current = cleared;
                    setClips(cleared);
                  }
                }}
              >
                <RotateCcw size={13} /> Нулирай
              </button>
            </div>

            <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div className="grade-preset-grid">
                {PRESET_ORDER.map((pid) => {
                  const p = COLOR_GRADE_PRESETS[pid];
                  const active = colorGrade.preset === pid;
                  return (
                    <button
                      key={pid}
                      id={`grade-preset-${pid}`}
                      type="button"
                      className={`grade-preset-card ${active ? "active" : ""}`}
                      onClick={() => setColorGrade((prev) => ({ ...prev, preset: pid }))}
                    >
                      <div className="grade-swatches">
                        {p.swatchColors.map((hex, k) => (
                          <span key={k} style={{ background: hex }} />
                        ))}
                      </div>
                      <div className="grade-preset-name">{p.nameBg}</div>
                      <div className="grade-preset-desc">{p.taglineBg}</div>
                    </button>
                  );
                })}
              </div>

              {activePreviewClip ? (
                <div className="grade-compare-box">
                  <div className="grade-compare-header">
                    <span style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                      Реален WebGL преглед: <strong>Клип #{activePreviewClip.clipIndex + 1}</strong>{" "}
                      ({activePreviewClip.zone === "interior" ? "🛋️ ИНТЕРИОР" : "☀ ЕКСТЕРИОР"} — плъзни за ПРЕДИ / СЛЕД)
                    </span>
                    {clips.length > 1 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                        {clips.map((c, idx) => {
                          const hasCustom = hasCustomClipGradeOverride(c.customGradeOverride);
                          return (
                            <button
                              key={c.clipId}
                              type="button"
                              className={`btn btn-sm ${previewClipIdx === idx ? "btn-primary" : "btn-ghost"}`}
                              onClick={() => setPreviewClipIdx(idx)}
                              title={
                                hasCustom
                                  ? `Клип #${idx + 1} има персонална филтър настройка`
                                  : c.autoGradeProfileBg || `Клип #${idx + 1}`
                              }
                            >
                              К{idx + 1} {c.zone === "interior" ? "🛋️" : "☀"}
                              {hasCustom ? " ★" : ""}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="grade-split-stage">
                    <canvas
                      ref={gradePreviewCanvasRef}
                      width={640}
                      height={360}
                      className="grade-preview-canvas"
                    />
                    <span className="split-badge left">ПРЕДИ (ОРИГИНАЛ)</span>
                    <span className="split-badge right">
                      СЛЕД (
                      {
                        COLOR_GRADE_PRESETS[activePreviewResolvedGrade?.presetId || colorGrade.preset]
                          .nameBg
                      }
                      )
                    </span>
                    <div
                      className="split-divider-line"
                      style={{ left: `${Math.round(splitRatio * 100)}%` }}
                    />
                    <input
                      aria-label="Сравнение ПРЕДИ и СЛЕД Color Grading"
                      type="range"
                      min={0}
                      max={100}
                      value={Math.round(splitRatio * 100)}
                      onChange={(e) => setSplitRatio(Number(e.target.value) / 100)}
                      className="split-range-overlay"
                    />
                  </div>

                  {activePreviewResolvedGrade && activePreviewResolvedGrade.enabled && (
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        padding: "8px 10px",
                        borderRadius: 8,
                        background: "rgba(16, 185, 129, 0.08)",
                        border: "1px solid rgba(16, 185, 129, 0.28)",
                        fontSize: 11.5,
                      }}
                    >
                      <span style={{ color: "var(--text-primary)", fontWeight: 600 }}>
                        🎯 Клип #{activePreviewClip.clipIndex + 1}:{" "}
                        <span style={{ color: "var(--status-emerald)" }}>
                          {activePreviewResolvedGrade.autoGradeProfileBg ||
                            "Уникална естествена калибрация"}
                        </span>
                        {hasCustomClipGradeOverride(activePreviewClip.customGradeOverride)
                          ? " • ★ Персонална настройка"
                          : ""}
                      </span>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, color: "var(--text-secondary)" }}>
                        <span>
                          Експ:{" "}
                          <strong>
                            {activePreviewResolvedGrade.exposure >= 0 ? "+" : ""}
                            {activePreviewResolvedGrade.exposure.toFixed(2)}
                          </strong>
                        </span>
                        <span>
                          Контраст: <strong>{Math.round(activePreviewResolvedGrade.contrast * 100)}%</strong>
                        </span>
                        <span>
                          Жив цвят:{" "}
                          <strong>
                            {activePreviewResolvedGrade.vibrance >= 0 ? "+" : ""}
                            {Math.round(activePreviewResolvedGrade.vibrance * 100)}%
                          </strong>
                        </span>
                        <span>
                          Яснота: <strong>{Math.round(activePreviewResolvedGrade.clarity * 100)}%</strong>
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="alert-banner info" style={{ fontSize: 12.5 }}>
                  Качете клипове в Стъпка 2, за да видите в реално време интерактивното ПРЕДИ / СЛЕД сравнение и уникалната калибрация за всеки кадър.
                </div>
              )}

              <div className="grade-controls-row">
                <label className="slider-control" style={{ flex: 1 }}>
                  <div className="slider-head">
                    <span>Интензитет на Color Grading</span>
                    <strong>{Math.round(colorGrade.intensity * 100)}%</strong>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(colorGrade.intensity * 100)}
                    onChange={(e) =>
                      setColorGrade((prev) => ({ ...prev, intensity: Number(e.target.value) / 100 }))
                    }
                  />
                </label>

                <label className="toggle-pill">
                  <input
                    type="checkbox"
                    checked={colorGrade.autoMatchClips}
                    onChange={(e) =>
                      setColorGrade((prev) => ({ ...prev, autoMatchClips: e.target.checked }))
                    }
                  />
                  <span>🎯 Уникална авто-настройка за всеки кадър</span>
                </label>
              </div>

              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ alignSelf: "flex-start" }}
                onClick={() => setShowFineGradeSliders((v) => !v)}
              >
                <Sliders size={14} />{" "}
                {showFineGradeSliders
                  ? "Скрий фините настройки"
                  : "Фини Pro настройки (Общи или Уникални за конкретен кадър)"}
              </button>

              {showFineGradeSliders && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {activePreviewClip && (
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        padding: "8px 10px",
                        borderRadius: 8,
                        background: "var(--bg-input)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                        <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>Обхват:</span>
                        <button
                          type="button"
                          className={`role-chip ${gradeEditScope === "all" ? "active" : ""}`}
                          onClick={() => setGradeEditScope("all")}
                        >
                          🌐 Всички клипове
                        </button>
                        <button
                          type="button"
                          className={`role-chip ${gradeEditScope === "clip" ? "active" : ""}`}
                          onClick={() => setGradeEditScope("clip")}
                        >
                          🎯 Само Клип #{activePreviewClip.clipIndex + 1} (уникално)
                        </button>
                      </div>

                      {gradeEditScope === "clip" && (
                        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                          <select
                            className="form-select"
                            style={{ width: "auto", padding: "4px 8px", fontSize: 12 }}
                            value={activePreviewClip.customGradeOverride?.preset || ""}
                            onChange={(e) => {
                              const nextPreset = (e.target.value || undefined) as
                                | ColorGradePresetId
                                | undefined;
                              const nextOv: PerClipGradeOverride = {
                                ...(activePreviewClip.customGradeOverride || {}),
                                preset: nextPreset,
                              };
                              updateClip(activePreviewClip.clipIndex, {
                                customGradeOverride: hasCustomClipGradeOverride(nextOv)
                                  ? nextOv
                                  : undefined,
                              });
                            }}
                            title="Стил само за този клип"
                          >
                            <option value="">Общ стил ({COLOR_GRADE_PRESETS[colorGrade.preset].nameBg})</option>
                            {PRESET_ORDER.map((pid) => (
                              <option key={pid} value={pid}>
                                Само за К{activePreviewClip.clipIndex + 1}: {COLOR_GRADE_PRESETS[pid].nameBg}
                              </option>
                            ))}
                          </select>
                          {hasCustomClipGradeOverride(activePreviewClip.customGradeOverride) && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() =>
                                updateClip(activePreviewClip.clipIndex, {
                                  customGradeOverride: undefined,
                                })
                              }
                            >
                              <RotateCcw size={12} /> Нулирай К{activePreviewClip.clipIndex + 1}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="fine-sliders-grid">
                    {(
                      [
                        { key: "exposureOffset", label: "Експозиция", min: -40, max: 40, scale: 100 },
                        { key: "contrastOffset", label: "Контраст", min: -25, max: 25, scale: 100 },
                        { key: "shadowsOffset", label: "Сенки (Салон/Джанти)", min: -45, max: 45, scale: 100 },
                        { key: "highlightsOffset", label: "Светлини (Небе/Боя)", min: -45, max: 45, scale: 100 },
                        { key: "temperatureOffset", label: "Топлина (WB)", min: -45, max: 45, scale: 100 },
                        { key: "vibranceOffset", label: "Жив цвят (Vibrance)", min: -35, max: 40, scale: 100 },
                        { key: "clarityOffset", label: "Яснота (Clarity)", min: -30, max: 40, scale: 100 },
                        { key: "vignetteOffset", label: "Кино Винетка", min: -20, max: 30, scale: 100 },
                      ] as const
                    ).map((sl) => {
                      const isPerClip = gradeEditScope === "clip" && Boolean(activePreviewClip);
                      const curVal = isPerClip
                        ? (activePreviewClip!.customGradeOverride?.[sl.key] ?? 0)
                        : (colorGrade[sl.key] as number);
                      return (
                        <label key={sl.key} className="slider-control">
                          <div className="slider-head">
                            <span>{sl.label}</span>
                            <strong>{Math.round(curVal * sl.scale)}</strong>
                          </div>
                          <input
                            type="range"
                            min={sl.min}
                            max={sl.max}
                            value={Math.round(curVal * sl.scale)}
                            onChange={(e) => {
                              const nextNum = Number(e.target.value) / sl.scale;
                              if (isPerClip && activePreviewClip) {
                                const nextOv: PerClipGradeOverride = {
                                  ...(activePreviewClip.customGradeOverride || {}),
                                  [sl.key]: nextNum,
                                };
                                updateClip(activePreviewClip.clipIndex, {
                                  customGradeOverride: hasCustomClipGradeOverride(nextOv)
                                    ? nextOv
                                    : undefined,
                                });
                              } else {
                                setColorGrade((prev) => ({
                                  ...prev,
                                  [sl.key]: nextNum,
                                }));
                              }
                            }}
                          />
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* 4. PREMIUM BG TTS & OPTIONAL HUMAN VOICE STUDIO */}
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Volume2 size={17} style={{ color: "var(--status-sky)" }} />
                  4. Премиум БГ TTS Озвучаване & Видео с човек (IS AUTO)
                </h2>
                <p>
                  По подразбиране във видеото говори САМО Премиум БГ TTS (гласовете от клиповете се заглушават). За клипове от IS AUTO с човек изберете режим с човешки глас.
                </p>
              </div>
            </div>

            <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div className="voice-mode-grid">
                {(
                  [
                    {
                      id: "tts_only",
                      title: "🎙️ Само Премиум TTS (По подразбиране)",
                      desc: "Във видеото говори само Премиум БГ TTS — всички гласове и шум от клиповете се заглушават напълно (+ чист звук на двигателя, ако има)",
                    },
                    {
                      id: "human_only",
                      title: "🗣️ Видео с човек (Само гласът на човека)",
                      desc: "Когато качваш видео от IS AUTO, заснето с човек — без TTS диктор, само твоят студийно изчистен глас (+ звук на колата)",
                    },
                    {
                      id: "smart_human_first",
                      title: "🎛️ Видео с човек + Премиум TTS микс",
                      desc: "За видео с човек + AI диктор — гласът на човека е 100% на преден план, а Премиум TTS говори само в паузите без говор",
                    },
                  ] as Array<{ id: VoiceMixMode; title: string; desc: string }>
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={`voice-mode-card ${voiceConfig.mode === m.id ? "active" : ""}`}
                    onClick={() =>
                      setVoiceConfig((prev) => ({
                        ...prev,
                        mode: m.id,
                        ...(m.id === "tts_only" && prev.aiVoiceChoice === "none"
                          ? { aiVoiceChoice: "photo_studio" }
                          : {}),
                      }))
                    }
                  >
                    <strong>{m.title}</strong>
                    <span>{m.desc}</span>
                  </button>
                ))}
              </div>

              {voiceConfig.mode === "tts_only" && speechClipCount > 0 && (
                <div
                  className="alert-banner info"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: 10,
                    fontSize: 12.2,
                    padding: "9px 12px",
                  }}
                >
                  <span>
                    🔇 Засечен е говор в <strong>{speechClipCount}</strong> клип(а), но е заглушен в режим{" "}
                    <strong>„Само Премиум TTS“</strong>. Ако видеото е заснето с човек от IS AUTO:
                  </span>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        setVoiceConfig((prev) => ({ ...prev, mode: "human_only" }))
                      }
                    >
                      🗣️ Само гласът на човека
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() =>
                        setVoiceConfig((prev) => ({ ...prev, mode: "smart_human_first" }))
                      }
                    >
                      🎛️ Човек + TTS микс
                    </button>
                  </div>
                </div>
              )}

              {voiceConfig.mode !== "tts_only" && (
                <>
                  <div className="fine-sliders-grid">
                    <label className="slider-control">
                      <div className="slider-head">
                        <span>Усилване на човешкия глас</span>
                        <strong>{Math.round(voiceConfig.voiceBoost * 100)}%</strong>
                      </div>
                      <input
                        type="range"
                        min={70}
                        max={160}
                        value={Math.round(voiceConfig.voiceBoost * 100)}
                        onChange={(e) =>
                          setVoiceConfig((prev) => ({
                            ...prev,
                            voiceBoost: Number(e.target.value) / 100,
                          }))
                        }
                      />
                    </label>

                    <label className="slider-control">
                      <div className="slider-head">
                        <span>Изчистване на вятър / шум</span>
                        <strong>{Math.round(voiceConfig.noiseReduction * 100)}%</strong>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={Math.round(voiceConfig.noiseReduction * 100)}
                        onChange={(e) =>
                          setVoiceConfig((prev) => ({
                            ...prev,
                            noiseReduction: Number(e.target.value) / 100,
                          }))
                        }
                      />
                    </label>
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                    <label className="toggle-pill">
                      <input
                        type="checkbox"
                        checked={voiceConfig.clarityEq}
                        onChange={(e) =>
                          setVoiceConfig((prev) => ({ ...prev, clarityEq: e.target.checked }))
                        }
                      />
                      <span>Студиен Vocal EQ (яснота на речта)</span>
                    </label>
                    <label className="toggle-pill">
                      <input
                        type="checkbox"
                        checked={voiceConfig.autoNormalize}
                        onChange={(e) =>
                          setVoiceConfig((prev) => ({ ...prev, autoNormalize: e.target.checked }))
                        }
                      />
                      <span>Авто-изравняване на силата между клиповете</span>
                    </label>
                    <label className="toggle-pill">
                      <input
                        type="checkbox"
                        checked={voiceConfig.preserveAllSpeech}
                        onChange={(e) =>
                          setVoiceConfig((prev) => ({
                            ...prev,
                            preserveAllSpeech: e.target.checked,
                          }))
                        }
                      />
                      <span>Никога не реже изречение по средата</span>
                    </label>
                  </div>
                </>
              )}

              {voiceConfig.mode !== "human_only" && (
                <div className="narrator-subbox" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div className="two-col-form">
                    <label className="form-field">
                      <span>
                        {voiceConfig.mode === "tts_only"
                          ? "Премиум БГ TTS Диктор (1 единен глас за цялото видео)"
                          : "Премиум БГ TTS Диктор (в паузите без говор)"}
                      </span>
                      <select
                        className="form-select"
                        value={voiceConfig.aiVoiceChoice}
                        onChange={(e) =>
                          setVoiceConfig((prev) => ({
                            ...prev,
                            aiVoiceChoice: e.target.value as AiVoiceChoice,
                          }))
                        }
                      >
                        <option value="photo_studio">
                          ⭐ Единен Премиум БГ TTS (
                          {(settings.hasGeminiApiKey || (settings.geminiApiKey || "").trim().length >= 12) &&
                          (settings.ttsEngine === "gemini_studio" || voiceoverManuallyEdited)
                            ? `Gemini • ${settings.geminiVoiceName || "Charon"} SM7B`
                            : settings.ttsEngine === "elevenlabs" &&
                                (settings.hasElevenLabsApiKey ||
                                  (settings.elevenLabsApiKey || "").trim().length >= 12)
                              ? "ElevenLabs • Adam SM7B"
                              : settings.ttsEngine === "google_cloud" &&
                                  (settings.hasGoogleCloudTtsApiKey ||
                                    (settings.googleCloudTtsApiKey || "").trim().length >= 12)
                                ? "Google Cloud БГ"
                                : "Борислав Neural SM7B"}{" "}
                          • 1 глас от начало до край)
                        </option>
                        <option value="borislav">Борислав Neural (SM7B Studio Master • БГ мъжки)</option>
                        <option value="kalina">Калина Neural (SM7B Studio Master • БГ женски)</option>
                        <option value="gemini_male">Gemini Студио (Charon • с ключ)</option>
                        <option value="gemini_female">Gemini Студио (Aoede • с ключ)</option>
                        <option value="elevenlabs_adam">ElevenLabs Студио (Adam • с ключ)</option>
                        {voiceConfig.mode !== "tts_only" && (
                          <option value="none">Без AI диктор</option>
                        )}
                      </select>
                    </label>

                    <label className="form-field">
                      <span>🧠 AI Модел за рекламния текст (Точен цвят + Кое кое е)</span>
                      <select
                        id="clip-director-text-model"
                        className="form-select"
                        value={geminiTextModel}
                        onChange={(e) => {
                          const nextModel = e.target.value as GeminiTextModelChoice;
                          setGeminiTextModel(nextModel);
                          void onSaveSettings?.({ geminiTextModel: nextModel });
                        }}
                      >
                        {TEXT_SCRIPT_MODEL_OPTIONS_BG.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.labelBg}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {/* AI Script Generator Toolbar + Inline GEMINI_API_KEY Setup */}
                  <div
                    style={{
                      padding: "10px 12px",
                      borderRadius: 10,
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-strong)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 9,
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
                      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                        <select
                          className="form-select"
                          style={{ width: "auto", minWidth: 150, padding: "5px 9px", fontSize: 12 }}
                          value={aiScriptStyle}
                          onChange={(e) => setAiScriptStyle(e.target.value as ScriptStylePreset)}
                          title="Стил на рекламния сценарий"
                        >
                          <option value="dynamic_reel">🔥 Вирусен TikTok / Reels Hook</option>
                          <option value="luxury_review">💎 Премиум Шоурум Ревю</option>
                          <option value="leasing_offer">💶 Лизинг Оферта (20% първоначална)</option>
                        </select>

                        <button
                          id="btn-generate-ai-script"
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={generatingAiScript}
                          onClick={() => void handleGenerateAiVoiceoverScript()}
                          title={
                            includedClipsCount > 0
                              ? "Генерира професионален български дикторски текст строго според анализираните клипове, точния цвят и екстрите в кадър"
                              : "Генерира естествен български дикторски текст с точния цвят на колата и ясно обяснение на всяка екстра"
                          }
                        >
                          <Wand2 size={13} />{" "}
                          {generatingAiScript
                            ? includedClipsCount > 0
                              ? "AI пише по клиповете..."
                              : "AI пише сценария..."
                            : geminiTextModel === "template_bg"
                              ? includedClipsCount > 0
                                ? "Напиши по клиповете"
                                : "Напиши с БГ шаблон"
                              : includedClipsCount > 0
                                ? "✨ Напиши с AI по клиповете"
                                : "✨ Напиши с AI модел"}
                        </button>

                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void handleGenerateAiVoiceoverScript("template_bg")}
                          title={
                            includedClipsCount > 0
                              ? "Генерира автоматичен сценарий строго по анализираните клипове и разпознатия интериор"
                              : "Възстановява автоматичния текст по обявата и разпознатия интериор"
                          }
                        >
                          <RotateCcw size={13} />{" "}
                          {includedClipsCount > 0 ? "Обнови по клиповете" : "Обнови по обявата"}
                        </button>
                      </div>

                      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                        <button
                          id="btn-audition-narrator"
                          type="button"
                          className={`btn btn-sm ${voiceAuditionState === "playing" ? "btn-primary" : "btn-secondary"}`}
                          disabled={
                            voiceAuditionState === "synthesizing" ||
                            voiceConfig.aiVoiceChoice === "none" ||
                            !voiceoverText.trim()
                          }
                          onClick={() => void handleAuditionNarratorVoice()}
                          title="Чуй Премиум българския TTS глас за целия сценарий преди рендиране"
                        >
                          {voiceAuditionState === "playing" ? (
                            <Square size={13} />
                          ) : (
                            <Volume2 size={13} />
                          )}{" "}
                          {voiceAuditionState === "synthesizing"
                            ? "Синтезирам..."
                            : voiceAuditionState === "playing"
                              ? "Спри гласа"
                              : "Чуй Премиум TTS"}
                        </button>

                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ fontSize: 11.5 }}
                          onClick={() => setShowInlineGeminiKeyInput((v) => !v)}
                        >
                          {settings.hasGeminiApiKey ||
                          (settings.geminiApiKey || "").trim().length >= 12
                            ? "✓ Gemini ключ активен"
                            : "🔑 Добави Gemini ключ"}
                        </button>
                      </div>
                    </div>

                    {(showInlineGeminiKeyInput ||
                      (!settings.hasGeminiApiKey &&
                        (settings.geminiApiKey || "").trim().length < 12 &&
                        geminiTextModel !== "template_bg")) && (
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          alignItems: "center",
                          gap: 8,
                          paddingTop: 4,
                          borderTop: "1px solid var(--border-subtle)",
                        }}
                      >
                        <span style={{ fontSize: 11.5, color: "var(--text-secondary)", flex: "1 1 230px" }}>
                          Поставете <code>GEMINI_API_KEY</code> (от Google AI Studio / IslamicReels) — отключва{" "}
                          <strong>Gemini 2.5 Pro</strong> за текстовете И <strong>единния глас Charon SM7B</strong> за всички сцени:
                        </span>
                        <div style={{ display: "flex", gap: 6, flex: "1 1 220px" }}>
                          <input
                            type="password"
                            className="form-input"
                            placeholder="AIzaSy..."
                            value={inlineGeminiKeyDraft}
                            onChange={(e) => setInlineGeminiKeyDraft(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => void handleSaveInlineGeminiKey()}
                          >
                            <Save size={13} /> Запази
                          </button>
                        </div>
                      </div>
                    )}

                    {aiScriptNotice && (
                      <div
                        style={{
                          fontSize: 12,
                          lineHeight: 1.45,
                          color: aiScriptNotice.ok ? "var(--status-emerald)" : "var(--status-amber)",
                        }}
                      >
                        {aiScriptNotice.text}
                      </div>
                    )}

                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: 8,
                        fontSize: 11.5,
                        color: "var(--text-secondary)",
                      }}
                    >
                      {includedClipsCount > 0 && (
                        <span
                          className="tag-badge"
                          style={{
                            fontSize: 11,
                            color: "var(--status-sky)",
                            borderColor: "hsla(205, 85%, 56%, 0.45)",
                          }}
                          title={`Ред на анализираните кадри: ${buildClipShotLabelsBg(
                            sortClipsExteriorThenInterior(clips.filter((c) => c.included)),
                          ).join(" → ")}`}
                        >
                          🎬 Сценарий по {includedClipsCount}{" "}
                          {includedClipsCount === 1 ? "анализиран клип" : "анализирани клипа"} (
                          {exteriorClipsCount} екст. / {interiorClipsCount} инт.)
                        </span>
                      )}
                      <span className="tag-badge" style={{ fontSize: 11 }}>
                        🎙️ Защита от 2 гласа: Включена (100% единен глас за Екстериор + Интериор + Финал)
                      </span>
                      {selectedCar && resolveExactSpokenCarColorBg(selectedCar) && (
                        <span className="tag-badge" style={{ fontSize: 11 }}>
                          🎨 Точен цвят: {resolveExactSpokenCarColorBg(selectedCar)}
                        </span>
                      )}
                      {lastAuditionedVoiceLabel && (
                        <span className="tag-badge" style={{ fontSize: 11 }}>
                          🔊 Глас: {lastAuditionedVoiceLabel}
                        </span>
                      )}
                      {voiceoverManuallyEdited && (
                        <span
                          className="tag-badge"
                          style={{
                            fontSize: 11,
                            color: "var(--status-emerald)",
                            borderColor: "hsla(154, 64%, 44%, 0.45)",
                          }}
                        >
                          🔒 Запазен Ваш текст (защитен от фоново презаписване)
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Pre-Render Editable Script (By Scenes OR Full Text) */}
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <span style={{ fontSize: 12.5, fontWeight: 700 }}>
                        ✏️ Редактирай текста за Премиум БГ TTS диктора & субтитрите (преди рендиране)
                      </span>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className={`role-chip ${scriptEditorMode === "scenes" ? "active" : ""}`}
                          onClick={() => setScriptEditorMode("scenes")}
                        >
                          По сцени (1 • 2 • 3)
                        </button>
                        <button
                          type="button"
                          className={`role-chip ${scriptEditorMode === "full" ? "active" : ""}`}
                          onClick={() => setScriptEditorMode("full")}
                        >
                          Пълен текст
                        </button>
                        <button
                          type="button"
                          className={`role-chip ${showPhoneticPreview ? "active" : ""}`}
                          onClick={() => setShowPhoneticPreview((v) => !v)}
                          title="Показва как точно TTS дикторът ще произнесе марките, двигателите и числата на български"
                        >
                          🗣️ Произношение
                        </button>
                      </div>
                    </div>

                    {scriptEditorMode === "scenes" ? (
                      (() => {
                        const [extScene, intScene, outroScene] =
                          splitVoiceoverIntoThreeScenes(voiceoverText);
                        return (
                          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                            <label className="form-field" style={{ gap: 4 }}>
                              <span style={{ fontSize: 11.5, color: "var(--status-sky)" }}>
                                1. ЕКСТЕРИОР — Модел, точен цвят и външна визия:
                              </span>
                              <textarea
                                id="textarea-scene-exterior"
                                className="form-textarea"
                                rows={2}
                                value={extScene}
                                onChange={(e) => updateVoiceoverSceneAt(0, e.target.value)}
                                placeholder="Външна част, модел и точен цвят (напр. в син металик)..."
                              />
                            </label>
                            <label className="form-field" style={{ gap: 4 }}>
                              <span style={{ fontSize: 11.5, color: "var(--status-amber)" }}>
                                2. ИНТЕРИОР — Салон и ясно обяснение на екстрите (кое кое е):
                              </span>
                              <textarea
                                id="textarea-scene-interior"
                                className="form-textarea"
                                rows={2}
                                value={intScene}
                                onChange={(e) => updateVoiceoverSceneAt(1, e.target.value)}
                                placeholder="Интериор, седалки, озвучаване и асистенти..."
                              />
                            </label>
                            <label className="form-field" style={{ gap: 4 }}>
                              <span style={{ fontSize: 11.5, color: "var(--status-emerald)" }}>
                                3. ДВИГАТЕЛ, ЛИЗИНГ & ФИНАЛ — Мощност, цена/вноска и покана за оглед:
                              </span>
                              <textarea
                                id="textarea-scene-outro"
                                className="form-textarea"
                                rows={2}
                                value={outroScene}
                                onChange={(e) => updateVoiceoverSceneAt(2, e.target.value)}
                                placeholder="Двигател, мощност, цена/лизинг и покана в IS AUTO Варна..."
                              />
                            </label>
                          </div>
                        );
                      })()
                    ) : (
                      <textarea
                        id="textarea-voiceover-full"
                        className="form-textarea"
                        rows={5}
                        value={voiceoverText}
                        onChange={(e) => applyManualVoiceoverEdit(e.target.value)}
                        placeholder="Сценарият се попълва автоматично от избраната обява и разпознатия интериор..."
                      />
                    )}

                    {showPhoneticPreview && voiceoverText.trim() && (
                      <div
                        style={{
                          padding: "9px 11px",
                          borderRadius: 8,
                          background: "rgba(15, 23, 42, 0.55)",
                          border: "1px dashed var(--border-strong)",
                          fontSize: 11.5,
                          lineHeight: 1.5,
                          color: "var(--text-secondary)",
                        }}
                      >
                        <strong style={{ color: "var(--text-primary)" }}>
                          🗣️ Точно БГ произношение за диктора:
                        </strong>{" "}
                        {normalizeSpokenBulgarianForBrowserTts(voiceoverText)}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* 5. CAR ENGINE / EXHAUST SOUND FX STUDIO */}
          <section id="section-car-engine-sound" className="panel">
            <div className="panel-header">
              <div>
                <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Gauge size={17} style={{ color: "var(--status-amber)" }} />
                  5. Звук на колата (Двигател / Ауспух — Ефект + Вграждане)
                </h2>
                <p>
                  Качи звук или клип с рев на двигателя — ще го изчистим от вятър/шум със студиен ефект и ще го вградим във видеото
                </p>
              </div>
              <label className="btn btn-secondary btn-sm" style={{ cursor: "pointer" }}>
                <Upload size={14} /> {carSoundLoading ? "Зареждам..." : "Качи звук / MPEG-4"}
                <input
                  id="car-sound-file-input"
                  type="file"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    handleEnqueueCarSound(e.target.files?.[0] || null);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>

            <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {carSoundLoading && (
                <div className="alert-banner info" style={{ fontSize: 12.5 }}>
                  <Sparkles size={15} /> Извличам и обработвам MPEG-4 / аудио звука на двигателя...
                </div>
              )}

              {clips.some((c) => c.hasAudioTrack || Boolean(c.audioBuffer)) && (
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                    Или вземи директно от качен клип:
                  </span>
                  {clips
                    .filter((c) => c.hasAudioTrack || Boolean(c.audioBuffer))
                    .map((c) => (
                      <button
                        key={c.clipId}
                        type="button"
                        className={`role-chip ${
                          carSoundConfig.sourceMode === "from_clip" &&
                          carSoundConfig.sourceClipIndex === c.clipIndex
                            ? "active"
                            : ""
                        }`}
                        onClick={() => void handleUseClipAsCarSound(c)}
                      >
                        🏎️ Клип #{c.clipIndex + 1} ({c.duration.toFixed(1)}s)
                      </button>
                    ))}
                </div>
              )}

              {!carSoundRawBuffer ? (
                <label
                  className="clip-dropzone compact"
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const dropped = e.dataTransfer?.files?.[0] || null;
                    if (dropped) handleEnqueueCarSound(dropped);
                  }}
                >
                  <Volume2 size={24} style={{ color: "var(--status-amber)" }} />
                  <strong>Добави файл със звук на двигателя (MPEG-4, M4A, MP4, MP3, WAV, MOV)</strong>
                  <span>
                    Работи с iPhone Файлове / Downloads (MPEG-4 без разширение, Voice Memos, видео и аудио)
                  </span>
                  <input
                    id="car-sound-dropzone-input"
                    type="file"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      handleEnqueueCarSound(e.target.files?.[0] || null);
                      e.target.value = "";
                    }}
                  />
                </label>
              ) : (
                <>
                  <div className="car-sound-active-bar">
                    <label className="toggle-pill" style={{ borderColor: "var(--status-amber)" }}>
                      <input
                        type="checkbox"
                        checked={carSoundConfig.enabled}
                        onChange={(e) =>
                          setCarSoundConfig((prev) => ({ ...prev, enabled: e.target.checked }))
                        }
                      />
                      <strong>Вгради звука: {carSoundConfig.filename}</strong>
                    </label>

                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        id="btn-reanalyze-car-sound"
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={handleReanalyzeCarSound}
                        title="Намира автоматично най-добрия старт на двигателя + най-силното подаване на газ и изрязва празния ход между тях"
                      >
                        <Scissors size={13} /> Авто-изрежи Старт + Газ
                      </button>
                      <button
                        id="btn-audition-raw"
                        type="button"
                        className={`btn btn-sm ${auditionState === "raw" ? "btn-primary" : "btn-secondary"}`}
                        onClick={() => void handleAuditionCarSound("raw")}
                      >
                        {auditionState === "raw" ? <Square size={13} /> : <Play size={13} />}
                        Чуй ПРЕДИ (изрязан)
                      </button>
                      <button
                        id="btn-audition-fx"
                        type="button"
                        className={`btn btn-sm ${auditionState === "fx" ? "btn-primary" : "btn-secondary"}`}
                        disabled={auditionState === "processing"}
                        onClick={() => void handleAuditionCarSound("fx")}
                      >
                        {auditionState === "fx" ? <Square size={13} /> : <Sparkles size={13} />}
                        {auditionState === "processing"
                          ? "Обработвам..."
                          : "Чуй СЛЕД (чист с ефект)"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          cancelAllAuditions();
                          setAuditionState("idle");
                          setCarSoundFile(null);
                          setCarSoundRawBuffer(null);
                          setCarSoundNotice("");
                          setCarSoundConfig(DEFAULT_CAR_SOUND_CONFIG);
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>

                  {carSoundConfig.analysisSummaryBg && (
                    <div
                      className="alert-banner info"
                      style={{
                        fontSize: 12.5,
                        padding: "8px 12px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <span>{carSoundConfig.analysisSummaryBg}</span>
                    </div>
                  )}

                  <canvas
                    ref={waveformCanvasRef}
                    width={720}
                    height={104}
                    className="car-sound-waveform"
                    onPointerDown={handleWaveformTap}
                    style={{ touchAction: "manipulation", cursor: "crosshair" }}
                    title={`Докоснете вълната, за да преместите избора за ${engineTapTarget === "startup" ? "🔑 Старт" : "🔥 Газ"}`}
                  />

                  <div
                    className="manual-engine-picker"
                    data-testid="manual-engine-picker"
                    style={{ display: "grid", gap: 8, margin: "8px 0" }}
                  >
                    <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                      ✋ Ръчен избор: изберете точно кога <strong>стартира колата</strong> и отделно кога се{" "}
                      <strong>подава газ</strong>. Изключете едната част, ако искате само другата.
                      {carSoundConfig.manualEngineWindows ? " (ръчният избор е активен)" : ""}
                    </div>
                    {(() => {
                      const mcfg = buildManualEngineWindows(carSoundConfig);
                      const wnd = mcfg.spliceStartupWindow!;
                      const isOn = !carSoundConfig.manualEngineWindows || carSoundConfig.useStartupPart !== false;
                      const durHundredths = Math.max(60, Math.round((carSoundConfig.durationSec || carSoundRawBuffer.duration) * 100));
                      return (
                        <div
                          className="manual-engine-part"
                          data-testid="manual-engine-startup"
                          style={{
                            border: `1px solid ${isOn ? "#38bdf8" : "var(--border-strong)"}`,
                            borderRadius: 10,
                            padding: "8px 10px",
                            opacity: isOn ? 1 : 0.55,
                            display: "grid",
                            gap: 6,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <label className="toggle-pill" style={{ borderColor: "#38bdf8" }}>
                              <input
                                id="chk-engine-startup"
                                type="checkbox"
                                checked={isOn}
                                onChange={(e) => toggleManualEnginePart("startup", e.target.checked)}
                              />
                              <strong>🔑 Старт на двигателя (запалване)</strong>
                            </label>
                            <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                              {wnd.startSec.toFixed(2)}s – {wnd.endSec.toFixed(2)}s ({(wnd.endSec - wnd.startSec).toFixed(2)}s)
                            </span>
                            <button
                              id="btn-audition-engine-startup"
                              type="button"
                              className={`btn btn-sm ${auditionState === "startup" ? "btn-primary" : "btn-secondary"}`}
                              onClick={() => void handleAuditionEnginePart("startup")}
                            >
                              {auditionState === "startup" ? <Square size={13} /> : <Play size={13} />}
                              Чуй само старта
                            </button>
                            <button
                              type="button"
                              className={`btn btn-sm ${engineTapTarget === "startup" ? "btn-primary" : "btn-ghost"}`}
                              onClick={() => setEngineTapTarget("startup")}
                              title="След това докоснете вълната, за да преместите началото на избора"
                            >
                              👆 Докосни вълната
                            </button>
                          </div>
                          <div className="fine-sliders-grid">
                            <label className="slider-control">
                              <div className="slider-head">
                                <span>Начало</span>
                                <strong>{wnd.startSec.toFixed(2)}s</strong>
                              </div>
                              <input
                                id="range-engine-startup-start"
                                type="range"
                                min={0}
                                max={Math.max(5, durHundredths - 30)}
                                step={5}
                                value={Math.round(wnd.startSec * 100)}
                                onChange={(e) =>
                                  updateManualEngineWindow("startup", { startSec: Number(e.target.value) / 100 })
                                }
                              />
                            </label>
                            <label className="slider-control">
                              <div className="slider-head">
                                <span>Край</span>
                                <strong>{wnd.endSec.toFixed(2)}s</strong>
                              </div>
                              <input
                                id="range-engine-startup-end"
                                type="range"
                                min={30}
                                max={durHundredths}
                                step={5}
                                value={Math.round(wnd.endSec * 100)}
                                onChange={(e) =>
                                  updateManualEngineWindow("startup", { endSec: Number(e.target.value) / 100 })
                                }
                              />
                            </label>
                          </div>
                        </div>
                      );
                    })()}
                    {(() => {
                      const mcfg = buildManualEngineWindows(carSoundConfig);
                      const wnd = mcfg.spliceRevWindow!;
                      const isOn = !carSoundConfig.manualEngineWindows || carSoundConfig.useRevPart !== false;
                      const durHundredths = Math.max(60, Math.round((carSoundConfig.durationSec || carSoundRawBuffer.duration) * 100));
                      return (
                        <div
                          className="manual-engine-part"
                          data-testid="manual-engine-rev"
                          style={{
                            border: `1px solid ${isOn ? "#e62e3d" : "var(--border-strong)"}`,
                            borderRadius: 10,
                            padding: "8px 10px",
                            opacity: isOn ? 1 : 0.55,
                            display: "grid",
                            gap: 6,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <label className="toggle-pill" style={{ borderColor: "#e62e3d" }}>
                              <input
                                id="chk-engine-rev"
                                type="checkbox"
                                checked={isOn}
                                onChange={(e) => toggleManualEnginePart("rev", e.target.checked)}
                              />
                              <strong>🔥 Подаване на газ (форсиране)</strong>
                            </label>
                            <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                              {wnd.startSec.toFixed(2)}s – {wnd.endSec.toFixed(2)}s ({(wnd.endSec - wnd.startSec).toFixed(2)}s)
                            </span>
                            <button
                              id="btn-audition-engine-rev"
                              type="button"
                              className={`btn btn-sm ${auditionState === "rev" ? "btn-primary" : "btn-secondary"}`}
                              onClick={() => void handleAuditionEnginePart("rev")}
                            >
                              {auditionState === "rev" ? <Square size={13} /> : <Play size={13} />}
                              Чуй само газта
                            </button>
                            <button
                              type="button"
                              className={`btn btn-sm ${engineTapTarget === "rev" ? "btn-primary" : "btn-ghost"}`}
                              onClick={() => setEngineTapTarget("rev")}
                              title="След това докоснете вълната, за да преместите началото на избора"
                            >
                              👆 Докосни вълната
                            </button>
                          </div>
                          <div className="fine-sliders-grid">
                            <label className="slider-control">
                              <div className="slider-head">
                                <span>Начало</span>
                                <strong>{wnd.startSec.toFixed(2)}s</strong>
                              </div>
                              <input
                                id="range-engine-rev-start"
                                type="range"
                                min={0}
                                max={Math.max(5, durHundredths - 30)}
                                step={5}
                                value={Math.round(wnd.startSec * 100)}
                                onChange={(e) =>
                                  updateManualEngineWindow("rev", { startSec: Number(e.target.value) / 100 })
                                }
                              />
                            </label>
                            <label className="slider-control">
                              <div className="slider-head">
                                <span>Край</span>
                                <strong>{wnd.endSec.toFixed(2)}s</strong>
                              </div>
                              <input
                                id="range-engine-rev-end"
                                type="range"
                                min={30}
                                max={durHundredths}
                                step={5}
                                value={Math.round(wnd.endSec * 100)}
                                onChange={(e) =>
                                  updateManualEngineWindow("rev", { endSec: Number(e.target.value) / 100 })
                                }
                              />
                            </label>
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  <div className="fine-sliders-grid">
                    <label className="slider-control">
                      <div className="slider-head">
                        <span>Начало на звука</span>
                        <strong>{carSoundConfig.trimStartSec.toFixed(1)}s</strong>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(1, Math.round((carSoundConfig.durationSec - 0.4) * 10))}
                        value={Math.round(carSoundConfig.trimStartSec * 10)}
                        onChange={(e) => {
                          const s = Number(e.target.value) / 10;
                          setCarSoundConfig((prev) => ({
                            ...prev,
                            trimStartSec: s,
                            trimEndSec: Math.max(s + 0.4, prev.trimEndSec),
                            spliceStartupWindow: null,
                            spliceRevWindow: null,
                            manualEngineWindows: false,
                          }));
                        }}
                      />
                    </label>
                    <label className="slider-control">
                      <div className="slider-head">
                        <span>Край на звука</span>
                        <strong>{carSoundConfig.trimEndSec.toFixed(1)}s</strong>
                      </div>
                      <input
                        type="range"
                        min={4}
                        max={Math.max(5, Math.round(carSoundConfig.durationSec * 10))}
                        value={Math.round(carSoundConfig.trimEndSec * 10)}
                        onChange={(e) => {
                          const en = Number(e.target.value) / 10;
                          setCarSoundConfig((prev) => ({
                            ...prev,
                            trimEndSec: Math.max(prev.trimStartSec + 0.4, en),
                            spliceStartupWindow: null,
                            spliceRevWindow: null,
                            manualEngineWindows: false,
                          }));
                        }}
                      />
                    </label>
                  </div>

                  <div className="engine-preset-grid">
                    {CAR_SOUND_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`voice-mode-card ${carSoundConfig.preset === p.id ? "active" : ""}`}
                        onClick={() => setCarSoundConfig((prev) => ({ ...prev, preset: p.id }))}
                      >
                        <strong>{p.label}</strong>
                        <span>{p.desc}</span>
                      </button>
                    ))}
                  </div>

                  <div className="fine-sliders-grid">
                    <label className="slider-control">
                      <div className="slider-head">
                        <span>Изчистване на шум и вятър</span>
                        <strong>{Math.round(carSoundConfig.noiseCleanup * 100)}%</strong>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={Math.round(carSoundConfig.noiseCleanup * 100)}
                        onChange={(e) =>
                          setCarSoundConfig((prev) => ({
                            ...prev,
                            noiseCleanup: Number(e.target.value) / 100,
                          }))
                        }
                      />
                    </label>
                    <label className="slider-control">
                      <div className="slider-head">
                        <span>Дълбок бас / плътност</span>
                        <strong>{Math.round(carSoundConfig.bassGrowl * 100)}%</strong>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={Math.round(carSoundConfig.bassGrowl * 100)}
                        onChange={(e) =>
                          setCarSoundConfig((prev) => ({
                            ...prev,
                            bassGrowl: Number(e.target.value) / 100,
                          }))
                        }
                      />
                    </label>
                    <label className="slider-control">
                      <div className="slider-head">
                        <span>Острота / Exhaust Crackle</span>
                        <strong>{Math.round(carSoundConfig.clarityBoost * 100)}%</strong>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={Math.round(carSoundConfig.clarityBoost * 100)}
                        onChange={(e) =>
                          setCarSoundConfig((prev) => ({
                            ...prev,
                            clarityBoost: Number(e.target.value) / 100,
                          }))
                        }
                      />
                    </label>
                    <label className="slider-control">
                      <div className="slider-head">
                        <span>Сила във видеото</span>
                        <strong>{Math.round(carSoundConfig.volume * 100)}%</strong>
                      </div>
                      <input
                        type="range"
                        min={30}
                        max={140}
                        value={Math.round(carSoundConfig.volume * 100)}
                        onChange={(e) =>
                          setCarSoundConfig((prev) => ({
                            ...prev,
                            volume: Number(e.target.value) / 100,
                          }))
                        }
                      />
                    </label>
                  </div>

                  <div className="two-col-form">
                    <label className="form-field">
                      <span>Къде да се вгради звукът във видеото?</span>
                      <select
                        className="form-select"
                        value={carSoundConfig.placement}
                        onChange={(e) =>
                          setCarSoundConfig((prev) => ({
                            ...prev,
                            placement: e.target.value as CarSoundPlacement,
                          }))
                        }
                      >
                        <option value="intro_hook">
                          1️⃣ ПЪРВО Двигател (Старт + Газ), ПОСЛЕ AI Диктор
                        </option>
                        <option value="auto_smart">Умно в пауза (не пречи на говора)</option>
                        <option value="synced_clip">Синхронизирано върху избрания клип</option>
                        <option value="custom_time">Точна секунда по избор</option>
                      </select>
                    </label>

                    {carSoundConfig.placement === "custom_time" ? (
                      <label className="form-field">
                        <span>Старт в секунда</span>
                        <input
                          type="number"
                          step="0.2"
                          min={0}
                          max={Math.max(0, timeline.bodyDurationSec - 0.5)}
                          className="form-input"
                          value={carSoundConfig.customStartSec}
                          onChange={(e) =>
                            setCarSoundConfig((prev) => ({
                              ...prev,
                              customStartSec: Math.max(0, Number(e.target.value) || 0),
                            }))
                          }
                        />
                      </label>
                    ) : (
                      <div style={{ display: "flex", alignItems: "flex-end", gap: 8 }}>
                        <label className="toggle-pill">
                          <input
                            type="checkbox"
                            checked={carSoundConfig.showEngineBadge}
                            onChange={(e) =>
                              setCarSoundConfig((prev) => ({
                                ...prev,
                                showEngineBadge: e.target.checked,
                              }))
                            }
                          />
                          <span>Покажи „ЗВУК НА ДВИГАТЕЛЯ“ на екрана</span>
                        </label>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </section>

          {/* 6. FRAME- & ATMOSPHERE-AWARE HALAL SFX & NATURAL BACKGROUND NOISE STUDIO (FROM PHOTO STUDIO) */}
          <section className="panel">
            <div className="panel-header" style={{ flexWrap: "wrap", gap: 10 }}>
              <div>
                <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Wind size={17} style={{ color: "var(--status-emerald)" }} />
                  6. Фонови SFX & Природна Атмосфера (От Фото Рендера • 0% музика • Авто-синхрон)
                </h2>
                <p>
                  Избира автоматично най-точния природен фонов шум и SFX според кадрите, светлината,
                  Екстериор ↔ Интериор преходите, гласа и двигателя
                </p>
              </div>
              <button
                id="btn-audition-atmosphere-sfx"
                type="button"
                className={`btn btn-sm ${atmosPreviewPlaying ? "btn-primary" : "btn-secondary"}`}
                disabled={
                  !backgroundAudioConfig.sfxEnabled &&
                  liveAtmospherePlan.resolvedExteriorMode === "none"
                }
                onClick={handlePreviewAtmosphereAndSfx}
                title="Чуй 3.2-секунден пример на избраната атмосфера и SFX преходите според текущите кадри"
              >
                {atmosPreviewPlaying ? <Square size={13} /> : <Volume2 size={13} />}{" "}
                {atmosPreviewPlaying ? "Спри примера" : "Чуй атмосфера & SFX"}
              </button>
            </div>

            <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 13 }}>
              {/* Live Frame & Atmosphere Intelligence Summary Card */}
              <div
                style={{
                  padding: "10px 13px",
                  borderRadius: 10,
                  background: "var(--bg-input)",
                  border: "1px solid hsla(154, 64%, 44%, 0.34)",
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
                    flexWrap: "wrap",
                    gap: 6,
                  }}
                >
                  <strong style={{ fontSize: 12.8, color: "var(--status-emerald)" }}>
                    {backgroundAudioConfig.ambienceMode === "auto" ? "🤖 Авто-избор по кадрите: " : "🌿 Избран фон: "}
                    {liveAtmospherePlan.labelBg}
                  </strong>
                  {backgroundAudioConfig.sfxEnabled && liveSfxCues.length > 0 && (
                    <span className="spec-chip" style={{ color: "var(--status-sky)", fontWeight: 700 }}>
                      🎬 {liveSfxCues.length} синхронизирани SFX
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.4 }}>
                  {liveAtmospherePlan.reasonBg}
                </div>

                {backgroundAudioConfig.sfxEnabled && liveSfxCues.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 2 }}>
                    {liveSfxCues.slice(0, 8).map((cue, cIdx) => (
                      <span
                        key={`${cue.kind}_${cIdx}`}
                        className="spec-chip"
                        style={{
                          fontSize: 11,
                          background: "rgba(15, 23, 42, 0.72)",
                          border: "1px solid rgba(148, 163, 184, 0.22)",
                        }}
                      >
                        {cue.timeSec.toFixed(1)}s • {cue.labelBg}
                      </span>
                    ))}
                    {liveSfxCues.length > 8 && (
                      <span className="spec-chip" style={{ fontSize: 11 }}>
                        +{liveSfxCues.length - 8} още
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="two-col-form">
                <label className="form-field">
                  <span>Природен фонов шум (Background Noise • без музика)</span>
                  <select
                    id="clip-select-halal-ambience"
                    className="form-select"
                    value={backgroundAudioConfig.ambienceMode}
                    onChange={(e) =>
                      setBackgroundAudioConfig((prev) => ({
                        ...prev,
                        ambienceMode: e.target.value as HalalAmbienceMode,
                      }))
                    }
                  >
                    <option value="auto">
                      🤖 Автоматично според кадрите и атмосферата (Препоръчано)
                    </option>
                    <option value="outdoor_breeze">
                      🌬️ Лек външен вятър / открит въздух
                    </option>
                    <option value="gentle_rain">
                      🌧️ Тих природен дъжд
                    </option>
                    <option value="cabin_air">
                      🛋️ Тих изолиран салон / шоурум въздух
                    </option>
                    <option value="none">
                      🔇 Без фонов шум (само глас / двигател / SFX)
                    </option>
                  </select>
                </label>

                <label className="form-field">
                  <span>Интензивност спрямо гласа и двигателя</span>
                  <select
                    id="clip-select-halal-level"
                    className="form-select"
                    value={backgroundAudioConfig.level}
                    onChange={(e) =>
                      setBackgroundAudioConfig((prev) => ({
                        ...prev,
                        level: e.target.value as HalalAudioLevel,
                      }))
                    }
                  >
                    <option value="subtle">
                      Деликатно (гласът и двигателят са 100% на преден план)
                    </option>
                    <option value="medium">
                      Умерено / Кино (по-осезаема атмосфера и преходи)
                    </option>
                  </select>
                </label>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                <label className="toggle-pill">
                  <input
                    type="checkbox"
                    checked={backgroundAudioConfig.sfxEnabled}
                    onChange={(e) =>
                      setBackgroundAudioConfig((prev) => ({
                        ...prev,
                        sfxEnabled: e.target.checked,
                      }))
                    }
                  />
                  <span>
                    Натурални SFX от Фото Студиото (затвор, врата, багажник, whip въздух, бутони, салон)
                  </span>
                </label>

                <label className="toggle-pill">
                  <input
                    type="checkbox"
                    checked={backgroundAudioConfig.dynamicZoneCrossfade}
                    disabled={backgroundAudioConfig.ambienceMode === "none"}
                    onChange={(e) =>
                      setBackgroundAudioConfig((prev) => ({
                        ...prev,
                        dynamicZoneCrossfade: e.target.checked,
                      }))
                    }
                  />
                  <span>
                    Истинска акустика Екстериор ↔ Интериор (затваряне на купето заглушава вятъра/дъжда)
                  </span>
                </label>

                <label className="toggle-pill">
                  <input
                    type="checkbox"
                    checked={backgroundAudioConfig.cleanBrollUnderAmbience}
                    disabled={backgroundAudioConfig.ambienceMode === "none"}
                    onChange={(e) =>
                      setBackgroundAudioConfig((prev) => ({
                        ...prev,
                        cleanBrollUnderAmbience: e.target.checked,
                      }))
                    }
                  />
                  <span>Омекоти суровия микрофонен шум от клиповете под чистия фон</span>
                </label>
              </div>
            </div>
          </section>
        </div>

        {/* RIGHT STICKY COLUMN: Multi-Track Timeline + Render + MP4 Player */}
        <aside className="clip-director-aside">
          <div className="panel sticky-render-panel">
            <div className="panel-header">
              <div>
                <h2>Монтажен План & Рендер</h2>
                <p>
                  {timeline.includedClipIndices.length} клипа ({exteriorClipsCount} Екст. / {interiorClipsCount} Инт.) •{" "}
                  {timeline.totalDurationSec.toFixed(1)} сек. • 1080×1920 9:16
                </p>
              </div>
            </div>

            <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {timeline.segments.length > 0 ? (
                <div className="multitrack-box">
                  <div className="track-label">
                    ВИДЕО ({exteriorClipsCount} Екстериор • {interiorClipsCount} Интериор)
                  </div>
                  <div className="track-bar">
                    {timeline.segments.map((seg) => {
                      const pct =
                        ((seg.outEnd - seg.outStart) / Math.max(0.1, timeline.totalDurationSec)) * 100;
                      const srcClip = clips.find((c) => c.clipIndex === seg.clipIndex);
                      const isInt = srcClip?.zone === "interior";
                      return (
                        <div
                          key={`${seg.clipId}_${seg.idx}`}
                          className={`track-block video ${
                            seg.hasHumanSpeech
                              ? "speech"
                              : seg.audioRole === "car_sound"
                                ? "engine"
                                : isInt
                                  ? "interior"
                                  : ""
                          }`}
                          style={{ width: `${Math.max(4, pct)}%` }}
                          title={`Клип #${seg.clipIndex + 1} (${srcClip?.exactBadgeBg || "ЕКСТЕРИОР"}): ${seg.startSec}s–${seg.endSec}s`}
                        >
                          К{seg.clipIndex + 1}
                          {isInt ? "🛋️" : "☀"}
                        </div>
                      );
                    })}
                    {outroEnabled && timeline.outroDurationSec > 0 && (
                      <div
                        className="track-block outro"
                        style={{
                          width: `${Math.max(
                            5,
                            (timeline.outroDurationSec / Math.max(0.1, timeline.totalDurationSec)) * 100,
                          )}%`,
                        }}
                      >
                        IS
                      </div>
                    )}
                  </div>

                  {timeline.speechWindows.length > 0 && (
                    <>
                      <div className="track-label">🎙️ ЧОВЕШКИ ГОВОР (100% чуваем)</div>
                      <div className="track-bar relative">
                        {timeline.speechWindows.map((sw, idx) => (
                          <div
                            key={idx}
                            className="track-abs-block speech"
                            style={{
                              left: `${(sw.outStart / Math.max(0.1, timeline.totalDurationSec)) * 100}%`,
                              width: `${Math.max(
                                3,
                                ((sw.outEnd - sw.outStart) / Math.max(0.1, timeline.totalDurationSec)) *
                                  100,
                              )}%`,
                            }}
                          />
                        ))}
                      </div>
                    </>
                  )}

                  {timeline.carSoundSchedule && carSoundRawBuffer && (
                    <>
                      <div className="track-label">
                        🏎️ ЗВУК НА ДВИГАТЕЛЯ (
                        {timeline.carSoundSchedule.outStart < 0.5
                          ? `1️⃣ ПЪРВИ: ${timeline.carSoundSchedule.outStart.toFixed(1)}s–${timeline.carSoundSchedule.outEnd.toFixed(1)}s`
                          : `${timeline.carSoundSchedule.outStart.toFixed(1)}s–${timeline.carSoundSchedule.outEnd.toFixed(1)}s`}
                        )
                      </div>
                      <div className="track-bar relative">
                        <div
                          className="track-abs-block engine"
                          style={{
                            left: `${(timeline.carSoundSchedule.outStart / Math.max(0.1, timeline.totalDurationSec)) * 100}%`,
                            width: `${Math.max(
                              4,
                              ((timeline.carSoundSchedule.outEnd - timeline.carSoundSchedule.outStart) /
                                Math.max(0.1, timeline.totalDurationSec)) *
                                100,
                            )}%`,
                          }}
                        />
                      </div>
                    </>
                  )}

                  {timeline.narratorStartSec !== null && estTtsDur > 0 && (
                    <>
                      <div className="track-label">
                        🎙️ ПРЕМИУМ БГ TTS (
                        {timeline.carSoundSchedule && timeline.carSoundSchedule.outStart < 0.5
                          ? `2️⃣ ПОСЛЕ: старт ${timeline.narratorStartSec.toFixed(1)}s`
                          : `старт ${timeline.narratorStartSec.toFixed(1)}s`}
                        )
                      </div>
                      <div className="track-bar relative">
                        <div
                          className="track-abs-block speech"
                          style={{
                            background: "linear-gradient(90deg, #38bdf8, #2563eb)",
                            left: `${(timeline.narratorStartSec / Math.max(0.1, timeline.totalDurationSec)) * 100}%`,
                            width: `${Math.max(
                              5,
                              (Math.min(
                                estTtsDur,
                                Math.max(0.5, timeline.bodyDurationSec - timeline.narratorStartSec),
                              ) /
                                Math.max(0.1, timeline.totalDurationSec)) *
                                100,
                            )}%`,
                          }}
                        />
                      </div>
                    </>
                  )}

                  {(liveAtmospherePlan.resolvedExteriorMode !== "none" ||
                    liveSfxCues.length > 0) && (
                    <>
                      <div className="track-label">
                        🌿 ФОНОВ ШУМ & SFX (
                        {liveAtmospherePlan.resolvedExteriorMode !== "none"
                          ? liveAtmospherePlan.resolvedExteriorMode === "gentle_rain"
                            ? "Тих дъжд"
                            : liveAtmospherePlan.resolvedExteriorMode === "cabin_air"
                              ? "Тих салон"
                              : "Външен вятър"
                          : "Без фон"}
                        {liveAtmospherePlan.dynamicZoneCrossfade ? " ↔ Купе" : ""}
                        {liveSfxCues.length > 0 ? ` • ${liveSfxCues.length} SFX` : ""})
                      </div>
                      <div className="track-bar relative">
                        {liveAtmospherePlan.resolvedExteriorMode !== "none" &&
                          expandedAudioShots.map((sh, sIdx) => {
                            const isCabin =
                              sh.zone === "interior" &&
                              (liveAtmospherePlan.dynamicZoneCrossfade ||
                                liveAtmospherePlan.resolvedExteriorMode === "cabin_air");
                            return (
                              <div
                                key={`amb_${sIdx}`}
                                className="track-abs-block"
                                title={
                                  isCabin
                                    ? `${sh.startSec.toFixed(1)}s–${sh.endSec.toFixed(1)}s: Изолиран интериор (купе)`
                                    : `${sh.startSec.toFixed(1)}s–${sh.endSec.toFixed(1)}s: ${liveAtmospherePlan.labelBg}`
                                }
                                style={{
                                  left: `${(sh.startSec / Math.max(0.1, timeline.totalDurationSec)) * 100}%`,
                                  width: `${Math.max(
                                    1.5,
                                    ((sh.endSec - sh.startSec) /
                                      Math.max(0.1, timeline.totalDurationSec)) *
                                      100,
                                  )}%`,
                                  background: isCabin
                                    ? "rgba(14, 165, 233, 0.36)"
                                    : liveAtmospherePlan.resolvedExteriorMode === "gentle_rain"
                                      ? "rgba(96, 165, 250, 0.42)"
                                      : "rgba(16, 185, 129, 0.38)",
                                }}
                              />
                            );
                          })}
                        {liveSfxCues.map((cue, cIdx) => (
                          <div
                            key={`sfx_pin_${cIdx}`}
                            title={`${cue.timeSec.toFixed(2)}s: ${cue.labelBg}`}
                            style={{
                              position: "absolute",
                              top: 1,
                              bottom: 1,
                              width: 3,
                              borderRadius: 2,
                              background: "#fde047",
                              left: `${Math.min(
                                98.8,
                                Math.max(
                                  0.4,
                                  (cue.timeSec / Math.max(0.1, timeline.totalDurationSec)) * 100,
                                ),
                              )}%`,
                            }}
                          />
                        ))}
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div style={{ fontSize: 13, color: "var(--text-muted)", textAlign: "center", padding: 12 }}>
                  Качете видео клипове, за да видите пълния монтажен план (Екстериор + Интериор).
                </div>
              )}

              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <label className="toggle-pill" style={{ borderColor: "rgba(230, 46, 61, 0.45)" }}>
                  <input
                    type="checkbox"
                    checked={speedRampsEnabled}
                    onChange={(e) => setSpeedRampsEnabled(e.target.checked)}
                  />
                  <span>⚡ Cinema Speed Ramps & Whip преходи (Ръчен Pro монтаж)</span>
                </label>

                {/* Pro TikTok Automotive FX Card (3D .cube LUTs, Xfade Transitions, VidStab, CapCut Pro Captions, Colab RIFE) */}
                <div
                  style={{
                    padding: "10px 12px",
                    borderRadius: 12,
                    border: "1px solid rgba(230, 46, 61, 0.36)",
                    background:
                      "linear-gradient(145deg, rgba(17, 21, 33, 0.94), rgba(45, 14, 24, 0.24))",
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
                    <div style={{ fontSize: 12.5, lineHeight: 1.35 }}>
                      <strong style={{ color: "#fda4af" }}>
                        🎬 Pro TikTok Енджин (FFmpeg + GPU + Super Pro Stabilizer)
                      </strong>
                      <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
                        {PRO_TRANSITION_PACK_SPECS[proEdit.transitionPack].nameBg} •{" "}
                        {TIKTOK_CAPTION_STYLE_SPECS[proEdit.captionStyle].nameBg} •{" "}
                        {proEdit.cinemaLutEnabled ? "3D LUT" : "Standard"}
                        {proEdit.stabilizationMode !== "off"
                          ? ` • ${VIDEO_STABILIZATION_SPECS[proEdit.stabilizationMode].nameBg} (${Math.round(proEdit.stabilizationStrength * 100)}%${proEdit.stabilizationHorizonLock ? " + Horizon" : ""})`
                          : ""}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: 11.5 }}
                      disabled={rendering}
                      onClick={() => setShowProFxPanel((v) => !v)}
                    >
                      <Sliders size={13} />{" "}
                      {showProFxPanel ? "Скрий Pro FX" : "Настрой Стабилизатор / Преходи / LUT"}
                    </button>
                  </div>

                  {/* Quick 1-click Super Pro Stabilizer Mode Strip (always visible!) */}
                  {!showProFxPanel && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 5,
                        flexWrap: "wrap",
                        paddingTop: 6,
                        borderTop: "1px solid rgba(255, 255, 255, 0.08)",
                      }}
                    >
                      <span style={{ fontSize: 11, fontWeight: 700, color: "#6ee7b7", marginRight: 2 }}>
                        Стабилизатор:
                      </span>
                      {(
                        ["off", "smooth", "gimbal", "cinema_pro", "tripod_lock"] as VideoStabilizationMode[]
                      ).map((modeId) => {
                        const spec = VIDEO_STABILIZATION_SPECS[modeId];
                        const active = proEdit.stabilizationMode === modeId;
                        return (
                          <button
                            key={modeId}
                            type="button"
                            disabled={rendering}
                            title={spec.descBg}
                            className={`btn btn-sm ${active ? "btn-primary" : "btn-ghost"}`}
                            style={{ fontSize: 11, padding: "3px 8px" }}
                            onClick={() =>
                              setProEdit((prev) => ({
                                ...prev,
                                stabilizationMode: modeId,
                                ...(modeId !== "off"
                                  ? {
                                      stabilizationStrength: spec.recommendedStrength,
                                      stabilizationMaxCropPct: spec.recommendedMaxCropPct,
                                      stabilizationHorizonLock: spec.defaultHorizonLock,
                                    }
                                  : {}),
                              }))
                            }
                          >
                            {spec.nameBg}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {showProFxPanel && (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                        paddingTop: 8,
                        borderTop: "1px solid rgba(255, 255, 255, 0.1)",
                      }}
                    >
                      <SuperProStabilizerPanel
                        proEdit={proEdit}
                        onChangeProEdit={setProEdit}
                        activeClip={activePreviewClip}
                        disabled={rendering}
                        serverHasVidstab={liveCloudInfo?.proFx?.vidstab !== false}
                      />

                      <div>
                        <div style={{ fontSize: 11.5, fontWeight: 700, color: "#e2e8f0", marginBottom: 5 }}>
                          Преходи между клиповете (Zero-Drift Xfade)
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                          {(
                            ["pro_auto", "whip_pan", "zoom_punch", "luxury_blur", "hard_cut"] as ProTransitionPackId[]
                          ).map((packId) => {
                            const spec = PRO_TRANSITION_PACK_SPECS[packId];
                            const active = proEdit.transitionPack === packId;
                            return (
                              <button
                                key={packId}
                                type="button"
                                disabled={rendering}
                                title={spec.descBg}
                                className={`btn btn-sm ${active ? "btn-primary" : "btn-ghost"}`}
                                style={{ fontSize: 11.5, padding: "5px 9px" }}
                                onClick={() =>
                                  setProEdit((prev) => ({ ...prev, transitionPack: packId }))
                                }
                              >
                                {spec.nameBg}
                              </button>
                            );
                          })}
                        </div>
                        <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                          {PRO_TRANSITION_PACK_SPECS[proEdit.transitionPack].descBg}
                        </div>
                      </div>

                      <div>
                        <div style={{ fontSize: 11.5, fontWeight: 700, color: "#e2e8f0", marginBottom: 5 }}>
                          Стил на TikTok субтитрите
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                          {(
                            ["capcut_pro", "luxury_glass", "minimal_editorial"] as TikTokCaptionStyleId[]
                          ).map((styleId) => {
                            const spec = TIKTOK_CAPTION_STYLE_SPECS[styleId];
                            const active = proEdit.captionStyle === styleId;
                            return (
                              <button
                                key={styleId}
                                type="button"
                                disabled={rendering}
                                title={spec.descBg}
                                className={`btn btn-sm ${active ? "btn-primary" : "btn-ghost"}`}
                                style={{ fontSize: 11.5, padding: "5px 9px" }}
                                onClick={() =>
                                  setProEdit((prev) => ({ ...prev, captionStyle: styleId }))
                                }
                              >
                                {spec.nameBg}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <div>
                          <div style={{ fontSize: 11.5, fontWeight: 700, color: "#cbd5e1", marginBottom: 4 }}>
                            💨 Автоматичен Pro Motion Blur (180° / 270° кино затвор — маха ниския FPS ефект):
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                            {(
                              ["off", "ramps_only", "pro_auto", "cinema_180", "silky_270"] as VideoMotionBlurMode[]
                            ).map((modeId) => {
                              const spec = VIDEO_MOTION_BLUR_SPECS[modeId];
                              const active = (proEdit.motionBlurMode || "pro_auto") === modeId;
                              return (
                                <button
                                  key={modeId}
                                  type="button"
                                  disabled={rendering}
                                  title={spec.descBg}
                                  className={`btn btn-sm ${active ? "btn-primary" : "btn-ghost"}`}
                                  style={{ fontSize: 11.5, padding: "5px 9px" }}
                                  onClick={() =>
                                    setProEdit((prev) => ({
                                      ...prev,
                                      motionBlurMode: modeId,
                                      motionBlurOnRamps: modeId !== "off",
                                    }))
                                  }
                                >
                                  {spec.nameBg}
                                </button>
                              );
                            })}
                          </div>
                          <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 4 }}>
                            {VIDEO_MOTION_BLUR_SPECS[proEdit.motionBlurMode || "pro_auto"].descBg}
                          </div>
                        </div>

                        <label className="toggle-pill" style={{ fontSize: 12 }}>
                          <input
                            type="checkbox"
                            disabled={rendering}
                            checked={proEdit.cinemaLutEnabled}
                            onChange={(e) =>
                              setProEdit((prev) => ({ ...prev, cinemaLutEnabled: e.target.checked }))
                            }
                          />
                          <span>🎨 Кино 3D .cube LUT + FidelityFX CAS острота (1:1 WebGL/FFmpeg)</span>
                        </label>
                        <label className="toggle-pill" style={{ fontSize: 12 }}>
                          <input
                            type="checkbox"
                            disabled={rendering}
                            checked={proEdit.dynamicCameraMotion}
                            onChange={(e) =>
                              setProEdit((prev) => ({ ...prev, dynamicCameraMotion: e.target.checked }))
                            }
                          />
                          <span>🎥 Плавен DJI Gimbal микро-зум на клиповете</span>
                        </label>
                        <label className="toggle-pill" style={{ fontSize: 12 }}>
                          <input
                            type="checkbox"
                            disabled={rendering}
                            checked={proEdit.rifeSlowMoEnabled}
                            onChange={(e) =>
                              setProEdit((prev) => ({ ...prev, rifeSlowMoEnabled: e.target.checked }))
                            }
                          />
                          <span>
                            ⚡ RIFE AI 2× Slow-Mo на Colab T4 GPU
                            {liveCloudInfo?.proFx?.rifeGpu ? " (🟢 Активен на GPU!)" : ""}
                          </span>
                        </label>
                      </div>
                    </div>
                  )}
                </div>

                <label className="toggle-pill">
                  <input
                    type="checkbox"
                    checked={brandingEnabled}
                    onChange={(e) => setBrandingEnabled(e.target.checked)}
                  />
                  <span>TikTok Safe-Zone Брандинг + Цена & Лизинг</span>
                </label>
                <label className="toggle-pill">
                  <input
                    type="checkbox"
                    checked={zoneIndicatorEnabled}
                    onChange={(e) => setZoneIndicatorEnabled(e.target.checked)}
                  />
                  <span>Индикатор ЕКСТЕРИОР / ИНТЕРИОР (под Search бара)</span>
                </label>
                <label className="toggle-pill">
                  <input
                    type="checkbox"
                    checked={subtitlesEnabled}
                    onChange={(e) => setSubtitlesEnabled(e.target.checked)}
                  />
                  <span>Синхронизирани Kinetic БГ субтитри (Acoustic Sync)</span>
                </label>
                <label className="toggle-pill">
                  <input
                    type="checkbox"
                    checked={outroEnabled}
                    onChange={(e) => setOutroEnabled(e.target.checked)}
                  />
                  <span>Финална визитка IS AUTO (2.4 сек.)</span>
                </label>
              </div>

              <OverlayLayoutControls
                value={proEdit.overlayLayout}
                defaultLayout={DEFAULT_CLIP_OVERLAY_LAYOUT}
                onChange={(patch) =>
                  setProEdit((prev) =>
                    normalizeProEditConfig({
                      ...prev,
                      overlayLayout: {
                        ...(prev.overlayLayout || DEFAULT_CLIP_OVERLAY_LAYOUT),
                        ...patch,
                      },
                    }),
                  )
                }
                onReset={() =>
                  setProEdit((prev) =>
                    normalizeProEditConfig({
                      ...prev,
                      overlayLayout: { ...DEFAULT_CLIP_OVERLAY_LAYOUT },
                    }),
                  )
                }
                compact
              />

              {/* 60 FPS Smoothness Selector + 24/7 Cloud & Google Colab NVIDIA T4 GPU Card */}
              <div
                style={{
                  padding: "11px 12px",
                  borderRadius: 12,
                  border: "1px solid rgba(56, 189, 248, 0.35)",
                  background:
                    "linear-gradient(145deg, rgba(15, 23, 42, 0.92), rgba(8, 47, 73, 0.28))",
                  display: "flex",
                  flexDirection: "column",
                  gap: 9,
                }}
              >
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${targetFps === 60 ? "btn-primary" : "btn-ghost"}`}
                    style={{ flex: 1, justifyContent: "center", fontWeight: 700 }}
                    disabled={rendering}
                    onClick={() => setTargetFps(60)}
                  >
                    ⚡ 60 FPS Ultra Smooth
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${targetFps === 30 ? "btn-primary" : "btn-ghost"}`}
                    style={{ flex: 1, justifyContent: "center" }}
                    disabled={rendering}
                    onClick={() => setTargetFps(30)}
                  >
                    🎬 30 FPS HD
                  </button>
                </div>

                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                    fontSize: 12,
                  }}
                >
                  <div style={{ color: "#bae6fd", lineHeight: 1.4, flex: 1, minWidth: 170 }}>
                    {liveCloudInfo?.gpuAccelerated ? (
                      <>
                        <Cpu
                          size={13}
                          style={{ verticalAlign: "text-bottom", marginRight: 5, color: "#34d399" }}
                        />
                        <strong style={{ color: "#6ee7b7" }}>
                          ⚡ Активен GPU: {liveCloudInfo.gpuName || "NVIDIA T4"} (
                          {liveCloudInfo.videoEncoder})
                        </strong>{" "}
                        — турбо {targetFps} FPS рендер
                      </>
                    ) : liveCloudInfo ? (
                      <>
                        <Cloud
                          size={13}
                          style={{ verticalAlign: "text-bottom", marginRight: 5, color: "#38bdf8" }}
                        />
                        <strong>☁️ Сървърен {targetFps} FPS рендер</strong> — продължава и при
                        затворен Safari
                      </>
                    ) : isGitHub24x7CloudRenderConfigured(settings) ? (
                      !hasDirectGitHubCloudToken(settings) &&
                      includedClipsTotalBytes > MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES ? (
                        <>
                          <Cloud
                            size={13}
                            style={{ verticalAlign: "text-bottom", marginRight: 5, color: "#fbbf24" }}
                          />
                          <strong style={{ color: "#fde68a" }}>
                            📱 Локален {targetFps} FPS рендер на устройството (
                            {Math.round(includedClipsTotalBytes / (1024 * 1024))} MB &gt;{" "}
                            {Math.round(MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES / (1024 * 1024))} MB облачен
                            лимит)
                          </strong>{" "}
                          — при излизане от сайта използвайте <strong>Фонов PiP режим</strong> или
                          Colab T4 GPU за 24/7 рендер на партиди над 500 MB.
                        </>
                      ) : (
                        <>
                          <Cloud
                            size={13}
                            style={{ verticalAlign: "text-bottom", marginRight: 5, color: "#38bdf8" }}
                          />
                          <strong style={{ color: "#7dd3fc" }}>
                            ☁️ 24/7 Облачен Сървър АКТИВЕН БЕЗ токен (до 500 MB)
                          </strong>{" "}
                          — рендира на {targetFps} FPS дори при затворен iPhone!
                        </>
                      )
                    ) : (
                      <>
                        <Cloud
                          size={13}
                          style={{ verticalAlign: "text-bottom", marginRight: 5, color: "#94a3b8" }}
                        />
                        Локален {targetFps} FPS WebCodecs • Включете{" "}
                        <strong>24/7 Облак / Colab GPU</strong> за рендер при затворен iPhone
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: 11.5 }}
                    onClick={() => setShowQuickCloudSetup((prev) => !prev)}
                  >
                    {showQuickCloudSetup ? "Скрий GPU опции" : "⚡ Colab T4 GPU / Опции"}
                  </button>
                </div>

                {showQuickCloudSetup && (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                      paddingTop: 8,
                      borderTop: "1px solid rgba(148, 163, 184, 0.2)",
                      fontSize: 12,
                    }}
                  >
                    <div style={{ color: "#a7f3d0", fontSize: 11.5, lineHeight: 1.4 }}>
                      ✅ <strong>24/7 Облакът до 500 MB вече работи автоматично БЕЗ GitHub токен!</strong>{" "}
                      За още по-бърз турбо GPU рендер можете по избор да пуснете 1-Click Google Colab T4 GPU:
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <a
                        href={COLAB_GPU_NOTEBOOK_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-secondary btn-sm"
                        style={{
                          flex: 1,
                          justifyContent: "center",
                          borderColor: "rgba(52, 211, 153, 0.45)",
                          color: "#6ee7b7",
                          fontSize: 11.5,
                        }}
                      >
                        <Cpu size={13} /> 1-Click Google Colab T4 GPU <ExternalLink size={11} />
                      </a>
                      <a
                        href={GITHUB_NEW_TOKEN_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-ghost btn-sm"
                        style={{
                          flex: 1,
                          justifyContent: "center",
                          color: "#7dd3fc",
                          fontSize: 11.5,
                        }}
                      >
                        Директен GitHub Токен (не е нужен) <ExternalLink size={11} />
                      </a>
                    </div>

                    <input
                      type="password"
                      className="form-input"
                      style={{ fontSize: 12.5, padding: "8px 10px" }}
                      placeholder="Директен GitHub Токен (НЕ е нужен — 24/7 Облакът до 500 MB работи автоматично)"
                      value={quickGhToken}
                      onChange={(e) => setQuickGhToken(e.target.value)}
                    />
                    <input
                      className="form-input"
                      style={{ fontSize: 12.5, padding: "8px 10px" }}
                      placeholder="Colab T4 GPU Tunnel URL (по избор: https://xxxx.trycloudflare.com)"
                      value={quickColabUrl}
                      onChange={(e) => setQuickColabUrl(e.target.value)}
                    />

                    {onSaveSettings && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        style={{ justifyContent: "center" }}
                        disabled={quickCloudSaving}
                        onClick={() => void handleSaveQuickCloudSetup()}
                      >
                        <Save size={13} />{" "}
                        {quickCloudSaving
                          ? "Проверявам и запазвам..."
                          : "Запази и активирай 24/7 Облак & GPU"}
                      </button>
                    )}

                    {quickCloudStatus && (
                      <div
                        style={{
                          padding: "7px 9px",
                          borderRadius: 8,
                          background: quickCloudStatus.ok
                            ? "rgba(16, 185, 129, 0.14)"
                            : "rgba(239, 68, 68, 0.15)",
                          color: quickCloudStatus.ok ? "#6ee7b7" : "#fca5a5",
                          fontSize: 11.5,
                        }}
                      >
                        {quickCloudStatus.text}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {manualResumeCheckpoint && !rendering && (
                <div
                  className="alert-banner info"
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    fontSize: 12.5,
                    padding: "10px 12px",
                  }}
                >
                  <div>
                    <strong>Открито е незавършено видео при затваряне на браузъра</strong> (
                    {manualResumeCheckpoint.customTitle || "IS AUTO Варна"})
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        primeFirstClipVideoDecoderForRender(clips, timeline);
                        const preUnlockedKeepAlive = startIosBackgroundRenderKeepAlive(
                          manualResumeCheckpoint.customTitle ||
                            customTitle ||
                            selectedCar?.title ||
                            "IS AUTO Варна",
                        );
                        void runClipRenderWithPersistence({
                          isAutoResume: true,
                          checkpoint: manualResumeCheckpoint,
                          clips,
                          carSoundRawBuffer,
                          preUnlockedKeepAlive,
                        });
                      }}
                    >
                      <Play size={13} /> Довърши видеото
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void handleCancelRender()}
                    >
                      Откажи
                    </button>
                  </div>
                </div>
              )}

              {/* Always-available Full Video Preview Player launch button */}
              {includedClipsCount > 0 && (
                <button
                  id="btn-open-full-video-player"
                  type="button"
                  className="btn btn-primary"
                  style={{
                    width: "100%",
                    padding: "11px 14px",
                    fontWeight: 800,
                    background: "linear-gradient(135deg, #0284c7 0%, #2563eb 100%)",
                    borderColor: "rgba(56, 189, 248, 0.5)",
                  }}
                  disabled={rendering || timeline.segments.length === 0}
                  onClick={() => setFullPlayerOpen(true)}
                  title="Отвори целия плеър: гледай цялото видео с всички кадри, Slow/Fast-Mo, субтитри и диктор"
                >
                  <Tv size={16} /> Цял плеър — Гледай цялото видео ({timeline.segments.length} кадъра •{" "}
                  {timeline.totalDurationSec.toFixed(1)}s)
                </button>
              )}

              {/* Shot ↔ narration plan: see & edit which text is spoken over each clip BEFORE rendering */}
              {voiceConfig.mode !== "human_only" &&
                voiceConfig.aiVoiceChoice !== "none" &&
                includedClipsCount > 0 &&
                (shotPlan && shotPlan.length > 0 ? (
                  <>
                    <ShotPlanEditor
                      rows={shotPlan}
                      clips={clips}
                      timelineSegments={timeline.segments}
                      active={isShotPlanActive}
                      disabled={rendering}
                      missingClipCount={shotPlanMissingClipCount}
                      onTextChange={handleShotPlanTextChange}
                      onMove={handleShotPlanMove}
                      onClipChange={handleShotPlanClipChange}
                      onOpenTrimPlayer={(rowIdx) => setShotTrimModalRowIdx(rowIdx)}
                      onClearRowTrim={handleShotPlanClearRowTrim}
                      onSpeedChange={handleShotPlanRowSpeedChange}
                      onOpenFullPlayer={() => setFullPlayerOpen(true)}
                      onDuplicateRow={handleShotPlanDuplicateRow}
                      onRemoveRow={handleShotPlanRemoveRow}
                      onResetRowText={handleShotPlanResetRowText}
                      onRebuild={handleBuildShotPlan}
                      onAlignText={handleAlignTextToClips}
                      hasCarSoundLoaded={Boolean(carSoundRawBuffer || carSoundConfig.enabled)}
                      onEnableEngineIntro={() => {
                        if (carSoundRawBuffer || (carSoundConfig.enabled && carSoundConfig.durationSec > 0.2)) {
                          setCarSoundConfig((prev) => ({
                            ...prev,
                            enabled: true,
                            placement: "intro_hook",
                            durationSec:
                              prev.durationSec > 0.2
                                ? prev.durationSec
                                : Math.round((carSoundRawBuffer?.duration || 4.5) * 100) / 100,
                          }));
                        } else if (typeof document !== "undefined") {
                          const sec = document.getElementById("section-car-engine-sound");
                          sec?.scrollIntoView({ behavior: "smooth", block: "center" });
                        }
                      }}
                    />
                    {shotTrimModalRowIdx !== null &&
                      shotPlan[shotTrimModalRowIdx] &&
                      (() => {
                        const modalRow = shotPlan[shotTrimModalRowIdx];
                        const isModalEngineIntro = isEngineIntroRow(modalRow);
                        const modalClip = clips.find((c) => c.clipId === modalRow.clipIds[0]);
                        if (!modalClip) return null;
                        const hasRowTrim =
                          typeof modalRow.trimStartSec === "number" &&
                          typeof modalRow.trimEndSec === "number" &&
                          modalRow.trimEndSec > modalRow.trimStartSec + 0.25;
                        const cachedModalNar = isModalEngineIntro
                          ? null
                          : playerNarrationCacheRef.current?.bundle;
                        const cachedModalWin = cachedModalNar
                          ? resolveShotRowNarrationWindow(
                              shotPlan,
                              shotTrimModalRowIdx,
                              cachedModalNar.durationSec,
                              cachedModalNar.wordTimings,
                            )
                          : null;
                        const estDur = isModalEngineIntro
                          ? Math.max(
                              0.5,
                              calcEffectiveEngineIntroDurationSec(carSoundConfig) ||
                                modalRow.engineSoundDurationSec ||
                                4.5,
                            )
                          : cachedModalWin
                            ? Math.max(
                                0.3,
                                Math.round((cachedModalWin.endSec - cachedModalWin.startSec) * 100) / 100,
                              )
                            : Math.max(0.5, estimateRowSpeechDurationSec(modalRow.text));
                        const modalEffectiveSpeed =
                          typeof modalRow.speed === "number" && Number.isFinite(modalRow.speed)
                            ? modalRow.speed
                            : !isModalEngineIntro &&
                                typeof modalClip.customSpeed === "number" &&
                                Number.isFinite(modalClip.customSpeed)
                              ? modalClip.customSpeed
                              : 1.0;
                        const liveModalSeg = !hasRowTrim
                          ? findLiveSegmentForShotRow(timeline.segments, shotPlan, shotTrimModalRowIdx)
                          : null;
                        const modalSpeechDefault =
                          !hasRowTrim && !liveModalSeg
                            ? computeSpeechMatchedTrimWindow({
                                clipDurationSec: modalClip.duration,
                                speechDurationSec: estDur,
                                speed: modalEffectiveSpeed,
                                anchorCenterSec:
                                  modalRow.autoTrimStartSec != null && modalRow.autoTrimEndSec != null
                                    ? (modalRow.autoTrimStartSec + modalRow.autoTrimEndSec) / 2
                                    : modalClip.optimalStartSec != null &&
                                        modalClip.optimalEndSec != null
                                      ? (modalClip.optimalStartSec + modalClip.optimalEndSec) / 2
                                      : undefined,
                              })
                            : null;
                        const initialStart = hasRowTrim
                          ? modalRow.trimStartSec!
                          : !isModalEngineIntro && modalClip.manualTrimLocked
                            ? modalClip.trimStartSec
                            : (liveModalSeg?.startSec ??
                                modalSpeechDefault?.startSec ??
                                modalRow.autoTrimStartSec ??
                                modalClip.trimStartSec);
                        const initialEnd = hasRowTrim
                          ? modalRow.trimEndSec!
                          : !isModalEngineIntro && modalClip.manualTrimLocked
                            ? modalClip.trimEndSec
                            : (liveModalSeg?.endSec ??
                                modalSpeechDefault?.endSec ??
                                modalRow.autoTrimEndSec ??
                                modalClip.trimEndSec);
                        const prevRowIdx = findAdjacentPlayableShotRow(shotTrimModalRowIdx, -1);
                        const nextRowIdx = findAdjacentPlayableShotRow(shotTrimModalRowIdx, 1);
                        return (
                          <ClipTrimPlayer
                            mode="modal"
                            clip={modalClip}
                            colorGrade={colorGrade}
                            trimStartSec={initialStart}
                            trimEndSec={initialEnd}
                            isManualLocked={
                              hasRowTrim || (!isModalEngineIntro && Boolean(modalClip.manualTrimLocked))
                            }
                            onTrimChange={(nextStart, nextEnd, opts) =>
                              handleShotPlanRowTrimChange(
                                shotTrimModalRowIdx,
                                nextStart,
                                nextEnd,
                                opts,
                              )
                            }
                            onDurationResolved={(realDur) =>
                              updateClip(modalClip.clipIndex, { duration: realDur })
                            }
                            onResetAuto={() => handleShotPlanClearRowTrim(shotTrimModalRowIdx)}
                            speed={modalRow.speed}
                            autoSpeed={
                              isModalEngineIntro
                                ? modalRow.autoSpeed
                                : (modalRow.autoSpeed ?? modalClip.customSpeed)
                            }
                            onSpeedChange={(nextSpeed) =>
                              handleShotPlanRowSpeedChange(shotTrimModalRowIdx, nextSpeed)
                            }
                            shotContext={{
                              rowNumber: shotTrimModalRowIdx + 1,
                              narrationText: isModalEngineIntro ? "" : modalRow.text,
                              estimatedDurationSec: estDur,
                              isEngineIntro: isModalEngineIntro,
                            }}
                            shotNavigation={{
                              currentIndex: shotTrimModalRowIdx,
                              totalCount: shotPlan.length,
                              hasPrev: prevRowIdx !== null,
                              hasNext: nextRowIdx !== null,
                              onPrev: () => {
                                if (prevRowIdx !== null) setShotTrimModalRowIdx(prevRowIdx);
                              },
                              onNext: () => {
                                if (nextRowIdx !== null) setShotTrimModalRowIdx(nextRowIdx);
                              },
                            }}
                            onLoadShotNarration={
                              isModalEngineIntro
                                ? carSoundRawBuffer || modalClip.hasAudioTrack
                                  ? loadEngineIntroAudioSlice
                                  : undefined
                                : () => loadShotNarrationSlice(shotPlan, shotTrimModalRowIdx)
                            }
                            onOpenFullPlayer={() => {
                              setShotTrimModalRowIdx(null);
                              setFullPlayerOpen(true);
                            }}
                            onClose={() => setShotTrimModalRowIdx(null)}
                          />
                        );
                      })()}
                  </>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <button
                    id="btn-align-text-to-clips"
                    type="button"
                    className="btn btn-secondary"
                    style={{ width: "100%", padding: "10px 14px", fontWeight: 700 }}
                    disabled={rendering || !voiceoverText.trim()}
                    onClick={handleAlignTextToClips}
                    title="Подравня текста към качените клипове: без изречения за неща, които не се виждат, и с текст за всеки клип"
                  >
                    <Sparkles size={16} /> Подравни текста към клиповете
                  </button>
                  <button
                    id="btn-open-shot-plan"
                    type="button"
                    className="btn btn-secondary"
                    style={{ width: "100%", padding: "10px 14px", fontWeight: 700 }}
                    disabled={rendering || !voiceoverText.trim()}
                    onClick={handleBuildShotPlan}
                    title="Виж какъв текст казва дикторът върху всеки клип и го редактирай преди рендиране"
                  >
                    <Clapperboard size={16} /> Сценарий по кадри — виж и редактирай текста за всеки клип
                  </button>
                  </div>
                ))}

              {fullPlayerOpen && includedClipsCount > 0 && timeline.segments.length > 0 && (
                <FullTimelinePreviewPlayer
                  timeline={timeline}
                  clips={clips}
                  shotPlan={isShotPlanActive ? shotPlan : null}
                  colorGrade={colorGrade}
                  voiceConfig={voiceConfig}
                  voiceoverText={voiceoverText}
                  carSoundConfig={carSoundConfig}
                  carSoundRawBuffer={carSoundRawBuffer}
                  outroEnabled={outroEnabled}
                  customTitle={customTitle}
                  customPriceEur={customPriceEur}
                  selectedCar={selectedCar}
                  zoneIndicatorEnabled={zoneIndicatorEnabled}
                  subtitlesEnabled={subtitlesEnabled}
                  brandingEnabled={brandingEnabled}
                  proEdit={proEdit}
                  onUpdateProEdit={setProEdit}
                  initialNarrationBundle={activeSyncedNarrationBundle}
                  onLoadFullNarration={loadFullNarrationForPlayer}
                  onEditShotRow={(rowIdx) => {
                    if (shotPlan && shotPlan[rowIdx]) {
                      setShotTrimModalRowIdx(rowIdx);
                    }
                  }}
                  onEditClip={(clipIdx) => focusClipInPlayer(clipIdx)}
                  onClose={() => setFullPlayerOpen(false)}
                />
              )}

              {/* Pre-Render Script Review & Direct Edit Card right above Render Button */}
              {voiceConfig.mode !== "human_only" && voiceConfig.aiVoiceChoice !== "none" && (
                <div
                  id="pre-render-script-editor-card"
                  style={{
                    padding: 11,
                    borderRadius: 10,
                    background: "var(--bg-input)",
                    border: "1px solid hsla(210, 90%, 60%, 0.38)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 6,
                    }}
                  >
                    <strong
                      style={{
                        fontSize: 12.5,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <Pencil size={13} style={{ color: "var(--status-sky)" }} /> Текст преди
                      рендиране
                      {includedClipsCount > 0
                        ? ` (🎬 ${includedClipsCount} ${includedClipsCount === 1 ? "клип" : "клипа"})`
                        : ""}
                      {voiceoverManuallyEdited ? " (🔒 Запазен)" : ""}
                    </strong>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ padding: "3px 8px", fontSize: 11.5 }}
                        disabled={generatingAiScript || rendering}
                        onClick={() => void handleGenerateAiVoiceoverScript()}
                        title={
                          includedClipsCount > 0
                            ? "Напиши нов професионален сценарий с избрания AI модел строго по анализираните клипове"
                            : "Напиши нов рекламен текст с избрания AI модел"
                        }
                      >
                        <Wand2 size={12} />{" "}
                        {generatingAiScript
                          ? "Пише..."
                          : includedClipsCount > 0
                            ? "✨ AI по клиповете"
                            : "✨ AI Текст"}
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${voiceAuditionState === "playing" ? "btn-primary" : "btn-ghost"}`}
                        style={{ padding: "3px 8px", fontSize: 11.5 }}
                        disabled={
                          voiceAuditionState === "synthesizing" ||
                          !voiceoverText.trim() ||
                          rendering
                        }
                        onClick={() => void handleAuditionNarratorVoice()}
                        title="Чуй единния Премиум TTS глас преди рендиране"
                      >
                        {voiceAuditionState === "playing" ? (
                          <Square size={12} />
                        ) : (
                          <Volume2 size={12} />
                        )}{" "}
                        {voiceAuditionState === "synthesizing"
                          ? "Синтез..."
                          : voiceAuditionState === "playing"
                            ? "Спри"
                            : "Чуй"}
                      </button>
                    </div>
                  </div>

                  <textarea
                    id="textarea-pre-render-voiceover"
                    className="form-textarea"
                    rows={4}
                    disabled={rendering}
                    value={voiceoverText}
                    onChange={(e) => applyManualVoiceoverEdit(e.target.value)}
                    placeholder="Проверете или редактирайте текста за диктора и субтитрите тук преди да натиснете Рендирай..."
                    style={{ fontSize: 12.5, lineHeight: 1.45 }}
                  />

                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 6,
                      fontSize: 11,
                      color: "var(--text-secondary)",
                    }}
                  >
                    <span>
                      🎙️ 1 единен глас за цялото видео • ~
                      {Math.max(
                        0,
                        Math.round(
                          (voiceoverText.trim().split(/\s+/).filter(Boolean).length / 2.45) * 10,
                        ) / 10,
                      )}{" "}
                      сек. говор
                    </span>
                    {voiceoverManuallyEdited && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ padding: "2px 6px", fontSize: 11 }}
                        disabled={rendering}
                        onClick={() => void handleGenerateAiVoiceoverScript("template_bg")}
                      >
                        <RotateCcw size={11} />{" "}
                        {includedClipsCount > 0 ? "Върни по клиповете" : "Върни по обявата"}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <button
                id="btn-render-unified-clips"
                type="button"
                className="btn btn-primary"
                style={{ width: "100%", padding: "13px 18px", fontSize: 15, fontWeight: 800 }}
                disabled={rendering || includedClipsCount === 0}
                onClick={() => void handleStartRender()}
              >
                <Film size={18} />
                {rendering
                  ? isAutoResumedRender
                    ? `Довършвам видеото (${targetFps} FPS)... ${renderPct}%`
                    : `Рендирам (${targetFps} FPS)... ${renderPct}%`
                  : uploadQueueSnap.active && uploadQueueSnap.pendingCount > 0
                    ? `Рендирай 1080×1920 • ${targetFps} FPS (${includedClipsCount} готови, +${uploadQueueSnap.pendingCount} се качват)`
                    : `Рендирай 1080×1920 • ${targetFps} FPS MP4 (${includedClipsCount} клипа)`}
              </button>

              {uploadQueueSnap.active && !rendering && (
                <div
                  style={{
                    fontSize: 12,
                    color: uploadQueueSnap.allStagedOnDisk
                      ? "var(--status-emerald)"
                      : "var(--status-sky)",
                    lineHeight: 1.4,
                  }}
                >
                  {uploadQueueSnap.allStagedOnDisk
                    ? `✅ ${uploadQueueSnap.stagedOnDiskCount}/${uploadQueueSnap.totalCount} клипа са запазени — качват се сами във фон (${uploadQueueSnap.overallPct}%). Можете да излезете от сайта.`
                    : `💾 Запазвам ${uploadQueueSnap.stagedOnDiskCount}/${uploadQueueSnap.totalCount} клипа на устройството (${uploadQueueSnap.overallPct}%)...`}
                </div>
              )}

              {rendering && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div className="progress-bar-track">
                    <div className="progress-bar-fill" style={{ width: `${renderPct}%` }} />
                  </div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ fontSize: 12, color: "var(--text-secondary)", flex: 1, minWidth: 160 }}>
                      {renderStage}
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      {!isServerDetachedRender && pipSupported && (
                        <button
                          type="button"
                          className={`btn btn-sm ${pipActive ? "btn-secondary" : "btn-primary"}`}
                          style={
                            pipActive
                              ? {
                                  borderColor: "rgba(52, 211, 153, 0.55)",
                                  color: "#6ee7b7",
                                }
                              : {
                                  background: "linear-gradient(135deg, #0284c7 0%, #2563eb 100%)",
                                  borderColor: "rgba(56, 189, 248, 0.55)",
                                  fontWeight: 700,
                                }
                          }
                          onClick={() => void handleToggleBackgroundPip()}
                          title="Отвори малък плаващ прозорец на iPhone/екрана, за да продължи рендирането без прекъсване докато Safari е минимизиран"
                        >
                          <Film size={12} />{" "}
                          {pipActive ? "✅ Фонов PiP активен" : "📌 Фонов PiP (излизане от сайта)"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => void handleCancelRender()}
                        title="Спри текущото рендиране"
                      >
                        <Square size={12} /> Спри
                      </button>
                    </div>
                  </div>
                  <button
                    id="btn-abort-clip-render"
                    type="button"
                    className="btn btn-secondary"
                    style={{
                      width: "100%",
                      justifyContent: "center",
                      padding: "10px 14px",
                      borderColor: "rgba(239, 68, 68, 0.7)",
                      background: "rgba(239, 68, 68, 0.18)",
                      color: "#fecaca",
                      fontWeight: 800,
                    }}
                    onClick={() => void handleCancelRender()}
                  >
                    <Square size={14} /> ✕ АНУЛИРАЙ РЕНДИРАНЕТО
                  </button>
                  <div
                    style={{
                      fontSize: 11.5,
                      color: "var(--text-muted)",
                      lineHeight: 1.45,
                    }}
                  >
                    {isServerDetachedRender
                      ? "☁️ Сървърен фонов режим: клиповете вече се рендират на сървъра — можете спокойно да затворите Safari или да заключите телефона!"
                      : "⚡ Фонов iOS режим + запис по клипове: включете „Фонов PiP режим“ ако излизате от Safari, а всеки завършен клип се записва мигновено на устройството (при затваряне продължава директно от последния клип, без рестарт от 4%)."}
                  </div>
                </div>
              )}

              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  id="btn-reset-clip-studio"
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ flex: 1, justifyContent: "center" }}
                  onClick={() => void handleResetEntireClipStudio()}
                  title="Анулира текущия рендер/анализ и изчиства качените клипове, звука на двигателя и кеша на Видео Студиото"
                >
                  <RotateCcw size={13} /> Анулирай Студиото
                </button>
                <button
                  id="btn-clear-downloads-studio"
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{
                    flex: 1,
                    justifyContent: "center",
                    borderColor: "rgba(239, 68, 68, 0.45)",
                    color:
                      renderResult || readyDownloadsCount > 0 ? "#fca5a5" : undefined,
                  }}
                  disabled={!renderResult && readyDownloadsCount === 0 && !rendering}
                  onClick={() => void handleCancelAllDownloadsFromClipStudio()}
                  title="Анулира и изтрива всички запазени готови видеа и изтегляния от устройството"
                >
                  <Trash2 size={13} /> Анулирай Изтеглянията
                  {readyDownloadsCount > 0 ? ` (${readyDownloadsCount})` : ""}
                </button>
              </div>

              {renderResult && (
                <div className="rendered-output-box">
                  <div className="alert-banner success" style={{ fontSize: 12.5, padding: "8px 10px" }}>
                    <CheckCircle2 size={14} /> Запазено на устройството!{" "}
                    {renderResult.clipsRenderedCount} клипа • {renderResult.durationSec.toFixed(1)}s
                    • {renderResult.fps || targetFps} FPS • {renderResult.sizeMb} MB
                  </div>

                  <video
                    key={renderResult.url}
                    src={renderResult.url}
                    controls
                    playsInline
                    preload="auto"
                    poster={renderResult.coverUrl || activePreviewClip?.thumbDataUrl}
                    onLoadedMetadata={(e) => {
                      e.currentTarget.muted = false;
                      if (e.currentTarget.volume === 0) {
                        e.currentTarget.volume = 1;
                      }
                    }}
                    className="rendered-vertical-player"
                  />

                  <button
                    type="button"
                    onClick={(e) =>
                      void downloadMediaSafely(
                        {
                          kind: "video",
                          jobId: renderResult.jobId,
                          blob: renderResult.blob,
                          url: renderResult.url,
                          ext: renderResult.ext,
                          mimeType: renderResult.ext === "webm" ? "video/webm" : "video/mp4",
                          fileName: `IS_AUTO_${customTitle || "video"}`,
                        },
                        e,
                      )
                    }
                    className="btn btn-primary"
                    style={{ width: "100%", justifyContent: "center" }}
                  >
                    <Download size={16} /> Изтегли 1080×1920 {renderResult.ext.toUpperCase()}
                  </button>

                  <button
                    id="btn-delete-rendered-clip-video"
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{
                      width: "100%",
                      justifyContent: "center",
                      borderColor: "rgba(239, 68, 68, 0.45)",
                      color: "#fca5a5",
                    }}
                    onClick={() => void handleDeleteCurrentRenderedVideo()}
                  >
                    <Trash2 size={13} /> Анулирай / Изтрий това видео
                  </button>

                  {socialCaption && (
                    <div className="social-copy-card">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                        <strong style={{ fontSize: 12.5 }}>Готов пост за TikTok / Reels / FB</strong>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => void handleCopyCaption()}
                        >
                          {copiedCaption ? <Check size={13} /> : <Copy size={13} />}
                          {copiedCaption ? "Копирано!" : "Копирай"}
                        </button>
                      </div>
                      <pre className="social-caption-pre">
                        {socialCaption}
                        {"\n\n"}
                        {hashtags.join(" ")}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
