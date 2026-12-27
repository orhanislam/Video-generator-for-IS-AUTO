export interface RawEncodedAudioChunkInput {
  data: Uint8Array;
  type?: "key" | "delta";
  timestamp?: number | null;
  duration?: number | null;
  meta?: {
    decoderConfig?: {
      codec?: string;
      sampleRate?: number;
      numberOfChannels?: number;
      description?: AllowSharedBufferSource;
    };
  };
}

export interface SanitizedAudioChunk {
  data: Uint8Array;
  type: "key" | "delta";
  timestampUs: number;
  durationUs: number;
  meta?: {
    decoderConfig: {
      codec: string;
      sampleRate: number;
      numberOfChannels: number;
      description: Uint8Array;
    };
  };
}

export interface RawEncodedVideoChunkInput {
  data: Uint8Array;
  type?: "key" | "delta";
  timestamp?: number | null;
  duration?: number | null;
  meta?: {
    decoderConfig?: {
      codec?: string;
      codedWidth?: number;
      codedHeight?: number;
      description?: AllowSharedBufferSource;
      colorSpace?: {
        primaries?: string | null;
        transfer?: string | null;
        matrix?: string | null;
        fullRange?: boolean | null;
      };
    };
  };
}

export interface SanitizedVideoChunk {
  data: Uint8Array;
  type: "key" | "delta";
  timestampUs: number;
  /** True un-clamped presentation timestamp relative to frame 0 (preserves B-frame PTS reordering for MP4 `ctts`). */
  rawPresentationTimestampUs?: number;
  /** Non-negative composition time offset (`PTS - DTS` in microseconds) for ISO-BMFF `ctts` v0. */
  compositionTimeOffsetUs?: number;
  durationUs: number;
  meta?: {
    decoderConfig?: {
      codec?: string;
      codedWidth?: number;
      codedHeight?: number;
      description?: Uint8Array;
      colorSpace?: {
        primaries: "bt709";
        transfer: "bt709";
        matrix: "bt709";
        fullRange: false;
      };
    };
  };
}

function toUint8ArrayView(src?: AllowSharedBufferSource): Uint8Array | null {
  if (!src) return null;
  if (ArrayBuffer.isView(src)) {
    return new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
  }
  return new Uint8Array(src);
}

/**
 * Strips ADTS frame headers (7 bytes without CRC, 9 bytes with CRC) if a hardware
 * AAC WebCodecs encoder emits ADTS instead of raw access units expected by MP4 `mp4a`.
 */
export function stripAdtsHeaderIfPresent(data: Uint8Array): Uint8Array {
  if (data.byteLength >= 8 && data[0] === 0xff && (data[1] & 0xf6) === 0xf0) {
    const aacFrameLength =
      ((data[3] & 0x03) << 11) | (data[4] << 3) | ((data[5] >> 5) & 0x07);
    const hasCrc = (data[1] & 0x01) === 0;
    const headerLen = hasCrc ? 9 : 7;
    if (aacFrameLength === data.byteLength && data.byteLength > headerLen) {
      return data.subarray(headerLen);
    }
  }
  return data;
}

/**
 * Builds an RFC 7845 19-byte `OpusHead` CodecPrivate header for WebM `A_OPUS` tracks.
 */
export function buildOpusHeadCodecPrivate(channels: number, sampleRate: number): Uint8Array {
  const buf = new Uint8Array(19);
  const view = new DataView(buf.buffer);
  const magic = "OpusHead";
  for (let i = 0; i < magic.length; i++) {
    buf[i] = magic.charCodeAt(i);
  }
  buf[8] = 1; // Version
  buf[9] = Math.max(1, Math.min(255, Math.round(channels))); // Channel count
  view.setUint16(10, 312, true); // Standard 6.5ms pre-skip at 48kHz
  view.setUint32(12, Math.max(8000, Math.round(sampleRate)), true); // Original sample rate
  view.setInt16(16, 0, true); // Output gain
  buf[18] = 0; // Channel mapping family 0 (mono / stereo)
  return buf;
}

/**
 * Builds a standard 2-byte MPEG-4 AudioSpecificConfig for AAC-LC (`audioObjectType = 2`).
 */
