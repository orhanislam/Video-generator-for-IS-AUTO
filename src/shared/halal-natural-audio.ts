import type { BrandingConfig, HalalAmbienceMode, HalalAudioLevel, PhotoZone } from "./types.js";

/**
 * 100% Salafi Halal Natural SFX & Natural Background Ambience DSP Mixer.
 *
 * STRICT ISLAMIC COMPLIANCE GUARANTEE:
 * - ZERO musical instruments, ZERO melodies, ZERO harmonies/chords, ZERO pitched oscillators/drones/chimes,
 *   ZERO drums/beats/rhythmic percussion.
 * - Every single sound is synthesized purely from aperiodic filtered natural noise and damped physical
 *   mechanical foley impulses (natural outdoor breeze, gentle rain, quiet cabin air, mechanical DSLR camera
 *   shutter, luxury car door close thud + latch, and unpitched natural air transition).
 * - Preserves exact sample length of the voice narration so 100% TTS subtitle sync is never altered.
 */

export interface HalalAudioConfig {
  sfxEnabled: boolean;
  sfxLevel: HalalAudioLevel;
  ambienceMode: HalalAmbienceMode;
  ambienceLevel: HalalAudioLevel;
}

export interface HalalTimelineCue {
  timeSec: number;
  kind: "intro_shutter" | "car_door_close" | "air_whoosh" | "latch_click";
}

export interface TimelineShotForAudio {
  zone: PhotoZone;
  startSec: number;
  endSec: number;
  shotTag?: string;
}

export const DEFAULT_HALAL_AUDIO_CONFIG: HalalAudioConfig = {
  sfxEnabled: true,
  sfxLevel: "subtle",
  ambienceMode: "outdoor_breeze",
  ambienceLevel: "subtle",
};

export function resolveHalalAudioConfig(
  branding?: Partial<BrandingConfig> | null,
): HalalAudioConfig {
  const ambienceMode: HalalAmbienceMode =
    branding?.halalAmbienceMode === "gentle_rain" ||
    branding?.halalAmbienceMode === "cabin_air" ||
    branding?.halalAmbienceMode === "none" ||
    branding?.halalAmbienceMode === "outdoor_breeze"
      ? branding.halalAmbienceMode
      : DEFAULT_HALAL_AUDIO_CONFIG.ambienceMode;

  const sfxLevel: HalalAudioLevel =
    branding?.halalSfxLevel === "medium" ? "medium" : "subtle";
  const ambienceLevel: HalalAudioLevel =
    branding?.halalAmbienceLevel === "medium" ? "medium" : "subtle";

  return {
    sfxEnabled: branding?.halalSfxEnabled !== false,
    sfxLevel,
    ambienceMode,
    ambienceLevel,
  };
}

/**
 * Deterministic Xorshift32 PRNG (purely aperiodic noise source — zero periodic oscillators).
 */
function createNoisePrng(seed = 0x51a7f319): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 0xffffffff) * 2 - 1;
  };
}

/**
 * Builds crisp, non-intrusive natural foley cue points strictly synchronized with the visual shot timeline.
 * - t = 0.03s: soft DSLR camera shutter click (exterior hero reveal)
 * - Exterior -> Interior transition: solid luxury car door close + mechanical latch
 * - Interior -> Exterior transition: gentle mechanical latch + natural air breath
 * - Major visual cuts spaced >= 1.65s apart: whisper-light unpitched natural air whoosh or subtle shutter click
 */
export function buildHalalSfxCuesFromShots(
  shots: readonly TimelineShotForAudio[],
  totalDurationSec: number,
): HalalTimelineCue[] {
  if (totalDurationSec <= 0.4) return [];
  const cues: HalalTimelineCue[] = [{ timeSec: 0.03, kind: "intro_shutter" }];
  let lastCueSec = 0.03;

  for (let i = 1; i < shots.length; i++) {
    const prev = shots[i - 1];
    const curr = shots[i];
    const t = curr.startSec;
    if (!Number.isFinite(t) || t < 0.35 || t > totalDurationSec - 0.35) continue;

    if (prev.zone === "exterior" && curr.zone === "interior") {
      // Entering cabin: realistic damped car door close slightly anticipating the fade
      cues.push({ timeSec: Math.max(0.25, t - 0.05), kind: "car_door_close" });
      lastCueSec = t;
    } else if (prev.zone === "interior" && curr.zone === "exterior") {
      // Exiting back to exterior/specs: soft natural air breath
      if (t - lastCueSec >= 0.9) {
        cues.push({ timeSec: Math.max(0.25, t - 0.06), kind: "air_whoosh" });
        lastCueSec = t;
      }
    } else if (t - lastCueSec >= 1.75) {
      // Subtle cut cue: soft shutter click on close-up details, natural air whoosh on wider cuts
      const isCloseUp = Boolean(
        curr.shotTag &&
          /(wheel|headlight|taillight|grille|mirror|engine|gauges|screen|audio|door_panel|key_fob)/i.test(
            curr.shotTag,
          ),
      );
      cues.push({
        timeSec: Math.max(0.25, t - (isCloseUp ? 0.01 : 0.06)),
        kind: isCloseUp ? "latch_click" : "air_whoosh",
      });
      lastCueSec = t;
    }
  }

  return cues;
}

