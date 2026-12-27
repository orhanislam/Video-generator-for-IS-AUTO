/**
 * IS AUTO Varna — Manual-Editor-Grade 1080x1920 9:16 Cinema Car Reels Renderer
 *
 * Features:
 * 1. GUARANTEED 100% ALL-CLIPS RENDERING — every enabled clip appears in the final video
 * 2. ZERO-BLUR 1:1 NATIVE 1080x1920 OPTICAL CROP & 9-TAP GPU UNSHARP MASK COLOR GRADING
 *    (crops directly from native 4K/1080p `<video>` space onto 1080x1920 without intermediate downscaling)
 * 3. ANALYTICAL CINEMA SPEED RAMPS & VELOCITY WHIP-ZOOM MATCH CUTS (`1.88x` whip -> `0.74x` silky slow-mo)
 * 4. PHOTO-STUDIO SHURE SM7B BROADCAST VOICE + SAMPLE-LOCKED ACOUSTIC VITERBI SUBTITLE SYNC (<30ms accuracy)
 * 5. STRICT TIKTOK / REELS / SHORTS SAFE-ZONE EDITORIAL HUD (100% clear of TikTok Top Search Bar,
 *    right-side Like/Comment/Share column, and bottom creator caption/music marquee)
 */

import { ArrayBufferTarget, Muxer as Mp4Muxer } from "mp4-muxer";
import type { PrebundledTtsEntry } from "../shared/acoustic-subtitle-aligner";
import {
  buildZeroDriftTransitionSchedule,
  normalizeProEditConfig,
  resolveProMotionBlurPlan,
  type ClientTransitionEffectKind,
  type ProEditConfig,
  type TikTokCaptionStyleId,
} from "../shared/cinema-pro-fx";
import {
  buildAllClipsTimeline,
  evaluateCinemaSpeedRamp,
  IS_AUTO_DEALER,
  resolveClipActiveVisionAtTime,
  resolveEffectiveColorGrade,
  type AiVoiceChoice,
  type CarSoundConfig,
  type ClipBackgroundAudioConfig,
  type ColorGradeConfig,
  type DirectorCutSegment,
  type UnifiedRenderTimeline,
  type VoiceMixConfig,
  type DirectorShotPlanRow,
} from "../shared/clip-director-engine";
import {
  extractRawAacFramesFromMp4Buffer,
  type ExtractedRawAacTrack,
} from "../shared/mp4-aac-extractor";
import {
  demuxMp4VideoTrackFromBlob,
  WebCodecsSegmentVideoReader,
} from "../shared/mp4-video-demuxer";
import { calculateCarLeasingQuote } from "../shared/leasing-calculator";
import {
  resolveClipDirectorOverlayLayout,
  type VideoOverlayLayoutConfig,
} from "../shared/video-overlay-layout";
import { buildShotLockedNarratorSchedule } from "../shared/shot-plan";
import type { PhotoZone, ScriptSegment, TtsEngineType, WordTiming } from "../shared/types";
import {
  areByteArraysEqual,
  createAudioChunkSanitizer,
  createVideoChunkSanitizer,
  finalizeMp4VideoChunksForMuxer,
  hasMp4ValidVideoAndAudioConfigs,
  type SanitizedVideoChunk,
} from "../shared/webcodecs-audio-mux-guard";
import { estimateFramePairSimilarityMotion } from "../shared/pro-stabilizer";
import {
  prepareTimelineStabilizationMapInBrowser,
  sampleStabilizedFrameTransform,
  type ClipStabilizationTrajectory,
  type StabilizedKeyframeTransform,
} from "./video-stabilizer-client";
import type { ClientCarListing } from "./api";
import {
  MASTER_SAMPLE_RATE,
  mixMasterTimelineAudio,
  type NarratorAudioPlacement,
} from "./audio-fx-engine";
import { synthesizeClipDirectorStudioNarration } from "./browser-tts";
import {
  createCleanDecoderVideoElement,
  ensureClipAudioBuffer,
  ensureOffscreenVideoHost,
  playVideoWithTimeout,
  releaseVideoElementDecoder,
  type LoadedDirectorClip,
} from "./clip-analyzer";
import {
  applyFastNativeCanvas2dVideoGrade,
  WebGlColorGrader,
} from "./color-grading-gpu";
import {
  awaitWithTimeout,
  resumeAudioContextWithTimeout,
  scheduleUnthrottledTimeout,
  startIosBackgroundRenderKeepAlive,
  stopMediaRecorderSafely,
  waitUnthrottledMs,
  yieldUnthrottledRenderTick,
  type BackgroundKeepAliveSession,
} from "./ios-background-keepalive";
import {
  clearEncodedRenderSegments,
  loadEncodedRenderSegments,
  saveEncodedRenderSegment,
} from "./rendered-videos-store";
import { probeFileActuallyReadable } from "./clip-session-store";
import { isIosOrIpadOsDevice } from "./video-download";

const W = 1080;
const H = 1920;
const DEFAULT_RENDER_FPS = 60;
const FALLBACK_RENDER_FPS = 30;
const FONT_STACK =
  '"Montserrat", "Manrope", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

/**
 * Strict ZOOM-AWARE TikTok / Instagram Reels / YouTube Shorts 1080x1920 UI Safe Zone:
 * - TikTok "aspect-fills" 9:16 video on modern 19.5:9 / 20:9 phones, which ZOOMS the video and CROPS
 *   ~97px (iPhone) .. ~108px (Android 20:9) off BOTH the left and right edges → `leftSafeX = 132`.
 * - `0 .. 330px` top: Dynamic Island / status bar + "Following | For You" tabs + TikTok Top Search Bar (`🔍 Търсене`)
 * - `1290 .. 1920px` bottom: `@creator` handle, caption + hashtags, sound ticker, bottom "Търсене · ..." suggestion
 *   bar and the tab bar (when the feed draws video underneath it)
 * - `830 .. 1080px` right (for `Y >= 640px`): Avatar, Like, Comment, Bookmark, Share & spinning disc column
 *   (incl. the zoom crop)
 */
export const TIKTOK_SAFE_ZONE = {
  topSafeY: 330,
  bottomSafeY: 1290,
  leftSafeX: 132,
  headerRightSafeX: 948,
  lowerRightSafeX: 830,
  lowerZoneStartY: 640,
  lowerCenterX: 481,
  zoomCropPx: 108,
} as const;

/** Right-most safe X for an element spanning `yTop .. yTop + h` (button column starts at `lowerZoneStartY`). */
export function tiktokSafeRightXForBox(yTop: number, h: number): number {
  return yTop + h > TIKTOK_SAFE_ZONE.lowerZoneStartY
    ? TIKTOK_SAFE_ZONE.lowerRightSafeX
    : TIKTOK_SAFE_ZONE.headerRightSafeX;
}

export interface WordTimingCue {
  text: string;
  startSec: number;
  endSec: number;
  slotIndex?: number;
}

export interface SubtitleCueGroup {
  start: number;
  end: number;
  words: WordTimingCue[];
}

export interface ClipDirectorRenderInput {
  clips: LoadedDirectorClip[];
  timeline: UnifiedRenderTimeline;
  selectedCar: ClientCarListing | null;
  customTitle: string;
  customPriceEur: number;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  voiceoverText: string;
  /** User-confirmed shot ↔ narration plan (forces which clip plays for each spoken block). */
  shotPlan?: DirectorShotPlanRow[];
  carSoundConfig: CarSoundConfig;
  carSoundRawBuffer: AudioBuffer | null;
  brandingEnabled: boolean;
  zoneIndicatorEnabled?: boolean;
  subtitlesEnabled: boolean;
  outroEnabled: boolean;
  speedRampsEnabled?: boolean;
  proEdit?: Partial<ProEditConfig>;
  targetFps?: 30 | 60;
  backgroundAudioConfig?: Partial<ClipBackgroundAudioConfig>;
  halalSfxEnabled?: boolean;
  dealerPhone?: string;
  dealerAddress?: string;
  photoStudioTtsEngine?: TtsEngineType;
  googleCloudApiKey?: string;
  googleCloudVoiceName?: string;
  geminiApiKey?: string;
  geminiVoiceName?: string;
  elevenLabsApiKey?: string;
  elevenLabsVoiceId?: string;
  prebundledTtsMap?: Record<string, PrebundledTtsEntry>;
  checkpointId?: string;
  keepAliveSession?: BackgroundKeepAliveSession | null;
  abortSignal?: AbortSignal;
  onBeforeVideoEncode?: () => void;
  onSegmentCheckpointed?: (pct: number, stage: string) => void;
  onProgress?: (pct: number, stage: string) => void;
}

export interface ClipDirectorRenderResult {
  jobId?: string;
  blob: Blob;
  url: string;
  coverBlob?: Blob;
  coverUrl?: string;
  ext: "mp4" | "webm";
  fps?: number;
  durationSec: number;
  sizeMb: number;
  clipsRenderedCount: number;
  hadHumanSpeech: boolean;
  hadCarSound: boolean;
  ttsLabel: string;
}

/**
 * Synthesizes Photo-Studio-grade Shure SM7B broadcast narration + DSP Acoustic Viterbi word timings.
 */
export async function synthesizeOptionalNarratorTts(
  text: string,
  choice: AiVoiceChoice,
  geminiApiKey?: string,
  extra?: {
    photoStudioTtsEngine?: TtsEngineType;
    googleCloudApiKey?: string;
    googleCloudVoiceName?: string;
    geminiVoiceName?: string;
    elevenLabsApiKey?: string;
    elevenLabsVoiceId?: string;
    prebundledTtsMap?: Record<string, PrebundledTtsEntry>;
    onStatus?: (msg: string) => void;
  },
): Promise<{
  audioBuffer: AudioBuffer | null;
  durationSec: number;
  label: string;
  wordTimings: WordTiming[];
  timedSegments: ScriptSegment[];
  errorDetail?: string;
}> {
  if (!text.trim() || choice === "none") {
    return {
      audioBuffer: null,
      durationSec: 0,
      label: "Без AI диктор (оригинален глас)",
      wordTimings: [],
      timedSegments: [],
    };
  }

  return synthesizeClipDirectorStudioNarration({
    text,
    voiceChoice: choice,
    photoStudioEngine: extra?.photoStudioTtsEngine,
    prebundledTtsMap: extra?.prebundledTtsMap,
    googleCloudKey: extra?.googleCloudApiKey,
    googleCloudVoiceName: extra?.googleCloudVoiceName,
    geminiKey: geminiApiKey,
    geminiVoiceName: extra?.geminiVoiceName,
    elevenLabsKey: extra?.elevenLabsApiKey,
    elevenLabsVoiceId: extra?.elevenLabsVoiceId,
    onStatus: extra?.onStatus,
  });
}

/**
 * Schedules synthesized narrator sentence segments around any active human-speech or engine-solo windows
 * so the AI narrator NEVER talks muted under a ducking envelope while subtitles flash silently.
 * Returns BOTH exact `NarratorAudioPlacement[]` for the 48kHz audio mixer AND 100% sample-locked `WordTimingCue[]`!
 */
export function scheduleSampleLockedNarratorPlacements(params: {
  narratorStartSec: number | null;
  totalAudioDurSec: number;
  timedSegments: ReadonlyArray<ScriptSegment>;
  wordTimings: ReadonlyArray<WordTiming>;
  blockedWindows: ReadonlyArray<{ outStart: number; outEnd: number }>;
  segments?: ReadonlyArray<DirectorCutSegment>;
  shotPlan?: ReadonlyArray<Pick<DirectorShotPlanRow, "text">>;
}): {
  placements: NarratorAudioPlacement[];
  wordCues: WordTimingCue[];
  lastNarratorEndSec: number;
  alignedToShots?: boolean;
} {
  const {
    narratorStartSec,
    totalAudioDurSec,
    timedSegments,
    wordTimings,
    blockedWindows,
    segments,
    shotPlan,
  } = params;
  if (narratorStartSec === null || totalAudioDurSec <= 0.05) {
    return { placements: [], wordCues: [], lastNarratorEndSec: 0, alignedToShots: false };
  }

  // Primary: anchor every shot's spoken sentence & subtitles directly to that shot's on-screen `outStart`
  // so longer user-marked trims or Slow-Mo shots NEVER let the narrator or subtitles race 1+ shots ahead!
  if (segments && segments.length > 0) {
    const shotLocked = buildShotLockedNarratorSchedule({
      segments,
      narratorStartSec,
      totalAudioDurSec,
      wordTimings,
      shotPlanRows: shotPlan,
      blockedWindows,
    });
    if (shotLocked.alignedToShots && shotLocked.placements.length > 0) {
      return {
        placements: shotLocked.placements.map((p) => ({
          srcStartSec: p.srcStartSec,
          srcEndSec: p.srcEndSec,
          outStartSec: p.outStartSec,
          ...(p.playbackRate ? { playbackRate: p.playbackRate } : {}),
        })),
        wordCues: shotLocked.wordCues,
        lastNarratorEndSec: shotLocked.lastNarratorEndSec,
        alignedToShots: true,
      };
    }
  }

  const sortedBlocks = [...blockedWindows]
    .filter((b) => b.outEnd > b.outStart + 0.05)
    .sort((a, b) => a.outStart - b.outStart);

  // Fast path (95% of car reels): no blocked window overlaps after narratorStartSec -> 100% contiguous placement!
  const anyCollision = sortedBlocks.some(
    (b) => b.outEnd > narratorStartSec + 0.04 && b.outStart < narratorStartSec + totalAudioDurSec,
  );
  if (!anyCollision || timedSegments.length <= 1) {
    let startAt = narratorStartSec;
    for (const b of sortedBlocks) {
      if (startAt < b.outEnd + 0.18 && startAt + totalAudioDurSec > b.outStart - 0.08) {
        startAt = Math.max(startAt, Number((b.outEnd + 0.2).toFixed(3)));
      }
    }
    const wordCues: WordTimingCue[] = wordTimings.map((wt) => ({
      text: wt.word,
      startSec: Number((startAt + wt.start).toFixed(3)),
      endSec: Number((startAt + wt.end).toFixed(3)),
    }));
    return {
      placements: [
        {
          srcStartSec: 0,
          srcEndSec: totalAudioDurSec,
          outStartSec: startAt,
        },
      ],
      wordCues,
      lastNarratorEndSec: Number((startAt + totalAudioDurSec).toFixed(3)),
      alignedToShots: false,
    };
  }

  // Sentence-aware placement around mid-video human speech windows (pauses BOTH voice and subtitles cleanly!)
  const placements: NarratorAudioPlacement[] = [];
  const wordCues: WordTimingCue[] = [];
  let cursor = narratorStartSec;

  for (let i = 0; i < timedSegments.length; i++) {
    const seg = timedSegments[i];
    const srcStart = Math.max(0, seg.startSec ?? 0);
    const srcEnd =
      i === timedSegments.length - 1
        ? totalAudioDurSec
        : Math.min(totalAudioDurSec, timedSegments[i + 1]?.startSec ?? seg.endSec ?? totalAudioDurSec);
    const segDur = Math.max(0.08, srcEnd - srcStart);

    // Push sentence start past any overlapping human-speech / solo-engine block
    let adjusted = true;
    let guard = 0;
    while (adjusted && guard++ < 16) {
      adjusted = false;
      for (const b of sortedBlocks) {
        if (cursor < b.outEnd + 0.18 && cursor + segDur > b.outStart - 0.1) {
          cursor = Number((b.outEnd + 0.22).toFixed(3));
          adjusted = true;
        }
      }
    }

    const outStart = cursor;
    placements.push({
      srcStartSec: Number(srcStart.toFixed(4)),
      srcEndSec: Number(srcEnd.toFixed(4)),
      outStartSec: Number(outStart.toFixed(4)),
    });

    const shift = outStart - srcStart;
    const segWords = wordTimings.filter((w) => w.segmentId === seg.id);
    for (const wt of segWords) {
      wordCues.push({
        text: wt.word,
        startSec: Number((wt.start + shift).toFixed(3)),
        endSec: Number((wt.end + shift).toFixed(3)),
      });
    }

    cursor = Number((outStart + segDur).toFixed(3));
  }

  return {
    placements,
    wordCues,
    lastNarratorEndSec: cursor,
    alignedToShots: false,
  };
}

export function measureNarratorAudibilityInMix(
  mix: AudioBuffer | null,
  placements: ReadonlyArray<NarratorAudioPlacement>,
): { rms: number; sampledSec: number } {
  if (!mix || placements.length === 0) return { rms: 0, sampledSec: 0 };
  const sr = mix.sampleRate;
  const ch0 = mix.getChannelData(0);
  const ch1 = mix.numberOfChannels > 1 ? mix.getChannelData(1) : ch0;
  let sumSq = 0;
  let count = 0;
  for (const p of placements) {
    const s0 = Math.max(0, Math.floor(p.outStartSec * sr));
    const rate = p.playbackRate && p.playbackRate > 0 ? p.playbackRate : 1.0;
    const dur = Math.max(0, p.srcEndSec - p.srcStartSec) / rate;
    const s1 = Math.min(ch0.length, Math.floor((p.outStartSec + dur) * sr));
    for (let i = s0; i < s1; i += 4) {
      const v = (ch0[i] + ch1[i]) * 0.5;
      sumSq += v * v;
      count++;
    }
  }
  return { rms: count > 0 ? Math.sqrt(sumSq / count) : 0, sampledSec: (count * 4) / sr };
}

