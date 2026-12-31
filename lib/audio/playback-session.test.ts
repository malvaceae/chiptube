import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { createMidiSong, tempoEvent, TempoMap, type MidiSong } from "@/lib/midi";
import { PlaybackLoadError } from "./playback-error";
import { PlaybackManager } from "./playback-manager";
import { PlaybackSession } from "./playback-session";
import { key, mockAudio, oneNote } from "./player-fixture";
import type { WorkletOutboundMessage } from "./protocol";
import { TuneDisplay } from "./tune-display";

function setup(t: TestContext, options?: Parameters<typeof mockAudio>[1]) {
  const audio = mockAudio(t, options);
  audio.workletReady.resolve();
  const manager = new PlaybackManager();
  const mini = new PlaybackSession(manager, 0.75);
  const preview = new PlaybackSession(manager);
  t.after(() => manager.dispose());
  function report(playbackId: number, time: number, playing = true, ended = false) {
    audio.port.onmessage?.(
      new MessageEvent("message", {
        data: {
          type: "status",
          playbackId,
          currentTime: time,
          durationSeconds: 2,
          playing,
          ended,
          activeVoices: playing ? 1 : 0,
        } satisfies WorkletOutboundMessage,
      }),
    );
  }
  return { ...audio, manager, mini, preview, report };
}

function assertSeekAndPlay(messages: ReturnType<typeof mockAudio>["messages"], time: number) {
  const seek = messages.at(-2);
  assert.ok(seek?.type === "seek" && seek.playbackId > 0);
  assert.equal(seek.time, time);
  assert.deepEqual(messages.at(-1), { type: "play", playbackId: seek.playbackId + 1 });
}

