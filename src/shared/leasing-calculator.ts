import type { CarListing } from "./types.js";

export type CarVatMode = "excl_vat" | "vat_exempt" | "incl_vat";

export interface LeasingCalculatorParams {
  downPaymentPct: number; // GeneralData!F29 = 0.20 (20%)
  termMonths: number; // GeneralData!F27 = 60 months
  annualInterestRate: number; // GeneralData!F31 = 0.15 (15% p.a.)
  residualOptionPct: number; // GeneralData!F34 = "не" -> 0
  gratisMonths: number; // GeneralData!Q34 = "не" -> 0
}

export interface CarLeasingQuote {
  hasPrice: boolean;
  vatMode: CarVatMode;
  vatStatusLabel: string; // e.g. "Без ДДС (+20% ДДС = 59 880 €)", "Освободен от ДДС", "С ДДС"
  vatSuffix: string; // "с ДДС" when excl_vat / incl_vat, "" when vat_exempt
  rawPriceEur: number;
  grossPriceEur: number; // price after adding 20% VAT when vatMode === "excl_vat", else rawPriceEur
  basePriceEur: number; // effective leasing calculation price (= grossPriceEur)
  downPaymentPct: number;
  downPaymentExactEur: number;
  downPaymentRoundedEur: number;
  financedPrincipalEur: number;
  termMonths: number;
  annualInterestRate: number;
  monthlyInstallmentExactEur: number;
  monthlyInstallmentRoundedEur: number;
  priceBadgeText: string;
  finalPriceRoundedEur: number;
  finalPriceValueText: string;
  finalPriceBadgeText: string;
  netPriceSubText: string;
  downPaymentShortLabel: string;
  downPaymentValueText: string;
  monthlyValueText: string;
  spokenOfferSentence: string;
  /** Equivalent spoken price+leasing sentences (same numbers, different wording) so videos don't all sound alike. */
  spokenOfferVariants?: string[];
}

export const DEFAULT_IS_AUTO_LEASING_PARAMS: LeasingCalculatorParams = {
  downPaymentPct: 0.2,
  termMonths: 60,
  annualInterestRate: 0.15,
  residualOptionPct: 0,
  gratisMonths: 0,
};

