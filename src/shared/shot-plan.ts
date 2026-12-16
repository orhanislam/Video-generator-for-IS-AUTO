/**
 * Shot plan ("Сценарий по кадри") — an editable, user-confirmed mapping between narration text
 * and the uploaded clips, shown BEFORE rendering.
 *
 * Every row = one spoken text block + the clip(s) that must be on screen while it is spoken.
 * Row order = on-screen order = narration order. The joined text of all rows IS the voiceover,
 * so editing a row or moving it changes both the script and the picture consistently.
 */
import {
  buildAllClipsTimeline,
  calcEffectiveEngineIntroDurationSec,
  rankClipCloseness,
  type CarSoundConfig,
  type ClipOpticalSummary,
  type DirectorCutSegment,
  type DirectorShotPlanRow,
} from "./clip-director-engine";
import { detectVisualFeatureFromText } from "./script-sync";
import { PHOTO_SHOT_LABELS_BG, inferZoneFromShotTag } from "./photo-shot-tags";
import type { PhotoShotTag, PhotoZone, WordTiming } from "./types";

export interface ShotPlanRow {
  id: string;
  /** Clip ids (first = main clip, others play during the same text block). */
  clipIds: string[];
  /** Narration text spoken while these clips are on screen (editable; empty for `"engine_intro"` rows). */
  text: string;
  /** Text originally assigned by the auto-director (for "Върни авто"). */
  autoText: string;
  /** Role of this row: `"engine_intro"` is the user-markable car engine sound intro shot before narration starts. */
  kind?: "spoken" | "engine_intro";
  /** Effective duration (seconds) of the car engine sound for `"engine_intro"` rows. */
  engineSoundDurationSec?: number;
  zone?: PhotoZone;
  /** Human-readable shot label, e.g. "Интериор • Head-Up Дисплей". */
  label?: string;
  /** User-chosen source start second ("От") locked specifically for this shot row. */
  trimStartSec?: number;
  /** User-chosen source end second ("До") locked specifically for this shot row. */
  trimEndSec?: number;
  /** Auto-director's chosen start second for this row (shown as preview hint in the UI). */
  autoTrimStartSec?: number;
  /** Auto-director's chosen end second for this row (shown as preview hint in the UI). */
  autoTrimEndSec?: number;
  /** Optional user-chosen playback speed (0.25x..3.0x) for butter-smooth slow-mo or fast-mo on this shot row. */
  speed?: number;
  /** Auto-director's computed playback speed for this row (shown as preview hint in the UI). */
  autoSpeed?: number;
}

export function isEngineIntroRow(row: Pick<ShotPlanRow, "kind"> | null | undefined): boolean {
  return row?.kind === "engine_intro";
}

export const MIN_SHOT_SPEED = 0.25;
export const MAX_SHOT_SPEED = 3.0;

export function clampShotSpeed(speed: number): number {
  const safe = Number.isFinite(speed) ? speed : 1.0;
  return Math.round(Math.max(MIN_SHOT_SPEED, Math.min(MAX_SHOT_SPEED, safe)) * 100) / 100;
}

export function formatSpeedLabelBg(speed?: number | null): string {
  if (typeof speed !== "number" || !Number.isFinite(speed)) return "Авто";
  const rounded = Math.round(speed * 100) / 100;
  const text = rounded.toFixed(rounded * 10 === Math.round(rounded * 10) ? 1 : 2);
  if (rounded < 0.95) return `${text}× Slow-Mo`;
  if (rounded > 1.15) return `${text}× Fast-Mo`;
  return `${text}×`;
}

/**
 * Estimates spoken duration in seconds for a Bulgarian narration block (calibrated to real
 * Bulgarian neural TTS cadence: ~14.5 chars/sec & ~2.05 words/sec + comma/sentence pauses),
 * used as default selection length before TTS audio is synthesized.
 */
export function estimateRowSpeechDurationSec(text: string): number {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (!clean) return 0;
  const words = clean.split(/\s+/).filter(Boolean).length;
  if (words === 0) return 0;
  const chars = clean.replace(/\s+/g, "").length;
  const commas = (clean.match(/[,;:—–]/g) || []).length;
  const extraStops = Math.max(0, (clean.match(/[.!?…]/g) || []).length - 1);
  const baseSec = Math.max(words / 2.05, chars / 13.8);
  return Math.max(0.5, Math.round((baseSec + commas * 0.14 + extraStops * 0.2) * 100) / 100);
}

/**
 * Computes the default draggable trim window `[startSec, endSec]` whose playback duration at `speed`
 * matches `speechDurationSec` exactly (`(endSec - startSec) / speed === speechDurationSec`, clamped
 * cleanly to `[0, clipDurationSec]`), anchored around `anchorCenterSec` (the AI-selected best moment).
 */
export function computeSpeechMatchedTrimWindow(params: {
  clipDurationSec: number;
  speechDurationSec: number;
  speed?: number;
  anchorStartSec?: number;
  anchorCenterSec?: number;
  minSpanSec?: number;
}): { startSec: number; endSec: number; targetSpanSec: number; clampedToClip: boolean } {
  const round2 = (v: number) => Math.round(v * 100) / 100;
  const dur = Math.max(0.4, Number.isFinite(params.clipDurationSec) ? params.clipDurationSec : 0.4);
  const minSpan = Math.max(0.25, params.minSpanSec ?? 0.3);
  const speed =
    typeof params.speed === "number" && Number.isFinite(params.speed)
      ? clampShotSpeed(params.speed)
      : 1.0;
  const speechDur =
    Number.isFinite(params.speechDurationSec) && params.speechDurationSec > 0
      ? params.speechDurationSec
      : dur;

  const rawSpan = Math.max(minSpan, speechDur * speed);
  const clampedToClip = rawSpan >= dur - 0.02;
  const targetSpanSec = clampedToClip ? round2(dur) : round2(Math.min(dur, rawSpan));

  if (clampedToClip) {
    return { startSec: 0, endSec: round2(dur), targetSpanSec, clampedToClip: true };
  }

  let startSec: number;
  if (typeof params.anchorStartSec === "number" && Number.isFinite(params.anchorStartSec)) {
    startSec = Math.max(0, Math.min(dur - targetSpanSec, params.anchorStartSec));
  } else if (typeof params.anchorCenterSec === "number" && Number.isFinite(params.anchorCenterSec)) {
    startSec = Math.max(0, Math.min(dur - targetSpanSec, params.anchorCenterSec - targetSpanSec / 2));
  } else {
    // Gentle 0.2s head offset on longer clips avoids start-of-recording hand shake
    startSec = dur >= targetSpanSec + 0.5 ? 0.2 : 0;
  }
  startSec = round2(startSec);
  const endSec = round2(Math.min(dur, startSec + targetSpanSec));
  return { startSec, endSec, targetSpanSec, clampedToClip: false };
}

type TimelineParams = Parameters<typeof buildAllClipsTimeline>[0];

/** Builds the automatic plan: which clip the director currently shows for each spoken block (plus Engine Intro when active). */
export function buildAutoShotPlan(params: Omit<TimelineParams, "shotPlan">): ShotPlanRow[] {
  const timeline = buildAllClipsTimeline({ ...params, shotPlan: undefined });
  const clipById = new Map(params.clips.map((c) => [c.clipId, c] as const));
  const rows: ShotPlanRow[] = [];

  // Include a user-editable Engine Intro row at position #1 whenever intro_hook car engine sound
  // OR an opening car_sound video clip plays before narration starts!
  const separateEngineIntroDur = calcEffectiveEngineIntroDurationSec(params.carSoundConfig);
  const introSeg =
    timeline.segments.find((s) => s.isEngineIntroCover) ??
    timeline.segments.find((s) => s.audioRole === "car_sound" && s.narrationSlot === undefined);
  const openingSegDur =
    introSeg && introSeg.outEnd > introSeg.outStart + 0.2
      ? Math.round(Math.min(6.8, Math.max(0.8, introSeg.outEnd - introSeg.outStart)) * 100) / 100
      : 0;
  const engineIntroDur =
    separateEngineIntroDur > 0.2 ? separateEngineIntroDur : openingSegDur;
  const introFallbackClip =
    !introSeg && separateEngineIntroDur > 0.2
      ? (params.clips.find((c) => c.included !== false) ?? params.clips[0])
      : undefined;
  if (engineIntroDur > 0.2 && (introSeg || introFallbackClip)) {
    const introClipId = introSeg ? introSeg.clipId : introFallbackClip!.clipId;
    const introClip = clipById.get(introClipId) ?? introFallbackClip;
    const introWin = computeSpeechMatchedTrimWindow({
      clipDurationSec: introClip?.duration ?? Math.max(introSeg?.endSec ?? 0.4, 0.4),
      speechDurationSec: engineIntroDur,
      speed: 1.0,
      anchorCenterSec: introSeg ? (introSeg.startSec + introSeg.endSec) / 2 : undefined,
    });
    rows.push({
      id: "shot-engine-intro",
      kind: "engine_intro",
      clipIds: [introClipId],
      text: "",
      autoText: "",
      engineSoundDurationSec: engineIntroDur,
      zone: introSeg?.zone ?? introClip?.zone ?? "exterior",
      label: "🔥 Звук на двигателя (Интро)",
      autoTrimStartSec: introWin.startSec,
      autoTrimEndSec: introWin.endSec,
      autoSpeed: introSeg?.speed ?? 1.0,
    });
  }

  const bySlot = new Map<number, ShotPlanRow>();
  for (const seg of timeline.segments) {
    if (seg.isEngineIntroCover || seg.narrationSlot === undefined || !seg.narrationText) continue;
    let row = bySlot.get(seg.narrationSlot);
    if (!row) {
      const tag = seg.shotTag as PhotoShotTag | undefined;
      const cleanText = seg.narrationText.trim();
      const clip = clipById.get(seg.clipId);
      const speechDur = estimateRowSpeechDurationSec(cleanText);
      const speechWin = computeSpeechMatchedTrimWindow({
        clipDurationSec: clip?.duration ?? Math.max(seg.endSec, 0.4),
        speechDurationSec: speechDur > 0 ? speechDur : Math.max(0.5, seg.outEnd - seg.outStart),
        speed: 1.0,
        anchorCenterSec: (seg.startSec + seg.endSec) / 2,
      });
      row = {
        id: `shot-${seg.narrationSlot}`,
        clipIds: [],
        text: cleanText,
        autoText: cleanText,
        zone: seg.zone,
        label: tag ? PHOTO_SHOT_LABELS_BG[tag] : undefined,
        autoTrimStartSec: speechWin.startSec,
        autoTrimEndSec: speechWin.endSec,
        autoSpeed: seg.speed,
      };
      bySlot.set(seg.narrationSlot, row);
      rows.push(row);
    }
    // Each shot-plan row owns strictly ONE primary clip (matching what the Shot Plan editor and
    // per-shot Modal Trimmer display and trim — never hiding extra secondary clips inside a row).
    if (row.clipIds.length === 0) row.clipIds.push(seg.clipId);
  }
  return rows;
}

const TERMINAL_PUNCT = /[.!?…,;:—–]$/u;
const SENTENCE_END_PUNCT = /[.!?…]$/u;

type NarrativeSection =
  | "opening"
  | "exterior"
  | "interior"
  | "closing_specs"
  | "closing_price"
  | "closing_cta";

const SECTION_RANK: Record<NarrativeSection, number> = {
  opening: 0,
  exterior: 1,
  interior: 2,
  closing_specs: 3,
  closing_price: 4,
  closing_cta: 5,
};

const CLOSING_CTA_RX =
  /очакваме\s+ви|елате\s+за\s+оглед|обадете\s+се|заповядайте\s+в|свържете\s+се\s+с|не\s+чакайте|проверете\s+го\s+на\s+място|ключовете\s+ви\s+чакат|бизнес\s+парк|сграда\s+[бb]\s*6|\b0899\b/iu;

const OPENING_HOOK_RX =
  /^(?:спрете\s+да\s+скролвате|вярвате\s+ли|оценете\s+този|ново\s+попълнение|търсите\s+(?:автомобил|проверен)|представете\s+си|забравете\s+скучните|ако\s+търсите|наличен\s+във\s+варна|погледнете\s+(?:отблизо|външната|го\s+отблизо)|вижте\s+(?:този|тази|това|какво)|представяме\s+ви|безупречен\s+стил|истинският\s+лукс|когато\s+престижът|някои\s+коли|класа,\s+която|изтънчен\s+характер|мечтаете\s+за|гъвкаво\s+одобрение|с\s+едва\s+20%|прозрачни\s+условия|време\s+е\s+за\s+ъпгрейд)|запознайте\s+се\s+с\s+този|разгледайте\s+този/iu;

const CLOSING_PRICE_RX =
  /(?:^|\s)цена\s*:|цената\s+е|предлага\s+се\s+с\s+гъвкав\s+лизинг|лизинг\s+с\s+20%|първоначална\s+вноска|месечна\s+вноска|възможност\s+за\s+бартер|\bбез\s+ддс\b|\bс\s+ддс\b|\d[\d\s.,]*\s*(?:евро|eur|€)/iu;

