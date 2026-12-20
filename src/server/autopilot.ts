import cron from "node-cron";
import type { AutopilotHistoryEntry, CarListing, RenderedVideoJob } from "../shared/types.js";
import { runCatalogWatchCycle } from "./watcher.js";
import { generateSynchronizedBulgarianScript } from "./script-generator.js";
import { getSofiaTime, normalizeScheduleSlots } from "./sofia-time.js";
import {
  checkDuplicateUploadGuard,
  findPublishedRecordForCar,
  readAutopilotConfig,
  readInventory,
  readJobs,
  readPublishedLedger,
  readSettings,
  saveAutopilotConfig,
} from "./storage.js";
import { publishJobToUploadPost } from "./upload-post.js";
import { renderCarCommercialVideo } from "./video-renderer.js";

let schedulerStarted = false;
let isCycleRunning = false;
const triggeredMemorySlots = new Set<string>();

async function appendAutopilotHistory(
  entry: Omit<AutopilotHistoryEntry, "id" | "timestamp" | "sofiaTime">,
): Promise<void> {
  const cfg = await readAutopilotConfig();
  const sofia = getSofiaTime();
  const fullEntry: AutopilotHistoryEntry = {
    id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
    sofiaTime: `${sofia.dateYmd} ${sofia.timeHms}`,
    ...entry,
  };
  await saveAutopilotConfig({
    historyLog: [fullEntry, ...(cfg.historyLog || [])].slice(0, 50),
  });
}

/**
 * Selects the next eligible Outdoor Daylight (БЕЗ ШАТРА) car from IS AUTO Varna that has NEVER been published
 * (and, for non-upload test runs, prioritizes cars without an existing completed autopilot render).
 */
export async function pickNextUnpublishedOutdoorCars(count = 1): Promise<CarListing[]> {
  const inventory = await readInventory();
  const ledger = await readPublishedLedger();
  const jobs = await readJobs();

  const outdoorOnly = inventory.filter((c) => c.isOutdoorDaylight && c.photos.length >= 3);
  const eligible: CarListing[] = [];

  for (const car of outdoorOnly) {
    // 1. Strict permanent ledger check
    const inLedger = findPublishedRecordForCar(car, ledger);
    if (inLedger) continue;

    // 2. Also check if any job for this car or carSignature was already marked published
    const publishedJob = jobs.find(
      (j) =>
        j.uploadPostPublished &&
        (j.carId === car.id || (car.carSignature && j.carSignature === car.carSignature)),
    );
    if (publishedJob) continue;

    eligible.push(car);
  }

  // Prioritize cars that haven't even been rendered yet, then highest outdoor daylight confidence
  eligible.sort((a, b) => {
    const aRendered = jobs.some((j) => j.carId === a.id && j.status === "completed") ? 1 : 0;
    const bRendered = jobs.some((j) => j.carId === b.id && j.status === "completed") ? 1 : 0;
    if (aRendered !== bRendered) return aRendered - bRendered;
    return b.outdoorConfidence - a.outdoorConfidence;
  });

  return eligible.slice(0, Math.max(1, count));
}

/**
 * Executes a full Autopilot cycle (either triggered automatically by an `Europe/Sofia` time slot
 * or triggered manually via the "Стартирай Автопилот Цикъл Сега" button in the UI).
 */
