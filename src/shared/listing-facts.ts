import type { PhotoShotTag, PhotoZone } from "./types.js";
import { inferZoneFromShotTag, PHOTO_SHOT_LABELS_BG } from "./photo-shot-tags.js";

/**
 * Listing-facts mining: turns the free-text ad description (mobile.bg / bazar.bg / isauto.net)
 * into short, speakable Bulgarian facts that are unique to THIS car (service history, owner,
 * condition, recent maintenance, mechanical notes, special features). The narration builders
 * weave these facts into the voice-over so no two videos sound the same.
 */

export type ListingFactKind =
  | "exterior"
  | "interior"
  | "mechanical"
  | "history"
  | "condition"
  | "general";

export interface ListingFact {
  kind: ListingFactKind;
  /** Speakable sentence without trailing punctuation. */
  text: string;
}

const EMOJI_RX = /[\p{Extended_Pictographic}\uFE0F\u200D]/gu;
const URL_RX = /(?:https?:\/\/|www\.)\S+|\b[\w.-]+\.(?:bg|com|net|eu)\b\S*/giu;
const PHONE_RX = /(?:\+?359|\b0)[\s\-./()]*\d(?:[\s\-./()]*\d){7,9}/g;
const EMAIL_RX = /\S+@\S+\.\s*\S+/g;
const DEALER_TAIL_RX =
  /(?:лизинг\s*!?\s*)?(?:за\s+повече\s+информаци[\s\S]*|данни\s+за\s+контакт[\s\S]*|e-?mail\s*:[\s\S]*)$/iu;
const SECTION_HEADER_RX =
  /(?:наличен\s+[^\n:]{2,60}?)?(?:допълнително\s+оборудване|допълнителни\s+екстри|серийно\s+оборудване|оборудване|екстри|комплектация|extras?)\s*[:\-–]\s*/giu;
const FACTORY_ADMIN_CODE_ITEM_RX =
  /^(?:co2\s+equipment|exhaust\s+emission|locking\s+wheel\s+bolt|tyre\s+pressure|kilometre\s+speedo|language\s+version|german\s+version|on-?board\s+literature|oil\s+service\s+interval|refrigerant\b|warning\s+triangle|first\s+aid\s+kit|eu-?specific\s+additional|statutory\s+emergency\s+call|teleservices|connected\s+drive\s+services|\d+\s*ah\s+agm\s+battery|recuperation\s+system|winter\s+instead\s+of\s+summer|active\s+pedestrian\s+protection|alarm\s+system|personal\s+esim|storage\s+tray\s+wireless\s+charging|through-?loading\s+system)/i;

/** Sales boilerplate / contact / price chatter that must never be narrated as a "fact". */
const BOILERPLATE_RX =
  /лизинг|бартер|кредит|застраховк|за\s+повече\s+информаци|обадете|обаждане|свържете|звънете|пишете|(?<!\p{L})тел(?:\.|\s*:|(?![\p{L}]))|телефон|вайбър|viber|whatsapp|уотсап|(?<!\p{L})оглед(?!ал\p{L}*)|тест\s*драйв|(?<!\p{L})цена(?!\p{L})|(?<!\p{L})евро(?!\p{L})(?!\s*[4567]\b)|\beur\b|€|(?<!\p{L})лева(?!\p{L})|(?<!\p{L})лв\.?(?!\p{L})|(?<!\p{L})ддс(?!\p{L})|фактура\s+с\s+ддс|договаряне|отстъпка|автокъща|автосалон|mobile\.?bg|bazar|добавяне|наличен\s+в|търсите|следете|абонирайте|харесайте|споделете|(?<!\p{L})адрес|работно\s+време|допълнително\s+оборудване|данни\s+за\s+контакт|\bid\b|(?<!\p{L})обява|продава\s+се|продавам|предлагаме\s+ви|вземане\s+на\s+коли|изкупуване/iu;

const INTERIOR_FACT_RX =
  /салон|интериор|седалк|кожа|кожен|алкантара|волан|мултимед|навигаци|климат|табло|подгрев|обдух|озвучаван|озвучител|аудио|камер|таван|сенник|вътрешн|кабина/iu;
const EXTERIOR_FACT_RX =
  /джант|спирач|керамич|фар[ове]?\b|\bled\b|боя|лак|купе|броня|покрив|гуми|стъкла|ауспух|решетк|каросери|външн|спойлер|огледал/iu;
const MECHANICAL_FACT_RX =
  /двигател|мотор|ходова|скоростн|кутия|турбо|разход|задвижване|4x4|4matic|quattro|xdrive|окачване|спирачк|съединител|верига|ангренаж|масл[оа]|филтр|дпф|egr|adblue|инжектор|евро\s*[567]/iu;
