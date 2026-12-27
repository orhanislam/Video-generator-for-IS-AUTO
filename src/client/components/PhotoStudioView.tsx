import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Brush,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crop,
  Download,
  Eraser,
  Eye,
  FolderDown,
  ImagePlus,
  Layers,
  Loader2,
  Redo2,
  RotateCcw,
  ScanLine,
  Share2,
  Shield,
  Sliders,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
  ZoomIn,
} from "lucide-react";
import type { StudioSettings } from "../../shared/types";
import {
  PHOTO_STUDIO_AI_SCENE_LIST,
  PHOTO_STUDIO_AI_SCENES,
  type PhotoStudioAiQualityTier,
  type PhotoStudioAiSceneId,
} from "../../shared/photo-studio-ai";
import { studioApi, type ClientCarListing } from "../api";
import demoCarPhotoUrl from "../assets/sample-car-demo.jpg";
import {
  buildStoreZipBlob,
  decodeImageBlobToNormalizedCanvas,
  deduplicateBatchFilenames,
  downloadBlobFileSafely,
  exportEditedPhotoBlob,
  renderCompleteStudioPhotoToCanvas,
  resolveExportMaxDimension,
  sanitizePhotoExportFilename,
  shareMultiplePhotosToGallery,
  type PhotoExportFormat,
  type PhotoExportResolutionPreset,
} from "../photo-studio-export";
import {
  createAdaptivePhotoEditSettings,
  createDefaultPhotoEditSettings,
  diagnosePhotoAdaptiveProfile,
  PHOTO_STUDIO_PRESET_LIST,
  PHOTO_STUDIO_PRESETS,
  PhotoStudioWebGlGrader,
  type PhotoAdaptiveDiagnosis,
  type PhotoBackdropMode,
  type PhotoPreviewViewMode,
  type PhotoStudioEditSettings,
  type PhotoStudioPresetId,
} from "../photo-studio-grader";
import {
  applyManualMaskBrushStroke,
  resetManualMaskEdits,
  segmentCarPhotoSource,
  type CarPhotoSemanticMasks,
} from "../photo-studio-masking";
import {
  computeRgbaHistogram,
  createDefaultCompositionExtras,
  createDefaultPhotoFraming,
  mapFramedStageNormToSourceNorm,
  PHOTO_CROP_ASPECT_SPECS,
  type LicensePlateStyleId,
  type PhotoHistogramData,
  type PhotoStudioCompositionExtras,
  type WatermarkPositionId,
} from "../photo-studio-overlays";

interface HistorySnapshot {
  settings: PhotoStudioEditSettings;
  extras: PhotoStudioCompositionExtras;
  useAiEnhanced: boolean;
}

interface StudioPhotoItem {
  id: string;
  originalName: string;
  status: "queued" | "masking" | "grading" | "ready" | "error";
  errorMessage?: string;
  naturalWidth: number;
  naturalHeight: number;
  sourceCanvas: HTMLCanvasElement | null;
  previewCanvas: HTMLCanvasElement | null;
  aiEnhancedCanvas: HTMLCanvasElement | null;
  aiEnhancedPreviewCanvas: HTMLCanvasElement | null;
  useAiEnhanced: boolean;
  aiSceneUsed?: PhotoStudioAiSceneId;
  aiModelUsed?: string;
  aiBusy?: boolean;
  aiError?: string;
  thumbUrl: string;
  editedThumbUrl: string;
  masks: CarPhotoSemanticMasks | null;
  diagnosis?: PhotoAdaptiveDiagnosis | null;
  settings: PhotoStudioEditSettings;
  extras: PhotoStudioCompositionExtras;
  undoStack: HistorySnapshot[];
  redoStack: HistorySnapshot[];
  editedBlob: Blob | null;
  editedFormat: PhotoExportFormat;
  editedResolution: PhotoExportResolutionPreset;
  exportWidth: number;
  exportHeight: number;
  exportDirty: boolean;
}

type InspectorTabId = "ai_studio" | "color" | "framing";
type MaskBrushTool = "off" | "add" | "erase";

interface PhotoStudioViewProps {
  selectedCar: ClientCarListing | null;
  settings?: StudioSettings | null;
  isActive?: boolean;
  onNotify?: (message: string) => void;
}

function formatBytesShort(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatMaskEngineLabel(masks: CarPhotoSemanticMasks | null): string {
  if (!masks) return "";
  if (masks.engineUsed === "neural_rmbg_guided") return "RMBG-1.4 AI";
  if (masks.engineUsed === "neural_segformer_guided") return "SegFormer AI";
  return "Optical Pro";
}

function cloneExtras(extras: PhotoStudioCompositionExtras): PhotoStudioCompositionExtras {
  return {
    framing: { ...extras.framing },
    licensePlate: { ...extras.licensePlate },
    watermark: { ...extras.watermark },
  };
}

function canvasToJpegBase64(canvas: HTMLCanvasElement, maxDim = 1280, quality = 0.88): string {
  const scale = Math.min(1, maxDim / Math.max(1, Math.max(canvas.width, canvas.height)));
  const w = Math.max(16, Math.round(canvas.width * scale));
  const h = Math.max(16, Math.round(canvas.height * scale));
  const tmp = document.createElement("canvas");
  tmp.width = w;
  tmp.height = h;
  const ctx = tmp.getContext("2d");
  ctx?.drawImage(canvas, 0, 0, w, h);
  const dataUrl = tmp.toDataURL("image/jpeg", quality);
  tmp.width = 1;
  tmp.height = 1;
  const idx = dataUrl.indexOf(",");
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
}

async function decodeBase64ImageToCanvases(
  base64: string,
  mimeType: string,
): Promise<{ fullCanvas: HTMLCanvasElement; previewCanvas: HTMLCanvasElement }> {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: mimeType || "image/jpeg" });
  const decoded = await decodeImageBlobToNormalizedCanvas(blob, 4096);
  return { fullCanvas: decoded.sourceCanvas, previewCanvas: decoded.previewCanvas };
}

const LiveRgbHistogram: React.FC<{ data: PhotoHistogramData | null }> = React.memo(({ data }) => {
  if (!data) return null;
  const buildPath = (bins: number[]) => {
    const w = 256;
    const h = 62;
    const pts = bins.map((v, i) => {
      const x = ((i / (bins.length - 1)) * w).toFixed(1);
      const y = (h - Math.max(0, Math.min(1, v)) * (h - 4)).toFixed(1);
      return `${x},${y}`;
    });
    return `M0,${h} L${pts.join(" L")} L${w},${h} Z`;
  };

  return (
    <div className="photo-histogram-box" id="photo-studio-histogram" aria-label="RGB Хистограма">
      <div className="photo-histogram-header">
        <span>RGB Хистограма</span>
        <div className="photo-histogram-clips">
          <span
            className={data.shadowClipPct > 4 ? "warn" : ""}
            title="Процент наситени черни сенки"
          >
            Сенки {data.shadowClipPct.toFixed(1)}%
          </span>
          <span
            className={data.highlightClipPct > 3 ? "warn" : ""}
            title="Процент прегорели бели отблясъци"
          >
            Бяло {data.highlightClipPct.toFixed(1)}%
          </span>
        </div>
      </div>
      <svg viewBox="0 0 256 62" preserveAspectRatio="none" className="photo-histogram-svg">
        <path d={buildPath(data.luma)} fill="rgba(248,250,252,0.18)" />
        <path d={buildPath(data.r)} fill="rgba(244,63,94,0.34)" stroke="rgba(251,113,133,0.75)" strokeWidth="0.9" />
        <path d={buildPath(data.g)} fill="rgba(16,185,129,0.28)" stroke="rgba(52,211,153,0.72)" strokeWidth="0.9" />
        <path d={buildPath(data.b)} fill="rgba(56,189,248,0.30)" stroke="rgba(125,211,252,0.75)" strokeWidth="0.9" />
      </svg>
    </div>
  );
});

function isCompactMobileDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true;
  const maxTouch = Number((navigator as any).maxTouchPoints || 0);
  if (maxTouch > 1 && /Mac/i.test(ua)) return true;
  return false;
}

