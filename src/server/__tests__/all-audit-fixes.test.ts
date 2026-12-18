import assert from "node:assert/strict";
import {
  extractAdtsAacFromMp4Buffer,
  extractRawAacFramesFromMp4Buffer,
} from "../../shared/mp4-aac-extractor.js";
import { demuxMp4VideoTrack } from "../../shared/mp4-video-demuxer.js";
import {
  hasMp4NonEmptyEsdsAudioConfig,
  hasMp4ValidVideoAndAudioConfigs,
  stripAdtsHeaderIfPresent,
} from "../../shared/webcodecs-audio-mux-guard.js";
import {
  buildClauseSyncedShotTimeline,
  mergeClauseWithNextInSegment,
  removeClauseFromSegment,
  updateClauseTextInSegment,
} from "../../shared/script-sync.js";
import {
  alignAcousticPcmToSpokenTokens,
  buildSingleTextDisplayToSpokenMap,
} from "../../shared/acoustic-subtitle-aligner.js";
import { evaluateCinemaColorScienceRgb } from "../../shared/cinema-pro-fx.js";
import { estimateFramePairSimilarityMotion } from "../../shared/pro-stabilizer.js";
import {
  applyManualMaskBrushStroke,
  resetManualMaskEdits,
  segmentCarPhotoFromRgba,
} from "../../client/photo-studio-masking.js";
import { deduplicateBatchFilenames } from "../../client/photo-studio-export.js";
import { rankGeminiModels } from "../../shared/gemini-model-resolver.js";
import { formatRelativeDaysBg, parseListingPriceEur } from "../../shared/price-tracker.js";
import { normalizeBulgarianCarTextForStudioTts } from "../../shared/bulgarian-tts-normalizer.js";
import type { ResolvedColorGradeUniforms } from "../../shared/clip-director-engine.js";
import type { ClassifiedPhoto, ScriptSegment } from "../../shared/types.js";

function makeBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.byteLength, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function makeFullBox(type: string, version: number, flags: number, body: Uint8Array): Uint8Array {
  const header = new Uint8Array(4 + body.byteLength);
  header[0] = version & 0xff;
  header[1] = (flags >>> 16) & 0xff;
  header[2] = (flags >>> 8) & 0xff;
  header[3] = flags & 0xff;
  header.set(body, 4);
  return makeBox(type, header);
}

