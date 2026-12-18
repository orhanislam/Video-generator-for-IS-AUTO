import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  CalendarClock,
  Check,
  CheckSquare,
  ExternalLink,
  FileSpreadsheet,
  Film,
  Printer,
  RefreshCw,
  Search,
  Square,
  Tag,
  TrendingDown,
} from "lucide-react";
import { calculateCarLeasingQuote } from "../../shared/leasing-calculator";
import {
  evaluateCarPriceFreshness,
  filterAndSortOutdoorCarsForPrices,
  formatPriceDeltaEurBg,
  formatPriceEurBg,
  formatSofiaDateTime,
  type PriceChangeFilterMode,
  type PriceChangeSortMode,
  type PrintedPriceMarker,
} from "../../shared/price-tracker";
import type { ClientCarListing } from "../api";

interface PriceChangesViewProps {
  inventory: ClientCarListing[];
  runtimeMode: "node_server" | "static_cloud";
  printedMap: Record<string, PrintedPriceMarker>;
  onTogglePrinted: (car: ClientCarListing) => void;
  onMarkManyPrinted: (cars: ClientCarListing[]) => void;
  onCheckPricesNow: () => Promise<{
    priceChangesCount: number;
    matchedOutdoorCount: number;
    checkedAt: number;
  }>;
  onSelectCarForStudio: (car: ClientCarListing) => void;
}

type PrintSheetMode = "summary_table" | "windshield_cards";