/**
 * Generates a pure non-musical natural ambient noise bed (no tones, no pitches, no instruments).
 */
function generateNaturalAmbienceBed(
  lengthSamples: number,
  sampleRate: number,
  mode: HalalAmbienceMode,
  seed: number,
): Float32Array {
  const out = new Float32Array(lengthSamples);
  if (mode === "none" || lengthSamples <= 0) return out;

  const rand = createNoisePrng(seed ^ 0x9e3779b9);

  // Paul Kellet pink-noise approximation state (pure broadband aperiodic spectrum)
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;

  // One-pole filter states (HPF removes DC/sub-mud; cascaded LPF gives smooth natural air shape)
  let hpPrevIn = 0;
  let hpPrevOut = 0;
  let lp1 = 0;
  let lp2 = 0;

  // Ultra-slow random-walk organic gust modulators (aperiodic — zero periodic LFO!)
  let gustRaw = 0;
  let gustSmooth = 0;
  let cutoffWalk = 0;

  // Rain micro-droplet transient state
  let dropEnv = 0;
  let dropHp = 0;
  let dropLp = 0;

  const hpCoeff = Math.exp((-2 * Math.PI * (mode === "gentle_rain" ? 160 : 62)) / sampleRate);
  const gustRate = 1 / (sampleRate * 1.4);
  const walkRate = 1 / (sampleRate * 0.9);
  const fadeSamples = Math.min(Math.round(sampleRate * 0.35), Math.floor(lengthSamples / 4));

  for (let i = 0; i < lengthSamples; i++) {
    const white = rand();

    // Broadband pink noise
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
    b6 = white * 0.115926;

    // Aperiodic slow organic envelope walk
    gustRaw = gustRaw * (1 - gustRate) + rand() * gustRate * 18;
    gustSmooth = gustSmooth * (1 - gustRate * 0.6) + gustRaw * (gustRate * 0.6);
    cutoffWalk = cutoffWalk * (1 - walkRate) + rand() * walkRate * 14;

    let sample = 0;

    if (mode === "outdoor_breeze") {
      // Gentle open-air breeze: soft pink/brown air flow with natural slow gusts (240..720 Hz)
      const gustMod = Math.max(0.55, Math.min(1.45, 0.95 + gustSmooth * 1.9));
      const cutHz = Math.max(220, Math.min(780, 420 + cutoffWalk * 480));
      const a = 1 - Math.exp((-2 * Math.PI * cutHz) / sampleRate);
      lp1 += a * (pink - lp1);
      lp2 += a * (lp1 - lp2);

      // Gentle high-pass to eliminate mud
      const hpOut = hpCoeff * (hpPrevOut + lp2 - hpPrevIn);
      hpPrevIn = lp2;
      hpPrevOut = hpOut;
      sample = hpOut * gustMod * 1.45;
    } else if (mode === "gentle_rain") {
      // Soft calm natural rain bed + subtle sparse natural water micro-droplets
      const cutHz = Math.max(1800, Math.min(3400, 2500 + cutoffWalk * 900));
      const a = 1 - Math.exp((-2 * Math.PI * cutHz) / sampleRate);
      const bed = pink * 0.8 + white * 0.08;
      lp1 += a * (bed - lp1);
      const hpOut = hpCoeff * (hpPrevOut + lp1 - hpPrevIn);
      hpPrevIn = lp1;
      hpPrevOut = hpOut;

      // Occasional tiny soft droplet impulse (non-tonal filtered noise burst ~3ms)
      if (Math.abs(rand()) > 0.99965) {
        dropEnv = Math.min(1, dropEnv + 0.35 + Math.abs(rand()) * 0.35);
      }
      dropEnv *= Math.exp(-1 / (sampleRate * 0.0032));
      const dWhite = rand() * dropEnv;
      dropLp += 0.28 * (dWhite - dropLp);
      dropHp = 0.84 * (dropHp + dropLp - dWhite * 0.15);

      const rainSwell = Math.max(0.82, Math.min(1.18, 1.0 + gustSmooth * 0.8));
      sample = (hpOut * 0.82 + dropHp * 0.22) * rainSwell;
    } else {
      // "cabin_air": ultra-smooth warm natural air texture (75..520 Hz)
      const cutHz = Math.max(200, Math.min(540, 340 + cutoffWalk * 260));
      const a = 1 - Math.exp((-2 * Math.PI * cutHz) / sampleRate);
      lp1 += a * (pink - lp1);
      lp2 += a * (lp1 - lp2);
      const hpOut = hpCoeff * (hpPrevOut + lp2 - hpPrevIn);
      hpPrevIn = lp2;
      hpPrevOut = hpOut;
      sample = hpOut * 1.35;
    }

    // Smooth fade-in and fade-out at video edges
    let edgeGain = 1;
    if (fadeSamples > 0) {
      if (i < fadeSamples) edgeGain = i / fadeSamples;
      else if (i > lengthSamples - fadeSamples) edgeGain = (lengthSamples - i) / fadeSamples;
    }
    out[i] = sample * edgeGain;
  }

  // Normalize bed RMS to a consistent reference (-20 dBFS RMS before user level gain)
  let sumSq = 0;
  for (let i = 0; i < out.length; i++) sumSq += out[i] * out[i];
  const rms = Math.sqrt(sumSq / Math.max(1, out.length));
  if (rms > 1e-6) {
    const scale = 0.1 / rms;
    for (let i = 0; i < out.length; i++) out[i] *= scale;
  }

  return out;
}

