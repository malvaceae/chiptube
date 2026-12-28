import { MidiSequencer } from "./midi-sequencer.js";
import { MidiPerformance } from "./midi-performance.js";
import { MidiPorts } from "./midi-ports.js";
import { VoiceRenderer } from "./voice-renderer.js";
import { restorePerformance } from "./voice-seek.js";
import { VoicePool } from "./voice-pool.js";

export class SynthEngine {
  constructor(sampleRate, options = {}) {
    this.sampleRate = sampleRate > 0 ? sampleRate : 44100;
    this.masterGain = options.masterGain ?? 0.65;

    this.ports = new MidiPorts();
    this.pool = new VoicePool(this.sampleRate, this.ports, options.maxVoices);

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
    return restorePerformance(seq, this.midi, limit);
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

  dispatchTimelineEvent(event) {
    this.midi.dispatch(event);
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