const autoplay = { autoplay: true };
const psg = { autoplay: true, psgByChannel: new Map([[0, "triangle" as const]]) };
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("shared playback", { timeout: 5000 }, () => {
  it("uses the default gain and mutes only valid port and channel indices", async (t) => {
    const { preview, messages } = setup(t);
    for (const channel of [-1, 1.5, 4095, 4096, NaN]) preview.setChannelMuted(channel, true);
    assert.ok(await preview.load(oneNote(480), psg));
    assert.deepEqual(
      messages.filter((m) => m.type === "setChannelMuted"),
      [{ type: "setChannelMuted", channel: 4095, muted: true }],
    );
    assert.deepEqual(
      messages.findLast((m) => m.type === "setMasterGain"),
      {
        type: "setMasterGain",
        gain: 0.65,
      },
    );
  });

  it("keeps a prepared song after the browser blocks playback and retries on user input", async (t) => {
    let blocked = true;
    const { mini, messages } = setup(t, {
      async resume() {
        if (blocked) throw new DOMException("Audio disabled", "NotAllowedError");
      },
    });
    await mini.load(oneNote(960), { psgByChannel: psg.psgByChannel });
    assert.equal(await mini.play(), false);
    assert.equal(mini.getSnapshot().error?.name, "NotAllowedError");
    assert.equal(mini.getSnapshot().ready, true);
    assert.equal(mini.getSnapshot().starting, false);
    blocked = false;
    assert.ok(await mini.play());
    assert.equal(mini.getSnapshot().error, null);
    assert.equal(messages.filter((message) => message.type === "play").length, 1);
  });

  it("retries only the failed SoundFont without losing the song or cursor", async (t) => {
    const { mini, messages, data, counts } = setup(t);
    data.resolve();
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }), {
      times: 1,
    });
    await mini.load(oneNote(960));
    mini.seek(0.25);
    assert.equal(await mini.play(), false);
    const { ready, error, currentTime } = mini.getSnapshot();
    assert.equal(ready, true);
    assert.equal(currentTime, 0.25);
    assert.ok(error instanceof PlaybackLoadError && error.source === "soundFont");
    assert.equal(
      messages.some((message) => message.type === "play"),
      false,
    );
    assert.ok(await mini.play());
    assert.equal(mini.getSnapshot().error, null);
    assert.equal(counts.requests, 1);
    assertSeekAndPlay(messages, 0.25);
  });

  it("returns the cursor to the start on completion without seeking through the release", async (t) => {
    const { mini, data, messages, report } = setup(t);
    data.resolve();
    await mini.load(oneNote(1920), autoplay);
    const play = messages.at(-1);
    assert.ok(play?.type === "play");
    report(play.playbackId, 1.75, false);
    assert.equal(mini.getSnapshot().currentTime, 1.75);
    report(play.playbackId, 2, false, true);
    assert.equal(mini.getSnapshot().ended, true);
    assert.equal(mini.getSnapshot().currentTime, 0);
    assert.equal(messages.at(-1), play);
    mini.seek(2);
    assert.equal(mini.getSnapshot().currentTime, 2);
    assert.ok(await mini.play());
    assertSeekAndPlay(messages, 0);
    assert.equal(mini.getSnapshot().currentTime, 0);
  });

  it("checks access on cached playback and cannot start after cancellation or denial", async (t) => {
    const { mini, messages, data, contexts } = setup(t);
    data.resolve();
    await mini.load(oneNote(1920));
    const access = Promise.withResolvers<boolean>();
    const first = mini.play(() => access.promise);
    assert.equal(mini.getSnapshot().starting, true);
    assert.equal(contexts.length, 1);
    mini.pause();
    assert.equal(await first, false);
    access.resolve(true);
    await turn();
    assert.ok(!messages.some((m) => m.type === "play"));
    assert.equal(
      await mini.play(async () => {
        throw new Error("offline");
      }),
      false,
    );
    assert.equal(mini.getSnapshot().ready, true);
    assert.equal(await mini.play(async () => true), true);
    mini.pause();
    assert.equal(await mini.play(async () => false), false);
    assert.equal(mini.getSnapshot().ready, false);
    assert.equal(messages.filter((m) => m.type === "play").length, 1);
  });

  it("prepares without opening a context and switches owners without replacing the output or PCM", async (t) => {
    const { mini, preview, messages, counts, data, report } = setup(t);
    data.resolve();
    await mini.load(oneNote(1920));
    assert.equal(counts.contexts, 0);
    assert.equal(mini.getSnapshot().ready, true);
    assert.ok(await mini.play());
    const id = messages.find((m) => m.type === "play")!.playbackId;
    report(id, 0.36);
    await preview.load(async () => oneNote(960));
    assert.equal(mini.getSnapshot().playing, true);
    assert.equal(messages.at(-1)?.type, "play");
    assert.ok(await preview.play());
    assert.equal(mini.getSnapshot().playing, false);
    assert.equal(mini.getSnapshot().currentTime, 0.36);
    report(id, 1.5);
    assert.equal(preview.getSnapshot().currentTime, 0);
    assert.equal(preview.getSnapshot().durationSeconds, 1);
    assert.ok(await mini.play());
    assertSeekAndPlay(messages, 0.36);
    preview.stop();
    assert.equal(messages.at(-1)?.type, "play");
    assert.deepEqual(counts, { contexts: 1, nodes: 1, closed: 0, requests: 1 });
    assert.equal(messages.filter((m) => m.type === "loadSampleBank").length, 1);
  });

  it("applies only the selected owner's controls and last seek before the first note", async (t) => {
    const { mini, preview, messages, data, fetching } = setup(t);
    mini.setLoop(true);
    mini.setMasterGain(0.35);
    mini.setTempoScale(1.25);
    mini.setChannelMuted(32, true);
    await mini.load(oneNote(1920), psg);
    const pending = preview.load(oneNote(1920), autoplay);
    await fetching.promise;
    preview.seek(0.01);
    preview.seek(1.5);
    preview.setMasterGain(0.25);
    const size = messages.length;
    mini.setMasterGain(0);
    mini.seek(0.4);
    mini.pause();
    assert.equal(size, messages.length);
    data.resolve();
    assert.ok(await pending);
    assert.deepEqual(
      messages.findLast((m) => m.type === "setMasterGain"),
      { type: "setMasterGain", gain: 0.25 },
    );
    assert.deepEqual(
      messages.findLast((m) => m.type === "setLoop"),
      { type: "setLoop", loop: false },
    );
    assert.deepEqual(
      messages.findLast((m) => m.type === "setTempoScale"),
      { type: "setTempoScale", tempoScale: 1 },
    );
    assert.deepEqual(
      messages.findLast((m) => m.type === "setChannelMuted"),
      { type: "setChannelMuted", channel: 32, muted: false },
    );
    assertSeekAndPlay(messages, 1.5);
    await mini.play();
    assert.deepEqual(
      messages.findLast((m) => m.type === "setMasterGain"),
      { type: "setMasterGain", gain: 0 },
    );
    assert.deepEqual(
      messages.findLast((m) => m.type === "setChannelMuted"),
      { type: "setChannelMuted", channel: 32, muted: true },
    );
    assertSeekAndPlay(messages, 0.4);
  });

  it("keeps the last requested tick across tempo edits while the first bank is loading", async (t) => {
    const { preview, messages, fetching, data, counts } = setup(t);
    const song = (tempo: number) =>
      createMidiSong({
        format: 0,
        division: 480,
        tracks: [
          {
            endTick: 7680,
            events: [
              tempoEvent(0, tempo),
              { type: "noteOn", tick: 0, ...key },
              tempoEvent(1920, 750000),
            ],
          },
        ],
      });
    const edit = { autoplay: true, keepStartTick: true };
    const first = preview.load(song(500000), autoplay);
    preview.seek(1);
    await fetching.promise;
    const second = preview.load(song(1000000), edit);
    assert.equal(preview.getSnapshot().currentTime, 2);
    preview.seek(7);
    const latest = preview.load(song(250000), edit);
    assert.equal(preview.getSnapshot().currentTime, 4);
    data.resolve();
    assert.deepEqual(await Promise.all([first, second, latest]), [false, false, true]);
    assert.equal(counts.requests, 1);
    assert.equal(messages.filter((m) => m.type === "play").length, 1);
    assertSeekAndPlay(messages, 4);
  });

  it("discards a pending start after stopping or selecting another song", async (t) => {
    for (const operation of ["stop", "replace"]) {
      await t.test(operation, async (t) => {
        const { preview, messages, fetching, data } = setup(t);
        const first = preview.load(oneNote(1920), autoplay);
        preview.seek(1);
        await fetching.promise;
        const changed = preview.load(oneNote(1920), { ...autoplay, keepStartTick: true });
        if (operation === "stop") preview.stop();
        else assert.ok(await preview.load(oneNote(960), psg));
        data.resolve();
        assert.deepEqual(await Promise.all([first, changed]), [false, false]);
        assert.equal(await preview.load(oneNote(1920), { ...psg, keepStartTick: true }), false);
        assert.equal(preview.getSnapshot().currentTime, 0);
        assert.equal(preview.getSnapshot().durationSeconds, operation === "stop" ? 0 : 1);
        assert.equal(
          messages.filter((m) => m.type === "play").length,
          operation === "stop" ? 0 : 1,
        );
        assert.ok(!messages.some((m) => m.type === "seek"));
      });
    }
  });

  it("discards metadata that arrives after another selection, a pause, or an unmount", async (t) => {
    const { mini, preview, messages, counts } = setup(t);
    for (const action of ["replace", "pause", "stop", "switch"] as const) {
      const detail = Promise.withResolvers<MidiSong>();
      let aborted = false;
      const old = mini.load((signal) => {
        signal.addEventListener("abort", () => {
          aborted = true;
        });
        return detail.promise;
      }, autoplay);
      assert.ok(mini.getSnapshot().starting);
      if (action === "replace") await mini.load(oneNote(960), psg);
      else if (action === "switch") await preview.load(oneNote(960), psg);
      else mini[action]();
      assert.equal(aborted, true);
      assert.equal(await old, false);
      const sent = messages.length;
      detail.reject(new Error("late metadata error"));
      await turn();
      assert.equal(messages.length, sent);
      assert.equal(mini.getSnapshot().error, null);
      assert.equal(mini.getSnapshot().starting, false);
      assert.equal(mini.getSnapshot().loading, false);
      assert.equal(mini.getSnapshot().ready, action === "replace");
    }
    assert.equal(counts.requests, 0);
    assert.equal(messages.filter((m) => m.type === "play").length, 2);
  });

  it("keeps a later local file when the earlier Blob finishes last and never takes audio for a failed preparation", async (t) => {
    const { mini, preview, messages } = setup(t);
    await mini.load(oneNote(1920), psg);
    const pending = Promise.withResolvers<MidiSong>();
    const first = preview.load(() => pending.promise);
    const second = preview.load(async () => oneNote(960));
    assert.ok(await second);
    pending.resolve(oneNote(480));
    assert.equal(await first, false);
    assert.equal(preview.getSnapshot().durationSeconds, 1);
    assert.equal(
      await preview.load(async () => {
        throw new Error("invalid example");
      }),
      false,
    );
    assert.equal(preview.getSnapshot().ready, false);
    assert.equal(preview.getSnapshot().error?.message, "invalid example");
    assert.equal(await preview.play(), false);
    assert.ok(mini.getSnapshot().playing);
    assert.equal(messages.at(-1)?.type, "play");
  });

  it("cancels a starting song and an old live key during handoff without releasing the new key", async (t) => {
    const { mini, preview, data, messages, fetching, requests } = setup(t);
    const pending = mini.load(oneNote(1920), autoplay);
    await fetching.promise;
    const old = preview.pressNote({ ...key, psgWaveform: "triangle" });
    await old.ready;
    assert.equal(await pending, false);
    assert.equal(requests[0].aborted, true);
    data.resolve();
    const current = mini.pressNote(key);
    await current.ready;
    old.release();
    assert.equal(messages.at(-1)?.type, "noteOn");
    current.release();
    assert.equal(messages.at(-1)?.type, "noteOff");
    assert.equal(
      messages.some((m) => m.type === "play"),
      false,
    );
  });

  it("keeps a pending audition bank for an immediately loaded song from the same session", async (t) => {
    const { preview, fetching, data, counts, messages, requests } = setup(t);
    const note = preview.pressNote(key);
    await fetching.promise;
    const pending = preview.load(oneNote(960), autoplay);
    await turn();
    assert.equal(requests[0].aborted, false);
    data.resolve();
    await note.ready;
    assert.ok(await pending);
    assert.equal(counts.requests, 1);
    assert.equal(
      messages.some((m) => m.type === "noteOn"),
      false,
    );
  });

  for (const target of ["song", "live"] as const) {
    it(`hands off an in-flight SoundFont once when a new ${target} request needs it`, async (t) => {
      const { mini, preview, messages, data, requests, fetching, counts } = setup(t);
      await preview.load(oneNote(960));
      const old = mini.load(oneNote(480), autoplay);
      await fetching.promise;
      const next = target === "song" ? preview.play() : preview.pressNote(key).ready;
      assert.equal(await old, false);
      await turn();
      assert.equal(counts.requests, 1);
      assert.equal(requests[0].aborted, false);
      data.resolve();
      await next;
      assert.equal(messages.filter((m) => m.type === "loadSampleBank").length, 1);
      assert.deepEqual(
        messages.filter((m) => m.type === "play" || m.type === "noteOn").map((m) => m.type),
        [target === "song" ? "play" : "noteOn"],
      );
      assert.equal(mini.getSnapshot().playing, false);
    });
  }

  it("stops waiting for a live key on handoff and cancels its unshared SoundFont", async (t) => {
    const { mini, preview, messages, requests, fetching, data } = setup(t);
    const keyPress = preview.pressNote(key);
    await fetching.promise;
    await mini.load(oneNote(960), psg);
    assert.equal(requests[0].aborted, true);
    await keyPress.ready;
    data.resolve();
    await turn();
    assert.equal(
      messages.some((m) => m.type === "noteOn" || m.type === "loadSampleBank"),
      false,
    );
    assert.ok(mini.getSnapshot().playing);
  });

  it("cancels both the song and the audition sharing a fetch only when the owner stops", async (t) => {
    const { preview, requests, fetching, data } = setup(t);
    const pending = preview.load(oneNote(960), autoplay);
    await fetching.promise;
    const note = preview.pressNote(key);
    await turn();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].aborted, false);
    preview.stop();
    assert.equal(requests[0].aborted, true);
    assert.equal(await pending, false);
    await note.ready;
    data.resolve();
  });

  it("finishes a cancelled live press even if audio activation is pending", async (t) => {
    const permission = Promise.withResolvers<void>();
    const { preview, messages } = setup(t, { resume: () => permission.promise });
    let ready = false;
    const press = preview.pressNote(key);
    void press.ready.then(() => {
      ready = true;
    });
    preview.stop();
    await turn();
    permission.resolve();
    assert.ok(ready);
    await turn();
    assert.equal(
      messages.some((m) => m.type === "noteOn"),
      false,
    );
  });

  it("resumes from a gesture even while waiting for metadata and never autoplays a cancelled request", async (t) => {
    let attempts = 0;
    const permission = Promise.withResolvers<void>();
    const { mini, messages, contexts } = setup(t, {
      resume() {
        attempts++;
        return permission.promise;
      },
    });
    const source = Promise.withResolvers<MidiSong>();
    const pending = mini.load(() => source.promise, autoplay);
    assert.equal(attempts, 1);
    mini.stop();
    assert.equal(await pending, false);
    permission.resolve();
    source.resolve(oneNote(480));
    await turn();
    assert.equal(contexts[0].state, "suspended");
    assert.equal(
      messages.some((m) => m.type === "play"),
      false,
    );
  });

  it("rejects a status still in transit when the position changes within the same song", async (t) => {
    const { mini, messages, report } = setup(t);
    await mini.load(oneNote(1920), psg);
    const id = messages.find((m) => m.type === "play")!.playbackId;
    report(id, 0.5);
    mini.seek(1.4);
    report(id, 0.6);
    assert.equal(mini.getSnapshot().currentTime, 1.4);
    const seek = messages.findLast((m) => m.type === "seek")!;
    report(seek.playbackId, 1.41);
    assert.equal(mini.getSnapshot().currentTime, 1.41);
    mini.pause();
    const pause = messages.findLast((m) => m.type === "pause")!;
    mini.seek(0.2);
    report(pause.playbackId, 1.45, false);
    assert.equal(mini.getSnapshot().currentTime, 0.2);
    await mini.play();
    report(pause.playbackId, 1.46, false);
    assert.ok(mini.getSnapshot().playing);
    assert.equal(mini.getSnapshot().currentTime, 0.2);
  });

  it("keeps a downloaded song when the parallel audio activation fails after parsing", async (t) => {
    let attempts = 0;
    const permission = Promise.withResolvers<void>();
    const { mini, messages } = setup(t, {
      async resume() {
        if (++attempts === 1) await permission.promise;
      },
    });
    const source = Promise.withResolvers<MidiSong>();
    const pending = mini.load(() => source.promise, psg);
    source.resolve(oneNote(960));
    await turn();
    permission.reject(new Error("activation denied"));
    assert.equal(await pending, false);
    assert.equal(mini.getSnapshot().error?.message, "activation denied");
    assert.equal(mini.getSnapshot().ready, true);
    assert.equal(mini.getSnapshot().starting, false);
    assert.equal(mini.getSnapshot().loading, false);
    assert.equal(mini.getSnapshot().durationSeconds, 1);
    assert.ok(await mini.play());
    assert.equal(mini.getSnapshot().error, null);
    assert.equal(messages.filter((m) => m.type === "play").length, 1);
  });

  it("keeps the prepared song after a rejected activation and retries on the next gesture", async (t) => {
    let attempts = 0;
    const { mini, messages, counts } = setup(t, {
      async resume() {
        if (++attempts === 1) throw new Error("activation denied");
      },
    });
    await mini.load(oneNote(960), { psgByChannel: psg.psgByChannel });
    assert.equal(await mini.play(), false);
    assert.equal(mini.getSnapshot().error?.message, "activation denied");
    assert.equal(mini.getSnapshot().ready, true);
    assert.equal(mini.getSnapshot().playing, false);
    assert.equal(
      messages.some((m) => m.type === "play"),
      false,
    );
    assert.ok(await mini.play());
    assert.equal(mini.getSnapshot().error, null);
    assert.equal(counts.contexts, 1);
    assert.equal(messages.filter((m) => m.type === "play").length, 1);
  });

  it("idles on pause, resumes without recompiling, and recovers after processor failure", async (t) => {
    const { mini, manager, counts, contexts, nodes, messages, data, report } = setup(t);
    data.resolve();
    await mini.load(oneNote(1920), autoplay);
    const id = messages.find((m) => m.type === "play")!.playbackId;
    report(id, 0.75);
    mini.pause();
    await turn();
    assert.equal(contexts[0].state, "suspended");
    report(id, 1);
    assert.equal(mini.getSnapshot().currentTime, 0.75);
    await mini.play();
    assert.equal(contexts[0].state, "running");
    assert.equal(messages.filter((m) => m.type === "loadTimeline").length, 1);
    nodes[0].onprocessorerror!();
    assert.ok(mini.getSnapshot().error);
    assert.equal(mini.getSnapshot().playing, false);
    assert.equal(counts.closed, 1);
    assert.ok(await mini.play());
    assert.equal(mini.getSnapshot().error, null);
    assertSeekAndPlay(messages, 0.75);
    assert.equal(counts.contexts, 2);
    assert.equal(counts.requests, 2);
    await manager.dispose();
    assert.equal(counts.closed, 2);
  });
});

