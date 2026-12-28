import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  prepareTimeline,
  timelineBuffers,
  TimelineReader,
} from "../../public/worklets/midi-timeline.js";
import type { TimelineEvent } from "./protocol";
import { createPsgVoiceSpec } from "./timeline";

describe("timeline transfer", () => {
  it("preserves MIDI order, precision, ports, note identity and references across a transfer", () => {
    const voices = [createPsgVoiceSpec({ waveform: "noise", pitch: 127, velocity: 127 })];
    const channel = 4095;
    const time = 1 / 48000;
    const events: TimelineEvent[] = [
      { type: "systemReset", mode: "gs", port: 255, time: 0 },
      { type: "master", parameter: "fineTune", port: 255, value: 14.25, time: 0 },
      { type: "partMode", channel, isDrum: true, resetControllers: true, time: 0 },
      { type: "part", channel, parameter: "shift", value: -7, time: 0 },
      {
        type: "tuning",
        port: 255,
        time: 0,
        tuning: {
          kind: "notes",
          program: 3,
          realtime: true,
          changes: [{ key: 127, cents: 31.25 }],
        },
      },
      {
        type: "noteOn",
        time,
        channel,
        pitch: 127,
        velocity: 127,
        isDrum: true,
        noteId: 200000,
        voices,
      },
      {
        type: "noteOn",
        time,
        channel: 0,
        pitch: 127,
        velocity: 127,
        isDrum: false,
        noteId: 0,
        voices,
      },
      { type: "cc", time, channel, controller: 127, value: 0 },
      { type: "pitchBend", time, channel, value: -8192 },
      { type: "pitchBend", time, channel: 0, value: 8191 },
      { type: "polyPressure", time, channel, pitch: 127, value: 0 },
      { type: "channelPressure", time, channel, value: 127 },
      { type: "noteOff", time: 1, channel, pitch: 0, noteId: null },
      { type: "noteOff", time: 1, channel: 0, pitch: 127, noteId: 0 },
      { type: "noteOff", time: 1 + Number.EPSILON, channel, pitch: 127, noteId: 200000 },
    ];
    const source = prepareTimeline(events, 2, 48000);
    const transfer = timelineBuffers(source);
    const result = structuredClone(source, { transfer });
    assert.ok(transfer.every((buffer) => buffer.byteLength === 0));
    assert.equal(result.durationSeconds, 2);
    assert.equal(result.voices.length, 1);
    const reader = new TimelineReader(result);
    assert.equal(reader.times.length, events.length);
    for (let i = 0; i < events.length; i++) assert.deepEqual(reader.read(i), events[i]);
    const first = reader.read(5);
    assert.ok(first.type === "noteOn");
    const shared = first.voices;
    const second = reader.read(6);
    assert.ok(second.type === "noteOn");
    assert.equal(second.voices, shared);
    for (let i = events.length - 1; i >= 0; i--) assert.deepEqual(reader.read(i), events[i]);
  });
});
