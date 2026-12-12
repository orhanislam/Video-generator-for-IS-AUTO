import React, { useEffect, useMemo, useRef, useState } from "react";
import { Bot, Car, Clapperboard, Clock, Film, FolderKanban, Radar, Tag } from "lucide-react";
import type {
  AutopilotConfig,
  CatalogWatcherConfig,
  CatalogWatcherState,
  PublishedCarRecord,
  RenderedVideoJob,
  ScanDiagnostics,
  StudioSettings,
} from "../shared/types";
import {
  evaluateCarPriceFreshness,
  type PrintedPriceMarker,
} from "../shared/price-tracker";
import { studioApi, type ClientCarListing } from "./api";
import { ArchiveAndSettingsView } from "./components/ArchiveAndSettingsView";
import { AutopilotView } from "./components/AutopilotView";
import { ClipDirectorView } from "./components/ClipDirectorView";
import { InventoryView } from "./components/InventoryView";
import { PriceChangesView } from "./components/PriceChangesView";
import { StudioEditorView } from "./components/StudioEditorView";

type StudioTab = "inventory" | "prices" | "studio" | "autopilot" | "archive";

const LS_PRINTED_PRICES = "isauto_price_printed_v1";

function loadPrintedPriceMap(): Record<string, PrintedPriceMarker> {
  try {
    const raw = localStorage.getItem(LS_PRINTED_PRICES);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

const SofiaClockChip: React.FC<{ initialTime: string }> = React.memo(({ initialTime }) => {
  const [timeText, setTimeText] = useState(initialTime || "--:--:--");
  useEffect(() => {
    if (initialTime && initialTime !== "--:--:--") {
      setTimeText(initialTime);
    }
  }, [initialTime]);
  useEffect(() => {
    const update = () => {
      const nowSofia = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Sofia",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(new Date());
      setTimeText(nowSofia);
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="sofia-clock-chip" title="Часова зона Europe/Sofia">
      <Clock size={14} />
      <span>София:</span>
      <strong>{timeText}</strong>
    </div>
  );
});

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<StudioTab>("inventory");
  const [inlineRendererOpen, setInlineRendererOpen] = useState(false);
  const [studioSourceMode, setStudioSourceMode] = useState<"video_clips" | "listing_photos">(
    "video_clips",
  );
  const [loading, setLoading] = useState(true);
  const [globalError, setGlobalError] = useState("");
  const [runtimeMode, setRuntimeMode] = useState<"node_server" | "static_cloud">("static_cloud");

  const [sofiaTimeText, setSofiaTimeText] = useState("--:--:--");
  const [scanState, setScanState] = useState<{
    running: boolean;
    message: string;
    progress: number;
    currentPage?: number;
    totalPages?: number;
  }>({ running: false, message: "Готов", progress: 0 });
  const [autopilotBusy, setAutopilotBusy] = useState(false);

  const [settings, setSettings] = useState<StudioSettings | null>(null);
  const [autopilot, setAutopilot] = useState<AutopilotConfig | null>(null);
  const [watcher, setWatcher] = useState<CatalogWatcherState | null>(null);
  const [inventory, setInventory] = useState<ClientCarListing[]>([]);
  const [diagnostics, setDiagnostics] = useState<ScanDiagnostics | null>(null);
  const [jobs, setJobs] = useState<RenderedVideoJob[]>([]);
  const [ledger, setLedger] = useState<PublishedCarRecord[]>([]);
  const [selectedCarId, setSelectedCarId] = useState<string | null>(null);
  const [printedMap, setPrintedMap] = useState<Record<string, PrintedPriceMarker>>(() =>
    loadPrintedPriceMap(),
  );

  const lastWatcherCheckedRef = useRef<number | undefined>(undefined);

  const showEmbeddedClipDirector =
    (activeTab === "inventory" && inlineRendererOpen) ||
    (activeTab === "studio" && studioSourceMode === "video_clips");

  const loadBootstrap = async () => {
    try {
      const data = await studioApi.bootstrap();
      if (data.runtimeMode) setRuntimeMode(data.runtimeMode);
      setSofiaTimeText(data.sofiaClock.timeHms);
      setScanState(data.scanState);
      setAutopilotBusy(data.autopilotBusy);
      setWatcher(data.watcher || null);
      if (data.watcher?.lastCheckedAt) {
        lastWatcherCheckedRef.current = data.watcher.lastCheckedAt;
      }
      setSettings(data.settings);
      setAutopilot(data.autopilot);
      setInventory(data.inventory);
      setDiagnostics(data.diagnostics);
      setJobs(data.jobs);
      setLedger(data.ledger);

      setSelectedCarId((prev) => {
        if (prev) return prev;
        if (data.inventory.length > 0) {
          const firstOutdoor = data.inventory.find((c) => c.isOutdoorDaylight) || data.inventory[0];
          return firstOutdoor.id;
        }
        return null;
      });
    } catch (err: any) {
      setGlobalError(err?.message || "Грешка при връзка със сървъра");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadBootstrap();
  }, []);

  // Fast 1.2s progress poll while active multi-page scan / watcher cycle is running
  useEffect(() => {
    if (!scanState.running) return;
    const poll = window.setInterval(async () => {
      try {
        const st = await studioApi.getScanStatus();
        setScanState(st.scanState);
        if (st.watcher) setWatcher(st.watcher);
        if (!st.scanState.running) {
          await loadBootstrap();
        }
      } catch {}
    }, 1200);
    return () => window.clearInterval(poll);
  }, [scanState.running]);

  // Continuous background watcher live-refresh:
  // IMPORTANT: Pause heavy background bootstrap.json re-fetches while user has the Video Clip Renderer open
  // so mobile Safari never spikes RAM or interrupts scrolling/editing!
  useEffect(() => {
    if (loading || !watcher?.enabled || showEmbeddedClipDirector) return;
    const intervalMs = runtimeMode === "node_server" ? 20_000 : 90_000;
    const timer = window.setInterval(async () => {
      if (scanState.running) return;
      try {
        if (runtimeMode === "node_server") {
          const st = await studioApi.getWatcherStatus();
          setWatcher(st.watcher);
          if (st.watcher.running) {
            setScanState({
              running: true,
              message: st.watcher.message,
              progress: st.watcher.progress,
              currentPage: st.watcher.currentPage,
              totalPages: st.watcher.totalPages,
            });
          } else if (
            st.watcher.lastCheckedAt &&
            st.watcher.lastCheckedAt !== lastWatcherCheckedRef.current
          ) {
            lastWatcherCheckedRef.current = st.watcher.lastCheckedAt;
            await loadBootstrap();
          }
        } else {
          const fresh = await studioApi.runWatcherNow({ mode: "watch_new" });
          setWatcher(fresh.watcher);
          const checkedChanged = Boolean(
            fresh.watcher?.lastCheckedAt &&
              fresh.watcher.lastCheckedAt !== lastWatcherCheckedRef.current,
          );
          if (checkedChanged) {
            lastWatcherCheckedRef.current = fresh.watcher.lastCheckedAt;
          }
          if (
            checkedChanged ||
            fresh.newlyImportedCount > 0 ||
            fresh.cars.length !== inventory.length
          ) {
            setInventory(fresh.cars);
            setDiagnostics(fresh.diagnostics);
          }
        }
      } catch {}
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [
    loading,
    runtimeMode,
    watcher?.enabled,
    scanState.running,
    inventory.length,
    showEmbeddedClipDirector,
  ]);

  const handleRunWatcherScan = async (mode: "watch_new" | "full_all_pages") => {
    setGlobalError("");
    setScanState({
      running: true,
      message:
        mode === "full_all_pages"
          ? "Прелистване на всички страници и разпознаване БЕЗ шатра..."
          : "Проверка на всички страници за нови обяви БЕЗ шатра...",
      progress: 5,
    });
    try {
      const res = await studioApi.runWatcherNow({
        mode,
        strictNoTentOnly: watcher?.strictNoTentOnly ?? true,
      });
      setInventory(res.cars);
      if (res.diagnostics) setDiagnostics(res.diagnostics);
      if (res.watcher) {
        setWatcher(res.watcher);
        if (res.watcher.lastCheckedAt) {
          lastWatcherCheckedRef.current = res.watcher.lastCheckedAt;
        }
      }
      setScanState({
        running: false,
        message: res.watcher?.message || "Готов",
        progress: 100,
      });
      if (!selectedCarId && res.cars.length > 0) {
        const firstOutdoor = res.cars.find((c) => c.isOutdoorDaylight) || res.cars[0];
        setSelectedCarId(firstOutdoor.id);
      }
    } catch (err: any) {
      setScanState({ running: false, message: "Грешка", progress: 0 });
      setGlobalError(err?.message || "Грешка при прелистване и сканиране");
    }
  };

  const handleSaveWatcherConfig = async (patch: Partial<CatalogWatcherConfig>) => {
    setGlobalError("");
    try {
      const res = await studioApi.saveWatcherConfig(patch);
      setWatcher(res.watcher);
    } catch (err: any) {
      setGlobalError(err?.message || "Грешка при запазване на настройките на скенера");
    }
  };

  const handleSelectCarForClips = (car: ClientCarListing) => {
    setSelectedCarId(car.id);
    setActiveTab("inventory");
    setInlineRendererOpen(true);
    window.requestAnimationFrame(() => {
      const el = document.getElementById("inline-clip-director-anchor");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      } else {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    });
  };

  const handleSelectCarForStudio = (car: ClientCarListing) => {
    setSelectedCarId(car.id);
    setStudioSourceMode("listing_photos");
    setActiveTab("studio");
  };

  const handleQuickRenderCar = async (car: ClientCarListing) => {
    setSelectedCarId(car.id);
    setStudioSourceMode("listing_photos");
    setActiveTab("studio");
  };

  const handleImportListing = async (params: { url?: string; html?: string }) => {
    const res = await studioApi.importListing(params);
    setInventory(res.inventory);
    setSelectedCarId(res.car.id);
    setInlineRendererOpen(true);
    setActiveTab("inventory");
  };

  const handleToggleOutdoorManual = async (carId: string, isOutdoor: boolean) => {
    const res = await studioApi.updateCarOutdoor(carId, isOutdoor);
    setInventory((prev) => prev.map((c) => (c.id === carId ? res.car : c)));
  };

  const handlePublishJob = async (jobId: string) => {
    const res = await studioApi.publishJob(jobId);
    setJobs(res.jobs);
    setLedger(res.ledger);
    setInventory(res.inventory);
  };

  const persistPrintedMap = (next: Record<string, PrintedPriceMarker>) => {
    setPrintedMap(next);
    try {
      localStorage.setItem(LS_PRINTED_PRICES, JSON.stringify(next));
    } catch {}
  };

  const handleTogglePrinted = (car: ClientCarListing) => {
    const cur = printedMap[car.id];
    const next = { ...printedMap };
    if (cur && cur.printedPriceEur === car.priceEur) {
      delete next[car.id];
    } else {
      next[car.id] = { printedAt: Date.now(), printedPriceEur: car.priceEur };
    }
    persistPrintedMap(next);
  };

  const handleMarkManyPrinted = (cars: ClientCarListing[]) => {
    const next = { ...printedMap };
    const now = Date.now();
    for (const c of cars) {
      if (c.priceEur > 0) {
        next[c.id] = { printedAt: now, printedPriceEur: c.priceEur };
      }
    }
    persistPrintedMap(next);
  };

  const handleCheckPricesNow = async () => {
    setGlobalError("");
    const res = await studioApi.checkPricesNow();
    setInventory(res.cars);
    return {
      priceChangesCount: res.priceChangesCount,
      matchedOutdoorCount: res.matchedOutdoorCount,
      checkedAt: res.checkedAt,
    };
  };

  const selectedCar =
    inventory.find((c) => c.id === selectedCarId) ||
    inventory.find((c) => c.isOutdoorDaylight) ||
    inventory[0] ||
    null;

  const latestJobForSelectedCar =
    (selectedCar && jobs.find((j) => j.carId === selectedCar.id && j.status === "completed")) ||
    null;

  const outdoorReadyCount = inventory.filter((c) => c.isOutdoorDaylight && !c.publishedInfo).length;

  const priceChangesToPrintCount = useMemo(() => {
    return inventory.filter(
      (c) => c.isOutdoorDaylight && evaluateCarPriceFreshness(c, printedMap).needsNewPrint,
    ).length;
  }, [inventory, printedMap]);

  return (
    <div className="studio-shell">
      <header className="studio-topbar no-print">
        <div className="brand-identity">
          <div className="isauto-emblem" aria-hidden="true">
            <span className="is-red">IS</span>
            <span>AUTO</span>
            <span className="varna-tag">ВАРНА</span>
          </div>
          <div className="brand-heading">
            <h1>Автокъща IS AUTO — Видео Студио & Автопилот</h1>
            <p>Обяви + Вграден Видео & Интериор Рендер • Pro Color Grading • БГ Озвучаване</p>
          </div>
        </div>

        <nav className="studio-nav" aria-label="Основна навигация">
          <button
            id="nav-inventory"
            type="button"
            className={`nav-tab ${activeTab === "inventory" ? "active" : ""}`}
            onClick={() => setActiveTab("inventory")}
          >
            <Car size={16} />
            Автопарк & Рендер
            <span className="nav-badge">{inventory.filter((c) => c.isOutdoorDaylight).length}</span>
          </button>

          <button
            id="nav-prices"
            type="button"
            className={`nav-tab ${activeTab === "prices" ? "active" : ""}`}
            onClick={() => setActiveTab("prices")}
            title="Филтър за сменени цени в isautovarna.mobile.bg (БЕЗ шатра) и печат на нови ценови табели"
          >
            <Tag size={16} />
            Цени & Печат
            {priceChangesToPrintCount > 0 && (
              <span className="nav-badge nav-badge-amber">{priceChangesToPrintCount}</span>
            )}
          </button>

          <button
            id="nav-studio"
            type="button"
            className={`nav-tab ${activeTab === "studio" ? "active" : ""}`}
            onClick={() => setActiveTab("studio")}
          >
            <Clapperboard size={16} />
            Видео Студио
          </button>

          <button
            id="nav-autopilot"
            type="button"
            className={`nav-tab ${activeTab === "autopilot" ? "active" : ""}`}
            onClick={() => setActiveTab("autopilot")}
          >
            <Bot size={16} />
            Автопилот
          </button>

          <button
            id="nav-archive"
            type="button"
            className={`nav-tab ${activeTab === "archive" ? "active" : ""}`}
            onClick={() => setActiveTab("archive")}
          >
            <FolderKanban size={16} />
            Видеа & Настройки
            <span className="nav-badge">{jobs.length}</span>
          </button>
        </nav>

        <div className="topbar-telemetry">
          <button
            type="button"
            className={`autopilot-pill ${watcher?.enabled ? "on" : "off"}`}
            onClick={() => setActiveTab("inventory")}
            title={watcher?.message || "Постоянен скенер за нови обяви БЕЗ шатра"}
          >
            <Radar size={13} />
            {scanState.running
              ? `Стр. ${scanState.currentPage || 1}/${scanState.totalPages || "?"}`
              : watcher?.enabled
                ? "БЕЗ шатра ON"
                : "Скенер OFF"}
          </button>

          <SofiaClockChip initialTime={sofiaTimeText} />

          <button
            type="button"
            className={`autopilot-pill ${autopilot?.enabled ? "on" : "off"}`}
            onClick={() => setActiveTab("autopilot")}
            title="Статус на Автопилота"
          >
            <span className="status-dot" />
            {autopilot?.enabled ? "Autopilot ON" : "Autopilot OFF"}
          </button>
        </div>
      </header>

      <main className="studio-main">
        {globalError && <div className="alert-banner error no-print">{globalError}</div>}

        {loading || !settings || !autopilot ? (
          <div className="panel" style={{ padding: 48, textAlign: "center", color: "var(--text-secondary)" }}>
            Зареждане на IS AUTO Варна Видео Студио...
          </div>
        ) : (
          <>
            {activeTab === "studio" && (
              <div className="panel studio-mode-switcher" style={{ marginBottom: 16 }}>
                <button
                  id="btn-studio-mode-clips"
                  type="button"
                  className={`studio-mode-btn ${studioSourceMode === "video_clips" ? "active" : ""}`}
                  onClick={() => setStudioSourceMode("video_clips")}
                >
                  <Film size={16} />
                  <div>
                    <strong>Рендер с Видео Клипове (Всички клипове + Интериор AI)</strong>
                    <span>Човешки глас • Звук на двигателя с ефект • WebGL2 Pro Color Grading</span>
                  </div>
                </button>
                <button
                  id="btn-studio-mode-photos"
                  type="button"
                  className={`studio-mode-btn ${studioSourceMode === "listing_photos" ? "active" : ""}`}
                  onClick={() => setStudioSourceMode("listing_photos")}
                >
                  <Clapperboard size={16} />
                  <div>
                    <strong>Рендер със Снимки от Обявата</strong>
                    <span>Синхронизация на външни и вътрешни снимки от обявата + БГ диктор</span>
                  </div>
                </button>
              </div>
            )}

            {/* Single persistent embedded ClipDirectorView: renders inline right above the 155 listings on Автопарк OR inside Видео Студио without ever losing uploaded clips */}
            <div
              style={{
                display: showEmbeddedClipDirector ? "block" : "none",
                marginBottom: activeTab === "inventory" && inlineRendererOpen ? 22 : 0,
              }}
            >
              <ClipDirectorView
                selectedCar={selectedCar}
                inventory={inventory}
                settings={settings}
                onSelectCar={(c) => setSelectedCarId(c ? c.id : null)}
                embeddedInInventory={activeTab === "inventory"}
                onCollapseInline={() => setInlineRendererOpen(false)}
                onAutoRestoreInline={(restoredCarId) => {
                  if (restoredCarId) setSelectedCarId(restoredCarId);
                  setInlineRendererOpen(true);
                }}
              />
            </div>

            {activeTab === "inventory" ? (
              <InventoryView
                inventory={inventory}
                diagnostics={diagnostics}
                watcher={watcher}
                runtimeMode={runtimeMode}
                scanState={scanState}
                printedMap={printedMap}
                activeSelectedCarId={selectedCar?.id || null}
                inlineRendererOpen={inlineRendererOpen}
                onToggleInlineRenderer={() => setInlineRendererOpen((v) => !v)}
                onOpenPricesTab={() => setActiveTab("prices")}
                onRunWatcherScan={handleRunWatcherScan}
                onSaveWatcherConfig={handleSaveWatcherConfig}
                onSelectCarForClips={handleSelectCarForClips}
                onSelectCarForStudio={handleSelectCarForStudio}
                onQuickRenderCar={handleQuickRenderCar}
                onImportListing={handleImportListing}
                onToggleOutdoorManual={handleToggleOutdoorManual}
              />
            ) : activeTab === "prices" ? (
              <PriceChangesView
                inventory={inventory}
                runtimeMode={runtimeMode}
                printedMap={printedMap}
                onTogglePrinted={handleTogglePrinted}
                onMarkManyPrinted={handleMarkManyPrinted}
                onCheckPricesNow={handleCheckPricesNow}
                onSelectCarForStudio={handleSelectCarForStudio}
              />
            ) : activeTab === "studio" ? (
              studioSourceMode === "listing_photos" ? (
                <StudioEditorView
                  car={selectedCar}
                  allCars={inventory}
                  settings={settings}
                  latestJobForCar={latestJobForSelectedCar}
                  onSelectCar={(c) => setSelectedCarId(c.id)}
                  onOpenPricesTab={() => setActiveTab("prices")}
                  onCarUpdated={(updated) =>
                    setInventory((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
                  }
                  onJobCompleted={(job) =>
                    setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)])
                  }
                  onSettingsSaved={(s) => setSettings(s)}
                  onPublishJob={handlePublishJob}
                />
              ) : null
            ) : activeTab === "autopilot" ? (
          <AutopilotView
            autopilot={autopilot}
            sofiaTimeText={sofiaTimeText}
            autopilotBusy={autopilotBusy}
            ledger={ledger}
            outdoorReadyCount={outdoorReadyCount}
            onSaveAutopilot={async (patch) => {
              const res = await studioApi.saveAutopilot(patch);
              setAutopilot(res.autopilot);
            }}
            onRunAutopilotNow={async () => {
              const res = await studioApi.runAutopilotNow();
              setAutopilot(res.autopilot);
              setJobs(res.jobs);
              setLedger(res.ledger);
              setInventory(res.inventory);
              if (!res.ok) throw new Error(res.message);
            }}
            onUnlockCar={async (carId) => {
              const res = await studioApi.unlockLedgerCar(carId);
              setLedger(res.ledger);
              setInventory(res.inventory);
            }}
          />
            ) : (
              <ArchiveAndSettingsView
                jobs={jobs}
                settings={settings}
                onSaveSettings={async (patch) => {
                  const res = await studioApi.saveSettings(patch);
                  setSettings(res.settings);
                }}
                onPublishJob={handlePublishJob}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
};