/**
 * Adds a single pure non-musical natural foley SFX directly into `target` at `startSample`.
 */
function stampHalalFoleySfx(
  target: Float32Array,
  sampleRate: number,
  startSample: number,
  kind: HalalTimelineCue["kind"],
  gain: number,
  seed: number,
): void {
  const rand = createNoisePrng(seed);

  if (kind === "intro_shutter") {
    // Crisp authentic DSLR mechanical shutter (mirror flip + curtain tap, 48ms, zero pitch)
    const durSamples = Math.round(sampleRate * 0.055);
    const secondOffset = Math.round(sampleRate * 0.017);
    let lp1 = 0;
    let hp1 = 0;
    let prevIn = 0;
    const hpA = Math.exp((-2 * Math.PI * 1150) / sampleRate);
    const lpA = 1 - Math.exp((-2 * Math.PI * 4600) / sampleRate);

    for (let i = 0; i < durSamples; i++) {
      const idx = startSample + i;
      if (idx < 0 || idx >= target.length) continue;

      const t1 = i / sampleRate;
      const env1 = Math.min(1, t1 / 0.0014) * Math.exp(-t1 / 0.0065);
      let env2 = 0;
      if (i >= secondOffset) {
        const t2 = (i - secondOffset) / sampleRate;
        env2 = Math.min(1, t2 / 0.0011) * Math.exp(-t2 / 0.0052) * 0.78;
      }

      const raw = rand() * (env1 + env2);
      lp1 += lpA * (raw - lp1);
      hp1 = hpA * (hp1 + lp1 - prevIn);
      prevIn = lp1;
      target[idx] += hp1 * gain * 0.55;
    }
    return;
  }

  if (kind === "car_door_close") {
    // Solid damped luxury car door close (low-frequency air thud + brief double latch click, 165ms)
    // Purely aperiodic filtered noise — ZERO sine oscillator / ZERO tonal sub-drop!
    const durSamples = Math.round(sampleRate * 0.175);
    const latch1At = Math.round(sampleRate * 0.012);
    const latch2At = Math.round(sampleRate * 0.032);

    let thudLp1 = 0;
    let thudLp2 = 0;
    let thudHp = 0;
    let thudPrev = 0;
    const thudLpA = 1 - Math.exp((-2 * Math.PI * 145) / sampleRate);
    const thudHpA = Math.exp((-2 * Math.PI * 42) / sampleRate);

    let clickLp = 0;
    let clickHp = 0;
    let clickPrev = 0;
    const clickLpA = 1 - Math.exp((-2 * Math.PI * 3400) / sampleRate);
    const clickHpA = Math.exp((-2 * Math.PI * 1350) / sampleRate);

    for (let i = 0; i < durSamples; i++) {
      const idx = startSample + i;
      if (idx < 0 || idx >= target.length) continue;

      const t = i / sampleRate;
      // Heavy cabin-pressure damped impulse
      const thudEnv = Math.min(1, t / 0.006) * Math.exp(-t / 0.038);
      const nThud = rand() * thudEnv;
      thudLp1 += thudLpA * (nThud - thudLp1);
      thudLp2 += thudLpA * (thudLp1 - thudLp2);
      thudHp = thudHpA * (thudHp + thudLp2 - thudPrev);
      thudPrev = thudLp2;

      // Crisp metallic mechanical door latch double-tap
      let clickEnv = 0;
      if (i >= latch1At) {
        const tc1 = (i - latch1At) / sampleRate;
        clickEnv += Math.min(1, tc1 / 0.001) * Math.exp(-tc1 / 0.0045) * 0.52;
      }
      if (i >= latch2At) {
        const tc2 = (i - latch2At) / sampleRate;
        clickEnv += Math.min(1, tc2 / 0.001) * Math.exp(-tc2 / 0.0055) * 0.36;
      }
      const nClick = rand() * clickEnv;
      clickLp += clickLpA * (nClick - clickLp);
      clickHp = clickHpA * (clickHp + clickLp - clickPrev);
      clickPrev = clickLp;

      target[idx] += (thudHp * 2.7 + clickHp * 0.42) * gain;
    }
    return;
  }

  if (kind === "latch_click") {
    // Whisper-soft tactile mechanical click (26ms)
    const durSamples = Math.round(sampleRate * 0.03);
    let lp = 0;
    let hp = 0;
    let prev = 0;
    const lpA = 1 - Math.exp((-2 * Math.PI * 3900) / sampleRate);
    const hpA = Math.exp((-2 * Math.PI * 1500) / sampleRate);

    for (let i = 0; i < durSamples; i++) {
      const idx = startSample + i;
      if (idx < 0 || idx >= target.length) continue;
      const t = i / sampleRate;
      const env = Math.min(1, t / 0.0012) * Math.exp(-t / 0.0055);
      const n = rand() * env;
      lp += lpA * (n - lp);
      hp = hpA * (hp + lp - prev);
      prev = lp;
      target[idx] += hp * gain * 0.36;
    }
    return;
  }

  // "air_whoosh": soft unpitched natural air breath (185ms, non-resonant broad envelope)
  const durSamples = Math.round(sampleRate * 0.19);
  let lp1 = 0;
  let lp2 = 0;
  let hp = 0;
  let prev = 0;
  const hpA = Math.exp((-2 * Math.PI * 240) / sampleRate);

  for (let i = 0; i < durSamples; i++) {
    const idx = startSample + i;
    if (idx < 0 || idx >= target.length) continue;
    const u = i / Math.max(1, durSamples - 1);
    const bell = Math.sin(Math.PI * u);
    const env = bell * bell;
    // Soft non-resonant air cutoff opening and closing gently
    const cutHz = 360 + 1150 * env;
    const lpA = 1 - Math.exp((-2 * Math.PI * cutHz) / sampleRate);
    const n = rand() * env;
    lp1 += lpA * (n - lp1);
    lp2 += lpA * (lp1 - lp2);
    hp = hpA * (hp + lp2 - prev);
    prev = lp2;
    target[idx] += hp * gain * 0.48;
  }
}

