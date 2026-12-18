/**
 * IS AUTO Varna — Non-Blocking Background Clip Upload & Persistent Disk-Staged Queue Engine
 *
 * Solves waiting for video clips to upload/analyze AND prevents losing uploads when leaving the website:
 * 1. INSTANT NON-BLOCKING INTAKE:
 *    - Selecting 1 or 20 clips returns immediately — users can keep picking more clips, edit title/price,
 *      choose a car listing, switch tabs, or immediately leave Safari without waiting.
 *    - Rapid multi-batch selections append to a single FIFO queue with ZERO stale-state overwrites.
 * 2. RAW-FIRST DISK STAGING (IndexedDB `pending_clip_uploads` + `clip_media_binaries`):
 *    - Always streams selected files' raw 8 MB binary chunks to IndexedDB FIRST (10–20× faster than 4K
 *      video seeking + audio decode) BEFORE starting heavy frame analysis.
 *    - Once `allStagedOnDisk === true`, every clip is permanently locked on disk — even if the user
 *      completely closes Safari, reopening the site auto-resumes and finishes analyzing all staged clips!
 * 3. CONTINUOUS BACKGROUND EXECUTION WHEN LEAVING THE WEBSITE:
 *    - Synchronously unlocks iOS Background Upload Keep-Alive (19 Hz sub-audible `<audio loop>` +
 *      Lock Screen / Dynamic Island live progress via `navigator.mediaSession` + floating PiP monitor +
 *      Screen Wake Lock + unthrottled `MessageChannel` yields) so minimizing Safari, switching apps,
 *      or locking the iPhone keeps staging & analysis running automatically!
 * 4. PROGRESSIVE CLIP DELIVERY:
 *    - Each clip appears in the Studio UI immediately upon finishing (never waiting for the whole batch).
 */

import type { LoadedDirectorClip } from "./clip-analyzer";
import { analyzeUploadedClip } from "./clip-analyzer";
import {
  clearPendingClipUploadsInIdb,
  loadPendingClipUploadsFromIdb,
  markPendingClipUploadCompletedInIdb,
  probeFileActuallyReadable,
  restoreStagedUploadFileFromIdb,
  stageFileForBackgroundUploadInIdb,
  type PendingClipUploadKind,
} from "./clip-session-store";
import {
  startIosBackgroundUploadKeepAlive,
  yieldUnthrottledRenderTick,
  type BackgroundKeepAliveSession,
} from "./ios-background-keepalive";

export type UploadQueueItemStatus =
  | "queued"
  | "staging"
  | "staged"
  | "analyzing"
  | "completed"
  | "failed";

export interface ClipUploadQueueItemView {
  queueId: string;
  filename: string;
  sizeMb: number;
  kind: PendingClipUploadKind;
  status: UploadQueueItemStatus;
  stagePct: number;
  stagedOnDisk: boolean;
  message: string;
}

export interface ClipUploadQueueSnapshot {
  active: boolean;
  totalCount: number;
  stagedOnDiskCount: number;
  completedCount: number;
  failedCount: number;
  pendingCount: number;
  overallPct: number;
  allStagedOnDisk: boolean;
  statusMessage: string;
  activeFilename: string;
  canTogglePip: boolean;
  pipActive: boolean;
  resumedFromDisk: boolean;
  items: ClipUploadQueueItemView[];
}

export interface EnqueueUploadFilesResult {
  enqueuedCount: number;
  skippedStaticCount: number;
}

interface InternalQueueItem {
  queueId: string;
  file: File;
  filename: string;
  sizeMb: number;
  kind: PendingClipUploadKind;
  order: number;
  enqueuedAt: number;
  status: UploadQueueItemStatus;
  stagingRatio: number;
  stagedOnDisk: boolean;
  message: string;
  resumedFromDisk: boolean;
}