it("maps MIDI timestamps to audible time including earlier messages and discards stale anchors", async (t) => {
  const { preview, contexts, messages, port } = setup(t);
  await preview.load(oneNote(1920), psg);
  const id = messages.findLast((m) => m.type === "play")!.playbackId;
  const status = {
    type: "status",
    playbackId: id,
    currentTime: 0.5,
    durationSeconds: 2,
    playing: true,
    activeVoices: 0,
    ended: false,
    clock: { contextTime: 11, position: 2.5, tempoScale: 1.5 },
  } satisfies WorkletOutboundMessage;
  contexts[0].outputTimestamp = { contextTime: 10.875, performanceTime: 12500 };
  const report = () => port.onmessage?.(new MessageEvent("message", { data: status }));
  assert.equal(preview.positionAt(12500), null);
  report();
  assert.equal(preview.positionAt(12500), 2.3125);
  assert.equal(preview.positionAt(12375), 2.125);
  assert.equal(preview.positionAt(12750), 2.6875);
  assert.equal(preview.positionAt(NaN), null);
  // 鍵盤通知を受け取らないStudioの録音は、速度変更後も最新の時計を基準にする。
  status.currentTime = 0.6875;
  status.clock = { contextTime: 11.125, position: 2.6875, tempoScale: 0.5 };
  report();
  assert.equal(preview.positionAt(12500), 2.5625);
  preview.seek(1);
  report();
  assert.equal(preview.positionAt(12500), null);
  preview.stop();
  assert.equal(preview.positionAt(13600), null);
});

