import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Sf2Generator as G } from "@/lib/sf2";
import { mod, rms, sample } from "./sample-fixture";

describe("SoundFont envelopes and oscillators", () => {
  it("maps volume sustain in the 96 dB envelope range", () => {
    function level(sustain: number) {
      const { on, render } = sample([[G.SustainVolEnv, sustain]]);
      on();
      return rms(render(2048).subarray(1024));
    }
    const full = level(0);
    for (const sustain of [250, 500, 750]) {
      const db = 20 * Math.log10(level(sustain) / full);
      assert.ok(Math.abs(db + sustain * 0.096) < 0.001, `sustain ${sustain}: ${db} dB`);
    }
    assert.equal(level(1000), 0);
    assert.equal(level(1440), 0);
  });

  it("uses a convex modulation attack and releases from its audible value", () => {
    const { engine, on, render } = sample(
      [
        [G.DelayModEnv, -32768],
        [G.AttackModEnv, 0],
        [G.ReleaseModEnv, 0],
        [G.ReleaseVolEnv, 0],
        [G.ModEnvToPitch, 1200],
        [G.InitialFilterFc, 8000],
        [G.ModEnvToFilterFc, -2400],
      ],
      [],
      48000,
    );
    const v = on();
    for (const progress of [0.25, 0.5, 0.75]) {
      render(12000);
      const expected = 1 + (40 / 96) * Math.log10(progress);
      assert.ok(Math.abs(Math.log2(v.step) - expected) < 0.002);
      assert.ok(Math.abs(v.lastFilterFcCents - (8000 - 2400 * expected)) < 6);
    }
    const before = Math.log2(v.step);
    engine.noteOff(0, 60);
    render();
    assert.ok(Math.abs(Math.log2(v.step) - before) < 0.002);
    render(12000);
    assert.ok(Math.abs(Math.log2(v.step) - (before - 0.25)) < 0.004);
  });

  it("modulates volume in both directions in dB after combining fixed and dynamic depth", () => {
    function levels(sign: number) {
      const { engine, on, render } = sample(
        [
          [G.InitialAttenuation, 500],
          [G.DelayModLfo, -32768],
        ],
        [mod(0, G.ModLfoToVolume, sign * 200), mod(0x94, G.ModLfoToVolume, sign * -200)],
      );
      engine.controlChange(0, 20, 64);
      on();
      const pcm = render(100 * 64);
      return Array.from({ length: 96 }, (_, i) => rms(pcm.subarray((i + 4) * 64, (i + 5) * 64)));
    }
    const flat = levels(0);
    for (const sign of [1, -1]) {
      const db = levels(sign).map((value, i) => sign * 20 * Math.log10(value / flat[i]));
      assert.ok(Math.abs(Math.max(...db) - 10) < 0.3);
      assert.ok(Math.abs(Math.min(...db) + 10) < 0.3);
      assert.ok(db[16] > 9 && db[59] < -9);
    }
  });

  it("survives a quiet LFO trough, then finishes on release", () => {
    for (const depth of [960, -960]) {
      const { engine, on, render } = sample([
        [G.ModLfoToVolume, depth],
        [G.InitialAttenuation, 1440],
      ]);
      on();
      const signal = render(16000);
      assert.ok(signal.every((x) => Number.isFinite(x) && Math.abs(x) <= 1));
      assert.equal(engine.voices.length, 1);
      assert.ok(rms(signal.subarray(-5500)) > 0.01);
      engine.noteOff(0, 60);
      render(4096);
      assert.equal(engine.voices.length, 0);
    }
  });
});
