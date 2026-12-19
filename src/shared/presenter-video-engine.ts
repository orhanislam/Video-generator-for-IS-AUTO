import {
  alignAcousticPcmToSpokenTokens,
  buildSingleTextDisplayToSpokenMap,
  type SpokenTokenEntry,
} from "./acoustic-subtitle-aligner.js";
import type { TikTokCaptionStyleId } from "./cinema-pro-fx.js";
import type { VideoAspectRatio } from "./types.js";
import {
  DEFAULT_PRESENTER_OVERLAY_LAYOUT,
  resolvePresenterOverlayLayout,
  type VideoOverlayLayoutConfig,
} from "./video-overlay-layout.js";

/**
 * IS AUTO Varna — Car Presenter Video Subtitles & Intelligent Diagnostic-First Editing Engine
 *
 * Shared across Node.js FFmpeg server (`src/server/presenter-video-processor.ts`) and Browser
 * preview/fallback (`src/client/presenter-video-client.ts`, `PresenterVideoView.tsx`).
 *
 * Implements the full SOP in `docs/CAR_PRESENTER_VIDEO_WORKFLOW.md`:
 * - 100% Halal Audio Compliance (ZERO music, melodies, instruments, or beats)
 * - Diagnostic-First processing ("edit only what is actually needed")
 * - Bulgarian Word-Level Transcription + IS AUTO Automotive Glossary QA
 * - Retention-First 2-4 word subtitle phrasing (no split units, no orphaned prepositions)
 * - Exact IS AUTO `capcut_pro`, `luxury_glass`, and `minimal_editorial` kinetic captions
 *   strictly inside TikTok / Reels / Shorts Safe-Zone with presenter face protection
 */

export type PresenterAutoToggle = "auto" | "on" | "off";
export type PresenterSubtitleCase = "upper" | "smart" | "sentence";
export type PresenterTargetFps = 30 | 60;
export type PresenterQualityPreset = "max" | "balanced";

export interface PresenterOutputSpec {
  width: number;
  height: number;
  fps: PresenterTargetFps;
  qualityPreset: PresenterQualityPreset;
  ffmpegCrf: number;
  ffmpegMaxrateMbps: number;
  webCodecsBitrateBps: number;
  audioBitrateKbps: number;
  labelBg: string;
}

export interface PresenterWordTiming {
  text: string;
  startSec: number;
  endSec: number;
  isHighlight?: boolean;
  /** Optional verbatim spoken Bulgarian form when pronunciation differs from formatted text (e.g. "340 к.с." -> "триста и четиридесет коня"). */
  spoken?: string;
}

export interface PresenterSubtitleCue {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  words: PresenterWordTiming[];
}

export interface PresenterCallout {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
}

export interface PresenterTimeRange {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface PresenterDiagnosticRecommendation {
  id:
    | "silence_trim"
    | "loudness_norm"
    | "denoise"
    | "stabilize"
    | "hdr_tonemap"
    | "color_boost"
    | "reframe_916"
    | "halal_audio";
  labelBg: string;
  severity: "ok" | "info" | "fix";
  detailBg: string;
  autoEnabled: boolean;
}

export interface PresenterRawDiagnosticsInput {
  width: number;
  height: number;
  rotation?: number;
  fps: number;
  isVfr?: boolean;
  durationSec: number;
  codec?: string;
  pixFmt?: string;
  colorTransfer?: string;
  colorPrimaries?: string;
  hasAudio: boolean;
  audioCodec?: string;
  audioSampleRate?: number;
  audioChannels?: number;
  integratedLufs?: number | null;
  truePeakDbtp?: number | null;
  noiseFloorDb?: number | null;
  meanLuma?: number | null; // 0..255
  contrastStd?: number | null; // 0..128
  shakeRmsPx?: number | null;
  silenceRanges?: PresenterTimeRange[];
}

export interface PresenterVideoDiagnostics extends PresenterRawDiagnosticsInput {
  displayWidth: number;
  displayHeight: number;
  isPortrait: boolean;
  isHdr: boolean;
  hasClipping: boolean;
  needsSilenceTrim: boolean;
  needsLoudnessNorm: boolean;
  needsDenoise: boolean;
  needsStabilization: boolean;
  needsHdrTonemap: boolean;
  needsColorBoost: boolean;
  needsReframe916: boolean;
  totalTrimmableSilenceSec: number;
  recommendations: PresenterDiagnosticRecommendation[];
}

export interface PresenterEditOptions {
  captionStyle: TikTokCaptionStyleId;
  aspectRatio: VideoAspectRatio;
  targetFps: PresenterTargetFps;
  qualityPreset: PresenterQualityPreset;
  subtitleCase: PresenterSubtitleCase;
  subtitlesEnabled: boolean;
  maxWordsPerCue: number;
  autoTrimSilences: PresenterAutoToggle;
  audioMastering: boolean;
  autoDenoise: PresenterAutoToggle;
  autoStabilize: PresenterAutoToggle;
  autoColorAndHdr: PresenterAutoToggle;
  faceProtectionShift: boolean;
  showTopBrandBadge: boolean;
  carTitle: string;
  carPriceText: string;
  showOutro: boolean;
  protectedEngineRanges: Array<{ startSec: number; endSec: number }>;
  /** User-controlled positioning of brand/price badge, callouts, subtitles, and car framing. */
  overlayLayout?: Partial<VideoOverlayLayoutConfig>;
}

export const DEFAULT_PRESENTER_EDIT_OPTIONS: PresenterEditOptions = {
  captionStyle: "capcut_pro",
  aspectRatio: "9:16",
  targetFps: 60,
  qualityPreset: "max",
  subtitleCase: "upper",
  subtitlesEnabled: true,
  maxWordsPerCue: 3,
  autoTrimSilences: "auto",
  audioMastering: true,
  autoDenoise: "auto",
  autoStabilize: "auto",
  autoColorAndHdr: "auto",
  faceProtectionShift: true,
  showTopBrandBadge: false,
  carTitle: "",
  carPriceText: "",
  showOutro: false,
  protectedEngineRanges: [],
  overlayLayout: { ...DEFAULT_PRESENTER_OVERLAY_LAYOUT },
};

export function resolvePresenterOutputSpec(
  options?: Partial<Pick<PresenterEditOptions, "aspectRatio" | "targetFps" | "qualityPreset">>,
  durationSec = 30,
): PresenterOutputSpec {
  const is169 = options?.aspectRatio === "16:9";
  const width = is169 ? 1920 : 1080;
  const height = is169 ? 1080 : 1920;
  const fps: PresenterTargetFps = options?.targetFps === 30 ? 30 : 60;
  const qualityPreset: PresenterQualityPreset =
    options?.qualityPreset === "balanced" ? "balanced" : "max";
  const safeDur = Math.max(1, Number.isFinite(durationSec) ? durationSec : 30);

  let webCodecsBitrateBps: number;
  if (fps === 60) {
    if (qualityPreset === "max") {
      webCodecsBitrateBps =
        safeDur <= 45
          ? 24_000_000
          : safeDur <= 75
            ? 20_000_000
            : safeDur <= 120
              ? 16_000_000
              : 12_000_000;
    } else {
      webCodecsBitrateBps =
        safeDur <= 45 ? 16_000_000 : safeDur <= 75 ? 13_000_000 : 10_000_000;
    }
  } else if (qualityPreset === "max") {
    webCodecsBitrateBps =
      safeDur <= 60 ? 18_000_000 : safeDur <= 120 ? 14_000_000 : 10_000_000;
  } else {
    webCodecsBitrateBps = safeDur <= 60 ? 12_000_000 : 9_000_000;
  }

  const ffmpegCrf = qualityPreset === "max" ? 14 : 16;
  const ffmpegMaxrateMbps =
    fps === 60
      ? qualityPreset === "max"
        ? 26
        : 18
      : qualityPreset === "max"
        ? 18
        : 14;
  const audioBitrateKbps = 256;
  const qualityLabel = qualityPreset === "max" ? "Макс качество" : "Балансиран";

  return {
    width,
    height,
    fps,
    qualityPreset,
    ffmpegCrf,
    ffmpegMaxrateMbps,
    webCodecsBitrateBps,
    audioBitrateKbps,
    labelBg: `1080p (${width}×${height}) • ${fps} FPS • ${qualityLabel} (H.264 + AAC ${audioBitrateKbps}kbps)`,
  };
}

export interface EffectivePresenterEdits {
  trimSilences: boolean;
  audioMastering: boolean;
  denoise: boolean;
  stabilize: boolean;
  hdrTonemap: boolean;
  colorBoost: boolean;
  reframe: boolean;
  appliedSummaryBg: string[];
  skippedSummaryBg: string[];
}

export interface PresenterQaReport {
  passed: boolean;
  score: number;
  resolution: string;
  fps: number;
  codec: string;
  pixFmt: string;
  hasBFrames: number;
  durationSec: number;
  videoBitrateMbps: number;
  audioCodec: string;
  audioSampleRate: number;
  audioBitrateKbps: number;
  integratedLufs: number | null;
  truePeakDbtp: number | null;
  blackFramesCount: number;
  halalCompliant: boolean;
  notesBg: string[];
}

/** Exact Zoom-Aware TikTok / Instagram Reels / YouTube Shorts Safe Zone (1080×1920). */
export const PRESENTER_TIKTOK_SAFE_ZONE = {
  width: 1080,
  height: 1920,
  topForbiddenY: 240,
  topSafeY: 330,
  bottomSafeY: 1290,
  leftSafeX: 132,
  headerRightSafeX: 948,
  lowerRightSafeX: 830,
  lowerZoneStartY: 640,
  lowerCenterX: 481,
  subtitleTopY: 1072,
} as const;

/** Exact IS AUTO Speech Mastering Audio Chain (100% Halal — 0% music). */
export const IS_AUTO_PRESENTER_SPEECH_EQ_CHAIN =
  "highpass=f=90,equalizer=f=260:t=q:w=1.2:g=-3.0,equalizer=f=2800:t=q:w=1.1:g=3.5,acompressor=threshold=-18dB:ratio=2.6:attack=10:release=120";

export const IS_AUTO_PRESENTER_LOUDNORM_FILTER = "loudnorm=I=-14:TP=-1.0:LRA=7";
export const IS_AUTO_PRESENTER_DENOISE_FILTER = "highpass=f=100,afftdn=nf=-25:tn=1";

// ---------------------------------------------------------------------------
// 1. Diagnostic-First Decision Engine ("Обработвай само ако е нужно")
// ---------------------------------------------------------------------------

export function evaluatePresenterDiagnostics(
  raw: PresenterRawDiagnosticsInput,
  targetAspectRatio: VideoAspectRatio = "9:16",
): PresenterVideoDiagnostics {
  const rotAbs = Math.abs(Math.round(raw.rotation || 0)) % 360;
  const swapped = rotAbs === 90 || rotAbs === 270;
  const displayWidth = Math.max(1, Math.round(swapped ? raw.height : raw.width));
  const displayHeight = Math.max(1, Math.round(swapped ? raw.width : raw.height));
  const isPortrait = displayHeight >= displayWidth;

  const ct = String(raw.colorTransfer || "").toLowerCase();
  const cp = String(raw.colorPrimaries || "").toLowerCase();
  const pf = String(raw.pixFmt || "").toLowerCase();
  const isHdr =
    ct.includes("arib-std-b67") ||
    ct.includes("smpte2084") ||
    cp.includes("bt2020") ||
    pf.includes("10le") ||
    pf.includes("10be");

  const lufs = typeof raw.integratedLufs === "number" && Number.isFinite(raw.integratedLufs)
    ? raw.integratedLufs
    : null;
  const truePeak = typeof raw.truePeakDbtp === "number" && Number.isFinite(raw.truePeakDbtp)
    ? raw.truePeakDbtp
    : null;
  const noiseFloor = typeof raw.noiseFloorDb === "number" && Number.isFinite(raw.noiseFloorDb)
    ? raw.noiseFloorDb
    : null;
  const meanLuma = typeof raw.meanLuma === "number" && Number.isFinite(raw.meanLuma)
    ? raw.meanLuma
    : null;
  const contrastStd = typeof raw.contrastStd === "number" && Number.isFinite(raw.contrastStd)
    ? raw.contrastStd
    : null;
  const shakeRmsPx = typeof raw.shakeRmsPx === "number" && Number.isFinite(raw.shakeRmsPx)
    ? raw.shakeRmsPx
    : null;

  const silenceRanges = Array.isArray(raw.silenceRanges) ? raw.silenceRanges : [];
  const trimmableSilences = silenceRanges.filter((r) => {
    const isEdge = r.startSec <= 0.15 || r.endSec >= raw.durationSec - 0.15;
    return isEdge ? r.durationSec >= 0.3 : r.durationSec >= 0.7;
  });
  const totalTrimmableSilenceSec = Math.round(
    trimmableSilences.reduce((acc, r) => acc + Math.max(0, r.durationSec - 0.18), 0) * 100,
  ) / 100;

  const hasClipping = truePeak !== null && truePeak > -0.3;
  const needsSilenceTrim = raw.hasAudio && totalTrimmableSilenceSec >= 0.35;
  const needsLoudnessNorm =
    raw.hasAudio &&
    (lufs === null || lufs < -16.0 || lufs > -12.0 || (truePeak !== null && truePeak > -0.8));
  const needsDenoise = raw.hasAudio && noiseFloor !== null && noiseFloor > -36;
  const needsStabilization = shakeRmsPx !== null && shakeRmsPx >= 3.2;
  const needsHdrTonemap = isHdr;
  const needsColorBoost =
    !isHdr &&
    ((meanLuma !== null && meanLuma < 82) ||
      (contrastStd !== null && contrastStd < 34));
  const needsReframe916 = targetAspectRatio === "9:16" && !isPortrait;

  const recommendations: PresenterDiagnosticRecommendation[] = [
    {
      id: "halal_audio",
      labelBg: "100% Халал аудио (0% музика)",
      severity: "ok",
      detailBg: "Само чист глас на презентатора и реален звук от автомобила — без музикални инструменти.",
      autoEnabled: true,
    },
    {
      id: "loudness_norm",
      labelBg: "Мастеринг на глас (Speech EQ + -14 LUFS)",
      severity: needsLoudnessNorm || hasClipping ? "fix" : "ok",
      detailBg:
        lufs !== null
          ? `Измерено ${lufs.toFixed(1)} LUFS${truePeak !== null ? ` (пик ${truePeak.toFixed(1)} dBTP)` : ""} → таргет -14.0 LUFS / ≤ -1.0 dBTP.`
          : "Прилага се студиен Speech EQ и EBU R128 нормализация (-14 LUFS).",
      autoEnabled: raw.hasAudio,
    },
    {
      id: "silence_trim",
      labelBg: "Умни срезове на паузи (Smart Jump-Cuts)",
      severity: needsSilenceTrim ? "fix" : "ok",
      detailBg: needsSilenceTrim
        ? `Открити са ${trimmableSilences.length} дълги паузи (~${totalTrimmableSilenceSec.toFixed(1)} сек. празно време) — ще се отрежат плавно с 20 ms аудио преход.`
        : "Ритъмът на говора е стегнат (няма дълги паузи > 0.70 сек.) — запазва се оригиналният поток.",
      autoEnabled: needsSilenceTrim,
    },
    {
      id: "denoise",
      labelBg: "Почистване на вятър / уличен шум",
      severity: needsDenoise ? "fix" : "ok",
      detailBg: needsDenoise
        ? `Повишен фонов шум (${noiseFloor?.toFixed(0)} dB) — включва се деликатен филтър без изкривяване на гласа.`
        : "Аудио фонът е чист — пропуска се шумопотискането, за да остане гласът 100% натурален.",
      autoEnabled: needsDenoise,
    },
    {
      id: "stabilize",
      labelBg: "Face-Safe Стабилизация",
      severity: needsStabilization ? "fix" : "ok",
      detailBg: needsStabilization
        ? `Открито ръчно треперене (RMS ${shakeRmsPx?.toFixed(1)} px) — включва се 2-Pass стабилизатор с макс. 10% кроп и защита на лицето.`
        : shakeRmsPx !== null
          ? `Кадърът е стабилен (RMS ${shakeRmsPx.toFixed(1)} px) — стабилизацията се пропуска за 100% нативна острота.`
          : "Кадърът изглежда стабилен — стабилизацията е изключена по подразбиране.",
      autoEnabled: needsStabilization,
    },
    {
      id: "hdr_tonemap",
      labelBg: "iPhone HDR / Dolby Vision → SDR",
      severity: needsHdrTonemap ? "fix" : "ok",
      detailBg: needsHdrTonemap
        ? `Открит е HDR поток (${raw.colorTransfer || raw.pixFmt}) — задължителен тонмапинг към BT.709 / yuv420p за правилни цветове в TikTok.`
        : "Стандартен SDR (BT.709) — не е нужен HDR тонмапинг.",
      autoEnabled: needsHdrTonemap,
    },
    {
      id: "color_boost",
      labelBg: "Фина цветокорекция (кожа & бяла боя)",
      severity: needsColorBoost ? "fix" : "ok",
      detailBg: needsColorBoost
        ? `Засечен по-тъмен или плосък кадър (яркост ${meanLuma?.toFixed(0) ?? "?"}) — деликатно изчистване на експозиция и контраст.`
        : "Осветлението и контрастът са добри — оригиналните цветове се запазват.",
      autoEnabled: needsColorBoost,
    },
  ];

  if (needsReframe916) {
    recommendations.push({
      id: "reframe_916",
      labelBg: "Интелигентен 9:16 кроп (от 16:9)",
      severity: "info",
      detailBg: `Входът е хоризонтален (${displayWidth}×${displayHeight}) — ще се центрира в 1080×1920 за TikTok/Reels.`,
      autoEnabled: true,
    });
  }

  return {
    ...raw,
    displayWidth,
    displayHeight,
    isPortrait,
    isHdr,
    hasClipping,
    needsSilenceTrim,
    needsLoudnessNorm,
    needsDenoise,
    needsStabilization,
    needsHdrTonemap,
    needsColorBoost,
    needsReframe916,
    totalTrimmableSilenceSec,
    recommendations,
  };
}

export function sanitizeGeminiApiKey(raw?: string | null): string {
  const s = String(raw || "").trim();
  if (!s || s.length < 10) return "";
  if (s.includes("•") || s.includes("***") || /^\*+$/.test(s)) return "";
  return s;
}

export function resolveEffectivePresenterEdits(
  diag: PresenterVideoDiagnostics | null,
  options: PresenterEditOptions,
  cuesCount?: number,
): EffectivePresenterEdits {
  const resolve = (toggle: PresenterAutoToggle, autoFlag: boolean): boolean => {
    if (toggle === "on") return true;
    if (toggle === "off") return false;
    return autoFlag;
  };

  const trimSilences = resolve(options.autoTrimSilences, Boolean(diag?.needsSilenceTrim));
  const audioMastering = Boolean(options.audioMastering);
  const denoise = resolve(options.autoDenoise, Boolean(diag?.needsDenoise));
  const stabilize = resolve(options.autoStabilize, Boolean(diag?.needsStabilization));
  const hdrTonemap = resolve(options.autoColorAndHdr, Boolean(diag?.needsHdrTonemap));
  const colorBoost =
    options.autoColorAndHdr === "on"
      ? true
      : options.autoColorAndHdr === "off"
        ? false
        : Boolean(diag?.needsColorBoost);
  const reframe =
    diag !== null
      ? (options.aspectRatio === "9:16" && !diag.isPortrait) ||
        (options.aspectRatio === "16:9" && diag.isPortrait)
      : false;

  const outputSpec = resolvePresenterOutputSpec(options, diag?.durationSec ?? 30);
  const appliedSummaryBg: string[] = [outputSpec.labelBg];
  const skippedSummaryBg: string[] = [];

  if (options.subtitlesEnabled && (cuesCount === undefined || cuesCount > 0)) {
    appliedSummaryBg.push(`Професионални IS AUTO субтитри (${options.captionStyle})`);
  } else if (options.subtitlesEnabled && cuesCount === 0) {
    skippedSummaryBg.push("Субтитри (няма генерирани реплики)");
  } else {
    skippedSummaryBg.push("Субтитри (изключени)");
  }
  if (audioMastering) {
    appliedSummaryBg.push("IS AUTO Speech EQ + -14 LUFS (100% Халал)");
  } else {
    skippedSummaryBg.push("Аудио мастеринг");
  }
  if (denoise) appliedSummaryBg.push("Деликатно шумопотискане (вятър/улица)");
  else skippedSummaryBg.push("Шумопотискане (чист фон)");

  if (trimSilences) appliedSummaryBg.push("Smart Jump-Cuts за дълги паузи");
  else skippedSummaryBg.push("Рязане на паузи (оригинален темп)");

  if (stabilize) appliedSummaryBg.push("Face-Safe 2-Pass стабилизация (≤10% кроп)");
  else skippedSummaryBg.push("Стабилизация (кадърът е стабилен)");

  if (hdrTonemap) appliedSummaryBg.push("HDR → SDR BT.709 тонмапинг");
  if (colorBoost) appliedSummaryBg.push("Деликатна цветокорекция (защита на кожата)");
  if (!hdrTonemap && !colorBoost) skippedSummaryBg.push("Цветокорекция (добър оригинален образ)");

  if (reframe) appliedSummaryBg.push(`Прекадриране към ${options.aspectRatio}`);

  return {
    trimSilences,
    audioMastering,
    denoise,
    stabilize,
    hdrTonemap,
    colorBoost,
    reframe,
    appliedSummaryBg,
    skippedSummaryBg,
  };
}

// ---------------------------------------------------------------------------
// 2. IS AUTO Bulgarian Automotive Glossary & Keyword Highlighting
// ---------------------------------------------------------------------------

type GlossaryReplacer = string | ((match: string, ...args: string[]) => string);

/** Unicode-aware word boundary helpers (`\b` in JS RegExp only supports ASCII, NOT Cyrillic!). */
const WB_START = "(?<![\\p{L}\\p{N}])";
const WB_END = "(?![\\p{L}\\p{N}])";
function uRe(pattern: string): RegExp {
  return new RegExp(`${WB_START}(?:${pattern})${WB_END}`, "giu");
}

const AUTOMOTIVE_GLOSSARY_RULES: ReadonlyArray<[RegExp, GlossaryReplacer]> = [
  // Filler removal (standalone hesitant vocalizations)
  [new RegExp(`${WB_START}(?:ъ{2,}|м{2,}|е{3,})${WB_END}[,]*`, "giu"), " "],

  // Brand name
  [uRe("ис\\s+ауто|из\\s+ауто|из\\s+авто|ай\\s+ес\\s+ауто|ис\\s+авто|is\\s*auto"), "IS AUTO"],

  // Makes & Performance trims
  [uRe("мерцедес[\\s-]+бенц|мерцедес\\s+бенз"), "Mercedes-Benz"],
  [uRe("амг|а\\s*ем\\s*ге|а\\s*ем\\s*джи"), "AMG"],
  [uRe("ес[\\s-]+лайн|с[\\s-]+лайн|s[\\s-]+line"), "S-Line"],
  [uRe("ем[\\s-]+пакет|м[\\s-]+пакет|m[\\s-]+paket|m[\\s-]+package"), "M-Paket"],
  [uRe("ер[\\s-]+лайн|р[\\s-]+лайн|r[\\s-]+line"), "R-Line"],
  [new RegExp(`${WB_START}(?:ер[\\s-]+ес|р[\\s-]+с)\\s*(\\d)${WB_END}`, "giu"), "RS$1"],
  [uRe("джи[\\s-]+ти[\\s-]+ай|г[\\s-]+т[\\s-]+и"), "GTI"],
  [uRe("брабус"), "Brabus"],

  // Drivetrain & Gearboxes
  [uRe("фор\\s*матик|4\\s*матик|4\\s*matic|четворно\\s*матик"), "4MATIC"],
  [uRe("екс\\s*драйв|х\\s*драйв|x\\s*drive"), "xDrive"],
  [uRe("куатро|кватро|quattro"), "Quattro"],
  [uRe("фор\\s*моушън|4\\s*моушън|4\\s*motion"), "4Motion"],
  [uRe("де\\s*ес\\s*ге|дсг|dsg"), "DSG"],
  [uRe("ес[\\s-]+троник|с[\\s-]+троник|s[\\s-]+tronic"), "S-Tronic"],
  [uRe("9\\s*джи[\\s-]+троник|9g[\\s-]+tronic"), "9G-Tronic"],
  [uRe("пе\\s*де\\s*ка|пдк"), "PDK"],

  // Engines & Hybrid
  [new RegExp(`${WB_START}(\\d[.,]\\d)\\s*(?:те\\s*де\\s*и|тди|tdi)${WB_END}`, "giu"), "$1 TDI"],
  [new RegExp(`${WB_START}(\\d[.,]\\d)\\s*(?:те\\s*еф\\s*ес\\s*ай|тфси|tfsi)${WB_END}`, "giu"), "$1 TFSI"],
  [new RegExp(`${WB_START}(\\d[.,]\\d)\\s*(?:це\\s*де\\s*и|цди|cdi)${WB_END}`, "giu"), "$1 CDI"],
  [uRe("плъг[\\s-]*ин\\s*хибрид|plug[\\s-]*in\\s*hybrid"), "Plug-in Hybrid"],
  [uRe("майлд\\s*хибрид|mild\\s*hybrid"), "Mild Hybrid"],

  // Premium Options
  [
    new RegExp(`${WB_START}(?:360|триста\\s+и\\s+шестдесет)\\s*(?:градус(?:а|ова|ови)?|°)(?:\\s*(камер[аи]))?${WB_END}`, "giu"),
    (_m: string, cam?: string) => (cam ? `360° ${cam}` : "360°"),
  ],
  [uRe("лед\\s*матрикс|led\\s*matrix"), "LED Matrix"],
  [uRe("дистроник|distronic"), "Distronic"],
  [uRe("хед[\\s-]*ъп(?:\\s*дисплей)?|head[\\s-]*up(?:\\s*display)?"), "Head-Up Display"],
  [uRe("кий[\\s-]*лес(?:\\s*гоу)?|кейлес|keyless[\\s-]*go"), "Keyless-Go"],
  [uRe("софт\\s*клоуз|soft\\s*close"), "Soft Close"],
  [uRe("бурместър|бурместер|burmester"), "Burmester"],
  [uRe("харман[\\s/]+кардон|харман\\s*кардън|harman[\\s/]*kardon"), "Harman/Kardon"],
  [uRe("банг\\s*(?:енд|и|&)\\s*олуфсен|bang\\s*&?\\s*olufsen"), "Bang & Olufsen"],
  [uRe("епъл\\s*кар\\s*плей|кар\\s*плей|apple\\s*car\\s*play"), "Apple CarPlay"],
  [uRe("андроид\\s*ауто|андроид\\s*авто|android\\s*auto"), "Android Auto"],

  // Units & Numbers
  [new RegExp(`${WB_START}(\\d+)\\s*(?:конски\\s*сили|коня|к\\.?\\s*с\\.?)${WB_END}`, "giu"), "$1 к.с."],
  [new RegExp(`${WB_START}(\\d+)\\s*(?:нютон\\s*метра|нютонметри|нм)${WB_END}`, "giu"), "$1 Нм"],
  [
    new RegExp(`${WB_START}(\\d[\\d\\s]*)\\s*(?:евро|eur)${WB_END}`, "giu"),
    (_m: string, n: string) => `${formatGroupedInt(n)} €`,
  ],
  [
    new RegExp(`${WB_START}(\\d[\\d\\s]*)\\s*(?:километра|километри|км\\.?)${WB_END}`, "giu"),
    (_m: string, n: string) => `${formatGroupedInt(n)} км`,
  ],
  [
    new RegExp(`${WB_START}((?:19|20)\\d{2})\\s*(?:година|год\\.?|г\\.)${WB_END}`, "giu"),
    "$1 г.",
  ],
];

function formatGroupedInt(rawNum: string): string {
  const digits = String(rawNum || "").replace(/\s+/g, "");
  if (!/^\d{4,7}$/.test(digits)) return String(rawNum || "").trim();
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

export function applyIsAutoBulgarianGlossary(text: string): string {
  let out = String(text || "").trim();
  if (!out) return "";
  for (const [pattern, replacement] of AUTOMOTIVE_GLOSSARY_RULES) {
    out = out.replace(pattern, replacement as never);
  }
  return out
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.!?])/g, "$1")
    .replace(/,\s*,+/g, ",")
    .replace(/\.\.(?!\.)/g, ".")
    .trim();
}

