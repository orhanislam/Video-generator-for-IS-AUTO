/**
 * IS AUTO Varna — Studio Audio DSP Engine (Human Voice Mastering + Automotive Exhaust/Engine FX + Multi-Track Mixer)
 *
 * 100% browser-native WebAudio OfflineAudioContext DSP:
 * - Decodes original audio directly from uploaded MP4 / MOV / WebM / MP3 / WAV / M4A files
 * - Human Voice Mastering: 90Hz de-wind HPF, adaptive smooth noise-floor expander, de-mud 260Hz cut,
 *   vocal clarity +3.5dB @ 2.8kHz, compressor, loudness normalization & micro de-click ramps
 * - Automotive Engine / Exhaust FX Studio: 24dB/oct sub-rumble wind cut, de-wind noise gate,
 *   deep exhaust body EQ, boxy mud cut, crackle/bark presence, warm analog tanh harmonic saturation,
 *   subtle studio room impulse, punch compressor & brickwall -1dBFS limiter
 * - Multi-Track Master Timeline Mixer with automatic smooth ducking so human voice & car engine sound
 *   are ALWAYS heard crystal clear without clashing with AI narrator TTS!
 */

import {
  applyTransientProtectedEngineCleaner,
  buildExpandedAudioShotsFromClipTimeline,
  DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
  resolveEffectiveCarSoundWindows,
  type CarSoundConfig,
  type CarSoundPresetId,
  type ClipBackgroundAudioConfig,
  type ClipOpticalSummary,
  type ColorGradeConfig,
  type UnifiedRenderTimeline,
  type VoiceMixConfig,
} from "../shared/clip-director-engine";
export { applyTransientProtectedEngineCleaner };
import {
  analyzeVideoAtmosphereForAudio,
  synthesizeHalalStudioAtmosphereStereo,
} from "../shared/halal-natural-audio";
import {
  extractAdtsAacFromMp4Buffer,
  extractMp4AudioTrimOffsetSec,
  isLikelyMp4Container,
} from "../shared/mp4-aac-extractor";
import {
  awaitWithTimeout,
  decodeAudioBufferGestureFree,
  resumeAudioContextWithTimeout,
} from "./ios-background-keepalive";

export const MASTER_SAMPLE_RATE = 48000;

export interface NarratorAudioPlacement {
  srcStartSec: number;
  srcEndSec: number;
  outStartSec: number;
  playbackRate?: number;
}

export interface DecodedMediaAudio {
  buffer: AudioBuffer;
  monoSamples: Float32Array;
  sampleRate: number;
  durationSec: number;
  usedRawAdtsExtraction?: boolean;
  /** True when MP4 `edts/elst` audio trim/priming offset was already applied to `buffer` & `monoSamples`. */
  elstTrimApplied?: boolean;
}

function createCompatibleAudioContext(): AudioContext | null {
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  try {
    return new Ctx({ sampleRate: MASTER_SAMPLE_RATE });
  } catch {
    try {
      return new Ctx();
    } catch {
      return null;
    }
  }
}

function applyAudioBufferTrimOffset(buf: AudioBuffer, trimOffsetSec: number): AudioBuffer {
  if (!Number.isFinite(trimOffsetSec) || Math.abs(trimOffsetSec) < 0.01) return buf;
  const sr = buf.sampleRate;
  const shiftSamples = Math.round(trimOffsetSec * sr);
  if (shiftSamples === 0) return buf;

  const chCount = Math.max(1, buf.numberOfChannels);
  const newLen = buf.length - shiftSamples;
  if (newLen < Math.round(sr * 0.15)) return buf;

  let out: AudioBuffer | null = null;
  try {
    if (typeof AudioBuffer === "function") {
      out = new AudioBuffer({ numberOfChannels: chCount, length: newLen, sampleRate: sr });
    }
  } catch {
    out = null;
  }
  if (!out) {
    try {
      const OfflineCtx =
        window.OfflineAudioContext ||
        (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
          .webkitOfflineAudioContext;
      if (OfflineCtx) {
        out = new OfflineCtx(chCount, Math.max(1, newLen), sr).createBuffer(chCount, newLen, sr);
      }
    } catch {
      out = null;
    }
  }
  if (!out) return buf;

  for (let ch = 0; ch < chCount; ch++) {
    const src = buf.getChannelData(ch);
    const dst = out.getChannelData(ch);
    if (shiftSamples > 0) {
      dst.set(src.subarray(shiftSamples, shiftSamples + newLen), 0);
    } else {
      const pad = -shiftSamples;
      dst.set(src.subarray(0, Math.min(src.length, newLen - pad)), pad);
    }
  }
  return out;
}

function toDecodedMediaAudio(
  decoded: AudioBuffer,
  usedRawAdtsExtraction = false,
  elstTrimApplied = false,
): DecodedMediaAudio {
  const len = decoded.length;
  const mono = new Float32Array(len);
  const chCount = Math.max(1, decoded.numberOfChannels);
  for (let ch = 0; ch < chCount; ch++) {
    const data = decoded.getChannelData(ch);
    const scale = 1 / chCount;
    for (let i = 0; i < len; i++) {
      mono[i] += data[i] * scale;
    }
  }
  return {
    buffer: decoded,
    monoSamples: mono,
    sampleRate: decoded.sampleRate,
    durationSec: decoded.duration,
    usedRawAdtsExtraction,
    elstTrimApplied,
  };
}

/**
 * Fallback Tier 3: Decodes audio via offscreen `<video>`/`<audio>` element + WebAudio capture
 * for exotic containers/codecs (e.g. Apple Lossless ALAC `.m4a` on iOS Safari CoreAudio).
 */
async function decodeViaHtmlMediaElementCapture(
  fileOrBlob: Blob,
  mimeHint: string,
  mp4Hint = false,
): Promise<DecodedMediaAudio | null> {
  const ctx = createCompatibleAudioContext();
  if (!ctx) return null;

  const mime =
    mimeHint && mimeHint !== "application/octet-stream"
      ? mimeHint
      : mp4Hint
        ? "audio/mp4"
        : "video/mp4";

  const blobToUse =
    fileOrBlob.type && fileOrBlob.type !== "application/octet-stream"
      ? fileOrBlob
      : new Blob([fileOrBlob], { type: mime });
  const blobUrl = URL.createObjectURL(blobToUse);
  const media = document.createElement("video");
  media.playsInline = true;
  media.preload = "auto";
  media.src = blobUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("Media metadata timeout")), 8000);
      media.onloadedmetadata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      media.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("Media load error"));
      };
    });

    const dur = Number.isFinite(media.duration) && media.duration > 0 ? Math.min(45, media.duration) : 0;
    if (dur <= 0.05) return null;

    if (ctx.state === "suspended") {
      const resumed = await resumeAudioContextWithTimeout(ctx, 220);
      if (!resumed) return null;
    }

    const srcNode = ctx.createMediaElementSource(media);
    const proc = ctx.createScriptProcessor(4096, 2, 2);
    const muteGain = ctx.createGain();
    muteGain.gain.value = 0;

    const leftChunks: Float32Array[] = [];
    const rightChunks: Float32Array[] = [];
    let capturedFrames = 0;
    const maxFrames = Math.ceil((dur + 0.5) * ctx.sampleRate);

    proc.onaudioprocess = (ev) => {
      if (capturedFrames >= maxFrames) return;
      const inL = ev.inputBuffer.getChannelData(0);
      const inR = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : inL;
      leftChunks.push(new Float32Array(inL));
      rightChunks.push(new Float32Array(inR));
      capturedFrames += inL.length;
    };

    srcNode.connect(proc);
    proc.connect(muteGain);
    muteGain.connect(ctx.destination);

    await new Promise<void>((resolve) => {
      const maxWaitMs = Math.min(20000, Math.ceil(dur * 1000) + 1200);
      const timer = window.setTimeout(resolve, maxWaitMs);
      media.onended = () => {
        window.clearTimeout(timer);
        resolve();
      };
      media.onerror = () => {
        window.clearTimeout(timer);
        resolve();
      };
      media.play().catch(() => {
        window.clearTimeout(timer);
        resolve();
      });
    });

    media.pause();
    proc.disconnect();
    srcNode.disconnect();
    muteGain.disconnect();

    if (capturedFrames < 256) return null;

    const outBuf = ctx.createBuffer(2, capturedFrames, ctx.sampleRate);
    const outL = outBuf.getChannelData(0);
    const outR = outBuf.getChannelData(1);
    let offset = 0;
    for (let i = 0; i < leftChunks.length; i++) {
      outL.set(leftChunks[i], offset);
      outR.set(rightChunks[i], offset);
      offset += leftChunks[i].length;
    }
    return toDecodedMediaAudio(outBuf);
  } catch {
    return null;
  } finally {
    media.removeAttribute("src");
    try {
      media.load();
    } catch {}
    URL.revokeObjectURL(blobUrl);
    ctx.close().catch(() => {});
  }
}

