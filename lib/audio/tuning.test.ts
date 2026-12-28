import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMidiSong, encodeSmf, parseSmf, type MidiEvent } from "@/lib/midi";
import { Sf2Generator as G } from "@/lib/sf2";
import { sample } from "./sample-fixture";
import { compileSongTimeline } from "./timeline";
import { loadTimeline } from "./timeline-fixture";

const packet = (tick: number, data: number[], status: 0xf0 | 0xf7 = 0xf0): MidiEvent => ({
  type: "sysex",
  tick,
  status,
  data: Uint8Array.from(data),
});
const sx = (...data: number[]) => packet(0, [...data, 247]);
const commands = (events: MidiEvent[]) =>
  compileSongTimeline(
    createMidiSong({ format: 0, division: 480, tracks: [{ events, endTick: 960 }] }),
    new Map(),
  );
const octave = (rt: boolean, mask: number, cents: number) =>
  sx(
    rt ? 127 : 126,
    127,
    8,
    8,
    (mask >> 14) & 3,
    (mask >> 7) & 127,
    mask & 127,
    64 + cents,
    ...Array(11).fill(64),
  );

describe("MIDI tuning changes", () => {
  it("clears a silent channel's tuning selection on reset, seek, load and loop", () => {
    for (const kind of ["system", "seek", "load", "loop"]) {
      const { engine: e, on } = sample();
      loadTimeline(e, [], 1);
      e.dispatchTimelineEvent(commands([octave(false, 1, 30)])[0]);
      if (kind === "system") e.dispatchTimelineEvent(commands([sx(126, 127, 9, 1)])[0]);
      if (kind === "seek") e.seek(0);
      if (kind === "load") loadTimeline(e, [], 1);
      if (kind === "loop") e.restartLoop(0);
      e.dispatchTimelineEvent(commands([octave(true, 2, 45)])[0]);
      assert.equal(on().targetPitchCents, 0, kind);
    }
  });

  it("keeps pending tuning separate from independent part scale changes", () => {
    const { engine: e, on, render } = sample();
    const v = on(60);
    for (const event of commands([octave(false, 1, 30), sx(65, 16, 66, 18, 64, 17, 65, 59, 51)]))
      e.dispatchTimelineEvent(event);
    render();
    assert.equal(v.targetPitchCents, 0);
    assert.equal(on(61).targetPitchCents, -5);
    assert.equal(on(72).targetPitchCents, 30);
  });

  it("does not let a non-realtime command overwrite a realtime change at the same tick", () => {
    const { engine: e, on, render } = sample();
    const v = on(60);
    for (const event of commands([octave(true, 1, 30), octave(false, 1, -45)]))
      e.dispatchTimelineEvent(event);
    render();
    assert.equal(v.targetPitchCents, 30);
    assert.equal(on(72).targetPitchCents, -45);
  });
  it("keeps non-realtime tuning out of held notes even after controller changes and applies realtime tuning immediately", () => {
    for (const realtime of [false, true]) {
      const { engine: e, on, render, specs } = sample([], [], 48000);
      const v = on(60);
      render(256);
      const [event] = commands([octave(realtime, 0x8001, 30)]);
      e.dispatchTimelineEvent(event);
      e.controlChange(0, 7, 96);
      e.controlChange(0, 121, 0);
      render(128);
      assert.equal(v.targetPitchCents, realtime ? 30 : 0);
      assert.equal(on(72).targetPitchCents, 30);
      assert.equal(on(61).targetPitchCents, 0);
      for (const channel of [1, 15, 16]) {
        e.noteOn(channel, 60, 100, specs());
        assert.equal(e.voices.at(-1)?.targetPitchCents, channel === 15 ? 30 : 0);
      }
      e.dispatchTimelineEvent(commands([octave(true, 2, -40)])[0]);
      render(128);
      // FluidSynthのScale/Octaveは指定先に加え、同じ調律プログラム0を使っていた声も変わる。
      assert.equal(v.targetPitchCents, -40);
    }
  });
  it("selects a tuning bank via RPN4 then its program via RPN3 and honors the all-7F no-change marker", () => {
    const { engine: e, on, render } = sample();
    const v = on(60);
    const rpn = (id: number, value: number) => {
      e.controlChange(0, 101, 0);
      e.controlChange(0, 100, id);
      e.controlChange(0, 6, value);
      render();
    };
    e.dispatchTimelineEvent(
      commands([sx(127, 16, 8, 7, 3, 5, 2, 60, 59, 64, 0, 61, 127, 127, 127)])[0],
    );
    rpn(3, 5);
    rpn(4, 3);
    assert.equal(v.targetPitchCents, 0);
    rpn(3, 5);
    assert.equal(v.targetPitchCents, -50);
    assert.equal(on(61).targetPitchCents, 0);
    e.dispatchTimelineEvent(commands([sx(126, 127, 8, 7, 3, 5, 1, 60, 61, 0, 0)])[0]);
    render();
    assert.equal(v.targetPitchCents, -50);
    assert.equal(on(60).targetPitchCents, 100);
    const changes = commands([sx(127, 127, 8, 2, 5, 1, 60, 60, 32, 0)]);
    e.dispatchTimelineEvent(changes[0]);
    rpn(4, 0);
    rpn(3, 5);
    assert.equal(on(60).targetPitchCents, 25);
  });
  it("tunes the root and the target before applying scaleTuning and computing portamento", () => {
    const { engine: e, on } = sample([[G.ScaleTuning, 50]]);
    const cents = Array(12).fill(0);
    cents[0] = 50;
    cents[7] = -25;
    const data = cents.flatMap((n) => [(((n + 100) * 8192) / 100) >> 7, 0]);
    e.dispatchTimelineEvent(commands([sx(127, 127, 8, 9, 0, 0, 1, ...data)])[0]);
    e.controlChange(0, 5, 64);
    e.controlChange(0, 84, 60);
    const v = on(67);
    assert.equal(v.targetPitchCents, 12.5);
    assert.equal(v.portaCents, -312.5);
  });
  it("restores channel-local GS and XG scale settings through seeks, including the last pitch class", () => {
    const data = [64, 17, 64, 94, ...Array(10).fill(64), 48];
    const events = commands([
      sx(65, 16, 66, 18, ...data, -data.reduce((a, b) => a + b, 0) & 127),
      packet(100, [67, 16, 76, 0, 0, 126, 0, 247]),
      packet(101, [67, 16, 76, 8, 0, 76, 84, 247]),
    ]);
    const { engine: e, on } = sample();
    loadTimeline(e, events, 1);
    e.seek(0.04);
    assert.equal(on(60).targetPitchCents, 30);
    assert.equal(on(71).targetPitchCents, -16);
    e.seek(0.2);
    assert.equal(on(60).targetPitchCents, 0);
    assert.equal(on(59).targetPitchCents, 20);
    e.seek(0);
    assert.equal(on(59).targetPitchCents, 0);
  });
  it("assembles the maximum banked message, rejecting malformed lengths, counts and addresses", () => {
    const bytes = [
      127,
      127,
      8,
      7,
      0,
      0,
      127,
      ...Array.from({ length: 127 }, (_, k) => [k, k, 64, 0]).flat(),
      247,
    ];
    const events = [
      packet(0, bytes.slice(0, 260)),
      packet(4, bytes.slice(260), 0xf7),
      packet(5, bytes.slice(0, 504).concat(247)),
      packet(6, [...bytes.slice(0, -1), 0, 247]),
      packet(7, [127, 127, 8, 9, 0, 0, 1, 64, 247]),
      packet(8, [127, 127, 8, 2, 3, 0, 247]),
    ];
    const input = parseSmf(
      encodeSmf({ format: 0, division: 480, tracks: [{ events, endTick: 16 }] }),
    );
    assert.deepEqual(input.document.tracks[0].events, events);
    assert.equal(input.sequence.length, 1);
    const [event] = input.sequence;
    assert.ok(event.type === "tuning" && event.tuning.kind === "notes");
    assert.equal(event.tick, 4);
    assert.equal(event.tuning.changes.length, 127);
    assert.deepEqual(event.tuning.changes.at(-1), { key: 126, cents: 50 });
  });
});
