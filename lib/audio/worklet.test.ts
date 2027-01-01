import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { TimelineEvent, WorkletInboundMessage, WorkletOutboundMessage } from "./protocol";
import { prepareTimeline } from "../../public/worklets/midi-timeline.js";
import { createPsgVoiceSpec } from "./timeline";

class Worklet {
  reports: WorkletOutboundMessage[] = [];
  port = {
    postMessage: (message: WorkletOutboundMessage) => this.reports.push(structuredClone(message)),
    onmessage: null as ((event: { data: WorkletInboundMessage }) => void) | null,
  };
}

let Processor: new () => Worklet & { process(inputs: never[], outputs: Float32Array[][]): boolean };

before(async () => {
  Object.assign(globalThis, {
    sampleRate: 48000,
    currentTime: 0,
    AudioWorkletProcessor: Worklet,
    registerProcessor: (name: string, ctor: typeof Processor) => {
      assert.equal(name, "chiptube-synth");
      Processor = ctor;
    },
  });
  await import("../../public/worklets/synth-processor.js");
});
after(() => {
  for (const key of ["sampleRate", "currentTime", "AudioWorkletProcessor", "registerProcessor"])
    Reflect.deleteProperty(globalThis, key);
});

function setup() {
  const worklet = new Processor();
  const send = (data: WorkletInboundMessage) => worklet.port.onmessage!({ data });
  const process = () => {
    const left = new Float32Array(128).fill(NaN);
    const right = new Float32Array(128).fill(NaN);
    assert.ok(worklet.process([], [[left, right]]));
    assert.ok(left.every(Number.isFinite) && right.every(Number.isFinite));
    return left;
  };
  const pitch = 60;
  const velocity = 96;
  const voices = [createPsgVoiceSpec({ waveform: "triangle", pitch, velocity })];
  const events: TimelineEvent[] = [
    { type: "noteOn", time: 0, channel: 0, noteId: 1, pitch, velocity, isDrum: false, voices },
  ];
  for (let i = 1; i < 5000; i++)
    events.push({ type: "cc", controller: 64, value: i % 128, time: i / 10000, channel: 0 });
  send({ type: "loadTimeline", playbackId: 1, timeline: prepareTimeline(events, 4, 48000) });
  worklet.reports.length = 0;
  function finish() {
    for (let i = 0; i < 100; i++) {
      const samples = process();
      if (worklet.reports.length) return samples;
      assert.ok(samples.every((v) => v === 0));
    }
    assert.fail("seek not completed");
  }
  return { send, process, finish, reports: worklet.reports, events };
}

