import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SynthEngine } from "../../public/worklets/synth-processor.js";
import type { TimelineEvent } from "./protocol";
import { createPsgVoiceSpec } from "./timeline";

const rate = 48000;

function on(time = 0, pitch = 60, noteId = 1, channel = 0): TimelineEvent {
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