async function setupDisplay(t: TestContext, startTime = 0) {
  const { preview, contexts, messages, port, report } = setup(t);
  const song = createMidiSong({
    format: 0,
    division: 480,
    tracks: [
      {
        endTick: 1920,
        events: [
          { type: "noteOn", tick: 0, ...key },
          { type: "programChange", channel: 0, program: 40, tick: 240 },
          { type: "noteOn", tick: 480, ...key, pitch: 72 },
        ],
      },
    ],
  });
  const display = new TuneDisplay(song);
  const changes: number[] = [];
  const unsubscribe = display.subscribe(() =>
    changes.push(display.programs.at(0, display.getProgramTime()).program),
  );
  preview.setLoop(true);
  preview.setTempoScale(1.5);
  await preview.load(song, { ...psg, reportKeys: true });
  t.after(unsubscribe);
  function clock(
    position: number,
    contextTime: number,
    tempoScale = 1.5,
    keys: Int16Array | null = new Int16Array(128).fill(1, 72, 73),
  ) {
    const playbackId = messages.findLast((m) => m.type === "play" || m.type === "seek")!.playbackId;
    port.onmessage?.(
      new MessageEvent("message", {
        data: {
          type: "status",
          playbackId,
          playing: true,
          ended: false,
          activeVoices: 1,
          currentTime: position % 2,
          durationSeconds: 2,
          clock: { contextTime, position, tempoScale },
          keyChannels: keys ?? undefined,
        } satisfies WorkletOutboundMessage,
      }),
    );
  }
  clock(0, startTime);
  return { preview, context: contexts[0], messages, report, display, changes, clock };
}

