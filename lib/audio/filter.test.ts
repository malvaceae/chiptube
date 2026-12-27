import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Sf2Generator as G } from "@/lib/sf2";
import { createCutoffTable, LowPass } from "../../public/worklets/sf2-filter.js";
import { mod, rms, sample } from "./sample-fixture";

function response(rate: number, cycles: number, db: number, cents: number) {
  const { engine, on, render } = sample(
    [
      [G.InitialFilterFc, cents],
      [G.InitialFilterQ, db * 10],
      [G.Pan, -500],
    ],
    [],
    rate,
  );
  const pcm = Float32Array.from(
    { length: 110 },
    (_, i) => Math.cos((2 * Math.PI * i * cycles) / 32) / 16,
  );
  engine.registerSampleBank("test", pcm);
  engine.setMasterGain(1);
  engine.controlChange(0, 7, 127);
  on();
  const out = render(8192);
  return rms(out.subarray(4096)) / rms(pcm.subarray(0, 32));
}

describe("SoundFont resonant low-pass", () => {
  it("keeps the center of a narrow resonance at an exact octave of A4", () => {
    const table = createCutoffTable(48000);
    // 7040Hzは48kHzで75標本あたり11周期。最大Qでも定常状態まで待ってから比較する。
    const input = Float64Array.from({ length: 75 }, (_, i) =>
      Math.sin((2 * Math.PI * 11 * i) / 75),
    );
    function level(db: number) {
      const filter = new LowPass(table);
      filter.set(11700, 0, db, 0);
      let sum = 0;
      for (let i = 0; i < 1_200_000; i++) {
        const y = filter.process(input[i % 75]);
        if (i >= 1_192_500) sum += y * y;
      }
      return sum;
    }
    const change = 10 * Math.log10(level(96) / level(0));
    assert.ok(Math.abs(change - 48) < 0.01, `level change ${change} dB`);
  });

  it("ramps resonance over one control interval and extends cutoff ramps at high Q", () => {
    const { engine, on, render } = sample(
      [
        [G.InitialFilterFc, 6000],
        [G.InitialFilterQ, 0],
      ],
      [mod(0x94, G.InitialFilterFc, 4800), mod(0x95, G.InitialFilterQ, 400)],
    );
    const filter = on().filter;
    render(64);
    engine.controlChange(0, 21, 64);
    render(32);
    const q0 = 10 ** (-3.01 / 20);
    const q1 = 10 ** ((20 - 3.01) / 20);
    assert.ok(Math.abs(filter.q - (q0 + q1) / 2) < 1e-10);
    render(32);
    assert.equal(filter.q, q1);
    engine.controlChange(0, 20, 64);
    render(64);
    assert.equal(filter.cents, 6480);
    // FluidSynthは残差の1/5を64標本に分け、1標本進むごとに単精度に丸める。
    for (const cents of [6864, 7171.1875, 7416.9375, 7613.5625]) {
      render(64);
      assert.equal(filter.cents, cents);
    }
    render(64 * 32);
    assert.equal(filter.cents, 8400);
  });

  it("carries the single precision cutoff across a lookup boundary and resolves the remainder", () => {
    const filter = new LowPass(createCutoffTable(48000));
    filter.set(9500, 0, 0, 0);
    filter.set(8401, -0.001, 0, 64);
    for (let i = 0; i < 64; i++) filter.process(0);
    assert.equal(filter.cents, 8401);
    filter.set(8401, -0.001, 0, 64);
    assert.equal(filter.cents, 8400.9990234375);
    assert.equal(filter.cutoffRemaining, 0);
    filter.set(8401, -0.00011, 0, 64);
    assert.equal(filter.cents, 8401);
  });

  it("preserves the direct form II history on falling and rising cutoff ramps", () => {
    const rate = 48000;
    const filter = new LowPass(createCutoffTable(rate));
    const q = 10 ** (-3.01 / 20);
    let previous = 0;
    let older = 0;
    let start = 12000;
    let n = 0;
    filter.set(start, 0, 0, 0);
    for (const end of [start, start, 6000, 12000, 6000, 12000]) {
      filter.set(end, 0, 0, 64);
      let maxError = 0;
      for (let i = 0; i < 64; i++) {
        // FluidSynthと同じ直接形IIの差分方程式で、係数の変化中も過去2標本を引き継ぐ。
        const cents = Math.trunc(start + ((end - start) * i) / 64);
        const angle = (2 * Math.PI * 440 * 2 ** ((cents - 6900) / 1200)) / rate;
        const alpha = Math.sin(angle) / (2 * q);
        const cos = Math.cos(angle);
        const input = Math.sin((2 * Math.PI * n++) / 48) / 8;
        const current = input + (2 * cos * previous - (1 - alpha) * older) / (1 + alpha);
        const expected =
          ((1 - cos) * (current + 2 * previous + older)) / (2 * (1 + alpha) * Math.sqrt(q));
        older = previous;
        previous = current;
        maxError = Math.max(maxError, Math.abs(filter.process(input) - expected));
      }
      assert.ok(maxError < 1e-9, `${start} to ${end} cents: ${maxError}`);
      start = end;
    }
  });

  it("bounds resonant sweeps and the transition back to zero resonance before mixing", () => {
    for (const [rate, interval] of [
      [44100, 8],
      [96000, 3],
    ]) {
      const filter = new LowPass(createCutoffTable(rate));
      filter.set(1500, 0, 96, 0);
      let peak = 0;
      for (let block = 0; block < 520; block++) {
        const sweeping = block < 512;
        const high = Math.floor(block / interval) % 2;
        filter.set(sweeping ? (high ? 13500 : 1500) : 9000, 0, sweeping ? 96 : 0, 64);
        for (let i = 0; i < 64; i++) {
          const input = sweeping ? Math.sin((Math.PI * (64 * block + i)) / 24) / 128 : 0;
          peak = Math.max(peak, Math.abs(filter.process(input)));
        }
      }
      assert.ok(peak < 0.125, `${rate} Hz: ${peak}`);
    }
  });

  it("attenuates the passband by half the resonance change in dB", () => {
    const flat = response(48000, 0, 0, 9000);
    assert.ok(Math.abs(20 * Math.log10(flat) - 1.505) < 0.001);
    for (const db of [3, 10, 18, 30]) {
      const gain = response(48000, 0, db, 9000);
      assert.ok(Math.abs(20 * Math.log10(gain / flat) + db / 2) < 0.001);
    }
  });

  it("filters even fully open instruments and respects the sample-rate ceiling", () => {
    for (const rate of [32000, 44100, 48000, 96000]) {
      for (const [cycles, db, cents] of [
        [15, 0, 13500],
        [9, 0, 13400],
        [1, 10, 9000],
        [2, 0, 6900],
      ]) {
        const ceiling = Math.floor(6900 + 1200 * Math.log2((rate * 0.45) / 440));
        const fc = 440 * 2 ** ((Math.min(ceiling, cents) - 6900) / 1200);
        // 双一次変換による周波数のゆがみを含む、2次ローパスの振幅特性。
        const ratio = Math.tan((Math.PI * cycles) / 32) / Math.tan((Math.PI * fc) / rate);
        const q = 10 ** ((db - 3.01) / 20);
        const expected = 1 / Math.sqrt(q * ((1 - ratio ** 2) ** 2 + (ratio / q) ** 2));
        const gain = response(rate, cycles, db, cents);
        assert.ok(
          Math.abs(gain - expected) < 0.001,
          `${rate} Hz, ${cents} cents: ${gain}, expected ${expected}`,
        );
      }
    }
  });

  it("rounds the sample-rate ceiling down before looking up the resonance", () => {
    const filter = new LowPass(createCutoffTable(16000));
    filter.set(13500, 0, 60, 0);
    assert.equal(filter.cents, 11738);
    // 7200Hzの入力でQを0dBから60dBに変えたときの利得差 (FluidSynth 2.6.4)。
    function level(db: number) {
      const f = new LowPass(filter.table);
      f.set(13500, 0, db, 0);
      let energy = 0;
      for (let i = 0; i < 60000; i++) {
        const y = f.process(Math.sin(2 * Math.PI * 0.45 * i));
        if (i >= 50000) energy += y * y;
      }
      return energy;
    }
    const gainDb = 10 * Math.log10(level(60) / level(0));
    assert.ok(Math.abs(gainDb - 13.32) < 0.02, String(gainDb));
  });

  it("applies a bounded cutoff generator before the LFO and envelope", () => {
    const { on, render } = sample(
      [
        [G.InitialFilterFc, 13500],
        [G.ModEnvToFilterFc, -3000],
      ],
      [mod(0, G.InitialFilterFc, 1200)],
    );
    const v = on();
    render(512);
    assert.equal(v.filter.targetCents, 10500);
  });

  it("routes CC74 and CC71 only to the destinations defined by the soundfont", () => {
    const { engine, on, render } = sample(
      [
        [G.InitialFilterFc, 9000],
        [G.InitialFilterQ, 40],
      ],
      [mod(0x80 | 74, G.Pan, 50), mod(0x80 | 71, G.FineTune, 25)],
    );
    const v = on();
    engine.controlChange(0, 74, 32);
    engine.controlChange(0, 71, 96);
    render();
    assert.deepEqual([v.filter.targetCents, v.filter.targetQDb], [9000, 4]);
    assert.equal(v.targetPan, 0.0125);
    assert.equal(v.targetPitchCents, 18.75);
  });

  it("applies CC67 only through explicit modulators before and after note-on", () => {
    const { engine, on, render } = sample(
      [[G.InitialFilterFc, 9000]],
      [mod(0x80 | 67, G.CoarseTune, 4)],
    );
    const first = on();
    const gain = first.targetDynGain;
    engine.controlChange(0, 67, 96);
    render();
    for (const voice of [first, on(62)]) {
      assert.equal(voice.filter.targetCents, 9000);
      assert.equal(voice.targetDynGain, gain);
      assert.equal(voice.targetPitchCents, 300);
    }
    engine.controlChange(0, 67, 0);
    render();
    assert.equal(first.targetPitchCents, 0);
    assert.equal(first.targetDynGain, gain);
  });

  it("respects explicit zero amounts from either controller source", () => {
    const { engine, on, render } = sample(
      [
        [G.InitialFilterFc, 9000],
        [G.InitialFilterQ, 100],
      ],
      [mod(0x80 | 74, G.InitialFilterFc, 0), mod(2, G.InitialFilterQ, 0, 0x80 | 71)],
    );
    const v = on();
    for (const value of [0, 127]) {
      engine.controlChange(0, 74, value);
      engine.controlChange(0, 71, value);
      render();
      assert.deepEqual([v.filter.targetCents, v.filter.targetQDb], [9000, 10]);
    }
  });

  it("stays stable through repeated large sweeps at maximum resonance and recovers", () => {
    for (const rate of [32000, 44100, 48000, 96000]) {
      const { engine, on, render } = sample(
        [
          [G.InitialFilterFc, 1500],
          [G.InitialFilterQ, 0],
        ],
        [mod(0x94, G.InitialFilterFc, 12300), mod(0x95, G.InitialFilterQ, 2000)],
        rate,
      );
      engine.registerSampleBank(
        "test",
        Float32Array.from({ length: 110 }, (_, i) => Math.sin((i * Math.PI) / 8) / 128),
      );
      engine.controlChange(0, 21, 127);
      const v = on();
      for (let n = 0; n < 250; n++) {
        engine.controlChange(0, 20, n % 2 ? 127 : 0);
        const pcm = render(64);
        assert.ok(
          pcm.every((x) => Number.isFinite(x) && Math.abs(x) < 0.5),
          `${rate} Hz, block ${n}`,
        );
      }
      engine.controlChange(0, 21, 0);
      assert.ok(rms(render(4096).subarray(2048)) > 0.001);
      assert.equal(v.filter.targetQDb, 0);
    }
  });
});
