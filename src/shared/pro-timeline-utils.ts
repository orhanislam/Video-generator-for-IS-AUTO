/**
 * Shared Professional NLE Timeline Utilities (CapCut Pro / Premiere / DaVinci Resolve grade)
 * Pure, deterministic helpers used across Clip Director, Photo Studio, and Presenter Studio.
 */

export type TimelineTimecodeMode = "tenths" | "smpte";

export type TimelineSnapKind =
  | "playhead"
  | "cut"
  | "marker"
  | "silence"
  | "cue"
  | "grid";

export interface TimelineSnapCandidate {
  sec: number;
  kind: TimelineSnapKind;
  label?: string;
}

export interface TimelineSnapResult {
  sec: number;
  snapped: boolean;
  targetSec: number | null;
  kind: TimelineSnapKind | null;
  label: string | null;
}

export interface TimelineMarker {
  id: string;
  sec: number;
  label: string;
  color: string;
}

export interface TimelineLoopRange {
  inSec: number;
  outSec: number;
  enabled: boolean;
}

export interface TimelineRulerTick {
  sec: number;
  level: "major" | "medium" | "minor";
  label?: string;
}

export interface TimelineMinimapWindow {
  leftPct: number;
  widthPct: number;
  playheadPct: number;
}

export const TIMELINE_MARKER_COLORS = [
  "#38bdf8", // cyan
  "#f59e0b", // amber
  "#ef4444", // crimson
  "#10b981", // emerald
  "#a855f7", // violet
] as const;

/**
 * Formats time in either `MM:SS.d` (tenths) or SMPTE `MM:SS:FF` (frame-accurate for 30/60fps).
 */
export function formatProTimecode(
  sec: number,
  mode: TimelineTimecodeMode = "tenths",
  fps: number = 30,
): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const safeFps = fps >= 50 ? 60 : Math.max(1, Math.round(fps || 30));
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const wholeSec = Math.floor(rem);
  const frac = rem - wholeSec;

  if (mode === "smpte") {
    const frames = Math.min(safeFps - 1, Math.floor(frac * safeFps + 1e-4));
    return `${String(mins).padStart(2, "0")}:${String(wholeSec).padStart(2, "0")}:${String(frames).padStart(2, "0")}`;
  }

  const tenths = Math.floor(frac * 10 + 1e-4) % 10;
  return `${String(mins).padStart(2, "0")}:${String(wholeSec).padStart(2, "0")}.${tenths}`;
}

/**
 * Compact ruler label (`00:02` or `00:01.5` when zoomed deep into sub-second range).
 */
export function formatRulerLabel(sec: number, showSubSecond: boolean): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  if (showSubSecond) {
    const totalTenths = Math.round(safe * 10);
    if (totalTenths % 10 !== 0) {
      const mins = Math.floor(totalTenths / 600);
      const remTenths = totalTenths - mins * 600;
      const whole = Math.floor(remTenths / 10);
      const tenths = remTenths % 10;
      return `${String(mins).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${tenths}`;
    }
  }
  const totalSecs = Math.round(safe);
  const mins = Math.floor(totalSecs / 60);
  const remSecs = totalSecs - mins * 60;
  return `${String(mins).padStart(2, "0")}:${String(remSecs).padStart(2, "0")}`;
}

/**
 * Adaptive NLE ruler tick generator supporting 20 px/s .. 400 px/s (up to frame-level zoom).
 */
