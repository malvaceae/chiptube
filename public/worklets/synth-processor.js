// SoundFont 2 サンプラー (FluidSynth 挙動リファレンス準拠) + PSG チップチューン波形 +
// Freeverb リバーブ / ステレオコーラス + タイムライン再生を担う AudioWorklet コア。
// 外部依存ゼロの ES モジュールとして記述し、ブラウザの AudioWorklet と Node.js ユニットテストの両方で同一実装を使う。

const TWO_PI = Math.PI * 2;
const DEFAULT_MAX_VOICES = 64;
const BLOCK_SIZE = 64; // FluidSynth FLUID_BUFSIZE = 64 に合わせた制御更新ブロックサイズ
const FLUID_PEAK_ATTENUATION = 960; // FluidSynth 96 dB (960 cB)
const FLUID_ATTEN_FACTOR = 0.4;
const KILL_RELEASE_SECONDS = 0.005;
const SILENCE_THRESHOLD = 1e-4;
const DEFAULT_PITCH_BEND_SEMITONES = 2;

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

// SF2 §9.6 / FluidSynth fluid_concave: リニアゲインでは (v / 127)^2
function concaveGain(value) {
  const clamped = Math.max(0, Math.min(127, value));
  if (clamped === 0) return 0;
  const n = clamped / 127;
  return n * n;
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

// Jezar Freeverb 構成 (8 並列ローパスコム + 4 直列オールパス × ステレオ)
const COMB_TUNING_44K = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASS_TUNING_44K = [556, 441, 341, 225];
const STEREO_SPREAD_44K = 23;

class FreeverbUnit {
  constructor(sampleRate) {
    const scale = Math.max(0.5, sampleRate / 44100);
    const spread = Math.max(1, Math.round(STEREO_SPREAD_44K * scale));

    this.roomFeedback = 0.78;
    this.damp1 = 0.35;
    this.damp2 = 1 - this.damp1;
    this.wetGain = 0.24;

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
    const input = inMono * 0.015;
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

    outPair[0] = outL * this.wetGain;
    outPair[1] = outR * this.wetGain;
  }
}

// ステレオ 2 相 LFO 変調コーラスユニット
class StereoChorusUnit {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    const maxSamples = Math.max(256, Math.ceil(sampleRate * 0.04));
    this.bufL = new Float32Array(maxSamples);
    this.bufR = new Float32Array(maxSamples);
    this.writeIdx = 0;
    this.phase = 0;
    this.lfoInc = (TWO_PI * 0.45) / sampleRate;
    this.baseDelay = sampleRate * 0.012;
    this.depthSamples = sampleRate * 0.0022;
    this.wetGain = 0.35;
  }

  clear() {
    this.bufL.fill(0);
    this.bufR.fill(0);
    this.writeIdx = 0;
    this.phase = 0;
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

    const lfoL = Math.sin(this.phase);
    const lfoR = Math.cos(this.phase); // 90 度位相差で自然なステレオ広がり
    this.phase += this.lfoInc;
    if (this.phase >= TWO_PI) this.phase -= TWO_PI;

    const yL = this.readInterpolated(this.bufL, this.baseDelay + lfoL * this.depthSamples);
    const yR = this.readInterpolated(this.bufR, this.baseDelay + lfoR * this.depthSamples);

    if (++this.writeIdx >= this.bufL.length) this.writeIdx = 0;

    outPair[0] = yL * this.wetGain;
    outPair[1] = yR * this.wetGain;
  }
}