describe("AudioWorklet status and silence", () => {
  it("reports only rendered playback at each rate, including the last partial block", () => {
    const { send, process, reports } = setup();
    send({ type: "loadTimeline", playbackId: 2, timeline: prepareTimeline([], 2, 48000) });
    send({ type: "play", playbackId: 3 });
    process();
    send({ type: "setTempoScale", tempoScale: 2 });
    process();
    send({ type: "seek", playbackId: 4, time: 1 });
    process();
    send({ type: "pause", playbackId: 5 });
    assert.equal(reports.at(-1)?.playedSeconds, 384 / 48000);
    assert.equal(reports.at(-1)?.playedSongSeconds, 640 / 48000);
    process();
    send({ type: "seek", playbackId: 6, time: 2 - 96 / 48000 });
    send({ type: "play", playbackId: 7 });
    process();
    assert.ok(reports.at(-1)?.ended);
    assert.equal(reports.at(-1)?.playedSeconds, 48 / 48000);
    assert.equal(reports.at(-1)?.playedSongSeconds, 96 / 48000);
  });

  it("reports only sounding song keys, including pedal-held notes and drums, on request", () => {
    const { send, process, reports } = setup();
    send({ type: "play", playbackId: 2 });
    const run = () => {
      for (let i = 0; i < 15; i++) process();
      return reports.at(-1)?.keyChannels;
    };
    assert.equal(run(), undefined);
    const voices = [createPsgVoiceSpec({ waveform: "triangle", pitch: 60, velocity: 96 })];
    const events: TimelineEvent[] = [
      { type: "cc", time: 0, channel: 0, controller: 64, value: 127 },
      {
        type: "noteOn",
        time: 0,
        channel: 0,
        noteId: 1,
        pitch: 60,
        velocity: 96,
        isDrum: false,
        voices,
      },
      {
        type: "noteOn",
        time: 0,
        channel: 25,
        noteId: 2,
        pitch: 36,
        velocity: 96,
        isDrum: true,
        voices,
      },
      {
        type: "noteOn",
        time: 0.002,
        channel: 2,
        noteId: 3,
        pitch: 64,
        velocity: 96,
        isDrum: false,
        voices,
      },
      { type: "noteOff", time: 0.01, channel: 0, noteId: 1, pitch: 60 },
      { type: "cc", time: 0.012, channel: 2, controller: 120, value: 0 },
      { type: "cc", time: 0.12, channel: 0, controller: 64, value: 0 },
    ];
    send({
      type: "loadTimeline",
      playbackId: 3,
      timeline: prepareTimeline(events, 2, 48000),
      reportKeys: true,
    });
    send({ type: "play", playbackId: 4 });
    send({ type: "noteOn", channel: 1, isDrum: false, pitch: 70, velocity: 110, voices });
    const keys = run();
    assert.equal(keys?.[60], 1);
    assert.equal(keys?.[36], -26);
    assert.equal(keys?.[64], 3);
    assert.equal(keys?.[70], 0);
    send({ type: "setChannelMuted", channel: 25, muted: true });
    const next = run();
    assert.equal(next?.[36], 0);
    assert.equal(next?.[64], 0);
    for (let i = 0; i < 10; i++) run();
    assert.equal(run()?.[60], 0);
    send({ type: "pause", playbackId: 5 });
    assert.equal(reports.at(-1)?.keyChannels, undefined);
  });

  it("sends no periodic updates when idle and still plays an audition after pause", () => {
    const { send, process, reports } = setup();
    const silent = () => {
      for (let i = 0; i < 48; i++) assert.ok(process().every((v) => v === 0));
    };
    silent();
    assert.equal(reports.length, 0);
    send({ type: "play", playbackId: 2 });
    assert.ok(process().some((v) => v !== 0));
    send({ type: "pause", playbackId: 3 });
    assert.equal(reports.at(-1)?.playing, false);
    reports.length = 0;
    silent();
    assert.equal(reports.length, 0);
    send({
      type: "noteOn",
      pitch: 62,
      velocity: 99,
      channel: 0,
      isDrum: false,
      voices: [createPsgVoiceSpec({ waveform: "triangle", pitch: 62, velocity: 99 })],
    });
    assert.ok(process().some((v) => v !== 0));
    for (let i = 0; i < 52; i++) process();
    assert.deepEqual(
      reports.map((m) => m.activeVoices),
      [1],
    );
    send({ type: "panic" });
    assert.equal(reports.at(-1)?.activeVoices, 0);
    silent();
    assert.equal(reports.length, 2);
  });

  it("reports the end when looping is disabled while paused at the cycle boundary", () => {
    const { send, process, reports } = setup();
    const durationSeconds = 128 / 48000;
    send({
      type: "loadTimeline",
      playbackId: 2,
      timeline: prepareTimeline([], durationSeconds, 48000),
    });
    send({ type: "setLoop", loop: true });
    send({ type: "play", playbackId: 3 });
    process();
    send({ type: "pause", playbackId: 4 });
    assert.equal(reports.at(-1)?.ended, false);
    reports.length = 0;
    send({ type: "setLoop", loop: false });
    assert.deepEqual(reports, [
      {
        type: "status",
        playbackId: 4,
        currentTime: durationSeconds,
        durationSeconds,
        playedSeconds: durationSeconds,
        playedSongSeconds: durationSeconds,
        playing: false,
        ended: true,
        activeVoices: 0,
      },
    ]);
    for (let i = 0; i < 48; i++) process();
    assert.equal(reports.length, 1);
  });

  it("keeps delay lines running while muted, idles after the tail and wakes on the next live key", () => {
    const { send, process, reports } = setup();
    const voice = createPsgVoiceSpec({ waveform: "triangle", pitch: 61, velocity: 110 });
    voice.reverbSend = 0.8;
    voice.chorusSend = 0.8;
    const key = { type: "noteOn", channel: 0, isDrum: false, pitch: 61, velocity: 110 } as const;
    const press = () => send({ ...key, voices: [voice] });
    press();
    for (let i = 0; i < 40; i++) process();
    send({ type: "noteOff", channel: 0, pitch: 61 });
    send({ type: "setMasterGain", gain: 0 });
    for (let i = 0; i < 500; i++) assert.ok(process().every((v) => v === 0));
    send({ type: "setMasterGain", gain: 1 });
    assert.ok(process().some((v) => v !== 0));
    for (let i = 0; i < 4000; i++) process();
    assert.ok(process().every((v) => v === 0));
    assert.deepEqual(
      reports.map((m) => m.activeVoices),
      [1, 0],
    );
    press();
    assert.ok(process().some((v) => v !== 0));
  });

  it("notifies the end and the last released voice once without cutting off the reverb", () => {
    const { send, process, reports } = setup();
    const voice = createPsgVoiceSpec({ waveform: "pulse50", pitch: 60, velocity: 110 });
    voice.reverbSend = 0.8;
    send({
      type: "loadTimeline",
      playbackId: 2,
      timeline: prepareTimeline(
        [
          {
            type: "noteOn",
            time: 0,
            pitch: 60,
            velocity: 110,
            noteId: 1,
            isDrum: false,
            channel: 0,
            voices: [voice],
          },
        ],
        0.1,
        48000,
      ),
    });
    send({ type: "play", playbackId: 3 });
    for (let i = 0; i < 200; i++) process();
    const ended = reports.filter((m) => m.ended);
    assert.deepEqual(
      ended.map((m) => m.activeVoices),
      [1, 0],
    );
    assert.equal(ended[0].currentTime, 0.1);
    assert.ok(process().some((v) => v !== 0));
    const count = reports.length;
    for (let i = 0; i < 90; i++) process();
    assert.equal(reports.length, count);
    send({ type: "play", playbackId: 4 });
    assert.ok(process().some((v) => v !== 0));
    assert.equal(reports.at(-1)?.playing, true);
  });
});

