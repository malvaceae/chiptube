// SoundFont 2 サンプラー (FluidSynth 挙動リファレンス準拠) + PSG チップチューン波形 +
// 動的モジュレーター評価器 + FluidSynth 準拠 Freeverb / 3 ボイスコーラス + ポルタメントを担う AudioWorklet コア。
// 外部依存ゼロの ES モジュールとして記述し、ブラウザの AudioWorklet と Node.js ユニットテストの両方で同一実装を使う。

const TWO_PI = Math.PI * 2;
const DEFAULT_MAX_VOICES = 64;
const BLOCK_SIZE = 64; // FluidSynth FLUID_BUFSIZE = 64
const FLUID_PEAK_ATTENUATION = 960; // FluidSynth 96 dB (960 cB)
const FLUID_ATTEN_FACTOR = 0.4;
const KILL_RELEASE_SECONDS = 0.005;
// 短い打楽器音がエンベロープの遅延中に消えないよう、FluidSynthのsynth.min-note-lengthに合わせる。
const SF2_MIN_NOTE_SECONDS = 0.01;
const PSG_MIN_NOTE_SECONDS = 0.005;
const SILENCE_THRESHOLD = 1e-4;
const DEFAULT_PITCH_BEND_SEMITONES = 2;

// SF2 ジェネレーター ID (動的モジュレーターの変調先)
const GEN_MOD_LFO_TO_PITCH = 5;
const GEN_VIB_LFO_TO_PITCH = 6;
const GEN_MOD_ENV_TO_PITCH = 7;
const GEN_INITIAL_FILTER_FC = 8;
const GEN_INITIAL_FILTER_Q = 9;
const GEN_MOD_LFO_TO_FILTER_FC = 10;
const GEN_MOD_ENV_TO_FILTER_FC = 11;
const GEN_MOD_LFO_TO_VOLUME = 13;
const GEN_CHORUS_SEND = 15;
const GEN_REVERB_SEND = 16;
const GEN_PAN = 17;
const GEN_INITIAL_ATTENUATION = 48;
const GEN_COARSE_TUNE = 51;
const GEN_FINE_TUNE = 52;

// SF2 モジュレーター演算子フラグ
const MOD_FLAG_CC = 1 << 7;
const MOD_FLAG_NEGATIVE = 1 << 8;
const MOD_FLAG_BIPOLAR = 1 << 9;
const MOD_TYPE_LINEAR = 0 << 10;
const MOD_TYPE_CONCAVE = 1 << 10;
const MOD_TRANSFORM_ABSOLUTE = 2;

// SF2 §8.4.3 ~ §8.4.10 / FluidSynth fluid_synth.c 既定の動的モジュレーター
const DEFAULT_DYNAMIC_MODULATORS = [
  {
    srcOper: 13 | MOD_TYPE_LINEAR,
    destOper: GEN_VIB_LFO_TO_PITCH,
    amount: 50,
    amtSrcOper: 0,
    transOper: 0,
  },
  {
    srcOper: 1 | MOD_FLAG_CC | MOD_TYPE_LINEAR,
    destOper: GEN_VIB_LFO_TO_PITCH,
    amount: 50,
    amtSrcOper: 0,
    transOper: 0,
  },
  {
    srcOper: 7 | MOD_FLAG_CC | MOD_FLAG_NEGATIVE | MOD_TYPE_CONCAVE,
    destOper: GEN_INITIAL_ATTENUATION,
    amount: 960,
    amtSrcOper: 0,
    transOper: 0,
  },
  {
    srcOper: 10 | MOD_FLAG_CC | MOD_FLAG_BIPOLAR | MOD_TYPE_LINEAR,
    destOper: GEN_PAN,
    amount: 500,
    amtSrcOper: 0,
    transOper: 0,
  },
  {
    srcOper: 11 | MOD_FLAG_CC | MOD_FLAG_NEGATIVE | MOD_TYPE_CONCAVE,
    destOper: GEN_INITIAL_ATTENUATION,
    amount: 960,
    amtSrcOper: 0,
    transOper: 0,
  },
  {
    srcOper: 91 | MOD_FLAG_CC | MOD_TYPE_LINEAR,
    destOper: GEN_REVERB_SEND,
    amount: 200,
    amtSrcOper: 0,
    transOper: 0,
  },
  {
    srcOper: 93 | MOD_FLAG_CC | MOD_TYPE_LINEAR,
    destOper: GEN_CHORUS_SEND,
    amount: 200,
    amtSrcOper: 0,
    transOper: 0,
  },
  {
    srcOper: 14 | MOD_FLAG_BIPOLAR | MOD_TYPE_LINEAR,
    destOper: GEN_FINE_TUNE,
    amount: 12700,
    amtSrcOper: 16 | MOD_TYPE_LINEAR,
    transOper: 0,
  },
];

// SF2 §8.1.2 / FluidSynth fluid_act2hz
function centsToHertz(cents) {
  return 8.176 * Math.pow(2, cents / 1200);
}

// FluidSynth fluid_cb2amp: centibels (0.1 dB) の減衰量をリニアゲインへ変換
function cbToGain(centibels) {
  if (centibels <= 0) return 1;
  if (centibels >= 1440) return 0;
  return Math.pow(10, -centibels / 200);
}

// SF2 §9.6 / FluidSynth fluid_concave (0..127 -> 0..1)
function sf2Concave(x) {
  const clamped = Math.max(0, Math.min(127, x));
  if (clamped <= 0) return 0;
  if (clamped >= 127) return 1;
  const v = (-20 / 96) * Math.log10(((127 - clamped) / 127) ** 2);
  return Math.max(0, Math.min(1, v));
}

function sf2Convex(x) {
  const clamped = Math.max(0, Math.min(127, x));
  if (clamped <= 0) return 0;
  if (clamped >= 127) return 1;
  return 1 - sf2Concave(127 - clamped);
}

// SF2 §9.6 リニアゲイン変換: (v / 127)^2
function concaveGain(value) {
  const clamped = Math.max(0, Math.min(127, value));
  if (clamped === 0) return 0;
  const n = clamped / 127;
  return n * n;
}

function mapModSource(oper, rawValue, pitchWheelNormalized) {
  const directionNeg = (oper & MOD_FLAG_NEGATIVE) !== 0;
  const bipolar = (oper & MOD_FLAG_BIPOLAR) !== 0;
  const curveType = (oper >>> 10) & 0x3f;

  // PitchWheel (14-bit: -1..+1) は精度を落とさないよう専用パスで評価する
  if (pitchWheelNormalized !== null && curveType === 0) {
    const sign = directionNeg ? -1 : 1;
    return bipolar
      ? sign * pitchWheelNormalized
      : directionNeg
        ? 1 - (pitchWheelNormalized + 1) * 0.5
        : (pitchWheelNormalized + 1) * 0.5;
  }

  const clamped = Math.max(0, Math.min(127, rawValue));
  if (!bipolar) {
    const v = directionNeg ? 127 - clamped : clamped;
    if (curveType === 1) return sf2Concave(v);
    if (curveType === 2) return sf2Convex(v);
    if (curveType === 3) return v >= 64 ? 1 : 0;
    return v / 127;
  }

  const centered = clamped - 64;
  const sign = directionNeg ? -1 : 1;
  const absNorm = Math.min(127, Math.abs(centered) * 2);
  if (curveType === 1) return (centered >= 0 ? sign : -sign) * sf2Concave(absNorm);
  if (curveType === 2) return (centered >= 0 ? sign : -sign) * sf2Convex(absNorm);
  if (curveType === 3) return clamped >= 64 ? sign : -sign;
  return sign * (centered / 64);
}

