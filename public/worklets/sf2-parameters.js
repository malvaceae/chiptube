// @ts-check
import { Sf2Generator as G } from "./sf2-modulation.js";

export const PEAK_ATTENUATION_CB = 960;
export const DEFAULT_MAX_VOICES = 64;
export const BLOCK_SIZE = 64; // FluidSynthのFLUID_BUFSIZE

/** @param {number} tc */
export function timecentsToSeconds(tc) {
  if (tc <= -32768) return 0;
  // fluid_tc2secは指数と秒数の両方を単精度で求める。
  return Math.min(100, Math.fround(2 ** Math.fround(Math.fround(tc) / 1200)));
}

/** @param {number} cents */
export function centsToHertz(cents) {
  // SF2 §9.3の基準はA4の440Hz。丸めた8.176Hzでは高Qの共振点を外す。
  return 440 * 2 ** ((cents - 6900) / 1200);
}

const attenuation = Float64Array.from({ length: 1440 }, (_, cb) => 10 ** (-cb / 200));

/** @param {number} cb */
export function centibelsToGain(cb) {
  // FluidSynthは減衰に整数cBの表を使い、LFOの増幅時は端数も含めて計算する。
  if (cb < 0) return 10 ** (-cb / 200);
  return cb >= attenuation.length ? 0 : attenuation[Math.trunc(cb)];
}

/** @param {number} gain */
export function gainToEnvelopeLevel(gain) {
  if (gain <= 0) return 0;
  return Math.max(0, Math.min(1, 1 + (200 * Math.log10(gain)) / PEAK_ATTENUATION_CB));
}

/** @param {number} velocity */
export function velocityToGain(velocity) {
  const v = Math.max(0, Math.min(127, velocity)) / 127;
  return v * v;
}

/**
 * @param {number} base
 * @param {number} key
 * @param {number} slope
 */
export function applyKeynumToTimecents(base, key, slope) {
  return base + (60 - key) * Math.max(-1200, Math.min(1200, slope));
}

/**
 * -32768は遅延・アタック・ホールドを省く指定。鍵に応じた補正でも復活させない。
 * @param {number} tc
 * @param {number} max
 */
function optionalTime(tc, max) {
  return tc <= -32768 ? 0 : timecentsToSeconds(Math.max(-12000, Math.min(max, tc)));
}

/**
 * @param {number} tc
 * @param {number} key
 * @param {number} slope
 */
function holdTime(tc, key, slope) {
  return tc <= -32768 ? 0 : optionalTime(applyKeynumToTimecents(tc, key, slope), 5000);
}

/**
 * @param {number} tc
 * @param {number} [min]
 */
function decayTime(tc, min = -12000) {
  return timecentsToSeconds(Math.max(min, Math.min(8000, tc)));
}

/** @param {number} raw */
function sustainLevel(raw) {
  const amount = Math.fround(Math.fround(0.001) * Math.fround(raw));
  return Math.max(0, Math.min(1, Math.fround(1 - amount)));
}

/** @param {number} cents */
function lfoFrequency(cents) {
  return playbackHertz(Math.max(-16000, Math.min(4500, cents)));
}

/**
 * SF2 §8.1.3の範囲は各入力を合算した後、秒とHzへ変換する直前に適用する。
 * @param {Pick<import("../../lib/sf2/types").ResolvedVoiceParams, "timingGenerators" | "keynum" | "releaseModTc">} voice
 * @param {ArrayLike<number>} [offsets]
 * @param {boolean} [exclusive]
 */
export function resolveVoiceTiming(voice, offsets, exclusive = false) {
  const key = voice.keynum;
  /** @param {number} id */
  function value(id) {
    return voice.timingGenerators[id - G.DelayModLfo] + (offsets?.[id] ?? 0);
  }
  return {
    volEnvDelay: optionalTime(value(G.DelayVolEnv), 5000),
    volEnvAttack: optionalTime(value(G.AttackVolEnv), 8000),
    volEnvHold: holdTime(value(G.HoldVolEnv), key, value(G.KeynumToVolEnvHold)),
    volEnvDecay: decayTime(
      applyKeynumToTimecents(value(G.DecayVolEnv), key, value(G.KeynumToVolEnvDecay)),
    ),
    volEnvSustainLevel: sustainLevel(value(G.SustainVolEnv)),
    // 排他時はリリースのジェネレーター値だけを置き換え、変調とNRPNを残す。
    volEnvRelease: decayTime(
      exclusive
        ? -2000 + voice.releaseModTc + (offsets?.[G.ReleaseVolEnv] ?? 0)
        : value(G.ReleaseVolEnv),
      -7200,
    ),
    modEnvDelay: optionalTime(value(G.DelayModEnv), 5000),
    modEnvAttack: optionalTime(value(G.AttackModEnv), 8000),
    modEnvHold: holdTime(value(G.HoldModEnv), key, value(G.KeynumToModEnvHold)),
    modEnvDecay: decayTime(
      applyKeynumToTimecents(value(G.DecayModEnv), key, value(G.KeynumToModEnvDecay)),
    ),
    modEnvSustain: sustainLevel(value(G.SustainModEnv)),
    modEnvRelease: decayTime(value(G.ReleaseModEnv)),
    vibLfoDelay: optionalTime(value(G.DelayVibLfo), 5000),
    vibLfoFreqHz: lfoFrequency(value(G.FreqVibLfo)),
    modLfoDelay: optionalTime(value(G.DelayModLfo), 5000),
    modLfoFreqHz: lfoFrequency(value(G.FreqModLfo)),
  };
}

