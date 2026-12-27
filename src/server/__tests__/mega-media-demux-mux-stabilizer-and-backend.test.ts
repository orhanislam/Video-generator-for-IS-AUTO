import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  decryptBinaryChunkAesGcm,
  decryptEnvelopeFromCloudQueue,
  encryptBinaryChunkAesGcm,
  encryptEnvelopeForCloudQueue,
  generateRandomMediaKeyB64,
} from "../../shared/cloud-queue-crypto.js";
import {
  extractRawAacFramesFromMp4Buffer,
  isLikelyMp4Container,
} from "../../shared/mp4-aac-extractor.js";
import {
  demuxMp4VideoTrack,
} from "../../shared/mp4-video-demuxer.js";
import {
  parseBulgarianListingDate,
  parseListingPriceEur,
} from "../../shared/price-tracker.js";
import {
  computeBorderSafeInscribedZoom,
  sanitizeAndAnalyzeVidstabTrf,
} from "../../shared/pro-stabilizer.js";
import {
  createAudioChunkSanitizer,
  createVideoChunkSanitizer,
  extractOrBuildAacAudioSpecificConfig,
  stripAdtsHeaderIfPresent,
} from "../../shared/webcodecs-audio-mux-guard.js";
import { reclassifyCachedCarGalleryPhotos } from "../photo-classifier.js";
import {
  decodeHtmlBuffer,
  extractBazarBgPageCards,
  parseBazarBgDetailHtml,
} from "../scraper.js";
import { deleteJob, RENDERS_DIR, saveJob } from "../storage.js";

// ---------------------------------------------------------------------------
// Synthetic ISO-BMFF / QuickTime Binary Box Builders
// ---------------------------------------------------------------------------
function makeBox(type: string, ...payloadParts: Uint8Array[]): Uint8Array {
  const payloadLen = payloadParts.reduce((s, p) => s + p.byteLength, 0);
  const total = 8 + payloadLen;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, total, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let off = 8;
  for (const p of payloadParts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function u32be(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, false);
  return b;
}

function i32be(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setInt32(0, v | 0, false);
  return b;
}

function u64be(v: number): Uint8Array {
  const b = new Uint8Array(8);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, Math.floor(v / 4294967296) >>> 0, false);
  dv.setUint32(4, v >>> 0, false);
  return b;
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const len = arrays.reduce((s, a) => s + a.byteLength, 0);
  const out = new Uint8Array(len);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.byteLength;
  }
  return out;
}

function buildEsdsBox(objectTypeIndication: number, asc: Uint8Array): Uint8Array {
  // FullBox version+flags (4 bytes) + ES_Descriptor (tag 0x03) + DecoderConfigDescriptor (tag 0x04) + DecoderSpecificInfo (tag 0x05)
  const tag05 = new Uint8Array([0x05, asc.byteLength, ...asc]);
  const tag04Body = new Uint8Array(13 + tag05.byteLength);
  tag04Body[0] = objectTypeIndication;
  tag04Body[1] = 0x15; // audioStream
  tag04Body.set(tag05, 13);
  const tag04 = new Uint8Array([0x04, tag04Body.byteLength, ...tag04Body]);
  const tag03Body = new Uint8Array(3 + tag04.byteLength);
  tag03Body.set(tag04, 3);
  const tag03 = new Uint8Array([0x03, tag03Body.byteLength, ...tag03Body]);
  return makeBox("esds", new Uint8Array(4), tag03);
}

