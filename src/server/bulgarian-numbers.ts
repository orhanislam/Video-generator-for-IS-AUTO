/**
 * Bulgarian Automotive TTS Text Normalizer
 * Expands automotive units, currency, grouped digits, and abbreviations so
 * Bulgarian Google TTS / Cloud TTS / Gemini Studio TTS pronounces specs fluently.
 */

import { normalizeBulgarianCarTextForStudioTts } from "../shared/bulgarian-tts-normalizer.js";

export function normalizeBulgarianCarTextForTts(rawText: string): string {
  return normalizeBulgarianCarTextForStudioTts(rawText);
}

/**
 * Splits Bulgarian narration text into clean <= maxChars chunks at sentence/clause boundaries
 * for keyless Google Translate TTS (`translate_tts` limits single query length to ~200 chars).
 */
export function splitBulgarianTextForGoogleFreeTts(text: string, maxChars = 175): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const sentences = clean.split(/(?<=[.!?…])\s+/).filter(Boolean);
  const chunks: string[] = [];
  let current = "";

  const pushClauseSplit = (longSentence: string) => {
    const clauses = longSentence.split(/(?<=[,;—–:])\s+/).filter(Boolean);
    let buf = "";
    for (const cl of clauses) {
      if (cl.length > maxChars) {
        if (buf) {
          chunks.push(buf);
          buf = "";
        }
        const words = cl.split(/\s+/);
        let wBuf = "";
        for (const w of words) {
          if (!wBuf) wBuf = w;
          else if ((wBuf + " " + w).length <= maxChars) wBuf += " " + w;
          else {
            chunks.push(wBuf);
            wBuf = w;
          }
        }
        if (wBuf) buf = wBuf;
      } else if (!buf) {
        buf = cl;
      } else if ((buf + " " + cl).length <= maxChars) {
        buf += " " + cl;
      } else {
        chunks.push(buf);
        buf = cl;
      }
    }
    if (buf) chunks.push(buf);
  };

  for (const s of sentences) {
    if (s.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = "";
      }
      pushClauseSplit(s);
    } else if (!current) {
      current = s;
    } else if ((current + " " + s).length <= maxChars) {
      current += " " + s;
    } else {
      chunks.push(current);
      current = s;
    }
  }
  if (current) chunks.push(current);

  return chunks;
}