export function buildAacLcAudioSpecificConfig(sampleRate: number, channels: number): Uint8Array {
  const freqTable = [
    96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
  ];
  let freqIdx = freqTable.indexOf(sampleRate);
  if (freqIdx < 0) freqIdx = 4; // Default 44100 Hz
  const ch = Math.max(1, Math.min(7, Math.round(channels)));
  const aot = 2; // AAC-LC
  const b0 = ((aot & 0x1f) << 3) | ((freqIdx >> 1) & 0x07);
  const b1 = ((freqIdx & 0x01) << 7) | ((ch & 0x0f) << 3);
  return new Uint8Array([b0, b1]);
}

/**
 * Extracts a pure 2..7-byte MPEG-4 AudioSpecificConfig from WebCodecs AAC `decoderConfig.description`.
 * Unwraps full `esds` magic cookies emitted by Apple AudioToolbox (macOS/iOS starting with tag `0x03`)
 * so `mp4-muxer` never double-wraps an `esds` inside `TAG(5)`.
 */
export function extractOrBuildAacAudioSpecificConfig(
  rawDesc: Uint8Array | null,
  sampleRate: number,
  channels: number,
): Uint8Array {
  if (!rawDesc || rawDesc.byteLength < 2) {
    return buildAacLcAudioSpecificConfig(sampleRate, channels);
  }
  if (rawDesc.byteLength <= 7 && rawDesc[0] !== 0x03) {
    return new Uint8Array(rawDesc);
  }

  for (let i = 0; i <= rawDesc.byteLength - 6; i++) {
    if (
      rawDesc[i] === 0x05 &&
      rawDesc[i + 1] === 0x80 &&
      rawDesc[i + 2] === 0x80 &&
      rawDesc[i + 3] === 0x80
    ) {
      const len = rawDesc[i + 4];
      if (len >= 2 && len <= 16 && i + 5 + len <= rawDesc.byteLength) {
        return new Uint8Array(rawDesc.slice(i + 5, i + 5 + len));
      }
    }
  }

  for (let i = 0; i <= rawDesc.byteLength - 4; i++) {
    if (rawDesc[i] === 0x05) {
      const len = rawDesc[i + 1];
      if (len >= 2 && len <= 16 && i + 2 + len <= rawDesc.byteLength) {
        const aot = (rawDesc[i + 2] >> 3) & 0x1f;
        if ((aot >= 1 && aot <= 5) || aot === 29) {
          return new Uint8Array(rawDesc.slice(i + 2, i + 2 + len));
        }
      }
    }
  }

  return buildAacLcAudioSpecificConfig(sampleRate, channels);
}

/**
 * Normalizes WebCodecs AudioEncoder outputs against cross-platform hardware encoder quirks:
 * - Negative / non-zero priming timestamps on chunk #0 (AudioToolbox / MediaFoundation)
 * - Nullable or NaN `duration` (`chunk.duration === null`)
 * - ADTS headers inside MP4 AAC payloads
 * - Apple 39-byte `esds` magic cookies & missing/undefined `decoderConfig.description`
 */
