import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { createMidiSong } from "@/lib/midi";
import { TimelineReader, timelineBuffers } from "../../public/worklets/midi-timeline.js";
import { MidiPlayer } from "./midi-player";
import { key, mockAudio, oneNote } from "./player-fixture";
import type { PlaybackStatus, WorkletInboundMessage, WorkletOutboundMessage } from "./protocol";

function playback(
  t: TestContext,
  options: Parameters<typeof mockAudio>[1] & { failure?: (error: Error) => void } = {},
) {
  const audio = mockAudio(t, options);
  const player = new MidiPlayer({ onFailure: options.failure });
  t.after(() => player.dispose());
  return { ...audio, player };
}

async function blockedPlayback(t: TestContext) {
  let blocked = true;
  const resuming = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  const { player, workletReady, messages } = playback(t, {
    async resume() {
      if (blocked) throw new Error("blocked");
      resuming.resolve();
      return resumed.promise;
    },
  });
  workletReady.resolve();
  await assert.rejects(
    player.loadSong(oneNote(480), { psgByChannel: new Map([[0, "triangle"]]) }),
    /blocked/,
  );
  blocked = false;
  return { player, messages, resuming, resumed };
}

describe("MidiPlayer while a SoundFont or worklet is loading", () => {
  it("preserves only the latest initial controls for each setting and channel", async (t) => {
    const { player, workletReady, messages } = playback(t);
    player.setMasterGain(0.7);
    player.setLoop(true);
    player.setChannelMuted(0, true);
    const pending = player.resume();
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
    await player.resume();
    assert.equal(messages.length, 6);
  });

  it("keeps notes pressed during mute silent if unmuted before loading completes", async (t) => {
    const { player, workletReady, messages, data, counts } = playback(t);
    player.setChannelMuted(0, true);
    const first = player.pressNote(key).ready;
    player.setChannelMuted(0, false);
    workletReady.resolve();
    await player.resume();
    player.setChannelMuted(1, true);
    const second = player.pressNote({ ...key, channel: 1 }).ready;
    player.setChannelMuted(1, false);
    data.resolve();
    await Promise.all([first, second]);
    assert.equal(
      messages.some((m) => m.type === "noteOn"),
      false,
    );
    assert.equal(counts.requests, 0);
    await player.pressNote({ ...key, channel: 1 }).ready;
    assert.equal(messages.at(-1)?.type, "noteOn");
  });

  it("sends silent keys to the controller state without transferring an unused bank", async (t) => {
    const { player, workletReady, messages, data } = playback(t);
    workletReady.resolve();
    data.resolve();
    await player.pressNote({ ...key, program: 1 }).ready;
    assert.deepEqual(messages, [{ type: "noteOn", ...key, voices: [], isDrum: false }]);
  });

  it("cancels a pending key on zero velocity and reuses the fetch for the next press", async (t) => {
    const { player, workletReady, fetching, messages, data, counts } = playback(t);
    workletReady.resolve();
    const first = player.pressNote(key).ready;
    await fetching.promise;
    await player.pressNote({ ...key, velocity: 0 }).ready;
    data.resolve();
    await first;
    assert.equal(messages.length, 0);
    await player.pressNote(key).ready;
    await player.pressNote({ ...key, velocity: 0 }).ready;
    assert.equal(counts.requests, 1);
    assert.deepEqual(
      messages.map((m) => m.type),
      ["loadSampleBank", "noteOn", "noteOff"],
    );
  });

  it("reports a shared fetch failure only to active requests and retries on the next press", async (t) => {
    const { player, workletReady, fetching, messages, data, counts } = playback(t);
    workletReady.resolve();
    const released = player.pressNote(key);
    const active = player.pressNote({ ...key, pitch: 62 }).ready;
    await fetching.promise;
    released.release();
    data.reject(new Error("fixture fetch failure"));
    await Promise.all([released.ready, assert.rejects(active, /fixture fetch failure/)]);
    assert.equal(counts.requests, 1);
    assert.equal(messages.length, 0);
    data.promise = Promise.resolve();
    await player.pressNote(key).ready;
    assert.equal(counts.requests, 2);
    assert.equal(messages.at(-1)?.type, "noteOn");
  });

  it("never lets a late SoundFont replace a newer live press of the same key", async (t) => {
    const { player, workletReady, fetching, messages, data } = playback(t);
    workletReady.resolve();
    const old = player.pressNote(key).ready;
    await fetching.promise;
    await player.pressNote({ ...key, velocity: 76, psgWaveform: "triangle" }).ready;
    data.resolve();
    await old;
    assert.deepEqual(
      messages.map((m) => m.type),
      ["noteOn"],
    );
    assert.equal(messages[0].type === "noteOn" && messages[0].velocity, 76);
  });

  it("sends live presses, mutes and releases to the chosen MIDI port", async (t) => {
    const { player, workletReady, messages } = playback(t);
    workletReady.resolve();
    const params = { ...key, psgWaveform: "triangle" as const };
    const a = player.pressNote(params);
    await a.ready;
    const b = player.pressNote({ ...params, port: 255 });
    await b.ready;
    player.setChannelMuted(4080, true);
    b.release();
    a.release();
    assert.deepEqual(
      messages.map((m) => [m.type, "channel" in m ? m.channel : null]),
      [
        ["noteOn", 0],
        ["noteOn", 4080],
        ["setChannelMuted", 4080],
        ["noteOff", 0],
      ],
    );
  });

  it("ignores invalid live input even when it aliases the index of a valid press", async (t) => {
    const { player, workletReady, messages } = playback(t);
    workletReady.resolve();
    const params = { ...key, channel: 1, pitch: 0, psgWaveform: "triangle" as const };
    const held = player.pressNote(params);
    await held.ready;
    for (const invalid of [
      { channel: 0, pitch: 128 },
      { channel: 2, pitch: -128, velocity: 0 },
      { channel: 0.5, pitch: 64 },
      { channel: 16 },
      { port: -1 },
      { port: 256 },
      { port: 0.5 },
      { velocity: NaN },
      { velocity: 128 },
      { velocity: -1 },
    ]) {
      const note = player.pressNote({ ...params, ...invalid });
      await note.ready;
      note.release();
    }
    assert.deepEqual(
      messages.map((m) => m.type),
      ["noteOn"],
    );
    held.release();
    assert.deepEqual(
      messages.map((m) => m.type),
      ["noteOn", "noteOff"],
    );
  });

  it("ignores a late release from another device or an earlier preview of the same key", async (t) => {
    const { player, workletReady, messages } = playback(t);
    workletReady.resolve();
    const params = { ...key, psgWaveform: "triangle" as const };
    const old = player.pressNote(params);
    await old.ready;
    const current = player.pressNote(params);
    await current.ready;
    old.release();
    assert.deepEqual(
      messages.map((m) => m.type),
      ["noteOn", "noteOn"],
    );
    current.release();
    current.release();
    assert.deepEqual(
      messages.map((m) => m.type),
      ["noteOn", "noteOn", "noteOff"],
    );
  });

  it("lets a preview end while a new press of the same key is fetching its SoundFont", async (t) => {
    const { player, workletReady, messages, fetching, data } = playback(t);
    workletReady.resolve();
    const preview = player.pressNote({ ...key, psgWaveform: "triangle" });
    await preview.ready;
    const current = player.pressNote(key);
    await fetching.promise;
    preview.release();
    preview.release();
    assert.deepEqual(
      messages.map((m) => m.type),
      ["noteOn", "noteOff"],
    );
    data.resolve();
    await current.ready;
    preview.release();
    assert.equal(messages.at(-1)?.type, "noteOn");
    current.release();
    assert.deepEqual(
      messages.map((m) => m.type),
      ["noteOn", "noteOff", "loadSampleBank", "noteOn", "noteOff"],
    );
  });

  it("releases a previous voice if a replacement fails before its own timer fires", async (t) => {
    const { player, workletReady, messages, fetching, data } = playback(t);
    workletReady.resolve();
    const old = player.pressNote({ ...key, psgWaveform: "triangle" });
    await old.ready;
    const current = player.pressNote(key);
    await fetching.promise;
    assert.deepEqual(
      messages.map((m) => m.type),
      ["noteOn"],
    );
    data.reject(new Error("fixture unavailable"));
    await assert.rejects(current.ready, /fixture unavailable/);
    old.release();
    current.release();
    assert.deepEqual(
      messages.map((m) => m.type),
      ["noteOn", "noteOff"],
    );
  });

  it("invalidates releases when a timeline or stop has silenced the old key", async (t) => {
    const { player, workletReady, messages } = playback(t);
    workletReady.resolve();
    const params = { ...key, psgWaveform: "triangle" as const };
    for (const reset of [
      () => player.pause(),
      () => player.seek(0),
      () => player.unload(),
      () => {
        player.setChannelMuted(0, true);
        player.setChannelMuted(0, false);
      },
      () => player.loadSong(oneNote(480), { psgByChannel: new Map([[0, "triangle"]]) }),
    ]) {
      const old = player.pressNote(params);
      await old.ready;
      await reset();
      const current = player.pressNote(params);
      await current.ready;
      old.release();
      assert.equal(messages.at(-1)?.type, "noteOn");
      current.release();
      assert.equal(messages.at(-1)?.type, "noteOff");
    }
  });

  it("cancels the live request when a first song starts sharing its pending SoundFont", async (t) => {
    const { player, workletReady, fetching, messages, data, counts } = playback(t);
    workletReady.resolve();
    const old = player.pressNote(key).ready;
    await fetching.promise;
    const song = player.loadSong(oneNote(480));
    data.resolve();
    await Promise.all([old, song]);
    assert.deepEqual(
      messages.map((m) => m.type),
      ["loadSampleBank", "loadTimeline", "play"],
    );
    assert.equal(counts.requests, 1);
  });

  it("clears sounding previews before the first song's load can fail", async (t) => {
    const { player, workletReady, fetching, messages, data } = playback(t);
    workletReady.resolve();
    await player.pressNote({ ...key, psgWaveform: "triangle" }).ready;
    const song = player.loadSong(oneNote(480));
    await fetching.promise;
    const reset = messages.at(-1);
    data.reject(new Error("fixture fetch failure"));
    await assert.rejects(song, /fixture fetch failure/);
    assert.deepEqual(reset, {
      type: "loadTimeline",
      playbackId: 0,
      timeline: null,
    });
    assert.equal(messages.length, 2);
  });

  it("drops a live note still waiting for a SoundFont when the timeline is replaced", async (t) => {
    const { player, workletReady, fetching, messages, data } = playback(t);
    workletReady.resolve();
    const song = createMidiSong({
      format: 0,
      division: 480,
      tracks: [{ events: [], endTick: 100 }],
    });
    const next = player.pressNote(key).ready;
    await fetching.promise;
    await player.loadSong(song);
    data.resolve();
    await next;
    assert.deepEqual(
      messages.map((m) => m.type),
      ["loadTimeline", "play"],
    );
  });

  it("cancels a released key but keeps other keys, other channels and a new press of the same key", async (t) => {
    const { player, workletReady, fetching, data, messages, counts } = playback(t);
    workletReady.resolve();
    const first = player.pressNote(key);
    await fetching.promise;
    const upper = player.pressNote({ ...key, pitch: 62 }).ready;
    const other = player.pressNote({ ...key, channel: 1 }).ready;
    first.release();
    const repeat = player.pressNote({ ...key, velocity: 64 }).ready;
    data.resolve();
    await Promise.all([first.ready, upper, other, repeat]);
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

  it("drops late requests after release, pause, seek or a temporary channel mute", async (t) => {
    const { player, workletReady, fetching, data, messages, counts } = playback(t);
    workletReady.resolve();
    const first = player.pressNote(key);
    await fetching.promise;
    const second = player.pressNote({ ...key, pitch: 61 }).ready;
    first.release();
    player.pause();
    const third = player.pressNote({ ...key, pitch: 62 }).ready;
    player.seek(0);
    const fourth = player.pressNote({ ...key, pitch: 63 }).ready;
    player.setChannelMuted(0, true);
    player.setChannelMuted(0, false);
    data.resolve();
    await Promise.all([first.ready, second, third, fourth]);
    assert.equal(
      messages.some((m) => m.type === "noteOn" || m.type === "loadSampleBank"),
      false,
    );
    await player.pressNote(key).ready;
    assert.equal(counts.requests, 1);
    assert.deepEqual(
      messages.slice(-2).map((m) => m.type),
      ["loadSampleBank", "noteOn"],
    );
  });

  it("honors a release before the first worklet is ready for both SF2 and PSG", async (t) => {
    const { player, workletReady, messages, counts, data } = playback(t);
    const first = player.pressNote(key);
    const second = player.pressNote({ ...key, pitch: 61, psgWaveform: "triangle" });
    first.release();
    second.release();
    workletReady.resolve();
    data.resolve();
    await Promise.all([first.ready, second.ready]);
    assert.equal(
      messages.some((m) => m.type === "noteOn"),
      false,
    );
    assert.equal(counts.requests, 0);
  });

  it("does not connect an unfinished worklet or reopen the player after disposal", async (t) => {
    const { player, workletReady, messages, counts, data } = playback(t);
    const first = player.pressNote(key).ready;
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

  it("starts resume during the gesture for live input and autoplay, before the module is loaded", async (t) => {
    for (const action of ["live", "autoplay"] as const) {
      await t.test(action, async (t) => {
        let resumes = 0;
        const { player, workletReady, data, counts } = playback(t, {
          resume: async () => {
            resumes++;
          },
        });
        const request =
          action === "live" ? player.pressNote(key).ready : player.loadSong(oneNote(480));
        const immediate = resumes;
        assert.equal(counts.nodes, 0);
        workletReady.resolve();
        data.resolve();
        await request;
        assert.equal(immediate, 1);
        assert.equal(resumes, 1);
      });
    }
  });

  it("settles a cancelled play without waiting for browser permission", async (t) => {
    const { player, messages, resumed } = await blockedPlayback(t);
    let cancelled = false;
    const pending = player.play().then((result) => {
      cancelled = !result;
    });
    player.pause();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const stopped = cancelled;
    resumed.reject(new Error("permission denied after cancellation"));
    await pending;
    assert.ok(stopped);
    assert.equal(messages.at(-1)?.type, "pause");
  });

  it("unloads a timeline and clears channel mutes without reopening a Worklet", async (t) => {
    const { player, workletReady, messages, data, counts } = playback(t);
    workletReady.resolve();
    data.resolve();
    player.setChannelMuted(8, true);
    await player.loadSong(oneNote(480));
    player.unload();
    assert.equal(await player.play(), false);
    assert.equal(messages.findLast((m) => m.type === "loadTimeline")?.playbackId, 0);
    assert.equal(messages.findLast((m) => m.type === "setChannelMuted")?.muted, false);
    await player.pressNote({ ...key, channel: 8 }).ready;
    assert.equal(messages.at(-1)?.type, "noteOn");
    assert.equal(counts.nodes, 1);
    assert.equal(counts.requests, 1);
  });

  it("disconnects a failed processor once and ignores messages after disposal", async (t) => {
    const errors: Error[] = [];
    const { player, workletReady, counts, nodes, port } = playback(t, {
      failure: (e) => errors.push(e),
    });
    workletReady.resolve();
    await player.resume();
    const fail = nodes[0].onprocessorerror;
    assert.ok(fail);
    fail();
    fail();
    await player.dispose();
    assert.equal(errors.length, 1);
    assert.equal(counts.closed, 1);
    assert.equal(port.onmessage, null);
  });

  it("closes a failed audio context and permits a retry", async (t) => {
    const close = Promise.withResolvers<void>();
    const { player, workletReady, counts } = playback(t, { close: close.promise });
    const pending = player.resume();
    const second = player.resume();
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
    await player.resume();
    assert.deepEqual(counts, { contexts: 2, closed: 1, nodes: 1, requests: 0 });
  });

  it("shares the registered PCM across stops, replacements and live input on the same worklet", async (t) => {
    const { player, workletReady, data, counts, messages } = playback(t);
    workletReady.resolve();
    data.resolve();
    await player.loadSong(oneNote(480));
    player.pause();
    player.unload();
    await player.loadSong(oneNote(960));
    const live = player.pressNote(key);
    await live.ready;
    live.release();
    assert.equal(counts.requests, 1);
    assert.equal(counts.nodes, 1);
    assert.deepEqual(
      messages.map((message) => message.type),
      [
        "loadSampleBank",
        "loadTimeline",
        "play",
        "pause",
        "loadTimeline",
        "loadTimeline",
        "play",
        "noteOn",
        "noteOff",
      ],
    );
    const note = messages.find((message) => message.type === "noteOn");
    assert.ok(note?.voices.length);
  });

  it("transfers each PCM buffer once and keeps the bank usable for other songs and live keys", async (t) => {
    const { player, port, workletReady, data, counts } = playback(t);
    const received: WorkletInboundMessage[] = [];
    const sent: Float32Array[] = [];
    const transferred: ArrayBuffer[] = [];
    t.mock.method(
      port,
      "postMessage",
      (m: WorkletInboundMessage, transfer: Transferable[] = []) => {
        if (m.type === "loadSampleBank") sent.push(m.sampleData);
        if (m.type === "loadTimeline" && m.timeline)
          transferred.push(...timelineBuffers(m.timeline).filter((buffer) => buffer.byteLength));
        received.push(structuredClone(m, { transfer }));
      },
    );
    workletReady.resolve();
    data.resolve();
    await player.loadSong(oneNote(480));
    await player.loadSong(oneNote(960));
    await player.pressNote({ ...key, pitch: 65 }).ready;

    assert.equal(sent.length, 1);
    assert.equal(sent[0].byteLength, 0);
    assert.equal(counts.requests, 1);
    const bank = received.find((m) => m.type === "loadSampleBank");
    assert.ok(bank);
    assert.ok(bank.sampleData.some((x) => x !== 0));
    assert.ok(transferred.length > 0 && transferred.every((buffer) => buffer.byteLength === 0));
    const notes = received.flatMap((m) => {
      if (m.type !== "loadTimeline" || !m.timeline) return [];
      const reader = new TimelineReader(m.timeline);
      return Array.from(reader.times, (_, i) => ({ ...reader.read(i) })).filter(
        (event) => event.type === "noteOn",
      );
    });
    assert.equal(notes.length, 2);
    assert.deepEqual(notes[1].voices, notes[0].voices);
    const live = received.find((m) => m.type === "noteOn");
    assert.ok(live?.voices.length);
    assert.equal(live.voices[0].bankKey, bank.bankKey);
  });

  it("cancels unshared SoundFonts immediately on replacement, autoplay cancellation and disposal", async (t) => {
    const { player, requests, workletReady, messages, data } = playback(t);
    workletReady.resolve();
    for (const action of ["replace", "pause", "unload", "dispose"] as const) {
      const count = requests.length;
      const song = player.loadSong(oneNote(480));
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(requests.length, count + 1);
      const request = requests[count];
      assert.equal(request.aborted, false);
      if (action === "replace") {
        await player.loadSong(oneNote(960), { psgByChannel: new Map([[0, "triangle"]]) });
      } else {
        await player[action]();
      }
      assert.equal(request.aborted, true);
      assert.equal(await song, false);
    }
    data.resolve();
    assert.equal(messages.filter((m) => m.type === "play").length, 1);
    assert.equal(
      messages.some((m) => m.type === "loadSampleBank"),
      false,
    );
  });

  it("never sends a stale SoundFont or replaces a newer timeline after a delayed fetch", async (t) => {
    const { player, workletReady, fetching, data, messages } = playback(t);
    workletReady.resolve();
    const older = player.loadSong(oneNote(480));
    await fetching.promise;
    await player.loadSong(oneNote(960), { psgByChannel: new Map([[0, "triangle"]]) });
    const live = player.pressNote(key).ready;
    data.resolve();
    await Promise.all([older, live]);
    assert.deepEqual(
      messages.map((m) => m.type),
      ["loadTimeline", "play", "loadSampleBank", "noteOn"],
    );
    const song = messages.find((m) => m.type === "loadTimeline");
    assert.ok(song?.timeline);
    assert.equal(song.timeline.durationSeconds, 1);
    assert.equal(song.timeline.index.overwritten.length, song.timeline.arrays.times.length);
  });

  it("rejects a late edit across song changes, pauses and newer loop updates without caller cancellation", async (t) => {
    for (const operation of ["replace", "pause", "update"]) {
      await t.test(operation, async (t) => {
        const { player, workletReady, fetching, data, messages } = playback(t);
        workletReady.resolve();
        const psg = { psgByChannel: new Map([[0, "triangle" as const]]) };
        await player.loadSong(oneNote(1920), psg);
        const options = {
          nextLoop: true,
          signal: new AbortController().signal,
          tempo: { ratio: 1, until: 2 },
        };
        const older = player.updateSong(oneNote(1920), options);
        await fetching.promise;
        if (operation === "replace") await player.loadSong(oneNote(960), psg);
        else if (operation === "pause") player.pause();
        else assert.ok(await player.updateSong(oneNote(1920), { ...options, ...psg }));
        data.resolve();
        assert.equal(await older, false);
        assert.equal(
          messages.filter((m) => m.type === "updateTimeline").length,
          operation === "update" ? 1 : 0,
        );
      });
    }
  });

  it("matches key reports to audible time across a loop and clears them on seek", async (t) => {
    const { player, port, workletReady, messages } = playback(t);
    workletReady.resolve();
    await player.loadSong(oneNote(480), {
      psgByChannel: new Map([[0, "triangle"]]),
      reportKeys: true,
    });
    assert.equal(messages.find((m) => m.type === "loadTimeline")?.reportKeys, true);
    const { playbackId } = messages.find((m) => m.type === "play")!;
    const send = (position: number, pitch: number) =>
      port.onmessage?.(
        new MessageEvent("message", {
          data: {
            type: "status",
            playbackId,
            currentTime: position % 0.5,
            durationSeconds: 0.5,
            playing: true,
            ended: false,
            activeVoices: 1,
            clock: { position, contextTime: position, tempoScale: 1 },
            keyChannels: new Int16Array(128).fill(1, pitch, pitch + 1),
          } satisfies WorkletOutboundMessage,
        }),
      );
    send(0.48, 60);
    send(0.51, 63);
    assert.equal(player.soundingKeysAt(0.47), null);
    assert.equal(player.soundingKeysAt(0.5)?.[60], 1);
    assert.equal(player.soundingKeysAt(0.52)?.[63], 1);
    player.seek(0.3);
    send(0.54, 65);
    assert.equal(player.soundingKeysAt(0.56), null);
  });

  it("ignores old position reports and blocks replay of the previous sound after a failed load", async (t) => {
    const { player, port, workletReady, fetching, data, messages } = playback(t);
    const reports: PlaybackStatus[] = [];
    player.subscribe((status) => reports.push(status));
    assert.equal(reports.at(-1)?.durationSeconds, 0);
    workletReady.resolve();
    const psg = { psgByChannel: new Map([[0, "triangle" as const]]) };
    await player.loadSong(oneNote(480), psg);
    const first = messages.find((m) => m.type === "play")!;
    const report = (playbackId: number, time: number) => {
      port.onmessage?.(
        new MessageEvent("message", {
          data: {
            type: "status",
            playbackId,
            currentTime: time,
            durationSeconds: 0.5,
            playing: true,
            ended: false,
            activeVoices: 1,
          } satisfies WorkletOutboundMessage,
        }),
      );
    };
    report(first.playbackId, 0.2);
    assert.equal(reports.at(-1)?.currentTime, 0.2);
    const pending = player.loadSong(oneNote(960));
    await fetching.promise;
    const beforeStale = reports.length;
    report(first.playbackId, 0.4);
    assert.equal(reports.length, beforeStale);
    assert.equal(reports.at(-1)?.currentTime, 0);
    assert.equal(reports.at(-1)?.durationSeconds, 1);
    data.reject(new Error("fixture fetch failure"));
    await assert.rejects(pending, /fixture fetch failure/);
    await player.play();
    report(first.playbackId, 0.5);
    assert.equal(reports.length, beforeStale);
    assert.equal(reports.at(-1)?.playing, false);
    assert.deepEqual(messages.at(-1), {
      type: "loadTimeline",
      playbackId: 0,
      timeline: null,
    });
    report(0, 0);
    assert.equal(reports.at(-1)?.activeVoices, 1);
    assert.equal(reports.at(-1)?.durationSeconds, 1);
    assert.equal(reports.at(-1)?.playing, false);
    data.promise = Promise.resolve();
    await player.loadSong(oneNote(480));
    const second = messages.findLast((m) => m.type === "play")!;
    assert.notEqual(second.playbackId, first.playbackId);
    report(second.playbackId, 0.1);
    report(first.playbackId, 0.4);
    assert.equal(reports.at(-1)?.currentTime, 0.1);
  });

  it("does not replay a newer paused song when an older autoplay load completes", async (t) => {
    const { player, workletReady, messages, fetching, data } = playback(t);
    const reports: PlaybackStatus[] = [];
    player.subscribe((status) => reports.push(status));
    workletReady.resolve();
    const old = player.loadSong(oneNote(480));
    await fetching.promise;
    await player.loadSong(oneNote(960), {
      psgByChannel: new Map([[0, "triangle"]]),
    });
    player.pause();
    data.resolve();
    await old;
    assert.deepEqual(
      messages.map((m) => m.type),
      ["loadTimeline", "play", "pause"],
    );
    assert.equal(reports.at(-1)?.durationSeconds, 1);
  });

  it("cancels autoplay on pause or unload during a fetch without disturbing a newer live note", async (t) => {
    for (const stop of ["pause", "unload"] as const) {
      await t.test(stop, async (t) => {
        const { player, workletReady, messages, fetching, data } = playback(t);
        workletReady.resolve();
        const old = player.loadSong(oneNote(480));
        await fetching.promise;
        player[stop]();
        const live = player.pressNote({ ...key, psgWaveform: "triangle" });
        await live.ready;
        data.resolve();
        await old;
        live.release();
        assert.deepEqual(
          messages.map((m) => m.type),
          [...(stop === "pause" ? ["pause"] : []), "noteOn", "noteOff"],
        );
      });
    }
  });

  it("applies the latest loop setting during autoplay loading and propagates a failed resume", async (t) => {
    const { player, workletReady, messages, fetching, data } = playback(t, {
      resume: async () => {
        throw new Error("fixture resume failure");
      },
    });
    workletReady.resolve();
    player.setLoop(true);
    const pending = player.loadSong(oneNote(480));
    await fetching.promise;
    player.setLoop(false);
    data.resolve();
    await assert.rejects(pending, /fixture resume failure/);
    assert.deepEqual(
      messages.filter((m) => m.type === "setLoop"),
      [
        { type: "setLoop", loop: true },
        { type: "setLoop", loop: false },
      ],
    );
    assert.equal(messages.at(-1)?.type, "loadTimeline");
  });

  it("silences an audition on a deferred seek while the song is fetching", async (t) => {
    const { player, workletReady, fetching, data, messages } = playback(t);
    workletReady.resolve();
    const pending = player.loadSong(oneNote(960));
    await fetching.promise;
    const note = player.pressNote({ ...key, psgWaveform: "triangle" });
    await note.ready;
    player.seek(0.5);
    const current = player.pressNote({ ...key, psgWaveform: "triangle" });
    await current.ready;
    note.release();
    assert.deepEqual(
      messages.map((m) => m.type),
      ["noteOn", "panic", "noteOn"],
    );
    current.release();
    assert.equal(messages.at(-1)?.type, "noteOff");
    data.resolve();
    assert.ok(await pending);
    assert.deepEqual(
      messages.slice(-2).map((m) => m.type),
      ["seek", "play"],
    );
    assert.equal(messages.find((m) => m.type === "seek")?.time, 0.5);
  });

  it("keeps a pause effective while the audio context is resuming", async (t) => {
    const { player, messages, resuming, resumed } = await blockedPlayback(t);
    const start = player.play();
    await resuming.promise;
    player.pause();
    resumed.resolve();
    await start;
    assert.deepEqual(
      messages.map((m) => m.type),
      ["loadTimeline", "pause"],
    );
    await player.play();
    assert.equal(messages.at(-1)?.type, "play");
  });
});

it("applies the Studio audition mix for PSG and SF2 without replacing automation during playback", async (t) => {
  const { player, workletReady, data, messages } = playback(t);
  workletReady.resolve();
  data.resolve();
  const params = { ...key, volume: 0, pan: 31, port: 2 };
  const synth = { ...params, psgWaveform: "triangle" as const };
  for (const request of [synth, params]) {
    const live = player.pressNote(request);
    await live.ready;
    assert.equal(messages.at(-1)?.type, "noteOn");
    assert.deepEqual(messages.slice(-3, -1), [
      { type: "cc", channel: 32, controller: 7, value: 0 },
      { type: "cc", channel: 32, controller: 10, value: 31 },
    ]);
    live.release();
  }
  await player.loadSong(oneNote(960));
  const before = messages.length;
  await player.pressNote({ ...synth, port: 0 }).ready;
  assert.deepEqual(
    messages.slice(before).map((m) => m.type),
    ["noteOn"],
  );
});
