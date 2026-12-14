import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FolderDown,
  ImagePlus,
  Layers,
  RotateCcw,
  Sliders,
  Sparkles,
  Share2,
  Trash2,
  Wand2,
} from "lucide-react";
import type { ClientCarListing } from "../api";
import demoCarPhotoUrl from "../assets/sample-car-demo.jpg";
import {
  buildStoreZipBlob,
  decodeImageBlobToNormalizedCanvas,
  deduplicateBatchFilenames,
  downloadBlobFileSafely,
  exportEditedPhotoBlob,
  sanitizePhotoExportFilename,
  shareMultiplePhotosToGallery,
  type PhotoExportFormat,
} from "../photo-studio-export";
import {
  createDefaultPhotoEditSettings,
  PHOTO_STUDIO_PRESET_LIST,
  PHOTO_STUDIO_PRESETS,
  PhotoStudioWebGlGrader,
  renderEditedPhotoToCanvas,
  type PhotoBackdropMode,
  type PhotoPreviewViewMode,
  type PhotoStudioEditSettings,
  type PhotoStudioPresetId,
} from "../photo-studio-grader";
import {
  segmentCarPhotoSource,
  type CarPhotoSemanticMasks,
} from "../photo-studio-masking";

interface StudioPhotoItem {
  id: string;
  originalName: string;
  status: "queued" | "masking" | "grading" | "ready" | "error";
  errorMessage?: string;
  naturalWidth: number;
  naturalHeight: number;
  sourceCanvas: HTMLCanvasElement | null;
  previewCanvas: HTMLCanvasElement | null;
  thumbUrl: string;
  editedThumbUrl: string;
  masks: CarPhotoSemanticMasks | null;
  settings: PhotoStudioEditSettings;
  editedBlob: Blob | null;
  editedFormat: PhotoExportFormat;
  exportWidth: number;
  exportHeight: number;
  exportDirty: boolean;
}

interface PhotoStudioViewProps {
  selectedCar: ClientCarListing | null;
  onNotify?: (message: string) => void;
}

