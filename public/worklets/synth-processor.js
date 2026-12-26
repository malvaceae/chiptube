import { createCutoffTable, LowPass } from "./sf2-filter.js";
import { StereoMixer } from "./stereo-mixer.js";
import {
  createChannelState,
  portamentoMilliseconds,
  resetChannelControllers,
  setController,
} from "./midi-channel.js";
import {
  DEFAULT_DYNAMIC_MODULATORS,
  Sf2Generator as G,
  evaluateModulator,
} from "./sf2-modulation.js";
import {
  centibelsToGain,
  DEFAULT_MAX_VOICES,
  computeConstantPowerPan,
  computePlaybackRate,
  resolveVoiceTiming,
  velocityToGain,
} from "./sf2-parameters.js";
import { Envelope, TriangleLfo } from "./voice-envelope.js";

const BLOCK_SIZE = 64; // FluidSynth FLUID_BUFSIZE = 64
const MUTE_FADE_SECONDS = 0.005;
// 短い打楽器音がエンベロープの遅延中に消えないよう、FluidSynthのsynth.min-note-lengthに合わせる。
const SF2_MIN_NOTE_SECONDS = 0.01;
const PSG_MIN_NOTE_SECONDS = 0.005;

// tick換算とシーク・速度変更を経た時計との浮動小数点の差だけを許容する。
function clockTolerance(seconds) {
  return Number.EPSILON * Math.max(1, seconds) * 4;
}

function setVoiceTiming(v, timing) {
  v.volume.delay = timing.volEnvDelay ?? 0;
  v.volume.attack = timing.volEnvAttack ?? 0.001;
  v.volume.hold = timing.volEnvHold ?? 0;
  v.volume.decay = timing.volEnvDecay ?? 0.001;
  v.volume.sustain = timing.volEnvSustainLevel ?? 1;
  v.volume.release = timing.volEnvRelease ?? 0.05;
  if (v.killFrame !== Infinity) v.volume.release = Math.min(v.volume.release, MUTE_FADE_SECONDS);
  v.modulation.delay = timing.modEnvDelay ?? 0;
  v.modulation.attack = timing.modEnvAttack ?? 0.001;
  v.modulation.hold = timing.modEnvHold ?? 0;
  v.modulation.decay = timing.modEnvDecay ?? 0.001;
  v.modulation.sustain = timing.modEnvSustain ?? 0;
  v.modulation.release = timing.modEnvRelease ?? 0.05;
  v.vibLfo.delaySec = timing.vibLfoDelay ?? 0;
  v.vibLfo.freqHz = timing.vibLfoFreqHz ?? 5;
  v.modLfo.delaySec = timing.modLfoDelay ?? 0;
  v.modLfo.freqHz = timing.modLfoFreqHz ?? 5;
}