const HISTORY_FACT_RX =
  /сервиз|обслужва|фактури|сервизна\s+книжка|история|първи\s+собственик|един\s+собственик|собственик|гаранци|произход|внос|германия|швейцария|италия|белгия|холандия|австрия|реален\s+пробег|реални\s+километр|потвърден\s+пробег|пробег\s+(?:от|по)|каско/iu;
const CONDITION_FACT_RX =
  /състояни|запазен|без\s+(?:забележк|удар|ръжд|бои|вложения|инвестици|проблем)|не\s+е\s+(?:бил|участвал|пушен)|нов[аио]?\s+(?:гуми|накладки|дискове|масл|аку|съединител)|смен[еи]н|подмен[еи]н|обслужен|перфектн|безупречн|отличн|гаражиран|непушач|нерегистрир/iu;

function stripNoise(raw: string): string {
  return String(raw || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(URL_RX, " ")
    .replace(EMAIL_RX, " ")
    .replace(PHONE_RX, " ")
    .replace(EMOJI_RX, " ")
    .replace(/[★☆✔✓✅❌•●▪■◆►▶→➜➤※]+/gu, " ")
    .replace(/[\t\r]+/g, " ");
}

function classifyFact(text: string): ListingFactKind {
  if (HISTORY_FACT_RX.test(text)) return "history";
  if (MECHANICAL_FACT_RX.test(text)) return "mechanical";
  if (INTERIOR_FACT_RX.test(text) && !EXTERIOR_FACT_RX.test(text)) return "interior";
  if (EXTERIOR_FACT_RX.test(text) && !INTERIOR_FACT_RX.test(text)) return "exterior";
  if (CONDITION_FACT_RX.test(text)) return "condition";
  return "general";
}

function toSpokenSentence(raw: string): string {
  let s = raw
    .replace(/^[\s\-–—*•·.:;,!?\d)]+(?=[\p{L}])/u, "")
    .replace(/\s+/g, " ")
    .trim();
  // ALL-CAPS shouting → sentence case (keeps brand abbreviations in mixed text intact)
  const letters = s.replace(/[^\p{L}]/gu, "");
  if (letters.length >= 8 && letters === letters.toUpperCase()) {
    s = s.toLowerCase();
  }
  s = s.replace(/[!?.]+$/g, "").replace(/\s*[,;:\-–—]+$/g, "").trim();
  if (!s) return "";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function factKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter((w) => w.length > 3)
    .slice(0, 6)
    .join(" ");
}

/**
 * Extracts up to `maxFacts` clean, speakable, car-specific facts from the ad description.
 */
export function extractListingFacts(
  description: string | undefined | null,
  maxFacts = 8,
): ListingFact[] {
  const cleaned = stripNoise(String(description || ""));
  if (cleaned.trim().length < 12) return [];

  const chunks = cleaned
    .split(/\n+|(?<=[.!?;])\s+|\s[-–—*•]\s|\s\|\s/u)
    .map((c) => c.trim())
    .filter(Boolean);

  const facts: ListingFact[] = [];
  const seen = new Set<string>();
  for (const chunk of chunks) {
    if (BOILERPLATE_RX.test(chunk)) continue;
    // Pure equipment dumps ("ABS, ESP, ASR, ...") are covered by the extras lists — skip them.
    if ((chunk.match(/,/g) || []).length >= 5) continue;
    const sentence = toSpokenSentence(chunk);
    const wordCount = sentence.split(/\s+/).filter(Boolean).length;
    if (sentence.length < 16 || sentence.length > 118 || wordCount < 3) continue;
    const cyrLetters = (sentence.match(/[\u0400-\u04FF]/g) || []).length;
    if (cyrLetters < sentence.replace(/[^\p{L}]/gu, "").length * 0.5) continue; // mostly Latin codes
    if (/^[^\p{L}\p{N}]*[A-Z0-9\s\-/.]{4,}$/u.test(sentence)) continue; // pure ASCII code lines only
    const key = factKey(sentence);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    facts.push({ kind: classifyFact(sentence), text: sentence });
    if (facts.length >= maxFacts) break;
  }
  return facts;
}

/**
 * Pulls the car's equipment/extras ONLY from the free-text ad description (never from scraped
 * structured lists). Handles both Bulgarian comma/semicolon equipment dumps ("Наличен Mercedes ...
 * Допълнително оборудване: Burmester, Head-Up, Пакет Chauffeur, ...") and factory BMW/German
 * 4-character VIN option dumps ("02VH Integral active front steering 06U7 BMW Natural Interaction").
 */
