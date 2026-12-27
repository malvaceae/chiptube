import { MidiSequencer } from "./midi-sequencer.js";
import { changeChannelMode, defaultChannelMode } from "./channel-mode.js";
import { keyOffset, tuningOffset, TuningTable } from "./midi-tuning.js";
import { createCutoffTable, LowPass } from "./sf2-filter.js";
import { StereoMixer, VoiceMix } from "./stereo-mixer.js";
import {
  createChannelState,
  defaultMaster,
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
  BLOCK_SIZE,
  centibelsToGain,
  DEFAULT_MAX_VOICES,
  computePlaybackRate,
  resolveVoiceTiming,
  velocityToGain,
} from "./sf2-parameters.js";
import { Envelope, TriangleLfo } from "./voice-envelope.js";

const SILENT_VOICES = [];
// シーク直前の8制御区間だけは実波形を通してフィルターの履歴を作る。
const FILTER_PREROLL = BLOCK_SIZE * 8;
const MUTE_FADE_SECONDS = 0.005;
// 短い打楽器音がエンベロープの遅延中に消えないよう、FluidSynthのsynth.min-note-lengthに合わせる。
const SF2_MIN_NOTE_SECONDS = 0.01;
const PSG_MIN_NOTE_SECONDS = 0.005;

// AudioWorkletには単調時計を前提にせず、命令数とボイスの制御区間数で処理を分割する。
function spent(budget, cost) {
  budget.left -= cost;
  if (budget.left > 0) return false;
  budget.left = budget.limit;
  return true;
}