const HIGHLIGHT_TOKEN_RE =
  /^(?:IS|AUTO|AMG|4MATIC|XDRIVE|QUATTRO|4MOTION|S-LINE|M-PAKET|RS\d*|GTI|DSG|S-TRONIC|9G-TRONIC|PDK|DISTRONIC|BURMESTER|MATRIX|360°|ЛИЗИНГ|ГАРАНЦИЯ|РЕАЛНИ|БЕЗ|УДАР|ЦЕНА|НОВ|ВНОС|ТОП|ПЕРФЕКТЕН|К\.С\.|НМ|€)$/iu;

export function isHighlightAutomotiveWord(word: string): boolean {
  const clean = String(word || "")
    .replace(/^[^\p{L}\p{N}€°]+|[^\p{L}\p{N}€°]+$/gu, "")
    .trim();
  if (!clean) return false;
  if (clean.includes("€") || clean.includes("°")) return true;
  if (/^\d{4,6}$/.test(clean)) return true;
  return HIGHLIGHT_TOKEN_RE.test(clean);
}

// ---------------------------------------------------------------------------
// 3. Retention-First Subtitle Phrase Segmenter (2-4 words, no bad breaks)
// ---------------------------------------------------------------------------

const BG_NO_END_CLITICS = new Set([
  "в",
  "във",
  "с",
  "със",
  "и",
  "а",
  "но",
  "на",
  "за",
  "от",
  "до",
  "по",
  "при",
  "под",
  "над",
  "че",
  "да",
  "не",
  "към",
  "без",
  "или",
]);

const GLUE_UNIT_TOKENS = new Set([
  "к.с.",
  "к.с",
  "конски",
  "сили",
  "коня",
  "нм",
  "€",
  "евро",
  "eur",
  "км",
  "километра",
  "километри",
  "г.",
  "г",
  "година",
  "лв.",
  "лв",
  "сек",
  "сек.",
  "auto",
  "ауто",
  "авто",
  "бенц",
  "benz",
  "matrix",
  "матрикс",
  "display",
  "дисплей",
  "close",
  "клоуз",
  "go",
  "гоу",
  "carplay",
  "hybrid",
  "хибрид",
  "tdi",
  "тди",
  "tfsi",
  "тфси",
  "cdi",
  "цди",
  "камера",
  "камери",
  "матик",
  "драйв",
  "лайн",
  "пакет",
]);

function shouldGluePair(prevText: string, nextText: string): boolean {
  const p = prevText.replace(/[,.!?;:]+$/g, "").trim();
  const n = nextText.replace(/[,.!?;:]+$/g, "").trim();
  const pLow = p.toLowerCase();
  const nLow = n.toLowerCase();
  // Keep space-grouped numbers together ("29" + "900", "145" + "000")
  if (/^\d{1,3}$/.test(p) && /^\d{3}$/.test(n)) return true;
  // Keep number + unit together ("340" + "к.с." / "конски", "29 900" + "€" / "евро", "2022" + "г.")
  if (/\d$/.test(p) && GLUE_UNIT_TOKENS.has(nLow)) return true;
  if (pLow.endsWith("конски") && nLow === "сили") return true;
  // Keep multi-word brand/trim pairs together ("IS" + "AUTO", "ис" + "ауто", "LED" + "Matrix", "360°" + "камера")
  if ((pLow === "is" || pLow === "ис" || pLow === "из") && (nLow === "auto" || nLow === "ауто" || nLow === "авто")) return true;
  if ((pLow === "фор" || pLow === "4") && nLow === "матик") return true;
  if ((pLow === "led" || pLow === "лед") && (nLow === "matrix" || nLow === "матрикс")) return true;
  if ((pLow === "soft" || pLow === "софт") && (nLow === "close" || nLow === "клоуз")) return true;
  if (pLow === "apple" && nLow === "carplay") return true;
  if (pLow === "android" && nLow === "auto") return true;
  if (p === "360°" && nLow.startsWith("камер")) return true;
  return false;
}

/**
 * Merges atomic pairs (like "29" + "900" + "евро" → "29 900 €" or "340" + "конски" + "сили" → "340 к.с.")
 * so a single highlight pill and line-wrap never tear numbers or brand names apart.
 */
export function mergeAtomicAutomotiveWords(
  words: ReadonlyArray<PresenterWordTiming>,
): PresenterWordTiming[] {
  const out: PresenterWordTiming[] = [];
  for (const w of words) {
    const cleanText = applyIsAutoBulgarianGlossary(w.text);
    if (!cleanText) continue;
    const rawSpoken = typeof w.spoken === "string" && w.spoken.trim() ? w.spoken.trim() : undefined;
    const item: PresenterWordTiming = {
      text: cleanText,
      startSec: Math.max(0, Number(w.startSec) || 0),
      endSec: Math.max(Number(w.startSec) || 0, Number(w.endSec) || 0),
      isHighlight: w.isHighlight ?? isHighlightAutomotiveWord(cleanText),
      ...(rawSpoken ? { spoken: rawSpoken } : {}),
    };
    const prev = out[out.length - 1];
    if (
      prev &&
      item.startSec - prev.endSec <= 0.32 &&
      shouldGluePair(prev.text, item.text)
    ) {
      const mergedText = applyIsAutoBulgarianGlossary(`${prev.text} ${item.text}`);
      const mergedSpoken =
        prev.spoken || item.spoken
          ? `${prev.spoken || prev.text} ${item.spoken || item.text}`.trim()
          : undefined;
      prev.text = mergedText;
      prev.endSec = Math.max(prev.endSec, item.endSec);
      prev.isHighlight = prev.isHighlight || item.isHighlight || isHighlightAutomotiveWord(mergedText);
      if (mergedSpoken) prev.spoken = mergedSpoken;
    } else {
      out.push(item);
    }
  }
  return out;
}

