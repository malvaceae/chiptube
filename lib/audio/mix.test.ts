import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Sf2Generator as G } from "@/lib/sf2";
import { rms, sample } from "./sample-fixture";

describe("SoundFont mix and effect sends", () => {
  it("keeps quiet PCM unchanged and limits both signs continuously and monotonically", () => {
    function curve(sign: number) {
      const { engine, on, render } = sample([[G.Pan, -500]]);
      engine.registerSampleBank("test", new Float32Array(110).fill(0.5 * sign));
      engine.controlChange(0, 7, 127);
      on();
      on();
      engine.setMasterGain(0.25);
      const scale = render(2048).at(-1)! * 4 * sign;
      const points: number[] = [];
      for (let i = 0; i <= 1400; i++) {
        engine.setMasterGain(i / 1000 / scale);
        const x = sign * render(1)[0];
        if (i <= 500) assert.ok(Math.abs(x - i / 1000) < 1e-6);
        assert.ok(x >= 0 && x <= 1);
        if (i) assert.ok(x >= points[i - 1] && x - points[i - 1] < 0.00101, `gain at ${i / 1000}`);
        points.push(x);
      }
      return points;
    }
    assert.deepEqual(curve(1), curve(-1));
  });

  it("sends the mono signal to shared effects independently of dry pan", () => {
    for (const target of [G.ReverbEffectsSend, G.ChorusEffectsSend]) {
      function tail(pan: number) {
        const { engine, on, render } = sample([
          [G.Pan, pan],
          [target, 500],
        ]);
        on();
        render(4000);
        engine.controlChange(0, 120, 0);
        return render(4096);
      }
      const center = tail(0);
      assert.ok(rms(center) > 0.001);
      for (const pan of [-500, 500]) {
        const actual = tail(pan);
        assert.equal(
          center.findIndex((x, i) => x !== actual[i]),
          -1,
        );
      }
    }
  });

  it("prevents a maximum-depth LFO from overloading effect memory", () => {
    const { engine, on, render } = sample([
      [G.ModLfoToVolume, 960],
      [G.DelayModLfo, -32768],
      [G.ReleaseVolEnv, 1200],
      [G.ReverbEffectsSend, 1000],
      [G.ChorusEffectsSend, 1000],
    ]);
    on();
    render(6615);
    engine.setChannelMuted(0, true);
    render(221);
    assert.equal(engine.voices.length, 0);
    const tail = render(22050);
    assert.ok(tail.every((x) => Number.isFinite(x) && Math.abs(x) <= 1));
    assert.ok(rms(tail) > 0.0001 && rms(tail) < 0.2, `tail RMS ${rms(tail)}`);
    engine.setMasterGain(0);
    assert.equal(rms(render(256)), 0);
    engine.stopAllImmediate();
    engine.setMasterGain(1);
    assert.equal(rms(render(8000)), 0);
  });
});