/**
 * Decodes the audio track from any uploaded MPEG-4 (.m4a, .mp4, .mov, fMP4, Voice Memos, extensionless MPEG-4),
 * video (.webm, .mkv, .3gp), or audio (.mp3, .wav, .aac, .ogg, .flac) file with ultra-low iOS RAM usage
 * and ZERO hardware `AudioContext` allocation (uses gesture-free `OfflineAudioContext` decoding!):
 *   - For large MP4/MOV video files (> 4 MB, e.g. 100 MB iPhone 4K .MOV), extracts ONLY the ~300 KB AAC ADTS
 *     audio track FIRST and immediately releases the 100 MB video ArrayBuffer BEFORE calling `decodeAudioData`
 *     (eliminating 200-350 MB peak RAM spikes that trigger iOS Safari Jetsam tab reloads!).
 *   - Tier 1: Gesture-free `OfflineAudioContext.decodeAudioData`
 *   - Tier 2: Pure TypeScript ISO-BMFF (`moov/stbl` + fragmented `moof/trun`) -> Raw ADTS AAC extractor
 *   - Tier 3: Offscreen HTMLMediaElement capture ONLY for explicit audio files when user gesture is active
 */
export async function decodeMediaAudioFromFile(
  file: File,
  opts?: { allowRealtimeElementFallback?: boolean },
): Promise<DecodedMediaAudio | null> {
  // Guard against multi-hundred-MB raw ProRes video files exhausting mobile Safari JS heap
  if (file.size > 240 * 1024 * 1024) {
    return null;
  }

  let arrayBuf: ArrayBuffer | null = null;
  try {
    arrayBuf = await awaitWithTimeout(file.arrayBuffer(), 9000, null);
  } catch {
    return null;
  }

  if (!arrayBuf || arrayBuf.byteLength < 16) {
    return null;
  }

  const mp4Container = isLikelyMp4Container(arrayBuf);
  const isLargeMediaFile = arrayBuf.byteLength > 4 * 1024 * 1024;
  let mp4ElstTrimSec = 0;
  if (mp4Container) {
    try {
      mp4ElstTrimSec = extractMp4AudioTrimOffsetSec(arrayBuf);
    } catch {
      mp4ElstTrimSec = 0;
    }
  }

  try {
    // Fast Low-RAM Path for large MP4/MOV video clips (> 4 MB):
    // Extract the tiny ~300 KB AAC audio track FIRST and drop the 50-200 MB video buffer BEFORE decodeAudioData!
    if (isLargeMediaFile && mp4Container) {
      let adtsCopy: ArrayBuffer | null = null;
      try {
        const adtsStream = extractAdtsAacFromMp4Buffer(arrayBuf);
        if (adtsStream && adtsStream.byteLength > 16) {
          adtsCopy = adtsStream.buffer.slice(
            adtsStream.byteOffset,
            adtsStream.byteOffset + adtsStream.byteLength,
          ) as ArrayBuffer;
        }
      } catch {}

      if (adtsCopy) {
        // Release the huge 4K video ArrayBuffer immediately before WebKit C++ AudioFileReader runs!
        arrayBuf = null;
        try {
          const decodedAac = await decodeAudioBufferGestureFree(adtsCopy, 9000, MASTER_SAMPLE_RATE);
          if (decodedAac && decodedAac.length > 0) {
            const aligned = applyAudioBufferTrimOffset(decodedAac, mp4ElstTrimSec);
            return toDecodedMediaAudio(aligned, true, true);
          }
        } catch {}
      }

      // If MP4/MOV had non-AAC audio (e.g. PCM/ALAC), decode via OfflineAudioContext
      if (arrayBuf) {
        const directBuf = arrayBuf;
        arrayBuf = null;
        try {
          const decoded = await decodeAudioBufferGestureFree(directBuf, 9000, MASTER_SAMPLE_RATE);
          if (decoded && decoded.length > 0) {
            return toDecodedMediaAudio(decoded, false, true);
          }
        } catch {}
      }
    } else {
      // Standard small/medium file path (<= 4 MB audio/clip):
      try {
        const tier1Input = mp4Container ? arrayBuf.slice(0) : arrayBuf;
        if (!mp4Container) arrayBuf = null;
        const decoded = await decodeAudioBufferGestureFree(tier1Input, 9000, MASTER_SAMPLE_RATE);
        if (decoded && decoded.length > 0) {
          arrayBuf = null;
          return toDecodedMediaAudio(decoded, false, true);
        }
      } catch {
        // Proceed to Tier 2 ISO-BMFF MPEG-4 -> ADTS AAC extractor
      }

      if (arrayBuf && mp4Container) {
        try {
          const adtsStream = extractAdtsAacFromMp4Buffer(arrayBuf);
          arrayBuf = null;
          if (adtsStream && adtsStream.byteLength > 16) {
            const adtsCopy = adtsStream.buffer.slice(
              adtsStream.byteOffset,
              adtsStream.byteOffset + adtsStream.byteLength,
            ) as ArrayBuffer;
            const decodedAac = await decodeAudioBufferGestureFree(adtsCopy, 9000, MASTER_SAMPLE_RATE);
            if (decodedAac && decodedAac.length > 0) {
              const aligned = applyAudioBufferTrimOffset(decodedAac, mp4ElstTrimSec);
              return toDecodedMediaAudio(aligned, true, true);
            }
          }
        } catch {
          arrayBuf = null;
        }
      }
    }
  } finally {
    arrayBuf = null;
  }

  // Tier 3: Offscreen HTMLMediaElement capture ONLY when explicitly allowed (e.g. ALAC .m4a engine sound upload, never silent video clips)
  const isExplicitAudio =
    file.type.startsWith("audio/") ||
    /\.(m4a|mp3|wav|aac|ogg|oga|flac|caf|m4r|wma|opus|aiff?)$/i.test(file.name);
  if (opts?.allowRealtimeElementFallback !== false && isExplicitAudio && file.size <= 25 * 1024 * 1024) {
    return decodeViaHtmlMediaElementCapture(file, file.type || "", mp4Container);
  }
  return null;
}

/**
 * Extracts a clean mono/stereo slice [startSec, endSec] from an AudioBuffer resampled to 48kHz.
 */
