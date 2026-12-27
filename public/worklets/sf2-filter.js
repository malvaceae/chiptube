// @ts-check
import { BLOCK_SIZE, centsToHertz } from "./sf2-parameters.js";

const MIN_CENTS = 1500;
const MAX_CENTS = 13500;

/** @param {number} sampleRate */
export function createCutoffTable(sampleRate) {
  // 全ボイスで1セント刻みの表を共有し、変調中の標本ごとの三角関数を避ける。
  const maxCents = Math.floor(1200 * Math.log2((sampleRate * 0.45) / centsToHertz(0)));
  const table = new Float64Array(Math.max(1, Math.min(MAX_CENTS, maxCents) - MIN_CENTS + 1));
  for (let i = 0; i < table.length; i++) {
    const hz = centsToHertz(i + MIN_CENTS);
    table[i] = Math.tan((Math.PI * hz) / sampleRate);
  }
  return table;
}

export class LowPass {
  targetCents = -1;
  targetQDb = -1;
  targetQ = 0;
  cents = 0;
  q = 0;
  cutoffStep = 0;
  cutoffRemaining = 0;
  qStep = 0;
  qRemaining = 0;
  gain = 1;
  g = 0;
  a1 = 0;
  a2 = 0;
  a3 = 0;
  band = 0;
  low = 0;
  inputEnergy = 0;

  /** @param {Float64Array} table */
  constructor(table) {
    this.table = table;
    this.maxCents = MIN_CENTS + table.length - 1;
  }

  /**
   * @param {number} cutoff
   * @param {number} modulation
   * @param {number} resonanceDb
   * @param {number} frames
   */
  set(cutoff, modulation, resonanceDb, frames) {
    // ジェネレーターとコントローラーの和を先に制限し、その周波数を中心にLFOと包絡で動かす。
    const base = Math.max(MIN_CENTS, Math.min(MAX_CENTS, Math.fround(cutoff)));
    this.targetCents = Math.max(
      MIN_CENTS,
      Math.min(this.maxCents, Math.fround(base + Math.fround(modulation))),
    );
    const qDb = Math.max(0, Math.min(96, resonanceDb));
    if (this.cents === this.targetCents && qDb === this.targetQDb && !this.cutoffRemaining) return;
    const difference = Math.fround(this.targetCents - this.cents);
    // 共振が強いほど移動を遅くする。目標が同じでも、各制御区間の先頭で残差から傾きを再計算する。
    if (frames && Math.abs(difference) > 1) {
      const duration = Math.fround(frames * Math.max(1, Math.min(5, this.q)));
      this.cutoffStep = Math.fround(difference / duration);
      this.cutoffRemaining = Math.round(duration);
    } else {
      this.cents = this.targetCents;
      this.cutoffRemaining = 0;
    }
    if (qDb !== this.targetQDb) {
      this.targetQDb = qDb;
      this.targetQ = 10 ** ((qDb - 3.01) / 20);
      this.qRemaining = frames;
      if (frames) this.qStep = (this.targetQ - this.q) / frames;
      else this.q = this.targetQ;
    }
    if (!this.cutoffRemaining) this.updateCoefficients(frames ? this.gain : 1 / Math.sqrt(this.q));
  }

  /** @param {number} gain */
  updateCoefficients(gain) {
    const g = this.table[Math.trunc(this.cents) - MIN_CENTS];
    if (g === this.g && gain === this.gain) return;
    this.g = g;
    this.a1 = 1 / (1 + g * (g + 1 / this.q));
    const a2 = g * this.a1;
    const a3 = g * a2;
    if (this.a2) {
      // 直接形IIの履歴をw1、w2とすると、積分器の状態は2a2(w1-w2)と2a3(w1+w2)。
      const bandRatio = a2 / this.a2;
      const lowRatio = a3 / this.a3;
      const band = this.band * bandRatio;
      const low = this.low * lowRatio;
      if (band * band + low * low <= this.q * this.inputEnergy) {
        this.band = band;
        this.low = low;
      } else {
        // 共振中の周期的な係数変更で履歴が発散しないよう、Q補正後の増幅も止める。
        const limit = Math.min(1, this.gain / gain);
        this.band *= Math.min(limit, bandRatio);
        this.low *= Math.min(limit, lowRatio);
      }
    }
    this.gain = gain;
    this.a2 = a2;
    this.a3 = a3;
  }

  /** @param {number} sample */
  process(sample) {
    // 係数変更によって増幅できる範囲の基準に、制御1区間相当の入力の二乗和を使う。
    this.inputEnergy += sample * sample - this.inputEnergy / BLOCK_SIZE;
    const delta = sample - this.low;
    const band = this.a1 * this.band + this.a2 * delta;
    const low = this.low + this.a2 * this.band + this.a3 * delta;
    this.band = 2 * band - this.band;
    this.low = 2 * low - this.low;
    const output = low * this.gain;
    if (this.cutoffRemaining || this.qRemaining) {
      if (this.cutoffRemaining) {
        // FluidSynthでは最終標本も単精度で加算し、1セント以下の残差は次の区間で解消する。
        this.cutoffRemaining--;
        this.cents = Math.max(
          MIN_CENTS,
          Math.min(this.maxCents, Math.fround(this.cents + this.cutoffStep)),
        );
      }
      let gain = this.gain;
      if (this.qRemaining) {
        this.q = --this.qRemaining ? this.q + this.qStep : this.targetQ;
        gain = 1 / Math.sqrt(this.q);
      }
      this.updateCoefficients(gain);
    }
    return output;
  }
}