const CLOSING_SPECS_RX =
  /^(?:под\s+капака\s+и\s+на\s+пътя|техническите\s+данни|за\s+динамиката\s+се\s+грижат|на\s+пътя\s+разчитате|автомобилът\s+съчетава|ето\s+и\s+фактите\s+под\s+капака|автомобилът\s+предлага\s+отлична\s+динамика)/iu;

const CLOSING_HISTORY_FACT_RX =
  /първи\s+собственик|един\s+собственик|сервизна\s+история|реален\s+пробег|потвърден\s+пробег|пълно\s+обслужване|всички\s+фактури/iu;

const EXTERIOR_BRIDGE_RX =
  /^(?:отвън\s+впечатлява|външната\s+визия|екстериорът\s+(?:веднага|впечатлява)|само\s+погледнете\s+външните|отвън\s+(?:автомобилът|силуетът)|линиите\s+на\s+купето)/iu;

const INTERIOR_OPENING_RX =
  /^(?:влизаме\s+вътре|отваряме\s+вратата|вътре\s+(?:в\s+(?:салона|кабината)|ви\s+посреща|има)|погледнете\s+интериора|а\s+вътре\s+в\s+салона|настанете\s+се\s+удобно|отвътре\s+автомобилът|в\s+интериора)/iu;

function normalizeSentenceKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function classifySentenceSection(
  text: string,
  opts: {
    zone: PhotoZone;
    featureKey: string | null;
    isFirstInScript: boolean;
    inClosingParagraph: boolean;
    isTemplate: boolean;
  },
): NarrativeSection {
  if (CLOSING_CTA_RX.test(text)) return "closing_cta";
  if (!opts.isTemplate && opts.zone !== "interior") {
    if (OPENING_HOOK_RX.test(text)) return "opening";
    if (
      opts.isFirstInScript &&
      !CLOSING_PRICE_RX.test(text) &&
      !CLOSING_SPECS_RX.test(text) &&
      opts.featureKey === null
    ) {
      return "opening";
    }
  }
  if (CLOSING_PRICE_RX.test(text)) return "closing_price";
  if (CLOSING_SPECS_RX.test(text)) return "closing_specs";
  if (
    !opts.isTemplate &&
    opts.zone !== "interior" &&
    ((opts.inClosingParagraph &&
      (opts.featureKey === null || opts.featureKey === "power" || opts.featureKey === "engine")) ||
      (opts.featureKey === null && CLOSING_HISTORY_FACT_RX.test(text)))
  ) {
    return "closing_specs";
  }
  if (opts.zone === "interior") return "interior";
  return "exterior";
}

function sceneBucketForRow(
  row: Pick<ShotPlanRow, "text" | "zone">,
  rowIndex: number,
): "exterior" | "interior" | "closing" {
  const t = row.text.replace(/\s+/g, " ").trim();
  const feat = detectVisualFeatureFromText(t, row.zone ?? "exterior");
  const sec = classifySentenceSection(t, {
    zone: feat.featureKey ? feat.zone : (row.zone ?? feat.zone),
    featureKey: feat.featureKey,
    isFirstInScript: rowIndex === 0,
    inClosingParagraph: false,
    isTemplate: false,
  });
  if (sec === "interior") return "interior";
  if (sec === "closing_specs" || sec === "closing_price" || sec === "closing_cta") return "closing";
  return "exterior";
}

/**
 * Joins plan rows into the full voiceover:
 * - preserves mid-sentence clause splits (no spurious `.` before lowercase continuations like "и ..." / "с ...");
 * - ends complete blocks with punctuation for clean TTS cuts;
 * - keeps `\n\n` breaks between Exterior, Interior, and Closing sections so the 3-scene editor stays intact.
 */
export function joinShotPlanText(rows: ReadonlyArray<ShotPlanRow>): string {
  const spokenRows = rows.filter((r) => !isEngineIntroRow(r));
  const cleaned = spokenRows
    .map((r, i) => ({
      text: r.text.replace(/\s+/g, " ").trim(),
      bucket: sceneBucketForRow(r, i),
    }))
    .filter((item) => item.text.length > 0);
  if (cleaned.length === 0) return "";

  let out = "";
  for (let i = 0; i < cleaned.length; i++) {
    const cur = cleaned[i];
    const next = cleaned[i + 1];
    const nextContinuesSentence = Boolean(
      next && !TERMINAL_PUNCT.test(cur.text) && /^[\p{Ll}]/u.test(next.text),
    );
    const piece = nextContinuesSentence || TERMINAL_PUNCT.test(cur.text) ? cur.text : `${cur.text}.`;
    out += piece;
    if (next) {
      const breakParagraph =
        !nextContinuesSentence &&
        SENTENCE_END_PUNCT.test(piece) &&
        cur.bucket !== next.bucket;
      out += breakParagraph ? "\n\n" : " ";
    }
  }
  return out;
}

/** Returns 0-based indices of rows whose text duplicates an earlier row in the shot plan. */
export function findDuplicateShotPlanRowIndices(rows: ReadonlyArray<ShotPlanRow>): number[] {
  const seen = new Set<string>();
  const dups: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (isEngineIntroRow(rows[i])) continue;
    const key = normalizeSentenceKey(rows[i].text);
    if (key.length < 4) continue;
    if (seen.has(key)) {
      dups.push(i);
    } else {
      seen.add(key);
    }
  }
  return dups;
}

function collapse(t: string): string {
  return t.replace(/\s+/g, " ").trim();
}

/** True when the plan still describes exactly the current voiceover (no later manual edits). */
export function isShotPlanInSync(rows: ReadonlyArray<ShotPlanRow>, voiceoverText: string): boolean {
  return rows.length > 0 && collapse(joinShotPlanText(rows)) === collapse(voiceoverText);
}

/**
 * Sanitizes legacy/saved shot plans so every row owns strictly ONE primary clip (`clipIds[0]`),
 * matching what the Shot Plan editor and per-shot Modal Trimmer show and trim.
 */
export function normalizeShotPlanSingleClipPerRow(rows: ReadonlyArray<ShotPlanRow>): ShotPlanRow[] {
  let changed = false;
  const normalized = rows.map((r) => {
    if (r.clipIds.length <= 1) return r;
    changed = true;
    return { ...r, clipIds: [r.clipIds[0]] };
  });
  return changed ? normalized : [...rows];
}

/**
 * Keeps the opening `"engine_intro"` row at index 0 synchronized with `carSoundConfig`:
 * - When Engine Intro (`enabled && placement === "intro_hook"`) is ON: ensures Row #0 is an
 *   `"engine_intro"` row with up-to-date `engineSoundDurationSec`, preserving the user's chosen
 *   clip, trim, and speed (and auto-adding Row #0 for existing saved sessions!).
 * - When Engine Intro is OFF: removes any `"engine_intro"` row cleanly.
 * Returns the SAME array reference when already in sync (safe inside React effects).
 */
export function syncShotPlanEngineIntroRow(
  rows: ShotPlanRow[],
  clips: ReadonlyArray<
    Pick<
      ClipOpticalSummary,
      "clipId" | "duration" | "zone" | "shotTag" | "included" | "optimalStartSec" | "optimalEndSec"
    > &
      Partial<
        Pick<
          ClipOpticalSummary,
          "audioRole" | "engineEventRole" | "trimStartSec" | "trimEndSec"
        >
      >
  >,
  carSoundConfig: CarSoundConfig,
  opts?: { fallbackBufferDurSec?: number | null },
): ShotPlanRow[] {
  const includedClips = clips.filter((c) => c.included !== false);
  const pool = includedClips.length > 0 ? includedClips : clips;
  const existingIdx = rows.findIndex((r) => isEngineIntroRow(r));

  let separateEngineDur = calcEffectiveEngineIntroDurationSec(carSoundConfig);
  if (
    separateEngineDur <= 0.2 &&
    carSoundConfig.enabled &&
    carSoundConfig.placement === "intro_hook" &&
    typeof opts?.fallbackBufferDurSec === "number" &&
    Number.isFinite(opts.fallbackBufferDurSec) &&
    opts.fallbackBufferDurSec > 0.2
  ) {
    separateEngineDur = Math.round(Math.min(6.8, opts.fallbackBufferDurSec) * 100) / 100;
  }

  // Also detect any unplanned opening `car_sound` video clip that `buildAllClipsTimeline` places at segments[0]!
  const spokenClipIds = new Set(
    rows.filter((r) => !isEngineIntroRow(r)).flatMap((r) => r.clipIds),
  );
  const openingCarClip =
    separateEngineDur <= 0.2
      ? includedClips.find(
          (c) =>
            (c.audioRole === "car_sound" ||
              (c.engineEventRole != null && c.engineEventRole !== "none")) &&
            !spokenClipIds.has(c.clipId),
        )
      : undefined;
  const openingCarClipDur = openingCarClip
    ? (() => {
        const s = openingCarClip.trimStartSec ?? 0;
        const e =
          typeof openingCarClip.trimEndSec === "number" && openingCarClip.trimEndSec > s + 0.25
            ? openingCarClip.trimEndSec
            : openingCarClip.duration;
        return Math.round(Math.min(6.8, Math.max(0.8, e - s)) * 100) / 100;
      })()
    : 0;

  const engineDur = separateEngineDur > 0.2 ? separateEngineDur : openingCarClipDur;

  if (engineDur <= 0.2) {
    if (existingIdx < 0) return rows;
    return rows.filter((r) => !isEngineIntroRow(r));
  }

  if (pool.length === 0) return rows;

  const pickBestIntroClip = () => {
    if (openingCarClip) return openingCarClip;
    const preferredTags: PhotoShotTag[] = [
      "ext_exhaust",
      "ext_rear",
      "ext_front_hero",
      "ext_front_34",
      "ext_rear_34",
      "ext_engine",
    ];
    for (const tag of preferredTags) {
      const hit = pool.find((c) => c.shotTag === tag);
      if (hit) return hit;
    }
    return pool.find((c) => (c.zone || "exterior") === "exterior") ?? pool[0];
  };

  if (existingIdx >= 0) {
    const cur = rows[existingIdx];
    const hasValidClip = cur.clipIds[0] && pool.some((c) => c.clipId === cur.clipIds[0]);
    const durChanged = Math.abs((cur.engineSoundDurationSec ?? 0) - engineDur) > 0.05;
    if (existingIdx === 0 && hasValidClip && !durChanged) {
      return rows;
    }
    const chosenClip = hasValidClip
      ? pool.find((c) => c.clipId === cur.clipIds[0])!
      : pickBestIntroClip();
    const fallbackWin = computeSpeechMatchedTrimWindow({
      clipDurationSec: chosenClip.duration,
      speechDurationSec: engineDur,
      speed: cur.speed ?? 1.0,
      anchorCenterSec:
        chosenClip.optimalStartSec != null && chosenClip.optimalEndSec != null
          ? (chosenClip.optimalStartSec + chosenClip.optimalEndSec) / 2
          : undefined,
    });
    const updated: ShotPlanRow = {
      ...cur,
      kind: "engine_intro",
      clipIds: [chosenClip.clipId],
      text: "",
      autoText: "",
      engineSoundDurationSec: engineDur,
      label: "🔥 Звук на двигателя (Интро)",
      ...(!hasValidClip ? { trimStartSec: undefined, trimEndSec: undefined } : {}),
      autoTrimStartSec:
        durChanged || !hasValidClip ? fallbackWin.startSec : (cur.autoTrimStartSec ?? fallbackWin.startSec),
      autoTrimEndSec:
        durChanged || !hasValidClip ? fallbackWin.endSec : (cur.autoTrimEndSec ?? fallbackWin.endSec),
    };
    const rest = rows.filter((_, i) => i !== existingIdx);
    return [updated, ...rest];
  }

  const bestClip = pickBestIntroClip();
  const win = computeSpeechMatchedTrimWindow({
    clipDurationSec: bestClip.duration,
    speechDurationSec: engineDur,
    speed: 1.0,
    anchorCenterSec:
      bestClip.optimalStartSec != null && bestClip.optimalEndSec != null
        ? (bestClip.optimalStartSec + bestClip.optimalEndSec) / 2
        : undefined,
  });
  const introRow: ShotPlanRow = {
    id: "shot-engine-intro",
    kind: "engine_intro",
    clipIds: [bestClip.clipId],
    text: "",
    autoText: "",
    engineSoundDurationSec: engineDur,
    zone: bestClip.zone ?? "exterior",
    label: "🔥 Звук на двигателя (Интро)",
    autoTrimStartSec: win.startSec,
    autoTrimEndSec: win.endSec,
    autoSpeed: 1.0,
  };
  return [introRow, ...rows];
}

