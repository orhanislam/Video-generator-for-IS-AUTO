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
  const lower = cleanWord.toLowerCase();
  if (!lower) return 0.5;
  if (BG_CLITICS.has(lower)) {
    return 0.28 + lower.length * 0.22;
  }
  const vowels = (lower.match(/[аеиоуъюя]/gu) || []).length;
  const consonants = Math.max(0, lower.length - vowels);
  return 0.16 + Math.max(1, vowels) * 0.76 + consonants * 0.23;
}

function splitCleanDisplayTokens(text: string): string[] {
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

    // Merge space-separated 3-digit thousand groups ("49" + "900" -> "49 900", "30" + "000" -> "30 000")
    // while keeping phone prefixes like "0899" separate
    if (/^[1-9]\d{0,2}$/.test(tok) && next && /^\d{3}([.,;:!?…]*)$/.test(next)) {
      let merged = `${tok} ${next}`;
      let step = 1;
      // Support 6+ digit grouped values like "1 250 000"
      if (
        !/[.,;:!?…]$/.test(next) &&
        raw[i + 2] &&
        /^\d{3}([.,;:!?…]*)$/.test(raw[i + 2])
      ) {
        merged = `${merged} ${raw[i + 2]}`;
        step = 2;
      }
      tokens.push(merged);
      i += step;
      continue;
    }

    tokens.push(tok);
  }

  return tokens;
}

