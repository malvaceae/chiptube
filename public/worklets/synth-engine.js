// @ts-check
import { MidiSequencer } from "./midi-sequencer.js";
import { MidiPerformance } from "./midi-performance.js";
import { MidiPorts } from "./midi-ports.js";
import { VoiceRenderer } from "./voice-renderer.js";
import { restorePerformance } from "./voice-seek.js";
import { VoicePool } from "./voice-pool.js";

/** @typedef {import("../../lib/audio/protocol").TimelineEvent} TimelineEvent */

export class SynthEngine {
  /** @param {number} sampleRate @param {{maxVoices?: number, masterGain?: number}} [options] */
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

  get idle() {
    return !this.playing && !this.voices.length && this.renderer.quiet;
  }

  get ended() {
    return this.sequencer.ended;
  }

  /** @param {string} bankKey @param {Float32Array} sampleData */
  registerSampleBank(bankKey, sampleData) {
    this.pool.sampleBanks.set(bankKey, sampleData);
  }

  /**
   * @param {TimelineEvent[]} events
   * @param {number} durationSeconds
   * @param {import("./midi-seek.js").SeekIndex} [index]
   */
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

  /** @param {number} timeSeconds */
  seek(timeSeconds) {
    this.beginSeek(timeSeconds, Infinity)?.next();
  }

  /** @param {number} timeSeconds @param {number} limit */
  beginSeek(timeSeconds, limit) {
    if (!Number.isFinite(timeSeconds)) return;
    const seq = this.sequencer;
    seq.seek(timeSeconds);
    seq.cursor = seq.lowerBound(seq.currentTime);
    return restorePerformance(seq, this.midi, limit);
  }

  /** @param {boolean} enabled */
  setLoop(enabled) {
    this.sequencer.setLoop(Boolean(enabled));
  }

  /** @param {number} scale */
  setTempoScale(scale) {
    this.sequencer.setTempoScale(scale);
  }

  /** @param {number} gain */
  setMasterGain(gain) {
    if (Number.isFinite(gain)) {
      this.masterGain = Math.max(0, Math.min(1.5, gain));
    }
  }

  /** @param {number} channel @param {boolean} muted */
  setChannelMuted(channel, muted) {
    this.midi.setChannelMuted(channel, muted);
  }

  resetControllers() {
    this.ports.reset();
  }

  stopAllImmediate() {
    this.renderer.stopAllImmediate();
  }

  /** @param {number} excess */
  restartLoop(excess) {
    this.midi.releaseSongVoices(true);
    this.resetControllers();
    this.sequencer.restartLoop(excess);
  }

  /**
   * @param {number} channel
   * @param {number} pitch
   * @param {number} velocity
   * @param {import("../../lib/audio/protocol").WorkletVoiceSpec[]} voiceSpecs
   * @param {number} [noteId]
   * @param {boolean} [isDrum]
   */
  noteOn(channel, pitch, velocity, voiceSpecs, noteId, isDrum) {
    this.midi.noteOn(channel, pitch, velocity, voiceSpecs, noteId, isDrum);
  }

  /** @param {number} channel @param {number} pitch @param {number | null} [noteId] */
  noteOff(channel, pitch, noteId) {
    this.midi.noteOff(channel, pitch, noteId);
  }

  /** @param {number} channel @param {number} controller @param {number} value */
  controlChange(channel, controller, value) {
    this.midi.controlChange(channel, controller, value);
  }

  /** @param {number} channel @param {number} value */
  pitchBend(channel, value) {
    this.midi.pitchBend(channel, value);
  }

  /** @param {number} channel @param {number} pitch @param {number} value */
  polyPressure(channel, pitch, value) {
    this.midi.polyPressure(channel, pitch, value);
  }

  /** @param {number} channel @param {number} value */
  channelPressure(channel, value) {
    this.midi.channelPressure(channel, value);
  }

  /** @param {number} time */
  dispatchThrough(time) {
    let event;
    while ((event = this.sequencer.takeThrough(time))) this.dispatchTimelineEvent(event);
  }

  /** @param {TimelineEvent} event */
  dispatchTimelineEvent(event) {
    this.midi.dispatch(event);
  }

  /** @param {Float32Array} leftOut @param {Float32Array} rightOut */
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
