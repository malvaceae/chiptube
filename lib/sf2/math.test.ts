import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyKeynumToTimecents,
  centibelsToGain,
  centsToHertz,
  computeConstantPowerPan,
  computePlaybackRate,
  generatorAttenuationCb,
  timecentsToSeconds,
  velocityToGain,
} from "./math";

describe("SF2 unit conversion math (FluidSynth reference)", () => {
  it("converts timecents to seconds", () => {
    assert.equal(timecentsToSeconds(-32768), 0);
    assert.ok(Math.abs(timecentsToSeconds(0) - 1.0) < 1e-9);
    assert.ok(Math.abs(timecentsToSeconds(1200) - 2.0) < 1e-9);
    assert.ok(Math.abs(timecentsToSeconds(-1200) - 0.5) < 1e-9);
    assert.equal(timecentsToSeconds(100_000), 100);
  });

  it("converts absolute cents to hertz", () => {
    assert.ok(Math.abs(centsToHertz(0) - 8.175798915643707) < 1e-12);
    assert.equal(centsToHertz(6900), 440);
    assert.equal(centsToHertz(11700), 7040);
  });

  it("converts centibels and FluidSynth initialAttenuation to linear gain", () => {
    assert.equal(centibelsToGain(0), 1);
    assert.ok(Math.abs(centibelsToGain(200) - 0.1) < 1e-9);
    assert.equal(centibelsToGain(1440), 0);
    assert.equal(centibelsToGain(-200), 10);
    assert.equal(centibelsToGain(200.999), 0.1);
    assert.equal(centibelsToGain(-0.5), 10 ** (0.5 / 200));
    assert.equal(generatorAttenuationCb(-200), -80);
    assert.equal(generatorAttenuationCb(500), 200);
    assert.equal(centibelsToGain(generatorAttenuationCb(500)), 0.1);
  });

  it("computes concave velocity gain curve", () => {
    assert.equal(velocityToGain(0), 0);
    assert.equal(velocityToGain(127), 1);
    assert.ok(Math.abs(velocityToGain(64) - (64 / 127) ** 2) < 1e-9);
  });

  it("applies keynumToEnv scaling around middle C (key 60)", () => {
    assert.equal(applyKeynumToTimecents(0, 60, 100), 0);
    assert.equal(applyKeynumToTimecents(0, 72, 100), -1200);
    assert.equal(applyKeynumToTimecents(0, 48, 100), 1200);
  });

  it("computes playback rate with sample rate ratio, octave transposition, and scaleTuning", () => {
    const unison = computePlaybackRate({
      sampleRate: 44100,
      outputSampleRate: 44100,
      keynum: 60,
      pitchCorrection: 0,
      rootKey: 60,
      scaleTuning: 100,
      coarseTune: 0,
      fineTuneCents: 0,
    });
    assert.ok(Math.abs(unison - 1.0) < 1e-9);

    const octaveUp = computePlaybackRate({
      sampleRate: 22050,
      outputSampleRate: 44100,
      keynum: 72,
      pitchCorrection: 0,
      rootKey: 60,
      scaleTuning: 100,
      coarseTune: 0,
      fineTuneCents: 0,
    });
    assert.ok(Math.abs(octaveUp - 1.0) < 1e-9);

    const unpitchedDrum = computePlaybackRate({
      sampleRate: 44100,
      outputSampleRate: 44100,
      keynum: 42,
      pitchCorrection: 0,
      rootKey: 60,
      scaleTuning: 0,
      coarseTune: 0,
      fineTuneCents: 0,
    });
    assert.ok(Math.abs(unpitchedDrum - 1.0) < 1e-9);
  });

  it("uses the single-precision absolute frequencies of FluidSynth before taking the ratio", () => {
    const p = {
      sampleRate: 48000,
      outputSampleRate: 48000,
      keynum: 60,
      rootKey: 60,
      scaleTuning: 100,
      coarseTune: 0,
      fineTuneCents: 0,
      pitchCorrection: 0,
    };
    for (const [offset, rate] of [
      [-0.00001, 1],
      [-0.01, 0.9994224905967712],
      [99.21875, 1.0588512420654297],
      [-99.21875, 0.9438742399215698],
    ]) {
      assert.equal(computePlaybackRate({ ...p, targetPitchCents: offset }), rate);
    }
    assert.equal(
      computePlaybackRate({ ...p, sampleRate: 44100, targetPitchCents: 99.21875 }),
      0.9728196263313293,
    );
    assert.equal(
      computePlaybackRate({
        ...p,
        keynum: 0,
        rootKey: 0,
        targetPitchCents: -0.75,
        pitchCorrection: 5,
      }),
      1.002892255783081,
    );
    assert.equal(
      computePlaybackRate({ ...p, fineTuneCents: 0.75, targetPitchCents: 0.5 }),
      1.000577688217163,
    );
  });

  it("bounds extreme positive phase increments without accepting invalid sample clocks", () => {
    const p = {
      sampleRate: 44100,
      outputSampleRate: 44100,
      keynum: 127,
      rootKey: 0,
      scaleTuning: 1200,
      coarseTune: 0,
      fineTuneCents: 0,
      pitchCorrection: 0,
    };
    assert.equal(computePlaybackRate(p), 2 ** 31 - 128);
    assert.equal(computePlaybackRate({ ...p, keynum: 0, rootKey: 127 }), 2 ** -32);
    for (const sampleRate of [0, -1, Infinity, NaN]) {
      assert.equal(computePlaybackRate({ ...p, sampleRate }), 0);
    }
    assert.equal(computePlaybackRate({ ...p, targetPitchCents: Infinity }), 0);
  });

  it("uses FluidSynth's 1001-entry pan scale and exact endpoints", () => {
    const center = computeConstantPowerPan(0);
    assert.ok(Math.abs(center.left - 0.7065517580277947) < 1e-9);
    assert.equal(center.left, center.right);
    assert.deepEqual(computeConstantPowerPan(-0.12399), computeConstantPowerPan(-0.123));
    assert.ok(
      Math.abs(computeConstantPowerPan(127 / 256).right - Math.sin((996 * Math.PI) / 2002)) < 1e-9,
    );

    const left = computeConstantPowerPan(-0.5);
    assert.ok(Math.abs(left.left - 1) < 1e-9);
    assert.ok(Math.abs(left.right) < 1e-9);

    const right = computeConstantPowerPan(0.5);
    assert.ok(Math.abs(right.left) < 1e-9);
    assert.ok(Math.abs(right.right - 1) < 1e-9);
  });
});
