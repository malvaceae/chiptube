// @ts-check
import { SynthEngine } from "./synth-engine.js";

/** @typedef {import("../../lib/audio/protocol").WorkletInboundMessage} Input */
/** @typedef {Exclude<Input, {type:"seek"}>} Command */

// DOMの型定義にはAudioWorkletのスレッドにだけあるグローバルが含まれない。
const scope = /** @type {typeof globalThis & {
  sampleRate: number,
  AudioWorkletProcessor: new () => { port: MessagePort },
  registerProcessor: (name: string, processor: new (options?: AudioWorkletNodeOptions) => {
    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
  }) => void
}} */ (globalThis);

class ChipTubeSynthProcessor extends scope.AudioWorkletProcessor {
  /** @param {AudioWorkletNodeOptions} [options] */
  constructor(options) {
    super();
    const { sampleRate } = scope;
    this.engine = new SynthEngine(sampleRate, options?.processorOptions ?? {});
    this.playbackId = 0;
    this.idle = true;
    this.reportedVoices = 0;
    this.samplesSinceReport = 0;
    this.reportIntervalSamples = Math.max(128, Math.floor(sampleRate / 30));

    /** @type {ReturnType<SynthEngine["beginSeek"]> | null} */
    this.seekJob = null;
    /** @type {Command[]} */
    this.deferred = [];
    this.port.onmessage = (event) => this.receive(event.data);
  }

  /** @param {Input} msg */
  receive(msg) {
    if (!msg || typeof msg.type !== "string") return;
    if (msg.type === "seek" && !Number.isFinite(msg.time)) return;
    if (this.seekJob) {
      if (msg.type !== "seek" && msg.type !== "loadTimeline" && msg.type !== "panic") {
        this.deferred.push(msg);
        return;
      }
      this.seekJob.return(undefined);
      this.finishSeek(true);
    }
    if (msg.type === "seek") {
      this.playbackId = msg.playbackId;
      this.seekJob = this.engine.beginSeek(msg.time, 2048) ?? null;
      return;
    }
    this.dispatch(msg);
  }

  /** @param {boolean} cancelled */
  finishSeek(cancelled) {
    if (!cancelled) this.idle = !this.engine.playing;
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

  /** @param {Command} msg */
  dispatch(msg) {
    if ("playbackId" in msg) this.playbackId = msg.playbackId;
    switch (msg.type) {
      case "loadSampleBank":
        this.engine.registerSampleBank(msg.bankKey, msg.sampleData);
        break;
      case "loadTimeline":
        this.idle = true;
        this.engine.loadTimeline(msg.events, msg.durationSeconds, msg.seekIndex);
        this.postStatus();
        break;
      case "play":
        this.idle = false;
        this.engine.play();
        this.postStatus();
        break;
      case "pause":
        this.engine.pause();
        this.idle = true;
        this.postStatus();
        break;
      case "setLoop": {
        const playing = this.engine.playing;
        this.engine.setLoop(msg.loop);
        if (playing !== this.engine.playing) this.postStatus();
        break;
      }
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
        this.idle = false;
        this.engine.noteOn(msg.channel, msg.pitch, msg.velocity, msg.voices, undefined, msg.isDrum);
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
        this.idle = !this.engine.playing;
        this.postStatus();
        break;
      default:
        break;
    }
  }

  postStatus() {
    if (this.seekJob) return;
    /** @type {import("../../lib/audio/protocol").WorkletOutboundMessage} */
    const status = {
      type: "status",
      playbackId: this.playbackId,
      currentTime: this.engine.currentTime,
      durationSeconds: this.engine.durationSeconds,
      playing: this.engine.playing,
      ended: this.engine.ended,
      activeVoices: this.engine.voices.length,
    };
    this.reportedVoices = status.activeVoices;
    this.samplesSinceReport = 0;
    this.port.postMessage(status);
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
      this.finishSeek(false);
    }
    // 明示的な停止中だけ休む。自然終了や離鍵の後は最後のボイスが消えても残響を出力する。
    if (this.idle) {
      left.fill(0);
      right.fill(0);
      return true;
    }
    const wasPlaying = this.engine.playing;
    this.engine.render(left, right);

    this.samplesSinceReport += left.length;
    if (wasPlaying && !this.engine.playing) this.postStatus();
    else if (this.samplesSinceReport >= this.reportIntervalSamples) {
      this.samplesSinceReport = 0;
      if (this.engine.playing || this.engine.voices.length !== this.reportedVoices)
        this.postStatus();
    }
    return true;
  }
}

scope.registerProcessor("chiptube-synth", ChipTubeSynthProcessor);
