// @ts-check
import { computeConstantPowerPan } from "./sf2-parameters.js";

/** @param {number} sample */
function softLimit(sample) {
  if (!Number.isFinite(sample)) return 0;
  // 0.5で値と傾きを一致させ、過大入力では振幅1に漸近させる。
  if (sample > 0.5) return 1 - 0.25 / sample;
  if (sample < -0.5) return -1 - 0.25 / sample;
  return sample;
}

// Dattorroの原論文の遅延長と取り出し位置は29761Hzの標本数。
/** @param {number} rate @param {number} length */
function delayFrames(rate, length) {
  return Math.max(1, Math.round(Math.fround(Math.fround(length / 29761) * rate)));
}

class DelayLine {
  cursor = 0;
  /** @param {number} frames */
  constructor(frames) {
    this.data = new Float32Array(frames);
  }

  clear() {
    this.data.fill(0);
    this.cursor = 0;
  }

  /** @param {number} offset */
  tap(offset) {
    const i = this.cursor + offset;
    return this.data[i < this.data.length ? i : i - this.data.length];
  }

  /** @param {number} input @param {number} [coefficient] */
  advance(input, coefficient = 0) {
    const delayed = this.data[this.cursor];
    // 係数0で単純な遅延、非0でSchroeder型オールパスとして使う。
    const next = input + coefficient * delayed;
    this.data[this.cursor] = next;
    if (++this.cursor === this.data.length) this.cursor = 0;
    return delayed - coefficient * next;
  }
}

const DECAY = 0.2 + 0.78 * 0.5;
const WET = 0.7 / (1 + 0.2 * 0.8);

class ReverbTank {
  damped = 0;
  feedback = 0;
  /** @param {number} rate @param {number[]} lengths @param {number[]} positions */
  constructor(rate, lengths, positions) {
    this.diffuser = new DelayLine(delayFrames(rate, lengths[0]));
    this.first = new DelayLine(delayFrames(rate, lengths[1]));
    this.scatter = new DelayLine(delayFrames(rate, lengths[2]));
    this.last = new DelayLine(delayFrames(rate, lengths[3]));
    this.taps = positions.map((n) => delayFrames(rate, n));
  }

  clear() {
    this.diffuser.clear();
    this.first.clear();
    this.scatter.clear();
    this.last.clear();
    this.feedback = this.damped = 0;
  }

  /** @param {number} input */
  advance(input) {
    const first = this.first.advance(this.diffuser.advance(input, 0.7));
    this.damped += 0.8 * (first - this.damped);
    this.feedback = this.last.advance(this.scatter.advance(DECAY * this.damped, 0.5));
  }

  /** @param {ReverbTank} other */
  read(other) {
    const t = this.taps;
    return (
      other.first.tap(t[0]) +
      other.first.tap(t[1]) -
      other.scatter.tap(t[2]) +
      other.last.tap(t[3]) -
      this.first.tap(t[4]) -
      this.scatter.tap(t[5]) -
      this.last.tap(t[6])
    );
  }
}

class DattorroReverb {
  filtered = 0;
  /** @param {number} sampleRate */
  constructor(sampleRate) {
    this.predelay = new DelayLine(Math.max(1, Math.round(0.004 * sampleRate)));
    this.diffusers = [142, 107, 379, 277].map((n) => new DelayLine(delayFrames(sampleRate, n)));
    this.left = new ReverbTank(
      sampleRate,
      [672, 4453, 1800, 3720],
      [266, 2974, 1913, 1996, 1990, 187, 1066],
    );
    this.right = new ReverbTank(
      sampleRate,
      [908, 4217, 2656, 3163],
      [353, 3627, 1228, 2673, 2111, 335, 121],
    );
  }

  clear() {
    this.predelay.clear();
    for (const line of this.diffusers) line.clear();
    this.left.clear();
    this.right.clear();
    this.filtered = 0;
  }

  /** @param {number} mono @param {Float32Array} out */
  processSample(mono, out) {
    this.filtered += 0.9999 * (this.predelay.advance(mono * 0.6) - this.filtered);
    let input = this.filtered;
    for (let i = 0; i < 4; i++) input = this.diffusers[i].advance(input, i < 2 ? 0.75 : 0.625);
    // 左側の出力は同じ標本の右側に戻し、右側の出力は次の標本で左側に戻す。
    this.left.advance(input + DECAY * this.right.feedback);
    this.right.advance(input + DECAY * this.left.feedback);
    const l = this.left.read(this.right);
    const r = this.right.read(this.left);
    out[0] = (0.9 * l + 0.1 * r) * WET;
    out[1] = (0.9 * r + 0.1 * l) * WET;
  }
}

const CHORUS_INTERVAL = 5;
const CHORUS_LENGTH = 2049;

class ChorusTap {
  index = 0;
  fraction = 0;
  previous = 0;
  /** @param {number} phase @param {number} step */
  constructor(phase, step) {
    this.phase = phase;
    this.step = step;
    this.cosine = Math.cos(step);
    this.current = Math.sin(phase);
    this.prior = Math.sin(phase - step);
  }

  clear() {
    this.current = Math.sin(this.phase);
    this.prior = Math.sin(this.phase - this.step);
    this.previous = 0;
  }

