import { timelineBuffers } from "../../public/worklets/midi-timeline.js";
import type { WorkletInboundMessage, WorkletOutboundMessage } from "./protocol";

const WORKLET_URL = "/worklets/synth-processor.js";

interface OutputHandlers {
  connected(): void;
  receive(message: WorkletOutboundMessage): void;
  failed(error: Error): void;
}

export class AudioOutput {
  private context: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private initializing: Promise<void> | null = null;
  private disposed = false;
  private idle = true;
  private suspending: Promise<void> | null = null;

  constructor(private readonly handlers: OutputHandlers) {}

  get connected() {
    return this.node !== null;
  }

  get sampleRate() {
    return this.context?.sampleRate;
  }

  contextTimeAt(timeStamp: number) {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running" || !Number.isFinite(timeStamp)) return null;
    const stamp = ctx.getOutputTimestamp?.();
    if (stamp?.performanceTime && stamp.contextTime !== undefined)
      return stamp.contextTime + (timeStamp - stamp.performanceTime) / 1000;
    return (
      ctx.currentTime +
      (timeStamp - performance.now()) / 1000 -
      (ctx.outputLatency ?? 0) -
      (ctx.baseLatency ?? 0)
    );
  }

  async ensureInitialized(): Promise<void> {
    if (this.disposed || this.node) return;
    this.initializing ??= this.initialize().finally(() => {
      this.initializing = null;
    });
    return this.initializing;
  }

  private async initialize(): Promise<void> {
    const ctx = new AudioContext();
    this.context = ctx;
    try {
      await ctx.audioWorklet.addModule(WORKLET_URL);
      if (this.disposed) return;
      const node = new AudioWorkletNode(ctx, "chiptube-synth", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      this.node = node;
      node.port.onmessage = (event: MessageEvent<WorkletOutboundMessage>) => {
        if (this.node === node && event.data?.type === "status") this.handlers.receive(event.data);
      };
      node.onprocessorerror = () => {
        if (this.node === node) this.handlers.failed(new Error("Audio processor stopped."));
      };
      ctx.onstatechange = () => {
        if (this.context === ctx && ctx.state === "closed")
          this.handlers.failed(new Error("Audio context closed."));
      };
      node.connect(ctx.destination);
      this.handlers.connected();
    } catch (error) {
      if (this.context === ctx) await this.disconnect();
      throw error;
    }
  }

  async resume(): Promise<void> {
    this.idle = false;
    const initialized = this.ensureInitialized();
    const ctx = this.context;
    // ユーザー操作の有効期間内に呼ぶため、モジュールの取得を待たない。
    if (ctx && (ctx.state !== "running" || this.suspending)) {
      await Promise.all([initialized, ctx.resume()]);
      if (this.idle) this.suspend();
    } else {
      await initialized;
    }
  }

  suspend() {
    this.idle = true;
    const ctx = this.context;
    if (!ctx || ctx.state !== "running" || this.suspending) return;
    this.suspending = ctx
      .suspend()
      .catch((error: unknown) => {
        if (this.context === ctx)
          this.handlers.failed(
            error instanceof Error ? error : new Error("Failed to suspend audio."),
          );
      })
      .finally(() => {
        this.suspending = null;
      });
  }

  post(message: WorkletInboundMessage) {
    const port = this.node?.port;
    if (!port) return;
    if (message.type === "loadSampleBank") {
      // このWorklet専用のバンク。転送後の音色選択にはPCM以外の定義だけを使う。
      port.postMessage(message, [message.sampleData.buffer]);
    } else if (
      (message.type === "loadTimeline" || message.type === "updateTimeline") &&
      message.timeline
    ) {
      port.postMessage(message, timelineBuffers(message.timeline));
    } else {
      port.postMessage(message);
    }
  }

  private async disconnect(): Promise<void> {
    const node = this.node;
    this.node = null;
    if (node) {
      node.onprocessorerror = null;
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
    }
    const ctx = this.context;
    this.context = null;
    if (ctx) {
      ctx.onstatechange = null;
      if (ctx.state !== "closed") await ctx.close();
    }
  }

  dispose(): Promise<void> {
    this.disposed = true;
    return this.disconnect();
  }
}
