import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { createMidiSong } from "@/lib/midi";
import { makeSf2 } from "@/lib/sf2/fixture";
import { MidiPlayer } from "./midi-player";
import type { WorkletInboundMessage } from "./protocol";

function playback(t: TestContext, close?: Promise<void>) {
  const messages: WorkletInboundMessage[] = [];
  const counts = { contexts: 0, closed: 0, nodes: 0, requests: 0 };
  const workletReady = Promise.withResolvers<void>();
  const fetching = Promise.withResolvers<void>();
  const data = Promise.withResolvers<void>();

  class Context {
    state = "running";
    audioWorklet = { addModule: () => workletReady.promise };
    constructor() {
      counts.contexts++;
    }
    async close() {
      this.state = "closed";
      counts.closed++;
      await close;
    }
  }
  class Worklet {
    port = { postMessage: (m: WorkletInboundMessage) => messages.push(m), close() {} };
    constructor() {
      counts.nodes++;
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
  t.mock.method(globalThis, "fetch", async () => {
    counts.requests++;
    fetching.resolve();
    await data.promise;
    return new Response(Uint8Array.from(makeSf2()));
  });
  const player = new MidiPlayer();
  t.after(() => player.dispose());
  return { player, counts, messages, workletReady, fetching, data };
}

const key = { channel: 0, pitch: 60, velocity: 100 };

describe("MidiPlayer while a SoundFont or worklet is loading", () => {
  it("preserves only the latest initial controls for each setting and channel", async (t) => {
    const { player, workletReady, messages } = playback(t);
    player.setMasterGain(0.7);
    player.setLoop(true);
    player.setChannelMuted(0, true);
    const pending = player.ensureInitialized();
    player.setMasterGain(0);
    player.setTempoScale(1.4);
    player.setMasterGain(NaN);
    player.setTempoScale(0);
    player.setChannelMuted(1, true);
    player.setChannelMuted(0, false);
    workletReady.resolve();
    await pending;
    assert.equal(messages.length, 5);
    assert.deepEqual(
      messages.find((m) => m.type === "setMasterGain"),
      { type: "setMasterGain", gain: 0 },
    );
    assert.deepEqual(
      messages.find((m) => m.type === "setLoop"),
      { type: "setLoop", loop: true },
    );
    assert.deepEqual(
      messages.find((m) => m.type === "setTempoScale"),
      { type: "setTempoScale", tempoScale: 1.4 },
    );
    assert.deepEqual(
      messages.filter((m) => m.type === "setChannelMuted"),
      [
        { type: "setChannelMuted", channel: 0, muted: false },
        { type: "setChannelMuted", channel: 1, muted: true },
      ],
    );
    player.setMasterGain(0.4);
    await player.ensureInitialized();
    assert.equal(messages.length, 6);
  });

  it("keeps notes pressed during mute silent if unmuted before loading completes", async (t) => {
    const { player, workletReady, messages, data, counts } = playback(t);
    player.setChannelMuted(0, true);
    const first = player.triggerNoteOn(key);
    player.setChannelMuted(0, false);
    workletReady.resolve();
    await player.ensureInitialized();
    player.setChannelMuted(1, true);
    const second = player.triggerNoteOn({ ...key, channel: 1 });
    player.setChannelMuted(1, false);
    data.resolve();
    await Promise.all([first, second]);
    assert.equal(
      messages.some((m) => m.type === "noteOn"),
      false,
    );
    assert.equal(counts.requests, 0);
    await player.triggerNoteOn({ ...key, channel: 1 });
    assert.equal(messages.at(-1)?.type, "noteOn");
  });

  it("treats zero velocity as a release during a fetch", async (t) => {
    const { player, workletReady, fetching, messages, data } = playback(t);
    workletReady.resolve();
    const first = player.triggerNoteOn(key);
    await fetching.promise;
    await player.triggerNoteOn({ ...key, velocity: 0 });
    data.resolve();
    await first;
    assert.deepEqual(
      messages.map((m) => m.type),
      ["noteOff"],
    );
  });

  it("reports a shared fetch failure only to active requests and retries on the next press", async (t) => {
    const { player, workletReady, fetching, messages, data, counts } = playback(t);
    workletReady.resolve();
    const released = player.triggerNoteOn(key);
    const active = player.triggerNoteOn({ ...key, pitch: 62 });
    await fetching.promise;
    player.triggerNoteOff(0, 60);
    data.reject(new Error("fixture fetch failure"));
    await Promise.all([released, assert.rejects(active, /fixture fetch failure/)]);
    assert.equal(counts.requests, 1);
    assert.deepEqual(
      messages.map((m) => m.type),
      ["noteOff"],
    );
    data.promise = Promise.resolve();
    await player.triggerNoteOn(key);
    assert.equal(counts.requests, 2);
    assert.equal(messages.at(-1)?.type, "noteOn");
  });

  it("drops a live note still waiting for a SoundFont when the timeline is replaced", async (t) => {
    const { player, workletReady, fetching, messages, data } = playback(t);
    workletReady.resolve();
    const song = createMidiSong({
      format: 0,
      division: 480,
      tracks: [{ events: [], endTick: 100 }],
    });
    const next = player.triggerNoteOn(key);
    await fetching.promise;
    await player.loadSong(song);
    data.resolve();
    await next;
    assert.deepEqual(
      messages.map((m) => m.type),
      ["loadTimeline"],
    );
  });

  it("cancels a released key but keeps other keys, other channels and a new press of the same key", async (t) => {
    const { player, workletReady, fetching, data, messages, counts } = playback(t);
    workletReady.resolve();
    const first = player.triggerNoteOn(key);
    await fetching.promise;
    const upper = player.triggerNoteOn({ ...key, pitch: 62 });
    const other = player.triggerNoteOn({ ...key, channel: 1 });
    player.triggerNoteOff(0, 60);
    const repeat = player.triggerNoteOn({ ...key, velocity: 64 });
    data.resolve();
    await Promise.all([first, upper, other, repeat]);
    const starts = messages
      .filter((m) => m.type === "noteOn")
      .map((m) => [m.channel, m.pitch, m.velocity]);
    assert.deepEqual(starts.sort(), [
      [0, 60, 64],
      [0, 62, 100],
      [1, 60, 100],
    ]);
    assert.equal(counts.requests, 1);
    assert.equal(messages.filter((m) => m.type === "loadSampleBank").length, 1);
  });

  it("drops late requests after panic, pause, seek or a temporary channel mute", async (t) => {
    const { player, workletReady, fetching, data, messages, counts } = playback(t);
    workletReady.resolve();
    const first = player.triggerNoteOn(key);
    await fetching.promise;
    player.panic();
    const second = player.triggerNoteOn({ ...key, pitch: 61 });
    player.pause();
    const third = player.triggerNoteOn({ ...key, pitch: 62 });
    player.seek(0);
    const fourth = player.triggerNoteOn({ ...key, pitch: 63 });
    player.setChannelMuted(0, true);
    player.setChannelMuted(0, false);
    data.resolve();
    await Promise.all([first, second, third, fourth]);
    assert.equal(
      messages.some((m) => m.type === "noteOn" || m.type === "loadSampleBank"),
      false,
    );
    await player.triggerNoteOn(key);
    assert.equal(counts.requests, 1);
    assert.deepEqual(
      messages.slice(-2).map((m) => m.type),
      ["loadSampleBank", "noteOn"],
    );
  });

  it("honors a release before the first worklet is ready for both SF2 and PSG", async (t) => {
    const { player, workletReady, messages, counts, data } = playback(t);
    const first = player.triggerNoteOn(key);
    const second = player.triggerNoteOn({ ...key, pitch: 61, psgWaveform: "triangle" });
    player.triggerNoteOff(0, 60);
    player.triggerNoteOff(0, 61);
    workletReady.resolve();
    data.resolve();
    await Promise.all([first, second]);
    assert.equal(
      messages.some((m) => m.type === "noteOn"),
      false,
    );
    assert.equal(counts.requests, 0);
  });

  it("does not connect an unfinished worklet or reopen the player after disposal", async (t) => {
    const { player, workletReady, messages, counts, data } = playback(t);
    const first = player.triggerNoteOn(key);
    await player.dispose();
    workletReady.resolve();
    data.resolve();
    await first;
    assert.equal(counts.nodes, 0);
    assert.equal(counts.closed, 1);
    await player.play();
    assert.equal(counts.contexts, 1);
    assert.equal(messages.length, 0);
  });

  it("closes a failed audio context and permits a retry", async (t) => {
    const close = Promise.withResolvers<void>();
    const { player, workletReady, counts } = playback(t, close.promise);
    const pending = player.ensureInitialized();
    const second = player.ensureInitialized();
    workletReady.reject(new Error("fixture module failure"));
    let rejected = false;
    const result = Promise.all(
      [pending, second].map(async (p) => {
        await assert.rejects(p, /fixture module failure/);
        rejected = true;
      }),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    const rejectedBeforeCleanup = rejected;
    close.resolve();
    await result;
    assert.equal(rejectedBeforeCleanup, false);
    assert.equal(counts.closed, 1);
    assert.equal(counts.nodes, 0);
    workletReady.promise = Promise.resolve();
    await player.ensureInitialized();
    assert.deepEqual(counts, { contexts: 2, closed: 1, nodes: 1, requests: 0 });
  });
});