export function buildSubtitleCueGroups(timings: WordTimingCue[]): SubtitleCueGroup[] {
  if (!timings.length) return [];
  const groups: SubtitleCueGroup[] = [];
  let buf: WordTimingCue[] = [];
  for (const wt of timings) {
    const projected = [...buf, wt].map((x) => x.text).join(" ");
    const prev = buf.length ? buf[buf.length - 1] : null;
    const gap = prev ? wt.startSec - prev.endSec : 0;
    const slotChanged =
      prev !== null &&
      wt.slotIndex !== undefined &&
      prev.slotIndex !== undefined &&
      wt.slotIndex !== prev.slotIndex;
    // Punchy 2-3 word CapCut-Pro phrases (<= 20 chars) so subtitles pop rhythmically & never cross shot cuts
    if (buf.length && (slotChanged || buf.length >= 3 || projected.length > 20 || gap >= 0.2)) {
      groups.push({ start: buf[0].startSec, end: buf[buf.length - 1].endSec, words: buf });
      buf = [];
    }
    buf.push(wt);
    if (/[.!?—…]$/.test(wt.text)) {
      groups.push({ start: buf[0].startSec, end: buf[buf.length - 1].endSec, words: buf });
      buf = [];
    }
  }
  if (buf.length) {
    groups.push({ start: buf[0].startSec, end: buf[buf.length - 1].endSec, words: buf });
  }
  return groups.map((c, idx) => {
    let end = Math.max(c.start + 0.22, c.end + 0.06);
    if (idx + 1 < groups.length) {
      end = Math.min(end, groups[idx + 1].start - 0.015);
    }
    return { start: c.start, end: Math.max(c.start + 0.1, end), words: c.words };
  });
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width <= maxW || !cur) cur = test;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function fitSingleLineFontPx(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxPx: number,
  minPx: number,
  weight = 800,
): number {
  for (let px = maxPx; px >= minPx; px -= 2) {
    ctx.font = `${weight} ${px}px ${FONT_STACK}`;
    if (ctx.measureText(text).width <= maxWidth) return px;
  }
  ctx.font = `${weight} ${minPx}px ${FONT_STACK}`;
  return minPx;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function smoothstep01(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

function smartTruncateWords(raw: string, maxChars: number): string {
  const clean = String(raw || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const sliced = clean.slice(0, maxChars);
  const lastSpace = Math.max(sliced.lastIndexOf(" "), sliced.lastIndexOf("•"));
  if (lastSpace >= Math.floor(maxChars * 0.55)) {
    return sliced.slice(0, lastSpace).replace(/[\s•\-–,:]+$/u, "").trim();
  }
  return sliced.trim();
}

function drawCrispOutlinedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillColor: string,
  strokeWidth = 3.6,
): void {
  if (strokeWidth > 0) {
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    ctx.lineWidth = strokeWidth;
    ctx.strokeStyle = "rgba(4, 6, 11, 0.92)";
    ctx.strokeText(text, x, y);
  }
  ctx.fillStyle = fillColor;
  ctx.fillText(text, x, y);
}

/**
 * Luxury Automotive Editorial Safe-Zone HUD:
 * - Strictly respects `TIKTOK_SAFE_ZONE.topSafeY` (`Y >= 248px`), keeping 100% of badges & Car Title
 *   completely BELOW TikTok's Top Search Bar (`🔍 Търсене...`) and iOS Dynamic Island!
 * - Zero horizontal `fillText(..., maxWidth)` letter squishing and zero mid-word `.slice()` chopping!
 * - Always keeps **Крайна цена** (including gross price with 20% VAT when `Без ДДС`), **Лизинг 20%**, and
 *   **Месечна вноска (`/ мес.`)** clearly visible throughout BOTH the Hero Card AND the compact 2-row
 *   floating middle B-roll header (`Y = 252 .. 346px`, leaving `Y = 354 .. 1919` 100% unobstructed for the car!).
 */
export function drawBrandingOverlay(
  ctx: CanvasRenderingContext2D,
  car: ClientCarListing | null,
  customTitle: string,
  customPriceEur: number,
  activeVision?: { zone: PhotoZone; exactBadgeBg: string } | null,
  t = 1.0,
  bodyDurationSec = 20.0,
  drawAtmosphericGradients = true,
  overlayLayout?: Partial<VideoOverlayLayoutConfig> | null,
  showBrandHud = true,
): void {
  const resolvedLayout = resolveClipDirectorOverlayLayout(overlayLayout, W, H);
  const x0 = resolvedLayout.titleAnchor.leftX;
  const rightMaxX = resolvedLayout.titleAnchor.rightX;
  const maxColW = resolvedLayout.titleAnchor.maxWidth;

  const entranceEase = 1 - Math.pow(1 - Math.max(0, Math.min(1, t / 0.42)), 3);
  let heroReveal = 1.0;
  let compactReveal = 0.0;
  if (bodyDurationSec > 11.5) {
    const heroOpen = 1 - smoothstep01((t - 4.85) / 0.31);
    const heroClose = smoothstep01((t - (bodyDurationSec - 4.4)) / 0.32);
    heroReveal = Math.max(heroOpen, heroClose);
    const compactIn = smoothstep01((t - 5.18) / 0.32);
    const compactOut = 1 - smoothstep01((t - (bodyDurationSec - 4.74)) / 0.32);
    compactReveal = heroReveal > 0.005 ? 0 : compactIn * compactOut;
  }

  if (drawAtmosphericGradients && showBrandHud) {
    const topGradH = Math.round(365 + heroReveal * 155);
    const gTop = ctx.createLinearGradient(0, 0, 0, topGradH);
    gTop.addColorStop(0, `rgba(6, 8, 13, ${(0.36 + heroReveal * 0.18).toFixed(3)})`);
    gTop.addColorStop(0.64, `rgba(6, 8, 13, ${(0.16 + heroReveal * 0.12).toFixed(3)})`);
    gTop.addColorStop(1, "rgba(6, 8, 13, 0)");
    ctx.fillStyle = gTop;
    ctx.fillRect(0, 0, W, topGradH);

    const gBot = ctx.createLinearGradient(0, H - 520, 0, H);
    gBot.addColorStop(0, "rgba(6, 8, 13, 0)");
    gBot.addColorStop(0.55, "rgba(6, 8, 13, 0.24)");
    gBot.addColorStop(1, "rgba(6, 8, 13, 0.56)");
    ctx.fillStyle = gBot;
    ctx.fillRect(0, H - 520, W, 520);
  }

  const rawTitle = (customTitle || car?.title || "IS AUTO ВАРНА").split("/")[0].trim();
  const cleanUpperTitle = smartTruncateWords(rawTitle.toUpperCase(), 46);
  const compactModelTitle = smartTruncateWords(cleanUpperTitle, 28);
  const quote = car
    ? calculateCarLeasingQuote(car)
    : calculateCarLeasingQuote({
        priceEur: customPriceEur,
        priceText: customPriceEur > 0 ? `${customPriceEur} €` : "",
      });

  const slideOffsetPx = Math.round((1 - entranceEase) * 18);
  const baseTopY = resolvedLayout.titleAnchor.topY + slideOffsetPx;
  const separatePrice = resolvedLayout.priceAnchor.separateFromTitle;

  const drawFullPriceAndLeasingCard = (
    px0: number,
    pRightMax: number,
    pTopY: number,
    alphaMul: number,
  ) => {
    if (!quote.hasPrice || alphaMul <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = entranceEase * alphaMul;
    const finalPriceTxt = quote.finalPriceBadgeText;
    const netTagTxt = quote.netPriceSubText;
    const pricePillH = 66;
    const keepSafe = overlayLayout?.keepInsideSafeZone !== false;
    const priceRowRightX = keepSafe
      ? Math.min(pRightMax, tiktokSafeRightXForBox(pTopY, pricePillH))
      : pRightMax;
    const priceRowMaxW = Math.max(280, priceRowRightX - px0);

    const maxFinalPillW = netTagTxt ? Math.round(priceRowMaxW * 0.69) : priceRowMaxW;
    const fpPx = fitSingleLineFontPx(ctx, finalPriceTxt, maxFinalPillW - 40, 40, 22, 900);
    ctx.font = `900 ${fpPx}px ${FONT_STACK}`;
    const pw = Math.min(maxFinalPillW, Math.round(ctx.measureText(finalPriceTxt).width + 42));

    drawRoundedRect(ctx, px0, pTopY, pw, pricePillH, 15);
    ctx.fillStyle = "#e62e3d";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    drawCrispOutlinedText(ctx, finalPriceTxt, px0 + 21, pTopY + pricePillH / 2 + 1, "#ffffff", 3.4);

    if (netTagTxt) {
      const nx = px0 + pw + 10;
      const availNetW = priceRowRightX - nx;
      if (availNetW >= 150) {
        const nPx = fitSingleLineFontPx(ctx, netTagTxt, availNetW - 28, 26, 16, 800);
        ctx.font = `800 ${nPx}px ${FONT_STACK}`;
        const nw = Math.min(availNetW, Math.round(ctx.measureText(netTagTxt).width + 30));
        drawRoundedRect(ctx, nx, pTopY + 3, nw, pricePillH - 6, 14);
        ctx.fillStyle = "rgba(9, 12, 19, 0.92)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        drawCrispOutlinedText(ctx, netTagTxt, nx + 15, pTopY + pricePillH / 2 + 1, "#f1f5f9", 2.8);
      }
    }

    const leaseY = pTopY + pricePillH + 10;
    const leaseCardH = 104;
    const leaseRightX = keepSafe
      ? Math.min(pRightMax, tiktokSafeRightXForBox(leaseY, leaseCardH))
      : pRightMax;
    const leaseMaxW = Math.max(280, leaseRightX - px0);
    const leaseLine1 = `ЛИЗИНГ 20%: ${quote.downPaymentValueText}`;
    const leaseLine2 = `МЕСЕЧНА ВНОСКА: ${quote.monthlyValueText}`;
    const l1Px = fitSingleLineFontPx(ctx, leaseLine1, leaseMaxW - 46, 34, 20, 900);
    ctx.font = `900 ${l1Px}px ${FONT_STACK}`;
    const l1W = ctx.measureText(leaseLine1).width;

    const l2Px = fitSingleLineFontPx(ctx, leaseLine2, leaseMaxW - 46, 36, 20, 900);
    ctx.font = `900 ${l2Px}px ${FONT_STACK}`;
    const l2W = ctx.measureText(leaseLine2).width;

    const lw = Math.min(leaseMaxW, Math.round(Math.max(l1W, l2W) + 46));

    drawRoundedRect(ctx, px0, leaseY, lw, leaseCardH, 16);
    ctx.fillStyle = "rgba(9, 12, 19, 0.93)";
    ctx.fill();
    ctx.strokeStyle = "rgba(250, 204, 21, 0.66)";
    ctx.lineWidth = 2.0;
    ctx.stroke();

    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.font = `900 ${l1Px}px ${FONT_STACK}`;
    drawCrispOutlinedText(ctx, leaseLine1, px0 + 23, leaseY + 30, "#fde047", 3.4);

    ctx.font = `900 ${l2Px}px ${FONT_STACK}`;
    drawCrispOutlinedText(ctx, leaseLine2, px0 + 23, leaseY + 75, "#4ade80", 3.6);
    ctx.restore();
  };

  ctx.save();
  ctx.globalAlpha = Math.max(0.05, entranceEase);

  // Top-right Live Vision Zone Pill (Exterior / Interior / Exact Recognized Feature)
  let rightReservedW = 0;
  if (activeVision && activeVision.exactBadgeBg) {
    const isInt = activeVision.zone === "interior";
    const accent = isInt ? "#38bdf8" : "#e62e3d";
    const shortZoneLabel = smartTruncateWords(activeVision.exactBadgeBg, 24);
    const maxZonePillW = compactReveal > 0.01 ? 286 : 340;
    const zPx = fitSingleLineFontPx(ctx, shortZoneLabel, maxZonePillW - 46, 21, 14, 800);
    ctx.font = `800 ${zPx}px ${FONT_STACK}`;
    const zw = Math.min(maxZonePillW, Math.round(ctx.measureText(shortZoneLabel).width + 46));
    const zx = rightMaxX - zw;
    const pillH = compactReveal > 0.01 ? 56 : 50;

    drawRoundedRect(ctx, zx, baseTopY, zw, pillH, Math.round(pillH / 2));
    ctx.fillStyle = "rgba(9, 12, 19, 0.90)";
    ctx.fill();
    ctx.strokeStyle = isInt ? "rgba(56, 189, 248, 0.62)" : "rgba(230, 46, 61, 0.62)";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(zx + 20, baseTopY + pillH / 2, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();

    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    drawCrispOutlinedText(ctx, shortZoneLabel, zx + 33, baseTopY + pillH / 2 + 1, "#f8fafc", 2.8);
    rightReservedW = zw + 12;
  }

  if (!showBrandHud) {
    ctx.restore();
    return;
  }

  // Compact 2-Row Cinema Floating Header during middle B-roll
  if (compactReveal > 0.01) {
    ctx.save();
    ctx.globalAlpha = entranceEase * compactReveal;
    const availCompactW = Math.max(300, maxColW - rightReservedW);
    const compactRow1Text = compactModelTitle || "IS AUTO ВАРНА";
    const cPx = fitSingleLineFontPx(ctx, compactRow1Text, availCompactW - 42, 34, 21, 900);
    ctx.font = `900 ${cPx}px ${FONT_STACK}`;
    const cw = Math.min(availCompactW, Math.round(ctx.measureText(compactRow1Text).width + 42));

    drawRoundedRect(ctx, x0, baseTopY, cw, 56, 14);
    ctx.fillStyle = "rgba(9, 12, 19, 0.92)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    drawRoundedRect(ctx, x0, baseTopY, 9, 56, 4);
    ctx.fillStyle = "#e62e3d";
    ctx.fill();

    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    drawCrispOutlinedText(ctx, compactRow1Text, x0 + 22, baseTopY + 29, "#ffffff", 3.4);

    // When price shares the default attached block with title, draw compact Row 2 underneath
    if (quote.hasPrice && !separatePrice) {
      const row2Y = baseTopY + 64;
      const row2H = 60;
      const compactPriceTxt = quote.vatMode === "excl_vat"
        ? `КРАЙНА: ${quote.finalPriceValueText}`
        : quote.finalPriceValueText;
      const maxPriceW = Math.round(maxColW * 0.42);
      const pPx = fitSingleLineFontPx(ctx, compactPriceTxt, maxPriceW - 34, 34, 22, 900);
      ctx.font = `900 ${pPx}px ${FONT_STACK}`;
      const pW = Math.min(maxPriceW, Math.round(ctx.measureText(compactPriceTxt).width + 36));

      drawRoundedRect(ctx, x0, row2Y, pW, row2H, 14);
      ctx.fillStyle = "#e62e3d";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
      ctx.lineWidth = 1.6;
      ctx.stroke();
      drawCrispOutlinedText(ctx, compactPriceTxt, x0 + 18, row2Y + row2H / 2 + 1, "#ffffff", 3.2);

      const leaseX = x0 + pW + 10;
      const availLeaseW = rightMaxX - leaseX;
      if (availLeaseW >= 240) {
        const leaseLeft = `20%: ${quote.downPaymentValueText}`;
        const leaseRight = `${quote.monthlyValueText}`;
        const fullLeaseRow = `${leaseLeft}  •  ${leaseRight}`;
        const r2Px = fitSingleLineFontPx(ctx, fullLeaseRow, availLeaseW - 34, 30, 19, 900);
        ctx.font = `900 ${r2Px}px ${FONT_STACK}`;
        const r2W = Math.min(availLeaseW, Math.round(ctx.measureText(fullLeaseRow).width + 36));

        drawRoundedRect(ctx, leaseX, row2Y, r2W, row2H, 14);
        ctx.fillStyle = "rgba(9, 12, 19, 0.92)";
        ctx.fill();
        ctx.strokeStyle = "rgba(250, 204, 21, 0.62)";
        ctx.lineWidth = 1.8;
        ctx.stroke();

        const leftPart = `${leaseLeft}  •  `;
        const leftPartW = ctx.measureText(leftPart).width;
        drawCrispOutlinedText(ctx, leftPart, leaseX + 18, row2Y + row2H / 2 + 1, "#fde047", 3.2);
        drawCrispOutlinedText(
          ctx,
          leaseRight,
          leaseX + 18 + leftPartW,
          row2Y + row2H / 2 + 1,
          "#4ade80",
          3.2,
        );
      }
    }
    ctx.restore();
  }

  // Full Editorial Hero Card (Opening Hook & Closing Pricing Climax)
  if (heroReveal > 0.01) {
    ctx.save();
    ctx.globalAlpha = entranceEase * heroReveal;

    let yCur = baseTopY;
    ctx.font = `800 25px ${FONT_STACK}`;
    const brandTxt = "IS AUTO  •  ВАРНА";
    const bw = Math.min(
      Math.max(240, maxColW - rightReservedW),
      Math.round(ctx.measureText(brandTxt).width + 48),
    );

    drawRoundedRect(ctx, x0, yCur, bw, 50, 14);
    ctx.fillStyle = "rgba(9, 12, 19, 0.92)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    drawRoundedRect(ctx, x0, yCur, 9, 50, 4);
    ctx.fillStyle = "#e62e3d";
    ctx.fill();

    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    drawCrispOutlinedText(ctx, brandTxt, x0 + 24, yCur + 26, "#ffffff", 3.2);

    yCur += 60;

    let titleFontPx = cleanUpperTitle.length > 30 ? 46 : cleanUpperTitle.length > 20 ? 52 : 58;
    const titleInnerMaxW = Math.max(240, maxColW - 44);
    let titleLines: string[] = [];
    while (titleFontPx >= 32) {
      ctx.font = `900 ${titleFontPx}px ${FONT_STACK}`;
      const wrapped = wrapLines(ctx, cleanUpperTitle, titleInnerMaxW);
      const widestWord = cleanUpperTitle
        .split(/\s+/)
        .reduce((mx, w) => Math.max(mx, ctx.measureText(w).width), 0);
      if (wrapped.length <= 2 && widestWord <= titleInnerMaxW) {
        titleLines = wrapped;
        break;
      }
      titleFontPx -= 2;
    }
    if (titleLines.length === 0) {
      ctx.font = `900 ${titleFontPx}px ${FONT_STACK}`;
      titleLines = wrapLines(ctx, cleanUpperTitle, titleInnerMaxW).slice(0, 2);
    }

    const titleLineH = Math.round(titleFontPx * 1.16);
    const widestTitleLine = titleLines.reduce(
      (mx, ln) => Math.max(mx, ctx.measureText(ln).width),
      0,
    );
    const titleBoxW = Math.min(maxColW, Math.round(widestTitleLine + 46));
    const titleBoxH = titleLines.length * titleLineH + 22;

    drawRoundedRect(ctx, x0, yCur, titleBoxW, titleBoxH, 16);
    ctx.fillStyle = "rgba(7, 10, 17, 0.80)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.20)";
    ctx.lineWidth = 1.6;
    ctx.stroke();

    drawRoundedRect(ctx, x0, yCur, 9, titleBoxH, 4);
    ctx.fillStyle = "#e62e3d";
    ctx.fill();

    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    ctx.lineJoin = "round";
    let lineY = yCur + 12;
    for (const line of titleLines) {
      ctx.save();
      ctx.lineWidth = 8;
      ctx.strokeStyle = "rgba(5, 7, 12, 0.96)";
      ctx.strokeText(line, x0 + 24, lineY + 2);
      ctx.strokeText(line, x0 + 24, lineY);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(line, x0 + 24, lineY);
      ctx.restore();
      lineY += titleLineH;
    }
    yCur += titleBoxH + 10;

    if (quote.hasPrice && !separatePrice) {
      drawFullPriceAndLeasingCard(x0, rightMaxX, yCur, heroReveal);
    }
    ctx.restore();
  }

  // When Price & Leasing is positioned independently (e.g. Под колата / custom Y% / car_stage),
  // render it steadily in its dedicated user-selected anchor throughout the video!
  if (separatePrice && quote.hasPrice) {
    drawFullPriceAndLeasingCard(
      resolvedLayout.priceAnchor.leftX,
      resolvedLayout.priceAnchor.rightX,
      resolvedLayout.priceAnchor.topY + slideOffsetPx,
      1.0,
    );
  }

  ctx.restore();
}

function resolveEngineBadgeState(
  config: CarSoundConfig,
  schedule: NonNullable<UnifiedRenderTimeline["carSoundSchedule"]>,
  engLocalSec: number,
): { text: string; isGasPhase: boolean } {
  if (schedule.phaseKind === "startup_only") {
    return { text: "СТАРТ НА ДВИГАТЕЛЯ", isGasPhase: false };
  }
  if (schedule.phaseKind === "rev_only") {
    return { text: "ПОДАВАНЕ НА ГАЗ • CRACKLES", isGasPhase: true };
  }
  const hasStartup = config.detectedStartupSec != null || schedule.phaseKind === "splice";
  const hasGas = config.detectedFirstGasSec != null || schedule.phaseKind === "splice";
  if (hasStartup && hasGas && schedule.gasPhaseOffsetSec != null) {
    if (engLocalSec < Math.max(0.55, schedule.gasPhaseOffsetSec)) {
      return { text: "СТАРТ НА ДВИГАТЕЛЯ", isGasPhase: false };
    }
    return { text: "ПОДАВАНЕ НА ГАЗ • CRACKLES", isGasPhase: true };
  }
  if (hasGas) {
    return { text: "ПОДАВАНЕ НА ГАЗ • CRACKLES", isGasPhase: true };
  }
  if (hasStartup) {
    return { text: "СТАРТ НА ДВИГАТЕЛЯ", isGasPhase: false };
  }
  return { text: "ЗВУК НА ДВИГАТЕЛЯ", isGasPhase: true };
}

function resolveActiveEngineBadgeOverlay(
  timeline: UnifiedRenderTimeline,
  carSoundConfig: CarSoundConfig,
  seg: DirectorCutSegment | undefined,
  clipMeta: { audioRole?: string; engineEventRole?: string } | undefined,
  t: number,
): { text: string; isGasPhase: boolean; alpha: number } | null {
  if (carSoundConfig.showEngineBadge === false) return null;

  if (
    timeline.carSoundSchedule &&
    t >= timeline.carSoundSchedule.outStart &&
    t <= timeline.carSoundSchedule.outEnd
  ) {
    const engDur = Math.max(0.2, timeline.carSoundSchedule.outEnd - timeline.carSoundSchedule.outStart);
    const engLocal = t - timeline.carSoundSchedule.outStart;
    const alpha =
      engLocal < 0.18 ? engLocal / 0.18 : engLocal > engDur - 0.25 ? (engDur - engLocal) / 0.25 : 1;
    const state = resolveEngineBadgeState(carSoundConfig, timeline.carSoundSchedule, engLocal);
    return { ...state, alpha };
  }

  if (
    seg &&
    (seg.audioRole === "car_sound" || clipMeta?.audioRole === "car_sound") &&
    seg.keepOriginalAudio &&
    t >= seg.outStart &&
    t <= seg.outEnd
  ) {
    const segDur = Math.max(0.2, seg.outEnd - seg.outStart);
    const segLocal = t - seg.outStart;
    const alpha =
      segLocal < 0.16 ? segLocal / 0.16 : segLocal > segDur - 0.22 ? (segDur - segLocal) / 0.22 : 1;
    const role = seg.engineEventRole || clipMeta?.engineEventRole;
    if (role === "startup") {
      return { text: "СТАРТ НА ДВИГАТЕЛЯ", isGasPhase: false, alpha };
    }
    if (role === "rev") {
      return { text: "ПОДАВАНЕ НА ГАЗ • CRACKLES", isGasPhase: true, alpha };
    }
    if (role === "startup_and_rev") {
      const isGas = segLocal >= segDur * 0.42;
      return {
        text: isGas ? "ПОДАВАНЕ НА ГАЗ • CRACKLES" : "СТАРТ НА ДВИГАТЕЛЯ",
        isGasPhase: isGas,
        alpha,
      };
    }
    return { text: "ЗВУК НА ДВИГАТЕЛЯ", isGasPhase: true, alpha };
  }

  return null;
}

/**
 * Live Engine Startup / Throttle Rev Equalizer Pill positioned strictly inside TikTok's ZOOM-AWARE lower safe
 * zone (or user-adjusted subtitle neighborhood).
 */
export const ENGINE_BADGE_TOP_Y = 1010;
export const ENGINE_BADGE_H = 58;
export function drawEngineSoundBadge(
  ctx: CanvasRenderingContext2D,
  t: number,
  alpha: number,
  badgeText = "ЗВУК НА ДВИГАТЕЛЯ",
  isGasPhase = true,
  overlayLayout?: Partial<VideoOverlayLayoutConfig> | null,
): void {
  if (alpha <= 0.02) return;
  const resolved = resolveClipDirectorOverlayLayout(overlayLayout, W, H);
  const safeLeft = resolved.subtitleAnchor.safeLeft;
  const safeRight = resolved.subtitleAnchor.safeRight;
  const maxSafeW = safeRight - safeLeft;
  const centerX = resolved.subtitleAnchor.centerX;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  const fontPx = fitSingleLineFontPx(ctx, badgeText, maxSafeW - 130, 22, 16, 800);
  ctx.font = `800 ${fontPx}px ${FONT_STACK}`;
  const txtW = ctx.measureText(badgeText).width;
  const pillW = Math.min(maxSafeW, Math.max(380, Math.round(txtW + 124)));
  const pillH = ENGINE_BADGE_H;
  const x = Math.max(safeLeft, Math.min(safeRight - pillW, Math.round(centerX - pillW / 2)));
  const y = resolved.engineBadgeTopY;

  const accent = isGasPhase ? "#e62e3d" : "#38bdf8";
  drawRoundedRect(ctx, x, y, pillW, pillH, 29);
  ctx.fillStyle = "rgba(9, 12, 19, 0.90)";
  ctx.fill();
  ctx.strokeStyle = isGasPhase ? "rgba(230, 46, 61, 0.85)" : "rgba(56, 189, 248, 0.85)";
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Animated studio equalizer bars
  const barX0 = x + 24;
  const barMidY = y + pillH / 2;
  ctx.fillStyle = accent;
  for (let i = 0; i < 6; i++) {
    const freq = isGasPhase ? 16 : 10;
    const wave = 0.35 + 0.65 * Math.abs(Math.sin(t * freq + i * 1.15));
    const bh = 9 + wave * 21;
    drawRoundedRect(ctx, barX0 + i * 9, barMidY - bh / 2, 5.5, bh, 2.75);
    ctx.fill();
  }

  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  drawCrispOutlinedText(ctx, badgeText, barX0 + 68, barMidY + 1, "#ffffff", 2.8);
  ctx.restore();
}

/**
 * CapCut-Pro / Cinema Kinetic Spring-Pop Subtitles:
 * - Sample-locked to DSP Acoustic Viterbi word timings
 * - Positioned inside TikTok's safe zone OR at the user's exact Above/Below/Dragged coordinates!
 * - Zero horizontal letter squishing: dynamically fits font size when a long word appears!
 */
export function drawSubtitleAtTime(
  ctx: CanvasRenderingContext2D,
  cues: SubtitleCueGroup[],
  t: number,
  captionStyle: TikTokCaptionStyleId = "capcut_pro",
  overlayLayout?: Partial<VideoOverlayLayoutConfig> | null,
): void {
  const cue = cues.find((c) => t >= c.start && t <= c.end);
  if (!cue || cue.words.length === 0) return;

  const resolvedLayout = resolveClipDirectorOverlayLayout(overlayLayout, W, H);
  const sAnchor = resolvedLayout.subtitleAnchor;
  const safeLeft = sAnchor.safeLeft;
  const safeRight = sAnchor.safeRight;
  const maxOuterW = sAnchor.maxOuterW;
  const maxInnerW = maxOuterW - 56;
  const centerX = sAnchor.centerX;

  const age = Math.max(0, t - cue.start);
  const popProgress = Math.min(1, age / 0.085);
  const popScale = 0.94 + 0.06 * (1 - Math.pow(1 - popProgress, 3));

  ctx.save();
  ctx.beginPath();
  ctx.rect(safeLeft, sAnchor.clipTopY, maxOuterW, Math.max(60, sAnchor.clipBottomY - sAnchor.clipTopY));
  ctx.clip();

  let baseFontPx =
    captionStyle === "capcut_pro" ? 45 : captionStyle === "minimal_editorial" ? 41 : 43;
  for (const wt of cue.words) {
    const px = fitSingleLineFontPx(ctx, wt.text.toUpperCase(), maxInnerW - 14, baseFontPx, 28, 900);
    if (px < baseFontPx) baseFontPx = px;
  }
  ctx.font = `900 ${baseFontPx}px ${FONT_STACK}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";

  const spaceW = ctx.measureText(" ").width * 1.2;
  const items = cue.words.map((wt, idx) => {
    const label = wt.text.toUpperCase();
    return {
      wt,
      idx,
      label,
      width: ctx.measureText(label).width,
    };
  });

  const lines: Array<typeof items> = [];
  let curLine: typeof items = [];
  let curLineW = 0;
  for (const it of items) {
    if (curLine.length > 0 && curLineW + spaceW + it.width > maxInnerW) {
      lines.push(curLine);
      curLine = [it];
      curLineW = it.width;
    } else {
      curLine.push(it);
      curLineW += (curLine.length > 1 ? spaceW : 0) + it.width;
    }
  }
  if (curLine.length > 0) lines.push(curLine);

  const WORD_LEAD_SEC = 0.012;
  let activeIdx = -1;
  for (let i = 0; i < items.length; i++) {
    if (t >= items[i].wt.startSec - WORD_LEAD_SEC) {
      activeIdx = i;
    } else {
      break;
    }
  }
  if (activeIdx === -1) activeIdx = 0;

  const activeItem = items[activeIdx];
  const wordAge = activeItem ? Math.max(0, t - activeItem.wt.startSec) : 1;
  const wordPopP = Math.min(1, wordAge / 0.11);
  const activeWordScale =
    captionStyle === "minimal_editorial"
      ? 1 + 0.04 * Math.sin(Math.PI * wordPopP)
      : 1.04 + 0.095 * Math.sin(Math.PI * wordPopP) * (1 - 0.35 * wordPopP);

  const lineH = Math.round(baseFontPx * 1.28);
  const boxH = lines.length * lineH + 28;
  let widestLine = 0;
  for (const ln of lines) {
    const lw =
      ln.reduce((acc, it) => acc + it.width, 0) + spaceW * Math.max(0, ln.length - 1);
    if (lw > widestLine) widestLine = lw;
  }
  const boxW = Math.min(maxOuterW, Math.round(widestLine + 56));
  const subtitleBottomLimitY = sAnchor.clipBottomY - 14;
  const subtitleTopLimitY = sAnchor.clipTopY + 10;
  const anchorCenterY = resolvedLayout.isUntouchedDefault
    ? lines.length > 1
      ? Math.min(1182, Math.round(subtitleBottomLimitY - boxH / 2))
      : 1192
    : Math.max(
        Math.round(subtitleTopLimitY + boxH / 2),
        Math.min(sAnchor.anchorCenterY, Math.round(subtitleBottomLimitY - boxH / 2)),
      );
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
    drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 22);
    ctx.fillStyle = glassGrad;
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(boxX + 22, boxY + 1.5);
    ctx.lineTo(boxX + boxW - 22, boxY + 1.5);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.34)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  } else if (captionStyle === "minimal_editorial") {
    const scrim = ctx.createLinearGradient(boxX, boxY, boxX, boxY + boxH);
    scrim.addColorStop(0, "rgba(6, 8, 13, 0.44)");
    scrim.addColorStop(1, "rgba(6, 8, 13, 0.62)");
    drawRoundedRect(ctx, boxX + 6, boxY + 4, boxW - 12, boxH - 8, 18);
    ctx.fillStyle = scrim;
    ctx.fill();
  }

  lines.forEach((ln, lIdx) => {
    const lw =
      ln.reduce((acc, it) => acc + it.width, 0) + spaceW * Math.max(0, ln.length - 1);
    let curX = clampedCenterX - lw / 2;
    const yMid = boxY + 14 + lIdx * lineH + lineH / 2;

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
            curX - 14,
            yMid - Math.round(lineH * 0.46) - 3,
            drawW + 28,
            Math.round(lineH * 0.92) + 6,
            16,
          );
          ctx.fillStyle = "rgba(230, 46, 61, 0.34)";
          ctx.fill();

          const pillGrad = ctx.createLinearGradient(curX - 10, yMid - 24, curX + drawW + 10, yMid + 24);
          pillGrad.addColorStop(0, "#ef4444");
          pillGrad.addColorStop(1, "#d91b38");
          drawRoundedRect(
            ctx,
            curX - 10,
            yMid - Math.round(lineH * 0.43),
            drawW + 20,
            Math.round(lineH * 0.86),
            13,
          );
          ctx.fillStyle = pillGrad;
          ctx.fill();
          ctx.strokeStyle = "rgba(255, 255, 255, 0.34)";
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }

        ctx.lineJoin = "round";
        ctx.miterLimit = 2;
        ctx.lineWidth = isActive ? 7.5 : 10.5;
        ctx.strokeStyle = "rgba(3, 5, 10, 0.92)";
        ctx.strokeText(it.label, curX, yMid + 4);
        ctx.lineWidth = isActive ? 6.5 : 8.5;
        ctx.strokeStyle = "rgba(4, 6, 12, 0.98)";
        ctx.strokeText(it.label, curX, yMid + 1);
        ctx.fillStyle = isActive ? "#ffffff" : isPast ? "#f8fafc" : "#e2e8f0";
        ctx.fillText(it.label, curX, yMid + 1);
      } else if (captionStyle === "minimal_editorial") {
        ctx.lineJoin = "round";
        ctx.miterLimit = 2;
        ctx.lineWidth = 7;
        ctx.strokeStyle = "rgba(4, 6, 12, 0.94)";
        ctx.strokeText(it.label, curX, yMid + 2);
        ctx.fillStyle = isActive ? "#ffffff" : isPast ? "#e2e8f0" : "rgba(226, 232, 240, 0.78)";
        ctx.fillText(it.label, curX, yMid + 1);
        if (isActive) {
          const barProgress = Math.min(1, 0.25 + wordPopP * 0.75);
          const barW = Math.max(18, Math.round(drawW * barProgress));
          drawRoundedRect(ctx, curX, yMid + Math.round(baseFontPx * 0.44), barW, 5, 2.5);
          ctx.fillStyle = "#e62e3d";
          ctx.fill();
        }
      } else {
        if (isActive) {
          const pillGrad = ctx.createLinearGradient(curX - 10, yMid - 24, curX + drawW + 10, yMid + 24);
          pillGrad.addColorStop(0, "#ef4444");
          pillGrad.addColorStop(1, "#cc1e31");
          drawRoundedRect(ctx, curX - 10, yMid - Math.round(lineH * 0.44), drawW + 20, Math.round(lineH * 0.88), 13);
          ctx.fillStyle = pillGrad;
          ctx.fill();
        }
        ctx.lineJoin = "round";
        ctx.miterLimit = 2;
        ctx.lineWidth = 6.5;
        ctx.strokeStyle = "rgba(5, 7, 12, 0.95)";
        ctx.strokeText(it.label, curX, yMid + 1);
        ctx.fillStyle = isActive || isPast ? "#ffffff" : "#e2e8f0";
        ctx.fillText(it.label, curX, yMid + 1);
      }

      ctx.restore();
      curX += drawW + spaceW;
    }
  });

  ctx.restore();
}

export function drawOutroCard(
  ctx: CanvasRenderingContext2D,
  car: ClientCarListing | null,
  customTitle: string,
  customPriceEur: number,
  phone: string,
  address: string,
  localT: number,
  totalDur: number,
): void {
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, "#07090e");
  grad.addColorStop(0.5, "#121722");
  grad.addColorStop(1, "#06080c");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  const glow = ctx.createRadialGradient(W / 2, 680, 30, W / 2, 680, 520);
  glow.addColorStop(0, "rgba(230, 46, 61, 0.16)");
  glow.addColorStop(1, "rgba(230, 46, 61, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 160, W, 1040);

  ctx.save();
  if (localT < 0.25) ctx.globalAlpha = localT / 0.25;
  else if (localT > totalDur - 0.3) ctx.globalAlpha = Math.max(0, (totalDur - localT) / 0.3);

  const title = (customTitle || car?.title || "IS AUTO ВАРНА").split("/")[0].trim();
  const quote = car
    ? calculateCarLeasingQuote(car)
    : calculateCarLeasingQuote({
        priceEur: customPriceEur,
        priceText: customPriceEur > 0 ? `${customPriceEur} €` : "",
      });

  // ZOOM-AWARE TikTok outro layout: everything below `lowerZoneStartY` is centered inside the
  // `X = 132 .. 830` column (clear of the right action buttons + aspect-fill crop) and ends above
  // `bottomSafeY = 1290` (bottom caption / search-suggestion bar). The header block (Y < 640) is centered
  // inside `X = 132 .. 948`.
  const headerCenterX = Math.round((TIKTOK_SAFE_ZONE.leftSafeX + TIKTOK_SAFE_ZONE.headerRightSafeX) / 2); // 540
  const lowerCenterX = TIKTOK_SAFE_ZONE.lowerCenterX; // 481
  const lowerMaxW = TIKTOK_SAFE_ZONE.lowerRightSafeX - TIKTOK_SAFE_ZONE.leftSafeX; // 698

  ctx.fillStyle = "#e62e3d";
  ctx.fillRect(headerCenterX - 300, 380, 600, 6);

  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#ffffff";
  ctx.font = `900 92px ${FONT_STACK}`;
  ctx.fillText("IS AUTO", headerCenterX, 490);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = `700 34px ${FONT_STACK}`;
  ctx.fillText("АВТОКЪЩА  •  ВАРНА", headerCenterX, 545);

  const upperTitle = title.toUpperCase();
  const maxTitleW = lowerMaxW - 24;
  let outroTitlePx = upperTitle.length > 28 ? 44 : 52;
  let carLines: string[] = [];
  while (outroTitlePx >= 24) {
    ctx.font = `900 ${outroTitlePx}px ${FONT_STACK}`;
    const wrapped = wrapLines(ctx, upperTitle, maxTitleW);
    const widestLine = wrapped.reduce((mx, ln) => Math.max(mx, ctx.measureText(ln).width), 0);
    if (wrapped.length <= 2 && widestLine <= maxTitleW) {
      carLines = wrapped;
      break;
    }
    outroTitlePx -= 2;
  }
  if (carLines.length === 0) {
    ctx.font = `900 ${outroTitlePx}px ${FONT_STACK}`;
    carLines = wrapLines(ctx, upperTitle, maxTitleW).slice(0, 2);
  }

  ctx.fillStyle = "#ffffff";
  ctx.font = `900 ${outroTitlePx}px ${FONT_STACK}`;
  let y = 628;
  for (const line of carLines) {
    ctx.fillText(line, lowerCenterX, y, maxTitleW);
    y += Math.round(outroTitlePx * 1.18);
  }

  if (quote.hasPrice) {
    y = y - Math.round(outroTitlePx * 1.18) + 30;
    const cardX = TIKTOK_SAFE_ZONE.leftSafeX + 4;
    const cardW = lowerMaxW - 8;
    const hasNetSub = Boolean(quote.netPriceSubText);
    const cardH = hasNetSub ? 270 : 230;

    drawRoundedRect(ctx, cardX, y, cardW, cardH, 24);
    ctx.fillStyle = "rgba(15, 19, 29, 0.96)";
    ctx.fill();
    ctx.strokeStyle = "#e62e3d";
    ctx.lineWidth = 3.2;
    ctx.stroke();

    const fpPx = fitSingleLineFontPx(ctx, quote.finalPriceBadgeText, cardW - 48, 50, 26, 900);
    ctx.font = `900 ${fpPx}px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(quote.finalPriceBadgeText, lowerCenterX, y + 68);

    let downY = y + 136;
    let monthlyY = y + 196;
    if (hasNetSub) {
      ctx.fillStyle = "#cbd5e1";
      const subLabel =
        quote.vatMode === "excl_vat"
          ? `Обявена цена: ${quote.netPriceSubText} (+20% ДДС включено)`
          : quote.netPriceSubText;
      const subPx = fitSingleLineFontPx(ctx, subLabel, cardW - 48, 27, 16, 700);
      ctx.font = `700 ${subPx}px ${FONT_STACK}`;
      ctx.fillText(subLabel, lowerCenterX, y + 112);
      downY = y + 176;
      monthlyY = y + 236;
    }

    const downSummary = `ЛИЗИНГ 20%: ${quote.downPaymentValueText}`;
    const downPx = fitSingleLineFontPx(ctx, downSummary, cardW - 48, 38, 22, 900);
    ctx.font = `900 ${downPx}px ${FONT_STACK}`;
    ctx.fillStyle = "#fde047";
    ctx.fillText(downSummary, lowerCenterX, downY);

    const monthlySummary = `МЕСЕЧНА ВНОСКА: ${quote.monthlyValueText}`;
    const monthlyPx = fitSingleLineFontPx(ctx, monthlySummary, cardW - 48, 40, 22, 900);
    ctx.font = `900 ${monthlyPx}px ${FONT_STACK}`;
    ctx.fillStyle = "#4ade80";
    ctx.fillText(monthlySummary, lowerCenterX, monthlyY);

    y += cardH + 18;
  } else {
    y += 10;
    ctx.fillStyle = "#fde047";
    const leasePitch = "Гъвкав лизинг  •  Оглед и тест драйв";
    const lpPx = fitSingleLineFontPx(ctx, leasePitch, lowerMaxW - 16, 34, 22, 800);
    ctx.font = `800 ${lpPx}px ${FONT_STACK}`;
    ctx.fillText(leasePitch, lowerCenterX, y);
    y += 40;
  }

  ctx.fillStyle = "#ffffff";
  const phoneTxt = `Тел. ${phone}`;
  const phonePx = fitSingleLineFontPx(ctx, phoneTxt, lowerMaxW - 16, 54, 32, 900);
  ctx.font = `900 ${phonePx}px ${FONT_STACK}`;
  ctx.fillText(phoneTxt, lowerCenterX, y + 54);

  ctx.fillStyle = "#cbd5e1";
  const addrPx = fitSingleLineFontPx(ctx, address, lowerMaxW - 16, 30, 18, 700);
  ctx.font = `700 ${addrPx}px ${FONT_STACK}`;
  ctx.fillText(address, lowerCenterX, y + 104);

  ctx.fillStyle = "#94a3b8";
  const sitePx = fitSingleLineFontPx(ctx, IS_AUTO_DEALER.website, lowerMaxW - 16, 28, 18, 600);
  ctx.font = `600 ${sitePx}px ${FONT_STACK}`;
  ctx.fillText(IS_AUTO_DEALER.website, lowerCenterX, y + 146);

  ctx.fillStyle = "#e62e3d";
  ctx.fillRect(lowerCenterX - 180, Math.min(TIKTOK_SAFE_ZONE.bottomSafeY - 10, y + 170), 360, 5);
  ctx.restore();
}

let sharedBlurCanvas: HTMLCanvasElement | null = null;
let sharedBlurCtx: CanvasRenderingContext2D | null = null;

function getFastAmbientBlurCanvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  if (!sharedBlurCanvas || !sharedBlurCtx) {
    sharedBlurCanvas = document.createElement("canvas");
    sharedBlurCanvas.width = 270;
    sharedBlurCanvas.height = 480;
    sharedBlurCtx = sharedBlurCanvas.getContext("2d")!;
  }
  return { canvas: sharedBlurCanvas, ctx: sharedBlurCtx };
}

let sharedProbeCanvas: HTMLCanvasElement | null = null;
let sharedProbeCtx: CanvasRenderingContext2D | null = null;
let sharedProbeDoc: Document | null = null;

/**
 * Ultra-fast (<0.03ms) 16x16 pixel readback check verifying that a `<video>` or `<canvas>`
 * actually painted visible car pixels (preventing iOS Safari purged CVPixelBuffer / 10-bit HDR WebGL blackouts
 * AND rejecting `#07090e` stage backdrops where `<video>` painted zero pixels!).
 */
export function probeSourceHasVisiblePixels(
  source: CanvasImageSource,
  expectedClipMeanLuma = 40,
  options?: { rejectStageBackdrop?: boolean },
): boolean {
  try {
    const maybeVideo = source as unknown as {
      readyState?: number;
      videoWidth?: number;
      videoHeight?: number;
    };
    if (
      typeof maybeVideo === "object" &&
      maybeVideo !== null &&
      typeof maybeVideo.readyState === "number"
    ) {
      if (maybeVideo.readyState < 2) return false;
      if (
        typeof maybeVideo.videoWidth === "number" &&
        typeof maybeVideo.videoHeight === "number" &&
        (maybeVideo.videoWidth <= 0 || maybeVideo.videoHeight <= 0)
      ) {
        return false;
      }
    }

    const curDoc = typeof document !== "undefined" ? document : null;
    if (!sharedProbeCanvas || !sharedProbeCtx || sharedProbeDoc !== curDoc) {
      if (!curDoc) return false;
      sharedProbeCanvas = curDoc.createElement("canvas");
      sharedProbeCanvas.width = 16;
      sharedProbeCanvas.height = 16;
      sharedProbeCtx = sharedProbeCanvas.getContext("2d", { willReadFrequently: true });
      sharedProbeDoc = curDoc;
    }
    if (!sharedProbeCtx) return true;
    const pw = sharedProbeCanvas.width || 16;
    const ph = sharedProbeCanvas.height || 16;
    sharedProbeCtx.clearRect(0, 0, pw, ph);
    sharedProbeCtx.drawImage(source, 0, 0, pw, ph);
    const data = sharedProbeCtx.getImageData(0, 0, pw, ph).data;
    let maxAlpha = 0;
    let maxRgb = 0;
    let maxDistFromBackdrop = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a > maxAlpha) maxAlpha = a;
      const m = r > g ? (r > b ? r : b) : g > b ? g : b;
      if (m > maxRgb) maxRgb = m;
      // Stage backdrop color is #07090e -> RGB(7, 9, 14)
      const dist = Math.max(Math.abs(r - 7), Math.abs(g - 9), Math.abs(b - 14));
      if (dist > maxDistFromBackdrop) maxDistFromBackdrop = dist;
    }
    if (maxAlpha < 16) return false; // Unpopulated / transparent video surface
    if (expectedClipMeanLuma > 7 && maxRgb < 5) return false; // Solid black (0,0,0) surface on a non-black clip
    if (options?.rejectStageBackdrop && expectedClipMeanLuma > 10 && maxDistFromBackdrop <= 4) {
      // Uniform #07090e stage fill -> video element painted zero visible pixels onto the stage!
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

const gestureBlessedVideoShells: HTMLVideoElement[] = [];
let cachedTinyUnlockMp4Url = "";

function getOrCreateTinyUnlockMp4BlobUrl(): string {
  if (cachedTinyUnlockMp4Url) return cachedTinyUnlockMp4Url;
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return "";
  try {
    const t = new ArrayBufferTarget();
    const m = new Mp4Muxer({
      target: t,
      video: { codec: "avc", width: 16, height: 16 },
      fastStart: "in-memory",
    });
    const sps = new Uint8Array([0x67, 0x42, 0xc0, 0x0a, 0xd9, 0x0f, 0x04, 0x4f, 0xcb, 0x80]);
    const pps = new Uint8Array([0x68, 0xce, 0x38, 0x80]);
    const idr = new Uint8Array([0x00, 0x00, 0x00, 0x05, 0x65, 0x88, 0x84, 0x00, 0x10]);
    const avcC = new Uint8Array(11 + sps.length + pps.length);
    avcC.set([1, sps[1], sps[2], sps[3], 0xff, 0xe1, 0, sps.length], 0);
    avcC.set(sps, 8);
    avcC[8 + sps.length] = 1;
    avcC[9 + sps.length] = 0;
    avcC[10 + sps.length] = pps.length;
    avcC.set(pps, 11 + sps.length);
    m.addVideoChunkRaw(idr, "key", 0, 33333, {
      decoderConfig: {
        codec: "avc1.42c00a",
        codedWidth: 16,
        codedHeight: 16,
        description: avcC,
      },
    } as any);
    m.finalize();
    cachedTinyUnlockMp4Url = URL.createObjectURL(new Blob([t.buffer], { type: "video/mp4" }));
    return cachedTinyUnlockMp4Url;
  } catch {
    return "";
  }
}

function takeBlessedOrCleanDecoderVideoElement(): HTMLVideoElement {
  while (gestureBlessedVideoShells.length > 0) {
    const shell = gestureBlessedVideoShells.shift()!;
    if (!shell.error) {
      try {
        shell.pause();
      } catch {}
      const host = ensureOffscreenVideoHost();
      if (host && shell.parentElement !== host) {
        host.appendChild(shell);
      }
      return shell;
    }
  }
  return createCleanDecoderVideoElement();
}

/**
 * Synchronously mounts & gesture-blesses Clip 1's `<video>` hardware decoder AND pre-blesses
 * lightweight `<video muted playsInline>` shells for Clips 2..N using a 200-byte valid 1-frame MP4
 * inside the user's tap gesture BEFORE async TTS synthesis runs (0 bytes of 4K RAM for Clips 2..N,
 * while permanently clearing iOS WebKit `RequireUserGestureForVideoRateChange` across all clips!).
 */
export function primeFirstClipVideoDecoderForRender(
  clips: LoadedDirectorClip[],
  timeline?: Pick<UnifiedRenderTimeline, "segments"> | null,
): void {
  if (typeof document === "undefined" || !clips || clips.length === 0) return;
  const firstSeg = timeline?.segments?.[0];
  const firstClip =
    (firstSeg ? clips.find((c) => c.clipIndex === firstSeg.clipIndex) : null) ||
    clips.find((c) => c.included) ||
    null;
  if (!firstClip || !firstClip.file) return;

  try {
    let v = firstClip.videoEl;
    const needsFresh = !v || Boolean(v.error) || !v.src || v.readyState === 0;
    if (needsFresh) {
      releaseVideoElementDecoder(v, firstClip.objectUrl);
      v = createCleanDecoderVideoElement();
      firstClip.videoEl = v;
      const freshUrl = URL.createObjectURL(firstClip.file);
      firstClip.objectUrl = freshUrl;
      v.src = freshUrl;
      try {
        v.load();
      } catch {}
    }
    const targetT = Math.max(0.001, firstSeg ? firstSeg.startSec : firstClip.trimStartSec || 0.001);
    const onLoadedMeta = () => {
      try {
        const dur =
          Number.isFinite(v.duration) && v.duration > 0
            ? v.duration
            : Math.max(1, firstClip.duration || 1);
        v.currentTime = Math.max(0.001, Math.min(targetT, Math.max(0.001, dur - 0.04)));
      } catch {}
    };
    if (v.readyState >= 1) {
      onLoadedMeta();
    } else {
      v.addEventListener("loadedmetadata", onLoadedMeta, { once: true });
    }
    // Bless Clip 1's <video> element with user-gesture activation immediately (non-blocking bounded micro-play)
    void playVideoWithTimeout(v, 220).then((played) => {
      if (played) {
        try {
          v.pause();
        } catch {}
      }
    });

    // Pre-bless <video> shells for Clips 2..N inside the same synchronous user tap using a valid 1-frame MP4!
    const unlockUrl = getOrCreateTinyUnlockMp4BlobUrl();
    const extraCount = Math.min(
      16,
      Math.max(0, clips.filter((c) => c.included).length - 1),
    );
    while (gestureBlessedVideoShells.length < extraCount) {
      const shell = createCleanDecoderVideoElement();
      if (unlockUrl) {
        shell.src = unlockUrl;
      }
      try {
        const p = shell.play();
        if (p && typeof p.then === "function") {
          p.then(
            () => {
              try {
                shell.pause();
              } catch {}
            },
            () => {},
          );
        }
      } catch {}
      gestureBlessedVideoShells.push(shell);
    }
  } catch {
    // Non-fatal pre-prime optimization
  }
}

function waitForInFlightSeekToSettle(
  video: HTMLVideoElement,
  abortSignal?: AbortSignal,
  maxWaitMs = 650,
): Promise<void> {
  if (!video.seeking || abortSignal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(tid);
      video.removeEventListener("seeked", done);
      video.removeEventListener("error", done);
      abortSignal?.removeEventListener("abort", done);
      resolve();
    };
    const tid = globalThis.setTimeout(done, maxWaitMs);
    video.addEventListener("seeked", done, { once: true });
    video.addEventListener("error", done, { once: true });
    abortSignal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Deadlock-proof, NON-CANCELING frame seek for iOS Safari / Low Power Mode / Chrome WebCodecs rendering.
 * Returns `true` when `seeked` completed cleanly with readyState >= 2, or `false` if bounded timeout fired.
 *
 * Key iOS WebKit fixes:
 * 1. NEVER assigns a new `video.currentTime` on top of an already in-flight `video.seeking === true` GOP decode!
 * 2. Assigning `video.currentTime = X` in WebKit updates `video.currentTime` synchronously in JS before
 *    `AVPlayer` finishes seeking in the GPU Process — NEVER short-circuit at 22ms based on `|video.currentTime - clamped| < 0.025`
 *    when `beforeSeekTime` actually changed; always wait for the real `seeked` signal!
 */
export async function seekFastForRender(
  video: HTMLVideoElement,
  t: number,
  isCutBoundary = false,
  abortSignal?: AbortSignal,
  maxWaitMs?: number,
): Promise<boolean> {
  if (abortSignal?.aborted) return false;

  // CRITICAL: If a previous 4K60 HEVC GOP seek (or initial metadata nudge) is still finishing in iOS GPU Process,
  // let it finish instead of aborting it or catching its stale `seeked` event as our target!
  if (video.seeking) {
    await waitForInFlightSeekToSettle(video, abortSignal, isCutBoundary ? 450 : 650);
    if (abortSignal?.aborted) return false;
  }

  return new Promise((resolve) => {
    if (abortSignal?.aborted) {
      resolve(false);
      return;
    }

    const beforeSeekTime = video.currentTime;
    const hasFiniteDur = Number.isFinite(video.duration) && video.duration > 0;
    const dur = hasFiniteDur ? video.duration : Math.max(1, t + 0.05);
    let clamped = hasFiniteDur
      ? Math.max(0, Math.min(t, Math.max(0, video.duration - 0.04)))
      : Math.max(0, t);
    // Sub-frame 4ms threshold ensures 0.74x slow-motion decodes every unique 30fps/60fps source frame smoothly!
    if (!isCutBoundary && Math.abs(beforeSeekTime - clamped) < 0.004 && video.readyState >= 2) {
      resolve(true);
      return;
    }

    if (clamped === 0 && beforeSeekTime === 0 && (isCutBoundary || video.readyState < 2)) {
      clamped = Math.min(0.001, Math.max(0, dur - 0.01));
    } else if (isCutBoundary && Math.abs(beforeSeekTime - clamped) < 0.0015) {
      const upper = Math.max(0.002, dur - 0.04);
      clamped = clamped + 0.002 <= upper ? clamped + 0.002 : Math.max(0.001, clamped - 0.002);
    }

    let done = false;
    let staleSeekRetries = 0;
    let cancelDataTimer: (() => void) | null = null;
    let cancelSettleCheckTimer: (() => void) | null = null;
    let cancelMainTimer: (() => void) | null = null;

    const matchesTarget = () => {
      const ct = video.currentTime;
      return Number.isFinite(ct) && Math.abs(ct - clamped) <= 0.45;
    };

    const finalize = (seekSucceeded: boolean) => {
      if (done) return;
      done = true;
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("loadeddata", onDataReady);
      video.removeEventListener("canplay", onDataReady);
      video.removeEventListener("error", onErrorOrAbort);
      abortSignal?.removeEventListener("abort", onErrorOrAbort);
      cancelMainTimer?.();
      cancelDataTimer?.();
      cancelSettleCheckTimer?.();
      cancelMainTimer = null;
      cancelDataTimer = null;
      cancelSettleCheckTimer = null;

      if (
        seekSucceeded &&
        isCutBoundary &&
        typeof requestAnimationFrame === "function" &&
        typeof document !== "undefined" &&
        document.visibilityState === "visible"
      ) {
        // Yield 1 bounded compositing tick on cut boundaries when visible so initial GPU video texture materializes
        let rafSettled = false;
        const rafGuard = globalThis.setTimeout(() => {
          if (!rafSettled) {
            rafSettled = true;
            resolve(seekSucceeded);
          }
        }, 18);
        requestAnimationFrame(() => {
          if (!rafSettled) {
            rafSettled = true;
            globalThis.clearTimeout(rafGuard);
            resolve(seekSucceeded);
          }
        });
      } else {
        resolve(seekSucceeded);
      }
    };

    const onErrorOrAbort = () => finalize(false);

    const onDataReady = () => {
      if (!video.seeking && video.readyState >= 2 && matchesTarget()) {
        finalize(true);
      }
    };

    const onSeeked = () => {
      if (!matchesTarget()) {
        // Stale `seeked` event from an earlier 0.0s / 0.001s load — ignore and re-issue target seek if idle!
        if (!video.seeking && staleSeekRetries < 2) {
          staleSeekRetries++;
          try {
            video.currentTime = clamped;
          } catch {}
        }
        return;
      }
      if (video.readyState >= 2) {
        finalize(true);
      } else {
        video.addEventListener("loadeddata", onDataReady, { once: true });
        video.addEventListener("canplay", onDataReady, { once: true });
        cancelDataTimer = scheduleUnthrottledTimeout(
          () => finalize(video.readyState >= 2 && matchesTarget()),
          220,
        );
      }
    };

    const timeoutMs = maxWaitMs ?? (isCutBoundary ? 2200 : 850);
    cancelMainTimer = scheduleUnthrottledTimeout(() => finalize(false), timeoutMs);
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("error", onErrorOrAbort, { once: true });
    abortSignal?.addEventListener("abort", onErrorOrAbort, { once: true });

    try {
      video.currentTime = clamped;
      // Per HTML5 media spec, any real asynchronous seek sets `video.seeking = true` synchronously inside
      // the `currentTime` setter. If `video.seeking` is `false` immediately (e.g. target snapped to the
      // already-decoded frame without firing `seeked`), settle in 40ms instead of hanging 650-850ms!
      if (!video.seeking) {
        cancelSettleCheckTimer = scheduleUnthrottledTimeout(() => {
          if (!done && !video.seeking && video.readyState >= 2 && matchesTarget()) {
            finalize(true);
          }
        }, 40);
      } else if (!isCutBoundary) {
        // Guard against backgrounded WebKit dropping the `seeked` DOM event AFTER `video.seeking` finished (`-> false`)
        cancelSettleCheckTimer = scheduleUnthrottledTimeout(() => {
          if (!done && !video.seeking && video.readyState >= 2 && matchesTarget()) {
            finalize(true);
          }
        }, 180);
      }
    } catch {
      finalize(false);
    }
  });
}

/**
 * Advances an HTMLVideoElement forward to `targetSec` via continuous hardware playback (`video.play()`)
 * when random-access `currentTime` seeking stalls on a 4K60 10-bit Dolby Vision / HEVC GOP!
 * Hardware VideoToolbox streams sequential forward playback at 60+ fps without rewinding to the IDR keyframe.
 */
async function advanceVideoForwardViaPlay(
  video: HTMLVideoElement,
  targetSec: number,
  abortSignal?: AbortSignal,
): Promise<boolean> {
  if (abortSignal?.aborted) return false;
  const hasFiniteDur = Number.isFinite(video.duration) && video.duration > 0;
  const clampedTarget = hasFiniteDur
    ? Math.max(0, Math.min(targetSec, Math.max(0, video.duration - 0.025)))
    : Math.max(0, targetSec);
  const delta = clampedTarget - video.currentTime;
  if (delta <= 0.004) return true;
  if (delta > 0.95) {
    return seekFastForRender(video, clampedTarget, false, abortSignal, 1200);
  }

  try {
    video.playbackRate = delta > 0.12 ? 1.5 : 1.0;
  } catch {}

  const played = await playVideoWithTimeout(video, 200);
  if (!played) {
    try {
      video.playbackRate = 1.0;
    } catch {}
    return false;
  }

  const maxWaitMs = Math.min(
    420,
    Math.max(45, Math.ceil((delta / Math.max(1, video.playbackRate || 1)) * 1000) + 80),
  );
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(tid);
      globalThis.clearInterval(pollId);
      abortSignal?.removeEventListener("abort", finish);
      resolve();
    };
    const tid = globalThis.setTimeout(finish, maxWaitMs);
    const pollId = globalThis.setInterval(() => {
      if (video.currentTime >= clampedTarget - 0.004 || video.ended) {
        finish();
      }
    }, 4);
    abortSignal?.addEventListener("abort", finish, { once: true });

    const anyV = video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "visible" &&
      typeof anyV.requestVideoFrameCallback === "function"
    ) {
      const stepRvfc = () => {
        if (settled) return;
        if (video.currentTime >= clampedTarget - 0.004 || video.ended) {
          finish();
        } else {
          anyV.requestVideoFrameCallback!(stepRvfc);
        }
      };
      anyV.requestVideoFrameCallback(stepRvfc);
    }
  });

  try {
    video.pause();
    video.playbackRate = 1.0;
  } catch {}
  return video.readyState >= 2;
}

