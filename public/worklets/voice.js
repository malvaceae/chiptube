// @ts-check
import { portamentoMilliseconds } from "./midi-channel.js";
import { keyOffset, tuningOffset } from "./midi-tuning.js";
import { psgStep } from "./psg-oscillator.js";
import { LowPass } from "./sf2-filter.js";
import { DEFAULT_DYNAMIC_MODULATORS, Sf2Generator as G } from "./sf2-modulation.js";
import {
  BLOCK_SIZE,
  playbackRateForVoice,
  sampleRootFrequency,
  velocityToGain,
} from "./sf2-parameters.js";
import { sampleMode } from "./sf2-sample.js";
import { VoiceMix } from "./stereo-mixer.js";
import { Envelope, TriangleLfo } from "./voice-envelope.js";

/** @typedef {import("./midi-channel.js").Channel} Channel */
/** @typedef {import("./midi-ports.js").MidiPorts} MidiPorts */
/** @typedef {import("./channel-mode.js").HeldKey} HeldKey */
/** @typedef {import("../../lib/audio/protocol").WorkletVoiceSpec} VoiceSpec */
/** @typedef {import("./voice-modulation.js").VoiceModulation} VoiceModulation */

const MUTE_FADE_SECONDS = 0.005;
// 短い打楽器音がエンベロープの遅延中に消えないよう、FluidSynthのsynth.min-note-lengthに合わせる。
const SF2_MIN_NOTE_SECONDS = 0.01;
const PSG_MIN_NOTE_SECONDS = 0.005;
export const SEEK_MIN_NOTE_SECONDS = Math.max(SF2_MIN_NOTE_SECONDS, PSG_MIN_NOTE_SECONDS);

export class Voice {
  /** @type {Voice | null} */
  pitchSource = null;
  /** @type {Voice | null} */
  pitchFollower = null;
  /** @type {Channel | null} */
  controllers = null;
  /** @type {Channel | null} */
  tailChannel = null;
  revision = -1;
  timingRevision = 0;
  keyTuning = 0;
  rootTuning = 0;
  portaCents = 0;
  portaStep = 0;
  portaInitial = false;
  legatoSource = false;
  releasePending = false;
  exclusiveRelease = false;
  sustained = false;
  sostenuto = false;
  released = false;
  endFrame = Infinity;
  hasLooped = false;
  phase = 0;
  step = 0;
  noiseIndex = 0;

  volume = new Envelope("volume");
  modulation = new Envelope("modulation");
  volAmp = 0;
  modEnvToPitchCents = 0;
  modEnvToFilterFcCents = 0;
  vibLfo = new TriangleLfo();
  vibToPitchCents = 0;
  modLfo = new TriangleLfo();
  modLfoToPitchCents = 0;
  modLfoToFilterFcCents = 0;
  modLfoToVolumeCb = 0;
  targetDynGain = 1;
  mix = new VoiceMix();
  gain = 0;
  gainStep = 0;
  fadeFactor = 1;
  targetGain = 0;
  targetPitchCents = 0;
  effReverbSend = 0;
  effChorusSend = 0;
  dynFilterFcCents = 0;
  dynFilterQDb = 0;
  modEnvValue = 0;

  /**
   * @param {number} channel
   * @param {HeldKey} key
   * @param {VoiceSpec} spec
   * @param {Float32Array | null} sampleData
   * @param {Float64Array} cutoffTable
   * @param {number} rate
   * @param {number} frame
   */
  constructor(channel, key, spec, sampleData, cutoffTable, rate, frame) {
    const sf = spec.source === "sample" ? spec : null;
    this.channel = channel;
    this.rhythm = key.isDrum;
    this.noteId = key.noteId;
    this.midiPitch = key.pitch;
    this.velocity = spec.velocity ?? key.velocity;
    this.keynum = spec.keynum ?? key.pitch;
    this.spec = spec;
    this.source = spec.source;
    this.waveform = spec.source === "psg" ? spec.waveform : "pulse50";
    this.sampleData = sampleData;
    this.bankKey = sf?.bankKey;
    this.presetId = sf?.presetId;
    this.outputSampleRate = rate;
    this.sampleRate = sf?.sampleRate ?? rate;
    this.pos = this.start = sf?.start ?? 0;
    this.end = sf?.end ?? 0;
    this.loopStart = sf?.loopStart ?? 0;
    this.loopEnd = sf?.loopEnd ?? 0;
    this.sampleMode = sf ? sampleMode(sf) : "no-loop";
    this.rootKey = sf?.rootKey ?? 60;
    this.scaleTuning = sf?.scaleTuning ?? 100;
    this.coarseTune = sf?.coarseTune ?? 0;
    this.fineTuneCents = sf?.fineTuneCents ?? 0;
    this.sampleRootHz = sf ? sampleRootFrequency(sf, rate) : 0;
    this.dynamicModulators = sf ? sf.dynamicModulators : DEFAULT_DYNAMIC_MODULATORS;
    this.hasTimingMods = this.dynamicModulators.some(
      (m) => m.destOper >= G.DelayModLfo && m.destOper <= G.KeynumToVolEnvDecay,
    );
    // NRPNで一時的に無音になった声は保持し、音色本来の減衰が終わった声は解放する。
    this.canChangeSustain =
      sf !== null &&
      (sf.timingGenerators[G.SustainVolEnv - G.DelayModLfo] < 1000 ||
        this.dynamicModulators.some((m) => m.destOper === G.SustainVolEnv));
    this.baseGain = sf ? 1 : velocityToGain(this.velocity);
    this.targetPan = spec.pan ?? 0;
    this.exclusiveClass = sf?.exclusiveClass ?? 0;
    this.filter = sf ? new LowPass(cutoffTable) : null;
    this.startFrame = this.nextControlFrame = frame;
    this.earliestRelease =
      frame +
      (sf
        ? Math.floor(rate * SF2_MIN_NOTE_SECONDS)
        : key.noteId === undefined
          ? 0
          : Math.round(rate * PSG_MIN_NOTE_SECONDS));
    if (spec.source === "psg") this.setTiming(spec);
  }

