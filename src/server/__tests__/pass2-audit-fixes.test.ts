import assert from "node:assert/strict";
import {
  assertSafeMediaExt,
  assertSafeMediaFileMagic,
  hardenMediaArgs,
  isPrivateOrReservedIp,
  redactProxyUrlCredentials,
  timingSafeEqualString,
} from "../security.js";
import {
  computeCloudQueueEnvelopeSignature,
  decryptEnvelopeFromCloudQueue,
  encryptEnvelopeForCloudQueue,
  verifyCloudQueueEnvelopeSignature,
} from "../../shared/cloud-queue-crypto.js";
import { demuxMp4VideoTrack } from "../../shared/mp4-video-demuxer.js";
import {
  extractMp4AudioTrimOffsetSec,
  extractRawAacFramesFromMp4Buffer,
} from "../../shared/mp4-aac-extractor.js";
import {
  buildAllClipsTimeline,
  calcEffectiveEngineIntroDurationSec,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine.js";
import {
  alignPresenterWordsToAudioPcm,
  splitPresenterCueAtTime,
  type PresenterSubtitleCue,
} from "../../shared/presenter-video-engine.js";
import {
  removeClauseFromSegment,
  updateClauseTextInSegment,
} from "../../shared/script-sync.js";
import {
  applyManualMaskBrushStroke,
  segmentCarPhotoFromRgba,
} from "../../client/photo-studio-masking.js";
import { buildStoreZipBytes } from "../../client/photo-studio-export.js";
import {
  filterAndSortOutdoorCarsForPrices,
  parseBulgarianListingDate,
} from "../../shared/price-tracker.js";
import { buildStabilizationTrajectoryFromMotions } from "../../shared/pro-stabilizer.js";
import { forcedAlignCtcViterbi } from "../../shared/neural-ctc-forced-aligner.js";
import type { ScriptSegment } from "../../shared/types.js";

function makeBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.byteLength, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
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

function makeAvcVideoSampleEntry(entryType: "avc1" | "avc3"): Uint8Array {
  const avcCBody = new Uint8Array([
    1, 0x64, 0x00, 0x28, 0xff, // version, profile=High(0x64), compat=0, level=40(0x28), lengthSizeMinusOne=3
    0xe1, 0x00, 0x04, 0x67, 0x64, 0x00, 0x28, // 1 SPS
    0x01, 0x00, 0x02, 0x68, 0xee, // 1 PPS
  ]);
  const avcC = makeBox("avcC", avcCBody);
  const head = new Uint8Array(78);
  const hdv = new DataView(head.buffer);
  hdv.setUint16(24, 1920, false); // width
  hdv.setUint16(26, 1080, false); // height
  return makeBox(entryType, concatBytes(head, avcC));
}

function makeElstBox(entries: Array<{ segmentDuration: number; mediaTime: number; rateInt?: number }>): Uint8Array {
  const body = new Uint8Array(4 + entries.length * 12);
  const dv = new DataView(body.buffer);
  dv.setUint32(0, entries.length, false);
  for (let i = 0; i < entries.length; i++) {
    const off = 4 + i * 12;
    dv.setUint32(off, entries[i].segmentDuration, false);
    dv.setInt32(off + 4, entries[i].mediaTime, false);
    dv.setInt16(off + 8, entries[i].rateInt ?? 1, false);
    dv.setInt16(off + 10, 0, false);
  }
  return makeBox("edts", makeFullBox("elst", 0, 0, body));
}

function buildRegularVideoMp4(opts: {
  entryType?: "avc1" | "avc3";
  elstMediaTime?: number;
  timescale?: number;
  sampleCount?: number;
  sampleDelta?: number;
}): Uint8Array {
  const timescale = opts.timescale ?? 1000;
  const sampleCount = opts.sampleCount ?? 4;
  const sampleDelta = opts.sampleDelta ?? 1000; // 1.0s per frame
  const entryType = opts.entryType ?? "avc1";
  const ftyp = makeBox("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1]));

  const mvhdBody = new Uint8Array(96);
  const mvhdDv = new DataView(mvhdBody.buffer);
  mvhdDv.setUint32(8, timescale, false);
  mvhdDv.setUint32(12, sampleCount * sampleDelta, false);
  const mvhd = makeFullBox("mvhd", 0, 0, mvhdBody);

  const tkhdBody = new Uint8Array(80);
  new DataView(tkhdBody.buffer).setUint32(8, 1, false); // trackId = 1
  const tkhd = makeFullBox("tkhd", 0, 3, tkhdBody);

  const edts =
    typeof opts.elstMediaTime === "number"
      ? makeElstBox([{ segmentDuration: sampleCount * sampleDelta, mediaTime: opts.elstMediaTime }])
      : new Uint8Array(0);

  const mdhdBody = new Uint8Array(20);
  new DataView(mdhdBody.buffer).setUint32(8, timescale, false);
  new DataView(mdhdBody.buffer).setUint32(12, sampleCount * sampleDelta, false);
  const mdhd = makeFullBox("mdhd", 0, 0, mdhdBody);

  const hdlrBody = new Uint8Array(12);
  hdlrBody[4] = "v".charCodeAt(0);
  hdlrBody[5] = "i".charCodeAt(0);
  hdlrBody[6] = "d".charCodeAt(0);
  hdlrBody[7] = "e".charCodeAt(0);
  const hdlr = makeFullBox("hdlr", 0, 0, hdlrBody);

  const stsd = makeFullBox("stsd", 0, 0, concatBytes(new Uint8Array([0, 0, 0, 1]), makeAvcVideoSampleEntry(entryType)));

  const sttsBody = new Uint8Array(12);
  const sttsDv = new DataView(sttsBody.buffer);
  sttsDv.setUint32(0, 1, false);
  sttsDv.setUint32(4, sampleCount, false);
  sttsDv.setUint32(8, sampleDelta, false);
  const stts = makeFullBox("stts", 0, 0, sttsBody);

  const stscBody = new Uint8Array(16);
  const stscDv = new DataView(stscBody.buffer);
  stscDv.setUint32(0, 1, false);
  stscDv.setUint32(4, 1, false);
  stscDv.setUint32(8, sampleCount, false);
  stscDv.setUint32(12, 1, false);
  const stsc = makeFullBox("stsc", 0, 0, stscBody);

  const sampleBytes = new Uint8Array([0, 0, 0, 4, 0x65, 0x88, 0x84, 0x00]); // 8-byte IDR
  const stszBody = new Uint8Array(8);
  const stszDv = new DataView(stszBody.buffer);
  stszDv.setUint32(0, sampleBytes.byteLength, false);
  stszDv.setUint32(4, sampleCount, false);
  const stsz = makeFullBox("stsz", 0, 0, stszBody);

  const stssBody = new Uint8Array(8);
  const stssDv = new DataView(stssBody.buffer);
  stssDv.setUint32(0, 1, false);
  stssDv.setUint32(4, 1, false);
  const stss = makeFullBox("stss", 0, 0, stssBody);

  const makeStco = (offset: number) => {
    const b = new Uint8Array(8);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, 1, false);
    dv.setUint32(4, offset, false);
    return makeFullBox("stco", 0, 0, b);
  };

  const buildMoov = (chunkOffset: number) => {
    const stbl = makeBox("stbl", concatBytes(stsd, stts, stsc, stsz, stss, makeStco(chunkOffset)));
    const minf = makeBox("minf", stbl);
    const mdia = makeBox("mdia", concatBytes(mdhd, hdlr, minf));
    const trak = makeBox("trak", concatBytes(tkhd, edts, mdia));
    return makeBox("moov", concatBytes(mvhd, trak));
  };

  const draftMoov = buildMoov(0);
  const mdatDataStart = ftyp.byteLength + draftMoov.byteLength + 8;
  const finalMoov = buildMoov(mdatDataStart);
  const mdatPayload = concatBytes(...Array.from({ length: sampleCount }, () => sampleBytes));
  const mdat = makeBox("mdat", mdatPayload);
  return concatBytes(ftyp, finalMoov, mdat);
}

function buildFmp4WithTfdtElstAndOmittedDataOffset(): Uint8Array {
  const timescale = 1000;
  const ftyp = makeBox("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1]));

  const mvhdBody = new Uint8Array(96);
  new DataView(mvhdBody.buffer).setUint32(8, timescale, false);
  const mvhd = makeFullBox("mvhd", 0, 0, mvhdBody);

  const tkhdBody = new Uint8Array(80);
  new DataView(tkhdBody.buffer).setUint32(8, 1, false);
  const tkhd = makeFullBox("tkhd", 0, 3, tkhdBody);

  // elst trims 1000 ticks (1.0s) from media start
  const edts = makeElstBox([{ segmentDuration: 2000, mediaTime: 1000 }]);

  const mdhdBody = new Uint8Array(20);
  new DataView(mdhdBody.buffer).setUint32(8, timescale, false);
  const mdhd = makeFullBox("mdhd", 0, 0, mdhdBody);

  const hdlrBody = new Uint8Array(12);
  hdlrBody[4] = "v".charCodeAt(0);
  hdlrBody[5] = "i".charCodeAt(0);
  hdlrBody[6] = "d".charCodeAt(0);
  hdlrBody[7] = "e".charCodeAt(0);
  const hdlr = makeFullBox("hdlr", 0, 0, hdlrBody);

  const stsd = makeFullBox("stsd", 0, 0, concatBytes(new Uint8Array([0, 0, 0, 1]), makeAvcVideoSampleEntry("avc3")));
  const stbl = makeBox("stbl", stsd);
  const minf = makeBox("minf", stbl);
  const mdia = makeBox("mdia", concatBytes(mdhd, hdlr, minf));
  const trak = makeBox("trak", concatBytes(tkhd, edts, mdia));

  const trexBody = new Uint8Array(20);
  const trexDv = new DataView(trexBody.buffer);
  trexDv.setUint32(0, 1, false); // track_ID = 1
  trexDv.setUint32(4, 1, false); // default_sample_description_index
  trexDv.setUint32(8, 500, false); // default_sample_duration = 0.5s
  trexDv.setUint32(12, 8, false); // default_sample_size = 8 bytes
  const trex = makeFullBox("trex", 0, 0, trexBody);
  const mvex = makeBox("mvex", trex);
  const moov = makeBox("moov", concatBytes(mvhd, trak, mvex));

  // moof with tfdt = 2000 (2.0s) and trun WITHOUT data_offset flag (flags = 0 -> uses default size/dur & mdatDataStart!)
  const tfhdBody = new Uint8Array(4);
  new DataView(tfhdBody.buffer).setUint32(0, 1, false);
  const tfhd = makeFullBox("tfhd", 0, 0, tfhdBody);

  const tfdtBody = new Uint8Array(4);
  new DataView(tfdtBody.buffer).setUint32(0, 2000, false);
  const tfdt = makeFullBox("tfdt", 0, 0, tfdtBody);

  const trunBody = new Uint8Array(4);
  new DataView(trunBody.buffer).setUint32(0, 2, false); // 2 samples, no data_offset flag
  const trun = makeFullBox("trun", 0, 0x000000, trunBody);

  const traf = makeBox("traf", concatBytes(tfhd, tfdt, trun));
  const moof = makeBox("moof", traf);

  const sample1 = new Uint8Array([0, 0, 0, 4, 0x65, 0xaa, 0xbb, 0xcc]);
  const sample2 = new Uint8Array([0, 0, 0, 4, 0x41, 0x11, 0x22, 0x33]);
  const mdat = makeBox("mdat", concatBytes(sample1, sample2));
  return concatBytes(ftyp, moov, moof, mdat);
}

function buildAudioMp4WithHeAacAndSecondTrackElst(): Uint8Array {
  const ftyp = makeBox("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1]));

  const mvhdBody = new Uint8Array(96);
  new DataView(mvhdBody.buffer).setUint32(8, 1000, false);
  const mvhd = makeFullBox("mvhd", 0, 0, mvhdBody);

  const makeSounTrak = (opts: {
    trackId: number;
    asc: Uint8Array;
    elstMediaTime?: number;
    samplePayload: Uint8Array;
    chunkOffset: number;
  }) => {
    const tkhdBody = new Uint8Array(80);
    new DataView(tkhdBody.buffer).setUint32(8, opts.trackId, false);
    const tkhd = makeFullBox("tkhd", 0, 3, tkhdBody);

    const edts =
      typeof opts.elstMediaTime === "number"
        ? makeElstBox([{ segmentDuration: 2000, mediaTime: opts.elstMediaTime }])
        : new Uint8Array(0);

    const mdhdBody = new Uint8Array(20);
    new DataView(mdhdBody.buffer).setUint32(8, 24000, false); // 24kHz core -> 48kHz HE-AAC SBR
    const mdhd = makeFullBox("mdhd", 0, 0, mdhdBody);

    const hdlrBody = new Uint8Array(12);
    hdlrBody[4] = "s".charCodeAt(0);
    hdlrBody[5] = "o".charCodeAt(0);
    hdlrBody[6] = "u".charCodeAt(0);
    hdlrBody[7] = "n".charCodeAt(0);
    const hdlr = makeFullBox("hdlr", 0, 0, hdlrBody);

    // ESDS with variable-length ASC (e.g. 5-byte HE-AAC SBR ASC)
    const decSpec = concatBytes(new Uint8Array([0x05, opts.asc.byteLength]), opts.asc);
    const decCfgHeader = new Uint8Array([
      0x04,
      13 + decSpec.byteLength,
      0x40, 0x15, 0x00, 0x00, 0x00, 0x00, 0x01, 0xf4, 0x00, 0x00, 0x01, 0xf4, 0x00,
    ]);
    const decCfg = concatBytes(decCfgHeader, decSpec);
    const esdsPayload = concatBytes(
      new Uint8Array([0x03, 3 + decCfg.byteLength + 3, 0x00, opts.trackId, 0x00]),
      decCfg,
      new Uint8Array([0x06, 0x01, 0x02]),
    );
    const esds = makeFullBox("esds", 0, 0, esdsPayload);
    const mp4aHead = new Uint8Array(28);
    new DataView(mp4aHead.buffer).setUint16(16, 2, false);
    new DataView(mp4aHead.buffer).setUint16(24, 24000, false);
    const mp4a = makeBox("mp4a", concatBytes(mp4aHead, esds));
    const stsd = makeFullBox("stsd", 0, 0, concatBytes(new Uint8Array([0, 0, 0, 1]), mp4a));

    const sttsBody = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0x04, 0x00]);
    const stts = makeFullBox("stts", 0, 0, sttsBody);

    const stscBody = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const stsc = makeFullBox("stsc", 0, 0, stscBody);

    const stszBody = new Uint8Array(8);
    new DataView(stszBody.buffer).setUint32(0, opts.samplePayload.byteLength, false);
    new DataView(stszBody.buffer).setUint32(4, 1, false);
    const stsz = makeFullBox("stsz", 0, 0, stszBody);

    const stcoBody = new Uint8Array(8);
    new DataView(stcoBody.buffer).setUint32(0, 1, false);
    new DataView(stcoBody.buffer).setUint32(4, opts.chunkOffset, false);
    const stco = makeFullBox("stco", 0, 0, stcoBody);

    const stbl = makeBox("stbl", concatBytes(stsd, stts, stsc, stsz, stco));
    const minf = makeBox("minf", stbl);
    const mdia = makeBox("mdia", concatBytes(mdhd, hdlr, minf));
    return makeBox("trak", concatBytes(tkhd, edts, mdia));
  };

  // 5-byte HE-AAC (objectType=2, 24kHz srIdx=6, ch=2 + SBR sync 0x2b7 + extObj=5 + extSrIdx=3 (48kHz))
  const heAacAsc = new Uint8Array([0x13, 0x10, 0x56, 0xe5, 0x98]);
  const aacSample = new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]);

  const buildMoov = (offset: number) =>
    makeBox(
      "moov",
      concatBytes(
        mvhd,
        // Track 1: soun with HE-AAC 5-byte ASC and NO edts/elst
        makeSounTrak({ trackId: 1, asc: heAacAsc, samplePayload: aacSample, chunkOffset: offset }),
        // Track 2: soun WITH 1.5s elst trim (mediaTime = 36000 @ timescale 24000 = 1.5s)
        makeSounTrak({
          trackId: 2,
          asc: heAacAsc,
          elstMediaTime: 36000,
          samplePayload: aacSample,
          chunkOffset: offset,
        }),
      ),
    );

  const draft = buildMoov(0);
  const mdatDataStart = ftyp.byteLength + draft.byteLength + 8;
  const finalMoov = buildMoov(mdatDataStart);
  const mdat = makeBox("mdat", aacSample);
  return concatBytes(ftyp, finalMoov, mdat);
}