/** Converts the UI plan into the engine format (clip ids → current clip indices). */
export function toEngineShotPlan(
  rows: ReadonlyArray<ShotPlanRow>,
  clips: ReadonlyArray<Pick<ClipOpticalSummary, "clipId" | "clipIndex">>,
): DirectorShotPlanRow[] {
  const idxById = new Map(clips.map((c) => [c.clipId, c.clipIndex] as const));
  const out: DirectorShotPlanRow[] = [];
  for (const r of rows) {
    const resolvedIndices = r.clipIds
      .map((id) => idxById.get(id))
      .filter((v): v is number => typeof v === "number");
    // Strictly pass only the single visible primary clip per row so hidden secondary clips
    // from older saved sessions can never spawn unexpected extra shots in Full Player / Render.
    const clipIndices = resolvedIndices.length > 0 ? [resolvedIndices[0]] : [];
    const isIntro = isEngineIntroRow(r);
    if (isIntro || r.text.trim()) {
      const hasRowTrim =
        typeof r.trimStartSec === "number" &&
        typeof r.trimEndSec === "number" &&
        Number.isFinite(r.trimStartSec) &&
        Number.isFinite(r.trimEndSec) &&
        r.trimEndSec > r.trimStartSec + 0.25;
      const hasRowSpeed =
        typeof r.speed === "number" &&
        Number.isFinite(r.speed) &&
        r.speed >= MIN_SHOT_SPEED &&
        r.speed <= MAX_SHOT_SPEED;
      out.push({
        clipIndices,
        text: isIntro ? "" : r.text.replace(/\s+/g, " ").trim(),
        ...(isIntro ? { kind: "engine_intro" as const } : {}),
        ...(hasRowTrim ? { trimStartSec: r.trimStartSec, trimEndSec: r.trimEndSec } : {}),
        ...(hasRowSpeed ? { speed: clampShotSpeed(r.speed!) } : {}),
      });
    }
  }
  return out;
}

export function moveShotPlanRow(
  rows: ReadonlyArray<ShotPlanRow>,
  index: number,
  dir: -1 | 1,
): ShotPlanRow[] {
  const target = index + dir;
  if (index < 0 || index >= rows.length || target < 0 || target >= rows.length) return [...rows];
  // Keep Engine Intro row pinned at position #1 (index 0) before all spoken presentation rows
  if (isEngineIntroRow(rows[index]) || isEngineIntroRow(rows[target])) return [...rows];
  const next = [...rows];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** Replaces the main clip of a row (the user picked another shot for this sentence; clips may be reused/duplicated across rows). */
export function assignClipToShotRow(
  rows: ReadonlyArray<ShotPlanRow>,
  rowIndex: number,
  clipId: string,
): ShotPlanRow[] {
  return rows.map((r, i) => {
    if (i !== rowIndex) return r;
    const sameClip = r.clipIds[0] === clipId;
    return sameClip
      ? { ...r, clipIds: [clipId] }
      : {
          ...r,
          clipIds: [clipId],
          trimStartSec: undefined,
          trimEndSec: undefined,
          autoTrimStartSec: undefined,
          autoTrimEndSec: undefined,
        };
  });
}

/** Locks a specific [trimStartSec, trimEndSec] source window onto one shot plan row. */
export function setShotPlanRowTrim(
  rows: ReadonlyArray<ShotPlanRow>,
  rowIndex: number,
  trimStartSec: number,
  trimEndSec: number,
): ShotPlanRow[] {
  const s = Math.max(0, Math.round(trimStartSec * 100) / 100);
  const e = Math.max(s + 0.3, Math.round(trimEndSec * 100) / 100);
  return rows.map((r, i) =>
    i === rowIndex
      ? {
          ...r,
          clipIds: r.clipIds.length > 1 ? [r.clipIds[0]] : r.clipIds,
          trimStartSec: s,
          trimEndSec: e,
        }
      : r,
  );
}

/** Clears any per-row manual trim override so the row falls back to the clip's own trim/auto timing. */
export function clearShotPlanRowTrim(
  rows: ReadonlyArray<ShotPlanRow>,
  rowIndex: number,
): ShotPlanRow[] {
  return rows.map((r, i) =>
    i === rowIndex ? { ...r, trimStartSec: undefined, trimEndSec: undefined } : r,
  );
}

/** Locks a butter-smooth slow-motion / fast-motion speed (0.25x..3.0x) onto one shot plan row. */
export function setShotPlanRowSpeed(
  rows: ReadonlyArray<ShotPlanRow>,
  rowIndex: number,
  speed: number,
): ShotPlanRow[] {
  const clamped = clampShotSpeed(speed);
  return rows.map((r, i) =>
    i === rowIndex
      ? {
          ...r,
          clipIds: r.clipIds.length > 1 ? [r.clipIds[0]] : r.clipIds,
          speed: clamped,
        }
      : r,
  );
}

/** Clears any per-row manual speed override so the row falls back to automatic cinema speed. */
export function clearShotPlanRowSpeed(
  rows: ReadonlyArray<ShotPlanRow>,
  rowIndex: number,
): ShotPlanRow[] {
  return rows.map((r, i) => (i === rowIndex ? { ...r, speed: undefined } : r));
}

/**
 * Sets (or clears) a row's Slow-Mo / Fast-Mo speed AND immediately resizes the row's red trim
 * window (`trimStartSec..trimEndSec`) so its output playback duration matches the shot's spoken
 * (or engine intro) seconds (`(trimEndSec - trimStartSec) / speed === targetDurationSec`), keeping
 * the user's current start position anchored.
 */
export function setShotPlanRowSpeedAndResizeTrim(
  rows: ReadonlyArray<ShotPlanRow>,
  rowIndex: number,
  speed: number | undefined,
  clipDurationSec: number,
  speechDurationSec?: number | null,
): ShotPlanRow[] {
  return rows.map((r, i) => {
    if (i !== rowIndex) return r;
    const primaryClipIds = r.clipIds.length > 1 ? [r.clipIds[0]] : r.clipIds;
    const nextSpeed =
      typeof speed === "number" && Number.isFinite(speed) ? clampShotSpeed(speed) : undefined;
    const resolvedSpeed = nextSpeed ?? 1.0;
    const speechDur =
      typeof speechDurationSec === "number" && Number.isFinite(speechDurationSec) && speechDurationSec > 0.1
        ? speechDurationSec
        : isEngineIntroRow(r)
          ? (r.engineSoundDurationSec ?? 4.5)
          : estimateRowSpeechDurationSec(r.text);
    const hasValidClip = Number.isFinite(clipDurationSec) && clipDurationSec > 0.35;
    if (!hasValidClip || speechDur <= 0.1) {
      return { ...r, clipIds: primaryClipIds, speed: nextSpeed };
    }
    const anchorStart =
      typeof r.trimStartSec === "number" && Number.isFinite(r.trimStartSec)
        ? r.trimStartSec
        : typeof r.autoTrimStartSec === "number" && Number.isFinite(r.autoTrimStartSec)
          ? r.autoTrimStartSec
          : undefined;
    const win = computeSpeechMatchedTrimWindow({
      clipDurationSec,
      speechDurationSec: speechDur,
      speed: resolvedSpeed,
      anchorStartSec: anchorStart,
    });
    return {
      ...r,
      clipIds: primaryClipIds,
      speed: nextSpeed,
      trimStartSec: win.startSec,
      trimEndSec: win.endSec,
      autoTrimStartSec: win.startSec,
      autoTrimEndSec: win.endSec,
    };
  });
}

function normalizeDisplayAlignToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .trim();
}

function tokenizeDisplayWordsForAlign(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .map(normalizeDisplayAlignToken)
    .filter(Boolean);
}

/**
 * Partitions `validTimings[0 .. M - 1]` strictly monotonically across `texts` (1 range per non-empty row).
 *
 * Uses whitespace-first display-word normalization so hyphenated Bulgarian/automotive tokens
 * (`"21-цолови"`, `"Head-Up"`, `"360-градусова"`, `"S-Line"`, `"4-зонов"`) stay 1 token on BOTH
 * sides (never drifting word counts) and standalone symbols (`"€"`, `"—"`) stay attached to their row.
 */
function partitionWordTimingsAcrossTexts(
  texts: ReadonlyArray<string>,
  validTimings: ReadonlyArray<WordTiming>,
): Array<{ startIdx: number; endIdx: number } | null> | null {
  const M = validTimings.length;
  const nonEmpty: Array<{ rowIdx: number; toks: string[] }> = [];
  for (let i = 0; i < texts.length; i++) {
    const toks = tokenizeDisplayWordsForAlign(texts[i] || "");
    if (toks.length > 0) nonEmpty.push({ rowIdx: i, toks });
  }
  const n = nonEmpty.length;
  if (n === 0 || M < n) return null;

  const indexedWt: Array<{ tok: string; origIdx: number }> = [];
  for (let k = 0; k < M; k++) {
    const tok = normalizeDisplayAlignToken(validTimings[k].word || "");
    if (tok.length > 0) indexedWt.push({ tok, origIdx: k });
  }
  if (indexedWt.length < n) return null;

  const tokenMatches = (wt: string, tok: string | undefined): boolean => {
    if (!tok || !wt) return false;
    return wt === tok || (tok.length >= 4 && wt.startsWith(tok.slice(0, 4))) || (wt.length >= 4 && tok.startsWith(wt.slice(0, 4)));
  };

  const totalRowToks = nonEmpty.reduce((acc, r) => acc + r.toks.length, 0);
  const out: Array<{ startIdx: number; endIdx: number } | null> = new Array(texts.length).fill(null);

  // Fast 100%-exact path: `validTimings` came from display-projected TTS of `joinShotPlanText`
  // so every alphanumeric display word matches 1:1 in exact order!
  if (indexedWt.length === totalRowToks) {
    let flatPos = 0;
    let exactMatches = 0;
    for (const r of nonEmpty) {
      for (const tok of r.toks) {
        if (tokenMatches(indexedWt[flatPos].tok, tok)) exactMatches++;
        flatPos++;
      }
    }
    if (exactMatches / Math.max(1, totalRowToks) >= 0.85) {
      const startOrig: number[] = new Array(n).fill(0);
      let pos = 0;
      for (let i = 0; i < n; i++) {
        startOrig[i] = i === 0 ? 0 : indexedWt[pos].origIdx;
        pos += nonEmpty[i].toks.length;
      }
      for (let i = 0; i < n; i++) {
        const sIdx = startOrig[i];
        const eIdx = i === n - 1 ? M - 1 : Math.max(sIdx, startOrig[i + 1] - 1);
        out[nonEmpty[i].rowIdx] = { startIdx: sIdx, endIdx: eIdx };
      }
      return out;
    }
  }

  // Fallback path (e.g. expanded spoken numbers like "59 880 €" -> 7 spoken Bulgarian words):
  // multi-word anchor + previous-last-word + silence-pause + monotonic distance scorer on `indexedWt`.
  const K = indexedWt.length;
  const rawStarts: number[] = new Array(n).fill(0);
  let cursorW = 0;
  let cumWords = 0;

  for (let i = 0; i < n; i++) {
    const rw = nonEmpty[i].toks;
    const minAllowed = i === 0 ? 0 : rawStarts[i - 1] + 1;
    const maxAllowed = Math.max(minAllowed, K - (n - i));

    if (i === 0) {
      rawStarts[0] = 0;
    } else {
      const propStart = Math.round((cumWords / Math.max(1, totalRowToks)) * K);
      const expectedStart = Math.max(minAllowed, Math.min(maxAllowed, Math.max(cursorW, propStart)));
      const prevRw = nonEmpty[i - 1].toks;
      const prevLastTok = prevRw.length > 0 ? prevRw[prevRw.length - 1] : undefined;
      const firstTok = rw[0];
      const secondTok = rw[1];

      const loS = Math.max(minAllowed, Math.min(cursorW, propStart) - 6);
      const hiS = Math.min(maxAllowed, Math.max(cursorW, propStart) + 10);
      let bestK = expectedStart;
      let bestScore = -1;

      for (let k = loS; k <= hiS; k++) {
        let score = 0;
        const m0 = tokenMatches(indexedWt[k].tok, firstTok);
        const m1 = Boolean(secondTok && k + 1 < K && tokenMatches(indexedWt[k + 1].tok, secondTok));
        if (m0 && m1) {
          score += 200;
        } else if (m0 && firstTok && firstTok.length >= 3) {
          score += 100;
        } else if (m1 && secondTok && secondTok.length >= 3) {
          score += 80;
        } else if (m0 && Math.abs(k - expectedStart) <= 2) {
          score += 40;
        }
        if (prevLastTok && prevLastTok.length >= 3 && k > 0 && tokenMatches(indexedWt[k - 1].tok, prevLastTok)) {
          score += 60;
        }
        const curOrig = indexedWt[k].origIdx;
        if (curOrig > 0 && validTimings[curOrig].start - validTimings[curOrig - 1].end >= 0.08) {
          score += 35;
        }
        if (score > 0) {
          const adjusted = score - Math.abs(k - expectedStart) * 8;
          if (adjusted > bestScore) {
            bestScore = adjusted;
            bestK = k;
          }
        }
      }
      rawStarts[i] = bestK;
    }

    const nextMaxAllowed = i + 1 < n ? Math.max(rawStarts[i] + 1, K - (n - (i + 1))) : K - 1;
    const expectedEnd = Math.min(
      nextMaxAllowed - 1,
      Math.max(rawStarts[i], rawStarts[i] + Math.max(1, rw.length) - 1),
    );
    let endIdx = expectedEnd;
    const lastTok = rw.length > 0 ? rw[rw.length - 1] : undefined;
    if (lastTok && lastTok.length >= 3) {
      const loE = Math.max(rawStarts[i], expectedEnd - 4);
      const hiE = Math.min(nextMaxAllowed - 1, expectedEnd + 6);
      let bestEndDist = 1e9;
      for (let k = loE; k <= hiE; k++) {
        if (tokenMatches(indexedWt[k].tok, lastTok)) {
          const dist = Math.abs(k - expectedEnd);
          if (dist < bestEndDist) {
            bestEndDist = dist;
            endIdx = k;
          }
        }
      }
    }
    cursorW = Math.min(nextMaxAllowed, Math.max(rawStarts[i] + 1, endIdx + 1));
    cumWords += rw.length;
  }

  // Strictly monotonic ownership mapped back to original `validTimings[0 .. M - 1]`
  const startOrig: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const minS = i === 0 ? 0 : startOrig[i - 1] + 1;
    const maxS = Math.max(minS, M - (n - i));
    const mapped = i === 0 ? 0 : indexedWt[Math.max(0, Math.min(K - 1, rawStarts[i]))].origIdx;
    startOrig[i] = Math.max(minS, Math.min(maxS, mapped));
  }
  for (let i = 0; i < n; i++) {
    const sIdx = startOrig[i];
    const eIdx = i === n - 1 ? M - 1 : Math.max(sIdx, startOrig[i + 1] - 1);
    out[nonEmpty[i].rowIdx] = { startIdx: sIdx, endIdx: eIdx };
  }
  return out;
}

