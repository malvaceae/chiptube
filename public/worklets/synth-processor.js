import { skipPsg } from "./psg-oscillator.js";
import { skipSample } from "./sf2-sample.js";
import { MidiSequencer } from "./midi-sequencer.js";
import { spent } from "./midi-seek.js";
import { MidiPerformance } from "./midi-performance.js";
import { MidiPorts } from "./midi-ports.js";
import { VoiceRenderer } from "./voice-renderer.js";
import { BLOCK_SIZE } from "./sf2-parameters.js";
import { SEEK_MIN_NOTE_SECONDS } from "./voice.js";
import { VoicePool } from "./voice-pool.js";

// シーク直前の8制御区間だけは実波形を通してフィルターの履歴を作る。
const FILTER_PREROLL = BLOCK_SIZE * 8;
export class SynthEngine {
  constructor(sampleRate, options = {}) {
    this.sampleRate = sampleRate > 0 ? sampleRate : 44100;
    this.masterGain = options.masterGain ?? 0.65;

    this.ports = new MidiPorts();
    this.pool = new VoicePool(this.sampleRate, this.ports, options.maxVoices);
    this.controlInterval = BLOCK_SIZE / this.sampleRate;

    this.renderer = new VoiceRenderer(this.pool);
    this.sequencer = new MidiSequencer(this.sampleRate);
    this.midi = new MidiPerformance(this.renderer, this.sequencer);
  }

  get voices() {
    return this.pool.active;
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
    this.pool.sampleBanks.set(bankKey, sampleData);
  }

  loadTimeline(events, durationSeconds, index) {
    this.stopAllImmediate();
    this.resetControllers();
    this.sequencer.load(events, durationSeconds, index);
  }

  play() {
    if (this.ended) this.seek(0);
    this.renderer.resumeSong();
    if (this.durationSeconds === 0) {
      this.dispatchThrough(0);
      this.midi.releaseSongVoices();
      this.sequencer.finish();
      return;
    }
    this.sequencer.playing = true;
  }