export function buildProRulerTicks(
  durationSec: number,
  pxPerSec: number,
): TimelineRulerTick[] {
  const safeDur = Math.max(0.5, Number.isFinite(durationSec) ? durationSec : 1);
  const pps = Math.max(12, Number.isFinite(pxPerSec) ? pxPerSec : 58);

  let majorStep: number;
  let mediumStep: number;
  let minorStep: number;
  let showSubSecond = false;

  if (pps >= 260) {
    majorStep = 0.5;
    mediumStep = 0.25;
    minorStep = 0.05;
    showSubSecond = true;
  } else if (pps >= 165) {
    majorStep = 1;
    mediumStep = 0.5;
    minorStep = 0.1;
  } else if (pps >= 100) {
    majorStep = 1;
    mediumStep = 0.5;
    minorStep = 0.25;
  } else if (pps >= 52) {
    majorStep = 2;
    mediumStep = 1;
    minorStep = 0.5;
  } else if (pps >= 28) {
    majorStep = 5;
    mediumStep = 1;
    minorStep = 1;
  } else {
    majorStep = 10;
    mediumStep = 5;
    minorStep = 2;
  }

  const ticks: TimelineRulerTick[] = [];
  const totalSteps = Math.min(4000, Math.ceil((safeDur + 1e-4) / minorStep));
  for (let i = 0; i <= totalSteps; i++) {
    const t = Number((i * minorStep).toFixed(4));
    if (t > safeDur + 0.001) break;
    const isMajor = Math.abs(t / majorStep - Math.round(t / majorStep)) < 0.015;
    const isMedium =
      !isMajor && Math.abs(t / mediumStep - Math.round(t / mediumStep)) < 0.015;
    ticks.push({
      sec: t,
      level: isMajor ? "major" : isMedium ? "medium" : "minor",
      label: isMajor ? formatRulerLabel(t, showSubSecond) : undefined,
    });
  }
  return ticks;
}

const SNAP_KIND_PRIORITY: Record<TimelineSnapKind, number> = {
  playhead: 0,
  marker: 1,
  cut: 2,
  cue: 3,
  silence: 4,
  grid: 5,
};

const SNAP_KIND_BG_LABEL: Record<TimelineSnapKind, string> = {
  playhead: "Игла",
  marker: "Маркер",
  cut: "Разрез",
  cue: "Субтитър",
  silence: "Пауза",
  grid: "Мрежа",
};

/**
 * Finds the best magnetic snap target within `thresholdPx` pixels at the current zoom.
 * Prefers closer targets, breaking ties by NLE priority (playhead > marker > cut > cue > silence > grid).
 */
export function findMagneticSnapTarget(
  rawSec: number,
  candidates: readonly TimelineSnapCandidate[],
  pxPerSec: number,
  options?: {
    enabled?: boolean;
    thresholdPx?: number;
    minSec?: number;
    maxSec?: number;
  },
): TimelineSnapResult {
  const minSec = options?.minSec ?? 0;
  const maxSec = options?.maxSec ?? Number.POSITIVE_INFINITY;
  const clampedRaw = Math.max(minSec, Math.min(maxSec, rawSec));

  if (options?.enabled === false || candidates.length === 0) {
    return {
      sec: clampedRaw,
      snapped: false,
      targetSec: null,
      kind: null,
      label: null,
    };
  }

  const pps = Math.max(12, Number.isFinite(pxPerSec) ? pxPerSec : 58);
  const thresholdPx = options?.thresholdPx ?? 9;
  const thresholdSec = thresholdPx / pps;

  let best: TimelineSnapCandidate | null = null;
  let bestDist = thresholdSec + 1e-9;

  for (const c of candidates) {
    if (!Number.isFinite(c.sec)) continue;
    if (c.sec < minSec - 1e-4 || c.sec > maxSec + 1e-4) continue;
    const dist = Math.abs(clampedRaw - c.sec);
    if (dist <= thresholdSec) {
      if (
        !best ||
        dist < bestDist - 0.002 ||
        (Math.abs(dist - bestDist) <= 0.002 &&
          SNAP_KIND_PRIORITY[c.kind] < SNAP_KIND_PRIORITY[best.kind])
      ) {
        best = c;
        bestDist = dist;
      }
    }
  }

  if (!best) {
    return {
      sec: clampedRaw,
      snapped: false,
      targetSec: null,
      kind: null,
      label: null,
    };
  }

  const snappedSec = Math.max(minSec, Math.min(maxSec, best.sec));
  return {
    sec: snappedSec,
    snapped: true,
    targetSec: snappedSec,
    kind: best.kind,
    label: best.label || SNAP_KIND_BG_LABEL[best.kind],
  };
}

