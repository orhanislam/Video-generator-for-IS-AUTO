import { estimateFramePairSimilarityMotion } from "../shared/pro-stabilizer.js";

export interface LiveSlowMoRenderResult {
  /** True when a valid interpolated frame was painted onto the overlay canvas. */
  painted: boolean;
  /** Exact interpolated source media time (seconds) corresponding to the painted frame. */
  visualMediaTimeSec: number;
  /** Normalized interpolation phase `[0..1]` between previous and current source frames. */
  alpha: number;
}

/**
 * Lightweight 60 FPS bidirectional motion-compensated Slow-Mo canvas smoother for real-time
 * browser previews (`FullTimelinePreviewPlayer` & `ClipTrimPlayer`).
 *
 * Native `<video playbackRate="0.35">` on a 30 FPS clip only updates the screen ~10.5 times/sec,
 * making Slow-Mo look choppy like low FPS. Whenever `playbackRate < 0.88`, this engine captures
 * consecutive decoded source frames (`prevCanvas`, `currCanvas`), estimates sub-pixel scene motion
 * on a tiny 96px luma probe (< 0.25 ms), and renders true 60 FPS bidirectional motion-warped
 * intermediate frames between `prev` and `curr` (`C0`-continuous across every frame boundary).
 */
export class LiveSlowMoCanvasSmoother {
  private readonly maxLongSide: number;
  private width = 0;
  private height = 0;

  private prevCanvas: HTMLCanvasElement | null = null;
  private prevCtx: CanvasRenderingContext2D | null = null;
  private currCanvas: HTMLCanvasElement | null = null;
  private currCtx: CanvasRenderingContext2D | null = null;

  private probeCanvas: HTMLCanvasElement | null = null;
  private probeCtx: CanvasRenderingContext2D | null = null;
  private prevLuma: Uint8Array | null = null;
  private currLuma: Uint8Array | null = null;
  private probeW = 0;
  private probeH = 0;

  private hasPrev = false;
  private hasCurr = false;
  private prevMediaTimeSec = -1;
  private currMediaTimeSec = -1;
  private lastCaptureWallMs = 0;
  private expectedIntervalMs = 66;
  private pairDx = 0;
  private pairDy = 0;

  constructor(maxLongSide = 720) {
    this.maxLongSide = Math.max(240, Math.min(1080, Math.round(maxLongSide)));
  }

  /** Clears buffered frames cleanly on clip cut, seek, pause, or speed switch back to >= 0.88x. */
  reset(): void {
    this.hasPrev = false;
    this.hasCurr = false;
    this.prevMediaTimeSec = -1;
    this.currMediaTimeSec = -1;
    this.lastCaptureWallMs = 0;
    this.pairDx = 0;
    this.pairDy = 0;
    this.prevLuma = null;
    this.currLuma = null;
  }

  /** Returns true once at least two consecutive source frames are buffered for smooth synthesis. */
  get isReady(): boolean {
    return this.hasPrev && this.hasCurr && this.width > 0 && this.height > 0;
  }

  private ensureBuffers(videoWidth: number, videoHeight: number): boolean {
    if (typeof document === "undefined" || videoWidth <= 0 || videoHeight <= 0) {
      return false;
    }
    const maxDim = Math.max(videoWidth, videoHeight);
    const scale = maxDim > this.maxLongSide ? this.maxLongSide / maxDim : 1;
    const targetW = Math.max(32, Math.round(videoWidth * scale));
    const targetH = Math.max(32, Math.round(videoHeight * scale));

    if (
      this.prevCanvas &&
      this.currCanvas &&
      this.width === targetW &&
      this.height === targetH
    ) {
      return true;
    }

    this.width = targetW;
    this.height = targetH;

    if (!this.prevCanvas) {
      this.prevCanvas = document.createElement("canvas");
    }
    this.prevCanvas.width = targetW;
    this.prevCanvas.height = targetH;
    this.prevCtx = this.prevCanvas.getContext("2d");

    if (!this.currCanvas) {
      this.currCanvas = document.createElement("canvas");
    }
    this.currCanvas.width = targetW;
    this.currCanvas.height = targetH;
    this.currCtx = this.currCanvas.getContext("2d");

    const probeLong = 96;
    const pScale = maxDim > probeLong ? probeLong / maxDim : 1;
    this.probeW = Math.max(40, Math.round(videoWidth * pScale));
    this.probeH = Math.max(40, Math.round(videoHeight * pScale));
    if (!this.probeCanvas) {
      this.probeCanvas = document.createElement("canvas");
    }
    this.probeCanvas.width = this.probeW;
    this.probeCanvas.height = this.probeH;
    this.probeCtx = this.probeCanvas.getContext("2d", { willReadFrequently: true });

    this.reset();
    return Boolean(this.prevCtx && this.currCtx);
  }