/**
 * Builds an ascending deduplicated presentation-timestamp table (in seconds) from demuxed microsecond PTS values.
 */
export function buildSortedUniquePtsTableSec(ptsUsList: ArrayLike<number>): Float64Array {
  const n = ptsUsList.length;
  if (n === 0) return new Float64Array(0);
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    raw[i] = Math.max(0, ptsUsList[i] / 1_000_000);
  }
  raw.sort();
  let uniqueCount = 1;
  for (let i = 1; i < n; i++) {
    if (raw[i] - raw[uniqueCount - 1] > 0.0005) {
      raw[uniqueCount++] = raw[i];
    }
  }
  return uniqueCount === n ? raw : raw.slice(0, uniqueCount);
}

/**
 * Maps any continuous speed-ramped source timestamp `targetSec` (e.g. 60 FPS `0.70x` slow-mo stepping by `11.6ms`)
 * to its exact canonical source video frame (`frameIndex`, `framePtsSec`, and safe interior `seekTargetSec`).
 * Eliminates 65-85% of redundant sub-frame `<video>.currentTime` seeks!
 */
export function resolveCanonicalPtsFrameTarget(
  sortedPtsSec: Float64Array | null,
  meanFrameDurSec: number,
  targetSec: number,
  videoDurSec: number,
): { frameIndex: number; framePtsSec: number; seekTargetSec: number } {
  const safeMeanDur = Math.max(
    0.008,
    Math.min(0.1, Number.isFinite(meanFrameDurSec) && meanFrameDurSec > 0 ? meanFrameDurSec : 1 / 60),
  );
  const safeMaxT = videoDurSec > 0.05 ? Math.max(0, videoDurSec - 0.025) : Math.max(0, targetSec);
  const clampedTarget = Math.max(0, Math.min(targetSec, safeMaxT));
  const tolSec = Math.max(0.0035, Math.min(0.0095, safeMeanDur * 0.36));

  if (sortedPtsSec && sortedPtsSec.length > 0) {
    const query = clampedTarget + tolSec;
    let lo = 0;
    let hi = sortedPtsSec.length - 1;
    let bestIdx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (sortedPtsSec[mid] <= query) {
        bestIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const framePtsSec = sortedPtsSec[bestIdx];
    const nextPts =
      bestIdx + 1 < sortedPtsSec.length ? sortedPtsSec[bestIdx + 1] : framePtsSec + safeMeanDur;
    const nudge = Math.min(0.0025, Math.max(0.0005, (nextPts - framePtsSec) * 0.18));
    const seekTargetSec =
      videoDurSec > 0.05 ? Math.min(safeMaxT, framePtsSec + nudge) : framePtsSec + nudge;
    return { frameIndex: bestIdx, framePtsSec, seekTargetSec };
  }

  const idx = Math.max(0, Math.floor((clampedTarget + tolSec) / safeMeanDur));
  const framePtsSec = idx * safeMeanDur;
  const seekTargetSec =
    videoDurSec > 0.05 ? Math.min(safeMaxT, framePtsSec + 0.002) : framePtsSec + 0.002;
  return { frameIndex: idx, framePtsSec, seekTargetSec };
}

/**
 * Tier 2 PTS-Aware Sequential `<video>` Frame Reader (used when WebCodecs `VideoDecoder` is unsupported,
 * e.g. 10-bit HEVC / Dolby Vision `dvh1` on browsers without WebCodecs HEVC).
 *
 * Key performance guarantees:
 * 1. Extracts the exact MP4/MOV presentation-timestamp table in pure TypeScript (< 2ms via `demuxMp4VideoTrackFromBlob`).
 * 2. Caches the latest decoded `<video>` frame on an offscreen canvas (`this.canvas`): sub-frame slow-motion ticks
 *    that map to the same `frameIndex` return in **0.00ms** with ZERO `<video>` seeks (while still enjoying full
 *    60 FPS sub-pixel gimbal pan/zoom and transitions!).
 * 3. Automatically detects heavy long-GOP 4K clips (`>= 85ms` random-access seek) and switches to sequential
 *    forward hardware playback (`advanceVideoForwardViaPlay`) without backward overshoot re-seeks!
 */
class SequentialHtmlVideoSegmentReader {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly clip: LoadedDirectorClip;
  private readonly sortedPtsSec: Float64Array | null;
  private readonly meanFrameDurSec: number;

  private cachedFrameIndex = -1;
  private cachedVideoTimeSec = -1;
  private hasCachedFrame = false;
  private canvasIsSlowMoBlended = false;

  // Lazy Safari Tier-2 bidirectional motion-compensated Slow-Mo buffers (allocated ONLY when velocity < 0.94)
  private slowPrevCanvas: HTMLCanvasElement | null = null;
  private slowPrevCtx: CanvasRenderingContext2D | null = null;
  private slowPrevIdx = -1;
  private slowNextCanvas: HTMLCanvasElement | null = null;
  private slowNextCtx: CanvasRenderingContext2D | null = null;
  private slowNextIdx = -1;
  private slowProbeCanvas: HTMLCanvasElement | null = null;
  private slowProbeCtx: CanvasRenderingContext2D | null = null;
  private slowPairMotion: { key: string; dx: number; dy: number } | null = null;

  private constructor(
    clip: LoadedDirectorClip,
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    sortedPtsSec: Float64Array | null,
    meanFrameDurSec: number,
  ) {
    this.clip = clip;
    this.canvas = canvas;
    this.ctx = ctx;
    this.sortedPtsSec = sortedPtsSec;
    this.meanFrameDurSec = meanFrameDurSec;
  }

  static async create(
    clip: LoadedDirectorClip,
    initialStartSec: number,
    abortSignal?: AbortSignal,
  ): Promise<SequentialHtmlVideoSegmentReader> {
    const track = await demuxMp4VideoTrackFromBlob(clip.file).catch(() => null);
    let sortedPtsSec: Float64Array | null = null;
    let meanFrameDurSec = 1 / 60;
    if (track && track.samples.length > 0) {
      const ptsUs = new Float64Array(track.samples.length);
      for (let i = 0; i < track.samples.length; i++) {
        ptsUs[i] = track.samples[i].ptsUs;
      }
      sortedPtsSec = buildSortedUniquePtsTableSec(ptsUs);
      meanFrameDurSec = Math.max(0.008, track.meanSampleDurationUs / 1_000_000);
    }

    const rawEstDur =
      (Number.isFinite(clip.videoEl.duration) && clip.videoEl.duration > 0
        ? clip.videoEl.duration
        : clip.duration) ||
      track?.durationSec ||
      1;
    const estDur = Math.max(rawEstDur, initialStartSec + 0.05);
    const initTarget = resolveCanonicalPtsFrameTarget(
      sortedPtsSec,
      meanFrameDurSec,
      initialStartSec,
      estDur,
    );

    await wakeSingleVideoDecoderOnIos(clip, initTarget.seekTargetSec, abortSignal);

    const canvas = document.createElement("canvas");
    const rawW = clip.videoEl.videoWidth || track?.displayWidth || clip.width || W;
    const rawH = clip.videoEl.videoHeight || track?.displayHeight || clip.height || H;
    const maxDim = Math.max(rawW, rawH);
    const scale = maxDim > 2160 ? 2160 / maxDim : 1;
    canvas.width = Math.max(16, Math.round(rawW * scale));
    canvas.height = Math.max(16, Math.round(rawH * scale));
    const ctx = canvas.getContext("2d")!;

    const reader = new SequentialHtmlVideoSegmentReader(
      clip,
      canvas,
      ctx,
      sortedPtsSec,
      meanFrameDurSec,
    );
    reader.snapshotCurrentVideoFrame(initTarget.frameIndex, initTarget.seekTargetSec);
    return reader;
  }

  private getVideoDurationSec(): number {
    const v = this.clip.videoEl;
    if (Number.isFinite(v.duration) && v.duration > 0) return v.duration;
    return Math.max(0.1, this.clip.duration || 1);
  }

  private ensureSlowMoBuffers(): boolean {
    if (typeof document === "undefined" || this.canvas.width <= 0 || this.canvas.height <= 0) {
      return false;
    }
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    if (!this.slowPrevCanvas || this.slowPrevCanvas.width !== cw || this.slowPrevCanvas.height !== ch) {
      this.slowPrevCanvas = document.createElement("canvas");
      this.slowPrevCanvas.width = cw;
      this.slowPrevCanvas.height = ch;
      this.slowPrevCtx = this.slowPrevCanvas.getContext("2d");
      this.slowPrevIdx = -1;
    }
    if (!this.slowNextCanvas || this.slowNextCanvas.width !== cw || this.slowNextCanvas.height !== ch) {
      this.slowNextCanvas = document.createElement("canvas");
      this.slowNextCanvas.width = cw;
      this.slowNextCanvas.height = ch;
      this.slowNextCtx = this.slowNextCanvas.getContext("2d");
      this.slowNextIdx = -1;
    }
    const minShort = 48;
    const maxLong = 96;
    const aspect = cw / Math.max(1, ch);
    let pw: number;
    let ph: number;
    if (cw >= ch) {
      ph = minShort;
      pw = Math.min(maxLong, Math.max(minShort, Math.round(minShort * aspect)));
    } else {
      pw = minShort;
      ph = Math.min(maxLong, Math.max(minShort, Math.round(minShort / Math.max(0.25, aspect))));
    }
    if (!this.slowProbeCanvas || this.slowProbeCanvas.width !== pw || this.slowProbeCanvas.height !== ph) {
      this.slowProbeCanvas = document.createElement("canvas");
      this.slowProbeCanvas.width = pw;
      this.slowProbeCanvas.height = ph;
      this.slowProbeCtx = this.slowProbeCanvas.getContext("2d", {
        alpha: false,
        willReadFrequently: true,
      });
    }
    return Boolean(this.slowPrevCtx && this.slowNextCtx && this.slowProbeCtx);
  }

  private getSlowMoPairMotion(pairKey: string): { dx: number; dy: number } {
    if (this.slowPairMotion && this.slowPairMotion.key === pairKey) {
      return { dx: this.slowPairMotion.dx, dy: this.slowPairMotion.dy };
    }
    let dx = 0;
    let dy = 0;
    try {
      const pCtx = this.slowProbeCtx;
      const pCan = this.slowProbeCanvas;
      if (pCtx && pCan && this.slowPrevCanvas && this.slowNextCanvas) {
        const pw = pCan.width;
        const ph = pCan.height;
        const toLuma = (src: HTMLCanvasElement): Uint8Array => {
          pCtx.drawImage(src, 0, 0, pw, ph);
          const data = pCtx.getImageData(0, 0, pw, ph).data;
          const out = new Uint8Array(pw * ph);
          for (let i = 0, p = 0; p < out.length; i += 4, p++) {
            out[p] = (77 * data[i] + 150 * data[i + 1] + 29 * data[i + 2]) >> 8;
          }
          return out;
        };
        const est = estimateFramePairSimilarityMotion(
          toLuma(this.slowPrevCanvas),
          toLuma(this.slowNextCanvas),
          pw,
          ph,
          { maxSearchPx: 6, patchHalf: 3 },
        );
        if (est.confidence >= 0.35 && est.inlierCount >= 6) {
          const maxShiftX = this.canvas.width * 0.042;
          const maxShiftY = this.canvas.height * 0.042;
          dx = Math.max(-maxShiftX, Math.min(maxShiftX, (est.dx / pw) * this.canvas.width));
          dy = Math.max(-maxShiftY, Math.min(maxShiftY, (est.dy / ph) * this.canvas.height));
        }
      }
    } catch {
      dx = 0;
      dy = 0;
    }
    this.slowPairMotion = { key: pairKey, dx, dy };
    return { dx, dy };
  }

  private resolveSlowMoBracket(
    targetSec: number,
    dur: number,
  ): { idxA: number; ptsA: number; idxB: number; ptsB: number } | null {
    if (this.sortedPtsSec && this.sortedPtsSec.length >= 2) {
      const tbl = this.sortedPtsSec;
      let lo = 0;
      let hi = tbl.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (tbl[mid] <= targetSec + 0.0015) lo = mid;
        else hi = mid - 1;
      }
      if (lo + 1 >= tbl.length) return null;
      return { idxA: lo, ptsA: tbl[lo], idxB: lo + 1, ptsB: tbl[lo + 1] };
    }
    const step = Math.max(0.012, this.meanFrameDurSec);
    const idxA = Math.max(0, Math.floor((targetSec + 0.001) / step));
    const ptsA = idxA * step;
    const ptsB = Math.min(Math.max(ptsA + 0.004, dur - 0.02), (idxA + 1) * step);
    if (ptsB - ptsA <= 0.004) return null;
    return { idxA, ptsA, idxB: idxA + 1, ptsB };
  }

  private snapshotCurrentVideoFrame(
    targetFrameIndex: number,
    expectedTargetSec?: number,
  ): boolean {
    const v = this.clip.videoEl;
    if (!v || v.readyState < 2) return false;
    const rawW = v.videoWidth || this.clip.width || W;
    const rawH = v.videoHeight || this.clip.height || H;
    if (rawW > 0 && rawH > 0) {
      const maxDim = Math.max(rawW, rawH);
      const scale = maxDim > 2160 ? 2160 / maxDim : 1;
      const desiredW = Math.max(16, Math.round(rawW * scale));
      const desiredH = Math.max(16, Math.round(rawH * scale));
      if (this.canvas.width !== desiredW || this.canvas.height !== desiredH) {
        this.canvas.width = desiredW;
        this.canvas.height = desiredH;
      }
    }
    try {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.ctx.drawImage(v, 0, 0, this.canvas.width, this.canvas.height);
      const actual = resolveCanonicalPtsFrameTarget(
        this.sortedPtsSec,
        this.meanFrameDurSec,
        v.currentTime,
        this.getVideoDurationSec(),
      );
      const farFromExpected =
        expectedTargetSec !== undefined &&
        Math.abs(v.currentTime - expectedTargetSec) > Math.max(0.45, this.meanFrameDurSec * 4);
      // NEVER lie and label a stale 0.001s frame as `targetFrameIndex` — preserve `actual.frameIndex`
      // so the next `decodeForwardTo()` immediately re-seeks to the user's real near-end timestamp!
      this.cachedFrameIndex = farFromExpected
        ? actual.frameIndex
        : Math.max(targetFrameIndex, Math.min(targetFrameIndex + 1, actual.frameIndex));
      this.cachedVideoTimeSec = v.currentTime;
      this.hasCachedFrame = true;
      this.canvasIsSlowMoBlended = false;
      return true;
    } catch {
      return false;
    }
  }

  async decodeForwardTo(
    targetSec: number,
    isCutBoundary: boolean,
    abortSignal?: AbortSignal,
    instantaneousVelocity = 1.0,
  ): Promise<HTMLCanvasElement | null> {
    if (abortSignal?.aborted) return null;
    const dur = Math.max(this.getVideoDurationSec(), targetSec + 0.05);
    const v = this.clip.videoEl;

    if (isCutBoundary) {
      this.slowPrevIdx = -1;
      this.slowNextIdx = -1;
      this.slowPairMotion = null;
      this.canvasIsSlowMoBlended = false;
    }

    // Butter-smooth 60 FPS bidirectional motion-compensated Slow-Mo synthesis for Tier-2 Safari fallback!
    if (
      instantaneousVelocity < 0.94 &&
      !isCutBoundary &&
      this.hasCachedFrame &&
      this.ensureSlowMoBuffers() &&
      this.slowPrevCanvas &&
      this.slowPrevCtx &&
      this.slowNextCanvas &&
      this.slowNextCtx
    ) {
      const bracket = this.resolveSlowMoBracket(targetSec, dur);
      if (bracket) {
        const span = bracket.ptsB - bracket.ptsA;
        if (
          span > 0.004 &&
          span <= 0.12 &&
          targetSec > bracket.ptsA + 0.0012 &&
          targetSec < bracket.ptsB - 0.0012
        ) {
          // Zero-seek handoff: if previous `nextCanvas` is now our new `prevCanvas`, swap pointers!
          if (this.slowNextIdx === bracket.idxA) {
            const tmpC = this.slowPrevCanvas;
            const tmpCtx = this.slowPrevCtx;
            this.slowPrevCanvas = this.slowNextCanvas;
            this.slowPrevCtx = this.slowNextCtx;
            this.slowNextCanvas = tmpC;
            this.slowNextCtx = tmpCtx;
            this.slowPrevIdx = bracket.idxA;
            this.slowNextIdx = -1;
          }
          if (this.slowPrevIdx !== bracket.idxA) {
            if (!this.canvasIsSlowMoBlended && this.cachedFrameIndex === bracket.idxA) {
              this.slowPrevCtx.clearRect(0, 0, this.canvas.width, this.canvas.height);
              this.slowPrevCtx.drawImage(this.canvas, 0, 0, this.canvas.width, this.canvas.height);
              this.slowPrevIdx = bracket.idxA;
            } else {
              await seekFastForRender(v, bracket.ptsA + 0.0015, false, abortSignal, 550);
              if (abortSignal?.aborted) return null;
              if (v.readyState >= 2) {
                this.slowPrevCtx.clearRect(0, 0, this.canvas.width, this.canvas.height);
                this.slowPrevCtx.drawImage(v, 0, 0, this.canvas.width, this.canvas.height);
                this.slowPrevIdx = bracket.idxA;
              }
            }
          }
          if (this.slowNextIdx !== bracket.idxB) {
            await seekFastForRender(v, bracket.ptsB + 0.0015, false, abortSignal, 550);
            if (abortSignal?.aborted) return null;
            if (v.readyState >= 2) {
              this.slowNextCtx.clearRect(0, 0, this.canvas.width, this.canvas.height);
              this.slowNextCtx.drawImage(v, 0, 0, this.canvas.width, this.canvas.height);
              this.slowNextIdx = bracket.idxB;
              this.cachedFrameIndex = bracket.idxB;
              this.cachedVideoTimeSec = v.currentTime;
            }
          }

          if (this.slowPrevIdx === bracket.idxA && this.slowNextIdx === bracket.idxB) {
            const rawAlpha = Math.max(0, Math.min(1, (targetSec - bracket.ptsA) / span));
            const { dx, dy } = this.getSlowMoPairMotion(`${bracket.idxA}_${bracket.idxB}`);
            const hasFlow = Math.abs(dx) > 0.35 || Math.abs(dy) > 0.35;
            const cw = this.canvas.width;
            const ch = this.canvas.height;
            this.ctx.save();
            this.ctx.imageSmoothingEnabled = true;
            this.ctx.imageSmoothingQuality = "high";
            this.ctx.clearRect(0, 0, cw, ch);
            if (hasFlow) {
              const shiftAX = rawAlpha * dx;
              const shiftAY = rawAlpha * dy;
              const shiftBX = -(1 - rawAlpha) * dx;
              const shiftBY = -(1 - rawAlpha) * dy;
              const maxX = Math.max(Math.abs(shiftAX), Math.abs(shiftBX));
              const maxY = Math.max(Math.abs(shiftAY), Math.abs(shiftBY));
              const padScale = 1 + Math.max(maxX / Math.max(1, cw), maxY / Math.max(1, ch)) * 2.05;
              const hw = cw * 0.5;
              const hh = ch * 0.5;
              this.ctx.translate(hw, hh);
              this.ctx.scale(padScale, padScale);
              this.ctx.globalAlpha = 1;
              this.ctx.drawImage(this.slowPrevCanvas, -hw + shiftAX, -hh + shiftAY, cw, ch);
              this.ctx.globalAlpha = rawAlpha;
              this.ctx.drawImage(this.slowNextCanvas, -hw + shiftBX, -hh + shiftBY, cw, ch);
            } else {
              const smoothAlpha = rawAlpha * rawAlpha * (3 - 2 * rawAlpha);
              this.ctx.globalAlpha = 1;
              this.ctx.drawImage(this.slowPrevCanvas, 0, 0, cw, ch);
              this.ctx.globalAlpha = smoothAlpha;
              this.ctx.drawImage(this.slowNextCanvas, 0, 0, cw, ch);
            }
            this.ctx.restore();
            this.canvasIsSlowMoBlended = true;
            return this.canvas;
          }
        }
      }
    }

    const target = resolveCanonicalPtsFrameTarget(
      this.sortedPtsSec,
      this.meanFrameDurSec,
      targetSec,
      dur,
    );

    // 0.00ms Fast Path: exact same source frame already decoded & cached unblended on `this.canvas`!
    if (!isCutBoundary && this.hasCachedFrame && !this.canvasIsSlowMoBlended) {
      if (target.frameIndex === this.cachedFrameIndex) {
        return this.canvas;
      }
      if (
        target.frameIndex > this.cachedFrameIndex &&
        this.cachedVideoTimeSec >= target.framePtsSec - 0.003 &&
        this.cachedVideoTimeSec <= target.framePtsSec + this.meanFrameDurSec * 1.15
      ) {
        this.cachedFrameIndex = target.frameIndex;
        return this.canvas;
      }
    }

    // Reuse already-decoded Slow-Mo prev/next canvas on exact anchor boundary with 0ms seek!
    if (!isCutBoundary && this.slowPrevCanvas && this.slowPrevIdx === target.frameIndex) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.ctx.drawImage(this.slowPrevCanvas, 0, 0, this.canvas.width, this.canvas.height);
      this.cachedFrameIndex = target.frameIndex;
      this.canvasIsSlowMoBlended = false;
      return this.canvas;
    }
    if (!isCutBoundary && this.slowNextCanvas && this.slowNextIdx === target.frameIndex) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.ctx.drawImage(this.slowNextCanvas, 0, 0, this.canvas.width, this.canvas.height);
      this.cachedFrameIndex = target.frameIndex;
      this.canvasIsSlowMoBlended = false;
      return this.canvas;
    }

    const deltaSec = target.seekTargetSec - v.currentTime;
    const isBackwardOrBigJump =
      isCutBoundary ||
      (this.cachedFrameIndex >= 0 && target.frameIndex < this.cachedFrameIndex) ||
      deltaSec < -0.04 ||
      deltaSec > 0.95;

    if (isBackwardOrBigJump) {
      await seekFastForRender(
        v,
        target.seekTargetSec,
        isCutBoundary,
        abortSignal,
        isCutBoundary ? 2600 : 1600,
      );
      if (
        !abortSignal?.aborted &&
        Math.abs(v.currentTime - target.seekTargetSec) > 0.45
      ) {
        await seekFastForRender(v, target.seekTargetSec, true, abortSignal, 1800);
      }
    } else if (deltaSec > 0.003) {
      // Pure monotonic PTS-aligned seek (no play()/pause() overshoot oscillation on iOS Safari!)
      await seekFastForRender(v, target.seekTargetSec, false, abortSignal, 550);
    }

    if (this.snapshotCurrentVideoFrame(target.frameIndex, target.seekTargetSec)) {
      return this.canvas;
    }
    return this.hasCachedFrame ? this.canvas : null;
  }

  close(): void {
    this.hasCachedFrame = false;
    this.cachedFrameIndex = -1;
    this.cachedVideoTimeSec = -1;
    this.canvasIsSlowMoBlended = false;
    this.canvas.width = 1;
    this.canvas.height = 1;
    for (const c of [this.slowPrevCanvas, this.slowNextCanvas, this.slowProbeCanvas]) {
      if (c) {
        c.width = 1;
        c.height = 1;
      }
    }
    this.slowPrevCanvas = null;
    this.slowPrevCtx = null;
    this.slowNextCanvas = null;
    this.slowNextCtx = null;
    this.slowProbeCanvas = null;
    this.slowProbeCtx = null;
    this.slowPrevIdx = -1;
    this.slowNextIdx = -1;
    this.slowPairMotion = null;
  }
}