export function extractExtrasFromDescription(
  description: string | undefined | null,
  maxItems = 80,
  brandWords: ReadonlyArray<string> = [],
): string[] {
  const brands = brandWords.map((b) => b.trim().toLowerCase()).filter((b) => b.length >= 2);
  let cleaned = stripNoise(String(description || ""))
    .replace(DEALER_TAIL_RX, "")
    .replace(/\be-?mail\s*:/giu, " ")
    .replace(/добавяне\s+стойност/giu, "\n")
    .replace(SECTION_HEADER_RX, "\n");
  if (cleaned.trim().length < 6) return [];

  const items: string[] = [];
  const seen = new Set<string>();
  const pushItem = (rawPart: string): boolean => {
    let item = rawPart
      .replace(/^[\s\-–—*•·.:;,!?)]+/u, "")
      // Strip leading factory BMW / Mercedes / VAG option codes ("S337A ", "02VH ", "413 ", "P20 ")
      // while preserving real rim sizes like "20 цолови" / "21\" AMG" / "360 камера"
      .replace(
        /^(?:S\d{3}[A-Z]|0[0-9A-Z]{3}|A0\d{2}|KV[A-Z0-9]{2}|P\d{2}|\d{3}[A-Z]|(?!360\b)\d{3}(?=\s+\p{Lu}))[\s\-–:]+/u,
        "",
      )
      .replace(/[\s\-–—:;,.!?]+$/u, "")
      .replace(/\s+/g, " ")
      .trim();
    // Strip leading "Наличен <Brand Model>" preamble if it survived on the first chunk
    item = item.replace(/^наличен\s+/iu, "").trim();
    if (item.length < 3 || item.length > 82) return false;
    const words = item.split(/\s+/).length;
    if (words > 11) return false;
    if (BOILERPLATE_RX.test(item)) return false;
    if (FACTORY_ADMIN_CODE_ITEM_RX.test(item)) return false;
    const lowered = item.toLowerCase();
    // Drop pure car-model header ("Mercedes S580 AMG", "BMW 740d"), while keeping brand-named features
    // like "BMW Natural Interaction", "BMW Live operating area", "Porsche Car Connect", "AMG Track пакет"
    if (
      brands.some((b) => lowered.startsWith(b)) &&
      !/interaction|live|connect|track|driver|manufaktur|logo|емблем|пакет|джант|волан|седалк|спирач|окачван/iu.test(
        lowered,
      )
    ) {
      return false;
    }
    // History / condition / maintenance statements are narrated as facts (extractListingFacts), not as extras.
    if (HISTORY_FACT_RX.test(item) || CONDITION_FACT_RX.test(item) || /^нов(?:[аио]|и)?\s/iu.test(item)) {
      return false;
    }
    if (/^\d+$/.test(item) || /^[\d\s.,/-]+$/.test(item)) return false;
    const letters = item.replace(/[^\p{L}]/gu, "");
    if (letters.length < 3) return false;
    if (letters.length >= 12 && letters === letters.toUpperCase()) item = item.toLowerCase();
    const key = item.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    items.push(item);
    return items.length >= maxItems;
  };

  // Detect BMW/German factory VIN option code dumps ("02VH Integral active front steering 0337 M Sports package...")
  // without discarding Bulgarian extras listed above or below the VIN block!
  const vinCodeRx = /\b(?:S\d{3}[A-Z]|0[0-9A-Z]{3}|A0\d{2}|KV[A-Z0-9]{2})\s+[A-ZА-Я]/gu;
  const vinCodeMatches = cleaned.match(vinCodeRx) || [];
  if (vinCodeMatches.length >= 3) {
    const linesWithVinSplit = cleaned.split(/\n+/);
    for (const rawLine of linesWithVinSplit) {
      const lineTrim = rawLine.trim();
      if (!lineTrim) continue;
      if (/\b(?:S\d{3}[A-Z]|0[0-9A-Z]{3}|A0\d{2}|KV[A-Z0-9]{2})\s+[A-ZА-Я]/u.test(lineTrim)) {
        const vinChunks = lineTrim.split(
          /\s+(?=(?:S\d{3}[A-Z]|0[0-9A-Z]{3}|A0\d{2}|KV[A-Z0-9]{2})\s+[A-ZА-Я])/u,
        );
        for (const chunk of vinChunks) {
          if (pushItem(chunk)) return items;
        }
      } else {
        for (const subSent of lineTrim.split(/(?<=[.!?])\s+|\s[-–—*•]\s|\s\|\s/u)) {
          const sTrim = subSent.trim();
          if (!sTrim) continue;
          const parts = sTrim.split(/\s*[,;•·|+]\s*/u);
          if (parts.length === 1 && sTrim.split(/\s+/).length > 6) continue;
          for (const part of parts) {
            if (pushItem(part)) return items;
          }
        }
      }
    }
    return items;
  }

  const lines = cleaned.split(/\n+|(?<=[.!?])\s+|\s[-–—*•]\s|\s\|\s/u);
  for (const line of lines) {
    const l = line.trim();
    if (!l) continue;
    const parts = l.split(/\s*[,;•·|+]\s*/u);
    // Running prose without any list separators is not an equipment list — leave it to extractListingFacts.
    if (parts.length === 1 && l.split(/\s+/).length > 6) continue;
    for (const part of parts) {
      if (pushItem(part)) return items;
    }
  }
  return items;
}

