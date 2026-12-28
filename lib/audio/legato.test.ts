import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeSf2 } from "@/lib/sf2/fixture";
import { parseSf2, resolveVoiceParams, Sf2Generator as G } from "@/lib/sf2";
import { SynthEngine } from "../../public/worklets/synth-engine.js";
import { toWorkletVoiceSpec } from "./timeline";
import { assertSampleVoice, sample, rms } from "./sample-fixture";

// FluidSynthは分子と分母をそれぞれ単精度の周波数に丸めてから比を取る。
const hertz = (n: number) => Math.fround(440 * 2 ** ((n - 69) / 12));
const step = (n: number) => Math.fround(hertz(n) / hertz(60));

describe("legato voices", () => {
  it("keeps the sample position, filter, modulation and attack amplitude of overlapping keys", () => {
    const { engine, specs, render } = sample(
      [
        [G.AttackVolEnv, -3600],
        [G.AttackModEnv, -3600],
        [G.DelayVolEnv, -7200],
      ],
      [],
      48000,
    );
    engine.controlChange(0, 68, 64);
    engine.noteOn(0, 60, 110, specs(60, 110), 5);
    render(4096);
    const v = engine.voices[0];
    const { pos, phase, gain, filter, startFrame } = v;
    const oldLevel = v.volume.value * v.targetDynGain;
    const oldMod = v.modulation.value;
    engine.noteOn(0, 67, 64, specs(67, 64), 6);
    assert.equal(engine.voices.length, 1);
    assert.equal(engine.voices[0], v);
    assert.equal(v.filter, filter);
    assert.deepEqual([v.pos, v.phase, v.gain, v.startFrame], [pos, phase, gain, startFrame]);
    assert.equal(v.modulation.value, oldMod);
    assert.ok(Math.abs(v.volume.value * v.targetDynGain - oldLevel) < 1e-6);
    assert.ok(v.volume.value > 1);
    const before = v.volume.value;
    assert.ok(rms(render(64)) > 0);
    assert.ok(v.volume.value < before);
    assert.equal(v.step, step(67));
    engine.noteOff(0, 67, 6);
    render(64);
    assert.equal(engine.voices[0], v);
    assert.deepEqual([v.noteId, v.midiPitch, v.velocity, v.step], [5, 60, 110, 1]);
    engine.noteOff(0, 60, 5);
    assert.equal(v.released, true);
  });

  it("keeps the corrected sample pitch and rate across legato keys and pitch bends", () => {
    const bank = parseSf2(
      makeSf2({
        samples: [{ originalPitch: 57, pitchCorrection: -7, sampleRate: 44100 }],
        instrument: [
          {
            generators: [
              [G.SampleModes, 1],
              [G.SampleID, 0],
            ],
          },
        ],
      }),
    );
    const engine = new SynthEngine(48000);
    engine.registerSampleBank("test", bank.sampleData);
    engine.controlChange(0, 68, 127);
    const play = (pitch: number) =>
      engine.noteOn(
        0,
        pitch,
        100,
        resolveVoiceParams(bank, bank.presets[0], pitch, 100).map((v) =>
          toWorkletVoiceSpec("test", v),
        ),
      );
    play(60);
    const voice = engine.voices[0];
    const root = Math.fround(hertz(57.07) * Math.fround(48000 / 44100));
    function checkPitch(key: number) {
      engine.render(new Float32Array(64), new Float32Array(64));
      assert.equal(engine.voices.length, 1);
      assert.equal(engine.voices[0], voice);
      assert.equal(voice.step, Math.fround(hertz(key) / root));
    }
    checkPitch(60);
    play(67);
    checkPitch(67);
    engine.pitchBend(0, 4096);
    // 既定のベンドは12700 × 2/128 × 4096/8192 = 99.21875セント。周波数への変換で整数化する。
    checkPitch(67.99);
    assert.equal(voice.targetPitchCents, 99.21875);
    engine.noteOff(0, 67);
    checkPitch(60.99);
  });

  it("retains only matching zones when two velocity layers use the very same sample", () => {
    const bank = parseSf2(
      makeSf2({
        instrument: [0, 1, 2].map((i) => ({
          generators: [
            ...(i ? [[G.VelRange, i === 1 ? 0x3f00 : 0x7f40] as [number, number]] : []),
            [G.SampleModes, 1],
            [G.SampleID, 0],
          ],
        })),
      }),
    );
    const e = new SynthEngine(44100);
    e.registerSampleBank("bank", bank.sampleData);
    const play = (vel: number) =>
      e.noteOn(
        0,
        60,
        vel,
        resolveVoiceParams(bank, bank.presets[0], 60, vel).map((v) =>
          toWorkletVoiceSpec("bank", v),
        ),
        vel,
      );
    e.controlChange(0, 126, 0);
    play(40);
    e.render(new Float32Array(512), new Float32Array(512));
    const [common, soft] = e.voices;
    play(90);
    assert.equal(e.voices.length, 3);
    assert.equal(soft.released, true);
    assert.equal(common.noteId, 90);
    assert.equal(common.released, false);
    const loud = e.voices.at(-1);
    assertSampleVoice(soft);
    assertSampleVoice(loud);
    assert.equal(loud.pos, 0);
    assert.notEqual(soft.spec.zoneId, loud.spec.zoneId);
  });
  it("moves both sides of a stereo layer together, without killing it by exclusive class", () => {
    const bank = parseSf2(
      makeSf2({
        samples: [
          { sampleType: 4, sampleLink: 1 },
          { sampleType: 2, sampleLink: 0 },
        ],
        instrument: [0, 1].map((i) => ({
          generators: [
            [G.SampleModes, 1],
            [G.ExclusiveClass, 1],
            [G.SampleID, i],
          ],
        })),
      }),
    );
    const e = new SynthEngine(48000);
    e.registerSampleBank("stereo", bank.sampleData);
    const play = (pitch: number) =>
      e.noteOn(
        0,
        pitch,
        90,
        resolveVoiceParams(bank, bank.presets[0], pitch, 90).map((v) =>
          toWorkletVoiceSpec("stereo", v),
        ),
        pitch,
      );
    e.controlChange(0, 126, 0);
    play(64);
    const [left, right] = e.voices;
    e.render(new Float32Array(512), new Float32Array(512));
    play(60);
    assert.equal(e.voices.length, 2);
    assert.equal(e.voices[0], left);
    assert.equal(e.voices[1], right);
    assert.equal(left.pitchSource, right);
    assert.equal(right.pitchFollower, left);
    assert.equal(left.exclusiveRelease, false);
    assert.equal(right.exclusiveRelease, false);
    assert.equal(right.midiPitch, 60);
  });
  it("accumulates unfinished portamento in both directions and does not restart the sampling phase", () => {
    const { engine: e, on, render } = sample([], [], 48000);
    e.controlChange(0, 126, 0);
    e.controlChange(0, 65, 127);
    e.controlChange(0, 5, 1);
    e.controlChange(0, 37, 0);
    const v = on(60);
    render(64 * 12);
    on(72);
    render(64 * 48);
    assert.equal(v.portaCents, -612.5);
    e.noteOff(0, 72);
    render(64);
    assert.equal(v.portaCents, 600);
    assert.equal(v.step, step(66));
    render(64 * 96);
    assert.equal(v.step, 1);
  });
  it("uses CC84 once in poly mode and ignores release of the old note ID", () => {
    const { engine: e, specs, render } = sample();
    e.noteOn(0, 60, 110, specs(60, 110), 5);
    render(512);
    const v = e.voices[0];
    e.controlChange(0, 84, 60);
    e.noteOn(0, 64, 100, specs(64, 100), 6);
    e.noteOff(0, 60, 5);
    assert.equal(e.voices[0], v);
    assert.equal(v.noteId, 6);
    assert.equal(v.released, false);
    e.noteOn(0, 67, 100, specs(67, 100), 7);
    assert.equal(e.voices.length, 2);
  });
});