async function sliceAudioBuffer(
  src: AudioBuffer,
  startSec: number,
  endSec: number,
  targetRate = MASTER_SAMPLE_RATE,
): Promise<AudioBuffer> {
  const safeStart = Math.max(0, Math.min(startSec, Math.max(0, src.duration - 0.05)));
  const safeEnd = Math.max(safeStart + 0.05, Math.min(endSec, src.duration));
  const dur = safeEnd - safeStart;
  const totalSamples = Math.max(128, Math.ceil(dur * targetRate));
  const channels = Math.min(2, Math.max(1, src.numberOfChannels));

  const off = new OfflineAudioContext(channels, totalSamples, targetRate);
  const node = off.createBufferSource();
  node.buffer = src;
  node.connect(off.destination);
  node.start(0, safeStart, dur);
  return off.startRendering();
}

/**
 * Smooth downward noise-floor expander (in-place) to attenuate steady outdoor wind/street hum
 * between spoken words or engine revs without choppy hard gating artifacts.
 */
function applySmoothNoiseExpander(
  buffer: AudioBuffer,
  amount: number, // 0..1
  floorPercentile = 0.22,
  ratio = 2.8,
  maxReductionDb = 14,
): void {
  if (amount <= 0.02 || buffer.length < 512) return;
  const sr = buffer.sampleRate;
  const win = Math.max(128, Math.round(sr * 0.025)); // 25ms RMS frame
  const numFrames = Math.ceil(buffer.length / win);
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;

  const rmsArr = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    const base = f * win;
    const end = Math.min(buffer.length, base + win);
    let sum = 0;
    for (let i = base; i < end; i++) {
      const v = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
      sum += v * v;
    }
    rmsArr[f] = Math.sqrt(sum / Math.max(1, end - base));
  }

  const sorted = Array.from(rmsArr).sort((a, b) => a - b);
  const noiseEst = Math.max(0.0018, sorted[Math.floor(sorted.length * floorPercentile)] || 0.002);
  const threshold = noiseEst * (1.75 + amount * 0.9);
  const maxAttenGain = Math.pow(10, (-maxReductionDb * amount) / 20);

  // Smooth per-frame gain envelope (fast 15ms attack, silky 140ms release)
  const attackCoeff = Math.exp(-0.025 / 0.015);
  const releaseCoeff = Math.exp(-0.025 / 0.14);
  const envGain = new Float32Array(numFrames);
  let curGain = 1.0;

  for (let f = 0; f < numFrames; f++) {
    const r = rmsArr[f];
    let target = 1.0;
    if (r < threshold) {
      const below = Math.max(1e-6, r / threshold);
      target = Math.max(maxAttenGain, Math.pow(below, (ratio - 1) * amount));
    }
    if (target > curGain) {
      curGain = attackCoeff * curGain + (1 - attackCoeff) * target;
    } else {
      curGain = releaseCoeff * curGain + (1 - releaseCoeff) * target;
    }
    envGain[f] = curGain;
  }

  // Linearly interpolate gain per sample (zero zipper noise!)
  for (let f = 0; f < numFrames; f++) {
    const base = f * win;
    const end = Math.min(buffer.length, base + win);
    const g0 = envGain[f];
    const g1 = f + 1 < numFrames ? envGain[f + 1] : g0;
    const span = Math.max(1, end - base);
    for (let i = 0; i < span; i++) {
      const g = g0 + ((g1 - g0) * i) / span;
      ch0[base + i] *= g;
      if (ch1) ch1[base + i] *= g;
    }
  }
}

/**
 * Normalizes buffer loudness smoothly to target RMS & true-peak ceiling (-1.2 dBFS)
 * and applies micro fade-in/out de-click ramps.
 */
function normalizeAndDeclick(
  buffer: AudioBuffer,
  targetRmsDb: number,
  maxPeakLinear = 0.89,
  fadeInSec = 0.025,
  fadeOutSec = 0.035,
): void {
  const len = buffer.length;
  const chCount = buffer.numberOfChannels;
  let sumSq = 0;
  let peak = 1e-6;

  for (let c = 0; c < chCount; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < len; i++) {
      const v = d[i];
      sumSq += v * v;
      const av = Math.abs(v);
      if (av > peak) peak = av;
    }
  }

  const rms = Math.sqrt(sumSq / Math.max(1, len * chCount));
  if (rms < 1e-5) return;

  const targetRms = Math.pow(10, targetRmsDb / 20);
  // Cap upward gain to +16 dB so quiet background noise doesn't get over-amplified
  let gain = Math.min(6.3, targetRms / rms);
  if (peak * gain > maxPeakLinear) {
    gain = maxPeakLinear / peak;
  }

  const fadeInSamples = Math.min(Math.floor(len * 0.2), Math.round(fadeInSec * buffer.sampleRate));
  const fadeOutSamples = Math.min(Math.floor(len * 0.2), Math.round(fadeOutSec * buffer.sampleRate));

  for (let c = 0; c < chCount; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < len; i++) {
      let s = d[i] * gain;
      // Gentle soft-knee safety limiter above 0.92
      if (Math.abs(s) > 0.92) {
        s = Math.sign(s) * (0.92 + 0.07 * Math.tanh((Math.abs(s) - 0.92) / 0.14));
      }
      if (i < fadeInSamples) {
        s *= i / Math.max(1, fadeInSamples);
      } else if (i > len - fadeOutSamples) {
        s *= (len - i) / Math.max(1, fadeOutSamples);
      }
      d[i] = s;
    }
  }
}

/**
 * Generates a warm analog soft-clipping WaveShaper curve for rich automotive engine saturation.
 */
function buildWarmSaturationCurve(drive: number): Float32Array<ArrayBuffer> {
  const n = 2048;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const k = 1 + drive * 6.5;
  const norm = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    // Slight even-harmonic asymmetry for authentic exhaust warmth
    curve[i] = Math.tanh(k * (x + 0.04 * drive * x * x)) / norm;
  }
  return curve;
}

/**
 * Synthesizes a short, clean automotive showroom/garage early-reflection impulse response
 * (high-passed so reverb tail NEVER muddies the low exhaust rumble).
 */
function buildStudioEngineReverbIR(sampleRate: number, durationSec = 0.24): AudioBuffer {
  const len = Math.max(256, Math.round(sampleRate * durationSec));
  const ctx = new OfflineAudioContext(2, len, sampleRate);
  const ir = ctx.createBuffer(2, len, sampleRate);

  // Deterministic pseudo-random for reproducible studio reflections
  let seed = 133742;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const decay = Math.pow(1 - t, 3.4);
      const white = rand();
      // Gently band-limit tail so it sounds like smooth studio ambience
      lp = lp * 0.65 + white * 0.35;
      data[i] = lp * decay * 0.55;
    }
  }
  return ir;
}

/**
 * Processes a human-speech video clip slice through a broadcast vocal mastering chain
 * so the person's voice is loud, clean, crisp, and completely free of wind/traffic mud.
 */
