import { renderPsg, skipPsg } from "./psg-oscillator.js";
import { renderSample, skipSample, validRegion } from "./sf2-sample.js";
import { MidiSequencer } from "./midi-sequencer.js";
import { spent } from "./midi-seek.js";
import { clearKeys, MidiPorts } from "./midi-ports.js";
import { createCutoffTable } from "./sf2-filter.js";
import { StereoMixer } from "./stereo-mixer.js";
import { resetChannelControllers, setController } from "./midi-channel.js";
import { BLOCK_SIZE, DEFAULT_MAX_VOICES } from "./sf2-parameters.js";
import { Voice, SEEK_MIN_NOTE_SECONDS } from "./voice.js";
import { VoiceModulation } from "./voice-modulation.js";

const SILENT_VOICES = [];
// シーク直前の8制御区間だけは実波形を通してフィルターの履歴を作る。
const FILTER_PREROLL = BLOCK_SIZE * 8;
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
    this.ports = new MidiPorts();
    this.voices = [];
    this.modulation = new VoiceModulation();
    this.pendingVoices = [];
    this.renderedFrames = 0;
    this.nextControlFrame = Infinity;
    this.controlInterval = BLOCK_SIZE / this.sampleRate;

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
    for (const i of this.ports.indices) {
      const ch = this.ports.channels[i];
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
    const start = yield* seq.seekStart(SEEK_MIN_NOTE_SECONDS, this.maxVoices, budget);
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

  silenceKeys(ch) {
    // 曲の離鍵で開始鍵が戻っても、消音した音自体は再開しない。
    for (const key of ch.songKeys.notes) key.voices = SILENT_VOICES;
    ch.liveKeys.clear();
    if (ch.lastNoteId === undefined) ch.lastNoteHeld = false;
  }

  changeMode(channel, controller, value) {
    if (!this.ports.changeMode(channel, controller, value)) return;
    const port = channel >>> 4;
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
    const ch = this.ports.channelState(channel);
    if (!ch) return;
    ch.muted = Boolean(muted);
    if (ch.muted) {
      this.silenceKeys(ch);
      this.discardPausedChannel(channel);
      for (const v of this.voices) {
        if (v.channel === channel) {
          v.mute(this.renderedFrames);
        }
      }
    }
  }

  resetControllers() {
    this.ports.reset();
  }

  applyTuning(port, tuning) {
    const program = this.ports.applyTuning(port, tuning);
    if (program === undefined) return;
    if (program !== null) {
      for (const v of this.voices) {
        if (v.tailChannel || v.channel >>> 4 !== port) continue;
        const ch = this.ports.channels[v.channel];
        if (ch.tuningProgram === program) v.captureTuning(this.ports.tuningProgram(v.channel, ch));
      }
    }
    this.nextControlFrame = this.renderedFrames;
  }

  systemReset(port, mode) {
    if (!this.ports.resetPort(port, mode)) return;
    // 複数ポートが同じ残響を使った場合は、ほかのポートの余韻を消さない。
    if (this.effectPort === port) {
      this.mixer.clear();
      this.effectPort = -1;
    }
    for (let i = this.voices.length - 1; i >= 0; i--) {
      if (this.voices[i].channel >>> 4 === port) this.removeVoice(i);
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
      voice.tailChannel = this.ports.channels[voice.channel];
      voice.tailChannel.retained = true;
    }
    this.resetControllers();
    this.sequencer.restartLoop(excess);
  }

  releaseSongVoices() {
    for (const i of this.ports.indices) this.ports.channels[i].songKeys.clear();
    for (const v of this.voices) {
      v.sostenuto = false;
      if (v.noteId === undefined && !v.sustained) continue;
      v.sustained = false;
      this.releaseKey(v);
    }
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
    const ch = this.ports.performanceChannel(channel);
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
          reused.retrigger(ch, key, spec, portaStartKey, this.ports, this.modulation);
          pending.push(reused);
          if (right) {
            reused.pitchSource.retrigger(
              ch,
              key,
              right,
              portaStartKey,
              this.ports,
              this.modulation,
            );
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

  createVoice(channel, key, spec, portaStartKey) {
    const ch = this.ports.channels[channel];
    let sampleData = null;
    if (spec.source === "sample") {
      sampleData = this.sampleBanks.get(spec.bankKey);
      if (!sampleData || !validRegion(spec, sampleData)) return null;
    }
    const v = new Voice(
      channel,
      key,
      spec,
      sampleData,
      this.cutoffTable,
      this.sampleRate,
      this.renderedFrames,
    );
    v.captureTuning(this.ports.tuningProgram(channel, ch));
    v.setPortamento(ch, portaStartKey, this.ports);
    this.modulation.apply(v, ch);
    v.updateSampleStep();
    v.updateFilter(this.renderedFrames, false);
    return v;
  }

  noteOff(channel, pitch, noteId) {
    const ch = this.ports.performanceChannel(channel);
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
    } else voice.enterRelease();
  }

  controlChange(channel, controller, value, fromTimeline = false) {
    const ch = this.ports.performanceChannel(channel);
    if (!ch) return;
    const ccNum = controller & 0x7f;
    const v = value & 0x7f;
    this.nextControlFrame = this.renderedFrames;
    if (ccNum >= 124) return this.changeMode(channel, ccNum, v);
    if (setController(ch, ccNum, v) === "tuning") {
      for (const voice of this.controlledVoices()) {
        if (voice.channel === channel && !voice.tailChannel)
          voice.captureTuning(this.ports.tuningProgram(channel, ch));
      }
    }
    switch (ccNum) {
      case 37:
        // 同じポートの全チャンネルで共有し、CC121ではリセットしない。
        this.ports.portamentoLsbSeen[channel >>> 4] = 1;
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
        clearKeys(ch);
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
        this.ports.channels[channel] = resetChannelControllers(ch);
        break;
      }
      case 123:
        clearKeys(ch);
        for (const voice of this.controlledVoices()) {
          if (voice.channel === channel) this.keyUp(voice, ch);
        }
        break;
      default:
        break;
    }
  }

  pitchBend(channel, value) {
    const ch = this.ports.performanceChannel(channel);
    if (!ch) return;
    this.nextControlFrame = this.renderedFrames;
    ch.revision++;
    ch.pitchBend = Math.max(-8192, Math.min(8191, value));
  }

  polyPressure(channel, pitch, value) {
    const ch = this.ports.performanceChannel(channel);
    if (!ch) return;
    this.nextControlFrame = this.renderedFrames;
    ch.revision++;
    ch.keyPressure[pitch & 127] = Math.max(0, Math.min(127, value));
  }

  channelPressure(channel, value) {
    const ch = this.ports.performanceChannel(channel);
    if (!ch) return;
    this.nextControlFrame = this.renderedFrames;
    ch.revision++;
    ch.channelPressure = Math.max(0, Math.min(127, value));
  }

  releaseExclusive(voice) {
    if (voice.endFrame !== Infinity) return;
    voice.exclusiveClass = 0;
    voice.exclusiveRelease = true;
    voice.sustained = false;
    voice.sostenuto = false;
    voice.controllers = null;
    this.modulation.apply(voice, voice.tailChannel ?? this.ports.channels[voice.channel]);
    this.releaseKey(voice);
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
        if (this.ports.masterControl(ev.port, ev.parameter, ev.value))
          this.nextControlFrame = this.renderedFrames;
        break;
      case "systemReset":
        this.systemReset(ev.port, ev.mode);
        break;
      case "part": {
        const ch = this.ports.performanceChannel(ev.channel);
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
        const ch = this.ports.channelState(ev.channel);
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

  updateVoice(v, interpolate) {
    const ch = v.tailChannel ?? this.ports.channels[v.channel];
    if (v.releasePending) {
      if (this.renderedFrames >= v.earliestRelease) v.enterRelease();
      else this.nextControlFrame = Math.min(this.nextControlFrame, v.earliestRelease);
    }
    this.modulation.apply(v, ch);
    if (v.nextControlFrame === this.renderedFrames) {
      v.nextControlFrame += BLOCK_SIZE;
      const age = this.renderedFrames - v.startFrame;
      if (age === 0) {
        const port = v.channel >>> 4;
        if (this.effectPort === -1) this.effectPort = port;
        else if (this.effectPort !== port) this.effectPort = -2;
      }
      v.advanceModulation(age);
      const source = v.pitchSource;
      if (source && !source.pitchFollower) {
        this.modulation.apply(source, ch);
        source.advanceModulation(age);
        v.step = source.step * (v.sampleRate / source.sampleRate);
      }
      v.updateGain(ch, this.renderedFrames);
      v.updateFilter(this.renderedFrames, interpolate);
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
        source.updateSampleStep();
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
    if (v.source === "psg") skipPsg(v, count);
    else if (!skipSample(v.sampleData, v, count, warm && (v.gain || v.gainStep) ? v.filter : null))
      return false;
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

        let sample = v.source === "psg" ? renderPsg(v) : renderSample(v.sampleData, v, quiet);
        if (sample === null) {
          this.removeVoice(i);
          continue;
        }
        // 波形の末尾を読み終えた標本もミックスに含める。
        if (v.source === "sample" && v.pos >= v.end) this.removeVoice(i);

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
