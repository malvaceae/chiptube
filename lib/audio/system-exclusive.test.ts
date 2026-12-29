import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { encodeSmf, parseSmf, type MidiEvent } from "@/lib/midi";
import { parseSf2 } from "@/lib/sf2";
import { SynthEngine } from "../../public/worklets/synth-engine.js";
import { requiredPresets } from "./presets";
import { compileSongTimeline } from "./timeline";
import { loadTimeline } from "./timeline-fixture";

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
    loadTimeline(
      e,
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
    assert.equal(e.ports.channels[32].cc[7], 32);
    render(e, 100);
    assert.deepEqual(
      e.voices.map((v) => v.channel),
      [0],
    );
    assert.equal(e.ports.channels[0].cc[7], 44);
    assert.equal(e.ports.channels[32].cc[7], 100);
    assert.equal(e.ports.channels[32].cc[0], 121);
    assert.equal(e.ports.channels[33].muted, true);
    assert.equal(e.ports.portamentoLsbSeen[2], 0);
    e.seek(0.01);
    assert.deepEqual(
      e.voices.map((v) => v.channel),
      [0, 32],
    );
    assert.equal(e.ports.channels[32].cc[7], 32);
    e.seek(0.03);
    assert.equal(e.ports.channels[32].cc[7], 100);
    assert.equal(e.ports.channels[32].sustain, false);
    assert.deepEqual(
      e.voices.map((v) => v.channel),
      [0],
    );
    assert.equal(e.ports.channels[33].muted, true);
  });
  it("keeps the committed instrument for transposition and mono recall while the next bank is pending", () => {
    const input = read([
      gm(0, 3),
      sx(0, 127, 127, 4, 4, 0, 76),
      cc(0, 68, 127),
      cc(1, 0, 120),
      note(2),
      pc(24),
      note(25, 0, 62),
      { type: "noteOff", channel: 0, pitch: 62, tick: 50, velocity: 0 },
    ]);
    for (const sample of [true, false]) {
      const e = new SynthEngine(48000);
      for (const [key, bank] of banks) e.registerSampleBank(key, bank.sampleData);
      loadTimeline(
        e,
        compileSongTimeline(
          input,
          banks,
          sample ? {} : { psgByChannel: new Map([[0, "triangle"]]) },
        ),
        1,
      );
      const active = () => e.voices.filter((v) => !v.released && !v.releasePending);
      e.play();
      render(e, 1024);
      assert.ok(active().length);
      assert.ok(active().every((v) => !v.rhythm && v.targetPitchCents === 1200));
      render(e, 1024);
      assert.ok(active().length);
      assert.ok(active().every((v) => v.rhythm && v.targetPitchCents === 0));
      render(e, 1024);
      assert.ok(active().length);
      assert.ok(active().every((v) => !v.rhythm && v.targetPitchCents === 1200));
    }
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
    loadTimeline(engine, compileSongTimeline(input, banks), 1);
    engine.seek(0.006);
    assert.equal(engine.ports.channels[0].modulationDepthCents, 50);
    assert.deepEqual(
      input.tracks[0].notes.map((n) => n.isDrum),
      [false, true, true],
    );
    engine.seek(0.02);
    assert.equal(engine.ports.channels[0].cc[7], 39);
    assert.equal(engine.ports.channels[0].sustain, false);
    assert.equal(engine.ports.channels[0].rhythm, true);
  });
  it("clears the single-port effect tail on reset without changing master gain", () => {
    const engine = new SynthEngine(48000);
    engine.setMasterGain(0.33);
    const events = compileSongTimeline(read([note(0), gm(240)]), new Map(), {
      psgByChannel: new Map([[0, "triangle"]]),
    });
    loadTimeline(engine, events, 1);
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
  it("changes volume, tuning and balance on a held sound without modifying player volume or CC7", () => {
    const master = (tick: number, id: number, lsb: number, msb: number) =>
      sx(tick, 127, 127, 4, id, lsb, msb);
    const input = read([
      cc(0, 7, 110),
      note(0),
      master(100, 1, 0, 64),
      master(100, 2, 0, 0),
      master(100, 3, 0, 96),
      master(100, 4, 0, 76),
      cc(140, 121, 0),
      master(200, 1, 0, 0),
      master(300, 1, 127, 127),
    ]);
    const engine = new SynthEngine(48000);
    engine.setMasterGain(0.45);
    loadTimeline(
      engine,
      compileSongTimeline(input, new Map(), { psgByChannel: new Map([[0, "triangle"]]) }),
      1,
    );
    engine.play();
    render(engine, 4800);
    const v = engine.voices[0];
    const gain = v.targetGain;
    render(engine, 3200);
    assert.equal(v.targetPitchCents, 1250);
    assert.equal(v.mix.right, 0);
    assert.ok(v.mix.left > 0);
    assert.equal(engine.ports.channels[0].cc[7], 110);
    assert.equal(engine.masterGain, 0.45);
    render(engine, 1500);
    assert.ok(Math.abs(v.targetGain / gain - (8192 / 16383) ** 2) < 1e-6);
    render(engine, 1300);
    assert.equal(v.targetGain, 0);
    render(engine, 4800);
    assert.ok(v.targetGain > 0);
    engine.seek(0.12);
    assert.equal(engine.ports.channels[0].master.balance, -1);
    engine.seek(0.02);
    assert.equal(engine.ports.channels[0].master.balance, 0);
  });

  it("restores GS and XG master controls per port, accepts a split tune and leaves drum kits untransposed", () => {
    const input = read(
      [
        gs(0, 64, 0, 4, 96),
        gs(0, 64, 0, 5, 66),
        gs(0, 64, 0, 6, 127),
        {
          tick: 0,
          type: "sysex",
          status: 0xf0,
          data: Uint8Array.of(65, 16, 66, 18, 64, 0, 0, 0, 4),
        },
        { tick: 1, type: "sysex", status: 0xf7, data: Uint8Array.of(6, 4, 50, 247) },
        note(2),
        note(2, 9),
        gm(250),
      ],
      [
        { tick: 0, type: "meta", metaType: 0x21, data: Uint8Array.of(255) },
        xg(0, 0, 0, 126, 0),
        xg(0, 0, 0, 0, 0, 3, 9, 12),
        xg(0, 0, 0, 4, 32),
        xg(0, 0, 0, 6, 63),
        gs(0, 64, 0, 5, 76),
        gs(0, 64, 0, 4, 104),
        note(2),
      ],
    );
    const engine = new SynthEngine(48000);
    loadTimeline(engine, compileSongTimeline(input, banks), 1);
    engine.registerSampleBank("0000.sf2", piano.sampleData);
    engine.registerSampleBank("8000.sf2", kit.sampleData);
    engine.play();
    render(engine, 384);
    assert.equal(engine.ports.channels[0].master.volume, 96 / 127);
    assert.equal(engine.ports.channels[0].master.pan, 0.5);
    assert.equal(engine.ports.channels[4080].master.volume, 32 / 127);
    assert.equal(engine.voices.find((v) => v.channel === 0)?.targetPitchCents, 210);
    assert.equal(engine.voices.find((v) => v.channel === 9)?.targetPitchCents, 10);
    assert.equal(engine.voices.find((v) => v.channel === 4080)?.targetPitchCents, -110);
    engine.seek(0.5);
    assert.equal(engine.ports.channels[0].master.volume, 1);
    assert.equal(engine.ports.channels[4080].master.volume, 32 / 127);
  });

  it("ignores out-of-range or incomplete master commands", () => {
    const input = read([
      gs(0, 64, 0, 5, 39),
      gs(0, 64, 0, 6, 0),
      gs(0, 64, 0, 0, 0, 0, 1, 0),
      gs(0, 64, 0, 0, 0, 4, 16, 0),
      gs(0, 64, 0, 0, 0, 4, 0),
      sx(0, 127, 127, 4, 4, 0, 120),
      sx(0, 127, 127, 4, 1, 0),
      xg(0, 0, 0, 126, 0),
      xg(0, 0, 0, 0, 0, 8, 0, 0),
    ]);
    assert.deepEqual(
      input.sequence.map((e) => e.type),
      ["systemReset"],
    );
  });

  it("applies GS tone and XG part commands in track order, including bank changes at the same tick", () => {
    const input = read([
      gs(0, 64, 17, 0, 1, 0),
      gs(0, 64, 17, 25, 46),
      gs(0, 64, 17, 28, 9),
      gs(0, 64, 17, 33, 51),
      gs(0, 64, 17, 34, 53),
      gs(0, 64, 17, 22, 67),
      note(0),
      cc(1, 7, 65),
      xg(2, 8, 0, 11, 44),
      xg(100, 0, 0, 126, 0),
      xg(100, 8, 1, 1, 0),
      xg(100, 8, 1, 2, 2),
      note(100, 1),
      xg(100, 8, 1, 3, 0),
      xg(100, 8, 1, 11, 66),
      xg(100, 8, 1, 14, 108),
      xg(100, 8, 1, 18, 43),
      xg(100, 8, 1, 19, 48),
      xg(100, 8, 1, 8, 62),
      note(100, 1, 61),
    ]);
    assert.deepEqual(
      input.initialChannels.map((c) => [c.channel, c.volume, c.pan]),
      [
        [0, 46, 9],
        [1, 100, 64],
      ],
    );
    const events = compileSongTimeline(input, banks);
    assert.deepEqual(
      events.filter((e) => e.type === "noteOn").map((e) => e.voices[0].bankKey),
      ["0100.sf2", "0000.sf2", "0200.sf2"],
    );
    const e = new SynthEngine(48000);
    for (const [key, bank] of banks) e.registerSampleBank(key, bank.sampleData);
    loadTimeline(e, events, 1);
    e.play();
    render(e, 512);
    assert.deepEqual(
      [7, 10, 93, 91].map((i) => e.ports.channels[0].cc[i]),
      [65, 9, 51, 53],
    );
    assert.equal(e.voices[0].targetPitchCents, 300);
    render(e, 5000);
    assert.deepEqual(
      [7, 10, 93, 91].map((i) => e.ports.channels[1].cc[i]),
      [66, 108, 43, 48],
    );
    assert.equal(e.voices[0].targetPitchCents, -200);
  });
  it("applies part mono and random pan locally, with reproducible pan until CC10", () => {
    const input = read([
      note(0),
      note(0, 1),
      gs(12, 64, 18, 19, 0),
      gs(12, 64, 18, 28, 0),
      note(15, 1, 61),
      note(30, 1, 63),
      cc(50, 10, 64, 1),
      note(60, 0, 64),
    ]);
    assert.deepEqual(
      input.tracks[0].notes.slice(0, 2).map((n) => n.durationTicks),
      [960, 12],
    );
    const e = new SynthEngine(48000);
    loadTimeline(
      e,
      compileSongTimeline(input, new Map(), {
        psgByChannel: new Map([
          [0, "triangle"],
          [1, "triangle"],
        ]),
      }),
      1,
    );
    e.play();
    render(e, 1200);
    const part = () => e.voices.filter((v) => v.channel === 1 && !v.released);
    assert.equal(e.ports.channels[0].mono, false);
    assert.equal(e.ports.channels[1].mono, true);
    const position = part()[0].targetPan;
    render(e, 1000);
    assert.equal(part().length, 1);
    assert.notEqual(part()[0].targetPan, position);
    render(e, 1024);
    assert.equal(part()[0].targetPan, 0);
    assert.equal(e.voices.filter((v) => v.channel === 0).length, 2);
    e.seek(0);
    render(e, 1200);
    assert.equal(part()[0].targetPan, position);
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
