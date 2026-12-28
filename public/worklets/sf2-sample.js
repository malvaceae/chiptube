// @ts-check

/** @typedef {Pick<import("../../lib/sf2/types").ResolvedVoiceParams,"start"|"end"|"loopStart"|"loopEnd"|"sampleMode">} Region */
/** @typedef {Region & {hasLooped:boolean, pos:number, phase:number, step:number, released:boolean}} Cursor */

/** @param {Region} spec @param {Float32Array} data */
export function validRegion(spec, data) {
  return (
    Number.isInteger(spec.start) &&
    Number.isInteger(spec.end) &&
    spec.start >= 0 &&
    spec.end > spec.start &&
    spec.end <= data.length
  );
}

/** @param {Region} spec */
export function sampleMode(spec) {
  return spec.loopStart >= spec.start &&
    spec.loopEnd <= spec.end &&
    Number.isInteger(spec.loopStart) &&
    Number.isInteger(spec.loopEnd) &&
    spec.loopEnd - spec.loopStart >= 2
    ? spec.sampleMode
    : "no-loop";
}

/** @param {Cursor} voice */
function looping(voice) {
  return (
    voice.sampleMode === "loop-continuous" ||
    (voice.sampleMode === "loop-until-release" && !voice.released)
  );
}

/** @param {Cursor} v @param {number} step @param {boolean} shouldLoop */
function advanceSample(v, step, shouldLoop) {
  // 大きなSF2でも格納位置によって位相がずれないよう、小数部を独立して進める。
  const whole = Math.trunc(step);
  v.pos += whole;
  v.phase += step - whole;
  if (v.phase >= 1) {
    v.phase--;
    v.pos++;
  }
  if (shouldLoop && v.loopEnd > v.loopStart && v.pos >= v.loopEnd) {
    v.hasLooped = true;
    const loopLen = v.loopEnd - v.loopStart;
    v.pos = v.loopStart + ((v.pos - v.loopStart) % loopLen);
  }
  return v.pos < v.end;
}

/**
 * @param {Float32Array} data
 * @param {Pick<Cursor,"pos"|"phase"|"start"|"end"|"hasLooped"|"loopStart"|"loopEnd">} v
 * @param {boolean} shouldLoop
 */
export function sampleCubic(data, v, shouldLoop) {
  const idx0 = v.pos;
  // FluidSynthの4点3次補間は位相の小数部の上位8bitだけで係数を選ぶ。
  const t = Math.trunc(v.phase * 256) / 256;

  // 初回はループ直前のアタック、折り返し後だけループ末尾を補間の左隣に使う。
  const prev =
    shouldLoop && v.hasLooped && idx0 === v.loopStart ? v.loopEnd - 1 : Math.max(idx0 - 1, v.start);
  const next = shouldLoop && idx0 + 1 >= v.loopEnd ? v.loopStart : Math.min(idx0 + 1, v.end - 1);
  const after = shouldLoop && next + 1 >= v.loopEnd ? v.loopStart : Math.min(next + 1, v.end - 1);
  const y0 = data[prev];
  const y1 = data[idx0];
  const y2 = data[next];
  const y3 = data[after];

  const c0 = y1;
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * t + c2) * t + c1) * t + c0;
}

/** @param {Float32Array} data @param {Cursor} v @param {boolean} quiet */
export function renderSample(data, v, quiet) {
  if (v.pos >= v.end || !Number.isFinite(v.step) || v.step <= 0) return null;
  const loop = looping(v);
  const sample = quiet ? 0 : sampleCubic(data, v, loop);
  advanceSample(v, v.step, loop);
  return sample;
}

/** @param {Float32Array} data @param {Cursor} v @param {number} count @param {import("./sf2-filter.js").LowPass | null} filter */
export function skipSample(data, v, count, filter) {
  const step = v.step * count;
  if (!Number.isFinite(step) || step <= 0) return false;
  const loop = looping(v);
  if (!filter) return advanceSample(v, step, loop);
  for (let k = 0; k < count; k++) {
    filter.process(sampleCubic(data, v, loop));
    if (!advanceSample(v, v.step, loop)) return false;
  }
  return true;
}