function buildSyntheticAudioMp4(opts: {
  topBox?: string;
  qtVersion?: 0 | 2;
  v2FloatSampleRate?: number;
  v2Channels?: number;
  esds?: Uint8Array;
  emptyStcoWithValidCo64?: boolean;
  framePayload?: Uint8Array;
}): Uint8Array {
  const topType = opts.topBox || "ftyp";
  const ftyp = makeBox(topType, new TextEncoder().encode("isom\x00\x00\x02\x00isommp42"));
  const payload = opts.framePayload || new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]);

  let mp4aBody: Uint8Array;
  if (opts.qtVersion === 2) {
    // 28 base bytes + 36 v2 extension bytes = 64 bytes before child boxes
    const hdr = new Uint8Array(64);
    const dv = new DataView(hdr.buffer);
    dv.setUint16(6, 1, false); // data_reference_index
    dv.setUint16(8, 2, false); // qtVersion = 2!
    dv.setUint16(16, 3, false); // legacy placeholder field in v2
    dv.setUint16(18, 16, false);
    dv.setUint32(28, 72, false); // sizeofStructOnly
    dv.setFloat64(32, opts.v2FloatSampleRate ?? 48000.0, false);
    dv.setUint32(40, opts.v2Channels ?? 2, false);
    mp4aBody = opts.esds ? concatBytes(hdr, opts.esds) : hdr;
  } else {
    const hdr = new Uint8Array(28);
    const dv = new DataView(hdr.buffer);
    dv.setUint16(6, 1, false);
    dv.setUint16(8, 0, false);
    dv.setUint16(16, 2, false);
    dv.setUint16(18, 16, false);
    dv.setUint16(24, 44100, false);
    mp4aBody = opts.esds ? concatBytes(hdr, opts.esds) : hdr;
  }

  const mp4a = makeBox("mp4a", mp4aBody);
  const stsd = makeBox("stsd", new Uint8Array(4), u32be(1), mp4a);
  const stsz = makeBox("stsz", new Uint8Array(4), u32be(payload.byteLength), u32be(1));
  const stsc = makeBox("stsc", new Uint8Array(4), u32be(1), u32be(1), u32be(1), u32be(1));

  // Build temporary with placeholder offset, then patch exact mdat payload offset
  const buildWithChunkOffset = (mdatDataOffset: number) => {
    const stblChildren: Uint8Array[] = [stsd, stsz, stsc];
    if (opts.emptyStcoWithValidCo64) {
      stblChildren.push(makeBox("stco", new Uint8Array(4), u32be(0))); // 0 entries!
      stblChildren.push(makeBox("co64", new Uint8Array(4), u32be(1), u64be(mdatDataOffset)));
    } else {
      stblChildren.push(makeBox("stco", new Uint8Array(4), u32be(1), u32be(mdatDataOffset)));
    }
    const stbl = makeBox("stbl", ...stblChildren);
    const minf = makeBox("minf", stbl);
    const hdlr = makeBox("hdlr", new Uint8Array(8), new TextEncoder().encode("soun"), new Uint8Array(12));
    const mdia = makeBox("mdia", hdlr, minf);
    const tkhd = makeBox("tkhd", new Uint8Array(12), u32be(1), new Uint8Array(68));
    const trak = makeBox("trak", tkhd, mdia);
    const moov = makeBox("moov", trak);
    const mdat = makeBox("mdat", payload);
    return { bytes: concatBytes(ftyp, moov, mdat), actualOffset: ftyp.byteLength + moov.byteLength + 8 };
  };

  const pass1 = buildWithChunkOffset(0);
  return buildWithChunkOffset(pass1.actualOffset).bytes;
}