export const PriceChangesView: React.FC<PriceChangesViewProps> = ({
  inventory,
  runtimeMode,
  printedMap,
  onTogglePrinted,
  onMarkManyPrinted,
  onCheckPricesNow,
  onSelectCarForStudio,
}) => {
  const [filterMode, setFilterMode] = useState<PriceChangeFilterMode>("all");
  const [sortMode, setSortMode] = useState<PriceChangeSortMode>("recent_activity");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [checkingPrices, setCheckingPrices] = useState(false);
  const [checkBanner, setCheckBanner] = useState<string>("");
  const [printMode, setPrintMode] = useState<PrintSheetMode>("summary_table");
  const [printCarsOverride, setPrintCarsOverride] = useState<ClientCarListing[] | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
  }, [inventory]);

  useEffect(() => {
    const onAfterPrint = () => setPrintCarsOverride(null);
    window.addEventListener("afterprint", onAfterPrint);
    return () => window.removeEventListener("afterprint", onAfterPrint);
  }, []);

  useEffect(() => {
    setPrintCarsOverride(null);
  }, [filterMode, sortMode, searchQuery, selectedIds]);

  const outdoorCars = useMemo(() => inventory.filter((c) => c.isOutdoorDaylight), [inventory]);

  const counts = useMemo(() => {
    let confirmed = 0;
    let needsPrint = 0;
    let last24h = 0;
    let last3d = 0;
    let last7d = 0;
    let last30d = 0;
    let autoRenew = 0;
    let older30d = 0;
    let lastCheckedAt = 0;

    for (const c of outdoorCars) {
      if (c.priceLastCheckedAt && c.priceLastCheckedAt > lastCheckedAt) {
        lastCheckedAt = c.priceLastCheckedAt;
      }
      const f = evaluateCarPriceFreshness(c, printedMap, nowMs);
      if (f.hasConfirmedPriceChange) confirmed++;
      if (f.needsNewPrint) needsPrint++;
      if (f.isAutoRenewed) autoRenew++;
      if (f.effectiveDaysAgo !== null && f.effectiveDaysAgo <= 1) last24h++;
      if (f.effectiveDaysAgo !== null && f.effectiveDaysAgo <= 3) last3d++;
      if (f.effectiveDaysAgo !== null && f.effectiveDaysAgo <= 7) last7d++;
      if (f.effectiveDaysAgo !== null && f.effectiveDaysAgo <= 30) last30d++;
      if (!f.isAutoRenewed && (f.effectiveDaysAgo === null || f.effectiveDaysAgo > 30)) older30d++;
    }
    return {
      total: outdoorCars.length,
      confirmed,
      needsPrint,
      last24h,
      last3d,
      last7d,
      last30d,
      autoRenew,
      older30d,
      lastCheckedAt,
    };
  }, [outdoorCars, printedMap, nowMs]);

  const rows = useMemo(
    () =>
      filterAndSortOutdoorCarsForPrices(
        inventory,
        filterMode,
        sortMode,
        searchQuery,
        printedMap,
        nowMs,
      ),
    [inventory, filterMode, sortMode, searchQuery, printedMap, nowMs],
  );

  const selectedCars = useMemo(
    () => rows.filter((r) => selectedIds.has(r.car.id)).map((r) => r.car),
    [rows, selectedIds],
  );

  const carsForBatchPrint = useMemo(() => {
    if (printCarsOverride && printCarsOverride.length > 0) return printCarsOverride;
    if (selectedCars.length > 0) return selectedCars;
    // If nothing explicitly checked, print confirmed unprinted changes if on "all", else current filtered rows
    if (filterMode === "all") {
      const changed = rows.filter((r) => r.freshness.hasConfirmedPriceChange).map((r) => r.car);
      if (changed.length > 0) return changed;
    }
    return rows.slice(0, 40).map((r) => r.car);
  }, [printCarsOverride, selectedCars, filterMode, rows]);

  const triggerPrint = (mode: PrintSheetMode, specificCars?: ClientCarListing[]) => {
    setPrintMode(mode);
    setPrintCarsOverride(specificCars && specificCars.length > 0 ? specificCars : null);
    window.setTimeout(() => {
      window.print();
    }, 80);
  };

  const handleToggleSelect = (carId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(carId)) next.delete(carId);
      else next.add(carId);
      return next;
    });
  };

  const handleSelectConfirmedChanges = () => {
    const ids = new Set(
      rows
        .filter((r) => r.freshness.hasConfirmedPriceChange || r.freshness.needsNewPrint)
        .map((r) => r.car.id),
    );
    setSelectedIds(ids);
  };

  const handleCheckPricesClick = async () => {
    setCheckingPrices(true);
    setCheckBanner("");
    try {
      const res = await onCheckPricesNow();
      setNowMs(res.checkedAt || Date.now());
      setCheckBanner(
        runtimeMode === "node_server"
          ? `Проверени ${res.matchedOutdoorCount} коли БЕЗ шатра в isautovarna.mobile.bg — засечени ${res.priceChangesCount} нови промени в цените (${formatSofiaDateTime(res.checkedAt, true)}).`
          : `Синхронизирано с последния 24/7 облачен запис (${res.matchedOutdoorCount} коли БЕЗ шатра, ${res.priceChangesCount} с потвърдена промяна в цената).`,
      );
    } catch (err: any) {
      setCheckBanner(`Грешка при проверка на цените: ${err?.message || err}`);
    } finally {
      setCheckingPrices(false);
    }
  };

  return (
    <section aria-label="Контрол на сменени цени и печат на ценови табели">
      {/* Main Interactive Screen UI (hidden when printing) */}
      <div className="no-print">
        {/* Top Hero / Control Panel */}
        <div className="panel watcher-panel" style={{ marginBottom: 14 }}>
          <div className="watcher-panel-top">
            <div className="watcher-title-block">
              <div className="watcher-status-row">
                <span className="watcher-live-pill active">
                  <span className="status-dot" />
                  СЛЕДЕНЕ НА ЦЕНИ • САМО КОЛИ БЕЗ ШАТРА ({counts.total})
                </span>
                <span className="watcher-mode-chip">
                  Източник: isautovarna.mobile.bg (1:1 огледало)
                </span>
              </div>
              <h2 className="watcher-heading">
                <Tag size={18} style={{ color: "var(--brand-crimson)" }} />
                Сменени цени & Печат на нови ценови табели (БЕЗ шатра)
              </h2>
              <p className="watcher-subtitle">
                Показва кога последно е променяна цената или обновявана обявата в{" "}
                <strong>isautovarna.mobile.bg</strong> на колите <strong>БЕЗ шатра</strong>, за да
                виждате веднага за кои автомобили трябва да принтирате нови цени за автокъщата.
              </p>
            </div>

            <div className="watcher-controls">
              <button
                id="btn-check-prices-now"
                type="button"
                className="btn btn-primary"
                disabled={checkingPrices}
                onClick={handleCheckPricesClick}
              >
                <RefreshCw size={15} className={checkingPrices ? "spin-icon" : ""} />
                {checkingPrices
                  ? "Проверка..."
                  : runtimeMode === "node_server"
                    ? "Провери цените в mobile.bg"
                    : "Обнови цените сега"}
              </button>

              <button
                id="btn-print-price-list"
                type="button"
                className="btn btn-secondary"
                disabled={carsForBatchPrint.length === 0}
                onClick={() => triggerPrint("summary_table")}
                title="Принтира компактен A4 списък със старите и новите цени за сравнение"
              >
                <FileSpreadsheet size={15} />
                Печат списък ({carsForBatchPrint.length})
              </button>

              <button
                id="btn-print-windshield-cards"
                type="button"
                className="btn btn-emerald"
                disabled={carsForBatchPrint.length === 0}
                onClick={() => triggerPrint("windshield_cards")}
                title="Принтира готови A4 ценови табели (1 кола на лист) за стъклото на автомобила"
              >
                <Printer size={15} />
                Табели A4 ({carsForBatchPrint.length})
              </button>
            </div>
          </div>

          {/* 4 Clickable KPI Summary Cards */}
          <div className="watcher-metrics-row price-kpi-grid">
            <button
              type="button"
              className={`watcher-stat price-kpi-btn ${filterMode === "confirmed_changed" ? "active-kpi" : ""}`}
              onClick={() => setFilterMode("confirmed_changed")}
            >
              <span className="watcher-stat-label">Потвърдено сменена цена</span>
              <strong className="watcher-stat-val" style={{ color: "var(--status-emerald)" }}>
                {counts.confirmed} коли
              </strong>
              <span className="price-kpi-sub">Стара → Нова цена</span>
            </button>

            <button
              type="button"
              className={`watcher-stat price-kpi-btn highlight ${filterMode === "needs_print" ? "active-kpi" : ""}`}
              onClick={() => setFilterMode("needs_print")}
            >
              <span className="watcher-stat-label">Чакат печат (нова цена)</span>
              <strong className="watcher-stat-val" style={{ color: "var(--status-amber)" }}>
                {counts.needsPrint} коли
              </strong>
              <span className="price-kpi-sub">Неотпечатани табели</span>
            </button>

            <button
              type="button"
              className={`watcher-stat price-kpi-btn ${filterMode === "last_24h" ? "active-kpi" : ""}`}
              onClick={() => setFilterMode("last_24h")}
            >
              <span className="watcher-stat-label">Реални редакции днес / вчера</span>
              <strong className="watcher-stat-val">{counts.last24h} коли</strong>
              <span className="price-kpi-sub">без нощните 01:xx авто-обновявания</span>
            </button>

            <button
              type="button"
              className={`watcher-stat price-kpi-btn ${filterMode === "last_7d" ? "active-kpi" : ""}`}
              onClick={() => setFilterMode("last_7d")}
            >
              <span className="watcher-stat-label">Редактирани последните 7 дни</span>
              <strong className="watcher-stat-val">{counts.last7d} коли</strong>
              <span className="price-kpi-sub">
                {counts.lastCheckedAt
                  ? `Проверено: ${formatSofiaDateTime(counts.lastCheckedAt, true)}`
                  : "Автоматична проверка на 30 мин."}
              </span>
            </button>
          </div>

          {checkBanner && (
            <div className="alert-banner info" style={{ marginTop: 10, marginBottom: 0 }}>
              {checkBanner}
            </div>
          )}
        </div>

        {/* Filter Pills + Sort + Search Bar */}
        <div className="panel price-filter-bar">
          <div className="price-filter-chips" role="tablist" aria-label="Филтър по дата на промяна на цената">
            {(
              [
                { id: "all", label: `Всички БЕЗ шатра (${counts.total})` },
                { id: "confirmed_changed", label: `Сменена цена (${counts.confirmed})`, accent: true },
                { id: "needs_print", label: `За печат (${counts.needsPrint})`, warn: true },
                { id: "last_24h", label: `Днес / Вчера (${counts.last24h})` },
                { id: "last_3d", label: `Последни 3 дни (${counts.last3d})` },
                { id: "last_7d", label: `Последни 7 дни (${counts.last7d})` },
                { id: "last_30d", label: `Последни 30 дни (${counts.last30d})` },
                { id: "older_30d", label: `Над 30 дни (${counts.older30d})` },
                { id: "auto_renew", label: `Авто-обновени (${counts.autoRenew})` },
              ] as Array<{
                id: PriceChangeFilterMode;
                label: string;
                accent?: boolean;
                warn?: boolean;
              }>
            ).map((chip) => (
              <button
                key={chip.id}
                id={`price-filter-${chip.id}`}
                type="button"
                className={`price-chip-btn ${filterMode === chip.id ? "active" : ""} ${
                  chip.accent ? "chip-accent" : ""
                } ${chip.warn ? "chip-warn" : ""}`}
                onClick={() => setFilterMode(chip.id)}
              >
                {chip.label}
              </button>
            ))}
          </div>

          <div className="price-filter-controls">
            <div className="search-input-wrap" style={{ flex: 1, minWidth: 210 }}>
              <Search size={14} className="search-input-icon" />
              <input
                id="price-search-input"
                type="search"
                className="form-input search-input-field"
                placeholder="Търси марка, модел, година, цена..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <select
              id="price-sort-select"
              className="form-select"
              style={{ width: 245 }}
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as PriceChangeSortMode)}
            >
              <option value="recent_activity">Сортирай: Най-скоро сменена / обновена</option>
              <option value="biggest_drop">Сортирай: Най-голямо намаление (€)</option>
              <option value="biggest_increase">Сортирай: Най-голямо увеличение (€)</option>
              <option value="price_desc">Сортирай: Цена (висока → ниска)</option>
              <option value="price_asc">Сортирай: Цена (ниска → висока)</option>
            </select>

            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={handleSelectConfirmedChanges}
              disabled={counts.confirmed === 0}
              title="Избира всички коли с потвърдено сменена цена"
            >
              <TrendingDown size={14} /> Избери сменените
            </button>

            {selectedCars.length > 0 && (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    onMarkManyPrinted(selectedCars);
                    setSelectedIds(new Set());
                  }}
                >
                  <Check size={14} /> Маркирай {selectedCars.length} отпечатани
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setSelectedIds(new Set())}
                >
                  Изчисти ({selectedCars.length})
                </button>
              </>
            )}
          </div>
        </div>

        {/* Explanatory note about confirmed price diff vs genuine dealer edits vs nightly auto-renewals */}
        <div className="alert-banner info" style={{ marginBottom: 14, fontSize: 12.5 }}>
          <div>
            <strong>100% точни цени от isautovarna.mobile.bg:</strong> Маркерът{" "}
            <strong style={{ color: "var(--status-emerald)" }}>„Сменена цена“</strong> се появява{" "}
            <strong>само</strong> при реално засечена разлика (≥ 50 €) по точно същата обява в{" "}
            <code>isautovarna.mobile.bg</code> (никога от стари цени в <code>isauto.net</code> или
            съвпадения на сходни модели). Нощните автоматични презареждания в 01:xx ч. са отделени в{" "}
            <strong>„Авто-обновени“</strong>, за да виждате в „Днес / Вчера“ само реални редакции.
          </div>
        </div>

        {/* Main Price Changes List */}
        {rows.length === 0 ? (
          <div className="panel" style={{ padding: "42px 24px", textAlign: "center" }}>
            <CalendarClock size={34} style={{ color: "var(--text-muted)", marginBottom: 10 }} />
            <h3 style={{ margin: "0 0 6px" }}>Няма автомобили в избрания ценови филтър</h3>
            <p style={{ color: "var(--text-secondary)", margin: "0 0 16px" }}>
              Изберете друг период (напр. „Днес / Вчера“ или „Всички БЕЗ шатра“) или натиснете
              „Провери цените“.
            </p>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setFilterMode("all");
                setSearchQuery("");
              }}
            >
              Покажи всички {counts.total} коли БЕЗ шатра
            </button>
          </div>
        ) : (
          <div className="panel price-table-panel">
            <div className="price-table-head">
              <span>Автомобил (БЕЗ шатра)</span>
              <span>Актуална цена & Промяна</span>
              <span>Последна промяна / Обновена в mobile.bg</span>
              <span style={{ textAlign: "right" }}>Печат & Действия</span>
            </div>

            <div className="price-rows-list">
              {rows.map(({ car, freshness }) => {
                const quote = calculateCarLeasingQuote(car);
                const heroPhoto =
                  car.photos.find((p) => p.zone === "exterior" && !p.excluded) || car.photos[0];
                const isSelected = selectedIds.has(car.id);
                const delta = car.priceDeltaEur || 0;
                const isDrop = freshness.hasConfirmedPriceChange && delta < 0;
                const isRise = freshness.hasConfirmedPriceChange && delta > 0;

                return (
                  <div
                    key={car.id}
                    className={`price-row-item ${
                      freshness.needsNewPrint
                        ? "row-needs-print"
                        : freshness.hasConfirmedPriceChange
                          ? "row-confirmed"
                          : ""
                    }`}
                  >
                    {/* Col 1: Select + Thumbnail + Title */}
                    <div className="price-row-car">
                      <button
                        type="button"
                        className="price-check-btn"
                        onClick={() => handleToggleSelect(car.id)}
                        aria-label={`Избери ${car.title} за печат`}
                      >
                        {isSelected ? (
                          <CheckSquare size={17} style={{ color: "var(--brand-crimson)" }} />
                        ) : (
                          <Square size={17} style={{ color: "var(--text-muted)" }} />
                        )}
                      </button>

                      {heroPhoto && (
                        <img
                          src={heroPhoto.localPreviewUrl || heroPhoto.url}
                          alt={car.title}
                          className="price-row-thumb"
                          loading="lazy"
                        />
                      )}

                      <div className="price-row-meta">
                        <div className="price-row-title" title={car.title}>
                          {car.title}
                        </div>
                        <div className="price-row-specs">
                          {car.specs.year > 0 && <span>{car.specs.year} г.</span>}
                          {car.specs.powerHp > 0 && <span>{car.specs.powerHp} к.с.</span>}
                          {car.specs.fuel && <span>{car.specs.fuel}</span>}
                          {car.specs.mileageKm > 0 && (
                            <span>
                              {car.specs.mileageKm.toLocaleString("bg-BG").replace(/,/g, " ")} км
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Col 2: Current Price + Old Price + Delta */}
                    <div className="price-row-pricing">
                      <div className="price-current-line">
                        <strong className="price-current-val">{quote.priceBadgeText}</strong>
                        {freshness.hasConfirmedPriceChange && (
                          <span className={`price-delta-badge ${isDrop ? "drop" : isRise ? "rise" : ""}`}>
                            {isDrop ? <ArrowDownRight size={13} /> : <ArrowUpRight size={13} />}
                            {formatPriceDeltaEurBg(delta)}
                          </span>
                        )}
                      </div>

                      {freshness.hasConfirmedPriceChange && car.previousPriceEur ? (
                        <div className="price-old-line">
                          <span>Стара цена:</span>{" "}
                          <del>{formatPriceEurBg(car.previousPriceEur)}</del>
                        </div>
                      ) : (
                        quote.hasPrice && (
                          <div className="price-leasing-mini">
                            Лизинг: <strong>{quote.downPaymentValueText}</strong> •{" "}
                            <strong>{quote.monthlyValueText}</strong>
                          </div>
                        )
                      )}
                    </div>

                    {/* Col 3: Date of price change / mobile.bg update */}
                    <div className="price-row-timing">
                      {freshness.hasConfirmedPriceChange ? (
                        <>
                          <span className="timing-pill confirmed">
                            Сменена цена • {freshness.relativeTimeBg}
                          </span>
                          <div className="timing-sub">
                            {car.priceChangedAtSofia ||
                              (car.priceChangedAt
                                ? formatSofiaDateTime(car.priceChangedAt, true)
                                : "")}
                          </div>
                        </>
                      ) : freshness.isAutoRenewed ? (
                        <>
                          <span className="timing-pill stale">
                            <CalendarClock size={12} />
                            {freshness.primaryStatusLabel}
                          </span>
                          <div className="timing-sub">
                            Нощно авто-презареждане ({car.listingUpdatedLabel || "01:xx ч."})
                          </div>
                        </>
                      ) : (
                        <>
                          <span
                            className={`timing-pill ${
                              freshness.effectiveDaysAgo !== null && freshness.effectiveDaysAgo <= 1
                                ? "fresh-24h"
                                : freshness.effectiveDaysAgo !== null && freshness.effectiveDaysAgo <= 7
                                  ? "fresh-7d"
                                  : "stale"
                            }`}
                          >
                            <CalendarClock size={12} />
                            {freshness.primaryStatusLabel}
                          </span>
                          <div className="timing-sub">
                            {!freshness.hasLiveMirrorBaseline
                              ? "Няма активна обява в isautovarna.mobile.bg"
                              : car.listingUpdatedLabel
                                ? `mobile.bg: ${car.listingUpdatedLabel}`
                                : "Без дата за промяна"}
                          </div>
                        </>
                      )}
                    </div>

                    {/* Col 4: Print status & actions */}
                    <div className="price-row-actions">
                      <button
                        type="button"
                        className={`btn btn-sm ${
                          freshness.isPrintedAtCurrentPrice
                            ? "btn-emerald"
                            : freshness.needsNewPrint
                              ? "btn-amber"
                              : "btn-secondary"
                        }`}
                        onClick={() => onTogglePrinted(car)}
                        title={
                          freshness.isPrintedAtCurrentPrice
                            ? "Отпечатана за текущата цена (натиснете за отмяна)"
                            : "Маркирай, че новата ценова табела е вече отпечатана"
                        }
                      >
                        <Check size={13} />
                        {freshness.isPrintedAtCurrentPrice
                          ? "Отпечатана"
                          : freshness.needsNewPrint
                            ? "За печат!"
                            : "Маркирай печат"}
                      </button>

                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => triggerPrint("windshield_cards", [car])}
                        title="Отпечатай A4 табела за предното стъкло на този автомобил"
                      >
                        <Printer size={13} /> Табела A4
                      </button>

                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => onSelectCarForStudio(car)}
                        title="Отвори във Видео Студио"
                      >
                        <Film size={13} />
                      </button>

                      <a
                        href={car.mobileBgUrl && car.mobileBgUrl.includes("obiava-") ? car.mobileBgUrl : car.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-ghost btn-sm"
                        title="Отвори обявата в isautovarna.mobile.bg / bazar.bg"
                      >
                        <ExternalLink size={13} />
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Dedicated White-Paper A4 Print View (visible ONLY when printing via window.print()) */}
      <div className="print-only-sheet" aria-hidden="true">
        {printMode === "summary_table" ? (
          <div className="print-summary-page">
            <div className="print-header">
              <div>
                <div className="print-brand">
                  <span style={{ color: "#d61f2c" }}>IS</span> AUTO ВАРНА — АКТУАЛНИ ЦЕНИ (БЕЗ ШАТРА)
                </div>
                <div className="print-sub">
                  Варна, Бизнес парк сграда Б6 • Тел: 0899 266 666 • isautovarna.mobile.bg
                </div>
              </div>
              <div className="print-date">
                Отпечатан: <strong>{formatSofiaDateTime(nowMs, true)}</strong>
                <br />
                Брой автомобили: <strong>{carsForBatchPrint.length}</strong>
              </div>
            </div>

            <table className="print-table">
              <thead>
                <tr>
                  <th>№</th>
                  <th>Автомобил / Данни</th>
                  <th>Стара цена</th>
                  <th>Нова / Актуална цена</th>
                  <th>20% Първоначална / Месечна (60м)</th>
                  <th>Обновена в mobile.bg</th>
                  <th>Отпеч.</th>
                </tr>
              </thead>
              <tbody>
                {carsForBatchPrint.map((car, idx) => {
                  const quote = calculateCarLeasingQuote(car);
                  const f = evaluateCarPriceFreshness(car, printedMap, nowMs);
                  return (
                    <tr key={`pr_${car.id}`}>
                      <td>{idx + 1}</td>
                      <td>
                        <strong>{car.title}</strong>
                        <div style={{ fontSize: 10, color: "#444" }}>
                          {car.specs.year ? `${car.specs.year} г.` : ""}{" "}
                          {car.specs.powerHp ? `• ${car.specs.powerHp} к.с.` : ""}{" "}
                          {car.specs.fuel ? `• ${car.specs.fuel}` : ""}{" "}
                          {car.specs.mileageKm
                            ? `• ${car.specs.mileageKm.toLocaleString("bg-BG").replace(/,/g, " ")} км`
                            : ""}
                        </div>
                      </td>
                      <td>
                        {f.hasConfirmedPriceChange && car.previousPriceEur ? (
                          <del>{formatPriceEurBg(car.previousPriceEur)}</del>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        <strong style={{ fontSize: 13 }}>{quote.priceBadgeText}</strong>
                        {f.hasConfirmedPriceChange && car.priceDeltaEur ? (
                          <div style={{ fontSize: 10, fontWeight: 700 }}>
                            ({formatPriceDeltaEurBg(car.priceDeltaEur)})
                          </div>
                        ) : null}
                      </td>
                      <td style={{ fontSize: 11 }}>
                        {quote.hasPrice ? (
                          <>
                            {quote.downPaymentValueText}
                            <br />
                            {quote.monthlyValueText}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td style={{ fontSize: 11 }}>
                        {f.hasConfirmedPriceChange
                          ? car.priceChangedAtSofia || "—"
                          : f.isAutoRenewed
                            ? "Авто-обновена (без промяна)"
                            : !f.hasLiveMirrorBaseline
                              ? "Само в isauto.net"
                              : car.listingUpdatedLabel || "—"}
                      </td>
                      <td style={{ textAlign: "center", fontSize: 15 }}>☐</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="print-windshield-deck">
            {carsForBatchPrint.map((car) => {
              const quote = calculateCarLeasingQuote(car);
              const f = evaluateCarPriceFreshness(car, printedMap, nowMs);
              return (
                <div key={`card_${car.id}`} className="windshield-card-page">
                  <div className="ws-top-brand">
                    <span className="ws-logo">
                      <span style={{ color: "#d61f2c" }}>IS</span> AUTO ВАРНА
                    </span>
                    <span className="ws-tagline">ВНОС • ПРОДАЖБА • СОБСТВЕН ЛИЗИНГ • БАРТЕР</span>
                  </div>

                  <h1 className="ws-car-title">{car.title}</h1>

                  <div className="ws-price-box">
                    {f.hasConfirmedPriceChange && car.previousPriceEur ? (
                      <div className="ws-old-price">
                        Стара цена: <del>{formatPriceEurBg(car.previousPriceEur)}</del>{" "}
                        {car.priceDeltaEur ? `(${formatPriceDeltaEurBg(car.priceDeltaEur)})` : ""}
                      </div>
                    ) : null}
                    <div className="ws-new-price">{quote.priceBadgeText}</div>
                    {quote.hasPrice && (
                      <div className="ws-vat-note">{quote.vatStatusLabel}</div>
                    )}
                  </div>

                  <div className="ws-specs-grid">
                    {car.specs.year > 0 && (
                      <div className="ws-spec-cell">
                        <span>Година</span>
                        <strong>{car.specs.year} г.</strong>
                      </div>
                    )}
                    {car.specs.powerHp > 0 && (
                      <div className="ws-spec-cell">
                        <span>Мощност</span>
                        <strong>{car.specs.powerHp} к.с.</strong>
                      </div>
                    )}
                    {car.specs.fuel && (
                      <div className="ws-spec-cell">
                        <span>Двигател</span>
                        <strong>{car.specs.fuel}</strong>
                      </div>
                    )}
                    {car.specs.transmission && (
                      <div className="ws-spec-cell">
                        <span>Скоростна кутия</span>
                        <strong>{car.specs.transmission}</strong>
                      </div>
                    )}
                    {car.specs.mileageKm > 0 && (
                      <div className="ws-spec-cell">
                        <span>Пробег</span>
                        <strong>
                          {car.specs.mileageKm.toLocaleString("bg-BG").replace(/,/g, " ")} км
                        </strong>
                      </div>
                    )}
                    {car.specs.color && (
                      <div className="ws-spec-cell">
                        <span>Цвят</span>
                        <strong>{car.specs.color}</strong>
                      </div>
                    )}
                  </div>

                  {quote.hasPrice && (
                    <div className="ws-leasing-box">
                      <div className="ws-leasing-title">
                        СОБСТВЕН ЛИЗИНГ БЕЗ ДОКАЗВАНЕ НА ДОХОДИ — ОДОБРЕНИЕ ДО 30 МИН.
                      </div>
                      <div className="ws-leasing-cols">
                        <div>
                          <span>20% Първоначална вноска</span>
                          <strong>{quote.downPaymentValueText}</strong>
                        </div>
                        <div>
                          <span>Месечна вноска ({quote.termMonths} мес.)</span>
                          <strong>{quote.monthlyValueText}</strong>
                        </div>
                      </div>
                    </div>
                  )}

                  {car.extras.length > 0 && (
                    <div className="ws-extras">
                      <strong>Основно оборудване:</strong> {car.extras.slice(0, 14).join(" • ")}
                    </div>
                  )}

                  <div className="ws-footer">
                    <div>Варна, Бизнес парк сграда Б6 • Тел: 0899 266 666</div>
                    <div>
                      Актуална цена към {formatSofiaDateTime(nowMs, false)} • isautovarna.mobile.bg
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};