function formatBytesShort(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const PhotoStudioView: React.FC<PhotoStudioViewProps> = ({
  selectedCar,
  onNotify,
}) => {
  const [items, setItems] = useState<StudioPhotoItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [exportFormat, setExportFormat] = useState<PhotoExportFormat>("jpeg");
  const [viewMode, setViewMode] = useState<PhotoPreviewViewMode>("edited");
  const [holdingOriginal, setHoldingOriginal] = useState(false);
  const [splitX, setSplitX] = useState<number>(0.5);
  const [isDraggingDropzone, setIsDraggingDropzone] = useState(false);
  const [batchBusyMessage, setBatchBusyMessage] = useState<string>("");
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [importingCarPhotos, setImportingCarPhotos] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const graderRef = useRef<PhotoStudioWebGlGrader | null>(null);
  const splitDraggingRef = useRef<boolean>(false);
  const itemsRef = useRef<StudioPhotoItem[]>(items);
  itemsRef.current = items;

  useEffect(() => {
    graderRef.current = new PhotoStudioWebGlGrader(1600, 1200);
    return () => {
      graderRef.current?.dispose();
      graderRef.current = null;
    };
  }, []);

  const activeItem = useMemo(() => {
    if (!items.length) return null;
    return items.find((it) => it.id === activeId) || items[0];
  }, [items, activeId]);

  const activeIndex = useMemo(() => {
    if (!activeItem) return -1;
    return items.findIndex((it) => it.id === activeItem.id);
  }, [items, activeItem]);

  const readyItems = useMemo(
    () => items.filter((it) => it.status === "ready" && it.masks && it.sourceCanvas),
    [items],
  );

  const processingCount = useMemo(
    () =>
      items.filter(
        (it) => it.status === "queued" || it.status === "masking" || it.status === "grading",
      ).length,
    [items],
  );

  const totalEstimatedBytes = useMemo(
    () => readyItems.reduce((acc, it) => acc + (it.editedBlob?.size || 0), 0),
    [readyItems],
  );

  const generateUpdatedThumbDataUrl = useCallback(
    (previewCanvas: HTMLCanvasElement, masks: CarPhotoSemanticMasks, settings: PhotoStudioEditSettings): string => {
      const tw = 320;
      const th = Math.max(180, Math.round((previewCanvas.height / Math.max(1, previewCanvas.width)) * tw));
      const tmp = document.createElement("canvas");
      tmp.width = tw;
      tmp.height = th;
      renderEditedPhotoToCanvas(
        graderRef.current,
        previewCanvas,
        tmp,
        tw,
        th,
        masks,
        settings,
        "edited",
        0.5,
      );
      const url = tmp.toDataURL("image/jpeg", 0.82);
      tmp.width = 1;
      tmp.height = 1;
      return url;
    },
    [],
  );

  // Live 60 FPS WebGL render whenever active photo, sliders, viewMode, or splitX changes
  useEffect(() => {
    const canvas = stageCanvasRef.current;
    if (!canvas || !activeItem || !activeItem.previewCanvas || !activeItem.masks) return;

    const effectiveView: PhotoPreviewViewMode = holdingOriginal ? "original" : viewMode;
    renderEditedPhotoToCanvas(
      graderRef.current,
      activeItem.previewCanvas,
      canvas,
      activeItem.previewCanvas.width,
      activeItem.previewCanvas.height,
      activeItem.masks,
      activeItem.settings,
      effectiveView,
      splitX,
    );
  }, [activeItem, viewMode, holdingOriginal, splitX]);

  // Debounced full-resolution export blob regeneration after slider tweaks
  useEffect(() => {
    if (!activeItem || activeItem.status !== "ready" || !activeItem.masks || !activeItem.sourceCanvas) {
      return;
    }
    if (!activeItem.exportDirty && activeItem.editedFormat === exportFormat && activeItem.editedBlob) {
      return;
    }

    const targetId = activeItem.id;
    const snapSettings = activeItem.settings;
    const snapFormat = exportFormat;
    const snapSource = activeItem.sourceCanvas;
    const snapPreview = activeItem.previewCanvas;
    const snapMasks = activeItem.masks;

    const timer = window.setTimeout(async () => {
      try {
        const editedThumbUrl = snapPreview
          ? generateUpdatedThumbDataUrl(snapPreview, snapMasks, snapSettings)
          : "";
        const { blob, width, height } = await exportEditedPhotoBlob({
          grader: graderRef.current,
          sourceCanvas: snapSource,
          masks: snapMasks,
          settings: snapSettings,
          format: snapFormat,
        });

        setItems((prev) =>
          prev.map((it) => {
            if (it.id !== targetId) return it;
            // Only commit if settings haven't changed again while encoding
            if (it.settings !== snapSettings) return it;
            return {
              ...it,
              editedBlob: blob,
              editedFormat: snapFormat,
              exportWidth: width,
              exportHeight: height,
              editedThumbUrl: editedThumbUrl || it.editedThumbUrl,
              exportDirty: false,
            };
          }),
        );
      } catch {
        // Keep previous blob if background re-encode fails
      }
    }, 240);

    return () => window.clearTimeout(timer);
  }, [activeItem, exportFormat, generateUpdatedThumbDataUrl]);

  const ensureFreshItemBlob = useCallback(
    async (item: StudioPhotoItem, format: PhotoExportFormat): Promise<Blob | null> => {
      if (!item.sourceCanvas || !item.masks) return null;
      if (item.editedBlob && !item.exportDirty && item.editedFormat === format) {
        return item.editedBlob;
      }
      const { blob, width, height } = await exportEditedPhotoBlob({
        grader: graderRef.current,
        sourceCanvas: item.sourceCanvas,
        masks: item.masks,
        settings: item.settings,
        format,
      });
      setItems((prev) =>
        prev.map((it) =>
          it.id === item.id
            ? {
                ...it,
                editedBlob: blob,
                editedFormat: format,
                exportWidth: width,
                exportHeight: height,
                exportDirty: false,
              }
            : it,
        ),
      );
      return blob;
    },
    [],
  );

  const processIncomingBlobs = useCallback(
    async (incoming: Array<{ blob: Blob; name: string }>) => {
      if (!incoming.length) return;

      const defaultSettings = createDefaultPhotoEditSettings("is_auto_signature");
      const staged: StudioPhotoItem[] = incoming.map((entry, idx) => ({
        id: `photo_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
        originalName: entry.name || `car_photo_${idx + 1}.jpg`,
        status: "queued",
        naturalWidth: 0,
        naturalHeight: 0,
        sourceCanvas: null,
        previewCanvas: null,
        thumbUrl: "",
        editedThumbUrl: "",
        masks: null,
        settings: { ...defaultSettings },
        editedBlob: null,
        editedFormat: exportFormat,
        exportWidth: 0,
        exportHeight: 0,
        exportDirty: false,
      }));

      setItems((prev) => [...prev, ...staged]);
      setActiveId((prev) => prev || staged[0].id);

      for (let i = 0; i < staged.length; i++) {
        const current = staged[i];
        const rawBlob = incoming[i].blob;

        // Check if user removed this item before its turn
        if (
          itemsRef.current.length > 0 &&
          !itemsRef.current.some((x) => x.id === current.id) &&
          i > 0
        ) {
          continue;
        }

        setBatchBusyMessage(
          `AI Маскиране & Pro Color Grading (${i + 1} / ${staged.length}): ${current.originalName}`,
        );

        setItems((prev) =>
          prev.map((it) => (it.id === current.id ? { ...it, status: "masking" } : it)),
        );

        try {
          const decoded = await decodeImageBlobToNormalizedCanvas(rawBlob, 4096);
          const masks = await segmentCarPhotoSource(
            decoded.previewCanvas,
            decoded.previewCanvas.width,
            decoded.previewCanvas.height,
            { preferNeuralAi: true },
          );

          // Automatically select interior_luxury preset when an interior cabin photo is detected!
          const autoPresetId: PhotoStudioPresetId =
            masks.shotZone === "interior" ? "interior_luxury" : "is_auto_signature";
          const tunedSettings = createDefaultPhotoEditSettings(autoPresetId);

          setItems((prev) =>
            prev.map((it) =>
              it.id === current.id
                ? {
                    ...it,
                    status: "grading",
                    naturalWidth: decoded.naturalWidth,
                    naturalHeight: decoded.naturalHeight,
                    sourceCanvas: decoded.sourceCanvas,
                    previewCanvas: decoded.previewCanvas,
                    thumbUrl: decoded.thumbDataUrl,
                    masks,
                    settings: tunedSettings,
                  }
                : it,
            ),
          );

          // Yield 1 frame so UI updates smoothly during large batches
          await new Promise<void>((r) => window.setTimeout(r, 12));

          const editedThumbUrl = generateUpdatedThumbDataUrl(
            decoded.previewCanvas,
            masks,
            tunedSettings,
          );
          const exported = await exportEditedPhotoBlob({
            grader: graderRef.current,
            sourceCanvas: decoded.sourceCanvas,
            masks,
            settings: tunedSettings,
            format: exportFormat,
          });

          setItems((prev) =>
            prev.map((it) =>
              it.id === current.id
                ? {
                    ...it,
                    status: "ready",
                    editedThumbUrl,
                    editedBlob: exported.blob,
                    editedFormat: exportFormat,
                    exportWidth: exported.width,
                    exportHeight: exported.height,
                    exportDirty: false,
                  }
                : it,
            ),
          );
        } catch (err: any) {
          setItems((prev) =>
            prev.map((it) =>
              it.id === current.id
                ? {
                    ...it,
                    status: "error",
                    errorMessage: err?.message || "Грешка при обработка на снимката",
                  }
                : it,
            ),
          );
        }
      }

      setBatchBusyMessage("");
      onNotify?.(
        staged.length === 1
          ? "Снимката е автоматично обработена с AI маски и Pro Color Grading!"
          : `Готово! Автоматично обработени са ${staged.length} снимки — готови за изтегляне.`,
      );
    },
    [exportFormat, generateUpdatedThumbDataUrl, onNotify],
  );

  const handleFilesSelected = useCallback(
    (fileList: FileList | File[] | null) => {
      if (!fileList) return;
      const arr = Array.from(fileList).filter(
        (f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|bmp|avif|heic)$/i.test(f.name),
      );
      if (!arr.length) return;
      void processIncomingBlobs(arr.map((file) => ({ blob: file, name: file.name })));
    },
    [processIncomingBlobs],
  );

  const handleImportFromSelectedCar = useCallback(async () => {
    if (!selectedCar || importingCarPhotos) return;
    const urls = (selectedCar.photos || [])
      .map((p) => p.localPreviewUrl || p.url)
      .filter(Boolean)
      .slice(0, 18);
    if (!urls.length) return;

    setImportingCarPhotos(true);
    setBatchBusyMessage(`Извличане на снимки от обявата „${selectedCar.title}“...`);
    try {
      const fetched: Array<{ blob: Blob; name: string }> = [];
      for (let i = 0; i < urls.length; i++) {
        try {
          const resp = await fetch(urls[i]);
          if (!resp.ok) continue;
          const blob = await resp.blob();
          if (blob.size > 1024) {
            fetched.push({
              blob,
              name: `${selectedCar.title || "IS_AUTO_car"}_${String(
                i + 1,
              ).padStart(2, "0")}.jpg`,
            });
          }
        } catch {
          // Skip unreachable CORS URLs gracefully
        }
      }
      if (!fetched.length) {
        onNotify?.(
          "Директното извличане от mobile.bg е блокирано от CORS в статичен режим — качете снимките директно от устройството.",
        );
        return;
      }
      await processIncomingBlobs(fetched);
    } finally {
      setImportingCarPhotos(false);
      setBatchBusyMessage("");
    }
  }, [selectedCar, importingCarPhotos, processIncomingBlobs, onNotify]);

  const handleLoadDemoPhoto = useCallback(async () => {
    if (importingCarPhotos) return;
    setImportingCarPhotos(true);
    try {
      const resp = await fetch(demoCarPhotoUrl);
      if (!resp.ok) throw new Error("Демо снимката не е намерена");
      const blob = await resp.blob();
      await processIncomingBlobs([{ blob, name: "BMW_M5_V8_Outdoor_Lot.jpg" }]);
    } catch (err: any) {
      onNotify?.(err?.message || "Грешка при зареждане на демо снимката");
    } finally {
      setImportingCarPhotos(false);
    }
  }, [importingCarPhotos, processIncomingBlobs, onNotify]);

  const updateActiveSettings = useCallback(
    (updater: (prev: PhotoStudioEditSettings) => PhotoStudioEditSettings) => {
      if (!activeItem) return;
      const targetId = activeItem.id;
      setItems((prev) =>
        prev.map((it) =>
          it.id === targetId
            ? {
                ...it,
                settings: updater(it.settings),
                exportDirty: true,
              }
            : it,
        ),
      );
    },
    [activeItem],
  );

  const handleSelectPreset = useCallback(
    (presetId: PhotoStudioPresetId) => {
      const spec = PHOTO_STUDIO_PRESETS[presetId];
      updateActiveSettings((prev) => ({
        ...prev,
        preset: presetId,
        carPop: spec.defaultCarPop,
        bgSeparation: spec.defaultBgSeparation,
        skyDrama: spec.defaultSkyDrama,
        groundAnchor: spec.defaultGroundAnchor,
        exposureOffset: 0,
        contrastOffset: 0,
        shadowsOffset: 0,
        highlightsOffset: 0,
        temperatureOffset: 0,
        vibranceOffset: 0,
      }));
    },
    [updateActiveSettings],
  );

  const handleApplySettingsToAll = useCallback(async () => {
    if (!activeItem || items.length <= 1) return;
    const shared = { ...activeItem.settings };
    const snapFormat = exportFormat;

    setItems((prev) =>
      prev.map((it) => ({
        ...it,
        settings: { ...shared },
        exportDirty: true,
      })),
    );

    const snapshot = itemsRef.current;
    for (let i = 0; i < snapshot.length; i++) {
      const it = snapshot[i];
      if (!it.sourceCanvas || !it.masks) continue;
      setBatchBusyMessage(`Прилагане на стила върху всички снимки (${i + 1} / ${snapshot.length})...`);
      await new Promise<void>((r) => window.setTimeout(r, 8));
      try {
        const editedThumbUrl = it.previewCanvas
          ? generateUpdatedThumbDataUrl(it.previewCanvas, it.masks, shared)
          : it.editedThumbUrl;
        const exported = await exportEditedPhotoBlob({
          grader: graderRef.current,
          sourceCanvas: it.sourceCanvas,
          masks: it.masks,
          settings: shared,
          format: snapFormat,
        });
        setItems((prev) =>
          prev.map((row) =>
            row.id === it.id
              ? {
                  ...row,
                  settings: { ...shared },
                  editedThumbUrl,
                  editedBlob: exported.blob,
                  editedFormat: snapFormat,
                  exportWidth: exported.width,
                  exportHeight: exported.height,
                  exportDirty: false,
                }
              : row,
          ),
        );
      } catch {
        // continue batch
      }
    }
    setBatchBusyMessage("");
    onNotify?.(`Настройките са приложени върху всички ${snapshot.length} снимки!`);
  }, [activeItem, items.length, exportFormat, generateUpdatedThumbDataUrl, onNotify]);

  const handleDownloadSingle = useCallback(
    async (item: StudioPhotoItem, e?: React.MouseEvent) => {
      e?.stopPropagation();
      const blob = await ensureFreshItemBlob(item, exportFormat);
      if (!blob) return;
      const fileName = sanitizePhotoExportFilename(item.originalName, exportFormat, "IS_AUTO_pro");
      await downloadBlobFileSafely(blob, fileName);
    },
    [ensureFreshItemBlob, exportFormat],
  );

  const handleDownloadAllZip = useCallback(async () => {
    if (!readyItems.length || downloadingZip) return;
    setDownloadingZip(true);
    setBatchBusyMessage(`Подготовка на ${readyItems.length} HD снимки в .ZIP архив...`);
    try {
      const rawNames = readyItems.map((it) =>
        sanitizePhotoExportFilename(it.originalName, exportFormat, "IS_AUTO_pro"),
      );
      const uniqueNames = deduplicateBatchFilenames(rawNames);
      const entries: Array<{ fileName: string; data: Uint8Array }> = [];

      for (let i = 0; i < readyItems.length; i++) {
        const item = readyItems[i];
        const blob = await ensureFreshItemBlob(item, exportFormat);
        if (!blob) continue;
        const ab = await blob.arrayBuffer();
        entries.push({
          fileName: uniqueNames[i],
          data: new Uint8Array(ab),
        });
      }

      if (!entries.length) return;
      const zipBlob = buildStoreZipBlob(entries);
      const zipName = `IS_AUTO_Photo_Studio_${entries.length}_photos.zip`;
      await downloadBlobFileSafely(zipBlob, zipName, { preferIosShareSheet: false });
      onNotify?.(`Изтеглен е ZIP архив с ${entries.length} обработени HD снимки!`);
    } finally {
      setDownloadingZip(false);
      setBatchBusyMessage("");
    }
  }, [readyItems, downloadingZip, exportFormat, ensureFreshItemBlob, onNotify]);

  const handleShareAllMobile = useCallback(async () => {
    if (!readyItems.length) return;
    const files: Array<{ blob: Blob; fileName: string }> = [];
    const uniqueNames = deduplicateBatchFilenames(
      readyItems.map((it) =>
        sanitizePhotoExportFilename(it.originalName, exportFormat, "IS_AUTO_pro"),
      ),
    );
    for (let i = 0; i < readyItems.length; i++) {
      const blob = await ensureFreshItemBlob(readyItems[i], exportFormat);
      if (blob) files.push({ blob, fileName: uniqueNames[i] });
    }
    const shared = await shareMultiplePhotosToGallery(files);
    if (!shared) {
      await handleDownloadAllZip();
    }
  }, [readyItems, exportFormat, ensureFreshItemBlob, handleDownloadAllZip]);

  const handleRemoveItem = useCallback((id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setItems((prev) => {
      const target = prev.find((x) => x.id === id);
      if (target?.sourceCanvas) {
        target.sourceCanvas.width = 1;
        target.sourceCanvas.height = 1;
      }
      if (target?.previewCanvas) {
        target.previewCanvas.width = 1;
        target.previewCanvas.height = 1;
      }
      const next = prev.filter((x) => x.id !== id);
      setActiveId((currActive) => {
        if (currActive !== id) return currActive;
        return next[0]?.id || null;
      });
      return next;
    });
  }, []);

  const handleClearAll = useCallback(() => {
    for (const it of itemsRef.current) {
      if (it.sourceCanvas) {
        it.sourceCanvas.width = 1;
        it.sourceCanvas.height = 1;
      }
      if (it.previewCanvas) {
        it.previewCanvas.width = 1;
        it.previewCanvas.height = 1;
      }
    }
    setItems([]);
    setActiveId(null);
    setBatchBusyMessage("");
  }, []);

  const updateSplitFromPointer = useCallback((clientX: number) => {
    const wrap = canvasWrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    if (rect.width <= 0) return;
    const norm = Math.max(0.03, Math.min(0.97, (clientX - rect.left) / rect.width));
    setSplitX(norm);
  }, []);

  // Keyboard Left/Right navigation across uploaded car photos
  useEffect(() => {
    if (items.length <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowLeft" && activeIndex > 0) {
        setActiveId(items[activeIndex - 1].id);
      } else if (e.key === "ArrowRight" && activeIndex >= 0 && activeIndex < items.length - 1) {
        setActiveId(items[activeIndex + 1].id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [items, activeIndex]);

  const canNativeShareFiles =
    typeof navigator !== "undefined" && typeof navigator.share === "function";

  return (
    <div className="photo-studio-shell" id="photo-studio-root">
      <input
        ref={fileInputRef}
        id="photo-studio-file-input"
        type="file"
        accept="image/*"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          handleFilesSelected(e.target.files);
          e.currentTarget.value = "";
        }}
      />

      {/* Top Studio Header & 1-Click Batch Download Bar */}
      <section className="panel photo-studio-topbar">
        <div className="photo-studio-title-group">
          <h2>
            <Camera size={20} style={{ color: "var(--brand-crimson)" }} />
            IS AUTO — AI Фото Студио & Pro Color Grading
          </h2>
          <p>
            Автоматично AI маскиране (Кола + Небе + Път), студийна цветокорекция и 1-клик HD изтегляне
          </p>
        </div>

        <div className="photo-studio-actions">
          <button
            id="btn-photo-studio-upload"
            type="button"
            className="btn btn-primary"
            onClick={() => fileInputRef.current?.click()}
          >
            <ImagePlus size={16} />
            Качи снимки
          </button>

          {selectedCar && (selectedCar.photos?.length || 0) > 0 && (
            <button
              id="btn-photo-studio-import-car"
              type="button"
              className="btn btn-secondary"
              disabled={importingCarPhotos}
              onClick={() => void handleImportFromSelectedCar()}
              title={`Импортирай снимките от избраната обява: ${selectedCar.title}`}
            >
              <Sparkles size={15} />
              От обявата ({Math.min(18, selectedCar.photos.length)})
            </button>
          )}

          {items.length > 0 && (
            <>
              <div className="filter-segmented" role="group" aria-label="Формат за изтегляне">
                <button
                  id="btn-photo-format-jpg"
                  type="button"
                  className={exportFormat === "jpeg" ? "active" : ""}
                  onClick={() => setExportFormat("jpeg")}
                >
                  JPG 95%
                </button>
                <button
                  id="btn-photo-format-png"
                  type="button"
                  className={exportFormat === "png" ? "active" : ""}
                  onClick={() => setExportFormat("png")}
                >
                  PNG Lossless
                </button>
              </div>

              <button
                id="btn-photo-studio-download-zip"
                type="button"
                className="btn btn-emerald"
                disabled={readyItems.length === 0 || downloadingZip}
                onClick={() => void handleDownloadAllZip()}
              >
                <FolderDown size={16} />
                {readyItems.length > 1
                  ? `Изтегли всички (${readyItems.length}) .ZIP`
                  : "Изтегли .ZIP"}{" "}
                {totalEstimatedBytes > 0 ? `• ${formatBytesShort(totalEstimatedBytes)}` : ""}
              </button>

              {canNativeShareFiles && readyItems.length > 0 && (
                <button
                  id="btn-photo-studio-share-gallery"
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handleShareAllMobile()}
                  title="Запази директно в Галерия (Camera Roll) на телефона"
                >
                  <Share2 size={15} />
                  В Галерия
                </button>
              )}

              <button
                id="btn-photo-studio-clear-all"
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={handleClearAll}
                title="Изчисти всички качени снимки"
              >
                <Trash2 size={14} />
                Изчисти
              </button>
            </>
          )}
        </div>
      </section>

      {/* Live Batch Auto-Edit Progress Bar */}
      {(batchBusyMessage || processingCount > 0) && (
        <div className="progress-strip" id="photo-studio-progress-banner">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              fontSize: 13,
              fontWeight: 700,
            }}
          >
            <span>
              {batchBusyMessage ||
                `Автоматична AI обработка: остават ${processingCount} снимки...`}
            </span>
            <span>
              {readyItems.length} / {items.length} готови
            </span>
          </div>
          <div className="progress-bar-track">
            <div
              className="progress-bar-fill"
              style={{
                width: `${Math.max(
                  8,
                  Math.round((readyItems.length / Math.max(1, items.length)) * 100),
                )}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Empty State Dropzone */}
      {items.length === 0 ? (
        <section
          id="photo-studio-dropzone"
          className={`photo-studio-dropzone ${isDraggingDropzone ? "dragging" : ""}`}
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingDropzone(true);
          }}
          onDragLeave={() => setIsDraggingDropzone(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDraggingDropzone(false);
            handleFilesSelected(e.dataTransfer.files);
          }}
        >
          <div className="photo-studio-dropzone-icon">
            <Wand2 size={28} />
          </div>
          <h3>Пуснете снимките на колата тук за автоматичен Pro Edit</h3>
          <p>
            Качете от 1 до 50+ екстериорни и интериорни снимки (JPG, PNG, WEBP). Студиото
            автоматично разпознава колата, небето и пътя, прави селективен Pro Color Grading и ги
            подготвя за изтегляне.
          </p>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, justifyContent: "center" }}>
            <button
              id="btn-dropzone-pick-photos"
              type="button"
              className="btn btn-primary"
              onClick={(e) => {
                e.stopPropagation();
                fileInputRef.current?.click();
              }}
            >
              <ImagePlus size={16} />
              Избери снимки от устройството
            </button>

            <button
              id="btn-dropzone-try-demo"
              type="button"
              className="btn btn-secondary"
              disabled={importingCarPhotos}
              onClick={(e) => {
                e.stopPropagation();
                void handleLoadDemoPhoto();
              }}
            >
              <Wand2 size={16} />
              Пробвай с демо снимка (BMW M5)
            </button>

            {selectedCar && (selectedCar.photos?.length || 0) > 0 && (
              <button
                id="btn-dropzone-import-selected-car"
                type="button"
                className="btn btn-secondary"
                disabled={importingCarPhotos}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleImportFromSelectedCar();
                }}
              >
                <Sparkles size={16} />
                Тествай със снимки от „{selectedCar.title}“
              </button>
            )}
          </div>

          <div className="photo-studio-pillars">
            <div className="photo-studio-pillar">
              <strong>
                <Layers size={15} style={{ color: "var(--brand-crimson)" }} />
                AI Селективни Маски
              </strong>
              <span>
                3-канална маска за купето, небето и асфалта с 1-пикселов RGB Guided контур + опция
                за Виртуален Шоурум.
              </span>
            </div>
            <div className="photo-studio-pillar">
              <strong>
                <Sparkles size={15} style={{ color: "var(--status-amber)" }} />
                Pro Linear-Light Цвят
              </strong>
              <span>
                Авто-експозиция точно по колата, дълбок лак, CPL поляризатор, отворени сенки в
                джантите и салона.
              </span>
            </div>
            <div className="photo-studio-pillar">
              <strong>
                <Download size={15} style={{ color: "var(--status-emerald)" }} />
                Мигновено HD Изтегляне
              </strong>
              <span>
                Пълна до 4K резолюция без водни знаци — единично изтегляне или 1-клик пакет (.ZIP).
              </span>
            </div>
          </div>
        </section>
      ) : (
        /* Active Studio Workspace: Left Stage + Batch Grid | Right Grading & Masking Inspector */
        <div
          className="photo-studio-workspace"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFilesSelected(e.dataTransfer.files);
          }}
        >
          <div className="photo-studio-stage-col">
            {activeItem && (
              <section className="panel">
                {/* Viewport Mode Bar */}
                <div className="photo-studio-stage-toolbar">
                  <div className="filter-segmented" role="tablist" aria-label="Режим на преглед">
                    <button
                      id="btn-view-edited"
                      type="button"
                      className={viewMode === "edited" ? "active" : ""}
                      onClick={() => setViewMode("edited")}
                    >
                      След (Pro Edit)
                    </button>
                    <button
                      id="btn-view-split"
                      type="button"
                      className={viewMode === "split" ? "active" : ""}
                      onClick={() => setViewMode("split")}
                    >
                      Преди / След
                    </button>
                    <button
                      id="btn-view-masks"
                      type="button"
                      className={viewMode === "mask_overlay" ? "active" : ""}
                      onClick={() => setViewMode("mask_overlay")}
                    >
                      AI Маски
                    </button>
                    <button
                      id="btn-view-original"
                      type="button"
                      className={viewMode === "original" ? "active" : ""}
                      onClick={() => setViewMode("original")}
                    >
                      Оригинал
                    </button>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <button
                      id="btn-hold-compare-original"
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onPointerDown={() => setHoldingOriginal(true)}
                      onPointerUp={() => setHoldingOriginal(false)}
                      onPointerLeave={() => setHoldingOriginal(false)}
                      onPointerCancel={() => setHoldingOriginal(false)}
                    >
                      <Eye size={14} />
                      Задръж за оригинал
                    </button>
                  </div>
                </div>

                {/* Main WebGL GPU Canvas Stage */}
                <div
                  className="photo-studio-viewport"
                  id="photo-studio-viewport"
                  onPointerDown={(e) => {
                    if (viewMode === "split") {
                      splitDraggingRef.current = true;
                      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                      updateSplitFromPointer(e.clientX);
                    }
                  }}
                  onPointerMove={(e) => {
                    if (viewMode === "split" && splitDraggingRef.current) {
                      updateSplitFromPointer(e.clientX);
                    }
                  }}
                  onPointerUp={() => {
                    splitDraggingRef.current = false;
                  }}
                  onPointerCancel={() => {
                    splitDraggingRef.current = false;
                  }}
                >
                  {activeItem.masks && (
                    <div className="photo-studio-hud-top">
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        <span className="photo-studio-hud-chip">
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: "50%",
                              background:
                                activeItem.masks.shotZone === "interior"
                                  ? "var(--status-sky)"
                                  : "var(--status-emerald)",
                            }}
                          />
                          {activeItem.masks.shotZone === "interior" ? "ИНТЕРИОР" : "ЕКСТЕРИОР"} •{" "}
                          {activeItem.exportWidth || activeItem.naturalWidth}×
                          {activeItem.exportHeight || activeItem.naturalHeight}
                        </span>
                        <span className="photo-studio-hud-chip">
                          Кола {Math.round(activeItem.masks.carBBox.coverage * 100)}%
                          {activeItem.masks.skyCoverage > 0.015
                            ? ` • ${
                                activeItem.masks.shotZone === "interior" ? "Прозорци" : "Небе"
                              } ${Math.round(activeItem.masks.skyCoverage * 100)}%`
                            : ""}
                        </span>
                      </div>

                      {viewMode === "mask_overlay" ? (
                        <div className="photo-studio-mask-legend">
                          <span>
                            <i
                              className="photo-studio-mask-dot"
                              style={{ background: "#f02e52" }}
                            />
                            Кола
                          </span>
                          <span>
                            <i
                              className="photo-studio-mask-dot"
                              style={{ background: "#14aef5" }}
                            />
                            Небе / Стъкла
                          </span>
                          <span>
                            <i
                              className="photo-studio-mask-dot"
                              style={{ background: "#1ac785" }}
                            />
                            Път
                          </span>
                        </div>
                      ) : (
                        <span className="photo-studio-hud-chip">
                          Auto {activeItem.masks.telemetry.autoExposureEv >= 0 ? "+" : ""}
                          {activeItem.masks.telemetry.autoExposureEv.toFixed(2)} EV • Сенки +
                          {Math.round(activeItem.masks.telemetry.autoShadows * 100)}%
                        </span>
                      )}
                    </div>
                  )}

                  {items.length > 1 && (
                    <>
                      <button
                        type="button"
                        className="photo-studio-nav-arrow prev"
                        disabled={activeIndex <= 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (activeIndex > 0) setActiveId(items[activeIndex - 1].id);
                        }}
                        aria-label="Предишна снимка"
                      >
                        <ChevronLeft size={18} />
                      </button>
                      <button
                        type="button"
                        className="photo-studio-nav-arrow next"
                        disabled={activeIndex >= items.length - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (activeIndex < items.length - 1) {
                            setActiveId(items[activeIndex + 1].id);
                          }
                        }}
                        aria-label="Следваща снимка"
                      >
                        <ChevronRight size={18} />
                      </button>
                    </>
                  )}

                  {activeItem.previewCanvas && activeItem.masks ? (
                    <div
                      ref={canvasWrapRef}
                      className="photo-studio-canvas-wrap"
                      style={{ cursor: viewMode === "split" ? "ew-resize" : "default" }}
                    >
                      <canvas
                        ref={stageCanvasRef}
                        id="photo-studio-stage-canvas"
                        className="photo-studio-main-canvas"
                      />

                      {viewMode === "split" && !holdingOriginal && (
                        <>
                          <div
                            className="photo-studio-split-line"
                            style={{ left: `${splitX * 100}%` }}
                          >
                            <div className="photo-studio-split-knob">↔</div>
                          </div>
                          <span className="photo-studio-split-tag before">ПРЕДИ</span>
                          <span className="photo-studio-split-tag after">PRO EDIT</span>
                        </>
                      )}
                    </div>
                  ) : (
                    <div style={{ padding: 48, textAlign: "center", color: "var(--text-secondary)" }}>
                      {activeItem.status === "error"
                        ? activeItem.errorMessage || "Грешка при зареждане"
                        : "AI анализира контура на автомобила, небето и осветлението..."}
                    </div>
                  )}
                </div>

                {/* Stage Footer with Direct 1-Click Download of Active Photo */}
                <div className="photo-studio-stage-footer">
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ display: "block", fontSize: 13.5 }}>
                      {activeIndex + 1} / {items.length} — {activeItem.originalName}
                    </strong>
                    <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                      Пресет: {PHOTO_STUDIO_PRESETS[activeItem.settings.preset].nameBg}
                      {activeItem.editedBlob
                        ? ` • Готов файл: ${formatBytesShort(activeItem.editedBlob.size)}`
                        : ""}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <button
                      id="btn-photo-studio-download-active"
                      type="button"
                      className="btn btn-primary"
                      disabled={activeItem.status !== "ready"}
                      onClick={(e) => void handleDownloadSingle(activeItem, e)}
                    >
                      <Download size={16} />
                      Изтегли снимката (
                      {exportFormat === "png" ? "PNG" : "JPG HD"})
                    </button>
                  </div>
                </div>
              </section>
            )}

            {/* Uploaded Photos Batch Grid (every card has a 1-click individual Download button!) */}
            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2>Пакет Снимки ({items.length})</h2>
                  <p>Кликнете върху снимка за преглед или я изтеглете директно с 1 клик</p>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <ImagePlus size={14} />+ Добави още
                </button>
              </div>
              <div className="panel-body">
                <div className="photo-studio-batch-grid" id="photo-studio-batch-grid">
                  {items.map((item, idx) => (
                    <div
                      key={item.id}
                      className={`photo-batch-card ${item.id === activeItem?.id ? "active" : ""}`}
                      onClick={() => setActiveId(item.id)}
                    >
                      <div className="photo-batch-thumb-wrap">
                        {(item.editedThumbUrl || item.thumbUrl) && (
                          <img
                            src={item.editedThumbUrl || item.thumbUrl}
                            alt={item.originalName}
                          />
                        )}
                        <span
                          className={`photo-batch-status ${
                            item.status === "ready" ? "ready" : ""
                          }`}
                        >
                          {item.status === "ready"
                            ? `✓ #${idx + 1} ${
                                item.masks?.shotZone === "interior" ? "Интериор" : "Pro"
                              }`
                            : item.status === "error"
                              ? "Грешка"
                              : "AI Маска..."}
                        </span>
                        <button
                          type="button"
                          className="photo-batch-remove"
                          title="Премахни снимката"
                          onClick={(e) => handleRemoveItem(item.id, e)}
                        >
                          ✕
                        </button>
                      </div>
                      <div className="photo-batch-meta">
                        <span className="photo-batch-name" title={item.originalName}>
                          {item.originalName}
                        </span>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ padding: "4px 8px", fontSize: 11.5 }}
                          disabled={item.status !== "ready"}
                          onClick={(e) => void handleDownloadSingle(item, e)}
                          title="Изтегли тази обработена снимка"
                        >
                          <Download size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>

          {/* Right Pro Masking & Color Grading Inspector */}
          {activeItem && (
            <aside className="panel photo-studio-inspector" id="photo-studio-inspector">
              {/* 1. AI Masking & Virtual Studio Mode */}
              <div className="photo-inspector-section">
                <div className="photo-inspector-heading">
                  <h3>
                    <Layers size={14} />
                    AI Маскиране & Фон
                  </h3>
                </div>
                <div className="photo-backdrop-list">
                  {(
                    [
                      {
                        id: "selective_grade" as PhotoBackdropMode,
                        title: "Реален фон + AI Маски (Lightroom Pro)",
                        desc: "Запазва реалното място, изпъква колата и възстановява небето",
                      },
                      {
                        id: "studio_obsidian" as PhotoBackdropMode,
                        title: "Виртуален Шоурум — Тъмен Обсидиан",
                        desc: "Изрязва колата в луксозно тъмно студио с подова сянка и отражение",
                      },
                      {
                        id: "studio_cyclorama" as PhotoBackdropMode,
                        title: "Виртуален Шоурум — Светла Циклорама",
                        desc: "Чист бял/перлен дилърски шоурум с естествена контактна сянка",
                      },
                    ] as const
                  ).map((mode) => {
                    const isSelected = activeItem.settings.backdropMode === mode.id;
                    return (
                      <button
                        key={mode.id}
                        id={`btn-backdrop-${mode.id}`}
                        type="button"
                        className={`photo-backdrop-btn ${isSelected ? "active" : ""}`}
                        onClick={() =>
                          updateActiveSettings((prev) => ({
                            ...prev,
                            backdropMode: mode.id,
                          }))
                        }
                      >
                        <div>
                          <strong>{mode.title}</strong>
                          <span>{mode.desc}</span>
                        </div>
                        {isSelected && (
                          <CheckCircle2
                            size={16}
                            style={{ color: "var(--brand-crimson)", flexShrink: 0 }}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. Curated Automotive Color Grade Presets */}
              <div className="photo-inspector-section">
                <div className="photo-inspector-heading">
                  <h3>
                    <Sparkles size={14} />
                    Pro Color Grading Стил
                  </h3>
                  <label
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      fontSize: 11.5,
                      color: "var(--text-secondary)",
                      cursor: "pointer",
                    }}
                  >
                    <input
                      id="chk-photo-auto-tone"
                      type="checkbox"
                      checked={activeItem.settings.autoToneEnabled}
                      onChange={(e) =>
                        updateActiveSettings((prev) => ({
                          ...prev,
                          autoToneEnabled: e.target.checked,
                        }))
                      }
                    />
                    Auto EV/WB
                  </label>
                </div>

                <div className="photo-preset-grid">
                  {PHOTO_STUDIO_PRESET_LIST.map((preset) => (
                    <button
                      key={preset.id}
                      id={`btn-photo-preset-${preset.id}`}
                      type="button"
                      className={`photo-preset-btn ${
                        activeItem.settings.preset === preset.id ? "active" : ""
                      }`}
                      onClick={() => handleSelectPreset(preset.id)}
                      title={preset.taglineBg}
                    >
                      <span className="photo-preset-swatches">
                        <i style={{ background: preset.swatches[0] }} />
                        <i style={{ background: preset.swatches[1] }} />
                        <i style={{ background: preset.swatches[2] }} />
                      </span>
                      <strong>{preset.nameBg}</strong>
                    </button>
                  ))}
                </div>

                {items.length > 1 && (
                  <button
                    id="btn-photo-apply-all"
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ width: "100%", marginTop: 10 }}
                    onClick={() => void handleApplySettingsToAll()}
                  >
                    <Wand2 size={14} />
                    Приложи този стил върху всички ({items.length}) снимки
                  </button>
                )}
              </div>

              {/* 3. Selective Masking & Fine Color Sliders */}
              <div className="photo-inspector-section">
                <div className="photo-inspector-heading">
                  <h3>
                    <Sliders size={14} />
                    Селективни Маски & Светлина
                  </h3>
                  <button
                    id="btn-photo-reset-sliders"
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ padding: "3px 8px", fontSize: 11 }}
                    onClick={() => handleSelectPreset(activeItem.settings.preset)}
                  >
                    <RotateCcw size={12} /> Нулирай
                  </button>
                </div>

                <div className="photo-slider-stack">
                  <div className="photo-slider-row">
                    <div className="photo-slider-label">
                      <span>Детайл & лак на колата (Car Mask)</span>
                      <strong>{Math.round(activeItem.settings.carPop * 100)}%</strong>
                    </div>
                    <input
                      id="slider-car-pop"
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      value={activeItem.settings.carPop}
                      onChange={(e) =>
                        updateActiveSettings((p) => ({ ...p, carPop: Number(e.target.value) }))
                      }
                    />
                  </div>

                  <div className="photo-slider-row">
                    <div className="photo-slider-label">
                      <span>3D Отделяне от фона (BG Mask)</span>
                      <strong>{Math.round(activeItem.settings.bgSeparation * 100)}%</strong>
                    </div>
                    <input
                      id="slider-bg-separation"
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      value={activeItem.settings.bgSeparation}
                      onChange={(e) =>
                        updateActiveSettings((p) => ({
                          ...p,
                          bgSeparation: Number(e.target.value),
                        }))
                      }
                    />
                  </div>

                  <div className="photo-slider-row">
                    <div className="photo-slider-label">
                      <span>Възстановяване на небе (Sky Mask)</span>
                      <strong>{Math.round(activeItem.settings.skyDrama * 100)}%</strong>
                    </div>
                    <input
                      id="slider-sky-drama"
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      value={activeItem.settings.skyDrama}
                      onChange={(e) =>
                        updateActiveSettings((p) => ({ ...p, skyDrama: Number(e.target.value) }))
                      }
                    />
                  </div>

                  <div className="photo-slider-row">
                    <div className="photo-slider-label">
                      <span>Общ Интензитет на Grade</span>
                      <strong>{Math.round(activeItem.settings.intensity * 100)}%</strong>
                    </div>
                    <input
                      id="slider-grade-intensity"
                      type="range"
                      min={0}
                      max={1.25}
                      step={0.02}
                      value={activeItem.settings.intensity}
                      onChange={(e) =>
                        updateActiveSettings((p) => ({ ...p, intensity: Number(e.target.value) }))
                      }
                    />
                  </div>

                  <div className="photo-slider-row">
                    <div className="photo-slider-label">
                      <span>Експозиция (EV)</span>
                      <strong>
                        {activeItem.settings.exposureOffset >= 0 ? "+" : ""}
                        {activeItem.settings.exposureOffset.toFixed(2)}
                      </strong>
                    </div>
                    <input
                      id="slider-exposure-offset"
                      type="range"
                      min={-0.6}
                      max={0.6}
                      step={0.02}
                      value={activeItem.settings.exposureOffset}
                      onChange={(e) =>
                        updateActiveSettings((p) => ({
                          ...p,
                          exposureOffset: Number(e.target.value),
                        }))
                      }
                    />
                  </div>

                  <div className="photo-slider-row">
                    <div className="photo-slider-label">
                      <span>Сенки (Джанти & Салон)</span>
                      <strong>
                        {activeItem.settings.shadowsOffset >= 0 ? "+" : ""}
                        {Math.round(activeItem.settings.shadowsOffset * 100)}%
                      </strong>
                    </div>
                    <input
                      id="slider-shadows-offset"
                      type="range"
                      min={-0.5}
                      max={0.5}
                      step={0.02}
                      value={activeItem.settings.shadowsOffset}
                      onChange={(e) =>
                        updateActiveSettings((p) => ({
                          ...p,
                          shadowsOffset: Number(e.target.value),
                        }))
                      }
                    />
                  </div>

                  <div className="photo-slider-row">
                    <div className="photo-slider-label">
                      <span>Отблясъци (Highlights)</span>
                      <strong>
                        {activeItem.settings.highlightsOffset >= 0 ? "+" : ""}
                        {Math.round(activeItem.settings.highlightsOffset * 100)}%
                      </strong>
                    </div>
                    <input
                      id="slider-highlights-offset"
                      type="range"
                      min={-0.5}
                      max={0.5}
                      step={0.02}
                      value={activeItem.settings.highlightsOffset}
                      onChange={(e) =>
                        updateActiveSettings((p) => ({
                          ...p,
                          highlightsOffset: Number(e.target.value),
                        }))
                      }
                    />
                  </div>

                  <div className="photo-slider-row">
                    <div className="photo-slider-label">
                      <span>Топлина / Бял баланс</span>
                      <strong>
                        {activeItem.settings.temperatureOffset >= 0 ? "+" : ""}
                        {Math.round(activeItem.settings.temperatureOffset * 100)}%
                      </strong>
                    </div>
                    <input
                      id="slider-temperature-offset"
                      type="range"
                      min={-0.5}
                      max={0.5}
                      step={0.02}
                      value={activeItem.settings.temperatureOffset}
                      onChange={(e) =>
                        updateActiveSettings((p) => ({
                          ...p,
                          temperatureOffset: Number(e.target.value),
                        }))
                      }
                    />
                  </div>

                  <div className="photo-slider-row">
                    <div className="photo-slider-label">
                      <span>Наситеност на боята</span>
                      <strong>
                        {activeItem.settings.vibranceOffset >= 0 ? "+" : ""}
                        {Math.round(activeItem.settings.vibranceOffset * 100)}%
                      </strong>
                    </div>
                    <input
                      id="slider-vibrance-offset"
                      type="range"
                      min={-0.4}
                      max={0.5}
                      step={0.02}
                      value={activeItem.settings.vibranceOffset}
                      onChange={(e) =>
                        updateActiveSettings((p) => ({
                          ...p,
                          vibranceOffset: Number(e.target.value),
                        }))
                      }
                    />
                  </div>
                </div>
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
};