/** @param {number} cents */
function playbackHertz(cents) {
  // fluid_ct2hz_realの32bitシフトで扱える範囲。整数化の直前に単精度へ丸める。
  if (!Number.isFinite(cents)) return NaN;
  const pitch = Math.trunc(Math.max(-38099, Math.min(38099, Math.fround(cents))));
  return Math.fround(centsToHertz(pitch));
}

/** @typedef {import("../../lib/sf2/types").ResolvedVoiceParams} VoiceParams */
/** @typedef {Pick<VoiceParams, "sampleRate" | "rootKey" | "pitchCorrection">} SamplePitch */
/** @typedef {Pick<VoiceParams, "keynum" | "rootKey" | "scaleTuning" | "coarseTune" | "fineTuneCents"> & {targetPitchCents?: number, portaCents?: number}} VoicePitch */

/** @param {SamplePitch} sample @param {number} outputSampleRate */
export function sampleRootFrequency(sample, outputSampleRate) {
  // 周波数の比を取る前の丸めも、長い音では補間位置の差として累積する。
  return Math.fround(
    playbackHertz(sample.rootKey * 100 - sample.pitchCorrection) *
      Math.fround(outputSampleRate / sample.sampleRate),
  );
}

/**
 * @param {SamplePitch & VoicePitch & {outputSampleRate: number}} p
 * @param {number} modLfoCents
 * @param {number} vibLfoCents
 * @param {number} modEnvCents
 */
export function computePlaybackRate(p, modLfoCents = 0, vibLfoCents = 0, modEnvCents = 0) {
  return playbackRateForVoice(
    p,
    sampleRootFrequency(p, p.outputSampleRate),
    modLfoCents,
    vibLfoCents,
    modEnvCents,
  );
}

/**
 * @param {VoicePitch} p
 * @param {number} sampleRootHz
 * @param {number} modLfoCents
 * @param {number} vibLfoCents
 * @param {number} modEnvCents
 */
export function playbackRateForVoice(p, sampleRootHz, modLfoCents, vibLfoCents, modEnvCents) {
  const root = p.rootKey * 100;
  const base =
    root +
    (p.keynum - p.rootKey) * p.scaleTuning +
    p.coarseTune * 100 +
    p.fineTuneCents +
    (p.targetPitchCents ?? 0);
  // fluid_rvoice_writeの順で各積と和を丸める。まとめて丸めると境界で1セントずれる。
  let pitch = Math.fround(Math.fround(base) + (p.portaCents ?? 0));
  pitch = Math.fround(pitch + Math.fround(modLfoCents));
  pitch = Math.fround(pitch + Math.fround(vibLfoCents));
  pitch = Math.fround(pitch + Math.fround(modEnvCents));
  const rate = Math.fround(playbackHertz(pitch) / sampleRootHz);
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  // FluidSynthの位相増分は上限がINT_MAX−127、端数は32bit、最小値は1単位。
  return Math.min(2147483520, Math.max(1, Math.trunc(rate * 2 ** 32)) / 2 ** 32);
}

/**
 * @param {number} pan
 * @param {{left:number, right:number}} [gains]
 */
export function computeConstantPowerPan(pan, gains = { left: 0, right: 0 }) {
  // 端点以外はFluidSynthのパン表の添字と刻みに合わせる。
  const index = Math.trunc(pan * 1000);
  const step = Math.PI / (2 * 1001);
  gains.left = index <= -500 ? 1 : index >= 500 ? 0 : Math.sin((500 - index) * step);
  gains.right = index >= 500 ? 1 : index <= -500 ? 0 : Math.sin((500 + index) * step);
  return gains;
}