function buildMinimalFmp4WithTrackMismatch(): Uint8Array {
  const ftyp = makeBox("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1]));

  // Audio track with trackId = 2 and 5.1 channelConfig=6 (ASC: 0x11 0xB0 -> obj=2, srIdx=3 (48kHz), ch=6)
  const tkhdBody = new Uint8Array(80);
  new DataView(tkhdBody.buffer).setUint32(8, 2, false); // trackId = 2
  const tkhd = makeFullBox("tkhd", 0, 3, tkhdBody);

  const mdhdBody = new Uint8Array(20);
  new DataView(mdhdBody.buffer).setUint32(8, 48000, false); // timescale = 48000
  const mdhd = makeFullBox("mdhd", 0, 0, mdhdBody);

  const hdlrBody = new Uint8Array(12);
  hdlrBody[4] = "s".charCodeAt(0);
  hdlrBody[5] = "o".charCodeAt(0);
  hdlrBody[6] = "u".charCodeAt(0);
  hdlrBody[7] = "n".charCodeAt(0);
  const hdlr = makeFullBox("hdlr", 0, 0, hdlrBody);

  // esds containing AudioSpecificConfig 0x11 0xB0 (AAC-LC, 48kHz, 6 channels)
  const esdsPayload = new Uint8Array([
    0x03, 0x19, 0x00, 0x02, 0x00,
    0x04, 0x11, 0x40, 0x15, 0x00, 0x00, 0x00, 0x00, 0x01, 0xf4, 0x00, 0x00, 0x01, 0xf4, 0x00,
    0x05, 0x02, 0x11, 0xb0,
    0x06, 0x01, 0x02,
  ]);
  const esds = makeFullBox("esds", 0, 0, esdsPayload);
  const mp4aHead = new Uint8Array(28);
  new DataView(mp4aHead.buffer).setUint16(16, 6, false); // channelCount = 6
  new DataView(mp4aHead.buffer).setUint16(24, 48000, false);
  const mp4a = makeBox("mp4a", concatBytes(mp4aHead, esds));
  const stsdBody = concatBytes(new Uint8Array([0, 0, 0, 1]), mp4a);
  const stsd = makeFullBox("stsd", 0, 0, stsdBody);
  const stbl = makeBox("stbl", stsd);
  const minf = makeBox("minf", stbl);
  const mdia = makeBox("mdia", concatBytes(mdhd, hdlr, minf));
  const trak = makeBox("trak", concatBytes(tkhd, mdia));
  const moov = makeBox("moov", trak);

  // Fragment with ONLY a SINGLE traf belonging to video track_ID = 1 (NOT audio track 2!)
  const tfhdBody = new Uint8Array(4);
  new DataView(tfhdBody.buffer).setUint32(0, 1, false); // track_ID = 1 (video!)
  const tfhd = makeFullBox("tfhd", 0, 0, tfhdBody);

  const samplePayload = new Uint8Array([0x21, 0x00, 0x49, 0x90, 0x02, 0x19, 0x00, 0x23]);
  const trunBody = new Uint8Array(12);
  const trunDv = new DataView(trunBody.buffer);
  trunDv.setUint32(0, 1, false); // sampleCount = 1
  trunDv.setInt32(4, 0, false); // placeholder dataOffset
  trunDv.setUint32(8, samplePayload.byteLength, false);
  const trunPlaceholder = makeFullBox("trun", 0, 0x000201, trunBody); // data-offset + sample-size
  const trafPlaceholder = makeBox("traf", concatBytes(tfhd, trunPlaceholder));
  const moofPlaceholder = makeBox("moof", trafPlaceholder);
  trunDv.setInt32(4, moofPlaceholder.byteLength + 8, false);
  const trun = makeFullBox("trun", 0, 0x000201, trunBody);
  const traf = makeBox("traf", concatBytes(tfhd, trun));
  const moof = makeBox("moof", traf);
  const mdat = makeBox("mdat", samplePayload);

  return concatBytes(ftyp, moov, moof, mdat);
}

function buildMinimalFmp4WithAudio51AndOversizedFrame(): Uint8Array {
  const ftyp = makeBox("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1]));
  const tkhdBody = new Uint8Array(80);
  new DataView(tkhdBody.buffer).setUint32(8, 2, false);
  const tkhd = makeFullBox("tkhd", 0, 3, tkhdBody);

  const mdhdBody = new Uint8Array(20);
  new DataView(mdhdBody.buffer).setUint32(8, 48000, false);
  const mdhd = makeFullBox("mdhd", 0, 0, mdhdBody);

  const hdlrBody = new Uint8Array(12);
  hdlrBody[4] = "s".charCodeAt(0);
  hdlrBody[5] = "o".charCodeAt(0);
  hdlrBody[6] = "u".charCodeAt(0);
  hdlrBody[7] = "n".charCodeAt(0);
  const hdlr = makeFullBox("hdlr", 0, 0, hdlrBody);

  // AudioSpecificConfig: AAC-LC (2), 48kHz (idx 3), 5.1 surround (channelConfig = 6)
  // bits: 00010 0011 0110 000 => 0x11 0xB0
  const esdsPayload = new Uint8Array([
    0x03, 0x19, 0x00, 0x02, 0x00,
    0x04, 0x11, 0x40, 0x15, 0x00, 0x00, 0x00, 0x00, 0x01, 0xf4, 0x00, 0x00, 0x01, 0xf4, 0x00,
    0x05, 0x02, 0x11, 0xb0,
    0x06, 0x01, 0x02,
  ]);
  const esds = makeFullBox("esds", 0, 0, esdsPayload);
  const mp4aHead = new Uint8Array(28);
  new DataView(mp4aHead.buffer).setUint16(16, 6, false);
  new DataView(mp4aHead.buffer).setUint16(24, 48000, false);
  const mp4a = makeBox("mp4a", concatBytes(mp4aHead, esds));
  const stsd = makeFullBox("stsd", 0, 0, concatBytes(new Uint8Array([0, 0, 0, 1]), mp4a));

  const validFrame = new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]);
  const oversizedFrame = new Uint8Array(8200); // > 8191 - 7 ADTS max!
  oversizedFrame.fill(0x55);
  const mdatPayload = concatBytes(validFrame, oversizedFrame);

  const stszBody = new Uint8Array(16);
  const stszDv = new DataView(stszBody.buffer);
  stszDv.setUint32(0, 0, false); // sampleSize = 0 (variable)
  stszDv.setUint32(4, 2, false); // 2 samples
  stszDv.setUint32(8, validFrame.byteLength, false);
  stszDv.setUint32(12, oversizedFrame.byteLength, false);
  const stsz = makeFullBox("stsz", 0, 0, stszBody);

  const stscBody = new Uint8Array(16);
  const stscDv = new DataView(stscBody.buffer);
  stscDv.setUint32(0, 1, false);
  stscDv.setUint32(4, 1, false);
  stscDv.setUint32(8, 2, false);
  stscDv.setUint32(12, 1, false);
  const stsc = makeFullBox("stsc", 0, 0, stscBody);

  // Build once to compute mdat offset
  const makeFile = (chunkOffset: number) => {
    const stcoBody = new Uint8Array(8);
    new DataView(stcoBody.buffer).setUint32(0, 1, false);
    new DataView(stcoBody.buffer).setUint32(4, chunkOffset, false);
    const stco = makeFullBox("stco", 0, 0, stcoBody);
    const stbl = makeBox("stbl", concatBytes(stsd, stsc, stsz, stco));
    const minf = makeBox("minf", stbl);
    const mdia = makeBox("mdia", concatBytes(mdhd, hdlr, minf));
    const trak = makeBox("trak", concatBytes(tkhd, mdia));
    const moov = makeBox("moov", trak);
    const mdat = makeBox("mdat", mdatPayload);
    return { moov, bytes: concatBytes(ftyp, moov, mdat) };
  };
  const probe = makeFile(0);
  const actualMdatDataOffset = ftyp.byteLength + probe.moov.byteLength + 8;
  return makeFile(actualMdatDataOffset).bytes;
}