  /** @param {Partial<ReturnType<typeof import("./sf2-parameters.js").resolveVoiceTiming>>} timing */
  setTiming(timing) {
    this.volume.delay = timing.volEnvDelay ?? 0;
    this.volume.attack = timing.volEnvAttack ?? 0.001;
    this.volume.hold = timing.volEnvHold ?? 0;
    this.volume.decay = timing.volEnvDecay ?? 0.001;
    this.volume.sustain = timing.volEnvSustainLevel ?? 1;
    this.volume.release = timing.volEnvRelease ?? 0.05;
    this.modulation.delay = timing.modEnvDelay ?? 0;
    this.modulation.attack = timing.modEnvAttack ?? 0.001;
    this.modulation.hold = timing.modEnvHold ?? 0;
    this.modulation.decay = timing.modEnvDecay ?? 0.001;
    this.modulation.sustain = timing.modEnvSustain ?? 0;
    this.modulation.release = timing.modEnvRelease ?? 0.05;
    this.vibLfo.delaySec = timing.vibLfoDelay ?? 0;
    this.vibLfo.freqHz = timing.vibLfoFreqHz ?? 5;
    this.modLfo.delaySec = timing.modLfoDelay ?? 0;
    this.modLfo.freqHz = timing.modLfoFreqHz ?? 5;
  }

  /** @param {import("./midi-tuning.js").Program | undefined} program */
  captureTuning(program) {
    // 非リアルタイム調律が発音中の声へ漏れないように、発音・再調律の時点で値を確定する。
    this.keyTuning = keyOffset(program, this.keynum);
    this.rootTuning = keyOffset(program, this.rootKey);
    if (this.pitchSource && !this.pitchSource.pitchFollower)
      this.pitchSource.captureTuning(program);
  }

  /** @param {Channel} ch @param {HeldKey} key @param {VoiceSpec} spec @param {number} from @param {MidiPorts} ports @param {VoiceModulation} modulation */
  retrigger(ch, key, spec, from, ports, modulation) {
    const { pitch, velocity, noteId } = key;
    this.rhythm = key.isDrum;
    const previousGain = this.baseGain * this.targetDynGain;
    this.legatoSource = false;
    this.noteId = noteId;
    this.midiPitch = pitch;
    this.keynum = spec.keynum ?? pitch;
    this.velocity = spec.velocity ?? velocity;
    this.spec = spec;
    this.captureTuning(ports.tuningProgram(this.channel, ch));
    this.controllers = null;
    if (spec.source === "psg") {
      this.baseGain = velocityToGain(this.velocity);
      this.setTiming(spec);
    } else {
      this.dynamicModulators = spec.dynamicModulators;
      this.coarseTune = spec.coarseTune;
      this.fineTuneCents = spec.fineTuneCents;
    }
    modulation.apply(this, ch);
    this.volume.retrigger(previousGain, this.baseGain * this.targetDynGain);
    this.modulation.retrigger();
    this.setPortamento(ch, from, ports);
  }

  /** @param {Channel} ch @param {number} from @param {MidiPorts} ports */
  setPortamento(ch, from, ports) {
    const distance = from >= 0 ? from - this.keynum : 0;
    const ms = portamentoMilliseconds(
      ch,
      Boolean(ports.portamentoLsbSeen[this.channel >>> 4]),
      distance,
    );
    const blocks = Math.round(
      Math.fround(Math.fround(this.outputSampleRate * Math.fround(0.001)) * ms) / BLOCK_SIZE,
    );
    if (!blocks || !this.scaleTuning) return;
    // グライドが終わる前のレガートでは次の区間に残っている差も引き継ぐ。
    if (!this.portaInitial && this.portaCents !== 0) this.stepPortamento();
    const source = keyOffset(ports.tuningProgram(this.channel, ch), from);
    const delta =
      tuningOffset(source, this.rootTuning, ch.partScale, this.rootKey, this.scaleTuning, from) -
      tuningOffset(
        this.keyTuning,
        this.rootTuning,
        ch.partScale,
        this.rootKey,
        this.scaleTuning,
        this.keynum,
      );
    this.portaCents = Math.fround(
      this.portaCents + Math.fround(distance * this.scaleTuning + delta),
    );
    this.portaStep = Math.fround(this.portaCents / blocks);
    this.portaInitial = true;
  }

