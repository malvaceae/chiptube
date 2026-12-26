import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Sf2Generator as G } from "@/lib/sf2";
import { mod, rms, sample } from "./sample-fixture";

describe("SoundFont envelopes and oscillators", () => {
  it("uses generator-specific ranges, fixed key scaling and explicit zero times", () => {
    const { specs, on, render } = sample([
      [G.Keynum, 59],
      [G.DelayVolEnv, -32768],
      [G.AttackVolEnv, -32768],
      [G.HoldVolEnv, -32768],
      [G.KeynumToVolEnvHold, 1200],
      [G.DecayVolEnv, 0],
      [G.KeynumToVolEnvDecay, 3000],
      [G.ReleaseVolEnv, -12000],
      [G.DelayModEnv, 9000],
      [G.AttackModEnv, 32000],
      [G.HoldModEnv, 4800],
      [G.KeynumToModEnvHold, 300],
      [G.DecayModEnv, -31000],
      [G.ReleaseModEnv, -32768],
      [G.DelayModLfo, 8000],
      [G.DelayVibLfo, -32767],
      [G.FreqModLfo, -32768],
      [G.FreqVibLfo, 32000],
    ]);
    const [p] = specs(74);
    const maxDelay = 2 ** (5000 / 1200);
    assert.deepEqual([p.volEnvDelay, p.volEnvAttack, p.volEnvHold], [0, 0, 0]);
    assert.deepEqual([p.volEnvDecay, p.volEnvRelease], [2, 1 / 64]);
    assert.deepEqual([p.modEnvDelay, p.modEnvAttack, p.modEnvHold], [maxDelay, 100, maxDelay]);
    assert.deepEqual([p.modEnvDecay, p.modEnvRelease], [1 / 1024, 1 / 1024]);
    assert.deepEqual([p.modLfoDelay, p.vibLfoDelay], [maxDelay, 1 / 1024]);
    assert.equal(p.modLfoFreqHz, 8.176 * 2 ** (-16000 / 1200));
    assert.equal(p.vibLfoFreqHz, 8.176 * 2 ** (4500 / 1200));
    const v = on(74);
    render(1);
    assert.equal(v.volAmp, 1);
    assert.equal(v.modLfo.freqHz, p.modLfoFreqHz);
  });

  it("combines controllers with raw timing values before key scaling and conversion", () => {
    const ids = [
      G.DelayVolEnv,
      G.AttackVolEnv,
      G.HoldVolEnv,
      G.DecayVolEnv,
      G.ReleaseVolEnv,
      G.DelayModEnv,
      G.AttackModEnv,
      G.HoldModEnv,
      G.DecayModEnv,
      G.ReleaseModEnv,
      G.DelayModLfo,
      G.DelayVibLfo,
      G.FreqModLfo,
      G.FreqVibLfo,
    ];
    const { engine, on, render } = sample(
      ids.map((id) => [id, 0]),
      [
        ...ids.map((id) => mod(0x94, id, -2400)),
        ...[
          G.KeynumToVolEnvHold,
          G.KeynumToModEnvHold,
          G.KeynumToVolEnvDecay,
          G.KeynumToModEnvDecay,
        ].map((id) => mod(0x94, id, 200)),
        mod(2, G.SustainVolEnv, 1000, 0x94),
        mod(0x94, G.SustainModEnv, 500),
        mod(0, G.DelayVibLfo, 6000),
      ],
    );
    engine.controlChange(0, 20, 64);
    const v = on(72, 64);
    function times() {
      return [
        v.volDelaySec,
        v.volAttackSec,
        v.volHoldSec,
        v.volDecaySec,
        v.volReleaseSec,
        v.modDelaySec,
        v.modAttackSec,
        v.modHoldSec,
        v.modDecaySec,
        v.modReleaseSec,
        v.modLfo.delaySec,
        v.vibLfo.delaySec,
        v.modLfo.freqHz,
        v.vibLfo.freqHz,
        v.volSustainLevel,
        v.modSustainLevel,
      ];
    }
    assert.deepEqual(
      times(),
      [0.5, 0.5, 0.25, 0.25, 0.5, 0.5, 0.5, 0.25, 0.25, 0.5, 0.5, 16, 4.088, 4.088, 0.75, 0.75],
    );
    engine.controlChange(0, 121, 0);
    render();
    assert.deepEqual(times(), [
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      2 ** (5000 / 1200),
      8.176,
      8.176,
      1,
      1,
    ]);
  });

  it("updates attack rates from their current level, including a second note with the same definition", () => {
    const { engine, specs, render } = sample(
      [
        [G.DelayVolEnv, -32768],
        [G.AttackVolEnv, 0],
        [G.DelayModEnv, -32768],
        [G.AttackModEnv, 0],
      ],
      [mod(0x94, G.AttackVolEnv, 2400), mod(0x94, G.AttackModEnv, 2400)],
      48000,
    );
    const shared = specs();
    engine.noteOn(0, 60, 127, shared);
    render(12000);
    const a = engine.voices[0];
    assert.ok(Math.abs(a.volVal - 0.25) < 0.0001);
    engine.controlChange(0, 20, 64);
    engine.noteOn(1, 60, 127, shared);
    render(12000);
    const b = engine.voices[1];
    assert.ok(Math.abs(a.volVal - 0.375) < 0.0001);
    assert.ok(Math.abs(a.modVal - 0.375) < 0.002);
    assert.ok(Math.abs(b.volVal - 0.25) < 0.0001);
    assert.equal(shared[0].volEnvAttack, 1);
  });

  it("can raise the sustain level from silence and never extends a forced release", () => {
    const { engine, on, render } = sample(
      [
        [G.SustainVolEnv, 1000],
        [G.ReleaseVolEnv, 0],
        [G.ExclusiveClass, 1],
      ],
      [mod(0x94, G.SustainVolEnv, -2000), mod(0x94, G.ReleaseVolEnv, 2400)],
    );
    const v = on();
    assert.equal(rms(render(2048).subarray(512)), 0);
    engine.controlChange(0, 20, 64);
    assert.ok(rms(render(512)) > 0.01);
    assert.equal(v.volReleaseSec, 2);
    on(61);
    engine.controlChange(0, 20, 32);
    render(256);
    assert.equal(engine.voices.length, 1);
    assert.equal(engine.voices[0].midiPitch, 61);
  });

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

  it("keeps master gain zero and channel mute effective at maximum LFO depth", () => {
    const { engine, on, render } = sample([
      [G.ModLfoToVolume, 960],
      [G.DelayModLfo, -32768],
      [G.ReleaseVolEnv, 1200],
    ]);
    engine.setMasterGain(0);
    on();
    assert.equal(rms(render(6000)), 0);
    engine.setMasterGain(0.65);
    assert.ok(rms(render(6000)) > 0.01);
    engine.setChannelMuted(0, true);
    render(221);
    assert.equal(engine.voices.length, 0);
    on();
    assert.equal(rms(render(6000)), 0);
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