describe("AudioWorklet seek messages", () => {
  it("spreads a dense seek across render calls without playing or reporting a partial history", () => {
    const { send, process, finish, reports } = setup();
    send({ type: "seek", playbackId: 2, time: 1 });
    send({ type: "play", playbackId: 3 });
    assert.ok(process().every((v) => v === 0));
    assert.equal(reports.length, 0);
    assert.ok(finish().some((v) => v !== 0));
    assert.deepEqual(reports[0], {
      type: "status",
      playbackId: 3,
      currentTime: 1,
      clock: { contextTime: 0, position: 1, tempoScale: 1 },
      playedSeconds: 0,
      playedSongSeconds: 0,
      durationSeconds: 4,
      playing: true,
      ended: false,
      activeVoices: 1,
    });
  });

  it("cancels superseded seeks and keeps the play, pause and mute commands in order", () => {
    const { send, process, finish, reports } = setup();
    send({ type: "seek", playbackId: 2, time: 1 });
    process();
    send({ type: "play", playbackId: 3 });
    send({ type: "setChannelMuted", channel: 0, muted: true });
    send({ type: "seek", playbackId: 4, time: 2 });
    process();
    send({ type: "pause", playbackId: 5 });
    send({ type: "seek", playbackId: 6, time: 3 });
    assert.ok(finish().every((v) => v === 0));
    assert.equal(reports.length, 1);
    assert.equal(reports[0].playbackId, 6);
    assert.equal(reports[0].currentTime, 3);
    assert.equal(reports[0].playing, false);
    send({ type: "play", playbackId: 7 });
    assert.ok(process().every((v) => v === 0));
    assert.equal(reports.at(-1)?.activeVoices, 0);
  });

  it("abandons in-flight playback and pending live notes on song replacement or panic", () => {
    for (const replace of [true, false]) {
      const { send, process, reports } = setup();
      send({ type: "play", playbackId: 2 });
      reports.length = 0;
      send({ type: "seek", playbackId: 3, time: 1 });
      process();
      send({
        type: "noteOn",
        pitch: 62,
        velocity: 99,
        channel: 0,
        isDrum: false,
        voices: [createPsgVoiceSpec({ waveform: "triangle", pitch: 62, velocity: 99 })],
      });
      if (replace)
        send({ type: "loadTimeline", playbackId: 4, timeline: prepareTimeline([], 4, 48000) });
      else send({ type: "panic" });
      for (let i = 0; i < 24; i++) assert.ok(process().every((v) => v === 0));
      assert.ok(reports.length > 0);
      assert.ok(reports.every((m) => m.playbackId === (replace ? 4 : 3) && m.activeVoices === 0));
      assert.equal(reports[0].currentTime, replace ? 0 : 1);
    }
  });
});