  stepPortamento() {
    const next = Math.fround(this.portaCents - this.portaStep);
    this.portaCents = next * this.portaStep > 0 ? next : 0;
  }

  enterRelease() {
    this.releasePending = false;
    if (this.released) return;
    this.released = true;
    this.volume.startRelease();
    this.modulation.startRelease();
    if (this.pitchSource && !this.pitchSource.pitchFollower && !this.pitchSource.released) {
      this.pitchSource.modulation.startRelease();
    }
  }

  /** @param {number} frame */
  mute(frame) {
    this.sustained = false;
    this.sostenuto = false;
    this.enterRelease();
    this.fadeOut(frame, Math.max(1, Math.floor(this.outputSampleRate * MUTE_FADE_SECONDS)));
  }

  /** @param {number} frame @param {number} frames */
  fadeOut(frame, frames) {
    // 8kHzでは最後の64標本が5msを超える。ミュートと自然終了の早い方を守る。
    const endFrame = frame + frames;
    if (this.endFrame <= endFrame) return;
    this.endFrame = endFrame;
    // LFOで最大96dB増幅された声も、エフェクトに送る前に−100dB以下まで減衰させる。
    this.gainStep = 0;
    this.fadeFactor = (1e-5 / Math.max(1, this.gain)) ** (1 / frames);
  }

  updateSampleStep() {
    if (this.pitchSource) return;
    const mod = this.modLfo.val * this.modLfoToPitchCents;
    const vib = this.vibLfo.val * this.vibToPitchCents;
    const env = Math.fround(this.modEnvValue) * this.modEnvToPitchCents;
    if (this.source === "psg") {
      const cents =
        (this.keynum - 69) * this.scaleTuning +
        this.coarseTune * 100 +
        this.fineTuneCents +
        this.targetPitchCents +
        this.portaCents +
        vib +
        env +
        mod;
      this.step = psgStep(cents, this.outputSampleRate);
      return;
    }
    this.step = playbackRateForVoice(this, this.sampleRootHz, mod, vib, env);
    if (this.pitchFollower) {
      this.pitchFollower.step = this.step * (this.pitchFollower.sampleRate / this.sampleRate);
    }
  }

  /** @param {number} frame @param {boolean} interpolate */
  updateFilter(frame, interpolate) {
    if (!this.filter || this.spec.source !== "sample") return;
    this.filter.set(
      (this.spec.initialFilterFcCents ?? 13500) + this.dynFilterFcCents,
      Math.fround(this.modEnvValue * this.modEnvToFilterFcCents) +
        Math.fround(this.modLfo.val * this.modLfoToFilterFcCents),
      (this.spec.initialFilterQDb ?? 0) + this.dynFilterQDb,
      interpolate && this.startFrame !== frame ? BLOCK_SIZE : 0,
    );
  }

  /** @param {number} ageFrames */
  advanceModulation(ageFrames) {
    this.modulation.advance(this.outputSampleRate / BLOCK_SIZE);
    this.modEnvValue = this.modulation.modulationValue();
    this.vibLfo.advance(ageFrames, this.outputSampleRate, BLOCK_SIZE / this.outputSampleRate);
    this.modLfo.advance(ageFrames, this.outputSampleRate, BLOCK_SIZE / this.outputSampleRate);
    if (this.pitchSource) return;
    // 最初の区間では開始鍵を使う。以後はFluidSynthと同じく単精度の差分を積み上げる。
    if (this.portaInitial) this.portaInitial = false;
    else if (this.portaCents !== 0) this.stepPortamento();
    this.updateSampleStep();
  }

  /** @param {Channel} ch @param {number} frame */
  updateGain(ch, frame) {
    const envelope = this.volume;
    envelope.advance(this.outputSampleRate / BLOCK_SIZE);
    this.volAmp = envelope.volumeGain(-this.modLfo.val * this.modLfoToVolumeCb);
    if (this.endFrame === Infinity) {
      this.gain = this.targetGain;
      // MIDIのマスター音量はチャンネル音量と同じ二乗則で、利用者の出力音量とは独立させる。
      this.targetGain = this.baseGain * this.targetDynGain * this.volAmp * ch.master.volume ** 2;
      this.gainStep = (this.targetGain - this.gain) / BLOCK_SIZE;
      if (
        envelope.value === 0 &&
        (this.released || (envelope.stage === "sustain" && !this.canChangeSustain))
      ) {
        this.fadeOut(frame, this.gain === 0 ? 1 : BLOCK_SIZE);
      }
    }
    if (this.gain !== 0 || this.gainStep !== 0) {
      this.mix.set(this.targetPan, ch, this.effReverbSend, this.effChorusSend, BLOCK_SIZE);
    }
  }
}