function readModSource(oper, ch, voice) {
  const isCc = (oper & MOD_FLAG_CC) !== 0;
  const idx = oper & 0x7f;
  if (isCc) {
    return mapModSource(oper, ch.cc[idx], null);
  }
  if (idx === 0) return 1; // NoController
  if (idx === 2) return mapModSource(oper, voice.velocity, null);
  if (idx === 3) return mapModSource(oper, voice.keynum, null);
  if (idx === 13) return mapModSource(oper, ch.channelPressure, null);
  if (idx === 14) return mapModSource(oper, (ch.pitchBend + 8192) / 128, ch.pitchBend / 8192);
  if (idx === 16) return mapModSource(oper, ch.pitchBendRangeSemitones, null);
  return 0;
}

function constantPowerPan(pan) {
  const clamped = Math.max(-0.5, Math.min(0.5, pan));
  const angle = (clamped + 0.5) * (Math.PI / 2);
  return { left: Math.cos(angle), right: Math.sin(angle) };
}

function softLimit(sample) {
  if (!Number.isFinite(sample)) return 0;
  if (sample > 0.95 || sample < -0.95) {
    return Math.tanh(sample);
  }
  return sample;
}

// PSG 矩形波の折り返しノイズを抑える PolyBLEP 残差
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

// FluidSynth fluid_lfo.h 準拠の三角波 LFO 更新 (周期 4: 0 -> +1 -> 0 -> -1 -> 0)
function advanceTriangleLfo(lfo, dtBlock) {
  lfo.age += dtBlock;
  if (lfo.age < lfo.delaySec) {
    lfo.val = 0;
    return 0;
  }
  const step = 4 * lfo.freqHz * dtBlock * lfo.dir;
  lfo.val += step;
  if (lfo.val > 1) {
    lfo.dir = -lfo.dir;
    lfo.val = 2 - lfo.val;
  } else if (lfo.val < -1) {
    lfo.dir = -lfo.dir;
    lfo.val = -2 - lfo.val;
  }
  // 極端なステップ時の安全クランプ
  if (lfo.val > 1) lfo.val = 1;
  else if (lfo.val < -1) lfo.val = -1;
  return lfo.val;
}

// FluidSynth fluid_rev_freeverb.cpp 準拠の定数・ステレオ幅ブレンド構成
const COMB_TUNING_44K = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASS_TUNING_44K = [556, 441, 341, 225];
const STEREO_SPREAD_44K = 23;
const FREEVERB_FIXED_GAIN = 0.015;
const FREEVERB_SCALE_WET = 3.0;
const FREEVERB_SCALE_DAMP = 1.0;
const FREEVERB_SCALE_ROOM = 0.28;
const FREEVERB_OFFSET_ROOM = 0.7;