export interface BackgroundClipUploadQueueCallbacks {
  getSessionTitle?: () => string;
  getCurrentClipCount: () => number;
  onSnapshot: (snapshot: ClipUploadQueueSnapshot) => void;
  onVideoClipReady: (clip: LoadedDirectorClip) => Promise<void> | void;
  onProcessCarSound: (file: File, opts?: { silentOnFail?: boolean }) => Promise<boolean>;
  onBatchFinished?: (summary: {
    completedClips: LoadedDirectorClip[];
    loadedAudioCount: number;
    failedCount: number;
    resumedFromDisk: boolean;
  }) => Promise<void> | void;
  onError?: (message: string) => void;
  /** Optional dependency injection overrides for deterministic unit tests */
  analyzeClipImpl?: typeof analyzeUploadedClip;
  startKeepAliveImpl?: (title: string) => BackgroundKeepAliveSession;
}

export function isStaticNonMediaFile(file: Pick<File, "type" | "name">): boolean {
  const mime = String(file.type || "").toLowerCase();
  const name = String(file.name || "");
  return (
    mime.startsWith("image/") ||
    mime === "application/pdf" ||
    /\.(pdf|png|jpe?g|heic|heif|webp|gif|svg|txt|zip|docx?|xlsx?)$/i.test(name)
  );
}

export function isExplicitAudioFile(file: Pick<File, "type" | "name">): boolean {
  const mime = String(file.type || "").toLowerCase();
  const name = String(file.name || "");
  return (
    mime.startsWith("audio/") ||
    /\.(m4a|mp3|wav|aac|ogg|oga|flac|caf|m4r|wma|opus|aiff?)$/i.test(name)
  );
}

export const IDLE_UPLOAD_QUEUE_SNAPSHOT: ClipUploadQueueSnapshot = {
  active: false,
  totalCount: 0,
  stagedOnDiskCount: 0,
  completedCount: 0,
  failedCount: 0,
  pendingCount: 0,
  overallPct: 0,
  allStagedOnDisk: true,
  statusMessage: "",
  activeFilename: "",
  canTogglePip: false,
  pipActive: false,
  resumedFromDisk: false,
  items: [],
};

export class BackgroundClipUploadQueue {
  private readonly callbacks: BackgroundClipUploadQueueCallbacks;
  private readonly itemsById = new Map<string, InternalQueueItem>();
  private readonly stagingQueue: InternalQueueItem[] = [];
  private readonly analysisQueue: InternalQueueItem[] = [];
  private readonly batchCompletedClips: LoadedDirectorClip[] = [];
  private batchLoadedAudioCount = 0;
  private batchResumedFromDisk = false;
  private nextOrder = 1;
  private pumpRunning = false;
  private activeStagingPromise: Promise<void> | null = null;
  private abortCtrl: AbortController | null = null;
  private keepAlive: BackgroundKeepAliveSession | null = null;
  private releaseKeepAliveTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private disposed = false;

  constructor(callbacks: BackgroundClipUploadQueueCallbacks) {
    this.callbacks = callbacks;
  }

  private ensureKeepAlive(titleHint?: string): void {
    if (this.releaseKeepAliveTimer !== null) {
      globalThis.clearTimeout(this.releaseKeepAliveTimer);
      this.releaseKeepAliveTimer = null;
    }
    if (this.keepAlive) return;
    const title = titleHint || this.callbacks.getSessionTitle?.() || "IS AUTO Варна";
    const starter = this.callbacks.startKeepAliveImpl || startIosBackgroundUploadKeepAlive;
    try {
      this.keepAlive = starter(title);
    } catch {
      this.keepAlive = null;
    }
  }

  private releaseKeepAliveNow(): void {
    if (this.releaseKeepAliveTimer !== null) {
      globalThis.clearTimeout(this.releaseKeepAliveTimer);
      this.releaseKeepAliveTimer = null;
    }
    if (this.keepAlive) {
      try {
        this.keepAlive.release();
      } catch {}
      this.keepAlive = null;
    }
  }

