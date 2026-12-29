import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createMidiSong,
  tempoEvent,
  timeSignatureEvent,
  type MidiNote,
  type MidiEvent,
} from "./index";
import { channelPrograms, measureLines, noteWindow } from "./roll-window";

test("visible notes include long notes starting far outside the viewport after seeking", () => {
  const events: MidiEvent[] = [{ type: "noteOn", tick: 0, channel: 0, pitch: 48, velocity: 100 }];
  for (let i = 0; i < 128; i++) {
    const key = { channel: 1, pitch: 60, velocity: 90 };
    events.push(
      { type: "noteOn", tick: i * 480, ...key },
      { type: "noteOff", tick: i * 480 + 120, ...key },
    );
  }
  events.push({ type: "noteOff", tick: 128 * 480, channel: 0, pitch: 48, velocity: 0 });
  const song = createMidiSong({
    format: 0,
    division: 480,
    tracks: [{ endTick: 128 * 480, events }],
  });
  const visit = noteWindow(song);
  for (const start of [62.1, 2, 35.4, 65]) {
    const seen: MidiNote[] = [];
    visit(start, start + 1, (n) => seen.push(n));
    assert.deepEqual(
      seen,
      song.tracks[0].notes.filter(
        (n) => n.startTime <= start + 1 && n.startTime + n.duration >= start,
      ),
    );
  }
});

test("beats cross a mid-beat tempo change and restart exactly at a new meter", () => {
  const song = createMidiSong({
    format: 0,
    division: 480,
    tracks: [{ endTick: 2400, events: [tempoEvent(240, 1000000), timeSignatureEvent(720, 3, 8)] }],
  });
  const map = measureLines(song);
  assert.deepEqual(map.info(0.24), { bpm: 120, numerator: 4, denominator: 4 });
  assert.deepEqual(map.info(1.25), { bpm: 60, numerator: 3, denominator: 8 });
  const lines: [number, boolean][] = [];
  map.visit(0, 3, 1 / 130, (t, bar) => lines.push([t, bar]));
  assert.deepEqual(lines, [
    [0, true],
    [0.75, false],
    [1.25, true],
    [1.75, false],
    [2.25, false],
    [2.75, true],
  ]);
  const boundary: number[] = [];
  map.visit(1.249, 1.4, 1 / 130, (t) => boundary.push(t));
  assert.deepEqual(boundary, [1.25]);
});

test("channel names follow sounding programs on separate ports after a seek", () => {
  const note = { type: "noteOn", channel: 0, pitch: 60, velocity: 92 } as const;
  const song = createMidiSong({
    format: 1,
    division: 480,
    tracks: [
      {
        endTick: 1440,
        events: [
          { ...note, tick: 0 },
          { type: "programChange", channel: 0, program: 40, tick: 240 },
          { ...note, pitch: 62, tick: 480 },
          { ...note, pitch: 65, tick: 960 },
        ],
      },
      {
        endTick: 1440,
        events: [
          { type: "meta", tick: 0, metaType: 0x21, data: new Uint8Array([1]) },
          { type: "programChange", channel: 0, program: 65, tick: 0 },
          { ...note, tick: 0 },
        ],
      },
    ],
  });
  const map = channelPrograms(song);
  assert.equal(map.lastChange(1), 0.5);
  assert.equal(map.at(0, 0.5).program, 40);
  assert.equal(map.at(16, 0.5).program, 65);
  assert.equal(map.at(0, 0.49).program, 0);
});
