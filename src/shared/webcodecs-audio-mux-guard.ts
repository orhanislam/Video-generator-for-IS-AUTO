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
  if (data.byteLength > 9 && data[0] === 0xff && (data[1] & 0xf0) === 0xf0) {
    const hasCrc = (data[1] & 0x01) === 0;
    const headerLen = hasCrc ? 9 : 7;
    if (data.byteLength > headerLen) {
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
 * Normalizes WebCodecs AudioEncoder outputs against cross-platform hardware encoder quirks:
 * - Negative / non-zero priming timestamps on chunk #0 (AudioToolbox / MediaFoundation)
 * - Nullable or NaN `duration` (`chunk.duration === null`)
 * - ADTS headers inside MP4 AAC payloads
 * - Missing or `undefined` `decoderConfig.description` that would wipe out MP4 `esds` or crash WebM `CodecPrivate`
 */
export function createAudioChunkSanitizer(opts: {
  container: "mp4" | "webm";
  sampleRate: number;
  channels: number;
}) {
  let chunkIndex = 0;
  let firstRawPtsUs: number | null = null;
  let lastEmittedPtsUs = -1;
  let nextFallbackPtsUs = 0;
  let emittedCodecPrivate = false;

  const defaultSamples = opts.container === "mp4" ? 1024 : 960;
  const fallbackDurUs = Math.max(1, Math.round((defaultSamples / opts.sampleRate) * 1_000_000));

  return {
    sanitize(input: RawEncodedAudioChunkInput): SanitizedAudioChunk {
      const data =
        opts.container === "mp4" ? stripAdtsHeaderIfPresent(input.data) : input.data;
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

      if (lastEmittedPtsUs >= 0 && timestampUs < lastEmittedPtsUs) {
        timestampUs = lastEmittedPtsUs;
      }

      lastEmittedPtsUs = timestampUs;
      nextFallbackPtsUs = timestampUs + durationUs;
      chunkIndex++;

      const chunkType: "key" | "delta" = input.type === "delta" ? "delta" : "key";

      const rawDesc = toUint8ArrayView(input.meta?.decoderConfig?.description);
      const codecName = opts.container === "mp4" ? "mp4a.40.2" : "opus";
      let meta: SanitizedAudioChunk["meta"] = undefined;

      if (rawDesc && rawDesc.byteLength >= 2) {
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
        const fallbackDesc =
          opts.container === "mp4"
            ? buildAacLcAudioSpecificConfig(opts.sampleRate, opts.channels)
            : buildOpusHeadCodecPrivate(opts.channels, opts.sampleRate);
        meta = {
          decoderConfig: {
            codec: codecName,
            sampleRate: opts.sampleRate,
            numberOfChannels: opts.channels,
            description: fallbackDesc,
          },
        };
        emittedCodecPrivate = true;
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
 * Verifies that a muxed MP4 contains an `mp4a` audio track with a populated `esds`
 * AudioSpecificConfig descriptor (rejects silent 0-byte `esds` boxes).
 */
export function hasMp4NonEmptyEsdsAudioConfig(mp4Bytes: Uint8Array): boolean {
  const mp4aIdx = findAsciiSequence(mp4Bytes, "mp4a");
  if (mp4aIdx < 0) return false;
  const esdsIdx = findAsciiSequence(mp4Bytes, "esds", mp4aIdx);
  if (esdsIdx < 4 || esdsIdx + 4 > mp4Bytes.byteLength) return false;

  const boxStart = esdsIdx - 4;
  const view = new DataView(mp4Bytes.buffer, mp4Bytes.byteOffset, mp4Bytes.byteLength);
  const boxSize = view.getUint32(boxStart, false);
  if (boxSize < 39 || boxStart + boxSize > mp4Bytes.byteLength) {
    return false;
  }

  // If mp4-muxer extended descriptor tags are used (`0x05 0x80 0x80 0x80 <len>`), confirm len >= 2
  const boxSlice = mp4Bytes.subarray(boxStart, boxStart + boxSize);
  for (let i = 0; i <= boxSlice.byteLength - 5; i++) {
    if (
      boxSlice[i] === 0x05 &&
      boxSlice[i + 1] === 0x80 &&
      boxSlice[i + 2] === 0x80 &&
      boxSlice[i + 3] === 0x80
    ) {
      return boxSlice[i + 4] >= 2;
    }
  }

  return true;
}