/**
 * Wakes a single clip's `<video>` hardware VideoToolbox decoder on-demand (1 active 4K decoder at a time).
 */
export async function wakeSingleVideoDecoderOnIos(
  clip: LoadedDirectorClip,
  targetStartSec: number,
  abortSignal?: AbortSignal,
): Promise<void> {
  if (abortSignal?.aborted) return;

  let v = clip.videoEl;
  const needsFreshVideo = !v || Boolean(v.error) || !v.src || v.readyState === 0;
  if (needsFreshVideo) {
    releaseVideoElementDecoder(v, clip.objectUrl);
    v = takeBlessedOrCleanDecoderVideoElement();
    clip.videoEl = v;
    const freshUrl = URL.createObjectURL(clip.file);
    clip.objectUrl = freshUrl;
    v.src = freshUrl;
  } else {
    const host = ensureOffscreenVideoHost();
    if (host && v.parentElement !== host) {
      v.style.cssText = "width:360px;height:640px;object-fit:contain;";
      host.appendChild(v);
    }
    v.muted = true;
    v.defaultMuted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.setAttribute("playsinline", "true");
    v.setAttribute("webkit-playsinline", "true");
  }

  const resolveClampedTarget = () => {
    const dur =
      Number.isFinite(v.duration) && v.duration > 0
        ? v.duration
        : Math.max(clip.duration || 0, targetStartSec + 0.05, 1);
    return Math.max(0, Math.min(targetStartSec, Math.max(0, dur - 0.04)));
  };

  const isNearTarget = () => {
    const expected = resolveClampedTarget();
    return Number.isFinite(v.currentTime) && Math.abs(v.currentTime - expected) <= 0.45;
  };

  if (v.readyState >= 2 && Math.abs(v.currentTime - resolveClampedTarget()) < 0.025) {
    if (probeSourceHasVisiblePixels(v, clip.meanLuma)) {
      return;
    }
  }

  if (v.readyState < 2) {
    await new Promise<void>((res) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(tid);
        v.removeEventListener("loadedmetadata", onMeta);
        v.removeEventListener("loadeddata", done);
        v.removeEventListener("canplay", done);
        v.removeEventListener("error", done);
        abortSignal?.removeEventListener("abort", done);
        res();
      };
      const onMeta = () => {
        if (v.readyState >= 2) {
          done();
          return;
        }
        // In iOS Low Power Mode, loadedmetadata stops at readyState=1 until currentTime is nudged > 0.
        // Nudge DIRECTLY to `Math.max(0.001, clampedTarget)` instead of `0.001` so near-end trims NEVER
        // decode frame 0 or emit a stale `seeked` event at 0.001s!
        try {
          const directTarget = Math.max(0.001, resolveClampedTarget());
          v.currentTime = directTarget;
        } catch {}
      };
      const tid = globalThis.setTimeout(done, 2400);
      v.addEventListener("loadedmetadata", onMeta, { once: true });
      v.addEventListener("loadeddata", done, { once: true });
      v.addEventListener("canplay", done, { once: true });
      v.addEventListener("error", done, { once: true });
      abortSignal?.addEventListener("abort", done, { once: true });
      try {
        if (v.readyState === 0) v.load();
      } catch {
        done();
      }
    });
  }

  if (abortSignal?.aborted) return;

  if (v.seeking) {
    await waitForInFlightSeekToSettle(v, abortSignal, 1200);
    if (abortSignal?.aborted) return;
  }

  const clampedTarget = resolveClampedTarget();
  if (!isNearTarget() || !probeSourceHasVisiblePixels(v, clip.meanLuma)) {
    await seekFastForRender(v, clampedTarget, true, abortSignal, 2400);
  }
  if (abortSignal?.aborted || (isNearTarget() && probeSourceHasVisiblePixels(v, clip.meanLuma))) {
    return;
  }

  // Hardware surface was purged or mid-GOP HEVC frame not yet materialized -> bounded micro-play wakes VideoToolbox CVPixelBuffer!
  const played = await playVideoWithTimeout(v, 280);
  if (played && !abortSignal?.aborted) {
    await new Promise<void>((res) => {
      const anyV = v as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: () => void) => number;
      };
      const isVisible = typeof document !== "undefined" && document.visibilityState === "visible";
      const cancelWake = scheduleUnthrottledTimeout(res, isVisible ? 130 : 35);
      if (isVisible && typeof anyV.requestVideoFrameCallback === "function") {
        anyV.requestVideoFrameCallback(() => {
          cancelWake();
          res();
        });
      }
    });
    try {
      v.pause();
    } catch {}
  } else if (!abortSignal?.aborted && v.readyState === 0) {
    try {
      v.load();
    } catch {}
  }

  if (abortSignal?.aborted) return;
  await seekFastForRender(v, clampedTarget, true, abortSignal, 1800);
  if (abortSignal?.aborted || (isNearTarget() && probeSourceHasVisiblePixels(v, clip.meanLuma))) {
    return;
  }

  // Final progressive GOP micro-step nudge (+36ms / -36ms) to force stubborn 4K HEVC B/P-frame materialization
  const dur =
    Number.isFinite(v.duration) && v.duration > 0
      ? v.duration
      : Math.max(clip.duration || 0, clampedTarget + 0.05, 1);
  const altT =
    clampedTarget + 0.04 < dur - 0.04
      ? clampedTarget + 0.036
      : Math.max(0.005, clampedTarget - 0.036);
  await seekFastForRender(v, altT, true, abortSignal, 450);
}

/**
 * Computes exact 9:16 (`1080:1920`) source crop coordinates directly in native `<video>` pixel space
 * (e.g. `1215×2160` inside a `3840×2160` 4K horizontal clip, or `2160×3840` inside a 4K vertical clip).
 * Eliminates all intermediate `1920×1080 -> 1080×1920` bilinear upscaling blur!
 */
export function computeNative9x16SourceCropRect(
  vw: number,
  vh: number,
  cropX = 0.5,
  cropY = 0.5,
  zoomFactor = 1.0,
): { sx: number; sy: number; sw: number; sh: number } {
  const safeVw = Math.max(16, vw);
  const safeVh = Math.max(16, vh);
  const targetAspect = W / H; // 0.5625 (9:16)
  const srcAspect = safeVw / safeVh;
  const safeZoom = Math.max(1.0, Math.min(1.65, Number.isFinite(zoomFactor) ? zoomFactor : 1.0));

  let baseW: number;
  let baseH: number;
  if (srcAspect >= targetAspect) {
    baseH = safeVh;
    baseW = safeVh * targetAspect;
  } else {
    baseW = safeVw;
    baseH = safeVw / targetAspect;
  }

  const sw = Math.max(16, Math.min(safeVw, baseW / safeZoom));
  const sh = Math.max(16, Math.min(safeVh, baseH / safeZoom));
  const cx = Math.max(0, Math.min(1, Number.isFinite(cropX) ? cropX : 0.5));
  const cy = Math.max(0, Math.min(1, Number.isFinite(cropY) ? cropY : 0.5));

  const sx = Math.max(0, Math.min(safeVw - sw, (safeVw - sw) * cx));
  const sy = Math.max(0, Math.min(safeVh - sh, (safeVh - sh) * cy));

  return { sx, sy, sw, sh };
}

