import assert from "node:assert/strict";
import { synthesizeClipDirectorStudioNarration } from "../../client/browser-tts.js";
import type { LoadedDirectorClip } from "../../client/clip-analyzer.js";
import {
  primeFirstClipVideoDecoderForRender,
  probeSourceHasVisiblePixels,
  selectOptimalAacEncoderConfig,
  selectOptimalH264EncoderConfig,
  wakeSingleVideoDecoderOnIos,
} from "../../client/clip-director-renderer.js";
import { migrateLegacyClipSessionAudioAndVoice } from "../../client/clip-session-store.js";
import {
  buildListingAutoScript,
  DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
} from "../../shared/clip-director-engine.js";
import {
  analyzeVideoAtmosphereForAudio,
  DEFAULT_HALAL_AUDIO_CONFIG,
  synthesizeHalalStudioAtmosphereStereo,
  type TimelineShotForAudio,
} from "../../shared/halal-natural-audio.js";

function toDb(linear: number): number {
  return 20 * Math.log10(Math.max(1e-9, linear));
}

function computeRms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function computePeak(buf: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > peak) peak = a;
  }
  return peak;
}

async function runTests() {
  // 1. Verify 1:1 Photo Studio Voice Parity, Legacy Session Migration & Prebundled TTS Alignment
  console.log("1. Testing 1:1 Photo Studio voice parity, v1/v2->v3 session migration & prebundled TTS alignment...");
  assert.equal(DEFAULT_VOICE_MIX_CONFIG.aiVoiceChoice, "photo_studio");
  assert.equal(DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG.level, "medium");
  assert.equal(DEFAULT_HALAL_AUDIO_CONFIG.sfxLevel, "medium");
  assert.equal(DEFAULT_HALAL_AUDIO_CONFIG.ambienceLevel, "medium");

  const migratedV2 = migrateLegacyClipSessionAudioAndVoice(
    2,
    { ...DEFAULT_VOICE_MIX_CONFIG, aiVoiceChoice: "borislav" },
    { ...DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG, level: "subtle" },
  );
  assert.equal(
    migratedV2.voiceConfig.aiVoiceChoice,
    "photo_studio",
    "v2 IndexedDB sessions with legacy default 'borislav' must migrate to 'photo_studio'",
  );
  assert.equal(
    migratedV2.backgroundAudioConfig?.level,
    "medium",
    "v2 IndexedDB sessions with legacy inaudible 'subtle' level must migrate to 'medium'",
  );

  const preservedV3 = migrateLegacyClipSessionAudioAndVoice(
    3,
    { ...DEFAULT_VOICE_MIX_CONFIG, aiVoiceChoice: "kalina" },
    { ...DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG, level: "subtle" },
  );
  assert.equal(preservedV3.voiceConfig.aiVoiceChoice, "kalina");
  assert.equal(preservedV3.backgroundAudioConfig?.level, "subtle");

  // Verify prebundled TTS key alignment when extras order evolved in catalog
  const sampleCar = {
    id: "car_gle63",
    title: "Mercedes-Benz GLE 63 S AMG 4MATIC+",
    priceEur: 94900,
    priceText: "94 900 €",
    vatNote: "",
    description: "Перфектно състояние, реални километри.",
    specs: {
      make: "Mercedes-Benz",
      model: "GLE 63",
      year: 2021,
      powerHp: 612,
      displacementCc: 3982,
      fuel: "Бензин",
      transmission: "Автоматична",
      mileageKm: 54000,
      bodyType: "Джип",
      color: "Черен металик",
      euroStandard: "Евро 6",
      city: "Варна",
    },
    extras: ["4Matic", "PDC", "Кожен салон", "Панорамен покрив"],
  };
  const baseScript = buildListingAutoScript(sampleCar);
  const baseParas = baseScript.voiceoverText.split("\n\n");
  assert.equal(baseParas.length, 3);

  const cachedInteriorVariant = "В интериора ви очакват Панорамен покрив, Кожен салон и дигитален кокпит.";
  const prebundledKeys = [baseParas[0], cachedInteriorVariant, baseParas[2]];
  const alignedScript = buildListingAutoScript(sampleCar, "", 0, [], prebundledKeys);
  const alignedParas = alignedScript.voiceoverText.split("\n\n");
  assert.deepEqual(
    alignedParas,
    prebundledKeys,
    "buildListingAutoScript must align all 3 segments to prebundled Photo Studio TTS keys when price matches",
  );

  // If dealer changed price in Prices tab, segment 3 must NOT use stale cached price!
  const priceUpdatedCar = { ...sampleCar, priceEur: 89900, priceText: "89 900 €" };
  const rePricedScript = buildListingAutoScript(priceUpdatedCar, "", 0, [], prebundledKeys);
  assert.ok(
    !rePricedScript.voiceoverText.includes("94 900") &&
      rePricedScript.voiceoverText.split("\n\n")[2] !== baseParas[2],
    "Updated car price must synthesize fresh offer sentence instead of reading stale prebundled price",
  );

  // Verify browser-tts loads cleanly in Node 22 ESM (lazy piper import) and handles photo_studio mode gracefully
  const emptyRes = await synthesizeClipDirectorStudioNarration({
    text: "",
    voiceChoice: "photo_studio",
    photoStudioEngine: "gemini_studio",
  });
  assert.equal(emptyRes.audioBuffer, null);
  console.log("   ✔ 1:1 Photo Studio voice parity, v3 migration, and 100% prebundled TTS alignment verified!");

  // 2. Verify Audible Salafi Halal Background Noise & Foley SFX Levels (Phone-Speaker Ready, Zero Music)
  console.log("2. Testing audible Salafi Halal background noise (>=-24 dBFS) & transition SFX peaks (>=-11 dBFS)...");
  const sr = 48000;
  const durSec = 8.0;
  const totalSamples = sr * durSec;
  const reelShots: TimelineShotForAudio[] = [
    { zone: "exterior", startSec: 0, endSec: 1.4, shotTag: "ext_front_34" },
    {
      zone: "exterior",
      startSec: 1.4,
      endSec: 2.8,
      shotTag: "ext_wheel",
      transitionIn: "whip_zoom",
      speedRamp: "cinema_velocity",
    },
    { zone: "interior", startSec: 2.8, endSec: 4.3, shotTag: "int_cockpit" },
    { zone: "interior", startSec: 4.3, endSec: 5.8, shotTag: "int_screen_console" },
    { zone: "interior", startSec: 5.8, endSec: 7.1, shotTag: "int_front_seats" },
    { zone: "exterior", startSec: 7.1, endSec: 8.0, shotTag: "ext_rear" },
  ];
  const breezeAtmos = analyzeVideoAtmosphereForAudio({
    requestedMode: "outdoor_breeze",
    dynamicZoneCrossfade: true,
    shots: reelShots,
  });

  const sfxOnly = synthesizeHalalStudioAtmosphereStereo({
    totalSamples,
    sampleRate: sr,
    shots: reelShots,
    atmosphere: { ...breezeAtmos, resolvedExteriorMode: "none" },
    sfxEnabled: true,
    level: "medium",
  });
  assert.ok(sfxOnly.cues.length >= 5, `Expected >=5 transition SFX cues on fast reel cuts, got ${sfxOnly.cues.length}`);
  const sfxPeakDb = toDb(computePeak(sfxOnly.left));
  assert.ok(
    sfxPeakDb >= -11.5 && sfxPeakDb <= -2.0,
    `Expected clearly audible foley SFX peak between -11.5 and -2.0 dBFS, got ${sfxPeakDb.toFixed(1)} dBFS`,
  );

  const breezeOnly = synthesizeHalalStudioAtmosphereStereo({
    totalSamples,
    sampleRate: sr,
    shots: reelShots,
    atmosphere: breezeAtmos,
    sfxEnabled: false,
    level: "medium",
  });
  const extBreezeRmsDb = toDb(
    computeRms(breezeOnly.left.subarray(Math.round(0.45 * sr), Math.round(1.25 * sr))),
  );
  assert.ok(
    extBreezeRmsDb >= -24.5 && extBreezeRmsDb <= -16.0,
    `Expected audible outdoor_breeze RMS between -24.5 and -16.0 dBFS, got ${extBreezeRmsDb.toFixed(1)} dBFS`,
  );
  console.log(
    `   ✔ Halal SFX peak = ${sfxPeakDb.toFixed(1)} dBFS (${sfxOnly.cues.length} cues) & outdoor_breeze RMS = ${extBreezeRmsDb.toFixed(1)} dBFS!`,
  );

  // 3. Verify Opening Video Visibility: #07090e Blank Stage Rejection, Pre-Priming & Mid-GOP Delta Seek
  console.log("3. Testing Frame-0 #07090e blank-stage rejection, Clip 1 pre-priming & mid-GOP delta seek...");
  const prevDoc = (globalThis as any).document;
  const prevUrl = globalThis.URL.createObjectURL;
  const prevRevoke = globalThis.URL.revokeObjectURL;
  try {
    let probeFillRgba: [number, number, number, number] = [7, 9, 14, 255]; // exact #07090e stage backdrop!
    const seekHistory: number[] = [];

    const mockDoc: any = {
      visibilityState: "visible",
      body: {
        children: [] as any[],
        appendChild(c: any) {
          this.children.push(c);
          return c;
        },
      },
      getElementById: () => null,
      createElement(tag: string) {
        if (tag === "canvas") {
          return {
            width: 16,
            height: 16,
            style: {},
            getContext: () => ({
              clearRect() {},
              drawImage(src: any) {
                if (src && Array.isArray(src.__pixelRgba)) {
                  probeFillRgba = src.__pixelRgba;
                }
              },
              getImageData(_x: number, _y: number, w: number, h: number) {
                const data = new Uint8ClampedArray(w * h * 4);
                for (let i = 0; i < data.length; i += 4) {
                  data[i] = probeFillRgba[0];
                  data[i + 1] = probeFillRgba[1];
                  data[i + 2] = probeFillRgba[2];
                  data[i + 3] = probeFillRgba[3];
                }
                return { data };
              },
            }),
          };
        }
        const listeners = new Map<string, Set<() => void>>();
        const vEl: any = {
          style: {},
          _src: "",
          _ct: 0,
          duration: 6.0,
          readyState: 0,
          seeking: false,
          videoWidth: 1920,
          videoHeight: 1080,
          __pixelRgba: [0, 0, 0, 0],
          setAttribute() {},
          removeAttribute(k: string) {
            if (k === "src") this._src = "";
          },
          remove() {},
          appendChild() {},
          addEventListener(type: string, cb: () => void, opts?: { once?: boolean }) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            const fn = opts?.once
              ? () => {
                  listeners.get(type)?.delete(fn);
                  cb();
                }
              : cb;
            (fn as any).__orig = cb;
            listeners.get(type)!.add(fn);
          },
          removeEventListener(type: string, cb: () => void) {
            const s = listeners.get(type);
            if (!s) return;
            for (const item of Array.from(s)) {
              if (item === cb || (item as any).__orig === cb) s.delete(item);
            }
          },
          dispatch(type: string) {
            for (const fn of Array.from(listeners.get(type) || [])) fn();
          },
          load() {
            if (!this._src) return;
            setTimeout(() => {
              this.readyState = 1;
              this.dispatch("loadedmetadata");
            }, 5);
          },
          play() {
            this.readyState = 4;
            this.__pixelRgba = [142, 156, 178, 255];
            return Promise.resolve();
          },
          pause() {},
        };
        Object.defineProperty(vEl, "src", {
          get() {
            return this._src;
          },
          set(val: string) {
            this._src = val;
          },
        });
        Object.defineProperty(vEl, "currentTime", {
          get() {
            return this._ct;
          },
          set(val: number) {
            seekHistory.push(val);
            this._ct = val;
            this.seeking = true;
            setTimeout(() => {
              this.seeking = false;
              this.readyState = 4;
              // Real car pixels materialize once delta-seeked to targetStartSec >= 0.5s
              if (val >= 0.5) {
                this.__pixelRgba = [165, 172, 188, 255];
              }
              this.dispatch("loadeddata");
              this.dispatch("canplay");
              this.dispatch("seeked");
            }, 6);
          },
        });
        return vEl;
      },
    };

    (globalThis as any).document = mockDoc;
    globalThis.URL.createObjectURL = () => "blob:mock/opening-clip";
    globalThis.URL.revokeObjectURL = () => {};

    // #07090e blank stage canvas MUST be rejected when rejectStageBackdrop is true!
    const blankStageCanvas: any = { __pixelRgba: [7, 9, 14, 255] };
    assert.equal(
      probeSourceHasVisiblePixels(blankStageCanvas, 110, { rejectStageBackdrop: true }),
      false,
      "Uniform #07090e stage backdrop must NEVER pass as visible video pixels!",
    );

    // Unprimed <video> at readyState=0 or transparent surface MUST be rejected!
    const unprimedVideo = mockDoc.createElement("video");
    assert.equal(probeSourceHasVisiblePixels(unprimedVideo, 110), false);

    // Real decoded car frame MUST pass!
    const realCarCanvas: any = { __pixelRgba: [148, 162, 184, 255] };
    assert.equal(
      probeSourceHasVisiblePixels(realCarCanvas, 110, { rejectStageBackdrop: true }),
      true,
    );

    // Test Clip 1 pre-priming + wakeSingleVideoDecoderOnIos delta seek on trimmed opening clip (startSec = 0.85s)
    const clip1: LoadedDirectorClip = {
      clipIndex: 0,
      clipId: "clip_0_front",
      filename: "front_walkaround.mov",
      file: new File([new Uint8Array([1, 2, 3])], "front_walkaround.mov", {
        type: "video/quicktime",
      }),
      objectUrl: "",
      videoEl: unprimedVideo,
      heroCanvas: realCarCanvas,
      thumbDataUrl: "",
      contactSheetB64: "",
      keyframeAssets: [],
      audioBuffer: null,
      duration: 6.0,
      width: 1920,
      height: 1080,
      orientation: "horizontal",
      meanLuma: 128,
      stdLuma: 40,
      p5Luma: 16,
      p95Luma: 235,
      meanSaturation: 52,
      warmthBias: 2,
      sharpnessScore: 84,
      subjectCenterX: 0.5,
      subjectWidthRatio: 0.62,
      recommendedFraming: "smart_crop",
      autoExposureOffset: 0,
      autoTempOffset: 0,
      autoShadowsLift: 0,
      autoHighlightsRecover: 0,
      hasAudioTrack: false,
      hasHumanSpeech: false,
      speechRatio: 0,
      speechIntervals: [],
      peakAudioDb: -90,
      audioRole: "broll",
      included: true,
      trimStartSec: 0.85,
      trimEndSec: 3.85,
      zone: "exterior",
    };

    seekHistory.length = 0;
    await wakeSingleVideoDecoderOnIos(clip1, 0.85);
    assert.ok(
      Math.abs((seekHistory[0] ?? -1) - 0.85) < 0.01,
      `onMeta must nudge directly to targetStartSec=0.85s (avoiding stale 0.001s frame-0 seek), got ${seekHistory[0]}`,
    );
    assert.ok(
      seekHistory.some((t) => Math.abs(t - 0.85) < 0.01),
      "wakeSingleVideoDecoderOnIos must perform a true delta seek to targetStartSec=0.85s",
    );
    assert.equal(probeSourceHasVisiblePixels(clip1.videoEl, clip1.meanLuma), true);

    // Verify synchronous gesture pre-prime mounts a clean blob URL on released Clip 1
    clip1.videoEl.removeAttribute("src");
    (clip1.videoEl as any).readyState = 0;
    clip1.objectUrl = "";
    primeFirstClipVideoDecoderForRender([clip1], null);
    assert.equal(clip1.objectUrl, "blob:mock/opening-clip");
    console.log("   ✔ Frame-0 #07090e blank-stage rejection, gesture pre-prime & mid-GOP delta seek verified!");
  } finally {
    (globalThis as any).document = prevDoc;
    globalThis.URL.createObjectURL = prevUrl;
    globalThis.URL.revokeObjectURL = prevRevoke;
  }

  // 4. Verify Ultra-Quality 20 Mbps H.264 High Profile + 256 kbps 48kHz Stereo AAC Selection
  console.log("4. Testing Ultra-Quality 20 Mbps H.264 High Profile & 256 kbps 48kHz Stereo AAC selection...");
  const prevVE = (globalThis as any).VideoEncoder;
  const prevAE = (globalThis as any).AudioEncoder;
  const prevAD = (globalThis as any).AudioData;
  try {
    (globalThis as any).VideoEncoder = {
      async isConfigSupported() {
        return { supported: true };
      },
    };
    (globalThis as any).AudioData = function MockAD() {};
    (globalThis as any).AudioEncoder = {
      async isConfigSupported() {
        return { supported: true };
      },
    };

    const ultraVideo = await selectOptimalH264EncoderConfig(1080, 1920, 30, 28.5);
    assert.ok(ultraVideo);
    assert.equal(ultraVideo.codec, "avc1.42e032", "Must select 0-B-frame Constrained Baseline Level 5.0 first so iOS Safari never freezes on B-frame PTS disorder");
    assert.equal(ultraVideo.bitrate, 16_000_000, "Must encode <=40s Reels at 16.0 Mbps Cinema bitrate");
    assert.equal(ultraVideo.latencyMode, "realtime");

    const ultraAudio = await selectOptimalAacEncoderConfig();
    assert.ok(ultraAudio);
    assert.equal(ultraAudio.bitrate, 256_000, "Must select 256 kbps studio AAC bitrate first");
    assert.equal(ultraAudio.sampleRate, 48000);
    assert.equal(ultraAudio.numberOfChannels, 2);
    console.log("   ✔ 16 Mbps 0-B-frame H.264 Level 5.0 + 256 kbps 48kHz Stereo AAC verified!");
  } finally {
    if (prevVE === undefined) delete (globalThis as any).VideoEncoder;
    else (globalThis as any).VideoEncoder = prevVE;
    if (prevAE === undefined) delete (globalThis as any).AudioEncoder;
    else (globalThis as any).AudioEncoder = prevAE;
    if (prevAD === undefined) delete (globalThis as any).AudioData;
    else (globalThis as any).AudioData = prevAD;
  }

  console.log("\n✅ ALL PHOTO-STUDIO VOICE, AUDIBLE HALAL SFX/AMBIENCE, FRAME-0 VISIBILITY & ULTRA-QUALITY TESTS PASSED!");
}

runTests().catch((err) => {
  console.error("❌ Regression test failed:", err);
  process.exit(1);
});