function speechWeightForText(text: string): number {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return 0;
  const sentenceStops = (clean.match(/[.!?…]/g) || []).length;
  const commas = (clean.match(/[,;:—–]/g) || []).length;
  return clean.length + sentenceStops * 6 + commas * 3;
}

/**
 * Resolves the exact `[startSec, endSec]` slice inside the full synthesized AI narrator audio
 * that speaks `rows[rowIndex].text`. Uses TTS `wordTimings` alignment when available and falls back
 * to punctuation-weighted character pacing so every shot row can play its own voiceover in the player.
 */
export function resolveShotRowNarrationWindow(
  rows: ReadonlyArray<Pick<ShotPlanRow, "text" | "kind">>,
  rowIndex: number,
  totalAudioDurSec: number,
  wordTimings?: ReadonlyArray<WordTiming>,
): { startSec: number; endSec: number; matchedByTimings: boolean } | null {
  if (
    rowIndex < 0 ||
    rowIndex >= rows.length ||
    !Number.isFinite(totalAudioDurSec) ||
    totalAudioDurSec <= 0.05
  ) {
    return null;
  }
  if (isEngineIntroRow(rows[rowIndex])) return null;
  const targetText = (rows[rowIndex].text || "").replace(/\s+/g, " ").trim();
  if (!targetText) return null;

  const round2 = (v: number) => Math.round(v * 100) / 100;
  const clampT = (v: number) => Math.max(0, Math.min(totalAudioDurSec, v));

  // Primary: align rows sequentially against real TTS word timings (hyphen- & symbol-safe!)
  const validTimings = (wordTimings || []).filter(
    (w) =>
      typeof w.start === "number" &&
      typeof w.end === "number" &&
      Number.isFinite(w.start) &&
      Number.isFinite(w.end) &&
      w.end >= w.start,
  );
  if (validTimings.length > 0) {
    const ranges = partitionWordTimingsAcrossTexts(
      rows.map((r) => (isEngineIntroRow(r) ? "" : r.text || "")),
      validTimings,
    );
    const mine = ranges ? ranges[rowIndex] : null;
    if (mine) {
      const nextRange = ranges!.slice(rowIndex + 1).find((x) => x !== null) || null;
      const rawStart = validTimings[mine.startIdx].start;
      const rawEnd = validTimings[mine.endIdx].end;
      const nextStart = nextRange ? validTimings[nextRange.startIdx].start : totalAudioDurSec;
      const startSec = clampT(Math.max(0, rawStart - 0.03));
      const endLimit = Math.max(rawEnd + 0.04, Math.min(totalAudioDurSec, nextStart));
      const endSec = clampT(Math.max(startSec + 0.25, Math.min(endLimit, rawEnd + 0.14)));
      return { startSec: round2(startSec), endSec: round2(endSec), matchedByTimings: true };
    }
  }

  // Fallback: punctuation-weighted character pacing across all rows
  const weights = rows.map((r) => (isEngineIntroRow(r) ? 0 : speechWeightForText(r.text || "")));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  if (totalWeight <= 0) return null;
  let before = 0;
  for (let i = 0; i < rowIndex; i++) before += weights[i];
  const mineW = weights[rowIndex];
  const startSec = clampT((before / totalWeight) * totalAudioDurSec);
  const endSec = clampT(
    Math.max(startSec + 0.3, ((before + mineW) / totalWeight) * totalAudioDurSec),
  );
  return { startSec: round2(startSec), endSec: round2(endSec), matchedByTimings: false };
}

/** Duplicates a shot row right below itself so the user can split details or reuse the same clip for another detail. */
export function duplicateShotPlanRow(
  rows: ReadonlyArray<ShotPlanRow>,
  rowIndex: number,
): ShotPlanRow[] {
  if (rowIndex < 0 || rowIndex >= rows.length) return [...rows];
  const src = rows[rowIndex];
  if (isEngineIntroRow(src)) return [...rows];
  const usedIds = new Set(rows.map((r) => r.id));
  let suffix = 2;
  let newId = `${src.id}-dup-${suffix}`;
  while (usedIds.has(newId)) {
    suffix++;
    newId = `${src.id}-dup-${suffix}`;
  }
  const copy: ShotPlanRow = {
    ...src,
    id: newId,
    clipIds: src.clipIds.slice(0, 1),
    text: src.text,
    autoText: src.autoText,
    trimStartSec: undefined,
    trimEndSec: undefined,
  };
  const next = [...rows];
  next.splice(rowIndex + 1, 0, copy);
  return next;
}

/** Removes a shot row when at least one other spoken row remains (Engine Intro row is controlled by the Engine Sound toggle). */
export function removeShotPlanRow(
  rows: ReadonlyArray<ShotPlanRow>,
  rowIndex: number,
): ShotPlanRow[] {
  if (rowIndex < 0 || rowIndex >= rows.length) return [...rows];
  if (isEngineIntroRow(rows[rowIndex])) return [...rows];
  const spokenCount = rows.filter((r) => !isEngineIntroRow(r)).length;
  if (spokenCount <= 1) return [...rows];
  return rows.filter((_, i) => i !== rowIndex);
}

/** Drops clips that no longer exist (e.g. removed by the user); rows keep their text so no narration is lost. */
export function pruneShotPlan(
  rows: ReadonlyArray<ShotPlanRow>,
  existingClipIds: ReadonlySet<string>,
): ShotPlanRow[] {
  return rows.map((r) => ({ ...r, clipIds: r.clipIds.filter((id) => existingClipIds.has(id)) }));
}

/** Bulgarian names of the spoken features recognised in the narration text. */
export const SPOKEN_FEATURE_LABELS_BG: Record<string, string> = {
  brakes: "Керамични спирачки / Спирачки",
  wheels: "Джанти",
  headlights: "Фарове",
  grille: "Предна решетка",
  mirrors: "Огледала",
  roof: "Панорамен покрив",
  sunroof_interior: "Панорама отвътре",
  power: "Конски сили (най-близък кадър)",
  engine: "Двигател",
  rear_ext: "Задна част",
  exhaust: "Ауспуси",
  taillights: "Задни стопове",
  ambient: "Амбиентно осветление",
  side_profile: "Профил",
  head_up: "Head-Up дисплей",
  camera_screen: "360° камери",
  gauges: "Километраж и уреди",
  cockpit: "Волан и табло",
  screen_media: "Мултимедия",
  climate: "Климатроник",
  gear_climate: "Скоростен лост",
  rear_seats: "Задни седалки",
  front_seats: "Седалки",
  door_panel: "Врата и бутони",
  door_audio_memory: "Озвучаване",
  trunk: "Багажник",
  keys: "Ключове и документи",
};

export interface ShotRowMatch {
  /** match = clip shows what is spoken; mismatch = it does not; generic = no specific feature spoken. */
  status: "match" | "mismatch" | "generic";
  /** What the text talks about (Bulgarian), when a specific feature is recognised. */
  spokenBg?: string;
  /** What the main clip was recognised as (Bulgarian). */
  clipBg?: string;
}

type MatchClip = Pick<
  ClipOpticalSummary,
  "clipId" | "shotTag" | "zone" | "subjectWidthRatio" | "included"
> &
  Partial<
    Pick<
      ClipOpticalSummary,
      "exactBadgeBg" | "shotLabelBg" | "detectedInteriorFeaturesBg" | "keyframeVisions"
    >
  >;

function clipMatchesSpokenFeature(
  feat: ReturnType<typeof detectVisualFeatureFromText>,
  clip: MatchClip,
  bestCloseness: number,
): boolean {
  if (!feat.featureKey) return false;
  if (feat.featureKey === "power") {
    return rankClipCloseness(clip.shotTag, clip.subjectWidthRatio) >= bestCloseness - 0.03;
  }
  const acceptedTags = feat.preferredTags.slice(0, 2);
  if (clip.shotTag && acceptedTags.includes(clip.shotTag)) return true;
  if (
    clip.keyframeVisions?.some(
      (kf) => (kf.confidence ?? 1) >= 0.52 && acceptedTags.includes(kf.shotTag),
    )
  ) {
    return true;
  }
  const textHints = [
    ...(clip.detectedInteriorFeaturesBg || []),
    clip.exactBadgeBg || "",
    clip.shotLabelBg || "",
  ].join(" ");
  if (textHints.trim()) {
    const clipZone = clip.zone || inferZoneFromShotTag(clip.shotTag) || "exterior";
    if (detectVisualFeatureFromText(textHints, clipZone).featureKey === feat.featureKey) {
      return true;
    }
  }
  return false;
}

/**
 * Verifies, for one plan row, that the main clip really shows what the text says
 * (e.g. "керамични спирачки" ↔ brakes/wheel clip, "Head-Up дисплей" ↔ HUD clip, "джанти" ↔ wheel clip,
 * "конски сили" ↔ the closest-up clip of all).
 */
export function evaluateShotRowMatch(
  row: Pick<ShotPlanRow, "text" | "clipIds" | "zone" | "kind">,
  allClips: ReadonlyArray<MatchClip>,
): ShotRowMatch {
  const main = allClips.find((c) => c.clipId === row.clipIds[0]);
  const clipBg =
    main?.exactBadgeBg || (main?.shotTag ? PHOTO_SHOT_LABELS_BG[main.shotTag] : undefined);
  if (isEngineIntroRow(row)) return { status: "generic", clipBg };
  const feat = detectVisualFeatureFromText(row.text, row.zone ?? "exterior");
  if (!feat.featureKey) return { status: "generic", clipBg };
  const spokenBg = SPOKEN_FEATURE_LABELS_BG[feat.featureKey] ?? feat.featureKey;
  if (!main) return { status: "mismatch", spokenBg, clipBg };

  const included = allClips.filter((c) => c.included !== false);
  const best = Math.max(...included.map((c) => rankClipCloseness(c.shotTag, c.subjectWidthRatio)), 0);
  const ok = clipMatchesSpokenFeature(feat, main, best);
  return { status: ok ? "match" : "mismatch", spokenBg, clipBg };
}

/** Plain-text export of the whole plan so the user can copy / edit the narration shot by shot. */
export function formatShotPlanAsText(
  rows: ReadonlyArray<ShotPlanRow>,
  clips: ReadonlyArray<Pick<ClipOpticalSummary, "clipId" | "clipIndex" | "shotTag">>,
): string {
  return rows
    .map((r, i) => {
      const main = clips.find((c) => c.clipId === r.clipIds[0]);
      const label = main
        ? `Клип ${main.clipIndex + 1}${main.shotTag ? ` • ${PHOTO_SHOT_LABELS_BG[main.shotTag]}` : ""}`
        : "без клип";
      if (isEngineIntroRow(r)) {
        return `[Кадър ${i + 1} — 🔥 Звук на двигателя (${label})]\n(Интро звук от двигателя)`;
      }
      return `[Кадър ${i + 1} — ${label}]\n${r.text.replace(/\s+/g, " ").trim()}`;
    })
    .join("\n\n");
}

// ──────────────────────────────────────────────────────────────────────────────────────────────
// "Текст по кадрите": make the narration follow the uploaded clips (no "says one thing, shows another")
// ──────────────────────────────────────────────────────────────────────────────────────────────