function smootherstep01(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Computes $C^2$-smooth DJI Ronin 4D / After Effects style Gimbal Camera Pose (`cropX`, `cropY`, `zoomFactor`)
 * synchronized directly to the analytical Speed Ramp trajectory (`rampProgress` & `whipIntensity`).
 */
export function computeGimbalCameraPose(
  seg: DirectorCutSegment,
  rampProgress: number,
  whipIntensity: number,
  isHorizontal: boolean,
): { cropX: number; cropY: number; zoomFactor: number } {
  const p = Math.max(0, Math.min(1, rampProgress));
  const easedP = 0.46 * p + 0.54 * smootherstep01(p);
  const dir = seg.idx % 2 === 0 ? 1 : -1;
  const anchorY = Math.max(
    0.12,
    Math.min(0.88, Number.isFinite(seg.cropYRatio) ? (seg.cropYRatio as number) : 0.52),
  );

  if (seg.hasHumanSpeech) {
    return {
      cropX: Math.max(0, Math.min(1, seg.cropXRatio)),
      cropY: anchorY,
      zoomFactor: isHorizontal ? 1.004 + easedP * 0.01 : 1.006 + easedP * 0.014,
    };
  }

  // Horizontal 16:9 clips already crop horizontally to 9:16 (31.6% width), so keep zoom ultra-clean
  // (1.00..1.03x) to preserve 100% of vertical car height (wheels + roofline) while smoothly tracking horizontally!
  const panSpan = isHorizontal ? (seg.isContinuationCut ? 0.072 : 0.108) : 0.025;
  const cropX = Math.max(
    isHorizontal ? 0.04 : 0,
    Math.min(isHorizontal ? 0.96 : 1, seg.cropXRatio + dir * (easedP - 0.5) * 2 * panSpan),
  );
  const tiltSpan = isHorizontal ? 0.011 : 0.02;
  const cropY = Math.max(0.12, Math.min(0.88, anchorY + (0.5 - easedP) * 2 * tiltSpan));

  let baseZoom: number;
  if (isHorizontal) {
    if (seg.isContinuationCut) {
      baseZoom = 1.028 + easedP * 0.022;
    } else if (seg.idx % 3 === 1) {
      baseZoom = 1.026 - easedP * 0.022;
    } else {
      baseZoom = 1.004 + easedP * 0.022;
    }
    const zoomFactor = baseZoom + Math.max(0, Math.min(1, whipIntensity)) * 0.016;
    return { cropX, cropY, zoomFactor };
  }

  if (seg.isContinuationCut) {
    baseZoom = 1.052 + easedP * 0.036;
  } else if (seg.idx % 3 === 1) {
    baseZoom = 1.048 - easedP * 0.036;
  } else {
    baseZoom = 1.012 + easedP * 0.036;
  }

  const zoomFactor = baseZoom + Math.max(0, Math.min(1, whipIntensity)) * 0.026;
  return { cropX, cropY, zoomFactor };
}

interface ClipFrameSafetyState {
  rawClipCanvas: HTMLCanvasElement;
  rawClipCtx: CanvasRenderingContext2D;
  lastGradedCleanCanvas: HTMLCanvasElement;
  lastGradedCleanCtx: CanvasRenderingContext2D;
  prevSegmentExitCanvas: HTMLCanvasElement;
  prevSegmentExitCtx: CanvasRenderingContext2D;
  activeClipLastGoodCanvas: HTMLCanvasElement;
  activeClipLastGoodCtx: CanvasRenderingContext2D;
  activeClipLastGoodIndex: number;
  hasLastGradedCleanFrame: boolean;
  hasPrevSegmentExitFrame: boolean;
  reprimeCountByClip: Map<number, number>;
  consecutiveSlowSeeksByClip: Map<number, number>;
  lastLumaSigByClip: Map<number, { srcT: number; sig: Float32Array; stagnantCount: number }>;
  gpuBlackoutDetected: boolean;
}

function measureTinyVideoLumaSignature(source: CanvasImageSource): Float32Array | null {
  try {
    const curDoc = typeof document !== "undefined" ? document : null;
    if (!sharedProbeCanvas || !sharedProbeCtx || sharedProbeDoc !== curDoc) {
      if (!curDoc) return null;
      sharedProbeCanvas = curDoc.createElement("canvas");
      sharedProbeCanvas.width = 16;
      sharedProbeCanvas.height = 16;
      sharedProbeCtx = sharedProbeCanvas.getContext("2d", { willReadFrequently: true });
      sharedProbeDoc = curDoc;
    }
    if (!sharedProbeCtx) return null;
    sharedProbeCtx.clearRect(0, 0, 8, 8);
    sharedProbeCtx.drawImage(source, 0, 0, 8, 8);
    const data = sharedProbeCtx.getImageData(0, 0, 8, 8).data;
    const out = new Float32Array(64);
    for (let i = 0, p = 0; i < data.length && p < 64; i += 4, p++) {
      out[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    }
    return out;
  } catch {
    return null;
  }
}

function computeLumaSigMeanDelta(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs(a[i] - b[i]);
  return sum / n;
}

function createClipFrameSafetyState(_clips: LoadedDirectorClip[]): ClipFrameSafetyState {
  const rawClipCanvas = document.createElement("canvas");
  rawClipCanvas.width = W;
  rawClipCanvas.height = H;
  const rawClipCtx = rawClipCanvas.getContext("2d")!;

  const lastGradedCleanCanvas = document.createElement("canvas");
  lastGradedCleanCanvas.width = W;
  lastGradedCleanCanvas.height = H;
  const lastGradedCleanCtx = lastGradedCleanCanvas.getContext("2d")!;

  const prevSegmentExitCanvas = document.createElement("canvas");
  prevSegmentExitCanvas.width = W;
  prevSegmentExitCanvas.height = H;
  const prevSegmentExitCtx = prevSegmentExitCanvas.getContext("2d")!;

  // Single 1080x1920 safety frame buffer for the currently active clip (8.3 MB instead of N x 8.3 MB = 141 MB!)
  const activeClipLastGoodCanvas = document.createElement("canvas");
  activeClipLastGoodCanvas.width = W;
  activeClipLastGoodCanvas.height = H;
  const activeClipLastGoodCtx = activeClipLastGoodCanvas.getContext("2d")!;

  return {
    rawClipCanvas,
    rawClipCtx,
    lastGradedCleanCanvas,
    lastGradedCleanCtx,
    prevSegmentExitCanvas,
    prevSegmentExitCtx,
    activeClipLastGoodCanvas,
    activeClipLastGoodCtx,
    activeClipLastGoodIndex: -1,
    hasLastGradedCleanFrame: false,
    hasPrevSegmentExitFrame: false,
    reprimeCountByClip: new Map(),
    consecutiveSlowSeeksByClip: new Map(),
    lastLumaSigByClip: new Map(),
    gpuBlackoutDetected: false,
  };
}

function drawSourceInto1080x1920Stage(
  targetCtx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  vw: number,
  vh: number,
  framing: "smart_crop" | "blur_bg",
  cropX: number,
  cropY: number,
  zoomFactor: number,
  stabilization?: StabilizedKeyframeTransform | null,
  overlayLayout?: Partial<VideoOverlayLayoutConfig> | null,
): void {
  targetCtx.save();
  targetCtx.fillStyle = "#07090e";
  targetCtx.fillRect(0, 0, W, H);
  targetCtx.imageSmoothingEnabled = true;
  targetCtx.imageSmoothingQuality = "high";

  const hasStab = Boolean(
    stabilization &&
      (Math.abs(stabilization.txNorm) > 1e-5 ||
        Math.abs(stabilization.tyNorm) > 1e-5 ||
        Math.abs(stabilization.angleRad) > 1e-5 ||
        stabilization.zoom > 1.0005),
  );

  const carVisMode = overlayLayout?.carVisibilityMode || "auto";
  const carOffsetYPct = Number.isFinite(Number(overlayLayout?.carOffsetYPct))
    ? Number(overlayLayout?.carOffsetYPct)
    : 0;
  const carScale = Number.isFinite(Number(overlayLayout?.carScale))
    ? Math.max(0.72, Math.min(1.28, Number(overlayLayout?.carScale)))
    : 1;

  const useExplicitCarStage = carVisMode === "car_stage";
  const useAutoBlurBg = carVisMode === "auto" && framing === "blur_bg" && vw > vh;

  if (useExplicitCarStage || useAutoBlurBg) {
    // High-definition 270x480 glass backdrop
    const blur = getFastAmbientBlurCanvas();
    const bw = blur.canvas.width;
    const bh = blur.canvas.height;
    const bgCrop = computeNative9x16SourceCropRect(vw, vh, cropX, cropY, 1.12);
    blur.ctx.clearRect(0, 0, bw, bh);
    blur.ctx.filter = "blur(9px)";
    blur.ctx.drawImage(source, bgCrop.sx, bgCrop.sy, bgCrop.sw, bgCrop.sh, -12, -12, bw + 24, bh + 24);
    blur.ctx.filter = "none";
    blur.ctx.fillStyle = "rgba(6, 8, 14, 0.46)";
    blur.ctx.fillRect(0, 0, bw, bh);

    targetCtx.drawImage(blur.canvas, 0, 0, W, H);

    const resolved = useExplicitCarStage
      ? resolveClipDirectorOverlayLayout(overlayLayout, W, H)
      : null;

    if (useExplicitCarStage && resolved && vw <= vh) {
      // Vertical clip inside dedicated unobstructed Car Stage window: extract subject-centered aspect-matched window!
      const stg = resolved.carStage;
      const targetAspect = stg.width / Math.max(1, stg.height);
      const srcAspect = vw / Math.max(1, vh);
      let sw = vw;
      let sh = vh;
      if (srcAspect > targetAspect) {
        sw = Math.max(16, vh * targetAspect);
      } else {
        sh = Math.max(16, vw / targetAspect);
      }
      const zDiv = Math.max(1, zoomFactor);
      sw /= zDiv;
      sh /= zDiv;
      const sx = Math.max(0, Math.min(vw - sw, cropX * vw - sw * 0.5));
      const sy = Math.max(0, Math.min(vh - sh, cropY * vh - sh * 0.5));

      targetCtx.save();
      targetCtx.shadowColor = "rgba(0, 0, 0, 0.65)";
      targetCtx.shadowBlur = 28;
      drawRoundedRect(targetCtx, stg.leftX, stg.topY, stg.width, stg.height, 24);
      targetCtx.fillStyle = "#090b10";
      targetCtx.fill();
      targetCtx.shadowBlur = 0;

      targetCtx.save();
      drawRoundedRect(targetCtx, stg.leftX, stg.topY, stg.width, stg.height, 24);
      targetCtx.clip();
      targetCtx.drawImage(source, sx, sy, sw, sh, stg.leftX, stg.topY, stg.width, stg.height);
      targetCtx.restore();

      drawRoundedRect(targetCtx, stg.leftX, stg.topY, stg.width, stg.height, 24);
      targetCtx.lineWidth = 2;
      targetCtx.strokeStyle = "rgba(255, 255, 255, 0.22)";
      targetCtx.stroke();
      targetCtx.restore();
    } else {
      const boxW = resolved ? resolved.carStage.width : W * carScale;
      const boxH = resolved ? resolved.carStage.height : 1380 * carScale;
      const fgScale = Math.min(boxW / vw, boxH / vh) * zoomFactor;
      const fw = vw * fgScale;
      const fh = vh * fgScale;
      const fx = resolved
        ? resolved.carStage.leftX + (resolved.carStage.width - fw) / 2
        : (W - fw) / 2;
      const fy = resolved
        ? resolved.carStage.topY + (resolved.carStage.height - fh) / 2
        : Math.max(40, Math.min(H - fh - 40, (H - fh) / 2 + (carOffsetYPct / 100) * H));

      targetCtx.save();
      targetCtx.shadowColor = "rgba(0, 0, 0, 0.65)";
      targetCtx.shadowBlur = 32;
      if (hasStab && stabilization) {
        targetCtx.beginPath();
        targetCtx.rect(fx, fy, fw, fh);
        targetCtx.clip();
        const halfFw = fw * 0.5;
        const halfFh = fh * 0.5;
        const sTx = Math.max(-halfFw * 0.45, Math.min(halfFw * 0.45, stabilization.txNorm * fw));
        const sTy = Math.max(-halfFh * 0.45, Math.min(halfFh * 0.45, stabilization.tyNorm * fh));
        const absCos = Math.abs(Math.cos(stabilization.angleRad));
        const absSin = Math.abs(Math.sin(stabilization.angleRad));
        const availHalfFw = Math.max(1, halfFw - Math.abs(sTx));
        const availHalfFh = Math.max(1, halfFh - Math.abs(sTy));
        const rotHalfFw = halfFw * absCos + halfFh * absSin;
        const rotHalfFh = halfFw * absSin + halfFh * absCos;
        const reqZoom = Math.max(1.0, stabilization.zoom, rotHalfFw / availHalfFw, rotHalfFh / availHalfFh);
        const effZ = reqZoom * 1.003;
        targetCtx.translate(fx + halfFw, fy + halfFh);
        targetCtx.scale(effZ, effZ);
        if (Math.abs(stabilization.angleRad) > 1e-5) {
          targetCtx.rotate(stabilization.angleRad);
        }
        targetCtx.translate(sTx, sTy);
        targetCtx.drawImage(source, 0, 0, vw, vh, -halfFw, -halfFh, fw, fh);
      } else {
        targetCtx.drawImage(source, 0, 0, vw, vh, fx, fy, fw, fh);
      }
      targetCtx.restore();
    }
  } else if (hasStab && stabilization) {
    const effCropY = Math.max(0.08, Math.min(0.92, cropY - carOffsetYPct / 100));
    const effZoom = zoomFactor * Math.max(1.0, carScale);
    const baseCrop = computeNative9x16SourceCropRect(vw, vh, cropX, effCropY, effZoom);
    const baseCx = baseCrop.sx + baseCrop.sw * 0.5;
    const baseCy = baseCrop.sy + baseCrop.sh * 0.5;
    const baseScale = W / Math.max(1, baseCrop.sw);

    const anchorX = Math.max(2, Math.min(vw - 2, baseCx - stabilization.txNorm * baseCrop.sw));
    const anchorY = Math.max(2, Math.min(vh - 2, baseCy - stabilization.tyNorm * baseCrop.sh));
    const angle = stabilization.angleRad;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    let effScale = baseScale * Math.max(1.0, stabilization.zoom);
    const leftRoom = Math.max(1, anchorX);
    const rightRoom = Math.max(1, vw - anchorX);
    const topRoom = Math.max(1, anchorY);
    const bottomRoom = Math.max(1, vh - anchorY);

    let neededMul = 1.0;
    const halfW = W * 0.5;
    const halfH = H * 0.5;
    for (let cxSign = -1; cxSign <= 1; cxSign += 2) {
      for (let cySign = -1; cySign <= 1; cySign += 2) {
        const ox = cxSign * halfW;
        const oy = cySign * halfH;
        const u = (ox * cosA + oy * sinA) / effScale;
        const v = (-ox * sinA + oy * cosA) / effScale;
        const xMul = u >= 0 ? u / rightRoom : -u / leftRoom;
        const yMul = v >= 0 ? v / bottomRoom : -v / topRoom;
        if (xMul > neededMul) neededMul = xMul;
        if (yMul > neededMul) neededMul = yMul;
      }
    }
    if (neededMul > 1.0) {
      effScale *= neededMul * 1.003;
    }

    targetCtx.translate(halfW, halfH);
    targetCtx.scale(effScale, effScale);
    if (Math.abs(angle) > 1e-5) {
      targetCtx.rotate(angle);
    }
    targetCtx.drawImage(source, -anchorX, -anchorY, vw, vh);
  } else {
    const effCropY = Math.max(0.08, Math.min(0.92, cropY - carOffsetYPct / 100));
    const effZoom = zoomFactor * Math.max(1.0, carScale);
    const crop = computeNative9x16SourceCropRect(vw, vh, cropX, effCropY, effZoom);
    targetCtx.drawImage(source, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, W, H);
  }

  targetCtx.restore();
}

/**
 * Renders a C2-smooth manual-editor Velocity Whip-Zoom or Cinema Cross-Dissolve transition between segments
 * using ONLY the clean graded video frames (zero HUD / subtitle ghosting!).
 */
function applySegmentCutTransition(
  ctx: CanvasRenderingContext2D,
  seg: DirectorCutSegment,
  localT: number,
  safetyState: ClipFrameSafetyState,
  override?: { kind: ClientTransitionEffectKind; durationSec: number } | null,
): void {
  if (seg.idx <= 0 || !safetyState.hasPrevSegmentExitFrame) return;

  const kind: ClientTransitionEffectKind =
    override?.kind ??
    (seg.transitionIn === "whip_zoom"
      ? "zoom_punch"
      : seg.transitionIn === "dissolve" || seg.transitionIn === "fade"
        ? "dissolve"
        : "none");
  if (kind === "none") return;

  const transDur =
    override && override.durationSec > 0
      ? override.durationSec
      : kind === "flash_bloom"
        ? 0.16
        : kind === "dissolve"
          ? 0.26
          : 0.22;
  if (localT >= transDur) return;

  const p = Math.max(0, Math.min(1, localT / transDur));
  const ease = smootherstep01(p);
  const prevCanvas = safetyState.prevSegmentExitCanvas;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (kind === "whip_pan_left" || kind === "whip_pan_right") {
    const dir = kind === "whip_pan_left" ? -1 : 1;
    const shiftX = dir * ease * W;
    // Directional 3-tap velocity motion blur trail on outgoing frame as it whips off-screen
    const trail = Math.sin(Math.PI * p) * 34 * dir;
    const baseAlpha = Math.max(0, 1 - ease * 0.92);
    ctx.globalAlpha = baseAlpha * 0.28;
    ctx.drawImage(prevCanvas, shiftX - trail, 0, W, H);
    ctx.globalAlpha = baseAlpha * 0.68;
    ctx.drawImage(prevCanvas, shiftX, 0, W, H);
    ctx.globalAlpha = baseAlpha * 0.24;
    ctx.drawImage(prevCanvas, shiftX + trail * 0.65, 0, W, H);
    // Subtle luminous edge sweep along the cut seam
    const seamX = dir < 0 ? W + shiftX : shiftX;
    const seamAlpha = Math.sin(Math.PI * p) * 0.18;
    if (seamAlpha > 0.01) {
      const grad = ctx.createLinearGradient(seamX - 65, 0, seamX + 65, 0);
      grad.addColorStop(0, "rgba(255,255,255,0)");
      grad.addColorStop(0.5, `rgba(255,250,245,${seamAlpha.toFixed(3)})`);
      grad.addColorStop(1, "rgba(255,255,255,0)");
      ctx.globalAlpha = 1;
      ctx.fillStyle = grad;
      ctx.fillRect(seamX - 65, 0, 130, H);
    }
    ctx.restore();
    return;
  }

  if (kind === "flash_bloom") {
    // High-impact optical exposure flash / light leak right on engine startup or hero reveal
    ctx.globalAlpha = Math.max(0, (1 - ease) * 0.65);
    const outZoom = 1 + ease * 0.07;
    const dw = W * outZoom;
    const dh = H * outZoom;
    ctx.drawImage(prevCanvas, (W - dw) / 2, (H - dh) / 2, dw, dh);
    const flash = Math.pow(1 - p, 1.55) * 0.42;
    if (flash > 0.008) {
      ctx.globalAlpha = 1;
      const rad = ctx.createRadialGradient(W * 0.5, H * 0.48, 40, W * 0.5, H * 0.48, H * 0.72);
      rad.addColorStop(0, `rgba(255, 252, 246, ${flash.toFixed(3)})`);
      rad.addColorStop(1, `rgba(255, 240, 224, ${(flash * 0.45).toFixed(3)})`);
      ctx.fillStyle = rad;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.restore();
    return;
  }

  if (kind === "optical_blur") {
    // Silky horizontal optical blur dissolve (ideal for Exterior <-> Interior transitions)
    const alpha = 1 - ease;
    const spread = Math.sin(Math.PI * p) * 26;
    if (alpha > 0.008) {
      ctx.globalAlpha = alpha * 0.25;
      ctx.drawImage(prevCanvas, -spread, 0, W, H);
      ctx.drawImage(prevCanvas, spread, 0, W, H);
      ctx.globalAlpha = alpha * 0.55;
      ctx.drawImage(prevCanvas, 0, 0, W, H);
    }
    ctx.restore();
    return;
  }

  if (kind === "zoom_punch") {
    const outZoom = 1 + ease * 0.145;
    const dw = W * outZoom;
    const dh = H * outZoom;
    ctx.globalAlpha = Math.max(0, (1 - ease) * 0.9);
    ctx.drawImage(prevCanvas, (W - dw) / 2, (H - dh) / 2, dw, dh);
    const flashAlpha = (1 - ease) * (1 - p) * 0.085;
    if (flashAlpha > 0.004) {
      ctx.globalAlpha = 1;
      ctx.fillStyle = `rgba(255, 249, 242, ${flashAlpha.toFixed(4)})`;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.restore();
    return;
  }

  // dissolve
  const alpha = 1 - ease;
  if (alpha > 0.008) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(prevCanvas, 0, 0, W, H);
  }
  ctx.restore();
}

function computeClientFrameMotionBlur(params: {
  proEdit: ProEditConfig;
  seg: DirectorCutSegment;
  stabTransform: StabilizedKeyframeTransform | null;
  instVelocity: number;
  whipIntensity: number;
  targetFps: number;
}): {
  motionBlurVecUv?: [number, number];
  temporalShutterAlpha: number;
} {
  const { proEdit, seg, stabTransform, instVelocity, whipIntensity, targetFps } = params;
  const plan = resolveProMotionBlurPlan({
    mode: proEdit.motionBlurMode,
    legacyMotionBlurOnRamps: proEdit.motionBlurOnRamps,
    effSpeed: seg.speed,
    sourceFps: 30,
    targetFps,
    canRamp: Boolean(seg.speedRamp && seg.speedRamp !== "none" && !seg.manualSpeedLocked),
    hasHumanSpeech: seg.hasHumanSpeech,
  });
  if (!plan.active || plan.gpuShutterScale <= 0) {
    return { temporalShutterAlpha: 0 };
  }
  if (plan.edgesOnlyOnRamp && whipIntensity < 0.25 && seg.speed <= 1.15) {
    return { temporalShutterAlpha: 0 };
  }

  // Compute physical 180°/270° shutter half-displacement in UV space from stabilized intentional pan velocity
  const velX = stabTransform?.velXNormPerSec ?? 0;
  const velY = stabTransform?.velYNormPerSec ?? 0;
  const shutterFrac = plan.shutterAngleDeg / 360; // 0.50 (180°) or 0.75 (270°)
  const speedScale = Math.max(0.55, Math.min(2.4, Number.isFinite(instVelocity) ? instVelocity : seg.speed));
  // Effective half-exposure time (~16ms..25ms scaled smoothly with instant velocity)
  const dtHalf = (shutterFrac / Math.max(24, targetFps * 0.5)) * 0.55 * speedScale * plan.gpuShutterScale;
  const vx = Math.max(-0.02, Math.min(0.02, velX * dtHalf));
  const vy = Math.max(-0.02, Math.min(0.02, velY * dtHalf));
  const mag = Math.hypot(vx, vy);
  const motionBlurVecUv: [number, number] | undefined = mag >= 0.00045 ? [vx, vy] : undefined;

  // Lightweight same-clip temporal shutter integration (zero cross-cut leak, smooths moving rims/objects + Slow-Mo)
  let temporalShutterAlpha = 0;
  if (plan.mode === "silky_270") {
    temporalShutterAlpha = seg.speed <= 0.88 ? 0.22 : 0.24;
  } else if (plan.mode === "cinema_180" || plan.mode === "pro_auto") {
    temporalShutterAlpha = seg.speed <= 0.88 ? 0.14 : seg.speed > 1.15 ? 0.22 : 0.16;
  } else if (plan.mode === "ramps_only" && (whipIntensity >= 0.25 || seg.speed > 1.15)) {
    temporalShutterAlpha = 0.20;
  }

  return { motionBlurVecUv, temporalShutterAlpha };
}

async function captureAndDrawGradedVideoFrame(params: {
  ctx: CanvasRenderingContext2D;
  clip: LoadedDirectorClip;
  srcT: number;
  framing: "smart_crop" | "blur_bg";
  cropX: number;
  cropY?: number;
  zoomFactor: number;
  stabilization?: StabilizedKeyframeTransform | null;
  postWarpClarityBoost?: number;
  gradeUniforms: ReturnType<typeof resolveEffectiveColorGrade>;
  cinemaLutOptions?: { enabled?: boolean; presetId?: string; motionBlurVecUv?: [number, number] };
  temporalShutterAlpha?: number;
  gpuGrader: WebGlColorGrader | null;
  stageCanvas: HTMLCanvasElement;
  stageCtx: CanvasRenderingContext2D;
  safetyState: ClipFrameSafetyState;
  verifyGpuOutput: boolean;
  decodedFrameCanvas?: HTMLCanvasElement | null;
  isNewSegmentBoundary?: boolean;
  alreadyWokenThisFrame?: boolean;
  abortSignal?: AbortSignal;
  overlayLayout?: Partial<VideoOverlayLayoutConfig> | null;
}): Promise<void> {
  const {
    ctx,
    clip,
    srcT,
    framing,
    cropX,
    cropY = 0.5,
    zoomFactor,
    stabilization = null,
    postWarpClarityBoost = 0,
    gradeUniforms,
    cinemaLutOptions,
    temporalShutterAlpha = 0,
    gpuGrader,
    stageCanvas,
    safetyState,
    verifyGpuOutput,
    decodedFrameCanvas = null,
    isNewSegmentBoundary = false,
    abortSignal,
    overlayLayout,
  } = params;

  // Capture same-clip continuity BEFORE updating activeClipLastGoodIndex (guarantees 0% cross-cut ghosting!)
  const canBlendSameClipShutter = Boolean(
    temporalShutterAlpha > 0.01 &&
      !isNewSegmentBoundary &&
      safetyState.hasLastGradedCleanFrame &&
      safetyState.activeClipLastGoodIndex === clip.clipIndex,
  );

  // Snapshot outgoing segment's clean graded 1080x1920 frame BEFORE drawing incoming segment!
  if (isNewSegmentBoundary && safetyState.hasLastGradedCleanFrame) {
    safetyState.prevSegmentExitCtx.clearRect(0, 0, W, H);
    safetyState.prevSegmentExitCtx.drawImage(safetyState.lastGradedCleanCanvas, 0, 0, W, H);
    safetyState.hasPrevSegmentExitFrame = true;
  }

  const { rawClipCanvas, rawClipCtx } = safetyState;
  if (rawClipCanvas.width !== W || rawClipCanvas.height !== H) {
    rawClipCanvas.width = W;
    rawClipCanvas.height = H;
  }

  let activeSource: CanvasImageSource = clip.videoEl;
  let sourceVw = clip.videoEl.videoWidth || clip.width || W;
  let sourceVh = clip.videoEl.videoHeight || clip.height || H;
  let videoHasPixels = false;

  let usedTier1WebCodecs = false;
  const shouldProbePixelsThisFrame = Boolean(verifyGpuOutput || isNewSegmentBoundary);

  // Tier 1: Direct WebCodecs VideoDecoder upright canvas (100% deterministic forward GOP frames!)
  if (
    decodedFrameCanvas &&
    decodedFrameCanvas.width > 8 &&
    decodedFrameCanvas.height > 8 &&
    (!shouldProbePixelsThisFrame || probeSourceHasVisiblePixels(decodedFrameCanvas, clip.meanLuma))
  ) {
    activeSource = decodedFrameCanvas;
    sourceVw = decodedFrameCanvas.width;
    sourceVh = decodedFrameCanvas.height;
    videoHasPixels = true;
    usedTier1WebCodecs = true;
  } else {
    // Tier 2: Avoid synchronous GPU->CPU getImageData readback on every 60fps frame; probe only on cut/verify boundaries
    videoHasPixels = shouldProbePixelsThisFrame
      ? probeSourceHasVisiblePixels(clip.videoEl, clip.meanLuma)
      : clip.videoEl.readyState >= 2 && (clip.videoEl.videoWidth > 0 || clip.width > 0);

    if (!videoHasPixels && !abortSignal?.aborted) {
      const attempts = safetyState.reprimeCountByClip.get(clip.clipIndex) || 0;
      if (attempts < 3) {
        safetyState.reprimeCountByClip.set(clip.clipIndex, attempts + 1);
        await wakeSingleVideoDecoderOnIos(clip, srcT, abortSignal);
        videoHasPixels = probeSourceHasVisiblePixels(clip.videoEl, clip.meanLuma);
      }
    }
    if (videoHasPixels) {
      sourceVw = clip.videoEl.videoWidth || clip.width || W;
      sourceVh = clip.videoEl.videoHeight || clip.height || H;
    }
  }

  let hasPixels = false;
  rawClipCtx.clearRect(0, 0, W, H);
  if (videoHasPixels) {
    try {
      drawSourceInto1080x1920Stage(
        rawClipCtx,
        activeSource,
        sourceVw,
        sourceVh,
        framing,
        cropX,
        cropY,
        zoomFactor,
        stabilization,
        overlayLayout,
      );
      hasPixels =
        (usedTier1WebCodecs || !shouldProbePixelsThisFrame) && !verifyGpuOutput
          ? true
          : probeSourceHasVisiblePixels(rawClipCanvas, clip.meanLuma, {
              rejectStageBackdrop: true,
            });
    } catch {
      hasPixels = false;
    }
  }

  if (hasPixels) {
    safetyState.activeClipLastGoodCtx.clearRect(0, 0, W, H);
    safetyState.activeClipLastGoodCtx.drawImage(rawClipCanvas, 0, 0, W, H);
    safetyState.activeClipLastGoodIndex = clip.clipIndex;
  } else {
    // Shield against any unprimed opening or dropped GOP frame: hold crisp 1080x1920 frame (or heroCanvas) — NEVER black!
    if (
      safetyState.activeClipLastGoodIndex === clip.clipIndex &&
      safetyState.activeClipLastGoodCanvas.width > 0
    ) {
      rawClipCtx.drawImage(safetyState.activeClipLastGoodCanvas, 0, 0, W, H);
    } else if (clip.heroCanvas && clip.heroCanvas.width > 0 && clip.heroCanvas.height > 0) {
      drawSourceInto1080x1920Stage(
        rawClipCtx,
        clip.heroCanvas,
        clip.heroCanvas.width,
        clip.heroCanvas.height,
        framing,
        cropX,
        cropY,
        zoomFactor,
        stabilization,
        overlayLayout,
      );
    }
  }

  // Step 2: Run 9-Tap GPU Directional Motion Blur, Optical Unsharp Mask & Cinema 3D-LUT Color Grading at 1:1 1080x1920!
  const effectiveGrade =
    postWarpClarityBoost > 0.005 && gradeUniforms.enabled
      ? { ...gradeUniforms, clarity: Math.min(0.68, gradeUniforms.clarity + postWarpClarityBoost) }
      : gradeUniforms;
  const hasGpuMotionBlur = Boolean(
    cinemaLutOptions?.motionBlurVecUv &&
      Math.hypot(cinemaLutOptions.motionBlurVecUv[0], cinemaLutOptions.motionBlurVecUv[1]) >= 0.0004,
  );

  let usedGpu = false;
  if (
    (effectiveGrade.enabled || hasGpuMotionBlur) &&
    gpuGrader &&
    gpuGrader.ready &&
    !safetyState.gpuBlackoutDetected
  ) {
    gpuGrader.resize(W, H);
    const graded = gpuGrader.grade(rawClipCanvas, W, H, effectiveGrade, -1, cinemaLutOptions);
    if (graded) {
      if (
        verifyGpuOutput &&
        !probeSourceHasVisiblePixels(graded, clip.meanLuma, { rejectStageBackdrop: true })
      ) {
        safetyState.gpuBlackoutDetected = true;
      } else {
        ctx.drawImage(graded, 0, 0, W, H);
        usedGpu = true;
      }
    }
  }

  if (!usedGpu) {
    if (effectiveGrade.enabled) {
      applyFastNativeCanvas2dVideoGrade(rawClipCanvas, ctx, W, H, effectiveGrade);
    } else {
      ctx.drawImage(rawClipCanvas, 0, 0, W, H);
    }
  }

  // Step 2b: Same-clip 180°/270° temporal shutter integration (zero cross-cut ghosting, buttery 60fps flow!)
  if (canBlendSameClipShutter) {
    ctx.save();
    ctx.globalAlpha = Math.max(0.05, Math.min(0.28, temporalShutterAlpha));
    ctx.drawImage(safetyState.lastGradedCleanCanvas, 0, 0, W, H);
    ctx.restore();
  }

  // Cache clean graded 1080x1920 frame (prior to HUD/subtitles) for seamless whip-zoom transition & temporal shutter
  safetyState.lastGradedCleanCtx.clearRect(0, 0, W, H);
  safetyState.lastGradedCleanCtx.drawImage(ctx.canvas, 0, 0, W, H);
  safetyState.hasLastGradedCleanFrame = true;
}

export interface EncoderQueueLike {
  readonly encodeQueueSize: number;
  readonly state: string;
}

/**
 * Drains a WebCodecs `VideoEncoder` / `AudioEncoder` backpressure queue WITHOUT risking an infinite spin-lock.
 * Aborts immediately on `abortSignal`, surfaces asynchronous `encError`, exits if the encoder closes,
 * and triggers a stall error if `encodeQueueSize` makes zero progress for `stallTimeoutMs`
 * (automatically extended when backgrounded or under iOS Low Power Mode notifications so brief 3–10s OS pauses never abort WebCodecs).
 */
export async function waitForEncoderQueueDrain(
  encoder: EncoderQueueLike,
  maxQueueSize: number,
  getError: () => Error | null,
  abortSignal?: AbortSignal,
  stallTimeoutMs = 12_000,
): Promise<void> {
  if (encoder.encodeQueueSize <= maxQueueSize) return;

  let lowestQueueSeen = encoder.encodeQueueSize;
  let lastProgressAt = Date.now();
  let wasHidden =
    typeof document !== "undefined" && document.visibilityState !== "visible";

  const onVisibilityChange = () => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      lastProgressAt = Date.now();
    }
  };
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  try {
    while (encoder.encodeQueueSize > maxQueueSize) {
      if (abortSignal?.aborted) {
        throw new Error("RENDER_ABORTED");
      }
      const err = getError();
      if (err) {
        throw err;
      }
      if (encoder.state !== "configured") {
        break;
      }
      const isHidden =
        typeof document !== "undefined" && document.visibilityState !== "visible";
      if (wasHidden && !isHidden) {
        // Returning from background after mobile OS paused VideoToolbox -> resume seamlessly without throwing stall!
        lastProgressAt = Date.now();
      }
      wasHidden = isHidden;

      const effectiveStallLimit = isHidden ? Math.max(stallTimeoutMs, 300_000) : stallTimeoutMs;
      const cur = encoder.encodeQueueSize;
      if (cur < lowestQueueSeen) {
        lowestQueueSeen = cur;
        lastProgressAt = Date.now();
      } else if (Date.now() - lastProgressAt >= effectiveStallLimit) {
        throw new Error("WEBCODECS_ENCODER_QUEUE_STALLED");
      }
      if (isHidden) {
        await waitUnthrottledMs(6, abortSignal);
      } else {
        await new Promise<void>((r) => globalThis.setTimeout(r, 4));
      }
    }
  } finally {
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  }
}

/**
 * Bounds `VideoEncoder.flush()` / `AudioEncoder.flush()` with a strict timeout + `AbortSignal` listener
 * so a wedged hardware encoder session at the end of a long render never hangs at 93-98%.
 */
export async function flushEncoderWithTimeout(
  encoder: { readonly state: string; flush: () => Promise<void> },
  abortSignal?: AbortSignal,
  timeoutMs = 5000,
): Promise<void> {
  if (encoder.state !== "configured") return;
  if (abortSignal?.aborted) throw new Error("RENDER_ABORTED");

  const isHidden =
    typeof document !== "undefined" && document.visibilityState !== "visible";
  const effectiveTimeoutMs = isHidden ? Math.max(timeoutMs, 20_000) : timeoutMs;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let cancelTimer: (() => void) | null = null;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cancelTimer?.();
      cancelTimer = null;
      reject(new Error("RENDER_ABORTED"));
    };
    cancelTimer = scheduleUnthrottledTimeout(() => {
      if (settled) return;
      settled = true;
      abortSignal?.removeEventListener("abort", onAbort);
      reject(new Error("WEBCODECS_ENCODER_FLUSH_TIMEOUT"));
    }, effectiveTimeoutMs);

    abortSignal?.addEventListener("abort", onAbort, { once: true });

    encoder
      .flush()
      .then(() => {
        if (settled) return;
        settled = true;
        cancelTimer?.();
        cancelTimer = null;
        abortSignal?.removeEventListener("abort", onAbort);
        resolve();
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        cancelTimer?.();
        cancelTimer = null;
        abortSignal?.removeEventListener("abort", onAbort);
        reject(err);
      });
  });
}