it("anchors continuous loop time to the end of the rendered quantum", () => {
  const { send, process, reports } = setup();
  const duration = 0.01;
  send({ type: "loadTimeline", playbackId: 2, timeline: prepareTimeline([], duration, 48000) });
  send({ type: "setLoop", loop: true });
  send({ type: "play", playbackId: 3 });
  const original = Reflect.get(globalThis, "currentTime");
  try {
    for (let i = 0; i < 13; i++) {
      Reflect.set(globalThis, "currentTime", (i * 128) / 48000);
      process();
    }
    const at = (13 * 128) / 48000;
    const last = reports.at(-1)!;
    assert.ok(last.clock);
    assert.ok(Math.abs(last.clock.contextTime - at) < 1e-12);
    assert.ok(Math.abs(last.clock.position - at) < 1e-12);
    assert.equal(last.playedSeconds, at);
    assert.equal(last.playedSongSeconds, at);
    assert.ok(Math.abs(last.currentTime - (at - 3 * duration)) < 1e-12);
    send({ type: "seek", playbackId: 4, time: 0.005 });
    process();
    assert.equal(reports.at(-1)?.clock?.position, 0.005);
  } finally {
    Reflect.set(globalThis, "currentTime", original);
  }
});

describe("updating the playing timeline", () => {
  const tempo = { ratio: 1, until: 4 };
  for (const nextLoop of [false, true]) {
    it(`finishes a stopped seek despite late ${nextLoop ? "loop" : "manual"} updates`, () => {
      const reference = setup();
      const edited = setup();
      for (const w of [reference, edited]) {
        w.send({ type: "seek", playbackId: 2, time: 4 });
        w.send({ type: "play", playbackId: 3 });
        w.reports.length = 0;
        w.finish();
        assert.ok(w.reports.at(-1)?.ended);
        w.reports.length = 0;
        w.send({ type: "seek", playbackId: 4, time: 2 });
      }
      const playbackId = nextLoop ? 4 : 5;
      const timeline = prepareTimeline([], nextLoop ? 5 : 4, 48000);
      for (let i = 0; i < 100 && !reference.reports.length; i++) {
        assert.ok(reference.process().every((v) => v === 0));
        assert.ok(edited.process().every((v) => v === 0));
        if (!reference.reports.length) {
          edited.send({ type: "updateTimeline", playbackId, timeline, nextLoop, tempo });
          assert.equal(edited.reports.length, 0);
        }
      }
      assert.equal(reference.reports.length, 1);
      assert.deepEqual(edited.reports, [{ ...reference.reports[0], playbackId }]);
      for (const w of [reference, edited]) w.send({ type: "play", playbackId: 6 });
      assert.equal(edited.reports.at(-1)?.activeVoices, 1);
      assert.deepEqual(edited.process(), reference.process());
    });
  }

  it("keeps a loop update queued before a deferred pause and a late edit", () => {
    const { send, process, finish, reports } = setup();
    send({ type: "play", playbackId: 2 });
    reports.length = 0;
    send({ type: "seek", playbackId: 3, time: 1 });
    process();
    const timeline = prepareTimeline([], 4, 48000);
    send({ type: "updateTimeline", playbackId: 3, timeline, nextLoop: true, tempo });
    send({ type: "pause", playbackId: 4 });
    send({ type: "updateTimeline", playbackId: 5, timeline, nextLoop: false, tempo });
    assert.ok(finish().every((v) => v === 0));
    assert.equal(reports.length, 1);
    assert.equal(reports[0].playbackId, 5);
    assert.equal(reports[0].playing, false);
    send({ type: "play", playbackId: 6 });
    assert.ok(process().some((v) => v !== 0));
    reports.length = 0;
    send({ type: "seek", playbackId: 7, time: 2 });
    assert.ok(finish().every((v) => v === 0));
    assert.equal(reports[0].activeVoices, 0);
  });

  it("restores a recorded update when another seek supersedes the first one", () => {
    const { send, process, finish, reports, events } = setup();
    const controls = events.filter((event) => event.type === "cc");
    send({ type: "loadTimeline", playbackId: 2, timeline: prepareTimeline(controls, 4, 48000) });
    send({ type: "play", playbackId: 3 });
    reports.length = 0;
    send({ type: "seek", playbackId: 4, time: 3 });
    assert.ok(process().every((v) => v === 0));
    send({
      type: "updateTimeline",
      playbackId: 4,
      timeline: prepareTimeline(events, 4, 48000),
      nextLoop: true,
      tempo,
    });
    send({ type: "seek", playbackId: 5, time: 1 });
    assert.ok(process().every((v) => v === 0));
    assert.equal(reports.length, 0);
    assert.ok(finish().some((v) => v !== 0));
    assert.equal(reports.length, 1);
    assert.equal(reports[0].playbackId, 5);
    assert.equal(reports[0].currentTime, 1);
    assert.equal(reports[0].activeVoices, 1);
  });

  it("restores a length-changing update that cannot be queued during a seek", () => {
    const { send, process, finish, reports, events } = setup();
    send({ type: "seek", playbackId: 2, time: 2 });
    send({ type: "play", playbackId: 3 });
    assert.ok(process().every((v) => v === 0));
    send({
      type: "updateTimeline",
      playbackId: 3,
      timeline: prepareTimeline(events, 5, 48000),
      nextLoop: true,
      tempo,
    });
    assert.ok(process().every((v) => v === 0));
    assert.equal(reports.length, 0);
    assert.ok(finish().some((v) => v !== 0));
    assert.equal(reports.length, 1);
    assert.equal(reports[0].currentTime, 2);
    assert.equal(reports[0].durationSeconds, 5);
    assert.equal(reports[0].activeVoices, 1);
  });

  it("keeps the current loop intact and plays only the latest recorded version from the next sample boundary", () => {
    const { send, process } = setup();
    const duration = 512 / 48000;
    const empty = prepareTimeline([], duration, 48000);
    const sound = prepareTimeline(
      [
        {
          type: "noteOn",
          noteId: 3,
          time: 0,
          channel: 0,
          pitch: 64,
          velocity: 90,
          isDrum: false,
          voices: [createPsgVoiceSpec({ pitch: 64, velocity: 90, waveform: "pulse50" })],
        },
      ],
      duration,
      48000,
    );
    send({ type: "loadTimeline", playbackId: 2, timeline: empty });
    send({ type: "setLoop", loop: true });
    send({ type: "play", playbackId: 3 });
    process();
    send({ type: "updateTimeline", playbackId: 3, timeline: empty, nextLoop: true, tempo });
    send({ type: "updateTimeline", playbackId: 3, timeline: sound, nextLoop: true, tempo });
    for (let i = 0; i < 3; i++) assert.ok(process().every((x) => x === 0));
    assert.ok(process().some((x) => x !== 0));
  });

  it("scales only the first tempo interval and keeps the playhead after later tempo changes", () => {
    const { send, process, finish, reports } = setup();
    send({ type: "seek", playbackId: 2, time: 1 });
    send({ type: "play", playbackId: 3 });
    finish();
    const before = 1 + 128 / 48000;
    reports.length = 0;
    send({
      type: "updateTimeline",
      playbackId: 4,
      timeline: prepareTimeline([], 5, 48000),
      nextLoop: false,
      tempo: { ratio: 2, until: 0.5 },
    });
    process();
    assert.equal(reports[0].playbackId, 4);
    assert.equal(reports[0].playing, true);
    assert.equal(reports[0].currentTime, before + 0.5);
    assert.equal(reports[0].durationSeconds, 5);
  });

  it("does not restart an ended song when an edit finishes loading late", () => {
    const { send, process, reports } = setup();
    send({ type: "loadTimeline", playbackId: 2, timeline: prepareTimeline([], 64 / 48000, 48000) });
    send({ type: "play", playbackId: 3 });
    process();
    send({
      type: "updateTimeline",
      playbackId: 4,
      timeline: prepareTimeline([], 5, 48000),
      nextLoop: false,
      tempo,
    });
    assert.equal(reports.at(-1)?.playing, false);
    assert.equal(reports.at(-1)?.ended, true);
  });
});