const FACT_CONNECTORS_BG = [
  "Важна подробност: ",
  "Особено ценно: ",
  "Отбележете и това: ",
  "Не пропускайте: ",
  "Още нещо, което си струва: ",
];

export function getFactConnectorsBg(): readonly string[] {
  return FACT_CONNECTORS_BG;
}

/** Lower-cases the first word when it is a plain Cyrillic word (keeps brands like BMW/DSG untouched). */
export function lowerFirstIfPlainWord(sentence: string): string {
  const m = sentence.match(/^([\u0400-\u04FF]{2,})(?=[\s,;:]|$)/u);
  if (!m) return sentence;
  return m[1].toLowerCase() + sentence.slice(m[1].length);
}

export function ensureSentenceEnd(text: string): string {
  const t = text.trim();
  return /[.!?…]$/.test(t) ? t : `${t}.`;
}

export interface PickedListingFacts {
  exterior?: ListingFact;
  interior?: ListingFact;
  /** Technical / history / condition / general facts for the closing scene. */
  closing: ListingFact[];
}

/** Picks which facts go into which scene (rotated with the provided rng for variety). */
export function pickListingFactsForScenes(
  facts: ReadonlyArray<ListingFact>,
  rng: () => number,
): PickedListingFacts {
  const pickOne = (kind: ListingFactKind): ListingFact | undefined => {
    const pool = facts.filter((f) => f.kind === kind);
    return pool.length ? pool[Math.floor(rng() * pool.length)] : undefined;
  };
  const exterior = pickOne("exterior");
  const interior = pickOne("interior");

  const closingPool = facts.filter(
    (f) => f !== exterior && f !== interior,
  );
  const prio: Record<ListingFactKind, number> = {
    history: 0,
    mechanical: 1,
    condition: 2,
    general: 3,
    exterior: 4,
    interior: 4,
  };
  const sorted = [...closingPool].sort((a, b) => prio[a.kind] - prio[b.kind]);
  // Take the best + one random secondary → different mixes per generation
  const closing: ListingFact[] = [];
  if (sorted[0]) closing.push(sorted[0]);
  const rest = sorted.slice(1);
  if (rest.length) closing.push(rest[Math.floor(rng() * rest.length)]);
  return { exterior, interior, closing };
}

const EXT_CLIP_MENTION_BG: Partial<Record<PhotoShotTag, string>> = {
  ext_wheel: "джантите",
  ext_brakes: "спирачките",
  ext_headlight: "предните фарове",
  ext_taillight: "задните светлини",
  ext_grille: "предната решетка",
  ext_exhaust: "ауспусите",
  ext_roof: "панорамния покрив",
  ext_engine: "двигателното отделение",
  ext_mirror: "огледалата",
};

/** Human mentions of exterior details that are actually visible in the uploaded video/photos. */
export function buildClipDetailMentionsBg(tags: ReadonlyArray<PhotoShotTag>, max = 3): string[] {
  const out: string[] = [];
  for (const t of tags) {
    const m = EXT_CLIP_MENTION_BG[t];
    if (m && !out.includes(m)) out.push(m);
    if (out.length >= max) break;
  }
  return out;
}

/** Stable text signature of the clips/photos (so two different videos never share the same seed). */
export function buildClipSignature(
  tags: ReadonlyArray<PhotoShotTag | string | undefined>,
  extra = "",
): string {
  return `${tags.filter(Boolean).join(">")}#${tags.length}${extra ? `#${extra}` : ""}`;
}

/** Ordered shot tags (clip-level + confident keyframes) of the included clips. */
export function collectClipShotTags(
  clips: ReadonlyArray<{
    included?: boolean;
    shotTag?: PhotoShotTag;
    keyframeVisions?: ReadonlyArray<{ shotTag: PhotoShotTag; confidence?: number }>;
  }>,
): PhotoShotTag[] {
  const out: PhotoShotTag[] = [];
  for (const c of clips) {
    if (c.included === false) continue;
    if (c.shotTag) out.push(c.shotTag);
    for (const kf of c.keyframeVisions || []) {
      if ((kf.confidence ?? 1) >= 0.55) out.push(kf.shotTag);
    }
  }
  return out;
}