  private extractLumaFromCurr(): Uint8Array | null {
    if (!this.currCanvas || !this.probeCtx || this.probeW <= 0 || this.probeH <= 0) {
      return null;
    }
    try {
      this.probeCtx.drawImage(this.currCanvas, 0, 0, this.probeW, this.probeH);
      const data = this.probeCtx.getImageData(0, 0, this.probeW, this.probeH).data;
      const out = new Uint8Array(this.probeW * this.probeH);
      for (let i = 0, p = 0; p < out.length; i += 4, p++) {
        out[p] = (77 * data[i] + 150 * data[i + 1] + 29 * data[i + 2]) >> 8;
      }
      return out;
    } catch {
      return null;
    }
  }

  /**
   * Call whenever a new decoded video frame arrives (from `requestVideoFrameCallback` or when
   * `video.currentTime` advances). Deduplicates identical media timestamps automatically.
   */
  ingestVideoFrame(
    video: HTMLVideoElement,
    mediaTimeSec: number,
    playbackRate: number,
    nowMs: number = performance.now(),
  ): boolean {
    if (
      !video ||
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0 ||
      !Number.isFinite(mediaTimeSec)
    ) {
      return false;
    }

    // Deduplicate identical source frame callbacks
    if (this.hasCurr && Math.abs(mediaTimeSec - this.currMediaTimeSec) < 0.0025) {
      return false;
    }

    if (!this.ensureBuffers(video.videoWidth, video.videoHeight)) {
      return false;
    }
    if (!this.prevCanvas || !this.prevCtx || !this.currCanvas || !this.currCtx) {
      return false;
    }

    const dtSrc = this.hasCurr ? mediaTimeSec - this.currMediaTimeSec : 0;
    // Detect seek, loop, cut, or large stall (> 260ms jump in source time) and restart cleanly
    if (this.hasCurr && (dtSrc < -0.002 || dtSrc > 0.26)) {
      this.reset();
    }

    const hadCurrBefore = this.hasCurr;
    if (hadCurrBefore) {
      // Shift previous currCanvas -> prevCanvas (zero allocation)
      this.prevCtx.clearRect(0, 0, this.width, this.height);
      this.prevCtx.drawImage(this.currCanvas, 0, 0, this.width, this.height);
      this.prevMediaTimeSec = this.currMediaTimeSec;
      this.prevLuma = this.currLuma;
      this.hasPrev = true;
    }

    try {
      this.currCtx.clearRect(0, 0, this.width, this.height);
      this.currCtx.drawImage(video, 0, 0, this.width, this.height);
    } catch {
      return false;
    }

    this.currMediaTimeSec = mediaTimeSec;
    this.hasCurr = true;
    this.currLuma = this.extractLumaFromCurr();
    this.lastCaptureWallMs = nowMs;

    if (this.hasPrev && this.prevMediaTimeSec >= 0) {
      const rate = Math.max(0.15, Math.min(1.0, Number.isFinite(playbackRate) ? playbackRate : 0.5));
      const srcDeltaSec = Math.max(0.012, Math.min(0.12, mediaTimeSec - this.prevMediaTimeSec));
      const measuredIntervalMs = Math.max(24, Math.min(220, (srcDeltaSec / rate) * 1000));
      this.expectedIntervalMs =
        hadCurrBefore && this.expectedIntervalMs > 0
          ? this.expectedIntervalMs * 0.55 + measuredIntervalMs * 0.45
          : measuredIntervalMs;

      this.pairDx = 0;
      this.pairDy = 0;
      if (this.prevLuma && this.currLuma) {
        const est = estimateFramePairSimilarityMotion(
          this.prevLuma,
          this.currLuma,
          this.probeW,
          this.probeH,
          { maxSearchPx: 10, patchHalf: 4 },
        );
        if (est.confidence >= 0.35 && est.inlierCount >= 6) {
          const maxShiftX = this.width * 0.042;
          const maxShiftY = this.height * 0.042;
          this.pairDx = Math.max(
            -maxShiftX,
            Math.min(maxShiftX, (est.dx / this.probeW) * this.width),
          );
          this.pairDy = Math.max(
            -maxShiftY,
            Math.min(maxShiftY, (est.dy / this.probeH) * this.height),
          );
        }
      }
    }

    return true;
  }

