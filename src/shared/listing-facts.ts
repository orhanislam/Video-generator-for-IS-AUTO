import type { PhotoShotTag } from "./types.js";
import { PHOTO_SHOT_LABELS_BG } from "./photo-shot-tags.js";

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
const EMAIL_RX = /\S+@\S+\.\S+/g;

/** Sales boilerplate / contact / price chatter that must never be narrated as a "fact". */
const BOILERPLATE_RX =
  /лизинг|бартер|кредит|застраховк|за\s+повече\s+информаци|обадете|обаждане|свържете|звънете|пишете|тел\.?\s*:?|телефон|вайбър|viber|whatsapp|уотсап|оглед|тест\s*драйв|цена|евро|\beur\b|€|лева|\bлв\b|\bддс\b|фактура\s+с\s+ддс|договаряне|отстъпка|автокъща|автосалон|mobile\.?bg|bazar|добавяне|наличен\s+в|търсите|следете|абонирайте|харесайте|споделете|адрес|работно\s+време|допълнително\s+оборудване|данни\s+за\s+контакт|\bid\b|обява|продава\s+се|продавам|предлагаме\s+ви|вземане\s+на\s+коли|изкупуване/iu;

const INTERIOR_FACT_RX =
  /салон|интериор|седалк|кожа|кожен|алкантара|волан|мултимед|навигаци|климат|табло|подгрев|обдух|озвучаван|аудио|камер|таван|сенник|вътрешн|кабина/iu;
const EXTERIOR_FACT_RX =
  /джант|спирач|керамич|фар[ове]?\b|\bled\b|боя|лак|купе|броня|покрив|гуми|стъкла|ауспух|решетк|каросери|външн|спойлер|огледал/iu;
const MECHANICAL_FACT_RX =
  /двигател|мотор|ходова|скоростн|кутия|турбо|разход|задвижване|4x4|4matic|quattro|xdrive|окачване|спирачк|съединител|верига|ангренаж|масл[оа]|филтр|дпф|egr|adblue|инжектор/iu;
const HISTORY_FACT_RX =
  /сервиз|обслужва|фактури|сервизна\s+книжка|история|първи\s+собственик|един\s+собственик|собственик|гаранци|произход|внос|германия|швейцария|италия|белгия|холандия|австрия|реален\s+пробег|потвърден\s+пробег|пробег\s+(?:от|по)/iu;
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
    if (/^\W*[A-Z0-9\s\-/.]{4,}$/.test(sentence)) continue; // codes
    const key = factKey(sentence);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    facts.push({ kind: classifyFact(sentence), text: sentence });
    if (facts.length >= maxFacts) break;
  }
  return facts;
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
  ext_exhaust: "ауспуха",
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

/** Cleaned description for LLM prompts (no phones/links/emojis), capped. */
export function cleanDescriptionForPrompt(description: string | undefined | null, maxLen = 1400): string {
  return stripNoise(String(description || ""))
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
