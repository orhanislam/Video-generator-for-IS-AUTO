import React, { useEffect, useMemo, useState } from "react";
import {
  CalendarClock,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileCode2,
  Film,
  Layers,
  Radar,
  RefreshCw,
  Search,
  ShieldCheck,
  Sun,
  Tag,
  Warehouse,
} from "lucide-react";
import type {
  CatalogWatcherConfig,
  CatalogWatcherState,
  ScanDiagnostics,
} from "../../shared/types";
import { calculateCarLeasingQuote } from "../../shared/leasing-calculator";
import {
  evaluateCarPriceFreshness,
  formatPriceDeltaEurBg,
  formatPriceEurBg,
  type PrintedPriceMarker,
} from "../../shared/price-tracker";
import type { ClientCarListing } from "../api";

interface InventoryViewProps {
  inventory: ClientCarListing[];
  diagnostics: ScanDiagnostics | null;
  watcher: CatalogWatcherState | null;
  runtimeMode: "node_server" | "static_cloud";
  scanState: {
    running: boolean;
    message: string;
    progress: number;
    currentPage?: number;
    totalPages?: number;
  };
  printedMap?: Record<string, PrintedPriceMarker>;
  activeSelectedCarId?: string | null;
  inlineRendererOpen?: boolean;
  onToggleInlineRenderer?: () => void;
  onOpenPricesTab?: () => void;
  onRunWatcherScan: (mode: "watch_new" | "full_all_pages") => void;
  onSaveWatcherConfig: (patch: Partial<CatalogWatcherConfig>) => Promise<void>;
  onSelectCarForClips: (car: ClientCarListing) => void;
  onSelectCarForStudio: (car: ClientCarListing) => void;
  onQuickRenderCar: (car: ClientCarListing) => void;
  onImportListing: (params: { url?: string; html?: string }) => Promise<void>;
  onToggleOutdoorManual: (carId: string, isOutdoor: boolean) => void;
}

const CARS_PER_UI_PAGE = 24;