function detectPausePrior(token: string, isLastInNonFinalSegment: boolean): 0 | 1 | 2 | 3 {
  if (isLastInNonFinalSegment) return 3;
  const trimmed = token.trim();
  if (/[—–\-]$/.test(trimmed)) return 1;
  if (/[.!?…]["”»)]*$/.test(trimmed)) return 2;
  if (/[,;:]["”»)]*$/.test(trimmed)) return 1;
  return 0;
}

function stripPunctTrailing(tok: string): { core: string; punct: string } {
  const m = tok.match(/^(.*?)([.,;:!?…\s—–\-"]*)$/);
  if (!m) return { core: tok, punct: "" };
  const trailing = m[2].replace(/\s*—\s*/g, "").trim();
  return { core: m[1], punct: trailing };
}

function expandDisplayTokenToSpoken(
  tok: string,
  prevTok: string | undefined,
  nextTok: string | undefined,
  nextNextTok: string | undefined,
): string {
  const cleanTok = tok.replace(/\s*—$/g, "").trim();
  const prevClean = prevTok ? prevTok.replace(/\s*—$/g, "").trim() : "";
  const nextClean = nextTok ? nextTok.replace(/\s*—$/g, "").trim() : "";
  const nextNextClean = nextNextTok ? nextNextTok.replace(/\s*—$/g, "").trim() : "";

  const { core, punct } = stripPunctTrailing(cleanTok);

  // 1. Phone numbers split across 3 tokens ("0899" "266" "666")
  if (
    /^08\d{2}$/.test(core) &&
    nextClean &&
    /^\d{3}$/.test(nextClean.replace(/[.,;:!?…]/g, "")) &&
    nextNextClean &&
    /^\d{3}[.,;:!?…]*$/.test(nextNextClean)
  ) {
    const tail = Number(core.slice(2));
    const p1 =
      tail >= 10
        ? `нула осем ${integerToBulgarianWords(tail, "neuter")}`
        : core
            .split("")
            .map((d) => integerToBulgarianWords(Number(d), "neuter"))
            .join(" ");
    return `${p1}${punct}`;
  }
  if (
    prevClean &&
    /^08\d{2}$/.test(prevClean) &&
    /^\d{3}$/.test(core) &&
    nextClean &&
    /^\d{3}[.,;:!?…]*$/.test(nextClean)
  ) {
    return `${integerToBulgarianWords(Number(core), "neuter")}${punct}`;
  }
  if (
    prevClean &&
    /^\d{3}$/.test(prevClean) &&
    /^\d{3}$/.test(core)
  ) {
    return `${integerToBulgarianWords(Number(core), "neuter")}${punct}`;
  }

  // 2. Context-aware numeric & percentage tokens
  const pctMatch = core.match(/^(\d{1,3})%$/);
  if (pctMatch) {
    const pctVal = Number(pctMatch[1]);
    return pctVal === 1
      ? `един процент${punct}`
      : `${integerToBulgarianWords(pctVal, "masculine")} процента${punct}`;
  }

  const collapsedNum = core.replace(/[\s\u00A0]/g, "");
  if (/^\d{1,7}$/.test(collapsedNum)) {
    const numVal = Number(collapsedNum);
    const nextNoPunct = nextClean.toLowerCase();
    if (/^%[.,;:!?…]*$/i.test(nextNoPunct)) {
      return `${integerToBulgarianWords(numVal, "masculine")}${punct}`;
    }
    if (/^(?:г\.?|година)[.,;:!?…]*$/i.test(nextNoPunct) && numVal >= 1980 && numVal <= 2039) {
      return `${yearToBulgarianFeminineOrdinal(numVal)}${punct}`;
    }
    if (/^(?:к\.?\s*с\.?|конски)[.,;:!?…]*$/i.test(nextNoPunct)) {
      return `${integerToBulgarianWords(numVal, "feminine")}${punct}`;
    }
    if (/^(?:км\.?|куб\.?\s*см\.?|кубика|лв\.?|лева)[.,;:!?…]*$/i.test(nextNoPunct)) {
      return `${integerToBulgarianWords(numVal, "masculine")}${punct}`;
    }
    if (/^(?:€|eur|евро)[.,;:!?…]*$/i.test(nextNoPunct)) {
      return `${integerToBulgarianWords(numVal, "neuter")}${punct}`;
    }
    // Check preceding "Audio" / model context or fallback integer words
    if (numVal === 360) {
      return `триста и шестдесет градуса${punct}`;
    }
    return `${integerToBulgarianWords(numVal, "neuter")}${punct}`;
  }

  // 3. Standalone Bulgarian automotive unit tokens
  if (/^%$/.test(core)) {
    const prevNum = Number(prevClean.replace(/[^\d]/g, ""));
    return prevNum === 1 ? `процент${punct}` : `процента${punct}`;
  }
  if (/^ддс$/iu.test(core)) return `Де Де Се${punct}`;
  if (/^(?:€|eur)$/i.test(core)) return `евро${punct}`;
  if (/^лв\.?$/i.test(core)) return `лева${punct}`;
  if (/^г\.?$/i.test(core) && prevClean && /^\d{4}$/.test(prevClean)) {
    return `година${punct}`;
  }
  if (/^к\.?\s*с\.?$/i.test(core)) return `конски сили${punct}`;
  if (/^куб\.?\s*см\.?$/i.test(core)) return `кубика${punct}`;
  if (/^км\.?$/i.test(core)) return `километра${punct}`;

  // 4. Context-aware multi-word automotive terms split across whitespace
  if (/сграда$/i.test(prevClean) && /^[BВБ]\s*\d+$/i.test(core)) {
    const d = Number(core.replace(/[^\d]/g, ""));
    return `Бе ${integerToBulgarianWords(d, "neuter")}${punct}`;
  }
  if (/^IS$/i.test(core) && nextClean && /^AUTO[.,;:!?…]*$/i.test(nextClean)) {
    return `И Ес`;
  }
  if (/^AUTO$/i.test(core) && prevClean && /^IS$/i.test(prevClean)) {
    return `Ауто${punct}`;
  }
  if (/^Side$/i.test(core) && nextClean && /^Ass(?:\.|ist)?[.,;:!?…]*$/i.test(nextClean)) {
    return `Сайд`;
  }
  if (/^Ass(?:\.|ist)?$/i.test(core) && prevClean && /^Side$/i.test(prevClean)) {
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
  if (/^M$/i.test(core) && nextClean && /^pack[.,;:!?…]*$/i.test(nextClean)) {
    return `Ем`;
  }
  if (/^pack$/i.test(core) && prevClean && /^M$/i.test(prevClean)) {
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
  return normalizeBulgarianCarTextForStudioTts(cleanTok);
}

/**
 * Builds an exact 1:N mapping from visible display words ("49 900", "2024", "к.с.,", "B6!")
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
      const pausePrior = detectPausePrior(dispWord, isLastTokInSeg && !isLastSegment);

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
 * 2-Stage Acoustic Pause-Island DP + Syllable-Valley Forced Aligner:
 * Locks every spoken Bulgarian word to real speech/silence islands and consonant onsets in PCM audio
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

  // 10ms RMS envelope
  const frameSec = 0.01;
  const frameSamples = Math.max(1, Math.floor(sr * frameSec));
  const nFrames = Math.max(1, Math.floor(pcmData.length / frameSamples));
  const rms = new Float32Array(nFrames);
  let peak = 0.001;

  for (let f = 0; f < nFrames; f++) {
    const off = f * frameSamples;
    let sq = 0;
    for (let i = 0; i < frameSamples; i++) {
      const s = pcmData[off + i] || 0;
      sq += s * s;
    }
    const r = Math.sqrt(sq / frameSamples);
    rms[f] = r;
    if (r > peak) peak = r;
  }

  const vowelThresh = peak * 0.032;
  const onsetThresh = peak * 0.006;

  const refineOnsetBack = (fIdx: number, minF: number) => {
    let cur = fIdx;
    const limit = Math.max(minF, fIdx - 9);
    while (cur > limit && rms[cur - 1] >= onsetThresh) cur--;
    return Math.max(minF, cur - 1);
  };

  let firstFrame = 0;
  while (firstFrame < nFrames - 1 && rms[firstFrame] < vowelThresh) firstFrame++;
  firstFrame = refineOnsetBack(firstFrame, 0);

  let lastFrame = nFrames - 1;
  while (lastFrame > firstFrame && rms[lastFrame] < vowelThresh) lastFrame--;

  // Cumulative compressed speech activity curve (pauses advance 0 phonetic progress)
  const speechEnergy = new Float64Array(nFrames + 1);
  for (let f = 0; f < nFrames; f++) {
    const active = rms[f] >= onsetThresh ? Math.pow(rms[f] / peak, 0.3) : 0;
    speechEnergy[f + 1] = speechEnergy[f] + active;
  }
  const totalSpeechE = Math.max(0.001, speechEnergy[lastFrame + 1] - speechEnergy[firstFrame]);

  // Detect interior silence islands >= 110ms inside [firstFrame, lastFrame]
  interface PauseIsland {
    startFrame: number;
    endFrame: number;
    durSec: number;
  }
  const pauses: PauseIsland[] = [];
  let fPtr = firstFrame + 5;
  while (fPtr <= lastFrame - 5) {
    if (rms[fPtr] < vowelThresh) {
      const s = fPtr;
      while (fPtr <= lastFrame && rms[fPtr] < vowelThresh) fPtr++;
      const dur = (fPtr - s) * frameSec;
      if (dur >= 0.11 && fPtr <= lastFrame - 3) {
        const refinedEnd = refineOnsetBack(fPtr, s + 2);
        pauses.push({ startFrame: s, endFrame: refinedEnd, durSec: dur });
      }
    } else {
      fPtr++;
    }
  }

  const cumPhon = new Float64Array(W + 1);
  for (let i = 0; i < W; i++) cumPhon[i + 1] = cumPhon[i] + flatSpokenTokens[i].phonWeight;
  const totalPhon = cumPhon[W] || 1;

  const pauseSkipCost = (dur: number) => (dur >= 0.34 ? 5.0 : dur >= 0.22 ? 1.8 : 0.65);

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

    // Cumulative skip cost of pauses 0..p-1
    const prefSkipCost = new Float64Array(P + 1);
    for (let p = 0; p < P; p++) prefSkipCost[p + 1] = prefSkipCost[p] + pauseSkipCost(pauses[p].durSec);

    for (let p = 0; p < P; p++) {
      const pFracE = (speechEnergy[pauses[p].startFrame] - speechEnergy[firstFrame]) / totalSpeechE;
      // Only consider word boundaries within reasonable window around pFracE unless W is small
      const centerW = Math.round(pFracE * W);
      const minW = Math.max(1, Math.min(W - 1, centerW - Math.max(24, Math.ceil(W * 0.35))));
      const maxW = Math.min(W - 1, Math.max(1, centerW + Math.max(24, Math.ceil(W * 0.35))));

      for (let w = minW; w <= maxW; w++) {
        const tok = flatSpokenTokens[w - 1];
        const pauseMatchBonus =
          tok.pausePrior >= 2
            ? pauses[p].durSec >= 0.42
              ? -1.4
              : -0.7
            : tok.pausePrior === 1
              ? pauses[p].durSec < 0.6
                ? -1.1
                : -0.4
              : pauses[p].durSec >= 0.35
                ? 1.8
                : 0.65;

        // Option A: skip pauses 0..p-1 and make `p` the first matched pause at word boundary `w`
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

        // Option B: transition from matched pause `prevP` (allowing up to 3 skipped pauses)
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

    // Find best final matched pause (allowing trailing short pauses to be skipped)
    let bestEndP = -1;
    let bestEndW = -1;
    let bestTotalCost = prefSkipCost[P] + 8.0; // baseline of skipping all pauses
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

  // Sub-island syllable-energy interpolation + ±70ms local RMS valley snapping
  const out: RawSpokenWordTiming[] = [];
  for (const isl of islands) {
    const count = isl.wEnd - isl.wStart;
    if (count <= 0) continue;

    const subPhon = new Float64Array(count + 1);
    for (let i = 0; i < count; i++) {
      subPhon[i + 1] = subPhon[i] + flatSpokenTokens[isl.wStart + i].phonWeight;
    }
    const subTot = subPhon[count] || 1;
    const e0 = speechEnergy[isl.fStart];
    const eSpan = Math.max(0.001, speechEnergy[isl.fEnd] - e0);

    const wordFrames: number[] = [isl.fStart];
    for (let k = 1; k < count; k++) {
      const targetE = e0 + (subPhon[k] / subTot) * eSpan;
      const lo = Math.min(isl.fEnd - 1, wordFrames[k - 1] + 2);
      const hi = Math.max(lo, isl.fEnd - (count - k) * 2);

      let expectedF = lo;
      for (let fIdx = lo; fIdx <= hi; fIdx++) {
        expectedF = fIdx;
        if (speechEnergy[fIdx] >= targetE) break;
      }

      const searchLo = Math.max(lo, expectedF - 7);
      const searchHi = Math.min(hi, expectedF + 7);
      let bestF = expectedF;
      let bestScore = 1e9;
      for (let cand = searchLo; cand <= searchHi; cand++) {
        const score = rms[cand] / peak + Math.abs(cand - expectedF) * 0.04;
        if (score < bestScore) {
          bestScore = score;
          bestF = cand;
        }
      }
      wordFrames.push(bestF);
    }
    wordFrames.push(Math.max(wordFrames[wordFrames.length - 1] + 2, isl.fEnd));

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
  if (M === 0) return [];
  if (N === 0) {
    const step = Math.max(0.15, totalAudioDurSec / M);
    return expectedTokens.map((t, i) => ({
      word: t.raw,
      start: Number((i * step).toFixed(3)),
      end: Number(((i + 1) * step).toFixed(3)),
    }));
  }

  // Exact count & high lexical match fast path (typical for EdgeTTS & ElevenLabs)
  if (M === N) {
    let mismatches = 0;
    for (let i = 0; i < M; i++) {
      const a = foldBulgarianPhonetic(expectedTokens[i].clean);
      const b = foldBulgarianPhonetic(externalTimings[i].word);
      if (a !== b && bigramSimilarity(a, b) < 0.55) mismatches++;
    }
    if (mismatches <= Math.max(2, Math.floor(M * 0.15))) {
      return expectedTokens.map((t, i) => ({
        word: t.raw,
        start: Number(Math.max(0, externalTimings[i].start).toFixed(3)),
        end: Number(Math.min(totalAudioDurSec, Math.max(externalTimings[i].start + 0.04, externalTimings[i].end)).toFixed(3)),
      }));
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
          const sim = bigramSimilarity(concatExt, targetFold);
          if (sim >= 0.6) {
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
            totalAudioDurSec,
            Math.max(externalTimings[sp.sStart].start + 0.04, externalTimings[sp.sEnd].end),
          ).toFixed(3),
        ),
      };
    } else {
      out[i] = { word: expectedTokens[i].raw, start: -1, end: -1 };
    }
  }

  // Smoothly interpolate any rare missing expected tokens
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
        ? out[gEnd].start
        : Math.min(totalAudioDurSec, Math.max(prevEnd + gapN * 0.22, externalTimings[N - 1]?.end ?? totalAudioDurSec));
    const avail = Math.max(0.08 * gapN, nextStart - prevEnd);
    const step = avail / gapN;
    for (let g = 0; g < gapN; g++) {
      const s = prevEnd + g * step;
      const e = Math.min(totalAudioDurSec, Math.max(s + 0.05, prevEnd + (g + 1) * step));
      out[ptr + g].start = Number(s.toFixed(3));
      out[ptr + g].end = Number(e.toFixed(3));
    }
    ptr = gEnd;
  }

  return out;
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
    if (st >= safeDur - 0.04) st = Math.max(0, safeDur - 0.16);
    if (en <= st + 0.04) en = st + 0.08;
    if (en > safeDur) en = safeDur;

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
 * Zero-lag phrase & single-word selector:
 * - Immediately advances to the next phrase at `nextPhrase.startSec - 0.015` (0ms overlap lag).
 * - Never highlights two words at once.
 * - Drops highlight cleanly during genuine speaker silence pauses (`> 220ms`).
 */
export function selectActiveSubtitlePhraseAndWord(
  phrases: SubtitlePhraseGroup[],
  t: number,
): { phrase: SubtitlePhraseGroup; activeWordIndex: number } | null {
  if (!phrases || phrases.length === 0) return null;

  let activePhraseIdx = -1;
  for (let i = 0; i < phrases.length; i++) {
    const p = phrases[i];
    const prevEnd = i > 0 ? phrases[i - 1].endSec : -1;
    const nextStart = i + 1 < phrases.length ? phrases[i + 1].startSec : Number.POSITIVE_INFINITY;

    const minStart =
      i === 0
        ? Math.max(0, p.startSec - 0.03)
        : p.startSec - prevEnd > 0.045
          ? Math.max(prevEnd + 0.01, p.startSec - 0.03)
          : p.startSec - 0.015;
    const maxEnd = Math.min(p.endSec + 0.12, nextStart - 0.015);

    if (t >= minStart && t < maxEnd) {
      activePhraseIdx = i;
    }
  }

  if (activePhraseIdx === -1) return null;
  const phrase = phrases[activePhraseIdx];

  let candidateIdx = -1;
  for (let k = 0; k < phrase.words.length; k++) {
    if (t >= phrase.words[k].start - 0.015) {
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
  const contiguousNext = nextWord && nextWord.start - cw.end <= 0.22;

  const activeWordIndex =
    t <= cw.end + 0.09 || (contiguousNext && t < nextWord!.start - 0.015) ? candidateIdx : -1;

  return { phrase, activeWordIndex };
}