export function createAudioChunkSanitizer(opts: {
  container: "mp4" | "webm";
  audioCodec?: "aac" | "opus";
  sampleRate: number;
  channels: number;
}) {
  let chunkIndex = 0;
  let firstRawPtsUs: number | null = null;
  let lastEmittedPtsUs = -1;
  let nextFallbackPtsUs = 0;
  let emittedCodecPrivate = false;

  const isOpus = opts.audioCodec === "opus" || opts.container === "webm";
  const defaultSamples = isOpus ? 960 : 1024;
  const fallbackDurUs = Math.max(1, Math.round((defaultSamples / opts.sampleRate) * 1_000_000));

  return {
    sanitize(input: RawEncodedAudioChunkInput): SanitizedAudioChunk {
      const data = !isOpus ? stripAdtsHeaderIfPresent(input.data) : input.data;
      if (data.byteLength === 0) {
        throw new Error("Encoded audio payload is empty after framing check.");
      }

      const durationUs =
        typeof input.duration === "number" && Number.isFinite(input.duration) && input.duration > 0
          ? Math.round(input.duration)
          : fallbackDurUs;

      const rawTs =
        typeof input.timestamp === "number" && Number.isFinite(input.timestamp)
          ? input.timestamp
          : null;

      if (firstRawPtsUs === null) {
        firstRawPtsUs = rawTs ?? 0;
      }

      let timestampUs: number;
      if (chunkIndex === 0) {
        timestampUs = 0;
      } else if (rawTs !== null) {
        timestampUs = Math.max(0, Math.round(rawTs - firstRawPtsUs));
      } else {
        timestampUs = nextFallbackPtsUs;
      }

      if (lastEmittedPtsUs >= 0 && timestampUs <= lastEmittedPtsUs) {
        timestampUs = lastEmittedPtsUs + 1;
      }

      lastEmittedPtsUs = timestampUs;
      nextFallbackPtsUs = timestampUs + durationUs;
      chunkIndex++;

      const chunkType: "key" | "delta" = input.type === "delta" ? "delta" : "key";

      const rawDesc = toUint8ArrayView(input.meta?.decoderConfig?.description);
      const codecName = isOpus ? "opus" : "mp4a.40.2";
      let meta: SanitizedAudioChunk["meta"] = undefined;

      if (!isOpus) {
        if ((rawDesc && rawDesc.byteLength >= 2) || !emittedCodecPrivate) {
          const cleanAsc = extractOrBuildAacAudioSpecificConfig(
            rawDesc,
            opts.sampleRate,
            opts.channels,
          );
          meta = {
            decoderConfig: {
              codec: codecName,
              sampleRate: opts.sampleRate,
              numberOfChannels: opts.channels,
              description: cleanAsc,
            },
          };
          emittedCodecPrivate = true;
        }
      } else {
        if (rawDesc && rawDesc.byteLength >= 18) {
          meta = {
            decoderConfig: {
              codec: codecName,
              sampleRate: opts.sampleRate,
              numberOfChannels: opts.channels,
              description: new Uint8Array(rawDesc),
            },
          };
          emittedCodecPrivate = true;
        } else if (!emittedCodecPrivate) {
          meta = {
            decoderConfig: {
              codec: codecName,
              sampleRate: opts.sampleRate,
              numberOfChannels: opts.channels,
              description: buildOpusHeadCodecPrivate(opts.channels, opts.sampleRate),
            },
          };
          emittedCodecPrivate = true;
        }
      }

      return {
        data,
        type: chunkType,
        timestampUs,
        durationUs,
        meta,
      };
    },
  };
}

function isValidLengthPrefixedAvc(buf: Uint8Array): boolean {
  if (buf.byteLength < 5) return false;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 0;
  let count = 0;
  while (off + 4 <= buf.byteLength) {
    const len = view.getUint32(off, false);
    if (len === 0 || off + 4 + len > buf.byteLength) return false;
    off += 4 + len;
    count++;
  }
  return off === buf.byteLength && count > 0;
}

function splitAnnexBNalus(buf: Uint8Array): Uint8Array[] {
  const startPositions: Array<{ offset: number; prefixLen: number }> = [];
  for (let i = 0; i <= buf.byteLength - 3; i++) {
    if (buf[i] === 0x00 && buf[i + 1] === 0x00) {
      if (i + 3 < buf.byteLength && buf[i + 2] === 0x00 && buf[i + 3] === 0x01) {
        startPositions.push({ offset: i, prefixLen: 4 });
        i += 3;
      } else if (buf[i + 2] === 0x01) {
        startPositions.push({ offset: i, prefixLen: 3 });
        i += 2;
      }
    }
  }
  if (startPositions.length === 0) return [];
  const nalus: Uint8Array[] = [];
  for (let k = 0; k < startPositions.length; k++) {
    const nalStart = startPositions[k].offset + startPositions[k].prefixLen;
    const nalEnd = k + 1 < startPositions.length ? startPositions[k + 1].offset : buf.byteLength;
    if (nalEnd > nalStart) {
      nalus.push(buf.subarray(nalStart, nalEnd));
    }
  }
  return nalus;
}

const HIGH_PROFILE_IDC_SET = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138]);

