// @ts-check
import { centsToHertz } from "./sf2-parameters.js";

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
  a1 = 0;
  a2 = 0;
  a3 = 0;
  band = 0;
  low = 0;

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
    const base = Math.max(MIN_CENTS, Math.min(MAX_CENTS, cutoff));
    const cents = Math.max(MIN_CENTS, Math.min(this.maxCents, base + modulation));
    const qDb = Math.max(0, Math.min(96, resonanceDb));
    if (cents === this.targetCents && qDb === this.targetQDb && !this.cutoffRemaining) return;
    this.targetCents = cents;
    const difference = cents - this.cents;
    // 共振が強いほど移動を遅くする。目標が同じでも、各制御区間の先頭で残差から傾きを再計算する。
    if (frames && Math.abs(difference) > 1) {
      const duration = frames * Math.max(1, Math.min(5, this.q));
      this.cutoffStep = difference / duration;
      this.cutoffRemaining = Math.round(duration);
    } else {
      this.cents = cents;
      this.cutoffRemaining = 0;
    }
    if (qDb !== this.targetQDb) {
      this.targetQDb = qDb;
      this.targetQ = 10 ** ((qDb - 3.01) / 20);
      this.qRemaining = frames;
      if (frames) this.qStep = (this.targetQ - this.q) / frames;
      else this.q = this.targetQ;
    }
    if (!frames) this.gain = 1 / Math.sqrt(this.q);
    if (!this.cutoffRemaining) this.updateCoefficients();
  }

  updateCoefficients() {
    const g = this.table[Math.trunc(this.cents) - MIN_CENTS];
    this.a1 = 1 / (1 + g * (g + 1 / this.q));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }

  /** @param {number} sample */
  process(sample) {
    // 2次ローパスを台形積分の状態変数フィルターで実現し、カットオフ変更時も積分器の状態を引き継ぐ。
    const delta = sample - this.low;
    const band = this.a1 * this.band + this.a2 * delta;
    const low = this.low + this.a2 * this.band + this.a3 * delta;
    this.band = 2 * band - this.band;
    this.low = 2 * low - this.low;
    const output = low * this.gain;
    if (this.cutoffRemaining || this.qRemaining) {
      if (this.cutoffRemaining) {
        this.cents = --this.cutoffRemaining ? this.cents + this.cutoffStep : this.targetCents;
      }
      if (this.qRemaining) {
        this.q = --this.qRemaining ? this.q + this.qStep : this.targetQ;
        this.gain = 1 / Math.sqrt(this.q);
      }
      this.updateCoefficients();
    }
    return output;
  }
}