export const InventoryView: React.FC<InventoryViewProps> = ({
  inventory,
  diagnostics,
  watcher,
  runtimeMode,
  scanState,
  printedMap = {},
  activeSelectedCarId,
  inlineRendererOpen = false,
  onToggleInlineRenderer,
  onOpenPricesTab,
  onRunWatcherScan,
  onSaveWatcherConfig,
  onSelectCarForClips,
  onSelectCarForStudio,
  onQuickRenderCar,
  onImportListing,
  onToggleOutdoorManual,
}) => {
  const [filterMode, setFilterMode] = useState<"outdoor" | "all" | "indoor">("outdoor");
  const [priceFilter, setPriceFilter] = useState<"all" | "changed" | "24h" | "7d" | "30d">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [uiPage, setUiPage] = useState(1);
  const [showAllOnOnePage, setShowAllOnOnePage] = useState(false);
  const [savingWatcher, setSavingWatcher] = useState(false);

  const [showImportModal, setShowImportModal] = useState(false);
  const [importUrl, setImportUrl] = useState("");
  const [importHtml, setImportHtml] = useState("");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");

  const outdoorCars = useMemo(() => inventory.filter((c) => c.isOutdoorDaylight), [inventory]);
  const indoorCars = useMemo(() => inventory.filter((c) => !c.isOutdoorDaylight), [inventory]);

  const filteredCars = useMemo(() => {
    const base =
      filterMode === "outdoor" ? outdoorCars : filterMode === "indoor" ? indoorCars : inventory;
    const now = Date.now();
    const afterPrice =
      priceFilter === "all"
        ? base
        : base.filter((c) => {
            const f = evaluateCarPriceFreshness(c, printedMap, now);
            if (priceFilter === "changed") return f.hasConfirmedPriceChange;
            if (priceFilter === "24h") return f.effectiveDaysAgo !== null && f.effectiveDaysAgo <= 1;
            if (priceFilter === "7d") return f.effectiveDaysAgo !== null && f.effectiveDaysAgo <= 7;
            if (priceFilter === "30d") return f.effectiveDaysAgo !== null && f.effectiveDaysAgo <= 30;
            return true;
          });
    const q = searchQuery.trim().toLowerCase();
    if (!q) return afterPrice;
    return afterPrice.filter((c) => {
      const hay = `${c.title} ${c.specs.make} ${c.specs.model} ${c.specs.fuel} ${c.specs.year} ${c.extras.join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [filterMode, priceFilter, outdoorCars, indoorCars, inventory, printedMap, searchQuery]);

  const totalUiPages = Math.max(1, Math.ceil(filteredCars.length / CARS_PER_UI_PAGE));
  const safeUiPage = Math.min(uiPage, totalUiPages);
  useEffect(() => {
    if (uiPage > totalUiPages) {
      setUiPage(totalUiPages);
    }
  }, [uiPage, totalUiPages]);
  const visibleCars = showAllOnOnePage
    ? filteredCars
    : filteredCars.slice((safeUiPage - 1) * CARS_PER_UI_PAGE, safeUiPage * CARS_PER_UI_PAGE);

  const handleWatcherPatch = async (patch: Partial<CatalogWatcherConfig>) => {
    setSavingWatcher(true);
    try {
      await onSaveWatcherConfig(patch);
    } finally {
      setSavingWatcher(false);
    }
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setImportError("");
    setImporting(true);
    try {
      await onImportListing({ url: importUrl, html: importHtml });
      setImportUrl("");
      setImportHtml("");
      setShowImportModal(false);
    } catch (err: any) {
      setImportError(err?.message || "Грешка при импорт");
    } finally {
      setImporting(false);
    }
  };

  const totalPagesCrawled = watcher?.totalPages || diagnostics?.totalPages || 0;
  const skippedUnderTent =
    watcher?.totalUnderTentSkipped || diagnostics?.skippedUnderTentCount || 0;
  const recentImportedEvents = (watcher?.recentEvents || [])
    .filter((ev) => ev.type === "imported" || ev.type === "cycle_done")
    .slice(0, 4);

  return (
    <section aria-label="Автопарк и постоянен скенер БЕЗ шатра">
      {!inlineRendererOpen && onToggleInlineRenderer && (
        <div className="panel inline-renderer-launcher" style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <span className="inline-launcher-icon">
              <Film size={18} />
            </span>
            <div>
              <strong style={{ fontSize: 14.5, display: "block" }}>
                Вграден Видео & Клип Рендер (на същата страница с обявите)
              </strong>
              <span style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                Всички клипове • AI разпознаване на Видеа & Интериор • Чист човешки глас • Звук на колата с ефект • Pro Color Grading
              </span>
            </div>
          </div>
          <button
            id="btn-open-inline-renderer"
            type="button"
            className="btn btn-primary"
            onClick={onToggleInlineRenderer}
          >
            <Film size={15} /> Отвори Рендера тук
          </button>
        </div>
      )}

      {/* Continuous Paginated БЕЗ ШАТРА Watcher Panel */}
      <div className="panel watcher-panel" style={{ marginBottom: 14 }}>
        <div className="watcher-panel-top">
          <div className="watcher-title-block">
            <div className="watcher-status-row">
              <span
                className={`watcher-live-pill ${
                  scanState.running ? "scanning" : watcher?.enabled ? "active" : "paused"
                }`}
              >
                <span className="status-dot" />
                {scanState.running
                  ? `ПРЕЛИСТВА СТР. ${scanState.currentPage || 1}/${scanState.totalPages || "?"}`
                  : watcher?.enabled
                    ? "АКТИВЕН ПОСТОЯНЕН СКАНЕР"
                    : "СКЕНЕРЪТ Е СПРЯН"}
              </span>
              <span className="watcher-mode-chip">
                {runtimeMode === "node_server"
                  ? "Сървърен режим • Живо прелистване"
                  : "Автоматичен 24/7 синхрон на обявите • IS AUTO Варна"}
              </span>
            </div>
            <h2 className="watcher-heading">
              <Radar size={18} style={{ color: "var(--brand-crimson)" }} />
              Постоянен скенер за нови обяви — Автоматичен филтър „БЕЗ шатра“
            </h2>
            <p className="watcher-subtitle">
              Автоматично прелиства всички страници на каталога, визуално разпознава чрез CLIP AI
              автомобилите, снимани на открито <strong>БЕЗ шатра / навес</strong>, и импортира само
              тях.
            </p>
          </div>

          <div className="watcher-controls">
            <button
              id="btn-toggle-watcher"
              type="button"
              className={`btn btn-sm ${watcher?.enabled ? "btn-emerald" : "btn-secondary"}`}
              disabled={savingWatcher}
              onClick={() => handleWatcherPatch({ enabled: !(watcher?.enabled ?? true) })}
            >
              {watcher?.enabled ? "Следене: ВКЛ." : "Следене: ИЗКЛ."}
            </button>

            <select
              id="select-watcher-interval"
              className="form-select"
              style={{ width: 148 }}
              disabled={savingWatcher}
              value={watcher?.intervalMinutes || 15}
              onChange={(e) => handleWatcherPatch({ intervalMinutes: Number(e.target.value) })}
              title="Интервал за автоматично прелистване на страниците"
            >
              <option value={5}>Проверка на 5 мин.</option>
              <option value={15}>Проверка на 15 мин.</option>
              <option value={30}>Проверка на 30 мин.</option>
              <option value={60}>Проверка на 60 мин.</option>
            </select>

            <button
              id="btn-watch-check-new"
              type="button"
              className="btn btn-primary"
              disabled={scanState.running}
              onClick={() => onRunWatcherScan("watch_new")}
            >
              <RefreshCw size={15} className={scanState.running ? "spin-icon" : ""} />
              {scanState.running
                ? "Прелистване..."
                : runtimeMode === "node_server"
                  ? "Провери за нови (всички стр.)"
                  : "Обнови новите БЕЗ шатра"}
            </button>

            {runtimeMode === "node_server" && (
              <button
                id="btn-watch-full-pages"
                type="button"
                className="btn btn-secondary"
                disabled={scanState.running}
                onClick={() => onRunWatcherScan("full_all_pages")}
                title="Прелиства отново всички страници и импортира всички коли БЕЗ шатра"
              >
                <Layers size={15} />
                Прелисти всички страници
              </button>
            )}
          </div>
        </div>

        <div className="watcher-metrics-row">
          <div className="watcher-stat">
            <span className="watcher-stat-label">Прелистени страници</span>
            <strong className="watcher-stat-val">
              {totalPagesCrawled > 0 ? `${totalPagesCrawled} стр.` : "Всички"}
            </strong>
          </div>
          <div className="watcher-stat highlight">
            <span className="watcher-stat-label">Импортирани БЕЗ шатра</span>
            <strong className="watcher-stat-val">{outdoorCars.length} коли</strong>
          </div>
          <div className="watcher-stat">
            <span className="watcher-stat-label">Разпознати и пропуснати под шатра</span>
            <strong className="watcher-stat-val">{skippedUnderTent} обяви</strong>
          </div>
          <div className="watcher-stat">
            <span className="watcher-stat-label">Последна проверка (София)</span>
            <strong className="watcher-stat-val">
              {watcher?.lastCheckedSofia || "Актуална"}
            </strong>
          </div>
        </div>

        {recentImportedEvents.length > 0 && (
          <div className="watcher-events-strip">
            {recentImportedEvents.map((ev) => (
              <div key={ev.id} className={`watcher-event-item ${ev.type}`}>
                <span className="watcher-event-time">{ev.sofiaTime}</span>
                <span>{ev.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Filter & Search Toolbar */}
      <div className="panel inventory-toolbar">
        <div className="toolbar-left">
          <div className="filter-segmented" role="tablist" aria-label="Филтър по тип снимки">
            <button
              id="filter-outdoor-only"
              type="button"
              className={filterMode === "outdoor" ? "active" : ""}
              onClick={() => {
                setFilterMode("outdoor");
                setUiPage(1);
              }}
            >
              Снимани БЕЗ шатра ({outdoorCars.length})
            </button>
            <button
              id="filter-all-cars"
              type="button"
              className={filterMode === "all" ? "active" : ""}
              onClick={() => {
                setFilterMode("all");
                setUiPage(1);
              }}
            >
              Всички импортирани ({inventory.length})
            </button>
            <button
              id="filter-indoor-rejected"
              type="button"
              className={filterMode === "indoor" ? "active" : ""}
              onClick={() => {
                setFilterMode("indoor");
                setUiPage(1);
              }}
            >
              Под шатра / Закрити ({indoorCars.length})
            </button>
          </div>
        </div>

        <div className="toolbar-right">
          <select
            id="inventory-price-filter"
            className="form-select"
            style={{ width: 205 }}
            value={priceFilter}
            onChange={(e) => {
              setPriceFilter(e.target.value as any);
              setUiPage(1);
            }}
            title="Филтър по последна промяна на цената / обновяване в isautovarna.mobile.bg"
          >
            <option value="all">Цени: Всички</option>
            <option value="changed">Сменена цена (потвърдено)</option>
            <option value="24h">Обновени днес / вчера</option>
            <option value="7d">Обновени последните 7 дни</option>
            <option value="30d">Обновени последните 30 дни</option>
          </select>

          {onOpenPricesTab && (
            <button
              id="btn-inventory-open-prices"
              type="button"
              className="btn btn-secondary"
              onClick={onOpenPricesTab}
              title="Отвори отделния екран за сменени цени и печат на A4 табели"
            >
              <Tag size={15} />
              Цени & Печат
            </button>
          )}

          <div className="search-input-wrap">
            <Search size={14} className="search-input-icon" />
            <input
              id="inventory-search-input"
              type="search"
              className="form-input search-input-field"
              placeholder="Търси марка, модел, година..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setUiPage(1);
              }}
            />
          </div>

          <button
            id="btn-open-import-modal"
            type="button"
            className="btn btn-secondary"
            onClick={() => setShowImportModal(true)}
          >
            <FileCode2 size={16} />
            Импорт URL / HTML
          </button>
        </div>
      </div>

      {scanState.running && (
        <div className="progress-strip">
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
            <strong>{scanState.message}</strong>
            <span style={{ fontFamily: "var(--font-mono)" }}>
              {scanState.currentPage && scanState.totalPages
                ? `Стр. ${scanState.currentPage}/${scanState.totalPages} • `
                : ""}
              {scanState.progress}%
            </span>
          </div>
          <div className="progress-bar-track">
            <div className="progress-bar-fill" style={{ width: `${scanState.progress}%` }} />
          </div>
        </div>
      )}

      {diagnostics && (
        <div className="alert-banner info">
          <div>
            <strong>Източник на автопарка: </strong>
            {diagnostics.activeSourceUsed === "mobile_bg"
              ? "Директно многостранично прелистване от isautovarna.mobile.bg"
              : diagnostics.activeSourceUsed === "bazar_bg_mirror"
                ? "Официално 1:1 огледало на isautovarna.mobile.bg (isautovarna.bazar.bg — всички страници) + CLIP Vision „БЕЗ шатра“"
                : "Официален каталог на Автокъща IS AUTO (isauto.net — всички страници) + CLIP Vision „БЕЗ шатра“"}
            {" — "}
            <span>
              Проверени <strong>{diagnostics.totalCandidatesFound}</strong> обяви (
              <strong>{diagnostics.pagesCrawled || 1}</strong>/
              <strong>{diagnostics.totalPages || 1}</strong> стр.):{" "}
              <strong>{diagnostics.outdoorSelectedCount}</strong> импортирани БЕЗ шатра,{" "}
              <strong>{diagnostics.skippedUnderTentCount ?? diagnostics.indoorRejectedCount}</strong>{" "}
              пропуснати под шатра / закрито.
            </span>
          </div>
          <a
            href={
              diagnostics.activeSourceUsed === "bazar_bg_mirror"
                ? "https://isautovarna.bazar.bg"
                : "https://isauto.net/avtomobili-i-djipove"
            }
            target="_blank"
            rel="noreferrer"
            className="btn btn-ghost btn-sm"
          >
            {diagnostics.activeSourceUsed === "bazar_bg_mirror" ? "isautovarna.bazar.bg" : "isauto.net"}{" "}
            <ExternalLink size={13} />
          </a>
        </div>
      )}

      {visibleCars.length === 0 ? (
        <div className="panel" style={{ padding: "48px 24px", textAlign: "center" }}>
          <Camera size={36} style={{ color: "var(--text-muted)", marginBottom: 10 }} />
          <h2 style={{ margin: "0 0 8px", fontSize: 18 }}>
            {scanState.running
              ? "Прелистване на страниците и разпознаване на коли БЕЗ шатра..."
              : searchQuery.trim()
                ? `Няма намерени коли за „${searchQuery.trim()}“`
                : "Няма автомобили в избрания филтър"}
          </h2>
          <p style={{ color: "var(--text-secondary)", maxWidth: 540, margin: "0 auto 18px" }}>
            Натиснете „Провери за нови (всички стр.)“, за да прелисти автоматично целия каталог и да
            импортира само колите, снимани БЕЗ шатра.
          </p>
          {!scanState.running && !searchQuery.trim() && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onRunWatcherScan("watch_new")}
            >
              <RefreshCw size={16} /> Провери всички страници сега
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="car-grid">
            {visibleCars.map((car) => {
              const heroPhoto =
                car.photos.find((p) => p.zone === "exterior" && !p.excluded) || car.photos[0];
              const extCount = car.photos.filter(
                (p) => p.zone === "exterior" && !p.excluded,
              ).length;
              const intCount = car.photos.filter(
                (p) => p.zone === "interior" && !p.excluded,
              ).length;
              const quote = calculateCarLeasingQuote(car);
              const priceFresh = evaluateCarPriceFreshness(car, printedMap);

              const isSelectedForRender =
                Boolean(inlineRendererOpen) && activeSelectedCarId === car.id;

              return (
                <article
                  key={car.id}
                  className={`car-card ${isSelectedForRender ? "selected-for-inline-render" : ""}`}
                >
                  <div className="car-card-media">
                    {heroPhoto && (
                      <img
                        src={heroPhoto.localPreviewUrl || heroPhoto.url}
                        alt={car.title}
                        loading="lazy"
                      />
                    )}
                    <div className="car-badges-top">
                      {car.isOutdoorDaylight ? (
                        <span className="badge badge-outdoor">
                          <Sun size={13} /> БЕЗ шатра • {Math.round(car.outdoorConfidence * 100)}%
                        </span>
                      ) : (
                        <span className="badge badge-indoor">
                          <Warehouse size={13} /> Под шатра / Закрито
                        </span>
                      )}

                      {priceFresh.hasConfirmedPriceChange && car.priceDeltaEur ? (
                        <span
                          className={`badge ${car.priceDeltaEur < 0 ? "badge-price-drop" : "badge-price-rise"}`}
                          title={`Стара цена: ${formatPriceEurBg(car.previousPriceEur || 0)} • ${car.priceChangedAtSofia || ""}`}
                        >
                          <Tag size={12} /> {formatPriceDeltaEurBg(car.priceDeltaEur)}
                        </span>
                      ) : car.publishedInfo ? (
                        <span
                          className="badge badge-published"
                          title={car.publishedInfo.publishedAtSofia}
                        >
                          <ShieldCheck size={13} /> Публикувана
                        </span>
                      ) : null}
                    </div>

                    <div className="car-badges-bottom">
                      <span className="price-tag">{quote.priceBadgeText}</span>
                      <span className="photo-split-tag">
                        {extCount} Външни • {intCount} Вътрешни
                      </span>
                    </div>
                  </div>

                  <div className="car-card-body">
                    <h3 className="car-card-title" title={car.title}>
                      {car.title}
                    </h3>

                    <div className="specs-row">
                      {car.specs.year > 0 && <span className="spec-chip">{car.specs.year} г.</span>}
                      {car.specs.powerHp > 0 && (
                        <span className="spec-chip">{car.specs.powerHp} к.с.</span>
                      )}
                      {car.specs.fuel && <span className="spec-chip">{car.specs.fuel}</span>}
                      {car.specs.transmission && (
                        <span className="spec-chip">{car.specs.transmission}</span>
                      )}
                      {car.specs.mileageKm > 0 && (
                        <span className="spec-chip">
                          {car.specs.mileageKm.toLocaleString("bg-BG").replace(/,/g, " ")} км
                        </span>
                      )}
                    </div>

                    {quote.hasPrice && (
                      <div className="leasing-offer-strip">
                        <div className="leasing-col">
                          <span className="leasing-label">20% първоначална</span>
                          <strong className="leasing-val">{quote.downPaymentValueText}</strong>
                        </div>
                        <div className="leasing-col highlight">
                          <span className="leasing-label">
                            Месечна вноска ({quote.termMonths} мес.)
                          </span>
                          <strong className="leasing-val">{quote.monthlyValueText}</strong>
                        </div>
                      </div>
                    )}

                    {(priceFresh.hasConfirmedPriceChange ||
                      (!priceFresh.isAutoRenewed && car.listingUpdatedLabel)) && (
                      <div className="car-price-freshness-strip">
                        <CalendarClock size={12} />
                        {priceFresh.hasConfirmedPriceChange && car.previousPriceEur ? (
                          <span>
                            <strong>Нова цена</strong> (от{" "}
                            <del>{formatPriceEurBg(car.previousPriceEur)}</del>) •{" "}
                            {car.priceChangedAtSofia || priceFresh.relativeTimeBg}
                          </span>
                        ) : (
                          <span>
                            mobile.bg: <strong>{car.listingUpdatedLabel}</strong>
                          </span>
                        )}
                      </div>
                    )}

                    <p className="car-outdoor-note">{car.outdoorSummary}</p>

                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <a
                        href={car.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          fontSize: 12,
                          color: "var(--text-secondary)",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                        }}
                      >
                        Оригинална обява <ExternalLink size={12} />
                      </a>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => onToggleOutdoorManual(car.id, !car.isOutdoorDaylight)}
                        title="Ръчна промяна на БЕЗ шатра статуса"
                      >
                        {car.isOutdoorDaylight ? "Маркирай под шатра" : "Одобри БЕЗ шатра"}
                      </button>
                    </div>

                    <div className="car-card-actions">
                      <button
                        id={`btn-render-clips-${car.id}`}
                        type="button"
                        className="btn btn-primary"
                        onClick={() => onSelectCarForClips(car)}
                        title="Отваря рендера с видео клипове директно тук на същата страница с тази обява"
                      >
                        <Film size={15} />{" "}
                        {isSelectedForRender ? "Избрана в Рендера" : "Рендер тук (Клипове)"}
                      </button>
                      <button
                        id={`btn-open-studio-${car.id}`}
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => onSelectCarForStudio(car)}
                        title="Отвори Видео Студио със снимките от обявата"
                      >
                        <CheckCircle2 size={15} /> Снимки Студио
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {filteredCars.length > CARS_PER_UI_PAGE && (
            <div className="panel pagination-bar">
              <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                Показани{" "}
                <strong>
                  {showAllOnOnePage
                    ? `1–${filteredCars.length}`
                    : `${(safeUiPage - 1) * CARS_PER_UI_PAGE + 1}–${Math.min(
                        filteredCars.length,
                        safeUiPage * CARS_PER_UI_PAGE,
                      )}`}
                </strong>{" "}
                от <strong>{filteredCars.length}</strong> автомобила
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {!showAllOnOnePage && (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={safeUiPage <= 1}
                      onClick={() => {
                        setUiPage((p) => Math.max(1, Math.min(p, totalUiPages) - 1));
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }}
                    >
                      <ChevronLeft size={14} /> Предишна
                    </button>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 13, padding: "0 6px" }}>
                      Стр. {safeUiPage} / {totalUiPages}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={safeUiPage >= totalUiPages}
                      onClick={() => {
                        setUiPage((p) => Math.min(totalUiPages, Math.min(p, totalUiPages) + 1));
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }}
                    >
                      Следваща <ChevronRight size={14} />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShowAllOnOnePage((v) => !v)}
                >
                  {showAllOnOnePage ? "По страници (24)" : `Покажи всички (${filteredCars.length})`}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {showImportModal && (
        <div className="modal-backdrop" onClick={() => setShowImportModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <div>
                <h2>Директен импорт на обява от mobile.bg / isauto.net</h2>
                <p>Поставете линк към обява или HTML кода (Ctrl+U)</p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowImportModal(false)}
              >
                Затвори
              </button>
            </div>
            <form
              className="panel-body"
              onSubmit={handleImportSubmit}
              style={{ display: "flex", flexDirection: "column", gap: 14 }}
            >
              {importError && <div className="alert-banner error">{importError}</div>}

              <div className="form-group">
                <label className="form-label" htmlFor="import-url-input">
                  URL адрес на обявата
                </label>
                <input
                  id="import-url-input"
                  className="form-input"
                  placeholder="https://isauto.net/avtomobili-i-djipove/... или mobile.bg/obiava-..."
                  value={importUrl}
                  onChange={(e) => setImportUrl(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="import-html-input">
                  HTML код на страницата (препоръчително при чуждестранен облачен сървър)
                </label>
                <textarea
                  id="import-html-input"
                  className="segment-textarea"
                  style={{ minHeight: 130, fontFamily: "var(--font-mono)", fontSize: 12 }}
                  placeholder="Поставете HTML изходния код от View Page Source (Ctrl+U)..."
                  value={importHtml}
                  onChange={(e) => setImportHtml(e.target.value)}
                />
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setShowImportModal(false)}
                >
                  Отказ
                </button>
                <button
                  id="btn-confirm-import"
                  type="submit"
                  className="btn btn-primary"
                  disabled={importing}
                >
                  {importing ? "Анализиране на снимки..." : "Импортирай и класифицирай"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};
