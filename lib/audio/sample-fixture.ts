import assert from "node:assert/strict";
import type { Voice } from "../../public/worklets/voice.js";
import { makeSf2 } from "@/lib/sf2/fixture";
import { parseSf2, resolveVoiceParams, Sf2Generator as G, type Sf2Modulator } from "@/lib/sf2";
import { SynthEngine } from "../../public/worklets/synth-processor.js";
import { toWorkletVoiceSpec } from "./timeline";

export { mod } from "@/lib/sf2/fixture";

export function assertSampleVoice(voice: Voice | null | undefined): asserts voice is Voice & {
  filter: NonNullable<Voice["filter"]>;
  spec: Extract<Voice["spec"], { source: "sample" }>;
} {
  assert.ok(voice);
  assert.equal(voice.spec.source, "sample");
  assert.ok(voice.filter);
}

export function sample(
  generators: [number, number][] = [],
  modulators: Sf2Modulator[] = [],
  rate = 44100,
) {
  const bank = parseSf2(
    makeSf2({
      instrument: [
        { generators: [...generators, [G.SampleModes, 1], [G.SampleID, 0]], modulators },
      ],
      samples: [{ pitchCorrection: 0, sampleRate: rate }],
    }),
  );
  const engine = new SynthEngine(rate);
  engine.registerSampleBank("test", bank.sampleData);
  function specs(pitch = 60, velocity = 127) {
    return resolveVoiceParams(bank, bank.presets[0], pitch, velocity).map((v) =>
      toWorkletVoiceSpec("test", v),
    );
  }
  function on(pitch = 60, velocity = 127) {
    engine.noteOn(0, pitch, velocity, specs(pitch, velocity));
    const voice = engine.voices.at(-1);
    assertSampleVoice(voice);
    return voice;
  }
  function render(n = 64) {
    const left = new Float32Array(n);
    engine.render(left, new Float32Array(n));
    return left;
  }
  return { engine, specs, on, render };
}

export function rms(samples: Float32Array) {
  return Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
}
