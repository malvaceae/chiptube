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

const COMB_TUNING_44K = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASS_TUNING_44K = [556, 441, 341, 225];
const STEREO_SPREAD_44K = 23;
const FREEVERB_FIXED_GAIN = 0.015;
const FREEVERB_SCALE_WET = 3.0;
const FREEVERB_SCALE_DAMP = 1.0;
const FREEVERB_SCALE_ROOM = 0.28;
const FREEVERB_OFFSET_ROOM = 0.7;

class FreeverbUnit {
  /** @param {number} sampleRate */
  constructor(sampleRate) {
    const scale = sampleRate / 44100;
    const length = (/** @type {number} */ n, right = false) =>
      Math.max(1, Math.floor((n + (right ? STEREO_SPREAD_44K : 0)) * scale));

    const roomSize = 0.5;
    const damp = 0.2;
    const width = 0.8;
    const level = 0.7;

    this.roomFeedback = roomSize * FREEVERB_SCALE_ROOM + FREEVERB_OFFSET_ROOM;
    this.damp1 = damp * FREEVERB_SCALE_DAMP;
    this.damp2 = 1 - this.damp1;
    const wet = (level * FREEVERB_SCALE_WET) / (1 + width * 0.2);
    this.wet1 = wet * (width * 0.5 + 0.5);
    this.wet2 = wet * ((1 - width) * 0.5);

    this.combsL = COMB_TUNING_44K.map((n) => ({
      buf: new Float32Array(length(n)),
      idx: 0,
      filterStore: 0,
    }));
    this.combsR = COMB_TUNING_44K.map((n) => ({
      buf: new Float32Array(length(n, true)),
      idx: 0,
      filterStore: 0,
    }));
    this.allpassesL = ALLPASS_TUNING_44K.map((n) => ({
      buf: new Float32Array(length(n)),
      idx: 0,
    }));
    this.allpassesR = ALLPASS_TUNING_44K.map((n) => ({
      buf: new Float32Array(length(n, true)),
      idx: 0,
    }));
  }

  clear() {
    for (const c of this.combsL) {
      c.buf.fill(0);
      c.idx = 0;
      c.filterStore = 0;
    }
    for (const c of this.combsR) {
      c.buf.fill(0);
      c.idx = 0;
      c.filterStore = 0;
    }
    for (const a of this.allpassesL) {
      a.buf.fill(0);
      a.idx = 0;
    }
    for (const a of this.allpassesR) {
      a.buf.fill(0);
      a.idx = 0;
    }
  }

  /**
   * @param {number} inMono
   * @param {Float32Array} outPair
   */
  processSample(inMono, outPair) {
    // Freeverbの入力は左右の和。パン前のモノ信号を2チャンネル分使う。
    const input = 2 * inMono * FREEVERB_FIXED_GAIN;
    let outL = 0;
    let outR = 0;

    for (let i = 0; i < this.combsL.length; i++) {
      const cL = this.combsL[i];
      const yL = cL.buf[cL.idx];
      cL.filterStore = yL * this.damp2 + cL.filterStore * this.damp1;
      cL.buf[cL.idx] = input + cL.filterStore * this.roomFeedback;
      if (++cL.idx >= cL.buf.length) cL.idx = 0;
      outL += yL;

      const cR = this.combsR[i];
      const yR = cR.buf[cR.idx];
      cR.filterStore = yR * this.damp2 + cR.filterStore * this.damp1;
      cR.buf[cR.idx] = input + cR.filterStore * this.roomFeedback;
      if (++cR.idx >= cR.buf.length) cR.idx = 0;
      outR += yR;
    }

    for (let i = 0; i < this.allpassesL.length; i++) {
      const aL = this.allpassesL[i];
      const bufL = aL.buf[aL.idx];
      const nextL = -outL + bufL;
      aL.buf[aL.idx] = outL + bufL * 0.5;
      if (++aL.idx >= aL.buf.length) aL.idx = 0;
      outL = nextL;

      const aR = this.allpassesR[i];
      const bufR = aR.buf[aR.idx];
      const nextR = -outR + bufR;
      aR.buf[aR.idx] = outR + bufR * 0.5;
      if (++aR.idx >= aR.buf.length) aR.idx = 0;
      outR = nextR;
    }

    outPair[0] = outL * this.wet1 + outR * this.wet2;
    outPair[1] = outR * this.wet1 + outL * this.wet2;
  }
}

class Chorus {
  /** @param {number} sampleRate */
  constructor(sampleRate) {
    // FluidSynth 2.6.4の正弦波3声。深さはピーク間の時間で指定する。
    this.radius = Math.floor((sampleRate * 0.00425) / 2);
    this.increment = (2 * Math.PI * 0.2) / sampleRate;
    this.buffer = new Float32Array(Math.ceil(2 * this.radius) + 3);
    this.index = 0;
    this.phase = 0;
  }

  clear() {
    this.buffer.fill(0);
    this.index = 0;
    this.phase = 0;
  }

  /** @param {number} phase */
  tap(phase) {
    const data = this.buffer;
    const delay = 1 + this.radius * (1 - Math.sin(phase));
    let pos = this.index - delay;
    if (pos < 0) pos += data.length;
    const a = Math.floor(pos);
    const b = a + 1 === data.length ? 0 : a + 1;
    return data[a] + (data[b] - data[a]) * (pos - a);
  }

  /**
   * @param {number} mono
   * @param {Float32Array} out
   */
  processSample(mono, out) {
    const step = (2 * Math.PI) / 3;
    const shared = this.tap(this.phase + 2 * step);
    const left = this.tap(this.phase) + shared;
    const right = this.tap(this.phase + step) + shared;
    // FluidSynthの既定の幅10とレベル0.6から、中央と左右の差の利得を求める。
    const mid = (left + right) * 0.1;
    const side = left - right;
    out[0] = mid + side;
    out[1] = mid - side;
    this.buffer[this.index] = mono;
    if (++this.index === this.buffer.length) this.index = 0;
    this.phase += this.increment;
    if (this.phase >= 2 * Math.PI) this.phase -= 2 * Math.PI;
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
    if (this.pan !== pan || this.balance !== channel.cc[8]) {
      this.pan = pan;
      this.balance = channel.cc[8];
      computeConstantPowerPan(pan, this);
      this.left *= channel.balanceLeft;
      this.right *= channel.balanceRight;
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
  left = 0;
  right = 0;
  reverbSend = 0;
  chorusSend = 0;
  wet = new Float32Array(2);

  /** @param {number} sampleRate */
  constructor(sampleRate) {
    this.reverb = new FreeverbUnit(sampleRate);
    this.chorus = new Chorus(sampleRate);
  }

  clear() {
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
    left[index] = softLimit((this.left + this.wet[0]) * gain);
    right[index] = softLimit((this.right + this.wet[1]) * gain);
    this.left = this.right = this.reverbSend = this.chorusSend = 0;
  }
}