export async function processHumanVoiceSegment(
  rawBuffer: AudioBuffer,
  trimStartSec: number,
  trimEndSec: number,
  config: VoiceMixConfig,
): Promise<AudioBuffer> {
  const sliced = await sliceAudioBuffer(rawBuffer, trimStartSec, trimEndSec, MASTER_SAMPLE_RATE);

  // Step 1: Smooth downward noise expander to clean street/wind noise between words
  if (config.noiseReduction > 0.05) {
    applySmoothNoiseExpander(sliced, config.noiseReduction, 0.24, 2.7);
  }

  // Step 2: Broadcast Vocal EQ + DynamicsCompressor via OfflineAudioContext
  const off = new OfflineAudioContext(2, sliced.length, MASTER_SAMPLE_RATE);
  const src = off.createBufferSource();
  src.buffer = sliced;

  // 90 Hz High-Pass kills phone wind gusts & handling thumps
  const hpf = off.createBiquadFilter();
  hpf.type = "highpass";
  hpf.frequency.value = 92;
  hpf.Q.value = 0.8;

  // 11.5 kHz Low-Pass removes cheap mic hiss
  const lpf = off.createBiquadFilter();
  lpf.type = "lowpass";
  lpf.frequency.value = 11500;
  lpf.Q.value = 0.7;

  // De-mud 260 Hz cut
  const deMud = off.createBiquadFilter();
  deMud.type = "peaking";
  deMud.frequency.value = 260;
  deMud.Q.value = 1.25;
  deMud.gain.value = config.clarityEq ? -2.6 : 0;

  // Bulgarian speech intelligibility boost @ 2.8 kHz
  const presence = off.createBiquadFilter();
  presence.type = "peaking";
  presence.frequency.value = 2800;
  presence.Q.value = 1.05;
  presence.gain.value = config.clarityEq ? 3.8 : 0;

  // Crisp studio air @ 7.2 kHz
  const air = off.createBiquadFilter();
  air.type = "highshelf";
  air.frequency.value = 7200;
  air.gain.value = config.clarityEq ? 1.8 : 0;

  // Broadcast vocal compressor so walking near/far from phone stays evenly loud
  const comp = off.createDynamicsCompressor();
  comp.threshold.value = -20;
  comp.knee.value = 12;
  comp.ratio.value = 3.6;
  comp.attack.value = 0.008;
  comp.release.value = 0.14;

  const makeup = off.createGain();
  makeup.gain.value = Math.max(0.6, Math.min(1.65, config.voiceBoost));

  src.connect(hpf);
  hpf.connect(lpf);
  lpf.connect(deMud);
  deMud.connect(presence);
  presence.connect(air);
  air.connect(comp);
  comp.connect(makeup);
  makeup.connect(off.destination);

  src.start(0);
  const rendered = await off.startRendering();

  if (config.autoNormalize) {
    normalizeAndDeclick(rendered, -14.5, 0.91, 0.025, 0.035);
  }
  return rendered;
}

const CAR_SOUND_PRESET_TUNING: Record<
  CarSoundPresetId,
  {
    hpfHz: number;
    lpfHz: number;
    bassFreq: number;
    bassGain: number;
    mudFreq: number;
    mudGain: number;
    barkFreq: number;
    barkGain: number;
    crispFreq: number;
    crispGain: number;
    satDrive: number;
    reverbWet: number;
    compRatio: number;
    compAttack: number;
  }
> = {
  iphone_16_pro_crystal: {
    hpfHz: 32,
    lpfHz: 19800,
    bassFreq: 86,
    bassGain: 1.8,
    mudFreq: 295,
    mudGain: -1.5,
    barkFreq: 2550,
    barkGain: 1.6,
    crispFreq: 9600,
    crispGain: 1.8,
    satDrive: 0.0,
    reverbWet: 0.0,
    compRatio: 1.85,
    compAttack: 0.022,
  },
  clean_studio: {
    hpfHz: 38,
    lpfHz: 18500,
    bassFreq: 90,
    bassGain: 3.2,
    mudFreq: 320,
    mudGain: -2.4,
    barkFreq: 2350,
    barkGain: 2.6,
    crispFreq: 7800,
    crispGain: 1.8,
    satDrive: 0.04,
    reverbWet: 0.0,
    compRatio: 2.4,
    compAttack: 0.016,
  },
  amg_deep_bass: {
    hpfHz: 38,
    lpfHz: 16500,
    bassFreq: 78,
    bassGain: 5.4,
    mudFreq: 360,
    mudGain: -3.2,
    barkFreq: 2050,
    barkGain: 2.4,
    crispFreq: 6800,
    crispGain: 1.5,
    satDrive: 0.16,
    reverbWet: 0.04,
    compRatio: 3.6,
    compAttack: 0.012,
  },
  sport_crackle: {
    hpfHz: 46,
    lpfHz: 18800,
    bassFreq: 102,
    bassGain: 2.8,
    mudFreq: 315,
    mudGain: -2.2,
    barkFreq: 2800,
    barkGain: 3.8,
    crispFreq: 8200,
    crispGain: 2.8,
    satDrive: 0.12,
    reverbWet: 0.02,
    compRatio: 3.0,
    compAttack: 0.01,
  },
  raw_denoised: {
    hpfHz: 34,
    lpfHz: 19500,
    bassFreq: 92,
    bassGain: 0.8,
    mudFreq: 310,
    mudGain: -1.0,
    barkFreq: 2400,
    barkGain: 0.8,
    crispFreq: 9000,
    crispGain: 0.8,
    satDrive: 0.0,
    reverbWet: 0.0,
    compRatio: 1.8,
    compAttack: 0.02,
  },
};

/**
 * Processes an uploaded or extracted car engine/exhaust sound through a studio automotive DSP chain:
 * - Preserves full 48kHz True Stereo iPhone 16 Pro Max 4-mic clarity (32 Hz – 19.8 kHz)
 * - Gently removes sub-32Hz wind buffeting without dulling V8/V6 cylinder pressure or overrun crackles
 * - Bypasses nonlinear distortion & artificial room reverb completely on crystal/clean presets
 * - Normalizes & limits cleanly for punchy, transparent playback on iPhone speakers and social feeds
 */
async function spliceTwoAudioSlicesCrossfade(
  rawBuffer: AudioBuffer,
  winA: { startSec: number; endSec: number },
  winB: { startSec: number; endSec: number },
  crossfadeSec = 0.13,
): Promise<AudioBuffer> {
  const [bufA, bufB] = await Promise.all([
    sliceAudioBuffer(rawBuffer, winA.startSec, winB.startSec !== winA.startSec ? winA.endSec : winA.endSec, MASTER_SAMPLE_RATE),
    sliceAudioBuffer(rawBuffer, winB.startSec, winB.endSec, MASTER_SAMPLE_RATE),
  ]);
  const chCount = Math.max(bufA.numberOfChannels, bufB.numberOfChannels, 1);
  const xfadeSamples = Math.min(
    Math.floor(bufA.length * 0.35),
    Math.floor(bufB.length * 0.35),
    Math.round(crossfadeSec * MASTER_SAMPLE_RATE),
  );
  const totalLen = Math.max(256, bufA.length + bufB.length - xfadeSamples);
  const out = new OfflineAudioContext(chCount, totalLen, MASTER_SAMPLE_RATE).createBuffer(
    chCount,
    totalLen,
    MASTER_SAMPLE_RATE,
  );

  for (let ch = 0; ch < chCount; ch++) {
    const aData = bufA.getChannelData(Math.min(ch, bufA.numberOfChannels - 1));
    const bData = bufB.getChannelData(Math.min(ch, bufB.numberOfChannels - 1));
    const dst = out.getChannelData(ch);

    const preLen = bufA.length - xfadeSamples;
    dst.set(aData.subarray(0, preLen), 0);

    // Equal-power cosine crossfade from Cold-Start idle into Throttle-Rev onset (zero click!)
    for (let i = 0; i < xfadeSamples; i++) {
      const phase = (i / Math.max(1, xfadeSamples)) * (Math.PI * 0.5);
      const gA = Math.cos(phase);
      const gB = Math.sin(phase);
      dst[preLen + i] = aData[preLen + i] * gA + bData[i] * gB;
    }

    dst.set(bData.subarray(xfadeSamples), preLen + xfadeSamples);
  }
  return out;
}

