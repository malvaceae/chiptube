import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SynthEngine } from "../../public/worklets/synth-processor.js";
import type { TimelineEvent } from "./protocol";
import { rms, sample } from "./sample-fixture";
import { createPsgVoiceSpec } from "./timeline";

const rate = 48000;

function on(
  time = 0,
  pitch = 60,
  noteId = 1,
  channel = 0,
): Extract<TimelineEvent, { type: "noteOn" }> {
  const velocity = 100;
  const voices = [createPsgVoiceSpec({ waveform: "triangle", pitch, velocity })];
  return { type: "noteOn", time, channel, noteId, pitch, velocity, voices, isDrum: false };
}

function off(time: number, pitch = 60, noteId = 1, channel = 0): TimelineEvent {
  return { type: "noteOff", time, channel, noteId, pitch };
}

function cc(time: number, controller: number, value: number, channel = 0): TimelineEvent {
  return { type: "cc", time, channel, controller, value };
}

function render(engine: SynthEngine, frames: number) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  engine.render(left, right);
  return { left, right };
}

describe("MIDI sequencer clock", () => {
  it("keeps event order, tempo changes and loop boundaries independent of render buffer size", () => {
    function play(size: number) {
      const engine = new SynthEngine(rate);
      engine.loadTimeline(
        [
          on(),
          cc(126.25 / rate, 10, 0),
          cc(127 / rate, 10, 64),
          cc(127 / rate, 10, 127),
          off(0.004),
          on(0.006, 67, 2),
          off(0.009, 67, 2),
        ],
        501.37 / rate,
      );
      engine.setLoop(true);
      engine.play();
      const left = new Float32Array(5000);
      const right = new Float32Array(5000);
      let pos = 0;
      for (const [end, speed] of [
        [127, 1],
        [833, 1.75],
        [4111, 0.77],
        [5000, 2],
      ]) {
        engine.setTempoScale(speed);
        while (pos < end) {
          const next = Math.min(pos + size, end);
          engine.render(left.subarray(pos, next), right.subarray(pos, next));
          pos = next;
        }
        if (end === 127) assert.equal(engine.channels[0].cc[10], 64);
      }
      return { left, right, time: engine.currentTime };
    }
    const expected = play(1);
    assert.ok(expected.right.some((v) => v !== 0));
    for (const size of [47, 128, 4096]) assert.deepEqual(play(size), expected);
  });

  it("ignores a non-finite seek without stopping the song or losing its clock", () => {
    const engine = new SynthEngine(rate);
    engine.loadTimeline([on(), off(1)], 2);
    engine.play();
    render(engine, 12000);
    for (const t of [NaN, Infinity, -Infinity]) {
      engine.seek(t);
      assert.equal(engine.currentTime, 0.25);
      assert.equal(engine.voices.length, 1);
    }
    render(engine, 12000);
    assert.equal(engine.currentTime, 0.5);
  });
});

