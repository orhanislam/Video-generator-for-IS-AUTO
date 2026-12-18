import cron from "node-cron";
import type {
  CarListing,
  CatalogWatcherConfig,
  CatalogWatcherEvent,
  CatalogWatcherState,
  ScanDiagnostics,
} from "../shared/types.js";
import { scanIsAutoInventory } from "./scraper.js";
import { getSofiaTime } from "./sofia-time.js";
import {
  readPersistedWatcherState,
  readSettings,
  updatePersistedWatcherStateAtomic,
} from "./storage.js";

let watcherSchedulerStarted = false;

let liveRuntime = {
  running: false,
  currentPage: 0,
  totalPages: 0,
  progress: 0,
  message: "",
};

function formatSofiaTimestamp(ms?: number): string | undefined {
  if (!ms || !Number.isFinite(ms)) return undefined;
  return new Intl.DateTimeFormat("bg-BG", {
    timeZone: "Europe/Sofia",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(ms));
}

function makeWatcherEvent(
  event: Omit<CatalogWatcherEvent, "id" | "timestamp" | "sofiaTime">,
): CatalogWatcherEvent {
  const sofia = getSofiaTime();
  return {
    id: `wev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
    sofiaTime: `${sofia.dateYmd} ${sofia.timeHms}`,
    ...event,
  };
}

export function isCatalogWatcherRunning(): boolean {
  return liveRuntime.running;
}

export async function getCatalogWatcherSnapshot(): Promise<CatalogWatcherState> {
  const persisted = await readPersistedWatcherState();
  const screenedValues = Object.values(persisted.screenedListings || {});
  const totalScreenedCached = screenedValues.length;
  const totalNoTentKnown = screenedValues.filter((r) => r.isNoTent).length;
  const totalUnderTentSkipped = screenedValues.filter((r) => !r.isNoTent).length;

  const now = Date.now();
  const nextCheckAt = persisted.config.enabled
    ? persisted.nextCheckAt || now + persisted.config.intervalMinutes * 60_000
    : undefined;

  return {
    ...persisted.config,
    running: liveRuntime.running,
    currentPage: liveRuntime.running ? liveRuntime.currentPage : persisted.lastRunPagesCrawled,
    totalPages: liveRuntime.running
      ? Math.max(liveRuntime.totalPages, persisted.totalPages)
      : persisted.totalPages,
    progress: liveRuntime.running ? liveRuntime.progress : 100,
    message: liveRuntime.running ? liveRuntime.message : persisted.message,
    lastCheckedAt: persisted.lastCheckedAt,
    lastCheckedSofia: persisted.lastCheckedSofia || formatSofiaTimestamp(persisted.lastCheckedAt),
    nextCheckAt,
    nextCheckSofia: formatSofiaTimestamp(nextCheckAt),
    totalScreenedCached,
    totalNoTentKnown,
    totalUnderTentSkipped,
    lastRunNewImported: persisted.lastRunNewImported,
    lastRunSkippedTent: persisted.lastRunSkippedTent,
    lastRunPagesCrawled: persisted.lastRunPagesCrawled,
    recentEvents: persisted.recentEvents || [],
  };
}

export async function updateCatalogWatcherConfig(
  patch: Partial<CatalogWatcherConfig>,
): Promise<CatalogWatcherState> {
  await updatePersistedWatcherStateAtomic((persisted) => {
    const nextInterval =
      patch.intervalMinutes !== undefined
        ? Math.max(2, Math.min(240, Number(patch.intervalMinutes) || 15))
        : persisted.config.intervalMinutes;
    const nextEnabled =
      patch.enabled !== undefined ? Boolean(patch.enabled) : persisted.config.enabled;

    const nextConfig: CatalogWatcherConfig = {
      enabled: nextEnabled,
      intervalMinutes: nextInterval,
      strictNoTentOnly:
        patch.strictNoTentOnly !== undefined
          ? Boolean(patch.strictNoTentOnly)
          : persisted.config.strictNoTentOnly,
      scanAllPages:
        patch.scanAllPages !== undefined
          ? Boolean(patch.scanAllPages)
          : persisted.config.scanAllPages,
      useGeminiTieBreaker:
        patch.useGeminiTieBreaker !== undefined
          ? Boolean(patch.useGeminiTieBreaker)
          : persisted.config.useGeminiTieBreaker,
    };

    return {
      ...persisted,
      config: nextConfig,
      nextCheckAt: nextEnabled ? Date.now() + nextInterval * 60_000 : undefined,
    };
  });

  return getCatalogWatcherSnapshot();
}

export async function runCatalogWatchCycle(options?: {
  mode?: "watch_new" | "full_all_pages";
  trigger?: "cron" | "manual" | "boot" | "cli";
  dealerUrl?: string;
  proxyUrl?: string;
  maxCars?: number;
  strictNoTentOnly?: boolean;
  maxPages?: number;
  onProgress?: (msg: string, pct: number, meta?: { currentPage?: number; totalPages?: number }) => void;
}): Promise<{
  ok: boolean;
  cars: CarListing[];
  newlyImportedCars: CarListing[];
  priceChangedCars: Array<{ car: CarListing; previousPriceEur: number; newPriceEur: number; deltaEur: number }>;
  diagnostics?: ScanDiagnostics;
  watcher: CatalogWatcherState;
  error?: string;
}> {
  if (liveRuntime.running) {
    return {
      ok: false,
      cars: [],
      newlyImportedCars: [],
      priceChangedCars: [],
      watcher: await getCatalogWatcherSnapshot(),
      error: "В момента вече тече прелистване и проверка за нови обяви БЕЗ шатра.",
    };
  }

  const mode = options?.mode || "watch_new";
  // Acquire running lock synchronously BEFORE any await to prevent concurrent watcher runs
  liveRuntime = {
    running: true,
    currentPage: 0,
    totalPages: liveRuntime.totalPages || 0,
    progress: 3,
    message:
      mode === "full_all_pages"
        ? "Стартиране на пълно прелистване на всички страници (БЕЗ шатра)..."
        : "Проверка на всички страници за нови обяви БЕЗ шатра...",
  };

  const newEvents: CatalogWatcherEvent[] = [];

  try {
    const persisted = await readPersistedWatcherState();
    const settings = await readSettings();
    const strictNoTentOnly =
      options?.strictNoTentOnly !== undefined
        ? options.strictNoTentOnly
        : persisted.config.strictNoTentOnly;
    const maxPages =
      options?.maxPages !== undefined
        ? options.maxPages
        : persisted.config.scanAllPages
          ? 60
          : 3;

    liveRuntime = {
      ...liveRuntime,
      totalPages: persisted.totalPages || liveRuntime.totalPages || 0,
    };

    const result = await scanIsAutoInventory({
      dealerUrl: options?.dealerUrl || settings.dealerUrl,
      proxyUrl: options?.proxyUrl !== undefined ? options.proxyUrl : settings.mobileBgProxyUrl,
      maxCars: options?.maxCars || 0,
      mode,
      strictNoTentOnly,
      maxPages,
      geminiApiKey: settings.geminiApiKey || process.env.GEMINI_API_KEY || "",
      useGeminiTieBreaker: persisted.config.useGeminiTieBreaker,
      screenedCache: persisted.screenedListings,
      onProgress: (msg, pct, meta) => {
        liveRuntime = {
          running: true,
          currentPage: meta?.currentPage ?? liveRuntime.currentPage,
          totalPages: meta?.totalPages ?? liveRuntime.totalPages,
          progress: pct,
          message: msg,
        };
        options?.onProgress?.(msg, pct, meta);
      },
      onCarImported: (car, pageNumber) => {
        newEvents.unshift(
          makeWatcherEvent({
            type: "imported",
            carId: car.id,
            carTitle: car.title,
            pageNumber,
            message: `Импортирана БЕЗ шатра (стр. ${pageNumber}): ${car.title} — ${car.priceText}`,
          }),
        );
      },
      onPriceChanged: (info) => {
        const sign = info.deltaEur > 0 ? "+" : "-";
        const deltaStr = `${sign}${Math.abs(info.deltaEur).toLocaleString("bg-BG").replace(/,/g, " ")} €`;
        const oldStr = `${info.previousPriceEur.toLocaleString("bg-BG").replace(/,/g, " ")} €`;
        const newStr = `${info.newPriceEur.toLocaleString("bg-BG").replace(/,/g, " ")} €`;
        newEvents.unshift(
          makeWatcherEvent({
            type: "price_changed",
            carId: info.car.id,
            carTitle: info.car.title,
            pageNumber: info.pageNumber,
            message: `Сменена цена: ${info.car.title} (${oldStr} → ${newStr}, ${deltaStr})`,
          }),
        );
      },
      onPageCheckpoint: async (cp) => {
        const drainedEvents = newEvents.splice(0, newEvents.length);
        await updatePersistedWatcherStateAtomic((latest) => ({
          ...latest,
          lastRunPagesCrawled: cp.pageNumber,
          totalPages: cp.totalPages,
          lastRunNewImported: cp.newlyImportedCount,
          lastRunSkippedTent: cp.skippedUnderTentCount,
          screenedListings: cp.updatedScreenedCache,
          recentEvents: [...drainedEvents, ...(latest.recentEvents || [])].slice(0, 60),
        }));
      },
    });

    const finishedAt = Date.now();
    const sofia = getSofiaTime();
    const priceSuffix =
      result.priceChangedCars.length > 0
        ? ` • Сменени цени: ${result.priceChangedCars.length}`
        : "";
    const summaryMsg =
      result.newlyImportedCars.length > 0
        ? `Прелистени ${result.diagnostics.pagesCrawled || 1}/${result.diagnostics.totalPages || 1} стр. — импортирани ${result.newlyImportedCars.length} нови коли БЕЗ шатра${priceSuffix} (пропуснати под шатра: ${result.diagnostics.skippedUnderTentCount || 0}).`
        : `Прелистени ${result.diagnostics.pagesCrawled || 1}/${result.diagnostics.totalPages || 1} стр. — няма нови обяви БЕЗ шатра (общо ${result.diagnostics.outdoorSelectedCount} в автопарка${priceSuffix}).`;

    newEvents.unshift(
      makeWatcherEvent({
        type: "cycle_done",
        message: summaryMsg,
      }),
    );

    await updatePersistedWatcherStateAtomic((refreshed) => ({
      ...refreshed,
      lastCheckedAt: finishedAt,
      lastCheckedSofia: `${sofia.dateYmd} ${sofia.timeHms}`,
      nextCheckAt: refreshed.config.enabled
        ? finishedAt + refreshed.config.intervalMinutes * 60_000
        : undefined,
      lastRunNewImported: result.newlyImportedCars.length,
      lastRunSkippedTent: result.diagnostics.skippedUnderTentCount || 0,
      lastRunPagesCrawled: result.diagnostics.pagesCrawled || 1,
      totalPages: result.diagnostics.totalPages || refreshed.totalPages,
      message: summaryMsg,
      screenedListings: result.updatedScreenedCache,
      recentEvents: [...newEvents, ...(refreshed.recentEvents || [])].slice(0, 60),
    }));

    liveRuntime = {
      running: false,
      currentPage: result.diagnostics.pagesCrawled || 1,
      totalPages: result.diagnostics.totalPages || 1,
      progress: 100,
      message: summaryMsg,
    };

    return {
      ok: true,
      cars: result.cars,
      newlyImportedCars: result.newlyImportedCars,
      priceChangedCars: result.priceChangedCars,
      diagnostics: result.diagnostics,
      watcher: await getCatalogWatcherSnapshot(),
    };
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    let fallbackTotalPages = liveRuntime.totalPages;
    try {
      const updated = await updatePersistedWatcherStateAtomic((refreshed) => ({
        ...refreshed,
        lastCheckedAt: Date.now(),
        lastCheckedSofia: `${getSofiaTime().dateYmd} ${getSofiaTime().timeHms}`,
        nextCheckAt: refreshed.config.enabled
          ? Date.now() + refreshed.config.intervalMinutes * 60_000
          : undefined,
        message: `Грешка при проверка: ${errMsg}`,
        recentEvents: [
          makeWatcherEvent({ type: "error", message: errMsg }),
          ...(refreshed.recentEvents || []),
        ].slice(0, 60),
      }));
      fallbackTotalPages = updated.totalPages;
    } catch (persistErr) {
      console.warn("[watcher] Failed to persist watcher error state:", persistErr);
    }

    liveRuntime = {
      running: false,
      currentPage: 0,
      totalPages: fallbackTotalPages,
      progress: 0,
      message: `Грешка: ${errMsg}`,
    };

    return {
      ok: false,
      cars: [],
      newlyImportedCars: [],
      priceChangedCars: [],
      watcher: await getCatalogWatcherSnapshot().catch(() => ({
        enabled: true,
        intervalMinutes: 15,
        strictNoTentOnly: true,
        scanAllPages: true,
        useGeminiTieBreaker: true,
        running: false,
        currentPage: 0,
        totalPages: fallbackTotalPages,
        progress: 0,
        message: `Грешка: ${errMsg}`,
        totalScreenedCached: 0,
        totalNoTentKnown: 0,
        totalUnderTentSkipped: 0,
        lastRunNewImported: 0,
        lastRunSkippedTent: 0,
        lastRunPagesCrawled: 0,
        recentEvents: [],
      })),
      error: errMsg,
    };
  } finally {
    if (liveRuntime.running) {
      liveRuntime = { ...liveRuntime, running: false };
    }
  }
}

async function checkWatcherCronTick(): Promise<void> {
  if (liveRuntime.running) return;
  try {
    const persisted = await readPersistedWatcherState();
    if (!persisted.config.enabled) return;
    const dueAt = persisted.nextCheckAt || 0;
    if (Date.now() < dueAt) return;

    console.log(
      `[watcher] Running scheduled БЕЗ ШАТРА check across all pages (interval: ${persisted.config.intervalMinutes} min)...`,
    );
    const res = await runCatalogWatchCycle({ mode: "watch_new", trigger: "cron" });
    console.log(
      `[watcher] Cycle finished: +${res.newlyImportedCars.length} new БЕЗ ШАТРА cars (${res.watcher.message})`,
    );
  } catch (err) {
    console.warn("[watcher] Cron tick warning:", err);
  }
}

export function startCatalogWatcher(): void {
  if (watcherSchedulerStarted) return;
  watcherSchedulerStarted = true;

  // Check every minute if next scheduled watch interval has elapsed
  cron.schedule(
    "* * * * *",
    () => {
      void checkWatcherCronTick();
    },
    { timezone: "Europe/Sofia" },
  );

  // Light initial check 25 seconds after server startup if overdue
  setTimeout(() => {
    void checkWatcherCronTick();
  }, 25_000);

  console.log("[watcher] Continuous paginated БЕЗ ШАТРА catalog watcher active.");
}
