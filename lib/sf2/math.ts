import { centibelsToGain } from "../../public/worklets/sf2-parameters.js";

export {
  applyKeynumToTimecents,
  centibelsToGain,
  centsToHertz,
  computeConstantPowerPan,
  computePlaybackRate,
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