  pause() {
    if (this.playing) {
      this.sequencer.playing = false;
      this.renderer.suspendSong();
    }
    this.midi.clearLiveKeys();
    this.renderer.stopAudition();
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
    const start = yield* seq.seekStart(SEEK_MIN_NOTE_SECONDS, this.pool.maxVoices, budget);
    const frame = this.pool.frame;
    seq.cursor = 0;
    try {
      let event;
      while ((event = seq.takeHistory(start))) {
        this.dispatchTimelineEvent(event, true);
        if (spent(budget, 1)) yield;
      }
      if (start < end) {
        this.pool.frame = frame - seq.framesBeforePosition(seq.events[start].time);
        this.pool.nextControlFrame = this.pool.frame;
        while (seq.cursor < end) {
          const next = seq.events[seq.cursor++];
          const at = frame - seq.framesBeforePosition(next.time);
          if (at > this.pool.frame) yield* this.skipTo(at, frame - FILTER_PREROLL, budget);
          this.dispatchTimelineEvent(next);
          const cost = next.type === "noteOn" ? 32 * (1 + next.voices.length) : 4;
          if (spent(budget, cost + this.voices.length)) yield;
        }
        yield* this.skipTo(frame, frame - FILTER_PREROLL, budget);
      }
      if (!this.playing) this.renderer.suspendSong();
    } finally {
      // 別のシークや全音停止が割り込んでも仮の時計や途中の命令位置を残さない。
      this.pool.frame = frame;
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

  setChannelMuted(channel, muted) {
    this.midi.setChannelMuted(channel, muted);
  }

  resetControllers() {
    this.ports.reset();
  }

  stopAllImmediate() {
    this.renderer.stopAllImmediate();
  }

  restartLoop(excess) {
    this.midi.releaseSongVoices(true);
    this.resetControllers();
    this.sequencer.restartLoop(excess);
  }

  noteOn(channel, pitch, velocity, voiceSpecs, noteId, isDrum) {
    this.midi.noteOn(channel, pitch, velocity, voiceSpecs, noteId, isDrum);
  }

  noteOff(channel, pitch, noteId) {
    this.midi.noteOff(channel, pitch, noteId);
  }

  controlChange(channel, controller, value) {
    this.midi.controlChange(channel, controller, value);
  }

  pitchBend(channel, value) {
    this.midi.pitchBend(channel, value);
  }

  polyPressure(channel, pitch, value) {
    this.midi.polyPressure(channel, pitch, value);
  }

  channelPressure(channel, value) {
    this.midi.channelPressure(channel, value);
  }

  dispatchThrough(time) {
    let event;
    while ((event = this.sequencer.takeThrough(time))) this.dispatchTimelineEvent(event);
  }

  dispatchTimelineEvent(event, silent = false) {
    this.midi.dispatch(event, silent);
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
    this.pool.nextControlFrame += blocks * BLOCK_SIZE;
  }

  skipLfos(v, age, blocks) {
    v.vibLfo.skip(age, blocks, this.sampleRate, this.controlInterval);
    v.modLfo.skip(age, blocks, this.sampleRate, this.controlInterval);
  }

  skipSamples(v, end, warm) {
    if (end >= v.endFrame) return false;
    const count = end - this.pool.frame;
    if (v.source === "psg") skipPsg(v, count);
    else if (!skipSample(v.sampleData, v, count, warm && (v.gain || v.gainStep) ? v.filter : null))
      return false;
    v.gain = v.fadeFactor === 1 ? v.gain + count * v.gainStep : v.gain * v.fadeFactor ** count;
    return true;
  }

  *skipTo(frame, warmFrom, budget) {
    const start = this.pool.frame;
    if (frame <= start) return;
    const longSpan = frame - start > 65536 * BLOCK_SIZE;
    let next = Infinity;
    // 命令の間ではステレオの組だけが音程を共有する。発音時刻が違う声の制御区間は独立して進める。
    for (let i = 0; i < this.voices.length;) {
      let v = this.voices[i];
      let right = v.pitchSource?.pitchFollower ? v.pitchSource : null;
      this.pool.frame = start;
      while (v && this.pool.frame < frame) {
        const warm = this.pool.frame >= warmFrom;
        const until = warm ? frame : Math.min(frame, warmFrom);
        this.pool.nextControlFrame = Infinity;
        this.renderer.updateVoice(v, warm);
        if (right) this.renderer.updateVoice(right, warm);
        if (!warm && this.pool.nextControlFrame === this.pool.frame + BLOCK_SIZE) {
          this.skipSteadyBlocks(v, right, until - this.pool.frame, longSpan, budget);
        }
        const end = Math.min(this.pool.nextControlFrame, until);
        if (right && !this.skipSamples(right, end, warm)) {
          this.pool.removeVoice(i + 1);
          right = null;
        }
        if (!this.skipSamples(v, end, warm)) {
          this.pool.removeVoice(i);
          v = right;
          right = null;
        }
        this.pool.frame = end;
        if (spent(budget, (right ? 2 : 1) * (warm ? 16 : 2))) yield;
      }
      if (v) {
        next = Math.min(next, this.pool.nextControlFrame);
        i += right ? 2 : 1;
      }
    }
    this.pool.frame = frame;
    this.pool.nextControlFrame = next;
  }

  render(leftOut, rightOut) {
    const seq = this.sequencer;
    let offset = 0;
    while (offset < leftOut.length) {
      if (seq.playing && !seq.waitFrames) this.dispatchThrough(seq.currentTime);
      const count = seq.span(leftOut.length - offset);
      this.renderer.renderFrames(leftOut, rightOut, offset, offset + count, this.masterGain);
      offset += count;
      if (seq.advance(count)) {
        // 終端tickの離鍵や制御も処理してから、次の標本でループする。
        this.dispatchThrough(seq.durationSeconds);
        if (seq.loop) this.restartLoop(seq.currentTime - seq.durationSeconds);
        else {
          seq.finish();
          this.midi.releaseSongVoices();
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
