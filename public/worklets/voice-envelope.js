// @ts-check
import { sf2Convex } from "./sf2-modulation.js";
import {
  BLOCK_SIZE,
  PEAK_ATTENUATION_CB,
  centibelsToGain,
  gainToEnvelopeLevel,
} from "./sf2-parameters.js";

export class Envelope {
  stage = "delay";
  ticks = 0;
  value = 0;
  delay = 0;
  attack = 0;
  attackScale = 1;
  hold = 0;
  decay = 0;
  sustain = 1;
  release = 0;

  /** @param {"volume" | "modulation"} kind */
  constructor(kind) {
    this.volume = kind === "volume";
  }

  /** @param {number} blocksPerSecond */
  advance(blocksPerSecond) {
    // FluidSynthは遅延を切り捨て、ホールドとディケイを四捨五入し、アタックとリリースは切り捨てた区間数に1を足す。
    if (this.stage === "delay") {
      if (this.ticks++ < Math.floor(Math.fround(this.delay * blocksPerSecond))) return;
      this.stage = "attack";
      this.ticks = 0;
    }
    if (this.stage === "attack") {
      // 短縮後の時間を既に過ぎていたら、次の段階に移って同じ制御区間を処理する。
      const length = 1 + Math.floor(Math.fround(this.attack * blocksPerSecond));
      if (this.ticks < length) {
        this.ticks++;
        // FluidSynthは傾きと区間ごとの値を単精度で保持する。累積誤差で減衰表の添字も変わる。
        this.value = Math.fround(this.value + Math.fround(this.attackScale / length));
        if (this.attackScale < 0 ? this.value <= 1 : this.value >= 1) {
          this.value = 1;
          this.stage = "hold";
          this.ticks = 0;
        }
        return;
      }
      this.stage = "hold";
      this.ticks = 0;
    }
    if (this.stage === "hold") {
      if (this.ticks++ < Math.round(Math.fround(this.hold * blocksPerSecond))) return;
      this.stage = "decay";
      this.ticks = 0;
    }
    if (this.stage === "decay") {
      const length = Math.round(Math.fround(this.decay * blocksPerSecond));
      if (this.ticks < length) {
        this.ticks++;
        this.value = Math.fround(this.value - Math.fround(1 / length));
        // 強いLFOで消音が遅れるのを防ぐ。変調用には最終区間の残差も音程に必要。
        const fadingOut = this.volume && this.sustain === 0 && this.ticks === length;
        if (!fadingOut && this.value > this.sustain) return;
      }
      this.value = this.sustain;
      this.stage = "sustain";
    } else if (this.stage === "sustain") {
      this.value = this.sustain;
    } else {
      const length = 1 + Math.floor(Math.fround(this.release * blocksPerSecond));
      this.ticks++;
      if (this.ticks > length || (this.volume && this.ticks === length)) this.value = 0;
      else this.value = Math.max(0, Math.fround(this.value - Math.fround(1 / length)));
    }
  }

  modulationValue() {
    return this.stage === "attack" ? sf2Convex(127 * this.value) : this.value;
  }

  /** @param {number} [previousGain] @param {number} [nextGain] */
  retrigger(previousGain = 1, nextGain = 1) {
    // FluidSynthのmulti-retrigger。保持・減衰中は対数音量と凸形の変調をアタックの直線値へ戻す。
    if (this.stage !== "delay" && this.stage !== "attack") {
      const cb = Math.fround(PEAK_ATTENUATION_CB * Math.fround(1 - this.value));
      this.value = Math.fround(centibelsToGain(this.volume ? cb : cb / 2));
    }
    if (this.volume) {
      this.value =
        nextGain > 0
          ? Math.fround(Math.fround(this.value * Math.fround(previousGain)) / Math.fround(nextGain))
          : 0;
      // 前の音が新しいピークより大きいときは、元の振幅から下向きに接続する。
      this.attackScale = this.value > 1 ? -this.value : 1;
    }
    this.stage = "attack";
    this.ticks = 0;
  }

  startRelease() {
    // アタックの途中なら、離鍵直前の振幅や音程をリリースの直線上の位置に換算する。
    if (this.stage === "attack") {
      this.value = Math.fround(
        this.volume ? gainToEnvelopeLevel(this.value) : this.modulationValue(),
      );
    }
    this.stage = "release";
    this.ticks = 0;
  }

  /** @param {number} lfoCb */
  volumeGain(lfoCb) {
    if (this.value === 0) return 0;
    if (this.stage === "attack") return this.value * centibelsToGain(lfoCb);
    const cb = Math.fround(PEAK_ATTENUATION_CB * Math.fround(1 - this.value));
    return centibelsToGain(Math.fround(cb + Math.fround(lfoCb)));
  }
}

export class TriangleLfo {
  delaySec = 0;
  freqHz = 0;
  direction = 1;
  val = 0;

  /**
   * @param {number} frames
   * @param {number} sampleRate
   * @param {number} dt
   */
  advance(frames, sampleRate, dt) {
    // 発音中に遅延を延ばしたときはFluidSynthと同じく現在の位相で待つ。
    if (frames < Math.floor(Math.fround(this.delaySec * sampleRate))) return this.val;
    const increment = Math.fround(4 * this.freqHz * dt);
    this.val = Math.fround(this.val + this.direction * increment);
    if (Math.abs(this.val) > 1) {
      // 8kHzで110Hzまで変調すると、64標本の間に両方の折り返し点を通過し得る。
      const excess = (Math.abs(this.val) - 1) % 4;
      if (excess <= 2) this.direction *= -1;
      this.val = Math.sign(this.val) * (Math.abs(excess - 2) - 1);
    }
    return this.val;
  }

  /**
   * @param {number} age
   * @param {number} blocks
   * @param {number} sampleRate
   * @param {number} dt
   */
  skip(age, blocks, sampleRate, dt) {
    const delay = Math.floor(Math.fround(this.delaySec * sampleRate));
    const count = blocks - Math.max(0, Math.ceil((delay - age) / BLOCK_SIZE));
    if (count <= 0) return;
    if (count <= 32) {
      for (let i = 0; i < count; i++) this.advance(delay, sampleRate, dt);
      return;
    }
    // 三角波を折り返す前の4単位の周期へ戻し、長い保持区間をまとめて進める。
    const phase = this.direction > 0 ? 1 + this.val : 3 - this.val;
    const next = (phase + ((Math.fround(4 * this.freqHz * dt) * count) % 4)) % 4;
    this.direction = next > 0 && next <= 2 ? 1 : -1;
    this.val = Math.fround(1 - Math.abs(next - 2));
  }
}
