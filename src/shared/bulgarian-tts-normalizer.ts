/**
 * Shared Literary Bulgarian Automotive Phonetic & Number-to-Words Normalizer
 * (Inspired by islamicreelsupdated/src/lib/bulgarian-numbers.ts, tailored for IS AUTO Varna car ads).
 *
 * Converts automotive numbers, years, prices, horsepower, mileage, phone numbers,
 * and foreign car makes/models into natural spoken Bulgarian so `bg-BG-BorislavNeural`
 * and `Gemini Studio TTS` pronounce every specification like a native broadcast narrator.
 */

export type NumberGender = "masculine" | "feminine" | "neuter";

const UNITS = [
  "нула",
  "едно",
  "две",
  "три",
  "четири",
  "пет",
  "шест",
  "седем",
  "осем",
  "девет",
];

const TEENS = [
  "десет",
  "единадесет",
  "дванадесет",
  "тринадесет",
  "четиринадесет",
  "петнадесет",
  "шестнадесет",
  "седемнадесет",
  "осемнадесет",
  "деветнадесет",
];

const TENS = [
  "",
  "десет",
  "двадесет",
  "тридесет",
  "четиридесет",
  "петдесет",
  "шестдесет",
  "седемдесет",
  "осемдесет",
  "деветдесет",
];

const HUNDREDS = [
  "",
  "сто",
  "двеста",
  "триста",
  "четиристотин",
  "петстотин",
  "шестстотин",
  "седемстотин",
  "осемстотин",
  "деветстотин",
];

const FEMININE_YEAR_ORDINALS_UNDER_20: Record<number, string> = {
  1: "първа",
  2: "втора",
  3: "трета",
  4: "четвърта",
  5: "пета",
  6: "шеста",
  7: "седма",
  8: "осма",
  9: "девета",
  10: "десета",
  11: "единадесета",
  12: "дванадесета",
  13: "тринадесета",
  14: "четиринадесета",
  15: "петнадесета",
  16: "шестнадесета",
  17: "седемнадесета",
  18: "осемнадесета",
  19: "деветнадесета",
};

const FEMININE_YEAR_TENS_ORDINALS: Record<number, string> = {
  20: "двадесета",
  30: "тридесета",
  40: "четиридесета",
  50: "петдесета",
  60: "шестдесета",
  70: "седемдесета",
  80: "осемдесета",
  90: "деветдесета",
};

function formatUnder100(n: number, gender: NumberGender = "neuter"): string {
  if (n === 0) return "";
  if (n < 10) {
    if (gender === "masculine") return n === 1 ? "един" : n === 2 ? "два" : UNITS[n];
    if (gender === "feminine") return n === 1 ? "една" : n === 2 ? "две" : UNITS[n];
    return UNITS[n];
  }
  if (n < 20) return TEENS[n - 10];
  if (n % 10 === 0) return TENS[n / 10];
  return `${TENS[Math.floor(n / 10)]} и ${formatUnder100(n % 10, gender)}`;
}

function formatUnder1000(n: number, gender: NumberGender = "neuter"): string {
  if (n < 100) return formatUnder100(n, gender);
  const h = Math.floor(n / 100);
  const rem = n % 100;
  const hStr = HUNDREDS[h];
  if (rem === 0) return hStr;
  if (rem < 20 || rem % 10 === 0) {
    return `${hStr} и ${formatUnder100(rem, gender)}`;
  }
  return `${hStr} ${formatUnder100(rem, gender)}`;
}

export function integerToBulgarianWords(n: number, gender: NumberGender = "neuter"): string {
  const num = Math.round(Math.abs(n));
  if (num === 0) return "нула";
  if (num < 1000) return formatUnder1000(num, gender);
  if (num < 1_000_000) {
    const th = Math.floor(num / 1000);
    const rem = num % 1000;
    const thStr = th === 1 ? "хиляда" : `${formatUnder1000(th, "feminine")} хиляди`;
    if (rem === 0) return thStr;
    const remStr = formatUnder1000(rem, gender);
    return remStr.includes(" и ") ? `${thStr} ${remStr}` : `${thStr} и ${remStr}`;
  }
  if (num < 1_000_000_000) {
    const mil = Math.floor(num / 1_000_000);
    const rem = num % 1_000_000;
    const milStr = mil === 1 ? "един милион" : `${formatUnder1000(mil, "masculine")} милиона`;
    if (rem === 0) return milStr;
    const remStr = integerToBulgarianWords(rem, gender);
    return remStr.includes(" и ") ? `${milStr} ${remStr}` : `${milStr} и ${remStr}`;
  }
  return String(num);
}

/**
 * Converts a calendar year like 2023 -> "две хиляди двадесет и трета"
 * or 2020 -> "две хиляди и двадесета".
 */
export function yearToBulgarianFeminineOrdinal(year: number): string {
  if (year === 2000) return "двехилядната";
  if (year === 1900) return "хиляда и деветстотната";
  if (year > 2000 && year < 2100) {
    const rem = year - 2000;
    if (rem < 20 && FEMININE_YEAR_ORDINALS_UNDER_20[rem]) {
      return `две хиляди и ${FEMININE_YEAR_ORDINALS_UNDER_20[rem]}`;
    }
    if (rem % 10 === 0 && FEMININE_YEAR_TENS_ORDINALS[rem]) {
      return `две хиляди и ${FEMININE_YEAR_TENS_ORDINALS[rem]}`;
    }
    const tens = Math.floor(rem / 10) * 10;
    const unit = rem % 10;
    return `две хиляди ${TENS[tens / 10]} и ${FEMININE_YEAR_ORDINALS_UNDER_20[unit] || UNITS[unit]}`;
  }
  if (year > 1900 && year < 2000) {
    const rem = year - 1900;
    if (rem < 20 && FEMININE_YEAR_ORDINALS_UNDER_20[rem]) {
      return `хиляда деветстотин и ${FEMININE_YEAR_ORDINALS_UNDER_20[rem]}`;
    }
    if (rem % 10 === 0 && FEMININE_YEAR_TENS_ORDINALS[rem]) {
      return `хиляда деветстотин и ${FEMININE_YEAR_TENS_ORDINALS[rem]}`;
    }
    const tens = Math.floor(rem / 10) * 10;
    const unit = rem % 10;
    return `хиляда деветстотин ${TENS[tens / 10]} и ${FEMININE_YEAR_ORDINALS_UNDER_20[unit] || UNITS[unit]}`;
  }
  return integerToBulgarianWords(year, "feminine");
}

