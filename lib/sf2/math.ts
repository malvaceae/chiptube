import { centibelsToGain } from "../../public/worklets/sf2-parameters.js";

export {
  applyKeynumToTimecents,
  centibelsToGain,
  centsToHertz,
  timecentsToSeconds,
  velocityToGain,
} from "../../public/worklets/sf2-parameters.js";

// FluidSynthと同様、Creativeの実機に合わせた0.4倍の補正はジェネレーターにだけ適用する。
export function generatorAttenuationCb(centibels: number) {
  return centibels * 0.4;
}

export function initialAttenuationToGain(centibels: number) {
  return centibelsToGain(Math.max(0, generatorAttenuationCb(centibels)));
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