function setVoiceTiming(v, timing) {
  v.volume.delay = timing.volEnvDelay ?? 0;
  v.volume.attack = timing.volEnvAttack ?? 0.001;
  v.volume.hold = timing.volEnvHold ?? 0;
  v.volume.decay = timing.volEnvDecay ?? 0.001;
  v.volume.sustain = timing.volEnvSustainLevel ?? 1;
  v.volume.release = timing.volEnvRelease ?? 0.05;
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

function advanceNoise(voice) {
  const bit = (voice.lfsr ^ (voice.lfsr >>> 1)) & 1;
  voice.lfsr = (voice.lfsr >>> 1) | (bit << 14);
}

function looping(voice) {
  return (
    voice.sampleMode === "loop-continuous" ||
    (voice.sampleMode === "loop-until-release" && !voice.released)
  );
}

function advanceSample(v, step, shouldLoop) {
  // 大きなSF2でも格納位置によって位相がずれないよう、小数部を独立して進める。
  const whole = Math.trunc(step);
  v.pos += whole;
  v.phase += step - whole;
  if (v.phase >= 1) {
    v.phase--;
    v.pos++;
  }
  if (shouldLoop && v.loopEnd > v.loopStart && v.pos >= v.loopEnd) {
    v.hasLooped = true;
    const loopLen = v.loopEnd - v.loopStart;
    v.pos = v.loopStart + ((v.pos - v.loopStart) % loopLen);
  }
  return v.pos < v.end;
}

function sameLayer(v, spec) {
  if (!v?.legatoSource || v.source !== spec.source) return false;
  if (spec.source === "psg") return v.waveform === spec.waveform;
  return (
    v.bankKey === spec.bankKey &&
    v.presetId === spec.presetId &&
    v.spec.zoneId === spec.zoneId &&
    v.spec.sampleIndex === spec.sampleIndex
  );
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
    this.channelIndices = this.channels.map((_, i) => i);
    this.portamentoLsbSeen = new Uint8Array(256);
    this.portModes = [];
    this.masters = [];
    this.tunings = [];
    this.channelModes = [];
    this.voices = [];
    this.linkValues = [];
    this.modOffsets = new Float64Array(G.OverridingRootKey + 1);
    this.pendingVoices = [];
    this.renderedFrames = 0;
    this.nextControlFrame = Infinity;
    this.controlInterval = BLOCK_SIZE / this.sampleRate;
    this.blocksPerSecond = this.sampleRate / BLOCK_SIZE;

    this.cutoffTable = createCutoffTable(this.sampleRate);
    this.mixer = new StereoMixer(this.sampleRate);
    this.liveMixer = null;
    this.pausedSong = null;
    this.effectPort = -1;
    this.sequencer = new MidiSequencer(this.sampleRate);
  }

  get currentTime() {
    return this.sequencer.currentTime;
  }

  get durationSeconds() {
    return this.sequencer.durationSeconds;
  }

  get playing() {
    return this.sequencer.playing;
  }

  get ended() {
    return this.sequencer.ended;
  }

  registerSampleBank(bankKey, sampleData) {
    this.sampleBanks.set(bankKey, sampleData);
  }

  loadTimeline(events, durationSeconds, index) {
    this.stopAllImmediate();
    this.resetControllers();
    this.sequencer.load(events, durationSeconds, index);
  }

  play() {
    if (this.ended) this.seek(0);
    if (this.pausedSong) this.resumeSong();
    if (this.durationSeconds === 0) {
      this.dispatchThrough(0);
      this.releaseSongVoices();
      this.sequencer.finish();
      return;
    }
    this.sequencer.playing = true;
  }

  pause() {
    if (this.playing) {
      this.sequencer.playing = false;
      this.suspendSong();
    }
    for (const i of this.channelIndices) {
      const ch = this.channels[i];
      if (this.pausedSong) {
        ch.liveKeys.clear();
        if (ch.lastNoteId === undefined) ch.lastNoteHeld = false;
      } else this.silenceKeys(ch);
    }
    this.voices.length = 0;
    this.nextControlFrame = Infinity;
    if (this.mixer !== this.pausedSong?.mixer) {
      this.mixer.clear();
      this.effectPort = -1;
    }
  }

  suspendSong() {
    this.pausedSong = {
      frame: this.renderedFrames,
      voices: this.voices.filter((v) => v.noteId !== undefined),
      mixer: this.mixer,
      effectPort: this.effectPort,
    };
    this.voices.length = 0;
    this.nextControlFrame = Infinity;
  }

  alignPausedVoices(song) {
    // 試奏中も音声時計は進むため、曲の制御区間と離鍵予定を同じ標本数だけずらす。
    const elapsed = this.renderedFrames - song.frame;
    for (const voice of song.voices) {
      voice.startFrame += elapsed;
      voice.nextControlFrame += elapsed;
      voice.earliestRelease += elapsed;
      voice.endFrame += elapsed;
    }
    song.frame = this.renderedFrames;
  }

  controlledVoices() {
    if (!this.pausedSong?.voices.length) return this.voices;
    this.alignPausedVoices(this.pausedSong);
    return this.voices.concat(this.pausedSong.voices);
  }

  resumeSong() {
    const song = this.pausedSong;
    this.pausedSong = null;
    if (this.mixer !== song.mixer) {
      this.liveMixer = this.mixer;
      this.liveMixer.clear();
      this.mixer = song.mixer;
    }
    this.effectPort = song.effectPort;
    this.alignPausedVoices(song);
    this.voices = song.voices.concat(this.voices);
    while (this.voices.length > this.maxVoices) this.stealVoice();
    this.nextControlFrame = this.renderedFrames;
  }

  seek(timeSeconds) {
    this.beginSeek(timeSeconds, Infinity)?.next();
  }

  beginSeek(timeSeconds, limit) {
    if (!Number.isFinite(timeSeconds)) return;
    const seq = this.sequencer;
    seq.seek(timeSeconds);
    seq.cursor = seq.lowerBound(seq.currentTime);
    return this.restoreNotes({ limit, left: limit });
  }

  *restoreNotes(budget) {
    this.stopAllImmediate();
    this.resetControllers();
    const seq = this.sequencer;
    const end = seq.cursor;
    const start = seq.seekStart(Math.max(SF2_MIN_NOTE_SECONDS, PSG_MIN_NOTE_SECONDS));
    const frame = this.renderedFrames;
    seq.cursor = 0;
    try {
      let event;
      while ((event = seq.takeHistory(start))) {
        this.dispatchTimelineEvent(event, true);
        if (spent(budget, 1)) yield;
      }
      if (start < end) {
        this.renderedFrames = frame - seq.framesBeforePosition(seq.events[start].time);
        this.nextControlFrame = this.renderedFrames;
        while (seq.cursor < end) {
          const next = seq.events[seq.cursor++];
          const at = frame - seq.framesBeforePosition(next.time);
          if (at > this.renderedFrames) yield* this.skipTo(at, frame - FILTER_PREROLL, budget);
          this.dispatchTimelineEvent(next);
          const cost = next.type === "noteOn" ? 32 * (1 + next.voices.length) : 4;
          if (spent(budget, cost + this.voices.length)) yield;
        }
        yield* this.skipTo(frame, frame - FILTER_PREROLL, budget);
      }
      if (!this.playing) this.suspendSong();
    } finally {
      // 別のシークや全音停止が割り込んでも仮の時計や途中の命令位置を残さない。
      this.renderedFrames = frame;
      seq.cursor = end;
    }
  }

  setLoop(enabled) {
    this.sequencer.setLoop(Boolean(enabled));
  }

  setTempoScale(scale) {
    this.sequencer.setTempoScale(scale);
  }

  setMasterGain(gain) {
    if (Number.isFinite(gain)) {
      this.masterGain = Math.max(0, Math.min(1.5, gain));
    }
  }

  channelState(channel) {
    if (!Number.isInteger(channel) || channel < 0 || channel >= 4096) return;
    let state = this.channels[channel];
    if (!state) {
      state = createChannelState(channel % 16 === 9, this.masters[channel >>> 4]);
      this.setInitialBank(state, this.portModes[channel >>> 4]);
      state.mono = this.channelModes[channel >>> 4]?.mono ?? false;
      this.channels[channel] = state;
      this.channelIndices.push(channel);
    }
    return state;
  }

  performanceChannel(channel) {
    const mode = this.channelModes[channel >>> 4];
    if (mode && channel % 16 >= mode.count) return;
    return this.channelState(channel);
  }

  clearKeys(ch) {
    ch.songKeys.clear();
    ch.liveKeys.clear();
    ch.lastNoteHeld = false;
  }

  silenceKeys(ch) {
    // 曲の離鍵で開始鍵が戻っても、消音した音自体は再開しない。
    for (const key of ch.songKeys.notes) key.voices = SILENT_VOICES;
    ch.liveKeys.clear();
    if (ch.lastNoteId === undefined) ch.lastNoteHeld = false;
  }

  changeMode(channel, controller, value) {
    if (channel % 16 !== 0) return;
    const port = channel >>> 4;
    const current = this.channelModes[port] ?? defaultChannelMode;
    const next = changeChannelMode(current, controller, value);
    if (!next) return;
    this.channelModes[port] = next;
    for (let i = channel; i < channel + Math.max(current.count, next.count); i++) {
      const ch = this.channels[i];
      if (!ch) continue;
      this.clearKeys(ch);
      ch.mono = next.mono;
    }
    for (const voice of this.controlledVoices()) {
      // 無効なチャンネルにはペダル解除が届かないため、保持中の音もここで離す。
      if (voice.channel >>> 4 !== port || voice.tailChannel) continue;
      voice.sustained = voice.sostenuto = false;
      this.releaseKey(voice);
    }
  }

  discardPausedChannel(channel) {
    if (this.pausedSong) {
      this.pausedSong.voices = this.pausedSong.voices.filter((v) => v.channel !== channel);
    }
  }

  setChannelMuted(channel, muted) {
    const ch = this.channelState(channel);
    if (!ch) return;
    ch.muted = Boolean(muted);
    if (ch.muted) {
      this.silenceKeys(ch);
      this.discardPausedChannel(channel);
      for (const v of this.voices) {
        if (v.channel === channel) {
          this.muteVoice(v);
        }
      }
    }
  }

  setInitialBank(ch, mode) {
    ch.cc[0] = mode === "gm2" ? (ch.rhythm ? 120 : 121) : mode === "xg" && ch.rhythm ? 127 : 0;
  }

  resetChannel(i, mode) {
    let ch = this.channels[i];
    if (!ch.revision && !ch.retained) {
      ch.lastNotePitch = -1;
      ch.lastNoteId = undefined;
      this.clearKeys(ch);
      ch.mono = false;
    } else {
      const next = createChannelState(i % 16 === 9);
      next.muted = ch.muted;
      ch = this.channels[i] = next;
    }
    ch.master = defaultMaster;
    this.setInitialBank(ch, mode);
  }

  resetControllers() {
    this.portamentoLsbSeen.fill(0);
    this.portModes.length = 0;
    this.masters.length = 0;
    this.tunings.length = 0;
    this.channelModes.length = 0;
    for (const i of this.channelIndices) this.resetChannel(i, undefined);
  }

  applyTuning(port, tuning) {
    if (!Number.isInteger(port) || port < 0 || port > 255) return;
    if (tuning.kind === "part") {
      const ch = this.performanceChannel(port * 16 + tuning.channel);
      if (!ch) return;
      ch.partScale ??= new Int8Array(12);
      ch.partScale.set(tuning.cents, tuning.start);
      ch.revision++;
    } else {
      const table = (this.tunings[port] ??= new TuningTable());
      const program = table.update(tuning);
      for (let i = 0; i < 16; i++) {
        const selected = tuning.kind === "octave" && tuning.channels & (1 << i);
        const channel = port * 16 + i;
        const ch = selected ? this.channelState(channel) : this.channels[channel];
        if (!ch) continue;
        if (selected) ch.tuningProgram = program;
        if (selected || (tuning.realtime && ch.tuningProgram === program)) ch.revision++;
      }
      if (tuning.realtime) {
        for (const v of this.voices) {
          if (v.tailChannel || v.channel >>> 4 !== port) continue;
          const ch = this.channels[v.channel];
          if (ch.tuningProgram === program) this.captureTuning(v, ch);
        }
      }
    }
    this.nextControlFrame = this.renderedFrames;
  }

  tuningProgram(channel, ch) {
    return ch.tuningProgram < 0
      ? undefined
      : this.tunings[channel >>> 4]?.programs.get(ch.tuningProgram);
  }

  captureTuning(v, ch) {
    // 非リアルタイム調律が発音中の声へ漏れないように、発音・再調律の時点で値を確定する。
    const program = this.tuningProgram(v.channel, ch);
    v.keyTuning = keyOffset(program, v.keynum);
    v.rootTuning = keyOffset(program, v.rootKey);
    if (v.pitchSource && !v.pitchSource.pitchFollower) this.captureTuning(v.pitchSource, ch);
  }

  masterControl(port, parameter, value) {
    if (
      !Number.isInteger(port) ||
      port < 0 ||
      port > 255 ||
      !Number.isFinite(value) ||
      !Object.hasOwn(defaultMaster, parameter)
    )
      return;
    const current = this.masters[port] ?? defaultMaster;
    if (current[parameter] === value) return;
    // 同一ポートで共有する。前周のリリース音が参照するオブジェクトは上書きしない。
    const next = { ...current, [parameter]: value };
    this.masters[port] = next;
    for (let i = port * 16; i < port * 16 + 16; i++) {
      const ch = this.channels[i];
      if (ch) {
        ch.master = next;
        ch.revision++;
      }
    }
    this.nextControlFrame = this.renderedFrames;
  }

  systemReset(port, mode) {
    if (!Number.isInteger(port) || port < 0 || port > 255) return;
    // 複数ポートが同じ残響を使った場合は、ほかのポートの余韻を消さない。
    if (this.effectPort === port) {
      this.mixer.clear();
      this.effectPort = -1;
    }
    this.portModes[port] = mode;
    this.masters[port] = undefined;
    this.tunings[port] = undefined;
    this.channelModes[port] = defaultChannelMode;
    this.portamentoLsbSeen[port] = 0;
    for (let i = this.voices.length - 1; i >= 0; i--) {
      if (this.voices[i].channel >>> 4 === port) this.removeVoice(i);
    }
    for (let i = port * 16; i < port * 16 + 16; i++) {
      if (this.channels[i]) this.resetChannel(i, mode);
    }
  }

  stopAllImmediate() {
    this.pausedSong = null;
    this.voices.length = 0;
    this.nextControlFrame = Infinity;
    this.mixer.clear();
    this.effectPort = -1;
  }

  restartLoop(excess) {
    this.releaseSongVoices();
    for (const voice of this.voices) {
      if (voice.tailChannel || (!voice.released && !voice.releasePending)) continue;
      // 前周末尾の音量・調律を次周のコントローラーで上書きしない。
      voice.tailChannel = this.channels[voice.channel];
      voice.tailChannel.retained = true;
    }
    this.resetControllers();
    this.sequencer.restartLoop(excess);
  }

  releaseSongVoices() {
    for (const i of this.channelIndices) this.channels[i].songKeys.clear();
    for (const v of this.voices) {
      v.sostenuto = false;
      if (v.noteId === undefined && !v.sustained) continue;
      v.sustained = false;
      this.releaseKey(v);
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
    // ランダムパンは同じ押鍵の全レイヤーで共有し、シークやループでも位置を再現する。
    const notePan = ch.randomPan
      ? (Math.imul(v.noteId ?? v.midiPitch, 0x9e3779b1) >>> 0) / 4294967296 - 0.5
      : 0;
    v.targetPan = Math.max(
      -0.5,
      Math.min(0.5, (spec.pan ?? 0) + offsets[G.Pan] / 1000 + ch.master.pan + notePan),
    );
    v.targetPitchCents =
      tuningOffset(v.keyTuning, v.rootTuning, ch.partScale, v.rootKey, v.scaleTuning, v.keynum) +
      offsets[G.CoarseTune] * 100 +
      offsets[G.FineTune] +
      ch.master.fineTune +
      (v.rhythm ? 0 : (ch.master.coarseTune + ch.partShift) * 100);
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
    const keys = noteId === undefined ? ch.liveKeys : ch.songKeys;
    if (this.pausedSong && noteId === undefined) {
      const prior =
        ch.mono || ch.cc[68] >= 64 || keys.lastPitch >= 0 ? keys.lastPitch : ch.lastNotePitch;
      keys.lastPitch = pitch;
      return ch.cc[65] >= 64 ? prior : -1;
    }
    const prior = ch.mono || ch.cc[68] >= 64 ? keys.lastPitch : ch.lastNotePitch;
    const portaStartKey =
      ch.portamentoFromKey >= 0 ? ch.portamentoFromKey : ch.cc[65] >= 64 ? prior : -1;
    keys.lastPitch = pitch;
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

  noteOn(channel, pitch, velocity, voiceSpecs, noteId, isDrum) {
    const ch = this.performanceChannel(channel);
    if (!ch) return;
    if (velocity <= 0) return this.noteOff(channel, pitch, noteId);
    const mono = ch.mono || ch.cc[68] >= 64;
    const keys = noteId === undefined ? ch.liveKeys : ch.songKeys;
    if (ch.muted) voiceSpecs = SILENT_VOICES;
    const previous = keys.press(mono, pitch, velocity, voiceSpecs, noteId, isDrum ?? ch.rhythm);
    if (mono && !previous) {
      for (const v of this.voices) {
        if (
          v.channel === channel &&
          !v.tailChannel &&
          v.sustained &&
          (v.noteId === undefined) === (noteId === undefined)
        ) {
          v.sustained = v.sostenuto = false;
          this.releaseKey(v);
        }
      }
    }
    this.playKey(ch, channel, keys.current, previous);
  }

  playKey(ch, channel, key, from) {
    const { pitch, voices: voiceSpecs, noteId } = key;
    // CC84は音域外の鍵やミュート中の押鍵でも消費する。
    const audition = this.pausedSong && noteId === undefined;
    if (audition && this.mixer === this.pausedSong.mixer) {
      // 停止中の試奏だけ別の残響を使い、曲のディレイラインはそのまま保存する。
      this.mixer = this.liveMixer ?? new StereoMixer(this.sampleRate);
      this.liveMixer = null;
      this.effectPort = -1;
    }
    const fromPitch = from?.pitch ?? (audition ? -1 : ch.portamentoFromKey);
    const portaStartKey = this.beginKey(ch, pitch, noteId);
    // 試奏と曲は別々に再打鍵し、CC84は同じ入力元の指定鍵にもレガートを適用する。
    let legato = false;
    for (const v of this.voices) {
      if (
        v.channel !== channel ||
        v.tailChannel ||
        (v.noteId === undefined) !== (noteId === undefined)
      )
        continue;
      if (
        v.midiPitch === fromPitch &&
        (!from || from.noteId === v.noteId) &&
        !v.released &&
        !v.releasePending &&
        !v.sustained &&
        v.endFrame === Infinity
      ) {
        v.legatoSource = true;
        legato = true;
      } else if (v.midiPitch === pitch) this.keyUp(v, ch);
    }

    // ペアは左右を一度に確保する。ゾーン順や上限によって片側だけが採用されるのを防ぐ。
    const pending = this.pendingVoices;
    for (let i = 0; i < voiceSpecs.length && pending.length < this.maxVoices; i++) {
      const spec = voiceSpecs[i];
      const right = spec.stereoLeft ? voiceSpecs[++i] : undefined;
      if (spec.stereoLeft && (pending.length + 2 > this.maxVoices || !right)) continue;
      if (legato) {
        const reused = this.takeLegatoLayer(spec, right);
        if (reused) {
          this.retrigger(reused, ch, key, spec, portaStartKey);
          pending.push(reused);
          if (right) {
            this.retrigger(reused.pitchSource, ch, key, right, portaStartKey);
            pending.push(reused.pitchSource);
          }
          continue;
        }
      }
      const voice = this.createVoice(channel, key, spec, portaStartKey);
      if (!voice) continue;
      if (right === undefined) {
        pending.push(voice);
      } else {
        const partner = this.createVoice(channel, key, right, portaStartKey);
        if (!partner) continue;
        voice.pitchSource = partner;
        partner.pitchFollower = voice;
        voice.step = partner.step * (voice.sampleRate / partner.sampleRate);
        pending.push(voice, partner);
      }
    }
    if (legato) {
      for (const voice of this.voices) {
        if (!voice.legatoSource) continue;
        voice.legatoSource = false;
        voice.sostenuto = false;
        this.releaseKey(voice);
      }
    }
    if (!pending.length) return;

    // 同じNote Onのレイヤーを除外し、すべての排他対象を確定してから発音枠を空ける。
    for (const voice of pending) {
      if (!voice.exclusiveClass) continue;
      for (const existing of this.voices) {
        if (
          existing.channel === channel &&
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

  takeLegatoLayer(spec, right) {
    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i];
      if (!sameLayer(v, spec) || v.pitchFollower || Boolean(v.pitchSource) !== Boolean(right))
        continue;
      // 片側が既に終わった組は両側を新しく鳴らす。左右の音程制御は切り離さない。
      if (right && (this.voices[i + 1] !== v.pitchSource || !sameLayer(v.pitchSource, right)))
        continue;
      this.voices.splice(i, right ? 2 : 1);
      return v;
    }
  }

  retrigger(v, ch, key, spec, portaStartKey) {
    const { pitch, velocity, noteId } = key;
    v.rhythm = key.isDrum;
    const previousGain = v.baseGain * v.targetDynGain;
    v.legatoSource = false;
    v.noteId = noteId;
    v.midiPitch = pitch;
    v.keynum = spec.keynum ?? pitch;
    v.velocity = spec.velocity ?? velocity;
    v.spec = spec;
    this.captureTuning(v, ch);
    v.controllers = null;
    if (v.source === "psg") {
      v.baseGain = velocityToGain(v.velocity);
      setVoiceTiming(v, spec);
    } else {
      v.dynamicModulators = spec.dynamicModulators;
      v.coarseTune = spec.coarseTune;
      v.fineTuneCents = spec.fineTuneCents;
    }
    this.evaluateVoiceDynamicModulators(v, ch);
    v.volume.retrigger(previousGain, v.baseGain * v.targetDynGain);
    v.modulation.retrigger();
    this.setPortamento(v, ch, portaStartKey);
  }

  setPortamento(v, ch, from) {
    const distance = from >= 0 ? from - v.keynum : 0;
    const ms = portamentoMilliseconds(
      ch,
      Boolean(this.portamentoLsbSeen[v.channel >>> 4]),
      distance,
    );
    const blocks = Math.round(
      Math.fround(Math.fround(this.sampleRate * Math.fround(0.001)) * ms) / BLOCK_SIZE,
    );
    if (!blocks || !v.scaleTuning) return;
    // グライドが終わる前のレガートでは次の区間に残っている差も引き継ぐ。
    if (!v.portaInitial && v.portaCents !== 0) this.stepPortamento(v);
    const source = keyOffset(this.tuningProgram(v.channel, ch), from);
    const delta =
      tuningOffset(source, v.rootTuning, ch.partScale, v.rootKey, v.scaleTuning, from) -
      tuningOffset(v.keyTuning, v.rootTuning, ch.partScale, v.rootKey, v.scaleTuning, v.keynum);
    v.portaCents = Math.fround(v.portaCents + Math.fround(distance * v.scaleTuning + delta));
    v.portaStep = Math.fround(v.portaCents / blocks);
    v.portaInitial = true;
  }

  stepPortamento(v) {
    const next = Math.fround(v.portaCents - v.portaStep);
    v.portaCents = next * v.portaStep > 0 ? next : 0;
  }

  createVoice(channel, key, spec, portaStartKey) {
    const { pitch, velocity, noteId } = key;
    const ch = this.channels[channel];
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
      channel,
      rhythm: key.isDrum,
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
      keyTuning: 0,
      rootTuning: 0,
      // NRPNで一時的に無音になった声は保持し、音色本来の減衰が終わった声は解放する。
      canChangeSustain:
        spec.source === "sample" &&
        (spec.timingGenerators[G.SustainVolEnv - G.DelayModLfo] < 1000 ||
          resolvedDynamicMods.some((m) => m.destOper === G.SustainVolEnv)),
      endFrame: Infinity,
      baseGain,
      exclusiveClass: spec.exclusiveClass ?? 0,
      exclusiveRelease: false,
      dynamicModulators: resolvedDynamicMods,
      sustained: false,
      sostenuto: false,
      released: false,

      portaCents: 0,
      portaStep: 0,
      portaInitial: false,
      legatoSource: false,

      startFrame: this.renderedFrames,
      nextControlFrame: this.renderedFrames,
      volume: new Envelope("volume"),
      modulation: new Envelope("modulation"),
      volAmp: 0,
      modEnvToPitchCents: 0,
      modEnvToFilterFcCents: 0,
      vibLfo: new TriangleLfo(),
      vibToPitchCents: 0,
      modLfo: new TriangleLfo(),
      modLfoToPitchCents: 0,
      modLfoToFilterFcCents: 0,
      modLfoToVolumeCb: 0,

      targetDynGain: 1,
      targetPan: spec.pan ?? 0,
      mix: new VoiceMix(),
      gain: 0,
      gainStep: 0,
      fadeFactor: 1,
      targetGain: 0,
      targetPitchCents: 0,
      effReverbSend: 0,
      effChorusSend: 0,
      dynFilterFcCents: 0,
      dynFilterQDb: 0,
      modEnvValue: 0,

      filter: spec.source === "psg" ? null : new LowPass(this.cutoffTable),
    };

    this.captureTuning(voice, ch);
    this.setPortamento(voice, ch, portaStartKey);
    if (spec.source === "psg") setVoiceTiming(voice, spec);
    this.evaluateVoiceDynamicModulators(voice, ch);

    this.updateSampleStep(voice);
    this.updateVoiceFilter(voice, 0, 0);
    return voice;
  }

  noteOff(channel, pitch, noteId) {
    const ch = this.performanceChannel(channel);
    if (!ch) return;
    if (!this.pausedSong || noteId !== undefined) {
      if (ch.lastNotePitch === pitch && ch.lastNoteId === noteId) ch.lastNoteHeld = false;
      if (!ch.lastNoteHeld && ch.cc[65] < 64) ch.lastNotePitch = -1;
    }
    if (noteId === null) return;
    const keys = noteId === undefined ? ch.liveKeys : ch.songKeys;
    const previous = keys.release(pitch, noteId);
    if (!keys.current && ch.cc[65] < 64) keys.lastPitch = -1;
    if (previous && (ch.mono || ch.cc[68] >= 64)) {
      this.playKey(ch, channel, previous, { pitch, noteId });
      return;
    }

    for (const v of this.voices) {
      if (v.channel === channel && v.midiPitch === pitch && v.noteId === noteId && !v.released) {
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
    const ch = this.performanceChannel(channel);
    if (!ch) return;
    const ccNum = controller & 0x7f;
    const v = value & 0x7f;
    this.nextControlFrame = this.renderedFrames;
    if (ccNum >= 124) return this.changeMode(channel, ccNum, v);
    if (setController(ch, ccNum, v) === "tuning") {
      for (const voice of this.controlledVoices()) {
        if (voice.channel === channel && !voice.tailChannel) this.captureTuning(voice, ch);
      }
    }
    switch (ccNum) {
      case 37:
        // 同じポートの全チャンネルで共有し、CC121ではリセットしない。
        this.portamentoLsbSeen[channel >>> 4] = 1;
        break;
      case 64: {
        ch.timelineSustain = fromTimeline;
        const nextSustain = v >= 64;
        if (ch.sustain && !nextSustain) {
          for (const voice of this.controlledVoices()) {
            if (voice.channel === channel && voice.sustained && !voice.sostenuto) {
              voice.sustained = false;
              this.releaseKey(voice);
            }
          }
        }
        ch.sustain = nextSustain;
        break;
      }
      case 65:
        if (v < 64) {
          if (!ch.lastNoteHeld) ch.lastNotePitch = -1;
          if (!ch.liveKeys.current) ch.liveKeys.lastPitch = -1;
          if (!ch.songKeys.current) ch.songKeys.lastPitch = -1;
        }
        break;
      case 66: {
        const nextSost = v >= 64;
        if (!ch.sostenuto && nextSost) {
          for (const voice of this.controlledVoices()) {
            if (
              voice.channel === channel &&
              !voice.released &&
              !voice.releasePending &&
              !voice.sustained
            ) {
              voice.sostenuto = true;
            }
          }
        } else if (ch.sostenuto && !nextSost) {
          for (const voice of this.controlledVoices()) {
            if (voice.channel === channel && voice.sostenuto) {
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
      case 68:
        if (v < 64 && !ch.mono) {
          ch.songKeys.keepLast();
          ch.liveKeys.keepLast();
        }
        break;
      case 84:
        ch.portamentoFromKey = v;
        break;
      case 120:
        this.clearKeys(ch);
        this.discardPausedChannel(channel);
        for (let i = this.voices.length - 1; i >= 0; i--) {
          if (this.voices[i].channel === channel) {
            this.removeVoice(i);
          }
        }
        break;
      case 121: {
        for (const voice of this.controlledVoices()) {
          if (voice.channel !== channel) continue;
          voice.sostenuto = false;
          if (voice.sustained) {
            voice.sustained = false;
            this.releaseKey(voice);
          }
        }
        this.channels[channel] = resetChannelControllers(ch);
        break;
      }
      case 123:
        this.clearKeys(ch);
        for (const voice of this.controlledVoices()) {
          if (voice.channel === channel) this.keyUp(voice, ch);
        }
        break;
      default:
        break;
    }
  }

  pitchBend(channel, value) {
    const ch = this.performanceChannel(channel);
    if (!ch) return;
    this.nextControlFrame = this.renderedFrames;
    ch.revision++;
    ch.pitchBend = Math.max(-8192, Math.min(8191, value));
  }

  polyPressure(channel, pitch, value) {
    const ch = this.performanceChannel(channel);
    if (!ch) return;
    this.nextControlFrame = this.renderedFrames;
    ch.revision++;
    ch.keyPressure[pitch & 127] = Math.max(0, Math.min(127, value));
  }

  channelPressure(channel, value) {
    const ch = this.performanceChannel(channel);
    if (!ch) return;
    this.nextControlFrame = this.renderedFrames;
    ch.revision++;
    ch.channelPressure = Math.max(0, Math.min(127, value));
  }

  enterRelease(voice) {
    voice.releasePending = false;
    if (voice.released) return;
    voice.released = true;
    voice.volume.startRelease();
    voice.modulation.startRelease();
    if (voice.pitchSource && !voice.pitchSource.pitchFollower && !voice.pitchSource.released) {
      voice.pitchSource.modulation.startRelease();
    }
  }

  releaseExclusive(voice) {
    if (voice.endFrame !== Infinity) return;
    voice.exclusiveClass = 0;
    voice.exclusiveRelease = true;
    voice.sustained = false;
    voice.sostenuto = false;
    voice.controllers = null;
    this.evaluateVoiceDynamicModulators(voice, voice.tailChannel ?? this.channels[voice.channel]);
    this.releaseKey(voice);
  }

  muteVoice(voice) {
    voice.sustained = false;
    voice.sostenuto = false;
    this.enterRelease(voice);
    this.fadeOut(voice, Math.max(1, Math.floor(this.sampleRate * MUTE_FADE_SECONDS)));
  }

  fadeOut(voice, frames) {
    // 8kHzでは最後の64標本が5msを超える。ミュートと自然終了の早い方を守る。
    const endFrame = this.renderedFrames + frames;
    if (voice.endFrame <= endFrame) return;
    voice.endFrame = endFrame;
    // LFOで最大96dB増幅された声も、エフェクトに送る前に−100dB以下まで減衰させる。
    voice.gainStep = 0;
    voice.fadeFactor = (1e-5 / Math.max(1, voice.gain)) ** (1 / frames);
  }

  updateSampleStep(voice) {
    if (voice.pitchSource) return;
    const mod = voice.modLfo.val * voice.modLfoToPitchCents;
    const vib = voice.vibLfo.val * voice.vibToPitchCents;
    const env = Math.fround(voice.modEnvValue) * voice.modEnvToPitchCents;
    if (voice.source === "psg") {
      const cents =
        (voice.keynum - 69) * voice.scaleTuning +
        voice.coarseTune * 100 +
        voice.fineTuneCents +
        voice.targetPitchCents +
        voice.portaCents +
        vib +
        env +
        mod;
      voice.step = Math.min(0.45, (440 * 2 ** (cents / 1200)) / this.sampleRate);
      return;
    }
    voice.step = computePlaybackRate(voice, mod, vib, env);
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
    if (voice.endFrame !== Infinity || voice.exclusiveRelease) return -Infinity;
    // FluidSynthの既定の優先度。発音直後の無音区間はアタック完了時の音量で比較する。
    const status = voice.rhythm
      ? 4000
      : voice.released || voice.releasePending
        ? -2000
        : voice.sustained
          ? -1000
          : 0;
    const age = Math.max(1, this.renderedFrames - voice.startFrame);
    const starting = voice.volume.stage === "delay" || voice.volume.stage === "attack";
    const gain = voice.baseGain * voice.targetDynGain * (starting ? 1 : voice.volAmp);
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

  updateVoiceFilter(voice, modEnvVal, modLfoVal, interpolate = true) {
    if (!voice.filter) return;
    voice.filter.set(
      (voice.spec.initialFilterFcCents ?? 13500) + voice.dynFilterFcCents,
      Math.fround(modEnvVal * voice.modEnvToFilterFcCents) +
        Math.fround(modLfoVal * voice.modLfoToFilterFcCents),
      (voice.spec.initialFilterQDb ?? 0) + voice.dynFilterQDb,
      interpolate && voice.startFrame !== this.renderedFrames ? BLOCK_SIZE : 0,
    );
  }

  dispatchThrough(time) {
    let event;
    while ((event = this.sequencer.takeThrough(time))) this.dispatchTimelineEvent(event);
  }

  dispatchTimelineEvent(ev, silent = false) {
    switch (ev.type) {
      case "tuning":
        this.applyTuning(ev.port, ev.tuning);
        break;
      case "master":
        this.masterControl(ev.port, ev.parameter, ev.value);
        break;
      case "systemReset":
        this.systemReset(ev.port, ev.mode);
        break;
      case "part": {
        const ch = this.performanceChannel(ev.channel);
        if (!ch) break;
        if (ev.parameter === "shift") ch.partShift = ev.value;
        else if (ev.parameter === "mono") {
          this.controlChange(ev.channel, 123, 0, true);
          ch.mono = Boolean(ev.value);
        } else if (ev.parameter === "randomPan") {
          setController(ch, 10, 64);
          ch.randomPan = true;
        }
        ch.revision++;
        this.nextControlFrame = this.renderedFrames;
        break;
      }
      case "partMode": {
        if (ev.resetControllers) this.controlChange(ev.channel, 121, 0, true);
        const ch = this.channelState(ev.channel);
        if (ch) {
          ch.rhythm = ev.isDrum;
          ch.revision++;
        }
        break;
      }
      case "noteOn":
        this.noteOn(
          ev.channel,
          ev.pitch,
          ev.velocity,
          silent ? SILENT_VOICES : ev.voices,
          ev.noteId,
          ev.isDrum,
        );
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

  sampleCubic(v, shouldLoop) {
    const data = v.sampleData;
    const idx0 = v.pos;
    // FluidSynthの4点3次補間は位相の小数部の上位8bitだけで係数を選ぶ。
    const t = Math.trunc(v.phase * 256) / 256;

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

  advanceModulation(v, ageFrames) {
    v.modulation.advance(this.blocksPerSecond);
    v.modEnvValue = v.modulation.modulationValue();
    v.vibLfo.advance(ageFrames, this.sampleRate, this.controlInterval);
    v.modLfo.advance(ageFrames, this.sampleRate, this.controlInterval);
    if (v.pitchSource) return;
    // 最初の区間では開始鍵を使う。以後はFluidSynthと同じく単精度の差分を積み上げる。
    if (v.portaInitial) v.portaInitial = false;
    else if (v.portaCents !== 0) this.stepPortamento(v);
    this.updateSampleStep(v);
  }

  updateGain(v, ch) {
    const envelope = v.volume;
    envelope.advance(this.blocksPerSecond);
    v.volAmp = envelope.volumeGain(-v.modLfo.val * v.modLfoToVolumeCb);
    if (v.endFrame === Infinity) {
      v.gain = v.targetGain;
      // MIDIのマスター音量はチャンネル音量と同じ二乗則で、利用者の出力音量とは独立させる。
      v.targetGain = v.baseGain * v.targetDynGain * v.volAmp * ch.master.volume ** 2;
      v.gainStep = (v.targetGain - v.gain) / BLOCK_SIZE;
      if (
        envelope.value === 0 &&
        (v.released || (envelope.stage === "sustain" && !v.canChangeSustain))
      ) {
        this.fadeOut(v, v.gain === 0 ? 1 : BLOCK_SIZE);
      }
    }
    if (v.gain !== 0 || v.gainStep !== 0) {
      v.mix.set(v.targetPan, ch, v.effReverbSend, v.effChorusSend, BLOCK_SIZE);
    }
  }

  updateVoice(v, interpolate) {
    const ch = v.tailChannel ?? this.channels[v.channel];
    if (v.releasePending) {
      if (this.renderedFrames >= v.earliestRelease) this.enterRelease(v);
      else this.nextControlFrame = Math.min(this.nextControlFrame, v.earliestRelease);
    }
    this.evaluateVoiceDynamicModulators(v, ch);
    if (v.nextControlFrame === this.renderedFrames) {
      v.nextControlFrame += BLOCK_SIZE;
      const age = this.renderedFrames - v.startFrame;
      if (age === 0) {
        const port = v.channel >>> 4;
        if (this.effectPort === -1) this.effectPort = port;
        else if (this.effectPort !== port) this.effectPort = -2;
      }
      this.advanceModulation(v, age);
      const source = v.pitchSource;
      if (source && !source.pitchFollower) {
        this.evaluateVoiceDynamicModulators(source, ch);
        this.advanceModulation(source, age);
        v.step = source.step * (v.sampleRate / source.sampleRate);
      }
      this.updateGain(v, ch);
      this.updateVoiceFilter(v, v.modEnvValue, v.modLfo.val, interpolate);
    }
    this.nextControlFrame = Math.min(this.nextControlFrame, v.nextControlFrame);
  }

  updateVoices() {
    this.nextControlFrame = Infinity;
    // 発音したフレームから64標本ごとに更新する。呼び出し側のバッファ境界には依存しない。
    for (const v of this.voices) this.updateVoice(v, true);
  }

  skipSteadyBlocks(v, right, available, longSpan, budget) {
    // 終点直前の2区間は実際の制御値から音量の傾きと音程を決め直す。
    let blocks = Math.floor(available / BLOCK_SIZE) - 2;
    const source = v.pitchSource ?? v;
    if (
      blocks < 2 ||
      v.volume.stage !== "sustain" ||
      v.modulation.stage !== "sustain" ||
      source.modulation.stage !== "sustain" ||
      source.portaCents ||
      v.releasePending ||
      v.endFrame !== Infinity ||
      (right &&
        (right.volume.stage !== "sustain" || right.endFrame !== Infinity || right.releasePending))
    )
      return;
    const age = v.nextControlFrame - v.startFrame;
    const modulated = source.vibToPitchCents || source.modLfoToPitchCents;
    if (modulated && (!longSpan || blocks <= 1024)) {
      // 変調中の音程は制御区間ごとに違う。波形を読まずに各区間の位相増分を合算する。
      blocks = Math.min(256, blocks);
      budget.left -= blocks;
      let total = source.step;
      for (let i = 0; i < blocks; i++) {
        const at = age + BLOCK_SIZE * i;
        source.vibLfo.advance(at, this.sampleRate, this.controlInterval);
        source.modLfo.advance(at, this.sampleRate, this.controlInterval);
        this.updateSampleStep(source);
        total += source.step;
      }
      source.step = total / (blocks + 1);
      if (source !== v) v.step = source.step * (v.sampleRate / source.sampleRate);
    } else {
      // 長大な定常音は残り時間に応じて間隔を縮め、LFOの周期と一定の間隔が重なるのを避ける。
      if (modulated) blocks = Math.ceil(blocks / 128);
      this.skipLfos(source, age, blocks);
    }
    if (source !== v) this.skipLfos(v, age, blocks);
    v.nextControlFrame += blocks * BLOCK_SIZE;
    if (right) right.nextControlFrame += blocks * BLOCK_SIZE;
    this.nextControlFrame += blocks * BLOCK_SIZE;
  }

  skipLfos(v, age, blocks) {
    v.vibLfo.skip(age, blocks, this.sampleRate, this.controlInterval);
    v.modLfo.skip(age, blocks, this.sampleRate, this.controlInterval);
  }

  skipSamples(v, end, warm) {
    if (end >= v.endFrame) return false;
    const count = end - this.renderedFrames;
    const step = v.step * count;
    if (v.source === "psg") {
      const phase = v.phase + step;
      const cycles = Math.floor(phase);
      v.phase = phase - cycles;
      if (v.waveform === "noise") {
        // 15bitのノイズ系列は32767回で同じ状態に戻る。
        for (let k = cycles % 32767; k > 0; k--) advanceNoise(v);
      }
    } else if (!Number.isFinite(step) || step <= 0) return false;
    else if (warm && (v.gain || v.gainStep)) {
      const loop = looping(v);
      for (let k = 0; k < count; k++) {
        v.filter.process(this.sampleCubic(v, loop));
        if (!advanceSample(v, v.step, loop)) return false;
      }
    } else if (!advanceSample(v, step, looping(v))) return false;
    v.gain = v.fadeFactor === 1 ? v.gain + count * v.gainStep : v.gain * v.fadeFactor ** count;
    return true;
  }

  *skipTo(frame, warmFrom, budget) {
    const start = this.renderedFrames;
    if (frame <= start) return;
    const longSpan = frame - start > 65536 * BLOCK_SIZE;
    let next = Infinity;
    // 命令の間ではステレオの組だけが音程を共有する。発音時刻が違う声の制御区間は独立して進める。
    for (let i = 0; i < this.voices.length;) {
      let v = this.voices[i];
      let right = v.pitchSource?.pitchFollower ? v.pitchSource : null;
      this.renderedFrames = start;
      while (v && this.renderedFrames < frame) {
        const warm = this.renderedFrames >= warmFrom;
        const until = warm ? frame : Math.min(frame, warmFrom);
        this.nextControlFrame = Infinity;
        this.updateVoice(v, warm);
        if (right) this.updateVoice(right, warm);
        if (!warm && this.nextControlFrame === this.renderedFrames + BLOCK_SIZE) {
          this.skipSteadyBlocks(v, right, until - this.renderedFrames, longSpan, budget);
        }
        const end = Math.min(this.nextControlFrame, until);
        if (right && !this.skipSamples(right, end, warm)) {
          this.removeVoice(i + 1);
          right = null;
        }
        if (!this.skipSamples(v, end, warm)) {
          this.removeVoice(i);
          v = right;
          right = null;
        }
        this.renderedFrames = end;
        if (spent(budget, (right ? 2 : 1) * (warm ? 16 : 2))) yield;
      }
      if (v) {
        next = Math.min(next, this.nextControlFrame);
        i += right ? 2 : 1;
      }
    }
    this.renderedFrames = frame;
    this.nextControlFrame = next;
  }

  render(leftOut, rightOut) {
    if (this.mixer === this.pausedSong?.mixer) {
      leftOut.fill(0);
      rightOut.fill(0);
      this.renderedFrames += leftOut.length;
      return;
    }
    const seq = this.sequencer;
    let offset = 0;
    while (offset < leftOut.length) {
      if (seq.playing && !seq.waitFrames) this.dispatchThrough(seq.currentTime);
      const count = seq.span(leftOut.length - offset);
      this.renderFrames(leftOut, rightOut, offset, offset + count);
      offset += count;
      if (seq.advance(count)) {
        // 終端tickの離鍵や制御も処理してから、次の標本でループする。
        this.dispatchThrough(seq.durationSeconds);
        if (seq.loop) this.restartLoop(seq.currentTime - seq.durationSeconds);
        else {
          seq.finish();
          this.releaseSongVoices();
        }
      }
    }
  }

  renderFrames(leftOut, rightOut, start, end) {
    for (let f = start; f < end; f++) {
      if (this.renderedFrames === this.nextControlFrame) this.updateVoices();

      for (let i = this.voices.length - 1; i >= 0; i--) {
        const v = this.voices[i];

        if (this.renderedFrames + 1 >= v.endFrame) {
          this.removeVoice(i);
          continue;
        }
        const quiet = v.gain === 0 && v.gainStep === 0;

        let sample = 0;
        if (v.source === "psg") {
          const phaseInc = v.step;
          v.phase += phaseInc;
          if (v.phase >= 1) {
            v.phase -= Math.floor(v.phase);
            if (v.waveform === "noise") advanceNoise(v);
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
          const shouldLoop = looping(v);
          if (!quiet) sample = this.sampleCubic(v, shouldLoop);

          const step = v.step;
          if (!Number.isFinite(step) || step <= 0) {
            this.removeVoice(i);
            continue;
          }
          // 最後の標本はこのフレームでミックスしてから終了する。
          if (!advanceSample(v, step, shouldLoop)) this.removeVoice(i);
        }

        // 遅延中も標本位置だけは進め、無音の期間にフィルターへ信号を入れない。
        if (quiet) continue;
        if (v.filter) sample = v.filter.process(sample);

        const mono = sample * v.gain;
        v.gain = v.gain * v.fadeFactor + v.gainStep;
        if (!Number.isFinite(mono)) {
          if (this.voices[i] === v) this.removeVoice(i);
          continue;
        }
        this.mixer.add(mono, v.mix, v.nextControlFrame - this.renderedFrames);
      }

      this.mixer.write(this.masterGain, leftOut, rightOut, f);
      this.renderedFrames++;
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

      this.seekJob = null;
      this.deferred = [];
      this.port.onmessage = (event) => this.receive(event.data);
    }

    receive(msg) {
      if (!msg || typeof msg.type !== "string") return;
      if (msg.type === "seek" && !Number.isFinite(msg.time)) return;
      if (this.seekJob) {
        if (msg.type !== "seek" && msg.type !== "loadTimeline" && msg.type !== "panic") {
          this.deferred.push(msg);
          return;
        }
        this.seekJob.return();
        this.finishSeek(true);
      }
      if (msg.type === "seek") {
        this.seekJob = this.engine.beginSeek(msg.time, 2048);
        return;
      }
      this.dispatch(msg);
    }

    finishSeek(cancelled) {
      // 上書きされたシークでも、再生・一時停止や音量、ミュートの指定は次の要求に引き継ぐ。
      for (const msg of this.deferred) {
        if (
          !cancelled ||
          msg.type.startsWith("set") ||
          msg.type === "play" ||
          msg.type === "pause" ||
          msg.type === "loadSampleBank"
        )
          this.dispatch(msg);
      }
      this.deferred.length = 0;
      this.seekJob = null;
      if (!cancelled) this.postStatus();
    }

    dispatch(msg) {
      switch (msg.type) {
        case "loadSampleBank":
          this.engine.registerSampleBank(msg.bankKey, msg.sampleData);
          break;
        case "loadTimeline":
          this.timelineId = msg.timelineId;
          this.engine.loadTimeline(msg.events, msg.durationSeconds, msg.seekIndex);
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
          this.engine.noteOn(
            msg.channel,
            msg.pitch,
            msg.velocity,
            msg.voices,
            undefined,
            msg.isDrum,
          );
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
    }

    postStatus() {
      if (this.seekJob) return;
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

      if (this.seekJob) {
        if (!this.seekJob.next().done) {
          left.fill(0);
          right.fill(0);
          return true;
        }
        this.finishSeek(false);
      }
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