/**
 * Computes a smooth voice-activity envelope (0..1) from narration PCM for gentle ambience ducking.
 */
function computeVoiceActivityEnvelope(voicePcm: Float32Array, sampleRate: number): Float32Array {
  const env = new Float32Array(voicePcm.length);
  const attack = 1 - Math.exp(-1 / (sampleRate * 0.025));
  const release = 1 - Math.exp(-1 / (sampleRate * 0.22));
  let level = 0;

  for (let i = 0; i < voicePcm.length; i++) {
    const a = Math.abs(voicePcm[i]);
    level += (a > level ? attack : release) * (a - level);
    // Map typical voice RMS (0.04..0.22) smoothly to 0..1 activity
    env[i] = Math.min(1, Math.max(0, (level - 0.015) / 0.085));
  }
  return env;
}

/**
 * Mixes 100% Salafi Halal natural background ambience + natural mechanical/air foley SFX
 * directly onto a normalized narration PCM buffer without altering its sample count or timing.
 */
export function mixHalalNaturalAudioIntoNarration(params: {
  voicePcm: Float32Array;
  sampleRate: number;
  shots: readonly TimelineShotForAudio[];
  config?: Partial<HalalAudioConfig>;
  seed?: number;
}): Float32Array {
  const { voicePcm, sampleRate, shots } = params;
  const cfg: HalalAudioConfig = {
    ...DEFAULT_HALAL_AUDIO_CONFIG,
    ...(params.config || {}),
  };

  if (voicePcm.length === 0 || (!cfg.sfxEnabled && cfg.ambienceMode === "none")) {
    return new Float32Array(voicePcm);
  }

  const seed = params.seed ?? 0x2026b615;
  const out = new Float32Array(voicePcm);
  const totalDurationSec = voicePcm.length / sampleRate;
  const voiceEnv = computeVoiceActivityEnvelope(voicePcm, sampleRate);

  // 1. Subtle natural background ambience with automatic voice-activity ducking
  if (cfg.ambienceMode !== "none") {
    const bed = generateNaturalAmbienceBed(voicePcm.length, sampleRate, cfg.ambienceMode, seed);
    // Bed is normalized to 0.1 RMS (-20 dBFS).
    // "subtle" -> ~0.30 (-30.5 dBFS RMS in pauses, ~-34 dBFS under speech)
    // "medium" -> ~0.52 (-25.7 dBFS RMS in pauses, ~-29 dBFS under speech)
    const baseAmbGain = cfg.ambienceLevel === "medium" ? 0.52 : 0.3;
    for (let i = 0; i < out.length; i++) {
      const duck = 1 - voiceEnv[i] * 0.34;
      out[i] += bed[i] * baseAmbGain * duck;
    }
  }

  // 2. Crisp Salafi Halal natural foley SFX locked to exact visual transitions
  if (cfg.sfxEnabled) {
    const sfxLayer = new Float32Array(voicePcm.length);
    const cues = buildHalalSfxCuesFromShots(shots, totalDurationSec);
    const baseSfxGain = cfg.sfxLevel === "medium" ? 0.34 : 0.21;

    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      const startSample = Math.max(0, Math.min(voicePcm.length - 1, Math.round(cue.timeSec * sampleRate)));
      stampHalalFoleySfx(
        sfxLayer,
        sampleRate,
        startSample,
        cue.kind,
        baseSfxGain,
        (seed + i * 7919) >>> 0,
      );
    }

    for (let i = 0; i < out.length; i++) {
      // Gentle speech-aware reduction on SFX so narration syllables are never masked
      const duck = 1 - voiceEnv[i] * 0.25;
      out[i] += sfxLayer[i] * duck;
    }
  }

  // 3. Transparent broadcast soft-ceiling limiter (<= -1.0 dBFS / 0.891)
  const ceiling = 0.891;
  for (let i = 0; i < out.length; i++) {
    const x = out[i];
    if (Math.abs(x) > ceiling) {
      out[i] = Math.sign(x) * (ceiling + (1 - ceiling) * Math.tanh((Math.abs(x) - ceiling) / (1 - ceiling)));
      if (out[i] > 0.96) out[i] = 0.96;
      else if (out[i] < -0.96) out[i] = -0.96;
    }
  }

  return out;
}