export function buildPresenterSubtitleCues(
  rawWords: ReadonlyArray<PresenterWordTiming>,
  opts?: { maxWordsPerCue?: number; maxCharsPerCue?: number; maxGapSec?: number },
): PresenterSubtitleCue[] {
  const maxWords = Math.max(2, Math.min(5, Math.round(opts?.maxWordsPerCue ?? 3)));
  const maxChars = Math.max(14, Math.min(48, Math.round(opts?.maxCharsPerCue ?? 28)));
  const maxGapSec = opts?.maxGapSec ?? 0.52;

  const words = mergeAtomicAutomotiveWords(rawWords);
  if (words.length === 0) return [];

  const groups: PresenterWordTiming[][] = [];
  let cur: PresenterWordTiming[] = [];
  let curChars = 0;

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const prev = cur[cur.length - 1];
    const gap = prev ? w.startSec - prev.endSec : 0;
    const prevEndsSentence = prev ? /[.!?…]$/.test(prev.text) : false;
    const prevEndsClause = prev ? /[,;:]$/.test(prev.text) : false;
    const prevCleanLower = prev
      ? prev.text.replace(/[,.!?;:]+$/g, "").toLowerCase()
      : "";
    const prevIsClitic = BG_NO_END_CLITICS.has(prevCleanLower);

    const wouldExceedWords = cur.length >= maxWords;
    const wouldExceedChars = cur.length > 0 && curChars + 1 + w.text.length > maxChars;

    const mustSplit =
      cur.length > 0 &&
      (gap > maxGapSec ||
        prevEndsSentence ||
        (prevEndsClause && cur.length >= 2) ||
        (!prevIsClitic && (wouldExceedWords || wouldExceedChars)) ||
        cur.length >= maxWords + 1);

    if (mustSplit) {
      groups.push(cur);
      cur = [w];
      curChars = w.text.length;
    } else {
      cur.push(w);
      curChars += (cur.length > 1 ? 1 : 0) + w.text.length;
    }
  }
  if (cur.length > 0) groups.push(cur);

  // Pull trailing orphan clitic ("в", "на", "и", "с") from end of group i into start of group i+1
  for (let i = 0; i < groups.length - 1; i++) {
    const g = groups[i];
    const next = groups[i + 1];
    if (g.length >= 2) {
      const last = g[g.length - 1];
      const lastClean = last.text.replace(/[,.!?;:]+$/g, "").toLowerCase();
      const gapToNext = next[0].startSec - last.endSec;
      if (BG_NO_END_CLITICS.has(lastClean) && gapToNext <= maxGapSec) {
        g.pop();
        next.unshift(last);
      }
    }
  }

  return groups
    .filter((g) => g.length > 0)
    .map((g, idx) => {
      const startSec = g[0].startSec;
      const endSec = Math.max(startSec + 0.12, g[g.length - 1].endSec);
      return {
        id: `cue_${idx + 1}`,
        startSec: Number(startSec.toFixed(3)),
        endSec: Number(endSec.toFixed(3)),
        text: g.map((w) => w.text).join(" "),
        words: g,
      };
    });
}

export function retimeEditedCueWords(
  cue: PresenterSubtitleCue,
  newText: string,
): PresenterSubtitleCue {
  const cleaned = applyIsAutoBulgarianGlossary(newText);
  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  if (rawTokens.length === 0) {
    return { ...cue, text: "", words: [] };
  }

  // Re-glue atomic pairs first so timing weights respect "340 к.с." / "29 900 €"
  const rawPlaceholders: PresenterWordTiming[] = rawTokens.map((t) => ({
    text: t,
    startSec: cue.startSec,
    endSec: cue.endSec,
  }));
  const mergedTokens = mergeAtomicAutomotiveWords(rawPlaceholders).map((w) => w.text);

  const weights = mergedTokens.map((tok) => {
    const vowels = (tok.toLowerCase().match(/[аеиоуъюяaeiouy]/gu) || []).length;
    return Math.max(0.45, vowels * 0.8 + tok.length * 0.18);
  });
  const totalW = weights.reduce((a, b) => a + b, 0) || 1;
  const totalDur = Math.max(0.15, cue.endSec - cue.startSec);

  let cursor = cue.startSec;
  const words: PresenterWordTiming[] = mergedTokens.map((tok, i) => {
    const share = (weights[i] / totalW) * totalDur;
    const startSec = Number(cursor.toFixed(3));
    const endSec =
      i === mergedTokens.length - 1
        ? Number(cue.endSec.toFixed(3))
        : Number((cursor + share).toFixed(3));
    cursor += share;
    return {
      text: tok,
      startSec,
      endSec: Math.max(startSec + 0.04, endSec),
      isHighlight: isHighlightAutomotiveWord(tok),
    };
  });

  return {
    ...cue,
    text: words.map((w) => w.text).join(" "),
    words,
  };
}

// ---------------------------------------------------------------------------
// 4. SRT Export & Import (UTF-8)
// ---------------------------------------------------------------------------

function formatSrtTimestamp(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  const p2 = (n: number) => String(n).padStart(2, "0");
  const p3 = (n: number) => String(n).padStart(3, "0");
  return `${p2(h)}:${p2(m)}:${p2(s)},${p3(ms)}`;
}

export function formatPresenterCuesToSrt(cues: ReadonlyArray<PresenterSubtitleCue>): string {
  return (
    cues
      .filter((c) => c.text.trim().length > 0)
      .map((cue, idx) => {
        const start = formatSrtTimestamp(cue.startSec);
        const end = formatSrtTimestamp(Math.max(cue.startSec + 0.1, cue.endSec));
        return `${idx + 1}\n${start} --> ${end}\n${cue.text.trim()}`;
      })
      .join("\n\n") + (cues.length > 0 ? "\n" : "")
  );
}

function parseSrtTimestamp(ts: string): number {
  const m = String(ts || "")
    .trim()
    .match(/(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/);
  if (!m) return 0;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const s = Number(m[3]);
  const ms = Number(m[4].padEnd(3, "0"));
  return h * 3600 + min * 60 + s + ms / 1000;
}

export function parseSrtToPresenterCues(srtText: string): PresenterSubtitleCue[] {
  const blocks = String(srtText || "")
    .replace(/\r\n/g, "\n")
    .trim()
    .split(/\n{2,}/);
  const cues: PresenterSubtitleCue[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    const timeIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeIdx === -1) continue;
    const [rawStart, rawEnd] = lines[timeIdx].split("-->");
    const startSec = parseSrtTimestamp(rawStart);
    const endSec = Math.max(startSec + 0.15, parseSrtTimestamp(rawEnd));
    const text = lines.slice(timeIdx + 1).join(" ").trim();
    if (!text) continue;
    const baseCue: PresenterSubtitleCue = {
      id: `cue_${cues.length + 1}`,
      startSec: Number(startSec.toFixed(3)),
      endSec: Number(endSec.toFixed(3)),
      text,
      words: [],
    };
    cues.push(retimeEditedCueWords(baseCue, text));
  }
  return cues;
}

// ---------------------------------------------------------------------------
// 5. Smart Jump-Cuts & Subtitle Time Remapping (Engine-Sound Protected!)
// ---------------------------------------------------------------------------

export interface SmartKeepInterval {
  srcStart: number;
  srcEnd: number;
  outStart: number;
  outEnd: number;
}

export function computeSmartKeepIntervals(params: {
  durationSec: number;
  silenceRanges: ReadonlyArray<PresenterTimeRange>;
  protectedRanges?: ReadonlyArray<{ startSec: number; endSec: number }>;
  minInternalSilenceSec?: number;
  minEdgeSilenceSec?: number;
  padSec?: number;
}): SmartKeepInterval[] {
  const duration = Math.max(0.1, params.durationSec);
  const minInternal = params.minInternalSilenceSec ?? 0.7;
  const minEdge = params.minEdgeSilenceSec ?? 0.28;
  const pad = params.padSec ?? 0.1;
  const protectedRanges = params.protectedRanges || [];

  const cuts: Array<{ start: number; end: number }> = [];

  for (const sil of params.silenceRanges) {
    const s = Math.max(0, Math.min(duration, sil.startSec));
    const e = Math.max(s, Math.min(duration, sil.endSec));
    const dur = e - s;
    const isStartEdge = s <= 0.12;
    const isEndEdge = e >= duration - 0.12;

    if (isStartEdge && dur >= minEdge) {
      const cutEnd = Math.max(0, e - pad);
      if (cutEnd > 0.12) cuts.push({ start: 0, end: cutEnd });
      continue;
    }
    if (isEndEdge && dur >= minEdge) {
      const cutStart = Math.min(duration, s + pad);
      if (duration - cutStart > 0.12) cuts.push({ start: cutStart, end: duration });
      continue;
    }
    if (dur >= minInternal) {
      const cutStart = s + pad;
      const cutEnd = e - pad;
      if (cutEnd - cutStart >= 0.25) {
        cuts.push({ start: cutStart, end: cutEnd });
      }
    }
  }

  // Exclude any cut overlapping a protected engine-sound range
  const safeCuts = cuts
    .filter(
      (c) =>
        !protectedRanges.some(
          (p) => c.start < p.endSec && c.end > p.startSec,
        ),
    )
    .sort((a, b) => a.start - b.start);

  // Merge overlapping cuts
  const mergedCuts: Array<{ start: number; end: number }> = [];
  for (const c of safeCuts) {
    const prev = mergedCuts[mergedCuts.length - 1];
    if (prev && c.start <= prev.end + 0.05) {
      prev.end = Math.max(prev.end, c.end);
    } else {
      mergedCuts.push({ ...c });
    }
  }

  // Invert cuts into keep intervals
  const keeps: SmartKeepInterval[] = [];
  let srcCursor = 0;
  let outCursor = 0;

  for (const c of mergedCuts) {
    if (c.start - srcCursor >= 0.15) {
      const segDur = c.start - srcCursor;
      keeps.push({
        srcStart: Number(srcCursor.toFixed(3)),
        srcEnd: Number(c.start.toFixed(3)),
        outStart: Number(outCursor.toFixed(3)),
        outEnd: Number((outCursor + segDur).toFixed(3)),
      });
      outCursor += segDur;
    }
    srcCursor = Math.max(srcCursor, c.end);
  }
  if (duration - srcCursor >= 0.15) {
    const segDur = duration - srcCursor;
    keeps.push({
      srcStart: Number(srcCursor.toFixed(3)),
      srcEnd: Number(duration.toFixed(3)),
      outStart: Number(outCursor.toFixed(3)),
      outEnd: Number((outCursor + segDur).toFixed(3)),
    });
  }

  if (keeps.length === 0) {
    return [
      {
        srcStart: 0,
        srcEnd: Number(duration.toFixed(3)),
        outStart: 0,
        outEnd: Number(duration.toFixed(3)),
      },
    ];
  }
  return keeps;
}

export function mapOriginalTimeToEditedTime(
  origSec: number,
  keeps: ReadonlyArray<SmartKeepInterval>,
): number {
  if (keeps.length === 0) return Math.max(0, origSec);
  for (const k of keeps) {
    if (origSec < k.srcStart) return k.outStart;
    if (origSec <= k.srcEnd) {
      return Number((k.outStart + (origSec - k.srcStart)).toFixed(3));
    }
  }
  return keeps[keeps.length - 1].outEnd;
}

export function ensurePresenterCueWords(cue: PresenterSubtitleCue): PresenterSubtitleCue {
  if (Array.isArray(cue.words) && cue.words.length > 0) {
    const valid = cue.words.every(
      (w) =>
        typeof w?.text === "string" &&
        w.text.trim().length > 0 &&
        Number.isFinite(w.startSec) &&
        Number.isFinite(w.endSec),
    );
    if (valid) return cue;
  }
  if (!String(cue.text || "").trim()) return cue;
  const safeStart = Number.isFinite(cue.startSec) ? Math.max(0, cue.startSec) : 0;
  const safeEnd = Number.isFinite(cue.endSec) ? Math.max(safeStart + 0.15, cue.endSec) : safeStart + 1.5;
  return retimeEditedCueWords({ ...cue, startSec: safeStart, endSec: safeEnd }, cue.text);
}

/**
 * Combines explicit protected ranges (e.g. engine revs) with all active subtitle cue spans
 * so Smart Jump-Cuts NEVER cut out quiet presenter speech or collapse subtitles.
 */
export function mergeProtectedRangesWithCues(
  protectedRanges: ReadonlyArray<{ startSec: number; endSec: number }> | undefined,
  cues: ReadonlyArray<PresenterSubtitleCue> | undefined,
  padSec = 0.14,
): Array<{ startSec: number; endSec: number }> {
  const out: Array<{ startSec: number; endSec: number }> = [];
  for (const r of protectedRanges || []) {
    if (Number.isFinite(r.startSec) && Number.isFinite(r.endSec) && r.endSec > r.startSec) {
      out.push({ startSec: Math.max(0, r.startSec), endSec: r.endSec });
    }
  }
  for (const c of cues || []) {
    if (!String(c.text || "").trim()) continue;
    if (Number.isFinite(c.startSec) && Number.isFinite(c.endSec) && c.endSec > c.startSec) {
      out.push({
        startSec: Math.max(0, c.startSec - padSec),
        endSec: c.endSec + padSec,
      });
    }
  }
  return out;
}

export function remapCuesAfterJumpCuts(
  cues: ReadonlyArray<PresenterSubtitleCue>,
  keeps: ReadonlyArray<SmartKeepInterval>,
): PresenterSubtitleCue[] {
  if (keeps.length === 0) return cues.map(ensurePresenterCueWords);
  const out: PresenterSubtitleCue[] = [];
  for (const rawCue of cues) {
    const cue = ensurePresenterCueWords(rawCue);
    const words = cue.words
      .map((w) => {
        const s = mapOriginalTimeToEditedTime(w.startSec, keeps);
        const e = Math.max(s + 0.05, mapOriginalTimeToEditedTime(w.endSec, keeps));
        return { ...w, startSec: s, endSec: Number(e.toFixed(3)) };
      })
      .filter((w) => w.endSec > w.startSec);
    if (words.length === 0) continue;
    const startSec = words[0].startSec;
    const endSec = Math.max(startSec + 0.12, words[words.length - 1].endSec);
    out.push({
      ...cue,
      startSec: Number(startSec.toFixed(3)),
      endSec: Number(endSec.toFixed(3)),
      words,
    });
  }
  return out;
}