  /**
   * Paints the motion-compensated interpolated frame at `nowMs` onto `overlayCanvas`.
   * Syncs `overlayCanvas.width/height` to the source buffer aspect ratio so CSS
   * `object-fit: cover` and `object-position` match the underlying `<video>` pixel-for-pixel.
   */
  renderAt(
    overlayCanvas: HTMLCanvasElement,
    nowMs: number = performance.now(),
  ): LiveSlowMoRenderResult {
    if (!this.isReady || !this.prevCanvas || !this.currCanvas) {
      return {
        painted: false,
        visualMediaTimeSec: this.currMediaTimeSec,
        alpha: 1,
      };
    }

    if (overlayCanvas.width !== this.width || overlayCanvas.height !== this.height) {
      overlayCanvas.width = this.width;
      overlayCanvas.height = this.height;
    }
    const ctx = overlayCanvas.getContext("2d");
    if (!ctx) {
      return {
        painted: false,
        visualMediaTimeSec: this.currMediaTimeSec,
        alpha: 1,
      };
    }

    const elapsedMs = Math.max(0, nowMs - this.lastCaptureWallMs);
    const rawAlpha = Math.max(0, Math.min(1, elapsedMs / Math.max(20, this.expectedIntervalMs)));
    const visualMediaTimeSec =
      this.prevMediaTimeSec + rawAlpha * Math.max(0, this.currMediaTimeSec - this.prevMediaTimeSec);

    const hasFlow = Math.abs(this.pairDx) > 0.35 || Math.abs(this.pairDy) > 0.35;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, this.width, this.height);

    if (hasFlow && rawAlpha > 0.015 && rawAlpha < 0.985) {
      const shiftAX = rawAlpha * this.pairDx;
      const shiftAY = rawAlpha * this.pairDy;
      const shiftBX = -(1 - rawAlpha) * this.pairDx;
      const shiftBY = -(1 - rawAlpha) * this.pairDy;
      const maxX = Math.max(Math.abs(shiftAX), Math.abs(shiftBX));
      const maxY = Math.max(Math.abs(shiftAY), Math.abs(shiftBY));
      const padScale =
        1 + Math.max(maxX / Math.max(1, this.width), maxY / Math.max(1, this.height)) * 2.05;
      const hw = this.width * 0.5;
      const hh = this.height * 0.5;

      ctx.translate(hw, hh);
      ctx.scale(padScale, padScale);
      ctx.globalAlpha = 1;
      ctx.drawImage(this.prevCanvas, -hw + shiftAX, -hh + shiftAY, this.width, this.height);
      ctx.globalAlpha = rawAlpha;
      ctx.drawImage(this.currCanvas, -hw + shiftBX, -hh + shiftBY, this.width, this.height);
    } else if (rawAlpha <= 0.015) {
      ctx.globalAlpha = 1;
      ctx.drawImage(this.prevCanvas, 0, 0, this.width, this.height);
    } else if (rawAlpha >= 0.985) {
      ctx.globalAlpha = 1;
      ctx.drawImage(this.currCanvas, 0, 0, this.width, this.height);
    } else {
      const smoothAlpha = rawAlpha * rawAlpha * (3 - 2 * rawAlpha);
      ctx.globalAlpha = 1;
      ctx.drawImage(this.prevCanvas, 0, 0, this.width, this.height);
      ctx.globalAlpha = smoothAlpha;
      ctx.drawImage(this.currCanvas, 0, 0, this.width, this.height);
    }

    ctx.restore();
    return {
      painted: true,
      visualMediaTimeSec,
      alpha: rawAlpha,
    };
  }

  /** Releases all offscreen backing stores cleanly on unmount (iOS Safari RAM safeguard). */
  dispose(): void {
    this.reset();
    for (const c of [this.prevCanvas, this.currCanvas, this.probeCanvas]) {
      if (c) {
        c.width = 1;
        c.height = 1;
      }
    }
    this.prevCanvas = null;
    this.prevCtx = null;
    this.currCanvas = null;
    this.currCtx = null;
    this.probeCanvas = null;
    this.probeCtx = null;
    this.width = 0;
    this.height = 0;
  }
}