  private scheduleKeepAliveRelease(delayMs = 1200): void {
    if (this.releaseKeepAliveTimer !== null) {
      globalThis.clearTimeout(this.releaseKeepAliveTimer);
    }
    this.releaseKeepAliveTimer = globalThis.setTimeout(() => {
      this.releaseKeepAliveTimer = null;
      if (!this.pumpRunning && this.stagingQueue.length === 0 && this.analysisQueue.length === 0) {
        this.releaseKeepAliveNow();
      }
    }, delayMs);
    (this.releaseKeepAliveTimer as unknown as { unref?: () => void })?.unref?.();
  }

  private buildSnapshot(): ClipUploadQueueSnapshot {
    const allItems = Array.from(this.itemsById.values()).sort((a, b) => a.order - b.order);
    if (allItems.length === 0) {
      return IDLE_UPLOAD_QUEUE_SNAPSHOT;
    }

    let stagedCount = 0;
    let completedCount = 0;
    let failedCount = 0;
    let weightedSum = 0;
    let activeItem: InternalQueueItem | null = null;

    for (const item of allItems) {
      if (item.stagedOnDisk || item.status === "completed") stagedCount++;
      if (item.status === "completed") {
        completedCount++;
        weightedSum += 100;
      } else if (item.status === "failed") {
        failedCount++;
        weightedSum += 100;
      } else if (item.status === "analyzing") {
        activeItem = item;
        weightedSum += 68;
      } else if (item.status === "staged") {
        weightedSum += 42;
      } else if (item.status === "staging") {
        activeItem = activeItem || item;
        weightedSum += Math.round(item.stagingRatio * 40);
      } else {
        weightedSum += 2;
      }
    }

    const totalCount = allItems.length;
    const finishedCount = completedCount + failedCount;
    const pendingCount = Math.max(0, totalCount - finishedCount);
    const active = pendingCount > 0 || this.pumpRunning;
    const allStagedOnDisk = allItems.every(
      (it) => it.stagedOnDisk || it.status === "completed" || it.status === "failed",
    );
    const overallPct =
      totalCount > 0
        ? Math.min(active ? 99 : 100, Math.max(active ? 3 : 100, Math.round(weightedSum / totalCount)))
        : 0;

    let statusMessage = "";
    if (!active) {
      statusMessage = `✅ Качени са ${completedCount}/${totalCount} клипа.`;
    } else if (!allStagedOnDisk) {
      const stagingNow = allItems.find((i) => i.status === "staging");
      statusMessage = stagingNow
        ? `💾 Запазвам на устройството (${stagedCount + 1}/${totalCount}): ${stagingNow.filename} (${Math.round(stagingNow.stagingRatio * 100)}%)...`
        : `💾 Запазвам файловете на устройството (${stagedCount}/${totalCount}) за фоново качване...`;
    } else {
      const analyzingNow = allItems.find((i) => i.status === "analyzing");
      statusMessage = analyzingNow
        ? `⚡ Всички ${totalCount} файла са запазени — анализирам ${finishedCount + 1}/${totalCount} (${analyzingNow.filename}) във фонов режим (можете да излезете от сайта)...`
        : `⚡ Всички ${totalCount} файла са запазени — обработвам във фонов режим (${finishedCount}/${totalCount})...`;
    }

    return {
      active,
      totalCount,
      stagedOnDiskCount: stagedCount,
      completedCount,
      failedCount,
      pendingCount,
      overallPct,
      allStagedOnDisk,
      statusMessage,
      activeFilename: activeItem?.filename || "",
      canTogglePip: Boolean(this.keepAlive?.canRequestPip()),
      pipActive: Boolean(this.keepAlive?.isPipActive()),
      resumedFromDisk: this.batchResumedFromDisk,
      items: allItems.map((it) => ({
        queueId: it.queueId,
        filename: it.filename,
        sizeMb: it.sizeMb,
        kind: it.kind,
        status: it.status,
        stagePct:
          it.status === "completed" || it.status === "failed"
            ? 100
            : it.status === "analyzing"
              ? 75
              : it.status === "staged"
                ? 45
                : it.status === "staging"
                  ? Math.max(5, Math.round(it.stagingRatio * 40))
                  : 0,
        stagedOnDisk: it.stagedOnDisk,
        message: it.message,
      })),
    };
  }

