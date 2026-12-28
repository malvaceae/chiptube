import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeSf2 } from "@/lib/sf2/fixture";
import { parseSf2, resolveVoiceParams, Sf2Generator as G } from "@/lib/sf2";
import { SynthEngine } from "../../public/worklets/synth-processor.js";
import { createPsgVoiceSpec, toWorkletVoiceSpec } from "./timeline";
import { assertSampleVoice, sample } from "./sample-fixture";

function stereo(order: number[], pairs: number) {
  const bank = parseSf2(
    makeSf2({
      samples: Array.from({ length: pairs * 2 }, (_, i) => ({
        sampleType: i % 2 ? 2 : 4,
        sampleLink: i ^ 1,
        pitchCorrection: 0,
      })),
      instrument: order.map((id) => ({
        generators: [
          [G.SampleModes, 1],
          [G.SampleID, id],
        ],
      })),
    }),
  );
  assert.deepEqual(bank.diagnostics, []);
  const engine = new SynthEngine(44100, { maxVoices: 8 });
  engine.registerSampleBank("stereo", bank.sampleData);
  const params = resolveVoiceParams(bank, bank.presets[0], 60, 100);
  const layers = params.map((v) => toWorkletVoiceSpec("stereo", v));
  return { engine, layers };
}

describe("Voice allocation at the polyphony limit", () => {
  it("keeps a loud older note instead of stealing it for a very quiet note", () => {
    const { engine, on, render } = sample([
      [G.DelayVolEnv, -32768],
      [G.AttackVolEnv, -32768],
      [G.HoldVolEnv, -32768],
      [G.ScaleTuning, 0],
      [G.Pan, -500],
    ]);
    engine.setMasterGain(1);
    engine.controlChange(0, 7, 127);
    engine.registerSampleBank("test", new Float32Array(110).fill(0.3));
    const loud = on(30, 127);
    for (let i = 1; i < 64; i++) on(30 + i, 1);
    const before = render(1024).at(-1)!;
    const next = on(94, 1);
    const after = render(512);
    assert.equal(engine.voices.length, 64);
    assert.ok(engine.voices.includes(loud));
    assert.ok(engine.voices.includes(next));
    assert.ok(before > 0.3 && before < 0.5);
    assert.ok(after.every((x) => Math.abs(x - before) < 0.0001));
  });

  it("ranks voices at onset and considers pedal holds, pending releases and percussion", () => {
    for (const situation of [
      "velocity",
      "sustain",
      "sostenuto",
      "release",
      "pending",
      "drum",
      "volume",
    ]) {
      const engine = new SynthEngine(48000, { maxVoices: 8 });
      function hit(channel: number, pitch: number, velocity = 100) {
        const spec = createPsgVoiceSpec({ waveform: "pulse50", pitch, velocity });
        engine.noteOn(channel, pitch, velocity, [spec], pitch);
      }
      hit(situation === "drum" ? 9 : 0, 60);
      if (situation === "volume") engine.controlChange(1, 7, 1);
      hit(1, 61, situation === "velocity" ? 1 : 100);
      for (let i = 2; i < 8; i++) hit(0, 60 + i);
      if (situation === "sustain" || situation === "sostenuto") {
        engine.controlChange(1, situation === "sustain" ? 64 : 66, 127);
        engine.noteOff(1, 61, 61);
      }
      if (situation === "release" || situation === "pending") {
        if (situation === "release") engine.render(new Float32Array(400), new Float32Array(400));
        engine.noteOff(1, 61, 61);
      }
      hit(0, 68);
      assert.deepEqual(
        engine.voices.map((v) => v.midiPitch),
        [60, 62, 63, 64, 65, 66, 67, 68],
        situation,
      );
    }
  });

  it("keeps complete pairs if a single key requests more voices than the polyphony limit", () => {
    const left = Array.from({ length: 8 }, (_, i) => 2 * i);
    const right = left.map((i) => i + 1);
    for (const order of [
      [...left, ...right],
      [...right, ...left],
      left.flatMap((i) => [i, i + 1]),
    ]) {
      const { engine, layers } = stereo(order, 8);
      engine.noteOn(0, 60, 100, layers);
      assert.equal(engine.voices.length, 8);
      const indices: number[] = [];
      for (const v of engine.voices) {
        assertSampleVoice(v);
        indices.push(v.spec.sampleIndex);
        const partner = v.pitchSource ?? v.pitchFollower;
        assertSampleVoice(partner);
        assert.ok(engine.voices.includes(partner));
        assert.equal(partner.spec.sampleIndex, v.spec.sampleIndex ^ 1);
      }
      assert.deepEqual(indices.sort(), [0, 1, 2, 3, 4, 5, 6, 7]);
      const l = new Float32Array(1024),
        r = new Float32Array(1024);
      engine.render(l, r);
      assert.ok(l.some((x) => Math.abs(x) > 0.01));
      assert.ok(r.some((x) => Math.abs(x) > 0.01));
    }
  });

  it("resolves each repeated stereo sample independently within an instrument", () => {
    for (const order of [
      [0, 0, 1, 1],
      [1, 1, 0, 0],
      [0, 1, 1, 0],
    ]) {
      const { engine, layers } = stereo(order, 1);
      engine.noteOn(0, 60, 100, layers);
      assert.equal(engine.voices.length, 4);
      assert.equal(engine.voices.filter((v) => v.pitchSource).length, 2);
      for (const v of engine.voices) {
        if (v.pitchSource) assert.equal(v.pitchSource.pitchFollower, v);
        else {
          assert.ok(v.pitchFollower);
          assert.equal(v.pitchFollower.pitchSource, v);
        }
      }
    }
  });

  it("applies all exclusive classes before stealing unrelated notes for the new layers", () => {
    for (const classes of [
      [0, 3],
      [3, 0],
    ]) {
      const { engine, layers } = stereo([0, 1], 1);
      const mono = { ...layers[0], stereoLeft: undefined };
      for (let i = 0; i < 6; i++) engine.noteOn(0, 60 + i, 100, [mono]);
      engine.noteOn(
        0,
        66,
        100,
        layers.map((l) => ({ ...l, exclusiveClass: 3 })),
      );
      engine.noteOn(
        0,
        67,
        100,
        classes.map((exclusiveClass) => ({ ...mono, exclusiveClass })),
      );
      assert.deepEqual(
        engine.voices.map((v) => v.midiPitch),
        [60, 61, 62, 63, 64, 65, 67, 67],
      );
      assert.ok(engine.voices.every((v) => !v.released));
    }
  });

  it("compares a pair by its louder side when only one layer is quiet", () => {
    for (const quiet of [0, 1]) {
      const { engine, layers } = stereo([0, 1], 1);
      const mono = { ...layers[0], stereoLeft: undefined, attenuationCb: 100 };
      engine.noteOn(
        0,
        60,
        100,
        layers.map((layer, i) => ({
          ...layer,
          attenuationCb: i === quiet ? 900 : 0,
        })),
      );
      for (let i = 1; i <= 7; i++) engine.noteOn(0, 60 + i, 100, [mono]);
      assert.deepEqual(
        engine.voices.map((v) => v.midiPitch),
        [60, 60, 62, 63, 64, 65, 66, 67],
      );
    }
  });

  it("protects a new chord even if an older note is louder", () => {
    const { engine, on, render } = sample();
    engine.controlChange(0, 7, 127);
    const old = on(60, 127);
    render(1024);
    for (let i = 1; i < 64; i++) on(60 + i, 1);
    render(1024);
    on(124, 1);
    assert.equal(engine.voices.length, 64);
    assert.ok(!engine.voices.includes(old));
  });

  it("uses a finite integer polyphony limit for invalid options", () => {
    for (const [maxVoices, limit] of [
      [NaN, 64],
      [8.5, 8],
      [1, 8],
      [256, 128],
    ]) {
      const engine = new SynthEngine(44100, { maxVoices });
      const spec = createPsgVoiceSpec({ waveform: "pulse50", pitch: 60, velocity: 100 });
      for (let i = 0; i < 140; i++) engine.noteOn(0, 60, 100, [spec]);
      assert.equal(engine.voices.length, limit);
    }
  });
});
