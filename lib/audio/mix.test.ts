import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Sf2Generator as G } from "@/lib/sf2";
import { rms, sample } from "./sample-fixture";
import { loadTimeline } from "./timeline-fixture";

// 片側に直接音を寄せ、反対側でエフェクト単独のインパルス応答を測る。
function effectResponse(send: number, pan: number) {
  const { engine, specs } = sample(
    [
      [G.Pan, pan],
      [send, 1000],
    ],
    [],
    48000,
  );
  const impulse = new Float32Array(4800);
  impulse[1024] = 0.25;
  engine.registerSampleBank("test", impulse);
  engine.setMasterGain(0.2);
  engine.controlChange(0, 7, 127);
  engine.noteOn(0, 60, 127, [
    { ...specs()[0], end: impulse.length, sampleMode: "no-loop" as const },
  ]);
  const left = new Float32Array(48000),
    right = new Float32Array(48000);
  engine.render(left, right);
  return (pan > 0 ? left : right).subarray(1024);
}

function peakIndex(pcm: Float32Array) {
  return pcm.reduce((best, x, i) => (Math.abs(x) > Math.abs(pcm[best]) ? i : best), 0);
}

describe("SoundFont mix and effect sends", () => {
  it("matches the default FluidSynth 2.6.4 Dattorro impulse on both channels", () => {
    for (const [pan, first, peak, level, energy] of [
      [500, -0.00022634135, 7174, 0.0022927383, 0.00017346683],
      [-500, -0.0020370723, 3587, 0.0022656124, 0.00017353668],
    ]) {
      const pcm = effectResponse(G.ReverbEffectsSend, pan);
      assert.equal(
        pcm.findIndex((x) => Math.abs(x) > 1e-7),
        1523,
      );
      assert.ok(Math.abs(pcm[1523] - first) < 1e-8);
      assert.equal(peakIndex(pcm), peak);
      assert.ok(Math.abs(pcm[peak] - level) < 1e-8);
      assert.ok(Math.abs(rms(pcm) - energy) < 1e-9);
    }
  });

  it("matches the three modulated delays of the default FluidSynth chorus", () => {
    for (const [pan, first, peak, level, energy] of [
      [500, -0.03315994143, 100, 0.04483423755, 0.00035448629],
      [-500, 0.04052881524, 16, 0.04052881524, 0.00035483022],
    ]) {
      const pcm = effectResponse(G.ChorusEffectsSend, pan);
      assert.equal(
        pcm.findIndex((x) => Math.abs(x) > 1e-7),
        16,
      );
      assert.ok(Math.abs(pcm[16] - first) < 1e-8);
      assert.equal(peakIndex(pcm), peak);
      assert.ok(Math.abs(pcm[peak] - level) < 1e-8);
      assert.ok(Math.abs(rms(pcm) - energy) < 1e-9);
    }
  });

  it("keeps the chorus in phase through the half-period at 96 kHz", () => {
    const { engine, on, render } = sample(
      [
        [G.Pan, 500],
        [G.ChorusEffectsSend, 1000],
      ],
      [],
      96000,
    );
    engine.registerSampleBank(
      "test",
      Float32Array.from(
        { length: 110 },
        (_, i) => Math.round(Math.sin((i * Math.PI) / 8) * 8192) / 32768,
      ),
    );
    engine.setMasterGain(0.2);
    engine.controlChange(0, 7, 127);
    on();
    const wet = render(240033);
    for (const [offset, expected] of [
      [-6, -0.024001725],
      [0, 0.026865564],
      [8, -0.027042307],
      [13, 0.003648661],
      [32, 0.025431052],
    ]) {
      assert.ok(Math.abs(wet[240000 + offset] - expected) < 1e-7);
    }
  });

  it("preserves the chorus all-pass state at an exact negative read position", () => {
    const { engine, specs, render } = sample(
      [
        [G.Pan, 500],
        [G.ChorusEffectsSend, 1000],
      ],
      [],
      16000,
    );
    engine.registerSampleBank(
      "test",
      Float32Array.from(
        { length: 110 },
        (_, i) => Math.round(Math.sin((i * Math.PI) / 24) * 8192) / 32768,
      ),
    );
    engine.setMasterGain(0.2);
    engine.controlChange(0, 7, 127);
    engine.noteOn(0, 60, 127, [{ ...specs()[0], loopStart: 8, loopEnd: 56 }]);
    // 16kHzでは499995標本目で第2・3声の読み出し位置が−13ちょうどになる。
    const wet = render(499998);
    assert.ok(Math.abs(wet[499997] + 0.027200695) < 1e-7);
  });

  it("uses final same-frame pan immediately and finishes later changes in one block", () => {
    const { engine, on } = sample();
    on();
    engine.controlChange(0, 10, 0);
    const left = new Float32Array(512);
    const right = new Float32Array(512);
    engine.render(left, right);
    assert.ok(rms(left) > 0);
    assert.equal(rms(right), 0);
    engine.controlChange(0, 10, 64);
    engine.render(left, right);
    assert.ok(rms(right.subarray(0, 64)) > 0);
    assert.deepEqual(left.subarray(64), right.subarray(64));
    engine.controlChange(0, 10, 0);
    engine.render(left, right);
    assert.ok(rms(right.subarray(0, 64)) > 0);
    assert.equal(rms(right.subarray(64)), 0);
  });

  it("attenuates only the opposite side with CC8, independently of pan and CC121", () => {
    const { engine, on } = sample([[G.Pan, -150]]);
    function levels() {
      const left = new Float32Array(4096);
      const right = new Float32Array(4096);
      engine.render(left, right);
      return [rms(left.subarray(3072)), rms(right.subarray(3072))];
    }
    on();
    const reference = levels();
    assert.ok(reference[0] > reference[1] && reference[1] > 0);
    // FluidSynth 2.6.4の同一波形に対する左右の減衰量 (centibels)。
    for (const [cc, left, right] of [
      [0, 0, 960],
      [32, 0, 121],
      [64, 0, 0],
      [96, 121, 0],
      [127, 952, 0],
    ]) {
      engine.controlChange(0, 8, cc);
      const attenuation = () =>
        levels().map((x, i) => Math.round(-200 * Math.log10(x / reference[i])) || 0);
      assert.deepEqual(attenuation(), [left, right]);
      engine.controlChange(0, 121, 0);
      assert.deepEqual(attenuation(), [left, right]);
    }
  });

  it("separates a channel mute from an exclusive release at every output rate", () => {
    for (const rate of [8000, 32000, 44100, 48000, 88200, 96000, 192000]) {
      for (const mute of [true, false]) {
        const { engine, on, render } = sample(
          [
            [G.ExclusiveClass, 1],
            [G.ReleaseVolEnv, 0],
          ],
          [],
          rate,
        );
        const first = on();
        render(rate / 10);
        if (mute) engine.setChannelMuted(0, true);
        else on(61);
        const frames = Math.floor(rate * 0.005);
        render(frames - 1);
        assert.ok(engine.voices.includes(first));
        render(1);
        if (mute) assert.equal(engine.voices.length, 0);
        else {
          assert.equal(first.volume.release, 0.31498026847839355);
          assert.equal(first.exclusiveClass, 0);
          assert.equal(engine.voices.length, 2);
          render(Math.floor(rate * 0.28));
          assert.ok(engine.voices.includes(first));
          render(Math.ceil(rate * 0.06));
          assert.equal(engine.voices.length, 1);
          assert.equal(engine.voices[0].midiPitch, 61);
        }
      }
    }
  });

  it("starts a channel mute at the current gain between control frames, even at maximum tremolo", () => {
    for (const rate of [8000, 44100, 48000, 96000]) {
      const { engine, on, render } = sample(
        [
          [G.ModLfoToVolume, 960],
          [G.DelayModLfo, -32768],
        ],
        [],
        rate,
      );
      engine.registerSampleBank("test", new Float32Array(110).fill(0.25));
      on();
      const before = render(Math.floor(rate * 0.03) + 1);
      assert.ok(before.at(-1)! > 0.99);
      engine.setChannelMuted(0, true);
      const frames = Math.floor(rate * 0.005);
      const muted = render(frames + 64);
      assert.ok(muted[0] > 0.99);
      assert.ok(muted[frames - 2] > 0 && muted[frames - 2] < 0.0001);
      assert.ok(muted.subarray(frames - 1).every((x) => x === 0));
    }
  });

  it("shortens an in-progress final envelope block to the mute deadline at 8 kHz", () => {
    for (const elapsed of [1, 48, 0]) {
      const { engine, on, render } = sample(
        [
          [G.Pan, -500],
          [G.DelayVolEnv, -32768],
          [G.AttackVolEnv, -32768],
          [G.HoldVolEnv, -32768],
          [G.DelayModLfo, -32768],
          [G.ModLfoToVolume, 960],
          [G.FreqModLfo, 420],
          [G.ReleaseVolEnv, -7200],
        ],
        [],
        8000,
      );
      engine.registerSampleBank("test", new Float32Array(110).fill(0.25));
      engine.controlChange(0, 7, 127);
      on();
      render(128);
      engine.noteOff(0, 60);
      const tail = render(64 + elapsed);
      assert.ok(tail[63] > 0.99);
      if (!elapsed) {
        const end = render(64);
        assert.ok(end[0] > 0.99);
        assert.ok(end[62] > 0 && end[62] < 0.0001);
        assert.equal(end[63], 0);
        assert.equal(engine.voices.length, 0);
        continue;
      }
      assert.ok(tail.at(-1)! > 0);
      engine.setChannelMuted(0, true);
      const remaining = Math.min(64 - elapsed, 40);
      render(remaining - 1);
      assert.equal(engine.voices.length, 1);
      assert.ok(render(1).every((x) => x === 0));
      assert.equal(engine.voices.length, 0);
      assert.ok(render(64).every((x) => x === 0));
    }
  });

  it("clears pending effect delays on both channels before the next song", () => {
    const { engine, on, render } = sample([
      [G.ReverbEffectsSend, 1000],
      [G.ChorusEffectsSend, 1000],
    ]);
    on();
    assert.ok(rms(render(256)) > 0);
    loadTimeline(engine, [], 1);
    engine.play();
    const left = new Float32Array(12000);
    const right = new Float32Array(left.length);
    engine.render(left, right);
    assert.deepEqual([rms(left), rms(right)], [0, 0]);
  });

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
      function tail(pan: number, balance = 64) {
        const { engine, on, render } = sample([
          [G.Pan, pan],
          [target, 500],
        ]);
        engine.controlChange(0, 8, balance);
        on();
        render(4000);
        engine.controlChange(0, 120, 0);
        return render(4096);
      }
      const center = tail(0);
      assert.ok(rms(center) > 0.001);
      for (const [pan, balance] of [
        [-500, 64],
        [500, 64],
        [0, 0],
        [0, 127],
      ]) {
        const actual = tail(pan, balance);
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