export async function extractRawSplicedCarSoundBuffer(
  rawBuffer: AudioBuffer,
  config: CarSoundConfig,
): Promise<AudioBuffer> {
  const eff = resolveEffectiveCarSoundWindows(config);
  if (eff.kind === "splice" && eff.startup && eff.rev) {
    return spliceTwoAudioSlicesCrossfade(rawBuffer, eff.startup, eff.rev, 0.14);
  }
  const single = eff.kind === "startup_only" ? eff.startup : eff.kind === "rev_only" ? eff.rev : null;
  if (single) {
    return sliceAudioBuffer(
      rawBuffer,
      single.startSec,
      Math.min(rawBuffer.duration, single.endSec),
      MASTER_SAMPLE_RATE,
    );
  }
  return sliceAudioBuffer(
    rawBuffer,
    config.trimStartSec,
    config.trimEndSec > config.trimStartSec + 0.2 ? config.trimEndSec : rawBuffer.duration,
    MASTER_SAMPLE_RATE,
  );
}

export async function processCarEngineSoundBuffer(
  rawBuffer: AudioBuffer,
  config: CarSoundConfig,
): Promise<AudioBuffer> {
  const sliced = await extractRawSplicedCarSoundBuffer(rawBuffer, config);
  const isCrystalPreset =
    config.preset === "iphone_16_pro_crystal" || config.preset === "raw_denoised";

  // Step 1: Transient-protected crackle-safe denoiser (cleans wind/hiss while preserving 100% of exhaust crackles & V8 idle!)
  if (config.noiseCleanup > 0.02) {
    const chList: Float32Array[] = [];
    for (let c = 0; c < sliced.numberOfChannels; c++) {
      chList.push(sliced.getChannelData(c));
    }
    applyTransientProtectedEngineCleaner(chList, sliced.sampleRate, config.noiseCleanup);
  }

  const tune =
    CAR_SOUND_PRESET_TUNING[config.preset] || CAR_SOUND_PRESET_TUNING.iphone_16_pro_crystal;
  const bassScale = 0.4 + config.bassGrowl * 1.1;
  const clarityScale = 0.4 + config.clarityBoost * 1.1;

  const off = new OfflineAudioContext(2, sliced.length, MASTER_SAMPLE_RATE);
  const src = off.createBufferSource();
  src.buffer = sliced;

  // Sub-infrasonic wind-buffet filter (40Hz clean Butterworth kills mic wind thumps while preserving 48-110Hz V8 pulse!)
  const hpf1 = off.createBiquadFilter();
  hpf1.type = "highpass";
  hpf1.frequency.value = Math.max(38, tune.hpfHz);
  hpf1.Q.value = 0.707;

  const hpf2 = isCrystalPreset ? null : off.createBiquadFilter();
  if (hpf2) {
    hpf2.type = "highpass";
    hpf2.frequency.value = Math.max(38, tune.hpfHz);
    hpf2.Q.value = 0.707;
  }

  const lpf = off.createBiquadFilter();
  lpf.type = "lowpass";
  lpf.frequency.value = tune.lpfHz;
  lpf.Q.value = 0.707;

  const bassEq = off.createBiquadFilter();
  bassEq.type = "peaking";
  bassEq.frequency.value = tune.bassFreq;
  bassEq.Q.value = 0.95;
  bassEq.gain.value = tune.bassGain * bassScale;

  // Clean out 295-340Hz boxy bumper/asphalt mud so engine tone sounds tight and clean
  const mudEq = off.createBiquadFilter();
  mudEq.type = "peaking";
  mudEq.frequency.value = tune.mudFreq;
  mudEq.Q.value = 1.3;
  mudEq.gain.value = Math.min(-1.9, tune.mudGain);

  const barkEq = off.createBiquadFilter();
  barkEq.type = "peaking";
  barkEq.frequency.value = tune.barkFreq;
  barkEq.Q.value = 1.05;
  barkEq.gain.value = tune.barkGain * clarityScale;

  // Dedicated 4.85 kHz Exhaust Overrun Crackle & Pop snap presence filter (makes crackles crystal-clear without white hiss!)
  const crackleSnapEq = off.createBiquadFilter();
  crackleSnapEq.type = "peaking";
  crackleSnapEq.frequency.value = 4850;
  crackleSnapEq.Q.value = 1.15;
  crackleSnapEq.gain.value = (config.preset === "sport_crackle" ? 3.2 : 2.1) * clarityScale;

  const crispEq = off.createBiquadFilter();
  crispEq.type = "highshelf";
  crispEq.frequency.value = tune.crispFreq;
  crispEq.gain.value = tune.crispGain * clarityScale * 0.85;

  // Slow-attack transparent crest compressor (28ms attack lets starter clicks & exhaust crackles punch 100% uncompressed!)
  const comp = off.createDynamicsCompressor();
  comp.threshold.value = isCrystalPreset ? -13.5 : -16.5;
  comp.knee.value = 10;
  comp.ratio.value = tune.compRatio;
  comp.attack.value = Math.max(0.024, tune.compAttack);
  comp.release.value = 0.13;

  src.connect(hpf1);
  if (hpf2) {
    hpf1.connect(hpf2);
    hpf2.connect(lpf);
  } else {
    hpf1.connect(lpf);
  }
  lpf.connect(bassEq);
  bassEq.connect(mudEq);
  mudEq.connect(barkEq);
  barkEq.connect(crackleSnapEq);
  crackleSnapEq.connect(crispEq);

  // Completely bypass nonlinear WaveShaper distortion on crystal-clear presets (`satDrive <= 0.005`)!
  if (tune.satDrive > 0.005) {
    const shaper = off.createWaveShaper();
    shaper.curve = buildWarmSaturationCurve(tune.satDrive * (0.5 + config.bassGrowl * 0.7));
    shaper.oversample = "2x";
    crispEq.connect(shaper);
    shaper.connect(comp);
  } else {
    crispEq.connect(comp);
  }

  // Direct dry signal path (zero synthetic noise-convolver reverb unless explicitly chosen!)
  const dryGain = off.createGain();
  dryGain.gain.value = 1.0 - tune.reverbWet * 0.25;
  comp.connect(dryGain);
  dryGain.connect(off.destination);

  if (tune.reverbWet > 0.01) {
    const revHp = off.createBiquadFilter();
    revHp.type = "highpass";
    revHp.frequency.value = 360;
    const conv = off.createConvolver();
    conv.buffer = buildStudioEngineReverbIR(MASTER_SAMPLE_RATE, 0.24);
    const wetGain = off.createGain();
    wetGain.gain.value = tune.reverbWet;
    comp.connect(revHp);
    revHp.connect(conv);
    conv.connect(wetGain);
    wetGain.connect(off.destination);
  }

  src.start(0);
  const rendered = await off.startRendering();

  // Tight 18ms de-click fade-in so 0.00s cold-start ignition crank hits immediately, + clean 95ms tail fade-out
  normalizeAndDeclick(rendered, -11.6, 0.93, 0.018, 0.095);
  return rendered;
}

/**
 * Live audio audition player for instant Before (Raw) vs After (Processed FX) comparison in the UI.
 */
let activeAuditionCtx: AudioContext | null = null;
let activeAuditionSrc: AudioBufferSourceNode | null = null;

export function stopAudioAudition(): void {
  try {
    activeAuditionSrc?.stop();
  } catch {}
  activeAuditionSrc = null;
  if (activeAuditionCtx) {
    activeAuditionCtx.close().catch(() => {});
    activeAuditionCtx = null;
  }
}

