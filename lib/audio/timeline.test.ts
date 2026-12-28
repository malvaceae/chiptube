import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import {
  encodeSmf,
  parseSmf,
  type MidiDocument,
  type MidiEvent,
  createMidiSong,
  tempoEvent,
  timeSignatureEvent,
  trackNameEvent,
} from "@/lib/midi";
import { parseSf2, type Sf2Bank } from "@/lib/sf2";
import { SynthEngine } from "../../public/worklets/synth-engine.js";
import type { TimelineEvent } from "./protocol";
import { requiredPresets, resolveSoundFontFile } from "./presets";
import { compileSongTimeline, createPsgVoiceSpec } from "./timeline";
import { sample, rms } from "./sample-fixture";
import { loadTimeline } from "./timeline-fixture";

describe("compileSongTimeline", () => {
  it("maps GM melodic and drum presets to public/soundfonts filenames", () => {
    assert.equal(resolveSoundFontFile(0, 0), "0000.sf2");
    assert.equal(resolveSoundFontFile(0, 127), "007f.sf2");
    assert.equal(resolveSoundFontFile(128, 0), "8000.sf2");
    assert.equal(resolveSoundFontFile(128, 48), "8000.sf2");
    assert.throws(() => resolveSoundFontFile(0, 128), RangeError);
    assert.throws(() => resolveSoundFontFile(-1, 0), RangeError);
  });

  it("loads only sounding GM presets and skips PSG channels", () => {
    const song = createMidiSong({
      format: 0,
      division: 480,
      tracks: [
        {
          endTick: 480,
          events: [
            { tick: 0, type: "programChange", channel: 0, program: 80 },
            { tick: 0, type: "noteOn", channel: 0, pitch: 60, velocity: 64 },
            { tick: 10, type: "noteOn", channel: 9, pitch: 40, velocity: 80 },
            { tick: 20, type: "programChange", channel: 0, program: 81 },
          ],
        },
      ],
    });
    const expected = [
      { bank: 0, program: 80, soundFontFile: "0050.sf2" },
      { bank: 128, program: 0, soundFontFile: "8000.sf2" },
    ];
    assert.deepEqual(requiredPresets(song), expected);
    assert.deepEqual(requiredPresets(song, new Map([[0, "pulse50"]])), expected.slice(1));
    assert.deepEqual(
      requiredPresets(
        song,
        new Map([
          [0, "triangle"],
          [9, "noise"],
        ]),
      ),
      [],
    );
  });

  it("compiles a parsed song with bundled SF2 banks into sorted worklet events", () => {
    const songInput: MidiDocument = {
      format: 1,
      division: 480,
      tracks: [
        { endTick: 960, events: [tempoEvent(0, 500_000), timeSignatureEvent(0, 4, 4)] },
        {
          endTick: 960,
          events: [
            trackNameEvent("Piano"),
            { tick: 0, type: "programChange", channel: 0, program: 0 },
            { tick: 0, type: "cc", channel: 0, controller: 7, value: 110 },
            { tick: 0, type: "noteOn", channel: 0, pitch: 60, velocity: 100 },
            { tick: 480, type: "noteOff", channel: 0, pitch: 60, velocity: 0 },
          ],
        },
        {
          endTick: 960,
          events: [
            trackNameEvent("Drums"),
            { tick: 480, type: "noteOn", channel: 9, pitch: 36, velocity: 120 },
            { tick: 720, type: "noteOff", channel: 9, pitch: 36, velocity: 0 },
          ],
        },
      ],
    };
    const parsed = parseSmf(encodeSmf(songInput));
    const banks = new Map<string, Sf2Bank>();

    for (const preset of requiredPresets(parsed)) {
      const bytes = readFileSync(resolve(process.cwd(), "public/soundfonts", preset.soundFontFile));
      banks.set(preset.soundFontFile, parseSf2(bytes));
    }

    const timeline = compileSongTimeline(parsed, banks);
    assert.ok(timeline.length >= 5);

    // Strictly monotonic non-decreasing timestamps
    for (let i = 1; i < timeline.length; i++) {
      assert.ok(timeline[i].time >= timeline[i - 1].time);
    }

    const noteOns = timeline.filter((e) => e.type === "noteOn");
    assert.equal(noteOns.length, 2);
    assert.equal(noteOns[0].voices[0].source, "sample");
    assert.equal(noteOns[0].voices[0].bankKey, "0000.sf2");
    assert.ok(Array.isArray(noteOns[0].voices[0].dynamicModulators));
    assert.equal(noteOns[1].voices[0].source, "sample");
    assert.equal(noteOns[1].voices[0].bankKey, "8000.sf2");
  });

  it("shares definitions across ports by the actual preset, pitch and velocity, without sharing performance state", () => {
    const tracks = [0, 1].map((port) => {
      const events: MidiEvent[] = [
        { tick: 0, type: "meta", metaType: 0x21, data: Uint8Array.of(port) },
      ];
      for (const channel of [0, 1, 2, 3, 4, 5, 9]) {
        if (channel === 1 || channel === 2) {
          events.push({ tick: 0, type: "cc", controller: 0, value: channel, channel });
        }
        events.push(
          { tick: 0, type: "programChange", channel, program: channel === 9 ? port : 0 },
          {
            tick: 0,
            type: "noteOn",
            channel,
            pitch: channel === 4 && port === 0 ? 61 : 60,
            velocity: channel === 3 ? 97 : 96,
          },
        );
      }
      return { events, endTick: 960 };
    });
    const song = createMidiSong({ format: 1, division: 480, tracks });
    const piano = parseSf2(readFileSync("public/soundfonts/0000.sf2"));
    const drums = parseSf2(readFileSync("public/soundfonts/8000.sf2"));
    const banks = new Map([
      ["0000.sf2", piano],
      ["0100.sf2", piano],
      ["8000.sf2", drums],
    ]);
    const events = structuredClone(
      compileSongTimeline(song, banks, {
        psgByChannel: new Map([
          [5, "triangle"],
          [21, "triangle"],
          [20, "pulse25"],
          [19, "triangle"],
        ]),
      }),
    );
    const notes = events.filter((e) => e.type === "noteOn");
    const voices = (channel: number) => notes.find((e) => e.channel === channel)!.voices;
    assert.equal(notes.length, 14);
    assert.ok(voices(0).length && voices(9).length);
    assert.equal(voices(0), voices(16));
    assert.equal(voices(0), voices(2));
    assert.notEqual(voices(0), voices(1));
    assert.equal(voices(1)[0].bankKey, "0100.sf2");
    assert.notEqual(voices(0), voices(3));
    assert.notEqual(voices(0), voices(4));
    assert.notEqual(voices(0), voices(9));
    assert.equal(voices(9), voices(25));
    assert.equal(voices(5), voices(21));
    assert.notEqual(voices(5), voices(19));
    assert.notEqual(voices(5), voices(20));

    const engine = new SynthEngine(48000);
    engine.registerSampleBank("0000.sf2", piano.sampleData);
    loadTimeline(
      engine,
      notes.filter((e) => e.channel === 0 || e.channel === 16),
      1,
    );
    engine.play();
    engine.render(new Float32Array(128), new Float32Array(128));
    const before = engine.voices.find((v) => v.channel === 16)!;
    const step = before.step;
    engine.pitchBend(0, 4096);
    engine.render(new Float32Array(128), new Float32Array(128));
    assert.equal(before.step, step);
    assert.notEqual(engine.voices.find((v) => v.channel === 0)?.step, step);
    engine.setChannelMuted(0, true);
    assert.ok(engine.voices.some((v) => v.channel === 0 && v.released));
    assert.equal(before.released, false);
    engine.render(new Float32Array(240), new Float32Array(240));
    assert.ok(engine.voices.includes(before));
    assert.ok(engine.voices.every((v) => v.channel === 16));
  });

  it("resolves Bank Select (CC0) when bank SF2 is loaded and falls back to Bank 0 otherwise", () => {
    const pianoBytes = readFileSync(resolve(process.cwd(), "public/soundfonts", "0000.sf2"));
    const pianoBank = parseSf2(pianoBytes);

    const songInput = createMidiSong({
      format: 1,
      division: 480,
      tracks: [
        {
          endTick: 960,
          events: [
            trackNameEvent("BankTest"),
            { tick: 0, type: "cc", channel: 0, controller: 0, value: 1 },
            { tick: 0, type: "programChange", channel: 0, program: 0 },
            { tick: 0, type: "noteOn", channel: 0, pitch: 60, velocity: 100 },
            { tick: 240, type: "noteOff", channel: 0, pitch: 60, velocity: 0 },
            { tick: 480, type: "cc", channel: 0, controller: 0, value: 2 },
            { tick: 480, type: "programChange", channel: 0, program: 0 },
            { tick: 480, type: "noteOn", channel: 0, pitch: 64, velocity: 100 },
            { tick: 720, type: "noteOff", channel: 0, pitch: 64, velocity: 0 },
          ],
        },
      ],
    });
    const banks = new Map<string, Sf2Bank>([
      ["0000.sf2", pianoBank],
      ["0100.sf2", pianoBank],
    ]);

    const timeline = compileSongTimeline(songInput, banks);
    const noteOns = timeline.filter((e) => e.type === "noteOn");
    assert.equal(noteOns.length, 2);
    // Bank 1 (0100.sf2) がロード済みなのでそれを選択
    assert.equal(noteOns[0].voices[0].bankKey, "0100.sf2");
    // Bank 2 (0200.sf2) は未ロードなので Bank 0 (0000.sf2) へ安全フォールバック
    assert.equal(noteOns[1].voices[0].bankKey, "0000.sf2");
  });
});