/**
 * Downsamples raw PCM channel samples into normalized 0..1 peak bars for lightweight canvas rendering.
 */
export function extractWaveformPeaksFromChannelData(
  channelData: Float32Array | readonly number[],
  targetBars: number = 320,
  secondChannelData?: Float32Array | readonly number[] | null,
): number[] {
  const len = channelData.length;
  if (len === 0) return [];
  const count = Math.max(16, Math.min(1024, Math.round(targetBars)));
  const blockSize = Math.max(1, Math.floor(len / count));
  const rawPeaks = new Array<number>(count);
  let maxPeak = 0.0001;
  const hasCh1 = Boolean(secondChannelData && secondChannelData.length > 0);

  for (let i = 0; i < count; i++) {
    const start = Math.floor((i / count) * len);
    const end = Math.min(len, start + blockSize);
    // Stride large blocks so decoding a 60s 48kHz buffer stays < 3ms on iPhone
    const stride = Math.max(1, Math.floor((end - start) / 64));
    let peak = 0;
    for (let j = start; j < end; j += stride) {
      let abs = Math.abs(channelData[j] || 0);
      if (hasCh1 && j < secondChannelData!.length) {
        const abs1 = Math.abs(secondChannelData![j] || 0);
        if (abs1 > abs) abs = abs1;
      }
      if (abs > peak) peak = abs;
    }
    rawPeaks[i] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  return rawPeaks.map((p) => {
    const norm = p / maxPeak;
    return Number(Math.max(0.04, Math.min(1, Math.pow(norm, 0.85))).toFixed(3));
  });
}

/**
 * Extracts normalized waveform peaks from an AudioBuffer (mixes up to 2 channels).
 */
export function extractWaveformPeaksFromAudioBuffer(
  buffer: AudioBuffer | null | undefined,
  targetBars: number = 320,
): number[] {
  if (!buffer || buffer.length === 0 || buffer.numberOfChannels === 0) return [];
  try {
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels >= 2 ? buffer.getChannelData(1) : null;
    return extractWaveformPeaksFromChannelData(ch0, targetBars, ch1);
  } catch {
    return [];
  }
}

/**
 * Computes normalized overview minimap window percentages for the center-playhead timeline.
 */
export function computeTimelineMinimapWindow(
  durationSec: number,
  currentTimeSec: number,
  viewportWidthPx: number,
  pxPerSec: number,
): TimelineMinimapWindow {
  const safeDur = Math.max(0.5, Number.isFinite(durationSec) ? durationSec : 1);
  const pps = Math.max(12, Number.isFinite(pxPerSec) ? pxPerSec : 58);
  const safeT = Math.max(0, Math.min(safeDur, Number.isFinite(currentTimeSec) ? currentTimeSec : 0));
  const visibleSec = Math.max(0.25, viewportWidthPx / pps);
  const halfVisible = visibleSec / 2;

  const startSec = Math.max(0, safeT - halfVisible);
  const endSec = Math.min(safeDur, safeT + halfVisible);

  const leftPct = Math.max(0, Math.min(100, (startSec / safeDur) * 100));
  const rawWidthPct = ((endSec - startSec) / safeDur) * 100;
  const widthPct = Math.max(6, Math.min(100 - leftPct, rawWidthPct));
  const playheadPct = Math.max(0, Math.min(100, (safeT / safeDur) * 100));

  return {
    leftPct: Number(leftPct.toFixed(2)),
    widthPct: Number(widthPct.toFixed(2)),
    playheadPct: Number(playheadPct.toFixed(2)),
  };
}

/**
 * Clamps and normalizes a Loop In / Out range to valid timeline bounds.
 */
export function normalizeLoopRange(
  range: TimelineLoopRange | null,
  durationSec: number,
  minSpanSec: number = 0.25,
): TimelineLoopRange | null {
  if (!range) return null;
  const safeDur = Math.max(0.5, Number.isFinite(durationSec) ? durationSec : 1);
  const effMinSpan = Math.min(
    Math.max(0.05, Number.isFinite(minSpanSec) ? minSpanSec : 0.25),
    safeDur * 0.5,
  );
  let rawIn = Number.isFinite(range.inSec) ? range.inSec : 0;
  let rawOut = Number.isFinite(range.outSec) ? range.outSec : safeDur;
  if (rawIn > rawOut) {
    const tmp = rawIn;
    rawIn = rawOut;
    rawOut = tmp;
  }
  let inSec = Math.max(0, Math.min(safeDur - effMinSpan, rawIn));
  let outSec = Math.max(inSec + effMinSpan, Math.min(safeDur, rawOut));
  if (outSec <= inSec + 0.04) {
    inSec = 0;
    outSec = safeDur;
  }
  return {
    inSec: Number(inSec.toFixed(3)),
    outSec: Number(outSec.toFixed(3)),
    enabled: Boolean(range.enabled),
  };
}

/**
 * Pure helper to reorder an array item from `fromIndex` to `toIndex`.
 */
export function reorderTimelineItems<T>(
  items: readonly T[],
  fromIndex: number,
  toIndex: number,
): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Computes source-clip split timestamp given playhead position inside a timeline segment.
 * Returns null if the split would produce a fragment shorter than `minFragmentSec`.
 */
export function computeClipSplitSourceTime(params: {
  playheadSec: number;
  segOutStart: number;
  segOutEnd: number;
  srcStart: number;
  srcEnd: number;
  minFragmentSec?: number;
}): number | null {
  const minFrag = params.minFragmentSec ?? 0.35;
  const outSpan = params.segOutEnd - params.segOutStart;
  const srcSpan = params.srcEnd - params.srcStart;
  if (outSpan <= 0.1 || srcSpan < minFrag * 2) return null;

  const rel = (params.playheadSec - params.segOutStart) / outSpan;
  if (rel <= 0.02 || rel >= 0.98) return null;

  const splitSrc = params.srcStart + rel * srcSpan;
  if (splitSrc - params.srcStart < minFrag || params.srcEnd - splitSrc < minFrag) {
    return null;
  }
  return Number(splitSrc.toFixed(2));
}

/**
 * Finds the best word split count inside a Photo Studio spoken clause at the current playhead time.
 */
export function computeSlotSplitWordCountAtTime(params: {
  playheadSec: number;
  slotStartSec: number;
  slotEndSec: number;
  wordCount: number;
}): number {
  const totalWords = Math.max(2, Math.floor(params.wordCount || 2));
  const span = Math.max(0.1, params.slotEndSec - params.slotStartSec);
  const frac = Math.max(0.15, Math.min(0.85, (params.playheadSec - params.slotStartSec) / span));
  const desired = Math.round(frac * totalWords);
  return Math.max(1, Math.min(totalWords - 1, desired));
}

/**
 * Generates deterministic speech-cadence envelope bars from text when raw TTS audio hasn't been decoded yet.
 */
export function synthesizeTextCadencePeaks(text: string, barCount: number = 96): number[] {
  const cleaned = (text || "").trim();
  if (!cleaned) return [];
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const count = Math.max(20, Math.min(240, Math.round(barCount)));
  const peaks: number[] = [];
  for (let i = 0; i < count; i++) {
    const pos = (i / count) * words.length;
    const wIdx = Math.min(words.length - 1, Math.floor(pos));
    const localFrac = pos - wIdx;
    const word = words[wIdx];
    const hasPunct = /[.,!?;:]$/.test(word);
    // Natural dip between words and deeper dip at punctuation
    if (localFrac > 0.84) {
      peaks.push(hasPunct ? 0.08 : 0.16);
      continue;
    }
    const seed = (word.charCodeAt(0) * 17 + i * 31 + word.length * 13) % 100;
    const arch = Math.sin(localFrac * Math.PI);
    const amp = 0.24 + arch * 0.52 + (seed / 100) * 0.22;
    peaks.push(Number(Math.max(0.08, Math.min(0.98, amp)).toFixed(3)));
  }
  return peaks;
}