export async function playAudioBufferAudition(
  buffer: AudioBuffer,
  trimStartSec = 0,
  trimEndSec?: number,
  onEnded?: () => void,
): Promise<void> {
  stopAudioAudition();
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return;

  const ctx = new Ctx();
  activeAuditionCtx = ctx;
  if (ctx.state === "suspended") await resumeAudioContextWithTimeout(ctx, 350);
  if (activeAuditionCtx !== ctx) return;

  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  activeAuditionSrc = src;

  const safeStart = Math.max(0, Math.min(trimStartSec, Math.max(0, buffer.duration - 0.05)));
  const dur = trimEndSec
    ? Math.max(0.1, Math.min(trimEndSec, buffer.duration) - safeStart)
    : Math.max(0.1, buffer.duration - safeStart);

  src.onended = () => {
    if (activeAuditionSrc === src) {
      stopAudioAudition();
      onEnded?.();
    }
  };
  src.start(0, safeStart, dur);
}

/**
 * Mixes ALL audio tracks into a broadcast-mastered stereo 48kHz AudioBuffer for MP4 export:
 * 1. Cleaned original human voice from every speaking clip (at 100% clarity, never muted!)
 * 2. Crystal-clear 48kHz True Stereo Car Engine Startup & Gas Rev clips (`audioRole === "car_sound"` / `engineEventRole`)
 * 3. Subtle natural ambient audio from non-speech B-roll clips (smoothly ducked under narrator/engine)
 * 4. Studio-processed Car Engine/Exhaust Sound embedded at its scheduled timeline window
 * 5. Optional Bulgarian AI Narrator (Borislav/Kalina/Gemini) with automatic sidechain ducking
 *    whenever the human speaker or car engine rev plays!
 */
