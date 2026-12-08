import React, { useState } from "react";
import {
  Camera,
  CheckCircle2,
  ExternalLink,
  FileCode2,
  Film,
  RefreshCw,
  ShieldCheck,
  Sun,
  Warehouse,
} from "lucide-react";
import type { ScanDiagnostics } from "../../shared/types";
import { calculateCarLeasingQuote } from "../../shared/leasing-calculator";
import type { ClientCarListing } from "../api";

interface InventoryViewProps {
  inventory: ClientCarListing[];
  diagnostics: ScanDiagnostics | null;
  scanState: { running: boolean; message: string; progress: number };
  onScan: (maxCars: number) => void;
  onSelectCarForStudio: (car: ClientCarListing) => void;
  onQuickRenderCar: (car: ClientCarListing) => void;
  onImportListing: (params: { url?: string; html?: string }) => Promise<void>;
  onToggleOutdoorManual: (carId: string, isOutdoor: boolean) => void;
}

export const InventoryView: React.FC<InventoryViewProps> = ({
  inventory,
  diagnostics,
  scanState,
  onScan,
  onSelectCarForStudio,
  onQuickRenderCar,
  onImportListing,
  onToggleOutdoorManual,
}) => {
  const [filterMode, setFilterMode] = useState<"outdoor" | "all" | "indoor">("outdoor");
  const [scanLimit, setScanLimit] = useState<number>(16);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importUrl, setImportUrl] = useState("");
  const [importHtml, setImportHtml] = useState("");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");

  const outdoorCars = inventory.filter((c) => c.isOutdoorDaylight);
  const indoorCars = inventory.filter((c) => !c.isOutdoorDaylight);

  const visibleCars =
    filterMode === "outdoor"
      ? outdoorCars
      : filterMode === "indoor"
        ? indoorCars
        : inventory;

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

  return (
    <section aria-label="Автопарк и сканиране на обяви">
      <div className="panel inventory-toolbar">
        <div className="toolbar-left">
          <div className="filter-segmented" role="tablist" aria-label="Филтър по тип снимки">
            <button
              id="filter-outdoor-only"
              type="button"
              className={filterMode === "outdoor" ? "active" : ""}
              onClick={() => setFilterMode("outdoor")}
            >
              Снимани навън ({outdoorCars.length})
            </button>
            <button
              id="filter-all-cars"
              type="button"
              className={filterMode === "all" ? "active" : ""}
              onClick={() => setFilterMode("all")}
            >
              Всички сканирани ({inventory.length})
            </button>
            <button
              id="filter-indoor-rejected"
              type="button"
              className={filterMode === "indoor" ? "active" : ""}
              onClick={() => setFilterMode("indoor")}
            >
              Закрити / Филтрирани ({indoorCars.length})
            </button>
          </div>
        </div>

        <div className="toolbar-right">
          <select
            id="select-scan-limit"
            className="form-select"
            style={{ width: 155 }}
            value={scanLimit}
            onChange={(e) => setScanLimit(Number(e.target.value))}
          >
            <option value={10}>Сканирай 10 обяви</option>
            <option value={16}>Сканирай 16 обяви</option>
            <option value={24}>Сканирай 24 обяви</option>
          </select>

          <button
            id="btn-open-import-modal"
            type="button"
            className="btn btn-secondary"
            onClick={() => setShowImportModal(true)}
          >
            <FileCode2 size={16} />
            Импорт URL / HTML
          </button>

          <button
            id="btn-scan-inventory"
            type="button"
            className="btn btn-primary"
            disabled={scanState.running}
            onClick={() => onScan(scanLimit)}
          >
            <RefreshCw size={16} />
            {scanState.running ? "Сканиране..." : "Сканирай isautovarna.mobile.bg"}
          </button>
        </div>
      </div>

      {scanState.running && (
        <div className="progress-strip">
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
            <strong>{scanState.message}</strong>
            <span style={{ fontFamily: "var(--font-mono)" }}>{scanState.progress}%</span>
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
              ? "Директно сканиране от isautovarna.mobile.bg"
              : "Официална синхронизация с каталога на Автокъща IS AUTO (isauto.net) + поддръжка на BG прокси за mobile.bg"}
            {" — "}
            <span>
              Анализирани <strong>{diagnostics.totalAnalyzed}</strong> обяви:{" "}
              <strong>{diagnostics.outdoorSelectedCount}</strong> снимани навън (дневна светлина),{" "}
              <strong>{diagnostics.indoorRejectedCount}</strong> филтрирани (закрито хале/навес).
            </span>
          </div>
          <a
            href="https://isautovarna.mobile.bg"
            target="_blank"
            rel="noreferrer"
            className="btn btn-ghost btn-sm"
          >
            isautovarna.mobile.bg <ExternalLink size={13} />
          </a>
        </div>
      )}

      {visibleCars.length === 0 ? (
        <div className="panel" style={{ padding: "48px 24px", textAlign: "center" }}>
          <Camera size={36} style={{ color: "var(--text-muted)", marginBottom: 10 }} />
          <h2 style={{ margin: "0 0 8px", fontSize: 18 }}>
            {scanState.running
              ? "Зареждане и класифициране на снимките от IS AUTO Варна..."
              : "Няма автомобили в избрания филтър"}
          </h2>
          <p style={{ color: "var(--text-secondary)", maxWidth: 520, margin: "0 auto 18px" }}>
            Натиснете „Сканирай isautovarna.mobile.bg“, за да извлечете автоматично автомобилите с
            дневни външни снимки, техните цени, екстри и пълно описание.
          </p>
          {!scanState.running && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onScan(scanLimit)}
            >
              <RefreshCw size={16} /> Сканирай сега
            </button>
          )}
        </div>
      ) : (
        <div className="car-grid">
          {visibleCars.map((car) => {
            const heroPhoto =
              car.photos.find((p) => p.zone === "exterior" && !p.excluded) || car.photos[0];
            const extCount = car.photos.filter((p) => p.zone === "exterior" && !p.excluded).length;
            const intCount = car.photos.filter((p) => p.zone === "interior" && !p.excluded).length;
            const quote = calculateCarLeasingQuote(car);

            return (
              <article key={car.id} className="car-card">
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
                        <Sun size={13} /> Outdoor Дневна • {Math.round(car.outdoorConfidence * 100)}%
                      </span>
                    ) : (
                      <span className="badge badge-indoor">
                        <Warehouse size={13} /> Закрито хале
                      </span>
                    )}

                    {car.publishedInfo && (
                      <span className="badge badge-published" title={car.publishedInfo.publishedAtSofia}>
                        <ShieldCheck size={13} /> Публикувана
                      </span>
                    )}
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
                        <span className="leasing-label">Месечна вноска ({quote.termMonths} мес.)</span>
                        <strong className="leasing-val">{quote.monthlyValueText}</strong>
                      </div>
                    </div>
                  )}

                  <p className="car-outdoor-note">{car.outdoorSummary}</p>

                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <a
                      href={car.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{ fontSize: 12, color: "var(--text-secondary)", display: "inline-flex", alignItems: "center", gap: 4 }}
                    >
                      Оригинална обява <ExternalLink size={12} />
                    </a>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => onToggleOutdoorManual(car.id, !car.isOutdoorDaylight)}
                      title="Ръчна промяна на Outdoor статуса"
                    >
                      {car.isOutdoorDaylight ? "Маркирай закрита" : "Одобри като Outdoor"}
                    </button>
                  </div>

                  <div className="car-card-actions">
                    <button
                      id={`btn-open-studio-${car.id}`}
                      type="button"
                      className="btn btn-primary"
                      onClick={() => onSelectCarForStudio(car)}
                    >
                      <Film size={15} /> Студио & Сценарий
                    </button>
                    <button
                      id={`btn-quick-render-${car.id}`}
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => onQuickRenderCar(car)}
                      title="Директно генериране на синхронизирано 9:16 видео"
                    >
                      <CheckCircle2 size={15} /> Бързо Видео
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {showImportModal && (
        <div className="modal-backdrop" onClick={() => setShowImportModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <div>
                <h2>Директен импорт на обява от mobile.bg</h2>
                <p>Поставете линк към обява от isautovarna.mobile.bg или HTML кода (Ctrl+U)</p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowImportModal(false)}
              >
                Затвори
              </button>
            </div>
            <form className="panel-body" onSubmit={handleImportSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {importError && <div className="alert-banner error">{importError}</div>}

              <div className="form-group">
                <label className="form-label" htmlFor="import-url-input">
                  URL адрес на обявата в mobile.bg
                </label>
                <input
                  id="import-url-input"
                  className="form-input"
                  placeholder="https://www.mobile.bg/obiava-11793115798774775-audi-a6-..."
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
                  placeholder="Поставете HTML изходния код от View Page Source (Ctrl+U) на обявата в mobile.bg..."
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