/** Ordered, de-duplicated Bulgarian shot labels for the AI prompt ("what the viewer sees, in order"). */
export function shotTagsToLabelsBg(tags: ReadonlyArray<PhotoShotTag | string>, max = 18): string[] {
  const out: string[] = [];
  for (const t of tags) {
    const l = PHOTO_SHOT_LABELS_BG[t as PhotoShotTag];
    if (l && !out.includes(l)) out.push(l);
  }
  return out.slice(0, max);
}

export function buildClipShotLabelsBg(
  clips: ReadonlyArray<{
    included?: boolean;
    shotTag?: PhotoShotTag;
    keyframeVisions?: ReadonlyArray<{ shotTag: PhotoShotTag; confidence?: number }>;
  }>,
  max = 18,
): string[] {
  const labels: string[] = [];
  const push = (tag?: PhotoShotTag) => {
    if (!tag) return;
    const label = PHOTO_SHOT_LABELS_BG[tag];
    if (label && !labels.includes(label)) labels.push(label);
  };
  for (const c of clips) {
    if (c.included === false) continue;
    push(c.shotTag);
    for (const kf of c.keyframeVisions || []) {
      if ((kf.confidence ?? 1) >= 0.55) push(kf.shotTag);
    }
    if (labels.length >= max) break;
  }
  return labels.slice(0, max);
}

/** Compact per-keyframe observation carried from analyzed video clips into script generation. */
export interface AnalyzedClipKeyframeForScript {
  tSec: number;
  zone: PhotoZone;
  shotTag: PhotoShotTag;
  labelBg: string;
  visualDescriptionBg?: string;
}

/** JSON-serializable summary of one analyzed clip used by both Gemini AI and local Bulgarian script generators. */
export interface AnalyzedClipForScript {
  clipIndex: number;
  zone: PhotoZone;
  shotTag: PhotoShotTag;
  shotLabelBg: string;
  exactBadgeBg?: string;
  visualDescriptionBg?: string;
  durationSec: number;
  isWalkaround?: boolean;
  audioRole?: "speech" | "broll" | "car_sound";
  engineEventRole?: "startup" | "rev" | "startup_and_rev" | "none";
  detectedFeaturesBg?: string[];
  visionSource?: "heuristic" | "siglip2_neural" | "clip_neural" | "gemini_vision" | "manual";
  keyframes?: AnalyzedClipKeyframeForScript[];
}

export interface AnalyzedClipInputLike {
  clipIndex?: number;
  clipId?: string;
  included?: boolean;
  zone?: PhotoZone;
  shotTag?: PhotoShotTag;
  shotLabelBg?: string;
  exactBadgeBg?: string;
  visionDescriptionBg?: string;
  visionSource?: "heuristic" | "siglip2_neural" | "clip_neural" | "gemini_vision" | "manual";
  duration?: number;
  trimStartSec?: number;
  trimEndSec?: number;
  isMixedWalkaround?: boolean;
  audioRole?: "speech" | "broll" | "car_sound";
  engineEventRole?: "startup" | "rev" | "startup_and_rev" | "none";
  detectedInteriorFeaturesBg?: ReadonlyArray<string>;
  keyframeVisions?: ReadonlyArray<{
    tSec: number;
    zone: PhotoZone;
    shotTag: PhotoShotTag;
    exactBadgeBg?: string;
    confidence?: number;
    visualDescriptionBg?: string;
  }>;
}

const KNOWN_AUDIO_BRANDS: Array<[RegExp, string]> = [
  [/burmester/i, "Burmester"],
  [/harman[\s\-]*kardon/i, "Harman Kardon"],
  [/bowers\s*(?:&|and|енд)?\s*wilkins/i, "Bowers & Wilkins"],
  [/bang\s*(?:&|and|енд)?\s*olufsen/i, "Bang & Olufsen"],
  [/mark\s*levinson/i, "Mark Levinson"],
  [/bose/i, "Bose"],
  [/meridian/i, "Meridian"],
  [/dynaudio/i, "Dynaudio"],
  [/focal/i, "Focal"],
  [/canton/i, "Canton"],
  [/naim/i, "Naim"],
];