export function buildAvcDecoderConfigRecord(sps: Uint8Array, pps: Uint8Array): Uint8Array {
  const profileIdc = sps[1] ?? 66;
  const needsHighProfileExt = HIGH_PROFILE_IDC_SET.has(profileIdc);
  const extBytes = needsHighProfileExt ? 4 : 0;
  const out = new Uint8Array(11 + sps.byteLength + pps.byteLength + extBytes);
  out[0] = 1; // configurationVersion
  out[1] = profileIdc; // AVCProfileIndication
  out[2] = sps[2] ?? 0; // profile_compatibility
  out[3] = sps[3] ?? 0x2a; // AVCLevelIndication
  out[4] = 0xff; // lengthSizeMinusOne = 3 (4-byte lengths)
  out[5] = 0xe1; // numOfSequenceParameterSets = 1
  out[6] = (sps.byteLength >> 8) & 0xff;
  out[7] = sps.byteLength & 0xff;
  out.set(sps, 8);
  const ppsOff = 8 + sps.byteLength;
  out[ppsOff] = 1; // numOfPictureParameterSets = 1
  out[ppsOff + 1] = (pps.byteLength >> 8) & 0xff;
  out[ppsOff + 2] = pps.byteLength & 0xff;
  out.set(pps, ppsOff + 3);
  if (needsHighProfileExt) {
    // ISO/IEC 14496-15 §5.2.4.1.1 mandatory High Profile extension (4:2:0 chroma, 8-bit luma/chroma, 0 SPS ext)
    const extOff = ppsOff + 3 + pps.byteLength;
    out[extOff] = 0xfd; // 111111 + chroma_format=1 (4:2:0)
    out[extOff + 1] = 0xf8; // 11111 + bit_depth_luma_minus8=0
    out[extOff + 2] = 0xf8; // 11111 + bit_depth_chroma_minus8=0
    out[extOff + 3] = 0x00; // numOfSequenceParameterSetExt=0
  }
  return out;
}

function encodeNalusToAvcc(nalus: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const n of nalus) total += 4 + n.byteLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let off = 0;
  for (const n of nalus) {
    view.setUint32(off, n.byteLength, false);
    out.set(n, off + 4);
    off += 4 + n.byteLength;
  }
  return out;
}

