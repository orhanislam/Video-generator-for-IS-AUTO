import {
  integerToBulgarianWords,
  normalizeBulgarianCarTextForStudioTts,
  yearToBulgarianFeminineOrdinal,
} from "./bulgarian-tts-normalizer.js";
import type { PhotoZone, ScriptSegment, WordTiming } from "./types.js";

export interface RawSpokenWordTiming {
  word: string;
  start: number;
  end: number;
}

export interface PrebundledTtsClip {
  audio: string;
  words?: RawSpokenWordTiming[];
}

export type PrebundledTtsEntry = string | PrebundledTtsClip;

export interface DisplayTokenMapping {
  displayWord: string;
  spokenWords: string[];
  pausePrior: 0 | 1 | 2 | 3;
  segmentIndex: number;
  segmentId: string;
  zone: PhotoZone;
  firstSpokenIdx: number;
  lastSpokenIdx: number;
}

export interface SpokenTokenEntry {
  clean: string;
  raw: string;
  phonWeight: number;
  pausePrior: 0 | 1 | 2 | 3;
  displayIdx: number;
  segmentIndex: number;
}

export interface DisplayToSpokenMap {
  displayTokens: DisplayTokenMapping[];
  flatSpokenTokens: SpokenTokenEntry[];
  segmentSpokenTexts: string[];
  unifiedSpokenText: string;
}

export interface SubtitlePhraseGroup {
  words: WordTiming[];
  startSec: number;
  endSec: number;
}

const BG_CLITICS = new Set([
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
  "ви",
  "ни",
  "ги",
  "го",
  "я",
  "е",
  "се",
  "си",
  "че",
  "да",
]);

function computeBulgarianPhoneticWeight(cleanWord: string): number {
  const rawLower = cleanWord.toLowerCase();
  if (!rawLower) return 0.45;
  if (BG_CLITICS.has(rawLower)) {
    return 0.22 + rawLower.length * 0.14;
  }
  // Bulgarian orthoepic elisions in natural TTS speech ("шестдесет" -> "шейсет", "единадесет" -> "единайсет", etc.)
  const lower = rawLower
    .replace(/шестдесет/gu, "шейсет")
    .replace(/двадесет/gu, "двайсет")
    .replace(/тридесет/gu, "трийсет")
    .replace(/петдесет/gu, "педесет")
    .replace(/четиридесет/gu, "четирсет")
    .replace(/надесет/gu, "найсет");
  const rawVowels = (lower.match(/[аеиоуъюяaeiouy]/gu) || []).length;
  const vowelPairs = (lower.match(/[аеиоуъюяaeiouy]{2}/gu) || []).length;
  const effSyllables = Math.max(1, rawVowels - vowelPairs * 0.35);
  const consonants = Math.max(0, lower.length - rawVowels);
  const clusters = (lower.match(/[^аеиоуъюяaeiouy]{2,}/gu) || []).length;
  return (
    0.34 +
    Math.pow(effSyllables, 0.78) * 0.68 +
    consonants * 0.14 +
    clusters * 0.14
  );
}

export function splitCleanDisplayTokens(text: string): string[] {
  const raw = String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const tokens: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const tok = raw[i];
    const next = raw[i + 1];

    // Attach standalone dash tokens ("—", "–", "-") onto preceding word
    if (/^[—–\-]+$/.test(tok)) {
      if (tokens.length > 0) {
        tokens[tokens.length - 1] = `${tokens[tokens.length - 1]} —`;
      }
      continue;
    }

    // Merge split building code ("сграда" + "Б" + "6!" -> "сграда" + "Б 6!")
    const prevClean =
      tokens.length > 0
        ? tokens[tokens.length - 1].replace(/[.,;:!?…—–\s]+$/gu, "")
        : "";
    if (
      /сграда$/iu.test(prevClean) &&
      /^[BВБ]$/iu.test(tok) &&
      next &&
      /^\d{1,3}([.,;:!?…]*)$/.test(next)
    ) {
      tokens.push(`${tok} ${next}`);
      i += 1;
      continue;
    }

    // Keep phone number digit groups unmerged ("0899 266 666", "+359 899 266 666")
    if (/^(?:0[89]\d{2}|\+359)$/.test(prevClean) && /^\d{3}$/.test(tok)) {
      tokens.push(tok);
      continue;
    }
    const prevPrevClean =
      tokens.length > 1
        ? tokens[tokens.length - 2].replace(/[.,;:!?…—–\s]+$/gu, "")
        : "";
    if (/^\+359$/.test(prevPrevClean) && /^\d{3}$/.test(prevClean) && /^\d{3}$/.test(tok)) {
      tokens.push(tok);
      continue;
    }

    // Merge space-separated 3-digit thousand groups ("49" + "900" -> "49 900", "30" + "000" -> "30 000")
    // while keeping phone prefixes and 3-digit model + 3-digit HP/kW/Nm ("S 500 435 к.с.") separate!
    if (/^[1-9]\d{0,2}$/.test(tok) && next && /^\d{3}([.,;:!?…]*)$/.test(next)) {
      const afterNext = raw[i + 2] || "";
      const hasSecondGroup =
        !/[.,;:!?…]$/.test(next) &&
        Boolean(afterNext) &&
        /^\d{3}([.,;:!?…]*)$/.test(afterNext);
      const isModelPlusPower =
        tok.length === 3 &&
        !hasSecondGroup &&
        /^(?:к\.?\s*с\.?|конски|kwh|kw|нм|nm)(?![\p{L}\p{N}])/iu.test(afterNext);
      if (!isModelPlusPower) {
        let merged = `${tok} ${next}`;
        let step = 1;
        // Support 6+ digit grouped values like "1 250 000"
        if (hasSecondGroup) {
          merged = `${merged} ${raw[i + 2]}`;
          step = 2;
        }
        tokens.push(merged);
        i += step;
        continue;
      }
    }

    tokens.push(tok);
  }

  return tokens;
}

const DOTTED_UNIT_ABBREV_RX =
  /^(?:г|к\.?\s*с|км|лв|сек|куб\.?\s*см|бр|хил|млн|мет|дистр|мес|(?:€|eur|евро|лв\.?|bgn)\/мес)\.$/iu;

