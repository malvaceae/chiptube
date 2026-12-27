import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { encodeSmf, parseSmf, type MidiEvent } from "@/lib/midi";
import { parseSf2 } from "@/lib/sf2";
import { SynthEngine } from "../../public/worklets/synth-processor.js";
import { requiredPresets } from "./presets";
import { compileSongTimeline } from "./timeline";

const sx = (tick: number, ...data: number[]): MidiEvent => ({
  tick,
  type: "sysex",
  status: 0xf0,
  data: Uint8Array.of(...data, 0xf7),
});
const gs = (tick: number, ...bytes: number[]) =>
  sx(tick, 0x41, 0x10, 0x42, 0x12, ...bytes, -bytes.reduce((a, b) => a + b, 0) & 127);
const xg = (tick: number, ...bytes: number[]) => sx(tick, 0x43, 0x10, 0x4c, ...bytes);
const gm = (tick: number, version = 1) => sx(tick, 0x7e, 0x7f, 9, version);
const cc = (tick: number, controller: number, value: number, channel = 0): MidiEvent => ({
  tick,
  type: "cc",
  channel,
  controller,
  value,
});
const pc = (tick: number, program = 0, channel = 0): MidiEvent => ({
  tick,
  type: "programChange",
  channel,
  program,
});
const note = (tick: number, channel = 0, pitch = 60): MidiEvent => ({
  tick,
  type: "noteOn",
  channel,
  pitch,
  velocity: 100,
});
const read = (...tracks: MidiEvent[][]) =>
  parseSmf(
    encodeSmf({
      format: 1,
      division: 480,
      tracks: tracks.map((events) => ({ events, endTick: 960 })),
    }),
  );
const render = (engine: SynthEngine, n: number) =>
  engine.render(new Float32Array(n), new Float32Array(n));
const piano = parseSf2(readFileSync("public/soundfonts/0000.sf2"));
const kit = parseSf2(readFileSync("public/soundfonts/8000.sf2"));
const banks = new Map([
  ["0000.sf2", piano],
  ["0100.sf2", piano],
  ["0200.sf2", piano],
  ["8000.sf2", kit],
]);