function stripZonePrefixFromBadge(rawBadge?: string): string {
  return String(rawBadge || "")
    .replace(/^(?:екстериор|интериор)\s*[•:\-–—/|]\s*/iu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatReadableBadgeDetail(rawBadge: string): string {
  const stripped = stripZonePrefixFromBadge(rawBadge);
  if (!stripped) return "";
  // If badge is ALL CAPS ("ОЗВУЧАВАНЕ BURMESTER", "КЕРАМИЧНИ СПИРАЧКИ"), convert nicely while preserving known brands/acronyms.
  const letters = stripped.replace(/[^\p{L}]/gu, "");
  if (letters.length >= 4 && letters === letters.toUpperCase()) {
    let lower = stripped.toLowerCase();
    for (const [rx, canonical] of KNOWN_AUDIO_BRANDS) {
      lower = lower.replace(rx, canonical);
    }
    lower = lower
      .replace(/\bhead[\-\s]?up\b/gi, "Head-Up")
      .replace(/\bhud\b/gi, "HUD")
      .replace(/\bled\b/gi, "LED")
      .replace(/\bamg\b/gi, "AMG")
      .replace(/\bpccb\b/gi, "PCCB")
      .replace(/\b360°?/g, "360°");
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }
  return stripped;
}

/**
 * Extracts a clean, ordered JSON-serializable manifest of all included analyzed clips
 * (preserving vision observations, exact badges, detected features, walkaround keyframes, and audio roles).
 */
export function buildAnalyzedClipsForScript(
  clips: ReadonlyArray<AnalyzedClipInputLike>,
  maxClips = 24,
): AnalyzedClipForScript[] {
  const out: AnalyzedClipForScript[] = [];
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    if (c.included === false) continue;
    const tag: PhotoShotTag =
      c.shotTag || (c.zone === "interior" ? "int_cockpit" : "ext_front_34");
    const zone: PhotoZone = inferZoneFromShotTag(tag) || c.zone || "exterior";
    const defaultLabel = PHOTO_SHOT_LABELS_BG[tag] || (zone === "interior" ? "Интериор • Салон" : "Екстериор • Визия");
    const badgeDetail = c.exactBadgeBg ? formatReadableBadgeDetail(c.exactBadgeBg) : "";
    const defaultDetail = stripZonePrefixFromBadge(defaultLabel);
    const hasRicherBadge =
      badgeDetail.length >= 3 &&
      badgeDetail.toLowerCase() !== defaultDetail.toLowerCase() &&
      !/^(?:салон|визия)$/iu.test(badgeDetail);
    const zonePrefixBg = zone === "interior" ? "Интериор" : "Екстериор";
    const shotLabelBg = hasRicherBadge ? `${zonePrefixBg} • ${badgeDetail}` : defaultLabel;

    const rawTrimSpan =
      typeof c.trimStartSec === "number" &&
      typeof c.trimEndSec === "number" &&
      c.trimEndSec > c.trimStartSec + 0.2
        ? c.trimEndSec - c.trimStartSec
        : c.duration;
    const durationSec = Math.round(Math.max(0.5, Number(rawTrimSpan) || 3.0) * 10) / 10;

    const visualDescriptionBg = String(c.visionDescriptionBg || "")
      .replace(/[\r\n]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 140);

    const detectedFeaturesBg = Array.from(
      new Set(
        (c.detectedInteriorFeaturesBg || [])
          .map((f) => String(f || "").replace(/\s+/g, " ").trim())
          .filter((f) => f.length >= 2 && f.length <= 64),
      ),
    ).slice(0, 8);

    // Keep distinct confident keyframes so walkarounds or multi-detail pans convey every detail seen inside the clip
    const keyframes: AnalyzedClipKeyframeForScript[] = [];
    const seenKfKeys = new Set<string>();
    for (const kf of c.keyframeVisions || []) {
      if ((kf.confidence ?? 1) < 0.55) continue;
      const kfZone: PhotoZone = inferZoneFromShotTag(kf.shotTag) || kf.zone || zone;
      const kfDefault = PHOTO_SHOT_LABELS_BG[kf.shotTag] || kf.shotTag;
      const kfBadge = kf.exactBadgeBg ? formatReadableBadgeDetail(kf.exactBadgeBg) : "";
      const kfLabel =
        kfBadge && kfBadge.toLowerCase() !== stripZonePrefixFromBadge(kfDefault).toLowerCase()
          ? `${kfZone === "interior" ? "Интериор" : "Екстериор"} • ${kfBadge}`
          : kfDefault;
      const kfDesc = String(kf.visualDescriptionBg || "")
        .replace(/[\r\n]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 110);
      const dedupeKey = `${kf.shotTag}|${kfLabel.toLowerCase()}`;
      if (seenKfKeys.has(dedupeKey)) continue;
      seenKfKeys.add(dedupeKey);
      keyframes.push({
        tSec: Math.round((Number(kf.tSec) || 0) * 10) / 10,
        zone: kfZone,
        shotTag: kf.shotTag,
        labelBg: kfLabel,
        ...(kfDesc ? { visualDescriptionBg: kfDesc } : {}),
      });
    }

    out.push({
      clipIndex: typeof c.clipIndex === "number" ? c.clipIndex : i,
      zone,
      shotTag: tag,
      shotLabelBg,
      ...(c.exactBadgeBg ? { exactBadgeBg: c.exactBadgeBg } : {}),
      ...(visualDescriptionBg ? { visualDescriptionBg } : {}),
      durationSec,
      ...(c.isMixedWalkaround ? { isWalkaround: true } : {}),
      ...(c.audioRole ? { audioRole: c.audioRole } : {}),
      ...(c.engineEventRole && c.engineEventRole !== "none"
        ? { engineEventRole: c.engineEventRole }
        : {}),
      ...(detectedFeaturesBg.length > 0 ? { detectedFeaturesBg } : {}),
      ...(c.visionSource ? { visionSource: c.visionSource } : {}),
      ...(keyframes.length > 1 || (keyframes.length === 1 && keyframes[0].shotTag !== tag)
        ? { keyframes: keyframes.slice(0, 5) }
        : {}),
    });
    if (out.length >= maxClips) break;
  }
  return out;
}

/** Deterministic fingerprint of analyzed clips so UI auto-script generation only fires when analysis actually changes. */
export function buildAnalyzedClipsSignature(clips: ReadonlyArray<AnalyzedClipInputLike>): string {
  const parts: string[] = [];
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    if (c.included === false) continue;
    const kfTags = (c.keyframeVisions || [])
      .filter((k) => (k.confidence ?? 1) >= 0.55)
      .map((k) => k.shotTag)
      .join(",");
    parts.push(
      [
        c.clipId || String(c.clipIndex ?? i),
        c.zone || "",
        c.shotTag || "",
        c.visionSource || "",
        c.exactBadgeBg || "",
        (c.visionDescriptionBg || "").slice(0, 48),
        (c.detectedInteriorFeaturesBg || []).join("+"),
        c.audioRole || "",
        c.engineEventRole || "",
        c.isMixedWalkaround ? "w" : "",
        kfTags,
      ].join("~"),
    );
  }
  return parts.join("|");
}

