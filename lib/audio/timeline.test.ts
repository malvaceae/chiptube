import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { encodeSmf, parseSmf, summarizeSong, type MidiSong } from "@/lib/midi";
import { parseSf2, type Sf2Bank } from "@/lib/sf2";
import { compileSongTimeline } from "./timeline";

describe("compileSongTimeline", () => {
  it("compiles a parsed song with bundled SF2 banks into sorted worklet events", () => {
    const songInput: MidiSong = {
      format: 1,
      ppq: 480,
      tempos: [{ tick: 0, time: 0, microsecondsPerQuarter: 500_000, bpm: 120 }],
      timeSignatures: [
        {
          tick: 0,
          time: 0,
          numerator: 4,
          denominator: 4,
          clocksPerClick: 24,
          thirtySecondNotesPerQuarter: 8,
        },
      ],
      durationTicks: 960,
      durationSeconds: 1.0,
      tracks: [
        {
          index: 0,
          name: "Piano",
          programChanges: [{ tick: 0, time: 0, channel: 0, bankMsb: 0, bankLsb: 0, program: 0 }],
          controlChanges: [{ tick: 0, time: 0, channel: 0, controller: 7, value: 110 }],
          pitchBends: [],
          channelPressures: [],
          notes: [
            {
              id: 1,
              channel: 0,
              pitch: 60,
              velocity: 100,
              startTick: 0,
              durationTicks: 480,
              startTime: 0,
              duration: 0.5,
            },
          ],
        },
        {
          index: 1,
          name: "Drums",
          programChanges: [],
          controlChanges: [],
          pitchBends: [],
          channelPressures: [],
          notes: [
            {
              id: 2,
              channel: 9,
              pitch: 36,
              velocity: 120,
              startTick: 480,
              durationTicks: 240,
              startTime: 0.5,
              duration: 0.25,
            },
          ],
        },
      ],
    };

    const parsed = parseSmf(encodeSmf(songInput));
    const summary = summarizeSong(parsed);
    const banks = new Map<string, Sf2Bank>();

    for (const preset of summary.usedPresets) {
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

  it("resolves Bank Select (CC0) when bank SF2 is loaded and falls back to Bank 0 otherwise", () => {
    const pianoBytes = readFileSync(resolve(process.cwd(), "public/soundfonts", "0000.sf2"));
    const pianoBank = parseSf2(pianoBytes);

    const songInput: MidiSong = {
      format: 1,
      ppq: 480,
      tempos: [{ tick: 0, time: 0, microsecondsPerQuarter: 500_000, bpm: 120 }],
      timeSignatures: [
        {
          tick: 0,
          time: 0,
          numerator: 4,
          denominator: 4,
          clocksPerClick: 24,
          thirtySecondNotesPerQuarter: 8,
        },
      ],
      durationTicks: 960,
      durationSeconds: 1.0,
      tracks: [
        {
          index: 0,
          name: "BankTest",
          programChanges: [
            { tick: 0, time: 0, channel: 0, bankMsb: 1, bankLsb: 0, program: 0 },
            { tick: 480, time: 0.5, channel: 0, bankMsb: 2, bankLsb: 0, program: 0 },
          ],
          controlChanges: [
            { tick: 0, time: 0, channel: 0, controller: 0, value: 1 },
            { tick: 480, time: 0.5, channel: 0, controller: 0, value: 2 },
          ],
          pitchBends: [],
          channelPressures: [],
          notes: [
            {
              id: 1,
              channel: 0,
              pitch: 60,
              velocity: 100,
              startTick: 0,
              durationTicks: 240,
              startTime: 0,
              duration: 0.25,
            },
            {
              id: 2,
              channel: 0,
              pitch: 64,
              velocity: 100,
              startTick: 480,
              durationTicks: 240,
              startTime: 0.5,
              duration: 0.25,
            },
          ],
        },
      ],
    };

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