/**
 * Generates a short 3.0-second WAV demo (ArrayBuffer) for instant in-Studio audition of
 * the selected Salafi Halal natural ambience + natural SFX cues (shutter -> door close -> air transition).
 */
export function buildHalalAudioPreviewWav(
  config: Partial<HalalAudioConfig>,
  sampleRate = 44100,
): ArrayBuffer {
  const durationSec = 3.0;
  const totalSamples = Math.round(durationSec * sampleRate);
  const silentBase = new Float32Array(totalSamples);
  const demoShots: TimelineShotForAudio[] = [
    { zone: "exterior", startSec: 0, endSec: 1.1, shotTag: "ext_front_34" },
    { zone: "interior", startSec: 1.1, endSec: 2.15, shotTag: "int_cockpit" },
    { zone: "exterior", startSec: 2.15, endSec: 3.0, shotTag: "ext_wheel" },
  ];
  const mixed = mixHalalNaturalAudioIntoNarration({
    voicePcm: silentBase,
    sampleRate,
    shots: demoShots,
    config,
    seed: 0x15a07001,
  });

  // Gentle preview boost (+5 dB) so subtle ambience & foley are easy to evaluate standalone without narration
  const boost = 1.75;
  const numBytes = mixed.length * 2;
  const buf = new ArrayBuffer(44 + numBytes);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, numBytes, true);

  let off = 44;
  for (let i = 0; i < mixed.length; i++) {
    const s = Math.max(-0.95, Math.min(0.95, mixed[i] * boost));
    view.setInt16(off, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
    off += 2;
  }
  return buf;
}