function phoneDigitsToWords(d: string): string {
  return d
    .split("")
    .map((ch) => UNITS[Number(ch)] ?? ch)
    .join(" ");
}

/**
 * Full studio phonetic & number verbalization for Bulgarian car commercials.
 */
export function normalizeBulgarianCarTextForStudioTts(rawText: string): string {
  let t = String(rawText || "").trim();
  if (!t) return "";

  // Strip any accidental stage directions and decode HTML entity remnants (&amp;, &quot;, &#39;)
  t = t
    .replace(/&amp;/gi, "&")
    .replace(/&quot;|&#34;|&apos;|&#39;/gi, "")
    .replace(
      /^\s*(?:прочети|изговори|озвучи|tts\s*инструкци\p{L}*|инструкци\p{L}*\s+за\s+tts)[^:\n]{0,180}:\s*/iu,
      "",
    )
    .replace(/\[(?:tts|глас|тон|пауза|инструкци[^\]]*)\]/giu, " ");

  // 0. Repair accidental Latin keyboard-layout homoglyphs typed directly inside Cyrillic words
  // (e.g. "Cалон" -> "Салон", "Aвтоматик" -> "Автоматик", "Mеталик" -> "Металик")
  const latinToCyrMap: Record<string, string> = {
    A: "А",
    B: "В",
    C: "С",
    E: "Е",
    H: "Н",
    K: "К",
    M: "М",
    O: "О",
    P: "Р",
    T: "Т",
    X: "Х",
    a: "а",
    c: "с",
    e: "е",
    o: "о",
    p: "р",
    x: "х",
    y: "у",
  };
  t = t.replace(
    /(?<=\p{Script=Cyrillic})[ABCEHKMOPTXaceopxy]|[ABCEHKMOPTXaceopxy](?=\p{Script=Cyrillic})/gu,
    (ch) => latinToCyrMap[ch] || ch,
  );

  // 1. Phone numbers FIRST (before collapsing space-separated thousands!):
  // "+359 899 266 666" / "0899 266 666" -> natural spoken Bulgarian digit groups
  t = t.replace(/(?<!\w)\+359[\s\-]?(\d{3})[\s\-]?(\d{3})[\s\-]?(\d{3})\b/g, (_m, g1, g2, g3) => {
    const p1 = Number(g1) >= 100 ? integerToBulgarianWords(Number(g1), "neuter") : phoneDigitsToWords(g1);
    const p2 = Number(g2) >= 100 ? integerToBulgarianWords(Number(g2), "neuter") : phoneDigitsToWords(g2);
    const p3 = Number(g3) >= 100 ? integerToBulgarianWords(Number(g3), "neuter") : phoneDigitsToWords(g3);
    return `плюс триста петдесет и девет, ${p1}, ${p2}, ${p3}`;
  });
  t = t.replace(/(?<!\w)\+359\b/g, "плюс триста петдесет и девет");
  t = t.replace(/\b(0[89]\d{2})[\s\-]?(\d{3})[\s\-]?(\d{3})\b/g, (_m, g1, g2, g3) => {
    const prefixWord = g1.startsWith("09") ? "нула девет" : "нула осем";
    const p1 =
      Number(g1.slice(2)) >= 10
        ? `${prefixWord} ${integerToBulgarianWords(Number(g1.slice(2)), "neuter")}`
        : phoneDigitsToWords(g1);
    const p2 = Number(g2) >= 100 ? integerToBulgarianWords(Number(g2), "neuter") : phoneDigitsToWords(g2);
    const p3 = Number(g3) >= 100 ? integerToBulgarianWords(Number(g3), "neuter") : phoneDigitsToWords(g3);
    return `${p1}, ${p2}, ${p3}`;
  });

  // 2a. Collapse single-token comma/dot-separated thousands ("125,000" -> "125000", "49,900" -> "49900", "125.000" -> "125000")
  t = t.replace(/\b([1-9]\d{0,2})((?:,\d{3})+)(?!\d)/g, (_m, head, tail) => {
    return head + String(tail).replace(/,/g, "");
  });
  t = t.replace(/\b([1-9]\d{0,2})((?:\.\d{3})+)(?!\d)/g, (_m, head, tail) => {
    return head + String(tail).replace(/\./g, "");
  });

  // 2b. Collapse space-separated thousands ("29 900" -> "29900", "185 000" -> "185000", "1 250 000" -> "1250000")
  // WITHOUT merging 3-digit model badge + 3-digit HP/kW/Nm (e.g. "Mercedes S 500 435 к.с.")!
  t = t.replace(
    /\b([1-9]\d{0,2})((?:[\s\u00A0]\d{3})+)(?!\d)(\s*(?:к\.?\s*с\.?|конски|kWh|kW|Нм|Nm)(?![\p{L}\p{N}]))?/giu,
    (full, head, tail, powerUnit) => {
      const cleanTail = String(tail).replace(/[\s\u00A0]/g, "");
      if (String(head).length === 3 && cleanTail.length === 3 && powerUnit) {
        return full;
      }
      return `${head}${cleanTail}${powerUnit || ""}`;
    },
  );

  // 3. Building codes ("сграда B6" / "сграда В6" / "сграда Б6" -> "сграда Бе шест")
  t = t.replace(
    /(сграда\s+)[BВБ]\s*(\d+)/giu,
    (_m, prefix, d) => `${prefix}Бе ${integerToBulgarianWords(Number(d), "neuter")}`,
  );

  // 3b. Expand truncated "мет." -> "металик"
  t = t.replace(/(?<!\p{L})мет\.(?!\p{L})/giu, "металик");

  // 3b1. Single-token acceleration range ("0-100" -> "от нула до сто") & speed unit ("км/ч" -> "километра в час")
  t = t.replace(/\b0[\-–]100\b/g, "от нула до сто");
  t = t.replace(/(?<![\p{L}\p{N}])км\/ч(?![\p{L}\p{N}])/giu, "километра в час");

  // 3b2. BMW xDrive/sDrive glued drivetrain badges ("xDrive30d" -> "екс драйв тридесет Де", "sDrive20i" -> "ес драйв двадесет И")
  t = t.replace(/\b([xs])Drive(\d{2,3})(de|[dDiIeE])?\b/gi, (_m, xs, num, sfx) => {
    const driveWord = String(xs).toLowerCase() === "s" ? "ес драйв" : "екс драйв";
    const numWords = integerToBulgarianWords(Number(num), "neuter");
    if (!sfx) return `${driveWord} ${numWords}`;
    const sfxWord = /^de$/i.test(sfx)
      ? "Де Е"
      : /^d$/i.test(sfx)
        ? "Де"
        : /^e$/i.test(sfx)
          ? "Е"
          : "И";
    return `${driveWord} ${numWords} ${sfxWord}`;
  });

  // 3b3. AMG S-model badges ("C63s" -> "Це шестдесет и три Ес", "GT63s" -> "Джи Ти шестдесет и три Ес")
  t = t.replace(/\b(GL[CEKS]|GT|[CEGS])(63|53|43)[sS]\b/g, "$1$2 Ес");

  // 3b4. Split glued model prefixes ("C220d" -> "C 220d", "GLE400d" -> "GLE 400d", "XC90" -> "XC 90", "RAV4" -> "RAV 4")
  t = t.replace(
    /\b(GL[ABCEKS]|CL[AES]|SL[CK]?|ML|XC|RAV|[CEGS])(\d{1,3}(?:de|Ld|Li|xd|xi|[dDiIeEhH])?)\b/g,
    "$1 $2",
  );

  // 3c. Split glued displacement + engine badges ("2.0TDI" -> "2.0 TDI", "4.2TDI" -> "4.2 TDI", "2.5i" -> "2.5 И", "3.0d" -> "3.0 Де")
  t = t.replace(
    /\b([1-6][\.,][0-9])(TDI|TSI|TFSI|CDI|HDI|BiTurbo|de|[dDiIeE])\b/gi,
    (_m, disp, suffix) => {
      if (/^de$/i.test(suffix)) return `${disp} Де Е`;
      if (/^d$/i.test(suffix)) return `${disp} Де`;
      if (/^i$/i.test(suffix)) return `${disp} И`;
      if (/^e$/i.test(suffix)) return `${disp} Е`;
      return `${disp} ${suffix}`;
    },
  );

  // 3d. BMW / Mercedes / Lexus M-performance & diesel/petrol/hybrid/long-wheelbase model suffixes
  // ("M60I" -> "Ем 60 И", "740Ld" -> "740 Ел Де", "530xd" -> "530 Екс Де", "450h" -> "450 ейч", "300de" -> "300 Де Е")
  t = t.replace(/\bM(\d{2,3})(de|[iIdDeE])\b/g, (_m, num, lettr) => {
    const spokenLet = /^de$/i.test(lettr)
      ? "Де Е"
      : /^d$/i.test(lettr)
        ? "Де"
        : /^e$/i.test(lettr)
          ? "Е"
          : "И";
    return `Ем ${integerToBulgarianWords(Number(num), "neuter")} ${spokenLet}`;
  });
  t = t.replace(
    /\b([1-8]\d{2}|[1-6]\d)(Ld|Li|xd|xi|de|[dDiIeEhH])\b/g,
    (_m, num, lettr) => {
      const low = String(lettr).toLowerCase();
      const spokenLet =
        low === "ld"
          ? "Ел Де"
          : low === "li"
            ? "Ел И"
            : low === "xd"
              ? "Екс Де"
              : low === "xi"
                ? "Екс И"
                : low === "de"
                  ? "Де Е"
                  : low === "d"
                    ? "Де"
                    : low === "e"
                      ? "Е"
                      : low === "h"
                        ? "ейч"
                        : "И";
      return `${integerToBulgarianWords(Number(num), "neuter")} ${spokenLet}`;
    },
  );
  t = t.replace(
    /\b([1-8]\d{2}|[1-6]\d)\s+(de|[dD])\b/g,
    (_m, num, sfx) =>
      `${integerToBulgarianWords(Number(num), "neuter")} ${/^de$/i.test(sfx) ? "Де Е" : "Де"}`,
  );

  // 3e. Rim sizes ("20-цолови" -> "двадесет цолови", "21-цолова" -> "двадесет и една цолова")
  t = t.replace(
    /\b(1[5-9]|2[0-4])[\-\s]цолов(и|а|о)?(?!\p{L})/giu,
    (_m, num, ending) => {
      const lowEnd = String(ending || "").toLowerCase();
      const g: NumberGender = lowEnd === "а" ? "feminine" : lowEnd === "о" ? "neuter" : "masculine";
      return `${integerToBulgarianWords(Number(num), g)} цолов${ending || ""}`;
    },
  );

  // 4. Engine displacement & acceleration decimals ("3.5 V6" -> "три цяло и пет Ве шест", "2.0 TDI" -> "две нула Те Де И")
  t = t.replace(/\b([1-9])[\.,]([0-9])\b/g, (_m, a, b) => {
    const na = Number(a);
    const nb = Number(b);
    if (nb === 0 && na <= 6) {
      return `${integerToBulgarianWords(na, "neuter")} нула`;
    }
    return `${integerToBulgarianWords(na, "neuter")} цяло и ${integerToBulgarianWords(nb, "neuter")}`;
  });

  // 5. Years: "1979 г.", "2023 г." or "2023 година" -> "две хиляди двадесет и трета година"
  t = t.replace(
    /\b(19\d{2}|20[0-3]\d)\s*(?:г\.|година)(?=\s|$|[,.!?);:/—–-])/gi,
    (_m, y) => `${yearToBulgarianFeminineOrdinal(Number(y))} година`,
  );

  // 6. Currency, monthly installments (€/мес.), horsepower, torque, seconds, displacement, mileage, kWh, kW with proper grammatical gender
  t = t.replace(
    /(?:€|EUR|евро)\s*\/\s*мес\.(?=\s+[\p{Ll}\d])/giu,
    "евро на месец",
  );
  t = t.replace(
    /(?:€|EUR|евро)\s*\/\s*мес(?:\.|ец)?(?=\s|$|[,.!?);:—–-])/giu,
    (m) => (m.endsWith(".") ? "евро на месец." : "евро на месец"),
  );
  t = t.replace(
    /(?:лв\.?|лева|BGN)\s*\/\s*мес\.(?=\s+[\p{Ll}\d])/giu,
    "лева на месец",
  );
  t = t.replace(
    /(?:лв\.?|лева|BGN)\s*\/\s*мес(?:\.|ец)?(?=\s|$|[,.!?);:—–-])/giu,
    (m) => (m.endsWith(".") ? "лева на месец." : "лева на месец"),
  );
  t = t.replace(
    /\b(\d{1,7})\s*(?:€|EUR|евро)(?=\s|$|[,.!?);:/—–-])/gi,
    (_m, n) => `${integerToBulgarianWords(Number(n), "neuter")} евро`,
  );
  t = t.replace(
    /(?<![\p{L}\p{N}])€(?=\s|$|[,.!?);:/—–-])/gu,
    "евро",
  );
  t = t.replace(
    /\b(\d{1,7})\s*(?:лв\.?|лева)(?=\s|$|[,.!?);:/—–-])/gi,
    (_m, n) => `${integerToBulgarianWords(Number(n), "masculine")} лева`,
  );
  t = t.replace(
    /\b(\d{2,4})\s*(?:к\.?\s*с\.?|конски сили)(?=\s|$|[,.!?);:/—–-])/gi,
    (_m, n) => `${integerToBulgarianWords(Number(n), "feminine")} конски сили`,
  );
  t = t.replace(
    /\b(\d{2,4})\s*(?:Нм|Nm)(?=\s|$|[,.!?);:/—–-])/giu,
    (_m, n) => `${integerToBulgarianWords(Number(n), "masculine")} нютонметра`,
  );
  t = t.replace(
    /\b(\d{1,3})\s*сек\.?(?=\s|$|[,.!?);:/—–-])/giu,
    (_m, n) => `${integerToBulgarianWords(Number(n), "feminine")} секунди`,
  );
  t = t.replace(
    /\b(\d{3,5})\s*(?:куб\.?\s*см\.?|кубика)(?=\s|$|[,.!?);:/—–-])/gi,
    (_m, n) => `${integerToBulgarianWords(Number(n), "masculine")} кубика`,
  );
  t = t.replace(
    /\b(\d{1,7})\s*(?:км\.?|километра)(?=\s|$|[,.!?);:/—–-])/gi,
    (_m, n) => `${integerToBulgarianWords(Number(n), "masculine")} километра`,
  );
  t = t.replace(
    /\b(\d{2,4})\s*kWh(?=\s|$|[,.!?);:/—–-])/gi,
    (_m, n) => `${integerToBulgarianWords(Number(n), "masculine")} киловатчаса`,
  );
  t = t.replace(
    /\b(\d{2,4})\s*kW(?=\s|$|[,.!?);:/—–-])/gi,
    (_m, n) => `${integerToBulgarianWords(Number(n), "masculine")} киловата`,
  );
  t = t.replace(/\b(\d{1,3})\s*%/g, (_m, n) => {
    const val = Number(n);
    return val === 1 ? "един процент" : `${integerToBulgarianWords(val, "masculine")} процента`;
  });

  // 7. Popular car makes, models, & automotive abbreviations in Cyrillic phonetics so TTS
  // never pronounces raw slashes ("наклонена черта"), Latin tokens with foreign accent, or slurred acronyms
  const brandPhonetics: Array<[RegExp, string]> = [
    [/(?<!\p{L})ИС\s*АУТО(?!\p{L})/giu, "И Ес Ауто"],
    [/\bIS\s*AUTO\b/gi, "И Ес Ауто"],
    [/\bISauto\b/gi, "И Ес Ауто"],
    [/(?<!\p{L})ДДС(?!\p{L})/giu, "Де Де Се"],
    [/(?<![\p{L}\p{N}])(?:Нм|Nm)(?![\p{L}\p{N}])/giu, "нютонметра"],
    [/(?<![\p{L}\p{N}])сек\.(?!\p{L})/giu, "секунди"],
    [/(?<!\p{L})Дистр\.?(?!\p{L})/giu, "Дистроник"],
    [/(?<!\p{L})МултиВолан(?!\p{L})/gu, "мултиволан"],
    [/\bStart\s*\/\s*Stop\b/gi, "Старт Стоп"],
    [/\bUSB\s*\/\s*audio\s*interface\b/gi, "Ю Ес Би аудио интерфейс"],
    [/\bAUX[\-]IN\b/gi, "Аукс вход"],
    [/\bUSB\b/gi, "Ю Ес Би"],
    [/\bAUX\b/gi, "Аукс"],
    [/\bkWh\b/gi, "киловатчаса"],
    [/\bkW\b/gi, "киловата"],
    [/(?<![\p{L}\p{N}])DAB\+/giu, "Даб плюс"],
    [/\bDAB\b/gi, "Даб"],
    [/\bAmbient\s+interior\s+light\b/gi, "амбиентно интериорно осветление"],
    [/\bAmbient\+?(?![\p{L}\p{N}])/giu, "амбиентно осветление"],
    [/\bBrake\s+Energy\s+Regeneration\b/gi, "регенерация на спирачната енергия"],
    [/\bPRE[\-\s]?SAFE\b/gi, "Пре Сейф"],
    [/\bPLUS\b/gi, "Плюс"],
    [/\bAudio\b/gi, "Аудио"],
    [/\bCity\b/gi, "Сити"],
    [/\bRecaro\b/gi, "Рекаро"],
    [/\bMercedes(?:-Benz)?\b/gi, "Мерцедес"],
    [/\bCLE\b/g, "Це Ел Е"],
    [/\bCLA\b/g, "Це Ел А"],
    [/\bCLS\b/g, "Це Ел Ес"],
    [/\bGLA\b/g, "Ге Ел А"],
    [/\bGLB\b/g, "Ге Ел Бе"],
    [/\bGLC\b/g, "Ге Ел Це"],
    [/\bGLE\b/g, "Ге Ел Е"],
    [/\bGLK\b/g, "Ге Ел Ка"],
    [/\bGLS\b/g, "Ге Ел Ес"],
    [/\bSLK\b/g, "Ес Ел Ка"],
    [/\bSLC\b/g, "Ес Ел Це"],
    [/\bSL\b/g, "Ес Ел"],
    [/\bML\b/g, "Ем Ел"],
    [/\bPorsche\b/gi, "Порше"],
    [/\bCayenne\b/gi, "Кайен"],
    [/\bPanamera\b/gi, "Панамера"],
    [/\bMacan\b/gi, "Макан"],
    [/\bCayman\b/gi, "Кайман"],
    [/\bBoxster\b/gi, "Бокстер"],
    [/\b4S\b/g, "четири Ес"],
    [/\bToyota\b/gi, "Тойота"],
    [/\bTacoma\b/gi, "Такома"],
    [/\bTundra\b/gi, "Тундра"],
    [/\bProace\b/gi, "Проейс"],
    [/\bVerso\b/gi, "Версо"],
    [/\bVW\b/g, "Фолксваген"],
    [/\bVolkswagen\b/gi, "Фолксваген"],
    [/\bPassat\b/gi, "Пасат"],
    [/\bTiguan\b/gi, "Тигуан"],
    [/\bTouareg\b/gi, "Туарег"],
    [/\bArteon\b/gi, "Артеон"],
    [/\bPeugeot\b/gi, "Пежо"],
    [/\bPure\s*Tech\b/gi, "Пюр Тек"],
    [/\bRenault\b/gi, "Рено"],
    [/\bCitroen\b/gi, "Ситроен"],
    [/\bAudi\b/gi, "Ауди"],
    [/\bE[\-]Tron\b/gi, "Е-Трон"],
    [/\bRSQ8\b/gi, "Ер Ес Кю осем"],
    [/\bRSQ3\b/gi, "Ер Ес Кю три"],
    [/\bRS3\b/gi, "Ер Ес три"],
    [/\bRS4\b/gi, "Ер Ес четири"],
    [/\bRS5\b/gi, "Ер Ес пет"],
    [/\bRS6\b/gi, "Ер Ес шест"],
    [/\bRS7\b/gi, "Ер Ес седем"],
    [/\bRS\b/g, "Ер Ес"],
    [/\bR8\b/gi, "Ер осем"],
    [/\bSQ5\b/gi, "Ес Кю пет"],
    [/\bSQ7\b/gi, "Ес Кю седем"],
    [/\bSQ8\b/gi, "Ес Кю осем"],
    [/\bSQ\b/g, "Ес Кю"],
    [/\bQ2\b/gi, "Кю две"],
    [/\bQ3\b/gi, "Кю три"],
    [/\bQ4\b/gi, "Кю четири"],
    [/\bQ5\b/gi, "Кю пет"],
    [/\bQ6\b/gi, "Кю шест"],
    [/\bQ7\b/gi, "Кю седем"],
    [/\bQ8\b/gi, "Кю осем"],
    [/\bA1\b/g, "А едно"],
    [/\bA2\b/g, "А две"],
    [/\bA3\b/g, "А три"],
    [/\bA4\b/g, "А четири"],
    [/\bA5\b/g, "А пет"],
    [/\bA6\b/g, "А шест"],
    [/\bA7\b/g, "А седем"],
    [/\bA8\b/g, "А осем"],
    [/\bS3\b/g, "Ес три"],
    [/\bS4\b/g, "Ес четири"],
    [/\bS5\b/g, "Ес пет"],
    [/\bS6\b/g, "Ес шест"],
    [/\bS7\b/g, "Ес седем"],
    [/\bS8\b/g, "Ес осем"],
    [/\bAvantgarde\b/gi, "Авангард"],
    [/\bAvant\b/gi, "Авант"],
    [/\bSportback\b/gi, "Спортбек"],
    [/\bAllroad\b/gi, "Олроуд"],
    [/\bS[\-\s]?Line\b/gi, "Ес Лайн"],
    [/\bSline\b/gi, "Ес Лайн"],
    [/\bMatrix\b/gi, "Матрикс"],
    [/\bMultibeam\b/gi, "Мултибийм"],
    [/\bCompetition\b/gi, "Компетишън"],
    [/\bPerformance\b/gi, "Перформанс"],
    [/\bBi[\-]?Turbo\b/gi, "Битурбо"],
    [/\bTurbo\b/gi, "Турбо"],
    [/\bE[\-]Hybrid\b/gi, "Е Хибрид"],
    [/\bHybrid\b/gi, "Хибрид"],
    [/\b9G[\-]Tronic\b/gi, "девет джи троник"],
    [/\b7G[\-]Tronic\b/gi, "седем джи троник"],
    [/\bS[\-]Tronic\b/gi, "Ес троник"],
    [/\bG[\-]Tronic\b/gi, "Джи троник"],
    [/\bTiptronic\b/gi, "Типтроник"],
    [/\bSteptronic\b/gi, "Стептроник"],
    [/\bMultitronic\b/gi, "Мултитроник"],
    [/\bPDK\b/g, "Пе Де Ка"],
    [/\bZF\b/g, "Зет Еф"],
    [/\b8HP\b/gi, "осем Ейч Пи"],
    [/\bBMW\b/g, "Бе Ем Ве"],
    [/\bConnectedDrive\b/gi, "Кънектед Драйв"],
    [/\bM2\b/g, "Ем две"],
    [/\bM3\b/g, "Ем три"],
    [/\bM4\b/g, "Ем четири"],
    [/\bM5\b/g, "Ем пет"],
    [/\bM6\b/g, "Ем шест"],
    [/\bM8\b/g, "Ем осем"],
    [/\bX1\b/g, "Екс едно"],
    [/\bX2\b/g, "Екс две"],
    [/\bX3\b/g, "Екс три"],
    [/\bX4\b/g, "Екс четири"],
    [/\bX5\b/g, "Екс пет"],
    [/\bX6\b/g, "Екс шест"],
    [/\bX7\b/g, "Екс седем"],
    [/\biX\b/g, "Ай Екс"],
    [/\bi3\b/g, "Ай три"],
    [/\bi4\b/g, "Ай четири"],
    [/\bi5\b/g, "Ай пет"],
    [/\bi7\b/g, "Ай седем"],
    [/\bi8\b/g, "Ай осем"],
    [/\bC63\b/gi, "Це шестдесет и три"],
    [/\bE63\b/gi, "Е шестдесет и три"],
    [/\bG63\b/gi, "Ге шестдесет и три"],
    [/\bS63\b/gi, "Ес шестдесет и три"],
    [/\bGT63\b/gi, "Джи Ти шестдесет и три"],
    [/\bGT43\b/gi, "Джи Ти четиридесет и три"],
    [/\bGT3\b/gi, "Джи Ти три"],
    [/\bGT\b/gi, "Джи Ти"],
    [/\bS350d?\b/gi, "Ес триста и петдесет"],
    [/\bS400d?\b/gi, "Ес четиристотин"],
    [/\bS500\b/gi, "Ес петстотин"],
    [/\bS580\b/gi, "Ес петстотин и осемдесет"],
    [/\bEQS\b/g, "Е Кю Ес"],
    [/\bEQE\b/g, "Е Кю Е"],
    [/\bEQC\b/g, "Е Кю Це"],
    [/\bEQB\b/g, "Е Кю Бе"],
    [/\bEQA\b/g, "Е Кю А"],
    [/\bEQV\b/g, "Е Кю Ве"],
    [/\bMBUX\b/gi, "Ем Би Ю Екс"],
    [/\bHyperscreen\b/gi, "Хайпърскрийн"],
    [/\bCOMAND\b/g, "Команд"],
    [/\bMMI\b/g, "Ем Ем Ай"],
    [/\bAirmatic\b/gi, "Еърматик"],
    [/\bThermotronic\b/gi, "Термотроник"],
    [/\bThermatic\b/gi, "Терматик"],
    [/\bDistronic\b/gi, "Дистроник"],
    [/\bKeyless\b/gi, "Кийлес"],
    [/\bChrono\b/gi, "Хроно"],
    [/\bSports?\b/gi, "Спорт"],
    [/\bShadow\b/gi, "Шадоу"],
    [/\bRun[\-]?flat\b/gi, "Рънфлат"],
    [/\bPlug[\-]in\b/gi, "плъгин"],
    [/\bMaybach\b/gi, "Майбах"],
    [/\bBrabus\b/gi, "Брабус"],
    [/\bTaycan\b/gi, "Тайкан"],
    [/\bBurmester\b/gi, "Бурместер"],
    [/\bBose\b/gi, "Боуз"],
    [/Bang&Olufsen/gi, "Банг и Олуфсен"],
    [/(?<![\p{L}\p{N}])B&O(?![\p{L}\p{N}])/giu, "Банг и Олуфсен"],
    [/\bBang\b/gi, "Банг"],
    [/\bOlufsen\b/gi, "Олуфсен"],
    [/Bower[s]?&Wilkins/gi, "Бауърс енд Уилкинс"],
    [/(?<![\p{L}\p{N}])B&W(?![\p{L}\p{N}])/giu, "Бауърс енд Уилкинс"],
    [/\bBowers\b/gi, "Бауърс"],
    [/\bWilkins\b/gi, "Уилкинс"],
    [/\bHarman\b/gi, "Харман"],
    [/\bKardon\b/gi, "Кардън"],
    [/\bMeridian\b/gi, "Меридиан"],
    [/\bAlcantara\b/gi, "Алкантара"],
    [/\bNappa\b/gi, "Напа"],
    [/\bArtico\b/gi, "Артико"],
    [/\bDesigno\b/gi, "Дезиньо"],
    [/\bManufaktur\b/gi, "Мануфактур"],
    [/\bCarbon\b/gi, "Карбон"],
    [/\bCeramic\b/gi, "Керамик"],
    [/\bLaser\b/gi, "Лазер"],
    [/\bBi[\-]?Xenon\b/gi, "биксенон"],
    [/\bXenon\b/gi, "ксенон"],
    [/\bFull[\-]?Led\b/gi, "фул лед"],
    [/\bIsofix\b/gi, "Изофикс"],
    [/\bOpel\b/gi, "Опел"],
    [/\bInsignia\b/gi, "Инсигния"],
    [/\bInfinit[iy]\b/gi, "Инфинити"],
    [/\bAir\b/gi, "Еър"],
    [/\bRadio\b/gi, "Радио"],
    [/\bBasic\b/gi, "Бейсик"],
    [/\bStyling\b/gi, "Стайлинг"],
    [/\bPaket\b/gi, "Пакет"],
    [/\bBecker\b/gi, "Бекер"],
    [/\bBox\b/gi, "Бокс"],
    [/\bMaserati\b/gi, "Мазерати"],
    [/\bGranTurismo\b/gi, "Гран Туризмо"],
    [/\bGhibli\b/gi, "Гибли"],
    [/\bLevante\b/gi, "Леванте"],
    [/\bJaguar\b/gi, "Ягуар"],
    [/\bF[\-]PACE\b/gi, "Еф Пейс"],
    [/\bE[\-]PACE\b/gi, "И Пейс"],
    [/\bI[\-]PACE\b/gi, "Ай Пейс"],
    [/\bXE\b/g, "Екс Е"],
    [/\bXF\b/g, "Екс Еф"],
    [/\bLand\b/gi, "Ленд"],
    [/\bRange\b/gi, "Рейндж"],
    [/\bRover\b/gi, "Роувър"],
    [/\bVelar\b/gi, "Велар"],
    [/\bEvoque\b/gi, "Евок"],
    [/\bDefender\b/gi, "Дифендър"],
    [/\bDiscovery\b/gi, "Дискавъри"],
    [/\bBentley\b/gi, "Бентли"],
    [/\bContinental\b/gi, "Континентал"],
    [/\bBentayga\b/gi, "Бентайга"],
    [/\bLamborghini\b/gi, "Ламборгини"],
    [/\bUrus\b/gi, "Урус"],
    [/\bHuracan\b/gi, "Уракан"],
    [/\bTemerario\b/gi, "Темерарио"],
    [/\bMcLaren\b/gi, "Макларън"],
    [/\bFerrari\b/gi, "Ферари"],
    [/\bChevrolet\b/gi, "Шевролет"],
    [/\bCaptiva\b/gi, "Каптива"],
    [/\bDodge\b/gi, "Додж"],
    [/\bRAM\b/g, "Рам"],
    [/\bMini\b/gi, "Мини"],
    [/\bCooper\b/gi, "Купър"],
    [/\bCupra\b/gi, "Купра"],
    [/\bAltea\b/gi, "Алтеа"],
    [/\bAndroid\b/gi, "Андроид"],
    [/\bAuto\b/gi, "Ауто"],
    [/\bApple\b/gi, "Епъл"],
    [/\bCarPlay\b/gi, "Карплей"],
    [/\bBluetooth\b/gi, "Блутут"],
    [/\bSkoda\b/gi, "Шкода"],
    [/\bSuperb\b/gi, "Супърб"],
    [/\bOctavia\b/gi, "Октавия"],
    [/\bKodiaq\b/gi, "Кодиак"],
    [/\bKaroq\b/gi, "Карок"],
    [/\bScout\b/gi, "Скаут"],
    [/\bHyundai\b/gi, "Хюндай"],
    [/\bSanta\b/gi, "Санта"],
    [/\bFe\b/gi, "Фе"],
    [/\bSmart\b/gi, "Смарт"],
    [/\bRoadster\b/gi, "Роудстър"],
    [/\bCoupe\b/gi, "Купе"],
    [/\bCabrio\b/gi, "Кабрио"],
    [/\bTouring\b/gi, "Туринг"],
    [/\bNissan\b/gi, "Нисан"],
    [/\bMazda\b/gi, "Мазда"],
    [/\bVolvo\b/gi, "Волво"],
    [/\bXC\b/g, "Екс Си"],
    [/\bRAV\b/gi, "Рав"],
    [/\bLexus\b/gi, "Лексус"],
    [/\bFord\b/gi, "Форд"],
    [/\bTesla\b/gi, "Тесла"],
    [/\bKia\b/gi, "Киа"],
    [/\bJeep\b/gi, "Джип"],
    [/\bAlfa\b/gi, "Алфа"],
    [/\bRomeo\b/gi, "Ромео"],
    [/\bAston\b/gi, "Астън"],
    [/\bMartin\b/gi, "Мартин"],
    [/\bRolls\b/gi, "Ролс"],
    [/\bRoyce\b/gi, "Ройс"],
    [/\bClass\b/gi, "класа"],
    [/\bExclusive\b/gi, "Ексклузив"],
    [/\bProfessional\b/gi, "Профешънъл"],
    [/\bExecutive\b/gi, "Екзекютив"],
    [/\bIndividual\b/gi, "Индивидуал"],
    [/\bEdition\b/gi, "Едишън"],
    [/\bSelection\b/gi, "Селекшън"],
    [/\bComfort\b/gi, "Комфорт"],
    [/\bDynamic\b/gi, "Дайнамик"],
    [/\bAdvanced\b/gi, "Адвансд"],
    [/\bAdaptive\b/gi, "Адаптив"],
    [/\bSelect\b/gi, "Селект"],
    [/\bActive\b/gi, "Актив"],
    [/\bDrive\b/gi, "Драйв"],
    [/\bTouch\b/gi, "Тъч"],
    [/\bConnect\b/gi, "Кънект"],
    [/\bOnline\b/gi, "Онлайн"],
    [/\bNight\b/gi, "Найт"],
    [/\bOptic\b/gi, "Оптик"],
    [/\bHigh[\-]End\b/gi, "Хай Енд"],
    [/\bHigh[\-]Gloss\b/gi, "Хай Глос"],
    [/\bEnergizing\b/gi, "Енерджайзинг"],
    [/\bEntertainment\b/gi, "Ентъртейнмънт"],
    [/\bControl\b/gi, "Контрол"],
    [/\bPilot\b/gi, "Пайлът"],
    [/\b4Matic\+?/gi, "Форматик"],
    [/\b4M\b/g, "Форматик"],
    [/\b4Motion\b/gi, "Формоушън"],
    [/\bxDrive\b/gi, "екс драйв"],
    [/\bsDrive\b/gi, "ес драйв"],
    [/\bquattro\b/gi, "куатро"],
    [/\bAWD\b/gi, "четири по четири"],
    [/\b4x4\b/gi, "четири по четири"],
    [/\bAMG\s*Line\b/gi, "А Ем Ге Лайн"],
    [/\bAMG\b/g, "А Ем Ге"],
    [/\bM[\-\s]*pack(?:et)?\b/gi, "Ем Пакет"],
    [/\bMpack(?:et)?\b/gi, "Ем Пакет"],
    [/\bLine\b/gi, "Лайн"],
    [/\bOPC\b/g, "О Пе Це"],
    [/\bDSG\b/g, "Де Ес Ге"],
    [/\bDSR\b/g, "асистент при спускане"],
    [/\bECO\b/gi, "Еко"],
    [/\bF1\b/g, "Еф едно"],
    [/\bTDI\b/g, "Те Де И"],
    [/\bTSI\b/g, "Те Ес И"],
    [/\bTFSI\b/g, "Те Еф Ес И"],
    [/\bCDI\b/g, "Це Де И"],
    [/\bHDI\b/g, "Аш Де И"],
    [/\bLPG\b/g, "газов инжекцион"],
    [/\bPASM\b/g, "активно окачване"],
    [/\bPDLS\b/g, "динамични лед фарове"],
    [/\bPDC\b/g, "парктроник"],
    [/\bRSE\b/g, "мултимедия за задните седалки"],
    [/\bCD\b/g, "Си Ди"],
    [/\bDVD\b/g, "Ди Ви Ди"],
    [/\bMP3\b/gi, "Ем Пе три"],
    [/\bLCD\b/g, "Ел Си Ди"],
    [/\bHD\b/g, "Ейч Ди"],
    [/\bHead[\-\s]?Up\s+Display\b/gi, "хед ъп дисплей"],
    [/\bHead[\-\s]?Up\b/gi, "хед ъп"],
    [/\bHuD(?=\s+дисплей)/giu, "хед ъп"],
    [/\bHuD\b/gi, "хед ъп дисплей"],
    [/\bDisplay\b/gi, "дисплей"],
    [/\bSide\s*Ass(?:i|\.|ist)?\b/gi, "Сайд Асист"],
    [/\bLane\s*Assist\b/gi, "Лейн Асист"],
    [/\bAssist\b/gi, "Асист"],
    [/\bMemory\b/gi, "памет на седалките"],
    [/\bVirtual(?=\s+Cockpit\b)/gi, "виртуален"],
    [/\bCockpit\b/gi, "кокпит"],
    [/\bVirtual\b/gi, "дигитално табло"],
    [/\bNavigation\b/gi, "Навигейшън"],
    [/\bNavi\b/gi, "навигация"],
    [/\bLED\b/gi, "лед"],
    [/\bSUV\b/gi, "джип"],
    [/\b3D\b/gi, "три де"],
    [/\bV6\b/gi, "Ве шест"],
    [/\bV8\b/gi, "Ве осем"],
    [/\bV10\b/gi, "Ве десет"],
    [/\bV12\b/gi, "Ве дванадесет"],
    [/\bamp\b/gi, "и"],
    [/(?<![\p{L}\p{N}])M(?![\p{L}\p{N}])/gu, "Ем"],
    [/(?<![\p{L}\p{N}])S(?![\p{L}\p{N}])/gu, "Ес"],
    [/(?<![\p{L}\p{N}])C(?![\p{L}\p{N}])/gu, "Це"],
    [/(?<![\p{L}\p{N}])E(?![\p{L}\p{N}])/gu, "Е"],
    [/(?<![\p{L}\p{N}])G(?![\p{L}\p{N}])/gu, "Ге"],
    [/(?<![\p{L}\p{N}])V(?![\p{L}\p{N}])/gu, "Ве"],
    [/(?<![\p{L}\p{N}])A(?![\p{L}\p{N}])/gu, "А"],
    [/(?<![\p{L}\p{N}])B(?![\p{L}\p{N}])/gu, "Бе"],
    [/\b360\s*°?\s*[\-\s]?\s*(градусов\p{L}*)/giu, "триста и шестдесет $1"],
    [/\b360\s*°/g, "триста и шестдесет градуса"],
    [
      /(?<=(?:камер\p{L}*|изглед\p{L}*|панорам\p{L}*|паркинг|обзор|view|camera)\s+)360\b|\b360(?=\s+(?:камер\p{L}*|изглед\p{L}*|панорам\p{L}*|паркинг|обзор|view|camera)\b)/giu,
      "триста и шестдесет градуса",
    ],
  ];

  for (const [rx, rep] of brandPhonetics) {
    t = t.replace(rx, ` ${rep} `);
  }

  // Standalone "&" between brand words ("Bowers & Wilkins") -> "енд"
  t = t.replace(/(?<=\s|^)&(?=\s|$)/g, " енд ");

  // Replace slashes between words ("водача/пътника" -> "водача и пътника") so TTS never says "наклонена черта"
  t = t.replace(/([\p{L}\d]+)\s*\/\s*([\p{L}\d]+)/gu, "$1 и $2");
  // Remove parentheses so TTS flows naturally with commas
  t = t.replace(/\(\s*([^)]+?)\s*\)/g, ", $1");

  // 8. Convert any remaining 1-6 digit standalone numbers (e.g. model numbers "300", "250", "535", "308")
  t = t.replace(/\b(\d{1,6})\b/g, (_m, n) => integerToBulgarianWords(Number(n), "neuter"));

  return t
    .replace(/([\p{L}\p{N}%.,!?])\s+[—–-]{1,2}(?=\s|$)/gu, "$1,")
    .replace(/(?:^|\s)[—–-]{1,2}(?=\s|$)/gu, " ")
    .replace(/([.!?])\s*,/g, "$1")
    .replace(/\.\.+/g, ".")
    .replace(/\s+([,.;:!?…])/g, "$1")
    .replace(/(?:^|\s)[,.;:!?…]+(?=\s|$)/g, " ")
    .replace(/,\s*,+/g, ",")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * Splits normalized spoken Bulgarian car commercials into ~180-340 char natural sentence chunks
 * so Google AI Studio (Gemini Flash TTS) never truncates final CTA / leasing sentences due to single-turn output caps.
 */
export function splitSpokenTextForGeminiTts(spokenText: string, maxChars = 340): string[] {
  const clean = String(spokenText || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const rawSentences = clean.split(/(?<=[.!?…])\s+/).filter(Boolean);
  const atomicPieces: string[] = [];

  for (const sentence of rawSentences) {
    if (sentence.length <= maxChars + 40) {
      atomicPieces.push(sentence);
      continue;
    }
    const clauses = sentence.split(/(?<=[,;—])\s+/).filter(Boolean);
    let sub = "";
    for (const clause of clauses) {
      if (!sub) {
        sub = clause;
      } else if ((sub + " " + clause).length <= maxChars) {
        sub += " " + clause;
      } else {
        atomicPieces.push(sub);
        sub = clause;
      }
    }
    if (sub) atomicPieces.push(sub);
  }

  const chunks: string[] = [];
  let cur = "";
  for (const piece of atomicPieces) {
    if (!cur) {
      cur = piece;
    } else if ((cur + " " + piece).length <= maxChars) {
      cur += " " + piece;
    } else {
      chunks.push(cur);
      cur = piece;
    }
  }
  if (cur) chunks.push(cur);

  return chunks.length > 0 ? chunks : [clean];
}