  private emitSnapshot(): void {
    if (this.disposed) return;
    const snap = this.buildSnapshot();
    if (snap.active && this.keepAlive) {
      const title = `${snap.completedCount}/${snap.totalCount} клипа • ${
        this.callbacks.getSessionTitle?.() || "IS AUTO Варна"
      }`;
      this.keepAlive.updateProgress(snap.overallPct, snap.statusMessage, title);
    }
    this.callbacks.onSnapshot(snap);
  }

  /**
   * Synchronously enqueues newly selected files (videos and/or engine audio) WITHOUT blocking the UI!
   * Unlocks iOS Background Upload Keep-Alive synchronously BEFORE any `await` so leaving Safari
   * immediately after selection keeps staging & analysis running in the background.
   */
  enqueueFiles(
    files: FileList | ReadonlyArray<File> | null | undefined,
    opts?: { forceKind?: PendingClipUploadKind },
  ): EnqueueUploadFilesResult {
    if (this.disposed || !files || files.length === 0) {
      return { enqueuedCount: 0, skippedStaticCount: 0 };
    }

    const list = Array.from(files);
    const accepted: Array<{ file: File; kind: PendingClipUploadKind }> = [];
    let skippedStaticCount = 0;

    for (const file of list) {
      if (!file) continue;
      if (opts?.forceKind !== "car_sound" && isStaticNonMediaFile(file)) {
        skippedStaticCount++;
        continue;
      }
      const kind: PendingClipUploadKind =
        opts?.forceKind || (isExplicitAudioFile(file) ? "car_sound" : "video_or_auto");
      accepted.push({ file, kind });
    }

    if (accepted.length === 0) {
      return { enqueuedCount: 0, skippedStaticCount };
    }

    // Unlock iOS AVAudioSession + MediaSession + PiP SYNCHRONOUSLY inside file-input change gesture!
    this.ensureKeepAlive(
      `${accepted.length} ${accepted.length === 1 ? "клип" : "клипа"} • ${
        this.callbacks.getSessionTitle?.() || "IS AUTO Варна"
      }`,
    );

    // If a previous batch had already finished, clear its completed summary rows before starting fresh
    if (!this.pumpRunning && this.stagingQueue.length === 0 && this.analysisQueue.length === 0) {
      this.itemsById.clear();
      this.batchCompletedClips.length = 0;
      this.batchLoadedAudioCount = 0;
      this.batchResumedFromDisk = false;
    }

    const now = Date.now();
    for (const { file, kind } of accepted) {
      const order = this.nextOrder++;
      const queueId = `clip_q_${now}_${order}_${Math.random().toString(36).slice(2, 7)}`;
      const item: InternalQueueItem = {
        queueId,
        file,
        filename: file.name || `clip_${order}.mp4`,
        sizeMb: Math.round((file.size / (1024 * 1024)) * 10) / 10,
        kind,
        order,
        enqueuedAt: now,
        status: "queued",
        stagingRatio: 0,
        stagedOnDisk: false,
        message: "В опашка за запазване...",
        resumedFromDisk: false,
      };
      this.itemsById.set(queueId, item);
      this.stagingQueue.push(item);
    }

    this.emitSnapshot();
    void this.startPump();
    return { enqueuedCount: accepted.length, skippedStaticCount };
  }

