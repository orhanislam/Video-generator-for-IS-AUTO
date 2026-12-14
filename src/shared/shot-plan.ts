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
  rankClipCloseness,
  type ClipOpticalSummary,
  type DirectorShotPlanRow,
} from "./clip-director-engine";
import { detectVisualFeatureFromText } from "./script-sync";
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

/** Bulgarian names of the spoken features recognised in the narration text. */
export const SPOKEN_FEATURE_LABELS_BG: Record<string, string> = {
  wheels: "Джанти",
  headlights: "Фарове",
  mirrors: "Огледала",
  roof: "Панорамен покрив",
  sunroof_interior: "Панорама отвътре",
  power: "Конски сили (най-близък кадър)",
  engine: "Двигател",
  rear_ext: "Задна част",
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
  door_audio_memory: "Озвучаване",
  trunk: "Багажник",
};

export interface ShotRowMatch {
  /** match = clip shows what is spoken; mismatch = it does not; generic = no specific feature spoken. */
  status: "match" | "mismatch" | "generic";
  /** What the text talks about (Bulgarian), when a specific feature is recognised. */
  spokenBg?: string;
  /** What the main clip was recognised as (Bulgarian). */
  clipBg?: string;
}

type MatchClip = Pick<ClipOpticalSummary, "clipId" | "shotTag" | "zone" | "subjectWidthRatio" | "included">;

/**
 * Verifies, for one plan row, that the main clip really shows what the text says
 * (e.g. "Head-Up дисплей" ↔ HUD clip, "джанти" ↔ wheel clip, "конски сили" ↔ the closest-up clip of all).
 */
export function evaluateShotRowMatch(
  row: Pick<ShotPlanRow, "text" | "clipIds" | "zone">,
  allClips: ReadonlyArray<MatchClip>,
): ShotRowMatch {
  const main = allClips.find((c) => c.clipId === row.clipIds[0]);
  const clipBg = main?.shotTag ? PHOTO_SHOT_LABELS_BG[main.shotTag] : undefined;
  const feat = detectVisualFeatureFromText(row.text, row.zone ?? "exterior");
  if (!feat.featureKey) return { status: "generic", clipBg };
  const spokenBg = SPOKEN_FEATURE_LABELS_BG[feat.featureKey] ?? feat.featureKey;
  if (!main) return { status: "mismatch", spokenBg, clipBg };

  if (feat.featureKey === "power") {
    const included = allClips.filter((c) => c.included !== false);
    const best = Math.max(...included.map((c) => rankClipCloseness(c.shotTag, c.subjectWidthRatio)), 0);
    const mine = rankClipCloseness(main.shotTag, main.subjectWidthRatio);
    return { status: mine >= best - 0.03 ? "match" : "mismatch", spokenBg, clipBg };
  }
  const tag = main.shotTag;
  const ok = Boolean(tag && feat.preferredTags.slice(0, 2).includes(tag));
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
      return `[Кадър ${i + 1} — ${label}]\n${r.text.replace(/\s+/g, " ").trim()}`;
    })
    .join("\n\n");
}
