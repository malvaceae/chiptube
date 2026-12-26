/**
 * SoundFont 2.04 仕様および FluidSynth の挙動リファレンスに準拠した単位変換関数群
 */

/** SF2 §8.1.2 / FluidSynth fluid_tc2sec: -32768 以下は 0 秒、それ以外は 2^(tc / 1200) 秒 */
export function timecentsToSeconds(timecents: number): number {
  if (timecents <= -32768) return 0;
  // 異常な極大値による無限ホールドを防ぐため上限を 100 秒に抑える
  const seconds = Math.pow(2, timecents / 1200);
  return Math.min(seconds, 100);
}

/** SF2 §8.1.2 / FluidSynth fluid_act2hz: 0 cents = C-1 (8.176 Hz) */
export function centsToHertz(cents: number): number {
  return 8.176 * Math.pow(2, cents / 1200);
}

/** SF2 §8.1.2: centibels (0.1 dB) の減衰量をリニアゲインへ変換する */
export function centibelsToGain(centibels: number): number {
  if (centibels <= 0) return 1;
  if (centibels >= 1440) return 0;
  return Math.pow(10, -centibels / 200);
}

/**
 * FluidSynth の FLUID_ATTEN_FACTOR (0.4) 補正込みの initialAttenuation 減衰量計算。
 * SoundFont 資産の多くは Creative 実機の 0.4 倍減衰を前提にマスタリングされているため、
 * FluidSynth と同様に 0.4 を掛けてリニアゲインを求める。
 */
export function initialAttenuationToGain(centibels: number): number {
  return centibelsToGain(generatorAttenuationCb(centibels));
}

export function generatorAttenuationCb(centibels: number) {
  return centibels * 0.4;
}

/**
 * SF2 §9.6 / FluidSynth fluid_concave:
 * MIDIベロシティ (0..127) の凹カーブ減衰。リニアゲインでは (v / 127)^2 に一致する。
 */
export function velocityToGain(velocity: number): number {
  const clamped = Math.max(0, Math.min(127, velocity));
  if (clamped === 0) return 0;
  const normalized = clamped / 127;
  return normalized * normalized;
}

/** MIDI CC7 (Volume) / CC11 (Expression) も SF2 既定モジュレーターでは同一の凹カーブ */
export function concaveControllerToGain(value: number): number {
  return velocityToGain(value);
}

/** SF2 §8.1.2: keynumToEnvHold / keynumToEnvDecay (基準キーは MIDI 60 = C4) */
export function applyKeynumToTimecents(
  baseTimecents: number,
  keynum: number,
  keynumToEnv: number,
): number {
  if (keynumToEnv === 0) return baseTimecents;
  return baseTimecents + (60 - keynum) * keynumToEnv;
}

/**
 * サンプルの再生レート比を計算する。
 * semitones = (keynum - rootKey) * (scaleTuning / 100) + coarseTune + (fineTuneCents + pitchBendCents) / 100
 */
export function computePlaybackRate(params: {
  sampleRate: number;
  outputSampleRate: number;
  keynum: number;
  rootKey: number;
  scaleTuning: number;
  coarseTune: number;
  fineTuneCents: number;
  pitchOffsetCents?: number;
}): number {
  const {
    sampleRate,
    outputSampleRate,
    keynum,
    rootKey,
    scaleTuning,
    coarseTune,
    fineTuneCents,
    pitchOffsetCents = 0,
  } = params;

  const totalCents =
    (keynum - rootKey) * scaleTuning + coarseTune * 100 + fineTuneCents + pitchOffsetCents;
  return (sampleRate / outputSampleRate) * Math.pow(2, totalCents / 1200);
}

/**
 * 等パワーパン (-0.5 左端 ~ 0 中央 ~ +0.5 右端) の左右ゲインを計算する。
 */
export function computeConstantPowerPan(pan: number): { left: number; right: number } {
  const clamped = Math.max(-0.5, Math.min(0.5, pan));
  const angle = (clamped + 0.5) * (Math.PI / 2);
  return {
    left: Math.cos(angle),
    right: Math.sin(angle),
  };
}
