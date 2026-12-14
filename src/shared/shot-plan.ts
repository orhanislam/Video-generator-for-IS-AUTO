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
  type ClipOpticalSummary,
  type DirectorShotPlanRow,
} from "./clip-director-engine";
import { PHOTO_SHOT_LABELS_BG } from "./photo-shot-tags";
import type { PhotoShotTag, PhotoZone } from "./types";

export interface ShotPlanRow {
  id: string;
  /** Clip ids (first = main clip, others play during the same text block). */
  clipIds: string[];
  /** Narration text spoken while these clips are on screen (editable). */
  text: string;
  /** Text originally assigned by the auto-director (for "Върни авто"). */
  autoText: string;
  zone?: PhotoZone;
  /** Human-readable shot label, e.g. "Интериор • Head-Up Дисплей". */
  label?: string;
}

type TimelineParams = Parameters<typeof buildAllClipsTimeline>[0];

/** Builds the automatic plan: which clip the director currently shows for each spoken block. */
export function buildAutoShotPlan(params: Omit<TimelineParams, "shotPlan">): ShotPlanRow[] {
  const timeline = buildAllClipsTimeline({ ...params, shotPlan: undefined });
  const rows: ShotPlanRow[] = [];
  const bySlot = new Map<number, ShotPlanRow>();
  for (const seg of timeline.segments) {
    if (seg.narrationSlot === undefined || !seg.narrationText) continue;
    let row = bySlot.get(seg.narrationSlot);
    if (!row) {
      const tag = seg.shotTag as PhotoShotTag | undefined;
      row = {
        id: `shot-${seg.narrationSlot}`,
        clipIds: [],
        text: seg.narrationText.trim(),
        autoText: seg.narrationText.trim(),
        zone: seg.zone,
        label: tag ? PHOTO_SHOT_LABELS_BG[tag] : undefined,
      };
      bySlot.set(seg.narrationSlot, row);
      rows.push(row);
    }
    if (!row.clipIds.includes(seg.clipId)) row.clipIds.push(seg.clipId);
  }
  return rows;
}

const TERMINAL_PUNCT = /[.!?…,;:—–]$/u;

/** Joins plan rows into the full voiceover (each block always ends in punctuation → clean TTS cuts). */
export function joinShotPlanText(rows: ReadonlyArray<ShotPlanRow>): string {
  return rows
    .map((r) => r.text.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((t) => (TERMINAL_PUNCT.test(t) ? t : `${t}.`))
    .join(" ");
}

function collapse(t: string): string {
  return t.replace(/\s+/g, " ").trim();
}

/** True when the plan still describes exactly the current voiceover (no later manual edits). */
export function isShotPlanInSync(rows: ReadonlyArray<ShotPlanRow>, voiceoverText: string): boolean {
  return rows.length > 0 && collapse(joinShotPlanText(rows)) === collapse(voiceoverText);
}

/** Converts the UI plan into the engine format (clip ids → current clip indices). */
export function toEngineShotPlan(
  rows: ReadonlyArray<ShotPlanRow>,
  clips: ReadonlyArray<Pick<ClipOpticalSummary, "clipId" | "clipIndex">>,
): DirectorShotPlanRow[] {
  const idxById = new Map(clips.map((c) => [c.clipId, c.clipIndex] as const));
  const out: DirectorShotPlanRow[] = [];
  for (const r of rows) {
    const clipIndices = r.clipIds
      .map((id) => idxById.get(id))
      .filter((v): v is number => typeof v === "number");
    if (r.text.trim()) {
      out.push({ clipIndices, text: r.text.replace(/\s+/g, " ").trim() });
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
  const next = [...rows];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** Replaces the main clip of a row (the user picked another shot for this sentence). */
export function assignClipToShotRow(
  rows: ReadonlyArray<ShotPlanRow>,
  rowIndex: number,
  clipId: string,
): ShotPlanRow[] {
  return rows.map((r, i) => (i === rowIndex ? { ...r, clipIds: [clipId] } : r));
}

/** Drops clips that no longer exist (e.g. removed by the user); rows keep their text so no narration is lost. */
export function pruneShotPlan(
  rows: ReadonlyArray<ShotPlanRow>,
  existingClipIds: ReadonlySet<string>,
): ShotPlanRow[] {
  return rows.map((r) => ({ ...r, clipIds: r.clipIds.filter((id) => existingClipIds.has(id)) }));
}
