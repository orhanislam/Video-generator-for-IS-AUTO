/**
 * Bulgarian Automotive TTS Text Normalizer
 * Expands automotive units, currency, grouped digits, and abbreviations so
 * Bulgarian Google TTS / Cloud TTS / Gemini Studio TTS pronounces specs fluently.
 */

export function normalizeBulgarianCarTextForTts(rawText: string): string {
  let t = String(rawText || "").trim();
  if (!t) return "";

  // Collapse space-separated thousands: "27 900" -> "27900", "220 500" -> "220500"
  t = t.replace(/\b(\d{1,3})\s+(\d{3})(?!\d)/g, "$1$2");
  t = t.replace(/\b(\d{1,3})\s+(\d{3})(?!\d)/g, "$1$2");

  // Phone number formatting so TTS reads digits rhythmically: "0899 266 666" -> "0899, 266, 666"
  t = t.replace(/\b(08\d{2})[\s\-]?(\d{3})[\s\-]?(\d{3})\b/g, "$1, $2, $3");

  // Engine displacement liter notation: "3.0 TDI" / "3.0d" / "4.0TDI" -> "3,0 ..."
  t = t.replace(/\b([1-6])\.([0-9])\s*(TDI|TFSI|TSI|CDI|d|i|BiTurbo|V6|V8|V10)\b/gi, "$1,$2 $3");

  // Common automotive acronyms & units in Bulgarian listings
  t = t
    .replace(/€/g, " евро ")
    .replace(/\bEUR\b/gi, " евро ")
    .replace(/\bлв\.?(?=\s|$|[,.!?])/gi, " лева ")
    .replace(/\bк\.?\s*с\.?(?=\s|$|[,.!?])/gi, " конски сили ")
    .replace(/\bкуб\.?\s*см\.?(?=\s|$|[,.!?])/gi, " кубика ")
    .replace(/\bкм\.?(?=\s|$|[,.!?])/gi, " километра ")
    .replace(/\b(19\d{2}|20[0-3]\d)\s*г\.?(?=\s|$|[,.!?])/gi, "$1 година ")
    .replace(/\b4x4\b/gi, " четири по четири ")
    .replace(/\b4Matic\b/gi, " Форматик ")
    .replace(/\bxDrive\b/gi, " екс драйв ")
    .replace(/\bquattro\b/gi, " куатро ")
    .replace(/\bHuD\b/g, " хед ъп дисплей ")
    .replace(/\bPDC\b/g, " парктроник ")
    .replace(/\bLED\b/g, " лед ")
    .replace(/\bAMG\b/g, " А Ем Ге ")
    .replace(/\bSUV\b/gi, " джип ")
    .replace(/\bIS\s*AUTO\b/gi, " ИС АУТО ")
    .replace(/\bISauto\b/gi, " ИС АУТО ")
    .replace(/\s+/g, " ")
    .trim();

  return t;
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