  /**
   * Restores any clips that were staged to IndexedDB before the user closed Safari/reloaded,
   * skipping clips already hydrated in `alreadyLoadedClipIds`, and resumes background analysis automatically!
   */
  async resumePersistedUploadsFromIdb(
    alreadyLoadedClipIds: ReadonlySet<string> = new Set(),
  ): Promise<number> {
    if (this.disposed) return 0;
    const persisted = await loadPendingClipUploadsFromIdb();
    if (this.disposed || persisted.length === 0) return 0;

    let resumedCount = 0;
    for (const { entry, file } of persisted) {
      if (alreadyLoadedClipIds.has(entry.queueId)) {
        await markPendingClipUploadCompletedInIdb(entry.queueId, { deleteBinary: false });
        continue;
      }
      if (this.itemsById.has(entry.queueId)) continue;

      const order = this.nextOrder++;
      const item: InternalQueueItem = {
        queueId: entry.queueId,
        file,
        filename: entry.filename || file.name,
        sizeMb: Math.round(((entry.fileByteLength || file.size) / (1024 * 1024)) * 10) / 10,
        kind: entry.kind,
        order,
        enqueuedAt: entry.enqueuedAt || Date.now(),
        status: "staged",
        stagingRatio: 1,
        stagedOnDisk: true,
        message: "Запазен на устройството — довършва се автоматично...",
        resumedFromDisk: true,
      };
      this.itemsById.set(item.queueId, item);
      this.analysisQueue.push(item);
      resumedCount++;
    }

    if (resumedCount > 0) {
      this.batchResumedFromDisk = true;
      this.ensureKeepAlive(`Довършване на ${resumedCount} клипа`);
      this.emitSnapshot();
      void this.startPump();
    }
    return resumedCount;
  }

  async togglePictureInPicture(): Promise<boolean> {
    if (!this.keepAlive) return false;
    const active = await this.keepAlive.togglePictureInPicture();
    this.emitSnapshot();
    return active;
  }

  isActive(): boolean {
    return (
      this.pumpRunning || this.stagingQueue.length > 0 || this.analysisQueue.length > 0
    );
  }

  hasUnstagedFiles(): boolean {
    for (const item of this.itemsById.values()) {
      if (
        !item.stagedOnDisk &&
        item.status !== "completed" &&
        item.status !== "failed"
      ) {
        return true;
      }
    }
    return false;
  }

