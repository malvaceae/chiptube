import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeSf2 } from "@/lib/sf2/fixture";
import { parseSf2, resolveVoiceParams, Sf2Generator as G } from "@/lib/sf2";
import { sampleCubic } from "../../public/worklets/sf2-sample.js";
import { SynthEngine } from "../../public/worklets/synth-engine.js";
import { sample } from "./sample-fixture";
import { toWorkletVoiceSpec } from "./timeline";

describe("SoundFont sample playback", () => {
  it("confines out-of-range pitch to its own voice and keeps the mix finite", () => {
    const b = parseSf2(
      makeSf2({
        instrument: [
          {
            generators: [
              [G.ScaleTuning, 32767],
              [G.CoarseTune, 32767],
              [G.FineTune, -1000],
              [G.SampleModes, 1],
              [G.ReverbEffectsSend, 500],
              [G.SampleID, 0],
            ],
          },
          {
            generators: [
              [G.ScaleTuning, 0],
              [G.SampleModes, 1],
              [G.SampleID, 0],
            ],
          },
        ],
      }),
    );
    const params = resolveVoiceParams(b, b.presets[0], 127, 100);
    const engine = new SynthEngine(44100);
    engine.registerSampleBank("a", b.sampleData);
    const specs = params.map((v) => toWorkletVoiceSpec("a", v));
    engine.noteOn(0, 127, 100, [...specs, { ...specs[0], sampleRate: Infinity }]);
    const left = new Float32Array(1024);
    engine.render(left, new Float32Array(1024));
    assert.ok(left.some((x) => Math.abs(x) > 0.01));
    assert.ok(engine.voices.every((v) => Number.isFinite(v.pos)));
    assert.equal(engine.voices.length, 2);
    assert.deepEqual(
      [
        params[0].scaleTuning,
        params[0].coarseTune,
        params[0].fineTuneCents,
        params[0].pitchCorrection,
      ],
      [1200, 120, -99, 5],
    );
  });

  it("keeps stereo layers in sync and limits exclusive class to earlier notes in this preset", () => {
    const b = parseSf2(
      makeSf2({
        samples: [
          { sampleType: 4, sampleLink: 1 },
          { sampleType: 2, sampleLink: 0 },
        ],
        instrument: [
          {
            generators: [
              [G.ExclusiveClass, 3],
              [G.CoarseTune, 12],
              [G.SampleModes, 1],
              [G.SampleID, 0],
            ],
          },
          {
            generators: [
              [G.ExclusiveClass, 3],
              [G.SampleModes, 1],
              [G.SampleID, 1],
            ],
          },
        ],
      }),
    );
    const engine = new SynthEngine(44100);
    engine.registerSampleBank("a", b.sampleData);
    engine.registerSampleBank("b", b.sampleData);
    const specs = resolveVoiceParams(b, b.presets[0], 60, 100).map((v) =>
      toWorkletVoiceSpec("a", v),
    );
    engine.noteOn(0, 60, 100, specs);
    engine.render(new Float32Array(521), new Float32Array(521));
    assert.equal(engine.voices.length, 2);
    const [left, right] = engine.voices;
    assert.ok(!left.released && !right.released);
    assert.ok(Math.abs(left.pos - left.start - (right.pos - right.start)) < 1e-9);
    assert.equal(left.phase, right.phase);
    engine.noteOn(
      0,
      61,
      100,
      specs.map((s) => ({ ...s, bankKey: "b" })),
    );
    engine.noteOn(
      0,
      62,
      100,
      specs.map((s) => ({ ...s, presetId: 1 })),
    );
    assert.ok(engine.voices.every((v) => !v.released));
    engine.noteOn(0, 63, 100, specs);
    assert.deepEqual(
      engine.voices.map((v) => v.released),
      [true, true, false, false, false, false, false, false],
    );
  });

  it("keeps the right-hand pitch controls after the right sample or its envelope ends", () => {
    for (const end of ["sample", "envelope", "release"]) {
      const b = parseSf2(
        makeSf2({
          samples: [
            { sampleType: 4, sampleLink: 1, pitchCorrection: 0, sampleRate: 22050 },
            { sampleType: 2, sampleLink: 0, pitchCorrection: 0, sampleRate: 44100 },
          ],
          instrument: [
            {
              generators: [
                [G.Pan, -500],
                [G.ReleaseVolEnv, 0],
                [G.SampleModes, 1],
                [G.SampleID, 0],
              ],
            },
            {
              generators: [
                [G.Pan, 500],
                [G.SustainVolEnv, end === "envelope" ? 1000 : 0],
                [G.CoarseTune, 12],
                [G.SampleModes, end === "sample" ? 0 : 1],
                [G.SampleID, 1],
              ],
            },
          ],
        }),
      );
      const engine = new SynthEngine(44100, { maxVoices: 8 });
      engine.registerSampleBank("a", b.sampleData);
      const specs = resolveVoiceParams(b, b.presets[0], 60, 127).map((v) =>
        toWorkletVoiceSpec("a", v),
      );
      engine.noteOn(0, 60, 127, specs);
      const [left, right] = engine.voices;
      assert.equal(right.step, 2);
      assert.equal(left.step, 1);
      const render = (n: number) => engine.render(new Float32Array(n), new Float32Array(n));
      render(512);
      if (end === "release") engine.noteOff(0, 60);
      render(1536);
      assert.equal(engine.voices.length, 1, end);
      assert.equal(engine.voices[0], left);
      assert.equal(left.step, 1);
      engine.pitchBend(0, 4096);
      render(64);
      assert.equal(left.step, 1.0588512420654297);
      engine.controlChange(0, 120, 0);
      assert.equal(engine.voices.length, 0);
    }
  });

  it("keeps matching stereo samples in phase across large absolute sample addresses", () => {
    const { engine, specs } = sample([[G.CoarseTune, -90]], [], 48000);
    const [voice] = specs();
    // 2²³をまたぐと、倍精度の絶対位置では小数部の下位3bitを保持できない。
    const offset = 2 ** 23;
    const pcm = new Float32Array(offset + 64);
    for (let i = 0; i < 64; i++) pcm[i] = pcm[offset + i] = i % 2 ? 0.5 : -0.5;
    engine.registerSampleBank("test", pcm);
    engine.noteOn(0, 60, 127, [
      { ...voice, pan: -0.5, stereoLeft: true as const },
      {
        ...voice,
        pan: 0.5,
        start: offset,
        end: offset + 64,
        loopStart: offset + voice.loopStart,
        loopEnd: offset + voice.loopEnd,
      },
    ]);
    const left = new Float32Array(2048);
    const right = new Float32Array(2048);
    engine.render(left, right);
    assert.ok(left.some((x) => Math.abs(x) > 0.01));
    assert.equal(
      left.findIndex((x, i) => x !== right[i]),
      -1,
    );
  });

  it("indexes the cubic interpolator with the upper eight bits of the fractional position", () => {
    const data = Float32Array.of(-0.5, 0, 0.5, 1);
    const v = {
      start: 0,
      end: 4,
      loopStart: 0,
      loopEnd: 4,
      hasLooped: false,
      pos: 1,
      phase: 0,
    };
    for (let i = 0; i < 256; i++) {
      for (const fraction of [0, 0.5, 1 - 2 ** -24]) {
        v.phase = (i + fraction) / 256;
        assert.equal(sampleCubic(data, v, false), i / 512);
      }
    }
  });

  it("reads the attack before the first loop and wraps the previous point after crossing it", () => {
    const data = Float32Array.of(99, 0, 1, 0, 0, 0, 0, 0, 99);
    const v = {
      start: 1,
      end: 8,
      loopStart: 3,
      loopEnd: 7,
      pos: 3,
      phase: 0.5,
      hasLooped: false,
    };
    assert.equal(sampleCubic(data, v, true), -0.0625);
    v.hasLooped = true;
    assert.equal(sampleCubic(data, v, true), 0);
    assert.equal(sampleCubic(data, v, false), -0.0625);
    v.pos = 6;
    assert.equal(sampleCubic(data, v, true), 0);
    v.pos = 7;
    assert.equal(sampleCubic(data, v, false), 0);
  });

  it("finishes both one-shot layers on the same frame regardless of zone order", () => {
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      const bank = parseSf2(
        makeSf2({
          samples: [
            { sampleType: 4, sampleLink: 1, pitchCorrection: 0 },
            { sampleType: 2, sampleLink: 0, pitchCorrection: 0 },
          ],
          instrument: order.map((id) => ({
            generators: [
              [G.CoarseTune, id === 0 ? -120 : 0],
              [G.SampleID, id],
            ],
          })),
        }),
      );
      const engine = new SynthEngine(44100);
      engine.registerSampleBank("a", bank.sampleData);
      const specs = resolveVoiceParams(bank, bank.presets[0], 60, 100).map((v) =>
        toWorkletVoiceSpec("a", v),
      );
      engine.noteOn(0, 60, 100, specs);
      engine.render(new Float32Array(63), new Float32Array(63));
      assert.deepEqual(
        engine.voices.map((v) => v.pos - v.start),
        [63, 63],
      );
      engine.render(new Float32Array(1), new Float32Array(1));
      assert.equal(engine.voices.length, 0);
    }
  });

  it("steals both stereo layers even if the right layer comes first", () => {
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      const bank = parseSf2(
        makeSf2({
          samples: [
            { sampleType: 4, sampleLink: 1 },
            { sampleType: 2, sampleLink: 0 },
          ],
          instrument: order.map((id) => ({
            generators: [
              [G.SampleModes, 1],
              [G.SampleID, id],
            ],
          })),
        }),
      );
      const engine = new SynthEngine(44100, { maxVoices: 8 });
      engine.registerSampleBank("a", bank.sampleData);
      const specs = resolveVoiceParams(bank, bank.presets[0], 60, 100).map((v) =>
        toWorkletVoiceSpec("a", v),
      );
      engine.noteOn(0, 60, 100, specs);
      const mono = { ...specs[0], stereoLeft: undefined };
      for (let i = 0; i < 7; i++) engine.noteOn(0, 61 + i, 100, [mono]);
      assert.equal(engine.voices.length, 7);
      assert.ok(engine.voices.every((v) => v.midiPitch !== 60 && !v.pitchSource));
    }
  });

  it("plays past the loop only after release in mode 3", () => {
    for (const mode of [1, 3]) {
      const b = parseSf2(
        makeSf2({
          samples: [{ pitchCorrection: 0 }],
          instrument: [
            {
              generators: [
                [G.SampleModes, mode],
                [G.ReleaseVolEnv, 0],
                [G.SampleID, 0],
              ],
            },
          ],
        }),
      );
      const engine = new SynthEngine(44100);
      engine.registerSampleBank("a", b.sampleData);
      const spec = toWorkletVoiceSpec("a", resolveVoiceParams(b, b.presets[0], 60, 127)[0]);
      const render = (n: number) => engine.render(new Float32Array(n), new Float32Array(n));
      engine.noteOn(0, 60, 127, [spec]);
      render(512);
      assert.equal(engine.voices[0].pos, 32);
      assert.equal(engine.voices[0].hasLooped, true);
      engine.noteOff(0, 60);
      render(31);
      assert.equal(engine.voices[0].pos, mode === 3 ? 63 : 31);
      render(1);
      assert.equal(engine.voices.length, mode === 3 ? 0 : 1);
    }
  });

  it("mixes the last sample before retiring a one-shot voice", () => {
    const b = parseSf2(
      makeSf2({
        samples: [{ pitchCorrection: 0 }],
        instrument: [
          {
            generators: [
              [G.DelayVolEnv, -32768],
              [G.AttackVolEnv, -12000],
              [G.SampleID, 0],
            ],
          },
        ],
        pcm: [...Array(63).fill(0), 16384, ...Array(46).fill(0)],
      }),
    );
    const engine = new SynthEngine(44100);
    engine.registerSampleBank("a", b.sampleData);
    const spec = toWorkletVoiceSpec("a", resolveVoiceParams(b, b.presets[0], 60, 127)[0]);
    engine.noteOn(0, 60, 127, [spec]);
    const out = new Float32Array(64);
    engine.render(out, new Float32Array(64));
    assert.ok(Math.abs(out[63]) > 0.01);
    assert.equal(engine.voices.length, 0);
  });
});