/** Neutral Bulgarian sentence per recognised shot — used when a clip has nothing said about it yet. */
export const SHOT_TEMPLATE_SENTENCES_BG: Partial<Record<PhotoShotTag, string>> = {
  ext_front_hero: "Строгият и динамичен дизайн отпред веднага привлича погледа.",
  ext_front_34: "Автомобилът впечатлява с динамична визия и силно присъствие на пътя.",
  ext_side_profile: "Страничният профил подчертава елегантния силует на автомобила.",
  ext_rear: "Отзад колата изглежда също толкова внушително.",
  ext_rear_34: "Отзад линиите са завършени и добре балансирани.",
  ext_wheel: "Красивите алуминиеви джанти допълват спортния вид.",
  ext_brakes: "Спортните спирачки и апарати подчертават високата сигурност и характер.",
  ext_headlight: "Модерните фарове осигуряват отлична видимост и стилен характер.",
  ext_taillight: "Задните стопове придават запомнящ се нощен силует.",
  ext_grille: "Предната решетка добавя характер на лицето на автомобила.",
  ext_mirror: "Външните огледала са удобни и добре интегрирани в дизайна.",
  ext_roof: "Панорамният покрив допълва елегантния облик на автомобила.",
  ext_engine: "Под капака работи надежден двигател.",
  ext_exhaust: "Ауспусите и дифузьорът допълват силуета отзад.",
  ext_detail: "Всеки детайл по екстериора е изпипан.",
  int_cockpit: "Вътре ви посреща удобен волан и модерно табло.",
  int_gauges: "Прегледният километраж и уредите дават цялата нужна информация.",
  int_hud: "Head-Up дисплеят показва важната информация директно на предното стъкло.",
  int_screen_console: "Мултимедийният екран е лесен за използване.",
  int_camera_screen: "360-градусовите камери правят паркирането лесно и безопасно.",
  int_gear_climate: "Скоростният лост и централната конзола са удобно разположени.",
  int_climate: "Климатроникът поддържа комфортна температура в салона.",
  int_front_seats: "Предните седалки са удобни и добре поддържат тялото.",
  int_rear_seats: "Задните седалки предлагат комфорт за пътниците.",
  int_door_panel: "Бутоните на вратите в салона са удобно и ергономично разположени.",
  int_audio: "Озвучителната система предлага богат и ясен звук.",
  int_ambient: "Амбиентното осветление създава уютна атмосфера в салона.",
  int_sunroof: "Панорамата отвътре прави салона светъл и просторен.",
  int_trunk: "Багажникът е просторен и практичен.",
  int_key_fob: "Автомобилът се предава с ключове и документи.",
  int_detail: "Интериорът е изпипан до най-малкия детайл.",
};

/** Legacy template sentences (kept for deduplicating previously saved scripts). */
const LEGACY_TEMPLATE_KEY_TO_TAG: Array<[string, PhotoShotTag]> = [
  ["Автомобилът впечатлява с изразителни линии и силно присъствие на пътя.", "ext_front_34"],
  ["Покривът допълва чистите линии на автомобила.", "ext_roof"],
  ["Вратите са с удобни и лесно достъпни бутони.", "int_door_panel"],
];

const TEMPLATE_KEY_TO_TAG = new Map<string, PhotoShotTag>([
  ...LEGACY_TEMPLATE_KEY_TO_TAG.map(
    ([sentence, tag]) => [normalizeSentenceKey(sentence), tag] as const,
  ),
  ...(Object.entries(SHOT_TEMPLATE_SENTENCES_BG) as Array<[PhotoShotTag, string | undefined]>)
    .filter((entry): entry is [PhotoShotTag, string] => Boolean(entry[1]))
    .map(([tag, sentence]) => [normalizeSentenceKey(sentence), tag] as const),
]);

/** Natural automotive walkaround order (Front → Side → Wheels/Brakes → Rear → Cabin → Trunk). */
const TAG_WALKAROUND_RANK: Record<PhotoShotTag, number> = {
  ext_front_hero: 1,
  ext_front_34: 2,
  ext_grille: 3,
  ext_headlight: 4,
  ext_side_profile: 5,
  ext_mirror: 5.5,
  ext_wheel: 6,
  ext_brakes: 6.5,
  ext_rear_34: 7,
  ext_rear: 8,
  ext_taillight: 9,
  ext_exhaust: 10,
  ext_engine: 11,
  ext_roof: 12,
  ext_detail: 13,
  int_cockpit: 20,
  int_hud: 21,
  int_gauges: 22,
  int_screen_console: 23,
  int_camera_screen: 24,
  int_gear_climate: 25,
  int_climate: 25.5,
  int_front_seats: 26,
  int_door_panel: 27,
  int_audio: 28,
  int_ambient: 28.5,
  int_sunroof: 29,
  int_rear_seats: 30,
  int_trunk: 31,
  int_key_fob: 31.5,
  int_detail: 32,
};

const FEATURE_WALKAROUND_RANK: Record<string, number> = {
  grille: 3,
  headlights: 4,
  side_profile: 5,
  mirrors: 5.5,
  wheels: 6,
  brakes: 6.5,
  rear_ext: 7.5,
  taillights: 9,
  exhaust: 10,
  engine: 11,
  power: 11,
  roof: 12,
  cockpit: 20,
  head_up: 21,
  gauges: 22,
  screen_media: 23,
  camera_screen: 24,
  gear_climate: 25,
  climate: 25.5,
  front_seats: 26,
  door_panel: 27,
  door_audio_memory: 28,
  ambient: 28.5,
  sunroof_interior: 29,
  rear_seats: 30,
  trunk: 31,
  keys: 31.5,
};

/** Wide full-car exterior shots — they illustrate any generic exterior sentence. */
const WIDE_EXTERIOR_TAGS = new Set<PhotoShotTag>([
  "ext_front_hero",
  "ext_front_34",
  "ext_side_profile",
  "ext_rear",
  "ext_rear_34",
]);

type AlignClip = ClipOpticalSummary;

function clipAcceptsFeature(
  feat: ReturnType<typeof detectVisualFeatureFromText>,
  clip: AlignClip,
  bestCloseness: number,
): boolean {
  return clipMatchesSpokenFeature(feat, clip, bestCloseness);
}

const CLAUSE_SPLIT_CONNECTORS = new Set([
  "и",
  "плюс",
  "както",
  "също",
  "с",
  "със",
  "а",
  "като",
  "но",
]);

type VisualClause = {
  text: string;
  feat: ReturnType<typeof detectVisualFeatureFromText>;
};

function splitPhraseByDistinctVisualFeatures(
  phrase: string,
  baseZone: PhotoZone,
): VisualClause[] {
  const tokens = phrase.trim().split(/\s+/).filter(Boolean);
  if (tokens.length >= 3) {
    for (let k = 1; k < tokens.length - 1; k++) {
      const rawTok = tokens[k].trim();
      const cleanTok = rawTok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase();
      const isSepSym = /^[-–—/+]$/.test(rawTok);
      if (CLAUSE_SPLIT_CONNECTORS.has(cleanTok) || isSepSym) {
        const prevClean = tokens[k - 1].replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
        if (
          cleanTok === "и" &&
          /^(?:сто|двеста|триста|четиристотин|петстотин|хиляда|хиляди|\d+)$/iu.test(prevClean)
        ) {
          continue;
        }
        const leftText = tokens.slice(0, k).join(" ");
        const rightText = tokens.slice(k).join(" ");
        const leftFeat = detectVisualFeatureFromText(leftText, baseZone);
        const rightFeat = detectVisualFeatureFromText(rightText, leftFeat.zone);
        const distinctFeatures =
          leftFeat.featureKey !== null &&
          rightFeat.featureKey !== null &&
          leftFeat.featureKey !== rightFeat.featureKey;
        const introThenFeature =
          (cleanTok === "с" || cleanTok === "със" || cleanTok === "и") &&
          k >= 4 &&
          tokens.length - k >= 2 &&
          leftFeat.featureKey === null &&
          rightFeat.featureKey !== null;
        if (distinctFeatures || introThenFeature) {
          return [
            { text: leftText, feat: leftFeat },
            ...splitPhraseByDistinctVisualFeatures(rightText, leftFeat.zone),
          ];
        }
      }
    }
  }
  return [{ text: phrase.trim(), feat: detectVisualFeatureFromText(phrase, baseZone) }];
}

function extractSentenceVisualClauses(sentence: string, fallbackZone: PhotoZone): VisualClause[] {
  const rough = sentence
    .split(/(?<=[,;—–:]+)\s+/u)
    .map((c) => c.trim())
    .filter(Boolean);
  let zone = fallbackZone;
  const out: VisualClause[] = [];
  for (const rc of rough) {
    const subs = splitPhraseByDistinctVisualFeatures(rc, zone);
    for (const s of subs) {
      zone = s.feat.zone;
      out.push(s);
    }
  }
  return out;
}

const LIST_LEAD_IN_RX =
  /^(.*?(?:впечатлява\s+с(?:ъс)?|изпъква\s+с(?:ъс)?|хваща\s+окото\s+с(?:ъс)?|оборудван\s+с(?:ъс)?|се\s+допълват\s+отлично\s+от|външните\s+детайли\s*[—–\-:]|разполагате\s+с(?:ъс)?|ви\s+очакват|имате|салон\p{L}*\s+(?:е\s+)?с(?:ъс)?|получавате|ви\s+посрещат|на\s+разположение\s+са|технологии\s*:|вижте\s+отблизо|има|предлага))\s+(.+)$/iu;

function splitListItemOnDistinctConjunction(item: string, baseZone: PhotoZone): string[] {
  const trimmed = item.trim();
  if (!trimmed) return [];
  const words = trimmed.split(/\s+/);
  if (words.length < 3) return [trimmed];
  for (let k = 1; k < words.length - 1; k++) {
    const clean = words[k].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase();
    if (clean !== "и" && clean !== "плюс" && clean !== "с" && clean !== "със") continue;
    const prev = words[k - 1].replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
    if (
      clean === "и" &&
      /^(?:сто|двеста|триста|четиристотин|петстотин|хиляда|хиляди|\d+)$/iu.test(prev)
    ) {
      continue;
    }
    const left = words.slice(0, k).join(" ").trim();
    const right = words.slice(k + 1).join(" ").trim();
    if (!left || !right) continue;
    const lf = detectVisualFeatureFromText(left, baseZone);
    const rf = detectVisualFeatureFromText(right, lf.zone);
    if (lf.featureKey && rf.featureKey && lf.featureKey !== rf.featureKey) {
      return [left, ...splitListItemOnDistinctConjunction(right, lf.zone)];
    }
  }
  return [trimmed];
}

function fixPrepositionBeforeWord(prefix: string, nextPhrase: string): string {
  const startsWithSZ = /^[сзs]/iu.test(nextPhrase.trim());
  if (/\sсъс$/iu.test(prefix) && !startsWithSZ) {
    return prefix.replace(/\sсъс$/iu, " с");
  }
  if (/\sс$/iu.test(prefix) && startsWithSZ) {
    return prefix.replace(/\sс$/iu, " със");
  }
  return prefix;
}

function allFeatureClausesSupported(
  sentence: string,
  fallbackZone: PhotoZone,
  clips: ReadonlyArray<AlignClip>,
  bestCloseness: number,
): boolean {
  const clauses = extractSentenceVisualClauses(sentence, fallbackZone);
  return clauses.every(
    (cl) => !cl.feat.featureKey || clips.some((c) => clipAcceptsFeature(cl.feat, c, bestCloseness)),
  );
}

/**
 * Checks a sentence's visual features against uploaded clips:
 * - if all mentioned features are shown, keeps the sentence intact;
 * - if none are shown, drops the sentence;
 * - if it's a multi-feature list with a mix of shown & unshown features, cleanly prunes only the unshown items.
 */
