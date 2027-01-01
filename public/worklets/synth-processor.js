// @ts-check
import { timeAfterEdit } from "./midi-timeline.js";
import { SynthEngine } from "./synth-engine.js";

/** @typedef {import("../../lib/audio/protocol").WorkletInboundMessage} Input */
/** @typedef {Exclude<Input, {type:"seek"}>} Command */

// DOMの型定義にはAudioWorkletのスレッドにだけあるグローバルが含まれない。
const scope = /** @type {typeof globalThis & {
  sampleRate: number,
  currentTime:number,
  AudioWorkletProcessor: new () => { port: MessagePort },
  registerProcessor: (name: string, processor: new () => {
    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
  }) => void
}} */ (globalThis);

class ChipTubeSynthProcessor extends scope.AudioWorkletProcessor {
  constructor() {
    super();
    const { sampleRate } = scope;
    this.engine = new SynthEngine(sampleRate);
    this.playbackId = 0;
    this.reportedVoices = 0;

    this.samplesSinceReport = 0;
    this.reportIntervalSamples = Math.max(128, Math.floor(sampleRate / 30));

    /** @type {ReturnType<SynthEngine["beginSeek"]> | null} */
    this.seekJob = null;
    /** @type {Command[]} */
    this.deferred = [];
    /** @type {boolean | undefined} */
    this.deferredPlaying = undefined;
    this.port.onmessage = (event) => this.receive(event.data);
  }

  /** @param {Input} msg */
  receive(msg) {
    if (!msg || typeof msg.type !== "string") return;
    if (msg.type === "seek" && !Number.isFinite(msg.time)) return;
    if ("playbackId" in msg) this.playbackId = msg.playbackId;
    if (this.seekJob) {
      // 停止中は曲の更新を使わない。復元を打ち切ると退避前の声が鳴ってしまう。
      if (msg.type === "updateTimeline" && !(this.deferredPlaying ?? this.engine.playing)) return;
      if (
        msg.type !== "seek" &&
        msg.type !== "loadTimeline" &&
        msg.type !== "panic" &&
        // 曲長が違うと次周に回せず、保留の処理中に別の復元を始めてしまう。
        (msg.type !== "updateTimeline" ||
          (msg.nextLoop && msg.timeline.durationSeconds === this.engine.durationSeconds))
      ) {
        if (msg.type === "play" || msg.type === "pause") this.deferredPlaying = msg.type === "play";
        this.deferred.push(msg);
        return;
      }
      this.seekJob.return(undefined);
      this.finishSeek(msg.type);
    }
    if (msg.type === "seek") {
      this.engine.renderer.keyChannels?.fill(0);
      this.seekJob = this.engine.beginSeek(msg.time, 2048) ?? null;
      return;
    }
    this.dispatch(msg);
  }

  /** @param {Input["type"]} [cancelledBy] */
  finishSeek(cancelledBy) {
    // 上書きされたシークでも、再生・一時停止や音量、ミュートの指定は次の要求に引き継ぐ。
    for (const msg of this.deferred) {
      if (
        !cancelledBy ||
        (cancelledBy === "seek" && msg.type === "updateTimeline") ||
        msg.type.startsWith("set") ||
        msg.type === "play" ||
        msg.type === "pause" ||
        msg.type === "loadSampleBank"
      )
        this.dispatch(msg);
    }
    this.deferred.length = 0;
    this.deferredPlaying = undefined;
    this.seekJob = null;
    if (!cancelledBy) this.postStatus();
  }