describe("pause and resume", () => {
  it("freezes the envelopes, phase, pedals and effect tails across live input", () => {
    function play(pause: boolean) {
      const { engine, specs, on: live } = sample([], [], rate);
      engine.loadTimeline(
        [
          cc(0, 91, 100),
          cc(0, 93, 100),
          { ...on(), voices: specs() },
          cc(0.04, 66, 127),
          off(0.05),
          on(0.06, 67, 2, 17),
          cc(0.08, 84, 55),
          on(0.11, 64, 3),
          cc(0.12, 66, 0),
          off(0.16, 64, 3),
          off(0.17, 67, 2, 17),
        ],
        0.4,
      );
      engine.play();
      render(engine, 4501);
      if (pause) {
        engine.pause();
        engine.pause();
        assert.equal(engine.voices.length, 0);
        assert.equal(rms(render(engine, 3123).left), 0);
        live(72);
        assert.ok(rms(render(engine, 2011).left) > 0);
        engine.noteOff(0, 72);
        render(engine, rate);
        assert.equal(engine.currentTime, 4501 / rate);
        assert.equal(engine.channels[0].portamentoFromKey, 55);
        engine.play();
      }
      assert.equal(engine.voices.length, 2);
      assert.ok(engine.voices[0].sostenuto && engine.voices[0].sustained);
      const output = render(engine, 13000);
      assert.ok(rms(output.left) > 0);
      return output;
    }
    const uninterrupted = play(false);
    const resumed = play(true);
    assert.deepEqual(resumed, uninterrupted);
  });

  it("keeps a pending minimum-length release on the song clock", () => {
    const engine = new SynthEngine(rate);
    engine.loadTimeline([on(), off(1 / rate)], 1);
    engine.play();
    render(engine, 67);
    engine.pause();
    render(engine, 5500);
    engine.play();
    render(engine, 173);
    assert.equal(engine.voices[0].released, false);
    render(engine, 1);
    assert.equal(engine.voices[0].released, true);
  });

  it("accepts live keys held across resume within the voice limit", () => {
    const engine = new SynthEngine(rate, { maxVoices: 8 });
    engine.loadTimeline(
      Array.from({ length: 8 }, (_, i) => on(0, 60 + i, i + 1)),
      1,
    );
    engine.play();
    render(engine, 4800);
    engine.pause();
    engine.noteOn(0, 72, 100, on(0, 72).voices);
    render(engine, 34);
    engine.play();
    assert.equal(engine.voices.length, 8);
    const live = engine.voices.find((v) => v.noteId === undefined);
    assert.ok(live && !live.released);
    engine.noteOff(0, 72);
    render(engine, 4800);
    assert.equal(engine.voices.length, 7);
  });

  it("keeps muted keys, old live notes and discarded songs silent on resume", () => {
    for (const action of ["mute", "panic", "replace"]) {
      const { engine, on: live } = sample([], [], rate);
      engine.loadTimeline([on(), on(0, 67, 2, 17)], 1);
      engine.play();
      live(70);
      render(engine, 768);
      engine.pause();
      if (action === "mute") {
        engine.setChannelMuted(0, true);
        engine.setChannelMuted(0, false);
      } else if (action === "panic") {
        engine.stopAllImmediate();
        engine.resetControllers();
      } else engine.loadTimeline([], 1);
      engine.play();
      render(engine, 1024);
      assert.deepEqual(
        engine.voices.map((v) => v.noteId),
        action === "mute" ? [2] : [],
        action,
      );
    }
  });
});

describe("indexed MIDI history", () => {
  it("matches a full replay on both sides of events across ports, RPN, pedals and channel modes", () => {
    const events: TimelineEvent[] = [];
    for (let i = 0; i < 500; i++) {
      const time = i / 20;
      const channel = [0, 17, 32, 49][i % 4];
      const pitch = 48 + (i % 19);
      if (i === 0) events.push(cc(time, 126, 1, 32), cc(time, 68, 127, 17));
      if (i === 125) events.push(cc(time, 124, 0, 48));
      if (i === 230) events.push({ type: "systemReset", time, port: 3, mode: "gm2" });
      if (i % 17 === 0) events.push(cc(time, 84, 69, channel));
      if (i % 23 === 0) events.push(cc(time, 121, 0, channel));
      if (i % 9 === 0)
        events.push(
          cc(time, 101, 0, channel),
          cc(time, 100, 0, channel),
          cc(time, 6, i % 10, channel),
        );
      events.push(
        cc(time, 65, i % 128, channel),
        cc(time, 64, i % 128, channel),
        cc(time, 7, i % 120, channel),
        { type: "pitchBend", time, channel, value: i },
        { type: "polyPressure", time, channel, pitch, value: i % 128 },
        { ...on(time, pitch, i, channel), voices: [] },
      );
      if (i >= 8) events.push(off(time, 48 + ((i - 8) % 19), i - 8, channel));
    }
    const reference = new SynthEngine(rate);
    const indexed = new SynthEngine(rate);
    indexed.loadTimeline(events, 26);
    const states = (engine: SynthEngine) =>
      [0, 17, 32, 49].map((ch) => ({
        ...engine.channels[ch],
        revision: 0,
      }));
    let cursor = 0;
    for (const t of [0, 0.001, 4, 6.25, 6.251, 11.5, 12, 24.999]) {
      while (cursor < events.length && events[cursor].time < t) {
        reference.dispatchTimelineEvent(events[cursor++]);
      }
      indexed.seek(t);
      assert.equal(indexed.sequencer.cursor, cursor);
      assert.deepEqual(states(indexed), states(reference));
    }
    indexed.seek(6.25);
    assert.equal(indexed.sequencer.events[indexed.sequencer.cursor].time, 6.25);
    const empty = new SynthEngine(rate);
    empty.seek(1);
    assert.equal(empty.currentTime, 0);
  });
});