const on = { tick: 120, type: "noteOn", channel: 0, pitch: 60, velocity: 100 } as const;
const off = { ...on, tick: 360, type: "noteOff", velocity: 0 } as const;
const psgByChannel = new Map([[0, "pulse50" as const]]);
function sequence(events: readonly MidiEvent[], endTick = 960) {
  return parseSmf(encodeSmf({ format: 0, division: 480, tracks: [{ events, endTick }] }));
}

describe("MIDI event order through the worklet", () => {
  it("keeps unmapped keys silent in loaded presets and honors explicit PSG assignments", () => {
    const bank = parseSf2(readFileSync(resolve(process.cwd(), "public/soundfonts/0039.sf2")));
    const song = sequence([
      { tick: 0, type: "programChange", channel: 0, program: 57 },
      { ...on, pitch: 104 },
      { ...off, pitch: 104 },
    ]);
    const banks = new Map([["0039.sf2", bank]]);
    assert.throws(() => compileSongTimeline(song, new Map()), /Missing required SoundFont/);
    const sf = compileSongTimeline(song, banks).find((e) => e.type === "noteOn");
    assert.deepEqual(sf?.voices, []);
    const psg = compileSongTimeline(song, banks, { psgByChannel }).find((e) => e.type === "noteOn");
    assert.equal(psg?.voices[0].source, "psg");
  });

  it("selects instruments only at Note On and commits bank changes on Program Change", () => {
    const song = sequence([
      on,
      { tick: 120, type: "programChange", channel: 0, program: 80 },
      { tick: 120, type: "cc", channel: 0, controller: 0, value: 1 },
      { tick: 120, type: "cc", channel: 0, controller: 32, value: 7 },
      { ...on, pitch: 62 },
      { tick: 120, type: "programChange", channel: 0, program: 80 },
      { ...on, pitch: 64 },
      off,
      { ...off, pitch: 62 },
      { ...off, pitch: 64 },
      { tick: 480, type: "programChange", channel: 0, program: 4 },
    ]);
    const presets = requiredPresets(song);
    assert.deepEqual(
      presets.map((p) => p.program),
      [0, 80],
    );
    const bank = parseSf2(readFileSync(resolve(process.cwd(), "public/soundfonts/0050.sf2")));
    const piano = parseSf2(readFileSync(resolve(process.cwd(), "public/soundfonts/0000.sf2")));
    const banks = new Map([
      ["0000.sf2", piano],
      ["0050.sf2", bank],
      ["0150.sf2", bank],
    ]);
    const ons = compileSongTimeline(song, banks).filter((e) => e.type === "noteOn");
    assert.deepEqual(
      ons.map((e) => e.voices[0].bankKey),
      ["0000.sf2", "0050.sf2", "0150.sf2"],
    );
    assert.deepEqual(
      song.sequence.filter((e) => e.type === "noteOn").map((e) => [e.bankMsb, e.bankLsb]),
      [
        [0, 0],
        [0, 0],
        [1, 7],
      ],
    );
  });

  it("preserves both orders of a sustain change and a release at one tick", () => {
    const pedal = { type: "cc", tick: 360, channel: 0, controller: 64, value: 127 } as const;
    for (const hold of [false, true]) {
      const song = sequence([on, ...(hold ? [pedal, off] : [off, pedal])]);
      const timeline = compileSongTimeline(song, new Map(), { psgByChannel });
      assert.deepEqual(
        timeline.map((e) => e.type),
        hold ? ["noteOn", "cc", "noteOff"] : ["noteOn", "noteOff", "cc"],
      );
      const engine = new SynthEngine(48000);
      loadTimeline(engine, timeline, song.durationSeconds);
      engine.play();
      engine.render(new Float32Array(23040), new Float32Array(23040));
      assert.equal(engine.voices.length, hold ? 1 : 0);
    }
  });

  it("does not end the second note on a 100 BPM retrigger at 44.1 or 48 kHz", () => {
    const song = sequence([
      tempoEvent(0, 600000),
      on,
      off,
      { ...on, tick: 360 },
      { ...off, tick: 840 },
    ]);
    const timeline = compileSongTimeline(song, new Map(), { psgByChannel });
    assert.deepEqual(
      timeline.map((e) => e.time),
      [0.15, 0.45, 0.45, 1.05],
    );
    assert.deepEqual(
      timeline.map((e) => e.type),
      ["noteOn", "noteOff", "noteOn", "noteOff"],
    );
    for (const rate of [44100, 48000]) {
      const engine = new SynthEngine(rate);
      loadTimeline(engine, timeline, song.durationSeconds);
      engine.play();
      const left = new Float32Array(rate * 0.75);
      engine.render(left, new Float32Array(left.length));
      assert.equal(engine.voices.length, 1);
      assert.equal(engine.voices[0].released, false);
      assert.ok(left.subarray(-100).some((n) => Math.abs(n) > 0.01));
    }
  });

  it("matches same-key releases by identity, separately from live notes", () => {
    const song = sequence([on, { ...on, tick: 200 }, off, { ...off, tick: 840 }]);
    const timeline = compileSongTimeline(song, new Map(), { psgByChannel });
    assert.deepEqual(
      timeline.map((e) => ("noteId" in e ? e.noteId : null)),
      [1, 2, 1, 2],
    );
    const engine = new SynthEngine(48000);
    loadTimeline(engine, timeline, song.durationSeconds);
    engine.play();
    engine.render(new Float32Array(24000), new Float32Array(24000));
    assert.equal(engine.voices.length, 1);
    assert.equal(engine.voices[0].noteId, 2);
    engine.noteOff(0, 60);
    assert.equal(engine.voices[0].released, false);
  });

  it("uses the exact tick for very short and zero-length notes", () => {
    const song = sequence([on, { ...off, tick: 121 }, { ...on, tick: 121 }, { ...off, tick: 121 }]);
    const timeline = compileSongTimeline(song, new Map(), { psgByChannel });
    assert.deepEqual(
      timeline.map((e) => e.time),
      [120 / 960, 121 / 960, 121 / 960, 121 / 960],
    );
    assert.deepEqual(
      timeline.map((e) => e.type),
      ["noteOn", "noteOff", "noteOn", "noteOff"],
    );
  });

  it("preserves staccato note-offs after a channel stop when playing and seeking", () => {
    for (const controller of [120, 123]) {
      for (const pitch of [48, 49, null]) {
        const song = sequence([
          { ...on, pitch: 48, tick: 0 },
          { type: "cc", tick: 96, channel: 0, controller, value: 0 },
          ...(pitch === null ? [] : [{ ...off, pitch, tick: 144 }]),
          { type: "cc", tick: 160, channel: 0, controller: 65, value: 127 },
          { type: "cc", tick: 160, channel: 0, controller: 5, value: 64 },
          { ...on, tick: 192 },
          off,
        ]);
        assert.equal(song.diagnostics.unmatchedNoteOffs, Number(pitch !== null));
        const timeline = compileSongTimeline(song, new Map(), { psgByChannel });
        for (const seek of [false, true]) {
          const engine = new SynthEngine(48000);
          loadTimeline(engine, timeline, song.durationSeconds);
          if (seek) engine.seek(0.2);
          engine.play();
          const out = new Float32Array(seek ? 1 : 9601);
          engine.render(out, new Float32Array(out.length));
          const target = engine.voices.find((v) => v.midiPitch === 60)!;
          assert.equal(target.portaCents !== 0, pitch === null);
        }
      }
    }
  });

  it("never applies an unmatched timeline note-off to a live key", () => {
    const song = sequence([off]);
    const engine = new SynthEngine(48000);
    loadTimeline(engine, compileSongTimeline(song, new Map()), song.durationSeconds);
    engine.play();
    engine.noteOn(0, 60, 100, [
      createPsgVoiceSpec({ pitch: 60, velocity: 100, waveform: "pulse50" }),
    ]);
    engine.render(new Float32Array(20000), new Float32Array(20000));
    assert.equal(engine.voices.length, 1);
    assert.equal(engine.voices[0].released, false);
    assert.equal(engine.ports.channels[0].lastNoteHeld, true);
  });

  it("releases a single channel on CC120/123 and the port group on a basic channel mode change", () => {
    for (const controller of [120, 123, 124, 125, 126, 127]) {
      const groupChange = controller >= 124;
      const song = sequence([
        { ...on, tick: 0 },
        { ...on, tick: 0, channel: 1 },
        { tick: 120, type: "cc", channel: 0, controller, value: 0 },
        { ...on, tick: 240 },
        off,
        { ...off, tick: 840, channel: 1 },
      ]);
      assert.deepEqual(
        song.tracks[0].notes.map((n) => n.durationTicks),
        [120, groupChange ? 120 : 840, 120],
      );
      assert.equal(song.diagnostics.unclosedNotes, 0);
      const engine = new SynthEngine(48000);
      loadTimeline(
        engine,
        compileSongTimeline(song, new Map(), {
          psgByChannel: new Map([...psgByChannel, [1, "pulse50"]]),
        }),
        song.durationSeconds,
      );
      engine.play();
      engine.render(new Float32Array(33000), new Float32Array(33000));
      assert.deepEqual(
        engine.voices.map((v) => v.channel),
        groupChange ? [] : [1],
      );
    }
  });

  it("distinguishes pedal-aware All Notes Off from immediate All Sound Off", () => {
    for (const controller of [120, 123]) {
      const song = sequence([
        { ...on, tick: 0 },
        { tick: 100, type: "cc", channel: 0, controller: 64, value: 127 },
        { tick: 120, type: "cc", channel: 0, controller, value: 0 },
        { tick: 720, type: "cc", channel: 0, controller: 64, value: 0 },
      ]);
      const engine = new SynthEngine(48000);
      loadTimeline(
        engine,
        compileSongTimeline(song, new Map(), { psgByChannel }),
        song.durationSeconds,
      );
      engine.play();
      engine.render(new Float32Array(24000), new Float32Array(24000));
      assert.equal(engine.voices.length, controller === 120 ? 0 : 1);
      engine.render(new Float32Array(18800), new Float32Array(18800));
      assert.equal(engine.voices.length, 0);
    }
  });

  it("orders an inferred release at its own track end, before later tracks at the same tick", () => {
    const song = createMidiSong({
      format: 1,
      division: 480,
      tracks: [
        { events: [{ ...on, tick: 0 }], endTick: 240 },
        {
          events: [{ tick: 240, type: "cc", channel: 0, controller: 64, value: 127 }],
          endTick: 960,
        },
      ],
    });
    assert.deepEqual(
      song.sequence.map((e) => e.type),
      ["noteOn", "noteOff", "cc"],
    );
    assert.equal(song.diagnostics.unclosedNotes, 1);
  });

  it("keeps an earlier track end when a later channel-mode message closes that channel", () => {
    const song = createMidiSong({
      format: 1,
      division: 480,
      tracks: [
        { endTick: 240, events: [{ ...on, tick: 0 }] },
        {
          endTick: 960,
          events: [
            { tick: 240, type: "cc", channel: 0, controller: 64, value: 127 },
            { tick: 720, type: "cc", channel: 0, controller: 123, value: 0 },
            { tick: 840, type: "cc", channel: 0, controller: 64, value: 0 },
          ],
        },
      ],
    });
    assert.equal(song.tracks[0].notes[0].durationTicks, 240);
    assert.equal(song.diagnostics.unclosedNotes, 1);
    assert.deepEqual(
      song.sequence.map((e) => e.type),
      ["noteOn", "noteOff", "cc", "cc", "cc"],
    );
  });

  it("renders one-tick sampled notes without postponing MIDI release or ignoring CC120", () => {
    for (const [channel, pitch, bankKey] of [
      [0, 60, "0000.sf2"],
      [9, 36, "8000.sf2"],
    ] as const) {
      const bank = parseSf2(readFileSync(resolve(process.cwd(), "public/soundfonts", bankKey)));
      for (const rate of [44100, 48000])
        for (const stop of [false, true]) {
          const song = createMidiSong({
            format: 0,
            division: 960,
            tracks: [
              {
                endTick: 96,
                events: [
                  { ...on, channel, pitch, tick: 0 },
                  { ...off, channel, pitch, tick: 1 },
                  {
                    tick: 1,
                    type: "cc",
                    channel,
                    controller: stop ? 120 : 64,
                    value: stop ? 0 : 127,
                  },
                ],
              },
            ],
          });
          const events = compileSongTimeline(song, new Map([[bankKey, bank]]));
          assert.equal(events[1].time, 1 / 1920);
          const engine = new SynthEngine(rate);
          engine.registerSampleBank(bankKey, bank.sampleData);
          loadTimeline(engine, events, song.durationSeconds);
          engine.play();
          const left = new Float32Array(Math.floor(rate * 0.02));
          engine.render(left, new Float32Array(left.length));
          assert.ok(left.every(Number.isFinite));
          // CC120はその標本から消音し、先に再生した標本は残す。
          const after = left.subarray(Math.ceil(events[1].time * rate));
          if (stop) assert.ok(after.every((n) => n === 0));
          else assert.ok(after.some((n) => Math.abs(n) > 0.001));
          assert.ok(engine.voices.every((v) => v.released && !v.sustained));
        }
    }
  });

  it("dispatches a control exactly on the sample after two fractional tempo segments", () => {
    const song = sequence([
      tempoEvent(96, 1000000),
      { type: "cc", tick: 192, channel: 0, controller: 7, value: 48 },
    ]);
    for (const rate of [44100, 48000]) {
      const engine = new SynthEngine(rate);
      loadTimeline(engine, compileSongTimeline(song, new Map()), song.durationSeconds);
      engine.play();
      const n = rate * 0.3;
      engine.render(new Float32Array(n), new Float32Array(n));
      assert.equal(engine.ports.channels[0].cc[7], 100);
      engine.render(new Float32Array(1), new Float32Array(1));
      assert.equal(engine.ports.channels[0].cc[7], 48);
    }
  });

  it("finishes on the exact frame and carries fractional frames over loops and speed changes", () => {
    const song = sequence([{ tick: 96, type: "cc", channel: 0, controller: 7, value: 42 }], 96);
    const timeline = compileSongTimeline(song, new Map());
    for (const rate of [44100, 48000]) {
      const engine = new SynthEngine(rate);
      const render = (n: number) => engine.render(new Float32Array(n), new Float32Array(n));
      loadTimeline(engine, timeline, song.durationSeconds);
      engine.play();
      render(rate / 10 - 1);
      assert.equal(engine.ended, false);
      render(1);
      assert.equal(engine.ended, true);
      assert.equal(engine.ports.channels[0].cc[7], 42);
      engine.play();
      render(rate / 20);
      engine.setTempoScale(0.5);
      render(rate / 10);
      assert.equal(engine.ended, true);
      engine.setTempoScale(1);
      engine.setLoop(true);
      loadTimeline(engine, [], 100.5 / rate);
      engine.play();
      render(2010);
      assert.ok(Math.abs(engine.currentTime * rate) < 1e-7);
      assert.equal(engine.playing, true);
    }
  });

  it("preserves attacks across short loops and releases held keys without clearing effect tails", () => {
    for (const frames of [0.75, 25, 100.5, 320]) {
      const { engine, specs, on, render } = sample([], [], 48000);
      const end = frames / 48000;
      loadTimeline(
        engine,
        [
          {
            time: 0,
            type: "noteOn",
            isDrum: false,
            channel: 0,
            noteId: 1,
            pitch: 60,
            velocity: 127,
            voices: specs(),
          },
          { time: end, type: "noteOff", channel: 0, noteId: 1, pitch: 60 },
          { time: end, type: "cc", channel: 0, controller: 10, value: 0 },
        ],
        end,
      );
      engine.setLoop(true);
      engine.play();
      const live = frames >= 25 ? on(64) : null;
      const audio = render(640);
      assert.ok(audio.every(Number.isFinite));
      assert.ok(
        engine.voices.some((v) => v.noteId === 1 && v.startFrame < 500),
        String(frames),
      );
      if (frames < 64) {
        assert.deepEqual(
          engine.voices.filter((v) => v.noteId === 1).map((v) => v.startFrame),
          Array.from({ length: 10 }, (_, i) => i * 64),
        );
      }
      assert.ok(rms(audio) > 0.001, String(frames));
      assert.ok(engine.voices.length <= 64);
      if (live) {
        assert.ok(engine.voices.includes(live));
        engine.noteOff(0, 64);
      }
      assert.equal(engine.ports.channels[0].cc[10], 64);
      engine.setLoop(false);
      render(8192);
      assert.equal(engine.voices.length, 0);
      assert.ok(engine.ended);
    }
  });

  it("anchors the shortest loop to the real frame and cancels the waiting restart", () => {
    for (const tempo of [0, 1, 2]) {
      for (const duration of [25 / 48000, (7 * 200000) / (1200 * 1000000)]) {
        const { engine, specs, render } = sample([], [], 48000);
        loadTimeline(
          engine,
          [
            {
              time: 0,
              type: "noteOn",
              isDrum: false,
              channel: 0,
              noteId: 1,
              pitch: 60,
              velocity: 127,
              voices: specs(),
            },
          ],
          duration,
        );
        engine.setLoop(true);
        engine.play();
        render(58);
        if (tempo) engine.setTempoScale(tempo);
        else engine.setLoop(false);
        render(7);
        assert.deepEqual(
          engine.voices.map((v) => v.startFrame),
          tempo ? [0, 64] : [0],
        );
        assert.equal(engine.ended, !tempo);
      }
    }
  });

  it("keeps the same intra-cycle offset when a 63.5-frame duration rounds to 64 frames", () => {
    const song = parseSmf(
      encodeSmf({
        format: 0,
        division: 24000,
        tracks: [
          {
            endTick: 127,
            events: [tempoEvent(0, 250000), { ...on, tick: 3 }, { ...off, tick: 120 }],
          },
        ],
      }),
    );
    const { engine, render } = sample([], [], 48000);
    loadTimeline(
      engine,
      compileSongTimeline(song, new Map(), { psgByChannel }),
      song.durationSeconds,
    );
    engine.setLoop(true);
    engine.play();
    render(256);
    assert.deepEqual(
      engine.voices.map((v) => v.startFrame),
      [2, 66, 130, 194],
    );
  });

  it("cancels the unrendered loop exactly at its start while preserving initial play and seek", () => {
    const { engine, specs, render } = sample([], [], 48000);
    const events: TimelineEvent[] = [
      {
        time: 0,
        type: "noteOn",
        isDrum: false,
        channel: 0,
        noteId: 1,
        pitch: 60,
        velocity: 127,
        voices: specs(),
      },
    ];
    loadTimeline(engine, events, 25 / 48000);
    engine.setLoop(true);
    engine.play();
    engine.setLoop(false);
    assert.equal(engine.playing, true);
    engine.setLoop(true);
    render(128);
    engine.setTempoScale(2);
    engine.setLoop(false);
    render(1);
    assert.deepEqual(
      engine.voices.map((v) => v.startFrame),
      [0, 64],
    );
    assert.equal(engine.ended, true);
    engine.play();
    engine.setLoop(true);
    render(128);
    engine.seek(0);
    engine.setLoop(false);
    assert.equal(engine.playing, true);
    render(1);
    assert.equal(engine.voices[0].startFrame, 257);
  });

  it("retains the final pedal-held live note's pan and tuning when the next cycle begins", () => {
    function play(loop: boolean) {
      const { engine, on, render } = sample([], [], 48000);
      loadTimeline(
        engine,
        [
          [64, 127],
          [10, 0],
          [101, 0],
          [100, 2],
          [6, 76],
        ].map(([controller, value]) => ({ time: 0.04, type: "cc", channel: 0, controller, value })),
        0.1,
      );
      engine.setLoop(loop);
      engine.play();
      render(4320);
      const v = on();
      render(240);
      engine.noteOff(0, 60);
      assert.equal(v.sustained, true);
      render(240);
      const left = new Float32Array(400),
        right = new Float32Array(400);
      engine.render(left, right);
      assert.equal(v.released, true);
      assert.equal(v.step, 2);
      assert.ok(rms(left) > 0);
      assert.equal(rms(right), 0);
      return left;
    }
    assert.deepEqual(play(true), play(false));
  });

  it("does not delay a regular loop when seeking near the end", () => {
    const { engine, specs, render } = sample([], [], 48000);
    loadTimeline(
      engine,
      [
        {
          time: 0,
          type: "noteOn",
          isDrum: false,
          channel: 0,
          noteId: 1,
          pitch: 60,
          velocity: 127,
          voices: specs(),
        },
      ],
      1,
    );
    engine.setLoop(true);
    engine.seek(1 - 2 / 48000);
    engine.play();
    render(3);
    assert.equal(engine.voices.length, 2);
    assert.ok(engine.voices[0].tailChannel && engine.voices[0].released);
    assert.equal(engine.voices[1].startFrame, 2);
    assert.equal(engine.voices[1].released, false);
  });

  it("preserves the last frame's gain, pan and tuning for a previous loop's release", () => {
    function play(loop: boolean) {
      const { engine, specs, render } = sample([], [], 48000);
      loadTimeline(
        engine,
        [
          ...[
            [7, 0],
            [10, 0],
            [101, 0],
            [100, 2],
            [6, 76],
          ].map<TimelineEvent>(([controller, value]) => ({
            time: 0.05,
            type: "cc",
            controller,
            value,
            channel: 0,
          })),
          {
            time: 0.099,
            type: "noteOn",
            isDrum: false,
            noteId: 1,
            channel: 0,
            pitch: 60,
            velocity: 127,
            voices: specs(),
          },
          { time: 0.1, type: "noteOff", noteId: 1, channel: 0, pitch: 60 },
        ],
        0.1,
      );
      engine.setLoop(loop);
      engine.play();
      render(4800);
      const l = new Float32Array(640),
        r = new Float32Array(640);
      engine.render(l, r);
      assert.equal(engine.voices[0].step, 2);
      assert.ok(rms(l) < 1e-5);
      assert.equal(rms(r), 0);
      return l;
    }
    assert.deepEqual(play(true), play(false));
  });

  it("honors the minimum release time at tick zero even with no duration", () => {
    const { engine, specs, render } = sample([], [], 48000);
    loadTimeline(
      engine,
      [
        {
          time: 0,
          type: "noteOn",
          isDrum: false,
          channel: 0,
          noteId: 1,
          pitch: 60,
          velocity: 127,
          voices: specs(),
        },
        { time: 0, type: "noteOff", channel: 0, noteId: 1, pitch: 60 },
      ],
      0,
    );
    engine.setLoop(true);
    engine.play();
    assert.equal(engine.ended, true);
    assert.ok(rms(render(480)) > 0.001);
    render(4096);
    assert.equal(engine.voices.length, 0);
  });

  it("leaves a held live key down at end and releases live notes after a timeline pedal stops", () => {
    for (const action of ["end", "pause", "seek"]) {
      const { engine, on, render } = sample([], [], 48000);
      loadTimeline(engine, [{ time: 0, type: "cc", channel: 0, controller: 64, value: 127 }], 0.1);
      engine.play();
      render(1024);
      const held = on(63);
      const latched = on(65);
      engine.noteOff(0, 65);
      assert.ok(latched.sustained);
      if (action === "end") {
        render(3776);
        assert.ok(engine.voices.includes(held) && !held.released);
        assert.ok(latched.released);
        engine.noteOff(0, 63);
      } else {
        engine.pause();
        if (action === "seek") engine.seek(0.05);
      }
      const live = on(67);
      render(1024);
      engine.noteOff(0, 67);
      assert.ok(!live.sustained);
      render(4800);
      assert.equal(engine.voices.length, 0, action);
      if (action !== "end") {
        engine.play();
        const resumed = on(68);
        engine.noteOff(0, 68);
        assert.equal(resumed.sustained, true);
      }
    }
  });

  it("dispatches controls on their exact audio frame after seek, tempo change and SMPTE conversion", () => {
    for (const rate of [44100, 48000]) {
      for (const mode of ["seek", "tempo", "smpte"]) {
        if (mode === "smpte" && rate !== 48000) continue;
        const engine = new SynthEngine(rate);
        const render = (count: number) =>
          engine.render(new Float32Array(count), new Float32Array(count));
        const song = createMidiSong({
          format: 0,
          division: mode === "smpte" ? { frameCode: -29, ticksPerFrame: 80 } : 480,
          tracks: [
            {
              endTick: 2400,
              events: [
                {
                  type: "cc",
                  channel: 0,
                  controller: 7,
                  value: 41,
                  tick: mode === "smpte" ? 1200 : 768,
                },
              ],
            },
          ],
        });
        loadTimeline(engine, compileSongTimeline(song, new Map()), song.durationSeconds);
        engine.play();
        if (mode === "seek") {
          engine.seek(0.1);
          render((rate * 7) / 10);
        }
        if (mode === "tempo") {
          render(rate / 10);
          engine.setTempoScale(2);
          render((rate * 7) / 20);
        }
        if (mode === "smpte") render(24024);
        assert.equal(engine.ports.channels[0].cc[7], 100);
        render(1);
        assert.equal(engine.ports.channels[0].cc[7], 41, mode);
      }
    }
  });

  it("dispatches final controls and stops at a zero duration even if looping", () => {
    const engine = new SynthEngine(48000);
    const song = sequence(
      [on, off, { tick: 480, type: "cc", channel: 0, controller: 7, value: 21 }],
      480,
    );
    const events = compileSongTimeline(song, new Map(), { psgByChannel });
    loadTimeline(engine, events, song.durationSeconds);
    engine.play();
    engine.render(new Float32Array(24000), new Float32Array(24000));
    assert.equal(engine.ports.channels[0].cc[7], 21);
    assert.equal(engine.sequencer.cursor, events.length);
    assert.equal(engine.ended, true);
    loadTimeline(engine, [{ time: 0, type: "cc", channel: 0, controller: 7, value: 12 }], 0);
    engine.setLoop(true);
    engine.play();
    engine.render(new Float32Array(256), new Float32Array(256));
    assert.equal(engine.playing, false);
    assert.equal(engine.ended, true);
    assert.equal(engine.currentTime, 0);
    assert.equal(engine.ports.channels[0].cc[7], 12);
    assert.equal(engine.sequencer.cursor, 1);
  });
});