  /** @param {Command} msg */
  dispatch(msg) {
    switch (msg.type) {
      case "loadSampleBank":
        this.engine.registerSampleBank(msg.bankKey, msg.sampleData);
        break;
      case "loadTimeline":
        this.engine.loadTimeline(msg.timeline);
        this.engine.renderer.keyChannels =
          msg.reportKeys && msg.timeline ? new Int16Array(128) : null;
        this.postStatus();
        break;
      case "updateTimeline": {
        const { timeline, nextLoop, tempo } = msg;
        if (!this.engine.playing) {
          this.postStatus();
          break;
        }
        if (nextLoop && this.engine.sequencer.queueLoop(timeline)) break;
        const time = timeAfterEdit(this.engine.currentTime, tempo);
        this.engine.loadTimeline(timeline);
        this.engine.play();
        if (this.engine.playing) this.seekJob = this.engine.beginSeek(time, 2048) ?? null;
        else this.postStatus();
        break;
      }
      case "play":
        // シークや自動ループではリセットせず、明示的な再生・再開ごとに演奏分だけを数える。
        this.engine.sequencer.playedFrames = this.engine.sequencer.scaledFrames = 0;
        this.engine.play();
        this.postStatus();
        break;
      case "pause":
        this.engine.pause();
        this.postStatus();
        break;
      case "setLoop": {
        const ended = this.engine.ended;
        this.engine.setLoop(msg.loop);
        if (ended !== this.engine.ended) this.postStatus();
        break;
      }
      case "setTempoScale":
        this.engine.setTempoScale(msg.tempoScale);
        if (this.engine.playing) this.postStatus();
        break;
      case "setMasterGain":
        this.engine.setMasterGain(msg.gain);
        break;
      case "setChannelMuted": {
        this.engine.setChannelMuted(msg.channel, msg.muted);
        const keys = this.engine.renderer.keyChannels;
        if (msg.muted && keys)
          for (let i = 0; i < keys.length; i++)
            if (Math.abs(keys[i]) === msg.channel + 1) keys[i] = 0;
        break;
      }
      case "noteOn":
        this.engine.noteOn(msg.channel, msg.pitch, msg.velocity, msg.voices, undefined, msg.isDrum);
        break;
      case "noteOff":
        this.engine.noteOff(msg.channel, msg.pitch);
        break;
      case "cc":
        this.engine.controlChange(msg.channel, msg.controller, msg.value);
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

  postStatus(rendered = 0) {
    if (this.seekJob) return;
    const seq = this.engine.sequencer;
    /** @type {import("../../lib/audio/protocol").WorkletOutboundMessage} */
    const status = {
      type: "status",
      playbackId: this.playbackId,
      currentTime: this.engine.currentTime,
      durationSeconds: this.engine.durationSeconds,
      playedSeconds: seq.playedFrames / scope.sampleRate,
      playedSongSeconds: seq.scaledFrames / scope.sampleRate,
      playing: this.engine.playing,
      ended: this.engine.ended,
      activeVoices: this.engine.voices.length,
    };
    if (status.playing) {
      const keys = this.engine.renderer.keyChannels;
      if (keys) status.keyChannels = keys;
      // process内のcurrentTimeは出力ブロックの先頭なので、描画済みの標本数だけ進める。
      status.clock = {
        contextTime: scope.currentTime + rendered / scope.sampleRate,
        position: seq.iteration * seq.durationSeconds + seq.currentTime,
        tempoScale: seq.tempoScale,
      };
    }
    this.reportedVoices = status.activeVoices;
    this.samplesSinceReport = 0;
    this.port.postMessage(status);
    // postMessageで複製された後に、次の通知にも同じ領域を使う。
    this.engine.renderer.keyChannels?.fill(0);
  }

  /** @param {Float32Array[][]} _inputs @param {Float32Array[][]} outputs */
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
      this.finishSeek();
    }
    if (this.engine.idle) {
      if (this.reportedVoices) this.postStatus();
      left.fill(0);
      right.fill(0);
      return true;
    }
    const wasPlaying = this.engine.playing;
    this.engine.render(left, right);

    this.samplesSinceReport += left.length;
    if (wasPlaying && !this.engine.playing) this.postStatus(left.length);
    else if (this.samplesSinceReport >= this.reportIntervalSamples) {
      this.samplesSinceReport = 0;
      if (this.engine.playing || this.engine.voices.length !== this.reportedVoices)
        this.postStatus(left.length);
    }
    return true;
  }
}

scope.registerProcessor("chiptube-synth", ChipTubeSynthProcessor);