function buildSyntheticVideoMp4(opts: {
  emptyStcoWithValidCo64?: boolean;
  corruptFirstSampleOffset?: boolean;
  elstSegmentDurationTicks?: number;
}): Uint8Array {
  const ftyp = makeBox("ftyp", new TextEncoder().encode("isom\x00\x00\x02\x00isomavc1"));
  const sps = new Uint8Array([0x67, 0x64, 0x00, 0x28, 0xac, 0xd9, 0x40, 0x78, 0x02, 0x27, 0xe5, 0xc0]);
  const pps = new Uint8Array([0x68, 0xeb, 0xe3, 0xcb, 0x22, 0xc0]);
  const avcC = makeBox(
    "avcC",
    new Uint8Array([
      1, 0x64, 0x00, 0x28, 0xff, 0xe1,
      0x00, sps.byteLength, ...sps,
      1, 0x00, pps.byteLength, ...pps,
      0xfd, 0xf8, 0xf8, 0x00,
    ]),
  );
  const visHdr = new Uint8Array(78);
  const visDv = new DataView(visHdr.buffer);
  visDv.setUint16(6, 1, false);
  visDv.setUint16(24, 1080, false);
  visDv.setUint16(26, 1920, false);
  const avc1 = makeBox("avc1", visHdr, avcC);
  const stsd = makeBox("stsd", new Uint8Array(4), u32be(1), avc1);

  // 3 video samples: Sample #1 (keyframe, 8 bytes), Sample #2 (delta P-frame, 8 bytes), Sample #3 (keyframe, 8 bytes)
  const sampleBytes = new Uint8Array(24);
  for (let i = 0; i < 3; i++) {
    new DataView(sampleBytes.buffer).setUint32(i * 8, 4, false);
    sampleBytes[i * 8 + 4] = i === 1 ? 0x41 : 0x65;
  }

  const stsz = makeBox("stsz", new Uint8Array(4), u32be(0), u32be(3), u32be(8), u32be(8), u32be(8));
  const stsc = makeBox("stsc", new Uint8Array(4), u32be(1), u32be(1), u32be(1), u32be(1));
  const stts = makeBox("stts", new Uint8Array(4), u32be(1), u32be(3), u32be(1000)); // 3 samples @ 1000 ticks (1.0s each if timescale=1000)
  const stss = makeBox("stss", new Uint8Array(4), u32be(2), u32be(1), u32be(3)); // samples 1 and 3 are keyframes (sample 2 is delta!)

  const buildWithOffset = (mdatStart: number) => {
    const off0 = opts.corruptFirstSampleOffset ? 999_999_999 : mdatStart;
    const off1 = mdatStart + 8;
    const off2 = mdatStart + 16;

    const stblKids: Uint8Array[] = [stsd, stsz, stsc, stts, stss];
    if (opts.emptyStcoWithValidCo64) {
      stblKids.push(makeBox("stco", new Uint8Array(4), u32be(0)));
      stblKids.push(makeBox("co64", new Uint8Array(4), u32be(3), u64be(off0), u64be(off1), u64be(off2)));
    } else {
      stblKids.push(makeBox("stco", new Uint8Array(4), u32be(3), u32be(off0), u32be(off1), u32be(off2)));
    }

    const stbl = makeBox("stbl", ...stblKids);
    const minf = makeBox("minf", stbl);
    const hdlr = makeBox("hdlr", new Uint8Array(8), new TextEncoder().encode("vide"), new Uint8Array(12));
    // mdhd v0: version/flags(4) + creation(4) + mod(4) + timescale=1000(4) + duration=3000(4) + lang/predef(4)
    const mdhd = makeBox("mdhd", new Uint8Array(12), u32be(1000), u32be(3000), new Uint8Array(4));
    const mdia = makeBox("mdia", mdhd, hdlr, minf);

    const tkhdPayload = new Uint8Array(84);
    const tkDv = new DataView(tkhdPayload.buffer);
    tkDv.setUint32(12, 1, false); // track_id = 1
    tkDv.setInt32(40, 0x00010000, false); // identity matrix a
    tkDv.setInt32(56, 0x00010000, false); // identity matrix d
    tkDv.setInt32(72, 0x40000000, false); // identity matrix w
    const tkhd = makeBox("tkhd", tkhdPayload);

    const trakKids: Uint8Array[] = [tkhd];
    if (opts.elstSegmentDurationTicks) {
      const elst = makeBox(
        "elst",
        new Uint8Array(4),
        u32be(1),
        u32be(opts.elstSegmentDurationTicks),
        i32be(0),
        u32be(0x00010000),
      );
      trakKids.push(makeBox("edts", elst));
    }
    trakKids.push(mdia);

    const mvhd = makeBox("mvhd", new Uint8Array(12), u32be(1000), u32be(3000), new Uint8Array(80));
    const moov = makeBox("moov", mvhd, makeBox("trak", ...trakKids));
    const mdat = makeBox("mdat", sampleBytes);
    return { bytes: concatBytes(ftyp, moov, mdat), actualMdatStart: ftyp.byteLength + moov.byteLength + 8 };
  };

  const p1 = buildWithOffset(0);
  return buildWithOffset(p1.actualMdatStart).bytes;
}

