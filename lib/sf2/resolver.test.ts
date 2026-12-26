import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeSf2, type TestZone } from "./fixture";
import { parseSf2, resolveVoiceParams, Sf2Generator as G } from "./index";

const range = (lo: number, hi: number) => lo | (hi << 8);
const generatorZone = (...generators: [number, number][]): TestZone => ({ generators });

describe("SF2 zone resolution", () => {
  it("limits a cross product of overlapping preset and instrument zones before transfer", () => {
    const preset = Array.from({ length: 96 }, (_, n) =>
      generatorZone([G.FineTune, n], [G.Instrument, 0]),
    );
    for (const offset of [0, 64]) {
      const instrument = Array.from({ length: 96 }, (_, n) =>
        generatorZone([G.StartAddrsOffset, offset], [G.Pan, n], [G.SampleID, 0]),
      );
      const b = parseSf2(makeSf2({ preset, instrument }));
      const voices = resolveVoiceParams(b, b.presets[0], 60, 100);
      assert.equal(voices.length, offset ? 0 : 64);
      voices.forEach((v, i) => assert.deepEqual([v.pan, v.fineTuneCents], [i / 1000, 0]));
    }
  });

  it("reserves both stereo members at the left zone and fills one last slot with a mono layer", () => {
    const b = parseSf2(
      makeSf2({
        samples: [{ sampleType: 4, sampleLink: 1 }, { sampleType: 2, sampleLink: 0 }, {}],
        instrument: [1, 2, 0, 1, 0, 2].map((id) => generatorZone([G.SampleID, id])),
      }),
    );
    const voices = resolveVoiceParams(b, b.presets[0], 60, 100, 4);
    assert.deepEqual(
      voices.map((v) => v.sampleIndex),
      [2, 0, 1, 2],
    );
    assert.deepEqual(
      voices.map((v) => v.stereoLeft),
      [undefined, true, undefined, undefined],
    );
  });

  it("inherits and overrides ranges on each level before applying forced key and velocity", () => {
    const b = parseSf2(
      makeSf2({
        preset: [
          generatorZone([G.KeyRange, range(50, 70)], [G.VelRange, range(1, 70)], [G.Pan, 200]),
          generatorZone([G.VelRange, range(40, 120)], [G.Pan, 0], [G.Instrument, 0]),
        ],
        instrument: [
          generatorZone([G.KeyRange, range(60, 60)], [G.VelRange, range(60, 127)], [G.Pan, 120]),
          generatorZone([G.Keynum, 90], [G.Velocity, 20], [G.SampleID, 0]),
          generatorZone([G.KeyRange, range(0, 127)], [G.Pan, 0], [G.SampleID, 0]),
        ],
      }),
    );
    const resolve = (key: number, velocity: number) =>
      resolveVoiceParams(b, b.presets[0], key, velocity);
    for (const [key, vel] of [
      [49, 100],
      [71, 100],
      [60, 59],
      [60, 121],
    ])
      assert.equal(resolve(key, vel).length, 0);
    assert.equal(resolve(50, 120).length, 1);
    assert.equal(resolve(70, 100).length, 1);
    assert.equal(resolve(61, 60).length, 1);
    const [forced, natural] = resolve(60, 60);
    assert.deepEqual([forced.keynum, forced.velocity, forced.pan], [90, 20, 0.12]);
    assert.deepEqual([natural.keynum, natural.velocity, natural.pan], [60, 60, 0]);
  });

  it("does not let address offsets cross into adjacent samples or create inverted loops", () => {
    const b = parseSf2(
      makeSf2({
        samples: [{}, {}],
        instrument: [
          generatorZone([G.StartAddrsCoarseOffset, -1], [G.EndAddrsOffset, 100], [G.SampleID, 1]),
          generatorZone(
            [G.StartAddrsOffset, 5],
            [G.EndAddrsOffset, -5],
            [G.SampleModes, 3],
            [G.StartLoopAddrsOffset, 4],
            [G.EndLoopAddrsOffset, -4],
            [G.SampleID, 0],
          ),
          generatorZone([G.StartAddrsOffset, 64], [G.SampleID, 0]),
          generatorZone([G.EndAddrsCoarseOffset, -1], [G.SampleID, 1]),
          generatorZone([G.SampleModes, 1], [G.StartLoopAddrsOffset, 32], [G.SampleID, 0]),
          generatorZone([G.SampleModes, 2], [G.SampleID, 0]),
        ],
      }),
    );
    const voices = resolveVoiceParams(b, b.presets[0], 64, 96);
    assert.equal(voices.length, 4);
    assert.deepEqual([voices[0].start, voices[0].end], [110, 174]);
    assert.deepEqual(
      [voices[1].start, voices[1].end, voices[1].loopStart, voices[1].loopEnd],
      [5, 59, 20, 44],
    );
    assert.deepEqual(
      voices.map((v) => v.sampleMode),
      ["no-loop", "loop-until-release", "no-loop", "no-loop"],
    );
  });

  it("retains explicit center pan and pairs pitches only within the same instrument layer", () => {
    const bank = parseSf2(
      makeSf2({
        samples: [
          { sampleType: 4, sampleLink: 1, pitchCorrection: 10 },
          { sampleType: 2, sampleLink: 0, pitchCorrection: 20 },
        ],
        preset: [generatorZone([G.Instrument, 0]), generatorZone([G.Instrument, 0])],
        instrument: [
          generatorZone([G.Pan, 0], [G.SampleID, 0]),
          generatorZone([G.ScaleTuning, 0], [G.SampleID, 1]),
        ],
      }),
    );
    const voices = resolveVoiceParams(bank, bank.presets[0], 64, 100);
    assert.deepEqual(
      voices.map((v) => v.pan),
      [0, 0, 0, 0],
    );
    assert.deepEqual(
      voices.map((v) => v.stereoLeft),
      [true, undefined, true, undefined],
    );
    assert.deepEqual([voices[1].fineTuneCents, voices[1].pitchCorrection], [0, 20]);
  });
});