it("switches mixer programs on the audible frame between reports and across loops", async (t) => {
  const { preview, context, messages, report, display, changes, clock } = await setupDisplay(
    t,
    11 - 2.6875 / 1.5,
  );
  context.outputTimestamp = { contextTime: 10.875, performanceTime: 12500 };
  clock(2.3125, 10.75);
  clock(2.6875, 11);
  assert.ok(display.frame(preview, 12499).time < 0.5);
  assert.deepEqual(changes, []);
  assert.equal(display.frame(preview, 12500).time, 0.5);
  for (let i = 1; i < 60; i++) display.frame(preview, 12500 + (1000 * i) / 59.94);
  assert.deepEqual(changes, [40]);
  assert.equal(display.frame(preview, 13500).time, 0);
  assert.deepEqual(changes, [40, 0]);

  preview.setLoop(false);
  preview.seek(0.5);
  assert.equal(display.frame(preview, 13501).time, 0.5);
  const seek = messages.findLast((m) => m.type === "seek")!;
  report(seek.playbackId, 2, false, true);
  assert.equal(display.frame(preview, 13502).time, 0);
  assert.deepEqual(changes, [40, 0, 40, 0]);
});

it("keeps the prior tempo for keys and programs still waiting for output", async (t) => {
  const { preview, context, display, changes, clock } = await setupDisplay(t);
  context.outputTimestamp = { contextTime: 0.25, performanceTime: 1000 };
  clock(0.375, 0.25, 1.5, new Int16Array(128).fill(1, 60, 61));
  clock(0.5625, 0.375);
  preview.setTempoScale(0.5);
  clock(0.75, 0.5, 0.5);
  const frame = display.frame(preview, 1000);
  assert.equal(frame.time, 0.375);
  assert.equal(frame.lit?.[60], 1);
  assert.deepEqual(changes, []);
  assert.ok(display.frame(preview, 1083).time < 0.5);
  assert.ok(display.frame(preview, 1084).time > 0.5);
  assert.equal(display.frame(preview, 1125).lit?.[72], 1);
  assert.deepEqual(changes, [40]);
  assert.equal(display.frame(preview, 1250).time, 0.75);
  assert.equal(display.frame(preview, 1375).time, 0.8125);
});