function buildHigh10AvcFmp4WithNonZeroTfdt(): Uint8Array {
  const ftyp = makeBox("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1]));

  const tkhdBody = new Uint8Array(80);
  new DataView(tkhdBody.buffer).setUint32(8, 1, false);
  new DataView(tkhdBody.buffer).setUint32(72, 1920 << 16, false);
  new DataView(tkhdBody.buffer).setUint32(76, 1080 << 16, false);
  const tkhd = makeFullBox("tkhd", 0, 3, tkhdBody);

  const mdhdBody = new Uint8Array(20);
  new DataView(mdhdBody.buffer).setUint32(8, 1000, false); // timescale = 1000
  const mdhd = makeFullBox("mdhd", 0, 0, mdhdBody);

  const hdlrBody = new Uint8Array(12);
  hdlrBody[4] = "v".charCodeAt(0);
  hdlrBody[5] = "i".charCodeAt(0);
  hdlrBody[6] = "d".charCodeAt(0);
  hdlrBody[7] = "e".charCodeAt(0);
  const hdlr = makeFullBox("hdlr", 0, 0, hdlrBody);

  // High 10 avcC (profile_idc = 110 -> High 10, bit_depth_luma_minus8 = 2 -> 10-bit)
  const sps = new Uint8Array([0x67, 0x6e, 0x00, 0x28, 0xac]);
  const pps = new Uint8Array([0x68, 0xee, 0x3c, 0x80]);
  const avcCBody = new Uint8Array([
    1, // configurationVersion
    110, // AVCProfileIndication = High 10
    0x00, // profile_compatibility
    40, // AVCLevelIndication = 4.0
    0xff, // lengthSizeMinusOne = 3 (4-byte NAL lengths)
    0xe1, // numOfSequenceParameterSets = 1
    0, sps.byteLength, ...sps,
    1, // numOfPictureParameterSets = 1
    0, pps.byteLength, ...pps,
    0xfd, // chroma_format = 1 (4:2:0)
    0xfa, // bit_depth_luma_minus8 = 2 (10-bit!)
    0xfa, // bit_depth_chroma_minus8 = 2
    0,
  ]);
  const avcC = makeBox("avcC", avcCBody);
  const avc1Head = new Uint8Array(78);
  new DataView(avc1Head.buffer).setUint16(24, 1920, false);
  new DataView(avc1Head.buffer).setUint16(26, 1080, false);
  const avc1 = makeBox("avc1", concatBytes(avc1Head, avcC));
  const stsd = makeFullBox("stsd", 0, 0, concatBytes(new Uint8Array([0, 0, 0, 1]), avc1));
  const stbl = makeBox("stbl", stsd);
  const minf = makeBox("minf", stbl);
  const mdia = makeBox("mdia", concatBytes(mdhd, hdlr, minf));
  const trak = makeBox("trak", concatBytes(tkhd, mdia));
  const moov = makeBox("moov", trak);

  // moof with non-zero tfdt = 100_000 (100 seconds!) and 2 samples of 500ms each (total span = 1.0s)
  const tfhdBody = new Uint8Array(4);
  new DataView(tfhdBody.buffer).setUint32(0, 1, false);
  const tfhd = makeFullBox("tfhd", 0, 0, tfhdBody);

  const tfdtBody = new Uint8Array(4);
  new DataView(tfdtBody.buffer).setUint32(0, 100_000, false); // 100.0s baseMediaDecodeTime
  const tfdt = makeFullBox("tfdt", 0, 0, tfdtBody);

  const sample1 = new Uint8Array([0, 0, 0, 4, 0x65, 0x88, 0x84, 0x01]);
  const sample2 = new Uint8Array([0, 0, 0, 4, 0x41, 0x9a, 0x22, 0x02]);
  const mdatPayload = concatBytes(sample1, sample2);

  // trun flags: 0x000301 (data-offset + sample-duration + sample-size)
  const trunBody = new Uint8Array(8 + 2 * 8);
  const trunDv = new DataView(trunBody.buffer);
  trunDv.setUint32(0, 2, false);
  trunDv.setInt32(4, 0, false);
  // sample 1: dur=500, size=8
  trunDv.setUint32(8, 500, false);
  trunDv.setUint32(12, sample1.byteLength, false);
  // sample 2: dur=500, size=8
  trunDv.setUint32(16, 500, false);
  trunDv.setUint32(20, sample2.byteLength, false);
  const trunPlaceholder = makeFullBox("trun", 0, 0x000301, trunBody);
  const moofPlaceholder = makeBox("moof", makeBox("traf", concatBytes(tfhd, tfdt, trunPlaceholder)));
  trunDv.setInt32(4, moofPlaceholder.byteLength + 8, false);
  const trun = makeFullBox("trun", 0, 0x000301, trunBody);
  const moof = makeBox("moof", makeBox("traf", concatBytes(tfhd, tfdt, trun)));
  const mdat = makeBox("mdat", mdatPayload);

  return concatBytes(ftyp, moov, moof, mdat);
}

async function main() {
  console.log("1. Testing MP4 AAC extractor fMP4 trackId filter, surround 5.1 ADTS, and >8191 frame guard...");
  const mismatchMp4 = buildMinimalFmp4WithTrackMismatch();
  const mismatchExtracted = extractRawAacFramesFromMp4Buffer(mismatchMp4);
  assert.equal(
    mismatchExtracted,
    null,
    "Single-traf video trackId=1 must NOT be extracted as audio trackId=2 frames",
  );

  const surroundAndOversizedMp4 = buildMinimalFmp4WithAudio51AndOversizedFrame();
  const adts = extractAdtsAacFromMp4Buffer(surroundAndOversizedMp4);
  assert.ok(adts, "Valid 5.1 AAC frame should be extracted to ADTS");
  // Expect ONLY the valid 6-byte frame + 7-byte ADTS header = 13 bytes (oversized 8200-byte frame skipped!)
  assert.equal(adts.byteLength, 13, "Oversized >8191-byte AAC frame must be skipped safely");
  const channelCfg = ((adts[2] & 0x01) << 2) | ((adts[3] >> 6) & 0x03);
  assert.equal(channelCfg, 6, "ADTS header must preserve 5.1 channelConfig=6");
  console.log("   ✔ MP4 AAC extractor verified.");

  console.log("2. Testing MP4 video demuxer High-10 avcC bitDepth & non-zero tfdt PTS rebasing...");
  const high10Mp4 = buildHigh10AvcFmp4WithNonZeroTfdt();
  const demuxed = demuxMp4VideoTrack(high10Mp4);
  assert.ok(demuxed, "High 10 fMP4 should demux cleanly");
  assert.equal(demuxed.bitDepthLuma, 10, "High 10 avcC bit_depth_luma_minus8=2 must set bitDepthLuma=10");
  assert.equal(demuxed.isHdrOrDolbyVision, true, "10-bit High 10 avcC must set isHdrOrDolbyVision=true");
  assert.equal(demuxed.samples.length, 2);
  assert.equal(demuxed.samples[0].ptsUs, 0, "Non-zero tfdt must rebase first sample PTS to 0");
  assert.equal(demuxed.samples[1].ptsUs, 500_000, "Second sample PTS must be 500ms after rebase");
  assert.ok(
    Math.abs(demuxed.durationSec - 1.0) < 0.01,
    `Expected ~1.0s duration after tfdt rebase, got ${demuxed.durationSec}`,
  );
  console.log("   ✔ MP4 video demuxer verified.");

  console.log("3. Testing WebCodecs ADTS stripping false-positive guard & moov-only config inspection...");
  // Raw AAC payload starting with 0xFF 0xF1 but bogus ADTS frame length (not equal to byteLength=16)
  const fakeAdtsLikeRawAac = new Uint8Array([
    0xff, 0xf1, 0x50, 0x80, 0x09, 0x9f, 0xfc, 0x21, 0x10, 0x04, 0x60, 0xaa, 0xbb, 0xcc, 0xdd, 0xee,
  ]);
  const untouched = stripAdtsHeaderIfPresent(fakeAdtsLikeRawAac);
  assert.equal(
    untouched.byteLength,
    fakeAdtsLikeRawAac.byteLength,
    "Raw AAC starting with 0xFF 0xF1 with mismatched 13-bit ADTS length must NOT be stripped",
  );
  // Real 7-byte ADTS header for total length 13 bytes
  const realAdtsPacket = adts!;
  const stripped = stripAdtsHeaderIfPresent(realAdtsPacket);
  assert.equal(stripped.byteLength, 6, "Valid ADTS frame with matching 13-bit length must strip 7-byte header");

  // Craft an MP4 with empty moov and fake 'esds' / 'avcC' ASCII inside mdat -> MUST return false!
  const fakeMdatPayload = new Uint8Array([
    0x00, 0x00, 0x00, 0x20,
    ...Buffer.from("avcC"), 0x01, 0x64, 0x00, 0x28,
    ...Buffer.from("esds"), 0x00, 0x00, 0x00, 0x00, 0x05, 0x02, 0x11, 0x90,
  ]);
  const spoofedMp4 = concatBytes(
    makeBox("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1])),
    makeBox("moov", new Uint8Array(16)),
    makeBox("mdat", fakeMdatPayload),
  );
  assert.equal(
    hasMp4NonEmptyEsdsAudioConfig(spoofedMp4),
    false,
    "esds bytes inside mdat must NOT fool moov audio config validator",
  );
  assert.equal(
    hasMp4ValidVideoAndAudioConfigs(spoofedMp4, {
      hasVideo: true,
      hasAudio: true,
      audioCodec: "aac",
    }),
    false,
    "avcC/esds inside mdat must NOT pass moov config validator",
  );
  console.log("   ✔ WebCodecs mux guard verified.");

  console.log("4. Testing script-sync short splits, userMerged preservation, and clause edit/remove...");
  const photos: ClassifiedPhoto[] = [
    {
      id: "p1",
      index: 0,
      url: "https://example.com/1.jpg",
      zone: "exterior",
      zoneConfidence: 0.99,
      zoneReason: "test",
      environment: "outdoor_daylight",
      outdoorScore: 0.95,
      environmentReason: "test",
      shotTag: "ext_front_34",
    },
    {
      id: "p2",
      index: 1,
      url: "https://example.com/2.jpg",
      zone: "exterior",
      zoneConfidence: 0.99,
      zoneReason: "test",
      environment: "outdoor_daylight",
      outdoorScore: 0.95,
      environmentReason: "test",
      shotTag: "ext_rear_34",
    },
  ];
  const shortSeg: ScriptSegment = {
    id: "seg_short",
    order: 0,
    label: "Test",
    zone: "exterior",
    text: "Първа фраза, втора фраза, трета фраза.",
    startSec: 0,
    endSec: 0.4,
    durationSec: 0.4,
    assignedPhotoIds: ["p1", "p2"],
  };
  const shortPlan = buildClauseSyncedShotTimeline({ photos }, [shortSeg], []);
  assert.ok(shortPlan.length >= 1);
  for (const slot of shortPlan) {
    assert.ok(
      slot.endSec > slot.startSec,
      `Slot endSec must exceed startSec (got ${slot.startSec}..${slot.endSec})`,
    );
  }
  assert.ok(Math.abs(shortPlan[shortPlan.length - 1].endSec - 0.4) < 0.015);

  const longSeg: ScriptSegment = {
    id: "seg_merge",
    order: 0,
    label: "Merge",
    zone: "exterior",
    text: "Представяме ви страхотен автомобил с отлична история, с пълна сервизна книжка и оригинални джанти.",
    startSec: 0,
    endSec: 8.5,
    durationSec: 8.5,
    assignedPhotoIds: ["p1", "p2"],
  };
  const beforeMerge = buildClauseSyncedShotTimeline({ photos }, [longSeg], []);
  assert.ok(beforeMerge.length >= 2, "Long segment should initially have >= 2 clauses");
  assert.ok(beforeMerge[0].clausePinKey, "First clause must have a clausePinKey");
  const mergedSeg = mergeClauseWithNextInSegment(
    longSeg,
    beforeMerge[0].clausePinKey!,
  );
  const afterMerge = buildClauseSyncedShotTimeline({ photos }, [mergedSeg], []);
  assert.ok(
    afterMerge.length < beforeMerge.length,
    `Merged clause must stay merged even if >4.2s (before=${beforeMerge.length}, after=${afterMerge.length})`,
  );

  // Test updateClauseTextInSegment boundary matching (word "авто" must NOT match inside "автомобил")
  const editSeg: ScriptSegment = {
    id: "seg_edit",
    order: 0,
    label: "Edit",
    zone: "exterior",
    text: "Уникален автомобил, авто и комфорт.",
    assignedPhotoIds: ["p1"],
  };
  const updatedSeg = updateClauseTextInSegment(editSeg, "авто", "лукс");
  assert.ok(
    updatedSeg.text.includes("автомобил") && updatedSeg.text.includes("лукс"),
    `updateClauseTextInSegment must not corrupt substring 'автомобил': ${updatedSeg.text}`,
  );
  const removedSeg = removeClauseFromSegment(
    { ...editSeg, text: "Първа част, втора част." },
    "втора част",
  );
  assert.ok(
    !removedSeg.text.endsWith(",") && removedSeg.text.includes("Първа част"),
    `removeClauseFromSegment must clean stray punctuation: ${removedSeg.text}`,
  );
  console.log("   ✔ script-sync verified.");

  console.log("5. Testing acoustic-subtitle-aligner strict monotonicity on tight word packing...");
  const sr = 16000;
  const pcm = new Float32Array(Math.round(sr * 0.45));
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = 0.25 * Math.sin((2 * Math.PI * 300 * i) / sr);
  }
  const tightMap = buildSingleTextDisplayToSpokenMap("едно две три четири пет шест седем осем");
  const aligned = alignAcousticPcmToSpokenTokens(pcm, sr, tightMap.flatSpokenTokens);
  assert.equal(aligned.length, tightMap.flatSpokenTokens.length);
  for (let i = 0; i < aligned.length; i++) {
    assert.ok(aligned[i].end > aligned[i].start, `Word ${i} must have positive duration`);
    if (i > 0) {
      assert.ok(
        aligned[i].start >= aligned[i - 1].start,
        `Word ${i} start must be monotonic`,
      );
    }
  }
  console.log("   ✔ acoustic-subtitle-aligner verified.");

  console.log("6. Testing cinema-pro-fx smooth C2 filmic shoulder & pure white/black preservation...");
  const hotGrade: ResolvedColorGradeUniforms = {
    enabled: true,
    presetId: "luxury_auto_cinema",
    exposure: 0.85,
    contrast: 0.1,
    highlights: 0,
    shadows: 0,
    temperature: 0,
    tint: 0,
    vibrance: 0,
    saturation: 0,
    clarity: 0,
    vignette: 0,
    filmicScurve: 0.9,
    shadowTintRgb: [0, 0, 0],
    highlightTintRgb: [0, 0, 0],
    skinProtection: true,
  };
  const black = evaluateCinemaColorScienceRgb(0, 0, 0, hotGrade);
  assert.deepEqual(black, [0, 0, 0], "Pure black must map exactly to [0,0,0]");
  const white = evaluateCinemaColorScienceRgb(1, 1, 1, hotGrade);
  assert.deepEqual(white, [1, 1, 1], "Pure white must map exactly to [1,1,1]");
  // Under +0.85 EV exposure, 0.92 and 0.98 push well above linear 1.0 — true C2 shoulder must compress smoothly < 1.0 without hard-clipping both to 1.0!
  const hi1 = evaluateCinemaColorScienceRgb(0.92, 0.92, 0.92, hotGrade);
  const hi2 = evaluateCinemaColorScienceRgb(0.98, 0.98, 0.98, hotGrade);
  assert.ok(
    hi2[0] > hi1[0] && hi2[0] < 0.9999,
    `Super-white highlights under +0.85 EV must compress monotonically below 1.0 (no hard clip): ${hi1[0]} -> ${hi2[0]}`,
  );
  console.log("   ✔ cinema-pro-fx verified.");

  console.log("7. Testing pro-stabilizer 9:16 portrait probe (48x85) with patchHalf=3, maxSearchPx=6...");
  const pw = 48;
  const ph = 85;
  // Deterministic non-periodic textured scene (avoids periodic sine-wave aliasing in 7x7 patches)
  const blobs = Array.from({ length: 42 }, (_, i) => ({
    x: ((i * 37 + 11) % (pw + 16)) - 8,
    y: ((i * 53 + 7) % (ph + 16)) - 8,
    amp: i % 2 === 0 ? 75 : -75,
    r2: 9 + (i % 5) * 4,
  }));
  const makePattern = (shiftX: number, shiftY: number) => {
    const buf = new Uint8Array(pw * ph);
    for (let y = 0; y < ph; y++) {
      for (let x = 0; x < pw; x++) {
        const sx = x - shiftX;
        const sy = y - shiftY;
        let v = 128 + ((sx * 2.1 + sy * 0.9) % 19) - 9;
        for (const b of blobs) {
          const dx = sx - b.x;
          const dy = sy - b.y;
          v += b.amp * Math.exp(-(dx * dx + dy * dy) / b.r2);
        }
        buf[y * pw + x] = Math.max(0, Math.min(255, Math.round(v)));
      }
    }
    return buf;
  };
  const f0 = makePattern(0, 0);
  const f1 = makePattern(2, -1);
  const mot = estimateFramePairSimilarityMotion(f0, f1, pw, ph, { maxSearchPx: 6, patchHalf: 3 });
  assert.ok(mot.confidence > 0.3, `9:16 portrait probe 48x85 must succeed, got confidence=${mot.confidence}`);
  assert.ok(Math.abs(mot.dx - 2) < 0.6 && Math.abs(mot.dy - -1) < 0.6, `Expected (2,-1), got (${mot.dx.toFixed(2)}, ${mot.dy.toFixed(2)})`);
  console.log("   ✔ pro-stabilizer 9:16 portrait probe verified.");

  console.log("8. Testing photo-studio-masking non-destructive brush + resetManualMaskEdits...");
  const mw = 96;
  const mh = 64;
  const rgba = new Uint8ClampedArray(mw * mh * 4);
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      const idx = (y * mw + x) * 4;
      const inCar = x > 22 && x < 74 && y > 24 && y < 52;
      if (inCar) {
        rgba[idx] = 180;
        rgba[idx + 1] = 25;
        rgba[idx + 2] = 30;
      } else if (y < 24) {
        rgba[idx] = 135;
        rgba[idx + 1] = 190;
        rgba[idx + 2] = 245;
      } else {
        rgba[idx] = 95;
        rgba[idx + 1] = 95;
        rgba[idx + 2] = 100;
      }
      rgba[idx + 3] = 255;
    }
  }
  const origMasks = segmentCarPhotoFromRgba(rgba, mw, mh);
  const brushedAdd = applyManualMaskBrushStroke(origMasks, {
    normX: 0.5,
    normY: 0.15,
    radiusNorm: 0.12,
    mode: "add",
  });
  const brushedErase = applyManualMaskBrushStroke(brushedAdd, {
    normX: 0.5,
    normY: 0.15,
    radiusNorm: 0.12,
    mode: "erase",
  });
  const resetMasks = resetManualMaskEdits(brushedErase);
  let maxSkyDiff = 0;
  let maxGroundDiff = 0;
  for (let i = 0; i < origMasks.skyMask.length; i++) {
    maxSkyDiff = Math.max(maxSkyDiff, Math.abs(origMasks.skyMask[i] - resetMasks.skyMask[i]));
    maxGroundDiff = Math.max(maxGroundDiff, Math.abs(origMasks.groundMask[i] - resetMasks.groundMask[i]));
  }
  assert.ok(maxSkyDiff < 1e-5, `skyMask must restore 100% after reset, diff=${maxSkyDiff}`);
  assert.ok(maxGroundDiff < 1e-5, `groundMask must restore 100% after reset, diff=${maxGroundDiff}`);
  console.log("   ✔ photo-studio-masking non-destructive reset verified.");

  console.log("9. Testing photo-studio-export deduplicateBatchFilenames collisions...");
  const deduped = deduplicateBatchFilenames([
    "car.jpg",
    "car.jpg",
    "car_2.jpg",
    "noext",
    "noext",
    "noext_2",
  ]);
  assert.equal(new Set(deduped.map((n) => n.toLowerCase())).size, deduped.length, `Duplicates remain: ${deduped.join(", ")}`);
  console.log("   ✔ deduplicateBatchFilenames verified.");

  console.log("10. Testing gemini-model-resolver discovered flash-image ahead of static fallbacks...");
  const rankedPro = rankGeminiModels(["models/gemini-3.5-flash-image"], "image_pro");
  assert.equal(
    rankedPro[0],
    "gemini-3.5-flash-image",
    `Discovered flash-image must rank ahead of static fallback pro models, got: ${rankedPro.join(", ")}`,
  );
  console.log("   ✔ gemini-model-resolver verified.");

  console.log("11. Testing price-tracker dual-currency BGN-first parsing & 360-364d relative dates...");
  assert.equal(parseListingPriceEur("97 596 лв. / 49 900 €"), 49900);
  assert.equal(parseListingPriceEur("49 900 € / 97 596 лв."), 49900);
  assert.equal(parseListingPriceEur("97 596 лв."), 49900);
  const baseNow = Date.UTC(2026, 11, 18, 12, 0, 0);
  for (const d of [360, 362, 364]) {
    const label = formatRelativeDaysBg(baseNow - d * 86_400_000, baseNow);
    assert.equal(label, "преди 11 мес.", `Expected 'преди 11 мес.' for ${d} days, got '${label}'`);
  }
  assert.equal(formatRelativeDaysBg(baseNow - 365 * 86_400_000, baseNow), "преди 1 год.");
  console.log("   ✔ price-tracker verified.");

  console.log("12. Testing bulgarian-tts-normalizer punctuation lookaheads & 7+ digit numbers...");
  const norm1 = normalizeBulgarianCarTextForStudioTts("Автомобил (2023 г.), цена (49 900 €), мощност 250 к.с./184 kW.");
  assert.ok(!norm1.includes("2023"), `Year inside parens must normalize: ${norm1}`);
  assert.ok(!norm1.includes("49900") && norm1.includes("евро"), `Price inside parens must normalize: ${norm1}`);
  assert.ok(norm1.includes("конски сили") && norm1.includes("киловата"), `Units around slash must normalize: ${norm1}`);
  const norm2 = normalizeBulgarianCarTextForStudioTts("Пробег 1 250 000 км");
  assert.ok(norm2.includes("милион") && norm2.includes("километра"), `7-digit space-grouped number must normalize: ${norm2}`);
  console.log("   ✔ bulgarian-tts-normalizer verified.");

  console.log("\n✅ ALL AUDIT REGRESSION TESTS PASSED (12/12)!");
}

main().catch((err) => {
  console.error("❌ all-audit-fixes.test.ts FAILED:", err);
  process.exit(1);
});