export interface AnalyzedClipsZoneSummary {
  hasClips: boolean;
  hasExterior: boolean;
  hasInterior: boolean;
  hasEngineSound: boolean;
  visualClipsCount: number;
  exteriorClipCount: number;
  interiorClipCount: number;
  totalVisualDurationSec: number;
  allTags: Set<PhotoShotTag>;
  orderedExteriorTags: PhotoShotTag[];
  orderedInteriorTags: PhotoShotTag[];
}

/** Summarizes which zones, tags, engine cues, and durations are present in the analyzed clips. */
export function getAnalyzedClipsZoneSummary(
  analyzedClips: ReadonlyArray<AnalyzedClipForScript>,
): AnalyzedClipsZoneSummary {
  const allTags = new Set<PhotoShotTag>();
  const orderedExteriorTags: PhotoShotTag[] = [];
  const orderedInteriorTags: PhotoShotTag[] = [];
  let hasExterior = false;
  let hasInterior = false;
  let hasEngineSound = false;
  let exteriorClipCount = 0;
  let interiorClipCount = 0;
  let totalVisualDurationSec = 0;

  const pushTag = (tag: PhotoShotTag, zone: PhotoZone) => {
    allTags.add(tag);
    if (zone === "interior") {
      hasInterior = true;
      if (!orderedInteriorTags.includes(tag)) orderedInteriorTags.push(tag);
    } else {
      hasExterior = true;
      if (!orderedExteriorTags.includes(tag)) orderedExteriorTags.push(tag);
    }
  };

  for (const c of analyzedClips) {
    if (c.audioRole === "car_sound" || (c.engineEventRole && c.engineEventRole !== "none")) {
      hasEngineSound = true;
    }
    if (c.audioRole !== "car_sound") {
      totalVisualDurationSec += Math.max(0.5, c.durationSec || 3);
    }
    if (c.zone === "interior") interiorClipCount++;
    else exteriorClipCount++;

    pushTag(c.shotTag, c.zone);
    if (c.isWalkaround) {
      hasExterior = true;
      hasInterior = true;
    }
    for (const kf of c.keyframes || []) {
      pushTag(kf.shotTag, kf.zone);
    }
  }

  return {
    hasClips: analyzedClips.length > 0,
    hasExterior,
    hasInterior,
    hasEngineSound,
    visualClipsCount: analyzedClips.length,
    exteriorClipCount,
    interiorClipCount,
    totalVisualDurationSec: Math.round(totalVisualDurationSec * 10) / 10,
    allTags,
    orderedExteriorTags,
    orderedInteriorTags,
  };
}