class FreeverbUnit {
  constructor(sampleRate) {
    const scale = Math.max(0.5, sampleRate / 44100);
    const spread = Math.max(1, Math.round(STEREO_SPREAD_44K * scale));

    // FluidSynth 既定パラメータ (roomsize=0.2, damp=0.0, width=0.5, level=0.9)
    const roomSize = 0.2;
    const damp = 0.0;
    const width = 0.5;
    const level = 0.9;

    this.roomFeedback = roomSize * FREEVERB_SCALE_ROOM + FREEVERB_OFFSET_ROOM;
    this.damp1 = damp * FREEVERB_SCALE_DAMP;
    this.damp2 = 1 - this.damp1;
    const wet = level * FREEVERB_SCALE_WET;
    this.wet1 = wet * (width * 0.5 + 0.5);
    this.wet2 = wet * ((1 - width) * 0.5);

    this.combsL = COMB_TUNING_44K.map((n) => ({
      buf: new Float32Array(Math.max(16, Math.round(n * scale))),
      idx: 0,
      filterStore: 0,
    }));
    this.combsR = COMB_TUNING_44K.map((n) => ({
      buf: new Float32Array(Math.max(16, Math.round(n * scale) + spread)),
      idx: 0,
      filterStore: 0,
    }));
    this.allpassesL = ALLPASS_TUNING_44K.map((n) => ({
      buf: new Float32Array(Math.max(16, Math.round(n * scale))),
      idx: 0,
    }));
    this.allpassesR = ALLPASS_TUNING_44K.map((n) => ({
      buf: new Float32Array(Math.max(16, Math.round(n * scale) + spread)),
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

  processSample(inMono, outPair) {
    const input = inMono * FREEVERB_FIXED_GAIN;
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

// FluidSynth fluid_chorus.c 準拠: 既定 3 ボイス (nr=3, speed=0.3Hz, depth=8.0ms) 変調ディレイコーラス
class StereoChorusUnit {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    const maxSamples = Math.max(512, Math.ceil(sampleRate * 0.05));
    this.bufL = new Float32Array(maxSamples);
    this.bufR = new Float32Array(maxSamples);
    this.writeIdx = 0;
    this.voiceCount = 3;
    this.phases = [0, TWO_PI / 3, (TWO_PI * 2) / 3];
    this.lfoInc = (TWO_PI * 0.3) / sampleRate;
    this.modDepthSamples = sampleRate * 0.008; // 8.0 ms
    this.baseDelaySamples = this.modDepthSamples + 4;
    this.wetGain = 0.22;
  }

  clear() {
    this.bufL.fill(0);
    this.bufR.fill(0);
    this.writeIdx = 0;
    this.phases = [0, TWO_PI / 3, (TWO_PI * 2) / 3];
  }

  readInterpolated(buf, delaySamples) {
    const len = buf.length;
    let readPos = this.writeIdx - delaySamples;
    while (readPos < 0) readPos += len;
    const idx0 = Math.floor(readPos) % len;
    const idx1 = (idx0 + 1) % len;
    const frac = readPos - Math.floor(readPos);
    return buf[idx0] + (buf[idx1] - buf[idx0]) * frac;
  }

  processSample(inL, inR, outPair) {
    this.bufL[this.writeIdx] = inL;
    this.bufR[this.writeIdx] = inR;

    let sumL = 0;
    let sumR = 0;
    for (let v = 0; v < this.voiceCount; v++) {
      const ph = this.phases[v];
      const delayL = this.baseDelaySamples + Math.sin(ph) * (this.modDepthSamples * 0.5);
      const delayR = this.baseDelaySamples + Math.cos(ph) * (this.modDepthSamples * 0.5);
      sumL += this.readInterpolated(this.bufL, delayL);
      sumR += this.readInterpolated(this.bufR, delayR);

      let nextPh = ph + this.lfoInc;
      if (nextPh >= TWO_PI) nextPh -= TWO_PI;
      this.phases[v] = nextPh;
    }

    if (++this.writeIdx >= this.bufL.length) this.writeIdx = 0;

    const norm = this.wetGain / this.voiceCount;
    outPair[0] = sumL * norm;
    outPair[1] = sumR * norm;
  }
}

function createChannelState() {
  const cc = new Uint8Array(128);
  cc[5] = 0; // Portamento Time
  cc[7] = 100; // Channel Volume
  cc[10] = 64; // Pan (Center)
  cc[11] = 127; // Expression
  cc[71] = 64; // Filter Resonance (Center)
  cc[74] = 64; // Filter Cutoff (Center)
  cc[91] = 40; // GM / FluidSynth 標準の初期リバーブセンド
  cc[93] = 0; // Chorus
  cc[100] = 127; // RPN LSB
  cc[101] = 127; // RPN MSB

  return {
    cc,
    channelPressure: 0,
    sustain: false,
    sostenuto: false,
    softPedal: false,
    portamentoOn: false,
    portamentoFromKey: -1,
    lastNotePitch: -1,
    pitchBend: 0, // -8192..8191
    pitchBendRangeSemitones: DEFAULT_PITCH_BEND_SEMITONES,
    muted: false,
  };
}

export class SynthEngine {
  constructor(sampleRate, options = {}) {
    this.sampleRate = sampleRate > 0 ? sampleRate : 44100;
    this.maxVoices = Math.max(8, Math.min(128, options.maxVoices ?? DEFAULT_MAX_VOICES));
    this.masterGain = options.masterGain ?? 0.65;

    /** @type {Map<string, Float32Array>} */
    this.sampleBanks = new Map();
    /** @type {Array<ReturnType<typeof createChannelState>>} */
    this.channels = Array.from({ length: 16 }, () => createChannelState());
    this.voices = [];
    this.nextVoiceAge = 1;
    this.renderedFrames = 0;

    this.reverb = new FreeverbUnit(this.sampleRate);
    this.chorus = new StereoChorusUnit(this.sampleRate);
    this.fxTmp = new Float32Array(2);
    this.fxChorusTmp = new Float32Array(2);

    // タイムライン再生状態
    this.timeline = [];
    this.durationSeconds = 0;
    this.eventCursor = 0;
    this.playing = false;
    this.loop = false;
    this.tempoScale = 1.0;
    this.resetClock(0);
    this.ended = false;
  }

  resetClock(time) {
    this.startTime = time;
    this.elapsedFrames = 0;
    this.currentTime = time;
  }

  registerSampleBank(bankKey, sampleData) {
    this.sampleBanks.set(bankKey, sampleData);
  }

  clearSampleBanks() {
    this.sampleBanks.clear();
  }

  loadTimeline(events, durationSeconds) {
    this.stopAllImmediate();
    this.resetControllers();
    this.playing = false;
    this.timeline = Array.isArray(events) ? events : [];
    this.durationSeconds = Math.max(0, durationSeconds ?? 0);
    this.resetClock(0);
    this.eventCursor = 0;
    this.ended = false;
  }

  play() {
    if (this.ended) this.seek(0);
    if (this.durationSeconds === 0) {
      this.dispatchThrough(0);
      this.releaseAllVoices();
      this.playing = false;
      this.ended = true;
      return;
    }
    this.ended = false;
    this.playing = true;
  }

  pause() {
    this.playing = false;
    this.releaseAllVoices();
  }

  seek(timeSeconds) {
    const clamped = Math.max(0, Math.min(this.durationSeconds, timeSeconds));
    this.stopAllImmediate();
    this.resetControllers();
    this.resetClock(clamped);
    this.ended = false;

    let idx = 0;
    while (idx < this.timeline.length && this.timeline[idx].time < clamped) {
      const ev = this.timeline[idx];
      if (ev.type === "cc") {
        this.controlChange(ev.channel, ev.controller, ev.value);
      } else if (ev.type === "pitchBend") {
        this.pitchBend(ev.channel, ev.value);
      } else if (ev.type === "channelPressure") {
        this.channelPressure(ev.channel, ev.value);
      }
      idx++;
    }
    this.eventCursor = idx;
  }

  setLoop(enabled) {
    this.loop = Boolean(enabled);
  }

  setTempoScale(scale) {
    if (Number.isFinite(scale) && scale > 0) {
      this.resetClock(this.currentTime);
      this.tempoScale = Math.max(0.25, Math.min(4.0, scale));
    }
  }

  setMasterGain(gain) {
    if (Number.isFinite(gain)) {
      this.masterGain = Math.max(0, Math.min(1.5, gain));
    }
  }

  setChannelMuted(channel, muted) {
    const ch = this.channels[channel & 0x0f];
    if (!ch) return;
    ch.muted = Boolean(muted);
    if (ch.muted) {
      for (const v of this.voices) {
        if (v.channel === (channel & 0x0f)) {
          this.killVoice(v);
        }
      }
    }
  }

  resetControllers() {
    for (let i = 0; i < 16; i++) {
      const muted = this.channels[i].muted;
      this.channels[i] = createChannelState();
      this.channels[i].muted = muted;
    }
  }

  stopAllImmediate() {
    this.voices.length = 0;
    this.reverb.clear();
    this.chorus.clear();
  }

  releaseAllVoices(atEnd = false) {
    for (const v of this.voices) {
      v.sustained = false;
      v.sostenuto = false;
      if (atEnd) this.releaseKey(v);
      else this.enterRelease(v);
    }
  }

  evaluateVoiceDynamicModulators(v, ch) {
    let attenCb = 0;
    let panOffset = 0;
    let revOffset = 0;
    let choOffset = 0;
    let filterFcCents = 0;
    let filterQDb = 0;
    let vibToPitch = 0;
    let modLfoToPitch = 0;
    let modLfoToFc = 0;
    let modLfoToVol = 0;
    let modEnvToPitch = 0;
    let modEnvToFc = 0;
    let pitchCents = 0;

    const mods = v.dynamicModulators;
    for (let i = 0; i < mods.length; i++) {
      const m = mods[i];
      if (m.amount === 0) continue;
      const s1 = readModSource(m.srcOper, ch, v);
      if (s1 === 0) continue;
      const s2 = m.amtSrcOper === 0 ? 1 : readModSource(m.amtSrcOper, ch, v);
      if (s2 === 0) continue;

      let delta = m.amount * s1 * s2;
      if (m.transOper === MOD_TRANSFORM_ABSOLUTE) {
        delta = Math.abs(delta);
      }

      switch (m.destOper) {
        case GEN_INITIAL_ATTENUATION:
          attenCb += delta;
          break;
        case GEN_PAN:
          panOffset += delta / 1000;
          break;
        case GEN_REVERB_SEND:
          revOffset += delta / 1000;
          break;
        case GEN_CHORUS_SEND:
          choOffset += delta / 1000;
          break;
        case GEN_INITIAL_FILTER_FC:
          filterFcCents += delta;
          break;
        case GEN_INITIAL_FILTER_Q:
          filterQDb += delta / 10;
          break;
        case GEN_VIB_LFO_TO_PITCH:
          vibToPitch += delta;
          break;
        case GEN_MOD_LFO_TO_PITCH:
          modLfoToPitch += delta;
          break;
        case GEN_MOD_LFO_TO_FILTER_FC:
          modLfoToFc += delta;
          break;
        case GEN_MOD_LFO_TO_VOLUME:
          modLfoToVol += delta;
          break;
        case GEN_MOD_ENV_TO_PITCH:
          modEnvToPitch += delta;
          break;
        case GEN_MOD_ENV_TO_FILTER_FC:
          modEnvToFc += delta;
          break;
        case GEN_COARSE_TUNE:
          pitchCents += delta * 100;
          break;
        case GEN_FINE_TUNE:
          pitchCents += delta;
          break;
        default:
          break;
      }
    }

    const softGain = ch.softPedal ? 0.7 : 1;
    v.targetDynGain = cbToGain(Math.max(0, attenCb)) * softGain;
    v.targetPan = v.voicePan + panOffset;
    v.targetPitchCents = pitchCents;
    v.effReverbSend = Math.max(0, Math.min(1, v.reverbSend + revOffset));
    v.effChorusSend = Math.max(0, Math.min(1, v.chorusSend + choOffset));
    v.dynFilterFcCents = filterFcCents;
    v.dynFilterQDb = filterQDb;
    v.dynVibToPitch = vibToPitch;
    v.dynModLfoToPitch = modLfoToPitch;
    v.dynModLfoToFc = modLfoToFc;
    v.dynModLfoToVol = modLfoToVol;
    v.dynModEnvToPitch = modEnvToPitch;
    v.dynModEnvToFc = modEnvToFc;
  }

  noteOn(channel, pitch, velocity, voiceSpecs, noteId) {
    const chIndex = channel & 0x0f;
    const ch = this.channels[chIndex];
    if (!ch || ch.muted || velocity <= 0 || !voiceSpecs.length) return;

    const portaStartKey =
      ch.portamentoOn && ch.portamentoFromKey >= 0
        ? ch.portamentoFromKey
        : ch.portamentoOn && ch.lastNotePitch >= 0
          ? ch.lastNotePitch
          : -1;
    ch.portamentoFromKey = -1;
    ch.lastNotePitch = pitch;

    const firstAge = this.nextVoiceAge;
    const siblings = voiceSpecs.some((spec) => spec.stereoRight !== undefined) ? [] : null;
    for (let index = 0; index < voiceSpecs.length; index++) {
      const spec = voiceSpecs[index];
      let sampleData = null;
      if (spec.source !== "psg") {
        sampleData = this.sampleBanks.get(spec.bankKey) ?? null;
        if (
          !sampleData ||
          !Number.isInteger(spec.start) ||
          !Number.isInteger(spec.end) ||
          spec.start < 0 ||
          spec.end <= spec.start ||
          spec.end > sampleData.length
        ) {
          continue;
        }
      }
      // 同じNote Onで生じたレイヤーとステレオの左右は排他の対象外。
      if (spec.exclusiveClass > 0) {
        for (const existing of this.voices) {
          if (
            existing.age < firstAge &&
            existing.channel === chIndex &&
            existing.bankKey === spec.bankKey &&
            existing.presetId === spec.presetId &&
            existing.exclusiveClass === spec.exclusiveClass
          ) {
            this.killVoice(existing);
          }
        }
      }

      if (this.voices.length >= this.maxVoices) {
        this.stealVoice();
      }

      const effectiveVelocity = spec.velocity ?? velocity;
      let baseAttenuationCb;
      if (typeof spec.modAttenuationCb === "number") {
        baseAttenuationCb =
          Math.max(0, spec.initialAttenuationCb ?? 0) * FLUID_ATTEN_FACTOR +
          Math.max(0, spec.modAttenuationCb);
      } else {
        const velGain = concaveGain(effectiveVelocity);
        const velCb = velGain <= 0 ? FLUID_PEAK_ATTENUATION : -200 * Math.log10(velGain);
        baseAttenuationCb =
          Math.max(0, spec.initialAttenuationCb ?? 0) * FLUID_ATTEN_FACTOR + velCb;
      }
      const baseGain = cbToGain(baseAttenuationCb);

      let volSustainLevel;
      if (typeof spec.volEnvSustainLevel === "number") {
        volSustainLevel = Math.max(0, Math.min(1, spec.volEnvSustainLevel));
      } else if (typeof spec.volEnvSustainGain === "number") {
        volSustainLevel =
          spec.volEnvSustainGain <= 0
            ? 0
            : Math.max(
                0,
                Math.min(
                  1,
                  1 + (200 * Math.log10(spec.volEnvSustainGain)) / FLUID_PEAK_ATTENUATION,
                ),
              );
      } else {
        volSustainLevel = 1;
      }

      const initialFilterFcCents =
        typeof spec.initialFilterFcCents === "number" ? spec.initialFilterFcCents : 13500;
      const initialFilterQDb = Math.max(0, Math.min(96, spec.initialFilterQDb ?? 0));

      const keynum = spec.keynum ?? pitch;
      const portaCents = portaStartKey >= 0 ? (portaStartKey - keynum) * 100 : 0;
      const portaTimeSec = portaStartKey >= 0 ? 0.005 * Math.pow(300, (ch.cc[5] & 0x7f) / 127) : 0;

      const resolvedDynamicMods = Array.isArray(spec.dynamicModulators)
        ? spec.dynamicModulators
        : DEFAULT_DYNAMIC_MODULATORS;
      const hasCc74Mod = resolvedDynamicMods.some(
        (m) => (m.srcOper & MOD_FLAG_CC) !== 0 && (m.srcOper & 0x7f) === 74,
      );
      const hasCc71Mod = resolvedDynamicMods.some(
        (m) => (m.srcOper & MOD_FLAG_CC) !== 0 && (m.srcOper & 0x7f) === 71,
      );

      const voice = {
        age: this.nextVoiceAge++,
        noteId,
        earliestRelease:
          noteId === undefined
            ? 0
            : this.renderedFrames +
              Math.round(
                this.sampleRate *
                  (spec.source === "psg" ? PSG_MIN_NOTE_SECONDS : SF2_MIN_NOTE_SECONDS),
              ),
        releasePending: false,
        channel: chIndex,
        midiPitch: pitch,
        velocity: effectiveVelocity,
        source: spec.source ?? "sample",
        waveform: spec.waveform ?? "pulse50",
        sampleData,
        bankKey: spec.bankKey,
        presetId: spec.presetId,
        hasLooped: false,
        pitchSource: null,
        pitchFollower: null,
        step: 0,
        sampleRate: spec.sampleRate ?? this.sampleRate,
        pos: spec.start ?? 0,
        start: spec.start ?? 0,
        end: spec.end ?? 0,
        loopStart: spec.loopStart ?? 0,
        loopEnd: spec.loopEnd ?? 0,
        sampleMode:
          spec.loopStart >= spec.start &&
          spec.loopEnd <= spec.end &&
          Number.isInteger(spec.loopStart) &&
          Number.isInteger(spec.loopEnd) &&
          spec.loopEnd - spec.loopStart >= 2
            ? spec.sampleMode
            : "no-loop",
        phase: 0,
        lfsr: 0x7fff,
        keynum,
        rootKey: spec.rootKey ?? 60,
        scaleTuning: spec.scaleTuning ?? 100,
        coarseTune: spec.coarseTune ?? 0,
        fineTuneCents: spec.fineTuneCents ?? 0,
        baseGain,
        voicePan: spec.pan ?? 0,
        reverbSend: Math.max(0, Math.min(1, spec.reverbSend ?? 0)),
        chorusSend: Math.max(0, Math.min(1, spec.chorusSend ?? 0)),
        exclusiveClass: spec.exclusiveClass ?? 0,
        dynamicModulators: resolvedDynamicMods,
        hasCc74Mod,
        hasCc71Mod,
        sustained: false,
        sostenuto: false,
        released: false,

        // ポルタメントグライド
        portaCents,
        portaTimeSec,

        // Volume DAHDSR (FluidSynth 準拠)
        volStage: "delay",
        volTimer: 0,
        volVal: 0,
        volAmp: 0,
        volDelaySec: Math.max(0, spec.volEnvDelay ?? 0),
        volAttackSec: Math.max(0.001, spec.volEnvAttack ?? 0.001),
        volHoldSec: Math.max(0, spec.volEnvHold ?? 0),
        volDecaySec: Math.max(0.001, spec.volEnvDecay ?? 0.001),
        volSustainLevel,
        volReleaseSec: Math.max(0.002, spec.volEnvRelease ?? 0.05),

        // Modulation DAHDSR
        modStage: "delay",
        modTimer: 0,
        modVal: 0,
        modDelaySec: Math.max(0, spec.modEnvDelay ?? 0),
        modAttackSec: Math.max(0.001, spec.modEnvAttack ?? 0.001),
        modHoldSec: Math.max(0, spec.modEnvHold ?? 0),
        modDecaySec: Math.max(0.001, spec.modEnvDecay ?? 0.001),
        modSustainLevel: Math.max(0, Math.min(1, spec.modEnvSustain ?? 0)),
        modReleaseSec: Math.max(0.002, spec.modEnvRelease ?? 0.05),
        modEnvToPitchCents: spec.modEnvToPitchCents ?? 0,
        modEnvToFilterFcCents: spec.modEnvToFilterFcCents ?? 0,

        // FluidSynth 三角波 LFO (Vibrato / Modulation)
        vibLfo: {
          age: 0,
          delaySec: Math.max(0, spec.vibLfoDelay ?? 0),
          freqHz: Math.max(0.1, spec.vibLfoFreqHz ?? 5.0),
          val: 0,
          dir: 1,
        },
        vibToPitchCents: spec.vibLfoToPitchCents ?? 0,

        modLfo: {
          age: 0,
          delaySec: Math.max(0, spec.modLfoDelay ?? 0),
          freqHz: Math.max(0.1, spec.modLfoFreqHz ?? 5.0),
          val: 0,
          dir: 1,
        },
        modLfoToPitchCents: spec.modLfoToPitchCents ?? 0,
        modLfoToFilterFcCents: spec.modLfoToFilterFcCents ?? 0,
        modLfoToVolumeCb: spec.modLfoToVolumeCb ?? 0,

        // 動的モジュレーター評価結果と平滑化状態
        targetDynGain: 1,
        dynGainSmooth: 1,
        targetPan: spec.pan ?? 0,
        panSmooth: spec.pan ?? 0,
        targetPitchCents: 0,
        pitchSmoothCents: 0,
        effReverbSend: 0,
        effChorusSend: 0,
        dynFilterFcCents: 0,
        dynFilterQDb: 0,
        dynVibToPitch: 0,
        dynModLfoToPitch: 0,
        dynModLfoToFc: 0,
        dynModLfoToVol: 0,
        dynModEnvToPitch: 0,
        dynModEnvToFc: 0,
        blockPitchModCents: 0,
        blockModLfoVolCb: 0,

        // 2-pole ローパスフィルタ (FluidSynth fluid_iir_filter.c 準拠)
        baseFilterFcCents: initialFilterFcCents,
        baseFilterQDb: initialFilterQDb,
        filterActive: false,
        lastFilterFcCents: -1,
        lastFilterQDb: -1,
        b0: 1,
        b1: 0,
        b2: 0,
        a1: 0,
        a2: 0,
        fx1: 0,
        fx2: 0,
        fy1: 0,
        fy2: 0,
      };

      if (voice.volDelaySec <= 0) voice.volStage = "attack";
      if (voice.modDelaySec <= 0) voice.modStage = "attack";

      this.evaluateVoiceDynamicModulators(voice, ch);
      voice.dynGainSmooth = voice.targetDynGain;
      voice.panSmooth = voice.targetPan;
      voice.pitchSmoothCents = voice.targetPitchCents;
      voice.blockPitchModCents = voice.pitchSmoothCents + voice.portaCents;
      this.updateSampleStep(voice);
      this.updateVoiceFilter(voice, ch, 0, 0);
      this.voices.push(voice);
      if (siblings) siblings[index] = voice;
    }
    if (siblings) {
      for (let i = 0; i < voiceSpecs.length; i++) {
        const right = voiceSpecs[i].stereoRight;
        if (right === undefined) continue;
        const leftVoice = siblings[i];
        const rightVoice = siblings[right];
        const leftIndex = this.voices.indexOf(leftVoice);
        const rightIndex = this.voices.indexOf(rightVoice);
        if (leftIndex >= 0 && rightIndex >= 0) {
          leftVoice.pitchSource = rightVoice;
          rightVoice.pitchFollower = leftVoice;
          leftVoice.step = rightVoice.step;
        } else if (leftIndex >= 0 || rightIndex >= 0) {
          this.removeVoice(Math.max(leftIndex, rightIndex));
        }
      }
    }
  }

  noteOff(channel, pitch, noteId) {
    const chIndex = channel & 0x0f;
    const ch = this.channels[chIndex];
    if (!ch) return;

    for (const v of this.voices) {
      if (v.channel === chIndex && v.midiPitch === pitch && v.noteId === noteId && !v.released) {
        this.keyUp(v, ch);
      }
    }
  }

  keyUp(voice, ch) {
    if (voice.released || voice.releasePending) return;
    if (voice.sostenuto || ch.sustain) voice.sustained = true;
    else this.releaseKey(voice);
  }

  releaseKey(voice) {
    // 離鍵とペダルの判定は元の順序で済ませ、発音が短い場合だけリリースの開始を待つ。
    if (this.renderedFrames < voice.earliestRelease && !voice.released) voice.releasePending = true;
    else this.enterRelease(voice);
  }

  controlChange(channel, controller, value) {
    const chIndex = channel & 0x0f;
    const ch = this.channels[chIndex];
    if (!ch) return;
    const ccNum = controller & 0x7f;
    const v = value & 0x7f;
    ch.cc[ccNum] = v;

    switch (ccNum) {
      case 6:
        // RPN 0,0 = Pitch Bend Sensitivity (半音単位)
        if (ch.cc[101] === 0 && ch.cc[100] === 0) {
          ch.pitchBendRangeSemitones = Math.max(0, Math.min(24, v));
        }
        break;
      case 64: {
        const nextSustain = v >= 64;
        if (ch.sustain && !nextSustain) {
          for (const voice of this.voices) {
            if (voice.channel === chIndex && voice.sustained && !voice.sostenuto) {
              voice.sustained = false;
              this.releaseKey(voice);
            }
          }
        }
        ch.sustain = nextSustain;
        break;
      }
      case 65:
        ch.portamentoOn = v >= 64;
        break;
      case 66: {
        const nextSost = v >= 64;
        if (!ch.sostenuto && nextSost) {
          for (const voice of this.voices) {
            if (
              voice.channel === chIndex &&
              !voice.released &&
              !voice.releasePending &&
              !voice.sustained
            ) {
              voice.sostenuto = true;
            }
          }
        } else if (ch.sostenuto && !nextSost) {
          for (const voice of this.voices) {
            if (voice.channel === chIndex && voice.sostenuto) {
              voice.sostenuto = false;
              if (voice.sustained && !ch.sustain) {
                voice.sustained = false;
                this.releaseKey(voice);
              }
            }
          }
        }
        ch.sostenuto = nextSost;
        break;
      }
      case 67:
        ch.softPedal = v >= 64;
        break;
      case 84:
        ch.portamentoFromKey = v;
        break;
      case 120:
        for (let i = this.voices.length - 1; i >= 0; i--) {
          if (this.voices[i].channel === chIndex) {
            this.removeVoice(i);
          }
        }
        break;
      case 121: {
        for (const voice of this.voices) {
          if (voice.channel !== chIndex) continue;
          voice.sostenuto = false;
          if (voice.sustained) {
            voice.sustained = false;
            this.releaseKey(voice);
          }
        }
        const muted = ch.muted;
        this.channels[chIndex] = createChannelState();
        this.channels[chIndex].muted = muted;
        break;
      }
      case 123:
      case 124:
      case 125:
      case 126:
      case 127:
        for (const voice of this.voices) {
          if (voice.channel === chIndex) this.keyUp(voice, ch);
        }
        break;
      default:
        break;
    }
  }

  pitchBend(channel, value) {
    const ch = this.channels[channel & 0x0f];
    if (!ch) return;
    ch.pitchBend = Math.max(-8192, Math.min(8191, value));
  }

  channelPressure(channel, value) {
    const ch = this.channels[channel & 0x0f];
    if (!ch) return;
    ch.channelPressure = Math.max(0, Math.min(127, value));
  }

  enterRelease(voice) {
    voice.releasePending = false;
    if (voice.released) return;
    if (voice.volStage === "attack") {
      if (voice.volVal <= SILENCE_THRESHOLD) {
        voice.volVal = 0;
      } else {
        const attenCb = -200 * Math.log10(Math.min(1, voice.volVal));
        voice.volVal = Math.max(0, Math.min(1, 1 - attenCb / FLUID_PEAK_ATTENUATION));
      }
    } else if (voice.volStage === "delay") {
      voice.volVal = 0;
    }

    voice.released = true;
    voice.volStage = "release";
    voice.volTimer = 0;
    voice.modStage = "release";
    voice.modTimer = 0;
  }

  killVoice(voice) {
    voice.sustained = false;
    voice.sostenuto = false;
    this.enterRelease(voice);
    voice.volReleaseSec = Math.min(voice.volReleaseSec, KILL_RELEASE_SECONDS);
  }

  updateSampleStep(voice) {
    if (voice.source === "psg" || voice.pitchSource) return;
    const cents =
      (voice.keynum - voice.rootKey) * voice.scaleTuning +
      voice.coarseTune * 100 +
      voice.fineTuneCents +
      voice.blockPitchModCents;
    voice.step = (voice.sampleRate / this.sampleRate) * 2 ** (cents / 1200);
    // 右が先に終端へ到達しても同じフレームの左は同じ増分で進める。
    if (voice.pitchFollower) voice.pitchFollower.step = voice.step;
  }

  removeVoice(index) {
    const v = this.voices[index];
    if (v.pitchSource) v.pitchSource.pitchFollower = null;
    if (v.pitchFollower) v.pitchFollower.pitchSource = null;
    this.voices.splice(index, 1);
  }

  stealVoice() {
    if (this.voices.length === 0) return;

    let stealIdx = -1;
    let lowestReleaseAmp = Infinity;
    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i];
      if (v.released && v.volAmp < lowestReleaseAmp) {
        lowestReleaseAmp = v.volAmp;
        stealIdx = i;
      }
    }

    if (stealIdx === -1) {
      let oldestAge = Infinity;
      for (let i = 0; i < this.voices.length; i++) {
        if (this.voices[i].age < oldestAge) {
          oldestAge = this.voices[i].age;
          stealIdx = i;
        }
      }
    }

    if (stealIdx >= 0) {
      const voice = this.voices[stealIdx];
      const partner = voice.pitchSource ?? voice.pitchFollower;
      this.removeVoice(stealIdx);
      if (partner) this.removeVoice(this.voices.indexOf(partner));
    }
  }

  updateVoiceFilter(voice, ch, modEnvVal, modLfoVal) {
    if (voice.source === "psg") {
      voice.filterActive = false;
      return;
    }

    // SF2 側に CC74 / CC71 の専用モジュレーターがある場合は二重適用を避けてそちらを優先する
    const cc74OffsetCents = voice.hasCc74Mod ? 0 : ((ch.cc[74] - 64) / 64) * 3600;
    const cc71OffsetDb = voice.hasCc71Mod ? 0 : ((ch.cc[71] - 64) / 64) * 12;
    const softCutoffOffset = ch.softPedal ? -600 : 0;

    const fcCents = Math.max(
      1500,
      Math.min(
        13500,
        voice.baseFilterFcCents +
          voice.dynFilterFcCents +
          modEnvVal * (voice.modEnvToFilterFcCents + voice.dynModEnvToFc) +
          modLfoVal * (voice.modLfoToFilterFcCents + voice.dynModLfoToFc) +
          cc74OffsetCents +
          softCutoffOffset,
      ),
    );
    const qDb = Math.max(0, Math.min(96, voice.baseFilterQDb + voice.dynFilterQDb + cc71OffsetDb));

    if (fcCents >= 13400 && qDb <= 0.1) {
      voice.filterActive = false;
      return;
    }

    voice.filterActive = true;
    if (
      Math.abs(fcCents - voice.lastFilterFcCents) < 2 &&
      Math.abs(qDb - voice.lastFilterQDb) < 0.05
    ) {
      return;
    }

    voice.lastFilterFcCents = fcCents;
    voice.lastFilterQDb = qDb;

    const fcHz = Math.max(20, Math.min(this.sampleRate * 0.44, centsToHertz(fcCents)));
    const qLin = Math.max(0.707, Math.pow(10, (qDb - 3.01) / 20));
    const w0 = (TWO_PI * fcHz) / this.sampleRate;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * qLin);
    const a0 = 1 + alpha;

    const gainComp = 1 / Math.sqrt(Math.max(1, qLin * 0.707));
    voice.b0 = (((1 - cosW0) * 0.5) / a0) * gainComp;
    voice.b1 = ((1 - cosW0) / a0) * gainComp;
    voice.b2 = voice.b0;
    voice.a1 = (-2 * cosW0) / a0;
    voice.a2 = (1 - alpha) / a0;
  }

  dispatchThrough(time) {
    while (
      this.eventCursor < this.timeline.length &&
      this.timeline[this.eventCursor].time <= time
    ) {
      this.dispatchTimelineEvent(this.timeline[this.eventCursor++]);
    }
  }

  dispatchTimelineEvent(ev) {
    switch (ev.type) {
      case "noteOn":
        this.noteOn(ev.channel, ev.pitch, ev.velocity, ev.voices, ev.noteId);
        break;
      case "noteOff":
        this.noteOff(ev.channel, ev.pitch, ev.noteId);
        break;
      case "cc":
        this.controlChange(ev.channel, ev.controller, ev.value);
        break;
      case "pitchBend":
        this.pitchBend(ev.channel, ev.value);
        break;
      case "channelPressure":
        this.channelPressure(ev.channel, ev.value);
        break;
      default:
        break;
    }
  }

  // 4 点 Catmull-Rom 3 次補間 (FluidSynth 既定の 4 点 3 次補間相当)
  sampleCubic(v, shouldLoop) {
    const data = v.sampleData;
    const idx0 = Math.floor(v.pos);
    const t = v.pos - idx0;

    // 初回はループ直前のアタック、折り返し後だけループ末尾を補間の左隣に使う。
    const prev =
      shouldLoop && v.hasLooped && idx0 === v.loopStart
        ? v.loopEnd - 1
        : Math.max(idx0 - 1, v.start);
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

  advanceModEnv(v, dtBlock) {
    v.modTimer += dtBlock;
    if (v.modStage === "delay") {
      v.modVal = 0;
      if (v.modTimer >= v.modDelaySec) {
        v.modStage = "attack";
        v.modTimer = 0;
      }
    } else if (v.modStage === "attack") {
      v.modVal = Math.min(1, v.modTimer / v.modAttackSec);
      if (v.modTimer >= v.modAttackSec) {
        v.modVal = 1;
        v.modStage = v.modHoldSec > 0 ? "hold" : "decay";
        v.modTimer = 0;
      }
    } else if (v.modStage === "hold") {
      v.modVal = 1;
      if (v.modTimer >= v.modHoldSec) {
        v.modStage = "decay";
        v.modTimer = 0;
      }
    } else if (v.modStage === "decay") {
      v.modVal -= dtBlock / v.modDecaySec;
      if (v.modVal <= v.modSustainLevel) {
        v.modVal = v.modSustainLevel;
        v.modStage = "sustain";
      }
    } else if (v.modStage === "sustain") {
      v.modVal = v.modSustainLevel;
    } else if (v.modStage === "release") {
      v.modVal = Math.max(0, v.modVal - dtBlock / v.modReleaseSec);
    }
    return v.modVal;
  }

  render(leftOut, rightOut) {
    const frames = leftOut.length;
    leftOut.fill(0);
    rightOut.fill(0);

    const dt = 1 / this.sampleRate;
    const smoothCoeff = 1 - Math.exp(-BLOCK_SIZE / (this.sampleRate * 0.005));

    for (let blockStart = 0; blockStart < frames; blockStart += BLOCK_SIZE) {
      const blockEnd = Math.min(frames, blockStart + BLOCK_SIZE);
      const blockLen = blockEnd - blockStart;
      const dtBlock = blockLen * dt;

      // 1. ブロック単位 (64 サンプル) で動的モジュレーター・三角波 LFO・ModEnv・ポルタメント・フィルタを更新
      for (let i = this.voices.length - 1; i >= 0; i--) {
        const v = this.voices[i];
        const ch = this.channels[v.channel];

        this.evaluateVoiceDynamicModulators(v, ch);
        v.dynGainSmooth += (v.targetDynGain - v.dynGainSmooth) * smoothCoeff;
        v.panSmooth += (v.targetPan - v.panSmooth) * smoothCoeff;
        v.pitchSmoothCents += (v.targetPitchCents - v.pitchSmoothCents) * smoothCoeff;

        if (v.portaCents !== 0 && v.portaTimeSec > 0) {
          v.portaCents *= Math.exp(-dtBlock / v.portaTimeSec);
          if (Math.abs(v.portaCents) < 0.5) v.portaCents = 0;
        }

        const modEnvVal = this.advanceModEnv(v, dtBlock);
        const vibVal = advanceTriangleLfo(v.vibLfo, dtBlock);
        const modLfoVal = advanceTriangleLfo(v.modLfo, dtBlock);

        const vibDepth = v.vibToPitchCents + v.dynVibToPitch;
        const modLfoPitch = v.modLfoToPitchCents + v.dynModLfoToPitch;
        const modLfoVol = v.modLfoToVolumeCb + v.dynModLfoToVol;
        const modEnvPitch = v.modEnvToPitchCents + v.dynModEnvToPitch;

        v.blockPitchModCents =
          v.pitchSmoothCents +
          v.portaCents +
          vibVal * vibDepth +
          modEnvVal * modEnvPitch +
          modLfoVal * modLfoPitch;
        this.updateSampleStep(v);
        v.blockModLfoVolCb = modLfoVal * -modLfoVol;

        this.updateVoiceFilter(v, ch, modEnvVal, modLfoVal);
      }

      // 2. サンプル単位の合成と Freeverb / 3 ボイスコーラスセンド
      for (let f = blockStart; f < blockEnd; f++) {
        if (this.playing) this.dispatchThrough(this.currentTime);

        let dryL = 0;
        let dryR = 0;
        let revSend = 0;
        let choSendL = 0;
        let choSendR = 0;

        for (let i = this.voices.length - 1; i >= 0; i--) {
          const v = this.voices[i];

          if (v.releasePending && this.renderedFrames >= v.earliestRelease) this.enterRelease(v);
          v.volTimer += dt;
          let envGain = 0;
          if (v.volStage === "delay") {
            v.volVal = 0;
            envGain = 0;
            if (v.volTimer >= v.volDelaySec) {
              v.volStage = "attack";
              v.volTimer = 0;
            }
          } else if (v.volStage === "attack") {
            v.volVal = Math.min(1, v.volTimer / v.volAttackSec);
            envGain = v.volVal * cbToGain(v.blockModLfoVolCb);
            if (v.volTimer >= v.volAttackSec) {
              v.volVal = 1;
              v.volStage = v.volHoldSec > 0 ? "hold" : "decay";
              v.volTimer = 0;
            }
          } else if (v.volStage === "hold") {
            v.volVal = 1;
            envGain = cbToGain(v.blockModLfoVolCb);
            if (v.volTimer >= v.volHoldSec) {
              v.volStage = "decay";
              v.volTimer = 0;
            }
          } else if (v.volStage === "decay") {
            v.volVal -= dt / v.volDecaySec;
            if (v.volVal <= v.volSustainLevel) {
              v.volVal = v.volSustainLevel;
              v.volStage = "sustain";
            }
            envGain = cbToGain(FLUID_PEAK_ATTENUATION * (1 - v.volVal) + v.blockModLfoVolCb);
          } else if (v.volStage === "sustain") {
            v.volVal = v.volSustainLevel;
            envGain = cbToGain(FLUID_PEAK_ATTENUATION * (1 - v.volVal) + v.blockModLfoVolCb);
            if (envGain <= SILENCE_THRESHOLD) {
              this.removeVoice(i);
              continue;
            }
          } else if (v.volStage === "release") {
            v.volVal -= dt / v.volReleaseSec;
            if (v.volVal <= 0) {
              this.removeVoice(i);
              continue;
            }
            envGain = cbToGain(FLUID_PEAK_ATTENUATION * (1 - v.volVal) + v.blockModLfoVolCb);
            if (envGain <= SILENCE_THRESHOLD) {
              this.removeVoice(i);
              continue;
            }
          }

          v.volAmp = envGain;
          const totalPitchOffset = v.blockPitchModCents;

          let sample = 0;
          if (v.source === "psg") {
            const totalCents =
              (v.keynum - 69) * v.scaleTuning +
              v.coarseTune * 100 +
              v.fineTuneCents +
              totalPitchOffset;
            const freq = 440 * Math.pow(2, totalCents / 1200);
            const phaseInc = Math.min(0.45, freq / this.sampleRate);
            v.phase += phaseInc;
            if (v.phase >= 1) {
              v.phase -= Math.floor(v.phase);
              if (v.waveform === "noise") {
                const bit = (v.lfsr ^ (v.lfsr >>> 1)) & 1;
                v.lfsr = (v.lfsr >>> 1) | (bit << 14);
              }
            }

            if (v.waveform === "triangle") {
              sample = (v.phase < 0.5 ? v.phase * 4 - 1 : 3 - v.phase * 4) * 0.6;
            } else if (v.waveform === "noise") {
              sample = v.lfsr & 1 ? 0.45 : -0.45;
            } else {
              const duty =
                v.waveform === "pulse25" ? 0.25 : v.waveform === "pulse125" ? 0.125 : 0.5;
              let raw = v.phase < duty ? 1 : -1;
              raw += polyBlep(v.phase, phaseInc);
              const shifted = v.phase - duty;
              raw -= polyBlep(shifted < 0 ? shifted + 1 : shifted, phaseInc);
              sample = raw * 0.5;
            }
          } else {
            if (v.pos >= v.end) {
              this.removeVoice(i);
              continue;
            }
            const shouldLoop =
              v.sampleMode === "loop-continuous" ||
              (v.sampleMode === "loop-until-release" && !v.released);
            sample = this.sampleCubic(v, shouldLoop);

            const step = v.step;
            if (!Number.isFinite(step) || step <= 0) {
              this.removeVoice(i);
              continue;
            }
            v.pos += step;

            if (shouldLoop && v.loopEnd > v.loopStart && v.pos >= v.loopEnd) {
              v.hasLooped = true;
              const loopLen = v.loopEnd - v.loopStart;
              v.pos = v.loopStart + ((v.pos - v.loopStart) % loopLen);
            } else if (v.pos >= v.end) {
              // 最後の標本はこのフレームでミックスしてから終了する。
              this.removeVoice(i);
            }
          }

          if (v.filterActive) {
            // Direct Form I は ModEnv / CC による急激なカットオフ変化でも状態爆発が起きにくい
            const out = v.b0 * sample + v.b1 * v.fx1 + v.b2 * v.fx2 - v.a1 * v.fy1 - v.a2 * v.fy2;
            v.fx2 = v.fx1;
            v.fx1 = sample;
            v.fy2 = v.fy1;
            v.fy1 = out;
            sample = out;
          }

          const totalGain = v.baseGain * envGain * v.dynGainSmooth;
          const pan = constantPowerPan(v.panSmooth);
          const sL = sample * totalGain * pan.left;
          const sR = sample * totalGain * pan.right;

          dryL += sL;
          dryR += sR;

          if (v.effReverbSend > 0) {
            revSend += (sL + sR) * 0.5 * v.effReverbSend;
          }
          if (v.effChorusSend > 0) {
            choSendL += sL * v.effChorusSend;
            choSendR += sR * v.effChorusSend;
          }
        }

        this.reverb.processSample(revSend, this.fxTmp);
        this.chorus.processSample(choSendL, choSendR, this.fxChorusTmp);

        const mixL = dryL + this.fxTmp[0] + this.fxChorusTmp[0];
        const mixR = dryR + this.fxTmp[1] + this.fxChorusTmp[1];

        leftOut[f] = softLimit(mixL * this.masterGain);
        rightOut[f] = softLimit(mixR * this.masterGain);
        this.renderedFrames++;

        if (this.playing) {
          // 秒をサンプルごとに加算すると端数が累積し、終端やループが1フレームずれる。
          this.currentTime =
            this.startTime + (++this.elapsedFrames * this.tempoScale) / this.sampleRate;
          const excess = this.currentTime - this.durationSeconds;
          if (excess >= -Number.EPSILON * Math.max(1, this.durationSeconds) * 4) {
            // 終端tickの離鍵や制御も処理してから、次のサンプルでループする。
            this.dispatchThrough(this.durationSeconds);
            if (this.loop) {
              this.seek(0);
              this.resetClock(Math.max(0, excess) % this.durationSeconds);
            } else {
              this.resetClock(this.durationSeconds);
              this.playing = false;
              this.ended = true;
              this.releaseAllVoices(true);
            }
          }
        }
      }
    }
  }
}

if (typeof AudioWorkletProcessor === "function" && typeof registerProcessor === "function") {
  class ChipTubeSynthProcessor extends AudioWorkletProcessor {
    constructor(options) {
      super();
      this.engine = new SynthEngine(sampleRate, options?.processorOptions ?? {});
      this.samplesSinceReport = 0;
      this.reportIntervalSamples = Math.max(128, Math.floor(sampleRate / 30));

      this.port.onmessage = (event) => {
        const msg = event.data;
        if (!msg || typeof msg.type !== "string") return;

        switch (msg.type) {
          case "loadSampleBank":
            this.engine.registerSampleBank(msg.bankKey, msg.sampleData);
            break;
          case "clearSampleBanks":
            this.engine.clearSampleBanks();
            break;
          case "loadTimeline":
            this.engine.loadTimeline(msg.events, msg.durationSeconds);
            this.postStatus();
            break;
          case "play":
            this.engine.play();
            this.postStatus();
            break;
          case "pause":
            this.engine.pause();
            this.postStatus();
            break;
          case "seek":
            this.engine.seek(msg.time);
            this.postStatus();
            break;
          case "setLoop":
            this.engine.setLoop(msg.loop);
            break;
          case "setTempoScale":
            this.engine.setTempoScale(msg.tempoScale);
            break;
          case "setMasterGain":
            this.engine.setMasterGain(msg.gain);
            break;
          case "setChannelMuted":
            this.engine.setChannelMuted(msg.channel, msg.muted);
            break;
          case "noteOn":
            this.engine.noteOn(msg.channel, msg.pitch, msg.velocity, msg.voices);
            break;
          case "noteOff":
            this.engine.noteOff(msg.channel, msg.pitch);
            break;
          case "cc":
            this.engine.controlChange(msg.channel, msg.controller, msg.value);
            break;
          case "pitchBend":
            this.engine.pitchBend(msg.channel, msg.value);
            break;
          case "channelPressure":
            this.engine.channelPressure(msg.channel, msg.value);
            break;
          case "panic":
            this.engine.stopAllImmediate();
            this.engine.resetControllers();
            this.postStatus();
            break;
          default:
            break;
        }
      };
    }

    postStatus() {
      this.port.postMessage({
        type: "status",
        currentTime: this.engine.currentTime,
        durationSeconds: this.engine.durationSeconds,
        playing: this.engine.playing,
        ended: this.engine.ended,
        activeVoices: this.engine.voices.length,
      });
    }

    process(_inputs, outputs) {
      const output = outputs[0];
      if (!output || output.length === 0) return true;
      const left = output[0];
      const right = output[1] ?? left;

      const wasPlaying = this.engine.playing;
      this.engine.render(left, right);

      this.samplesSinceReport += left.length;
      if (
        this.samplesSinceReport >= this.reportIntervalSamples ||
        (wasPlaying && !this.engine.playing)
      ) {
        this.samplesSinceReport = 0;
        this.postStatus();
      }
      return true;
    }
  }

  registerProcessor("chiptube-synth", ChipTubeSynthProcessor);
}