export function remapCalloutsAfterJumpCuts(
  callouts: ReadonlyArray<PresenterCallout>,
  keeps: ReadonlyArray<SmartKeepInterval>,
): PresenterCallout[] {
  if (keeps.length === 0) return [...callouts];
  const maxEditedEnd = keeps[keeps.length - 1].outEnd;
  const result: PresenterCallout[] = [];
  for (const c of callouts) {
    // Check whether the callout actually overlaps at least 0.2s of kept footage
    let keptOverlap = 0;
    for (const k of keeps) {
      const ovStart = Math.max(c.startSec, k.srcStart);
      const ovEnd = Math.min(c.endSec, k.srcEnd);
      if (ovEnd > ovStart) keptOverlap += ovEnd - ovStart;
    }
    if (keptOverlap < 0.2) continue;
    const rawStart = mapOriginalTimeToEditedTime(c.startSec, keeps);
    const rawEnd = mapOriginalTimeToEditedTime(c.endSec, keeps);
    const startSec = Math.max(0, Math.min(maxEditedEnd, rawStart));
    const endSec = Math.min(maxEditedEnd, Math.max(startSec + 0.8, rawEnd));
    if (endSec - startSec >= 0.2) {
      result.push({
        ...c,
        startSec: Number(startSec.toFixed(3)),
        endSec: Number(endSec.toFixed(3)),
      });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// 6. Gemini Multimodal Bulgarian Word-Level Transcription Prompt & Parser
// ---------------------------------------------------------------------------

export function buildPresenterTranscriptionPrompt(hint?: {
  carTitle?: string;
  carPriceText?: string;
  durationSec?: number;
}): string {
  const ctxLines: string[] = [];
  if (hint?.carTitle) ctxLines.push(`Автомобил: ${hint.carTitle}`);
  if (hint?.carPriceText) ctxLines.push(`Цена: ${hint.carPriceText}`);
  if (hint?.durationSec) ctxLines.push(`Обща дължина на аудиото: ${hint.durationSec.toFixed(2)} сек.`);

  return [
    "Ти си професионален български редактор на субтитри за автокъща IS AUTO Варна.",
    "Транскрибирай ДОСЛОВНО и ТОЧНО всяка изречена дума от аудиото на чист български език (без да пропускаш или измисляш думи!) с тайминги в секунди (десетични числа, напр. 1.24) за ВСЯКА дума (word-level timestamps).",
    ctxLines.length > 0 ? `Контекст:\n${ctxLines.join("\n")}` : "",
    "ЗАДЪЛЖИТЕЛНИ ПРАВИЛА:",
    "1. Изписвай правилно автомобилните термини и бранда: IS AUTO, Mercedes-Benz, AMG, 4MATIC, BMW, xDrive, M-Paket, Audi, Quattro, S-Line, RS, DSG, S-Tronic, 9G-Tronic, Distronic, LED Matrix, 360° камера, Head-Up Display, Keyless-Go, Soft Close, Burmester, Harman/Kardon, Bang & Olufsen, Apple CarPlay, Android Auto.",
    "2. Изписвай цифри и мерни единици чисто в `text`: `340 к.с.`, `600 Нм`, `29 900 €`, `145 000 км`, `2021 г.`. Когато произношението се различава от изписването (цифри, чужди марки, съкращения или разговорна форма като 'коня' / 'двайсет'), добави опционално поле `spoken` с ТОЧНО произнесените думи на кирилица (напр. `{\"text\":\"340 к.с.\",\"spoken\":\"триста и четиридесет коня\",...}`, `{\"text\":\"IS AUTO\",\"spoken\":\"ис ауто\",...}`).",
    "3. Премахни само паразитни звуци като `ъъъ`, `ммм`, но НЕ пропускай и НЕ пренаписвай реално изречените думи (запази точния ред на говора за милисекунден синхрон).",
    "4. Ако има момент, в който се пали или форсира двигателят без реч, НЕ измисляй субтитри там — вместо това запиши интервала в `engineSoundRanges`.",
    "5. Предложи до 3 кратки инфо-табелки (`callouts`) за най-важните факти, споменати от презентатора (напр. мощност, километри, цена).",
    "6. Върни САМО валиден JSON без markdown обяснения в следния формат:",
    `{
  "words": [
    { "text": "Здравейте,", "startSec": 0.12, "endSec": 0.64 },
    { "text": "IS AUTO", "spoken": "ис ауто", "startSec": 0.66, "endSec": 1.18 },
    { "text": "340 к.с.", "spoken": "триста и четиридесет коня", "startSec": 1.20, "endSec": 2.10 }
  ],
  "engineSoundRanges": [
    { "startSec": 12.0, "endSec": 15.2 }
  ],
  "callouts": [
    { "startSec": 4.2, "endSec": 7.2, "text": "340 к.с. • 4MATIC" }
  ]
}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export interface ParsedPresenterTranscript {
  words: PresenterWordTiming[];
  cues: PresenterSubtitleCue[];
  callouts: PresenterCallout[];
  engineSoundRanges: Array<{ startSec: number; endSec: number }>;
  fullText: string;
}

/**
 * Parses numeric seconds, `"1.25s"`, `"00:05.4"`, or `"00:01:05,250"` into finite seconds (or null).
 */
export function parseFlexibleTimestampSec(val: unknown): number | null {
  if (typeof val === "number") {
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  if (typeof val !== "string") return null;
  const s = val.trim().replace(",", ".");
  if (!s) return null;
  if (/^\d+(?:\.\d+)?\s*(?:s|sec|сек\.?)?$/i.test(s)) {
    const n = Number.parseFloat(s);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  if (/^\d+(?:\.\d+)?\s*ms$/i.test(s)) {
    const n = Number.parseFloat(s);
    return Number.isFinite(n) && n >= 0 ? n / 1000 : null;
  }
  // HH:MM:SS.mmm or MM:SS.mmm
  const parts = s.split(":");
  if (parts.length === 2 || parts.length === 3) {
    const nums = parts.map((p) => Number.parseFloat(p));
    if (nums.every((n) => Number.isFinite(n) && n >= 0)) {
      if (nums.length === 2) return nums[0] * 60 + nums[1];
      return nums[0] * 3600 + nums[1] * 60 + nums[2];
    }
  }
  return null;
}

function pickStartField(obj: any): number | null {
  return parseFlexibleTimestampSec(
    obj?.startSec ??
      obj?.start_sec ??
      obj?.start ??
      obj?.startTime ??
      obj?.start_time ??
      obj?.from ??
      obj?.begin,
  );
}

function pickEndField(obj: any): number | null {
  return parseFlexibleTimestampSec(
    obj?.endSec ??
      obj?.end_sec ??
      obj?.end ??
      obj?.endTime ??
      obj?.end_time ??
      obj?.to ??
      obj?.finish,
  );
}

export function parseGeminiPresenterTranscriptJson(
  rawText: string,
  durationSec = 600,
  maxWordsPerCue = 3,
): ParsedPresenterTranscript {
  const cleaned = String(rawText || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const firstObj = cleaned.indexOf("{");
  const firstArr = cleaned.indexOf("[");
  let jsonSlice = cleaned;
  if (firstArr !== -1 && (firstObj === -1 || firstArr < firstObj)) {
    const lastArr = cleaned.lastIndexOf("]");
    if (lastArr > firstArr) jsonSlice = cleaned.slice(firstArr, lastArr + 1);
  } else if (firstObj !== -1) {
    const lastObj = cleaned.lastIndexOf("}");
    if (lastObj > firstObj) jsonSlice = cleaned.slice(firstObj, lastObj + 1);
  }

  let parsed: any = {};
  try {
    parsed = JSON.parse(jsonSlice);
  } catch {
    throw new Error("AI моделът върна невалиден JSON при транскрипцията.");
  }

  const maxDur = Math.max(1, Number.isFinite(durationSec) ? durationSec : 600);
  const rawWords: PresenterWordTiming[] = [];

  // Normalize top-level array or alternate object keys (`words`, `segments`, `cues`, `subtitles`, `captions`, `transcript`)
  const rawWordItems: any[] | null = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.words)
      ? parsed.words
      : null;
  const rawSegItems: any[] | null = !rawWordItems
    ? (Array.isArray(parsed?.segments)
        ? parsed.segments
        : Array.isArray(parsed?.cues)
          ? parsed.cues
          : Array.isArray(parsed?.subtitles)
            ? parsed.subtitles
            : Array.isArray(parsed?.captions)
              ? parsed.captions
              : Array.isArray(parsed?.transcript)
                ? parsed.transcript
                : null)
    : null;

  // Detect millisecond timestamps automatically (e.g., Gemini returned 1200..8500 on a 10s video)
  const itemsForScale = rawWordItems || rawSegItems || [];
  let maxRawTs = 0;
  for (const item of itemsForScale) {
    const s = pickStartField(item);
    const e = pickEndField(item);
    if (s !== null && s > maxRawTs) maxRawTs = s;
    if (e !== null && e > maxRawTs) maxRawTs = e;
  }
  const tsScale =
    maxRawTs > maxDur * 2.5 && maxRawTs / 1000 <= maxDur * 1.25 ? 0.001 : 1;

  if (rawWordItems && rawWordItems.length > 0) {
    let cursorSec = 0;
    for (const w of rawWordItems) {
      const txt = applyIsAutoBulgarianGlossary(String(w?.text ?? w?.word ?? w?.token ?? ""));
      if (!txt) continue;
      const rawSpokenStr = typeof w?.spoken === "string" && w.spoken.trim() ? w.spoken.trim() : undefined;
      const parsedStart = pickStartField(w);
      const parsedEnd = pickEndField(w);
      const rawStart = parsedStart !== null ? parsedStart * tsScale : cursorSec;
      const startSec = Math.max(0, Math.min(maxDur - 0.05, rawStart));
      const rawEnd = parsedEnd !== null ? parsedEnd * tsScale : startSec + 0.28;
      const endSec = Math.max(startSec + 0.05, Math.min(maxDur, rawEnd));
      cursorSec = endSec;

      const parts = txt.split(/\s+/).filter(Boolean);
      const isAtomicMultiWord =
        parts.length > 1 &&
        (rawSpokenStr !== undefined ||
          /^(?:\d[\d\s]*\s*(?:€|к\.с\.|км|нм|г\.|лв\.?)|IS AUTO|LED Matrix|Soft Close|Apple CarPlay|Android Auto|Head-Up Display|360°\s*камер\p{L}*)$/iu.test(
            txt,
          ));

      if (parts.length <= 1 || isAtomicMultiWord) {
        rawWords.push({
          text: txt,
          startSec: Number(startSec.toFixed(3)),
          endSec: Number(endSec.toFixed(3)),
          isHighlight: isHighlightAutomotiveWord(txt),
          ...(rawSpokenStr ? { spoken: rawSpokenStr } : {}),
        });
      } else {
        const slice = (endSec - startSec) / parts.length;
        parts.forEach((p, idx) => {
          const ps = startSec + idx * slice;
          const pe = idx === parts.length - 1 ? endSec : startSec + (idx + 1) * slice;
          rawWords.push({
            text: p,
            startSec: Number(ps.toFixed(3)),
            endSec: Number(Math.max(ps + 0.04, pe).toFixed(3)),
            isHighlight: isHighlightAutomotiveWord(p),
          });
        });
      }
    }
  } else if (rawSegItems && rawSegItems.length > 0) {
    let cursorSec = 0;
    for (const s of rawSegItems) {
      const txt = applyIsAutoBulgarianGlossary(String(s?.text ?? s?.caption ?? s?.subtitle ?? ""));
      if (!txt) continue;
      const parsedStart = pickStartField(s);
      const parsedEnd = pickEndField(s);
      const startSec = Math.max(
        0,
        Math.min(maxDur - 0.15, parsedStart !== null ? parsedStart * tsScale : cursorSec),
      );
      const endSec = Math.max(
        startSec + 0.15,
        Math.min(maxDur, parsedEnd !== null ? parsedEnd * tsScale : startSec + 1.8),
      );
      cursorSec = endSec;
      const retimed = retimeEditedCueWords(
        { id: "tmp", startSec, endSec, text: txt, words: [] },
        txt,
      );
      rawWords.push(...retimed.words);
    }
  } else if (typeof (parsed?.transcript ?? parsed?.text ?? parsed?.fullText) === "string") {
    const plain = applyIsAutoBulgarianGlossary(
      String(parsed.transcript ?? parsed.text ?? parsed.fullText),
    );
    if (plain) {
      const retimed = retimeEditedCueWords(
        { id: "tmp", startSec: 0.15, endSec: Math.max(0.8, maxDur - 0.15), text: plain, words: [] },
        plain,
      );
      rawWords.push(...retimed.words);
    }
  }

  // If all timestamps collapsed to nearly the same spot (e.g. model emitted 0 for every word), redistribute cleanly across duration
  if (rawWords.length >= 2) {
    const minS = Math.min(...rawWords.map((w) => w.startSec));
    const maxE = Math.max(...rawWords.map((w) => w.endSec));
    if (maxE - minS < Math.min(0.4, maxDur * 0.12)) {
      const full = rawWords.map((w) => w.text).join(" ");
      const spread = retimeEditedCueWords(
        { id: "tmp", startSec: 0.15, endSec: Math.max(0.8, maxDur - 0.15), text: full, words: [] },
        full,
      );
      rawWords.splice(0, rawWords.length, ...spread.words);
    }
  }

  // Enforce monotonic finite ordering
  rawWords.sort((a, b) => a.startSec - b.startSec);
  for (let i = 1; i < rawWords.length; i++) {
    if (rawWords[i].startSec < rawWords[i - 1].startSec) {
      rawWords[i].startSec = rawWords[i - 1].startSec;
    }
    if (rawWords[i].endSec < rawWords[i].startSec + 0.04) {
      rawWords[i].endSec = Number((rawWords[i].startSec + 0.04).toFixed(3));
    }
  }

  const cues = buildPresenterSubtitleCues(rawWords, { maxWordsPerCue });

  const callouts: PresenterCallout[] = Array.isArray(parsed?.callouts)
    ? parsed.callouts
        .map((c: any, idx: number) => {
          const text = applyIsAutoBulgarianGlossary(String(c?.text || "")).slice(0, 48);
          const sVal = pickStartField(c);
          const eVal = pickEndField(c);
          const startSec = Math.max(0, Math.min(maxDur, (sVal ?? 0) * tsScale));
          const endSec = Math.max(
            startSec + 1.8,
            Math.min(maxDur, eVal !== null ? eVal * tsScale : startSec + 3.0),
          );
          return {
            id: `callout_${idx + 1}`,
            startSec: Number(startSec.toFixed(2)),
            endSec: Number(endSec.toFixed(2)),
            text,
          };
        })
        .filter((c: PresenterCallout) => c.text.length >= 2)
        .slice(0, 5)
    : [];

  const engineSoundRanges: Array<{ startSec: number; endSec: number }> = Array.isArray(
    parsed?.engineSoundRanges,
  )
    ? parsed.engineSoundRanges
        .map((r: any) => ({
          startSec: Math.max(0, Math.min(maxDur, (pickStartField(r) ?? 0) * tsScale)),
          endSec: Math.max(0, Math.min(maxDur, (pickEndField(r) ?? 0) * tsScale)),
        }))
        .filter((r: { startSec: number; endSec: number }) => r.endSec - r.startSec >= 0.4)
    : [];

  return {
    words: rawWords,
    cues,
    callouts,
    engineSoundRanges,
    fullText: cues.map((c) => c.text).join(" "),
  };
}

// ---------------------------------------------------------------------------
// 6b. DSP Acoustic Pause-Chunking & 5ms Forced Word-to-Voice Alignment
// ---------------------------------------------------------------------------

export interface AcousticSpeechChunk {
  startSec: number;
  endSec: number;
}

function highPassFilterSpeechPcm(pcm: Float32Array, sampleRate: number, cutoffHz = 120): Float32Array {
  const out = new Float32Array(pcm.length);
  if (pcm.length === 0) return out;
  const dt = 1 / Math.max(8000, sampleRate);
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const alpha = rc / (rc + dt);
  let prevY = 0;
  let prevX = pcm[0];
  out[0] = 0;
  for (let i = 1; i < pcm.length; i++) {
    const x = pcm[i];
    const y = alpha * (prevY + x - prevX);
    out[i] = y;
    prevY = y;
    prevX = x;
  }
  return out;
}

/**
 * Splits long presenter audio (> 22s) at genuine quiet silence valleys every ~16–20s
 * so Gemini multimodal transcription resets its clock at every natural pause and NEVER drifts!
 */
export function planAcousticSpeechChunks(
  pcm: Float32Array,
  sampleRate: number,
  opts?: { targetChunkSec?: number; maxChunkSec?: number; minChunkSec?: number },
): AcousticSpeechChunk[] {
  const sr = Math.max(8000, sampleRate || 16000);
  const totalDur = pcm.length / sr;
  const maxChunkSec = Math.max(12, opts?.maxChunkSec ?? 22);
  const targetChunkSec = Math.max(8, Math.min(maxChunkSec - 2, opts?.targetChunkSec ?? 16));
  const minChunkSec = Math.max(6, Math.min(targetChunkSec - 2, opts?.minChunkSec ?? 10));

  if (totalDur <= maxChunkSec || pcm.length < sr * 2) {
    return [{ startSec: 0, endSec: Number(Math.max(0.1, totalDur).toFixed(3)) }];
  }

  const hpf = highPassFilterSpeechPcm(pcm, sr, 120);
  const frameSec = 0.01; // 10ms RMS resolution
  const frameSamples = Math.max(1, Math.floor(sr * frameSec));
  const nFrames = Math.max(1, Math.floor(hpf.length / frameSamples));
  const rms = new Float32Array(nFrames);

  for (let f = 0; f < nFrames; f++) {
    const off = f * frameSamples;
    let sq = 0;
    for (let i = 0; i < frameSamples; i++) {
      const s = hpf[off + i] || 0;
      sq += s * s;
    }
    rms[f] = Math.sqrt(sq / frameSamples);
  }

  // Smooth over 80ms (8 frames) so we select true breath pauses, never 10ms consonant dips mid-word
  const smoothRms = new Float32Array(nFrames);
  let sum = 0;
  const win = 8;
  for (let f = 0; f < nFrames; f++) {
    sum += rms[f];
    if (f >= win) sum -= rms[f - win];
    smoothRms[f] = sum / Math.min(f + 1, win);
  }

  const sorted = Array.from(smoothRms).sort((a, b) => a - b);
  const peakRef = Math.max(1e-4, sorted[Math.floor(nFrames * 0.92)] || 1e-4);

  const chunks: AcousticSpeechChunk[] = [];
  let cursorSec = 0;

  while (totalDur - cursorSec > maxChunkSec) {
    const idealSec = cursorSec + targetChunkSec;
    const minSearchSec = cursorSec + minChunkSec;
    const maxSearchSec = Math.min(totalDur - 5.0, cursorSec + maxChunkSec);
    const fMin = Math.max(0, Math.floor(minSearchSec / frameSec));
    const fMax = Math.min(nFrames - 1, Math.floor(maxSearchSec / frameSec));

    let bestFrame = Math.round(idealSec / frameSec);
    let bestScore = Infinity;

    for (let f = fMin; f <= fMax; f++) {
      const tSec = f * frameSec;
      const normEnergy = smoothRms[f] / peakRef;
      const distPenalty = (Math.abs(tSec - idealSec) / Math.max(1, maxSearchSec - minSearchSec)) * 0.14;
      const score = normEnergy + distPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestFrame = f;
      }
    }

    const splitSec = Number(Math.max(cursorSec + 4, bestFrame * frameSec).toFixed(3));
    chunks.push({ startSec: Number(cursorSec.toFixed(3)), endSec: splitSec });
    cursorSec = splitSec;
  }

  if (totalDur - cursorSec > 0.15) {
    chunks.push({
      startSec: Number(cursorSec.toFixed(3)),
      endSec: Number(totalDur.toFixed(3)),
    });
  }

  return chunks;
}

/**
 * Guided 5ms Acoustic PCM Forced Word Aligner for Live Presenter Recordings:
 * 1. High-pass filters outdoor wind/engine rumble (120 Hz) and detects exact 5ms vocal speech islands
 *    (voiced energy + unvoiced Bulgarian sibilant ZCR).
 * 2. Anchors Gemini's word phrases strictly onto the real vocal onsets & breath pauses in the waveform
 *    (eliminating LLM start/end lag and cumulative drift!).
 * 3. Runs our 2-Stage 5ms Sibilant-Aware Monotonic Viterbi Forced Aligner (`alignAcousticPcmToSpokenTokens`)
 *    inside each spoken phrase so every individual highlighted word pops in lockstep with the voice!
 */
export function alignPresenterWordsToAudioPcm(params: {
  words: ReadonlyArray<PresenterWordTiming>;
  pcm: Float32Array;
  sampleRate: number;
  chunkOffsetSec?: number;
  totalDurationSec?: number;
}): PresenterWordTiming[] {
  const offset = Math.max(0, params.chunkOffsetSec ?? 0);
  const sr = Math.max(8000, params.sampleRate || 16000);
  const chunkDur = params.pcm.length / sr;
  const maxDur = params.totalDurationSec ?? offset + chunkDur;

  if (params.words.length === 0) return [];

  const cleanWords: PresenterWordTiming[] = params.words.map((w) => ({
    ...w,
    startSec: Math.max(0, Math.min(chunkDur, Number.isFinite(w.startSec) ? w.startSec : 0)),
    endSec: Math.max(0.05, Math.min(chunkDur, Number.isFinite(w.endSec) ? w.endSec : 0.25)),
  }));

  if (params.pcm.length < sr * 0.15) {
    return cleanWords.map((w) => ({
      ...w,
      startSec: Number(Math.min(maxDur, offset + w.startSec).toFixed(3)),
      endSec: Number(Math.min(maxDur, offset + Math.max(w.startSec + 0.05, w.endSec)).toFixed(3)),
    }));
  }

  // 1. Strip wind / engine low-frequency rumble & build 5ms RMS + ZCR speech envelope
  const hpf = highPassFilterSpeechPcm(params.pcm, sr, 120);
  const frameSec = 0.005;
  const frameSamples = Math.max(1, Math.floor(sr * frameSec));
  const nFrames = Math.max(1, Math.floor(hpf.length / frameSamples));
  const rms = new Float32Array(nFrames);
  const zcr = new Float32Array(nFrames);

  for (let f = 0; f < nFrames; f++) {
    const off = f * frameSamples;
    let sq = 0;
    let crossings = 0;
    let prev = hpf[off] || 0;
    for (let i = 0; i < frameSamples; i++) {
      const s = hpf[off + i] || 0;
      sq += s * s;
      if (i > 0 && ((s >= 0 && prev < 0) || (s < 0 && prev >= 0))) crossings++;
      prev = s;
    }
    rms[f] = Math.sqrt(sq / frameSamples);
    zcr[f] = crossings / frameSamples;
  }

  const sortedRms = Array.from(rms).sort((a, b) => a - b);
  const noiseFloor = sortedRms[Math.floor(nFrames * 0.15)] || 0;
  const p95 = sortedRms[Math.floor(nFrames * 0.95)] || sortedRms[nFrames - 1] || 0;
  const snr = p95 / Math.max(1e-5, noiseFloor);

  if (p95 < 1e-4) {
    return cleanWords.map((w) => ({
      ...w,
      startSec: Number(Math.min(maxDur, offset + w.startSec).toFixed(3)),
      endSec: Number(Math.min(maxDur, offset + Math.max(w.startSec + 0.05, w.endSec)).toFixed(3)),
    }));
  }

  const voicedThresh = Math.max(noiseFloor * 2.4, p95 * 0.045);
  const sibilantThresh = Math.max(noiseFloor * 1.8, p95 * 0.015);
  const softThresh = Math.max(noiseFloor * 1.5, p95 * 0.012);

  const isActive = (f: number) =>
    rms[f] >= voicedThresh || (zcr[f] >= 0.16 && rms[f] >= sibilantThresh);

  // 2. Build merged acoustic speech islands (merging intra-word consonant gaps <= 240ms)
  interface SpeechIsland {
    startSec: number;
    endSec: number;
  }
  const rawIslands: Array<{ startF: number; endF: number }> = [];
  let inSpeech = false;
  let segStartF = 0;
  for (let f = 0; f < nFrames; f++) {
    if (isActive(f)) {
      if (!inSpeech) {
        inSpeech = true;
        segStartF = f;
      }
    } else if (inSpeech) {
      rawIslands.push({ startF: segStartF, endF: f - 1 });
      inSpeech = false;
    }
  }
  if (inSpeech) rawIslands.push({ startF: segStartF, endF: nFrames - 1 });

  const maxMergeGapFrames = Math.round(0.24 / frameSec);
  const mergedIslands: Array<{ startF: number; endF: number }> = [];
  for (const isl of rawIslands) {
    const prev = mergedIslands[mergedIslands.length - 1];
    if (prev && isl.startF - prev.endF <= maxMergeGapFrames) {
      prev.endF = isl.endF;
    } else {
      mergedIslands.push({ ...isl });
    }
  }

  const islands: SpeechIsland[] = [];
  for (const isl of mergedIslands) {
    // Refine vocal onset backward up to 50ms & tail forward up to 35ms
    let sF = isl.startF;
    const minSF = Math.max(0, sF - 10);
    while (sF > minSF && rms[sF - 1] >= softThresh) sF--;
    let eF = isl.endF;
    const maxEF = Math.min(nFrames - 1, eF + 7);
    while (eF < maxEF && rms[eF + 1] >= softThresh) eF++;

    const startSec = sF * frameSec;
    const endSec = (eF + 1) * frameSec;
    if (endSec - startSec >= 0.06) {
      islands.push({ startSec, endSec });
    }
  }

  if (islands.length === 0) {
    return cleanWords.map((w) => ({
      ...w,
      startSec: Number(Math.min(maxDur, offset + w.startSec).toFixed(3)),
      endSec: Number(Math.min(maxDur, offset + Math.max(w.startSec + 0.05, w.endSec)).toFixed(3)),
    }));
  }

  // 3. Filter islands close to Gemini's global speech span (excludes distant engine revs / door slams)
  const gemFirst = cleanWords[0].startSec;
  const gemLast = Math.max(gemFirst + 0.15, cleanWords[cleanWords.length - 1].endSec);
  const speechIslands = islands.filter(
    (isl) => isl.endSec >= gemFirst - 1.6 && isl.startSec <= gemLast + 1.6,
  );
  const usableIslands = speechIslands.length > 0 ? speechIslands : islands;

  const acFirst = usableIslands[0].startSec;
  const acLast = usableIslands[usableIslands.length - 1].endSec;
  const gemSpan = Math.max(0.2, gemLast - gemFirst);
  const acSpan = Math.max(0.2, acLast - acFirst);
  const spanRatio = acSpan / gemSpan;

  // Apply gentle global linear anchor when acoustic span plausibly matches spoken duration
  const anchoredWords: PresenterWordTiming[] =
    spanRatio >= 0.62 && spanRatio <= 1.55
      ? cleanWords.map((w) => {
          const s = acFirst + (w.startSec - gemFirst) * spanRatio;
          const e = acFirst + (w.endSec - gemFirst) * spanRatio;
          return {
            ...w,
            startSec: Math.max(0, Math.min(chunkDur, s)),
            endSec: Math.max(Math.max(0, Math.min(chunkDur, s)) + 0.05, Math.min(chunkDur, e)),
          };
        })
      : cleanWords;

  // 4. Split into natural pause/breath phrase groups
  const groups: PresenterWordTiming[][] = [];
  let curGroup: PresenterWordTiming[] = [];
  for (let i = 0; i < anchoredWords.length; i++) {
    const w = anchoredWords[i];
    if (curGroup.length > 0) {
      const prev = curGroup[curGroup.length - 1];
      const gap = w.startSec - prev.endSec;
      const endsSentence = /[.!?…]+$/.test(prev.text);
      if (gap >= 0.24 || (endsSentence && gap >= 0.14)) {
        groups.push(curGroup);
        curGroup = [w];
        continue;
      }
    }
    curGroup.push(w);
  }
  if (curGroup.length > 0) groups.push(curGroup);

  // 5. Snap each phrase group onto its real acoustic speech island(s) & run 5ms Viterbi forced alignment!
  const alignedLocal: PresenterWordTiming[] = [];
  let prevGroupEndSec = 0;

  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const g = groups[gIdx];
    const gStartPrior = Math.max(prevGroupEndSec, g[0].startSec);
    const gEndPrior = Math.max(gStartPrior + 0.12, g[g.length - 1].endSec);
    const nextPriorStart =
      gIdx + 1 < groups.length ? Math.max(gEndPrior, groups[gIdx + 1][0].startSec) : chunkDur;

    // Find acoustic islands overlapping or within ±0.45s of this phrase group
    const matchingIslands = usableIslands.filter(
      (isl) => isl.endSec >= gStartPrior - 0.35 && isl.startSec <= gEndPrior + 0.35,
    );

    let winStart = gStartPrior;
    let winEnd = gEndPrior;
    if (matchingIslands.length > 0) {
      const firstIsl = matchingIslands[0];
      const lastIsl = matchingIslands[matchingIslands.length - 1];
      // Snap start strictly to real vocal onset when an island starts nearby
      if (Math.abs(firstIsl.startSec - gStartPrior) <= 0.55 && firstIsl.startSec >= prevGroupEndSec - 0.02) {
        winStart = Math.max(prevGroupEndSec, firstIsl.startSec);
      }
      // Clamp/snap end to real vocal offset without stealing time from the next group
      if (Math.abs(lastIsl.endSec - gEndPrior) <= 0.55) {
        winEnd = Math.min(nextPriorStart, lastIsl.endSec);
      }
      if (winEnd < winStart + Math.min(0.18, g.length * 0.06)) {
        winEnd = Math.min(chunkDur, Math.max(winStart + 0.12, gEndPrior));
      }
    }

    const winDur = Math.max(0.08, winEnd - winStart);

    if (g.length === 1) {
      const clampedEnd = Math.min(winEnd, winStart + Math.max(0.25, Math.min(1.6, gEndPrior - gStartPrior + 0.25)));
      alignedLocal.push({
        ...g[0],
        startSec: winStart,
        endSec: Math.max(winStart + 0.06, clampedEnd),
      });
      prevGroupEndSec = Math.max(winStart + 0.06, clampedEnd);
      continue;
    }

    // Slice exact HPF-cleaned PCM for this phrase and run 5ms Bulgarian Acoustic Viterbi Forced Alignment!
    const sSample = Math.max(0, Math.min(hpf.length - 1, Math.floor(winStart * sr)));
    const eSample = Math.max(sSample + 1, Math.min(hpf.length, Math.ceil(winEnd * sr)));
    const phrasePcm = hpf.subarray(sSample, eSample);

    let viterbiProjected: Array<{ startSec: number; endSec: number }> | null = null;
    if (phrasePcm.length >= sr * 0.12 && snr >= 2.4) {
      try {
        // Map each PresenterWordTiming individually to its spoken tokens so multi-word
        // atomic tokens ("29 900 €", "340 к.с.", "IS AUTO") preserve exact 1:1 spans.
        const flatSpokenTokens: SpokenTokenEntry[] = [];
        const wordSpokenRanges: Array<{ firstIdx: number; lastIdx: number }> = [];
        for (let wi = 0; wi < g.length; wi++) {
          const w = g[wi];
          const sourceForSpoken = w.spoken && w.spoken.trim().length > 0 ? w.spoken.trim() : w.text;
          const subMap = buildSingleTextDisplayToSpokenMap(
            sourceForSpoken,
            "exterior",
            `pres_g_${gIdx}_w_${wi}`,
          );
          const fallbackClean = w.text.trim().toLowerCase() || "а";
          const pieces: SpokenTokenEntry[] =
            subMap.flatSpokenTokens.length > 0
              ? subMap.flatSpokenTokens
              : [
                  {
                    clean: fallbackClean,
                    raw: w.text.trim() || "а",
                    phonWeight: Math.max(0.5, fallbackClean.length * 0.25),
                    pausePrior: 0,
                    displayIdx: wi,
                    segmentIndex: 0,
                  },
                ];
          const firstIdx = flatSpokenTokens.length;
          for (const p of pieces) flatSpokenTokens.push(p);
          wordSpokenRanges.push({ firstIdx, lastIdx: flatSpokenTokens.length - 1 });
        }

        if (flatSpokenTokens.length > 0 && wordSpokenRanges.length === g.length) {
          const spokenTimings = alignAcousticPcmToSpokenTokens(
            phrasePcm,
            sr,
            flatSpokenTokens,
          );
          if (spokenTimings.length === flatSpokenTokens.length) {
            const proj: Array<{ startSec: number; endSec: number }> = [];
            for (const rng of wordSpokenRanges) {
              const firstSp = spokenTimings[rng.firstIdx];
              const lastSp = spokenTimings[rng.lastIdx];
              if (!firstSp || !lastSp) {
                proj.length = 0;
                break;
              }
              proj.push({
                startSec: winStart + firstSp.start,
                endSec: winStart + lastSp.end,
              });
            }
            if (proj.length === g.length) {
              viterbiProjected = proj;
            }
          }
        }
      } catch {
        viterbiProjected = null;
      }
    }

    // Build fallback/guide relative ratios from Gemini timestamps & syllable weights
    const gSpan = Math.max(0.08, g[g.length - 1].endSec - g[0].startSec);
    const sylWeights = g.map((w) => {
      const vowels = (w.text.toLowerCase().match(/[аеиоуъюяaeiouy]/gu) || []).length;
      return Math.max(0.45, vowels * 0.8 + w.text.length * 0.16);
    });
    const totalSylW = sylWeights.reduce((a, b) => a + b, 0) || 1;
    let sylCursor = winStart;
    const guideTimings = g.map((w, idx) => {
      const sylStart = sylCursor;
      const sylDur = (sylWeights[idx] / totalSylW) * winDur;
      const sylEnd = sylStart + sylDur;
      sylCursor = sylEnd;

      const gemRelStart = winStart + ((w.startSec - g[0].startSec) / gSpan) * winDur;
      const gemRelEnd = winStart + ((w.endSec - g[0].startSec) / gSpan) * winDur;
      return {
        startSec: 0.55 * sylStart + 0.45 * gemRelStart,
        endSec: 0.55 * sylEnd + 0.45 * gemRelEnd,
      };
    });

    const acWeight = snr >= 3.2 ? 0.82 : 0.65;
    let cursor = winStart;
    for (let i = 0; i < g.length; i++) {
      const vit = viterbiProjected?.[i];
      const gui = guideTimings[i];
      let s = vit ? acWeight * vit.startSec + (1 - acWeight) * gui.startSec : gui.startSec;
      let e = vit ? acWeight * vit.endSec + (1 - acWeight) * gui.endSec : gui.endSec;

      if (i === 0) s = winStart;
      s = Math.max(cursor, Math.min(winEnd - 0.05, s));
      if (i === g.length - 1) {
        e = Math.max(s + 0.06, winEnd);
      } else {
        e = Math.max(s + 0.055, Math.min(winEnd - 0.05 * (g.length - 1 - i), e));
      }
      alignedLocal.push({
        ...g[i],
        startSec: s,
        endSec: e,
      });
      cursor = e;
    }
    prevGroupEndSec = Math.max(prevGroupEndSec, cursor);
  }

  // 6. Apply chunkOffsetSec & enforce strict monotonic timestamps within [0, maxDur]
  const finalWords: PresenterWordTiming[] = [];
  let lastEnd = 0;
  for (const w of alignedLocal) {
    const startSec = Number(Math.max(lastEnd, Math.min(maxDur - 0.05, offset + w.startSec)).toFixed(3));
    const endSec = Number(Math.max(startSec + 0.05, Math.min(maxDur, offset + w.endSec)).toFixed(3));
    finalWords.push({ ...w, startSec, endSec });
    lastEnd = endSec;
  }

  // If dense trailing words walked past `maxDur`, compress the overflowing tail cleanly into `[anchorStart, maxDur]`
  if (finalWords.length > 0 && finalWords[finalWords.length - 1].endSec > maxDur) {
    let overflowIdx = finalWords.length - 1;
    while (overflowIdx > 0 && finalWords[overflowIdx].endSec > maxDur) {
      overflowIdx--;
    }
    const anchorStart = overflowIdx === 0 ? Math.min(finalWords[0].startSec, Math.max(0, maxDur - 0.05)) : finalWords[overflowIdx].startSec;
    const rawSpan = Math.max(0.05, finalWords[finalWords.length - 1].endSec - anchorStart);
    const availSpan = Math.max(0.05, maxDur - anchorStart);
    const scale = availSpan / rawSpan;
    const tailCount = finalWords.length - overflowIdx;
    const minWordDur = Math.min(0.04, availSpan / Math.max(1, tailCount));
    let cursor = anchorStart;
    for (let i = overflowIdx; i < finalWords.length; i++) {
      const w = finalWords[i];
      const remWords = finalWords.length - 1 - i;
      const mappedStart = anchorStart + (w.startSec - anchorStart) * scale;
      const mappedEnd = anchorStart + (w.endSec - anchorStart) * scale;
      const s = Number(Math.max(cursor, Math.min(maxDur - minWordDur * (remWords + 1), mappedStart)).toFixed(3));
      const e =
        i === finalWords.length - 1
          ? Number(maxDur.toFixed(3))
          : Number(Math.max(s + minWordDur, Math.min(maxDur - minWordDur * remWords, mappedEnd)).toFixed(3));
      finalWords[i] = { ...w, startSec: s, endSec: Math.min(Number(maxDur.toFixed(3)), e) };
      cursor = finalWords[i].endSec;
    }
  }
  return finalWords;
}

/**
 * Flattens all word-level entries from a list of presenter cues in exact display order.
 */
export function flattenPresenterCueWords(
  cues: ReadonlyArray<PresenterSubtitleCue>,
): PresenterWordTiming[] {
  const out: PresenterWordTiming[] = [];
  for (const raw of cues) {
    const cue = ensurePresenterCueWords(raw);
    for (const w of cue.words) out.push(w);
  }
  return out;
}

/**
 * Projects newly aligned word-level timestamps back into existing presenter cues while
 * preserving user cue splits, IDs, edited display wording, and highlight flags.
 */
export function realignPresenterCuesWithAlignedWords(
  cues: ReadonlyArray<PresenterSubtitleCue>,
  alignedWords: ReadonlyArray<PresenterWordTiming>,
): PresenterSubtitleCue[] {
  const normalizedCues = cues.map(ensurePresenterCueWords);
  const totalWords = normalizedCues.reduce((sum, c) => sum + c.words.length, 0);
  if (totalWords === 0 || alignedWords.length !== totalWords) {
    return normalizedCues;
  }

  let cursor = 0;
  const out: PresenterSubtitleCue[] = [];
  for (const cue of normalizedCues) {
    const nextWords: PresenterWordTiming[] = [];
    for (let i = 0; i < cue.words.length; i++) {
      const orig = cue.words[i];
      const aligned = alignedWords[cursor++];
      const startSec = Number(Math.max(0, aligned.startSec).toFixed(3));
      const endSec = Number(Math.max(startSec + 0.04, aligned.endSec).toFixed(3));
      nextWords.push({
        ...orig,
        startSec,
        endSec,
        ...(aligned.spoken && !orig.spoken ? { spoken: aligned.spoken } : {}),
      });
    }
    const startSec =
      nextWords.length > 0 ? nextWords[0].startSec : Number(Math.max(0, cue.startSec).toFixed(3));
    const endSec =
      nextWords.length > 0
        ? Math.max(startSec + 0.08, nextWords[nextWords.length - 1].endSec)
        : Number(Math.max(startSec + 0.08, cue.endSec).toFixed(3));
    out.push({
      ...cue,
      startSec: Number(startSec.toFixed(3)),
      endSec: Number(endSec.toFixed(3)),
      text: nextWords.length > 0 ? nextWords.map((w) => w.text).join(" ") : cue.text,
      words: nextWords,
    });
  }
  return out;
}

export interface ActivePresenterSubtitleSelection {
  cueIndex: number;
  cue: PresenterSubtitleCue;
  activeWordIndex: number;
  isPausedPreviewFallback: boolean;
}

/**
 * Zero-lag deterministic selector for the active subtitle cue and highlighted word at `timeSec`.
 *
 * Uses latest-onset priority (`timeSec >= startSec - leadSec`) so consecutive cues and words
 * switch immediately on the exact neural/acoustic onset frame (0ms handoff lag instead of the
 * legacy +45ms tail bleed), while retaining a short `tailHoldSec` release ONLY when transitioning
 * into silence.
 */
export function selectActivePresenterCueAndWord(
  cues: ReadonlyArray<PresenterSubtitleCue>,
  timeSec: number,
  opts?: {
    previewFirstWhenPaused?: boolean;
    leadSec?: number;
    tailHoldSec?: number;
  },
): ActivePresenterSubtitleSelection | null {
  if (!cues || cues.length === 0) return null;
  const leadSec = opts?.leadSec ?? 0.012;
  const tailHoldSec = opts?.tailHoldSec ?? 0.04;
  const previewFirstWhenPaused = Boolean(opts?.previewFirstWhenPaused);

  let cueIndex = -1;
  for (let i = cues.length - 1; i >= 0; i--) {
    const c = cues[i];
    if (!c || !String(c.text || "").trim()) continue;
    const cueEnd = Math.max(c.startSec + 0.05, c.endSec);
    if (timeSec >= c.startSec - leadSec && timeSec <= cueEnd + tailHoldSec) {
      cueIndex = i;
      break;
    }
  }

  let isPausedPreviewFallback = false;
  let fallbackAtCueTail = false;
  if (cueIndex === -1 && previewFirstWhenPaused) {
    cueIndex = cues.findIndex(
      (c) => c.endSec >= timeSec && String(c.text || "").trim().length > 0,
    );
    if (cueIndex === -1) {
      // Past the last cue: keep the LAST non-empty cue instead of wrapping all the way back to cue #1!
      for (let i = cues.length - 1; i >= 0; i--) {
        if (cues[i] && String(cues[i].text || "").trim().length > 0) {
          cueIndex = i;
          fallbackAtCueTail = true;
          break;
        }
      }
    }
    isPausedPreviewFallback = cueIndex !== -1;
  }

  if (cueIndex === -1) return null;
  const cue = ensurePresenterCueWords(cues[cueIndex]);
  if (cue.words.length === 0) return null;

  const effectiveT = isPausedPreviewFallback
    ? fallbackAtCueTail
      ? cue.words[cue.words.length - 1].startSec + 0.06
      : cue.words[0].startSec + 0.06
    : timeSec;
  let activeWordIndex = 0;
  for (let i = cue.words.length - 1; i >= 0; i--) {
    if (effectiveT >= cue.words[i].startSec - leadSec) {
      activeWordIndex = i;
      break;
    }
  }

  return {
    cueIndex,
    cue,
    activeWordIndex,
    isPausedPreviewFallback,
  };
}

export interface PresenterPreviewClockInput {
  videoCurrentTime: number;
  videoPaused: boolean;
  videoSeeking: boolean;
  videoReadyState: number;
  isScrubbing: boolean;
  displayTimeSec: number;
  pendingSeekSec: number | null;
  rvfcMediaTimeSec?: number | null;
  rvfcAgeMs?: number;
}

/**
 * Resolves the authoritative preview timestamp for the live subtitle canvas and cue highlighter.
 * Prevents iOS Safari async/deferred `<video>` seeks (where `video.currentTime` lags or stays 0
 * while `seeking` or `readyState === 0`) from freezing subtitles on cue #1 during scrubbing.
 */
export function resolvePresenterPreviewTimeSec(input: PresenterPreviewClockInput): number {
  const safeDisplay = Number.isFinite(input.displayTimeSec) ? Math.max(0, input.displayTimeSec) : 0;
  if (input.isScrubbing) {
    return safeDisplay;
  }
  if (input.pendingSeekSec !== null && Number.isFinite(input.pendingSeekSec)) {
    return Math.max(0, input.pendingSeekSec);
  }
  if (input.videoSeeking || input.videoReadyState < 1) {
    return safeDisplay;
  }
  if (
    !input.videoPaused &&
    typeof input.rvfcMediaTimeSec === "number" &&
    Number.isFinite(input.rvfcMediaTimeSec) &&
    input.rvfcMediaTimeSec >= 0 &&
    (input.rvfcAgeMs ?? Number.POSITIVE_INFINITY) < 350
  ) {
    return input.rvfcMediaTimeSec;
  }
  const safeVideoT = Number.isFinite(input.videoCurrentTime) ? Math.max(0, input.videoCurrentTime) : 0;
  if (input.videoPaused && safeDisplay > 0.35 && safeVideoT < 0.08) {
    return safeDisplay;
  }
  return safeVideoT;
}

/**
 * Guards `<video onTimeUpdate>` against clobbering the scrubber playhead with stale pre-seek
 * timestamps (e.g. 0.0s) while the user is dragging or an iOS Safari seek is still in flight.
 */
export function shouldAcceptPresenterVideoTimeUpdate(input: {
  videoCurrentTime: number;
  videoPaused: boolean;
  videoSeeking: boolean;
  isScrubbing: boolean;
  isPriming: boolean;
  pendingSeekSec: number | null;
  displayTimeSec: number;
}): boolean {
  if (input.isPriming || input.isScrubbing || input.videoSeeking || input.pendingSeekSec !== null) {
    return false;
  }
  const t = Number.isFinite(input.videoCurrentTime) ? Math.max(0, input.videoCurrentTime) : 0;
  if (input.videoPaused && input.displayTimeSec > 0.35 && t < 0.08) {
    return false;
  }
  return true;
}

/**
 * Shifts all presenter subtitle cues and word-level timings cleanly by `deltaSec` (positive = later, negative = earlier).
 */
export function shiftPresenterCuesByOffset(
  cues: ReadonlyArray<PresenterSubtitleCue>,
  deltaSec: number,
  maxDurationSec?: number,
): PresenterSubtitleCue[] {
  if (!Number.isFinite(deltaSec) || Math.abs(deltaSec) < 1e-4) {
    return cues.map(ensurePresenterCueWords);
  }
  const limit =
    typeof maxDurationSec === "number" && Number.isFinite(maxDurationSec) && maxDurationSec > 0.2
      ? maxDurationSec
      : Number.POSITIVE_INFINITY;

  return cues.map((raw) => {
    const cue = ensurePresenterCueWords(raw);
    const words = cue.words.map((w) => {
      const dur = Math.max(0.05, w.endSec - w.startSec);
      const startSec = Number(Math.max(0, Math.min(limit - 0.05, w.startSec + deltaSec)).toFixed(3));
      const endSec = Number(Math.max(startSec + 0.05, Math.min(limit, startSec + dur)).toFixed(3));
      return { ...w, startSec, endSec };
    });
    const startSec =
      words.length > 0
        ? words[0].startSec
        : Number(Math.max(0, Math.min(limit - 0.1, cue.startSec + deltaSec)).toFixed(3));
    const endSec =
      words.length > 0
        ? Math.max(startSec + 0.12, words[words.length - 1].endSec)
        : Number(Math.max(startSec + 0.12, Math.min(limit, cue.endSec + deltaSec)).toFixed(3));
    return {
      ...cue,
      startSec: Number(startSec.toFixed(3)),
      endSec: Number(endSec.toFixed(3)),
      words,
    };
  });
}

// ---------------------------------------------------------------------------
// 6b. Interactive Subtitle Timeline Engine (Drag, Resize, Snap, Split, Lanes)
// ---------------------------------------------------------------------------

export type SubtitleTimelineSnapKind = "playhead" | "cue_start" | "cue_end" | "bound";

export interface SubtitleTimelineSnapResult {
  startSec: number;
  endSec: number;
  snappedAtSec: number | null;
  snappedKind: SubtitleTimelineSnapKind | null;
}

export interface SubtitleTimelineLaneLayout {
  laneByCueId: Record<string, number>;
  laneCount: number;
  overlappingCueIds: Set<string>;
}

export interface SubtitleTimelineRulerTick {
  timeSec: number;
  isMajor: boolean;
  label: string;
}

function roundTimelineSec(sec: number): number {
  return Number((Number.isFinite(sec) ? Math.max(0, sec) : 0).toFixed(3));
}

function sortPresenterCuesChronologically(
  cues: ReadonlyArray<PresenterSubtitleCue>,
): PresenterSubtitleCue[] {
  return cues
    .map((cue, idx) => ({ cue, idx }))
    .sort((a, b) => {
      const ds = a.cue.startSec - b.cue.startSec;
      if (Math.abs(ds) > 1e-4) return ds;
      const de = a.cue.endSec - b.cue.endSec;
      if (Math.abs(de) > 1e-4) return de;
      return a.idx - b.idx;
    })
    .map((x) => x.cue);
}

/**
 * Translates or proportionally rescales a cue's word-level timestamps to fit `[newStartSec, newEndSec]`
 * without losing word-level karaoke rhythm, highlights, or spoken pronunciation hints.
 */
export function scalePresenterCueWordsToRange(
  rawCue: PresenterSubtitleCue,
  rawStartSec: number,
  rawEndSec: number,
  minDurationSec = 0.15,
): PresenterSubtitleCue {
  const minDur = Math.max(0.08, minDurationSec);
  const startSec = roundTimelineSec(rawStartSec);
  const endSec = roundTimelineSec(Math.max(startSec + minDur, rawEndSec));
  const newDur = Math.max(minDur, endSec - startSec);
  const cue = ensurePresenterCueWords(rawCue);

  if (cue.words.length === 0) {
    return retimeEditedCueWords({ ...cue, startSec, endSec }, cue.text);
  }

  const oldStart = Number.isFinite(cue.startSec) ? cue.startSec : cue.words[0].startSec;
  const oldEnd = Math.max(
    oldStart + 0.05,
    Number.isFinite(cue.endSec) ? cue.endSec : cue.words[cue.words.length - 1].endSec,
  );
  const oldDur = Math.max(0.05, oldEnd - oldStart);
  const isPureShift = Math.abs(newDur - oldDur) < 0.002;

  const words: PresenterWordTiming[] = [];
  const n = cue.words.length;
  const minWordSpan = Math.min(0.04, newDur / Math.max(1, n * 1.5));

  for (let i = 0; i < n; i++) {
    const w = cue.words[i];
    let wStart: number;
    let wEnd: number;
    if (isPureShift) {
      const delta = startSec - oldStart;
      wStart = w.startSec + delta;
      wEnd = w.endSec + delta;
    } else {
      const rStart = Math.max(0, Math.min(1, (w.startSec - oldStart) / oldDur));
      const rEnd = Math.max(rStart, Math.min(1, (w.endSec - oldStart) / oldDur));
      wStart = startSec + rStart * newDur;
      wEnd = startSec + rEnd * newDur;
    }

    if (i === 0) {
      wStart = startSec;
    } else {
      const prevStart = words[i - 1].startSec;
      wStart = Math.max(prevStart, Math.min(endSec - minWordSpan, wStart));
    }

    if (i === n - 1) {
      wEnd = endSec;
    } else {
      wEnd = Math.max(wStart + minWordSpan, Math.min(endSec, wEnd));
    }

    words.push({
      ...w,
      startSec: roundTimelineSec(wStart),
      endSec: roundTimelineSec(Math.max(wStart + 0.015, wEnd)),
    });
  }

  return {
    ...cue,
    startSec,
    endSec,
    words,
  };
}

/**
 * Magnetic snap helper for dragging or trimming subtitle tabs against the playhead,
 * neighboring subtitle edges, and timeline bounds.
 */
export function snapSubtitleTimelineRange(params: {
  startSec: number;
  endSec: number;
  mode: "move" | "resize-start" | "resize-end";
  durationSec: number;
  cues: ReadonlyArray<PresenterSubtitleCue>;
  excludeCueIds?: ReadonlySet<string>;
  playheadSec?: number | null;
  snapThresholdSec?: number;
  minDurationSec?: number;
}): SubtitleTimelineSnapResult {
  const durLimit = Math.max(0.2, Number.isFinite(params.durationSec) ? params.durationSec : 1);
  const minDur = Math.max(0.08, params.minDurationSec ?? 0.15);
  const threshold = Math.max(0, params.snapThresholdSec ?? 0);
  const rawStart = roundTimelineSec(params.startSec);
  const rawEnd = roundTimelineSec(Math.max(rawStart + minDur, params.endSec));

  if (threshold <= 0) {
    return { startSec: rawStart, endSec: rawEnd, snappedAtSec: null, snappedKind: null };
  }

  const targets: Array<{ timeSec: number; kind: SubtitleTimelineSnapKind; priority: number }> = [
    { timeSec: 0, kind: "bound", priority: 2 },
    { timeSec: durLimit, kind: "bound", priority: 2 },
  ];
  if (typeof params.playheadSec === "number" && Number.isFinite(params.playheadSec)) {
    targets.push({
      timeSec: Math.max(0, Math.min(durLimit, params.playheadSec)),
      kind: "playhead",
      priority: 0,
    });
  }
  const excluded = params.excludeCueIds;
  for (const c of params.cues) {
    if (!c || excluded?.has(c.id)) continue;
    targets.push({ timeSec: roundTimelineSec(c.startSec), kind: "cue_start", priority: 1 });
    targets.push({ timeSec: roundTimelineSec(c.endSec), kind: "cue_end", priority: 1 });
  }

  const findBest = (edgeTime: number) => {
    let best: { timeSec: number; kind: SubtitleTimelineSnapKind; dist: number; priority: number } | null =
      null;
    for (const t of targets) {
      const dist = Math.abs(t.timeSec - edgeTime);
      if (dist > threshold) continue;
      if (
        !best ||
        dist < best.dist - 0.004 ||
        (Math.abs(dist - best.dist) <= 0.004 && t.priority < best.priority)
      ) {
        best = { timeSec: t.timeSec, kind: t.kind, dist, priority: t.priority };
      }
    }
    return best;
  };

  if (params.mode === "move") {
    const span = rawEnd - rawStart;
    const bestStart = findBest(rawStart);
    const bestEnd = findBest(rawEnd);
    let chosen: { delta: number; snappedAtSec: number; kind: SubtitleTimelineSnapKind } | null = null;
    if (bestStart && (!bestEnd || bestStart.dist <= bestEnd.dist)) {
      chosen = { delta: bestStart.timeSec - rawStart, snappedAtSec: bestStart.timeSec, kind: bestStart.kind };
    } else if (bestEnd) {
      chosen = { delta: bestEnd.timeSec - rawEnd, snappedAtSec: bestEnd.timeSec, kind: bestEnd.kind };
    }
    if (!chosen) {
      return { startSec: rawStart, endSec: rawEnd, snappedAtSec: null, snappedKind: null };
    }
    const maxStart = Math.max(0, durLimit - span);
    const snappedStart = roundTimelineSec(Math.max(0, Math.min(maxStart, rawStart + chosen.delta)));
    const snappedEnd = roundTimelineSec(Math.min(Math.max(durLimit, snappedStart + minDur), snappedStart + span));
    return {
      startSec: snappedStart,
      endSec: snappedEnd,
      snappedAtSec: roundTimelineSec(chosen.snappedAtSec),
      snappedKind: chosen.kind,
    };
  }

  if (params.mode === "resize-start") {
    const best = findBest(rawStart);
    if (!best) {
      return { startSec: rawStart, endSec: rawEnd, snappedAtSec: null, snappedKind: null };
    }
    const snappedStart = roundTimelineSec(Math.max(0, Math.min(rawEnd - minDur, best.timeSec)));
    return {
      startSec: snappedStart,
      endSec: rawEnd,
      snappedAtSec: snappedStart,
      snappedKind: best.kind,
    };
  }

  const best = findBest(rawEnd);
  if (!best) {
    return { startSec: rawStart, endSec: rawEnd, snappedAtSec: null, snappedKind: null };
  }
  const snappedEnd = roundTimelineSec(
    Math.max(rawStart + minDur, Math.min(Math.max(durLimit, rawStart + minDur), best.timeSec)),
  );
  return {
    startSec: rawStart,
    endSec: snappedEnd,
    snappedAtSec: snappedEnd,
    snappedKind: best.kind,
  };
}

/**
 * Moves a single subtitle tab (or ripples it together with all following tabs) to an exact
 * timestamp on the timeline, preserving word-level timings and optional magnetic snap.
 */
export function movePresenterCueOnTimeline(params: {
  cues: ReadonlyArray<PresenterSubtitleCue>;
  cueId: string;
  targetStartSec: number;
  durationSec: number;
  playheadSec?: number | null;
  snapThresholdSec?: number;
  rippleFollowing?: boolean;
  sortByTime?: boolean;
}): {
  cues: PresenterSubtitleCue[];
  movedCue: PresenterSubtitleCue | null;
  snappedAtSec: number | null;
  snappedKind: SubtitleTimelineSnapKind | null;
} {
  const idx = params.cues.findIndex((c) => c.id === params.cueId);
  if (idx === -1) {
    return {
      cues: params.cues.map(ensurePresenterCueWords),
      movedCue: null,
      snappedAtSec: null,
      snappedKind: null,
    };
  }

  const target = ensurePresenterCueWords(params.cues[idx]);
  const durLimit = Math.max(0.2, Number.isFinite(params.durationSec) ? params.durationSec : target.endSec);
  const span = Math.max(0.15, target.endSec - target.startSec);
  const maxStart = Math.max(0, durLimit - span);
  const clampedStart = roundTimelineSec(
    Math.max(0, Math.min(maxStart, Number.isFinite(params.targetStartSec) ? params.targetStartSec : target.startSec)),
  );
  const clampedEnd = roundTimelineSec(Math.min(Math.max(durLimit, clampedStart + 0.15), clampedStart + span));

  const rippledIds = new Set<string>([target.id]);
  if (params.rippleFollowing) {
    for (const c of params.cues) {
      if (c.id !== target.id && c.startSec >= target.startSec - 0.001) {
        rippledIds.add(c.id);
      }
    }
  }

  const snapped = snapSubtitleTimelineRange({
    startSec: clampedStart,
    endSec: clampedEnd,
    mode: "move",
    durationSec: durLimit,
    cues: params.cues,
    excludeCueIds: rippledIds,
    playheadSec: params.playheadSec,
    snapThresholdSec: params.snapThresholdSec ?? 0,
  });

  const appliedDelta = snapped.startSec - target.startSec;
  let movedCue: PresenterSubtitleCue | null = null;

  const updated = params.cues.map((raw) => {
    if (raw.id === target.id) {
      movedCue = scalePresenterCueWordsToRange(raw, snapped.startSec, snapped.endSec);
      return movedCue;
    }
    if (params.rippleFollowing && rippledIds.has(raw.id)) {
      const cSpan = Math.max(0.15, raw.endSec - raw.startSec);
      const nextStart = roundTimelineSec(
        Math.max(0, Math.min(Math.max(0, durLimit - cSpan), raw.startSec + appliedDelta)),
      );
      const nextEnd = roundTimelineSec(Math.min(Math.max(durLimit, nextStart + 0.15), nextStart + cSpan));
      return scalePresenterCueWordsToRange(raw, nextStart, nextEnd);
    }
    return ensurePresenterCueWords(raw);
  });

  return {
    cues: params.sortByTime === false ? updated : sortPresenterCuesChronologically(updated),
    movedCue,
    snappedAtSec: snapped.snappedAtSec,
    snappedKind: snapped.snappedKind,
  };
}

/**
 * Trims/stretches a subtitle tab's left (`start`) or right (`end`) edge on the timeline,
 * proportionally rescaling its internal word timings and supporting magnetic snap.
 */
export function resizePresenterCueOnTimeline(params: {
  cues: ReadonlyArray<PresenterSubtitleCue>;
  cueId: string;
  edge: "start" | "end";
  targetTimeSec: number;
  durationSec: number;
  minDurationSec?: number;
  playheadSec?: number | null;
  snapThresholdSec?: number;
  sortByTime?: boolean;
}): {
  cues: PresenterSubtitleCue[];
  resizedCue: PresenterSubtitleCue | null;
  snappedAtSec: number | null;
  snappedKind: SubtitleTimelineSnapKind | null;
} {
  const idx = params.cues.findIndex((c) => c.id === params.cueId);
  if (idx === -1) {
    return {
      cues: params.cues.map(ensurePresenterCueWords),
      resizedCue: null,
      snappedAtSec: null,
      snappedKind: null,
    };
  }

  const target = ensurePresenterCueWords(params.cues[idx]);
  const minDur = Math.max(0.1, params.minDurationSec ?? 0.15);
  const durLimit = Math.max(minDur, Number.isFinite(params.durationSec) ? params.durationSec : target.endSec);
  const safeVal = Number.isFinite(params.targetTimeSec) ? params.targetTimeSec : target.startSec;

  let rawStart = target.startSec;
  let rawEnd = target.endSec;
  if (params.edge === "start") {
    rawStart = Math.max(0, Math.min(target.endSec - minDur, safeVal));
  } else {
    rawEnd = Math.max(target.startSec + minDur, Math.min(Math.max(durLimit, target.startSec + minDur), safeVal));
  }

  const snapped = snapSubtitleTimelineRange({
    startSec: rawStart,
    endSec: rawEnd,
    mode: params.edge === "start" ? "resize-start" : "resize-end",
    durationSec: durLimit,
    cues: params.cues,
    excludeCueIds: new Set([target.id]),
    playheadSec: params.playheadSec,
    snapThresholdSec: params.snapThresholdSec ?? 0,
    minDurationSec: minDur,
  });

  let resizedCue: PresenterSubtitleCue | null = null;
  const updated = params.cues.map((raw) => {
    if (raw.id !== target.id) return ensurePresenterCueWords(raw);
    resizedCue = scalePresenterCueWordsToRange(raw, snapped.startSec, snapped.endSec, minDur);
    return resizedCue;
  });

  return {
    cues: params.sortByTime === false ? updated : sortPresenterCuesChronologically(updated),
    resizedCue,
    snappedAtSec: snapped.snappedAtSec,
    snappedKind: snapped.snappedKind,
  };
}

/**
 * Splits a subtitle tab into two independent draggable tabs at `splitTimeSec`.
 */
export function splitPresenterCueAtTime(
  cues: ReadonlyArray<PresenterSubtitleCue>,
  cueId: string,
  splitTimeSec: number,
  minPartDurationSec = 0.15,
): { cues: PresenterSubtitleCue[]; leftCue: PresenterSubtitleCue; rightCue: PresenterSubtitleCue } | null {
  const idx = cues.findIndex((c) => c.id === cueId);
  if (idx === -1) return null;
  const cue = ensurePresenterCueWords(cues[idx]);
  const split = roundTimelineSec(splitTimeSec);
  if (split <= cue.startSec + minPartDurationSec || split >= cue.endSec - minPartDurationSec) {
    return null;
  }

  const words = cue.words;
  let splitWordIdx = words.findIndex((w) => (w.startSec + w.endSec) * 0.5 >= split);
  if (words.length >= 2) {
    if (splitWordIdx <= 0) {
      const ratio = (split - cue.startSec) / Math.max(0.05, cue.endSec - cue.startSec);
      splitWordIdx = Math.max(1, Math.min(words.length - 1, Math.round(ratio * words.length)));
    }
    const leftWords = words.slice(0, splitWordIdx);
    const rightWords = words.slice(splitWordIdx);
    const leftText = leftWords.map((w) => w.text).join(" ");
    const rightText = rightWords.map((w) => w.text).join(" ");
    const leftOrigStart = leftWords[0]?.startSec ?? cue.startSec;
    const leftOrigEnd = Math.max(
      leftOrigStart + 0.04,
      leftWords[leftWords.length - 1]?.endSec ?? split,
    );
    const rightOrigStart = rightWords[0]?.startSec ?? split;
    const rightOrigEnd = Math.max(
      rightOrigStart + 0.04,
      rightWords[rightWords.length - 1]?.endSec ?? cue.endSec,
    );

    const leftCue = scalePresenterCueWordsToRange(
      {
        id: cue.id,
        startSec: leftOrigStart,
        endSec: leftOrigEnd,
        text: leftText,
        words: leftWords,
      },
      cue.startSec,
      split,
      minPartDurationSec,
    );
    const rightCue = scalePresenterCueWordsToRange(
      {
        id: `${cue.id}_b_${Date.now().toString(36)}`,
        startSec: rightOrigStart,
        endSec: rightOrigEnd,
        text: rightText,
        words: rightWords,
      },
      split,
      cue.endSec,
      minPartDurationSec,
    );

    const next = [...cues.slice(0, idx), leftCue, rightCue, ...cues.slice(idx + 1)];
    return { cues: sortPresenterCuesChronologically(next), leftCue, rightCue };
  }

  // Single-word cue: create two halves so the user can edit the second tab text freely
  const leftCue = retimeEditedCueWords(
    { ...cue, startSec: cue.startSec, endSec: split, words: [] },
    cue.text,
  );
  const rightCue = retimeEditedCueWords(
    {
      id: `${cue.id}_b_${Date.now().toString(36)}`,
      startSec: split,
      endSec: cue.endSec,
      text: cue.text,
      words: [],
    },
    cue.text,
  );
  const next = [...cues.slice(0, idx), leftCue, rightCue, ...cues.slice(idx + 1)];
  return { cues: sortPresenterCuesChronologically(next), leftCue, rightCue };
}

/**
 * Packs subtitle tabs into minimal non-overlapping horizontal lanes so no dragged or overlapping
 * tab is ever obscured behind another tab.
 */
export function computeSubtitleTimelineLanes(
  cues: ReadonlyArray<PresenterSubtitleCue>,
): SubtitleTimelineLaneLayout {
  const laneByCueId: Record<string, number> = {};
  const overlappingCueIds = new Set<string>();
  if (!cues || cues.length === 0) {
    return { laneByCueId, laneCount: 1, overlappingCueIds };
  }

  const ordered = sortPresenterCuesChronologically(cues);
  const laneEnds: number[] = [];

  for (let i = 0; i < ordered.length; i++) {
    const c = ordered[i];
    let assigned = -1;
    for (let l = 0; l < laneEnds.length; l++) {
      // Allow tiny 20ms boundary tolerance so cleanly touching cues stay on lane 0
      if (laneEnds[l] <= c.startSec + 0.02) {
        assigned = l;
        break;
      }
    }
    if (assigned === -1) {
      assigned = laneEnds.length;
      laneEnds.push(c.endSec);
    } else {
      laneEnds[assigned] = c.endSec;
    }
    laneByCueId[c.id] = assigned;

    for (let j = i + 1; j < ordered.length; j++) {
      const other = ordered[j];
      if (other.startSec >= c.endSec - 0.04) break;
      overlappingCueIds.add(c.id);
      overlappingCueIds.add(other.id);
    }
  }

  return {
    laneByCueId,
    laneCount: Math.max(1, laneEnds.length),
    overlappingCueIds,
  };
}

/**
 * Builds major/minor ruler ticks scaled cleanly to the current timeline zoom (`pxPerSec`).
 */
export function buildSubtitleTimelineRulerTicks(
  durationSec: number,
  pxPerSec: number,
): SubtitleTimelineRulerTick[] {
  const dur = Math.max(0.5, Number.isFinite(durationSec) ? durationSec : 1);
  const pps = Math.max(8, Number.isFinite(pxPerSec) ? pxPerSec : 40);

  // Target ~75-110px between major labels for crisp readability on both mobile & desktop
  const candidates = [0.5, 1, 2, 5, 10, 15, 30, 60];
  let majorStep = 5;
  for (const step of candidates) {
    if (step * pps >= 72) {
      majorStep = step;
      break;
    }
    majorStep = step;
  }
  const minorSubdivisions = majorStep === 0.5 ? 5 : majorStep === 1 ? 4 : majorStep === 2 ? 4 : 5;
  const minorStep = majorStep / minorSubdivisions;

  const formatTickLabel = (sec: number): string => {
    const m = Math.floor(sec / 60);
    const rem = sec - m * 60;
    if (majorStep < 1) {
      return `${m}:${rem.toFixed(1).padStart(4, "0")}`;
    }
    const whole = Math.round(rem);
    return `${m}:${String(whole).padStart(2, "0")}`;
  };

  const ticks: SubtitleTimelineRulerTick[] = [];
  const totalSteps = Math.ceil(dur / minorStep);
  for (let i = 0; i <= totalSteps; i++) {
    const t = Number((i * minorStep).toFixed(3));
    if (t > dur + 0.001) break;
    const isMajor = i % minorSubdivisions === 0;
    ticks.push({
      timeSec: t,
      isMajor,
      label: isMajor ? formatTickLabel(t) : "",
    });
  }
  return ticks;
}

// ---------------------------------------------------------------------------
// 7. Shared Canvas2D Overlay Renderer (Server @napi-rs/canvas + Browser Live Preview)
// ---------------------------------------------------------------------------

export interface PresenterCanvas2DLike {
  save(): void;
  restore(): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  closePath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeText(text: string, x: number, y: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): {
    addColorStop(offset: number, color: string): void;
  };
  font: string;
  fillStyle: any;
  strokeStyle: any;
  lineWidth: number;
  lineJoin: any;
  textBaseline: any;
  textAlign: any;
}

function drawRoundedRect(
  ctx: PresenterCanvas2DLike,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function fitFontPx(
  ctx: PresenterCanvas2DLike,
  text: string,
  maxWidth: number,
  maxPx: number,
  minPx: number,
  fontStack: string,
  weight = 900,
): number {
  for (let px = maxPx; px >= minPx; px -= 2) {
    ctx.font = `${weight} ${px}px ${fontStack}`;
    if (ctx.measureText(text).width <= maxWidth) return px;
  }
  ctx.font = `${weight} ${minPx}px ${fontStack}`;
  return minPx;
}

function formatSubtitleWordLabel(
  word: PresenterWordTiming,
  mode: PresenterSubtitleCase,
): string {
  if (mode === "upper") return word.text.toUpperCase();
  if (mode === "smart") {
    return word.isHighlight ? word.text.toUpperCase() : word.text;
  }
  return word.text;
}

export interface DrawPresenterOverlayParams {
  ctx: PresenterCanvas2DLike;
  width: number;
  height: number;
  timeSec: number;
  cues: ReadonlyArray<PresenterSubtitleCue>;
  callouts?: ReadonlyArray<PresenterCallout>;
  options: Pick<
    PresenterEditOptions,
    | "captionStyle"
    | "aspectRatio"
    | "subtitleCase"
    | "subtitlesEnabled"
    | "faceProtectionShift"
    | "showTopBrandBadge"
    | "carTitle"
    | "carPriceText"
    | "overlayLayout"
  >;
  fontStack?: string;
  showSafeZoneGuide?: boolean;
  /** When paused in live preview (e.g. at t=0 before cue #1), preview the upcoming/first cue so subtitles are immediately visible. */
  previewFirstWhenPaused?: boolean;
}

/**
 * Renders IS AUTO kinetic subtitles, optional top HUD brand badge, optional fact callout pills,
 * and optional TikTok Safe-Zone visual guide onto any 1080×1920 or 1920×1080 Canvas2D surface.
 */
export function drawPresenterOverlayFrame(params: DrawPresenterOverlayParams): void {
  const {
    ctx,
    width,
    height,
    timeSec: t,
    cues,
    callouts = [],
    options,
    showSafeZoneGuide = false,
    previewFirstWhenPaused = false,
  } = params;
  const fontStack =
    params.fontStack ||
    '"StudioSansBold", "Montserrat", "Inter", "Roboto", "StudioFallbackBold", "DejaVu Sans", sans-serif';
  const isPortrait = height >= width;
  const resolvedLayout = resolvePresenterOverlayLayout({
    width,
    height,
    faceProtectionShift: options.faceProtectionShift,
    layout: options.overlayLayout,
  });

  // 1. Optional Visual TikTok / Reels Safe-Zone Guide (Preview QA Mode)
  if (showSafeZoneGuide && isPortrait) {
    const sx = width / 1080;
    const sy = height / 1920;
    ctx.save();
    ctx.fillStyle = "rgba(239, 68, 68, 0.24)";
    ctx.fillRect(0, 0, width, 330 * sy);
    ctx.fillRect(0, 1290 * sy, width, (1920 - 1290) * sy);
    ctx.fillRect(830 * sx, 640 * sy, (1080 - 830) * sx, (1290 - 640) * sy);
    ctx.fillStyle = "rgba(251, 191, 36, 0.12)";
    ctx.fillRect(0, 330 * sy, 132 * sx, (1290 - 330) * sy);

    ctx.strokeStyle = "rgba(34, 197, 94, 0.75)";
    ctx.lineWidth = Math.max(2, 2.5 * sx);
    ctx.beginPath();
    ctx.rect(
      resolvedLayout.subtitleSafeLeft,
      resolvedLayout.subtitleClipTop,
      resolvedLayout.subtitleSafeRight - resolvedLayout.subtitleSafeLeft,
      Math.max(40, resolvedLayout.subtitleClipBottom - resolvedLayout.subtitleClipTop),
    );
    ctx.stroke();

    ctx.font = `800 ${Math.round(24 * sx)}px ${fontStack}`;
    ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("TikTok / Reels горен бар (ЗАБРАНЕНО)", width / 2, 165 * sy);
    ctx.fillText("Описание / Хаштагове / Меню (ЗАБРАНЕНО)", width / 2, 1580 * sy);
    ctx.restore();
  }

  // 2. Optional Discrete Brand & Price Badge (Above or Below car, or user-dragged position!)
  if (options.showTopBrandBadge) {
    const scale = isPortrait ? width / 1080 : height / 1080;
    ctx.save();
    const badgeLabel = options.carTitle
      ? `IS AUTO • ${options.carTitle}${options.carPriceText ? ` • ${options.carPriceText}` : ""}`
      : "IS AUTO • ВАРНА";
    const maxW = isPortrait
      ? resolvedLayout.brandBadgeTopY > 620 * (height / 1920)
        ? Math.round(680 * scale)
        : Math.round(780 * scale)
      : Math.round(920 * scale);
    const fontPx = fitFontPx(ctx, badgeLabel.toUpperCase(), maxW - Math.round(44 * scale), Math.round(26 * scale), Math.round(16 * scale), fontStack, 800);
    ctx.font = `800 ${fontPx}px ${fontStack}`;
    const txtW = ctx.measureText(badgeLabel.toUpperCase()).width;
    const pillW = Math.min(maxW, Math.round(txtW + 46 * scale));
    const pillH = Math.round(52 * scale);
    const pillX =
      isPortrait || !resolvedLayout.isUntouchedDefault
        ? Math.max(
            Math.round(24 * scale),
            Math.min(width - pillW - Math.round(24 * scale), Math.round(resolvedLayout.brandBadgeCenterX - pillW / 2)),
          )
        : Math.round(56 * scale);
    const pillY = resolvedLayout.brandBadgeTopY;

    drawRoundedRect(ctx, pillX, pillY, pillW, pillH, Math.round(14 * scale));
    ctx.fillStyle = "rgba(8, 11, 18, 0.78)";
    ctx.fill();
    ctx.strokeStyle = "rgba(239, 68, 68, 0.65)";
    ctx.lineWidth = Math.max(1.5, 2 * scale);
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(badgeLabel.toUpperCase(), pillX + pillW / 2, pillY + pillH / 2 + 1);
    ctx.restore();
  }

  // 3. Optional Fact / Price Callout Pill (Above or Below car, or user-dragged position!)
  const activeCallout = callouts.find((c) => t >= c.startSec && t <= c.endSec && c.text.trim());
  if (activeCallout) {
    const scale = isPortrait ? width / 1080 : height / 1080;
    const age = Math.max(0, t - activeCallout.startSec);
    const enterP = Math.min(1, age / 0.16);
    const slideY = (1 - enterP) * 14 * scale;
    const label = activeCallout.text.trim().toUpperCase();

    ctx.save();
    const maxW = isPortrait ? Math.round(670 * scale) : Math.round(760 * scale);
    const fontPx = fitFontPx(ctx, label, maxW - Math.round(40 * scale), Math.round(28 * scale), Math.round(18 * scale), fontStack, 900);
    ctx.font = `900 ${fontPx}px ${fontStack}`;
    const pillW = Math.min(maxW, Math.round(ctx.measureText(label).width + 44 * scale));
    const pillH = Math.round(54 * scale);
    const centerX = resolvedLayout.calloutCenterX;
    const pillX = Math.max(
      Math.round(24 * scale),
      Math.min(width - pillW - Math.round(24 * scale), Math.round(centerX - pillW / 2)),
    );
    const pillY = Math.round(resolvedLayout.calloutTopY + slideY);

    drawRoundedRect(ctx, pillX, pillY, pillW, pillH, Math.round(14 * scale));
    const grad = ctx.createLinearGradient(pillX, pillY, pillX + pillW, pillY + pillH);
    grad.addColorStop(0, "rgba(15, 20, 32, 0.90)");
    grad.addColorStop(1, "rgba(8, 11, 18, 0.94)");
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = "rgba(239, 68, 68, 0.85)";
    ctx.lineWidth = Math.max(1.5, 2 * scale);
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, pillX + pillW / 2, pillY + pillH / 2 + 1);
    ctx.restore();
  }

  // 4. Kinetic IS AUTO Subtitles (Above or Below car, or user-dragged position!)
  if (!options.subtitlesEnabled || cues.length === 0) return;
  const activeSelection = selectActivePresenterCueAndWord(cues, t, {
    previewFirstWhenPaused,
  });
  if (!activeSelection) return;
  const { cue, activeWordIndex: activeIdx, isPausedPreviewFallback } = activeSelection;
  if (cue.words.length === 0) return;
  const effectiveT = isPausedPreviewFallback ? cue.words[0].startSec + 0.06 : t;

  const captionStyle: TikTokCaptionStyleId = options.captionStyle || "capcut_pro";
  const sx = isPortrait ? width / 1080 : width / 1920;
  const sy = isPortrait ? height / 1920 : height / 1080;
  const scale = Math.min(sx, sy);

  const safeLeft = resolvedLayout.subtitleSafeLeft;
  const safeRight = resolvedLayout.subtitleSafeRight;
  const safeBottom = resolvedLayout.subtitleClipBottom;
  const clipTop = resolvedLayout.subtitleClipTop;
  const maxOuterW = safeRight - safeLeft;
  const maxInnerW = maxOuterW - Math.round(52 * scale);
  const centerX = resolvedLayout.subtitleCenterX;

  const age = isPausedPreviewFallback ? 1 : Math.max(0, effectiveT - cue.startSec);
  const popProgress = Math.min(1, age / 0.085);
  const popScale = 0.94 + 0.06 * (1 - Math.pow(1 - popProgress, 3));

  ctx.save();
  ctx.beginPath();
  ctx.rect(safeLeft, clipTop, maxOuterW, Math.max(60, safeBottom - clipTop));
  ctx.clip();

  const subtitleBottomLimitY = safeBottom - Math.round(14 * scale);
  const maxBoxH = Math.max(Math.round(80 * scale), subtitleBottomLimitY - clipTop - Math.round(8 * scale));

  let baseFontPx = Math.round(
    (captionStyle === "capcut_pro" ? 46 : captionStyle === "minimal_editorial" ? 42 : 44) * scale,
  );
  for (const wt of cue.words) {
    const label = formatSubtitleWordLabel(wt, options.subtitleCase);
    const px = fitFontPx(
      ctx,
      label,
      maxInnerW - Math.round(14 * scale),
      baseFontPx,
      Math.round(22 * scale),
      fontStack,
      900,
    );
    if (px < baseFontPx) baseFontPx = px;
  }
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";

  const minFontPx = Math.max(14, Math.round(20 * scale));
  const boxPadY = Math.round(26 * scale);
  const boxPadX = Math.round(52 * scale);

  const buildWrappedLayout = (px: number) => {
    ctx.font = `900 ${px}px ${fontStack}`;
    const spW = ctx.measureText(" ").width * 1.18;
    const mapped = cue.words.map((wt, idx) => {
      const label = formatSubtitleWordLabel(wt, options.subtitleCase);
      return { wt, idx, label, width: ctx.measureText(label).width };
    });
    const builtLines: Array<typeof mapped> = [];
    let cLine: typeof mapped = [];
    let cLineW = 0;
    for (const it of mapped) {
      if (cLine.length > 0 && cLineW + spW + it.width > maxInnerW) {
        builtLines.push(cLine);
        cLine = [it];
        cLineW = it.width;
      } else {
        cLine.push(it);
        cLineW += (cLine.length > 1 ? spW : 0) + it.width;
      }
    }
    if (cLine.length > 0) builtLines.push(cLine);
    const lh = Math.round(px * 1.24);
    const bh = builtLines.length * lh + boxPadY;
    return { spaceW: spW, items: mapped, lines: builtLines, lineH: lh, boxH: bh };
  };

  let layout = buildWrappedLayout(baseFontPx);
  while (baseFontPx > minFontPx && layout.boxH > maxBoxH) {
    baseFontPx = Math.max(minFontPx, baseFontPx - Math.max(2, Math.round(2 * scale)));
    layout = buildWrappedLayout(baseFontPx);
  }
  ctx.font = `900 ${baseFontPx}px ${fontStack}`;
  const { spaceW, items, lines, lineH, boxH } = layout;

  const activeItem = items[activeIdx];
  const wordAge = isPausedPreviewFallback
    ? 1
    : activeItem
      ? Math.max(0, effectiveT - activeItem.wt.startSec)
      : 1;
  const wordPopP = Math.min(1, wordAge / 0.11);
  const activeWordScale =
    captionStyle === "minimal_editorial"
      ? 1 + 0.04 * Math.sin(Math.PI * wordPopP)
      : 1.04 + 0.095 * Math.sin(Math.PI * wordPopP) * (1 - 0.35 * wordPopP);

  let widestLine = 0;
  for (const ln of lines) {
    const lw =
      ln.reduce((acc, it) => acc + it.width, 0) + spaceW * Math.max(0, ln.length - 1);
    if (lw > widestLine) widestLine = lw;
  }
  const boxW = Math.min(maxOuterW, Math.round(widestLine + boxPadX));
  const preferredCenterY = resolvedLayout.subtitleCenterY;
  const minCenterY = Math.round(clipTop + boxH / 2 + 4 * scale);
  const maxCenterY = Math.round(subtitleBottomLimitY - boxH / 2);
  const anchorCenterY =
    isPortrait || !resolvedLayout.isUntouchedDefault
      ? Math.max(minCenterY, Math.min(preferredCenterY, maxCenterY))
      : Math.max(minCenterY, maxCenterY);

  const clampedCenterX = Math.max(
    safeLeft + boxW / 2,
    Math.min(safeRight - boxW / 2, centerX),
  );

  ctx.translate(clampedCenterX, anchorCenterY);
  ctx.scale(popScale, popScale);
  ctx.translate(-clampedCenterX, -anchorCenterY);

  const boxX = Math.round(clampedCenterX - boxW / 2);
  const boxY = Math.round(anchorCenterY - boxH / 2);

  if (captionStyle === "luxury_glass") {
    const glassGrad = ctx.createLinearGradient(boxX, boxY, boxX, boxY + boxH);
    glassGrad.addColorStop(0, "rgba(12, 16, 26, 0.84)");
    glassGrad.addColorStop(1, "rgba(6, 8, 14, 0.92)");
    drawRoundedRect(ctx, boxX, boxY, boxW, boxH, Math.round(22 * scale));
    ctx.fillStyle = glassGrad;
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = Math.max(1.2, 1.6 * scale);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(boxX + 22 * scale, boxY + 1.5 * scale);
    ctx.lineTo(boxX + boxW - 22 * scale, boxY + 1.5 * scale);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.34)";
    ctx.lineWidth = Math.max(1.2, 1.5 * scale);
    ctx.stroke();
  } else if (captionStyle === "minimal_editorial") {
    const scrim = ctx.createLinearGradient(boxX, boxY, boxX, boxY + boxH);
    scrim.addColorStop(0, "rgba(6, 8, 13, 0.44)");
    scrim.addColorStop(1, "rgba(6, 8, 13, 0.62)");
    drawRoundedRect(
      ctx,
      boxX + 6 * scale,
      boxY + 4 * scale,
      boxW - 12 * scale,
      boxH - 8 * scale,
      Math.round(18 * scale),
    );
    ctx.fillStyle = scrim;
    ctx.fill();
  }

  lines.forEach((ln, lIdx) => {
    const lw =
      ln.reduce((acc, it) => acc + it.width, 0) + spaceW * Math.max(0, ln.length - 1);
    let curX = clampedCenterX - lw / 2;
    const yMid = boxY + boxPadY / 2 + lIdx * lineH + lineH / 2;

    for (const it of ln) {
      const isActive = it.idx === activeIdx;
      const isPast = it.idx < activeIdx;
      const drawW = Math.min(it.width, maxInnerW);
      const wordCenterX = curX + drawW / 2;

      ctx.save();
      if (isActive && activeWordScale > 1.001) {
        ctx.translate(wordCenterX, yMid);
        ctx.scale(activeWordScale, activeWordScale);
        ctx.translate(-wordCenterX, -yMid);
      }

      if (captionStyle === "capcut_pro") {
        if (isActive) {
          drawRoundedRect(
            ctx,
            curX - 14 * scale,
            yMid - Math.round(lineH * 0.46) - 3 * scale,
            drawW + 28 * scale,
            Math.round(lineH * 0.92) + 6 * scale,
            Math.round(16 * scale),
          );
          ctx.fillStyle = "rgba(230, 46, 61, 0.34)";
          ctx.fill();

          const pillGrad = ctx.createLinearGradient(
            curX - 10 * scale,
            yMid - 24 * scale,
            curX + drawW + 10 * scale,
            yMid + 24 * scale,
          );
          pillGrad.addColorStop(0, "#ef4444");
          pillGrad.addColorStop(1, "#d91b38");
          drawRoundedRect(
            ctx,
            curX - 10 * scale,
            yMid - Math.round(lineH * 0.43),
            drawW + 20 * scale,
            Math.round(lineH * 0.86),
            Math.round(13 * scale),
          );
          ctx.fillStyle = pillGrad;
          ctx.fill();
          ctx.strokeStyle = "rgba(255, 255, 255, 0.34)";
          ctx.lineWidth = Math.max(1, 1.4 * scale);
          ctx.stroke();
        }

        ctx.lineJoin = "round";
        ctx.lineWidth = (isActive ? 7.5 : 10.5) * scale;
        ctx.strokeStyle = "rgba(3, 5, 10, 0.92)";
        ctx.strokeText(it.label, curX, yMid + 4 * scale);
        ctx.lineWidth = (isActive ? 6.5 : 8.5) * scale;
        ctx.strokeStyle = "rgba(4, 6, 12, 0.98)";
        ctx.strokeText(it.label, curX, yMid + 1 * scale);
        ctx.fillStyle = isActive
          ? "#ffffff"
          : it.wt.isHighlight
            ? "#fde047"
            : isPast
              ? "#f8fafc"
              : "#e2e8f0";
        ctx.fillText(it.label, curX, yMid + 1 * scale);
      } else if (captionStyle === "minimal_editorial") {
        ctx.lineJoin = "round";
        ctx.lineWidth = 7 * scale;
        ctx.strokeStyle = "rgba(4, 6, 12, 0.94)";
        ctx.strokeText(it.label, curX, yMid + 2 * scale);
        ctx.fillStyle = isActive
          ? "#ffffff"
          : isPast
            ? "#e2e8f0"
            : "rgba(226, 232, 240, 0.78)";
        ctx.fillText(it.label, curX, yMid + 1 * scale);
        if (isActive) {
          const barProgress = Math.min(1, 0.25 + wordPopP * 0.75);
          const barW = Math.max(18 * scale, Math.round(drawW * barProgress));
          drawRoundedRect(
            ctx,
            curX,
            yMid + Math.round(baseFontPx * 0.44),
            barW,
            Math.max(3, Math.round(5 * scale)),
            Math.max(1.5, 2.5 * scale),
          );
          ctx.fillStyle = "#e62e3d";
          ctx.fill();
        }
      } else {
        // luxury_glass
        if (isActive) {
          const pillGrad = ctx.createLinearGradient(
            curX - 10 * scale,
            yMid - 24 * scale,
            curX + drawW + 10 * scale,
            yMid + 24 * scale,
          );
          pillGrad.addColorStop(0, "#ef4444");
          pillGrad.addColorStop(1, "#cc1e31");
          drawRoundedRect(
            ctx,
            curX - 10 * scale,
            yMid - Math.round(lineH * 0.44),
            drawW + 20 * scale,
            Math.round(lineH * 0.88),
            Math.round(13 * scale),
          );
          ctx.fillStyle = pillGrad;
          ctx.fill();
        }
        ctx.lineJoin = "round";
        ctx.lineWidth = 6.5 * scale;
        ctx.strokeStyle = "rgba(5, 7, 12, 0.95)";
        ctx.strokeText(it.label, curX, yMid + 1 * scale);
        ctx.fillStyle = isActive || isPast ? "#ffffff" : "#e2e8f0";
        ctx.fillText(it.label, curX, yMid + 1 * scale);
      }

      ctx.restore();
      curX += drawW + spaceW;
    }
  });

  ctx.restore();
}
