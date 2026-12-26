import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeSf2 } from "@/lib/sf2/fixture";
import { parseSf2, resolveVoiceParams, Sf2Generator as G, type Sf2Modulator } from "@/lib/sf2";
import { SynthEngine } from "../../public/worklets/synth-processor.js";
import { toWorkletVoiceSpec } from "./timeline";

function mod(
  srcOper: number,
  destOper: number,
  amount: number,
  amtSrcOper = 0,
  transOper = 0,
): Sf2Modulator {
  return { srcOper, destOper, amount, amtSrcOper, transOper };
}

function sample(generators: [number, number][] = [], modulators: Sf2Modulator[] = []) {
  const bank = parseSf2(
    makeSf2({
      instrument: [
        { generators: [...generators, [G.SampleModes, 1], [G.SampleID, 0]], modulators },
      ],
      samples: [{ pitchCorrection: 0 }],
    }),
  );
  const engine = new SynthEngine(44100);
  engine.registerSampleBank("test", bank.sampleData);
  function on(pitch = 60, velocity = 127) {
    const voices = resolveVoiceParams(bank, bank.presets[0], pitch, velocity);
    engine.noteOn(
      0,
      pitch,
      velocity,
      voices.map((v) => toWorkletVoiceSpec("test", v)),
    );
    return engine.voices.at(-1)!;
  }
  function render(n = 64) {
    engine.render(new Float32Array(n), new Float32Array(n));
  }
  return { engine, on, render };
}

describe("SoundFont modulation in the worklet", () => {
  it("uses the same source mapping for note-on and active controllers", () => {
    const { engine, on, render } = sample();
    engine.controlChange(0, 1, 127);
    engine.controlChange(0, 10, 127);
    engine.channelPressure(0, 127);
    engine.pitchBend(0, -8192);
    const voice = on();
    assert.equal(voice.targetPan, 0.49609375);
    assert.equal(voice.dynVibToPitch, 99.21875);
    assert.equal(voice.targetPitchCents, -198.4375);
    assert.equal(voice.effReverbSend, 0);
    engine.controlChange(0, 10, 64);
    engine.controlChange(0, 91, 127);
    engine.pitchBend(0, 0);
    render();
    assert.equal(voice.targetPan, 0);
    assert.equal(voice.targetPitchCents, 0);
    assert.equal(voice.effReverbSend, 127 / 640);
  });

  it("combines generator attenuation with signed fixed and dynamic offsets before limiting", () => {
    const { engine, on, render } = sample(
      [[G.InitialAttenuation, 500]],
      [mod(0, G.InitialAttenuation, -120), mod(0x94, G.InitialAttenuation, -200)],
    );
    engine.controlChange(0, 7, 127);
    const voice = on();
    assert.ok(Math.abs(voice.targetDynGain - 10 ** (-80 / 200)) < 1e-12);
    engine.controlChange(0, 20, 64);
    render();
    assert.equal(voice.targetDynGain, 1);
    engine.controlChange(0, 7, 64);
    render();
    assert.ok(Math.abs(voice.targetDynGain - 10 ** (20 / 200) * (64 / 127) ** 2) < 1e-10);
  });

  it("evaluates both sources and absolute transform and ignores invalid operators", () => {
    const { engine, on } = sample(
      [],
      [
        mod(0x94, G.FineTune, -400, 2, 2),
        mod(0x94, G.InitialFilterFc, -4800, 0, 99),
        mod(3, G.Pan, 100, 0x95),
      ],
    );
    engine.controlChange(0, 20, 64);
    engine.controlChange(0, 21, 32);
    const voice = on(64, 96);
    assert.equal(voice.targetPitchCents, 150);
    assert.equal(voice.dynFilterFcCents, 0);
    assert.equal(voice.targetPan, 0.0125);
  });
});