it("keeps the rendered keys when a tempo change reports the same position again", async (t) => {
  const { preview, context, display, clock } = await setupDisplay(t);
  context.outputTimestamp = { contextTime: 0.25, performanceTime: 1000 };
  const held = new Int16Array(128);
  held[60] = 1;
  held[36] = -26;
  const silent = new Int16Array(128);
  clock(0.375, 0.25, 1.5, held);
  clock(0.375, 0.25, 1, silent);
  clock(0.375, 0.25, 0.5, silent);
  assert.deepEqual(display.frame(preview, 1015.625), { time: 0.3828125, lit: held });
  clock(0.390625, 0.28125, 0.5, silent);
  assert.deepEqual(display.frame(preview, 1031.25).lit, silent);
});

it("distinguishes a missing key report from new keys or silence at the same position", async (t) => {
  const { preview, clock } = await setupDisplay(t);
  const silent = new Int16Array(128);
  preview.seek(0);
  clock(0, 0, 1, silent);
  assert.deepEqual(preview.soundingKeysAt(0), silent);
  clock(0.375, 0.375, 1);
  clock(0.375, 0.375, 1, null);
  assert.equal(preview.soundingKeysAt(0.375)?.[72], 1);
  clock(0.375, 0.375, 1, silent);
  assert.deepEqual(preview.soundingKeysAt(0.375), silent);
  clock(0.375, 0.375, 0.5);
  assert.equal(preview.soundingKeysAt(0.375)?.[72], 1);
  clock(2.375, 4.375, 1, silent);
  assert.deepEqual(preview.soundingKeysAt(2.375), silent);
});

it("uses each audible tempo across a loop and drops old clocks on a seek", async (t) => {
  const { preview, context, display, changes, clock } = await setupDisplay(t);
  context.outputTimestamp = { contextTime: 1.25, performanceTime: 1000 };
  clock(1.875, 1.25);
  clock(1.96875, 1.3125, 0.5);
  clock(2, 1.375, 0.75);
  clock(2.046875, 1.4375, 1);
  clock(2.109375, 1.5, 1.5);
  assert.equal(display.frame(preview, 1000).time, 1.875);
  assert.equal(display.frame(preview, 1093.75).time, 1.984375);
  assert.equal(display.frame(preview, 1125).time, 0);
  assert.equal(display.frame(preview, 1156.25).time, 0.0234375);
  assert.equal(display.frame(preview, 1250).time, 0.109375);
  assert.deepEqual(changes, [40, 0]);
  preview.seek(0.25);
  clock(0.25, 1.625);
  assert.deepEqual(display.frame(preview, 1250), { time: 0.25, lit: null });
});

