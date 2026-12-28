// @ts-check

/** @typedef {{phase:number, step:number, noiseIndex:number, waveform:import("../../lib/audio/protocol").PsgWaveform}} Oscillator */

/** @param {number} t @param {number} dt */
function polyBlep(t, dt) {
  if (dt <= 0) return 0;
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

// 15bitノイズの1周期を共有し、シーク時に経過した周期を1回ずつ進めずに済むようにする。
const NOISE = new Int8Array(32767);
for (let i = 0, value = 0x7fff; i < NOISE.length; i++) {
  NOISE[i] = value & 1 ? 1 : -1;
  const bit = (value ^ (value >>> 1)) & 1;
  value = (value >>> 1) | (bit << 14);
}

/** @param {number} centsFromA4 @param {number} sampleRate */
export function psgStep(centsFromA4, sampleRate) {
  return Math.min(0.45, (440 * 2 ** (centsFromA4 / 1200)) / sampleRate);
}

/** @param {Oscillator} v */
export function renderPsg(v) {
  const dt = v.step;
  v.phase += dt;
  if (v.phase >= 1) {
    v.phase -= Math.floor(v.phase);
    if (v.waveform === "noise") v.noiseIndex = (v.noiseIndex + 1) % NOISE.length;
  }
  if (v.waveform === "triangle") return (v.phase < 0.5 ? v.phase * 4 - 1 : 3 - v.phase * 4) * 0.6;
  if (v.waveform === "noise") return NOISE[v.noiseIndex] * 0.45;

  // 矩形波の両方のエッジをPolyBLEPで補正して折り返しノイズを抑える。
  const duty = v.waveform === "pulse25" ? 0.25 : v.waveform === "pulse125" ? 0.125 : 0.5;
  let raw = v.phase < duty ? 1 : -1;
  raw += polyBlep(v.phase, dt);
  const shifted = v.phase - duty;
  raw -= polyBlep(shifted < 0 ? shifted + 1 : shifted, dt);
  return raw * 0.5;
}

/** @param {Oscillator} v @param {number} count */
export function skipPsg(v, count) {
  const phase = v.phase + v.step * count;
  const cycles = Math.floor(phase);
  v.phase = phase - cycles;
  if (v.waveform === "noise") v.noiseIndex = (v.noiseIndex + cycles) % NOISE.length;
}