function createChannelState() {
  const initialGain = concaveGain(100) * concaveGain(127);
  return {
    volume: 100,
    expression: 127,
    pan: 64,
    modulation: 0,
    channelPressure: 0,
    reverb: 40, // GM / FluidSynth 標準の軽い初期リバーブセンド
    chorus: 0,
    filterCutoffCc: 64, // CC74 (64 = 0 オフセット)
    filterResonanceCc: 64, // CC71 (64 = 0 オフセット)
    sustain: false,
    sostenuto: false,
    softPedal: false,
    pitchBend: 0, // -8192..8191
    pitchBendRangeSemitones: DEFAULT_PITCH_BEND_SEMITONES,
    rpnMsb: 127,
    rpnLsb: 127,
    muted: false,
    // クリックノイズを防ぐための平滑化済みチャンネル値
    gainSmooth: initialGain,
    panSmooth: 0,
    bendSmooth: 0,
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
    this.currentTime = 0;
    this.ended = false;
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
    this.timeline = Array.isArray(events) ? events : [];
    this.durationSeconds = Math.max(0, durationSeconds ?? 0);
    this.currentTime = 0;
    this.eventCursor = 0;
    this.ended = false;
  }

  play() {
    if (this.ended && this.durationSeconds > 0) {
      this.seek(0);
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
    this.currentTime = clamped;
    this.ended = false;

    // シーク位置以前の CC / PitchBend / ChannelPressure のみ再適用してチャンネル状態を復元する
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
    this.snapChannelSmoothing();
    this.eventCursor = idx;
  }

  snapChannelSmoothing() {
    for (const ch of this.channels) {
      ch.gainSmooth =
        concaveGain(ch.volume) * concaveGain(ch.expression) * (ch.softPedal ? 0.7 : 1);
      ch.panSmooth = ((ch.pan - 64) / 64) * 0.5;
      ch.bendSmooth = (ch.pitchBend / 8192) * ch.pitchBendRangeSemitones * 100;
    }
  }

  setLoop(enabled) {
    this.loop = Boolean(enabled);
  }

  setTempoScale(scale) {
    if (Number.isFinite(scale) && scale > 0) {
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

  releaseAllVoices() {
    for (const v of this.voices) {
      v.sustained = false;
      v.sostenuto = false;
      this.enterRelease(v);
    }
  }

  noteOn(channel, pitch, velocity, voiceSpecs) {
    const chIndex = channel & 0x0f;
    const ch = this.channels[chIndex];
    if (!ch || ch.muted || velocity <= 0) return;

    for (const spec of voiceSpecs) {
      if (spec.exclusiveClass > 0) {
        for (const existing of this.voices) {
          if (existing.channel === chIndex && existing.exclusiveClass === spec.exclusiveClass) {
            this.killVoice(existing);
          }
        }
      }

      let sampleData = null;
      if (spec.source !== "psg") {
        sampleData = this.sampleBanks.get(spec.bankKey) ?? null;
        if (!sampleData || spec.end <= spec.start || spec.end > sampleData.length) {
          continue;
        }
      }

      if (this.voices.length >= this.maxVoices) {
        this.stealVoice();
      }

      const effectiveVelocity = spec.velocity ?? velocity;
      // FluidSynth fluid_voice.c 準拠:
      // ジェネレーター initialAttenuation には 0.4 倍補正、モジュレーター由来減衰にはそのまま cB 減衰を適用する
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

      // volEnvSustainLevel: 0..1 (FluidSynth エンベロープ空間)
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

      const voice = {
        age: this.nextVoiceAge++,
        channel: chIndex,
        midiPitch: pitch,
        source: spec.source ?? "sample",
        waveform: spec.waveform ?? "pulse50",
        sampleData,
        sampleRate: spec.sampleRate ?? this.sampleRate,
        pos: spec.start ?? 0,
        start: spec.start ?? 0,
        end: spec.end ?? 0,
        loopStart: spec.loopStart ?? 0,
        loopEnd: spec.loopEnd ?? 0,
        sampleMode: spec.sampleMode ?? "no-loop",
        phase: 0,
        lfsr: 0x7fff,
        keynum: spec.keynum ?? pitch,
        rootKey: spec.rootKey ?? 60,
        scaleTuning: spec.scaleTuning ?? 100,
        coarseTune: spec.coarseTune ?? 0,
        fineTuneCents: spec.fineTuneCents ?? 0,
        baseGain,
        voicePan: spec.pan ?? 0,
        reverbSend: Math.max(0, Math.min(1, spec.reverbSend ?? 0)),
        chorusSend: Math.max(0, Math.min(1, spec.chorusSend ?? 0)),
        exclusiveClass: spec.exclusiveClass ?? 0,
        sustained: false,
        sostenuto: false,
        released: false,

        // Volume DAHDSR (FluidSynth 準拠: Attack はリニア、Decay/Release は 960 cB 対数減衰)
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

        // Modulation DAHDSR (0..1 リニア)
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

        // Vibrato LFO
        vibAge: 0,
        vibDelaySec: Math.max(0, spec.vibLfoDelay ?? 0),
        vibFreqHz: Math.max(0.1, spec.vibLfoFreqHz ?? 5.0),
        vibToPitchCents: spec.vibLfoToPitchCents ?? 0,

        // Modulation LFO
        modLfoAge: 0,
        modLfoDelaySec: Math.max(0, spec.modLfoDelay ?? 0),
        modLfoFreqHz: Math.max(0.1, spec.modLfoFreqHz ?? 5.0),
        modLfoToPitchCents: spec.modLfoToPitchCents ?? 0,
        modLfoToFilterFcCents: spec.modLfoToFilterFcCents ?? 0,
        modLfoToVolumeCb: spec.modLfoToVolumeCb ?? 0,
        blockPitchModCents: 0,
        blockModLfoVolCb: 0,

        // 2-pole ローパスフィルタ (FluidSynth fluid_iir_filter.c 準拠、ブロック更新)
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
        z1: 0,
        z2: 0,
      };

      if (voice.volDelaySec <= 0) {
        voice.volStage = "attack";
      }
      if (voice.modDelaySec <= 0) {
        voice.modStage = "attack";
      }

      this.updateVoiceFilter(voice, ch, 0, 0);
      this.voices.push(voice);
    }
  }

  noteOff(channel, pitch) {
    const chIndex = channel & 0x0f;
    const ch = this.channels[chIndex];
    if (!ch) return;

    for (const v of this.voices) {
      if (v.channel === chIndex && v.midiPitch === pitch && !v.released) {
        if (v.sostenuto) {
          v.sustained = true;
        } else if (ch.sustain) {
          v.sustained = true;
        } else {
          this.enterRelease(v);
        }
      }
    }
  }

  controlChange(channel, controller, value) {
    const chIndex = channel & 0x0f;
    const ch = this.channels[chIndex];
    if (!ch) return;
    const v = value & 0x7f;

    switch (controller) {
      case 1:
        ch.modulation = v;
        break;
      case 6:
        // RPN 0,0 = Pitch Bend Sensitivity (半音単位)
        if (ch.rpnMsb === 0 && ch.rpnLsb === 0) {
          ch.pitchBendRangeSemitones = Math.max(0, Math.min(24, v));
        }
        break;
      case 7:
        ch.volume = v;
        break;
      case 10:
        ch.pan = v;
        break;
      case 11:
        ch.expression = v;
        break;
      case 64: {
        const nextSustain = v >= 64;
        if (ch.sustain && !nextSustain) {
          for (const voice of this.voices) {
            if (voice.channel === chIndex && voice.sustained && !voice.sostenuto) {
              voice.sustained = false;
              this.enterRelease(voice);
            }
          }
        }
        ch.sustain = nextSustain;
        break;
      }
      case 66: {
        // Sostenuto Pedal: 踏まれた瞬間に鳴っていたボイスのみ保持
        const nextSost = v >= 64;
        if (!ch.sostenuto && nextSost) {
          for (const voice of this.voices) {
            if (voice.channel === chIndex && !voice.released) {
              voice.sostenuto = true;
            }
          }
        } else if (ch.sostenuto && !nextSost) {
          for (const voice of this.voices) {
            if (voice.channel === chIndex && voice.sostenuto) {
              voice.sostenuto = false;
              if (voice.sustained && !ch.sustain) {
                voice.sustained = false;
                this.enterRelease(voice);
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
      case 71:
        ch.filterResonanceCc = v;
        break;
      case 74:
        ch.filterCutoffCc = v;
        break;
      case 91:
        ch.reverb = v;
        break;
      case 93:
        ch.chorus = v;
        break;
      case 100:
        ch.rpnLsb = v;
        break;
      case 101:
        ch.rpnMsb = v;
        break;
      case 120:
        for (let i = this.voices.length - 1; i >= 0; i--) {
          if (this.voices[i].channel === chIndex) {
            this.voices.splice(i, 1);
          }
        }
        break;
      case 121: {
        const muted = ch.muted;
        this.channels[chIndex] = createChannelState();
        this.channels[chIndex].muted = muted;
        break;
      }
      case 123:
        for (const voice of this.voices) {
          if (voice.channel === chIndex) {
            voice.sustained = false;
            voice.sostenuto = false;
            this.enterRelease(voice);
          }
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
    if (voice.released) return;
    // FluidSynth fluid_rvoice.c 準拠:
    // Attack 中の線形振幅値から Release 用の対数エンベロープ空間 (0..1) へ連続変換し、音飛びを防ぐ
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
      this.voices.splice(stealIdx, 1);
    }
  }

  /**
   * FluidSynth fluid_iir_filter.c 準拠の 2-pole ローパスフィルタ係数更新:
   * q_dB=0 が Butterworth (Q=0.707) となるよう q_dB から 3.01 dB を引いて線形 Q へ変換する。
   */
  updateVoiceFilter(voice, ch, modEnvVal, modLfoVal) {
    if (voice.source === "psg") {
      voice.filterActive = false;
      return;
    }

    const cc74OffsetCents = ((ch.filterCutoffCc - 64) / 64) * 3600;
    const cc71OffsetDb = ((ch.filterResonanceCc - 64) / 64) * 12;
    const softCutoffOffset = ch.softPedal ? -600 : 0;

    const fcCents = Math.max(
      1500,
      Math.min(
        13500,
        voice.baseFilterFcCents +
          modEnvVal * voice.modEnvToFilterFcCents +
          modLfoVal * voice.modLfoToFilterFcCents +
          cc74OffsetCents +
          softCutoffOffset,
      ),
    );
    const qDb = Math.max(0, Math.min(96, voice.baseFilterQDb + cc71OffsetDb));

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

    // 共振ピークによる過度なゲイン上昇を抑えるため Q に応じて穏やかに補正する
    const gainComp = 1 / Math.sqrt(Math.max(1, qLin * 0.707));
    voice.b0 = (((1 - cosW0) * 0.5) / a0) * gainComp;
    voice.b1 = ((1 - cosW0) / a0) * gainComp;
    voice.b2 = voice.b0;
    voice.a1 = (-2 * cosW0) / a0;
    voice.a2 = (1 - alpha) / a0;
  }

  dispatchTimelineEvent(ev) {
    switch (ev.type) {
      case "noteOn":
        this.noteOn(ev.channel, ev.pitch, ev.velocity, ev.voices);
        break;
      case "noteOff":
        this.noteOff(ev.channel, ev.pitch);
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

  // 4 点 Catmull-Rom 3 次補間 (ループ境界の折り返しも考慮)
  sampleCubic(v, shouldLoop) {
    const data = v.sampleData;
    const idx0 = Math.floor(v.pos);
    const t = v.pos - idx0;

    const hasLoop = shouldLoop && v.loopEnd > v.loopStart;
    const wrapIdx = (idx) => {
      if (hasLoop) {
        if (idx >= v.loopEnd)
          return v.loopStart + ((idx - v.loopStart) % (v.loopEnd - v.loopStart));
        if (idx < v.loopStart && idx0 >= v.loopStart) {
          return v.loopEnd - 1;
        }
      }
      if (idx < v.start) return v.start;
      if (idx >= v.end) return v.end - 1;
      return idx;
    };

    const y0 = data[wrapIdx(idx0 - 1)];
    const y1 = data[wrapIdx(idx0)];
    const y2 = data[wrapIdx(idx0 + 1)];
    const y3 = data[wrapIdx(idx0 + 2)];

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
    const songDt = dt * this.tempoScale;
    const smoothCoeff = 1 - Math.exp(-BLOCK_SIZE / (this.sampleRate * 0.005));

    for (let blockStart = 0; blockStart < frames; blockStart += BLOCK_SIZE) {
      const blockEnd = Math.min(frames, blockStart + BLOCK_SIZE);
      const blockLen = blockEnd - blockStart;
      const dtBlock = blockLen * dt;

      // 1. ブロック先頭でチャンネルの平滑化パラメータを更新
      for (let c = 0; c < 16; c++) {
        const ch = this.channels[c];
        const targetGain =
          concaveGain(ch.volume) * concaveGain(ch.expression) * (ch.softPedal ? 0.7 : 1);
        const targetPan = ((ch.pan - 64) / 64) * 0.5;
        const targetBend = (ch.pitchBend / 8192) * ch.pitchBendRangeSemitones * 100;

        ch.gainSmooth += (targetGain - ch.gainSmooth) * smoothCoeff;
        ch.panSmooth += (targetPan - ch.panSmooth) * smoothCoeff;
        ch.bendSmooth += (targetBend - ch.bendSmooth) * smoothCoeff;
      }

      // 2. ブロック単位で ModEnv / ModLfo / VibLfo / 動的フィルタ係数を更新
      for (let i = this.voices.length - 1; i >= 0; i--) {
        const v = this.voices[i];
        const ch = this.channels[v.channel];

        const modEnvVal = this.advanceModEnv(v, dtBlock);

        v.vibAge += dtBlock;
        const vibDepth =
          v.vibToPitchCents + (ch.modulation / 127) * 50 + (ch.channelPressure / 127) * 50;
        const vibVal =
          vibDepth !== 0 && v.vibAge >= v.vibDelaySec
            ? Math.sin(TWO_PI * v.vibFreqHz * (v.vibAge - v.vibDelaySec))
            : 0;

        v.modLfoAge += dtBlock;
        const hasModLfo =
          v.modLfoToPitchCents !== 0 || v.modLfoToFilterFcCents !== 0 || v.modLfoToVolumeCb !== 0;
        const modLfoVal =
          hasModLfo && v.modLfoAge >= v.modLfoDelaySec
            ? Math.sin(TWO_PI * v.modLfoFreqHz * (v.modLfoAge - v.modLfoDelaySec))
            : 0;

        v.blockPitchModCents =
          vibVal * vibDepth + modEnvVal * v.modEnvToPitchCents + modLfoVal * v.modLfoToPitchCents;
        v.blockModLfoVolCb = modLfoVal * -v.modLfoToVolumeCb;

        this.updateVoiceFilter(v, ch, modEnvVal, modLfoVal);
      }

      // 3. サンプル単位のイベントディスパッチ・オシレーター/サンプラー合成・エフェクトセンド
      for (let f = blockStart; f < blockEnd; f++) {
        if (this.playing) {
          while (
            this.eventCursor < this.timeline.length &&
            this.timeline[this.eventCursor].time <= this.currentTime
          ) {
            this.dispatchTimelineEvent(this.timeline[this.eventCursor]);
            this.eventCursor++;
          }

          this.currentTime += songDt;

          if (this.durationSeconds > 0 && this.currentTime >= this.durationSeconds) {
            if (this.loop) {
              this.seek(0);
              this.playing = true;
            } else {
              this.currentTime = this.durationSeconds;
              this.playing = false;
              this.ended = true;
              this.releaseAllVoices();
            }
          }
        }

        let dryL = 0;
        let dryR = 0;
        let revSend = 0;
        let choSendL = 0;
        let choSendR = 0;

        for (let i = this.voices.length - 1; i >= 0; i--) {
          const v = this.voices[i];
          const ch = this.channels[v.channel];

          // Volume DAHDSR 更新 (FluidSynth 準拠)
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
            envGain = v.volVal * cbToGain(v.blockModLfoVolCb ?? 0);
            if (v.volTimer >= v.volAttackSec) {
              v.volVal = 1;
              v.volStage = v.volHoldSec > 0 ? "hold" : "decay";
              v.volTimer = 0;
            }
          } else if (v.volStage === "hold") {
            v.volVal = 1;
            envGain = cbToGain(v.blockModLfoVolCb ?? 0);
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
            envGain = cbToGain(FLUID_PEAK_ATTENUATION * (1 - v.volVal) + (v.blockModLfoVolCb ?? 0));
          } else if (v.volStage === "sustain") {
            v.volVal = v.volSustainLevel;
            envGain = cbToGain(FLUID_PEAK_ATTENUATION * (1 - v.volVal) + (v.blockModLfoVolCb ?? 0));
            if (envGain <= SILENCE_THRESHOLD) {
              this.voices.splice(i, 1);
              continue;
            }
          } else if (v.volStage === "release") {
            v.volVal -= dt / v.volReleaseSec;
            if (v.volVal <= 0) {
              this.voices.splice(i, 1);
              continue;
            }
            envGain = cbToGain(FLUID_PEAK_ATTENUATION * (1 - v.volVal) + (v.blockModLfoVolCb ?? 0));
            if (envGain <= SILENCE_THRESHOLD) {
              this.voices.splice(i, 1);
              continue;
            }
          }

          v.volAmp = envGain;
          const totalPitchOffset = ch.bendSmooth + (v.blockPitchModCents ?? 0);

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
              this.voices.splice(i, 1);
              continue;
            }
            const shouldLoop =
              v.sampleMode === "loop-continuous" ||
              (v.sampleMode === "loop-until-release" && !v.released);
            sample = this.sampleCubic(v, shouldLoop);

            const totalCents =
              (v.keynum - v.rootKey) * v.scaleTuning +
              v.coarseTune * 100 +
              v.fineTuneCents +
              totalPitchOffset;
            const step = (v.sampleRate / this.sampleRate) * Math.pow(2, totalCents / 1200);
            v.pos += step;

            if (shouldLoop && v.loopEnd > v.loopStart && v.pos >= v.loopEnd) {
              const loopLen = v.loopEnd - v.loopStart;
              v.pos = v.loopStart + ((v.pos - v.loopStart) % loopLen);
            } else if (v.pos >= v.end) {
              this.voices.splice(i, 1);
              continue;
            }
          }

          // 2-pole ローパスフィルタ適用
          if (v.filterActive) {
            const out = v.b0 * sample + v.z1;
            v.z1 = v.b1 * sample - v.a1 * out + v.z2;
            v.z2 = v.b2 * sample - v.a2 * out;
            sample = out;
          }

          const totalGain = v.baseGain * envGain * ch.gainSmooth;
          const pan = constantPowerPan(v.voicePan + ch.panSmooth);
          const sL = sample * totalGain * pan.left;
          const sR = sample * totalGain * pan.right;

          dryL += sL;
          dryR += sR;

          // SF2 §8.4.8 / §8.4.9: ボイスセンド量 + チャンネル CC91/CC93 (20% スケール)
          const rSend = Math.min(1, v.reverbSend + (ch.reverb / 127) * 0.2);
          if (rSend > 0) {
            revSend += (sL + sR) * 0.5 * rSend;
          }
          const cSend = Math.min(1, v.chorusSend + (ch.chorus / 127) * 0.2);
          if (cSend > 0) {
            choSendL += sL * cSend;
            choSendR += sR * cSend;
          }
        }

        this.reverb.processSample(revSend, this.fxTmp);
        this.chorus.processSample(choSendL, choSendR, this.fxChorusTmp);

        const mixL = dryL + this.fxTmp[0] + this.fxChorusTmp[0];
        const mixR = dryR + this.fxTmp[1] + this.fxChorusTmp[1];

        leftOut[f] = softLimit(mixL * this.masterGain);
        rightOut[f] = softLimit(mixR * this.masterGain);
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