export const PhotoStudioView: React.FC<PhotoStudioViewProps> = ({
  selectedCar,
  settings: appSettings,
  isActive = true,
  onNotify,
}) => {
  const isCompactMobile = useMemo(() => isCompactMobileDevice(), []);
  const [items, setItems] = useState<StudioPhotoItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTabId>("ai_studio");
  const [exportFormat, setExportFormat] = useState<PhotoExportFormat>("jpeg");
  const [exportResolution, setExportResolution] = useState<PhotoExportResolutionPreset>(() =>
    isCompactMobileDevice() ? "mobile_bg_hd" : "full_4k",
  );
  const [viewMode, setViewMode] = useState<PhotoPreviewViewMode>("edited");
  const [holdingOriginal, setHoldingOriginal] = useState(false);
  const [splitX, setSplitX] = useState<number>(0.5);
  const [zoomLevel, setZoomLevel] = useState<1 | 2 | 3>(1);
  const [stagePan, setStagePan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [brushTool, setBrushTool] = useState<MaskBrushTool>("off");
  const [brushSize, setBrushSize] = useState<number>(0.045);
  const [aiSceneId, setAiSceneId] = useState<PhotoStudioAiSceneId>("natural_color_pro");
  const [aiQualityTier, setAiQualityTier] = useState<PhotoStudioAiQualityTier>("pro");
  const [aiReplacePlate, setAiReplacePlate] = useState<boolean>(false);
  const [aiBatchBusy, setAiBatchBusy] = useState<boolean>(false);
  const [detectingPlate, setDetectingPlate] = useState<boolean>(false);
  const [histogram, setHistogram] = useState<PhotoHistogramData | null>(null);
  const [isDraggingDropzone, setIsDraggingDropzone] = useState(false);
  const [batchBusyMessage, setBatchBusyMessage] = useState<string>("");
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [importingCarPhotos, setImportingCarPhotos] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const graderRef = useRef<PhotoStudioWebGlGrader | null>(null);
  const unmountedRef = useRef<boolean>(false);
  const batchGenRef = useRef<number>(0);
  const deletedIdsRef = useRef<Set<string>>(new Set());
  const batchRunningRef = useRef<boolean>(false);
  const blobQueueRef = useRef<Promise<void>>(Promise.resolve());
  const activeBlobBatchesRef = useRef<number>(0);
  const plateDetectGenRef = useRef<number>(0);
  const sliderGestureUndoCapturedRef = useRef<boolean>(false);
  const sharingAllRef = useRef<boolean>(false);
  const splitDraggingRef = useRef<boolean>(false);
  const brushPaintingRef = useRef<boolean>(false);
  const plateDraggingRef = useRef<boolean>(false);
  const panDraggingRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null,
  );
  const itemsRef = useRef<StudioPhotoItem[]>(items);
  itemsRef.current = items;

  useEffect(() => {
    const resetSliderGesture = () => {
      sliderGestureUndoCapturedRef.current = false;
    };
    window.addEventListener("pointerup", resetSliderGesture);
    window.addEventListener("pointercancel", resetSliderGesture);
    window.addEventListener("keyup", resetSliderGesture);
    return () => {
      window.removeEventListener("pointerup", resetSliderGesture);
      window.removeEventListener("pointercancel", resetSliderGesture);
      window.removeEventListener("keyup", resetSliderGesture);
    };
  }, []);

  const hasGeminiKeyConfigured = Boolean(
    appSettings?.hasGeminiApiKey ||
      (appSettings?.geminiApiKey && appSettings.geminiApiKey.trim().length > 8),
  );

  // Lazy WebGL creation: zero GPU allocation when simply opening ?tab=photos on iOS Safari!
  const getOrCreateGrader = useCallback((): PhotoStudioWebGlGrader | null => {
    if (unmountedRef.current) return null;
    if (!graderRef.current) {
      graderRef.current = isCompactMobile
        ? new PhotoStudioWebGlGrader(640, 480)
        : new PhotoStudioWebGlGrader(1280, 960);
    }
    return graderRef.current;
  }, [isCompactMobile]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      plateDetectGenRef.current += 1;
      unmountedRef.current = true;
      batchGenRef.current += 1;
      graderRef.current?.dispose();
      graderRef.current = null;
      for (const it of itemsRef.current) {
        for (const c of [
          it.sourceCanvas,
          it.previewCanvas,
          it.aiEnhancedCanvas,
          it.aiEnhancedPreviewCanvas,
        ]) {
          if (c) {
            c.width = 1;
            c.height = 1;
          }
        }
      }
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
    (
      previewCanvas: HTMLCanvasElement,
      masks: CarPhotoSemanticMasks,
      settings: PhotoStudioEditSettings,
      extras: PhotoStudioCompositionExtras,
      aiEnhancedPreviewCanvas?: HTMLCanvasElement | null,
      useAiEnhanced?: boolean,
    ): string => {
      const tmp = document.createElement("canvas");
      renderCompleteStudioPhotoToCanvas({
        grader: getOrCreateGrader(),
        sourceCanvas: previewCanvas,
        aiEnhancedCanvas: aiEnhancedPreviewCanvas,
        useAiEnhanced,
        targetCanvas: tmp,
        maxLongEdge: 320,
        masks,
        settings,
        extras,
        viewMode: "edited",
        splitX: 0.5,
      });
      const url = tmp.toDataURL("image/jpeg", 0.82);
      tmp.width = 1;
      tmp.height = 1;
      return url;
    },
    [getOrCreateGrader],
  );

  // Live 60 FPS WebGL + Overlays render whenever active photo, sliders, extras, masks, viewMode, or splitX changes
  useEffect(() => {
    const canvas = stageCanvasRef.current;
    if (!canvas || !activeItem || !activeItem.previewCanvas || !activeItem.masks) return;

    const effectiveView: PhotoPreviewViewMode = holdingOriginal ? "original" : viewMode;
    renderCompleteStudioPhotoToCanvas({
      grader: getOrCreateGrader(),
      sourceCanvas: activeItem.previewCanvas,
      aiEnhancedCanvas: activeItem.aiEnhancedPreviewCanvas,
      useAiEnhanced: activeItem.useAiEnhanced,
      targetCanvas: canvas,
      maxLongEdge: isCompactMobile ? 1080 : 1680,
      masks: activeItem.masks,
      settings: activeItem.settings,
      extras: activeItem.extras,
      viewMode: effectiveView,
      splitX,
    });

    // Update live RGB histogram cleanly from downsampled stage pixels
    try {
      const hCanvas = document.createElement("canvas");
      const hw = 160;
      const hh = Math.max(40, Math.round((canvas.height / Math.max(1, canvas.width)) * hw));
      hCanvas.width = hw;
      hCanvas.height = hh;
      const hCtx = hCanvas.getContext("2d", { willReadFrequently: true });
      if (hCtx) {
        hCtx.drawImage(canvas, 0, 0, hw, hh);
        const imgData = hCtx.getImageData(0, 0, hw, hh);
        setHistogram(computeRgbaHistogram(imgData.data, 1));
      }
      hCanvas.width = 1;
      hCanvas.height = 1;
    } catch {
      // Ignore histogram readback error on tainted canvas
    }
  }, [activeItem, viewMode, holdingOriginal, splitX]);

  // Reset zoom pan when switching photo or fitting to screen
  useEffect(() => {
    if (zoomLevel === 1) {
      setStagePan({ x: 0, y: 0 });
    }
  }, [zoomLevel, activeId]);

  // Debounced full-resolution export blob regeneration after slider/overlay/mask tweaks
  useEffect(() => {
    if (!activeItem || activeItem.status !== "ready" || !activeItem.masks || !activeItem.sourceCanvas) {
      return;
    }
    if (
      !activeItem.exportDirty &&
      activeItem.editedFormat === exportFormat &&
      activeItem.editedResolution === exportResolution &&
      activeItem.editedBlob
    ) {
      return;
    }

    const targetId = activeItem.id;
    const snapSettings = activeItem.settings;
    const snapExtras = activeItem.extras;
    const snapMasks = activeItem.masks;
    const snapAiCanvas = activeItem.aiEnhancedCanvas;
    const snapAiPreview = activeItem.aiEnhancedPreviewCanvas;
    const snapUseAi = activeItem.useAiEnhanced;
    const snapFormat = exportFormat;
    const snapRes = exportResolution;
    const snapSource = activeItem.sourceCanvas;
    const snapPreview = activeItem.previewCanvas;

    const timer = window.setTimeout(async () => {
      try {
        const editedThumbUrl = snapPreview
          ? generateUpdatedThumbDataUrl(
              snapPreview,
              snapMasks,
              snapSettings,
              snapExtras,
              snapAiPreview,
              snapUseAi,
            )
          : "";
        const { blob, width, height } = await exportEditedPhotoBlob({
          grader: getOrCreateGrader(),
          sourceCanvas: snapSource,
          aiEnhancedCanvas: snapAiCanvas,
          useAiEnhanced: snapUseAi,
          masks: snapMasks,
          settings: snapSettings,
          extras: snapExtras,
          format: snapFormat,
          maxExportDimension: resolveExportMaxDimension(snapRes),
        });

        setItems((prev) =>
          prev.map((it) => {
            if (it.id !== targetId) return it;
            if (
              it.settings !== snapSettings ||
              it.extras !== snapExtras ||
              it.masks !== snapMasks ||
              it.useAiEnhanced !== snapUseAi
            ) {
              return it;
            }
            return {
              ...it,
              editedBlob: blob,
              editedFormat: snapFormat,
              editedResolution: snapRes,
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
  }, [activeItem, exportFormat, exportResolution, generateUpdatedThumbDataUrl]);

  const ensureFreshItemBlob = useCallback(
    async (
      item: StudioPhotoItem,
      format: PhotoExportFormat,
      resolution: PhotoExportResolutionPreset,
    ): Promise<Blob | null> => {
      if (!item.sourceCanvas || !item.masks) return null;
      if (
        item.editedBlob &&
        !item.exportDirty &&
        item.editedFormat === format &&
        item.editedResolution === resolution
      ) {
        return item.editedBlob;
      }
      const { blob, width, height } = await exportEditedPhotoBlob({
        grader: getOrCreateGrader(),
        sourceCanvas: item.sourceCanvas,
        aiEnhancedCanvas: item.aiEnhancedCanvas,
        useAiEnhanced: item.useAiEnhanced,
        masks: item.masks,
        settings: item.settings,
        extras: item.extras,
        format,
        maxExportDimension: resolveExportMaxDimension(resolution),
      });
      setItems((prev) =>
        prev.map((it) =>
          it.id === item.id
            ? {
                ...it,
                editedBlob: blob,
                editedFormat: format,
                editedResolution: resolution,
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
    (incoming: Array<{ blob: Blob; name: string }>): Promise<void> => {
      if (!incoming.length) return Promise.resolve();

      const defaultSettings = createDefaultPhotoEditSettings("natural_true_color");
      const staged: StudioPhotoItem[] = incoming.map((entry, idx) => ({
        id: `photo_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
        originalName: entry.name || `car_photo_${idx + 1}.jpg`,
        status: "queued",
        naturalWidth: 0,
        naturalHeight: 0,
        sourceCanvas: null,
        previewCanvas: null,
        aiEnhancedCanvas: null,
        aiEnhancedPreviewCanvas: null,
        useAiEnhanced: false,
        thumbUrl: "",
        editedThumbUrl: "",
        masks: null,
        settings: { ...defaultSettings },
        extras: createDefaultCompositionExtras(),
        undoStack: [],
        redoStack: [],
        editedBlob: null,
        editedFormat: exportFormat,
        editedResolution: exportResolution,
        exportWidth: 0,
        exportHeight: 0,
        exportDirty: false,
      }));

      const myGen = batchGenRef.current;
      const snapFormat = exportFormat;
      const snapResolution = exportResolution;
      setItems((prev) => [...prev, ...staged]);
      setActiveId((prev) => prev || staged[0].id);

      activeBlobBatchesRef.current += 1;
      const run = blobQueueRef.current
        .catch(() => {})
        .then(async () => {
          let completedInBatch = 0;
          try {
            for (let i = 0; i < staged.length; i++) {
              if (unmountedRef.current || batchGenRef.current !== myGen) break;
              const current = staged[i];
              const rawBlob = incoming[i].blob;

              if (deletedIdsRef.current.has(current.id)) {
                continue;
              }
              if (
                itemsRef.current.length > 0 &&
                !itemsRef.current.some((x) => x.id === current.id) &&
                i > 0
              ) {
                continue;
              }

              setBatchBusyMessage(
                `AI Маскиране & Индивидуална Pro Настройка (${i + 1} / ${staged.length}): ${current.originalName}`,
              );

              setItems((prev) =>
                prev.map((it) => (it.id === current.id ? { ...it, status: "masking" } : it)),
              );

              let decoded: Awaited<ReturnType<typeof decodeImageBlobToNormalizedCanvas>> | null = null;
              try {
                decoded = await decodeImageBlobToNormalizedCanvas(rawBlob, 4096);
                if (
                  unmountedRef.current ||
                  batchGenRef.current !== myGen ||
                  deletedIdsRef.current.has(current.id)
                ) {
                  decoded.sourceCanvas.width = 1;
                  decoded.sourceCanvas.height = 1;
                  decoded.previewCanvas.width = 1;
                  decoded.previewCanvas.height = 1;
                  if (unmountedRef.current || batchGenRef.current !== myGen) break;
                  continue;
                }
                const masks = await segmentCarPhotoSource(
                  decoded.previewCanvas,
                  decoded.previewCanvas.width,
                  decoded.previewCanvas.height,
                  { preferNeuralAi: true },
                );
                if (
                  unmountedRef.current ||
                  batchGenRef.current !== myGen ||
                  deletedIdsRef.current.has(current.id)
                ) {
                  decoded.sourceCanvas.width = 1;
                  decoded.sourceCanvas.height = 1;
                  decoded.previewCanvas.width = 1;
                  decoded.previewCanvas.height = 1;
                  if (unmountedRef.current || batchGenRef.current !== myGen) break;
                  continue;
                }

                const autoPresetId: PhotoStudioPresetId = "natural_true_color";
                const diagnosis = diagnosePhotoAdaptiveProfile(masks);
                const tunedSettings = createAdaptivePhotoEditSettings(masks, autoPresetId);
                const defaultExtras = createDefaultCompositionExtras();

                setItems((prev) =>
                  prev.map((it) =>
                    it.id === current.id
                      ? {
                          ...it,
                          status: "grading",
                          naturalWidth: decoded!.naturalWidth,
                          naturalHeight: decoded!.naturalHeight,
                          sourceCanvas: decoded!.sourceCanvas,
                          previewCanvas: decoded!.previewCanvas,
                          thumbUrl: decoded!.thumbDataUrl,
                          masks,
                          diagnosis,
                          settings: tunedSettings,
                          extras: defaultExtras,
                        }
                      : it,
                  ),
                );

                await new Promise<void>((r) => window.setTimeout(r, 12));
                if (
                  unmountedRef.current ||
                  batchGenRef.current !== myGen ||
                  deletedIdsRef.current.has(current.id)
                ) {
                  if (unmountedRef.current || batchGenRef.current !== myGen) break;
                  continue;
                }

                const editedThumbUrl = generateUpdatedThumbDataUrl(
                  decoded.previewCanvas,
                  masks,
                  tunedSettings,
                  defaultExtras,
                );
                const exported = await exportEditedPhotoBlob({
                  grader: getOrCreateGrader(),
                  sourceCanvas: decoded.sourceCanvas,
                  masks,
                  settings: tunedSettings,
                  extras: defaultExtras,
                  format: snapFormat,
                  maxExportDimension: resolveExportMaxDimension(snapResolution),
                });
                if (
                  unmountedRef.current ||
                  batchGenRef.current !== myGen ||
                  deletedIdsRef.current.has(current.id)
                ) {
                  if (unmountedRef.current || batchGenRef.current !== myGen) break;
                  continue;
                }

                completedInBatch++;
                setItems((prev) =>
                  prev.map((it) =>
                    it.id === current.id
                      ? {
                          ...it,
                          status: "ready",
                          editedThumbUrl,
                          editedBlob: exported.blob,
                          editedFormat: snapFormat,
                          editedResolution: snapResolution,
                          exportWidth: exported.width,
                          exportHeight: exported.height,
                          exportDirty: false,
                        }
                      : it,
                  ),
                );
              } catch (err: any) {
                if (
                  decoded &&
                  (unmountedRef.current ||
                    batchGenRef.current !== myGen ||
                    deletedIdsRef.current.has(current.id))
                ) {
                  decoded.sourceCanvas.width = 1;
                  decoded.sourceCanvas.height = 1;
                  decoded.previewCanvas.width = 1;
                  decoded.previewCanvas.height = 1;
                }
                if (
                  !unmountedRef.current &&
                  batchGenRef.current === myGen &&
                  !deletedIdsRef.current.has(current.id)
                ) {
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
            }

            if (!unmountedRef.current && batchGenRef.current === myGen && completedInBatch > 0) {
              onNotify?.(
                completedInBatch === 1
                  ? "Снимката е диагностицирана и настроена индивидуално според боята, светлината и кадъра!"
                  : `Готово! Всяка от ${completedInBatch}-те снимки е настроена уникално според собствените си изисквания!`,
              );
            }
          } finally {
            activeBlobBatchesRef.current = Math.max(0, activeBlobBatchesRef.current - 1);
            if (!unmountedRef.current && activeBlobBatchesRef.current === 0) {
              setBatchBusyMessage("");
            }
          }
        });

      blobQueueRef.current = run;
      return run;
    },
    [exportFormat, exportResolution, generateUpdatedThumbDataUrl, getOrCreateGrader, onNotify],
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
        if (unmountedRef.current) return;
        try {
          const resp = await fetch(urls[i]);
          if (!resp.ok) continue;
          const blob = await resp.blob();
          if (blob.size > 1024) {
            fetched.push({
              blob,
              name: `${selectedCar.title || "IS_AUTO_car"}_${String(i + 1).padStart(2, "0")}.jpg`,
            });
          }
        } catch {
          // Skip unreachable CORS URLs gracefully
        }
      }
      if (unmountedRef.current) return;
      if (!fetched.length) {
        onNotify?.(
          "Директното извличане от mobile.bg е блокирано от CORS в статичен режим — качете снимките директно от устройството.",
        );
        return;
      }
      await processIncomingBlobs(fetched);
    } finally {
      if (!unmountedRef.current) {
        setImportingCarPhotos(false);
        if (activeBlobBatchesRef.current === 0) {
          setBatchBusyMessage("");
        }
      }
    }
  }, [selectedCar, importingCarPhotos, processIncomingBlobs, onNotify]);

  const handleLoadDemoPhoto = useCallback(async () => {
    if (importingCarPhotos) return;
    setImportingCarPhotos(true);
    try {
      const resp = await fetch(demoCarPhotoUrl);
      if (!resp.ok) throw new Error("Демо снимката не е намерена");
      const blob = await resp.blob();
      if (unmountedRef.current) return;
      await processIncomingBlobs([{ blob, name: "BMW_M5_V8_Outdoor_Lot.jpg" }]);
    } catch (err: any) {
      if (!unmountedRef.current) {
        onNotify?.(err?.message || "Грешка при зареждане на демо снимката");
      }
    } finally {
      if (!unmountedRef.current) {
        setImportingCarPhotos(false);
      }
    }
  }, [importingCarPhotos, processIncomingBlobs, onNotify]);

  const updateActiveItemState = useCallback(
    (
      updater: (prev: StudioPhotoItem) => {
        settings?: PhotoStudioEditSettings;
        extras?: PhotoStudioCompositionExtras;
        useAiEnhanced?: boolean;
      },
      recordUndo = true,
    ) => {
      if (!activeItem) return;
      const targetId = activeItem.id;
      setItems((prev) =>
        prev.map((it) => {
          if (it.id !== targetId) return it;
          const patch = updater(it);
          const nextUndo = recordUndo
            ? [
                ...it.undoStack.slice(-24),
                {
                  settings: { ...it.settings },
                  extras: cloneExtras(it.extras),
                  useAiEnhanced: it.useAiEnhanced,
                },
              ]
            : it.undoStack;
          return {
            ...it,
            settings: patch.settings ?? it.settings,
            extras: patch.extras ?? it.extras,
            useAiEnhanced:
              patch.useAiEnhanced !== undefined ? patch.useAiEnhanced : it.useAiEnhanced,
            undoStack: nextUndo,
            redoStack: recordUndo ? [] : it.redoStack,
            exportDirty: true,
          };
        }),
      );
    },
    [activeItem],
  );

  const updateActiveSettings = useCallback(
    (updater: (prev: PhotoStudioEditSettings) => PhotoStudioEditSettings, recordUndo = true) => {
      updateActiveItemState((it) => ({ settings: updater(it.settings) }), recordUndo);
    },
    [updateActiveItemState],
  );

  const updateActiveExtras = useCallback(
    (
      updater: (prev: PhotoStudioCompositionExtras) => PhotoStudioCompositionExtras,
      recordUndo = true,
    ) => {
      updateActiveItemState((it) => ({ extras: updater(it.extras) }), recordUndo);
    },
    [updateActiveItemState],
  );

  const updateActiveSettingsSlider = useCallback(
    (updater: (prev: PhotoStudioEditSettings) => PhotoStudioEditSettings) => {
      const shouldRecord = !sliderGestureUndoCapturedRef.current;
      sliderGestureUndoCapturedRef.current = true;
      updateActiveSettings(updater, shouldRecord);
    },
    [updateActiveSettings],
  );

  const updateActiveExtrasSlider = useCallback(
    (updater: (prev: PhotoStudioCompositionExtras) => PhotoStudioCompositionExtras) => {
      const shouldRecord = !sliderGestureUndoCapturedRef.current;
      sliderGestureUndoCapturedRef.current = true;
      updateActiveExtras(updater, shouldRecord);
    },
    [updateActiveExtras],
  );

  const handleUndo = useCallback(() => {
    if (!activeItem || activeItem.undoStack.length === 0) return;
    const targetId = activeItem.id;
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== targetId || it.undoStack.length === 0) return it;
        const last = it.undoStack[it.undoStack.length - 1];
        const currentSnap: HistorySnapshot = {
          settings: { ...it.settings },
          extras: cloneExtras(it.extras),
          useAiEnhanced: it.useAiEnhanced,
        };
        return {
          ...it,
          settings: { ...last.settings },
          extras: cloneExtras(last.extras),
          useAiEnhanced: last.useAiEnhanced,
          undoStack: it.undoStack.slice(0, -1),
          redoStack: [...it.redoStack.slice(-24), currentSnap],
          exportDirty: true,
        };
      }),
    );
  }, [activeItem]);

  const handleRedo = useCallback(() => {
    if (!activeItem || activeItem.redoStack.length === 0) return;
    const targetId = activeItem.id;
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== targetId || it.redoStack.length === 0) return it;
        const nextSnap = it.redoStack[it.redoStack.length - 1];
        const currentSnap: HistorySnapshot = {
          settings: { ...it.settings },
          extras: cloneExtras(it.extras),
          useAiEnhanced: it.useAiEnhanced,
        };
        return {
          ...it,
          settings: { ...nextSnap.settings },
          extras: cloneExtras(nextSnap.extras),
          useAiEnhanced: nextSnap.useAiEnhanced,
          undoStack: [...it.undoStack.slice(-24), currentSnap],
          redoStack: it.redoStack.slice(0, -1),
          exportDirty: true,
        };
      }),
    );
  }, [activeItem]);

  const handleSelectPreset = useCallback(
    (presetId: PhotoStudioPresetId) => {
      updateActiveItemState((it) => {
        if (it.masks) {
          const adaptive = createAdaptivePhotoEditSettings(it.masks, presetId, {
            preserveBackdrop: it.settings.backdropMode,
          });
          return {
            useAiEnhanced: false,
            settings: { ...adaptive, autoToneEnabled: it.settings.autoToneEnabled },
          };
        }
        const spec = PHOTO_STUDIO_PRESETS[presetId];
        return {
          useAiEnhanced: false,
          settings: {
            ...it.settings,
            preset: presetId,
            carPop: spec.defaultCarPop,
            bgSeparation: spec.defaultBgSeparation,
            skyDrama: spec.defaultSkyDrama,
            groundAnchor: spec.defaultGroundAnchor,
            dehaze: spec.defaultDehaze,
            sharpness: spec.defaultSharpness,
            foliageCalm: spec.defaultFoliageCalm,
            overcastSkyRescue: spec.defaultOvercastSkyRescue,
            exposureOffset: 0,
            contrastOffset: 0,
            shadowsOffset: 0,
            highlightsOffset: 0,
            temperatureOffset: 0,
            vibranceOffset: 0,
            vignetteOffset: 0,
          },
        };
      });
    },
    [updateActiveItemState],
  );

  const handleAutoCalibrateActive = useCallback(() => {
    if (!activeItem || !activeItem.masks) return;
    const diagnosis = diagnosePhotoAdaptiveProfile(activeItem.masks);
    const adaptive = createAdaptivePhotoEditSettings(activeItem.masks, activeItem.settings.preset, {
      preserveBackdrop: activeItem.settings.backdropMode,
    });
    updateActiveItemState(() => ({
      useAiEnhanced: false,
      settings: adaptive,
    }));
    onNotify?.(`✨ Индивидуална калибрация: ${diagnosis.profileTitleBg}`);
  }, [activeItem, updateActiveItemState, onNotify]);

  // Run Gemini 3 Pro Image AI Studio enhancement on a single photo item
  const runGeminiAiEnhanceForItem = useCallback(
    async (
      item: StudioPhotoItem,
      scene: PhotoStudioAiSceneId,
      tier: PhotoStudioAiQualityTier,
      replacePlate: boolean,
    ): Promise<boolean> => {
      if (!item.sourceCanvas || !item.masks) return false;
      const myGen = batchGenRef.current;

      setItems((prev) =>
        prev.map((it) =>
          it.id === item.id ? { ...it, aiBusy: true, aiError: undefined } : it,
        ),
      );

      try {
        const b64 = canvasToJpegBase64(item.sourceCanvas, 1360, 0.9);
        const itemDiagnosis = item.diagnosis || diagnosePhotoAdaptiveProfile(item.masks);
        const res = await studioApi.photoStudioAiEnhance({
          imageBase64: b64,
          mimeType: "image/jpeg",
          sceneId: scene,
          qualityTier: tier,
          shotZone: item.masks.shotZone,
          replaceLicensePlate: replacePlate,
          plateText: item.extras.licensePlate.text || "IS AUTO",
          carTitleHint: selectedCar?.title,
          photoDiagnosisPrompt: itemDiagnosis.aiRetouchDirective,
        });

        if (
          unmountedRef.current ||
          batchGenRef.current !== myGen ||
          deletedIdsRef.current.has(item.id)
        ) {
          return false;
        }

        if (!res.ok || !res.imageBase64) {
          const errMsg = res.error || "Gemini AI Studio върна грешка";
          setItems((prev) =>
            prev.map((it) =>
              it.id === item.id ? { ...it, aiBusy: false, aiError: errMsg } : it,
            ),
          );
          onNotify?.(errMsg);
          return false;
        }

        const decodedAi = await decodeBase64ImageToCanvases(
          res.imageBase64,
          res.mimeType || "image/jpeg",
        );

        if (
          unmountedRef.current ||
          batchGenRef.current !== myGen ||
          deletedIdsRef.current.has(item.id)
        ) {
          decodedAi.fullCanvas.width = 1;
          decodedAi.fullCanvas.height = 1;
          decodedAi.previewCanvas.width = 1;
          decodedAi.previewCanvas.height = 1;
          return false;
        }

        setItems((prev) =>
          prev.map((it) => {
            if (it.id !== item.id) return it;
            if (it.aiEnhancedCanvas) {
              it.aiEnhancedCanvas.width = 1;
              it.aiEnhancedCanvas.height = 1;
            }
            if (it.aiEnhancedPreviewCanvas) {
              it.aiEnhancedPreviewCanvas.width = 1;
              it.aiEnhancedPreviewCanvas.height = 1;
            }
            return {
              ...it,
              aiEnhancedCanvas: decodedAi.fullCanvas,
              aiEnhancedPreviewCanvas: decodedAi.previewCanvas,
              useAiEnhanced: true,
              aiSceneUsed: scene,
              aiModelUsed: res.modelUsed || "gemini-3-pro-image",
              aiBusy: false,
              aiError: undefined,
              exportDirty: true,
            };
          }),
        );

        onNotify?.(
          `✨ AI Studio Pro готово (${res.modelUsed || "Gemini Pro"} за ${(
            res.latencyMs / 1000
          ).toFixed(1)}s)!`,
        );
        return true;
      } catch (err: any) {
        const msg = err?.message || "Грешка при AI обработка";
        if (
          !unmountedRef.current &&
          batchGenRef.current === myGen &&
          !deletedIdsRef.current.has(item.id)
        ) {
          setItems((prev) =>
            prev.map((it) => (it.id === item.id ? { ...it, aiBusy: false, aiError: msg } : it)),
          );
          onNotify?.(msg);
        }
        return false;
      }
    },
    [selectedCar?.title, onNotify],
  );

  const handleRunAiStudioBatchAll = useCallback(async () => {
    if (!readyItems.length || aiBatchBusy || batchRunningRef.current) return;
    const myGen = batchGenRef.current;
    batchRunningRef.current = true;
    setAiBatchBusy(true);
    let okCount = 0;
    try {
      for (let i = 0; i < readyItems.length; i++) {
        if (unmountedRef.current || batchGenRef.current !== myGen) break;
        const it = readyItems[i];
        if (deletedIdsRef.current.has(it.id)) continue;
        setBatchBusyMessage(
          `✨ Gemini ${aiQualityTier === "pro" ? "3 Pro" : "Flash"} Image Studio (${i + 1} / ${
            readyItems.length
          }): ${it.originalName}`,
        );
        const ok = await runGeminiAiEnhanceForItem(it, aiSceneId, aiQualityTier, aiReplacePlate);
        if (ok) okCount++;
      }
      if (!unmountedRef.current && batchGenRef.current === myGen) {
        onNotify?.(
          `✨ AI Studio Pro завърши: ${okCount} / ${readyItems.length} снимки са готови за изтегляне!`,
        );
      }
    } finally {
      batchRunningRef.current = false;
      if (!unmountedRef.current) {
        setAiBatchBusy(false);
        setBatchBusyMessage("");
      }
    }
  }, [readyItems, aiBatchBusy, aiQualityTier, aiSceneId, aiReplacePlate, runGeminiAiEnhanceForItem, onNotify]);

  // 1-Click AI License Plate Detection (Gemini Vision)
  const handleAutoDetectLicensePlate = useCallback(async () => {
    if (!activeItem || !activeItem.previewCanvas || detectingPlate) return;
    const targetItemId = activeItem.id;
    const myGen = batchGenRef.current;
    const myPlateGen = ++plateDetectGenRef.current;
    setDetectingPlate(true);
    try {
      const src =
        activeItem.useAiEnhanced && activeItem.aiEnhancedPreviewCanvas
          ? activeItem.aiEnhancedPreviewCanvas
          : activeItem.previewCanvas;
      const b64 = canvasToJpegBase64(src, 960, 0.85);
      const box = await studioApi.photoStudioDetectPlate({
        imageBase64: b64,
        mimeType: "image/jpeg",
      });

      if (
        unmountedRef.current ||
        batchGenRef.current !== myGen ||
        plateDetectGenRef.current !== myPlateGen ||
        deletedIdsRef.current.has(targetItemId)
      ) {
        return;
      }

      const applyExtrasToTarget = (
        updater: (prev: PhotoStudioCompositionExtras) => PhotoStudioCompositionExtras,
      ) => {
        setItems((prev) =>
          prev.map((it) => {
            if (it.id !== targetItemId) return it;
            return {
              ...it,
              extras: updater(it.extras),
              undoStack: [
                ...it.undoStack.slice(-24),
                {
                  settings: { ...it.settings },
                  extras: cloneExtras(it.extras),
                  useAiEnhanced: it.useAiEnhanced,
                },
              ],
              redoStack: [],
              exportDirty: true,
            };
          }),
        );
      };

      if (!box.found) {
        applyExtrasToTarget((prev) => ({
          ...prev,
          licensePlate: { ...prev.licensePlate, enabled: true },
        }));
        onNotify?.(
          "Не беше открит видим номер на този кадър — включих табелата IS AUTO, плъзнете я директно върху снимката.",
        );
        return;
      }

      const imgAspect = Math.max(1, src.width) / Math.max(1, src.height);
      const detectedAspect = Math.max(
        2.6,
        Math.min(5.2, (box.width / Math.max(0.012, box.height)) * imgAspect),
      );
      applyExtrasToTarget((prev) => ({
        ...prev,
        licensePlate: {
          ...prev.licensePlate,
          enabled: true,
          centerX: box.centerX,
          centerY: box.centerY,
          width: box.width * 1.06,
          aspectRatio: detectedAspect,
          rotationDeg: box.rotationDeg,
          skewXDeg: box.skewXDeg,
        },
      }));
      onNotify?.("🔍 Номерът е открит автоматично и покрит с табела IS AUTO ВАРНА!");
    } catch (err: any) {
      if (
        !unmountedRef.current &&
        batchGenRef.current === myGen &&
        plateDetectGenRef.current === myPlateGen
      ) {
        onNotify?.(err?.message || "Грешка при откриване на регистрационен номер");
      }
    } finally {
      if (!unmountedRef.current && plateDetectGenRef.current === myPlateGen) {
        setDetectingPlate(false);
      }
    }
  }, [activeItem, detectingPlate, onNotify]);

  const handleAutoCalibrateAll = useCallback(async () => {
    if (!activeItem || items.length <= 1 || batchRunningRef.current || aiBatchBusy) return;
    const myGen = batchGenRef.current;
    batchRunningRef.current = true;
    const sharedPreset = activeItem.settings.preset;
    const sharedBackdrop = activeItem.settings.backdropMode;
    const sharedFraming = { ...activeItem.extras.framing };
    const sharedWatermark = { ...activeItem.extras.watermark };
    const snapFormat = exportFormat;
    const snapRes = exportResolution;

    const snapshot = itemsRef.current;
    let calibratedCount = 0;

    try {
      for (let i = 0; i < snapshot.length; i++) {
        if (unmountedRef.current || batchGenRef.current !== myGen) break;
        const it = snapshot[i];
        if (deletedIdsRef.current.has(it.id) || !it.sourceCanvas || !it.masks) continue;
        setBatchBusyMessage(
          `Уникална Pro калибрация (${i + 1} / ${snapshot.length}): ${it.originalName}`,
        );
        await new Promise<void>((r) => window.setTimeout(r, 8));
        if (unmountedRef.current || batchGenRef.current !== myGen) break;
        if (deletedIdsRef.current.has(it.id)) continue;
        try {
          const diagnosis = diagnosePhotoAdaptiveProfile(it.masks);
          const uniqueSettings = createAdaptivePhotoEditSettings(it.masks, sharedPreset, {
            preserveBackdrop: sharedBackdrop,
          });
          const mergedExtras: PhotoStudioCompositionExtras = {
            ...it.extras,
            framing: { ...sharedFraming },
            watermark: { ...sharedWatermark },
          };
          const editedThumbUrl = it.previewCanvas
            ? generateUpdatedThumbDataUrl(
                it.previewCanvas,
                it.masks,
                uniqueSettings,
                mergedExtras,
                it.aiEnhancedPreviewCanvas,
                false,
              )
            : it.editedThumbUrl;
          const exported = await exportEditedPhotoBlob({
            grader: getOrCreateGrader(),
            sourceCanvas: it.sourceCanvas,
            aiEnhancedCanvas: it.aiEnhancedCanvas,
            useAiEnhanced: false,
            masks: it.masks,
            settings: uniqueSettings,
            extras: mergedExtras,
            format: snapFormat,
            maxExportDimension: resolveExportMaxDimension(snapRes),
          });
          if (unmountedRef.current || batchGenRef.current !== myGen || deletedIdsRef.current.has(it.id)) {
            if (unmountedRef.current || batchGenRef.current !== myGen) break;
            continue;
          }
          calibratedCount++;
          setItems((prev) =>
            prev.map((row) =>
              row.id === it.id
                ? {
                    ...row,
                    useAiEnhanced: false,
                    diagnosis,
                    settings: uniqueSettings,
                    extras: mergedExtras,
                    editedThumbUrl,
                    editedBlob: exported.blob,
                    editedFormat: snapFormat,
                    editedResolution: snapRes,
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
      if (!unmountedRef.current && batchGenRef.current === myGen) {
        onNotify?.(
          `✨ Всяка от ${calibratedCount}-те снимки е калибрирана уникално според собствените си изисквания!`,
        );
      }
    } finally {
      batchRunningRef.current = false;
      if (!unmountedRef.current) {
        setBatchBusyMessage("");
      }
    }
  }, [activeItem, items.length, aiBatchBusy, exportFormat, exportResolution, generateUpdatedThumbDataUrl, getOrCreateGrader, onNotify]);

  const handleApplySettingsToAll = useCallback(async () => {
    if (!activeItem || items.length <= 1 || batchRunningRef.current || aiBatchBusy) return;
    const myGen = batchGenRef.current;
    batchRunningRef.current = true;
    const sharedSettings = { ...activeItem.settings };
    const sharedFraming = { ...activeItem.extras.framing };
    const sharedWatermark = { ...activeItem.extras.watermark };
    const snapFormat = exportFormat;
    const snapRes = exportResolution;

    setItems((prev) =>
      prev.map((it) => ({
        ...it,
        settings: { ...sharedSettings },
        extras: {
          ...it.extras,
          framing: { ...sharedFraming },
          watermark: { ...sharedWatermark },
        },
        exportDirty: true,
      })),
    );

    const snapshot = itemsRef.current;
    try {
      for (let i = 0; i < snapshot.length; i++) {
        if (unmountedRef.current || batchGenRef.current !== myGen) break;
        const it = snapshot[i];
        if (deletedIdsRef.current.has(it.id) || !it.sourceCanvas || !it.masks) continue;
        setBatchBusyMessage(
          `Прилагане на стила и кадъра върху всички снимки (${i + 1} / ${snapshot.length})...`,
        );
        await new Promise<void>((r) => window.setTimeout(r, 8));
        if (unmountedRef.current || batchGenRef.current !== myGen) break;
        if (deletedIdsRef.current.has(it.id)) continue;
        try {
          const mergedExtras: PhotoStudioCompositionExtras = {
            ...it.extras,
            framing: { ...sharedFraming },
            watermark: { ...sharedWatermark },
          };
          const editedThumbUrl = it.previewCanvas
            ? generateUpdatedThumbDataUrl(
                it.previewCanvas,
                it.masks,
                sharedSettings,
                mergedExtras,
                it.aiEnhancedPreviewCanvas,
                it.useAiEnhanced,
              )
            : it.editedThumbUrl;
          const exported = await exportEditedPhotoBlob({
            grader: getOrCreateGrader(),
            sourceCanvas: it.sourceCanvas,
            aiEnhancedCanvas: it.aiEnhancedCanvas,
            useAiEnhanced: it.useAiEnhanced,
            masks: it.masks,
            settings: sharedSettings,
            extras: mergedExtras,
            format: snapFormat,
            maxExportDimension: resolveExportMaxDimension(snapRes),
          });
          if (unmountedRef.current || batchGenRef.current !== myGen || deletedIdsRef.current.has(it.id)) {
            if (unmountedRef.current || batchGenRef.current !== myGen) break;
            continue;
          }
          setItems((prev) =>
            prev.map((row) =>
              row.id === it.id
                ? {
                    ...row,
                    settings: { ...sharedSettings },
                    extras: mergedExtras,
                    editedThumbUrl,
                    editedBlob: exported.blob,
                    editedFormat: snapFormat,
                    editedResolution: snapRes,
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
      if (!unmountedRef.current && batchGenRef.current === myGen) {
        onNotify?.(`Стилът и кадърът са приложени върху всички ${snapshot.length} снимки!`);
      }
    } finally {
      batchRunningRef.current = false;
      if (!unmountedRef.current) {
        setBatchBusyMessage("");
      }
    }
  }, [activeItem, items.length, aiBatchBusy, exportFormat, exportResolution, generateUpdatedThumbDataUrl, getOrCreateGrader, onNotify]);

  const handleDownloadSingle = useCallback(
    async (item: StudioPhotoItem, e?: React.MouseEvent) => {
      e?.stopPropagation();
      try {
        const blob = await ensureFreshItemBlob(item, exportFormat, exportResolution);
        if (!blob || unmountedRef.current) return;
        const fileName = sanitizePhotoExportFilename(item.originalName, exportFormat, "IS_AUTO_pro");
        await downloadBlobFileSafely(blob, fileName);
      } catch (err: any) {
        if (!unmountedRef.current) {
          onNotify?.(err?.message || "Грешка при изтегляне на снимката.");
        }
      }
    },
    [ensureFreshItemBlob, exportFormat, exportResolution, onNotify],
  );

  const handleDownloadAllZip = useCallback(async () => {
    if (!readyItems.length || downloadingZip || sharingAllRef.current) return;
    setDownloadingZip(true);
    setBatchBusyMessage(`Подготовка на ${readyItems.length} HD снимки в .ZIP архив...`);
    try {
      const rawNames = readyItems.map((it) =>
        sanitizePhotoExportFilename(it.originalName, exportFormat, "IS_AUTO_pro"),
      );
      const uniqueNames = deduplicateBatchFilenames(rawNames);
      const entries: Array<{ fileName: string; data: Uint8Array }> = [];

      for (let i = 0; i < readyItems.length; i++) {
        if (unmountedRef.current) return;
        const item = readyItems[i];
        const blob = await ensureFreshItemBlob(item, exportFormat, exportResolution);
        if (!blob) continue;
        const ab = await blob.arrayBuffer();
        entries.push({
          fileName: uniqueNames[i],
          data: new Uint8Array(ab),
        });
      }

      if (!entries.length || unmountedRef.current) return;
      const zipBlob = buildStoreZipBlob(entries);
      const zipName = `IS_AUTO_Photo_Studio_Pro_${entries.length}_photos.zip`;
      await downloadBlobFileSafely(zipBlob, zipName, { preferIosShareSheet: false });
      if (!unmountedRef.current) {
        onNotify?.(`Изтеглен е ZIP архив с ${entries.length} обработени Pro снимки!`);
      }
    } catch (err: any) {
      if (!unmountedRef.current) {
        onNotify?.(err?.message || "Грешка при създаване на .ZIP архива.");
      }
    } finally {
      if (!unmountedRef.current) {
        setDownloadingZip(false);
        if (activeBlobBatchesRef.current === 0) {
          setBatchBusyMessage("");
        }
      }
    }
  }, [readyItems, downloadingZip, exportFormat, exportResolution, ensureFreshItemBlob, onNotify]);

  const handleShareAllMobile = useCallback(async () => {
    if (!readyItems.length || downloadingZip || sharingAllRef.current) return;
    sharingAllRef.current = true;
    setDownloadingZip(true);
    setBatchBusyMessage(`Подготовка на ${readyItems.length} HD снимки за споделяне...`);
    let fallbackToZip = false;
    try {
      const files: Array<{ blob: Blob; fileName: string }> = [];
      const uniqueNames = deduplicateBatchFilenames(
        readyItems.map((it) =>
          sanitizePhotoExportFilename(it.originalName, exportFormat, "IS_AUTO_pro"),
        ),
      );
      for (let i = 0; i < readyItems.length; i++) {
        if (unmountedRef.current) return;
        const blob = await ensureFreshItemBlob(readyItems[i], exportFormat, exportResolution);
        if (blob) files.push({ blob, fileName: uniqueNames[i] });
      }
      if (!files.length || unmountedRef.current) return;
      const shared = await shareMultiplePhotosToGallery(files);
      if (!shared) {
        fallbackToZip = true;
      }
    } catch (err: any) {
      if (!unmountedRef.current) {
        onNotify?.(err?.message || "Грешка при споделяне на снимките.");
      }
    } finally {
      sharingAllRef.current = false;
      if (!unmountedRef.current) {
        setDownloadingZip(false);
        if (activeBlobBatchesRef.current === 0) {
          setBatchBusyMessage("");
        }
      }
    }
    if (fallbackToZip && !unmountedRef.current) {
      await handleDownloadAllZip();
    }
  }, [readyItems, downloadingZip, exportFormat, exportResolution, ensureFreshItemBlob, handleDownloadAllZip, onNotify]);

  const handleRemoveItem = useCallback((id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    deletedIdsRef.current.add(id);
    const snapshot = itemsRef.current;
    const target = snapshot.find((x) => x.id === id);
    const nextFallbackId = snapshot.find((x) => x.id !== id)?.id || null;
    setItems((prev) => prev.filter((x) => x.id !== id));
    setActiveId((currActive) => (currActive === id ? nextFallbackId : currActive));
    for (const c of [
      target?.sourceCanvas,
      target?.previewCanvas,
      target?.aiEnhancedCanvas,
      target?.aiEnhancedPreviewCanvas,
    ]) {
      if (c) {
        c.width = 1;
        c.height = 1;
      }
    }
  }, []);

  const handleClearAll = useCallback(() => {
    batchGenRef.current += 1;
    plateDetectGenRef.current += 1;
    deletedIdsRef.current.clear();
    for (const it of itemsRef.current) {
      for (const c of [
        it.sourceCanvas,
        it.previewCanvas,
        it.aiEnhancedCanvas,
        it.aiEnhancedPreviewCanvas,
      ]) {
        if (c) {
          c.width = 1;
          c.height = 1;
        }
      }
    }
    setItems([]);
    setActiveId(null);
    setHistogram(null);
    setBatchBusyMessage("");
  }, []);

  const getNormalizedCanvasPointer = useCallback((clientX: number, clientY: number) => {
    const canvas = stageCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      normX: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      normY: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  }, []);

  const applyBrushAtPointer = useCallback(
    (clientX: number, clientY: number) => {
      if (!activeItem || !activeItem.masks || brushTool === "off") return;
      const pt = getNormalizedCanvasPointer(clientX, clientY);
      if (!pt) return;
      const targetId = activeItem.id;
      const mode = brushTool;
      setItems((prev) =>
        prev.map((it) => {
          if (it.id !== targetId || !it.masks) return it;
          const mapped = mapFramedStageNormToSourceNorm(
            pt.normX,
            pt.normY,
            it.naturalWidth,
            it.naturalHeight,
            it.extras.framing,
          );
          const nextMasks = applyManualMaskBrushStroke(it.masks, {
            normX: mapped.normX,
            normY: mapped.normY,
            radiusNorm: brushSize * mapped.radiusScale,
            mode,
            hardness: 0.62,
            strength: 0.85,
          });
          return {
            ...it,
            masks: nextMasks,
            diagnosis: diagnosePhotoAdaptiveProfile(nextMasks),
            exportDirty: true,
          };
        }),
      );
    },
    [activeItem, brushTool, brushSize, getNormalizedCanvasPointer],
  );

  const handleResetMaskEdits = useCallback(() => {
    if (!activeItem || !activeItem.masks) return;
    const targetId = activeItem.id;
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== targetId || !it.masks) return it;
        const resetMasks = resetManualMaskEdits(it.masks);
        return {
          ...it,
          masks: resetMasks,
          diagnosis: diagnosePhotoAdaptiveProfile(resetMasks),
          exportDirty: true,
        };
      }),
    );
    onNotify?.("AI маската е възстановена в първоначалното състояние.");
  }, [activeItem, onNotify]);

  const updateSplitFromPointer = useCallback((clientX: number) => {
    const wrap = canvasWrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    if (rect.width <= 0) return;
    const norm = Math.max(0.03, Math.min(0.97, (clientX - rect.left) / rect.width));
    setSplitX(norm);
  }, []);

  // Keyboard shortcuts: ONLY active when Photo Studio tab is visible so hidden mounted tab never hijacks Ctrl+Z / Arrows!
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
      const lower = e.key.toLowerCase();
      const code = e.code || "";
      if ((e.metaKey || e.ctrlKey) && (lower === "z" || code === "KeyZ")) {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && (lower === "y" || code === "KeyY")) {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (items.length <= 1 || e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.key === "ArrowLeft" && activeIndex > 0) {
        setActiveId(items[activeIndex - 1].id);
      } else if (e.key === "ArrowRight" && activeIndex >= 0 && activeIndex < items.length - 1) {
        setActiveId(items[activeIndex + 1].id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isActive, items, activeIndex, handleUndo, handleRedo]);

  const canNativeShareFiles =
    typeof navigator !== "undefined" && typeof navigator.share === "function";

  const stageCursor =
    brushTool !== "off"
      ? "crosshair"
      : viewMode === "split"
        ? "ew-resize"
        : zoomLevel > 1
          ? "grab"
          : activeItem?.extras.licensePlate.enabled
            ? "move"
            : "default";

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

      {/* Top Studio Header & 1-Click Batch Export Bar */}
      <section className="panel photo-studio-topbar">
        <div className="photo-studio-title-group">
          <h2>
            <Camera size={20} style={{ color: "var(--brand-crimson)" }} />
            IS AUTO — AI Фото Студио PRO
            <span className="photo-pro-badge">PRO v2</span>
          </h2>
          <p>
            RMBG-1.4 AI Маскиране + Gemini 3 Pro Image Шоурум + CAS Color Grading + Табела IS AUTO
            ВАРНА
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
                  id="btn-photo-format-webp"
                  type="button"
                  className={exportFormat === "webp" ? "active" : ""}
                  onClick={() => setExportFormat("webp")}
                >
                  WEBP 92%
                </button>
                <button
                  id="btn-photo-format-png"
                  type="button"
                  className={exportFormat === "png" ? "active" : ""}
                  onClick={() => setExportFormat("png")}
                >
                  PNG
                </button>
              </div>

              <select
                id="select-photo-export-resolution"
                className="photo-res-select"
                value={exportResolution}
                onChange={(e) =>
                  setExportResolution(e.target.value as PhotoExportResolutionPreset)
                }
                aria-label="Резолюция за експорт"
              >
                <option value="full_4k">Пълна 4K (4096px)</option>
                <option value="mobile_bg_hd">mobile.bg HD (1920px)</option>
                <option value="web_social">Web / Social (1600px)</option>
              </select>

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

      {/* Live Batch Auto-Edit / AI Studio Progress Bar */}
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
                  10,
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
          <h3>Пуснете снимките на колата тук за автоматичен Studio PRO Edit</h3>
          <p>
            Качете от 1 до 50+ екстериорни и интериорни снимки (JPG, PNG, WEBP). Студиото изолира
            колата с <strong>RMBG-1.4 AI</strong>, премахва стълбове и фонови коли, прилага{" "}
            <strong>CAS Pro Color Grading</strong> и предлага 1-клик{" "}
            <strong>Gemini 3 Pro Image Шоурум</strong> + <strong>табела IS AUTO ВАРНА</strong>.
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
                <Sparkles size={15} style={{ color: "var(--brand-crimson)" }} />
                Gemini 3 Pro Image + RMBG-1.4
              </strong>
              <span>
                Фотореалистичен европейски дилърски шоурум с 1 клик + безплатно локално RMBG-1.4
                AI изрязване с четка за фина корекция.
              </span>
            </div>
            <div className="photo-studio-pillar">
              <strong>
                <Sliders size={15} style={{ color: "var(--status-amber)" }} />
                CAS Острота, Dehaze & Спасяване на Небе
              </strong>
              <span>
                8 автомобилни Pro пресета, жива RGB хистограма, 3D-LUT успокояване на зеленината и
                авто-възстановяване на сиво облачно небе.
              </span>
            </div>
            <div className="photo-studio-pillar">
              <strong>
                <Shield size={15} style={{ color: "var(--status-emerald)" }} />
                Табела IS AUTO, 4:3 mobile.bg & 4K ZIP
              </strong>
              <span>
                AI авто-откриване и скриване на номера с табела IS AUTO ВАРНА, изправяне на
                хоризонта, 4:3 / 4:5 / 9:16 кроп и JPG/WEBP/PNG експорт.
              </span>
            </div>
          </div>
        </section>
      ) : (
        /* Active Studio Workspace: Left Interactive Darkroom Stage + Batch Grid | Right 3-Tab Pro Inspector */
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
                {/* Viewport Mode & Pro Tools Bar */}
                <div className="photo-studio-stage-toolbar">
                  <div className="filter-segmented" role="tablist" aria-label="Режим на преглед">
                    <button
                      id="btn-view-edited"
                      type="button"
                      className={viewMode === "edited" ? "active" : ""}
                      onClick={() => setViewMode("edited")}
                    >
                      След (Pro)
                    </button>
                    <button
                      id="btn-view-split"
                      type="button"
                      className={viewMode === "split" ? "active" : ""}
                      onClick={() => {
                        setBrushTool("off");
                        setViewMode("split");
                      }}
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

                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {/* Zoom Loupe */}
                    <button
                      id="btn-photo-zoom-cycle"
                      type="button"
                      className={`btn btn-ghost btn-sm ${zoomLevel > 1 ? "active-tool" : ""}`}
                      onClick={() => setZoomLevel((z) => (z === 1 ? 2 : z === 2 ? 3 : 1))}
                      title="Увеличение (Fit / 200% / 300%) за проверка на детайли и ръбове"
                    >
                      <ZoomIn size={14} />
                      {zoomLevel === 1 ? "Fit" : `${zoomLevel * 100}%`}
                    </button>

                    {/* Undo / Redo */}
                    <button
                      id="btn-photo-undo"
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={activeItem.undoStack.length === 0}
                      onClick={handleUndo}
                      title="Отмени (Ctrl+Z)"
                    >
                      <Undo2 size={14} />
                    </button>
                    <button
                      id="btn-photo-redo"
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={activeItem.redoStack.length === 0}
                      onClick={handleRedo}
                      title="Повтори (Ctrl+Y)"
                    >
                      <Redo2 size={14} />
                    </button>

                    {/* Hold to Compare Original */}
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
                      Оригинал
                    </button>
                  </div>
                </div>

                {/* 1-Click Quick Color Filter Strip (Natural True-Color + Pro Presets) */}
                <div
                  className="photo-quick-filter-bar"
                  id="photo-quick-filter-bar"
                  role="group"
                  aria-label="Бърз избор на цветен филтър"
                >
                  <span className="photo-quick-filter-label">Филтър:</span>
                  <div className="photo-quick-filter-chips">
                    {PHOTO_STUDIO_PRESET_LIST.map((preset) => {
                      const isActive =
                        !activeItem.useAiEnhanced && activeItem.settings.preset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          id={`btn-quick-filter-${preset.id}`}
                          type="button"
                          className={`photo-quick-filter-chip ${isActive ? "active" : ""}`}
                          onClick={() => {
                            handleSelectPreset(preset.id);
                          }}
                          title={preset.taglineBg}
                        >
                          <i
                            className="photo-quick-filter-dot"
                            style={{ background: preset.swatches[1] }}
                          />
                          {preset.nameBg}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Main WebGL GPU + Vector Overlays Canvas Stage */}
                <div
                  className="photo-studio-viewport"
                  id="photo-studio-viewport"
                  onPointerDown={(e) => {
                    const safeCapture = () => {
                      try {
                        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                      } catch {}
                    };
                    if (brushTool !== "off") {
                      brushPaintingRef.current = true;
                      safeCapture();
                      applyBrushAtPointer(e.clientX, e.clientY);
                      return;
                    }
                    if (viewMode === "split") {
                      splitDraggingRef.current = true;
                      safeCapture();
                      updateSplitFromPointer(e.clientX);
                      return;
                    }
                    if (zoomLevel > 1) {
                      panDraggingRef.current = {
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: stagePan.x,
                        origY: stagePan.y,
                      };
                      safeCapture();
                      return;
                    }
                    if (activeItem.extras.licensePlate.enabled) {
                      const pt = getNormalizedCanvasPointer(e.clientX, e.clientY);
                      const lp = activeItem.extras.licensePlate;
                      if (pt) {
                        const hitHalfW = Math.max(0.14, (lp.width || 0.22) * 0.85);
                        const hitHalfH = Math.max(0.08, (lp.width || 0.22) * 0.42);
                        if (
                          Math.abs(pt.normX - lp.centerX) <= hitHalfW &&
                          Math.abs(pt.normY - lp.centerY) <= hitHalfH
                        ) {
                          plateDraggingRef.current = true;
                          safeCapture();
                          updateActiveExtras(
                            (prev) => ({
                              ...prev,
                              licensePlate: {
                                ...prev.licensePlate,
                                centerX: pt.normX,
                                centerY: pt.normY,
                              },
                            }),
                            true,
                          );
                        }
                      }
                    }
                  }}
                  onPointerMove={(e) => {
                    if (brushPaintingRef.current && brushTool !== "off") {
                      applyBrushAtPointer(e.clientX, e.clientY);
                      return;
                    }
                    if (viewMode === "split" && splitDraggingRef.current) {
                      updateSplitFromPointer(e.clientX);
                      return;
                    }
                    if (panDraggingRef.current && zoomLevel > 1) {
                      const dx = e.clientX - panDraggingRef.current.startX;
                      const dy = e.clientY - panDraggingRef.current.startY;
                      setStagePan({
                        x: Math.max(-420, Math.min(420, panDraggingRef.current.origX + dx)),
                        y: Math.max(-320, Math.min(320, panDraggingRef.current.origY + dy)),
                      });
                      return;
                    }
                    if (plateDraggingRef.current && activeItem.extras.licensePlate.enabled) {
                      const pt = getNormalizedCanvasPointer(e.clientX, e.clientY);
                      if (pt) {
                        updateActiveExtras(
                          (prev) => ({
                            ...prev,
                            licensePlate: {
                              ...prev.licensePlate,
                              centerX: pt.normX,
                              centerY: pt.normY,
                            },
                          }),
                          false,
                        );
                      }
                    }
                  }}
                  onPointerUp={() => {
                    splitDraggingRef.current = false;
                    brushPaintingRef.current = false;
                    plateDraggingRef.current = false;
                    panDraggingRef.current = null;
                  }}
                  onPointerCancel={() => {
                    splitDraggingRef.current = false;
                    brushPaintingRef.current = false;
                    plateDraggingRef.current = false;
                    panDraggingRef.current = null;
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

                        {activeItem.useAiEnhanced && activeItem.aiEnhancedCanvas ? (
                          <span className="photo-studio-hud-chip ai-active">
                            <Sparkles size={11} />
                            AI Studio Pro ({activeItem.aiModelUsed || "Gemini 3 Pro"})
                          </span>
                        ) : (
                          <span className="photo-studio-hud-chip">
                            {formatMaskEngineLabel(activeItem.masks)} • Кола{" "}
                            {Math.round(activeItem.masks.carBBox.coverage * 100)}%
                            {activeItem.masks.skyCoverage > 0.015
                              ? ` • ${
                                  activeItem.masks.shotZone === "interior" ? "Прозорци" : "Небе"
                                } ${Math.round(activeItem.masks.skyCoverage * 100)}%`
                              : ""}
                          </span>
                        )}

                        {brushTool !== "off" && (
                          <span className="photo-studio-hud-chip brush-active">
                            {brushTool === "add"
                              ? "🖌️ Четка: + Добави към Кола"
                              : "🧽 Четка: - Изтрий от Маска"}
                          </span>
                        )}
                      </div>

                      {viewMode === "mask_overlay" ? (
                        <div className="photo-studio-mask-legend">
                          <span>
                            <i className="photo-studio-mask-dot" style={{ background: "#f02e52" }} />
                            Кола
                          </span>
                          <span>
                            <i className="photo-studio-mask-dot" style={{ background: "#14aef5" }} />
                            Небе / Стъкла
                          </span>
                          <span>
                            <i className="photo-studio-mask-dot" style={{ background: "#1ac785" }} />
                            Път
                          </span>
                        </div>
                      ) : (
                        <span
                          className="photo-studio-hud-chip"
                          id="photo-stage-adaptive-hud"
                          title={activeItem.diagnosis?.profileTitleBg || "Индивидуална калибрация"}
                        >
                          {activeItem.diagnosis ? `${activeItem.diagnosis.shortBadgeBg} • ` : ""}
                          Auto {activeItem.masks.telemetry.autoExposureEv >= 0 ? "+" : ""}
                          {activeItem.masks.telemetry.autoExposureEv.toFixed(2)} EV • Сенки +
                          {Math.round(activeItem.masks.telemetry.autoShadows * 100)}%
                        </span>
                      )}
                    </div>
                  )}

                  {activeItem.aiBusy && (
                    <div className="photo-studio-ai-loading-overlay">
                      <Loader2 size={28} className="spin" />
                      <strong>
                        Gemini {aiQualityTier === "pro" ? "3 Pro" : "Flash"} Image генерира
                        студийната сцена...
                      </strong>
                      <span>Запазва 100% реалния автомобил, джантите, боята и ъгъла (~8–14 сек.)</span>
                    </div>
                  )}

                  {items.length > 1 && (
                    <>
                      <button
                        type="button"
                        className="photo-studio-nav-arrow prev"
                        disabled={activeIndex <= 0}
                        onPointerDown={(e) => e.stopPropagation()}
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
                        onPointerDown={(e) => e.stopPropagation()}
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
                      style={{
                        cursor: stageCursor,
                        transform:
                          zoomLevel > 1
                            ? `translate(${stagePan.x}px, ${stagePan.y}px) scale(${zoomLevel})`
                            : undefined,
                        transition: panDraggingRef.current ? "none" : "transform 140ms ease",
                      }}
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
                          <span className="photo-studio-split-tag after">
                            {activeItem.useAiEnhanced ? "AI STUDIO PRO" : "PRO EDIT"}
                          </span>
                        </>
                      )}
                    </div>
                  ) : (
                    <div style={{ padding: 48, textAlign: "center", color: "var(--text-secondary)" }}>
                      {activeItem.status === "error"
                        ? activeItem.errorMessage || "Грешка при зареждане"
                        : "RMBG-1.4 AI анализира контура на автомобила, небето и осветлението..."}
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
                      {activeItem.useAiEnhanced && activeItem.aiSceneUsed
                        ? `✨ AI Студио: ${PHOTO_STUDIO_AI_SCENES[activeItem.aiSceneUsed].nameBg}`
                        : `Пресет: ${PHOTO_STUDIO_PRESETS[activeItem.settings.preset].nameBg}`}
                      {activeItem.extras.framing.aspectRatio !== "original"
                        ? ` • ${activeItem.extras.framing.aspectRatio}`
                        : ""}
                      {activeItem.extras.licensePlate.enabled ? " • Табела IS AUTO" : ""}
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
                      Изтегли ({exportFormat === "png" ? "PNG" : exportFormat === "webp" ? "WEBP" : "JPG HD"})
                    </button>
                  </div>
                </div>
              </section>
            )}

            {/* Uploaded Photos Batch Grid */}
            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2>Пакет Снимки ({items.length})</h2>
                  <p>Кликнете върху снимка за Pro редакция или я изтеглете директно с 1 клик</p>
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
                          } ${item.useAiEnhanced ? "ai-pro" : ""}`}
                        >
                          {item.aiBusy
                            ? "✨ AI..."
                            : item.status === "ready"
                              ? item.useAiEnhanced
                                ? `✨ #${idx + 1} AI Pro`
                                : `✓ #${idx + 1} ${
                                    item.masks?.shotZone === "interior" ? "Интериор" : "Pro"
                                  }`
                              : item.status === "error"
                                ? "Грешка"
                                : "AI Маска..."}
                        </span>
                        {item.status === "ready" && item.diagnosis && (
                          <span
                            className="photo-batch-profile-pill"
                            title={item.diagnosis.profileTitleBg}
                          >
                            {item.diagnosis.shortBadgeBg}
                          </span>
                        )}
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

          {/* Right 3-Tab Pro Inspector */}
          {activeItem && (
            <aside className="panel photo-studio-inspector" id="photo-studio-inspector">
              {/* 3-Tab Pro Switcher */}
              <div className="photo-inspector-tabs" role="tablist" aria-label="Инструменти на студиото">
                <button
                  id="tab-inspector-ai-studio"
                  type="button"
                  className={inspectorTab === "ai_studio" ? "active" : ""}
                  onClick={() => setInspectorTab("ai_studio")}
                >
                  <Sparkles size={14} />
                  AI Студио
                </button>
                <button
                  id="tab-inspector-color"
                  type="button"
                  className={inspectorTab === "color" ? "active" : ""}
                  onClick={() => setInspectorTab("color")}
                >
                  <Sliders size={14} />
                  Цвят
                </button>
                <button
                  id="tab-inspector-framing"
                  type="button"
                  className={inspectorTab === "framing" ? "active" : ""}
                  onClick={() => setInspectorTab("framing")}
                >
                  <Crop size={14} />
                  Кадър & Номер
                </button>
              </div>

              {/* TAB 1: AI STUDIO PRO (Gemini 3 Pro Image + 5 Local WebGL Showrooms + Mask Brush) */}
              {inspectorTab === "ai_studio" && (
                <>
                  {/* Gemini 3 Pro Image AI Studio Panel */}
                  <div className="photo-inspector-section">
                    <div className="photo-inspector-heading">
                      <h3>
                        <Sparkles size={14} style={{ color: "var(--brand-crimson)" }} />
                        Gemini 3 Pro Image Студио
                      </h3>
                      <div className="filter-segmented compact" role="group">
                        <button
                          id="btn-ai-tier-pro"
                          type="button"
                          className={aiQualityTier === "pro" ? "active" : ""}
                          onClick={() => setAiQualityTier("pro")}
                          title="Gemini 3 Pro Image — максимален фотореализъм и 100% точност на колата"
                        >
                          Pro
                        </button>
                        <button
                          id="btn-ai-tier-fast"
                          type="button"
                          className={aiQualityTier === "fast" ? "active" : ""}
                          onClick={() => setAiQualityTier("fast")}
                          title="Gemini 3.1 Flash Image — по-бърз за пакети"
                        >
                          Бърз
                        </button>
                      </div>
                    </div>

                    {activeItem.aiEnhancedCanvas && (
                      <div className="photo-ai-source-toggle">
                        <button
                          id="btn-toggle-source-ai"
                          type="button"
                          className={activeItem.useAiEnhanced ? "active" : ""}
                          onClick={() => updateActiveItemState(() => ({ useAiEnhanced: true }))}
                        >
                          ✨ AI Студио Pro
                        </button>
                        <button
                          id="btn-toggle-source-local"
                          type="button"
                          className={!activeItem.useAiEnhanced ? "active" : ""}
                          onClick={() => updateActiveItemState(() => ({ useAiEnhanced: false }))}
                        >
                          🎛️ Локален WebGL
                        </button>
                      </div>
                    )}

                    <div className="photo-ai-scene-grid">
                      {PHOTO_STUDIO_AI_SCENE_LIST.map((sc) => (
                        <button
                          key={sc.id}
                          id={`btn-ai-scene-${sc.id}`}
                          type="button"
                          className={`photo-ai-scene-btn ${aiSceneId === sc.id ? "active" : ""}`}
                          onClick={() => setAiSceneId(sc.id)}
                          title={sc.taglineBg}
                        >
                          <span
                            className="photo-ai-scene-badge"
                            style={{ borderColor: sc.accentHex, color: sc.accentHex }}
                          >
                            {sc.badgeBg}
                          </span>
                          <strong>{sc.nameBg}</strong>
                        </button>
                      ))}
                    </div>

                    {activeItem.diagnosis && (
                      <div className="photo-adaptive-card" id="photo-ai-adaptive-summary">
                        <div className="photo-adaptive-card-head">
                          <span className="photo-adaptive-card-title">
                            <Sparkles size={12} />
                            Уникална Pro Настройка на кадъра
                          </span>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ padding: "2px 7px", fontSize: 10.5 }}
                            onClick={handleAutoCalibrateActive}
                            title="Повторно калибрира само тази снимка"
                          >
                            <Wand2 size={11} /> Калибрирай
                          </button>
                        </div>
                        <div className="photo-adaptive-profile-line">
                          {activeItem.diagnosis.profileTitleBg}
                        </div>
                        <div className="photo-adaptive-pills">
                          {activeItem.diagnosis.adjustmentsBg.map((note, idx) => (
                            <span key={idx} className="photo-adaptive-pill">
                              ✓ {note}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    <label className="photo-checkbox-row" style={{ marginTop: 10 }}>
                      <input
                        id="chk-ai-replace-plate"
                        type="checkbox"
                        checked={aiReplacePlate}
                        onChange={(e) => setAiReplacePlate(e.target.checked)}
                      />
                      <span>AI да замени номера с табела „IS AUTO“</span>
                    </label>

                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
                      <button
                        id="btn-photo-run-gemini-ai"
                        type="button"
                        className="btn btn-primary"
                        style={{ width: "100%" }}
                        disabled={
                          activeItem.status !== "ready" || Boolean(activeItem.aiBusy) || aiBatchBusy
                        }
                        onClick={() =>
                          void runGeminiAiEnhanceForItem(
                            activeItem,
                            aiSceneId,
                            aiQualityTier,
                            aiReplacePlate,
                          )
                        }
                      >
                        {activeItem.aiBusy ? (
                          <>
                            <Loader2 size={15} className="spin" />
                            Генериране с Gemini {aiQualityTier === "pro" ? "3 Pro" : "Flash"}...
                          </>
                        ) : (
                          <>
                            <Sparkles size={15} />
                            Генерирай с Gemini {aiQualityTier === "pro" ? "3 Pro Image" : "Flash Image"}
                          </>
                        )}
                      </button>

                      {readyItems.length > 1 && (
                        <button
                          id="btn-photo-run-gemini-ai-all"
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ width: "100%" }}
                          disabled={aiBatchBusy || Boolean(activeItem.aiBusy)}
                          onClick={() => void handleRunAiStudioBatchAll()}
                        >
                          <Wand2 size={14} />
                          Приложи AI Студио върху всички ({readyItems.length})
                        </button>
                      )}
                    </div>

                    {!hasGeminiKeyConfigured && (
                      <p className="photo-hint-note">
                        Добавете Gemini API ключ в „Видеа & Настройки“ за AI генератора — или
                        ползвайте безплатните 0ms локални WebGL шоуруми по-долу.
                      </p>
                    )}

                    {activeItem.aiError && (
                      <div className="photo-inline-error">{activeItem.aiError}</div>
                    )}
                  </div>

                  {/* Local 0ms GPU Virtual Showrooms (5 Modes) */}
                  <div className="photo-inspector-section">
                    <div className="photo-inspector-heading">
                      <h3>
                        <Layers size={14} />
                        Локален AI Фон (0ms WebGL)
                      </h3>
                    </div>
                    <div className="photo-backdrop-list">
                      {(
                        [
                          {
                            id: "selective_grade" as PhotoBackdropMode,
                            title: "Реален фон + AI Маски (Lightroom Pro)",
                            desc: "Запазва реалното място, изпъква колата, спасява небето",
                          },
                          {
                            id: "studio_architectural" as PhotoBackdropMode,
                            title: "Европейски Шоурум — Бетон & LED Softbox",
                            desc: "Матов архитектурен под, стени и таванно LED осветление",
                          },
                          {
                            id: "studio_obsidian" as PhotoBackdropMode,
                            title: "Тъмен Обсидиан VIP Студио",
                            desc: "Луксозно тъмно студио с подова сянка и меко отражение",
                          },
                          {
                            id: "studio_cyclorama" as PhotoBackdropMode,
                            title: "Бяла OEM Циклорама (BMW / Mercedes)",
                            desc: "Чист бял дилърски шоурум с реалистична контактна сянка",
                          },
                          {
                            id: "studio_sunset_coast" as PhotoBackdropMode,
                            title: "Златен Залез / Варна Хоризонт",
                            desc: "Топла крайбрежна вечерна сцена за главна корица",
                          },
                        ] as const
                      ).map((mode) => {
                        const isSelected =
                          !activeItem.useAiEnhanced && activeItem.settings.backdropMode === mode.id;
                        return (
                          <button
                            key={mode.id}
                            id={`btn-backdrop-${mode.id}`}
                            type="button"
                            className={`photo-backdrop-btn ${isSelected ? "active" : ""}`}
                            onClick={() =>
                              updateActiveItemState((it) => ({
                                useAiEnhanced: false,
                                settings: { ...it.settings, backdropMode: mode.id },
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

                  {/* Interactive Mask Refinement Brush */}
                  <div className="photo-inspector-section">
                    <div className="photo-inspector-heading">
                      <h3>
                        <Brush size={14} />
                        Четка за AI Маска
                      </h3>
                      {activeItem.masks?.manuallyRefined && (
                        <button
                          id="btn-mask-brush-reset"
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ padding: "3px 8px", fontSize: 11 }}
                          onClick={handleResetMaskEdits}
                        >
                          <RotateCcw size={12} /> Нулирай маска
                        </button>
                      )}
                    </div>

                    <div className="photo-brush-bar">
                      <button
                        id="btn-mask-brush-off"
                        type="button"
                        className={brushTool === "off" ? "active" : ""}
                        onClick={() => setBrushTool("off")}
                      >
                        Изкл.
                      </button>
                      <button
                        id="btn-mask-brush-add"
                        type="button"
                        className={brushTool === "add" ? "active" : ""}
                        onClick={() => {
                          setBrushTool("add");
                          if (viewMode === "split" || viewMode === "original") {
                            setViewMode("mask_overlay");
                          }
                        }}
                      >
                        <Brush size={13} />+ Кола
                      </button>
                      <button
                        id="btn-mask-brush-erase"
                        type="button"
                        className={brushTool === "erase" ? "active" : ""}
                        onClick={() => {
                          setBrushTool("erase");
                          if (viewMode === "split" || viewMode === "original") {
                            setViewMode("mask_overlay");
                          }
                        }}
                      >
                        <Eraser size={13} />- Фон
                      </button>
                    </div>

                    {brushTool !== "off" && (
                      <div className="photo-slider-row" style={{ marginTop: 10 }}>
                        <div className="photo-slider-label">
                          <span>Размер на четката</span>
                          <strong>{Math.round(brushSize * 100)}%</strong>
                        </div>
                        <input
                          id="slider-mask-brush-size"
                          type="range"
                          min={0.015}
                          max={0.14}
                          step={0.005}
                          value={brushSize}
                          onChange={(e) => setBrushSize(Number(e.target.value))}
                        />
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* TAB 2: PRO COLOR GRADING, HISTOGRAM & SELECTIVE MASKS */}
              {inspectorTab === "color" && (
                <>
                  <div className="photo-inspector-section">
                    <LiveRgbHistogram data={histogram} />

                    {activeItem.diagnosis && (
                      <div className="photo-adaptive-card" id="photo-adaptive-diagnosis-card">
                        <div className="photo-adaptive-card-head">
                          <span className="photo-adaptive-card-title">
                            <Sparkles size={12} />
                            Индивидуален Pro Профил
                          </span>
                          <button
                            id="btn-photo-auto-calibrate-active"
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ padding: "2px 7px", fontSize: 10.5 }}
                            onClick={handleAutoCalibrateActive}
                            title="Повторно анализира и калибрира уникално само тази снимка"
                          >
                            <Wand2 size={11} /> Авто-калибрирай
                          </button>
                        </div>
                        <div className="photo-adaptive-profile-line">
                          {activeItem.diagnosis.profileTitleBg}
                        </div>
                        <div className="photo-adaptive-pills">
                          {activeItem.diagnosis.adjustmentsBg.map((note, idx) => (
                            <span key={idx} className="photo-adaptive-pill">
                              ✓ {note}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="photo-inspector-heading" style={{ marginTop: 12 }}>
                      <h3>
                        <Sparkles size={14} />
                        Филтър на цвета ({PHOTO_STUDIO_PRESET_LIST.length})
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
                      <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10 }}>
                        <button
                          id="btn-photo-auto-calibrate-all"
                          type="button"
                          className="btn btn-primary btn-sm"
                          style={{ width: "100%" }}
                          onClick={() => void handleAutoCalibrateAll()}
                          title="Запазва избрания филтър, но настройва експозиция, сенки, светлини, Dehaze, острота и боке УНИКАЛНО за всяка отделна снимка"
                        >
                          <Sparkles size={14} />
                          Уникална Pro настройка за всяка ({items.length}) снимка
                        </button>
                        <button
                          id="btn-photo-apply-all"
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ width: "100%", fontSize: 11.5 }}
                          onClick={() => void handleApplySettingsToAll()}
                        >
                          <Wand2 size={13} />
                          Копирай 1:1 същите плъзгачи върху всички ({items.length})
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Selective Masking, Optical CAS/Dehaze & Fine Light Sliders */}
                  <div className="photo-inspector-section">
                    <div className="photo-inspector-heading">
                      <h3>
                        <Sliders size={14} />
                        Маски, Оптика & Светлина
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
                            updateActiveSettingsSlider((p) => ({ ...p, carPop: Number(e.target.value) }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
                        />
                      </div>

                      <div className="photo-slider-row">
                        <div className="photo-slider-label">
                          <span>CAS Pro Острота (Джанти & Емблеми)</span>
                          <strong>
                            {Math.round((activeItem.settings.sharpness ?? 0.56) * 100)}%
                          </strong>
                        </div>
                        <input
                          id="slider-cas-sharpness"
                          type="range"
                          min={0}
                          max={1}
                          step={0.02}
                          value={activeItem.settings.sharpness ?? 0.56}
                          onChange={(e) =>
                            updateActiveSettingsSlider((p) => ({
                              ...p,
                              sharpness: Number(e.target.value),
                            }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
                        />
                      </div>

                      <div className="photo-slider-row">
                        <div className="photo-slider-label">
                          <span>Dehaze / CPL Яснота</span>
                          <strong>
                            {Math.round((activeItem.settings.dehaze ?? 0.34) * 100)}%
                          </strong>
                        </div>
                        <input
                          id="slider-dehaze"
                          type="range"
                          min={0}
                          max={1}
                          step={0.02}
                          value={activeItem.settings.dehaze ?? 0.34}
                          onChange={(e) =>
                            updateActiveSettingsSlider((p) => ({ ...p, dehaze: Number(e.target.value) }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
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
                            updateActiveSettingsSlider((p) => ({
                              ...p,
                              bgSeparation: Number(e.target.value),
                            }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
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
                            updateActiveSettingsSlider((p) => ({
                              ...p,
                              skyDrama: Number(e.target.value),
                            }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
                        />
                      </div>

                      <div className="photo-slider-row">
                        <div className="photo-slider-label">
                          <span>Спасяване на сиво небе (Overcast)</span>
                          <strong>
                            {Math.round((activeItem.settings.overcastSkyRescue ?? 0.58) * 100)}%
                          </strong>
                        </div>
                        <input
                          id="slider-overcast-sky-rescue"
                          type="range"
                          min={0}
                          max={1}
                          step={0.02}
                          value={activeItem.settings.overcastSkyRescue ?? 0.58}
                          onChange={(e) =>
                            updateActiveSettingsSlider((p) => ({
                              ...p,
                              overcastSkyRescue: Number(e.target.value),
                            }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
                        />
                      </div>

                      <div className="photo-slider-row">
                        <div className="photo-slider-label">
                          <span>3D-LUT Успокояване на зеленината</span>
                          <strong>
                            {Math.round((activeItem.settings.foliageCalm ?? 0.68) * 100)}%
                          </strong>
                        </div>
                        <input
                          id="slider-foliage-calm"
                          type="range"
                          min={0}
                          max={1}
                          step={0.02}
                          value={activeItem.settings.foliageCalm ?? 0.68}
                          onChange={(e) =>
                            updateActiveSettingsSlider((p) => ({
                              ...p,
                              foliageCalm: Number(e.target.value),
                            }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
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
                            updateActiveSettingsSlider((p) => ({
                              ...p,
                              intensity: Number(e.target.value),
                            }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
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
                            updateActiveSettingsSlider((p) => ({
                              ...p,
                              exposureOffset: Number(e.target.value),
                            }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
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
                            updateActiveSettingsSlider((p) => ({
                              ...p,
                              shadowsOffset: Number(e.target.value),
                            }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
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
                            updateActiveSettingsSlider((p) => ({
                              ...p,
                              highlightsOffset: Number(e.target.value),
                            }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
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
                            updateActiveSettingsSlider((p) => ({
                              ...p,
                              temperatureOffset: Number(e.target.value),
                            }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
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
                            updateActiveSettingsSlider((p) => ({
                              ...p,
                              vibranceOffset: Number(e.target.value),
                            }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* TAB 3: FRAMING / CROP + IS AUTO LICENSE PLATE COVER + WATERMARK */}
              {inspectorTab === "framing" && (
                <>
                  {/* Aspect Ratio Crop & Horizon Straighten */}
                  <div className="photo-inspector-section">
                    <div className="photo-inspector-heading">
                      <h3>
                        <Crop size={14} />
                        Кадриране & Хоризонт
                      </h3>
                      <button
                        id="btn-photo-reset-framing"
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ padding: "3px 8px", fontSize: 11 }}
                        onClick={() =>
                          updateActiveExtras((prev) => ({
                            ...prev,
                            framing: createDefaultPhotoFraming(),
                          }))
                        }
                      >
                        <RotateCcw size={12} /> Нулирай
                      </button>
                    </div>

                    <div className="photo-aspect-grid">
                      {PHOTO_CROP_ASPECT_SPECS.map((sp) => (
                        <button
                          key={sp.id}
                          id={`btn-aspect-${sp.id.replace(":", "x")}`}
                          type="button"
                          className={`photo-aspect-btn ${
                            activeItem.extras.framing.aspectRatio === sp.id ? "active" : ""
                          }`}
                          onClick={() =>
                            updateActiveExtras((prev) => ({
                              ...prev,
                              framing: { ...prev.framing, aspectRatio: sp.id },
                            }))
                          }
                        >
                          <strong>{sp.labelBg}</strong>
                          <span>{sp.hintBg}</span>
                        </button>
                      ))}
                    </div>

                    <div className="photo-slider-stack" style={{ marginTop: 12 }}>
                      <div className="photo-slider-row">
                        <div className="photo-slider-label">
                          <span>Изправяне на хоризонта</span>
                          <strong>
                            {activeItem.extras.framing.rotationDeg >= 0 ? "+" : ""}
                            {activeItem.extras.framing.rotationDeg.toFixed(1)}°
                          </strong>
                        </div>
                        <input
                          id="slider-horizon-rotate"
                          type="range"
                          min={-8}
                          max={8}
                          step={0.2}
                          value={activeItem.extras.framing.rotationDeg}
                          onChange={(e) =>
                            updateActiveExtrasSlider((prev) => ({
                              ...prev,
                              framing: { ...prev.framing, rotationDeg: Number(e.target.value) },
                            }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
                        />
                      </div>

                      <div className="photo-slider-row">
                        <div className="photo-slider-label">
                          <span>Приближение (Crop Zoom)</span>
                          <strong>{Math.round(activeItem.extras.framing.zoom * 100)}%</strong>
                        </div>
                        <input
                          id="slider-crop-zoom"
                          type="range"
                          min={1}
                          max={1.45}
                          step={0.02}
                          value={activeItem.extras.framing.zoom}
                          onChange={(e) =>
                            updateActiveExtrasSlider((prev) => ({
                              ...prev,
                              framing: { ...prev.framing, zoom: Number(e.target.value) },
                            }))
                          }
                          onBlur={() => {
                            sliderGestureUndoCapturedRef.current = false;
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Dealership License Plate Privacy Cover */}
                  <div className="photo-inspector-section">
                    <div className="photo-inspector-heading">
                      <h3>
                        <Shield size={14} style={{ color: "var(--brand-crimson)" }} />
                        Табела IS AUTO (Номер)
                      </h3>
                      <label className="photo-checkbox-row">
                        <input
                          id="chk-plate-overlay-enabled"
                          type="checkbox"
                          checked={activeItem.extras.licensePlate.enabled}
                          onChange={(e) =>
                            updateActiveExtras((prev) => ({
                              ...prev,
                              licensePlate: { ...prev.licensePlate, enabled: e.target.checked },
                            }))
                          }
                        />
                        <span>Активна</span>
                      </label>
                    </div>

                    <button
                      id="btn-plate-ai-detect"
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ width: "100%", marginBottom: 10 }}
                      disabled={detectingPlate || activeItem.status !== "ready"}
                      onClick={() => void handleAutoDetectLicensePlate()}
                    >
                      {detectingPlate ? (
                        <>
                          <Loader2 size={14} className="spin" />
                          AI сканира бронята за номер...
                        </>
                      ) : (
                        <>
                          <ScanLine size={14} />
                          🔍 AI Авто-открий и покрий номера
                        </>
                      )}
                    </button>

                    {activeItem.extras.licensePlate.enabled && (
                      <div className="photo-slider-stack">
                        <p className="photo-hint-note" style={{ marginTop: 0 }}>
                          Съвет: Кликнете и плъзнете директно върху снимката, за да позиционирате
                          табелата точно върху бронята.
                        </p>

                        <div className="photo-brush-bar">
                          {(
                            [
                              { id: "is_auto_dark" as LicensePlateStyleId, label: "Черен Карбон" },
                              { id: "is_auto_white" as LicensePlateStyleId, label: "Бял Премиум" },
                              { id: "clean_blur" as LicensePlateStyleId, label: "Скрий Blur" },
                            ] as const
                          ).map((st) => (
                            <button
                              key={st.id}
                              id={`btn-plate-style-${st.id}`}
                              type="button"
                              className={
                                activeItem.extras.licensePlate.style === st.id ? "active" : ""
                              }
                              onClick={() =>
                                updateActiveExtras((prev) => ({
                                  ...prev,
                                  licensePlate: { ...prev.licensePlate, style: st.id },
                                }))
                              }
                            >
                              {st.label}
                            </button>
                          ))}
                        </div>

                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                          <input
                            id="input-plate-text"
                            type="text"
                            className="photo-text-input"
                            value={activeItem.extras.licensePlate.text}
                            placeholder="IS AUTO"
                            onChange={(e) =>
                              updateActiveExtras((prev) => ({
                                ...prev,
                                licensePlate: { ...prev.licensePlate, text: e.target.value },
                              }))
                            }
                          />
                          <input
                            id="input-plate-subtext"
                            type="text"
                            className="photo-text-input"
                            value={activeItem.extras.licensePlate.subtext}
                            placeholder="ВАРНА"
                            onChange={(e) =>
                              updateActiveExtras((prev) => ({
                                ...prev,
                                licensePlate: { ...prev.licensePlate, subtext: e.target.value },
                              }))
                            }
                          />
                        </div>

                        <div className="photo-slider-row">
                          <div className="photo-slider-label">
                            <span>Ширина на табелата</span>
                            <strong>
                              {Math.round(activeItem.extras.licensePlate.width * 100)}%
                            </strong>
                          </div>
                          <input
                            id="slider-plate-width"
                            type="range"
                            min={0.06}
                            max={0.38}
                            step={0.005}
                            value={activeItem.extras.licensePlate.width}
                            onChange={(e) =>
                              updateActiveExtrasSlider((prev) => ({
                                ...prev,
                                licensePlate: {
                                  ...prev.licensePlate,
                                  width: Number(e.target.value),
                                },
                              }))
                            }
                            onBlur={() => {
                              sliderGestureUndoCapturedRef.current = false;
                            }}
                          />
                        </div>

                        <div className="photo-slider-row">
                          <div className="photo-slider-label">
                            <span>Наклон (Завъртане)</span>
                            <strong>{activeItem.extras.licensePlate.rotationDeg.toFixed(0)}°</strong>
                          </div>
                          <input
                            id="slider-plate-rotation"
                            type="range"
                            min={-25}
                            max={25}
                            step={1}
                            value={activeItem.extras.licensePlate.rotationDeg}
                            onChange={(e) =>
                              updateActiveExtrasSlider((prev) => ({
                                ...prev,
                                licensePlate: {
                                  ...prev.licensePlate,
                                  rotationDeg: Number(e.target.value),
                                },
                              }))
                            }
                            onBlur={() => {
                              sliderGestureUndoCapturedRef.current = false;
                            }}
                          />
                        </div>

                        <div className="photo-slider-row">
                          <div className="photo-slider-label">
                            <span>3/4 Перспектива (Наклон броня)</span>
                            <strong>{activeItem.extras.licensePlate.skewXDeg.toFixed(0)}°</strong>
                          </div>
                          <input
                            id="slider-plate-skew"
                            type="range"
                            min={-32}
                            max={32}
                            step={1}
                            value={activeItem.extras.licensePlate.skewXDeg}
                            onChange={(e) =>
                              updateActiveExtrasSlider((prev) => ({
                                ...prev,
                                licensePlate: {
                                  ...prev.licensePlate,
                                  skewXDeg: Number(e.target.value),
                                },
                              }))
                            }
                            onBlur={() => {
                              sliderGestureUndoCapturedRef.current = false;
                            }}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Optional Dealership Corner Watermark Badge */}
                  <div className="photo-inspector-section">
                    <div className="photo-inspector-heading">
                      <h3>
                        <Sparkles size={14} />
                        Дилърски Емблем (Воден знак)
                      </h3>
                      <label className="photo-checkbox-row">
                        <input
                          id="chk-watermark-enabled"
                          type="checkbox"
                          checked={activeItem.extras.watermark.enabled}
                          onChange={(e) =>
                            updateActiveExtras((prev) => ({
                              ...prev,
                              watermark: { ...prev.watermark, enabled: e.target.checked },
                            }))
                          }
                        />
                        <span>Показвай</span>
                      </label>
                    </div>

                    {activeItem.extras.watermark.enabled && (
                      <div className="photo-slider-stack">
                        <div className="photo-aspect-grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
                          {(
                            [
                              { id: "top_left" as WatermarkPositionId, label: "Горе Ляво" },
                              { id: "top_right" as WatermarkPositionId, label: "Горе Дясно" },
                              { id: "bottom_left" as WatermarkPositionId, label: "Долу Ляво" },
                              { id: "bottom_right" as WatermarkPositionId, label: "Долу Дясно" },
                            ] as const
                          ).map((pos) => (
                            <button
                              key={pos.id}
                              id={`btn-wm-pos-${pos.id}`}
                              type="button"
                              className={`photo-aspect-btn ${
                                activeItem.extras.watermark.position === pos.id ? "active" : ""
                              }`}
                              onClick={() =>
                                updateActiveExtras((prev) => ({
                                  ...prev,
                                  watermark: { ...prev.watermark, position: pos.id },
                                }))
                              }
                            >
                              <strong>{pos.label}</strong>
                            </button>
                          ))}
                        </div>

                        <div className="photo-slider-row">
                          <div className="photo-slider-label">
                            <span>Прозрачност</span>
                            <strong>
                              {Math.round(activeItem.extras.watermark.opacity * 100)}%
                            </strong>
                          </div>
                          <input
                            id="slider-wm-opacity"
                            type="range"
                            min={0.25}
                            max={1}
                            step={0.05}
                            value={activeItem.extras.watermark.opacity}
                            onChange={(e) =>
                              updateActiveExtrasSlider((prev) => ({
                                ...prev,
                                watermark: { ...prev.watermark, opacity: Number(e.target.value) },
                              }))
                            }
                            onBlur={() => {
                              sliderGestureUndoCapturedRef.current = false;
                            }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
            </aside>
          )}
        </div>
      )}
    </div>
  );
};