function limitDepth(cents) {
  return Math.max(-12000, Math.min(12000, cents));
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

export class SynthEngine {
  constructor(sampleRate, options = {}) {
    this.sampleRate = sampleRate > 0 ? sampleRate : 44100;
    this.maxVoices = Number.isFinite(options.maxVoices)
      ? Math.max(8, Math.min(128, Math.trunc(options.maxVoices)))
      : DEFAULT_MAX_VOICES;
    this.masterGain = options.masterGain ?? 0.65;

    /** @type {Map<string, Float32Array>} */
    this.sampleBanks = new Map();
    /** @type {Array<ReturnType<typeof createChannelState>>} */
    this.channels = Array.from({ length: 16 }, (_, i) => createChannelState(i === 9));
    this.portamentoLsbSeen = false;
    this.voices = [];
    this.linkValues = [];
    this.modOffsets = new Float64Array(G.OverridingRootKey + 1);
    this.pendingVoices = [];
    this.renderedFrames = 0;
    this.nextControlFrame = Infinity;
    this.controlInterval = BLOCK_SIZE / this.sampleRate;
    this.smoothCoeff = 1 - Math.exp(-this.controlInterval / 0.005);

    this.cutoffTable = createCutoffTable(this.sampleRate);
    this.mixer = new StereoMixer(this.sampleRate);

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

  resetClock(time, cycleStartFrame = this.renderedFrames) {
    this.repeatedCycle = false;
    this.startTime = time;
    this.cycleStartFrame = cycleStartFrame;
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
      this.releaseAllVoices(true);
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
    while (
      idx < this.timeline.length &&
      this.timeline[idx].time < clamped - clockTolerance(clamped)
    ) {
      const ev = this.timeline[idx];
      if (ev.type === "noteOn") this.beginKey(this.channels[ev.channel], ev.pitch, ev.noteId);
      else this.dispatchTimelineEvent(ev);
      idx++;
    }
    this.eventCursor = idx;
  }

  setLoop(enabled) {
    this.loop = Boolean(enabled);
    if (!this.loop && this.repeatedCycle && this.renderedFrames <= this.cycleStartFrame) {
      this.resetClock(this.durationSeconds);
      this.ended = true;
      this.playing = false;
    }
  }

  setTempoScale(scale) {
    if (Number.isFinite(scale) && scale > 0) {
      this.startTime = this.currentTime;
      this.elapsedFrames = 0;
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
          this.muteVoice(v);
        }
      }
    }
  }

  resetControllers(retainedChannels = 0) {
    this.portamentoLsbSeen = false;
    for (let i = 0; i < 16; i++) {
      const ch = this.channels[i];
      if (!ch.revision && !(retainedChannels & (1 << i))) {
        ch.lastNotePitch = -1;
        ch.lastNoteId = undefined;
        ch.lastNoteHeld = false;
        continue;
      }
      this.channels[i] = createChannelState(i === 9);
      this.channels[i].muted = ch.muted;
    }
  }

  stopAllImmediate() {
    this.voices.length = 0;
    this.mixer.clear();
  }

  restartLoop(excess) {
    this.releaseAllVoices(true);
    let retained = 0;
    for (const voice of this.voices) {
      if (voice.tailChannel || (!voice.released && !voice.releasePending)) continue;
      // 前周末尾の音量・調律を次周のコントローラーで上書きしない。
      voice.tailChannel = this.channels[voice.channel];
      retained |= 1 << voice.channel;
    }
    this.resetControllers(retained);
    this.eventCursor = 0;
    // 浮動小数点の秒数から標本数を逆算せず、実際の周開始から1制御区間以上空ける。
    const earliest = this.cycleStartFrame + BLOCK_SIZE;
    if (this.durationSeconds < this.controlInterval * this.tempoScale)
      this.resetClock(0, Math.max(this.renderedFrames, earliest));
    else this.resetClock(Math.max(0, excess) % this.durationSeconds);
    this.repeatedCycle = true;
  }

  releaseAllVoices(atEnd = false) {
    for (const v of this.voices) {
      v.sostenuto = false;
      if (atEnd && v.noteId === undefined && !v.sustained) continue;
      v.sustained = false;
      if (atEnd) this.releaseKey(v);
      else this.enterRelease(v);
    }
  }

  evaluateVoiceDynamicModulators(v, ch) {
    const newControllers = v.controllers !== ch;
    if (!newControllers && v.revision === ch.revision) return;
    v.controllers = ch;
    v.revision = ch.revision;
    const spec = v.spec;
    const offsets = this.modOffsets;
    if (v.source === "sample" && ch.generatorOffsets) offsets.set(ch.generatorOffsets);
    else {
      offsets.fill(0);
      if (v.source === "psg") {
        offsets[G.CoarseTune] = ch.rpnCoarseTune;
        offsets[G.FineTune] = ch.rpnFineTuneCents;
      }
    }
    for (const m of v.dynamicModulators) {
      offsets[m.destOper] += evaluateModulator(
        m,
        v.keynum,
        v.velocity,
        v.midiPitch,
        ch,
        this.linkValues,
      );
    }

    if (
      v.source === "sample" &&
      (newControllers || v.hasTimingMods || v.timingRevision !== ch.timingRevision)
    ) {
      v.timingRevision = ch.timingRevision;
      setVoiceTiming(v, resolveVoiceTiming(spec, offsets, v.exclusiveRelease));
    }

    // 逆方向の変調で相殺できるよう、初期値と変調の総和にだけ減衰の下限を適用する。
    v.targetDynGain = centibelsToGain(
      Math.max(0, (spec.attenuationCb ?? 0) + offsets[G.InitialAttenuation]),
    );
    v.targetPan = Math.max(-0.5, Math.min(0.5, (spec.pan ?? 0) + offsets[G.Pan] / 1000));
    v.targetPitchCents = offsets[G.CoarseTune] * 100 + offsets[G.FineTune];
    v.effReverbSend = Math.max(
      0,
      Math.min(1, (spec.reverbSend ?? 0) + offsets[G.ReverbEffectsSend] / 1000),
    );
    v.effChorusSend = Math.max(
      0,
      Math.min(1, (spec.chorusSend ?? 0) + offsets[G.ChorusEffectsSend] / 1000),
    );
    v.dynFilterFcCents = offsets[G.InitialFilterFc];
    v.dynFilterQDb = offsets[G.InitialFilterQ] / 10;
    v.vibToPitchCents = limitDepth((spec.vibLfoToPitchCents ?? 0) + offsets[G.VibLfoToPitch]);
    v.modLfoToPitchCents = limitDepth((spec.modLfoToPitchCents ?? 0) + offsets[G.ModLfoToPitch]);
    v.modLfoToFilterFcCents = limitDepth(
      (spec.modLfoToFilterFcCents ?? 0) + offsets[G.ModLfoToFilterFc],
    );
    v.modLfoToVolumeCb = Math.max(
      -960,
      Math.min(960, (spec.modLfoToVolumeCb ?? 0) + offsets[G.ModLfoToVolume]),
    );
    v.modEnvToPitchCents = limitDepth((spec.modEnvToPitchCents ?? 0) + offsets[G.ModEnvToPitch]);
    v.modEnvToFilterFcCents = limitDepth(
      (spec.modEnvToFilterFcCents ?? 0) + offsets[G.ModEnvToFilterFc],
    );
  }

  beginKey(ch, pitch, noteId) {
    const portaStartKey =
      ch.portamentoFromKey >= 0 ? ch.portamentoFromKey : ch.cc[65] >= 64 ? ch.lastNotePitch : -1;
    if (ch.portamentoFromKey >= 0) {
      ch.portamentoFromKey = -1;
      ch.cc[84] = 0;
      ch.revision++;
    }
    ch.lastNotePitch = pitch;
    ch.lastNoteId = noteId;
    ch.lastNoteHeld = true;
    return portaStartKey;
  }

  noteOn(channel, pitch, velocity, voiceSpecs, noteId) {
    const chIndex = channel & 0x0f;
    const ch = this.channels[chIndex];
    if (!ch) return;
    if (velocity <= 0) return this.noteOff(chIndex, pitch, noteId);
    // CC84は音域外の鍵やミュート中の押鍵でも消費する。
    const portaStartKey = this.beginKey(ch, pitch, noteId);
    // タイムラインと試奏は互いの同鍵を離さず、今回のレイヤーを追加する前に再打鍵を処理する。
    for (const previous of this.voices) {
      if (
        previous.channel === chIndex &&
        previous.midiPitch === pitch &&
        !previous.tailChannel &&
        (previous.noteId === undefined) === (noteId === undefined)
      ) {
        this.keyUp(previous, ch);
      }
    }
    if (ch.muted || !voiceSpecs.length) return;

    // ペアは左右を一度に確保する。ゾーン順や上限によって片側だけが採用されるのを防ぐ。
    const pending = this.pendingVoices;
    for (let i = 0; i < voiceSpecs.length && pending.length < this.maxVoices; i++) {
      const spec = voiceSpecs[i];
      const right = spec.stereoLeft ? voiceSpecs[++i] : undefined;
      if (spec.stereoLeft && (pending.length + 2 > this.maxVoices || !right)) continue;
      const voice = this.createVoice(chIndex, pitch, velocity, spec, noteId, portaStartKey);
      if (!voice) continue;
      if (right === undefined) {
        pending.push(voice);
      } else {
        const partner = this.createVoice(chIndex, pitch, velocity, right, noteId, portaStartKey);
        if (!partner) continue;
        voice.pitchSource = partner;
        partner.pitchFollower = voice;
        voice.step = partner.step * (voice.sampleRate / partner.sampleRate);
        pending.push(voice, partner);
      }
    }
    if (!pending.length) return;

    // 同じNote Onのレイヤーを除外し、すべての排他対象を確定してから発音枠を空ける。
    for (const voice of pending) {
      if (!voice.exclusiveClass) continue;
      for (const existing of this.voices) {
        if (
          existing.channel === chIndex &&
          existing.bankKey === voice.bankKey &&
          existing.presetId === voice.presetId &&
          existing.exclusiveClass === voice.exclusiveClass
        )
          this.releaseExclusive(existing);
      }
    }
    while (this.voices.length + pending.length > this.maxVoices) this.stealVoice();
    this.voices.push(...pending);
    pending.length = 0;
    this.nextControlFrame = this.renderedFrames;
  }

  createVoice(chIndex, pitch, velocity, spec, noteId, portaStartKey) {
    const ch = this.channels[chIndex];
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
        return null;
      }
    }

    const effectiveVelocity = spec.velocity ?? velocity;
    const baseGain = spec.source === "psg" ? velocityToGain(effectiveVelocity) : 1;

    const keynum = spec.keynum ?? pitch;
    const distance = portaStartKey >= 0 ? portaStartKey - keynum : 0;
    const ms = portamentoMilliseconds(ch, this.portamentoLsbSeen, distance);
    const portaBlocks = Math.round((ms * this.sampleRate) / (1000 * BLOCK_SIZE));
    const portaCents =
      portaBlocks && spec.scaleTuning !== 0 ? distance * (spec.scaleTuning ?? 100) : 0;

    const resolvedDynamicMods =
      spec.source === "psg" ? DEFAULT_DYNAMIC_MODULATORS : spec.dynamicModulators;
    const voice = {
      noteId,
      earliestRelease:
        this.renderedFrames +
        (spec.source === "psg"
          ? noteId === undefined
            ? 0
            : Math.round(this.sampleRate * PSG_MIN_NOTE_SECONDS)
          : Math.floor(this.sampleRate * SF2_MIN_NOTE_SECONDS)),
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
      outputSampleRate: this.sampleRate,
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
      pitchCorrection: spec.pitchCorrection ?? 0,
      spec,
      controllers: null,
      tailChannel: null,
      revision: -1,
      hasTimingMods: resolvedDynamicMods.some(
        (m) => m.destOper >= G.DelayModLfo && m.destOper <= G.KeynumToVolEnvDecay,
      ),
      timingRevision: 0,
      // NRPNで一時的に無音になった声は保持し、音色本来の減衰が終わった声は解放する。
      canChangeSustain:
        spec.source === "sample" &&
        (spec.timingGenerators[G.SustainVolEnv - G.DelayModLfo] < 1000 ||
          resolvedDynamicMods.some((m) => m.destOper === G.SustainVolEnv)),
      killFrame: Infinity,
      baseGain,
      exclusiveClass: spec.exclusiveClass ?? 0,
      exclusiveRelease: false,
      dynamicModulators: resolvedDynamicMods,
      sustained: false,
      sostenuto: false,
      released: false,

      portaCents,
      portaBlocks,
      portaStep: portaBlocks ? portaCents / portaBlocks : 0,

      startFrame: this.renderedFrames,
      nextControlFrame: this.renderedFrames,
      volume: new Envelope(),
      modulation: new Envelope(),
      volAmp: 0,
      modEnvToPitchCents: 0,
      modEnvToFilterFcCents: 0,
      vibLfo: new TriangleLfo(),
      vibToPitchCents: 0,
      modLfo: new TriangleLfo(),
      lfoGain: 1,
      lfoGainStep: 0,
      modLfoToPitchCents: 0,
      modLfoToFilterFcCents: 0,
      modLfoToVolumeCb: 0,

      // 動的モジュレーター評価結果と平滑化状態
      targetDynGain: 1,
      dynGainSmooth: 1,
      targetPan: spec.pan ?? 0,
      dryTarget: { left: 0, right: 0 },
      dryPan: NaN,
      balance: -1,
      dryFrames: 0,
      dryStepLeft: 0,
      dryStepRight: 0,
      targetPitchCents: 0,
      effReverbSend: 0,
      effChorusSend: 0,
      dynFilterFcCents: 0,
      dynFilterQDb: 0,
      pitchOffsetCents: 0,

      filter: spec.source === "psg" ? null : new LowPass(this.cutoffTable),
    };

    if (spec.source === "psg") setVoiceTiming(voice, spec);
    this.evaluateVoiceDynamicModulators(voice, ch);

    voice.dynGainSmooth = voice.targetDynGain;
    voice.panGains = { left: 0, right: 0 };
    voice.pitchOffsetCents = voice.targetPitchCents + voice.portaCents;
    this.updateSampleStep(voice);
    this.updateVoiceFilter(voice, 0, 0);
    return voice;
  }

  noteOff(channel, pitch, noteId) {
    const chIndex = channel & 0x0f;
    const ch = this.channels[chIndex];
    if (!ch) return;
    if (ch.lastNotePitch === pitch && ch.lastNoteId === noteId) ch.lastNoteHeld = false;
    if (!ch.lastNoteHeld && ch.cc[65] < 64) ch.lastNotePitch = -1;
    if (noteId === null) return;

    for (const v of this.voices) {
      if (v.channel === chIndex && v.midiPitch === pitch && v.noteId === noteId && !v.released) {
        this.keyUp(v, ch);
      }
    }
  }

  keyUp(voice, ch) {
    if (voice.released || voice.releasePending) return;
    // 停止中の曲からはペダル解除が届かない。再開用の制御状態は保持する。
    const sustain =
      ch.sustain && (!ch.timelineSustain || this.playing || voice.noteId !== undefined);
    if (voice.sostenuto || sustain) voice.sustained = true;
    else this.releaseKey(voice);
  }

  releaseKey(voice) {
    // 離鍵とペダルの判定は元の順序で済ませ、発音が短い場合だけリリースの開始を待つ。
    if (this.renderedFrames < voice.earliestRelease && !voice.released) {
      voice.releasePending = true;
      this.nextControlFrame = Math.min(this.nextControlFrame, voice.earliestRelease);
    } else this.enterRelease(voice);
  }

  controlChange(channel, controller, value, fromTimeline = false) {
    const chIndex = channel & 0x0f;
    const ch = this.channels[chIndex];
    if (!ch) return;
    const ccNum = controller & 0x7f;
    const v = value & 0x7f;
    this.nextControlFrame = this.renderedFrames;
    setController(ch, ccNum, v);
    switch (ccNum) {
      case 37:
        // 自動判定はチャンネルをまたぎ、CC121ではリセットしない。
        this.portamentoLsbSeen = true;
        break;
      case 64: {
        ch.timelineSustain = fromTimeline;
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
        if (v < 64 && !ch.lastNoteHeld) ch.lastNotePitch = -1;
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
      case 84:
        ch.portamentoFromKey = v;
        break;
      case 120:
        ch.lastNoteHeld = false;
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
        this.channels[chIndex] = resetChannelControllers(ch);
        break;
      }
      case 123:
      case 124:
      case 125:
      case 126:
      case 127:
        ch.lastNoteHeld = false;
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
    this.nextControlFrame = this.renderedFrames;
    ch.revision++;
    ch.pitchBend = Math.max(-8192, Math.min(8191, value));
  }

  polyPressure(channel, pitch, value) {
    const ch = this.channels[channel & 15];
    this.nextControlFrame = this.renderedFrames;
    ch.revision++;
    ch.keyPressure[pitch & 127] = Math.max(0, Math.min(127, value));
  }

  channelPressure(channel, value) {
    const ch = this.channels[channel & 0x0f];
    if (!ch) return;
    this.nextControlFrame = this.renderedFrames;
    ch.revision++;
    ch.channelPressure = Math.max(0, Math.min(127, value));
  }

  enterRelease(voice) {
    voice.releasePending = false;
    if (voice.released) return;
    voice.released = true;
    voice.volume.startRelease(true);
    voice.modulation.startRelease(false);
    if (voice.pitchSource && !voice.pitchSource.pitchFollower && !voice.pitchSource.released) {
      voice.pitchSource.modulation.startRelease(false);
    }
  }

  releaseExclusive(voice) {
    if (voice.killFrame !== Infinity) return;
    voice.exclusiveClass = 0;
    voice.exclusiveRelease = true;
    voice.sustained = false;
    voice.sostenuto = false;
    voice.controllers = null;
    this.evaluateVoiceDynamicModulators(voice, voice.tailChannel ?? this.channels[voice.channel]);
    this.releaseKey(voice);
  }

  muteVoice(voice) {
    if (voice.killFrame !== Infinity) return;
    voice.sustained = false;
    voice.sostenuto = false;
    this.enterRelease(voice);
    // リリースの減算に丸め誤差が残っても5ms以内に発音枠を返す。
    voice.killFrame = this.renderedFrames + Math.floor(this.sampleRate * MUTE_FADE_SECONDS);
    voice.volume.release = Math.min(voice.volume.release, MUTE_FADE_SECONDS);
  }

  updateSampleStep(voice) {
    if (voice.source === "psg" || voice.pitchSource) return;
    voice.step = computePlaybackRate(voice);
    if (voice.pitchFollower) {
      voice.pitchFollower.step = voice.step * (voice.pitchFollower.sampleRate / voice.sampleRate);
    }
  }

  removeVoice(index) {
    const v = this.voices[index];
    if (v.pitchSource) v.pitchSource.pitchFollower = null;
    // §7.10で右の音程制御は左右共通。右だけが終了しても左からの参照は残す。
    v.pitchFollower = null;
    this.voices.splice(index, 1);
  }

  voicePriority(voice) {
    if (voice.killFrame !== Infinity || voice.exclusiveRelease) return -Infinity;
    // FluidSynthの既定の優先度。発音直後の無音区間はアタック完了時の音量で比較する。
    const status =
      voice.channel === 9
        ? 4000
        : voice.released || voice.releasePending
          ? -2000
          : voice.sustained
            ? -1000
            : 0;
    const age = Math.max(1, this.renderedFrames - voice.startFrame);
    const starting = voice.volume.stage === "delay" || voice.volume.stage === "attack";
    const gain = voice.baseGain * voice.dynGainSmooth * (starting ? 1 : voice.volAmp);
    const attenuationCb = Math.max(0.1, -200 * Math.log10(gain));
    return status + (1000 * this.sampleRate) / age + 500 / attenuationCb;
  }

  stealVoice() {
    let index = 0;
    let lowest = Infinity;
    for (let i = 0; i < this.voices.length; i++) {
      const voice = this.voices[i];
      if (voice.pitchSource?.pitchFollower) continue;
      // 大きい側を残せるよう、ステレオは優先度の高い側で1組として比較する。
      let priority = this.voicePriority(voice);
      if (voice.pitchFollower)
        priority = Math.max(priority, this.voicePriority(voice.pitchFollower));
      if (priority < lowest) {
        lowest = priority;
        index = i;
      }
    }
    const partner = this.voices[index].pitchFollower;
    this.removeVoice(index);
    if (partner) this.removeVoice(this.voices.indexOf(partner));
  }

  updateVoiceFilter(voice, modEnvVal, modLfoVal) {
    if (!voice.filter) return;
    voice.filter.set(
      (voice.spec.initialFilterFcCents ?? 13500) + voice.dynFilterFcCents,
      modEnvVal * voice.modEnvToFilterFcCents + modLfoVal * voice.modLfoToFilterFcCents,
      (voice.spec.initialFilterQDb ?? 0) + voice.dynFilterQDb,
      voice.startFrame === this.renderedFrames ? 0 : BLOCK_SIZE,
    );
  }

  dispatchThrough(time) {
    const through = time + clockTolerance(time);
    while (
      this.eventCursor < this.timeline.length &&
      this.timeline[this.eventCursor].time <= through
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
        this.controlChange(ev.channel, ev.controller, ev.value, true);
        break;
      case "pitchBend":
        this.pitchBend(ev.channel, ev.value);
        break;
      case "polyPressure":
        this.polyPressure(ev.channel, ev.pitch, ev.value);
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

  advanceModulation(v, age) {
    const dt = this.controlInterval;
    v.modulation.advance(dt);
    v.modEnvValue = v.modulation.modulationValue();
    const vib = v.vibLfo.advance(age, dt);
    const mod = v.modLfo.advance(age, dt);
    if (v.pitchSource) return;
    v.pitchOffsetCents =
      v.targetPitchCents +
      v.portaCents +
      vib * v.vibToPitchCents +
      v.modEnvValue * v.modEnvToPitchCents +
      mod * v.modLfoToPitchCents;
    this.updateSampleStep(v);
    if (v.portaBlocks > 0) {
      v.portaBlocks--;
      v.portaCents = v.portaBlocks ? v.portaBlocks * v.portaStep : 0;
    }
  }

  updateVoices() {
    const smooth = this.smoothCoeff;
    this.nextControlFrame = Infinity;
    // 発音したフレームから64標本ごとに更新する。呼び出し側のバッファ境界には依存しない。
    for (const v of this.voices) {
      const ch = v.tailChannel ?? this.channels[v.channel];
      if (v.releasePending) {
        if (this.renderedFrames >= v.earliestRelease) this.enterRelease(v);
        else this.nextControlFrame = Math.min(this.nextControlFrame, v.earliestRelease);
      }
      this.evaluateVoiceDynamicModulators(v, ch);
      if (v.nextControlFrame === this.renderedFrames) {
        v.nextControlFrame += BLOCK_SIZE;
        v.dynGainSmooth += (v.targetDynGain - v.dynGainSmooth) * smooth;
        if (v.dryPan !== v.targetPan || v.balance !== ch.cc[8]) {
          v.dryPan = v.targetPan;
          v.balance = ch.cc[8];
          computeConstantPowerPan(v.targetPan, v.dryTarget);
          v.dryTarget.left *= ch.balanceLeft;
          v.dryTarget.right *= ch.balanceRight;
          if (v.startFrame === this.renderedFrames) {
            v.panGains.left = v.dryTarget.left;
            v.panGains.right = v.dryTarget.right;
          } else {
            v.dryFrames = BLOCK_SIZE;
            v.dryStepLeft = (v.dryTarget.left - v.panGains.left) / BLOCK_SIZE;
            v.dryStepRight = (v.dryTarget.right - v.panGains.right) / BLOCK_SIZE;
          }
        }

        const age = (this.renderedFrames - v.startFrame) / this.sampleRate;
        this.advanceModulation(v, age);
        const source = v.pitchSource;
        if (source && !source.pitchFollower) {
          this.evaluateVoiceDynamicModulators(source, ch);
          this.advanceModulation(source, age);
          v.step = source.step * (v.sampleRate / source.sampleRate);
        }
        const lfoGain = centibelsToGain(-v.modLfo.val * v.modLfoToVolumeCb);
        v.lfoGainStep = (lfoGain - v.lfoGain) / BLOCK_SIZE;
        this.updateVoiceFilter(v, v.modEnvValue, v.modLfo.val);
      }
      this.nextControlFrame = Math.min(this.nextControlFrame, v.nextControlFrame);
    }
  }

  render(leftOut, rightOut) {
    const dt = 1 / this.sampleRate;
    for (let f = 0; f < leftOut.length; f++) {
      const advancing = this.playing && this.renderedFrames >= this.cycleStartFrame;
      if (advancing) this.dispatchThrough(this.currentTime);
      if (this.renderedFrames === this.nextControlFrame) this.updateVoices();

      for (let i = this.voices.length - 1; i >= 0; i--) {
        const v = this.voices[i];

        const volume = v.volume;
        volume.advance(dt);
        // LFOの谷では再び音量が上がる。エンベロープ自体が終わったときだけボイスを解放する。
        if (
          v.released
            ? volume.value === 0 || this.renderedFrames + 1 >= v.killFrame
            : volume.value === 0 && volume.stage === "sustain" && !v.canChangeSustain
        ) {
          this.removeVoice(i);
          continue;
        }
        v.lfoGain += v.lfoGainStep;
        const envGain = volume.volumeGain(this.controlInterval) * v.lfoGain;
        v.volAmp = envGain;
        const totalPitchOffset = v.pitchOffsetCents;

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
            const duty = v.waveform === "pulse25" ? 0.25 : v.waveform === "pulse125" ? 0.125 : 0.5;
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

        if (v.filter) sample = v.filter.process(sample);

        const mono = sample * v.baseGain * envGain * v.dynGainSmooth;
        if (!Number.isFinite(mono)) {
          if (this.voices[i] === v) this.removeVoice(i);
          continue;
        }
        this.mixer.add(mono, v.panGains, v.effReverbSend, v.effChorusSend);
        if (v.dryFrames > 0) {
          v.panGains.left = v.dryFrames === 1 ? v.dryTarget.left : v.panGains.left + v.dryStepLeft;
          v.panGains.right =
            v.dryFrames === 1 ? v.dryTarget.right : v.panGains.right + v.dryStepRight;
          v.dryFrames--;
        }
      }

      this.mixer.write(this.masterGain, leftOut, rightOut, f);
      this.renderedFrames++;

      if (advancing) {
        // 秒をサンプルごとに加算すると端数が累積し、終端やループが1フレームずれる。
        this.currentTime =
          this.startTime + (++this.elapsedFrames * this.tempoScale) / this.sampleRate;
        const excess = this.currentTime - this.durationSeconds;
        if (excess >= -clockTolerance(this.durationSeconds)) {
          // 終端tickの離鍵や制御も処理してから、次のサンプルでループする。
          this.dispatchThrough(this.durationSeconds);
          if (this.loop) {
            this.restartLoop(excess);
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

if (typeof AudioWorkletProcessor === "function" && typeof registerProcessor === "function") {
  class ChipTubeSynthProcessor extends AudioWorkletProcessor {
    constructor(options) {
      super();
      this.engine = new SynthEngine(sampleRate, options?.processorOptions ?? {});
      this.timelineId = 0;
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
            this.timelineId = msg.timelineId;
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
          case "polyPressure":
            this.engine.polyPressure(msg.channel, msg.pitch, msg.value);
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
        timelineId: this.timelineId,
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