export async function runAutopilotCycle(options?: {
  slotKey?: string;
  isManualTrigger?: boolean;
  onEvent?: (msg: string) => void;
}): Promise<{
  ok: boolean;
  message: string;
  renderedJobs: RenderedVideoJob[];
}> {
  if (isCycleRunning) {
    return {
      ok: false,
      message: "В момента вече се изпълнява активен Автопилот цикъл.",
      renderedJobs: [],
    };
  }

  isCycleRunning = true;
  const renderedJobs: RenderedVideoJob[] = [];

  try {
    const cfg = await readAutopilotConfig();
    const settings = await readSettings();
    const slotKey = options?.slotKey || `manual_${getSofiaTime().dateYmd}_${getSofiaTime().timeHm}`;

    // Anti-spam cooldown guard for automatic slot triggers
    if (!options?.isManualTrigger && cfg.lastPublishAt && cfg.antiSpamCooldownMinutes > 0) {
      const elapsedMin = (Date.now() - cfg.lastPublishAt) / 60_000;
      if (elapsedMin < cfg.antiSpamCooldownMinutes) {
        const waitLeft = Math.ceil(cfg.antiSpamCooldownMinutes - elapsedMin);
        const msg = `Анти-спам защита: изчакване още ${waitLeft} мин. от последното автоматично публикуване.`;
        await appendAutopilotHistory({
          slotKey,
          action: "skip_duplicate",
          status: "warning",
          message: msg,
        });
        return { ok: false, message: msg, renderedJobs: [] };
      }
    }

    await saveAutopilotConfig({
      lastRunAt: Date.now(),
      lastRunStatus: "running",
      lastRunMessage: `Автопилот стартира за слот ${slotKey}...`,
    });

    let currentInventory = await readInventory();
    if (cfg.autoScanBeforeRun || currentInventory.filter((c) => c.isOutdoorDaylight).length === 0) {
      options?.onEvent?.("Прелистване на всички страници за нови обяви БЕЗ шатра...");
      const scanRes = await runCatalogWatchCycle({
        dealerUrl: settings.dealerUrl,
        proxyUrl: settings.mobileBgProxyUrl,
        mode: "watch_new",
        strictNoTentOnly: true,
        trigger: "cron",
      });
      if (scanRes.ok && scanRes.cars.length > 0) {
        currentInventory = scanRes.cars;
      }
      await appendAutopilotHistory({
        slotKey,
        action: "scan",
        status: scanRes.ok ? "success" : "warning",
        message: scanRes.watcher.message,
      });
    }

    const targets = await pickNextUnpublishedOutdoorCars(cfg.videosPerSlot || 1);
    if (targets.length === 0) {
      const msg =
        "Всички налични автомобили с дневни външни снимки вече са публикувани (Защитата срещу дублиране е активна). Очакват се нови обяви.";
      await saveAutopilotConfig({
        lastRunStatus: "completed",
        lastRunMessage: msg,
        ...(options?.slotKey
          ? { completedScheduleSlots: [...cfg.completedScheduleSlots, options.slotKey] }
          : {}),
      });
      await appendAutopilotHistory({
        slotKey,
        action: "skip_duplicate",
        status: "warning",
        message: msg,
      });
      return { ok: true, message: msg, renderedJobs: [] };
    }

    for (const car of targets) {
      // Double-verify duplicate guard right before rendering
      const dupCheck = await checkDuplicateUploadGuard({
        carId: car.id,
        externalId: car.externalId,
        carSignature: car.carSignature,
        sourceUrl: car.sourceUrl,
      });
      if (dupCheck.blocked) {
        await appendAutopilotHistory({
          slotKey,
          carId: car.id,
          carTitle: car.title,
          action: "skip_duplicate",
          status: "warning",
          message: dupCheck.reason || "Вече публикуван автомобил.",
        });
        continue;
      }

      options?.onEvent?.(`Генериране на сценарий и 1080p видео за ${car.title}...`);
      const segments = await generateSynchronizedBulgarianScript(car, {
        preset: "luxury_review",
        geminiApiKey: settings.geminiApiKey,
        randomize: true,
        researchArticles: true,
      });

      const job = await renderCarCommercialVideo(car, {
        carId: car.id,
        segments,
        aspectRatio: cfg.aspectRatio,
        framingMode: cfg.framingMode,
        ttsEngine: cfg.ttsEngine,
        branding: settings.branding,
        isAutopilot: true,
        scheduleSlotKey: slotKey,
      });
      renderedJobs.push(job);

      await appendAutopilotHistory({
        slotKey,
        carId: car.id,
        carTitle: car.title,
        jobId: job.id,
        action: "render",
        status: "success",
        message: `Успешно рендирано ${cfg.aspectRatio} HD видео (${job.durationSec.toFixed(1)} сек.) за „${car.title}“.`,
      });

      // Publish via Upload-Post API if enabled & API key is set
      const latestCfg = await readAutopilotConfig();
      if (latestCfg.uploadPostEnabled && latestCfg.uploadPostApiKey.trim()) {
        options?.onEvent?.(`Качване на „${car.title}“ чрез Upload-Post API...`);
        const pubRes = await publishJobToUploadPost({
          jobId: job.id,
          platforms: latestCfg.uploadPostPlatforms,
          postMode: latestCfg.postMode,
          scheduleSlotKey: slotKey,
        });

        if (pubRes.published) {
          await saveAutopilotConfig({
            lastPublishAt: Date.now(),
            totalAutopilotVideos: (latestCfg.totalAutopilotVideos || 0) + 1,
          });
          await appendAutopilotHistory({
            slotKey,
            carId: car.id,
            carTitle: car.title,
            jobId: job.id,
            requestId: pubRes.requestId,
            action: "publish",
            status: "success",
            message: `Публикувано в ${latestCfg.uploadPostPlatforms.join(", ").toUpperCase()} (${latestCfg.postMode}) — Request ID: ${pubRes.requestId}`,
          });
        } else {
          await appendAutopilotHistory({
            slotKey,
            carId: car.id,
            carTitle: car.title,
            jobId: job.id,
            action: "error",
            status: "error",
            message: `Видеото е готово, но Upload-Post върна грешка: ${pubRes.error}`,
          });
        }
      } else {
        await saveAutopilotConfig({
          totalAutopilotVideos: (latestCfg.totalAutopilotVideos || 0) + 1,
        });
        await appendAutopilotHistory({
          slotKey,
          carId: car.id,
          carTitle: car.title,
          jobId: job.id,
          action: "publish",
          status: "warning",
          message:
            "Видеото е генерирано в Архива (Автоматичното качване изчаква въвеждане на Upload-Post API ключ).",
        });
      }
    }

    const refreshed = await readAutopilotConfig();
    const finalMsg =
      renderedJobs.length > 0
        ? `Завършен Автопилот цикъл (${renderedJobs.length} видео реклама: ${renderedJobs.map((j) => j.carTitle.split("/")[0]).join(", ")}).`
        : "Цикълът приключи без нови автомобили за рендиране.";

    await saveAutopilotConfig({
      lastRunStatus: "completed",
      lastRunMessage: finalMsg,
      ...(options?.slotKey
        ? { completedScheduleSlots: [...refreshed.completedScheduleSlots, options.slotKey] }
        : {}),
    });

    return { ok: true, message: finalMsg, renderedJobs };
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    await saveAutopilotConfig({
      lastRunStatus: "failed",
      lastRunMessage: `Грешка в Автопилот: ${errMsg}`,
    });
    await appendAutopilotHistory({
      slotKey: options?.slotKey,
      action: "error",
      status: "error",
      message: errMsg,
    });
    return { ok: false, message: errMsg, renderedJobs };
  } finally {
    isCycleRunning = false;
  }
}