  async cancelAll(opts?: { deleteOrphanBinaries?: boolean }): Promise<void> {
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.stagingQueue.length = 0;
    this.analysisQueue.length = 0;
    this.itemsById.clear();
    this.batchCompletedClips.length = 0;
    this.batchLoadedAudioCount = 0;
    this.batchResumedFromDisk = false;
    this.pumpRunning = false;
    this.releaseKeepAliveNow();
    if (this.activeStagingPromise) {
      await Promise.race([
        this.activeStagingPromise.catch(() => {}),
        new Promise<void>((r) => globalThis.setTimeout(r, 2500)),
      ]);
    }
    await clearPendingClipUploadsInIdb({
      deleteOrphanBinaries: opts?.deleteOrphanBinaries !== false,
    });
    if (!this.disposed) {
      this.callbacks.onSnapshot(IDLE_UPLOAD_QUEUE_SNAPSHOT);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.pumpRunning = false;
    this.stagingQueue.length = 0;
    this.analysisQueue.length = 0;
    this.releaseKeepAliveNow();
  }

  private async startPump(): Promise<void> {
    if (this.pumpRunning || this.disposed) return;
    this.pumpRunning = true;
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const analyzeFn = this.callbacks.analyzeClipImpl || analyzeUploadedClip;

    try {
      while (
        !this.disposed &&
        !ctrl.signal.aborted &&
        (this.stagingQueue.length > 0 || this.analysisQueue.length > 0)
      ) {
        // PRIORITY 1: Always lock newly picked raw files into IndexedDB FIRST!
        // Sequential 8 MB flash writes run 10-20x faster than 4K video seeking + audio decoding,
        // protecting every selected clip against Safari close/Jetsam within seconds.
        if (this.stagingQueue.length > 0) {
          const item = this.stagingQueue.shift()!;
          if (ctrl.signal.aborted || this.disposed) break;

          item.status = "staging";
          item.stagingRatio = 0.05;
          item.message = "Запазвам файла за фоново качване...";
          this.emitSnapshot();

          let lastEmitAt = Date.now();
          let stagedEntry: Awaited<ReturnType<typeof stageFileForBackgroundUploadInIdb>> = null;
          const stageRun = stageFileForBackgroundUploadInIdb({
            queueId: item.queueId,
            file: item.file,
            kind: item.kind,
            order: item.order,
            enqueuedAt: item.enqueuedAt,
            abortSignal: ctrl.signal,
            onProgress: (done, total) => {
              item.stagingRatio = total > 0 ? Math.min(1, done / total) : 1;
              const now = Date.now();
              if (now - lastEmitAt >= 180 || done >= total) {
                lastEmitAt = now;
                this.emitSnapshot();
              }
            },
          });
          this.activeStagingPromise = stageRun.then(
            () => undefined,
            () => undefined,
          );
          try {
            stagedEntry = await stageRun;
          } finally {
            this.activeStagingPromise = null;
          }

          if (ctrl.signal.aborted || this.disposed) break;

          item.stagedOnDisk = Boolean(stagedEntry);
          item.stagingRatio = 1;
          item.status = "staged";
          item.message = item.stagedOnDisk
            ? "Запазен на устройството — чака фонов анализ"
            : "В паметта — чака анализ";
          this.analysisQueue.push(item);
          this.emitSnapshot();
          await yieldUnthrottledRenderTick(ctrl.signal);
          continue;
        }

        // PRIORITY 2: Progressively analyze staged clips 1 at a time (ultra-low iOS RAM!)
        const item = this.analysisQueue.shift()!;
        if (ctrl.signal.aborted || this.disposed) break;

        item.status = "analyzing";
        item.message =
          item.kind === "car_sound"
            ? "Анализирам звука на двигателя..."
            : "Анализирам кадри, интериор/екстериор и аудио...";
        this.emitSnapshot();

        // Ensure File bytes are readable; if Safari detached the volatile /tmp handle while backgrounded,
        // seamlessly hydrate owned bytes directly from IndexedDB!
        let workingFile: File | null = item.file;
        const readable = await probeFileActuallyReadable(workingFile);
        if (!readable && item.stagedOnDisk) {
          workingFile = await restoreStagedUploadFileFromIdb(item.queueId, item.filename);
          if (workingFile) {
            item.file = workingFile;
          }
        }

        if (ctrl.signal.aborted || this.disposed) break;

        if (!workingFile) {
          item.status = "failed";
          item.message = "Файлът не можа да бъде прочетен.";
          await markPendingClipUploadCompletedInIdb(item.queueId, { deleteBinary: true });
          this.callbacks.onError?.(`Грешка при четене на ${item.filename}`);
          this.emitSnapshot();
          continue;
        }

        if (item.kind === "car_sound") {
          try {
            const ok = await this.callbacks.onProcessCarSound(workingFile, { silentOnFail: false });
            if (ctrl.signal.aborted || this.disposed) break;
            if (ok) {
              this.batchLoadedAudioCount++;
              item.status = "completed";
              item.message = "Звукът на двигателя е зареден ✅";
            } else {
              item.status = "failed";
              item.message = "Няма разпознато аудио.";
            }
          } catch (err: any) {
            if (ctrl.signal.aborted || this.disposed) break;
            item.status = "failed";
            item.message = err?.message || "Грешка при звука.";
          }
          // Car sound is persisted by Studio session under its own signature; clean queue record + temp binary
          await markPendingClipUploadCompletedInIdb(item.queueId, { deleteBinary: true });
          this.emitSnapshot();
          await yieldUnthrottledRenderTick(ctrl.signal);
          continue;
        }

        // Video OR extensionless/MPEG-4 container: try video analysis first, auto-fallback to Car Engine Sound!
        try {
          const clipIdx = this.callbacks.getCurrentClipCount();
          const analyzed = await analyzeFn(
            workingFile,
            clipIdx,
            (msg) => {
              item.message = msg;
              this.emitSnapshot();
            },
            { clipId: item.queueId, abortSignal: ctrl.signal },
          );
          if (ctrl.signal.aborted || this.disposed) break;

          await this.callbacks.onVideoClipReady(analyzed);
          // Keep binary chunks in `clip_media_binaries` because `analyzed.clipId === item.queueId`!
          await markPendingClipUploadCompletedInIdb(item.queueId, { deleteBinary: false });
          this.batchCompletedClips.push(analyzed);
          item.status = "completed";
          item.message = `Готов (${analyzed.duration.toFixed(1)}s) ✅`;
        } catch (err: any) {
          if (ctrl.signal.aborted || this.disposed || err?.message === "UPLOAD_ABORTED") {
            break;
          }
          const isAudioOnly =
            err?.code === "AUDIO_ONLY_MEDIA_FILE" ||
            String(err?.message || "").includes("AUDIO_ONLY_MEDIA_FILE");
          const ok = await this.callbacks.onProcessCarSound(workingFile, {
            silentOnFail: !isAudioOnly,
          });
          if (ctrl.signal.aborted || this.disposed) break;
          if (ok) {
            this.batchLoadedAudioCount++;
            item.status = "completed";
            item.message = "Звук на двигател ✅";
          } else {
            item.status = "failed";
            item.message = err?.message || `Грешка при четене на ${item.filename}`;
            this.callbacks.onError?.(item.message);
          }
          await markPendingClipUploadCompletedInIdb(item.queueId, { deleteBinary: true });
        }

        this.emitSnapshot();
        await yieldUnthrottledRenderTick(ctrl.signal);
      }
    } finally {
      const isCurrentPump = this.abortCtrl === ctrl;
      const wasAborted = ctrl.signal.aborted || this.disposed || !isCurrentPump;
      if (isCurrentPump) {
        this.abortCtrl = null;
        this.pumpRunning = false;
      }

      if (!wasAborted && this.stagingQueue.length === 0 && this.analysisQueue.length === 0) {
        const completedClips = [...this.batchCompletedClips];
        const loadedAudioCount = this.batchLoadedAudioCount;
        const resumedFromDisk = this.batchResumedFromDisk;
        const failedCount = Array.from(this.itemsById.values()).filter(
          (i) => i.status === "failed",
        ).length;

        this.batchCompletedClips.length = 0;
        this.batchLoadedAudioCount = 0;
        this.batchResumedFromDisk = false;

        if (this.keepAlive) {
          const title = this.callbacks.getSessionTitle?.() || "IS AUTO Варна";
          this.keepAlive.markCompleted(`${completedClips.length} клипа • ${title}`);
          this.scheduleKeepAliveRelease(1500);
        }

        // Fire optional browser notification if user is currently outside the website tab
        try {
          if (
            completedClips.length > 0 &&
            typeof document !== "undefined" &&
            document.visibilityState !== "visible" &&
            typeof Notification !== "undefined" &&
            Notification.permission === "granted"
          ) {
            new Notification("IS AUTO Варна — Клиповете са качени!", {
              body: `Готови са ${completedClips.length} видео клипа. Върнете се в Студиото за рендер.`,
            });
          }
        } catch {}

        // Clear finished queue list and notify Studio UI
        this.itemsById.clear();
        this.callbacks.onSnapshot(IDLE_UPLOAD_QUEUE_SNAPSHOT);

        if (completedClips.length > 0 || loadedAudioCount > 0) {
          await this.callbacks.onBatchFinished?.({
            completedClips,
            loadedAudioCount,
            failedCount,
            resumedFromDisk,
          });
        }
      }
    }
  }
}