it("holds the seek target during output latency without advancing keys or MIDI timestamps", async (t) => {
  const { preview, context, display, changes, clock } = await setupDisplay(t);
  context.outputTimestamp = { contextTime: 9.8, performanceTime: 1000 };
  preview.seek(0.5);
  assert.equal(display.frame(preview, 999).time, 0.5);
  clock(0.5, 10);
  const recorded = preview.positionAt(1000);
  assert.ok(recorded !== null && Math.abs(recorded - 0.2) < 1e-10);
  assert.deepEqual(display.frame(preview, 1000), { time: 0.5, lit: null });
  preview.setTempoScale(0.5);
  clock(0.56, 10.04, 0.5);
  assert.equal(display.frame(preview, 1050).time, 0.5);
  assert.ok(display.frame(preview, 1250).time > 0.56);
  assert.deepEqual(changes, [40]);
  preview.seek(0);
  clock(0, 10.1, 0.5);
  assert.equal(display.frame(preview, 1260).time, 0);
  assert.deepEqual(changes, [40, 0]);
});

it("holds a second-loop resume until output catches up and lets the next loop wrap", async (t) => {
  const { preview, context, messages, report, display, changes, clock } = await setupDisplay(t);
  clock(2.52, 10);
  preview.pause();
  report(messages.findLast((m) => m.type === "pause")!.playbackId, 0.52, false);
  assert.equal(display.frame(preview, 1000).time, 0.52);
  assert.ok(await preview.play());
  context.outputTimestamp = { contextTime: 9.8, performanceTime: 1000 };
  clock(2.52, 10);
  clock(2.58, 10.04);
  assert.deepEqual(display.frame(preview, 1050), { time: 0.52, lit: null });
  assert.equal(display.frame(preview, 1250).lit?.[72], 1);
  clock(4.125, 11.07);
  assert.ok(display.frame(preview, 2190).time < 0.125);
  assert.deepEqual(changes, [40, 0]);
});

it("applies a delayed instrument and tempo edit once at the last seek tick", async (t) => {
  const { preview, messages, fetching, data, report } = setup(t);
  const original = oneNote(1920);
  await preview.load(original, psg);
  const track = original.document.tracks[0];
  const edited = createMidiSong({
    ...original.document,
    tracks: [{ ...track, events: [tempoEvent(0, 1000000), ...track.events] }],
  });
  const waiting = preview.updateSong(edited, { nextLoop: false });
  await fetching.promise;
  const pending = preview.getSnapshot();
  preview.seek(0.5);
  const first = messages.findLast((m) => m.type === "seek")!;
  preview.seek(1.25);
  const last = messages.findLast((m) => m.type === "seek")!;
  report(first.playbackId, 0.75);
  data.resolve();
  assert.ok(await waiting);
  const updates = messages.filter((m) => m.type === "updateTimeline");
  assert.equal(updates.length, 1);
  const [update] = updates;
  assert.ok(update.playbackId > last.playbackId);
  assert.equal(update.nextLoop, false);
  assert.deepEqual(update.tempo, { ratio: 2, until: 2 });
  assert.equal(update.timeline.voices[0][0].source, "sample");
  report(last.playbackId, 1.375);
  const current = preview.getSnapshot();
  assert.equal(current.currentTime, 2.5);
  assert.equal(current.durationSeconds, 4);
  assert.equal(new TempoMap(480, pending.tempos!).tickToSeconds(1200), last.time);
  assert.equal(new TempoMap(480, current.tempos!).secondsToTick(current.currentTime), 1200);
});

it("queues a recorded part once under the latest seek ID when its bank arrives", async (t) => {
  const { preview, messages, fetching, data, report } = setup(t);
  preview.setLoop(true);
  await preview.load(oneNote(1920), psg);
  const recorded = createMidiSong({
    format: 0,
    division: 480,
    tracks: [
      {
        endTick: 1920,
        events: [
          { type: "noteOn", tick: 0, ...key },
          { type: "noteOn", tick: 480, ...key, channel: 1, pitch: 72 },
        ],
      },
    ],
  });
  const waiting = preview.updateSong(recorded, { ...psg, nextLoop: true });
  await fetching.promise;
  preview.seek(1.5);
  preview.seek(0.5);
  const last = messages.findLast((m) => m.type === "seek")!;
  data.resolve();
  assert.ok(await waiting);
  const updates = messages.filter((m) => m.type === "updateTimeline");
  assert.equal(updates.length, 1);
  assert.equal(updates[0].playbackId, last.playbackId);
  assert.equal(updates[0].nextLoop, true);
  assert.equal(updates[0].timeline.voices[1][0].keynum, 72);
  report(last.playbackId, 0.625);
  assert.equal(preview.getSnapshot().currentTime, 0.625);
});