/** Natural Bulgarian spoken feature phrase for an analyzed clip shot tag (enriched by its exactBadgeBg when present). */
export function getNaturalClipPhraseBg(
  tag: PhotoShotTag,
  exactBadgeBg?: string,
): string | null {
  const badge = formatReadableBadgeDetail(exactBadgeBg || "");
  switch (tag) {
    case "ext_wheel":
      return "алуминиеви джанти";
    case "ext_brakes":
      return /керамич/iu.test(badge) ? "керамични спирачки" : "спортни спирачки и апарати";
    case "ext_headlight":
      return /matrix|матрич|multibeam|лазер/iu.test(badge)
        ? "матрични LED фарове"
        : "модерни предни фарове";
    case "ext_taillight":
      return "задни LED стопове";
    case "ext_grille":
      return "изразителна предна решетка";
    case "ext_exhaust":
      return "спортни ауспуси и дифузьор";
    case "ext_roof":
      return "панорамен стъклен покрив";
    case "ext_mirror":
      return "елегантни външни огледала";
    case "ext_engine":
      return "подредено двигателно отделение";
    case "int_cockpit":
      return "мултифункционален волан и модерно табло";
    case "int_gauges":
      return "дигитално табло";
    case "int_hud":
      return "Head-Up дисплей на предното стъкло";
    case "int_screen_console":
      return "голяма мултимедия с навигация";
    case "int_camera_screen":
      return "360-градусови камери";
    case "int_gear_climate":
      return "удобна централна конзола и скоростен лост";
    case "int_climate":
      return "многозонов климатроник";
    case "int_front_seats":
      return "кожен салон и комфортни предни седалки";
    case "int_rear_seats":
      return "просторни задни седалки";
    case "int_door_panel":
      return "памет и електрическо управление на седалките";
    case "int_audio": {
      for (const [rx, brand] of KNOWN_AUDIO_BRANDS) {
        if (rx.test(badge)) return `премиум озвучаване ${brand}`;
      }
      return "премиум озвучителна система";
    }
    case "int_ambient":
      return "амбиентно интериорно осветление";
    case "int_sunroof":
      return "панорамен покрив отвътре";
    case "int_trunk":
      return "просторен и практичен багажник";
    case "int_key_fob":
      return "два ключа и пълна документация";
    default:
      return null;
  }
}

/** Formats the analyzed clip sequence as a crisp shot-by-shot manifest for the Gemini AI copywriter prompt. */
export function formatAnalyzedClipsManifestForPromptBg(
  analyzedClips: ReadonlyArray<AnalyzedClipForScript>,
): string {
  if (!analyzedClips.length) return "";
  return analyzedClips
    .map((c, idx) => {
      const parts: string[] = [`${idx + 1}. [${c.shotLabelBg} | ${c.durationSec.toFixed(1)}с]`];
      if (c.visualDescriptionBg) {
        parts.push(`Вижда се: ${c.visualDescriptionBg}`);
      }
      if (c.detectedFeaturesBg && c.detectedFeaturesBg.length > 0) {
        parts.push(`Екстри в кадъра: ${c.detectedFeaturesBg.join(", ")}`);
      }
      if (c.keyframes && c.keyframes.length > 1) {
        const kfFlow = c.keyframes
          .map(
            (kf) =>
              `${kf.tSec.toFixed(1)}s ${stripZonePrefixFromBadge(kf.labelBg)}${kf.visualDescriptionBg ? ` (${kf.visualDescriptionBg})` : ""}`,
          )
          .join(" → ");
        parts.push(`Движение в клипа: ${kfFlow}`);
      }
      if (c.audioRole === "car_sound" || (c.engineEventRole && c.engineEventRole !== "none")) {
        parts.push("🔊 реален звук от двигателя/ауспуха в интрото преди говора");
      }
      return parts.join(" — ");
    })
    .join("\n");
}

/** Cleaned description for LLM prompts (no phones/links/emojis/dealer footer), capped. */
export function cleanDescriptionForPrompt(description: string | undefined | null, maxLen = 2600): string {
  return stripNoise(String(description || ""))
    .replace(DEALER_TAIL_RX, "")
    .replace(/\be-?mail\s*:/giu, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim()
    .slice(0, maxLen);
}

export function hashStringToUint32Local(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
