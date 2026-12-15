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
import { PHOTO_SHOT_LABELS_BG, inferZoneFromShotTag } from "./photo-shot-tags";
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
  /** User-chosen source start second ("От") locked specifically for this shot row. */
  trimStartSec?: number;
  /** User-chosen source end second ("До") locked specifically for this shot row. */
  trimEndSec?: number;
  /** Auto-director's chosen start second for this row (shown as preview hint in the UI). */
  autoTrimStartSec?: number;
  /** Auto-director's chosen end second for this row (shown as preview hint in the UI). */
  autoTrimEndSec?: number;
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
        autoTrimStartSec: seg.startSec,
        autoTrimEndSec: seg.endSec,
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
      const hasRowTrim =
        typeof r.trimStartSec === "number" &&
        typeof r.trimEndSec === "number" &&
        Number.isFinite(r.trimStartSec) &&
        Number.isFinite(r.trimEndSec) &&
        r.trimEndSec > r.trimStartSec + 0.25;
      out.push({
        clipIndices,
        text: r.text.replace(/\s+/g, " ").trim(),
        ...(hasRowTrim ? { trimStartSec: r.trimStartSec, trimEndSec: r.trimEndSec } : {}),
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
  return rows.map((r, i) => (i === rowIndex ? { ...r, trimStartSec: s, trimEndSec: e } : r));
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

/** Duplicates a shot row right below itself so the user can split details or reuse the same clip for another detail. */
export function duplicateShotPlanRow(
  rows: ReadonlyArray<ShotPlanRow>,
  rowIndex: number,
): ShotPlanRow[] {
  if (rowIndex < 0 || rowIndex >= rows.length) return [...rows];
  const src = rows[rowIndex];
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
    clipIds: [...src.clipIds],
    text: src.text,
    autoText: src.autoText,
    trimStartSec: undefined,
    trimEndSec: undefined,
  };
  const next = [...rows];
  next.splice(rowIndex + 1, 0, copy);
  return next;
}

/** Removes a shot row when at least one other row remains. */
export function removeShotPlanRow(
  rows: ReadonlyArray<ShotPlanRow>,
  rowIndex: number,
): ShotPlanRow[] {
  if (rows.length <= 1 || rowIndex < 0 || rowIndex >= rows.length) return [...rows];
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
  row: Pick<ShotPlanRow, "text" | "clipIds" | "zone">,
  allClips: ReadonlyArray<MatchClip>,
): ShotRowMatch {
  const main = allClips.find((c) => c.clipId === row.clipIds[0]);
  const clipBg =
    main?.exactBadgeBg || (main?.shotTag ? PHOTO_SHOT_LABELS_BG[main.shotTag] : undefined);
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
  ext_front_34: "Автомобилът впечатлява с изразителни линии и силно присъствие на пътя.",
  ext_side_profile: "Страничният профил подчертава елегантния силует на автомобила.",
  ext_rear: "Отзад колата изглежда също толкова внушително.",
  ext_rear_34: "Отзад линиите са завършени и добре балансирани.",
  ext_wheel: "Красивите алуминиеви джанти допълват спортния вид.",
  ext_brakes: "Спортните спирачки и апарати подчертават високата сигурност и характер.",
  ext_headlight: "Модерните фарове осигуряват отлична видимост и стилен характер.",
  ext_taillight: "Задните стопове придават запомнящ се нощен силует.",
  ext_grille: "Предната решетка добавя характер на лицето на автомобила.",
  ext_mirror: "Външните огледала са удобни и добре интегрирани в дизайна.",
  ext_roof: "Покривът допълва чистите линии на автомобила.",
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
  int_door_panel: "Вратите са с удобни и лесно достъпни бутони.",
  int_audio: "Озвучителната система предлага богат и ясен звук.",
  int_ambient: "Амбиентното осветление създава уютна атмосфера в салона.",
  int_sunroof: "Панорамата отвътре прави салона светъл и просторен.",
  int_trunk: "Багажникът е просторен и практичен.",
  int_key_fob: "Автомобилът се предава с ключове и документи.",
  int_detail: "Интериорът е изпипан до най-малкия детайл.",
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

export interface AlignTextResult {
  rows: ShotPlanRow[];
  voiceoverText: string;
  /** Sentences written for clips that had nothing said about them. */
  added: string[];
  /** Sentences removed because no uploaded clip shows what they talk about. */
  removed: string[];
  /** Clips the recogniser could not identify (no sentence can be written for them). */
  unrecognizedClips: number;
  /** Rows whose clip still does not match the words after alignment (should be 0). */
  mismatches: number;
}

/**
 * Rewrites the narration so it only talks about what the uploaded clips show:
 *  - sentences about a feature that no clip shows are removed (reported, nothing silently lost);
 *  - every recognised clip that has no sentence gets a neutral one (e.g. ambient lighting → "Амбиентното осветление…");
 *  - the result is bound to the clips again via the automatic shot plan.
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
  const sentences = (params.voiceoverText || "")
    .split(/(?<=[.!?…])\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);

  // 1) drop sentences that talk about something no clip shows
  const kept: string[] = [];
  const removed: string[] = [];
  for (const s of sentences) {
    const feat = detectVisualFeatureFromText(s, "exterior");
    if (feat.featureKey && !clips.some((c) => clipAcceptsFeature(feat, c, bestCloseness))) {
      removed.push(s);
    } else {
      kept.push(s);
    }
  }

  // 2) which clips are already illustrated by a kept sentence?
  const feats = kept.map((s) => ({ s, feat: detectVisualFeatureFromText(s, "exterior") }));
  const genericExt = feats.filter((f) => !f.feat.featureKey && f.feat.zone === "exterior").length;
  const covered = new Set<string>();
  for (const c of clips) {
    if (feats.some((f) => clipAcceptsFeature(f.feat, c, bestCloseness))) covered.add(c.clipId);
  }
  let unrecognizedClips = 0;
  const added: Array<{ zone: PhotoZone; text: string }> = [];
  let wideLeft = genericExt;
  for (const c of clips) {
    if (covered.has(c.clipId)) continue;
    if (!c.shotTag) {
      unrecognizedClips++;
      continue;
    }
    if (WIDE_EXTERIOR_TAGS.has(c.shotTag)) {
      if (wideLeft > 0) {
        wideLeft--;
        continue;
      }
    }
    let text = SHOT_TEMPLATE_SENTENCES_BG[c.shotTag];
    if (!text) continue;
    if (c.shotTag === "ext_engine" && params.powerHp && params.powerHp > 0) {
      text = `Под капака работи двигател с ${Math.round(params.powerHp)} конски сили.`;
    }
    added.push({ zone: inferZoneFromShotTag(c.shotTag) ?? "exterior", text });
  }

  // 3) insert the new sentences where their zone is spoken about
  const out = feats.map((f) => ({ text: f.s, zone: f.feat.zone }));
  for (const a of added) {
    let at = -1;
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i].zone === a.zone) {
        at = i + 1;
        break;
      }
    }
    if (at < 0) {
      at = a.zone === "exterior" ? 0 : Math.max(0, out.length - (out.length > 1 ? 1 : 0));
    }
    out.splice(at, 0, { text: a.text, zone: a.zone });
  }

  const voiceoverText = out.map((o) => o.text).join(" ");
  const rows = buildAutoShotPlan({ ...params, voiceoverText });
  const mismatches = rows.filter(
    (r) => evaluateShotRowMatch(r, params.clips as ReadonlyArray<MatchClip>).status === "mismatch",
  ).length;
  return {
    rows,
    voiceoverText: joinShotPlanText(rows) || voiceoverText,
    added: added.map((a) => a.text),
    removed,
    unrecognizedClips,
    mismatches,
  };
}