function readZipEntryNames(zipBytes: Uint8Array): string[] {
  const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const names: string[] = [];
  let off = 0;
  while (off + 30 <= zipBytes.byteLength) {
    const sig = dv.getUint32(off, true);
    if (sig !== 0x04034b50) break;
    const compSize = dv.getUint32(off + 18, true);
    const nameLen = dv.getUint16(off + 26, true);
    const extraLen = dv.getUint16(off + 28, true);
    const nameBytes = zipBytes.subarray(off + 30, off + 30 + nameLen);
    names.push(new TextDecoder().decode(nameBytes));
    off += 30 + nameLen + extraLen + compSize;
  }
  return names;
}

async function runTests() {
  let passed = 0;
  const test = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  };

  console.log("Running Pass-2 Deep Audit Regression Tests...\n");

  // 1. Server security: IPv6 SSRF, media ext/magic, ffmpeg args, proxy redaction, constant-time compare
  await test("1. security.ts: IPv6 SSRF, media ext/magic, ffmpeg hardening, proxy redaction & timingSafeEqual", () => {
    const blockedIps = [
      "0000:0000:0000:0000:0000:ffff:127.0.0.1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "64:ff9b::127.0.0.1",
      "::ffff:0:127.0.0.1",
      "::127.0.0.1",
      "2002:7f00:0001::",
      "2002:0a00:0001::1",
      "2001:0000:4136:e378:8000:63bf:f5ff:fffe", // Teredo encoding 10.0.0.1 (~0a000001 = f5fffffe)
      "::1",
      "fe80::1",
      "fc00::1",
    ];
    for (const ip of blockedIps) {
      assert.equal(isPrivateOrReservedIp(ip), true, `Expected IPv6 ${ip} to be blocked as private/reserved`);
    }
    assert.equal(isPrivateOrReservedIp("2606:4700:4700::1111"), false, "Public IPv6 should be allowed");
    assert.equal(isPrivateOrReservedIp("8.8.8.8"), false, "Public IPv4 should be allowed");

    assert.equal(assertSafeMediaExt(".mp4"), ".mp4");
    assert.equal(assertSafeMediaExt(".MOV"), ".mov");
    assert.throws(() => assertSafeMediaExt(".m3u8"));
    assert.throws(() => assertSafeMediaExt(".txt"));
    assert.throws(() => assertSafeMediaExt(".sh"));

    assert.throws(() => assertSafeMediaFileMagic(new TextEncoder().encode("#EXTM3U\n#EXT-X-VERSION:3\n")));
    assert.throws(() => assertSafeMediaFileMagic(new TextEncoder().encode('<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"></MPD>')));
    assert.throws(() => assertSafeMediaFileMagic(new TextEncoder().encode("ffconcat version 1.0\nfile '/etc/passwd'\n")));
    assert.throws(() => assertSafeMediaFileMagic(new TextEncoder().encode("[playlist]\nFile1=http://127.0.0.1/\n")));
    assert.doesNotThrow(() =>
      assertSafeMediaFileMagic(new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])),
    );

    const hardened = hardenMediaArgs("ffmpeg", ["-i", "in.mp4", "out.mp4"]);
    assert.deepEqual(hardened, ["-nostdin", "-protocol_whitelist", "file", "-i", "in.mp4", "out.mp4"]);
    const hardenedPipe = hardenMediaArgs("ffmpeg", ["-i", "pipe:0", "out.mp4"]);
    assert.deepEqual(hardenedPipe, ["-protocol_whitelist", "file,pipe", "-i", "pipe:0", "out.mp4"]);
    const hardenedProbe = hardenMediaArgs("ffprobe", ["-v", "error", "in.mp4"]);
    assert.deepEqual(hardenedProbe, ["-protocol_whitelist", "file", "-v", "error", "in.mp4"]);

    const redacted = redactProxyUrlCredentials("http://user:s3cr3tPass@proxy.example.com:8080/path");
    assert.ok(!redacted.includes("s3cr3tPass"), `Credentials leaked in redacted URL: ${redacted}`);
    assert.ok(redacted.includes("proxy.example.com:8080"), `Host missing from redacted URL: ${redacted}`);

    assert.equal(timingSafeEqualString("secret_token_123", "secret_token_123"), true);
    assert.equal(timingSafeEqualString("secret_token_123", "secret_token_124"), false);
    assert.equal(timingSafeEqualString("short", "much_longer"), false);
  });

  // 2. cloud-queue-crypto.ts: HMAC-SHA256 envelope auth + replay window rejection
  await test("2. cloud-queue-crypto.ts: HMAC-SHA256 envelope verification & replay-window rejection", async () => {
    const subtle = globalThis.crypto.subtle;
    const kp = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const pubRaw = new Uint8Array(await subtle.exportKey("raw", kp.publicKey));
    const pubB64 = Buffer.from(pubRaw).toString("base64");
    const privJwkJson = JSON.stringify(await subtle.exportKey("jwk", kp.privateKey));

    const authSecret = "unit-test-hmac-secret-999";
    const env = await encryptEnvelopeForCloudQueue({ jobId: "job_pass2_1", title: "BMW M5" }, pubB64, authSecret);
    assert.ok(env.sig && env.sig.length > 20, "Envelope must carry HMAC-SHA256 signature");
    assert.equal(await verifyCloudQueueEnvelopeSignature(env, authSecret), true);
    assert.equal(await verifyCloudQueueEnvelopeSignature(env, "wrong-secret"), false);

    const decrypted = await decryptEnvelopeFromCloudQueue<{ jobId: string; title: string }>(env, privJwkJson, {
      authSecret,
      maxAgeMs: 60_000,
    });
    assert.equal(decrypted.jobId, "job_pass2_1");
    assert.equal(decrypted.title, "BMW M5");

    // Tampering with id or ts invalidates HMAC signature
    const tamperedId = { ...env, id: "job_evil" };
    assert.equal(await verifyCloudQueueEnvelopeSignature(tamperedId, authSecret), false);
    await assert.rejects(() => decryptEnvelopeFromCloudQueue(tamperedId, privJwkJson, { authSecret }));

    // Missing signature rejected when authSecret required
    const unsigned = { ...env };
    delete unsigned.sig;
    await assert.rejects(() => decryptEnvelopeFromCloudQueue(unsigned, privJwkJson, { authSecret }));

    // Replay window rejects expired timestamp even with freshly recomputed valid signature
    const staleEnv = { ...env, ts: Date.now() - 3 * 60 * 60 * 1000 };
    staleEnv.sig = await computeCloudQueueEnvelopeSignature(staleEnv, authSecret);
    await assert.rejects(() =>
      decryptEnvelopeFromCloudQueue(staleEnv, privJwkJson, { authSecret, maxAgeMs: 60_000 }),
    );
  });

  // 3. mp4-video-demuxer.ts: multi-second elst trim, fMP4 tfdt+elst & omitted trun data_offset, avc3 preservation
  await test("3. mp4-video-demuxer.ts: multi-second elst trim, fMP4 tfdt+elst, omitted data_offset & avc3", () => {
    // 3a. Multi-second elst trim (2.0s trim on 4 x 1.0s frames)
    const trimmedMp4 = buildRegularVideoMp4({ entryType: "avc3", elstMediaTime: 2000, sampleCount: 4, sampleDelta: 1000 });
    const track = demuxMp4VideoTrack(trimmedMp4);
    assert.ok(track, "Expected regular MP4 with avc3 + elst to demux");
    assert.ok(track.webCodecsCodec.startsWith("avc3."), `Expected avc3 codec preservation, got ${track.webCodecsCodec}`);
    // Pre-roll frames (0s, 1s) become negative PTS (-2s, -1s); frame 2 (originally 2s) aligns cleanly at 0s and minPtsUs === 0!
    assert.equal(track.samples.length, 4);
    assert.equal(track.minPtsUs, 0, `Expected minPtsUs === 0 after elst trim, got ${track.minPtsUs}`);
    assert.equal(track.samples[0].ptsUs, -2_000_000);
    assert.equal(track.samples[1].ptsUs, -1_000_000);
    assert.equal(track.samples[2].ptsUs, 0);
    assert.equal(track.samples[3].ptsUs, 1_000_000);

    // 3b. fMP4 with tfdt=2.0s + elst=1.0s + omitted trun data_offset (falls back to mdatDataStart)
    const fmp4 = buildFmp4WithTfdtElstAndOmittedDataOffset();
    const fTrack = demuxMp4VideoTrack(fmp4);
    assert.ok(fTrack, "Expected fMP4 with omitted trun data_offset to demux");
    assert.ok(fTrack.webCodecsCodec.startsWith("avc3."), `Expected avc3 codec in fMP4, got ${fTrack.webCodecsCodec}`);
    assert.equal(fTrack.samples.length, 2);
    // First byte of sample 0 payload must point to mdatDataStart (where 0x00 0x00 0x00 0x04 0x65 begins)
    assert.equal(fmp4[fTrack.samples[0].offset + 4], 0x65, "Omitted data_offset should land at mdatDataStart");
    assert.equal(fmp4[fTrack.samples[1].offset + 4], 0x41, "Second sample should follow immediately in mdat");
    // fMP4 tfdt=2.0s minus elst=1.0s = 1.0s (first presented sample at 1_000_000us, second at 1_500_000us; shifted relative to edit)
    assert.equal(fTrack.samples[1].ptsUs - fTrack.samples[0].ptsUs, 500_000);
    assert.ok(fTrack.samples[0].ptsUs >= 0, `Expected non-negative fMP4 ptsUs after tfdt(2s)-elst(1s), got ${fTrack.samples[0].ptsUs}`);
  });

  // 4. mp4-aac-extractor.ts: HE-AAC 5-byte ASC preservation & multi-soun elst scan
  await test("4. mp4-aac-extractor.ts: HE-AAC 5-byte ASC preservation & multi-soun track elst scan", () => {
    const audioMp4 = buildAudioMp4WithHeAacAndSecondTrackElst();
    const raw = extractRawAacFramesFromMp4Buffer(audioMp4);
    assert.ok(raw, "Expected raw AAC frames from HE-AAC MP4");
    assert.equal(raw.audioSpecificConfig.byteLength, 5, "HE-AAC 5-byte AudioSpecificConfig must be preserved verbatim");
    assert.deepEqual(Array.from(raw.audioSpecificConfig), [0x13, 0x10, 0x56, 0xe5, 0x98]);

    // First soun track has no edts, second soun track has 1.5s elst mediaTime -> must continue scanning and return 1.5!
    const trimOffset = extractMp4AudioTrimOffsetSec(audioMp4);
    assert.ok(
      Math.abs(trimOffset - 1.5) < 0.01,
      `Expected extractMp4AudioTrimOffsetSec to scan past edts-less first soun track and return 1.5s, got ${trimOffset}`,
    );
  });

  // 5. clip-director-engine.ts: intro_hook 6.8s cap, engine_intro speed lock & padding cut metadata
  await test("5. clip-director-engine.ts: intro_hook 6.8s cap, engine_intro speed lock & padding metadata", () => {
    const longCarSound = {
      ...DEFAULT_CAR_SOUND_CONFIG,
      enabled: true,
      placement: "intro_hook" as const,
      durationSec: 18,
      trimStartSec: 0,
      trimEndSec: 14,
      manualEngineWindows: true,
      useStartupPart: true,
      useRevPart: true,
      spliceStartupWindow: { startSec: 0, endSec: 5.5 },
      spliceRevWindow: { startSec: 6, endSec: 13.5 },
    };
    const introDur = calcEffectiveEngineIntroDurationSec(longCarSound);
    assert.ok(introDur <= 6.8 + 1e-6, `Expected intro_hook duration <= 6.8s cap, got ${introDur}`);

    const clips: ClipOpticalSummary[] = [
      {
        clipId: "clip_eng",
        clipIndex: 0,
        filename: "engine_start.mp4",
        duration: 4.5,
        width: 1080,
        height: 1920,
        orientation: "vertical",
        meanLuma: 0.48,
        stdLuma: 0.16,
        p5Luma: 0.12,
        p95Luma: 0.88,
        meanSaturation: 0.35,
        warmthBias: 0,
        sharpnessScore: 0.8,
        subjectCenterX: 0.5,
        subjectCenterY: 0.5,
        subjectWidthRatio: 0.65,
        recommendedFraming: "smart_crop",
        autoExposureOffset: 0,
        autoTempOffset: 0,
        autoShadowsLift: 0,
        autoHighlightsRecover: 0,
        zone: "exterior",
        shotTag: "ext_front_34",
        shotLabelBg: "Предница 3/4",
        exactBadgeBg: "ЕКСТЕРИОР • Предница",
        zoneConfidence: 0.9,
        included: true,
        hasAudioTrack: true,
        hasHumanSpeech: false,
        speechRatio: 0,
        peakAudioDb: -6,
        audioRole: "car_sound",
        speechIntervals: [],
        trimStartSec: 0,
        trimEndSec: 4.5,
      },
      {
        clipId: "clip_ext",
        clipIndex: 1,
        filename: "exterior.mp4",
        duration: 5.0,
        width: 1080,
        height: 1920,
        orientation: "vertical",
        meanLuma: 0.5,
        stdLuma: 0.16,
        p5Luma: 0.12,
        p95Luma: 0.88,
        meanSaturation: 0.35,
        warmthBias: 0,
        sharpnessScore: 0.82,
        subjectCenterX: 0.5,
        subjectCenterY: 0.5,
        subjectWidthRatio: 0.65,
        recommendedFraming: "smart_crop",
        autoExposureOffset: 0,
        autoTempOffset: 0,
        autoShadowsLift: 0,
        autoHighlightsRecover: 0,
        zone: "exterior",
        shotTag: "ext_side_profile",
        shotLabelBg: "Профил",
        exactBadgeBg: "ЕКСТЕРИОР • Профил",
        zoneConfidence: 0.9,
        included: true,
        hasAudioTrack: false,
        hasHumanSpeech: false,
        speechRatio: 0,
        peakAudioDb: -60,
        audioRole: "broll",
        speechIntervals: [],
        trimStartSec: 0,
        trimEndSec: 5.0,
      },
    ];

    const timeline = buildAllClipsTimeline({
      clips,
      voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
      carSoundConfig: {
        ...DEFAULT_CAR_SOUND_CONFIG,
        enabled: true,
        sourceMode: "upload",
        sourceClipIndex: null,
        placement: "intro_hook",
        durationSec: 4.5,
        trimStartSec: 0,
        trimEndSec: 3.6,
      },
      shotPlan: [
        {
          clipIndices: [0],
          kind: "engine_intro",
          text: "",
          trimStartSec: 0.5,
          trimEndSec: 2.3,
          speed: 0.5,
        },
        {
          clipIndices: [1],
          kind: "spoken",
          text: "Представяме този автомобил в отлично състояние.",
        },
      ],
      ttsDurationSec: 12.0,
      outroEnabled: false,
      speedRampsEnabled: true,
      voiceoverText: "Представяме този автомобил в отлично състояние.",
    });
    const engineSeg = timeline.segments.find((s) => s.isEngineIntroCover);
    assert.ok(engineSeg, "Expected an engine intro cover segment");
    assert.equal(engineSeg.speed, 0.5, "Explicit engine_intro shot-plan speed (0.5x) must be preserved");
    assert.equal(engineSeg.manualSpeedLocked, true, "engine_intro custom speed must be locked");
    assert.ok(
      timeline.narratorStartSec !== null && timeline.narratorStartSec >= 3.5,
      `Expected narratorStartSec to follow slow-mo engine intro (~3.6s), got ${timeline.narratorStartSec}`,
    );
    assert.ok(timeline.bodyDurationSec >= 12.0, "Body duration must cover narrator audio");
    for (const seg of timeline.segments) {
      assert.ok(seg.outEnd > seg.outStart, `Segment ${seg.idx} must have positive output duration`);
      assert.ok(seg.speed >= 0.25 && seg.speed <= 3.0, `Segment ${seg.idx} speed out of bounds: ${seg.speed}`);
    }
  });

  // 6. presenter-video-engine.ts: alignPresenterWordsToAudioPcm <= maxDur & splitPresenterCueAtTime rescaling
  await test("6. presenter-video-engine.ts: alignPresenterWordsToAudioPcm maxDur cap & splitPresenterCueAtTime word rescaling", () => {
    const sr = 16000;
    const pcm = new Float32Array(sr * 3); // 3.0s speech burst
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = 0.25 * Math.sin((2 * Math.PI * 380 * i) / sr);
    }
    const maxDur = 2.1;
    const aligned = alignPresenterWordsToAudioPcm({
      words: [
        { text: "Здравейте", startSec: 0.1, endSec: 0.9 },
        { text: "автомобилът", startSec: 1.0, endSec: 2.0 },
        { text: "Варна", startSec: 2.05, endSec: 2.95 },
      ],
      pcm,
      sampleRate: sr,
      chunkOffsetSec: 0,
      totalDurationSec: maxDur,
    });
    assert.equal(aligned.length, 3);
    for (const w of aligned) {
      assert.ok(w.endSec <= maxDur + 1e-3, `Word "${w.text}" endSec=${w.endSec} exceeded maxDur=${maxDur}`);
      assert.ok(w.startSec <= w.endSec, `Word "${w.text}" startSec > endSec`);
    }

    const cue: PresenterSubtitleCue = {
      id: "cue_1",
      startSec: 1.0,
      endSec: 4.0,
      text: "Един два три четири",
      words: [
        { text: "Един", startSec: 1.0, endSec: 1.4 },
        { text: "два", startSec: 1.5, endSec: 1.9 },
        { text: "три", startSec: 2.8, endSec: 3.3 },
        { text: "четири", startSec: 3.4, endSec: 4.0 },
      ],
    };
    const split = splitPresenterCueAtTime([cue], "cue_1", 2.4);
    assert.ok(split, "Expected cue split to succeed");
    assert.equal(split.leftCue.startSec, 1.0);
    assert.equal(split.leftCue.endSec, 2.4);
    assert.equal(split.rightCue.startSec, 2.4);
    assert.equal(split.rightCue.endSec, 4.0);
    // Word timings must truly rescale to span [startSec, endSec] of each half!
    assert.ok(Math.abs(split.leftCue.words[0].startSec - 1.0) < 0.05);
    assert.ok(Math.abs(split.leftCue.words[split.leftCue.words.length - 1].endSec - 2.4) < 0.05);
    assert.ok(Math.abs(split.rightCue.words[0].startSec - 2.4) < 0.05);
    assert.ok(Math.abs(split.rightCue.words[split.rightCue.words.length - 1].endSec - 4.0) < 0.05);
  });

  // 7. script-sync.ts: updateClauseTextInSegment / removeClauseFromSegment with trailing punctuation on split left half
  await test("7. script-sync.ts: updateClauseTextInSegment & removeClauseFromSegment with trailing punctuation", () => {
    const seg: ScriptSegment = {
      id: "seg_1",
      order: 0,
      label: "Екстериор",
      zone: "exterior",
      text: "Вижте тези джанти! Уникален цвят. Панорамен покрив.",
      assignedPhotoIds: [],
    };
    const updated = updateClauseTextInSegment(seg, "Вижте тези джанти!", "Нови джанти 20 цола!");
    assert.ok(updated.text.includes("Нови джанти 20 цола!"), `Updated clause missing: ${updated.text}`);
    assert.ok(updated.text.includes("Уникален цвят."), `Subsequent clause lost: ${updated.text}`);
    assert.ok(!updated.text.includes("!!"), `Duplicate punctuation introduced: ${updated.text}`);

    const removed = removeClauseFromSegment(updated, "Нови джанти 20 цола!");
    assert.ok(!removed.text.includes("Нови джанти"), `Removed clause still present: ${removed.text}`);
    assert.ok(removed.text.includes("Уникален цвят."), `Remaining clause lost: ${removed.text}`);
    assert.ok(!/^[!.,;:\s]/.test(removed.text), `Leading dangling punctuation left: "${removed.text}"`);
  });

  // 8. photo-studio-masking.ts: rebuildDerivedMasksFromCarMask zero halo on erase & untouched horizon invariance
  await test("8. photo-studio-masking.ts: erase brush leaves zero halo and preserves untouched horizon", () => {
    const W = 64;
    const H = 48;
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const isCar = x >= 18 && x <= 46 && y >= 18 && y <= 36;
        if (isCar) {
          rgba[i] = 200;
          rgba[i + 1] = 30;
          rgba[i + 2] = 35;
        } else if (y < 22) {
          // Blue sky
          rgba[i] = 110;
          rgba[i + 1] = 175;
          rgba[i + 2] = 240;
        } else {
          // Neutral asphalt ground
          rgba[i] = 88;
          rgba[i + 1] = 90;
          rgba[i + 2] = 94;
        }
        rgba[i + 3] = 255;
      }
    }

    const baseMasks = segmentCarPhotoFromRgba(rgba, W, H);
    assert.ok(baseMasks.rawSkyMask && baseMasks.rawGroundMask, "Expected pre-suppression rawSkyMask & rawGroundMask");

    // Record an untouched far-left sky pixel and far-right ground pixel
    const untouchedSkyIdx = 4 * W + 3;
    const untouchedGroundIdx = (H - 4) * W + (W - 3);
    const origUntouchedSky = baseMasks.skyMask[untouchedSkyIdx];
    const origUntouchedGround = baseMasks.groundMask[untouchedGroundIdx];

    // Erase a region inside the car mask (e.g. upper car near sky/horizon)
    const erased = applyManualMaskBrushStroke(baseMasks, {
      normX: 0.5,
      normY: 0.42,
      radiusNorm: 0.14,
      mode: "erase",
      hardness: 0.85,
      strength: 1.0,
    });
    const centerIdx = Math.floor(0.42 * H) * W + Math.floor(0.5 * W);
    assert.ok(erased.carMask[centerIdx] < 0.05, `Expected erased center carMask ~0, got ${erased.carMask[centerIdx]}`);
    // Background (sky + ground) must NOT retain a suppressed halo where car was erased
    assert.ok(
      Math.abs(erased.skyMask[untouchedSkyIdx] - origUntouchedSky) < 1e-4,
      "Untouched sky pixel must stay invariant",
    );
    assert.ok(
      Math.abs(erased.groundMask[untouchedGroundIdx] - origUntouchedGround) < 1e-4,
      "Untouched ground pixel must stay invariant",
    );
  });

  // 9. photo-studio-export.ts: buildStoreZipBytes slash sanitization BEFORE dedup
  await test("9. photo-studio-export.ts: buildStoreZipBytes prevents slash-to-underscore filename collisions", () => {
    const zip = buildStoreZipBytes([
      { fileName: "a/photo.jpg", data: new Uint8Array([1, 2, 3]) },
      { fileName: "a_photo.jpg", data: new Uint8Array([4, 5, 6]) },
      { fileName: "a\\photo.jpg", data: new Uint8Array([7, 8, 9]) },
    ]);
    const names = readZipEntryNames(zip);
    assert.equal(names.length, 3);
    assert.equal(new Set(names).size, 3, `Expected 3 unique sanitized ZIP names, got: ${JSON.stringify(names)}`);
    for (const n of names) {
      assert.ok(!n.includes("/") && !n.includes("\\"), `Path separator leaked into ZIP name: ${n}`);
    }
  });

  // 10. price-tracker.ts: DST wall-time parsing, Bulgarian date with "преди X минути на DD месец", delta fallback
  await test("10. price-tracker.ts: Sofia DST conversion, Bulgarian listing date & delta sort fallback", () => {
    const nowRef = Date.UTC(2026, 11, 8, 12, 0, 0); // 08 Dec 2026 14:00 Sofia
    const parsedRel = parseBulgarianListingDate("Обновена преди 15 минути на 08 декември", nowRef);
    assert.ok(parsedRel, "Expected Bulgarian listing date with leading '15 минути' to parse instead of returning null");
    assert.ok(
      parsedRel.label.includes("08") && parsedRel.label.includes("дек"),
      `Expected parsed date label for 08 декември, got "${parsedRel.label}"`,
    );
    assert.equal(new Date(parsedRel.timestampMs).getUTCDate(), 8);
    assert.equal(new Date(parsedRel.timestampMs).getUTCMonth(), 11);

    // Summer (EEST, UTC+3) vs Winter (EET, UTC+2) exact Sofia wall-clock conversion
    const summerParsed = parseBulgarianListingDate("15 юли 2026 12:00", Date.UTC(2026, 6, 16, 0, 0, 0));
    const winterParsed = parseBulgarianListingDate("15 януари 2026 12:00", Date.UTC(2026, 0, 16, 0, 0, 0));
    assert.ok(summerParsed && winterParsed);
    assert.equal(new Date(summerParsed.timestampMs).getUTCHours(), 9, "12:00 Sofia in July (EEST UTC+3) must be 09:00 UTC");
    assert.equal(new Date(winterParsed.timestampMs).getUTCHours(), 10, "12:00 Sofia in January (EET UTC+2) must be 10:00 UTC");

    // Delta fallback sorting when priceDeltaEur is omitted and only previousPriceEur is set
    const cars = [
      {
        id: "car_small_drop",
        title: "Audi A4",
        isOutdoorDaylight: true,
        priceEur: 19500,
        previousPriceEur: 20000, // -500 delta via fallback
        priceDeltaEur: undefined,
        priceChangedAt: nowRef - 3600_000,
        listingUpdatedAt: nowRef - 3600_000,
        listingUpdatedLabel: "днес",
        specs: {
          make: "Audi",
          model: "A4",
          year: 2020,
          powerHp: 190,
          displacementCc: 1968,
          fuel: "Дизел",
          transmission: "Автомат",
          mileageKm: 120000,
          bodyType: "Седан",
          color: "Черен",
          euroStandard: "Евро 6",
          city: "Варна",
        },
      },
      {
        id: "car_big_drop",
        title: "BMW 530d",
        isOutdoorDaylight: true,
        priceEur: 25000,
        previousPriceEur: 28000, // -3000 delta via fallback
        priceDeltaEur: undefined,
        priceChangedAt: nowRef - 3600_000,
        listingUpdatedAt: nowRef - 3600_000,
        listingUpdatedLabel: "днес",
        specs: {
          make: "BMW",
          model: "530d",
          year: 2021,
          powerHp: 286,
          displacementCc: 2993,
          fuel: "Дизел",
          transmission: "Автомат",
          mileageKm: 95000,
          bodyType: "Седан",
          color: "Сив",
          euroStandard: "Евро 6",
          city: "Варна",
        },
      },
    ];
    const sorted = filterAndSortOutdoorCarsForPrices(cars, "all", "biggest_drop", "", {}, nowRef);
    assert.equal(sorted[0].car.id, "car_big_drop", "Biggest price drop must sort first even when priceDeltaEur is undefined");
  });

  // 11. pro-stabilizer.ts: blur_bg landscape framing avoids 3.16x X amplification
  await test("11. pro-stabilizer.ts: blur_bg landscape framing keeps X translation scale accurate", () => {
    const timesSec = Array.from({ length: 24 }, (_, i) => i / 15);
    // Alternating horizontal hand-shake of ±4px on 192x108 (16:9) analysis canvas
    const pairMotions = timesSec.slice(1).map((_, i) => ({
      dx: i % 2 === 0 ? 4 : -4,
      dy: 0,
      dThetaRad: 0,
      dLogScale: 0,
      rollingShutterSkewPx: 0,
      inlierCount: 20,
      totalPatches: 24,
      confidence: 0.92,
    }));

    const trajBlurBg = buildStabilizationTrajectoryFromMotions({
      timesSec,
      pairMotions,
      analysisWidth: 192,
      analysisHeight: 108,
      srcWidth: 1920,
      srcHeight: 1080,
      options: { mode: "gimbal", viewportAspect: 9 / 16, framingMode: "blur_bg" },
    });
    const trajSmartCrop = buildStabilizationTrajectoryFromMotions({
      timesSec,
      pairMotions,
      analysisWidth: 192,
      analysisHeight: 108,
      srcWidth: 1920,
      srcHeight: 1080,
      options: { mode: "gimbal", viewportAspect: 9 / 16, framingMode: "smart_crop" },
    });

    const maxTxBlur = Math.max(...trajBlurBg.keyframes.map((k) => Math.abs(k.txNorm)));
    const maxTxCrop = Math.max(...trajSmartCrop.keyframes.map((k) => Math.abs(k.txNorm)));
    assert.ok(maxTxBlur > 0, "Expected non-zero stabilization response in blur_bg");
    // In blur_bg (baseAnaW=192) vs smart_crop (baseAnaW=108*9/16=60.75), X norm must be ~3.16x smaller in blur_bg!
    assert.ok(
      maxTxCrop / Math.max(1e-6, maxTxBlur) > 2.2,
      `Expected blur_bg maxTx (${maxTxBlur.toFixed(4)}) to avoid 3.16x smart_crop amplification (${maxTxCrop.toFixed(4)})`,
    );
  });

  // 12. neural-ctc-forced-aligner.ts: empty targets safety
  await test("12. neural-ctc-forced-aligner.ts: forcedAlignCtcViterbi safely handles empty targets", () => {
    const T = 6;
    const C = 4;
    const logProbs = new Float32Array(T * C).fill(-2.0);
    for (let t = 0; t < T; t++) logProbs[t * C] = -0.05; // blank dominant
    const out = forcedAlignCtcViterbi(logProbs, T, C, [], 0);
    assert.equal(out.path.length, T);
    assert.equal(out.frameLogP.length, T);
    for (let t = 0; t < T; t++) {
      assert.equal(out.path[t], 0, "Empty targets must align cleanly to blank column");
      assert.ok(Number.isFinite(out.frameLogP[t]));
    }
  });

  console.log(`\nALL ${passed}/${passed} Pass-2 Audit Regression Tests PASSED!`);
}

void runTests().catch((err) => {
  console.error("Pass-2 Audit Regression Tests FAILED:", err);
  process.exit(1);
});