/**
 * Checks every minute in `Europe/Sofia` timezone whether a configured schedule slot has arrived.
 * Uses a 12-minute grace window + persistent `completedScheduleSlots` history to guarantee
 * exact once-per-slot execution without ping-pong or duplicate posts.
 */
async function checkSofiaScheduleTick(): Promise<void> {
  if (isCycleRunning) return;
  try {
    const cfg = await readAutopilotConfig();
    if (!cfg.enabled) return;

    const slots = normalizeScheduleSlots(cfg.scheduleTimes);
    if (slots.length === 0) return;

    const sofia = getSofiaTime();
    const nowMins = sofia.hour * 60 + sofia.minute;

    for (const slotHm of slots) {
      const [hh, mm] = slotHm.split(":").map(Number);
      const slotMins = hh * 60 + mm;
      const diff = nowMins - slotMins;

      // Trigger if current Sofia time is within [slot, slot + 12 min] and this slotKey hasn't executed today
      if (diff >= 0 && diff <= 12) {
        const slotKey = `${sofia.dateYmd}@${slotHm}`;
        if (
          triggeredMemorySlots.has(slotKey) ||
          cfg.completedScheduleSlots.includes(slotKey)
        ) {
          continue;
        }
        triggeredMemorySlots.add(slotKey);
        console.log(`[autopilot] Triggering Europe/Sofia scheduled slot ${slotKey}...`);
        await runAutopilotCycle({ slotKey, isManualTrigger: false });
        break;
      }
    }
  } catch (err) {
    console.warn("[autopilot] Schedule tick warning:", err);
  }
}

export function startAutopilotScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  // Cron tick every minute explicitly anchored to Europe/Sofia
  cron.schedule(
    "* * * * *",
    () => {
      void checkSofiaScheduleTick();
    },
    { timezone: "Europe/Sofia" },
  );

  console.log("[autopilot] Europe/Sofia scheduler active.");
}

export function isAutopilotBusy(): boolean {
  return isCycleRunning;
}