function pruneUnsupportedFeaturesFromSentence(
  sentence: string,
  fallbackZone: PhotoZone,
  clips: ReadonlyArray<AlignClip>,
  bestCloseness: number,
): { text: string | null; removed: string[] } {
  const clauses = extractSentenceVisualClauses(sentence, fallbackZone);
  const featClauses = clauses.filter((cl) => cl.feat.featureKey !== null);
  if (featClauses.length === 0) return { text: sentence, removed: [] };

  const supported = featClauses.filter((cl) =>
    clips.some((c) => clipAcceptsFeature(cl.feat, c, bestCloseness)),
  );
  if (supported.length === featClauses.length) return { text: sentence, removed: [] };
  if (supported.length === 0) return { text: null, removed: [sentence] };

  const endPunct = sentence.match(/[.!?…]+$/)?.[0] || ".";
  const body = sentence.replace(/[.!?…]+$/, "").trim();

  const listMatch = body.match(LIST_LEAD_IN_RX);
  if (listMatch) {
    const rawPrefix = listMatch[1].trim();
    const rawRest = listMatch[2].trim();
    const rawItems = rawRest
      .split(/\s*,\s*|\s+както\s+и\s+/iu)
      .map((x) => x.trim())
      .filter(Boolean)
      .flatMap((x) => splitListItemOnDistinctConjunction(x, fallbackZone));

    if (rawItems.length >= 2) {
      const keptItems: string[] = [];
      const droppedItems: string[] = [];
      for (const item of rawItems) {
        if (allFeatureClausesSupported(item, fallbackZone, clips, bestCloseness)) {
          keptItems.push(item);
        } else {
          droppedItems.push(item);
        }
      }
      if (keptItems.length > 0 && droppedItems.length > 0) {
        const joinedItems =
          keptItems.length === 1
            ? keptItems[0]
            : `${keptItems.slice(0, -1).join(", ")} и ${keptItems[keptItems.length - 1]}`;
        const fixedPrefix = fixPrepositionBeforeWord(rawPrefix, joinedItems);
        const rebuilt = `${fixedPrefix} ${joinedItems}${endPunct}`.replace(/\s{2,}/g, " ").trim();
        if (allFeatureClausesSupported(rebuilt, fallbackZone, clips, bestCloseness)) {
          return { text: rebuilt, removed: droppedItems };
        }
      }
    }
  }

  // Fallback for two independent clauses separated by `;`, `—`, or `, а `
  const parts = body
    .split(/\s*[;—–]\s*|\s*,\s+(?=а\s|докато\s)/iu)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    const keptParts: string[] = [];
    const droppedParts: string[] = [];
    for (const p of parts) {
      if (allFeatureClausesSupported(p, fallbackZone, clips, bestCloseness)) {
        keptParts.push(p);
      } else {
        droppedParts.push(p);
      }
    }
    if (keptParts.length > 0 && droppedParts.length > 0) {
      const cleanedFirst = keptParts[0].replace(/^(?:а|и|но|докато)\s+/iu, "").trim();
      if (cleanedFirst.split(/\s+/).filter(Boolean).length >= 2) {
        const cap = cleanedFirst.charAt(0).toUpperCase() + cleanedFirst.slice(1);
        const rebuilt = [cap, ...keptParts.slice(1)].join(" — ") + endPunct;
        if (allFeatureClausesSupported(rebuilt, fallbackZone, clips, bestCloseness)) {
          return { text: rebuilt, removed: droppedParts };
        }
      }
    }
  }

  return { text: null, removed: [sentence] };
}

function computeSentenceOrderRank(
  text: string,
  section: NarrativeSection,
  featureKey: string | null,
  shotTag?: PhotoShotTag,
): number {
  if (section === "opening") return 0;
  if (section === "exterior") {
    if (EXTERIOR_BRIDGE_RX.test(text)) return 2.5;
    if (shotTag && TAG_WALKAROUND_RANK[shotTag] !== undefined) return TAG_WALKAROUND_RANK[shotTag];
    if (featureKey && FEATURE_WALKAROUND_RANK[featureKey] !== undefined) {
      return FEATURE_WALKAROUND_RANK[featureKey];
    }
    return 13;
  }
  if (section === "interior") {
    if (INTERIOR_OPENING_RX.test(text) && !TEMPLATE_KEY_TO_TAG.has(normalizeSentenceKey(text))) {
      return 19;
    }
    if (shotTag && TAG_WALKAROUND_RANK[shotTag] !== undefined) return TAG_WALKAROUND_RANK[shotTag];
    if (featureKey && FEATURE_WALKAROUND_RANK[featureKey] !== undefined) {
      return FEATURE_WALKAROUND_RANK[featureKey];
    }
    return 32;
  }
  if (section === "closing_specs") return 40;
  if (section === "closing_price") return 50;
  return 60;
}

export interface AlignTextResult {
  rows: ShotPlanRow[];
  voiceoverText: string;
  /** Sentences written for clips that had nothing said about them. */
  added: string[];
  /** Sentences (or list items) removed because no uploaded clip shows what they talk about. */
  removed: string[];
  /** Duplicate or redundant template sentences cleaned up during alignment. */
  deduplicated: string[];
  /** True when kept sentences were reordered into proper Exterior → Interior → Closing narrative order. */
  reordered: boolean;
  /** Clips the recogniser could not identify (no sentence can be written for them). */
  unrecognizedClips: number;
  /** Rows whose clip still does not match the words after alignment (should be 0). */
  mismatches: number;
}

/**
 * Rewrites and orders the narration so it cleanly follows the uploaded clips:
 *  - removes duplicate / redundant sentences (never repeats the same shot sentence twice);
 *  - removes sentences (or unsupported list items) about features no clip shows;
 *  - adds at most ONE unique neutral sentence per uncovered visual feature / shot tag (never duplicates
 *    when several clips show the same angle, e.g. multiple rear clips);
 *  - orders all sentences into the natural car-reel arc: Opening Hook → Exterior walkaround →
 *    Interior tour → Specs & History → Price & Leasing → Call-to-Action (always last);
 *  - preserves 3-scene `\n\n` paragraph breaks and binds the result to clips via the automatic shot plan.
 */
export function alignScriptTextToClips(
  params: Omit<TimelineParams, "shotPlan"> & { powerHp?: number | null },
): AlignTextResult {
  const clips = (params.clips as ReadonlyArray<AlignClip>).filter(
    (c) => c.included !== false && !c.hasHumanSpeech && c.audioRole !== "car_sound",
  );
  const bestCloseness = Math.max(
    ...clips.map((c) => rankClipCloseness(c.shotTag, c.subjectWidthRatio)),
    0,
  );

  // Parse paragraphs & sentences while preserving paragraph zone context
  const rawParagraphs = (params.voiceoverText || "")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  interface ParsedSentence {
    text: string;
    fallbackZone: PhotoZone;
    isFirstInScript: boolean;
    inClosingParagraph: boolean;
    origIdx: number;
  }

  const parsedSentences: ParsedSentence[] = [];
  let runningZone: PhotoZone = "exterior";
  for (let pIdx = 0; pIdx < rawParagraphs.length; pIdx++) {
    const inClosingParagraph = rawParagraphs.length >= 3 && pIdx === rawParagraphs.length - 1;
    if (inClosingParagraph) runningZone = "exterior";
    const sents = rawParagraphs[pIdx]
      .split(/(?<=[.!?…])\s+/u)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of sents) {
      const detected = detectVisualFeatureFromText(s, runningZone);
      const sentenceZone = detected.zone;
      parsedSentences.push({
        text: s,
        fallbackZone: sentenceZone,
        isFirstInScript: parsedSentences.length === 0,
        inClosingParagraph,
        origIdx: parsedSentences.length,
      });
      runningZone = sentenceZone;
    }
  }

  interface OrderedSentence {
    text: string;
    zone: PhotoZone;
    section: NarrativeSection;
    orderRank: number;
    clauses: VisualClause[];
    featureKey: string | null;
    templateTag?: PhotoShotTag;
    origIdx: number;
    isAdded: boolean;
  }

  // 1) Drop exact duplicates & remove/prune spoken features that no uploaded clip shows
  const keptRaw: OrderedSentence[] = [];
  const removed: string[] = [];
  const deduplicated: string[] = [];
  const seenNormalized = new Set<string>();

  for (const ps of parsedSentences) {
    const rawKey = normalizeSentenceKey(ps.text);
    if (!rawKey) continue;
    if (seenNormalized.has(rawKey)) {
      deduplicated.push(ps.text);
      continue;
    }

    const templateTag = TEMPLATE_KEY_TO_TAG.get(rawKey);
    const primaryFeat = detectVisualFeatureFromText(ps.text, ps.fallbackZone);
    const initialSection = classifySentenceSection(ps.text, {
      zone: templateTag ? (inferZoneFromShotTag(templateTag) ?? primaryFeat.zone) : primaryFeat.zone,
      featureKey: primaryFeat.featureKey,
      isFirstInScript: ps.isFirstInScript,
      inClosingParagraph: ps.inClosingParagraph,
      isTemplate: Boolean(templateTag),
    });

    // Opening hooks, price/leasing offers & CTAs are protected from accidental deletion
    const protectSentence =
      initialSection === "opening" ||
      initialSection === "closing_price" ||
      initialSection === "closing_cta";

    let finalText: string | null = ps.text;
    if (!protectSentence) {
      const pruned = pruneUnsupportedFeaturesFromSentence(
        ps.text,
        ps.fallbackZone,
        clips,
        bestCloseness,
      );
      finalText = pruned.text;
      if (pruned.removed.length > 0) removed.push(...pruned.removed);
    }
    if (!finalText) continue;

    const finalKey = normalizeSentenceKey(finalText);
    if (!finalKey) continue;
    if (seenNormalized.has(finalKey)) {
      deduplicated.push(finalText);
      continue;
    }
    seenNormalized.add(finalKey);

    const finalTemplateTag = TEMPLATE_KEY_TO_TAG.get(finalKey);
    const clauses = extractSentenceVisualClauses(finalText, ps.fallbackZone);
    const firstFeatureClause = clauses.find((cl) => cl.feat.featureKey !== null);
    const zone: PhotoZone = finalTemplateTag
      ? (inferZoneFromShotTag(finalTemplateTag) ?? ps.fallbackZone)
      : (firstFeatureClause?.feat.zone ??
        detectVisualFeatureFromText(finalText, ps.fallbackZone).zone);
    const featureKey = firstFeatureClause?.feat.featureKey ?? null;
    const section = classifySentenceSection(finalText, {
      zone,
      featureKey,
      isFirstInScript: ps.isFirstInScript,
      inClosingParagraph: ps.inClosingParagraph,
      isTemplate: Boolean(finalTemplateTag),
    });
    const orderRank = computeSentenceOrderRank(finalText, section, featureKey, finalTemplateTag);

    keptRaw.push({
      text: finalText,
      zone,
      section,
      orderRank,
      clauses,
      featureKey,
      templateTag: finalTemplateTag,
      origIdx: ps.origIdx,
      isAdded: false,
    });
  }

  // 1b) Remove redundant template sentences whose visual feature or tag is already covered
  //     by a richer custom sentence OR an earlier template sentence (e.g. both ext_rear & ext_rear_34 templates!)
  const richFeatureKeys = new Set<string>();
  for (const item of keptRaw) {
    if (item.templateTag) continue;
    for (const cl of item.clauses) {
      if (cl.feat.featureKey) richFeatureKeys.add(cl.feat.featureKey);
    }
  }
  const seenTemplateFeatures = new Set<string>();
  const seenTemplateTags = new Set<PhotoShotTag>();
  const kept: OrderedSentence[] = [];
  for (const item of keptRaw) {
    if (item.templateTag) {
      const dupByRich = Boolean(item.featureKey && richFeatureKeys.has(item.featureKey));
      const dupByTemplateFeature = Boolean(
        item.featureKey && seenTemplateFeatures.has(item.featureKey),
      );
      const dupByTemplateTag = seenTemplateTags.has(item.templateTag);
      if (dupByRich || dupByTemplateFeature || dupByTemplateTag) {
        deduplicated.push(item.text);
        continue;
      }
      if (item.featureKey) seenTemplateFeatures.add(item.featureKey);
      seenTemplateTags.add(item.templateTag);
    }
    kept.push(item);
  }

  // 2) Determine which clips & features are ALREADY covered by kept sentences (at clause level!)
  const coveredClipIds = new Set<string>();
  const coveredFeatureKeys = new Set<string>();
  const coveredTags = new Set<PhotoShotTag>();
  const seenFinalNorms = new Set<string>();

  for (const item of kept) {
    seenFinalNorms.add(normalizeSentenceKey(item.text));
    if (item.templateTag) {
      coveredTags.add(item.templateTag);
      for (const c of clips) {
        if (c.shotTag === item.templateTag) coveredClipIds.add(c.clipId);
      }
    }
    for (const cl of item.clauses) {
      if (cl.feat.featureKey) {
        coveredFeatureKeys.add(cl.feat.featureKey);
        for (const c of clips) {
          if (clipAcceptsFeature(cl.feat, c, bestCloseness)) coveredClipIds.add(c.clipId);
        }
      }
    }
  }

  const genericExt = kept.filter((item) => !item.featureKey && item.zone === "exterior").length;
  let wideLeft = genericExt;

  // Iterate clips in natural walkaround order so wide-slot consumption & added sentences follow Front → Rear → Cabin
  const clipsInWalkaroundOrder = [...clips].sort((a, b) => {
    const ra = a.shotTag ? (TAG_WALKAROUND_RANK[a.shotTag] ?? 15) : 99;
    const rb = b.shotTag ? (TAG_WALKAROUND_RANK[b.shotTag] ?? 15) : 99;
    if (ra !== rb) return ra - rb;
    return a.clipIndex - b.clipIndex;
  });

  let unrecognizedClips = 0;
  const added: OrderedSentence[] = [];
  for (const c of clipsInWalkaroundOrder) {
    if (coveredClipIds.has(c.clipId)) continue;
    if (!c.shotTag) {
      unrecognizedClips++;
      continue;
    }
    if (coveredTags.has(c.shotTag)) {
      coveredClipIds.add(c.clipId);
      continue;
    }
    if (WIDE_EXTERIOR_TAGS.has(c.shotTag) && wideLeft > 0) {
      wideLeft--;
      coveredClipIds.add(c.clipId);
      continue;
    }

    let text = SHOT_TEMPLATE_SENTENCES_BG[c.shotTag];
    if (!text) continue;
    if (c.shotTag === "ext_engine" && params.powerHp && params.powerHp > 0) {
      text = `Под капака работи двигател с ${Math.round(params.powerHp)} конски сили.`;
    }
    const norm = normalizeSentenceKey(text);
    const zone: PhotoZone = inferZoneFromShotTag(c.shotTag) ?? "exterior";
    const addedFeat = detectVisualFeatureFromText(text, zone);

    // Never add a duplicate sentence or a second sentence for an already-covered visual feature
    if (seenFinalNorms.has(norm)) {
      coveredTags.add(c.shotTag);
      coveredClipIds.add(c.clipId);
      continue;
    }
    if (addedFeat.featureKey && coveredFeatureKeys.has(addedFeat.featureKey)) {
      coveredTags.add(c.shotTag);
      coveredClipIds.add(c.clipId);
      continue;
    }

    const section: NarrativeSection = zone === "interior" ? "interior" : "exterior";
    const orderRank = computeSentenceOrderRank(text, section, addedFeat.featureKey, c.shotTag);
    added.push({
      text,
      zone,
      section,
      orderRank,
      clauses: [{ text, feat: addedFeat }],
      featureKey: addedFeat.featureKey,
      templateTag: c.shotTag,
      origIdx: 10_000 + added.length,
      isAdded: true,
    });

    // Immediately mark this tag, feature, and ALL matching clips as covered so no duplicate sentence is added
    seenFinalNorms.add(norm);
    coveredTags.add(c.shotTag);
    coveredClipIds.add(c.clipId);
    for (const other of clips) {
      if (other.shotTag === c.shotTag) coveredClipIds.add(other.clipId);
    }
    if (addedFeat.featureKey) {
      coveredFeatureKeys.add(addedFeat.featureKey);
      for (const other of clips) {
        if (clipAcceptsFeature(addedFeat, other, bestCloseness)) coveredClipIds.add(other.clipId);
      }
    }
  }

  // 3) Order all sentences cleanly: Opening → Exterior walkaround → Interior tour → Specs → Price → CTA
  const combined = [...kept, ...added];
  combined.sort((a, b) => {
    const sa = SECTION_RANK[a.section];
    const sb = SECTION_RANK[b.section];
    if (sa !== sb) return sa - sb;
    if (a.section === "exterior" || a.section === "interior") {
      if (a.orderRank !== b.orderRank) return a.orderRank - b.orderRank;
    }
    return a.origIdx - b.origIdx;
  });

  const keptOrigAfterSort = combined.filter((x) => !x.isAdded).map((x) => x.origIdx);
  let reordered = false;
  for (let i = 1; i < keptOrigAfterSort.length; i++) {
    if (keptOrigAfterSort[i] < keptOrigAfterSort[i - 1]) {
      reordered = true;
      break;
    }
  }

  // Assemble into clean 3-scene paragraphs (Exterior \n\n Interior \n\n Closing)
  const extSceneText = combined
    .filter((x) => x.section === "opening" || x.section === "exterior")
    .map((x) => x.text)
    .join(" ");
  const intSceneText = combined
    .filter((x) => x.section === "interior")
    .map((x) => x.text)
    .join(" ");
  const closingSceneText = combined
    .filter(
      (x) =>
        x.section === "closing_specs" ||
        x.section === "closing_price" ||
        x.section === "closing_cta",
    )
    .map((x) => x.text)
    .join(" ");

  const voiceoverText = [extSceneText, intSceneText, closingSceneText].filter(Boolean).join("\n\n");
  const rows = buildAutoShotPlan({ ...params, voiceoverText });
  const mismatches = rows.filter(
    (r) => evaluateShotRowMatch(r, params.clips as ReadonlyArray<MatchClip>).status === "mismatch",
  ).length;
  return {
    rows,
    voiceoverText: joinShotPlanText(rows) || voiceoverText,
    added: added.map((a) => a.text),
    removed,
    deduplicated,
    reordered,
    unrecognizedClips,
    mismatches,
  };
}

