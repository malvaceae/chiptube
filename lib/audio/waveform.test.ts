import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderPsg, skipPsg } from "../../public/worklets/psg-oscillator.js";
import { renderSample, skipSample } from "../../public/worklets/sf2-sample.js";

describe("waveform cursors", () => {
  it("keeps the next PSG sample after skipping a full noise period and a fractional cycle", () => {
    for (const waveform of ["triangle", "pulse50", "pulse25", "pulse125", "noise"] as const) {
      const played = { waveform, phase: 0.125, noiseIndex: 0, step: 0.25 };
      const skipped = { ...played };
      const frames = 32767 * 4 + 47;
      for (let i = 0; i < frames; i++) renderPsg(played);
      skipPsg(skipped, frames);
      assert.deepEqual(skipped, played);
      assert.equal(renderPsg(skipped), renderPsg(played));
    }
  });

  it("plays the complete 15-bit PSG noise sequence after several long seeks", () => {
    const voice = { waveform: "noise" as const, phase: 0, step: 0.25, noiseIndex: 0 };
    const period = 32767;
    let register = 0x7fff;
    const tick = () => {
      const feedback = (register ^ (register >>> 1)) & 1;
      register = (register >>> 1) | (feedback << 14);
    };
    for (const offset of [0, 1021, period - 3]) {
      skipPsg(voice, (period * 97 + offset) * 4);
      for (let i = 0; i < offset; i++) tick();
      for (let i = 1; i <= period * 4; i++) {
        if (i % 4 === 0) tick();
        assert.equal(renderPsg(voice), register & 1 ? 0.45 : -0.45);
      }
    }
  });

  it("wraps skipped and rendered samples at the same loop position and emits the last sample once", () => {
    const data = Float32Array.of(-1, 0, 1, 0.5, 0.25, -0.25, -1);
    const played = {
      start: 1,
      end: 6,
      loopStart: 2,
      loopEnd: 5,
      sampleMode: "loop-until-release" as const,
      pos: 1,
      phase: 0,
      step: 0.75,
      released: false,
      hasLooped: false,
    };
    const skipped = { ...played };
    for (let i = 0; i < 20; i++) renderSample(data, played, true);
    assert.ok(skipSample(data, skipped, 20, null));
    assert.deepEqual(skipped, played);
    assert.equal(played.pos, 4);
    for (const v of [played, skipped]) {
      v.released = true;
      v.step = 1;
      assert.equal(renderSample(data, v, false), 0.25);
      assert.equal(renderSample(data, v, false), -0.25);
      assert.equal(renderSample(data, v, false), null);
    }
  });
});