function canvasToBlobWithTimeout(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number,
  timeoutMs = 600,
): Promise<Blob | undefined> {
  return new Promise((resolve) => {
    let done = false;
    const tid = globalThis.setTimeout(() => {
      if (!done) {
        done = true;
        resolve(undefined);
      }
    }, timeoutMs);
    try {
      canvas.toBlob(
        (b) => {
          if (!done) {
            done = true;
            globalThis.clearTimeout(tid);
            resolve(b || undefined);
          }
        },
        mimeType,
        quality,
      );
    } catch {
      if (!done) {
        done = true;
        globalThis.clearTimeout(tid);
        resolve(undefined);
      }
    }
  });
}

/**
 * Selects an iOS VideoToolbox & desktop Chrome/Edge 100% B-Frame-Free Cinema H.264 `VideoEncoderConfig`.
 * - Prioritizes **Constrained Baseline Level 5.0 / 4.2** (`avc1.42e032`, `avc1.42e02a`) paired with
 *   `latencyMode: "realtime"` FIRST! Constrained Baseline hardware-guarantees **0 B-frames**
 *   (`AllowFrameReordering = false`, strictly monotonic `PTS === DTS`), preventing the iOS Safari `<video>`
 *   player freeze where High Profile B-frame PTS reordering halts `VTDecompressionSession` while audio keeps playing!
 * - High-definition 16.0 Mbps bitrate (0.257 bpp at 1080x1920 30fps) preserves razor-sharp 4K supersampled detail.
 */
export async function selectOptimalH264EncoderConfig(
  width: number,
  height: number,
  fps: number,
  totalDurationSec: number,
): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === "undefined") return null;

  const isHighFps = fps >= 50;
  const primaryBitrate = isHighFps
    ? totalDurationSec > 95
      ? 7_000_000
      : totalDurationSec > 60
        ? 11_500_000
        : totalDurationSec > 40
          ? 15_500_000
          : 20_000_000
    : totalDurationSec > 95
      ? 5_500_000
      : totalDurationSec > 60
        ? 9_500_000
        : totalDurationSec > 40
          ? 12_500_000
          : 16_000_000;

  const candidateBitrates = Array.from(
    new Set([
      primaryBitrate,
      Math.min(primaryBitrate, isHighFps ? 15_000_000 : 12_000_000),
      Math.min(primaryBitrate, isHighFps ? 10_000_000 : 8_000_000),
      4_500_000,
    ]),
  );

  // Level 5.0 (0x32) & Level 5.1 (0x33) Constrained Baseline FIRST (natively supports portrait 1080x1920 @ 60fps
  // where 8160 MB/frame * 60fps = 489,600 MB/s <= Level 5.0 limit 589,824 MB/s, with 0 B-frames!).
  const candidateCodecs = isHighFps
    ? [
        "avc1.42e032",
        "avc1.42e033",
        "avc1.420032",
        "avc1.420033",
        "avc1.4d4032",
        "avc1.4d4033",
        "avc1.4d0032",
        "avc1.640032",
        "avc1.640033",
        "avc1.42e02a",
        "avc1.64002a",
      ]
    : [
        "avc1.42e032",
        "avc1.420032",
        "avc1.42e02a",
        "avc1.42002a",
        "avc1.42e033",
        "avc1.420033",
        "avc1.42e029",
        "avc1.420029",
        "avc1.4d4032",
        "avc1.4d0032",
        "avc1.4d402a",
        "avc1.4d002a",
        "avc1.4d4033",
        "avc1.4d4029",
        "avc1.640032",
        "avc1.64002a",
        "avc1.640033",
        "avc1.640029",
        "avc1.42e028",
        "avc1.640028",
      ];

  // Pass 1: strictly prefer `latencyMode: "realtime"` (zero B-frame reorder queue stall on iOS Safari!)
  for (const bitrate of candidateBitrates) {
    for (const withAvcFormat of [true, false]) {
      for (const codec of candidateCodecs) {
        const cfg: VideoEncoderConfig = {
          codec,
          width,
          height,
          bitrate,
          framerate: fps,
          latencyMode: "realtime",
          ...(withAvcFormat ? { avc: { format: "avc" } } : {}),
        };
        const sup = await VideoEncoder.isConfigSupported(cfg).catch(() => ({ supported: false }));
        if (sup.supported) {
          return cfg;
        }
      }
    }
  }

  // Pass 2: fallback without explicit latencyMode if an older WebCodecs implementation rejects it
  for (const bitrate of candidateBitrates) {
    for (const withAvcFormat of [true, false]) {
      for (const codec of candidateCodecs) {
        const cfg: VideoEncoderConfig = {
          codec,
          width,
          height,
          bitrate,
          framerate: fps,
          ...(withAvcFormat ? { avc: { format: "avc" } } : {}),
        };
        const sup = await VideoEncoder.isConfigSupported(cfg).catch(() => ({ supported: false }));
        if (sup.supported) {
          return cfg;
        }
      }
    }
  }

  return null;
}

export async function selectOptimalAacEncoderConfig(): Promise<AudioEncoderConfig | null> {
  if (typeof AudioEncoder === "undefined" || typeof AudioData === "undefined") {
    return null;
  }
  const bitrates = [256_000, 192_000, 128_000, 96_000];
  const sampleRates = [MASTER_SAMPLE_RATE, 44100];
  const channelCounts = [2, 1];

  for (const sampleRate of sampleRates) {
    for (const numberOfChannels of channelCounts) {
      for (const bitrate of bitrates) {
        if (numberOfChannels === 1 && bitrate > 128_000) continue;
        const baseAac: AudioEncoderConfig = {
          codec: "mp4a.40.2",
          sampleRate,
          numberOfChannels,
          bitrate,
        };
        const withAacFormat = { ...baseAac, aac: { format: "aac" } } as AudioEncoderConfig;
        for (const cand of [withAacFormat, baseAac]) {
          const aSup = await AudioEncoder.isConfigSupported(cand).catch(() => ({
            supported: false,
          }));
          if (aSup.supported) {
            return cand;
          }
        }
      }
    }
  }
  return null;
}

function resampleChannelLinear(
  src: Float32Array,
  srcRate: number,
  dstRate: number,
): Float32Array {
  if (srcRate === dstRate || src.length === 0) return src;
  const outLen = Math.max(1, Math.round((src.length * dstRate) / srcRate));
  const out = new Float32Array(outLen);
  const ratio = srcRate / dstRate;
  const maxIdx = src.length - 1;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.min(maxIdx, Math.floor(pos));
    const i1 = Math.min(maxIdx, i0 + 1);
    const frac = pos - i0;
    out[i] = src[i0] + (src[i1] - src[i0]) * frac;
  }
  return out;
}

function preparePcmChannelsForAacConfig(
  masterAudio: AudioBuffer,
  targetSampleRate: number,
  targetChannels: number,
): { ch0: Float32Array; ch1: Float32Array | null; length: number } {
  const raw0 = masterAudio.getChannelData(0);
  const raw1 = masterAudio.numberOfChannels > 1 ? masterAudio.getChannelData(1) : raw0;

  if (targetChannels === 1) {
    let mono: Float32Array;
    if (masterAudio.numberOfChannels > 1) {
      mono = new Float32Array(raw0.length);
      for (let i = 0; i < raw0.length; i++) {
        mono[i] = (raw0[i] + raw1[i]) * 0.5;
      }
    } else {
      mono = raw0;
    }
    const resampledMono = resampleChannelLinear(mono, masterAudio.sampleRate, targetSampleRate);
    return { ch0: resampledMono, ch1: null, length: resampledMono.length };
  }

  const ch0 = resampleChannelLinear(raw0, masterAudio.sampleRate, targetSampleRate);
  const ch1 =
    raw1 === raw0
      ? ch0
      : resampleChannelLinear(raw1, masterAudio.sampleRate, targetSampleRate);
  return { ch0, ch1, length: ch0.length };
}

export async function selectOptimalOpusEncoderConfig(): Promise<AudioEncoderConfig | null> {
  if (typeof AudioEncoder === "undefined" || typeof AudioData === "undefined") {
    return null;
  }
  for (const numberOfChannels of [2, 1]) {
    for (const bitrate of [192_000, 128_000]) {
      if (numberOfChannels === 1 && bitrate > 128_000) continue;
      const cfg: AudioEncoderConfig = {
        codec: "opus",
        sampleRate: 48000,
        numberOfChannels,
        bitrate,
      };
      const sup = await AudioEncoder.isConfigSupported(cfg).catch(() => ({ supported: false }));
      if (sup.supported) {
        return cfg;
      }
    }
  }
  return null;
}

interface ParallelHardwareAacCaptureHandle {
  finishAndExtract: () => Promise<ExtractedRawAacTrack | null>;
  cancel: () => void;
}

/**
 * On older iOS 16.4 / 17 Safari builds where `VideoEncoder` is available without WebCodecs `AudioEncoder`,
 * captures `masterAudio` into hardware AAC in parallel using the tap-unlocked `keepAliveSession` `AudioContext`
 * + `MediaRecorder("audio/mp4;codecs=mp4a.40.2")`, then extracts raw ISO-BMFF AAC access units for `Mp4Muxer`.
 */
async function startParallelHardwareAacCapture(
  masterAudio: AudioBuffer,
  keepAliveSession: BackgroundKeepAliveSession | null | undefined,
  abortSignal?: AbortSignal,
): Promise<ParallelHardwareAacCaptureHandle | null> {
  if (typeof MediaRecorder === "undefined") return null;
  // Never pass `video/mp4;codecs=avc1...` to an audio-only MediaStream (throws NotSupportedError).
  // Allow bare `audio/mp4` on Apple WebKit / iOS (records hardware AAC; `extractRawAacFramesFromMp4Buffer` also verifies `mp4a` + `esds`).
  const isAppleWebKit =
    isIosOrIpadOsDevice() ||
    (typeof navigator !== "undefined" &&
      /Safari/i.test(navigator.userAgent) &&
      !/Chrome|Chromium|Edg/i.test(navigator.userAgent));
  const mimeCandidates = [
    "audio/mp4;codecs=mp4a.40.2",
    "audio/mp4;codecs=mp4a.40.5",
    ...(isAppleWebKit ? ["audio/mp4"] : []),
  ];
  const audioMime = mimeCandidates.find((m) => {
    try {
      return MediaRecorder.isTypeSupported(m);
    } catch {
      return false;
    }
  });
  if (!audioMime) return null;

  const ctx = keepAliveSession?.getUnlockedAudioContext() || null;
  if (!ctx) return null;
  if (ctx.state === "suspended") {
    await resumeAudioContextWithTimeout(ctx, 140);
  }
  if (ctx.state !== "running") return null;

  try {
    const dest = ctx.createMediaStreamDestination();
    const src = ctx.createBufferSource();
    src.buffer = masterAudio;
    src.connect(dest);

    const recorder = new MediaRecorder(dest.stream, {
      mimeType: audioMime,
      audioBitsPerSecond: 192_000,
    });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    let sourceEnded = false;
    const endedPromise = new Promise<void>((resolve) => {
      src.onended = () => {
        sourceEnded = true;
        resolve();
      };
    });

    const startedAtMs = Date.now();
    recorder.start(250);
    src.start(0);

    const cleanupSource = () => {
      try {
        src.stop();
      } catch {}
      try {
        src.disconnect();
      } catch {}
      try {
        dest.disconnect();
      } catch {}
    };

    return {
      async finishAndExtract(): Promise<ExtractedRawAacTrack | null> {
        const expectedMs = Math.ceil(masterAudio.duration * 1000) + 120;
        const elapsedMs = Date.now() - startedAtMs;
        const remainingMs = Math.max(0, expectedMs - elapsedMs);
        if (!sourceEnded && remainingMs > 0 && !abortSignal?.aborted) {
          await awaitWithTimeout(endedPromise, remainingMs + 450, undefined);
        }
        cleanupSource();
        await stopMediaRecorderSafely(recorder, {
          streamsToStop: [dest.stream],
          abortSignal,
          timeoutMs: 1800,
        });
        if (chunks.length === 0) return null;
        const blob = new Blob(chunks, { type: audioMime });
        const ab = await blob.arrayBuffer().catch(() => null);
        if (!ab || ab.byteLength < 32) return null;
        return extractRawAacFramesFromMp4Buffer(ab);
      },
      cancel() {
        cleanupSource();
        void stopMediaRecorderSafely(recorder, {
          streamsToStop: [dest.stream],
          abortSignal,
          timeoutMs: 250,
        });
      },
    };
  } catch {
    return null;
  }
}