/**
 * Preserves user-locked per-row trim windows (`trimStartSec`, `trimEndSec`) and playback speed (`speed`)
 * when rebuilding or realigning a shot plan, matching rows by `(primaryClipId, occurrenceIndex)`.
 */
export function preserveShotPlanUserEdits(
  prevRows: ReadonlyArray<ShotPlanRow> | null | undefined,
  nextRows: ShotPlanRow[],
): ShotPlanRow[] {
  if (!prevRows || prevRows.length === 0 || nextRows.length === 0) return nextRows;

  type SavedEdit = { trimStartSec?: number; trimEndSec?: number; speed?: number };
  const prevEngineIntro = prevRows.find((r) => isEngineIntroRow(r));
  const editsByClip = new Map<string, SavedEdit[]>();
  for (const r of prevRows) {
    if (isEngineIntroRow(r)) continue;
    const cid = r.clipIds[0];
    if (!cid) continue;
    const hasTrim =
      typeof r.trimStartSec === "number" &&
      typeof r.trimEndSec === "number" &&
      r.trimEndSec > r.trimStartSec + 0.25;
    const hasSpeed =
      typeof r.speed === "number" && Number.isFinite(r.speed) && r.speed >= 0.25 && r.speed <= 3.0;
    const list = editsByClip.get(cid) || [];
    list.push({
      trimStartSec: hasTrim ? r.trimStartSec : undefined,
      trimEndSec: hasTrim ? r.trimEndSec : undefined,
      speed: hasSpeed ? r.speed : undefined,
    });
    editsByClip.set(cid, list);
  }

  const seenCountByClip = new Map<string, number>();
  return nextRows.map((row) => {
    if (isEngineIntroRow(row)) {
      if (!prevEngineIntro) return row;
      const prevHasTrim =
        typeof prevEngineIntro.trimStartSec === "number" &&
        typeof prevEngineIntro.trimEndSec === "number" &&
        prevEngineIntro.trimEndSec > prevEngineIntro.trimStartSec + 0.25;
      const prevHasSpeed =
        typeof prevEngineIntro.speed === "number" &&
        Number.isFinite(prevEngineIntro.speed) &&
        prevEngineIntro.speed >= 0.25 &&
        prevEngineIntro.speed <= 3.0;
      const nextHasTrim =
        typeof row.trimStartSec === "number" &&
        typeof row.trimEndSec === "number" &&
        row.trimEndSec > row.trimStartSec + 0.25;
      const nextHasSpeed = typeof row.speed === "number" && Number.isFinite(row.speed);
      const preservedClipIds =
        prevEngineIntro.clipIds.length > 0 ? prevEngineIntro.clipIds.slice(0, 1) : row.clipIds;
      return {
        ...row,
        clipIds: preservedClipIds,
        ...(!nextHasTrim && prevHasTrim
          ? { trimStartSec: prevEngineIntro.trimStartSec, trimEndSec: prevEngineIntro.trimEndSec }
          : {}),
        ...(!nextHasSpeed && prevHasSpeed ? { speed: prevEngineIntro.speed } : {}),
      };
    }

    const cid = row.clipIds[0];
    if (!cid) return row;
    const occ = seenCountByClip.get(cid) || 0;
    seenCountByClip.set(cid, occ + 1);
    const savedList = editsByClip.get(cid);
    if (!savedList || savedList.length === 0) return row;
    const saved = savedList[occ] ?? (savedList.length === 1 ? savedList[0] : undefined);
    if (!saved) return row;
    const nextHasTrim =
      typeof row.trimStartSec === "number" &&
      typeof row.trimEndSec === "number" &&
      row.trimEndSec > row.trimStartSec + 0.25;
    const nextHasSpeed = typeof row.speed === "number" && Number.isFinite(row.speed);
    if (
      (nextHasTrim || saved.trimStartSec === undefined) &&
      (nextHasSpeed || saved.speed === undefined)
    ) {
      return row;
    }
    return {
      ...row,
      ...(!nextHasTrim && saved.trimStartSec !== undefined && saved.trimEndSec !== undefined
        ? { trimStartSec: saved.trimStartSec, trimEndSec: saved.trimEndSec }
        : {}),
      ...(!nextHasSpeed && saved.speed !== undefined ? { speed: saved.speed } : {}),
    };
  });
}

/**
 * Resolves the exact live `DirectorCutSegment` in `timeline.segments` corresponding to `rows[rowIndex]`,
 * ensuring ShotPlanEditor, Modal ClipTrimPlayer, FullTimelinePreviewPlayer, and the Renderer all agree 1:1.
 */
export function findLiveSegmentForShotRow(
  segments: ReadonlyArray<DirectorCutSegment> | null | undefined,
  rows: ReadonlyArray<ShotPlanRow> | null | undefined,
  rowIndex: number,
): DirectorCutSegment | null {
  if (!segments || segments.length === 0 || !rows || rowIndex < 0 || rowIndex >= rows.length) {
    return null;
  }
  const row = rows[rowIndex];
  const primaryClipId = row.clipIds[0];

  if (isEngineIntroRow(row)) {
    return segments.find((s) => s.isEngineIntroCover) ?? segments[0] ?? null;
  }

  // Primary match: align k-th non-empty spoken shot plan row to k-th distinct spoken `narrationSlot` in timeline
  if (row.text.trim().length > 0) {
    let spokenOrdinal = 0;
    for (let i = 0; i < rowIndex; i++) {
      if (!isEngineIntroRow(rows[i]) && rows[i].text.trim().length > 0) spokenOrdinal++;
    }
    const distinctSlots: number[] = [];
    for (const seg of segments) {
      if (
        typeof seg.narrationSlot === "number" &&
        !distinctSlots.includes(seg.narrationSlot)
      ) {
        distinctSlots.push(seg.narrationSlot);
      }
    }
    const targetSlot = distinctSlots[spokenOrdinal];
    if (targetSlot !== undefined) {
      const exactClipInSlot = segments.find(
        (s) => s.narrationSlot === targetSlot && (!primaryClipId || s.clipId === primaryClipId),
      );
      if (exactClipInSlot) return exactClipInSlot;
      const anyInSlot = segments.find((s) => s.narrationSlot === targetSlot);
      if (anyInSlot) return anyInSlot;
    }
  }

  // Fallback: match by `(primaryClipId, occurrenceIndex)` across spoken segments only
  if (primaryClipId) {
    let occ = 0;
    for (let i = 0; i < rowIndex; i++) {
      if (!isEngineIntroRow(rows[i]) && rows[i].clipIds[0] === primaryClipId) occ++;
    }
    const matches = segments.filter((s) => !s.isEngineIntroCover && s.clipId === primaryClipId);
    if (matches.length > 0) {
      return matches[Math.min(occ, matches.length - 1)] ?? null;
    }
  }

  return null;
}

export interface ShotLockedNarratorPlacement {
  srcStartSec: number;
  srcEndSec: number;
  outStartSec: number;
  /** Optional micro-pacing rate (1.0..1.45) when a user-marked shot is slightly shorter than its spoken sentence. */
  playbackRate?: number;
  slotIndex?: number;
}

export interface ShotLockedWordCue {
  text: string;
  startSec: number;
  endSec: number;
  slotIndex?: number;
}

export interface ShotLockedNarratorSchedule {
  placements: ShotLockedNarratorPlacement[];
  wordCues: ShotLockedWordCue[];
  lastNarratorEndSec: number;
  alignedToShots: boolean;
}

/**
 * Anchors each shot's spoken narrator audio slice & word-level subtitles directly to that shot's
 * exact on-screen window (`[seg.outStart, seg.outEnd]`) on the finalized timeline.
 *
 * Prevents cumulative drift in BOTH directions:
 * - When a marked shot is LONGER than its sentence: inserts a clean breath pause before the next cut
 *   so subtitles never race ahead.
 * - When a marked shot is SHORTER than its sentence: trims dead inter-sentence silence first (1.0x)
 *   and applies subtle pitch-safe micro-pacing (`playbackRate` up to `1.45x`) so voice & subtitles
 *   finish inside that shot and never cascade late onto later shots.
 * - Contiguous shots that already match TTS pace merge back into a single seamless waveform placement.
 */
