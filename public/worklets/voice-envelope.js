// @ts-check
import { sf2Convex } from "./sf2-modulation.js";
import { PEAK_ATTENUATION_CB, centibelsToGain, gainToEnvelopeLevel } from "./sf2-parameters.js";

export class Envelope {
  stage = "delay";
  ticks = 0;
  sustainGain = 1;
  tailGain = 1;
  value = 0;
  delay = 0;
  attack = 0;
  hold = 0;
  decay = 0;
  sustainLevel = 1;

  get sustain() {
    return this.sustainLevel;
  }

  /** @param {number} level */
  set sustain(level) {
    this.sustainLevel = level;
    this.sustainGain = level === 0 ? 0 : centibelsToGain(PEAK_ATTENUATION_CB * (1 - level));
  }
  release = 0;

  /** @param {number} dt */
  advance(dt) {
    if (this.stage === "delay") {
      if (this.ticks++ < Math.floor(this.delay / dt)) return;
      this.stage = "attack";
      this.ticks = 0;
    }
    if (this.stage === "attack") {
      // 演奏中に時間が変わっても、経過時間から逆算せず到達したレベルを引き継ぐ。
      this.value += this.attack > 0 ? dt / this.attack : 1;
      if (this.value >= 1) {
        this.value = 1;
        this.stage = this.hold > 0 ? "hold" : "decay";
      }
    } else if (this.stage === "hold") {
      if (++this.ticks >= Math.round(this.hold / dt)) this.stage = "decay";
    } else if (this.stage === "decay") {
      this.value -= this.decay > 0 ? dt / this.decay : 1;
      if (this.value <= this.sustain) {
        this.value = this.sustain;
        this.tailGain = 1;
        this.stage = "sustain";
      }
    } else if (this.stage === "sustain") {
      this.value = this.sustain;
    } else {
      this.value = Math.max(0, this.value - (this.release > 0 ? dt / this.release : 1));
    }
  }

  modulationValue() {
    return this.stage === "attack" ? sf2Convex(127 * this.value) : this.value;
  }

  /** @param {boolean} volume */
  startRelease(volume) {
    // アタックの途中なら、離鍵直前の振幅や音程をリリースの直線上の位置に換算する。
    if (this.stage === "attack") {
      this.value = volume ? gainToEnvelopeLevel(this.value) : this.modulationValue();
    }
    this.stage = "release";
  }

  /** @param {number} fadeTime */
  volumeGain(fadeTime) {
    if (this.stage === "attack" || this.value === 0 || this.value === 1) return this.value;
    if (this.stage === "sustain") return this.sustainGain;
    const gain = centibelsToGain(PEAK_ATTENUATION_CB * (1 - this.value));
    // LFOの増幅で末尾の−96dBが相殺されても段差を残さないよう、最後の制御区間で0につなぐ。
    if (this.stage === "release" || (this.stage === "decay" && this.sustain === 0)) {
      const time = this.stage === "release" ? this.release : this.decay;
      // フェード中の離鍵や時間変更で残り時間が増えても、音量を戻さない。
      this.tailGain = Math.min(this.tailGain, (this.value * time) / fadeTime);
    }
    return gain * this.tailGain;
  }
}

export class TriangleLfo {
  delaySec = 0;
  freqHz = 0;
  phase = 0.25;
  val = 0;

  /**
   * @param {number} age
   * @param {number} dt
   */
  advance(age, dt) {
    // 発音中に遅延を延ばしたときはFluidSynthと同じく現在の位相で待つ。
    if (age < this.delaySec) return this.val;
    this.phase += this.freqHz * dt;
    this.phase -= Math.floor(this.phase);
    this.val = 1 - 4 * Math.abs(this.phase - 0.5);
    return this.val;
  }
}