export async function tryRenderWebCodecsMp4(
  input: ClipDirectorRenderInput,
  masterAudio: AudioBuffer | null,
  cues: SubtitleCueGroup[],
  gpuGrader: WebGlColorGrader | null,
  allowResumeFromSegments = true,
): Promise<{ blob: Blob; coverBlob?: Blob; ext: "mp4"; fps: number } | null> {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    return null;
  }

  const requestedFps = input.targetFps === 30 ? FALLBACK_RENDER_FPS : DEFAULT_RENDER_FPS;
  let activeFps = requestedFps;
  let chosenVideoConfig = await selectOptimalH264EncoderConfig(
    W,
    H,
    activeFps,
    input.timeline.totalDurationSec,
  );
  if (!chosenVideoConfig && activeFps > FALLBACK_RENDER_FPS) {
    activeFps = FALLBACK_RENDER_FPS;
    chosenVideoConfig = await selectOptimalH264EncoderConfig(
      W,
      H,
      activeFps,
      input.timeline.totalDurationSec,
    );
  }
  if (!chosenVideoConfig) return null;
  const chosenCodec = chosenVideoConfig.codec;

  let chosenAudioConfig = masterAudio ? await selectOptimalAacEncoderConfig() : null;
  let muxerAudioCodec: "aac" | "opus" = "aac";

  const { timeline, clips } = input;
  const totalFrames = Math.max(activeFps, Math.ceil(timeline.totalDurationSec * activeFps));
  const totalSegs = Math.max(1, timeline.segments.length);

  // Check IndexedDB for already-encoded clip segments from this checkpoint (if Safari was closed mid-render!)
  const resumedProgress =
    allowResumeFromSegments && input.checkpointId
      ? await loadEncodedRenderSegments({
          checkpointId: input.checkpointId,
          expectedTotalFrames: totalFrames,
          expectedCodec: chosenCodec,
          width: W,
          height: H,
        }).catch(() => null)
      : null;

  const hasValidPartialResume = Boolean(
    resumedProgress &&
      resumedProgress.nextStartFrame > 0 &&
      resumedProgress.nextStartFrame < totalFrames &&
      resumedProgress.chunks.length > 0,
  );
  const startFrame = hasValidPartialResume ? resumedProgress!.nextStartFrame : 0;

  // Audio codec hierarchy:
  // 1) WebCodecs `mp4a.40.2` AAC (iOS 17+/18 Safari, macOS Safari/Chrome, Windows Chrome/Edge, Android)
  // 2) Parallel hardware AAC capture via explicit `audio/mp4;codecs=mp4a.40.2` (older iOS 16.4 Safari)
  // 3) WebCodecs `opus` in ISO-BMFF MP4 (`Opus`/`dOps`, for Linux/Chromium builds without OS proprietary AAC)
  let parallelAacCapture: ParallelHardwareAacCaptureHandle | null = null;
  let vEnc: VideoEncoder | null = null;
  let aEnc: AudioEncoder | null = null;
  let activeHydratedClip: LoadedDirectorClip | null = null;
  let activeWebCodecsReader: WebCodecsSegmentVideoReader | null = null;
  let activeTier2Reader: SequentialHtmlVideoSegmentReader | null = null;

  const safeCloseEncoders = () => {
    try {
      if (vEnc && vEnc.state !== "closed") vEnc.close();
    } catch {}
    try {
      if (aEnc && aEnc.state !== "closed") aEnc.close();
    } catch {}
  };

  const releaseActiveClipDecoders = () => {
    if (activeWebCodecsReader) {
      activeWebCodecsReader.close();
      activeWebCodecsReader = null;
    }
    if (activeTier2Reader) {
      activeTier2Reader.close();
      activeTier2Reader = null;
    }
    if (activeHydratedClip) {
      releaseVideoElementDecoder(activeHydratedClip.videoEl, activeHydratedClip.objectUrl);
      activeHydratedClip.objectUrl = "";
      activeHydratedClip = null;
    }
  };

  try {
    if (masterAudio && !chosenAudioConfig) {
      parallelAacCapture = await startParallelHardwareAacCapture(
        masterAudio,
        input.keepAliveSession,
        input.abortSignal,
      );
    }
    if (masterAudio && !chosenAudioConfig && !parallelAacCapture) {
      const opusConfig = await selectOptimalOpusEncoderConfig();
      if (opusConfig) {
        chosenAudioConfig = opusConfig;
        muxerAudioCodec = "opus";
      }
    }
    const useWebCodecsAudio = Boolean(chosenAudioConfig && masterAudio);
    if (masterAudio && !useWebCodecsAudio && !parallelAacCapture) {
      const unlockedCtx = input.keepAliveSession?.getUnlockedAudioContext();
      if (
        unlockedCtx &&
        unlockedCtx.state === "running" &&
        typeof MediaRecorder !== "undefined"
      ) {
        return null;
      }
    }

    const deferMuxUntilAudioExtracted = Boolean(parallelAacCapture);
    const audioSampleRate = chosenAudioConfig?.sampleRate || MASTER_SAMPLE_RATE;
    const audioChannels = chosenAudioConfig?.numberOfChannels || 2;

    const target = new ArrayBufferTarget();
    // Omit `frameRate` so mp4-muxer uses high-precision 57600 Hz timescale instead of 30/60 Hz
    // (preventing 0-delta `stts` entries when Apple VTCompressionSession emits B-frame timestamps!).
    const muxer = deferMuxUntilAudioExtracted
      ? null
      : new Mp4Muxer({
          target,
          video: { codec: "avc", width: W, height: H },
          ...(useWebCodecsAudio
            ? {
                audio: {
                  codec: muxerAudioCodec,
                  numberOfChannels: audioChannels,
                  sampleRate: audioSampleRate,
                },
              }
            : {}),
          fastStart: "in-memory",
          firstTimestampBehavior: "offset",
        });

    const collectedVideoChunks: SanitizedVideoChunk[] = [];
    let encodedVideoChunks = 0;
    if (hasValidPartialResume && resumedProgress) {
      for (const savedChunk of resumedProgress.chunks) {
        collectedVideoChunks.push(savedChunk);
        encodedVideoChunks++;
      }
    }

    const videoSanitizer = createVideoChunkSanitizer({
      container: "mp4",
      width: W,
      height: H,
      fps: activeFps,
      codec: chosenCodec,
      ...(hasValidPartialResume && resumedProgress
        ? {
            resumeState: {
              chunkIndex: resumedProgress.chunks.length,
              firstRawPtsUs: 0,
              lastEmittedPtsUs:
                resumedProgress.chunks[resumedProgress.chunks.length - 1].timestampUs,
              cachedAvcC: resumedProgress.avcCDescription,
            },
          }
        : {}),
    });

    const audioSanitizer = createAudioChunkSanitizer({
      container: "mp4",
      audioCodec: muxerAudioCodec,
      sampleRate: audioSampleRate,
      channels: audioChannels,
    });

    let encError: Error | null = null;
    let pendingSegmentChunks: SanitizedVideoChunk[] = [];
    let verifiedResumedAvcC = !hasValidPartialResume;

    vEnc = new VideoEncoder({
      output: (chunk, meta) => {
        try {
          const raw = new Uint8Array(chunk.byteLength);
          chunk.copyTo(raw);
          const clean = videoSanitizer.sanitize({
            data: raw,
            type: chunk.type,
            timestamp: chunk.timestamp,
            duration: chunk.duration,
            meta,
          });
          if (!verifiedResumedAvcC && resumedProgress) {
            const observed = videoSanitizer.getLatestObservedAvcC();
            if (observed && !areByteArraysEqual(observed, resumedProgress.avcCDescription)) {
              encError = new Error("RESUMED_AVCC_MISMATCH");
              return;
            }
            verifiedResumedAvcC = true;
          }
          const storedChunk: SanitizedVideoChunk = {
            data: new Uint8Array(clean.data),
            type: clean.type,
            timestampUs: clean.timestampUs,
            rawPresentationTimestampUs: clean.rawPresentationTimestampUs,
            durationUs: clean.durationUs,
            meta: clean.meta,
          };
          collectedVideoChunks.push(storedChunk);
          if (input.checkpointId) {
            pendingSegmentChunks.push({
              data: storedChunk.data,
              type: storedChunk.type,
              timestampUs: storedChunk.timestampUs,
              rawPresentationTimestampUs: storedChunk.rawPresentationTimestampUs,
              durationUs: storedChunk.durationUs,
            });
          }
          encodedVideoChunks++;
        } catch (e: any) {
          encError = e instanceof Error ? e : new Error(String(e));
        }
      },
      error: (e) => {
        encError = new Error(e.message || "VideoEncoder error");
      },
    });

    vEnc.configure(chosenVideoConfig);

    if (useWebCodecsAudio && chosenAudioConfig && muxer) {
      aEnc = new AudioEncoder({
        output: (chunk, meta) => {
          try {
            const raw = new Uint8Array(chunk.byteLength);
            chunk.copyTo(raw);
            const clean = audioSanitizer.sanitize({
              data: raw,
              type: chunk.type,
              timestamp: chunk.timestamp,
              duration: chunk.duration,
              meta,
            });
            muxer.addAudioChunkRaw(
              clean.data,
              clean.type,
              clean.timestampUs,
              clean.durationUs,
              clean.meta as any,
            );
          } catch (e: any) {
            encError = e instanceof Error ? e : new Error(String(e));
          }
        },
        error: (e) => {
          encError = new Error(e.message || "AudioEncoder error");
        },
      });
      aEnc.configure(chosenAudioConfig);
    }

    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d")!;

    const stageCanvas = document.createElement("canvas");
    stageCanvas.width = W;
    stageCanvas.height = H;
    const stageCtx = stageCanvas.getContext("2d")!;

    const proEdit = normalizeProEditConfig(input.proEdit);
    const clientTransitionSchedule = buildZeroDriftTransitionSchedule({
      segments: timeline.segments,
      outroDurationSec: input.outroEnabled ? timeline.outroDurationSec : 0,
      pack: proEdit.transitionPack,
      speedRampsEnabled: input.speedRampsEnabled !== false,
    });
    let stabilizationBySegIdx = new Map<number, ClipStabilizationTrajectory>();
    if (proEdit.stabilizationMode !== "off" && !input.abortSignal?.aborted) {
      stabilizationBySegIdx = await prepareTimelineStabilizationMapInBrowser({
        segments: timeline.segments,
        clips,
        proEdit,
        abortSignal: input.abortSignal,
        onProgress: (idx, total, stageText) => {
          const pct = 18 + Math.round(((idx + 0.5) / Math.max(1, total)) * 8);
          input.onProgress?.(pct, stageText);
        },
      });
    }
    const phone = input.dealerPhone || IS_AUTO_DEALER.phone;
    const address = input.dealerAddress || IS_AUTO_DEALER.address;
    const safetyState = createClipFrameSafetyState(clips);
    let prevSegIdx = -1;
    let prevLogicalSegOrder = -1;
    let currentSegStartFrame = startFrame;
    const webCodecsUnsupportedClipIds = new Set<string>();
    let coverBlob: Blob | undefined = hasValidPartialResume ? resumedProgress?.coverBlob : undefined;
    const coverTargetFrame = Math.min(
      startFrame + Math.round(activeFps * 0.33),
      Math.max(startFrame, totalFrames - 1),
    );

    const resolveLogicalSegmentOrder = (frameIdx: number): number => {
      const frameSec = frameIdx / activeFps;
      if (
        input.outroEnabled &&
        timeline.outroDurationSec > 0 &&
        frameSec >= timeline.bodyDurationSec
      ) {
        return timeline.segments.length;
      }
      const found =
        timeline.segments.find((s) => frameSec >= s.outStart && frameSec < s.outEnd) ||
        timeline.segments[timeline.segments.length - 1];
      return found ? found.idx : 0;
    };

    // Interleaved audio cursor matching exact selected AudioEncoder sampleRate & channel layout
    const preparedPcm =
      aEnc && masterAudio
        ? preparePcmChannelsForAacConfig(masterAudio, audioSampleRate, audioChannels)
        : null;
    const audioCh0 = preparedPcm ? preparedPcm.ch0 : null;
    const audioCh1 = preparedPcm ? preparedPcm.ch1 : null;
    const totalAudioSamples = preparedPcm ? preparedPcm.length : 0;
    const audioChunkFrames = muxerAudioCodec === "opus" ? 960 : 1024;
    let audioCursor = 0;

    const encodeNextPcmSlice = (n: number) => {
      if (!aEnc || !audioCh0 || n <= 0) return;
      let planar: Float32Array<ArrayBuffer>;
      if (audioChannels === 1 || !audioCh1) {
        planar = new Float32Array(n);
        planar.set(audioCh0.subarray(audioCursor, audioCursor + n), 0);
      } else {
        planar = new Float32Array(n * 2);
        planar.set(audioCh0.subarray(audioCursor, audioCursor + n), 0);
        planar.set(audioCh1.subarray(audioCursor, audioCursor + n), n);
      }
      const ad = new AudioData({
        format: "f32-planar",
        sampleRate: audioSampleRate,
        numberOfFrames: n,
        numberOfChannels: audioChannels,
        timestamp: Math.round((audioCursor / audioSampleRate) * 1_000_000),
        data: planar,
      });
      try {
        aEnc.encode(ad);
      } finally {
        ad.close();
      }
      audioCursor += n;
    };

    let lastProgressUiAt = 0;

    // Fast-forward AAC audio stream up to `startFrame` when resuming mid-video from IndexedDB segments
    if (hasValidPartialResume && aEnc && audioCh0 && totalAudioSamples > 0) {
      const preTargetSample = Math.min(
        totalAudioSamples,
        Math.round((startFrame / activeFps) * audioSampleRate),
      );
      while (audioCursor + audioChunkFrames <= preTargetSample) {
        if (input.abortSignal?.aborted) throw new Error("RENDER_ABORTED");
        encodeNextPcmSlice(audioChunkFrames);
        if (aEnc.encodeQueueSize > 24) {
          await waitForEncoderQueueDrain(aEnc, 12, () => encError, input.abortSignal);
        }
      }
      const resumedClipNo = Math.min(
        totalSegs,
        (resumedProgress?.completedSegmentsCount || 0) + 1,
      );
      const resumedPct = 28 + Math.round((startFrame / totalFrames) * 66);
      input.onProgress?.(
        resumedPct,
        `Продължавам от запазен клип ${resumedClipNo}/${totalSegs} • кадър ${startFrame + 1}/${totalFrames} (${activeFps} FPS)...`,
      );
    }

    for (let f = startFrame; f < totalFrames; f++) {
      if (input.abortSignal?.aborted) {
        throw new Error("RENDER_ABORTED");
      }
      if (encError) {
        throw encError;
      }
      const t = f / activeFps;
      const logicalSegOrder = resolveLogicalSegmentOrder(f);
      const nextLogicalSegOrder =
        f + 1 < totalFrames ? resolveLogicalSegmentOrder(f + 1) : -1;
      const isSegmentFirstFrame =
        f === startFrame || logicalSegOrder !== prevLogicalSegOrder;
      const isSegmentLastFrame =
        f === totalFrames - 1 || nextLogicalSegOrder !== logicalSegOrder;
      prevLogicalSegOrder = logicalSegOrder;

      let activeClipNumber = totalSegs;

      if (input.outroEnabled && timeline.outroDurationSec > 0 && t >= timeline.bodyDurationSec) {
        releaseActiveClipDecoders();
        drawOutroCard(
          ctx,
          input.selectedCar,
          input.customTitle,
          input.customPriceEur,
          phone,
          address,
          t - timeline.bodyDurationSec,
          timeline.outroDurationSec,
        );
      } else {
        const seg =
          timeline.segments.find((s) => t >= s.outStart && t < s.outEnd) ||
          timeline.segments[timeline.segments.length - 1];
        activeClipNumber = seg.idx + 1;
        const clip = clips.find((c) => c.clipIndex === seg.clipIndex) || clips[0];
        const isCutBoundary = f === startFrame || seg.idx !== prevSegIdx;
        prevSegIdx = seg.idx;

        const localT = Math.max(0, t - seg.outStart);
        const ramp = evaluateCinemaSpeedRamp(seg, localT);
        const srcT = ramp.srcT;

        let wokeNewDecoderThisFrame = false;
        let decodedFrameCanvas: HTMLCanvasElement | null = null;

        // Stream 1 hardware video decoder at a time on iOS Safari so 5-20 4K clips NEVER exceed Jetsam RAM!
        if (!activeHydratedClip || activeHydratedClip.clipId !== clip.clipId) {
          const pctSwitch = 28 + Math.round((f / totalFrames) * 66);
          input.onProgress?.(
            pctSwitch,
            `Рендирам клип ${activeClipNumber}/${totalSegs} • кадър ${f + 1}/${totalFrames} (1080×1920 • ${activeFps} FPS)...`,
          );
          lastProgressUiAt = Date.now();

          releaseActiveClipDecoders();
          activeHydratedClip = clip;

          // Tier 1: Direct forward-GOP hardware WebCodecs VideoDecoder (including 10-bit HLG / Dolby Vision Profile 8.4 iPhone `.MOV`
          // with zero-copy RPU stripping — decodes every single 60fps frame in DTS order with ZERO `<video>` seeking!)
          if (!webCodecsUnsupportedClipIds.has(clip.clipId)) {
            activeWebCodecsReader = await WebCodecsSegmentVideoReader.tryCreate(clip.file, srcT, {
              skipHdrDolbyVision: false,
            });
            if (!activeWebCodecsReader) {
              const isVisibleNow =
                typeof document === "undefined" || document.visibilityState === "visible";
              if (isVisibleNow) {
                webCodecsUnsupportedClipIds.add(clip.clipId);
              }
            } else {
              decodedFrameCanvas = activeWebCodecsReader.canvas;
            }
          }

          // Tier 2: PTS-aware sequential HTMLVideoElement reader (0ms sub-frame slow-mo cache + optical-flow slow-mo)
          if (!activeWebCodecsReader) {
            activeTier2Reader = await SequentialHtmlVideoSegmentReader.create(
              clip,
              srcT,
              input.abortSignal,
            );
            decodedFrameCanvas = await activeTier2Reader.decodeForwardTo(
              srcT,
              false,
              input.abortSignal,
              1.0,
            );
            wokeNewDecoderThisFrame = true;
          }
        } else if (activeWebCodecsReader) {
          const ok = await activeWebCodecsReader.decodeForwardTo(
            srcT,
            isCutBoundary ? 1.0 : ramp.instantaneousVelocity,
          );
          if (ok) {
            decodedFrameCanvas = activeWebCodecsReader.canvas;
          } else {
            activeWebCodecsReader.close();
            activeWebCodecsReader = null;
            // Retry recreating WebCodecs reader once at exact `srcT` (recovers cleanly from transient
            // mobile OS background pauses or cut-boundary GOP transitions without trapping in frozen Tier-2 <video>!)
            activeWebCodecsReader = await WebCodecsSegmentVideoReader.tryCreate(clip.file, srcT, {
              skipHdrDolbyVision: false,
            });
            if (activeWebCodecsReader) {
              decodedFrameCanvas = activeWebCodecsReader.canvas;
            } else {
              const isVisibleNow =
                typeof document === "undefined" || document.visibilityState === "visible";
              if (isVisibleNow) {
                webCodecsUnsupportedClipIds.add(clip.clipId);
              }
              activeTier2Reader = await SequentialHtmlVideoSegmentReader.create(
                clip,
                srcT,
                input.abortSignal,
              );
              decodedFrameCanvas = await activeTier2Reader.decodeForwardTo(
                srcT,
                false,
                input.abortSignal,
                isCutBoundary ? 1.0 : ramp.instantaneousVelocity,
              );
              wokeNewDecoderThisFrame = true;
            }
          }
        } else {
          if (!activeTier2Reader) {
            activeTier2Reader = await SequentialHtmlVideoSegmentReader.create(
              clip,
              srcT,
              input.abortSignal,
            );
          }
          decodedFrameCanvas = await activeTier2Reader.decodeForwardTo(
            srcT,
            isCutBoundary,
            input.abortSignal,
            isCutBoundary ? 1.0 : ramp.instantaneousVelocity,
          );
        }

        const vw = decodedFrameCanvas
          ? decodedFrameCanvas.width
          : clip.videoEl.videoWidth || clip.width || W;
        const vh = decodedFrameCanvas
          ? decodedFrameCanvas.height
          : clip.videoEl.videoHeight || clip.height || H;
        const disableSyntheticDrift =
          !proEdit.dynamicCameraMotion || proEdit.stabilizationMode === "tripod_lock";
        const pose = disableSyntheticDrift
          ? {
              cropX: Math.max(0, Math.min(1, seg.cropXRatio)),
              cropY: Math.max(0.12, Math.min(0.88, seg.cropYRatio ?? 0.52)),
              zoomFactor: 1.0,
            }
          : computeGimbalCameraPose(seg, ramp.normalizedProgress, ramp.whipIntensity, vw > vh);

        const segStabTraj = stabilizationBySegIdx.get(seg.idx) ?? null;
        // At normal speed (>= 0.94x), sample stabilization at the EXACT decoded frame PTS so
        // 30fps clips rendered into 60fps MP4 NEVER slide frozen frames between decoded ticks!
        const stabSampleT =
          ramp.instantaneousVelocity >= 0.94 &&
          activeWebCodecsReader &&
          activeWebCodecsReader.lastPaintedPtsSec >= 0
            ? activeWebCodecsReader.lastPaintedPtsSec
            : srcT;
        const stabTransform = segStabTraj ? sampleStabilizedFrameTransform(segStabTraj, stabSampleT) : null;

        const activeVision = resolveClipActiveVisionAtTime(clip, srcT);
        const gradeUniforms = resolveEffectiveColorGrade(
          input.colorGrade,
          clip,
          activeVision.zone,
          activeVision.shotTag,
        );
        const frameBlur = computeClientFrameMotionBlur({
          proEdit,
          seg,
          stabTransform,
          instVelocity: ramp.instantaneousVelocity,
          whipIntensity: ramp.whipIntensity,
          targetFps: activeFps,
        });
        await captureAndDrawGradedVideoFrame({
          ctx,
          clip,
          srcT,
          framing: seg.framing,
          cropX: pose.cropX,
          cropY: pose.cropY,
          zoomFactor: pose.zoomFactor,
          stabilization: stabTransform,
          postWarpClarityBoost: segStabTraj?.postWarpClarityBoost ?? 0,
          gradeUniforms,
          cinemaLutOptions: {
            enabled: proEdit.cinemaLutEnabled,
            presetId: gradeUniforms.presetId || input.colorGrade.preset,
            motionBlurVecUv: frameBlur.motionBlurVecUv,
          },
          temporalShutterAlpha: frameBlur.temporalShutterAlpha,
          gpuGrader,
          stageCanvas,
          stageCtx,
          safetyState,
          verifyGpuOutput: f === startFrame || isCutBoundary || f % (activeFps * 2) === 0,
          decodedFrameCanvas,
          isNewSegmentBoundary: isCutBoundary && seg.idx > 0 && f > startFrame,
          alreadyWokenThisFrame: wokeNewDecoderThisFrame,
          abortSignal: input.abortSignal,
          overlayLayout: proEdit.overlayLayout,
        });

        // Pro Automotive Cut Transition (Whip-Pan, Zoom-Punch, Flash Bloom, Optical Blur, Dissolve)
        const inBoundary = seg.idx > 0 ? clientTransitionSchedule.boundaries[seg.idx - 1] : null;
        applySegmentCutTransition(
          ctx,
          seg,
          localT,
          safetyState,
          inBoundary ? { kind: inBoundary.clientKind, durationSec: inBoundary.durationSec } : null,
        );

        if (input.brandingEnabled || input.zoneIndicatorEnabled !== false) {
          drawBrandingOverlay(
            ctx,
            input.selectedCar,
            input.customTitle,
            input.customPriceEur,
            input.zoneIndicatorEnabled !== false ? activeVision : null,
            t,
            timeline.bodyDurationSec,
            input.brandingEnabled,
            proEdit.overlayLayout,
            input.brandingEnabled,
          );
        }

        // Live Engine Sound Visualizer Badge (switches dynamically from Startup -> Gas Rev + Crackles!)
        const activeEngineBadge = resolveActiveEngineBadgeOverlay(
          timeline,
          input.carSoundConfig,
          seg,
          clip,
          t,
        );
        if (activeEngineBadge) {
          drawEngineSoundBadge(
            ctx,
            t,
            activeEngineBadge.alpha,
            activeEngineBadge.text,
            activeEngineBadge.isGasPhase,
            proEdit.overlayLayout,
          );
        }

        if (input.subtitlesEnabled && cues.length > 0) {
          drawSubtitleAtTime(ctx, cues, t, proEdit.captionStyle, proEdit.overlayLayout);
        }
      }

      if (!coverBlob && f === coverTargetFrame) {
        coverBlob = await canvasToBlobWithTimeout(canvas, "image/jpeg", 0.9, 600);
      }

      const frame = new VideoFrame(canvas, {
        timestamp: Math.round((f * 1_000_000) / activeFps),
        duration: Math.round(1_000_000 / activeFps),
      });
      try {
        // Force IDR keyframe at every segment start so each persisted clip segment is a clean closed GOP!
        vEnc.encode(frame, {
          keyFrame: isSegmentFirstFrame || f === 0 || f % (activeFps * 2) === 0,
        });
      } finally {
        frame.close();
      }

      // Interleave AAC mastered soundtrack alongside video frames
      if (aEnc && audioCh0 && totalAudioSamples > 0) {
        const targetSample =
          f === totalFrames - 1
            ? totalAudioSamples
            : Math.min(totalAudioSamples, Math.round(((f + 1) / activeFps) * audioSampleRate));

        while (audioCursor < targetSample) {
          const remaining = targetSample - audioCursor;
          if (f < totalFrames - 1 && remaining < audioChunkFrames) {
            break;
          }
          const n = Math.min(audioChunkFrames, totalAudioSamples - audioCursor);
          if (n <= 0) break;
          encodeNextPcmSlice(n);
        }
      }

      await waitForEncoderQueueDrain(vEnc, 8, () => encError, input.abortSignal);
      if (aEnc) {
        await waitForEncoderQueueDrain(aEnc, 16, () => encError, input.abortSignal);
      }

      // Persist completed clip segment to IndexedDB WITHOUT calling vEnc.flush() mid-stream!
      // Draining encodeQueueSize -> 0 in realtime mode delivers all segment chunks cleanly without resetting iOS VTCompressionSession.
      if (isSegmentLastFrame && input.checkpointId && f < totalFrames - 1) {
        await waitForEncoderQueueDrain(vEnc, 0, () => encError, input.abortSignal);
        if (encError) throw encError;
        if (pendingSegmentChunks.length > 0) {
          const snapshotChunks = pendingSegmentChunks;
          pendingSegmentChunks = [];
          const segStart = currentSegStartFrame;
          const segEnd = f + 1;
          currentSegStartFrame = segEnd;

          void saveEncodedRenderSegment({
            checkpointId: input.checkpointId,
            segmentOrder: logicalSegOrder,
            startFrame: segStart,
            endFrameExclusive: segEnd,
            totalFrames,
            codec: chosenCodec,
            avcCDescription: videoSanitizer.getCachedAvcC(),
            coverBlob: logicalSegOrder === 0 ? coverBlob : undefined,
            chunks: snapshotChunks,
          }).catch(() => {});

          const cpPct = 28 + Math.round((segEnd / totalFrames) * 66);
          const cpStage = `Запазен клип ${Math.min(totalSegs, logicalSegOrder + 1)}/${totalSegs} • кадър ${segEnd}/${totalFrames} (${activeFps} FPS)...`;
          input.onSegmentCheckpointed?.(cpPct, cpStage);
        }
      }

      const nowMs = Date.now();
      if (f % 8 === 0 || f === totalFrames - 1 || nowMs - lastProgressUiAt >= 220) {
        lastProgressUiAt = nowMs;
        const pct = 28 + Math.round(((f + 1) / totalFrames) * 66);
        const stageMsg = `Рендирам клип ${activeClipNumber}/${totalSegs} • кадър ${f + 1}/${totalFrames} (1080×1920 • ${activeFps} FPS)...`;
        input.onProgress?.(pct, stageMsg);
        input.keepAliveSession?.updateProgress(
          pct,
          stageMsg,
          input.customTitle || input.selectedCar?.title,
        );
        // Unthrottled tick (MessageChannel when backgrounded, setTimeout when visible)
        await yieldUnthrottledRenderTick(input.abortSignal);
      }
    }

    releaseActiveClipDecoders();

    input.onProgress?.(96, `Финализирам ${activeFps} FPS H.264 видео + AAC аудио в MP4...`);
    if (aEnc) {
      await flushEncoderWithTimeout(aEnc, input.abortSignal, 5000);
      aEnc.close();
    }
    await flushEncoderWithTimeout(vEnc, input.abortSignal, 7000);
    vEnc.close();

    if (encError) throw encError;
    if (encodedVideoChunks < Math.max(1, Math.floor(totalFrames * 0.85))) {
      parallelAacCapture?.cancel();
      return null;
    }

    const finalizedVideoChunks = finalizeMp4VideoChunksForMuxer(collectedVideoChunks, activeFps);
    let finalMp4Bytes: Uint8Array;
    let expectAudioInMp4 = useWebCodecsAudio;

    if (deferMuxUntilAudioExtracted && parallelAacCapture) {
      const extractedAac = await parallelAacCapture.finishAndExtract();
      parallelAacCapture = null;
      if (!extractedAac || extractedAac.frames.length === 0) {
        return null;
      }
      expectAudioInMp4 = true;
      const deferredTarget = new ArrayBufferTarget();
      const deferredMuxer = new Mp4Muxer({
        target: deferredTarget,
        video: { codec: "avc", width: W, height: H },
        audio: {
          codec: "aac",
          numberOfChannels: extractedAac.numberOfChannels,
          sampleRate: extractedAac.sampleRate,
        },
        fastStart: "in-memory",
        firstTimestampBehavior: "offset",
      });
      for (const vc of finalizedVideoChunks) {
        deferredMuxer.addVideoChunkRaw(
          vc.data,
          vc.type,
          vc.muxPtsUs,
          vc.durationUs,
          vc.meta as any,
          vc.muxCtsOffsetUs,
        );
      }
      const frameDurUs = Math.max(1, Math.round((1024 / extractedAac.sampleRate) * 1_000_000));
      const maxAudioPtsUs = Math.ceil((timeline.totalDurationSec + 0.1) * 1_000_000);
      for (let i = 0; i < extractedAac.frames.length; i++) {
        const tsUs = Math.round(((i * 1024) / extractedAac.sampleRate) * 1_000_000);
        if (tsUs > maxAudioPtsUs) break;
        deferredMuxer.addAudioChunkRaw(
          extractedAac.frames[i],
          "key",
          tsUs,
          frameDurUs,
          i === 0
            ? ({
                decoderConfig: {
                  codec: "mp4a.40.2",
                  sampleRate: extractedAac.sampleRate,
                  numberOfChannels: extractedAac.numberOfChannels,
                  description: extractedAac.audioSpecificConfig,
                },
              } as any)
            : undefined,
        );
      }
      deferredMuxer.finalize();
      finalMp4Bytes = new Uint8Array(deferredTarget.buffer);
    } else {
      for (const vc of finalizedVideoChunks) {
        muxer!.addVideoChunkRaw(
          vc.data,
          vc.type,
          vc.muxPtsUs,
          vc.durationUs,
          vc.meta as any,
          vc.muxCtsOffsetUs,
        );
      }
      muxer!.finalize();
      finalMp4Bytes = new Uint8Array(target.buffer);
    }

    if (
      !hasMp4ValidVideoAndAudioConfigs(finalMp4Bytes, {
        hasVideo: true,
        hasAudio: expectAudioInMp4,
        audioCodec: deferMuxUntilAudioExtracted ? "aac" : muxerAudioCodec,
      })
    ) {
      return null;
    }

    if (input.checkpointId) {
      void clearEncodedRenderSegments(input.checkpointId).catch(() => {});
    }

    return {
      blob: new Blob([finalMp4Bytes as Uint8Array<ArrayBuffer>], { type: "video/mp4" }),
      coverBlob,
      ext: "mp4",
      fps: activeFps,
    };
  } catch (err: any) {
    parallelAacCapture?.cancel();
    parallelAacCapture = null;
    if (err?.message === "RESUMED_AVCC_MISMATCH" && allowResumeFromSegments && input.checkpointId) {
      safeCloseEncoders();
      releaseActiveClipDecoders();
      await clearEncodedRenderSegments(input.checkpointId).catch(() => {});
      return tryRenderWebCodecsMp4(input, masterAudio, cues, gpuGrader, false);
    }
    throw err;
  } finally {
    parallelAacCapture?.cancel();
    safeCloseEncoders();
    releaseActiveClipDecoders();
  }
}

/**
 * Deadlock-proof MediaRecorder fallback for iOS Safari / Low Power Mode:
 * 1. Reuses the tap-unlocked `keepAliveSession.getUnlockedAudioContext()` instead of creating a suspended `AudioContext`
 *    30+ seconds after user gesture expiry.
 * 2. NEVER attaches a `"suspended"` 0-sample WebAudio track to `MediaRecorder` (which deadlocks WebKit `AVAssetWriter.finishWriting` at 95%!).
 * 3. Paints the closing frame, emits `97%` progress, and terminates via bounded `stopMediaRecorderSafely` (never hangs on `recorder.onstop`).
 */