async function main() {
  console.log("=== MEGA SUITE 3: MP4/MOV Demuxer, AAC Extractor, Mux Guard, Stabilizer & Backend Security ===");

  // ---------------------------------------------------------------------------
  // 1. MP4/MOV AAC Extractor: pdin/uuid/meta, QuickTime v2, MP3-in-MP4 Rejection, Implicit SBR & co64
  // ---------------------------------------------------------------------------
  console.log("1️⃣  Testing binary MP4/MOV AAC extractor (QuickTime v2, MP3-in-MP4 rejection, implicit SBR & co64)...");
  for (const validTop of ["ftyp", "moov", "wide", "pdin", "uuid", "meta"]) {
    assert.equal(
      isLikelyMp4Container(makeBox(validTop, new Uint8Array(16))),
      true,
      `Top-level ISO-BMFF box '${validTop}' must be recognized as MP4/MOV`,
    );
  }
  assert.equal(isLikelyMp4Container(new TextEncoder().encode("ID3\x04\x00\x00\x00\x00\x00\x10abcdef")), false);

  // QuickTime v2 float64 sampleRate (48000 Hz) + empty stco / valid co64
  const qtV2Mov = buildSyntheticAudioMp4({
    topBox: "wide",
    qtVersion: 2,
    v2FloatSampleRate: 48000.0,
    v2Channels: 2,
    emptyStcoWithValidCo64: true,
  });
  const extractedQtV2 = extractRawAacFramesFromMp4Buffer(qtV2Mov);
  assert.ok(extractedQtV2, "QuickTime v2 + empty stco / valid co64 must extract cleanly");
  assert.equal(extractedQtV2.sampleRate, 48000);
  assert.equal(extractedQtV2.numberOfChannels, 2);
  assert.equal(extractedQtV2.frames.length, 1);

  // MP3-in-MP4 (esds objectTypeIndication = 0x69 and 0x6B) MUST be rejected!
  for (const mp3Oti of [0x69, 0x6b]) {
    const mp3InMp4 = buildSyntheticAudioMp4({
      esds: buildEsdsBox(mp3Oti, new Uint8Array([0x12, 0x10])),
    });
    assert.equal(
      extractRawAacFramesFromMp4Buffer(mp3InMp4),
      null,
      `MP3-in-MP4 (oti=0x${mp3Oti.toString(16)}) must be rejected from raw AAC extraction`,
    );
  }

  // Implicit backward-compatible HE-AAC SBR (AOT=2 @ 24kHz srIdx=6, ch=2, syncExt=0x2b7, extAot=5, sbr=1, extSrIdx=3 -> 48kHz!)
  // Bitstream: 00010 (AOT=2) | 0110 (24kHz) | 0010 (2ch) | 000 (GASpec) => 0x13, 0x10
  // Next: 0x2b7 (01010110111) | 00101 (extAot=5) => 0x56, 0xe5
  // Next: 1 (sbr=1) | 0011 (48kHz idx=3) | 000 => 0x98
  const implicitSbrAsc = new Uint8Array([0x13, 0x10, 0x56, 0xe5, 0x98]);
  const implicitSbrMp4 = buildSyntheticAudioMp4({
    esds: buildEsdsBox(0x40, implicitSbrAsc),
  });
  const extractedSbr = extractRawAacFramesFromMp4Buffer(implicitSbrMp4);
  assert.ok(extractedSbr, "Valid AAC (0x40) with implicit SBR 0x2b7 must extract");
  assert.equal(
    extractedSbr.sampleRate,
    48000,
    `Implicit SBR 0x2b7 must preserve full 48000 Hz output rate instead of 24000 Hz core rate (got ${extractedSbr.sampleRate})`,
  );
  console.log("   ✔ QuickTime v2 float64, MP3-in-MP4 rejection, implicit SBR 48kHz & co64 fallback verified.");

  // ---------------------------------------------------------------------------
  // 2. MP4 Video Demuxer: Empty stco + co64 Fallback, Leading Keyframe Guard & elst Duration Cap
  // ---------------------------------------------------------------------------
  console.log("2️⃣  Testing binary MP4 video demuxer (co64 fallback, leading keyframe guard & elst duration cap)...");
  const vidMp4 = buildSyntheticVideoMp4({
    emptyStcoWithValidCo64: true,
    corruptFirstSampleOffset: true, // Sample 0 out-of-bounds -> Sample 1 is delta -> must skip to Sample 2 (keyframe)!
    elstSegmentDurationTicks: 1850, // 1.85s edited cap (vs 3.0s mdhd)
  });
  const demuxedTrack = demuxMp4VideoTrack(vidMp4);
  assert.ok(demuxedTrack, "Video track with empty stco + valid co64 must demux cleanly");
  assert.equal(
    demuxedTrack.samples.length,
    1,
    `Corrupt sample #0 + orphaned delta sample #1 must be dropped, leaving keyframe sample #2 (got ${demuxedTrack.samples.length})`,
  );
  assert.equal(
    demuxedTrack.samples[0].isKeyframe,
    true,
    "First sample fed to WebCodecs VideoDecoder must ALWAYS be a keyframe",
  );
  assert.ok(
    Math.abs(demuxedTrack.durationSec - 1.85) < 0.02,
    `elst segment_duration (1.85s) must cap mdhd duration (3.0s), got ${demuxedTrack.durationSec}`,
  );
  console.log("   ✔ Video demuxer co64 fallback, leading-delta drop & elst duration cap verified.");

  // ---------------------------------------------------------------------------
  // 3. WebCodecs Audio & Video Mux Guard Stress Tests
  // ---------------------------------------------------------------------------
  console.log("3️⃣  Testing WebCodecs audio/video mux guard (8-byte ADTS, AOT 29, monotonic PTS & AVCC in-band SPS/PPS)...");

  // Minimal 8-byte ADTS frame (7-byte header without CRC + 1-byte raw AAC silent frame 0x21)
  const adts8 = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x01, 0x1f, 0xfc, 0x21]);
  const stripped8 = stripAdtsHeaderIfPresent(adts8);
  assert.equal(stripped8.byteLength, 1);
  assert.equal(stripped8[0], 0x21);

  // Short-form tag 0x05 esds with HE-AACv2 AOT = 29 ((29 << 3) | 3 = 0xeb)
  const heAacV2Asc = new Uint8Array([0xeb, 0x08, 0x56, 0xe5, 0x98]);
  const shortEsdsAot29 = new Uint8Array([0x03, 0x09, 0x00, 0x00, 0x05, heAacV2Asc.byteLength, ...heAacV2Asc]);
  const unwrappedAot29 = extractOrBuildAacAudioSpecificConfig(shortEsdsAot29, 48000, 2);
  assert.deepEqual(Array.from(unwrappedAot29), Array.from(heAacV2Asc));

  // Strictly advancing audio PTS on duplicate / backwards hardware encoder timestamps
  const audioSanitizer = createAudioChunkSanitizer({
    container: "mp4",
    audioCodec: "aac",
    sampleRate: 48000,
    channels: 2,
  });
  const rawAudioTimestamps = [1000, 1000, 1000, 950, 22333, 22333];
  const sanitizedAudioPts: number[] = [];
  for (const ts of rawAudioTimestamps) {
    const chunk = audioSanitizer.sanitize({
      data: adts8,
      timestamp: ts,
      duration: 21333,
    });
    sanitizedAudioPts.push(chunk.timestampUs);
  }
  for (let i = 1; i < sanitizedAudioPts.length; i++) {
    assert.ok(
      sanitizedAudioPts[i] > sanitizedAudioPts[i - 1],
      `Audio PTS must strictly advance (${sanitizedAudioPts[i]} <= ${sanitizedAudioPts[i - 1]} at index ${i})`,
    );
  }

  // Length-prefixed AVCC chunk with in-band High-Profile SPS (type 7) + PPS (type 8) + IDR (type 5) and NO meta.description
  const spsHp = new Uint8Array([0x67, 100, 0x00, 0x2a, 0xac, 0xd9, 0x40, 0x78]);
  const ppsHp = new Uint8Array([0x68, 0xeb, 0xe3, 0xcb]);
  const idrSlice = new Uint8Array([0x65, 0x88, 0x84, 0x21, 0xa0]);
  const avccInBand = concatBytes(
    u32be(spsHp.byteLength),
    spsHp,
    u32be(ppsHp.byteLength),
    ppsHp,
    u32be(idrSlice.byteLength),
    idrSlice,
  );
  const videoSanitizer = createVideoChunkSanitizer({
    container: "mp4",
    width: 1080,
    height: 1920,
    fps: 60,
    codec: "avc1.64002a",
  });
  const vChunk0 = videoSanitizer.sanitize({
    data: avccInBand,
    type: "key",
    timestamp: 0,
    duration: 16667,
  });
  const synthDesc = vChunk0.meta?.decoderConfig?.description;
  assert.ok(synthDesc && synthDesc.byteLength >= 15, "Must synthesize avcC from length-prefixed AVCC in-band SPS/PPS");
  assert.equal(synthDesc[0], 1);
  assert.equal(synthDesc[1], 100, "Must preserve High Profile IDC 100");
  assert.deepEqual(
    Array.from(synthDesc.slice(-4)),
    [0xfd, 0xf8, 0xf8, 0x00],
    "High Profile avcC must append mandatory 4-byte chroma/bit-depth extension",
  );
  console.log("   ✔ 8-byte ADTS, HE-AACv2 AOT 29, strict audio PTS & AVCC in-band High-Profile avcC verified.");

  // ---------------------------------------------------------------------------
  // 4. 4-DOF Stabilizer 500x Zero-Black-Corner Property Proof & libvidstab List -1 Parser
  // ---------------------------------------------------------------------------
  console.log("4️⃣  Testing 4-DOF stabilizer 500x corner containment proof & libvidstab List -1 .trf parser...");
  for (let i = 0; i < 500; i++) {
    const aspect = i % 3 === 0 ? 9 / 16 : i % 3 === 1 ? 16 / 9 : 1.0;
    const ax = i % 2 === 0 ? 1.0 : 1.35;
    const ay = i % 4 === 0 ? 1.2 : 1.0;
    const txNorm = (((i * 37) % 200) - 100) / 500; // [-0.20, +0.20]
    const tyNorm = (((i * 53) % 200) - 100) / 500; // [-0.20, +0.20]
    const angleRad = ((((i * 29) % 160) - 80) / 80) * ((6 * Math.PI) / 180); // [-6°, +6°]
    const z = computeBorderSafeInscribedZoom(txNorm, tyNorm, angleRad, aspect, ax, ay);
    assert.ok(z >= 1.0 && Number.isFinite(z));

    // Forward warp is `p_vp = S(z) * R(angle) * (p_src + T)` where `T = (txNorm*aspect, tyNorm)`.
    // Every viewport corner `c_vp = (±0.5*aspect, ±0.5)` maps back to `p_src = R(-angle)*(c_vp / z) - T`.
    const halfW = 0.5 * aspect;
    const halfH = 0.5;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    for (const cx of [-halfW, halfW]) {
      for (const cy of [-halfH, halfH]) {
        const rx = (cx * cosA + cy * sinA) / z;
        const ry = (-cx * sinA + cy * cosA) / z;
        const srcX = rx - txNorm * aspect;
        const srcY = ry - tyNorm;
        assert.ok(
          Math.abs(srcX) <= halfW * ax + 1e-6 && Math.abs(srcY) <= halfH * ay + 1e-6,
          `Black corner breach at sample #${i}: src=(${srcX}, ${srcY}) vs bounds (±${halfW * ax}, ±${halfH * ay})`,
        );
      }
    }
  }

  const trfWithMinusOne = [
    "VID.STAB 1",
    "Frame 1 (List -1 [])",
    "Frame 2 (List 2 [(LM 2 -1 100 100 32 0.5 0.2),(LM 2 -1 150 100 32 0.5 0.3)])",
  ].join("\n");
  const trfRes = sanitizeAndAnalyzeVidstabTrf(trfWithMinusOne, 1080, 1920);
  assert.equal(trfRes.frameCount, 2, "Frame 1 (List -1 []) must be counted in frameCount");
  console.log("   ✔ 500/500 4-DOF corner containment proofs & libvidstab List -1 sentinel verified.");

  // ---------------------------------------------------------------------------
  // 5. Price Tracker, Scraper Guards (Comma Prices, Scale Ratio, <del> Price, ID.4 / Bluetooth 5.0)
  // ---------------------------------------------------------------------------
  console.log("5️⃣  Testing Price Tracker & Scraper guards (comma EUR/BGN, 01:18 ratio, <del> old price, ID.4)...");
  assert.equal(parseListingPriceEur("49,900 €"), 49900);
  assert.equal(parseListingPriceEur("125,900.50 EUR"), 125901);
  assert.equal(parseListingPriceEur("97,596 лв."), 49900);

  const scaleRatioDate = parseBulgarianListingDate("Публикувана на 08 декември 2026 г. модел мащаб 01:18");
  assert.ok(scaleRatioDate);
  assert.equal(
    scaleRatioDate.isNightlyAutoRenew,
    false,
    "'мащаб 01:18' must NOT trigger 01:xx nightly auto-renew!",
  );
  const realNightlyRenew = parseBulgarianListingDate("Обновена днес в 01:18 ч.");
  assert.ok(realNightlyRenew && realNightlyRenew.isNightlyAutoRenew === true);

  // Catalog card HTML with struck-through old price + monthly leasing badge
  const sampleCatalogHtml = `
    <html><body>
      <div class="listItemContainer">
        <a href="https://bazar.bg/obiava-55779911/mercedes-s500" title="Mercedes-Benz S 500 4MATIC">
          <img src="https://cdn.bazar.bg/hero.jpg" />
        </a>
        <div class="price"><del>64 900 €</del> <span class="lease">790 €/мес</span> 54,900 €</div>
        <div class="date">Днес в 14:20 ч.</div>
      </div>
    </body></html>
  `;
  const parsedCatalog = extractBazarBgPageCards(sampleCatalogHtml, 1);
  assert.equal(parsedCatalog.cards.length, 1);
  assert.equal(
    parsedCatalog.cards[0].priceEur,
    54900,
    `Must ignore <del>64 900 €</del> and 790 €/мес, picking live 54,900 € (got ${parsedCatalog.cards[0].priceEur})`,
  );

  // decodeHtmlBuffer: explicit UTF-8 Content-Type header wins even if page text mentions windows-1251
  const utf8MetaMention = Buffer.from(
    '<html><head><meta charset="windows-1251"></head><body>Автокъща ИС АУТО Варна</body></html>',
    "utf-8",
  );
  const decodedUtf8Header = decodeHtmlBuffer(utf8MetaMention, "text/html; charset=utf-8");
  assert.ok(decodedUtf8Header.includes("Автокъща ИС АУТО Варна"));

  // VW ID.4 + Bluetooth 5.0 must NOT fabricate 400cc / 5000cc engine displacement!
  const id4Html = `
    <html><head>
      <script type="application/ld+json">
        {"@type":"Car","name":"VW ID.4 Pro Performance Bluetooth 5.0","offers":{"price":"34900","priceCurrency":"EUR"}}
      </script>
    </head><body>
      <h1>VW ID.4 Pro Performance Bluetooth 5.0</h1>
      <div class="adParams"><div>Двигател</div><div>Електрически</div><div>Мощност</div><div>204 к.с.</div></div>
    </body></html>
  `;
  const parsedId4 = await parseBazarBgDetailHtml(id4Html, "https://bazar.bg/obiava-55112233/vw-id4");
  assert.ok(parsedId4);
  assert.equal(
    parsedId4.specs.displacementCc,
    0,
    `VW ID.4 Bluetooth 5.0 must have 0 cc displacement, got ${parsedId4.specs.displacementCc}`,
  );
  console.log("   ✔ Comma prices, 01:18 scale ratio guard, <del>/leasing strip, UTF-8 header & VW ID.4 verified.");

  // ---------------------------------------------------------------------------
  // 6. E2EE Cloud Queue Crypto Key-Length Guard & Storage/Classifier Path Containment
  // ---------------------------------------------------------------------------
  console.log("6️⃣  Testing E2EE AES-256 32-byte key enforcement & PHOTO_CACHE_DIR / RENDERS_DIR containment...");

  // Valid 32-byte AES-256 key round-trip
  const validKey32 = generateRandomMediaKeyB64();
  const samplePayload = new TextEncoder().encode("IS_AUTO_E2EE_MEDIA_CHUNK");
  const encryptedChunk = await encryptBinaryChunkAesGcm(samplePayload, validKey32);
  const decryptedChunk = await decryptBinaryChunkAesGcm(encryptedChunk, validKey32);
  assert.deepEqual(Array.from(decryptedChunk), Array.from(samplePayload));

  // Reject 16-byte (AES-128) and 24-byte (AES-192) keys!
  const weakKey16 = Buffer.alloc(16, 7).toString("base64");
  await assert.rejects(
    encryptBinaryChunkAesGcm(samplePayload, weakKey16),
    /32 байта/,
    "encryptBinaryChunkAesGcm must reject 16-byte AES-128 keys",
  );
  await assert.rejects(
    decryptBinaryChunkAesGcm(encryptedChunk, weakKey16),
    /32 байта/,
    "decryptBinaryChunkAesGcm must reject 16-byte AES-128 keys",
  );

  // Full ECDH P-256 + HMAC envelope round-trip + tamper rejection
  const kp = await globalThis.crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pubRawB64 = Buffer.from(await globalThis.crypto.subtle.exportKey("raw", kp.publicKey)).toString("base64");
  const privJwkJson = JSON.stringify(await globalThis.crypto.subtle.exportKey("jwk", kp.privateKey));
  const envMsg = await encryptEnvelopeForCloudQueue({ jobId: "job_mega_e2ee_1", fps: 60 }, pubRawB64, "hmac_secret_1");
  const decEnv = await decryptEnvelopeFromCloudQueue<{ jobId: string; fps: number }>(envMsg, privJwkJson, {
    authSecret: "hmac_secret_1",
    maxAgeMs: 60_000,
  });
  assert.equal(decEnv.jobId, "job_mega_e2ee_1");
  await assert.rejects(
    decryptEnvelopeFromCloudQueue(envMsg, privJwkJson, { authSecret: "wrong_secret" }),
    /невалиден HMAC подпис/,
  );

  // Path traversal containment: deleteJob must NEVER unlink a file outside RENDERS_DIR!
  const outsideSentinel = path.join(os.tmpdir(), `isauto-outside-sentinel-${Date.now()}.txt`);
  await fs.writeFile(outsideSentinel, "MUST_NOT_BE_DELETED", "utf-8");
  const safeInsideRender = path.join(RENDERS_DIR, `job_mega_containment_${Date.now()}.mp4`);
  await fs.mkdir(RENDERS_DIR, { recursive: true });
  await fs.writeFile(safeInsideRender, "TEMP_RENDER", "utf-8");

  const testJobId = `job_mega_guard_${Date.now()}`;
  await saveJob({
    id: testJobId,
    carId: "car_test",
    carTitle: "Test Car",
    status: "completed",
    progress: 100,
    message: "OK",
    createdAt: Date.now(),
    aspectRatio: "9:16",
    framingMode: "cinema_stage",
    ttsEngine: "google_free",
    videoFilePath: safeInsideRender,
    coverFilePath: outsideSentinel, // Malicious path pointing OUTSIDE RENDERS_DIR!
  } as any);
  await deleteJob(testJobId);

  const sentinelStillExists = await fs
    .stat(outsideSentinel)
    .then(() => true)
    .catch(() => false);
  const insideDeleted = await fs
    .stat(safeInsideRender)
    .then(() => false)
    .catch(() => true);
  await fs.unlink(outsideSentinel).catch(() => {});
  assert.equal(sentinelStillExists, true, "deleteJob MUST NOT delete files outside RENDERS_DIR!");
  assert.equal(insideDeleted, true, "deleteJob must delete valid artifacts inside RENDERS_DIR");

  // Photo classifier localCachePath traversal guard: pointing outside PHOTO_CACHE_DIR + invalid URL skips cleanly without reading arbitrary local files
  const traversalRes = await reclassifyCachedCarGalleryPhotos([
    {
      id: "p_trav",
      url: "http://127.0.0.1/blocked.jpg",
      localCachePath: path.resolve(process.cwd(), "package.json"),
      index: 0,
      zone: "exterior",
      zoneConfidence: 0.9,
      zoneReason: "test",
      environment: "outdoor_daylight",
      outdoorScore: 0.9,
      environmentReason: "test",
    },
  ]);
  assert.equal(traversalRes.photos.length, 0, "localCachePath outside PHOTO_CACHE_DIR must NOT be read");
  console.log("   ✔ E2EE 32-byte key enforcement, P-256 HMAC & RENDERS_DIR / PHOTO_CACHE_DIR containment verified.");

  console.log("\n✅ MEGA SUITE 3 PASSED 100%!");
}

main().catch((err) => {
  console.error("❌ MEGA SUITE 3 FAILED:", err);
  process.exit(1);
});