  /** @param {number} center @param {number} radius */
  move(center, radius) {
    // 正弦波の漸化式は倍精度で進め、極値で累積誤差を補正する。
    const next = 2 * this.cosine * this.current - this.prior;
    if (Math.abs(next) >= 1) {
      this.current = Math.sign(next);
      this.prior = this.current * this.cosine;
    } else {
      this.prior = this.current;
      this.current = next;
    }
    const position = center + radius * this.current;
    // 単精度の読み出し位置から小数部を求め、次の変調まで5標本保持する。
    const rounded = Math.fround(position);
    // FluidSynthは負の整数でも1つ前を読み、小数部1でオールパスの履歴を引き継ぐ。
    const integer = rounded < 0 ? Math.trunc(Math.fround(rounded - 1)) : Math.trunc(rounded);
    this.fraction = rounded - integer;
    this.index = (integer + CHORUS_LENGTH) % CHORUS_LENGTH;
  }

  /** @param {Float32Array} data */
  read(data) {
    // 1次オールパス補間では前の出力を次の標本でも使う。
    const value = data[this.index];
    if (++this.index === data.length) this.index = 0;
    this.previous = Math.fround(value + this.fraction * (data[this.index] - this.previous));
    return this.previous;
  }
}

class Chorus {
  buffer = new Float32Array(CHORUS_LENGTH);
  index = 0;
  remaining = 0;

  /** @param {number} sampleRate */
  constructor(sampleRate) {
    this.radius = Math.floor((sampleRate * 0.00425) / 2);
    const step = (2 * Math.PI * 0.2 * CHORUS_INTERVAL) / sampleRate;
    this.taps = [0, 1, 2].map((i) => new ChorusTap(i * ((2 * Math.PI) / 3), step));
  }

  clear() {
    this.buffer.fill(0);
    this.index = 0;
    this.remaining = 0;
    for (const tap of this.taps) tap.clear();
  }

  /**
   * @param {number} mono
   * @param {Float32Array} out
   */
  processSample(mono, out) {
    if (!this.remaining) {
      this.remaining = CHORUS_INTERVAL;
      const center = (this.index + CHORUS_LENGTH - this.radius - 1) % CHORUS_LENGTH;
      for (let i = 0; i < 3; i++) {
        this.taps[i].move(center, this.radius);
      }
    }
    this.remaining--;
    const shared = this.taps[2].read(this.buffer);
    const left = this.taps[0].read(this.buffer) + shared;
    const right = this.taps[1].read(this.buffer) + shared;
    // FluidSynthの既定の幅10とレベル0.6から、中央と左右の差の利得を求める。
    const mid = (left + right) * 0.1;
    const side = left - right;
    out[0] = mid + side;
    out[1] = mid - side;
    this.buffer[this.index] = mono;
    if (++this.index === this.buffer.length) this.index = 0;
  }
}

export class VoiceMix {
  left = 0;
  right = 0;
  reverb = 0;
  chorus = 0;
  leftStep = 0;
  rightStep = 0;
  reverbStep = 0;
  chorusStep = 0;
  pan = NaN;
  balance = -1;
  masterBalance = 0;
  /**
   * @param {number} pan
   * @param {ReturnType<typeof import("./midi-channel.js").createChannelState>} channel
   * @param {number} reverb
   * @param {number} chorus
   * @param {number} frames
   */
  set(pan, channel, reverb, chorus, frames) {
    const left = this.left;
    const right = this.right;
    if (
      this.pan !== pan ||
      this.balance !== channel.cc[8] ||
      this.masterBalance !== channel.master.balance
    ) {
      this.pan = pan;
      this.balance = channel.cc[8];
      computeConstantPowerPan(pan, this);
      this.masterBalance = channel.master.balance;
      this.left *= channel.balanceLeft * (1 - Math.max(0, this.masterBalance));
      this.right *= channel.balanceRight * (1 + Math.min(0, this.masterBalance));
    }
    this.leftStep = (this.left - left) / frames;
    this.rightStep = (this.right - right) / frames;
    this.reverbStep = (reverb - this.reverb) / frames;
    this.chorusStep = (chorus - this.chorus) / frames;
    this.reverb = reverb;
    this.chorus = chorus;
  }
}

export class StereoMixer {
  quietFrames = Infinity;
  left = 0;
  right = 0;
  reverbSend = 0;
  chorusSend = 0;
  wet = new Float32Array(2);

  /** @param {number} sampleRate */
  constructor(sampleRate) {
    this.reverb = new DattorroReverb(sampleRate);
    this.chorus = new Chorus(sampleRate);
  }

  clear() {
    this.quietFrames = Infinity;
    this.reverb.clear();
    this.chorus.clear();
    this.left = this.right = this.reverbSend = this.chorusSend = 0;
  }

  /**
   * @param {number} mono
   * @param {VoiceMix} mix
   * @param {number} remaining
   */
  add(mono, mix, remaining) {
    this.left += mono * (mix.left - mix.leftStep * remaining);
    this.right += mono * (mix.right - mix.rightStep * remaining);
    this.reverbSend += mono * (mix.reverb - mix.reverbStep * remaining);
    this.chorusSend += mono * (mix.chorus - mix.chorusStep * remaining);
  }

  /**
   * @param {number} gain
   * @param {Float32Array} left
   * @param {Float32Array} right
   * @param {number} index
   */
  write(gain, left, right, index) {
    // 音量LFOなどの過大な信号を共有の遅延線に残さない。
    this.reverb.processSample(softLimit(this.reverbSend), this.wet);
    this.left += this.wet[0];
    this.right += this.wet[1];
    this.chorus.processSample(softLimit(this.chorusSend), this.wet);
    const l = this.left + this.wet[0];
    const r = this.right + this.wet[1];
    left[index] = softLimit(l * gain);
    right[index] = softLimit(r * gain);
    this.left = this.right = this.reverbSend = this.chorusSend = 0;
    return l * l + r * r;
  }
}
