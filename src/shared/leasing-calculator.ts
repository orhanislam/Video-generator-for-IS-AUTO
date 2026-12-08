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
  vatStatusLabel: string; // e.g. "Без ДДС", "Освободен от ДДС", "С ДДС"
  vatSuffix: string; // "без ДДС" when excl_vat / incl_vat, otherwise ""
  rawPriceEur: number;
  basePriceEur: number;
  downPaymentPct: number;
  downPaymentExactEur: number;
  downPaymentRoundedEur: number;
  financedPrincipalEur: number;
  termMonths: number;
  annualInterestRate: number;
  monthlyInstallmentExactEur: number;
  monthlyInstallmentRoundedEur: number;
  priceBadgeText: string;
  downPaymentShortLabel: string;
  downPaymentValueText: string;
  monthlyValueText: string;
  spokenOfferSentence: string;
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
 * - "excl_vat": price shown without VAT ("Без ДДС" / "+ ДДС") -> 20% down payment taken from this net price.
 * - "vat_exempt": VAT is not charged ("Освободен от ДДС" / "Не се начислява ДДС" / private / empty) -> 20% down payment taken from the true advertised price.
 * - "incl_vat": explicit VAT-included quote ("С ДДС" / "вкл. ДДС") -> follows GeneralData!L23 = L22 / 1.2.
 */
export function detectCarVatMode(
  car: Pick<CarListing, "priceText" | "vatNote">,
): CarVatMode {
  const combined = `${car.vatNote || ""} ${car.priceText || ""}`.toLowerCase();
  if (/без\s*ддс|\+\s*ддс|excl\.?\s*vat/i.test(combined)) {
    return "excl_vat";
  }
  if (
    /(?:^|[\s(])с\s*ддс|вкл\.?\s*ддс/i.test(combined) &&
    !/без\s*ддс|освободен|не\s+се\s+начислява/i.test(combined)
  ) {
    return "incl_vat";
  }
  return "vat_exempt";
}

/**
 * 1:1 TypeScript implementation of `Калкулатор_(new).xlsm` (`GeneralData` + `Lease schedule!G30`):
 *   - `L23 = IF(wVAT=2, L22/1.2, L22)`
 *   - `Zpayment = 0.20 * L23` (20% първоначална вноска)
 *   - `Principal = L23 * (1 - Option) - Zpayment`
 *   - `G30 = PMT(Interest/12, Lperiod - GratisPeriod, -Principal) + (Interest/12) * Option * L23`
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
  const rawPriceEur = Math.max(0, Number(car.priceEur) || 0);
  const basePriceEur = vatMode === "incl_vat" ? rawPriceEur / 1.2 : rawPriceEur;

  if (basePriceEur <= 0) {
    return {
      hasPrice: false,
      vatMode,
      vatStatusLabel:
        vatMode === "excl_vat"
          ? "Без ДДС"
          : vatMode === "incl_vat"
            ? "С ДДС"
            : "Не се начислява ДДС",
      vatSuffix: vatMode === "excl_vat" || vatMode === "incl_vat" ? "без ДДС" : "",
      rawPriceEur,
      basePriceEur: 0,
      downPaymentPct: params.downPaymentPct,
      downPaymentExactEur: 0,
      downPaymentRoundedEur: 0,
      financedPrincipalEur: 0,
      termMonths: params.termMonths,
      annualInterestRate: params.annualInterestRate,
      monthlyInstallmentExactEur: 0,
      monthlyInstallmentRoundedEur: 0,
      priceBadgeText: car.priceText || "По запитване",
      downPaymentShortLabel: "20% първоначална вноска",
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

  const isVatExclBase = vatMode === "excl_vat" || vatMode === "incl_vat";
  const vatSuffix = isVatExclBase ? "без ДДС" : "";
  const vatStatusLabel =
    vatMode === "excl_vat"
      ? "Без ДДС"
      : vatMode === "incl_vat"
        ? "С ДДС"
        : car.vatNote?.trim() || "Не се начислява ДДС";

  const pctInt = Math.round(params.downPaymentPct * 100);
  const basePriceStr = formatBgInt(basePriceEur);
  const downStr = formatBgInt(downPaymentRoundedEur);
  const monthlyStr = formatBgInt(monthlyInstallmentRoundedEur);

  const priceBadgeText =
    vatMode === "excl_vat"
      ? `${basePriceStr} € БЕЗ ДДС`
      : vatMode === "incl_vat"
        ? `${formatBgInt(rawPriceEur)} € С ДДС`
        : `${formatBgInt(rawPriceEur)} €`;

  const downPaymentShortLabel = `${pctInt}% ПЪРВОНАЧАЛНА ВНОСКА`;
  const downPaymentValueText = vatSuffix
    ? `${downStr} € ${vatSuffix}`
    : `${downStr} €`;
  const monthlyValueText = vatSuffix
    ? `${monthlyStr} € / мес. ${vatSuffix}`
    : `${monthlyStr} € / мес.`;

  let spokenOfferSentence: string;
  if (vatMode === "excl_vat") {
    spokenOfferSentence = `Цена: ${basePriceStr} евро без ДДС — с ${pctInt}% първоначална вноска от ${downStr} евро без ДДС и месечна вноска ${monthlyStr} евро.`;
  } else if (vatMode === "incl_vat") {
    spokenOfferSentence = `Цена: ${formatBgInt(rawPriceEur)} евро — с ${pctInt}% първоначална вноска без ДДС от ${downStr} евро и месечна вноска ${monthlyStr} евро.`;
  } else {
    spokenOfferSentence = `Цена: ${basePriceStr} евро — с ${pctInt}% първоначална вноска от ${downStr} евро и месечна вноска само ${monthlyStr} евро.`;
  }

  return {
    hasPrice: true,
    vatMode,
    vatStatusLabel,
    vatSuffix,
    rawPriceEur,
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
    downPaymentShortLabel,
    downPaymentValueText,
    monthlyValueText,
    spokenOfferSentence,
  };
}