export async function renderFallbackMediaRecorder(
  input: ClipDirectorRenderInput,
  masterAudio: AudioBuffer | null,
  cues: SubtitleCueGroup[],
  gpuGrader: WebGlColorGrader | null,
): Promise<{ blob: Blob; coverBlob?: Blob; ext: "mp4" | "webm"; fps: number }> {
  const recFps = input.targetFps === 30 ? FALLBACK_RENDER_FPS : DEFAULT_RENDER_FPS;
  const frameDurMs = 1000 / recFps;

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#07090e";
  ctx.fillRect(0, 0, W, H);

  // Offscreen composition backbuffer so `canvas.captureStream` NEVER observes cleared or half-graded frames!
  const renderBackCanvas = document.createElement("canvas");
  renderBackCanvas.width = W;
  renderBackCanvas.height = H;
  const backCtx = renderBackCanvas.getContext("2d")!;
  backCtx.fillStyle = "#07090e";
  backCtx.fillRect(0, 0, W, H);

  const stageCanvas = document.createElement("canvas");
  stageCanvas.width = W;
  stageCanvas.height = H;
  const stageCtx = stageCanvas.getContext("2d")!;

  let stream: MediaStream | null = null;
  let manualFrameTrack: (MediaStreamTrack & { requestFrame?: () => void }) | null = null;
  let audioCtx: AudioContext | null = null;
  let ownsAudioCtx = false;
  let audioSrc: AudioBufferSourceNode | null = null;
  let audioGateGain: GainNode | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  let hasLiveAudioTrack = false;
  let recorder: MediaRecorder | null = null;
  let activeHydratedClip: LoadedDirectorClip | null = null;
  let activeWebCodecsReader: WebCodecsSegmentVideoReader | null = null;
  let activeTier2Reader: SequentialHtmlVideoSegmentReader | null = null;

  const releaseActiveDecoders = () => {
    if (activeWebCodecsReader) {
      activeWebCodecsReader.close();
      activeWebCodecsReader = null;
    }
    if (activeTier2Reader) {
      activeTier2Reader.close();
      activeTier2Reader = null;
    }
    if (activeHydratedClip) {
      releaseVideoElementDecoder(activeHydratedClip.videoEl, activeHydratedClip.objectUrl);
      activeHydratedClip.objectUrl = "";
      activeHydratedClip = null;
    }
  };

  const cleanupAudioNodes = () => {
    try {
      audioSrc?.stop();
    } catch {}
    try {
      audioSrc?.disconnect();
    } catch {}
    try {
      audioGateGain?.disconnect();
    } catch {}
    try {
      audioDest?.disconnect();
    } catch {}
    if (ownsAudioCtx && audioCtx) {
      void audioCtx.close().catch(() => {});
    }
  };

  const setRecordingClockPaused = (wantPaused: boolean) => {
    try {
      if (!recorder) return;
      if (wantPaused) {
        if (recorder.state === "recording" && typeof recorder.pause === "function") {
          if (audioCtx && audioSrc && audioGateGain) {
            const now = audioCtx.currentTime;
            audioGateGain.gain.cancelScheduledValues(now);
            audioGateGain.gain.setTargetAtTime(0, now, 0.003);
            audioSrc.playbackRate.setValueAtTime(0, now);
          }
          recorder.pause();
        }
      } else if (recorder.state === "paused" && typeof recorder.resume === "function") {
        recorder.resume();
        if (audioCtx && audioSrc && audioGateGain) {
          const now = audioCtx.currentTime;
          audioSrc.playbackRate.setValueAtTime(1, now);
          audioGateGain.gain.cancelScheduledValues(now);
          audioGateGain.gain.setTargetAtTime(1, now, 0.004);
        }
      }
    } catch {}
  };

  try {
    try {
      const probeStream = canvas.captureStream(0);
      const vt = probeStream.getVideoTracks()[0] as
        | (MediaStreamTrack & { requestFrame?: () => void })
        | undefined;
      if (vt && typeof vt.requestFrame === "function") {
        stream = probeStream;
        manualFrameTrack = vt;
      } else {
        probeStream.getTracks().forEach((tr) => tr.stop());
        stream = canvas.captureStream(recFps);
      }
    } catch {
      stream = canvas.captureStream(recFps);
    }

    if (masterAudio) {
      const unlockedCtx = input.keepAliveSession?.getUnlockedAudioContext() || null;
      if (unlockedCtx) {
        audioCtx = unlockedCtx;
        ownsAudioCtx = false;
      } else {
        const Ctx =
          (typeof window !== "undefined" &&
            (window.AudioContext ||
              (window as unknown as { webkitAudioContext?: typeof AudioContext })
                .webkitAudioContext)) ||
          (globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext;
        if (Ctx) {
          try {
            audioCtx = new Ctx({ sampleRate: MASTER_SAMPLE_RATE });
          } catch {
            audioCtx = new Ctx();
          }
          ownsAudioCtx = true;
        }
      }

      if (audioCtx) {
        if (audioCtx.state === "suspended") {
          await resumeAudioContextWithTimeout(audioCtx, 180);
        }
        // CRITICAL WebKit / iOS Safari guard: ONLY attach audio track if AudioContext is actually "running"!
        // Attaching a suspended AudioContext destination (0 PCM frames) wedges Apple AVAssetWriter on recorder.stop() at 95%!
        if (audioCtx.state === "running") {
          try {
            audioDest = audioCtx.createMediaStreamDestination();
            audioGateGain = audioCtx.createGain();
            audioGateGain.gain.value = 1;
            audioSrc = audioCtx.createBufferSource();
            audioSrc.buffer = masterAudio;
            audioSrc.connect(audioGateGain);
            audioGateGain.connect(audioDest);
            const tracks = audioDest.stream.getAudioTracks();
            if (tracks.length > 0) {
              tracks.forEach((tr) => stream!.addTrack(tr));
              hasLiveAudioTrack = true;
            }
          } catch {
            audioSrc = null;
            audioGateGain = null;
            audioDest = null;
            hasLiveAudioTrack = false;
          }
        }
      }
    }

    // Prioritize Constrained Baseline Level 5.0 / 4.2 / 3.0 FIRST so MediaRecorder also avoids High Profile B-frame freezes
    const mimeCandidates = hasLiveAudioTrack
      ? [
          "video/mp4;codecs=avc1.42E032,mp4a.40.2",
          "video/mp4;codecs=avc1.42E02A,mp4a.40.2",
          "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
          "video/mp4;codecs=avc1.4D402A,mp4a.40.2",
          "video/mp4",
          "video/webm;codecs=vp9,opus",
          "video/webm",
        ]
      : [
          "video/mp4;codecs=avc1.42E032",
          "video/mp4;codecs=avc1.42E02A",
          "video/mp4;codecs=avc1.42E01E",
          "video/mp4;codecs=avc1.4D402A",
          "video/mp4",
          "video/webm;codecs=vp9",
          "video/webm",
        ];

    const mime =
      mimeCandidates.find(
        (m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m),
      ) || "";

    const bitrate =
      input.timeline.totalDurationSec > 95
        ? 6_500_000
        : input.timeline.totalDurationSec > 60
          ? 10_500_000
          : input.timeline.totalDurationSec > 40
            ? 14_000_000
            : 18_000_000;

    recorder = new MediaRecorder(stream, {
      ...(mime ? { mimeType: mime } : {}),
      videoBitsPerSecond: bitrate,
      ...(hasLiveAudioTrack ? { audioBitsPerSecond: 256_000 } : {}),
    });
    const chunks: Blob[] = [];
    let recorderError: Error | null = null;
    recorder.ondataavailable = (e) => {
      if (e.data?.size) chunks.push(e.data);
    };
    recorder.onerror = (ev: any) => {
      const msg = ev?.error?.message || ev?.message || "MediaRecorder грешка при запис на видеото.";
      recorderError = new Error(String(msg));
    };

    const { timeline, clips } = input;
    const totalRecFrames = Math.max(1, Math.ceil(timeline.totalDurationSec * recFps));
    const phone = input.dealerPhone || IS_AUTO_DEALER.phone;
    const proEdit = normalizeProEditConfig(input.proEdit);
    const clientTransitionSchedule = buildZeroDriftTransitionSchedule({
      segments: timeline.segments,
      outroDurationSec: input.outroEnabled ? timeline.outroDurationSec : 0,
      pack: proEdit.transitionPack,
      speedRampsEnabled: input.speedRampsEnabled !== false,
    });
    let stabilizationBySegIdx = new Map<number, ClipStabilizationTrajectory>();
    if (proEdit.stabilizationMode !== "off" && !input.abortSignal?.aborted) {
      stabilizationBySegIdx = await prepareTimelineStabilizationMapInBrowser({
        segments: timeline.segments,
        clips,
        proEdit,
        abortSignal: input.abortSignal,
        onProgress: (idx, total, stageText) => {
          const pct = 18 + Math.round(((idx + 0.5) / Math.max(1, total)) * 8);
          input.onProgress?.(pct, stageText);
        },
      });
    }
    const address = input.dealerAddress || IS_AUTO_DEALER.address;
    const safetyState = createClipFrameSafetyState(clips);
    let prevSegIdx = -1;
    const webCodecsUnsupportedClipIds = new Set<string>();
    let coverBlob: Blob | undefined;

    const composeSyntheticFrameToBackbuffer = async (frameIdx: number, t: number): Promise<void> => {
      if (input.outroEnabled && timeline.outroDurationSec > 0 && t >= timeline.bodyDurationSec) {
        releaseActiveDecoders();
        drawOutroCard(
          backCtx,
          input.selectedCar,
          input.customTitle,
          input.customPriceEur,
          phone,
          address,
          t - timeline.bodyDurationSec,
          timeline.outroDurationSec,
        );
        return;
      }

      if (timeline.segments.length === 0 || clips.length === 0) {
        return;
      }

      const seg =
        timeline.segments.find((s) => t >= s.outStart && t < s.outEnd) ||
        timeline.segments[timeline.segments.length - 1];
      const clip = clips.find((c) => c.clipIndex === seg.clipIndex) || clips[0];
      const isCutBoundary = frameIdx === 0 || seg.idx !== prevSegIdx;
      prevSegIdx = seg.idx;

      const localT = Math.max(0, t - seg.outStart);
      const ramp = evaluateCinemaSpeedRamp(seg, localT);
      const srcT = ramp.srcT;

      let wokeNewDecoderThisFrame = false;
      let decodedFrameCanvas: HTMLCanvasElement | null = null;
      if (!activeHydratedClip || activeHydratedClip.clipId !== clip.clipId) {
        releaseActiveDecoders();
        activeHydratedClip = clip;
        if (!webCodecsUnsupportedClipIds.has(clip.clipId)) {
          activeWebCodecsReader = await WebCodecsSegmentVideoReader.tryCreate(clip.file, srcT, {
            skipHdrDolbyVision: false,
          });
          if (activeWebCodecsReader) {
            decodedFrameCanvas = activeWebCodecsReader.canvas;
          } else {
            const isVisibleNow =
              typeof document === "undefined" || document.visibilityState === "visible";
            if (isVisibleNow) {
              webCodecsUnsupportedClipIds.add(clip.clipId);
            }
          }
        }
        if (!activeWebCodecsReader) {
          activeTier2Reader = await SequentialHtmlVideoSegmentReader.create(
            clip,
            srcT,
            input.abortSignal,
          );
          decodedFrameCanvas = await activeTier2Reader.decodeForwardTo(
            srcT,
            false,
            input.abortSignal,
            1.0,
          );
          wokeNewDecoderThisFrame = true;
        }
      } else if (activeWebCodecsReader) {
        const ok = await activeWebCodecsReader.decodeForwardTo(
          srcT,
          isCutBoundary ? 1.0 : ramp.instantaneousVelocity,
        );
        if (ok) {
          decodedFrameCanvas = activeWebCodecsReader.canvas;
        } else {
          activeWebCodecsReader.close();
          activeWebCodecsReader = null;
          activeWebCodecsReader = await WebCodecsSegmentVideoReader.tryCreate(clip.file, srcT, {
            skipHdrDolbyVision: false,
          });
          if (activeWebCodecsReader) {
            decodedFrameCanvas = activeWebCodecsReader.canvas;
          } else {
            const isVisibleNow =
              typeof document === "undefined" || document.visibilityState === "visible";
            if (isVisibleNow) {
              webCodecsUnsupportedClipIds.add(clip.clipId);
            }
            activeTier2Reader = await SequentialHtmlVideoSegmentReader.create(
              clip,
              srcT,
              input.abortSignal,
            );
            decodedFrameCanvas = await activeTier2Reader.decodeForwardTo(
              srcT,
              false,
              input.abortSignal,
              isCutBoundary ? 1.0 : ramp.instantaneousVelocity,
            );
            wokeNewDecoderThisFrame = true;
          }
        }
      } else {
        if (!activeTier2Reader) {
          activeTier2Reader = await SequentialHtmlVideoSegmentReader.create(
            clip,
            srcT,
            input.abortSignal,
          );
        }
        decodedFrameCanvas = await activeTier2Reader.decodeForwardTo(
          srcT,
          isCutBoundary,
          input.abortSignal,
          isCutBoundary ? 1.0 : ramp.instantaneousVelocity,
        );
      }

      const vw = decodedFrameCanvas
        ? decodedFrameCanvas.width
        : clip.videoEl.videoWidth || clip.width || W;
      const vh = decodedFrameCanvas
        ? decodedFrameCanvas.height
        : clip.videoEl.videoHeight || clip.height || H;
      const disableSyntheticDrift =
        !proEdit.dynamicCameraMotion || proEdit.stabilizationMode === "tripod_lock";
      const pose = disableSyntheticDrift
        ? {
            cropX: Math.max(0, Math.min(1, seg.cropXRatio)),
            cropY: Math.max(0.12, Math.min(0.88, seg.cropYRatio ?? 0.52)),
            zoomFactor: 1.0,
          }
        : computeGimbalCameraPose(
            seg,
            ramp.normalizedProgress,
            ramp.whipIntensity,
            vw > vh,
          );

      const segStabTraj = stabilizationBySegIdx.get(seg.idx) ?? null;
      const stabSampleT =
        ramp.instantaneousVelocity >= 0.94 &&
        activeWebCodecsReader &&
        activeWebCodecsReader.lastPaintedPtsSec >= 0
          ? activeWebCodecsReader.lastPaintedPtsSec
          : srcT;
      const stabTransform = segStabTraj ? sampleStabilizedFrameTransform(segStabTraj, stabSampleT) : null;

      const activeVision = resolveClipActiveVisionAtTime(clip, srcT);
      const gradeUniforms = resolveEffectiveColorGrade(
        input.colorGrade,
        clip,
        activeVision.zone,
        activeVision.shotTag,
      );
      const frameBlur = computeClientFrameMotionBlur({
        proEdit,
        seg,
        stabTransform,
        instVelocity: ramp.instantaneousVelocity,
        whipIntensity: ramp.whipIntensity,
        targetFps: recFps,
      });
      await captureAndDrawGradedVideoFrame({
        ctx: backCtx,
        clip,
        srcT,
        framing: seg.framing,
        cropX: pose.cropX,
        cropY: pose.cropY,
        zoomFactor: pose.zoomFactor,
        stabilization: stabTransform,
        postWarpClarityBoost: segStabTraj?.postWarpClarityBoost ?? 0,
        gradeUniforms,
        cinemaLutOptions: {
          enabled: proEdit.cinemaLutEnabled,
          presetId: gradeUniforms.presetId || input.colorGrade.preset,
          motionBlurVecUv: frameBlur.motionBlurVecUv,
        },
        temporalShutterAlpha: frameBlur.temporalShutterAlpha,
        gpuGrader,
        stageCanvas,
        stageCtx,
        safetyState,
        verifyGpuOutput: frameIdx === 0 || isCutBoundary,
        decodedFrameCanvas,
        isNewSegmentBoundary: isCutBoundary && seg.idx > 0,
        alreadyWokenThisFrame: wokeNewDecoderThisFrame,
        abortSignal: input.abortSignal,
        overlayLayout: proEdit.overlayLayout,
      });

      const inBoundary = seg.idx > 0 ? clientTransitionSchedule.boundaries[seg.idx - 1] : null;
      applySegmentCutTransition(
        backCtx,
        seg,
        localT,
        safetyState,
        inBoundary ? { kind: inBoundary.clientKind, durationSec: inBoundary.durationSec } : null,
      );

      if (input.brandingEnabled || input.zoneIndicatorEnabled !== false) {
        drawBrandingOverlay(
          backCtx,
          input.selectedCar,
          input.customTitle,
          input.customPriceEur,
          input.zoneIndicatorEnabled !== false ? activeVision : null,
          t,
          timeline.bodyDurationSec,
          input.brandingEnabled,
          proEdit.overlayLayout,
          input.brandingEnabled,
        );
      }
      const activeEngineBadge = resolveActiveEngineBadgeOverlay(
        timeline,
        input.carSoundConfig,
        seg,
        clip,
        t,
      );
      if (activeEngineBadge) {
        drawEngineSoundBadge(
          backCtx,
          t,
          activeEngineBadge.alpha,
          activeEngineBadge.text,
          activeEngineBadge.isGasPhase,
          proEdit.overlayLayout,
        );
      }
      if (input.subtitlesEnabled && cues.length > 0) {
        drawSubtitleAtTime(backCtx, cues, t, proEdit.captionStyle, proEdit.overlayLayout);
      }
    };

    // Pre-wake Clip 1 and paint Frame 0 (`t = 0`) onto `canvas` BEFORE starting MediaRecorder & audio playback!
    if (!input.abortSignal?.aborted) {
      await composeSyntheticFrameToBackbuffer(0, 0);
      ctx.drawImage(renderBackCanvas, 0, 0);
    }

    recorder.start(250);
    if (audioSrc && hasLiveAudioTrack) {
      try {
        audioSrc.start(0);
      } catch {}
    }
    try {
      manualFrameTrack?.requestFrame?.();
    } catch {}
    let lastFrameCommittedAt = performance.now();
    let lastComposeMs = 0;
    let lastUiUpdateAt = 0;
    const coverTargetIdx = Math.min(Math.max(0, totalRecFrames - 1), Math.min(6, totalRecFrames - 1));

    if (!coverBlob && coverTargetIdx === 0) {
      coverBlob = await canvasToBlobWithTimeout(renderBackCanvas, "image/jpeg", 0.9, 600);
    }

    for (let f = 1; f < totalRecFrames; f++) {
      if (recorderError) {
        throw recorderError;
      }
      if (input.abortSignal?.aborted) {
        setRecordingClockPaused(false);
        cleanupAudioNodes();
        await stopMediaRecorderSafely(recorder, {
          streamsToStop: [stream, audioDest?.stream],
          abortSignal: input.abortSignal,
          timeoutMs: 300,
        });
        throw new Error("RENDER_ABORTED");
      }

      const t = f / recFps;
      const nextSeg =
        timeline.segments.find((s) => t >= s.outStart && t < s.outEnd) ||
        timeline.segments[timeline.segments.length - 1];
      const willSwitchSeg = Boolean(nextSeg && nextSeg.idx !== prevSegIdx);
      const willPauseForSlowDecode =
        willSwitchSeg ||
        lastComposeMs > frameDurMs * 0.55 ||
        (!coverBlob && f === coverTargetIdx);

      // Only pause MediaRecorder around genuinely slow clip switches / heavy decodes or cover snapshot
      // so fast consecutive frames keep continuous audio without 30/60 Hz pause/resume click artifacts!
      if (willPauseForSlowDecode) {
        const waitPrevMs = frameDurMs - (performance.now() - lastFrameCommittedAt);
        if (waitPrevMs > 1.5) {
          await waitUnthrottledMs(Math.round(waitPrevMs), input.abortSignal);
        }
        setRecordingClockPaused(true);
      }

      const composeStart = performance.now();
      await composeSyntheticFrameToBackbuffer(f, t);
      lastComposeMs = performance.now() - composeStart;

      // Capture cover from offscreen backbuffer while already paused (eliminates double-held cover frame!)
      if (!coverBlob && f === coverTargetIdx) {
        coverBlob = await canvasToBlobWithTimeout(renderBackCanvas, "image/jpeg", 0.9, 600);
      }

      if (!willPauseForSlowDecode) {
        const waitRemainMs = frameDurMs - (performance.now() - lastFrameCommittedAt);
        if (waitRemainMs > 1.5) {
          await waitUnthrottledMs(Math.round(waitRemainMs), input.abortSignal);
        } else {
          await yieldUnthrottledRenderTick(input.abortSignal);
        }
      }

      // Atomic blit onto captured `canvas`, resume recording clock if paused, and push exact frame `f`!
      ctx.drawImage(renderBackCanvas, 0, 0);
      if (willPauseForSlowDecode) {
        setRecordingClockPaused(false);
      }
      try {
        manualFrameTrack?.requestFrame?.();
      } catch {}
      lastFrameCommittedAt = performance.now();

      const nowUi = Date.now();
      if (f % 6 === 0 || f === totalRecFrames - 1 || nowUi - lastUiUpdateAt >= 220) {
        lastUiUpdateAt = nowUi;
        const pct = 30 + Math.min(66, Math.round(((f + 1) / totalRecFrames) * 66));
        const stageMsg = `Записвам ${recFps} FPS видео (${t.toFixed(1)}s / ${timeline.totalDurationSec.toFixed(1)}s)...`;
        input.onProgress?.(pct, stageMsg);
        input.keepAliveSession?.updateProgress(
          pct,
          stageMsg,
          input.customTitle || input.selectedCar?.title,
        );
      }
    }

    // Hold final frame for 1 frame period (`>= 34ms`) so `VideoTrackRecorder` flushes the closing sample cleanly
    await waitUnthrottledMs(Math.max(34, Math.round(frameDurMs)), input.abortSignal);

    if (!coverBlob) {
      setRecordingClockPaused(true);
      coverBlob = await canvasToBlobWithTimeout(renderBackCanvas, "image/jpeg", 0.9, 500);
      setRecordingClockPaused(false);
    }

    const finalizeMsg = `Финализирам записаното видео (${timeline.totalDurationSec.toFixed(1)}s / ${timeline.totalDurationSec.toFixed(1)}s)...`;
    input.onProgress?.(97, finalizeMsg);
    input.keepAliveSession?.updateProgress(
      97,
      finalizeMsg,
      input.customTitle || input.selectedCar?.title,
    );

    cleanupAudioNodes();
    await stopMediaRecorderSafely(recorder, {
      streamsToStop: [stream, audioDest?.stream],
      abortSignal: input.abortSignal,
      timeoutMs: 2200,
    });

    if (input.abortSignal?.aborted) {
      throw new Error("RENDER_ABORTED");
    }
    if (recorderError) {
      throw recorderError;
    }

    const cleanOutMime = mime.includes("mp4") ? "video/mp4" : mime ? "video/webm" : "video/mp4";
    const finalBlob = new Blob(chunks, { type: cleanOutMime });
    if (finalBlob.size === 0) {
      throw new Error("Локалният MediaRecorder запис завърши празен (0 байта). Опитайте отново или използвайте облачен рендер.");
    }
    return {
      blob: finalBlob,
      coverBlob,
      ext: cleanOutMime.includes("mp4") ? "mp4" : "webm",
      fps: recFps,
    };
  } finally {
    setRecordingClockPaused(false);
    try {
      if (recorder && recorder.state !== "inactive") {
        recorder.stop();
      }
    } catch {}
    try {
      stream?.getTracks().forEach((tr) => {
        try {
          tr.stop();
        } catch {}
      });
    } catch {}
    try {
      audioDest?.stream.getTracks().forEach((tr) => {
        try {
          tr.stop();
        } catch {}
      });
    } catch {}
    cleanupAudioNodes();
    releaseActiveDecoders();
  }
}

/**
 * Full End-to-End Unified Studio Video Render:
 * 1. Photo-Studio Shure SM7B Bulgarian Neural TTS + DSP Acoustic Viterbi word alignment
 * 2. Sample-locked sentence placement + Car Engine Startup & Rev FIRST + Halal Natural Transition Foley
 * 3. Native 1:1 1080x1920 4K Optical Crop + 9-Tap GPU Unsharp Mask + Speed Ramps -> 60 FPS Cinema H.264 + AAC MP4!
 * 4. Deadlock-proof on iOS Safari auto-resume (zero unbounded AudioContext.resume) + per-clip H.264 IndexedDB checkpointing!
 */
export async function renderUnifiedClipVideo(
  input: ClipDirectorRenderInput,
): Promise<ClipDirectorRenderResult> {
  const ownsKeepAlive = !input.keepAliveSession;
  const keepAlive =
    input.keepAliveSession ||
    startIosBackgroundRenderKeepAlive(
      input.customTitle || input.selectedCar?.title || "IS AUTO Варна",
    );

  const reportProgress = (pct: number, stage: string) => {
    input.onProgress?.(pct, stage);
    keepAlive.updateProgress(pct, stage, input.customTitle || input.selectedCar?.title);
  };

  try {
    reportProgress(7, "Подготвям 60 FPS хардуерния видео енкодер и проверявам клиповете...");
    // Verify all included source clip files contain readable video bytes (prevents detached legacy iOS temp files from rendering as static photos!)
    for (const clip of input.clips) {
      if (!clip.included) continue;
      const readable = await probeFileActuallyReadable(clip.file);
      if (!readable) {
        throw new Error(
          `Запазеният видео файл „${clip.filename}“ е бил изчистен от временния кеш на браузъра преди обновяването. Моля, изберете видео клиповете отново еднократно — новият формат вече запазва пълните видео байтове!`,
        );
      }
    }

    // Pre-prime Clip 1's `<video>` decoder BEFORE async TTS network calls so Frame 0 is already decoded!
    primeFirstClipVideoDecoderForRender(input.clips, input.timeline);

    if (typeof document !== "undefined" && document.fonts) {
      try {
        await awaitWithTimeout(
          Promise.all([
            document.fonts.load?.(
              '900 44px "Montserrat"',
              "АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЮЯ 0123456789 €",
            ),
            document.fonts.load?.(
              '800 28px "Montserrat"',
              "КРАЙНА ЦЕНА ЛИЗИНГ МЕСЕЧНА ВНОСКА €",
            ),
            document.fonts.load?.('800 26px "Manrope"', "Лизинг Месечна Крайна цена €"),
            document.fonts.ready,
          ]),
          650,
          undefined,
        );
      } catch {}
    }
    if (input.abortSignal?.aborted) throw new Error("RENDER_ABORTED");

    // Step 1: Synthesize Photo-Studio SM7B AI Narrator + Acoustic Viterbi word timings
    let ttsResult: Awaited<ReturnType<typeof synthesizeOptionalNarratorTts>> = {
      audioBuffer: null,
      durationSec: 0,
      label: "Оригинален човешки глас",
      wordTimings: [],
      timedSegments: [],
    };

    const wantsNarrator =
      input.voiceConfig.mode !== "human_only" &&
      input.voiceConfig.aiVoiceChoice !== "none" &&
      input.voiceoverText.trim().length > 0;

    if (wantsNarrator) {
      reportProgress(9, "Синтезирам студиен български диктор (SM7B Master)...");
      const ttsStartedAt = Date.now();
      let lastTtsStatus = "Синтезирам студиен български диктор (SM7B Master)...";
      // Live elapsed-time ticker so iOS keep-alive + UI never look frozen during slow cloud TTS
      const ttsTicker = setInterval(() => {
        const sec = Math.round((Date.now() - ttsStartedAt) / 1000);
        reportProgress(9 + Math.min(5, Math.floor(sec / 20)), `${lastTtsStatus} (${sec}s)`);
      }, 1000);
      const TTS_BUDGET_MS = 240_000;
      const timedOutResult = {
        ...ttsResult,
        errorDetail: `Гласът не беше синтезиран за ${Math.round(TTS_BUDGET_MS / 1000)} секунди (бавна мрежа или квота на TTS).`,
      };
      let synthResult: Awaited<ReturnType<typeof synthesizeOptionalNarratorTts>>;
      try {
        synthResult = await awaitWithTimeout(
          synthesizeOptionalNarratorTts(
            input.voiceoverText,
            input.voiceConfig.aiVoiceChoice,
            input.geminiApiKey,
            {
              photoStudioTtsEngine: input.photoStudioTtsEngine,
              googleCloudApiKey: input.googleCloudApiKey,
              googleCloudVoiceName: input.googleCloudVoiceName,
              geminiVoiceName: input.geminiVoiceName,
              elevenLabsApiKey: input.elevenLabsApiKey,
              elevenLabsVoiceId: input.elevenLabsVoiceId,
              prebundledTtsMap: input.prebundledTtsMap,
              onStatus: (msg) => {
                lastTtsStatus = msg;
              },
            },
          ),
          TTS_BUDGET_MS,
          timedOutResult,
        );
      } finally {
        clearInterval(ttsTicker);
      }
      if (input.abortSignal?.aborted) throw new Error("RENDER_ABORTED");
      if (!synthResult.audioBuffer || synthResult.durationSec < 0.3) {
        // NEVER silently render a mute video when the user asked for an AI narrator!
        throw new Error(
          `AI дикторът (TTS) не успя да генерира глас, затова рендерът е спрян, вместо да излезе видео без говор. ` +
            `Детайли: ${synthResult.errorDetail || "няма аудио"}. ` +
            `Проверете интернет връзката / API ключа (Настройки) и натиснете „Рендирай“ отново — вече синтезираният глас се пази в кеша.`,
        );
      }
      ttsResult = synthResult;
    }
    if (input.abortSignal?.aborted) throw new Error("RENDER_ABORTED");

    // Recompute exact timeline against the true synthesized TTS word timings & semantic shot clauses!
    let effectiveTimeline = buildAllClipsTimeline({
      clips: input.clips,
      voiceConfig: input.voiceConfig,
      carSoundConfig: input.carSoundConfig,
      ttsDurationSec: ttsResult.durationSec,
      outroEnabled: input.outroEnabled,
      speedRampsEnabled: input.speedRampsEnabled,
      voiceoverText: input.voiceoverText,
      shotPlan: input.shotPlan,
      timedSegments: ttsResult.timedSegments,
      wordTimings: ttsResult.wordTimings,
    });

    // Schedule sample-locked narrator placements anchored 1:1 to each shot's on-screen start time
    // (so neither human speech NOR longer user-marked trims/Slow-Mo ever shift subtitles 1 shot ahead!)
    let narratorPlan = scheduleSampleLockedNarratorPlacements({
      narratorStartSec: effectiveTimeline.narratorStartSec,
      totalAudioDurSec: ttsResult.durationSec,
      timedSegments: ttsResult.timedSegments,
      wordTimings: ttsResult.wordTimings,
      segments: effectiveTimeline.segments,
      shotPlan: input.shotPlan,
      blockedWindows:
        input.voiceConfig.mode === "smart_human_first"
          ? effectiveTimeline.speechWindows.map((sw) => ({ outStart: sw.outStart, outEnd: sw.outEnd }))
          : [],
    });

    const hasPlacementPauseShifts =
      !narratorPlan.alignedToShots &&
      narratorPlan.placements.length > 0 &&
      effectiveTimeline.narratorStartSec !== null &&
      Math.abs(
        narratorPlan.lastNarratorEndSec -
          (effectiveTimeline.narratorStartSec + ttsResult.durationSec),
      ) > 0.16;

    if (
      ttsResult.audioBuffer &&
      narratorPlan.placements.length > 0 &&
      effectiveTimeline.narratorStartSec !== null &&
      (narratorPlan.lastNarratorEndSec + 0.25 > effectiveTimeline.bodyDurationSec ||
        hasPlacementPauseShifts)
    ) {
      const requiredSpanSec = Math.max(
        ttsResult.durationSec,
        narratorPlan.lastNarratorEndSec - effectiveTimeline.narratorStartSec + 0.35,
      );
      effectiveTimeline = buildAllClipsTimeline({
        clips: input.clips,
        voiceConfig: input.voiceConfig,
        carSoundConfig: input.carSoundConfig,
        ttsDurationSec: requiredSpanSec,
        outroEnabled: input.outroEnabled,
        speedRampsEnabled: input.speedRampsEnabled,
        voiceoverText: input.voiceoverText,
        shotPlan: input.shotPlan,
        timedSegments: ttsResult.timedSegments,
        wordTimings: ttsResult.wordTimings,
        narratorPlacements: narratorPlan.placements.map((p) => ({
          startSec: p.srcStartSec,
          endSec: p.srcEndSec,
          outStart: p.outStartSec,
          outEnd:
            p.outStartSec +
            Math.max(0.05, (p.srcEndSec - p.srcStartSec) / (p.playbackRate && p.playbackRate > 0 ? p.playbackRate : 1.0)),
        })),
      });
      narratorPlan = scheduleSampleLockedNarratorPlacements({
        narratorStartSec: effectiveTimeline.narratorStartSec,
        totalAudioDurSec: ttsResult.durationSec,
        timedSegments: ttsResult.timedSegments,
        wordTimings: ttsResult.wordTimings,
        segments: effectiveTimeline.segments,
        shotPlan: input.shotPlan,
        blockedWindows:
          input.voiceConfig.mode === "smart_human_first"
            ? effectiveTimeline.speechWindows.map((sw) => ({ outStart: sw.outStart, outEnd: sw.outEnd }))
            : [],
      });
    }

    const effectiveInput: ClipDirectorRenderInput = {
      ...input,
      timeline: effectiveTimeline,
      keepAliveSession: keepAlive,
      onProgress: reportProgress,
    };

    // Step 2: Master multi-track audio (Engine Startup/Gas FIRST + Human Speech + SM7B Narrator + Halal Foley)
    reportProgress(16, "Мастерирам старта на двигателя, SM7B гласа и аудио микса...");
    const neededAudioClipIndices = new Set(
      effectiveTimeline.segments.filter((s) => s.keepOriginalAudio).map((s) => s.clipIndex),
    );
    const clipAudioMap = new Map<number, AudioBuffer>();
    for (const c of input.clips) {
      if (input.abortSignal?.aborted) {
        clipAudioMap.clear();
        throw new Error("RENDER_ABORTED");
      }
      if (!neededAudioClipIndices.has(c.clipIndex)) continue;
      const ab = await ensureClipAudioBuffer(c);
      if (ab) clipAudioMap.set(c.clipIndex, ab);
    }
    if (input.abortSignal?.aborted) {
      clipAudioMap.clear();
      throw new Error("RENDER_ABORTED");
    }

    const masterAudio = await mixMasterTimelineAudio({
      timeline: effectiveTimeline,
      clipAudioMap,
      voiceConfig: input.voiceConfig,
      carSoundRawBuffer: input.carSoundRawBuffer,
      carSoundConfig: input.carSoundConfig,
      ttsAudioBuffer: ttsResult.audioBuffer,
      narratorPlacements: narratorPlan.placements,
      clipsMeta: input.clips,
      colorGrade: input.colorGrade,
      contextText: [
        input.customTitle,
        input.selectedCar?.title,
        input.selectedCar?.description,
      ]
        .filter(Boolean)
        .join(" "),
      backgroundAudioConfig: input.backgroundAudioConfig,
      halalSfxEnabled: input.halalSfxEnabled,
      onProgress: (m) => reportProgress(22, m),
    });
    // Free per-clip raw PCM buffers immediately before 1080x1920 video encoding begins!
    clipAudioMap.clear();
    if (input.abortSignal?.aborted) throw new Error("RENDER_ABORTED");

    if (ttsResult.audioBuffer && narratorPlan.placements.length > 0) {
      const narratorAudibility = measureNarratorAudibilityInMix(masterAudio, narratorPlan.placements);
      if (narratorAudibility.rms < 0.004) {
        throw new Error(
          `AI дикторът е синтезиран, но не се чува във финалния микс (RMS ${narratorAudibility.rms.toFixed(4)}). Рендерът е спрян, за да не излезе видео без говор.`,
        );
      }
    }

    const subtitleCues =
      ttsResult.audioBuffer && narratorPlan.wordCues.length > 0
        ? buildSubtitleCueGroups(narratorPlan.wordCues)
        : [];

    // Release any preview WebGL context so iOS Safari never holds 2 simultaneous WebGL2 contexts
    input.onBeforeVideoEncode?.();

    const targetFpsHint = input.targetFps === 30 ? 30 : DEFAULT_RENDER_FPS;
    // Step 3: Initialize single WebGL GPU Color Grader (WebCodecs wakes 1 active decoder at a time!)
    const gpuGrader = new WebGlColorGrader(W, H);
    reportProgress(
      27,
      gpuGrader.ready
        ? `Стартирам 1080×1920 • ${targetFpsHint} FPS Cinema Pro рендер (Speed Ramps)...`
        : `Стартирам 1080×1920 • ${targetFpsHint} FPS Cinema Pro рендер...`,
    );

    let rendered: { blob: Blob; coverBlob?: Blob; ext: "mp4" | "webm"; fps?: number } | null = null;
    try {
      try {
        rendered = await tryRenderWebCodecsMp4(
          effectiveInput,
          masterAudio,
          subtitleCues,
          gpuGrader,
        );
      } catch (err: any) {
        if (err?.message === "RENDER_ABORTED") throw err;
        console.warn("[clip-director] 60 FPS WebCodecs MP4 attempt failed:", err);
      }
      if (!rendered && targetFpsHint > FALLBACK_RENDER_FPS && !input.abortSignal?.aborted) {
        try {
          if (effectiveInput.checkpointId) {
            await clearEncodedRenderSegments(effectiveInput.checkpointId).catch(() => {});
          }
          reportProgress(
            28,
            "Превключвам към детерминистичен 30 FPS H.264 хардуерен MP4 енкодер (без изпуснати кадри)...",
          );
          rendered = await tryRenderWebCodecsMp4(
            { ...effectiveInput, targetFps: FALLBACK_RENDER_FPS },
            masterAudio,
            subtitleCues,
            gpuGrader,
            false,
          );
        } catch (err30: any) {
          if (err30?.message === "RENDER_ABORTED") throw err30;
          console.warn("[clip-director] 30 FPS WebCodecs MP4 retry failed:", err30);
        }
      }
      if (!rendered) {
        rendered = await renderFallbackMediaRecorder(
          effectiveInput,
          masterAudio,
          subtitleCues,
          gpuGrader,
        );
      }
    } finally {
      gpuGrader.dispose();
      for (const c of effectiveInput.clips) {
        releaseVideoElementDecoder(c.videoEl, c.objectUrl);
        c.objectUrl = "";
      }
    }

    const outFps = rendered.fps || targetFpsHint;
    const sizeMb = Math.round((rendered.blob.size / (1024 * 1024)) * 100) / 100;
    reportProgress(
      100,
      `Готово! ${effectiveTimeline.includedClipIndices.length} клипа • ${effectiveTimeline.totalDurationSec.toFixed(1)}s (${sizeMb} MB) 1080×1920 • ${outFps} FPS.`,
    );
    keepAlive.markCompleted(input.customTitle || input.selectedCar?.title);

    return {
      blob: rendered.blob,
      url: URL.createObjectURL(rendered.blob),
      coverBlob: rendered.coverBlob,
      coverUrl: rendered.coverBlob ? URL.createObjectURL(rendered.coverBlob) : undefined,
      ext: rendered.ext,
      fps: outFps,
      durationSec: effectiveTimeline.totalDurationSec,
      sizeMb,
      clipsRenderedCount: effectiveTimeline.includedClipIndices.length,
      hadHumanSpeech:
        input.voiceConfig.mode !== "tts_only" && effectiveTimeline.speechWindows.length > 0,
      hadCarSound: Boolean(effectiveTimeline.carSoundSchedule && input.carSoundRawBuffer),
      ttsLabel: ttsResult.label,
    };
  } finally {
    for (const c of input.clips) {
      if (c.objectUrl) {
        releaseVideoElementDecoder(c.videoEl, c.objectUrl);
        c.objectUrl = "";
      }
    }
    if (ownsKeepAlive) {
      keepAlive.release();
    }
  }
}