export function areByteArraysEqual(
  a?: Uint8Array | null,
  b?: Uint8Array | null,
): boolean {
  if (!a || !b || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function extractSpsPpsFromAvcC(
  avcC: Uint8Array,
): { spsList: Uint8Array[]; ppsList: Uint8Array[] } | null {
  if (!avcC || avcC.byteLength < 8 || avcC[0] !== 1) return null;
  const view = new DataView(avcC.buffer, avcC.byteOffset, avcC.byteLength);
  const numSps = avcC[5] & 0x1f;
  let pos = 6;
  const spsList: Uint8Array[] = [];
  for (let i = 0; i < numSps; i++) {
    if (pos + 2 > avcC.byteLength) return null;
    const len = view.getUint16(pos, false);
    pos += 2;
    if (len === 0 || pos + len > avcC.byteLength) return null;
    spsList.push(avcC.slice(pos, pos + len));
    pos += len;
  }
  if (pos + 1 > avcC.byteLength) return null;
  const numPps = avcC[pos];
  pos += 1;
  const ppsList: Uint8Array[] = [];
  for (let i = 0; i < numPps; i++) {
    if (pos + 2 > avcC.byteLength) return null;
    const len = view.getUint16(pos, false);
    pos += 2;
    if (len === 0 || pos + len > avcC.byteLength) return null;
    ppsList.push(avcC.slice(pos, pos + len));
    pos += len;
  }
  return spsList.length > 0 && ppsList.length > 0 ? { spsList, ppsList } : null;
}

function avccPayloadHasSpsPps(buf: Uint8Array): boolean {
  if (buf.byteLength < 8) return false;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 0;
  let hasSps = false;
  let hasPps = false;
  while (off + 5 <= buf.byteLength) {
    const len = view.getUint32(off, false);
    if (len === 0 || off + 4 + len > buf.byteLength) break;
    const nalType = buf[off + 4] & 0x1f;
    if (nalType === 7) hasSps = true;
    else if (nalType === 8) hasPps = true;
    if (hasSps && hasPps) return true;
    off += 4 + len;
  }
  return false;
}

function prependAvccPrefix(prefix: Uint8Array, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(prefix.byteLength + payload.byteLength);
  out.set(prefix, 0);
  out.set(payload, prefix.byteLength);
  return out;
}

/**
 * Computes exact ISO-BMFF presentation timestamps (`muxPtsUs`) and non-negative `ctts` v0
 * composition time offsets (`muxCtsOffsetUs = PTS - DTS >= 0`) across an entire encoded H.264 stream.
 *
 * Why this is critical on iPhone Safari (`VTCompressionSession` + `AVSampleBufferDisplayLayer`):
 * - When iOS WebKit selects Main/High H.264 profile (or ignores Baseline reorder hints), hardware
 *   `VTCompressionSession` emits B-frames in decode order (`PTS = 0, 66667, 33333, 100000...`).
 * - Clamping B-frame PTS upward without `ctts` (especially with `timescale = 30`) produces `stts`
 *   `sample_delta = 0` and mismatched H.264 `pic_order_cnt`, causing iOS Safari `<video>` to freeze
 *   the picture on Frame 1 while the AAC audio track continues playing!
 * - Shifting `PTS` by `ptsLeadUs = max(0, -min(PTS - DTS))` keeps `DTS` 100% uniform & monotonic
 *   (`0, 33333, 66667...`) AND keeps every `ctts` v0 unsigned offset `>= 0` while preserving exact B-frame POC order.
 */
export function finalizeMp4VideoChunksForMuxer(
  chunks: ReadonlyArray<SanitizedVideoChunk>,
  fps: number,
): Array<SanitizedVideoChunk & { muxPtsUs: number; muxCtsOffsetUs: number }> {
  if (chunks.length === 0) return [];
  const safeFps = Math.max(1, fps);
  const truePts = chunks.map((c) => c.rawPresentationTimestampUs ?? c.timestampUs);

  let hasOutOfOrderBFrames = false;
  for (let i = 1; i < truePts.length; i++) {
    if (truePts[i] <= truePts[i - 1]) {
      hasOutOfOrderBFrames = true;
      break;
    }
  }

  if (!hasOutOfOrderBFrames) {
    let lastPts = -1;
    return chunks.map((c, i) => {
      const muxPtsUs = i === 0 ? 0 : Math.max(lastPts + 1000, truePts[i]);
      lastPts = muxPtsUs;
      return {
        ...c,
        muxPtsUs,
        muxCtsOffsetUs: 0,
      };
    });
  }

  const dtsList = chunks.map((_, i) => Math.round((i * 1_000_000) / safeFps));
  let minOffsetUs = 0;
  for (let i = 0; i < chunks.length; i++) {
    const diff = truePts[i] - dtsList[i];
    if (diff < minOffsetUs) {
      minOffsetUs = diff;
    }
  }
  const ptsLeadUs = minOffsetUs < 0 ? -minOffsetUs : 0;

  return chunks.map((c, i) => {
    const muxPtsUs = truePts[i] + ptsLeadUs;
    const muxCtsOffsetUs = Math.max(0, muxPtsUs - dtsList[i]);
    return {
      ...c,
      muxPtsUs,
      muxCtsOffsetUs,
    };
  });
}

/**
 * Normalizes WebCodecs VideoEncoder outputs against cross-platform hardware quirks:
 * - Non-zero / negative initial timestamps & nullable duration
 * - Annex-B H.264 start codes emitted by hardware drivers ignoring `avc: { format: "avc" }`
 * - Missing `avcC` description (synthesized automatically from Annex-B SPS + PPS NALUs, including High-Profile 4-byte ext)
 * - In-band SPS/PPS injection if hardware `VTCompressionSession` emits updated `avcC` on mid-stream IDR keyframes
 * - Invalid `rgb`/`gbr` or `null` canvas `colorSpace` fields (rewritten to `bt709` for `yuv420p`)
 * - Preserves true `rawPresentationTimestampUs` so `finalizeMp4VideoChunksForMuxer` emits exact `ctts` B-frame offsets
 */
export function createVideoChunkSanitizer(opts: {
  container: "mp4" | "webm";
  width: number;
  height: number;
  fps: number;
  codec: string;
  resumeState?: {
    chunkIndex: number;
    firstRawPtsUs: number;
    lastEmittedPtsUs: number;
    cachedAvcC: Uint8Array;
  };
}) {
  let chunkIndex = opts.resumeState ? opts.resumeState.chunkIndex : 0;
  let firstRawPtsUs: number | null = opts.resumeState ? opts.resumeState.firstRawPtsUs : null;
  let lastEmittedPtsUs = opts.resumeState ? opts.resumeState.lastEmittedPtsUs : -1;
  const fallbackDurUs = Math.max(1, Math.round(1_000_000 / Math.max(1, opts.fps)));
  let nextFallbackPtsUs =
    opts.resumeState && opts.resumeState.lastEmittedPtsUs >= 0
      ? opts.resumeState.lastEmittedPtsUs + fallbackDurUs
      : 0;
  let emittedDecoderConfig = Boolean(opts.resumeState);
  let cachedSps: Uint8Array | null = null;
  let cachedPps: Uint8Array | null = null;
  let cachedAvcC: Uint8Array | null = opts.resumeState?.cachedAvcC
    ? new Uint8Array(opts.resumeState.cachedAvcC)
    : null;
  let latestObservedAvcC: Uint8Array | null = cachedAvcC ? new Uint8Array(cachedAvcC) : null;

  const cleanBt709 = {
    primaries: "bt709" as const,
    transfer: "bt709" as const,
    matrix: "bt709" as const,
    fullRange: false as const,
  };

  return {
    getCachedAvcC(): Uint8Array | null {
      return cachedAvcC ? new Uint8Array(cachedAvcC) : null;
    },
    getLatestObservedAvcC(): Uint8Array | null {
      return latestObservedAvcC ? new Uint8Array(latestObservedAvcC) : null;
    },
    sanitize(input: RawEncodedVideoChunkInput): SanitizedVideoChunk {
      const durationUs =
        typeof input.duration === "number" && Number.isFinite(input.duration) && input.duration > 0
          ? Math.round(input.duration)
          : fallbackDurUs;

      const rawTs =
        typeof input.timestamp === "number" && Number.isFinite(input.timestamp)
          ? input.timestamp
          : null;

      if (firstRawPtsUs === null) {
        firstRawPtsUs = rawTs ?? 0;
      }

      let rawPresentationTimestampUs: number;
      if (chunkIndex === 0) {
        rawPresentationTimestampUs = 0;
      } else if (rawTs !== null) {
        rawPresentationTimestampUs = Math.max(0, Math.round(rawTs - firstRawPtsUs));
      } else {
        rawPresentationTimestampUs = Math.round(chunkIndex * fallbackDurUs);
      }

      let timestampUs = rawPresentationTimestampUs;
      if (lastEmittedPtsUs >= 0 && timestampUs <= lastEmittedPtsUs && chunkIndex > 0) {
        // Fallback monotonic PTS for single-pass WebM/direct callers (MP4 muxing uses finalizeMp4VideoChunksForMuxer!)
        timestampUs = lastEmittedPtsUs + Math.max(1000, Math.min(4000, Math.round(fallbackDurUs * 0.1)));
      }

      const chunkType: "key" | "delta" =
        chunkIndex === 0 ? "key" : input.type === "key" ? "key" : "delta";

      let data = input.data;
      let meta: SanitizedVideoChunk["meta"] = undefined;

      if (opts.container === "mp4") {
        if (!isValidLengthPrefixedAvc(input.data)) {
          const nalus = splitAnnexBNalus(input.data);
          if (nalus.length > 0) {
            const sliceNalus: Uint8Array[] = [];
            for (const n of nalus) {
              const nType = n[0] & 0x1f;
              if (nType === 7) cachedSps = new Uint8Array(n);
              else if (nType === 8) cachedPps = new Uint8Array(n);
              else sliceNalus.push(n);
            }
            const kept = sliceNalus.length > 0 ? sliceNalus : nalus;
            data = encodeNalusToAvcc(kept);
          }
        } else {
          // Some hardware encoders omit `decoderConfig.description` while emitting length-prefixed AVCC with in-band SPS/PPS
          const view = new DataView(input.data.buffer, input.data.byteOffset, input.data.byteLength);
          let off = 0;
          while (off + 4 <= input.data.byteLength) {
            const len = view.getUint32(off, false);
            if (len === 0 || off + 4 + len > input.data.byteLength) break;
            const nalu = input.data.subarray(off + 4, off + 4 + len);
            const nType = nalu[0] & 0x1f;
            if (nType === 7) cachedSps = new Uint8Array(nalu);
            else if (nType === 8) cachedPps = new Uint8Array(nalu);
            off += 4 + len;
          }
        }

        if (data.byteLength === 0) {
          throw new Error("Encoded MP4 video chunk is empty.");
        }

        const rawDesc = toUint8ArrayView(input.meta?.decoderConfig?.description);
        if (rawDesc && rawDesc.byteLength >= 7 && rawDesc[0] === 1) {
          latestObservedAvcC = new Uint8Array(rawDesc);
          if (!cachedAvcC) cachedAvcC = new Uint8Array(rawDesc);
        } else if (cachedSps && cachedPps && cachedSps.byteLength >= 4) {
          const built = buildAvcDecoderConfigRecord(cachedSps, cachedPps);
          latestObservedAvcC = built;
          if (!cachedAvcC) cachedAvcC = built;
        }

        if (chunkIndex === 1 && !emittedDecoderConfig && !cachedAvcC) {
          throw new Error("Missing H.264 avcC decoderConfig after first video chunk.");
        }

        // If hardware VTCompressionSession changed SPS/PPS on a subsequent IDR keyframe, inject updated SPS/PPS in-band
        // while keeping `stsd`'s `avcC` locked to Chunk 0!
        if (
          chunkIndex > 0 &&
          chunkType === "key" &&
          cachedAvcC &&
          latestObservedAvcC &&
          !areByteArraysEqual(latestObservedAvcC, cachedAvcC) &&
          !avccPayloadHasSpsPps(data)
        ) {
          const parsedParams = extractSpsPpsFromAvcC(latestObservedAvcC);
          if (parsedParams) {
            const prefix = encodeNalusToAvcc([
              ...parsedParams.spsList,
              ...parsedParams.ppsList,
            ]);
            data = prependAvccPrefix(prefix, data);
          }
        }

        // Emit decoderConfig strictly ONCE so mp4-muxer's `stsd` avcC never mutates mid-stream
        if (!emittedDecoderConfig && cachedAvcC) {
          meta = {
            decoderConfig: {
              codec: input.meta?.decoderConfig?.codec || opts.codec,
              codedWidth: input.meta?.decoderConfig?.codedWidth ?? opts.width,
              codedHeight: input.meta?.decoderConfig?.codedHeight ?? opts.height,
              description: new Uint8Array(cachedAvcC),
              colorSpace: cleanBt709,
            },
          };
          emittedDecoderConfig = true;
        }
      } else {
        if (data.byteLength === 0) {
          throw new Error("Encoded WebM video chunk is empty.");
        }
        if (input.meta?.decoderConfig) {
          const rawDesc = toUint8ArrayView(input.meta.decoderConfig.description);
          meta = {
            decoderConfig: {
              codec: input.meta.decoderConfig.codec || opts.codec,
              codedWidth: input.meta.decoderConfig.codedWidth ?? opts.width,
              codedHeight: input.meta.decoderConfig.codedHeight ?? opts.height,
              ...(rawDesc && rawDesc.byteLength > 0
                ? { description: new Uint8Array(rawDesc) }
                : {}),
              colorSpace: cleanBt709,
            },
          };
          emittedDecoderConfig = true;
        }
      }

      lastEmittedPtsUs = timestampUs;
      nextFallbackPtsUs = timestampUs + durationUs;
      chunkIndex++;

      return {
        data,
        type: chunkType,
        timestampUs,
        rawPresentationTimestampUs,
        durationUs,
        meta,
      };
    },
  };
}

function findAsciiSequence(buf: Uint8Array, ascii: string, fromIdx = 0): number {
  const needle = new Uint8Array(ascii.length);
  for (let i = 0; i < ascii.length; i++) needle[i] = ascii.charCodeAt(i);
  const limit = buf.byteLength - needle.length;
  for (let i = Math.max(0, fromIdx); i <= limit; i++) {
    let matched = true;
    for (let j = 0; j < needle.length; j++) {
      if (buf[i + j] !== needle[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return i;
  }
  return -1;
}

/**
 * Walks top-level ISO-BMFF boxes and returns the `moov` payload slice so config checks
 * never match accidental ASCII fourccs inside compressed `mdat` video/audio payloads.
 */
function findMp4MoovBoxSlice(mp4Bytes: Uint8Array): Uint8Array | null {
  if (mp4Bytes.byteLength < 8) return null;
  const view = new DataView(mp4Bytes.buffer, mp4Bytes.byteOffset, mp4Bytes.byteLength);
  let offset = 0;
  let guard = 0;
  while (offset + 8 <= mp4Bytes.byteLength && guard++ < 65536) {
    const size32 = view.getUint32(offset, false);
    const type = String.fromCharCode(
      mp4Bytes[offset + 4],
      mp4Bytes[offset + 5],
      mp4Bytes[offset + 6],
      mp4Bytes[offset + 7],
    );
    let boxSize = size32;
    let headerSize = 8;
    if (size32 === 1) {
      if (offset + 16 > mp4Bytes.byteLength) break;
      const hi = view.getUint32(offset + 8, false);
      const lo = view.getUint32(offset + 12, false);
      boxSize = hi * 4294967296 + lo;
      headerSize = 16;
    } else if (size32 === 0) {
      boxSize = mp4Bytes.byteLength - offset;
    }
    if (boxSize < headerSize || offset + boxSize > mp4Bytes.byteLength) {
      break;
    }
    if (type === "moov") {
      return mp4Bytes.subarray(offset + headerSize, offset + boxSize);
    }
    offset += boxSize;
  }
  return null;
}

/**
 * Verifies that a muxed MP4 contains an `mp4a` audio track with a pure 2..5-byte `esds`
 * AudioSpecificConfig descriptor (rejects silent 0-byte or double-wrapped >5-byte `esds` boxes).
 */
export function hasMp4NonEmptyEsdsAudioConfig(mp4Bytes: Uint8Array): boolean {
  const moovSlice = findMp4MoovBoxSlice(mp4Bytes);
  if (!moovSlice) return false;
  const mp4aIdx = findAsciiSequence(moovSlice, "mp4a");
  if (mp4aIdx < 0) return false;
  const esdsIdx = findAsciiSequence(moovSlice, "esds", mp4aIdx);
  if (esdsIdx < 4 || esdsIdx + 4 > moovSlice.byteLength) return false;

  const boxStart = esdsIdx - 4;
  const view = new DataView(moovSlice.buffer, moovSlice.byteOffset, moovSlice.byteLength);
  const boxSize = view.getUint32(boxStart, false);
  if (boxSize < 39 || boxStart + boxSize > moovSlice.byteLength) {
    return false;
  }

  // If mp4-muxer extended descriptor tags are used (`0x05 0x80 0x80 0x80 <len>`), confirm 2 <= len <= 5
  const boxSlice = moovSlice.subarray(boxStart, boxStart + boxSize);
  for (let i = 0; i <= boxSlice.byteLength - 5; i++) {
    if (
      boxSlice[i] === 0x05 &&
      boxSlice[i + 1] === 0x80 &&
      boxSlice[i + 2] === 0x80 &&
      boxSlice[i + 3] === 0x80
    ) {
      const descLen = boxSlice[i + 4];
      return descLen >= 2 && descLen <= 5;
    }
  }

  return true;
}

/**
 * Verifies both MP4 H.264 (`avc1` + `avcC` v1) and AAC (`mp4a` + valid `esds`) or Opus (`Opus` + `dOps`) headers.
 */
export function hasMp4ValidVideoAndAudioConfigs(
  mp4Bytes: Uint8Array,
  opts: { hasVideo: boolean; hasAudio: boolean; audioCodec?: "aac" | "opus" },
): boolean {
  const moovSlice = findMp4MoovBoxSlice(mp4Bytes);
  if (!moovSlice) return false;
  if (opts.hasVideo) {
    const avc1Idx = findAsciiSequence(moovSlice, "avc1");
    if (avc1Idx < 0) return false;
    const avcCIdx = findAsciiSequence(moovSlice, "avcC", avc1Idx);
    if (avcCIdx < 4 || avcCIdx + 5 > moovSlice.byteLength) return false;
    const boxStart = avcCIdx - 4;
    const view = new DataView(moovSlice.buffer, moovSlice.byteOffset, moovSlice.byteLength);
    const boxSize = view.getUint32(boxStart, false);
    if (boxSize < 15 || boxStart + boxSize > moovSlice.byteLength) {
      return false;
    }
    if (moovSlice[avcCIdx + 4] !== 1) {
      return false;
    }
  }
  if (opts.hasAudio) {
    if (opts.audioCodec === "opus") {
      const opusIdx = findAsciiSequence(moovSlice, "Opus");
      if (opusIdx < 0) return false;
      const dOpsIdx = findAsciiSequence(moovSlice, "dOps", opusIdx);
      if (dOpsIdx < 4) return false;
    } else if (!hasMp4NonEmptyEsdsAudioConfig(mp4Bytes)) {
      return false;
    }
  }
  return true;
}
