import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMidiSong, encodeSmf, parseSmf, type MidiEvent } from "@/lib/midi";
import { MidiPorts } from "../../public/worklets/midi-ports.js";
import { SynthEngine } from "../../public/worklets/synth-engine.js";
import { compileSongTimeline } from "./timeline";
import { loadTimeline } from "./timeline-fixture";

const port = (tick: number, id: number): MidiEvent => ({
  type: "meta",
  tick,
  metaType: 0x21,
  data: Uint8Array.of(id),
});
const on = (tick: number): MidiEvent => ({
  type: "noteOn",
  tick,
  channel: 0,
  pitch: 60,
  velocity: 100,
});
const off = (tick: number): MidiEvent => ({
  type: "noteOff",
  tick,
  channel: 0,
  pitch: 60,
  velocity: 0,
});
const cc = (tick: number, controller: number, value: number): MidiEvent => ({
  type: "cc",
  tick,
  channel: 0,
  controller,
  value,
});
const song = (tracks: MidiEvent[][]) =>
  parseSmf(
    encodeSmf({
      format: 1,
      division: 480,
      tracks: tracks.map((events) => ({ events, endTick: 960 })),
    }),
  );

describe("SMF MIDI ports", () => {
  it("matches keys and programs by port even when a track changes port and another sends the release", () => {
    const input = song([
      [
        { type: "programChange", tick: 0, channel: 0, program: 2 },
        on(0),
        port(5, 2),
        { type: "programChange", tick: 5, channel: 0, program: 41 },
        on(5),
        off(30),
      ],
      [off(60), port(70, 2), on(70), port(80, 0), cc(80, 120, 0)],
      [port(0, 2), off(90)],
    ]);
    assert.deepEqual(
      input.tracks.flatMap((t) => t.notes.map((n) => [n.port, n.channel, n.durationTicks])),
      [
        [0, 0, 60],
        [2, 0, 25],
        [2, 0, 20],
      ],
    );
    assert.deepEqual(
      input.initialChannels.map((c) => [c.port, c.channel, c.program]),
      [
        [0, 0, 2],
        [2, 0, 41],
      ],
    );
    assert.deepEqual(
      input.sequence.filter((e) => e.type === "noteOn").map((e) => e.program),
      [2, 41, 41],
    );
    assert.equal(input.diagnostics.unclosedNotes, 0);
    assert.equal(input.diagnostics.unmatchedNoteOffs, 0);
    assert.deepEqual(parseSmf(encodeSmf(input)).document, input.document);
  });
  it("applies pressure, pitch, portamento, pedals, silence and mutes only on the addressed port", () => {
    const input = song([
      [on(0), off(720)],
      [
        port(0, 255),
        cc(0, 37, 4),
        cc(0, 64, 127),
        on(0),
        { type: "pitchBend", tick: 1, channel: 0, value: 1000 },
        { type: "channelPressure", tick: 1, channel: 0, pressure: 91 },
        { type: "polyPressure", tick: 1, channel: 0, pitch: 60, pressure: 82 },
        off(12),
        cc(240, 120, 0),
      ],
    ]);
    const events = compileSongTimeline(input, new Map(), {
      psgByChannel: new Map([
        [0, "triangle"],
        [4080, "pulse25"],
      ]),
    });
    const e = new SynthEngine(48000);
    loadTimeline(e, events, 1);
    e.play();
    const render = (count: number) => e.render(new Float32Array(count), new Float32Array(count));
    render(1024);
    assert.deepEqual(
      e.voices.map((v) => [v.channel, v.waveform, v.sustained]),
      [
        [0, "triangle", false],
        [4080, "pulse25", true],
      ],
    );
    for (const [channel, bend, pressure, key] of [
      [0, 0, 0, 0],
      [4080, 1000, 91, 82],
    ]) {
      const ch = e.ports.channels[channel];
      assert.deepEqual(
        [ch.pitchBend, ch.channelPressure, ch.keyPressure[60]],
        [bend, pressure, key],
      );
    }
    assert.equal(e.ports.portamentoLsbSeen[0], 0);
    assert.equal(e.ports.portamentoLsbSeen[255], 1);
    e.setChannelMuted(4080, true);
    render(256);
    assert.deepEqual(
      e.voices.map((v) => v.channel),
      [0],
    );
    e.setChannelMuted(4080, false);
    e.seek(0);
    render(12500);
    assert.deepEqual(
      e.voices.map((v) => v.channel),
      [0],
    );
    e.seek(0.1);
    assert.equal(e.ports.channels[4080].pitchBend, 1000);
    assert.equal(e.ports.channels[0].pitchBend, 0);
    e.seek(0);
    assert.equal(e.ports.channels[4080].pitchBend, 0);
    assert.equal(e.ports.portamentoLsbSeen[255], 0);
  });
  it("tracks a separate MIDI port in the selected Format 2 pattern", () => {
    const input = createMidiSong(
      {
        format: 2,
        division: 96,
        tracks: [
          { endTick: 0, events: [] },
          { endTick: 24, events: [port(0, 3), on(1)] },
        ],
      },
      { patternIndex: 1 },
    );
    assert.equal(input.initialChannels[0].port, 3);
    assert.deepEqual(
      input.sequence.map((e) => [e.trackIndex, e.port]),
      [
        [1, 3],
        [1, 3],
      ],
    );
  });
});

describe("MIDI port state", () => {
  it("initializes late channels from their own port and leaves retained controls intact", () => {
    const ports = new MidiPorts();
    assert.ok(ports.resetPort(255, "gm2"));
    assert.ok(ports.masterControl(255, "volume", 0.25));
    assert.ok(ports.changeMode(4080, 126, 3));
    const channel = ports.performanceChannel(4089)!;
    assert.equal(channel.cc[0], 120);
    assert.equal(channel.master.volume, 0.25);
    assert.equal(channel.mono, true);
    assert.equal(ports.channels[9].master.volume, 1);
    assert.ok(ports.changeMode(4080, 124, 0));
    assert.equal(ports.performanceChannel(4089), undefined);
    channel.muted = true;
    channel.retained = true;
    ports.reset();
    const next = ports.performanceChannel(4089)!;
    assert.notEqual(next, channel);
    assert.equal(channel.master.volume, 0.25);
    assert.equal(next.master.volume, 1);
    assert.equal(next.muted, true);
    assert.equal(next.cc[0], 0);
  });
});