function isMidSentenceAfterAbbrev(nextTok: string | undefined): boolean {
  if (!nextTok) return false;
  const trimmed = nextTok.trim().replace(/^[„"«(]+/u, "");
  return /^[\p{Ll}\d]/u.test(trimmed);
}

function detectPausePrior(
  token: string,
  isLastInNonFinalSegment: boolean,
  nextTok?: string,
): 0 | 1 | 2 | 3 {
  if (isLastInNonFinalSegment) return 3;
  const trimmed = token.trim();
  if (/[—–\-]$/.test(trimmed)) return 1;
  if (DOTTED_UNIT_ABBREV_RX.test(trimmed) && isMidSentenceAfterAbbrev(nextTok)) {
    return 0;
  }
  if (/[.!?…]["”»)]*$/.test(trimmed)) return 2;
  if (/[,;:]["”»)]*$/.test(trimmed)) return 1;
  return 0;
}

function stripPunctTrailing(tok: string): { core: string; punct: string } {
  const m = tok.match(/^(.*?)([.,;:!?…\s—–\-"]*)$/);
  if (!m) return { core: tok, punct: "" };
  const hasDashPause = /\s*—\s*$/.test(m[2]);
  let trailing = m[2].replace(/\s*—\s*/g, "").trim();
  if (hasDashPause && !trailing) {
    trailing = ",";
  }
  return { core: m[1], punct: trailing };
}

function expandDisplayTokenToSpoken(
  tok: string,
  prevTok: string | undefined,
  nextTok: string | undefined,
  nextNextTok: string | undefined,
): string {
  const hadTrailingEmDash = /\s*—$/.test(tok);
  const cleanTok = tok.replace(/\s*—$/g, "").trim();
  const prevClean = prevTok ? prevTok.replace(/\s*—$/g, "").trim() : "";
  const nextClean = nextTok ? nextTok.replace(/\s*—$/g, "").trim() : "";
  const nextNextClean = nextNextTok ? nextNextTok.replace(/\s*—$/g, "").trim() : "";

  const { core, punct: rawPunct } = stripPunctTrailing(cleanTok);
  const isMidSentAbbrev =
    rawPunct === "." &&
    DOTTED_UNIT_ABBREV_RX.test(cleanTok) &&
    isMidSentenceAfterAbbrev(nextTok);
  const punct = isMidSentAbbrev
    ? hadTrailingEmDash
      ? ","
      : ""
    : rawPunct || (hadTrailingEmDash ? "," : "");

  // 1. Phone numbers split across tokens ("0899" "266" "666" or "+359" "899" "266" "666")
  if (
    /^0[89]\d{2}$/.test(core) &&
    nextClean &&
    /^\d{3}$/.test(nextClean.replace(/[.,;:!?…]/g, "")) &&
    nextNextClean &&
    /^\d{3}[.,;:!?…]*$/.test(nextNextClean)
  ) {
    const tail = Number(core.slice(2));
    const prefixWord = core.startsWith("09") ? "нула девет" : "нула осем";
    const p1 =
      tail >= 10
        ? `${prefixWord} ${integerToBulgarianWords(tail, "neuter")}`
        : core
            .split("")
            .map((d) => integerToBulgarianWords(Number(d), "neuter"))
            .join(" ");
    return `${p1},${punct === "," ? "" : punct}`;
  }
  if (/^\+359$/.test(core)) {
    return `плюс триста петдесет и девет${punct || ","}`;
  }
  if (
    prevClean &&
    /^(?:0[89]\d{2}|\+359)$/.test(prevClean) &&
    /^\d{3}$/.test(core) &&
    nextClean &&
    /^\d{3}[.,;:!?…]*$/.test(nextClean)
  ) {
    return `${integerToBulgarianWords(Number(core), "neuter")}${punct || ","}`;
  }
  if (
    prevClean &&
    /^\d{3}$/.test(prevClean) &&
    /^\d{3}$/.test(core)
  ) {
    return `${integerToBulgarianWords(Number(core), "neuter")}${punct}`;
  }

  // 2. Context-aware numeric & percentage tokens (supporting space, comma, or dot thousand separators)
  const pctMatch = core.match(/^(\d{1,3})%$/);
  if (pctMatch) {
    const pctVal = Number(pctMatch[1]);
    return pctVal === 1
      ? `един процент${punct}`
      : `${integerToBulgarianWords(pctVal, "masculine")} процента${punct}`;
  }

  const collapsedNum = core
    .replace(/[\s\u00A0]/g, "")
    .replace(/^([1-9]\d{0,2})((?:[.,]\d{3})+)$/, (_m, h, tl) => h + String(tl).replace(/[.,]/g, ""));
  if (/^\d{1,7}$/.test(collapsedNum)) {
    const numVal = Number(collapsedNum);
    const nextNoPunct = nextClean.toLowerCase();
    if (/^%[.,;:!?…]*$/i.test(nextNoPunct)) {
      return `${integerToBulgarianWords(numVal, "masculine")}${punct}`;
    }
    if (/^(?:г\.?|година)[.,;:!?…]*$/i.test(nextNoPunct) && numVal >= 1900 && numVal <= 2039) {
      return `${yearToBulgarianFeminineOrdinal(numVal)}${punct}`;
    }
    if (/^(?:к\.?\s*с\.?|конски|сек\.?)[.,;:!?…]*$/iu.test(nextNoPunct)) {
      return `${integerToBulgarianWords(numVal, "feminine")}${punct}`;
    }
    if (
      /^(?:км\.?|километра|километър|куб\.?\s*см\.?|кубика|лв\.?|лева|kwh|kw|нм|nm)[.,;:!?…]*$/iu.test(
        nextNoPunct,
      )
    ) {
      return `${integerToBulgarianWords(numVal, "masculine")}${punct}`;
    }
    if (/^(?:€|eur|евро)[.,;:!?…]*$/i.test(nextNoPunct)) {
      return `${integerToBulgarianWords(numVal, "neuter")}${punct}`;
    }
    // Check camera/panorama/view context for standalone 360 ("камера 360" / "360 изглед"), else plain integer words
    const prevWordClean = prevClean.replace(/^[.,;:!?…"«»()]+|[.,;:!?…"«»()]+$/g, "");
    const nextWordClean = nextNoPunct.replace(/^[.,;:!?…"«»()]+|[.,;:!?…"«»()]+$/g, "");
    const cam360CtxRx = /^(?:камер\p{L}*|изглед\p{L}*|панорам\p{L}*|паркинг|обзор|view|camera)$/iu;
    if (numVal === 360 && (cam360CtxRx.test(prevWordClean) || cam360CtxRx.test(nextWordClean))) {
      return `триста и шестдесет градуса${punct}`;
    }
    return `${integerToBulgarianWords(numVal, "neuter")}${punct}`;
  }

  // 3. Standalone Bulgarian automotive unit tokens
  if (/^%$/.test(core)) {
    const prevNum = Number(prevClean.replace(/[^\d]/g, ""));
    return prevNum === 1 ? `процент${punct}` : `процента${punct}`;
  }
  if (/^(?:&|&amp;)$/i.test(core)) return `енд${punct}`;
  if (/^\/$/.test(core) && prevClean && nextClean) return "и";
  if (/^ддс$/iu.test(core)) return `Де Де Се${punct}`;
  if (/^(?:нм|nm)$/iu.test(core)) return `нютонметра${punct}`;
  if (/^сек\.?$/iu.test(core)) return `секунди${punct}`;
  if (/^(?:€|eur)$/i.test(core)) return `евро${punct}`;
  if (/^лв\.?$/i.test(core)) return `лева${punct}`;
  if (/^kwh$/i.test(core)) return `киловатчаса${punct}`;
  if (/^kw$/i.test(core)) return `киловата${punct}`;
  if (/^г\.?$/i.test(core) && prevClean && /^\d{4}$/.test(prevClean)) {
    return `година${punct}`;
  }
  if (/^к\.?\s*с\.?$/i.test(core)) return `конски сили${punct}`;
  if (/^куб\.?\s*см\.?$/i.test(core)) return `кубика${punct}`;
  if (/^км\.?$/i.test(core)) return `километра${punct}`;
  if (/^(?:de|d)$/i.test(core) && prevClean && /^(?:[1-8]\d{2}|[1-6]\d)$/.test(prevClean)) {
    return `${/^de$/i.test(core) ? "Де Е" : "Де"}${punct}`;
  }

  // 4. Context-aware multi-word automotive terms split across whitespace
  if (/сграда$/iu.test(prevClean) && /^[BВБ]\s*\d+$/iu.test(core)) {
    const d = Number(core.replace(/[^\d]/g, ""));
    return `Бе ${integerToBulgarianWords(d, "neuter")}${punct}`;
  }
  if (/сграда$/iu.test(prevClean) && /^[BВБ]$/iu.test(core) && /^\d{1,3}[.,;:!?…]*$/.test(nextClean)) {
    return `Бе`;
  }
  if (/^(?:IS|ИС)$/iu.test(core) && nextClean && /^(?:AUTO|АУТО)[.,;:!?…]*$/iu.test(nextClean)) {
    return `И Ес`;
  }
  if (/^(?:AUTO|АУТО)$/iu.test(core) && prevClean && /^(?:IS|ИС)$/iu.test(prevClean)) {
    return `Ауто${punct}`;
  }
  if (/^Virtual$/i.test(core) && nextClean && /^Cockpit[.,;:!?…]*$/i.test(nextClean)) {
    return `виртуален`;
  }
  if (/^Cockpit$/i.test(core) && prevClean && /^Virtual$/i.test(prevClean)) {
    return `кокпит${punct}`;
  }
  if (/^Head[\-]?Up$/i.test(core) && nextClean && /^Display[.,;:!?…]*$/i.test(nextClean)) {
    return `хед ъп`;
  }
  if (/^Display$/i.test(core) && prevClean && /^Head[\-]?Up$/i.test(prevClean)) {
    return `дисплей${punct}`;
  }
  if (/^Side$/i.test(core) && nextClean && /^Ass(?:i|\.|ist)?[.,;:!?…]*$/i.test(nextClean)) {
    return `Сайд`;
  }
  if (/^Ass(?:i|\.|ist)?$/i.test(core) && prevClean && /^Side$/i.test(prevClean)) {
    return `Асист${punct}`;
  }
  if (/^Lane$/i.test(core) && nextClean && /^Assist[.,;:!?…]*$/i.test(nextClean)) {
    return `Лейн`;
  }
  if (/^Assist$/i.test(core) && prevClean && /^Lane$/i.test(prevClean)) {
    return `Асист${punct}`;
  }
  if (/^Pure$/i.test(core) && nextClean && /^Tech[.,;:!?…]*$/i.test(nextClean)) {
    return `Пюр`;
  }
  if (/^Tech$/i.test(core) && prevClean && /^Pure$/i.test(prevClean)) {
    return `Тек${punct}`;
  }
  if (/^AMG$/i.test(core) && nextClean && /^Line[.,;:!?…]*$/i.test(nextClean)) {
    return `А Ем Ге`;
  }
  if (/^Line$/i.test(core) && prevClean && /^AMG$/i.test(prevClean)) {
    return `Лайн${punct}`;
  }
  if (/^M$/i.test(core) && nextClean && /^pack(?:et)?[.,;:!?…]*$/i.test(nextClean)) {
    return `Ем`;
  }
  if (/^pack(?:et)?$/i.test(core) && prevClean && /^M$/i.test(prevClean)) {
    return `Пакет${punct}`;
  }
  if (/^Ambient$/i.test(core) && nextClean && /^interior$/i.test(nextClean)) {
    return `амбиентно`;
  }
  if (/^interior$/i.test(core) && prevClean && /^Ambient$/i.test(prevClean)) {
    return `интериорно`;
  }
  if (/^light$/i.test(core) && prevClean && /^interior$/i.test(prevClean)) {
    return `осветление${punct}`;
  }
  if (/^Brake$/i.test(core) && nextClean && /^Energy$/i.test(nextClean)) {
    return `регенерация`;
  }
  if (/^Energy$/i.test(core) && prevClean && /^Brake$/i.test(prevClean)) {
    return `на спирачната`;
  }
  if (/^Regeneration$/i.test(core) && prevClean && /^Energy$/i.test(prevClean)) {
    return `енергия${punct}`;
  }

  // 5. Fallback to full normalizer on single token
  const normalizedSingle = normalizeBulgarianCarTextForStudioTts(cleanTok);
  return hadTrailingEmDash && !/[,.;:!?]$/.test(normalizedSingle)
    ? `${normalizedSingle},`
    : normalizedSingle;
}

/**
 * Builds an exact 1:N mapping from visible display words ("49 900", "2024", "к.с.,", "Б 6!")
 * to the exact spoken Bulgarian words TTS speaks, preserving punctuation & paragraph pause priors.
 */
export function buildDisplayToSpokenMapForSegments(segments: ScriptSegment[]): DisplayToSpokenMap {
  const displayTokens: DisplayTokenMapping[] = [];
  const flatSpokenTokens: SpokenTokenEntry[] = [];
  const segmentSpokenTexts: string[] = [];

  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    const cleanDisplayToks = splitCleanDisplayTokens(seg.text || "");
    const segSpokenParts: string[] = [];
    const isLastSegment = sIdx === segments.length - 1;

    for (let tIdx = 0; tIdx < cleanDisplayToks.length; tIdx++) {
      const dispWord = cleanDisplayToks[tIdx];
      const prevTok = tIdx > 0 ? cleanDisplayToks[tIdx - 1] : undefined;
      const nextTok = tIdx + 1 < cleanDisplayToks.length ? cleanDisplayToks[tIdx + 1] : undefined;
      const nextNextTok = tIdx + 2 < cleanDisplayToks.length ? cleanDisplayToks[tIdx + 2] : undefined;

      const isLastTokInSeg = tIdx === cleanDisplayToks.length - 1;
      const pausePrior = detectPausePrior(dispWord, isLastTokInSeg && !isLastSegment, nextTok);

      const expandedPhrase = expandDisplayTokenToSpoken(dispWord, prevTok, nextTok, nextNextTok);
      const rawSpokenPieces = expandedPhrase
        .split(/\s+/)
        .map((w) => w.trim())
        .filter((w) => /[\p{L}\p{N}]/u.test(w));

      if (rawSpokenPieces.length === 0) {
        // Attach symbol-only token to adjacent display token if any
        if (displayTokens.length > 0 && dispWord !== "—") {
          displayTokens[displayTokens.length - 1].displayWord += ` ${dispWord}`;
        }
        continue;
      }

      segSpokenParts.push(expandedPhrase.trim());
      const dispIdx = displayTokens.length;
      const firstSpokenIdx = flatSpokenTokens.length;
      const spokenWordsClean: string[] = [];

      for (let k = 0; k < rawSpokenPieces.length; k++) {
        const piece = rawSpokenPieces[k];
        const cleanPiece = piece.replace(/[^\p{L}\p{N}]/gu, "");
        if (!cleanPiece) continue;
        spokenWordsClean.push(cleanPiece);
        const isLastPiece = k === rawSpokenPieces.length - 1;
        flatSpokenTokens.push({
          clean: cleanPiece,
          raw: piece,
          phonWeight: computeBulgarianPhoneticWeight(cleanPiece),
          pausePrior: isLastPiece ? pausePrior : 0,
          displayIdx: dispIdx,
          segmentIndex: sIdx,
        });
      }

      const lastSpokenIdx = Math.max(firstSpokenIdx, flatSpokenTokens.length - 1);
      displayTokens.push({
        displayWord: dispWord,
        spokenWords: spokenWordsClean,
        pausePrior,
        segmentIndex: sIdx,
        segmentId: seg.id,
        zone: seg.zone,
        firstSpokenIdx,
        lastSpokenIdx,
      });
    }

    segmentSpokenTexts.push(
      segSpokenParts
        .join(" ")
        .replace(/\s+([,.!?])/g, "$1")
        .replace(/\s{2,}/g, " ")
        .trim(),
    );
  }

  return {
    displayTokens,
    flatSpokenTokens,
    segmentSpokenTexts,
    unifiedSpokenText: segmentSpokenTexts.filter(Boolean).join("\n\n"),
  };
}

/**
 * Single-source canonical spoken text helper for any individual text clip or preview,
 * guaranteeing TTS reads the exact same spoken tokens that the subtitle mapper projects.
 */
export function buildSingleTextDisplayToSpokenMap(
  text: string,
  zone: PhotoZone = "exterior",
  segmentId = "seg_single",
): DisplayToSpokenMap {
  return buildDisplayToSpokenMapForSegments([
    {
      id: segmentId,
      order: 0,
      label: "",
      zone,
      text,
      assignedPhotoIds: [],
    },
  ]);
}

export interface SynthesisTokenChunk {
  segmentIndex: number;
  segmentId: string;
  isLastChunkInSegment: boolean;
  isLastChunkOverall: boolean;
  spokenText: string;
  firstSpokenIdx: number;
  lastSpokenIdx: number;
}

/**
 * Splits a `DisplayToSpokenMap` strictly along segment boundaries and sentence/clause boundaries
 * up to `maxChars` so every synthesized TTS chunk retains exact `[firstSpokenIdx, lastSpokenIdx]` ownership.
 */
export function splitDisplayMapIntoSynthesisChunks(
  segments: ScriptSegment[],
  displayMap: DisplayToSpokenMap,
  maxChars = 300,
): SynthesisTokenChunk[] {
  const chunks: SynthesisTokenChunk[] = [];

  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const segTokens = displayMap.displayTokens.filter((d) => d.segmentIndex === sIdx);
    if (segTokens.length === 0) continue;

    interface AtomicSpan {
      firstSpokenIdx: number;
      lastSpokenIdx: number;
      text: string;
    }

    const formatSpokenRange = (startIdx: number, endIdx: number) =>
      displayMap.flatSpokenTokens
        .slice(startIdx, endIdx + 1)
        .map((t) => t.raw)
        .join(" ")
        .replace(/\s+([,.!?…;:])/g, "$1")
        .replace(/\s{2,}/g, " ")
        .trim();

    // 1. Group display tokens into sentence-terminated spans (never split inside a single display token)
    const sentences: AtomicSpan[] = [];
    let sStart = segTokens[0].firstSpokenIdx;
    for (let i = 0; i < segTokens.length; i++) {
      const d = segTokens[i];
      const isLastInSeg = i === segTokens.length - 1;
      if (d.pausePrior >= 2 || isLastInSeg) {
        sentences.push({
          firstSpokenIdx: sStart,
          lastSpokenIdx: d.lastSpokenIdx,
          text: formatSpokenRange(sStart, d.lastSpokenIdx),
        });
        if (!isLastInSeg) sStart = segTokens[i + 1].firstSpokenIdx;
      }
    }

    // 2. Sub-split overly long sentences at clause boundaries (or display-token boundaries)
    const pieces: AtomicSpan[] = [];
    for (const sent of sentences) {
      if (sent.text.length <= maxChars + 35) {
        pieces.push(sent);
        continue;
      }

      const sentDisps = segTokens.filter(
        (d) => d.firstSpokenIdx >= sent.firstSpokenIdx && d.lastSpokenIdx <= sent.lastSpokenIdx,
      );
      const clauses: AtomicSpan[] = [];
      let cStart = sent.firstSpokenIdx;
      for (let i = 0; i < sentDisps.length; i++) {
        const d = sentDisps[i];
        const isLast = i === sentDisps.length - 1;
        if (d.pausePrior >= 1 || isLast) {
          clauses.push({
            firstSpokenIdx: cStart,
            lastSpokenIdx: d.lastSpokenIdx,
            text: formatSpokenRange(cStart, d.lastSpokenIdx),
          });
          if (!isLast) cStart = sentDisps[i + 1].firstSpokenIdx;
        }
      }

      let curFirst = -1;
      let curLast = -1;
      let curText = "";
      for (const cl of clauses) {
        if (cl.text.length > maxChars) {
          if (curFirst >= 0) {
            pieces.push({ firstSpokenIdx: curFirst, lastSpokenIdx: curLast, text: curText });
            curFirst = -1;
            curLast = -1;
            curText = "";
          }
          const clDisps = sentDisps.filter(
            (d) => d.firstSpokenIdx >= cl.firstSpokenIdx && d.lastSpokenIdx <= cl.lastSpokenIdx,
          );
          let wFirst = -1;
          let wLast = -1;
          let wText = "";
          for (const cd of clDisps) {
            const dText = formatSpokenRange(cd.firstSpokenIdx, cd.lastSpokenIdx);
            if (wFirst < 0) {
              wFirst = cd.firstSpokenIdx;
              wLast = cd.lastSpokenIdx;
              wText = dText;
            } else if (wText.length + 1 + dText.length <= maxChars) {
              wLast = cd.lastSpokenIdx;
              wText = formatSpokenRange(wFirst, wLast);
            } else {
              pieces.push({ firstSpokenIdx: wFirst, lastSpokenIdx: wLast, text: wText });
              wFirst = cd.firstSpokenIdx;
              wLast = cd.lastSpokenIdx;
              wText = dText;
            }
          }
          if (wFirst >= 0) {
            pieces.push({ firstSpokenIdx: wFirst, lastSpokenIdx: wLast, text: wText });
          }
          continue;
        }

        if (curFirst < 0) {
          curFirst = cl.firstSpokenIdx;
          curLast = cl.lastSpokenIdx;
          curText = cl.text;
        } else if (curText.length + 1 + cl.text.length <= maxChars) {
          curLast = cl.lastSpokenIdx;
          curText = formatSpokenRange(curFirst, curLast);
        } else {
          pieces.push({ firstSpokenIdx: curFirst, lastSpokenIdx: curLast, text: curText });
          curFirst = cl.firstSpokenIdx;
          curLast = cl.lastSpokenIdx;
          curText = cl.text;
        }
      }
      if (curFirst >= 0) {
        pieces.push({ firstSpokenIdx: curFirst, lastSpokenIdx: curLast, text: curText });
      }
    }

    // 3. Merge adjacent pieces within `maxChars`
    const segChunks: Array<{ firstSpokenIdx: number; lastSpokenIdx: number; text: string }> = [];
    let gFirst = -1;
    let gLast = -1;
    let gText = "";
    for (const p of pieces) {
      if (gFirst < 0) {
        gFirst = p.firstSpokenIdx;
        gLast = p.lastSpokenIdx;
        gText = p.text;
      } else if (gText.length + 1 + p.text.length <= maxChars) {
        gLast = p.lastSpokenIdx;
        gText = formatSpokenRange(gFirst, gLast);
      } else {
        segChunks.push({ firstSpokenIdx: gFirst, lastSpokenIdx: gLast, text: gText });
        gFirst = p.firstSpokenIdx;
        gLast = p.lastSpokenIdx;
        gText = p.text;
      }
    }
    if (gFirst >= 0) {
      segChunks.push({ firstSpokenIdx: gFirst, lastSpokenIdx: gLast, text: gText });
    }

    segChunks.forEach((sc, cIdx) => {
      chunks.push({
        segmentIndex: sIdx,
        segmentId: segments[sIdx].id,
        isLastChunkInSegment: cIdx === segChunks.length - 1,
        isLastChunkOverall: false,
        spokenText: sc.text,
        firstSpokenIdx: sc.firstSpokenIdx,
        lastSpokenIdx: sc.lastSpokenIdx,
      });
    });
  }

  if (chunks.length > 0) {
    chunks[chunks.length - 1].isLastChunkOverall = true;
  }

  return chunks;
}

export interface TrimAndCalibrateResult {
  pcm: Float32Array;
  durationSec: number;
  cutStartSec: number;
  calibratedNativeWords?: RawSpokenWordTiming[];
}

/**
 * 5ms Sibilant-Aware PCM Speech Trimmer & Native Timestamp Auto-Calibrator:
 * - Preserves quiet Bulgarian sibilants (/с/, /ш/, /ст/, /ф/, /х/) via zero-crossing rate + RMS.
 * - Calibrates MP3 encoder/decoder delay against native `WordBoundary`/ElevenLabs timestamps.
 * - Strips bloated TTS trailing dead silence (0.45s-1.5s) cleanly down to `lastWord.end + ~55ms`
 *   with smooth 10ms/22ms cosine fades so words never clip and videos finish crisply.
 */
export function trimAndCalibrateSpeechPcm(params: {
  pcm: Float32Array;
  sampleRate: number;
  nativeSpokenWords?: RawSpokenWordTiming[];
  leadPadSec?: number;
  tailPadSec?: number;
}): TrimAndCalibrateResult {
  const { pcm, sampleRate, nativeSpokenWords } = params;
  const sr = Math.max(8000, sampleRate || 24000);
  const totalDur = pcm.length / sr;
  const leadPadSec = params.leadPadSec ?? 0.025;
  const tailPadSec = params.tailPadSec ?? 0.055;

  if (pcm.length < sr * 0.08) {
    return {
      pcm: pcm.slice(),
      durationSec: totalDur,
      cutStartSec: 0,
      calibratedNativeWords: nativeSpokenWords ? nativeSpokenWords.map((w) => ({ ...w })) : undefined,
    };
  }

  const frameSec = 0.005;
  const frameSamples = Math.max(1, Math.floor(sr * frameSec));
  const nFrames = Math.max(1, Math.floor(pcm.length / frameSamples));
  const rms = new Float32Array(nFrames);
  const zcr = new Float32Array(nFrames);

  for (let f = 0; f < nFrames; f++) {
    const off = f * frameSamples;
    let sq = 0;
    let crossings = 0;
    let prev = pcm[off] || 0;
    for (let i = 0; i < frameSamples; i++) {
      const s = pcm[off + i] || 0;
      sq += s * s;
      if (i > 0 && ((s >= 0 && prev < 0) || (s < 0 && prev >= 0))) crossings++;
      prev = s;
    }
    rms[f] = Math.sqrt(sq / frameSamples);
    zcr[f] = crossings / frameSamples;
  }

  const sortedRms = Array.from(rms).sort((a, b) => a - b);
  const noiseFloor = sortedRms[Math.floor(nFrames * 0.1)] || 0;
  const p95 = Math.max(0.001, sortedRms[Math.floor(nFrames * 0.95)] || sortedRms[nFrames - 1] || 0.001);

  const voicedThresh = Math.max(noiseFloor * 2.8, p95 * 0.022);
  const sibilantThresh = Math.max(noiseFloor * 2.0, p95 * 0.007);
  const softTailThresh = Math.max(noiseFloor * 1.6, p95 * 0.005);

  const isFrameActive = (f: number) =>
    rms[f] >= voicedThresh || (zcr[f] >= 0.16 && rms[f] >= sibilantThresh);

  let firstF = 0;
  while (
    firstF < nFrames - 1 &&
    !(isFrameActive(firstF) && (isFrameActive(firstF + 1) || rms[firstF + 1] >= sibilantThresh))
  ) {
    firstF++;
  }
  if (firstF >= nFrames - 1) firstF = 0;
  for (let back = 0; back < 4 && firstF > 0; back++) {
    if (rms[firstF - 1] >= softTailThresh || (zcr[firstF - 1] >= 0.14 && rms[firstF - 1] >= noiseFloor * 1.5)) {
      firstF--;
    } else {
      break;
    }
  }

  let lastF = nFrames - 1;
  while (
    lastF > firstF &&
    !(isFrameActive(lastF) && (isFrameActive(lastF - 1) || rms[lastF - 1] >= sibilantThresh))
  ) {
    lastF--;
  }
  if (lastF <= firstF) lastF = nFrames - 1;
  for (let fwd = 0; fwd < 6 && lastF < nFrames - 1; fwd++) {
    if (rms[lastF + 1] >= softTailThresh || (zcr[lastF + 1] >= 0.15 && rms[lastF + 1] >= noiseFloor * 1.4)) {
      lastF++;
    } else {
      break;
    }
  }

  const acousticFirstOnsetSec = firstF * frameSec;
  const acousticLastOffsetSec = (lastF + 1) * frameSec;

  let cutStartSec: number;
  let cutEndSec: number;
  let calibratedWords: RawSpokenWordTiming[] | undefined;

  if (nativeSpokenWords && nativeSpokenWords.length > 0) {
    const rawShift = acousticFirstOnsetSec - nativeSpokenWords[0].start;
    const appliedShift = Math.abs(rawShift) <= 0.18 ? rawShift : 0;
    const shifted = nativeSpokenWords.map((w) => {
      const s = Math.max(0, w.start + appliedShift);
      const e = Math.max(s + 0.035, w.end + appliedShift);
      return { word: w.word, start: s, end: e };
    });

    cutStartSec = Math.max(0, Math.min(acousticFirstOnsetSec, shifted[0].start) - leadPadSec);
    const lastWordEnd = shifted[shifted.length - 1].end;
    cutEndSec = Math.min(
      totalDur,
      Math.max(
        cutStartSec + 0.12,
        Math.min(lastWordEnd + 0.16, Math.max(lastWordEnd + 0.045, acousticLastOffsetSec + tailPadSec)),
      ),
    );

    const trimmedDur = Math.max(0.08, cutEndSec - cutStartSec);
    calibratedWords = shifted.map((w) => {
      const s = Math.max(0, Math.min(trimmedDur - 0.035, w.start - cutStartSec));
      const e = Math.min(trimmedDur, Math.max(s + 0.035, w.end - cutStartSec));
      return {
        word: w.word,
        start: Number(s.toFixed(3)),
        end: Number(e.toFixed(3)),
      };
    });
  } else {
    cutStartSec = Math.max(0, acousticFirstOnsetSec - leadPadSec);
    cutEndSec = Math.min(totalDur, Math.max(cutStartSec + 0.12, acousticLastOffsetSec + tailPadSec));
  }

  const startSample = Math.max(0, Math.min(pcm.length - 1, Math.floor(cutStartSec * sr)));
  const endSample = Math.max(startSample + 1, Math.min(pcm.length, Math.ceil(cutEndSec * sr)));
  const sliced = pcm.slice(startSample, endSample);

  const fadeInSamples = Math.min(Math.floor(sr * 0.01), Math.floor(sliced.length * 0.15));
  for (let i = 0; i < fadeInSamples; i++) {
    sliced[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / Math.max(1, fadeInSamples));
  }
  const fadeOutSamples = Math.min(Math.floor(sr * 0.022), Math.floor(sliced.length * 0.2));
  for (let i = 0; i < fadeOutSamples; i++) {
    const idx = sliced.length - 1 - i;
    sliced[idx] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / Math.max(1, fadeOutSamples));
  }

  return {
    pcm: sliced,
    durationSec: sliced.length / sr,
    cutStartSec: Number((startSample / sr).toFixed(4)),
    calibratedNativeWords: calibratedWords,
  };
}

/**
 * Parses ElevenLabs `/with-timestamps` character-level alignment into word-level timings
 * (1:1 port of islamicreelsupdated/src/lib/tts.functions.ts `parseElevenLabsTimings`).
 */
export function parseElevenLabsCharacterAlignment(
  alignment: any,
  timeOffsetSec = 0,
): RawSpokenWordTiming[] {
  if (
    !alignment ||
    !Array.isArray(alignment.characters) ||
    !Array.isArray(alignment.character_start_times_seconds)
  ) {
    return [];
  }

  const chars: string[] = alignment.characters;
  const starts: number[] = alignment.character_start_times_seconds;
  const ends: number[] =
    alignment.character_end_times_seconds || alignment.character_start_times_seconds;

  const timings: RawSpokenWordTiming[] = [];
  let curWord = "";
  let curStart: number | null = null;
  let curEnd = 0;

  for (let i = 0; i < chars.length; i++) {
    const ch = String(chars[i] ?? "");
    const st = Number(starts[i] ?? 0);
    const en = Number(ends[i] ?? st + 0.04);

    if (/\s/.test(ch)) {
      if (curWord.length > 0 && curStart !== null) {
        const stripped = curWord
          .replace(/^[\s.,:;!?…\-—–'"„“”«»()]+|[\s.,:;!?…\-—–'"„“”«»()]+$/g, "")
          .trim();
        if (stripped.length > 0 && /[\p{L}\p{N}]/u.test(stripped)) {
          timings.push({
            word: curWord,
            start: Number(Math.max(0, curStart + timeOffsetSec).toFixed(3)),
            end: Number(Math.max(curStart + timeOffsetSec + 0.04, curEnd + timeOffsetSec).toFixed(3)),
          });
        }
      }
      curWord = "";
      curStart = null;
    } else {
      if (curStart === null) curStart = st;
      curEnd = Math.max(curStart + 0.02, en);
      curWord += ch;
    }
  }

  if (curWord.length > 0 && curStart !== null) {
    const stripped = curWord
      .replace(/^[\s.,:;!?…\-—–'"„“”«»()]+|[\s.,:;!?…\-—–'"„“”«»()]+$/g, "")
      .trim();
    if (stripped.length > 0 && /[\p{L}\p{N}]/u.test(stripped)) {
      timings.push({
        word: curWord,
        start: Number(Math.max(0, curStart + timeOffsetSec).toFixed(3)),
        end: Number(Math.max(curStart + timeOffsetSec + 0.04, curEnd + timeOffsetSec).toFixed(3)),
      });
    }
  }

  return timings;
}

/**
 * 2-Stage 5ms Sibilant-Aware Pause-Island DP + Monotonic Viterbi Forced Aligner:
 * Locks every spoken Bulgarian word to real speech/silence islands and consonant/sibilant onsets in PCM audio
 * for TTS engines that do not return word timestamps (e.g. Gemini Studio TTS Charon, Google Cloud TTS).
 */
export function alignAcousticPcmToSpokenTokens(
  pcmData: Float32Array,
  sampleRate: number,
  flatSpokenTokens: SpokenTokenEntry[],
): RawSpokenWordTiming[] {
  const W = flatSpokenTokens.length;
  const sr = Math.max(8000, sampleRate || 24000);
  const totalDur = pcmData.length / sr;
  if (W === 0) return [];
  if (totalDur <= 0.1 || pcmData.length < sr * 0.1) {
    const step = Math.max(0.15, totalDur / W);
    return flatSpokenTokens.map((tok, i) => ({
      word: tok.raw,
      start: Number((i * step).toFixed(3)),
      end: Number(((i + 1) * step).toFixed(3)),
    }));
  }

  // 5ms RMS + ZCR envelope (captures unvoiced Bulgarian sibilants /с/, /ш/, /щ/, /ф/)
  const frameSec = 0.005;
  const frameSamples = Math.max(1, Math.floor(sr * frameSec));
  const nFrames = Math.max(1, Math.floor(pcmData.length / frameSamples));
  const rms = new Float32Array(nFrames);
  const zcr = new Float32Array(nFrames);

  for (let f = 0; f < nFrames; f++) {
    const off = f * frameSamples;
    let sq = 0;
    let crossings = 0;
    let prev = pcmData[off] || 0;
    for (let i = 0; i < frameSamples; i++) {
      const s = pcmData[off + i] || 0;
      sq += s * s;
      if (i > 0 && ((s >= 0 && prev < 0) || (s < 0 && prev >= 0))) crossings++;
      prev = s;
    }
    rms[f] = Math.sqrt(sq / frameSamples);
    zcr[f] = crossings / frameSamples;
  }

  const sortedRms = Array.from(rms).sort((a, b) => a - b);
  const noiseFloor = sortedRms[Math.floor(nFrames * 0.1)] || 0;
  const p95 = Math.max(0.001, sortedRms[Math.floor(nFrames * 0.95)] || sortedRms[nFrames - 1] || 0.001);

  const voicedThresh = Math.max(noiseFloor * 2.8, p95 * 0.022);
  const sibilantThresh = Math.max(noiseFloor * 2.0, p95 * 0.007);
  const softTailThresh = Math.max(noiseFloor * 1.6, p95 * 0.005);

  const isActiveFrame = (f: number) =>
    rms[f] >= voicedThresh || (zcr[f] >= 0.16 && rms[f] >= sibilantThresh);

  const refineOnsetBack = (fIdx: number, minF: number) => {
    let cur = fIdx;
    const limit = Math.max(minF, fIdx - 12);
    while (
      cur > limit &&
      (rms[cur - 1] >= softTailThresh || (zcr[cur - 1] >= 0.14 && rms[cur - 1] >= noiseFloor * 1.5))
    ) {
      cur--;
    }
    return Math.max(minF, cur - 1);
  };

  let firstFrame = 0;
  while (
    firstFrame < nFrames - 1 &&
    !(isActiveFrame(firstFrame) && (isActiveFrame(firstFrame + 1) || rms[firstFrame + 1] >= sibilantThresh))
  ) {
    firstFrame++;
  }
  if (firstFrame >= nFrames - 1) firstFrame = 0;
  firstFrame = refineOnsetBack(firstFrame, 0);

  let lastFrame = nFrames - 1;
  while (
    lastFrame > firstFrame &&
    !(isActiveFrame(lastFrame) && (isActiveFrame(lastFrame - 1) || rms[lastFrame - 1] >= sibilantThresh))
  ) {
    lastFrame--;
  }
  if (lastFrame <= firstFrame) lastFrame = nFrames - 1;
  for (let fwd = 0; fwd < 6 && lastFrame < nFrames - 1; fwd++) {
    if (rms[lastFrame + 1] >= softTailThresh || (zcr[lastFrame + 1] >= 0.15 && rms[lastFrame + 1] >= noiseFloor * 1.4)) {
      lastFrame++;
    } else {
      break;
    }
  }

  // Positive log-energy onset flux (peaks at syllable/consonant releases)
  const logE = new Float32Array(nFrames);
  const onset = new Float32Array(nFrames);
  const eps = noiseFloor * 0.5 + 1e-5;
  for (let f = 0; f < nFrames; f++) {
    logE[f] = Math.log(rms[f] + eps);
    onset[f] = Math.max(0, logE[f] - logE[Math.max(0, f - 3)]);
  }

  // Cumulative compressed speech activity curve (silence pauses advance 0 phonetic progress)
  const speechEnergy = new Float64Array(nFrames + 1);
  for (let f = 0; f < nFrames; f++) {
    const active = isActiveFrame(f) || rms[f] >= softTailThresh;
    const normRms = Math.min(1.5, rms[f] / p95);
    const sibBoost = zcr[f] >= 0.16 && rms[f] >= sibilantThresh ? Math.min(0.5, normRms * 3.0) : 0;
    const val = active ? Math.pow(Math.max(normRms, sibBoost), 0.25) : 0;
    speechEnergy[f + 1] = speechEnergy[f] + val;
  }
  const totalSpeechE = Math.max(0.001, speechEnergy[lastFrame + 1] - speechEnergy[firstFrame]);

  // Detect interior silence islands >= 85ms inside [firstFrame, lastFrame]
  interface PauseIsland {
    startFrame: number;
    endFrame: number;
    durSec: number;
  }
  const pauses: PauseIsland[] = [];
  let fPtr = firstFrame + 8;
  while (fPtr <= lastFrame - 8) {
    if (!isActiveFrame(fPtr)) {
      const s = fPtr;
      while (fPtr <= lastFrame && !isActiveFrame(fPtr)) fPtr++;
      const dur = (fPtr - s) * frameSec;
      if (dur >= 0.085 && fPtr <= lastFrame - 5) {
        const refinedEnd = refineOnsetBack(fPtr, s + 3);
        pauses.push({ startFrame: s, endFrame: refinedEnd, durSec: dur });
      }
    } else {
      fPtr++;
    }
  }

  const cumPhon = new Float64Array(W + 1);
  for (let i = 0; i < W; i++) cumPhon[i + 1] = cumPhon[i] + flatSpokenTokens[i].phonWeight;
  const totalPhon = cumPhon[W] || 1;

  const pauseSkipCost = (dur: number) => (dur >= 0.32 ? 5.0 : dur >= 0.2 ? 1.8 : 0.6);

  const P = pauses.length;
  interface IslandSpan {
    wStart: number;
    wEnd: number;
    fStart: number;
    fEnd: number;
  }
  const islands: IslandSpan[] = [];

  if (P > 0 && W >= 2) {
    const INF = 1e9;
    const matchDp = Array.from({ length: P }, () => new Float64Array(W).fill(INF));
    const prevPauseArr = Array.from({ length: P }, () => new Int32Array(W).fill(-1));
    const prevWordArr = Array.from({ length: P }, () => new Int32Array(W).fill(0));

    const prefSkipCost = new Float64Array(P + 1);
    for (let p = 0; p < P; p++) prefSkipCost[p + 1] = prefSkipCost[p] + pauseSkipCost(pauses[p].durSec);

    for (let p = 0; p < P; p++) {
      const pFracE = (speechEnergy[pauses[p].startFrame] - speechEnergy[firstFrame]) / totalSpeechE;
      const centerW = Math.round(pFracE * W);
      const minW = Math.max(1, Math.min(W - 1, centerW - Math.max(24, Math.ceil(W * 0.35))));
      const maxW = Math.min(W - 1, Math.max(1, centerW + Math.max(24, Math.ceil(W * 0.35))));

      for (let w = minW; w <= maxW; w++) {
        const tok = flatSpokenTokens[w - 1];
        const pauseMatchBonus =
          tok.pausePrior >= 2
            ? pauses[p].durSec >= 0.38
              ? -1.4
              : -0.7
            : tok.pausePrior === 1
              ? pauses[p].durSec < 0.6
                ? -1.1
                : -0.4
              : pauses[p].durSec >= 0.32
                ? 1.8
                : 0.65;

        if (p <= 3) {
          let skippedStrong0 = 0;
          for (let k = 0; k < w - 1; k++) {
            if (flatSpokenTokens[k].pausePrior >= 2) skippedStrong0 += 1.5;
            else if (flatSpokenTokens[k].pausePrior === 1) skippedStrong0 += 0.35;
          }
          const wFrac = cumPhon[w] / totalPhon;
          const cost0 =
            prefSkipCost[p] +
            Math.abs(wFrac - pFracE) * 16.0 +
            pauseMatchBonus +
            skippedStrong0;
          if (cost0 < matchDp[p][w]) {
            matchDp[p][w] = cost0;
            prevPauseArr[p][w] = -1;
            prevWordArr[p][w] = 0;
          }
        }

        const minPrevP = Math.max(0, p - 4);
        for (let prevP = p - 1; prevP >= minPrevP; prevP--) {
          const skipBetweenCost = prefSkipCost[p] - prefSkipCost[prevP + 1];
          const prevEndE =
            (speechEnergy[pauses[prevP].endFrame] - speechEnergy[firstFrame]) / totalSpeechE;
          const dAudioE = Math.max(0.005, pFracE - prevEndE);

          for (let pw = 1; pw < w; pw++) {
            const base = matchDp[prevP][pw];
            if (base >= INF / 2) continue;

            const dPhon = (cumPhon[w] - cumPhon[pw]) / totalPhon;
            let skippedStrong = 0;
            for (let k = pw; k < w - 1; k++) {
              if (flatSpokenTokens[k].pausePrior >= 2) skippedStrong += 1.5;
              else if (flatSpokenTokens[k].pausePrior === 1) skippedStrong += 0.35;
            }

            const spanDiff = Math.abs(dPhon - dAudioE) * 16.0;
            const globalDiff = Math.abs(cumPhon[w] / totalPhon - pFracE) * 4.0;
            const candCost =
              base + skipBetweenCost + spanDiff + globalDiff + pauseMatchBonus + skippedStrong;

            if (candCost < matchDp[p][w]) {
              matchDp[p][w] = candCost;
              prevPauseArr[p][w] = prevP;
              prevWordArr[p][w] = pw;
            }
          }
        }
      }
    }

    let bestEndP = -1;
    let bestEndW = -1;
    let bestTotalCost = prefSkipCost[P] + 8.0;
    for (let p = Math.max(0, P - 4); p < P; p++) {
      const tailSkip = prefSkipCost[P] - prefSkipCost[p + 1];
      const lastEndE = (speechEnergy[pauses[p].endFrame] - speechEnergy[firstFrame]) / totalSpeechE;
      const remAudioE = Math.max(0.005, 1.0 - lastEndE);

      for (let w = 1; w < W; w++) {
        if (matchDp[p][w] >= INF / 2) continue;
        const remPhon = (totalPhon - cumPhon[w]) / totalPhon;
        let skippedStrong = 0;
        for (let k = w; k < W - 1; k++) {
          if (flatSpokenTokens[k].pausePrior >= 2) skippedStrong += 1.5;
        }
        const tailCost = matchDp[p][w] + tailSkip + Math.abs(remPhon - remAudioE) * 16.0 + skippedStrong;
        if (tailCost < bestTotalCost) {
          bestTotalCost = tailCost;
          bestEndP = p;
          bestEndW = w;
        }
      }
    }

    if (bestEndP >= 0 && bestEndW > 0) {
      const matchedPairs: Array<{ pIdx: number; wBound: number }> = [];
      let cp = bestEndP;
      let cw = bestEndW;
      while (cp >= 0 && cw > 0) {
        matchedPairs.push({ pIdx: cp, wBound: cw });
        const np = prevPauseArr[cp][cw];
        const nw = prevWordArr[cp][cw];
        cp = np;
        cw = nw;
      }
      matchedPairs.reverse();

      let prevWord = 0;
      let prevFrame = firstFrame;
      for (const mp of matchedPairs) {
        islands.push({
          wStart: prevWord,
          wEnd: mp.wBound,
          fStart: prevFrame,
          fEnd: pauses[mp.pIdx].startFrame,
        });
        prevWord = mp.wBound;
        prevFrame = pauses[mp.pIdx].endFrame;
      }
      islands.push({
        wStart: prevWord,
        wEnd: W,
        fStart: prevFrame,
        fEnd: lastFrame + 1,
      });
    } else {
      islands.push({ wStart: 0, wEnd: W, fStart: firstFrame, fEnd: lastFrame + 1 });
    }
  } else {
    islands.push({ wStart: 0, wEnd: W, fStart: firstFrame, fEnd: lastFrame + 1 });
  }

  // Stage 2: Sub-island Monotonic Viterbi DP over 5ms dip + onset boundaries
  const boundaryCost = new Float32Array(nFrames + 1);
  for (let f = 0; f < nFrames; f++) {
    const dipNorm = Math.min(1.2, rms[f] / p95);
    // Penalize splitting inside an ongoing sibilant fricative, but never at a sibilant word onset
    const midSibilantPenalty =
      f > 0 && zcr[f - 1] >= 0.2 && zcr[f] >= 0.2 && rms[f - 1] >= sibilantThresh && rms[f] >= sibilantThresh
        ? 0.22
        : 0;
    const onsetReward = Math.min(0.45, onset[Math.min(nFrames - 1, f + 1)] * 0.22);
    boundaryCost[f] = dipNorm * 0.72 - onsetReward + midSibilantPenalty;
  }

  const out: RawSpokenWordTiming[] = [];
  for (const isl of islands) {
    const count = isl.wEnd - isl.wStart;
    if (count <= 0) continue;

    if (count === 1 || isl.fEnd - isl.fStart <= count * 4) {
      const span = Math.max(count, isl.fEnd - isl.fStart);
      const subPhon = new Float64Array(count + 1);
      for (let i = 0; i < count; i++) subPhon[i + 1] = subPhon[i] + flatSpokenTokens[isl.wStart + i].phonWeight;
      const tot = subPhon[count] || 1;
      for (let i = 0; i < count; i++) {
        const st = (isl.fStart + (subPhon[i] / tot) * span) * frameSec;
        const en = Math.max(st + 0.04, (isl.fStart + (subPhon[i + 1] / tot) * span) * frameSec);
        out.push({
          word: flatSpokenTokens[isl.wStart + i].raw,
          start: Number(st.toFixed(3)),
          end: Number(en.toFixed(3)),
        });
      }
      continue;
    }

    const totalIslFrames = isl.fEnd - isl.fStart;
    const minWordFrames = Math.max(4, Math.min(9, Math.floor(totalIslFrames / Math.max(1, count * 1.35))));

    const islWeights = new Float64Array(count);
    const subPhon = new Float64Array(count + 1);
    for (let i = 0; i < count; i++) {
      const tok = flatSpokenTokens[isl.wStart + i];
      const finalLen = tok.pausePrior >= 2 ? 0.25 : tok.pausePrior === 1 ? 0.12 : 0;
      const wVal = tok.phonWeight + finalLen;
      islWeights[i] = wVal;
      subPhon[i + 1] = subPhon[i] + wVal;
    }
    const subTot = subPhon[count] || 1;
    const e0 = speechEnergy[isl.fStart];
    const eSpan = Math.max(0.001, speechEnergy[isl.fEnd] - e0);

    const expectedF = new Int32Array(count + 1);
    expectedF[0] = isl.fStart;
    expectedF[count] = isl.fEnd;
    for (let k = 1; k < count; k++) {
      const targetE = e0 + (subPhon[k] / subTot) * eSpan;
      const lo = Math.max(isl.fStart + k * minWordFrames, expectedF[k - 1] + minWordFrames);
      const hi = Math.max(lo, isl.fEnd - (count - k) * minWordFrames);
      let found = lo;
      for (let fIdx = lo; fIdx <= hi; fIdx++) {
        found = fIdx;
        if (speechEnergy[fIdx] >= targetE) break;
      }
      expectedF[k] = found;
    }

    const winRadius = 56; // ±280ms search band around phonetic expectation
    const winLo = new Int32Array(count);
    const winHi = new Int32Array(count);
    for (let k = 1; k < count; k++) {
      const absLo = isl.fStart + k * minWordFrames;
      const absHi = Math.max(absLo, isl.fEnd - (count - k) * minWordFrames);
      winLo[k] = Math.max(absLo, Math.min(absHi, expectedF[k] - winRadius));
      winHi[k] = Math.max(winLo[k], Math.min(absHi, expectedF[k] + winRadius));
    }

    const INF = 1e9;
    const dpRows: Float64Array[] = new Array(count);
    const backRows: Int32Array[] = new Array(count);

    for (let k = 1; k < count; k++) {
      const len = winHi[k] - winLo[k] + 1;
      const dpRow = new Float64Array(len).fill(INF);
      const backRow = new Int32Array(len).fill(isl.fStart);
      const wordTargetFrac = Math.max(0.012, islWeights[k - 1] / subTot);
      const expectedSpanFrames = wordTargetFrac * totalIslFrames;
      const maxSpanFrames = Math.max(90, Math.round(expectedSpanFrames * 2.8));

      if (k === 1) {
        for (let idx = 0; idx < len; idx++) {
          const f = winLo[1] + idx;
          const eFrac = Math.max(0.002, (speechEnergy[f] - e0) / eSpan);
          const ratio = Math.max(0.25, Math.min(4.0, eFrac / wordTargetFrac));
          const durCost = Math.pow(Math.log(ratio), 2) * 1.8;
          const anchorCost = Math.abs(f - expectedF[1]) * 0.008;
          dpRow[idx] = boundaryCost[f] + durCost + anchorCost;
          backRow[idx] = isl.fStart;
        }
      } else {
        const prevLo = winLo[k - 1];
        const prevHi = winHi[k - 1];
        const prevDp = dpRows[k - 1];

        for (let idx = 0; idx < len; idx++) {
          const f = winLo[k] + idx;
          const pMin = Math.max(prevLo, f - maxSpanFrames);
          const pMax = Math.min(prevHi, f - minWordFrames);
          let bestCost = INF;
          let bestPrev = Math.min(prevHi, Math.max(prevLo, Math.min(f - 1, expectedF[k - 1])));

          for (let pf = pMin; pf <= pMax; pf++) {
            const base = prevDp[pf - prevLo];
            if (base >= INF / 2) continue;
            const eFrac = Math.max(0.002, (speechEnergy[f] - speechEnergy[pf]) / eSpan);
            const ratio = Math.max(0.25, Math.min(4.0, eFrac / wordTargetFrac));
            const durCost = Math.pow(Math.log(ratio), 2) * 1.8;
            if (base + durCost < bestCost) {
              bestCost = base + durCost;
              bestPrev = pf;
            }
          }

          if (bestCost >= INF / 2) {
            // Fallback across any strictly earlier monotonic predecessor so timings never jump backwards
            const relaxHi = Math.min(prevHi, Math.max(prevLo, f - 1));
            for (let pf = prevLo; pf <= relaxHi; pf++) {
              const base = prevDp[pf - prevLo];
              if (base >= INF / 2) continue;
              const penalty = 12 + Math.abs(pf - expectedF[k - 1]) * 0.05;
              if (base + penalty < bestCost) {
                bestCost = base + penalty;
                bestPrev = pf;
              }
            }
            if (bestCost >= INF / 2) {
              bestPrev = Math.min(prevHi, Math.max(prevLo, Math.min(f, expectedF[k - 1])));
              bestCost = 100 + Math.abs(bestPrev - expectedF[k - 1]) * 0.1;
            }
          }

          const anchorCost = Math.abs(f - expectedF[k]) * 0.008;
          dpRow[idx] = bestCost + boundaryCost[f] + anchorCost;
          backRow[idx] = bestPrev;
        }
      }

      dpRows[k] = dpRow;
      backRows[k] = backRow;
    }

    // Choose optimal final boundary taking the last word's share into account
    const lastK = count - 1;
    const lastTargetFrac = Math.max(0.012, islWeights[lastK] / subTot);
    const lastDp = dpRows[lastK];
    let bestLastF = expectedF[lastK];
    let bestFinalScore = INF;
    for (let idx = 0; idx < lastDp.length; idx++) {
      const f = winLo[lastK] + idx;
      const eFrac = Math.max(0.002, (speechEnergy[isl.fEnd] - speechEnergy[f]) / eSpan);
      const ratio = Math.max(0.25, Math.min(4.0, eFrac / lastTargetFrac));
      const tailCost = lastDp[idx] + Math.pow(Math.log(ratio), 2) * 1.8;
      if (tailCost < bestFinalScore) {
        bestFinalScore = tailCost;
        bestLastF = f;
      }
    }

    const wordFrames = new Array<number>(count + 1);
    wordFrames[0] = isl.fStart;
    wordFrames[count] = isl.fEnd;
    let curF = Math.max(isl.fStart, Math.min(isl.fEnd, bestLastF));
    for (let k = lastK; k >= 1; k--) {
      wordFrames[k] = curF;
      const idx = Math.max(0, Math.min(backRows[k].length - 1, curF - winLo[k]));
      curF = Math.max(isl.fStart, Math.min(curF, backRows[k][idx]));
    }
    for (let k = 1; k <= count; k++) {
      if (wordFrames[k] < wordFrames[k - 1]) {
        wordFrames[k] = wordFrames[k - 1];
      }
    }

    for (let i = 0; i < count; i++) {
      const st = wordFrames[i] * frameSec;
      const en = Math.max(st + 0.04, wordFrames[i + 1] * frameSec);
      out.push({
        word: flatSpokenTokens[isl.wStart + i].raw,
        start: Number(st.toFixed(3)),
        end: Number(en.toFixed(3)),
      });
    }
  }

  // Enforce non-overlapping monotonicity across acoustic islands
  for (let i = 0; i < out.length; i++) {
    const st = Math.max(0, i > 0 ? Math.max(out[i].start, out[i - 1].end) : out[i].start);
    const maxEn = i + 1 < out.length && out[i + 1].start > st + 0.01 ? out[i + 1].start : out[i].end;
    const en = Math.max(st + 0.01, maxEn);
    out[i].start = Number(st.toFixed(3));
    out[i].end = Number(en.toFixed(3));
  }

  return out;
}

function foldBulgarianPhonetic(s: string): string {
  return String(s || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "")
    .replace(/щ/g, "шт")
    .replace(/й/g, "и")
    .replace(/ь/g, "")
    .replace(/(.)\1+/g, "$1");
}

function editSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  const maxLen = Math.max(la, lb);
  if (maxLen === 0) return 1;
  const dp = new Int32Array(lb + 1);
  for (let j = 0; j <= lb; j++) dp[j] = j;
  for (let i = 1; i <= la; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= lb; j++) {
      const tmp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
      }
      prev = tmp;
    }
  }
  return Math.max(0, 1 - dp[lb] / maxLen);
}

function bigramSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return a[0] === b[0] ? 0.85 : 0;
  const mapA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    mapA.set(bg, (mapA.get(bg) || 0) + 1);
  }
  let hits = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const cnt = mapA.get(bg) || 0;
    if (cnt > 0) {
      hits++;
      mapA.set(bg, cnt - 1);
    }
  }
  return (2 * hits) / (a.length + b.length - 2);
}

function lexicalSimilarity(a: string, b: string): number {
  return Math.max(editSimilarity(a, b), bigramSimilarity(a, b));
}

function sanitizeMonotonicSpokenTimings(
  items: RawSpokenWordTiming[],
  totalAudioDurSec: number,
): RawSpokenWordTiming[] {
  const n = items.length;
  if (n === 0) return items;
  const safeDur = Math.max(0.05, Number.isFinite(totalAudioDurSec) ? totalAudioDurSec : 1);
  const minWordDur = Math.min(0.012, safeDur / Math.max(2, n * 2));
  let prevEnd = 0;
  for (let i = 0; i < n; i++) {
    const maxStartForRemaining = Math.max(0, safeDur - (n - i) * minWordDur);
    let st = Number.isFinite(items[i].start) ? items[i].start : prevEnd;
    st = Math.max(prevEnd, Math.min(maxStartForRemaining, st));
    const nextRawStart =
      i + 1 < n && Number.isFinite(items[i + 1].start) && items[i + 1].start > st + minWordDur
        ? items[i + 1].start
        : safeDur;
    const maxEndForRemaining = Math.max(st + minWordDur, safeDur - (n - 1 - i) * minWordDur);
    let en = Number.isFinite(items[i].end) ? items[i].end : st + minWordDur;
    en = Math.max(st + minWordDur, Math.min(maxEndForRemaining, Math.min(nextRawStart, en)));
    items[i].start = Number(st.toFixed(3));
    items[i].end = Number(Math.max(items[i].start, en).toFixed(3));
    prevEnd = items[i].end;
  }
  return items;
}

/**
 * Aligns native spoken word timestamps from ElevenLabs or EdgeTTS (`WordBoundary`)
 * onto `expectedTokens` (`displayMap.flatSpokenTokens`) via monotonic Cyrillic DP,
 * so multi-part/hyphenated splits never cause 1-word drift.
 */
export function alignExternalSpokenTimingsToExpected(
  externalTimings: RawSpokenWordTiming[],
  expectedTokens: SpokenTokenEntry[],
  totalAudioDurSec: number,
): RawSpokenWordTiming[] {
  const M = expectedTokens.length;
  const N = externalTimings.length;
  const safeTotalDur = Math.max(0.05, Number.isFinite(totalAudioDurSec) ? totalAudioDurSec : 1);
  if (M === 0) return [];
  if (N === 0) {
    const step = safeTotalDur / M;
    return sanitizeMonotonicSpokenTimings(
      expectedTokens.map((t, i) => ({
        word: t.raw,
        start: Number((i * step).toFixed(3)),
        end: Number(((i + 1) * step).toFixed(3)),
      })),
      safeTotalDur,
    );
  }

  // Exact count & high lexical match fast path (typical for EdgeTTS & ElevenLabs)
  if (M === N) {
    let mismatches = 0;
    for (let i = 0; i < M; i++) {
      const a = foldBulgarianPhonetic(expectedTokens[i].clean);
      const b = foldBulgarianPhonetic(externalTimings[i].word);
      if (a !== b && lexicalSimilarity(a, b) < 0.55) mismatches++;
    }
    if (mismatches <= Math.max(2, Math.floor(M * 0.15))) {
      return sanitizeMonotonicSpokenTimings(
        expectedTokens.map((t, i) => ({
          word: t.raw,
          start: Math.max(0, externalTimings[i].start),
          end: Math.min(
            safeTotalDur,
            Math.max(externalTimings[i].start + 0.02, externalTimings[i].end),
          ),
        })),
        safeTotalDur,
      );
    }
  }

  const expFolds = expectedTokens.map((t) => foldBulgarianPhonetic(t.clean));
  const extFolds = externalTimings.map((t) => foldBulgarianPhonetic(t.word));

  const INF = 1e8;
  const stride = N + 1;
  const dp = new Float64Array((M + 1) * stride).fill(INF);
  const backI = new Int32Array((M + 1) * stride).fill(-1);
  const backJ = new Int32Array((M + 1) * stride).fill(-1);

  dp[0] = 0;
  for (let j = 0; j < N; j++) {
    if (dp[j] + 1.1 < dp[j + 1]) {
      dp[j + 1] = dp[j] + 1.1;
      backI[j + 1] = 0;
      backJ[j + 1] = j;
    }
  }

  const MAX_SPAN = 4;
  for (let i = 0; i < M; i++) {
    const rowBase = i * stride;
    const nextRowBase = (i + 1) * stride;
    const targetFold = expFolds[i];

    for (let j = 0; j <= N; j++) {
      const curCost = dp[rowBase + j];
      if (curCost >= INF / 2) continue;

      if (j < N) {
        const cand = curCost + 1.1;
        if (cand < dp[rowBase + j + 1]) {
          dp[rowBase + j + 1] = cand;
          backI[rowBase + j + 1] = i;
          backJ[rowBase + j + 1] = j;
        }
      }

      {
        const cand = curCost + 1.25;
        if (cand < dp[nextRowBase + j]) {
          dp[nextRowBase + j] = cand;
          backI[nextRowBase + j] = i;
          backJ[nextRowBase + j] = j;
        }
      }

      let concatExt = "";
      const maxK = Math.min(MAX_SPAN, N - j);
      for (let k = 1; k <= maxK; k++) {
        concatExt += extFolds[j + k - 1];
        if (k > 1 && concatExt.length > targetFold.length + 5) break;

        let penalty = INF;
        if (concatExt === targetFold) {
          penalty = (k - 1) * 0.005;
        } else {
          const sim = lexicalSimilarity(concatExt, targetFold);
          if (sim >= 0.58) {
            penalty = (1 - sim) * 0.8 + (k - 1) * 0.015;
          } else if (k === 1) {
            penalty = 1.05;
          }
        }

        if (penalty < INF) {
          const destIdx = nextRowBase + j + k;
          if (curCost + penalty < dp[destIdx]) {
            dp[destIdx] = curCost + penalty;
            backI[destIdx] = i;
            backJ[destIdx] = j;
          }
        }
      }
    }

    for (let j = 0; j < N; j++) {
      const c = dp[nextRowBase + j];
      if (c >= INF / 2) continue;
      if (c + 1.1 < dp[nextRowBase + j + 1]) {
        dp[nextRowBase + j + 1] = c + 1.1;
        backI[nextRowBase + j + 1] = i + 1;
        backJ[nextRowBase + j + 1] = j;
      }
    }
  }

  const matched: Array<{ sStart: number; sEnd: number } | null> = new Array(M).fill(null);
  let ci = M;
  let cj = N;
  while (ci > 0 || cj > 0) {
    const idx = ci * stride + cj;
    const pi = backI[idx];
    const pj = backJ[idx];
    if (pi < 0 || pj < 0) break;
    if (pi === ci - 1 && cj > pj) {
      matched[pi] = { sStart: pj, sEnd: cj - 1 };
    }
    ci = pi;
    cj = pj;
  }

  const out: RawSpokenWordTiming[] = new Array(M);
  for (let i = 0; i < M; i++) {
    const sp = matched[i];
    if (sp) {
      out[i] = {
        word: expectedTokens[i].raw,
        start: Number(Math.max(0, externalTimings[sp.sStart].start).toFixed(3)),
        end: Number(
          Math.min(
            safeTotalDur,
            Math.max(externalTimings[sp.sStart].start + 0.02, externalTimings[sp.sEnd].end),
          ).toFixed(3),
        ),
      };
    } else {
      out[i] = { word: expectedTokens[i].raw, start: -1, end: -1 };
    }
  }

  // Smoothly interpolate any rare missing expected tokens without crossing nextStart
  let ptr = 0;
  while (ptr < M) {
    if (out[ptr].start >= 0) {
      ptr++;
      continue;
    }
    let gEnd = ptr;
    while (gEnd < M && out[gEnd].start < 0) gEnd++;
    const gapN = gEnd - ptr;
    const prevEnd = ptr > 0 ? out[ptr - 1].end : Math.max(0, externalTimings[0]?.start ?? 0);
    const nextStart =
      gEnd < M
        ? Math.max(prevEnd + 0.01 * gapN, out[gEnd].start)
        : Math.min(
            safeTotalDur,
            Math.max(prevEnd + gapN * 0.08, externalTimings[N - 1]?.end ?? safeTotalDur),
          );
    const avail = Math.max(0.01 * gapN, nextStart - prevEnd);
    const step = avail / gapN;
    for (let g = 0; g < gapN; g++) {
      const s = prevEnd + g * step;
      const e = Math.min(safeTotalDur, prevEnd + (g + 1) * step);
      out[ptr + g].start = Number(s.toFixed(3));
      out[ptr + g].end = Number(Math.max(s + 0.008, e).toFixed(3));
    }
    ptr = gEnd;
  }

  return sanitizeMonotonicSpokenTimings(out, safeTotalDur);
}

/**
 * Projects spoken-word timings (whether from native neural timestamps or our acoustic PCM aligner)
 * back onto original visible display tokens (`"49 900"`, `"€,"`, `"2024"`, `"к.с.,"`) and computes
 * pause-centered Exterior <-> Interior segment boundaries.
 */
export function projectSpokenTimingsToDisplaySegments(params: {
  segments: ScriptSegment[];
  displayMap: DisplayToSpokenMap;
  spokenTimings: RawSpokenWordTiming[];
  isExternalNative?: boolean;
  totalAudioDurSec: number;
}): { timedSegments: ScriptSegment[]; wordTimings: WordTiming[] } {
  const { segments, displayMap, spokenTimings, isExternalNative, totalAudioDurSec } = params;
  const safeDur = Math.max(0.5, totalAudioDurSec);

  const alignedSpoken = isExternalNative
    ? alignExternalSpokenTimingsToExpected(
        spokenTimings,
        displayMap.flatSpokenTokens,
        safeDur,
      )
    : spokenTimings.length === displayMap.flatSpokenTokens.length
      ? spokenTimings
      : alignExternalSpokenTimingsToExpected(
          spokenTimings,
          displayMap.flatSpokenTokens,
          safeDur,
        );

  const wordTimings: WordTiming[] = [];
  let prevWordEnd = 0;

  for (const disp of displayMap.displayTokens) {
    const firstSp = alignedSpoken[disp.firstSpokenIdx];
    const lastSp = alignedSpoken[disp.lastSpokenIdx];
    let st = firstSp ? firstSp.start : prevWordEnd;
    let en = lastSp ? lastSp.end : st + 0.2;

    if (st < prevWordEnd) st = prevWordEnd;
    if (st >= safeDur - 0.04) {
      st = Math.max(prevWordEnd, Math.min(safeDur - 0.02, Math.max(0, safeDur - 0.16)));
    }
    if (st > safeDur) st = safeDur;
    if (en <= st + 0.015) en = Math.min(safeDur, st + 0.03);
    if (en > safeDur) en = safeDur;
    if (en < st) en = st;

    prevWordEnd = en;
    wordTimings.push({
      word: disp.displayWord,
      start: Number(st.toFixed(3)),
      end: Number(en.toFixed(3)),
      zone: disp.zone,
      segmentId: disp.segmentId,
    });
  }

  // Group word timings per segment and split segment boundaries cleanly at pause midpoints
  const timedSegments: ScriptSegment[] = segments.map((seg, idx) => ({
    ...seg,
    order: idx,
  }));

  const segFirstWord = new Map<string, WordTiming>();
  const segLastWord = new Map<string, WordTiming>();
  for (const w of wordTimings) {
    if (!segFirstWord.has(w.segmentId)) segFirstWord.set(w.segmentId, w);
    segLastWord.set(w.segmentId, w);
  }

  const segStarts: number[] = new Array(segments.length).fill(0);
  for (let i = 1; i < segments.length; i++) {
    const prevLast = segLastWord.get(segments[i - 1].id);
    const curFirst = segFirstWord.get(segments[i].id);
    if (prevLast && curFirst) {
      segStarts[i] = Number(((prevLast.end + curFirst.start) / 2).toFixed(3));
    } else if (curFirst) {
      segStarts[i] = curFirst.start;
    } else {
      segStarts[i] = Number(((i / segments.length) * safeDur).toFixed(3));
    }
    if (segStarts[i] < segStarts[i - 1] + 0.25) {
      segStarts[i] = Number(Math.min(safeDur - 0.25, segStarts[i - 1] + 0.25).toFixed(3));
    }
  }

  for (let i = 0; i < timedSegments.length; i++) {
    const startSec = segStarts[i];
    const endSec = i < timedSegments.length - 1 ? segStarts[i + 1] : Number(safeDur.toFixed(3));
    timedSegments[i].startSec = startSec;
    timedSegments[i].endSec = endSec;
    timedSegments[i].durationSec = Number(Math.max(0.25, endSec - startSec).toFixed(3));
  }

  return { timedSegments, wordTimings };
}

/**
 * Groups word timings into balanced 1-2 line karaoke phrases (`<= 4` words or `<= 28` chars),
 * breaking cleanly on punctuation/segment boundaries and smoothing micro-gaps (`<= 200ms`)
 * so karaoke highlights flow continuously within a clause without flickering.
 */
export function groupWordsIntoSubtitlePhrases(
  words: WordTiming[],
  maxWords = 4,
): SubtitlePhraseGroup[] {
  if (!Array.isArray(words) || words.length === 0) return [];

  const cloned = words.map((w) => ({ ...w }));
  const phrases: SubtitlePhraseGroup[] = [];
  let buf: WordTiming[] = [];

  for (let i = 0; i < cloned.length; i++) {
    const w = cloned[i];
    buf.push(w);
    const cleanText = w.word.replace(/\s*—$/g, "").trim();
    const endsPunct = /[.!?…,;:—–]$/.test(w.word.trim()) || /[.!?…,;:]$/.test(cleanText);
    const nextDiff = i + 1 < cloned.length && cloned[i + 1].segmentId !== w.segmentId;
    const chars = buf.reduce((s, x) => s + x.word.length, 0);

    if (buf.length >= maxWords || chars >= 28 || endsPunct || nextDiff) {
      for (let j = 0; j < buf.length - 1; j++) {
        const gap = buf[j + 1].start - buf[j].end;
        if (gap > 0 && gap <= 0.2) {
          buf[j].end = buf[j + 1].start;
        }
      }
      phrases.push({
        words: buf,
        startSec: buf[0].start,
        endSec: buf[buf.length - 1].end,
      });
      buf = [];
    }
  }

  if (buf.length > 0) {
    for (let j = 0; j < buf.length - 1; j++) {
      const gap = buf[j + 1].start - buf[j].end;
      if (gap > 0 && gap <= 0.2) {
        buf[j].end = buf[j + 1].start;
      }
    }
    phrases.push({
      words: buf,
      startSec: buf[0].start,
      endSec: buf[buf.length - 1].end,
    });
  }

  return phrases;
}

/**
 * Zero-lag, zero-flicker phrase & single-word selector:
 * - Hands off cleanly between contiguous phrases (`gap < 350ms`) on the exact same millisecond
 *   so the dark subtitle box never blinks out for 1-2 frames during breathing pauses.
 * - Never highlights two words at once, snapping on at `word.start - 16ms` (half a 30fps frame)
 *   and releasing cleanly within 45ms after the word ends.
 */
export function selectActiveSubtitlePhraseAndWord(
  phrases: SubtitlePhraseGroup[],
  t: number,
): { phrase: SubtitlePhraseGroup; activeWordIndex: number } | null {
  if (!phrases || phrases.length === 0) return null;

  const LEAD = 0.016;
  let activePhraseIdx = -1;
  for (let i = 0; i < phrases.length; i++) {
    const p = phrases[i];
    const prevEnd = i > 0 ? phrases[i - 1].endSec : -1;
    const nextStart = i + 1 < phrases.length ? phrases[i + 1].startSec : Number.POSITIVE_INFINITY;
    const gapFromPrev = i > 0 ? p.startSec - prevEnd : 1;
    const gapToNext = i + 1 < phrases.length ? nextStart - p.endSec : 1;

    const minStart =
      i === 0
        ? Math.max(0, p.startSec - 0.03)
        : gapFromPrev < 0.35
          ? p.startSec - LEAD
          : Math.max(prevEnd + 0.02, p.startSec - 0.03);

    const maxEnd =
      i + 1 < phrases.length && gapToNext < 0.35
        ? nextStart - LEAD
        : Math.min(p.endSec + 0.14, nextStart - 0.02);

    if (t >= minStart && t < maxEnd) {
      activePhraseIdx = i;
    }
  }

  if (activePhraseIdx === -1) return null;
  const phrase = phrases[activePhraseIdx];

  let candidateIdx = -1;
  for (let k = 0; k < phrase.words.length; k++) {
    if (t >= phrase.words[k].start - LEAD) {
      candidateIdx = k;
    } else {
      break;
    }
  }

  if (candidateIdx === -1) {
    return { phrase, activeWordIndex: -1 };
  }

  const cw = phrase.words[candidateIdx];
  const nextWord = candidateIdx + 1 < phrase.words.length ? phrase.words[candidateIdx + 1] : null;
  const contiguousNext = nextWord && nextWord.start - cw.end <= 0.14;

  const activeWordIndex =
    t <= cw.end + 0.045 || (contiguousNext && t < nextWord!.start - LEAD) ? candidateIdx : -1;

  return { phrase, activeWordIndex };
}