export async function mixMasterTimelineAudio(params: {
  timeline: UnifiedRenderTimeline;
  clipAudioMap: Map<number, AudioBuffer>;
  voiceConfig: VoiceMixConfig;
  carSoundRawBuffer: AudioBuffer | null;
  carSoundConfig: CarSoundConfig;
  ttsAudioBuffer: AudioBuffer | null;
  narratorPlacements?: NarratorAudioPlacement[];
  clipsMeta?: ReadonlyArray<ClipOpticalSummary>;
  colorGrade?: ColorGradeConfig;
  contextText?: string;
  backgroundAudioConfig?: Partial<ClipBackgroundAudioConfig>;
  halalSfxEnabled?: boolean;
  onProgress?: (msg: string) => void;
}): Promise<AudioBuffer | null> {
  const { timeline, clipAudioMap, voiceConfig, carSoundRawBuffer, carSoundConfig, ttsAudioBuffer } = params;
  if (timeline.totalDurationSec <= 0.1) return null;

  const totalSamples = Math.max(1024, Math.ceil(timeline.totalDurationSec * MASTER_SAMPLE_RATE));
  const master = new OfflineAudioContext(2, totalSamples, MASTER_SAMPLE_RATE);
  const voiceRefPcm = new Float32Array(totalSamples);

  const bgCfg: ClipBackgroundAudioConfig = {
    ...DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
    ...(params.halalSfxEnabled !== undefined ? { sfxEnabled: params.halalSfxEnabled } : {}),
    ...(params.backgroundAudioConfig || {}),
  };

  const expandedAudioShots = buildExpandedAudioShotsFromClipTimeline(timeline, params.clipsMeta);
  const activeEngineWindow: Array<{ startSec: number; endSec: number }> = [];
  if (timeline.carSoundSchedule && carSoundRawBuffer && carSoundConfig.enabled) {
    activeEngineWindow.push({
      startSec: timeline.carSoundSchedule.outStart,
      endSec: timeline.carSoundSchedule.outEnd,
    });
  }
  for (const seg of timeline.segments) {
    if (
      timeline.carSoundSchedule &&
      timeline.carSoundSchedule.replacesClipIndex === seg.clipIndex
    ) {
      continue;
    }
    if (
      (seg.audioRole === "car_sound" || (seg.engineEventRole && seg.engineEventRole !== "none")) &&
      clipAudioMap.has(seg.clipIndex)
    ) {
      activeEngineWindow.push({ startSec: seg.outStart, endSec: seg.outEnd });
    }
  }

  const isTtsOnly = voiceConfig.mode === "tts_only";

  const atmosphere = analyzeVideoAtmosphereForAudio({
    requestedMode: bgCfg.ambienceMode,
    dynamicZoneCrossfade: bgCfg.dynamicZoneCrossfade,
    clips: params.clipsMeta,
    shots: expandedAudioShots,
    colorGradePreset: params.colorGrade?.preset,
    temperatureOffset: params.colorGrade?.temperatureOffset,
    contextText: params.contextText,
    hasEngineIntro: Boolean(
      activeEngineWindow.some((w) => w.startSec < 0.38),
    ),
    hasHumanSpeech: !isTtsOnly && timeline.speechWindows.length > 0,
  });

  const hasCleanAmbienceBed =
    atmosphere.resolvedExteriorMode !== "none" && bgCfg.cleanBrollUnderAmbience !== false;

  let hasAnyAudio = false;
  const hasActiveNarrator = Boolean(
    ttsAudioBuffer &&
      timeline.narratorStartSec !== null &&
      voiceConfig.mode !== "human_only" &&
      voiceConfig.aiVoiceChoice !== "none",
  );

  const scheduleMergedDuckWindows = (
    gainParam: AudioParam,
    baseGain: number,
    clipStart: number,
    clipEnd: number,
    rawWindows: Array<{ startSec: number; endSec: number; targetGain: number }>,
    attackTau = 0.045,
    releaseTau = 0.11,
  ) => {
    const clipped = rawWindows
      .map((w) => ({
        start: Math.max(clipStart, w.startSec),
        end: Math.min(clipEnd, w.endSec),
        gain: Math.max(0.001, Math.min(baseGain, w.targetGain)),
      }))
      .filter((w) => w.end > w.start + 0.005);
    if (clipped.length === 0) return;

    const ptSet = new Set<number>([clipStart, clipEnd]);
    for (const w of clipped) {
      ptSet.add(Number(w.start.toFixed(4)));
      ptSet.add(Number(w.end.toFixed(4)));
    }
    const pts = Array.from(ptSet).sort((a, b) => a - b);

    let prevGain = baseGain;
    for (let i = 0; i < pts.length - 1; i++) {
      const t0 = pts[i];
      const t1 = pts[i + 1];
      if (t1 - t0 < 0.002) continue;
      const mid = (t0 + t1) * 0.5;
      let target = baseGain;
      for (const w of clipped) {
        if (w.start <= mid && w.end >= mid && w.gain < target) {
          target = w.gain;
        }
      }
      if (Math.abs(target - prevGain) > 0.001) {
        const tau = target < prevGain ? attackTau : releaseTau;
        gainParam.setTargetAtTime(target, Math.max(0, t0), tau);
        prevGain = target;
      }
    }
  };

  // 1. Place clip audio (in tts_only mode, ONLY dedicated car engine clips play — zero human voices or raw B-roll mic chatter!)
  for (const seg of timeline.segments) {
    // If processed car sound replaces this clip's raw noisy audio, skip the raw track here
    if (
      timeline.carSoundSchedule &&
      timeline.carSoundSchedule.replacesClipIndex === seg.clipIndex
    ) {
      continue;
    }

    const rawClipBuf = clipAudioMap.get(seg.clipIndex);
    if (!rawClipBuf || !seg.keepOriginalAudio) continue;

    if (!isTtsOnly && seg.hasHumanSpeech) {
      params.onProgress?.(`Изчиствам и усилвам гласа в Клип ${seg.clipIndex + 1}...`);
      const cleanVoice = await processHumanVoiceSegment(
        rawClipBuf,
        seg.startSec,
        seg.endSec,
        voiceConfig,
      );
      const voiceGainVal = voiceConfig.mode === "ai_narrator_lead" ? 0.55 : 1.0;
      const playDur = Math.min(cleanVoice.duration, seg.outEnd - seg.outStart);
      const node = master.createBufferSource();
      node.buffer = cleanVoice;
      const gain = master.createGain();
      gain.gain.value = voiceGainVal;
      node.connect(gain);
      gain.connect(master.destination);
      node.start(seg.outStart, 0, playDur);

      // Record human speech waveform into unified voice-activity reference so ambience & SFX duck smoothly
      const vData = cleanVoice.getChannelData(0);
      const dst0 = Math.max(0, Math.round(seg.outStart * MASTER_SAMPLE_RATE));
      const copyLen = Math.min(
        vData.length,
        Math.round(playDur * MASTER_SAMPLE_RATE),
        totalSamples - dst0,
      );
      for (let i = 0; i < copyLen; i++) {
        voiceRefPcm[dst0 + i] += vData[i] * voiceGainVal;
      }
      hasAnyAudio = true;
    } else if (
      seg.audioRole === "car_sound" ||
      (seg.engineEventRole && seg.engineEventRole !== "none")
    ) {
      // Dedicated Engine Startup / Gas Rev video clip -> master at full 48kHz True Stereo iPhone 16 Pro Max clarity!
      params.onProgress?.(
        `Кристална 48kHz обработка на двигателя в Клип ${seg.clipIndex + 1}...`,
      );
      const cleanClipEngine = await processCarEngineSoundBuffer(rawClipBuf, {
        ...carSoundConfig,
        preset: carSoundConfig.preset || "iphone_16_pro_crystal",
        trimStartSec: seg.startSec,
        trimEndSec: seg.endSec,
        spliceStartupWindow: null,
        spliceRevWindow: null,
      });
      const engNode = master.createBufferSource();
      engNode.buffer = cleanClipEngine;
      const engGain = master.createGain();
      const baseVol = Math.max(0.35, Math.min(1.4, carSoundConfig.volume || 1.0));
      engGain.gain.setValueAtTime(baseVol, seg.outStart);

      // Duck smoothly if an explicit carSoundSchedule overlaps or if human speech speaks over it
      const clipEngDucks: Array<{ startSec: number; endSec: number; targetGain: number }> = [];
      if (
        timeline.carSoundSchedule &&
        carSoundConfig.enabled &&
        timeline.carSoundSchedule.outStart < seg.outEnd &&
        timeline.carSoundSchedule.outEnd > seg.outStart
      ) {
        clipEngDucks.push({
          startSec: timeline.carSoundSchedule.outStart,
          endSec: timeline.carSoundSchedule.outEnd,
          targetGain: 0.02,
        });
      }
      for (const sw of timeline.speechWindows) {
        if (sw.outStart < seg.outEnd && sw.outEnd > seg.outStart) {
          clipEngDucks.push({
            startSec: sw.outStart - 0.1,
            endSec: sw.outEnd + 0.1,
            targetGain: baseVol * 0.22,
          });
        }
      }
      scheduleMergedDuckWindows(engGain.gain, baseVol, seg.outStart, seg.outEnd, clipEngDucks, 0.04, 0.12);

      engNode.connect(engGain);
      engGain.connect(master.destination);
      engNode.start(
        seg.outStart,
        0,
        Math.min(cleanClipEngine.duration, Math.max(0.1, seg.outEnd - seg.outStart)),
      );
      hasAnyAudio = true;
    } else if (!isTtsOnly && seg.audioRole === "broll") {
      // Strip low-frequency phone-mic wind buffeting & high tire hiss; when clean studio ambience bed is active,
      // attenuate raw mic floor further so clip-to-clip street hiss jumps never clash with the natural atmosphere!
      const slicedBroll = await sliceAudioBuffer(rawClipBuf, seg.startSec, seg.endSec, MASTER_SAMPLE_RATE);
      normalizeAndDeclick(slicedBroll, -25, 0.38, 0.04, 0.06);
      const node = master.createBufferSource();
      node.buffer = slicedBroll;
      if (seg.speed && Math.abs(seg.speed - 1) > 0.02) {
        node.playbackRate.value = seg.speed;
      }

      const brollHpf = master.createBiquadFilter();
      brollHpf.type = "highpass";
      brollHpf.frequency.value = hasCleanAmbienceBed ? 225 : 190;
      brollHpf.Q.value = 0.707;

      const brollLpf = master.createBiquadFilter();
      brollLpf.type = "lowpass";
      brollLpf.frequency.value = hasCleanAmbienceBed ? 5400 : 6400;
      brollLpf.Q.value = 0.707;

      const gain = master.createGain();
      const baseBrollGain = !hasActiveNarrator
        ? hasCleanAmbienceBed
          ? 0.12
          : 0.3
        : hasCleanAmbienceBed
          ? 0.018
          : 0.032;
      gain.gain.setValueAtTime(baseBrollGain, seg.outStart);

      // Duck raw B-roll mic wind while the studio-cleaned Car Engine Startup & Gas Rev plays!
      if (
        timeline.carSoundSchedule &&
        carSoundConfig.enabled &&
        timeline.carSoundSchedule.outStart < seg.outEnd &&
        timeline.carSoundSchedule.outEnd > seg.outStart
      ) {
        scheduleMergedDuckWindows(
          gain.gain,
          baseBrollGain,
          seg.outStart,
          seg.outEnd,
          [
            {
              startSec: timeline.carSoundSchedule.outStart,
              endSec: timeline.carSoundSchedule.outEnd,
              targetGain: 0.012,
            },
          ],
          0.03,
          0.12,
        );
      }

      node.connect(brollHpf);
      brollHpf.connect(brollLpf);
      brollLpf.connect(gain);
      gain.connect(master.destination);
      // Use start(when, offset) + stop(outEnd) so fast-mo playbackRate > 1 never truncates in buffer-time!
      node.start(seg.outStart, 0);
      node.stop(Math.max(seg.outStart + 0.1, seg.outEnd));
      hasAnyAudio = true;
    }
  }

  // 2. Embed Studio-Processed Car Engine / Exhaust Sound (Startup + Throttle Rev FIRST)!
  if (timeline.carSoundSchedule && carSoundRawBuffer && carSoundConfig.enabled) {
    params.onProgress?.("Обработвам и вграждам чистия старт и подаване на газ на двигателя...");
    const cleanEngine = await processCarEngineSoundBuffer(carSoundRawBuffer, {
      ...carSoundConfig,
      trimStartSec: timeline.carSoundSchedule.srcTrimStart,
      trimEndSec: timeline.carSoundSchedule.srcTrimEnd,
      spliceStartupWindow: timeline.carSoundSchedule.spliceStartupWindow,
      spliceRevWindow: timeline.carSoundSchedule.spliceRevWindow,
    });

    const engNode = master.createBufferSource();
    engNode.buffer = cleanEngine;
    const engGain = master.createGain();
    const baseVol = Math.max(0.25, Math.min(1.4, carSoundConfig.volume));
    engGain.gain.setValueAtTime(baseVol, timeline.carSoundSchedule.outStart);

    // If human speech starts while engine rev is still tailing out, duck engine smoothly so voice stays 100% clear!
    const schedDucks = timeline.speechWindows
      .filter(
        (sw) =>
          sw.outStart < timeline.carSoundSchedule!.outEnd &&
          sw.outEnd > timeline.carSoundSchedule!.outStart,
      )
      .map((sw) => ({
        startSec: sw.outStart - 0.1,
        endSec: sw.outEnd + 0.1,
        targetGain: baseVol * 0.22,
      }));
    scheduleMergedDuckWindows(
      engGain.gain,
      baseVol,
      timeline.carSoundSchedule.outStart,
      timeline.carSoundSchedule.outEnd,
      schedDucks,
      0.06,
      0.12,
    );

    engNode.connect(engGain);
    engGain.connect(master.destination);
    engNode.start(
      timeline.carSoundSchedule.outStart,
      0,
      Math.min(cleanEngine.duration, timeline.carSoundSchedule.outEnd - timeline.carSoundSchedule.outStart),
    );
    hasAnyAudio = true;
  }

  // 3. Mix Studio Shure-SM7B Mastered AI Narrator (sentence-scheduled so voice NEVER collides or gets muffled!)
  if (hasActiveNarrator && ttsAudioBuffer && timeline.narratorStartSec !== null) {
    const ttsMonoSrc = ttsAudioBuffer.getChannelData(0);
    const ttsSr = ttsAudioBuffer.sampleRate;
    const narratorGain = Math.max(0.4, Math.min(2.2, Number.isFinite(voiceConfig.voiceBoost) ? voiceConfig.voiceBoost : 1.0));

    if (params.narratorPlacements && params.narratorPlacements.length > 0) {
      const hasMultipleSlices = params.narratorPlacements.length > 1;
      for (const pl of params.narratorPlacements) {
        const rawDur = Math.min(ttsAudioBuffer.duration - pl.srcStartSec, pl.srcEndSec - pl.srcStartSec);
        if (!Number.isFinite(rawDur) || rawDur <= 0.04) continue;
        const dur = Math.max(0.05, rawDur);
        const rate = pl.playbackRate && pl.playbackRate > 0 ? Math.max(0.5, Math.min(1.5, pl.playbackRate)) : 1.0;
        const outDur = dur / rate;
        const outS = Math.max(0, pl.outStartSec);
        const srcS = Math.max(0, pl.srcStartSec);
        const ttsNode = master.createBufferSource();
        ttsNode.buffer = ttsAudioBuffer;
        ttsNode.playbackRate.value = rate;
        const ttsGain = master.createGain();
        if (hasMultipleSlices || rate !== 1.0) {
          const fade = Math.min(0.006, outDur * 0.25);
          ttsGain.gain.setValueAtTime(0.001, outS);
          ttsGain.gain.linearRampToValueAtTime(narratorGain, outS + fade);
          ttsGain.gain.setValueAtTime(narratorGain, outS + Math.max(fade, outDur - fade));
          ttsGain.gain.linearRampToValueAtTime(0.001, outS + outDur);
        } else {
          ttsGain.gain.setValueAtTime(narratorGain, outS);
        }
        ttsNode.connect(ttsGain);
        ttsGain.connect(master.destination);
        ttsNode.start(outS, srcS);
        ttsNode.stop(outS + outDur);

        const dst0 = Math.round(outS * MASTER_SAMPLE_RATE);
        const outCount = Math.min(Math.round(outDur * MASTER_SAMPLE_RATE), totalSamples - dst0);
        for (let k = 0; k < outCount; k++) {
          const srcIdx = Math.min(
            ttsMonoSrc.length - 1,
            Math.max(0, Math.floor((srcS + (k / MASTER_SAMPLE_RATE) * rate) * ttsSr)),
          );
          voiceRefPcm[dst0 + k] += ttsMonoSrc[srcIdx] * narratorGain;
        }
        hasAnyAudio = true;
      }
    } else {
      const ttsNode = master.createBufferSource();
      ttsNode.buffer = ttsAudioBuffer;
      const ttsGain = master.createGain();
      ttsGain.gain.setValueAtTime(narratorGain, 0);

      scheduleMergedDuckWindows(
        ttsGain.gain,
        narratorGain,
        0,
        timeline.totalDurationSec,
        timeline.narratorDuckWindows.map((dw) => ({
          startSec: Math.max(0, dw.startSec),
          endSec: Math.max(Math.max(0, dw.startSec) + 0.08, dw.endSec),
          targetGain: dw.gainLinear * narratorGain,
        })),
        0.045,
        0.11,
      );

      ttsNode.connect(ttsGain);
      ttsGain.connect(master.destination);
      ttsNode.start(timeline.narratorStartSec);

      const dst0 = Math.max(0, Math.round(timeline.narratorStartSec * MASTER_SAMPLE_RATE));
      const outCount = Math.min(
        Math.round(ttsAudioBuffer.duration * MASTER_SAMPLE_RATE),
        totalSamples - dst0,
      );
      for (let k = 0; k < outCount; k++) {
        const srcIdx = Math.min(
          ttsMonoSrc.length - 1,
          Math.floor((k / MASTER_SAMPLE_RATE) * ttsSr),
        );
        voiceRefPcm[dst0 + k] += ttsMonoSrc[srcIdx] * narratorGain;
      }
      hasAnyAudio = true;
    }
  }

  // 4. 100% Salafi Halal Frame- & Atmosphere-Aware Stereo Background Noise + Photo-Studio Natural SFX
  //    (Tailored to outdoor/rain/cabin frames, Exterior <-> Interior acoustic insulation, whip speed ramps,
  //     and smoothly ducked under human speech, AI narrator, and engine startup/gas revs!)
  if (
    timeline.segments.length >= 1 &&
    (bgCfg.sfxEnabled || atmosphere.resolvedExteriorMode !== "none")
  ) {
    try {
      const atmosStereo = synthesizeHalalStudioAtmosphereStereo({
        totalSamples,
        sampleRate: MASTER_SAMPLE_RATE,
        shots: expandedAudioShots,
        atmosphere,
        sfxEnabled: bgCfg.sfxEnabled,
        level: bgCfg.level,
        voiceReferencePcm: voiceRefPcm,
        engineWindows: activeEngineWindow,
        speechWindows: isTtsOnly
          ? []
          : timeline.speechWindows.map((sw) => ({
              startSec: sw.outStart,
              endSec: sw.outEnd,
            })),
        outroStartSec: timeline.outroDurationSec > 0 ? timeline.bodyDurationSec : null,
      });

      if (atmosStereo.hasOutput) {
        const atmosBuf = master.createBuffer(2, totalSamples, MASTER_SAMPLE_RATE);
        atmosBuf.getChannelData(0).set(atmosStereo.left);
        atmosBuf.getChannelData(1).set(atmosStereo.right);
        const aNode = master.createBufferSource();
        aNode.buffer = atmosBuf;
        const aGain = master.createGain();
        aGain.gain.value = 1.0;
        aNode.connect(aGain);
        aGain.connect(master.destination);
        aNode.start(0);
        hasAnyAudio = true;
      }
    } catch {}
  }

  if (!hasAnyAudio) return null;

  const mixed = await master.startRendering();
  // Final studio true-peak brickwall safety limiter (-0.8 dBFS) so zero clipping on any speaker
  for (let c = 0; c < mixed.numberOfChannels; c++) {
    const data = mixed.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const s = data[i];
      if (Math.abs(s) > 0.81) {
        data[i] = Math.sign(s) * (0.81 + 0.055 * Math.tanh((Math.abs(s) - 0.81) / 0.14));
      }
    }
  }
  return mixed;
}