export function formatBgInt(value: number): string {
  return Math.round(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

export function formatBgDec2(value: number): string {
  const fixed = value.toFixed(2);
  const [intPart, decPart] = fixed.split(".");
  return `${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, " ")}.${decPart}`;
}

/**
 * Detects VAT basis of an IS AUTO car listing:
 * - "excl_vat": price is without VAT ("Без ДДС" / "+ ДДС") -> first add 20% VAT on top (`rawPriceEur * 1.20`),
 *   then compute 20% down payment and 60m monthly installment on that total price with VAT.
 * - "vat_exempt": VAT is not charged ("Освободен от ДДС" / "Не се начислява ДДС" / private / empty) ->
 *   compute 20% down payment and 60m monthly installment directly on the true advertised price.
 * - "incl_vat": explicit VAT-included price ("С ДДС" / "вкл. ДДС") -> VAT is already included,
 *   compute 20% down payment and 60m monthly installment on `rawPriceEur`.
 */
export function detectCarVatMode(
  car: Pick<CarListing, "priceText" | "vatNote">,
): CarVatMode {
  const combined = `${car.vatNote || ""} ${car.priceText || ""}`.toLowerCase();
  const hasExplicitInclPrimary =
    /(?:цената\s+е\s+с\s+ддс|крайна\s+цена\s+с\s+ддс|(?:^|[\s(])с\s*ддс|вкл(?:ючен|\.?)\s*ддс|с\s+вкл(?:ючен|\.?)\s*ддс)/iu.test(
      combined,
    );
  const hasSecondaryExportNoVat =
    /(?:възможн\p{L}*|опция|експорт|износ|фирм\p{L}*)[^.!\n]{0,40}без\s*ддс|без\s*ддс\s+за\s+(?:експорт|износ|фирм)/iu.test(
      combined,
    );
  if (
    hasExplicitInclPrimary &&
    (!/без\s*ддс|освободен|не\s+се\s+начислява/iu.test(combined) || hasSecondaryExportNoVat)
  ) {
    return "incl_vat";
  }
  if (
    /без\s*ддс|(?:\+|плюс)\s*(?:20\s*%\s*)?ддс|excl\.?\s*vat|\bnetto\b|(?<!\p{L})нето(?:\s+цена)?(?!\p{L})/iu.test(
      combined,
    )
  ) {
    return "excl_vat";
  }
  return "vat_exempt";
}

/**
 * 1:1 TypeScript implementation of `Калкулатор_(new).xlsm` (`GeneralData` + `Lease schedule!G30` / `L30`):
 *   - If price is `Без ДДС` (`excl_vat`): first add 20% VAT (`grossPriceEur = rawPriceEur * 1.20`),
 *     then compute `20%` down payment (`0.20 * grossPriceEur`) and monthly installment on `0.80 * grossPriceEur`.
 *   - If VAT is not charged (`vat_exempt`) or already included (`incl_vat`): `grossPriceEur = rawPriceEur`,
 *     compute `20%` down payment (`0.20 * grossPriceEur`) and monthly installment on `0.80 * grossPriceEur`.
 *   - `PMT(Interest/12, Lperiod - GratisPeriod, -Principal) + (Interest/12) * Option * basePriceEur`
 */
export function calculateCarLeasingQuote(
  car: Pick<CarListing, "priceEur" | "priceText" | "vatNote">,
  overrides?: Partial<LeasingCalculatorParams>,
): CarLeasingQuote {
  const params: LeasingCalculatorParams = {
    ...DEFAULT_IS_AUTO_LEASING_PARAMS,
    ...overrides,
  };

  const vatMode = detectCarVatMode(car);
  const combinedVatText = `${car.vatNote || ""} ${car.priceText || ""}`.toLowerCase();
  const hasExplicitVatExempt =
    vatMode === "vat_exempt" && /не\s+се\s+начислява|освободен/i.test(combinedVatText);
  const rawPriceEur = Math.max(0, Number(car.priceEur) || 0);
  const grossPriceEur = vatMode === "excl_vat" ? rawPriceEur * 1.2 : rawPriceEur;
  const basePriceEur = grossPriceEur;

  if (basePriceEur <= 0) {
    const fallbackBadge = car.priceText || "По запитване";
    return {
      hasPrice: false,
      vatMode,
      vatStatusLabel:
        vatMode === "excl_vat"
          ? "Без ДДС"
          : vatMode === "incl_vat"
            ? "С ДДС"
            : "Освободен от ДДС",
      vatSuffix: "",
      rawPriceEur,
      grossPriceEur: 0,
      basePriceEur: 0,
      downPaymentPct: params.downPaymentPct,
      downPaymentExactEur: 0,
      downPaymentRoundedEur: 0,
      financedPrincipalEur: 0,
      termMonths: params.termMonths,
      annualInterestRate: params.annualInterestRate,
      monthlyInstallmentExactEur: 0,
      monthlyInstallmentRoundedEur: 0,
      priceBadgeText: fallbackBadge,
      finalPriceRoundedEur: 0,
      finalPriceValueText: fallbackBadge,
      finalPriceBadgeText: `КРАЙНА ЦЕНА: ${fallbackBadge}`,
      netPriceSubText: "",
      downPaymentShortLabel: "20% ПЪРВОНАЧАЛНА ВНОСКА",
      downPaymentValueText: "По запитване",
      monthlyValueText: "По запитване",
      spokenOfferSentence: "Предлага се с гъвкави условия за лизинг и възможност за бартер.",
    };
  }

  const downPaymentExactEur = basePriceEur * params.downPaymentPct;
  const downPaymentRoundedEur = Math.round(downPaymentExactEur);
  const financedPrincipalEur = Math.max(
    0,
    basePriceEur * (1 - params.residualOptionPct) - downPaymentExactEur,
  );

  const r = params.annualInterestRate / 12;
  const n = Math.max(1, params.termMonths - params.gratisMonths);
  const pmt =
    r > 0
      ? (financedPrincipalEur * r) / (1 - Math.pow(1 + r, -n))
      : financedPrincipalEur / n;
  const monthlyInstallmentExactEur =
    pmt + r * params.residualOptionPct * basePriceEur;
  const monthlyInstallmentRoundedEur = Math.round(monthlyInstallmentExactEur);

  // Never append "с ДДС" next to down payment or monthly installment display values
  const vatSuffix = "";
  const rawPriceStr = formatBgInt(rawPriceEur);
  const finalPriceRoundedEur = Math.round(vatMode === "excl_vat" ? rawPriceEur : grossPriceEur);
  const grossPriceStr = formatBgInt(finalPriceRoundedEur);
  const downStr = formatBgInt(downPaymentRoundedEur);
  const monthlyStr = formatBgInt(monthlyInstallmentRoundedEur);
  const pctInt = Math.round(params.downPaymentPct * 100);

  const vatStatusLabel =
    vatMode === "excl_vat"
      ? `${rawPriceStr} € без ДДС`
      : vatMode === "incl_vat"
        ? "С ДДС"
        : "Освободен от ДДС";

  const priceBadgeText =
    vatMode === "excl_vat"
      ? `${rawPriceStr} € БЕЗ ДДС`
      : vatMode === "incl_vat"
        ? `${rawPriceStr} € С ДДС`
        : hasExplicitVatExempt
          ? `${rawPriceStr} € ОСВОБОДЕН ОТ ДДС`
          : `${rawPriceStr} €`;

  // Без ДДС обяви: крайната цена се показва САМО без ДДС (никога не добавяме 20% ДДС върху показваната цена).
  // Лизинговите вноски продължават да се смятат върху цената с ДДС (grossPriceEur).
  const finalPriceValueText =
    vatMode === "excl_vat"
      ? `${rawPriceStr} € БЕЗ ДДС`
      : vatMode === "incl_vat"
        ? `${grossPriceStr} € С ДДС`
        : `${grossPriceStr} €`;

  const finalPriceBadgeText = `КРАЙНА ЦЕНА: ${finalPriceValueText}`;
  const netPriceSubText =
    vatMode === "excl_vat"
      ? ""
      : hasExplicitVatExempt
        ? "ОСВОБОДЕН ОТ ДДС"
        : "";

  const downPaymentShortLabel = `${pctInt}% ПЪРВОНАЧАЛНА ВНОСКА`;
  const downPaymentValueText = `${downStr} €`;
  const monthlyValueText = `${monthlyStr} € / мес.`;

  let spokenOfferSentence: string;
  if (vatMode === "excl_vat") {
    spokenOfferSentence = `Цена: ${rawPriceStr} евро без ДДС — с ${pctInt}% първоначална вноска от ${downStr} евро и месечна вноска ${monthlyStr} евро.`;
  } else if (vatMode === "incl_vat") {
    spokenOfferSentence = `Цена: ${rawPriceStr} евро с ДДС — с ${pctInt}% първоначална вноска от ${downStr} евро и месечна вноска ${monthlyStr} евро.`;
  } else {
    spokenOfferSentence = `Цена: ${rawPriceStr} евро — с ${pctInt}% първоначална вноска от ${downStr} евро и месечна вноска само ${monthlyStr} евро.`;
  }

  const vatWord = vatMode === "excl_vat" ? " без ДДС" : vatMode === "incl_vat" ? " с ДДС" : "";
  const spokenOfferVariants: string[] = [
    spokenOfferSentence,
    `Цената е ${rawPriceStr} евро${vatWord}. С ${pctInt}% първоначална вноска от ${downStr} евро плащате по ${monthlyStr} евро на месец.`,
    `С ${pctInt}% първоначална вноска от ${downStr} евро и ${monthlyStr} евро месечно — толкова ви дели от този автомобил на цена ${rawPriceStr} евро${vatWord}.`,
    `Само ${monthlyStr} евро на месец при ${pctInt}% първоначална вноска от ${downStr} евро. Цената на автомобила е ${rawPriceStr} евро${vatWord}.`,
    `Купувате го за ${rawPriceStr} евро${vatWord}, а с лизинг при ${pctInt}% първоначална вноска — ${downStr} евро отначало и ${monthlyStr} евро всеки месец.`,
    `Лизингът е лесен: ${pctInt}% първоначална вноска, тоест ${downStr} евро, и ${monthlyStr} евро месечна вноска. Цената е ${rawPriceStr} евро${vatWord}.`,
  ];

  return {
    hasPrice: true,
    vatMode,
    vatStatusLabel,
    vatSuffix,
    rawPriceEur,
    grossPriceEur: Number(grossPriceEur.toFixed(2)),
    basePriceEur: Number(basePriceEur.toFixed(2)),
    downPaymentPct: params.downPaymentPct,
    downPaymentExactEur: Number(downPaymentExactEur.toFixed(2)),
    downPaymentRoundedEur,
    financedPrincipalEur: Number(financedPrincipalEur.toFixed(2)),
    termMonths: params.termMonths,
    annualInterestRate: params.annualInterestRate,
    monthlyInstallmentExactEur: Number(monthlyInstallmentExactEur.toFixed(2)),
    monthlyInstallmentRoundedEur,
    priceBadgeText,
    finalPriceRoundedEur,
    finalPriceValueText,
    finalPriceBadgeText,
    netPriceSubText,
    downPaymentShortLabel,
    downPaymentValueText,
    monthlyValueText,
    spokenOfferSentence,
    spokenOfferVariants,
  };
}