it("cancels stale edit preparations on a newer edit, a stop or an output handoff", async (t) => {
  for (const operation of ["update", "stop", "handoff", "pause", "replace", "end"]) {
    await t.test(operation, async (t) => {
      const { mini, preview, messages, fetching, data, requests, report } = setup(t);
      await preview.load(oneNote(1920), psg);
      const before = messages.filter((m) => m.type === "loadTimeline").length;
      const waiting = preview.updateSong(oneNote(1920), { nextLoop: true });
      await fetching.promise;
      if (operation === "pause" || operation === "replace" || operation === "end") preview.seek(1);
      if (operation === "update") {
        assert.ok(await preview.updateSong(oneNote(1920), { ...psg, nextLoop: true }));
        assert.equal(messages.filter((m) => m.type === "loadTimeline").length, before);
        assert.equal(messages.filter((m) => m.type === "updateTimeline").length, 1);
        assert.equal(messages.filter((m) => m.type === "play").length, 1);
      } else if (operation === "stop") preview.stop();
      else if (operation === "pause") preview.pause();
      else if (operation === "replace") await preview.load(oneNote(960), psg);
      else if (operation === "end")
        report(messages.findLast((m) => m.type === "seek")!.playbackId, 2, false, true);
      else await mini.load(oneNote(960), psg);
      data.resolve();
      assert.equal(await waiting, false);
      await turn();
      assert.equal(requests[0].aborted, true);
      assert.equal(
        messages.filter((m) => m.type === "updateTimeline").length,
        operation === "update" ? 1 : 0,
      );
    });
  }
});

it("retries the same bank after cancelling an edit and seeking again", async (t) => {
  const { preview, messages, fetching, data, requests } = setup(t);
  await preview.load(oneNote(1920), psg);
  const edit = new AbortController();
  const stale = preview.updateSong(oneNote(1920), { nextLoop: false, signal: edit.signal });
  await fetching.promise;
  preview.seek(0.5);
  edit.abort();
  const retry = preview.updateSong(oneNote(960), { nextLoop: false });
  preview.seek(0.75);
  data.resolve();
  assert.equal(await stale, false);
  assert.ok(await retry);
  assert.deepEqual(
    requests.map((request) => request.aborted),
    [true, false],
  );
  assert.equal(messages.filter((m) => m.type === "loadSampleBank").length, 1);
  const updates = messages.filter((m) => m.type === "updateTimeline");
  assert.equal(updates.length, 1);
  assert.equal(updates[0].timeline.durationSeconds, 1);
});

it("rebuilds immediately instead of queuing a loop when the duration changes", async (t) => {
  const { preview, messages } = setup(t);
  await preview.load(oneNote(1920), psg);
  assert.ok(await preview.updateSong(oneNote(960), { ...psg, nextLoop: true }));
  const update = messages.at(-1);
  assert.ok(update?.type === "updateTimeline");
  assert.equal(update.nextLoop, false);
  assert.equal(update.timeline.durationSeconds, 1);
});

it("cancels preparation while the next edit is still waiting to be compiled", async (t) => {
  const { preview, messages, fetching, requests } = setup(t);
  await preview.load(oneNote(1920), psg);
  const edit = new AbortController();
  const stale = preview.updateSong(oneNote(1920), { nextLoop: false, signal: edit.signal });
  await fetching.promise;
  edit.abort();
  assert.equal(await stale, false);
  await turn();
  assert.equal(requests[0].aborted, true);
  assert.ok(preview.getSnapshot().playing);
  assert.equal(messages.filter((m) => m.type === "updateTimeline").length, 0);
  assert.ok(await preview.updateSong(oneNote(1920), { ...psg, nextLoop: false }));
});

it("holds the last position during timeline restoration and follows only the new clock", async (t) => {
  const { preview, contexts, messages, port } = setup(t);
  await preview.load(oneNote(1920), psg);
  const playing = messages.findLast((m) => m.type === "play")!.playbackId;
  const report = (playbackId: number, currentTime: number) =>
    port.onmessage?.(
      new MessageEvent("message", {
        data: {
          type: "status",
          playbackId,
          currentTime,
          durationSeconds: 2,
          playing: true,
          activeVoices: 0,
          ended: false,
          clock: { contextTime: 11, position: currentTime, tempoScale: 1 },
        } satisfies WorkletOutboundMessage,
      }),
    );
  contexts[0].outputTimestamp = { contextTime: 11, performanceTime: 12500 };
  report(playing, 0.75);
  assert.ok(await preview.updateSong(oneNote(1920), { ...psg, nextLoop: false }));
  const id = messages.findLast((m) => m.type === "updateTimeline")!.playbackId;
  report(playing, 0.875);
  assert.equal(preview.positionAt(12500), 0.75);
  assert.equal(preview.positionAt(12625), 0.75);
  report(id, 0.875);
  assert.equal(preview.positionAt(12625), 1);
  preview.stop();
  assert.equal(preview.positionAt(12625), null);
});