describe("SMF playback system messages", () => {
  it("uses GS MSB, ignores GM bank changes, and takes GM2 and XG variations from LSB only after program change", () => {
    const input = read([
      cc(0, 0, 1),
      cc(0, 32, 2),
      pc(0),
      note(0),
      gm(10),
      cc(10, 0, 1),
      cc(10, 32, 2),
      pc(10),
      note(10),
      gm(20, 3),
      cc(20, 0, 121),
      cc(20, 32, 2),
      pc(20),
      note(20),
      cc(21, 32, 1),
      note(21),
      pc(22),
      note(22),
      xg(30, 0, 0, 126, 0),
      cc(30, 32, 2),
      pc(30),
      note(30),
      cc(31, 32, 99),
      pc(31),
      note(31),
      gs(40, 64, 0, 127, 0),
      cc(40, 32, 1),
      pc(40),
      note(40),
    ]);
    assert.deepEqual(
      compileSongTimeline(input, banks)
        .filter((e) => e.type === "noteOn")
        .map((e) => e.voices[0].bankKey),
      [
        "0100.sf2",
        "0000.sf2",
        "0200.sf2",
        "0200.sf2",
        "0100.sf2",
        "0200.sf2",
        "0000.sf2",
        "0000.sf2",
      ],
    );
    assert.deepEqual(
      requiredPresets(input).map((p) => p.soundFontFile),
      ["0000.sf2"],
    );
  });
  it("uses the active rhythm part even outside channel 10 and separates melodic and drum voices for identical keys", () => {
    const input = read([
      gs(0, 64, 0x10, 21, 0),
      note(0, 9),
      pc(1, 27),
      gs(1, 64, 0x11, 21, 1),
      note(1),
      gs(2, 64, 0x11, 21, 0),
      note(2),
      gm(3, 3),
      cc(3, 0, 120),
      note(3),
      pc(4),
      note(4),
      cc(5, 0, 121, 9),
      pc(5, 0, 9),
      note(5, 9),
      xg(6, 0, 0, 127, 0),
      cc(6, 0, 127),
      pc(6),
      note(6),
      cc(7, 0, 0),
      cc(7, 32, 1),
      pc(7),
      note(7),
      xg(8, 8, 0, 7, 1),
      note(8),
      xg(9, 8, 0, 7, 0),
      note(9),
    ]);
    assert.deepEqual(
      input.initialChannels.map((c) => [c.channel, c.isDrum]),
      [
        [0, true],
        [9, false],
      ],
    );
    assert.deepEqual(
      requiredPresets(input).map((p) => p.soundFontFile),
      ["0000.sf2", "8000.sf2"],
    );
    assert.deepEqual(
      compileSongTimeline(input, banks)
        .filter((e) => e.type === "noteOn")
        .map((e) => e.voices[0]?.bankKey),
      [
        "0000.sf2",
        "8000.sf2",
        "0000.sf2",
        "0000.sf2",
        "8000.sf2",
        "0000.sf2",
        "8000.sf2",
        "0100.sf2",
        "8000.sf2",
        "0000.sf2",
      ],
    );
  });
  it("resets only the selected port at the final packet, kills held sound and keeps user mutes through seeks", () => {
    const input = read(
      [cc(0, 7, 44), note(0)],
      [
        { tick: 0, type: "meta", metaType: 0x21, data: Uint8Array.of(2) },
        pc(0, 9),
        cc(0, 37, 2),
        cc(0, 7, 32),
        cc(0, 64, 127),
        note(0),
        { tick: 12, type: "sysex", status: 0xf0, data: Uint8Array.of(0x7e, 127) },
        { tick: 20, type: "sysex", status: 0xf7, data: Uint8Array.of(9, 3, 247) },
        note(40),
      ],
    );
    assert.equal(input.tracks[1].notes[0].durationTicks, 20);
    assert.deepEqual(
      input.sequence.filter((e) => e.type === "noteOn").map((e) => e.program),
      [0, 9, 0],
    );
    const e = new SynthEngine(48000);
    e.setChannelMuted(33, true);
    e.loadTimeline(
      compileSongTimeline(input, new Map(), {
        psgByChannel: new Map([
          [0, "triangle"],
          [32, "triangle"],
        ]),
      }),
      1,
    );
    e.play();
    render(e, 980);
    assert.equal(e.voices.length, 2);
    assert.equal(e.channels[32].cc[7], 32);
    render(e, 100);
    assert.deepEqual(
      e.voices.map((v) => v.channel),
      [0],
    );
    assert.equal(e.channels[0].cc[7], 44);
    assert.equal(e.channels[32].cc[7], 100);
    assert.equal(e.channels[32].cc[0], 121);
    assert.equal(e.channels[33].muted, true);
    assert.equal(e.portamentoLsbSeen[2], 0);
    e.seek(0.01);
    assert.equal(e.channels[32].cc[7], 32);
    e.seek(0.03);
    assert.equal(e.channels[32].cc[7], 100);
    assert.equal(e.channels[32].sustain, false);
    assert.equal(e.voices.length, 0);
  });
  it("applies a rhythm bank to RPN 5 before the next program and resets GS controllers without losing volume", () => {
    const input = read([
      gm(0, 3),
      cc(1, 0, 120),
      cc(1, 101, 0),
      cc(1, 100, 5),
      cc(1, 6, 8),
      note(2),
      pc(3),
      note(4),
      gs(10, 64, 0, 127, 0),
      cc(11, 7, 39),
      cc(11, 64, 127),
      gs(12, 64, 17, 21, 1),
      note(13),
    ]);
    const engine = new SynthEngine(48000);
    engine.loadTimeline(compileSongTimeline(input, banks), 1);
    engine.seek(0.006);
    assert.equal(engine.channels[0].modulationDepthCents, 50);
    assert.deepEqual(
      input.tracks[0].notes.map((n) => n.isDrum),
      [false, true, true],
    );
    engine.seek(0.02);
    assert.equal(engine.channels[0].cc[7], 39);
    assert.equal(engine.channels[0].sustain, false);
    assert.equal(engine.channels[0].rhythm, true);
  });
  it("clears the single-port effect tail on reset without changing master gain", () => {
    const engine = new SynthEngine(48000, { masterGain: 0.33 });
    const events = compileSongTimeline(read([note(0), gm(240)]), new Map(), {
      psgByChannel: new Map([[0, "triangle"]]),
    });
    engine.loadTimeline(events, 1);
    engine.play();
    render(engine, 12000);
    const out = new Float32Array(8192);
    engine.render(out, new Float32Array(out.length));
    assert.equal(
      out.some((n) => n !== 0),
      false,
    );
    assert.equal(engine.masterGain, 0.33);
  });
  it("retains but never executes stray escapes, long packets, invalid addresses, checksums, lengths and device IDs", () => {
    const input = read([
      pc(0, 44),
      note(0),
      { tick: 1, type: "sysex", status: 0xf7, data: Uint8Array.of(0xf0, 126, 127, 9, 1, 247) },
      sx(2, 0x41, 16, 66, 18, 64, 0, 127, 0, 0),
      sx(3, 126, 17, 9, 1),
      sx(4, 126, 127, 9, 1, 0),
      gs(5, 64, 17, 21, 3),
      xg(6, 0, 0, 126, 1),
      { tick: 7, type: "sysex", status: 0xf0, data: new Uint8Array(32768) },
      { tick: 8, type: "sysex", status: 0xf7, data: Uint8Array.of(126, 127, 9, 1, 247) },
      note(9),
    ]);
    assert.deepEqual(
      input.sequence.filter((e) => e.type === "noteOn").map((e) => e.program),
      [44, 44],
    );
    assert.deepEqual(parseSmf(encodeSmf(input)).document, input.document);
  });
});