export function buildShotLockedNarratorSchedule(params: {
  segments: ReadonlyArray<DirectorCutSegment>;
  narratorStartSec: number | null;
  totalAudioDurSec: number;
  wordTimings: ReadonlyArray<WordTiming>;
  shotPlanRows?: ReadonlyArray<Pick<ShotPlanRow, "text" | "kind">> | null;
  blockedWindows?: ReadonlyArray<{ outStart: number; outEnd: number }>;
}): ShotLockedNarratorSchedule {
  const { segments, narratorStartSec, totalAudioDurSec, wordTimings, shotPlanRows, blockedWindows } =
    params;

  if (narratorStartSec === null || !Number.isFinite(totalAudioDurSec) || totalAudioDurSec <= 0.05) {
    return { placements: [], wordCues: [], lastNarratorEndSec: 0, alignedToShots: false };
  }

  const r3 = (v: number) => Number(v.toFixed(3));
  const r4 = (v: number) => Number(v.toFixed(4));
  const clampSrc = (v: number) => Math.max(0, Math.min(totalAudioDurSec, v));

  const sortedBlocks = [...(blockedWindows || [])]
    .filter((b) => b.outEnd > b.outStart + 0.05)
    .sort((a, b) => a.outStart - b.outStart);

  const pushPastBlocks = (startSec: number, durSec: number): number => {
    let cur = startSec;
    let adjusted = true;
    let guard = 0;
    while (adjusted && guard++ < 16) {
      adjusted = false;
      for (const b of sortedBlocks) {
        if (cur < b.outEnd + 0.18 && cur + durSec > b.outStart - 0.08) {
          cur = r3(b.outEnd + 0.2);
          adjusted = true;
        }
      }
    }
    return cur;
  };

  // 1. Collect distinct spoken shot slots in exact on-screen timeline order
  type SpokenShotSpan = {
    slotId: number;
    text: string;
    outStart: number;
    outEnd: number;
  };
  const spansBySlot = new Map<number, SpokenShotSpan>();
  const spokenSpans: SpokenShotSpan[] = [];
  for (const seg of segments) {
    if (typeof seg.narrationSlot !== "number") continue;
    const text = (seg.narrationText || "").replace(/\s+/g, " ").trim();
    const existing = spansBySlot.get(seg.narrationSlot);
    if (existing) {
      existing.outEnd = Math.max(existing.outEnd, seg.outEnd);
      if (!existing.text && text) existing.text = text;
    } else if (text.length > 0) {
      const span: SpokenShotSpan = {
        slotId: seg.narrationSlot,
        text,
        outStart: seg.outStart,
        outEnd: seg.outEnd,
      };
      spansBySlot.set(seg.narrationSlot, span);
      spokenSpans.push(span);
    }
  }

  // Prefer canonical non-empty spoken shotPlan row texts when counts match 1:1
  const nonEmptyPlanRows = (shotPlanRows || [])
    .filter((r) => !isEngineIntroRow(r))
    .map((r) => (r.text || "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (nonEmptyPlanRows.length > 0 && nonEmptyPlanRows.length === spokenSpans.length) {
    for (let i = 0; i < spokenSpans.length; i++) {
      spokenSpans[i].text = nonEmptyPlanRows[i];
    }
  }

  const validTimings = (wordTimings || []).filter(
    (w) =>
      typeof w.start === "number" &&
      typeof w.end === "number" &&
      Number.isFinite(w.start) &&
      Number.isFinite(w.end) &&
      w.end >= w.start,
  );

  // If timeline has no spoken slots (e.g. human-only or fallback layout), return contiguous placement
  if (spokenSpans.length === 0) {
    const startAt = pushPastBlocks(narratorStartSec, totalAudioDurSec);
    return {
      placements: [
        {
          srcStartSec: 0,
          srcEndSec: r4(totalAudioDurSec),
          outStartSec: r4(startAt),
        },
      ],
      wordCues: validTimings.map((wt) => ({
        text: wt.word,
        startSec: r3(startAt + wt.start),
        endSec: r3(startAt + wt.end),
      })),
      lastNarratorEndSec: r3(startAt + totalAudioDurSec),
      alignedToShots: false,
    };
  }

  // 2. Partition ALL `wordTimings` and audio `[0 .. totalAudioDurSec]` contiguously across `spokenSpans`
  const n = spokenSpans.length;
  const sliceSrcStart: number[] = new Array(n).fill(0);
  const sliceSrcEnd: number[] = new Array(n).fill(totalAudioDurSec);
  const sliceWords: WordTiming[][] = Array.from({ length: n }, () => []);

  let partitionedByTimings = false;
  if (validTimings.length >= n) {
    const ranges = partitionWordTimingsAcrossTexts(
      spokenSpans.map((sp) => sp.text),
      validTimings,
    );
    if (ranges && ranges.every((r) => r !== null)) {
      for (let i = 0; i < n; i++) {
        const rg = ranges[i]!;
        for (let wi = rg.startIdx; wi <= rg.endIdx; wi++) {
          sliceWords[i].push(validTimings[wi]);
        }
      }

      // Compute clean inter-sentence silence midpoints for audio slicing
      sliceSrcStart[0] = 0;
      for (let i = 0; i < n - 1; i++) {
        const curWords = sliceWords[i];
        const nextWords = sliceWords[i + 1];
        const prevEndT =
          curWords.length > 0 ? curWords[curWords.length - 1].end : sliceSrcStart[i];
        const nextStartT =
          nextWords.length > 0
            ? nextWords[0].start
            : Math.min(totalAudioDurSec, prevEndT + 0.05);
        const splitSec = clampSrc(
          nextStartT > prevEndT
            ? (prevEndT + nextStartT) * 0.5
            : Math.max(sliceSrcStart[i], nextStartT),
        );
        sliceSrcEnd[i] = Math.max(sliceSrcStart[i], splitSec);
        sliceSrcStart[i + 1] = sliceSrcEnd[i];
      }
      sliceSrcEnd[n - 1] = totalAudioDurSec;

      const allSlicesAudible = sliceSrcStart.every((s, idx) => sliceSrcEnd[idx] - s > 0.025);
      if (allSlicesAudible) {
        partitionedByTimings = true;
      } else {
        for (let i = 0; i < n; i++) sliceWords[i] = [];
      }
    }
  }

  if (!partitionedByTimings) {
    // When TTS `wordTimings` are not yet available (e.g. Full Player preview before pressing Play),
    // lay out each shot's subtitle cues directly inside its exact on-screen `[outStart, outEnd]`
    // so clicking or scrubbing to ANY marked shot always previews THAT shot's exact words!
    const weights = spokenSpans.map((sp) => speechWeightForText(sp.text));
    const totalW = Math.max(1, weights.reduce((a, b) => a + b, 0));
    const previewPlacements: ShotLockedNarratorPlacement[] = [];
    const previewCues: ShotLockedWordCue[] = [];
    let accW = 0;
    let cursor = narratorStartSec;

    for (let i = 0; i < n; i++) {
      const srcS = clampSrc((accW / totalW) * totalAudioDurSec);
      accW += weights[i];
      const srcE = i === n - 1 ? totalAudioDurSec : clampSrc((accW / totalW) * totalAudioDurSec);
      const srcDur = Math.max(0.05, srcE - srcS);
      const span = spokenSpans[i];

      const shotStart =
        i === 0
          ? Math.max(narratorStartSec, span.outStart + (span.outStart < 0.05 ? 0.05 : 0.04))
          : Math.max(cursor, span.outStart + 0.04);
      const outStart = pushPastBlocks(shotStart, Math.min(srcDur, Math.max(0.25, span.outEnd - shotStart)));
      const slotAvail = Math.max(0.25, span.outEnd - outStart - 0.04);
      const rate = srcDur > slotAvail + 0.08 ? r3(Math.min(1.45, srcDur / slotAvail)) : 1.0;
      const outDur = r3(srcDur / rate);
      const cueWindow = Math.min(slotAvail, Math.max(0.2, outDur));

      previewPlacements.push({
        srcStartSec: r4(srcS),
        srcEndSec: r4(srcE),
        outStartSec: r4(outStart),
        ...(rate > 1.005 ? { playbackRate: rate } : {}),
        slotIndex: i,
      });

      const rawWords = span.text.split(/\s+/).filter(Boolean);
      const wWeights = rawWords.map((w) => {
        const pause = /[.!?…]$/.test(w) ? 5 : /[,;:—–]$/.test(w) ? 2.5 : 0;
        return Math.max(2, w.length) + pause;
      });
      const sumWW = Math.max(1, wWeights.reduce((a, b) => a + b, 0));
      let wCur = 0;
      for (let wi = 0; wi < rawWords.length; wi++) {
        const ws = outStart + (wCur / sumWW) * cueWindow;
        wCur += wWeights[wi];
        const we = outStart + (wCur / sumWW) * cueWindow;
        previewCues.push({
          text: rawWords[wi],
          startSec: r3(ws),
          endSec: r3(Math.max(ws + 0.03, we)),
          slotIndex: i,
        });
      }
      cursor = r3(Math.min(span.outEnd, outStart + cueWindow));
    }

    return {
      placements: previewPlacements,
      wordCues: previewCues,
      lastNarratorEndSec: cursor,
      alignedToShots: true,
    };
  }

  // 3. Anchor each shot's audio slice & subtitles onto its exact on-screen `[outStart, outEnd]`!
  const placements: ShotLockedNarratorPlacement[] = [];
  const wordCues: ShotLockedWordCue[] = [];
  let cursor = narratorStartSec;

  for (let i = 0; i < n; i++) {
    const rawSrcS = sliceSrcStart[i];
    const rawSrcE = sliceSrcEnd[i];
    const rawSliceDur = Math.max(0, rawSrcE - rawSrcS);
    const span = spokenSpans[i];

    let desiredOutStart: number;
    if (i === 0) {
      const shotAnchor = span.outStart + (span.outStart < 0.05 ? 0.05 : 0.04);
      desiredOutStart = Math.max(narratorStartSec, shotAnchor);
    } else if (span.outStart > cursor + 0.06) {
      // Previous shot stayed on screen longer than its spoken line -> wait cleanly for THIS shot's cut!
      desiredOutStart = span.outStart + 0.04;
    } else {
      // Seamless continuous flow when shots already match TTS pace (or previous sentence just finished)
      desiredOutStart = cursor;
    }

    const outStart = pushPastBlocks(Math.max(cursor, desiredOutStart), Math.max(0.05, rawSliceDur));
    const availDur = span.outEnd - outStart - 0.03;
    const overrunTol = i === n - 1 ? 0.15 : 0.08;

    let useSrcS = rawSrcS;
    let useSrcE = rawSrcE;
    let rate = 1.0;

    // If this marked shot is shorter than its raw TTS slice, first trim inter-sentence dead silence
    // (free 1.0x gain!), and if still longer apply subtle micro-pacing (`playbackRate` <= 1.45x) so
    // BOTH voice and subtitles finish inside this shot instead of cascading late across later shots!
    if (availDur > 0.25 && rawSliceDur > availDur + overrunTol) {
      const words = sliceWords[i];
      if (words.length > 0) {
        const tightS = clampSrc(Math.max(rawSrcS, words[0].start - 0.025));
        const tightE = clampSrc(Math.min(rawSrcE, words[words.length - 1].end + 0.045));
        if (tightE > tightS + 0.05) {
          useSrcS = tightS;
          useSrcE = tightE;
        }
      }
      const tightDur = Math.max(0.05, useSrcE - useSrcS);
      if (tightDur > availDur + overrunTol) {
        const rawRate = tightDur / availDur;
        if (rawRate >= 1.015) {
          rate = r3(Math.min(1.45, rawRate));
        }
      }
    }

    const useDur = Math.max(0, useSrcE - useSrcS);
    const outDur = rate > 1.001 ? r3(useDur / rate) : useDur;

    if (useDur > 0.02) {
      const prev = placements.length > 0 ? placements[placements.length - 1] : null;
      const prevRate = prev?.playbackRate ?? 1.0;
      const prevOutEnd = prev
        ? prev.outStartSec + (prev.srcEndSec - prev.srcStartSec) / prevRate
        : -1;
      if (
        prev &&
        rate === 1.0 &&
        prevRate === 1.0 &&
        Math.abs(outStart - prevOutEnd) <= 0.015 &&
        Math.abs(useSrcS - prev.srcEndSec) <= 0.005
      ) {
        // Merge seamlessly into the previous placement when no breath pause or speed-fit is needed
        prev.srcEndSec = r4(useSrcE);
      } else {
        placements.push({
          srcStartSec: r4(useSrcS),
          srcEndSec: r4(useSrcE),
          outStartSec: r4(outStart),
          ...(rate > 1.001 ? { playbackRate: rate } : {}),
          slotIndex: i,
        });
      }
    }

    const sliceOutEnd = r3(outStart + outDur);
    for (const wt of sliceWords[i]) {
      const relS = Math.max(0, wt.start - useSrcS) / rate;
      const relE = Math.max(relS + 0.03, (wt.end - useSrcS) / rate);
      const wStart = r3(outStart + relS);
      const wEnd = r3(Math.min(Math.max(wStart + 0.03, sliceOutEnd), outStart + relE));
      wordCues.push({
        text: wt.word,
        startSec: wStart,
        endSec: wEnd,
        slotIndex: i,
      });
    }

    cursor = sliceOutEnd;
  }

  return {
    placements,
    wordCues,
    lastNarratorEndSec: cursor,
    alignedToShots: true,
  };
}


