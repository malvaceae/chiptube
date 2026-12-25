// SoundFont 2 サンプラー + PSG チップチューン波形 + タイムライン再生を担う AudioWorklet コア。
// 外部依存ゼロの ES モジュールとして記述し、ブラウザの AudioWorklet と Node.js ユニットテストの両方で同一実装を使う。

const TWO_PI = Math.PI * 2;
const DEFAULT_MAX_VOICES = 64;
const KILL_RELEASE_SECONDS = 0.005;
const SILENCE_THRESHOLD = 1e-4;
const DEFAULT_PITCH_BEND_SEMITONES = 2;

// SF2 §8.1.2 / FluidSynth fluid_act2hz
function centsToHertz(cents) {
  return 8.176 * Math.pow(2, cents / 1200);
}

// FluidSynth FLUID_ATTEN_FACTOR (0.4) 込みの initialAttenuation 変換
function initialAttenuationToGain(centibels) {
  if (centibels <= 0) return 1;
  const effective = centibels * 0.4;
  if (effective >= 1440) return 0;
  return Math.pow(10, -effective / 200);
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

function createChannelState() {
  return {
    volume: 100,
    expression: 127,
    pan: 64,
    modulation: 0,
    sustain: false,
    pitchBend: 0, // -8192..8191
    pitchBendRangeSemitones: DEFAULT_PITCH_BEND_SEMITONES,
    rpnMsb: 127,
    rpnLsb: 127,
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

    // シーク位置以前の CC / PitchBend のみ再適用してチャンネル状態を復元する
    let idx = 0;
    while (idx < this.timeline.length && this.timeline[idx].time < clamped) {
      const ev = this.timeline[idx];
      if (ev.type === "cc") {
        this.controlChange(ev.channel, ev.controller, ev.value);
      } else if (ev.type === "pitchBend") {
        this.pitchBend(ev.channel, ev.value);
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
  }

  releaseAllVoices() {
    for (const v of this.voices) {
      v.sustained = false;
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
      const baseGain =
        concaveGain(effectiveVelocity) * initialAttenuationToGain(spec.initialAttenuationCb ?? 0);

      const useFilter =
        spec.source !== "psg" &&
        typeof spec.initialFilterFcCents === "number" &&
        spec.initialFilterFcCents < 13400;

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
        exclusiveClass: spec.exclusiveClass ?? 0,
        sustained: false,
        released: false,
        // DAHDSR ボリュームエンベロープ
        envStage: "delay",
        envTimer: 0,
        envLevel: 0,
        envReleaseStart: 0,
        delaySec: Math.max(0, spec.volEnvDelay ?? 0),
        attackSec: Math.max(0.001, spec.volEnvAttack ?? 0.001),
        holdSec: Math.max(0, spec.volEnvHold ?? 0),
        decaySec: Math.max(0.001, spec.volEnvDecay ?? 0.001),
        sustainGain: Math.max(0, Math.min(1, spec.volEnvSustainGain ?? 1)),
        releaseSec: Math.max(0.002, spec.volEnvRelease ?? 0.05),
        // ビブラート LFO
        lfoAge: 0,
        vibDelaySec: Math.max(0, spec.vibLfoDelay ?? 0),
        vibFreqHz: Math.max(0.1, spec.vibLfoFreqHz ?? 5.0),
        vibToPitchCents: spec.vibLfoToPitchCents ?? 0,
        // 2-pole ローパスフィルタ (Direct Form II transposed)
        useFilter,
        filterFcHz: useFilter ? centsToHertz(spec.initialFilterFcCents) : 20000,
        filterQDb: spec.initialFilterQDb ?? 0,
        b0: 1,
        b1: 0,
        b2: 0,
        a1: 0,
        a2: 0,
        z1: 0,
        z2: 0,
      };

      if (voice.useFilter) {
        this.computeBiquadLowpass(voice);
      }

      if (voice.delaySec <= 0) {
        voice.envStage = "attack";
      }

      this.voices.push(voice);
    }
  }

  noteOff(channel, pitch) {
    const chIndex = channel & 0x0f;
    const ch = this.channels[chIndex];
    if (!ch) return;

    for (const v of this.voices) {
      if (v.channel === chIndex && v.midiPitch === pitch && !v.released) {
        if (ch.sustain) {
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
            if (voice.channel === chIndex && voice.sustained) {
              voice.sustained = false;
              this.enterRelease(voice);
            }
          }
        }
        ch.sustain = nextSustain;
        break;
      }
      case 100:
        ch.rpnLsb = v;
        break;
      case 101:
        ch.rpnMsb = v;
        break;
      case 120:
        // All Sound Off
        for (let i = this.voices.length - 1; i >= 0; i--) {
          if (this.voices[i].channel === chIndex) {
            this.voices.splice(i, 1);
          }
        }
        break;
      case 121: {
        // Reset All Controllers
        const muted = ch.muted;
        this.channels[chIndex] = createChannelState();
        this.channels[chIndex].muted = muted;
        break;
      }
      case 123:
        // All Notes Off
        for (const voice of this.voices) {
          if (voice.channel === chIndex) {
            voice.sustained = false;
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

  enterRelease(voice) {
    if (voice.released) return;
    voice.released = true;
    voice.envStage = "release";
    voice.envTimer = 0;
    voice.envReleaseStart = voice.envLevel;
  }

  killVoice(voice) {
    voice.sustained = false;
    voice.released = true;
    voice.envStage = "release";
    voice.envTimer = 0;
    voice.envReleaseStart = voice.envLevel;
    voice.releaseSec = Math.min(voice.releaseSec, KILL_RELEASE_SECONDS);
  }

  stealVoice() {
    if (this.voices.length === 0) return;

    // 1. リリース中で最も音量が小さいボイスを優先して奪う
    let stealIdx = -1;
    let lowestReleaseLevel = Infinity;
    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i];
      if (v.released && v.envLevel < lowestReleaseLevel) {
        lowestReleaseLevel = v.envLevel;
        stealIdx = i;
      }
    }

    // 2. すべてアクティブなら最も古いボイスを奪う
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

  computeBiquadLowpass(voice) {
    const fc = Math.max(20, Math.min(this.sampleRate * 0.42, voice.filterFcHz));
    const qLinear = Math.max(0.707, Math.pow(10, voice.filterQDb / 20));
    const w0 = (TWO_PI * fc) / this.sampleRate;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * qLinear);
    const a0 = 1 + alpha;

    voice.b0 = (1 - cosW0) / (2 * a0);
    voice.b1 = (1 - cosW0) / a0;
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
      default:
        break;
    }
  }

  render(leftOut, rightOut) {
    const frames = leftOut.length;
    leftOut.fill(0);
    rightOut.fill(0);

    const dt = 1 / this.sampleRate;
    const songDt = dt * this.tempoScale;

    for (let f = 0; f < frames; f++) {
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

      let mixL = 0;
      let mixR = 0;

      for (let i = this.voices.length - 1; i >= 0; i--) {
        const v = this.voices[i];
        const ch = this.channels[v.channel];

        // 1. DAHDSR エンベロープ更新
        v.envTimer += dt;
        if (v.envStage === "delay") {
          v.envLevel = 0;
          if (v.envTimer >= v.delaySec) {
            v.envStage = "attack";
            v.envTimer = 0;
          }
        } else if (v.envStage === "attack") {
          v.envLevel = Math.min(1, v.envTimer / v.attackSec);
          if (v.envTimer >= v.attackSec) {
            v.envLevel = 1;
            v.envStage = v.holdSec > 0 ? "hold" : "decay";
            v.envTimer = 0;
          }
        } else if (v.envStage === "hold") {
          v.envLevel = 1;
          if (v.envTimer >= v.holdSec) {
            v.envStage = "decay";
            v.envTimer = 0;
          }
        } else if (v.envStage === "decay") {
          const progress = Math.min(1, v.envTimer / v.decaySec);
          v.envLevel = 1 - (1 - v.sustainGain) * progress;
          if (progress >= 1) {
            v.envLevel = v.sustainGain;
            v.envStage = "sustain";
          }
        } else if (v.envStage === "sustain") {
          v.envLevel = v.sustainGain;
          if (v.envLevel <= SILENCE_THRESHOLD) {
            this.voices.splice(i, 1);
            continue;
          }
        } else if (v.envStage === "release") {
          const progress = Math.min(1, v.envTimer / v.releaseSec);
          // 聴感上自然な指数近似カーブで減衰させる
          const curve = (1 - progress) * (1 - progress);
          v.envLevel = v.envReleaseStart * curve;
          if (progress >= 1 || v.envLevel <= SILENCE_THRESHOLD) {
            this.voices.splice(i, 1);
            continue;
          }
        }

        // 2. ピッチベンド + モジュレーション (ビブラート) 計算
        const bendCents = (ch.pitchBend / 8192) * ch.pitchBendRangeSemitones * 100;
        let vibCents = 0;
        v.lfoAge += dt;
        const modWheelCents = (ch.modulation / 127) * 50;
        const totalVibDepth = v.vibToPitchCents + modWheelCents;
        if (totalVibDepth !== 0 && v.lfoAge >= v.vibDelaySec) {
          vibCents = Math.sin(TWO_PI * v.vibFreqHz * (v.lfoAge - v.vibDelaySec)) * totalVibDepth;
        }

        // 3. オシレーター / サンプラー波形生成
        let sample = 0;
        if (v.source === "psg") {
          const totalCents =
            (v.keynum - 69) * v.scaleTuning +
            v.coarseTune * 100 +
            v.fineTuneCents +
            bendCents +
            vibCents;
          const freq = 440 * Math.pow(2, totalCents / 1200);
          v.phase += freq / this.sampleRate;
          if (v.phase >= 1) {
            v.phase -= Math.floor(v.phase);
            if (v.waveform === "noise") {
              // 15-bit NES 風 LFSR ノイズ
              const bit = (v.lfsr ^ (v.lfsr >>> 1)) & 1;
              v.lfsr = (v.lfsr >>> 1) | (bit << 14);
            }
          }
          if (v.waveform === "pulse25") {
            sample = v.phase < 0.25 ? 0.5 : -0.5;
          } else if (v.waveform === "pulse125") {
            sample = v.phase < 0.125 ? 0.5 : -0.5;
          } else if (v.waveform === "triangle") {
            sample = v.phase < 0.5 ? v.phase * 4 - 1 : 3 - v.phase * 4;
            sample *= 0.6;
          } else if (v.waveform === "noise") {
            sample = v.lfsr & 1 ? 0.45 : -0.45;
          } else {
            sample = v.phase < 0.5 ? 0.5 : -0.5;
          }
        } else {
          const idx0 = Math.floor(v.pos);
          if (idx0 >= v.end) {
            this.voices.splice(i, 1);
            continue;
          }
          const frac = v.pos - idx0;
          const s0 = v.sampleData[idx0];
          const shouldLoop =
            v.sampleMode === "loop-continuous" ||
            (v.sampleMode === "loop-until-release" && !v.released);
          const nextIdx =
            idx0 + 1 >= v.loopEnd && shouldLoop && v.loopEnd > v.loopStart
              ? v.loopStart
              : Math.min(v.end - 1, idx0 + 1);
          const s1 = v.sampleData[nextIdx];
          sample = s0 + (s1 - s0) * frac;

          const totalCents =
            (v.keynum - v.rootKey) * v.scaleTuning +
            v.coarseTune * 100 +
            v.fineTuneCents +
            bendCents +
            vibCents;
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

        // 4. ローパスフィルタ適用
        if (v.useFilter) {
          const out = v.b0 * sample + v.z1;
          v.z1 = v.b1 * sample - v.a1 * out + v.z2;
          v.z2 = v.b2 * sample - v.a2 * out;
          sample = out;
        }

        // 5. チャンネルゲイン・パン適用
        const chGain = concaveGain(ch.volume) * concaveGain(ch.expression);
        const totalGain = v.baseGain * v.envLevel * chGain;
        const chPan = ((ch.pan - 64) / 64) * 0.5;
        const pan = constantPowerPan(v.voicePan + chPan);

        mixL += sample * totalGain * pan.left;
        mixR += sample * totalGain * pan.right;
      }

      leftOut[f] = softLimit(mixL * this.masterGain);
      rightOut[f] = softLimit(mixR * this.masterGain);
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
