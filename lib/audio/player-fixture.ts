import type { TestContext } from "node:test";
import { createMidiSong } from "@/lib/midi";
import { makeSf2 } from "@/lib/sf2/fixture";
import type { WorkletInboundMessage, WorkletOutboundMessage } from "./protocol";

export function mockAudio(
  t: TestContext,
  options: {
    close?: Promise<void>;
    resume?: () => Promise<void>;
  } = {},
) {
  const messages: WorkletInboundMessage[] = [];
  const requests: AbortSignal[] = [];
  const counts = { contexts: 0, closed: 0, nodes: 0, requests: 0 };
  const workletReady = Promise.withResolvers<void>();
  const fetching = Promise.withResolvers<void>();
  const data = Promise.withResolvers<void>();

  const contexts: Context[] = [];
  class Context {
    sampleRate = 48000;
    currentTime = 0;
    outputTimestamp: AudioTimestamp = { contextTime: 0, performanceTime: 0 };
    getOutputTimestamp() {
      return this.outputTimestamp;
    }
    onstatechange: (() => void) | null = null;
    state = options.resume ? "suspended" : "running";
    async resume() {
      await options.resume?.();
      this.state = "running";
    }
    async suspend() {
      this.state = "suspended";
    }
    audioWorklet = { addModule: () => workletReady.promise };
    constructor() {
      counts.contexts++;
      contexts.push(this);
    }
    async close() {
      this.state = "closed";
      counts.closed++;
      await options.close;
    }
  }
  const port = {
    onmessage: null as ((event: MessageEvent<WorkletOutboundMessage>) => void) | null,
    postMessage: (m: WorkletInboundMessage) => messages.push(m),
    close() {},
  };
  const nodes: Worklet[] = [];
  class Worklet {
    onprocessorerror: (() => void) | null = null;
    port = port;
    constructor() {
      counts.nodes++;
      nodes.push(this);
    }
    connect() {}
    disconnect() {}
  }
  for (const [key, value] of Object.entries({ AudioContext: Context, AudioWorkletNode: Worklet })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    if (init.signal) requests.push(init.signal);
    counts.requests++;
    fetching.resolve();
    await data.promise;
    return new Response(Uint8Array.from(makeSf2()));
  });
  return { port, counts, messages, workletReady, fetching, data, requests, nodes, contexts };
}

export const key = { channel: 0, pitch: 60, velocity: 100 };

export function oneNote(endTick: number) {
  return createMidiSong({
    format: 0,
    division: 480,
    tracks: [
      {
        endTick,
        events: [
          { type: "noteOn", tick: 0, ...key },
          { type: "noteOff", tick: endTick, ...key, velocity: 0 },
        ],
      },
    ],
  });
}
