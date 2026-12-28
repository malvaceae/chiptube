import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveVoiceTiming, Sf2Generator as G } from "@/lib/sf2";
import { mod, rms, sample } from "./sample-fixture";
import { loadTimeline } from "./timeline-fixture";

const cMinusOneHz = Math.fround(440 * 2 ** (-69 / 12));

describe("SoundFont envelopes and oscillators", () => {
  it("matches the two 64-frame gain ramps and continues reading PCM during delay", () => {
    for (const [tc, start] of [
      [-32768, 0],
      [-7200, 704],
    ]) {
      const { engine, on, render } = sample(
        [
          [G.DelayVolEnv, tc],
          [G.AttackVolEnv, -32768],
          [G.HoldVolEnv, -32768],
        ],
        [],
        48000,
      );
      engine.registerSampleBank("test", new Float32Array(110).fill(0.25));
      engine.controlChange(0, 7, 127);
      const v = on();
      const pcm = render(start + 128);
      assert.equal(
        pcm.findIndex((x) => x !== 0),
        start + 1,
      );
      assert.ok(v.hasLooped);
      for (const frame of [16, 32, 48, 64]) {
        assert.ok(Math.abs(pcm[start + frame] / pcm.at(-1)! - (frame / 64) ** 2) < 0.00006);
      }
    }
  });

  it("rounds long timecents and sample counts before choosing a control block", () => {
    // 48kHzで単精度に丸めると遅延は6119区間、ホールドは3059.5区間になる。
    for (const [generators, boundary, before, after] of [
      [[[G.DelayVolEnv, 3634]], 6119, 0, 1],
      [
        [
          [G.HoldVolEnv, 2434],
          [G.SustainVolEnv, 350],
        ],
        3061,
        1,
        10 ** (-336 / 200),
      ],
      [
        [
          [G.AttackVolEnv, 3634],
          [G.SustainVolEnv, 400],
        ],
        6121,
        1,
        10 ** (-383 / 200),
      ],
      [
        [
          [G.DelayModLfo, 3981],
          [G.FreqModLfo, 3600],
          [G.ModLfoToVolume, 200],
        ],
        7478,
        1,
        2.232719236074824,
      ],
    ] satisfies [[number, number][], number, number, number][]) {
      const { on, render } = sample(generators, [], 48000);
      const v = on();
      render(boundary * 64);
      assert.equal(v.volAmp, before);
      render(1);
      assert.equal(v.volAmp, after);
    }
  });

  it("begins the LFO when its whole-sample delay has elapsed", () => {
    for (const [delay, start] of [
      [-11450, 64],
      [-11430, 128],
    ]) {
      const { on, render } = sample(
        [
          [G.DelayModLfo, delay],
          [G.DelayVibLfo, delay],
        ],
        [],
        48000,
      );
      const v = on();
      render(start);
      assert.deepEqual([v.modLfo.val, v.vibLfo.val], [0, 0]);
      render(1);
      assert.equal(v.modLfo.val, 0.04360426217317581);
      assert.equal(v.vibLfo.val, v.modLfo.val);
    }
  });

  it("converts modulated LFO pitches to whole cents before accumulating the triangle", () => {
    for (const direction of [1, -1]) {
      const { engine, on, render } = sample(
        [
          [G.FreqVibLfo, -260 * direction],
          [G.FreqModLfo, -260 * direction],
        ],
        [mod(0x94, G.FreqVibLfo, 1277 * direction), mod(0x94, G.FreqModLfo, 1277 * direction)],
        48000,
      );
      engine.controlChange(0, 20, 30);
      const v = on();
      // ±39.296875セント。遅延は1区間で、2秒後には1499回進む。
      render(96000);
      assert.equal(v.vibLfo.freqHz, direction > 0 ? 8.362067222595215 : 7.993679523468018);
      assert.equal(v.modLfo.freqHz, v.vibLfo.freqHz);
      assert.equal(v.vibLfo.val, direction > 0 ? -0.8519326448440552 : -0.0932077169418335);
      assert.equal(v.modLfo.val, v.vibLfo.val);
    }
  });

  it("keeps the triangle bounded if one control block crosses two extrema", () => {
    const { on, render } = sample(
      [
        [G.FreqModLfo, 4500],
        [G.DelayModLfo, -32768],
      ],
      [],
      8000,
    );
    const v = on();
    for (let i = 1; i <= 125; i++) {
      render(64);
      const phase = (0.25 + (i * 110 * 64) / 8000) % 1;
      assert.ok(Math.abs(v.modLfo.val) <= 1);
      assert.ok(Math.abs(v.modLfo.val - (1 - 4 * Math.abs(phase - 0.5))) < 0.00003);
    }
  });

  it("interpolates the resulting gain once for CC7 and CC11, including events at the initial frame", () => {
    for (const cc of [7, 11]) {
      const { engine, on, render } = sample([], [], 48000);
      engine.registerSampleBank("test", new Float32Array(110).fill(0.25));
      on();
      engine.controlChange(0, 7, 127);
      const full = render(2048).at(-1)!;
      engine.controlChange(0, cc, 0);
      const quiet = 10 ** (-Math.trunc((960 * 127) / 128) / 200);
      const pcm = render(128);
      for (let i = 0; i < pcm.length; i++) {
        assert.ok(Math.abs(pcm[i] / full - (1 - Math.min(1, i / 64) * (1 - quiet))) < 1e-6);
      }
      engine.controlChange(0, cc, 127);
      assert.equal(render(65)[64], full);
    }
  });

  it("keeps the end fade when a long release interrupts a decay to silence", () => {
    const { engine, on, render } = sample([
      [G.ModLfoToVolume, 960],
      [G.DelayModLfo, -32768],
      [G.DelayVolEnv, -32768],
      [G.AttackVolEnv, -32768],
      [G.HoldVolEnv, -32768],
      [G.DecayVolEnv, -6033],
      [G.SustainVolEnv, 1000],
      [G.ReleaseVolEnv, 0],
    ]);
    engine.registerSampleBank("test", new Float32Array(110).fill(0.5));
    on();
    // 1区間のアタックと21区間のディケイが終わる直前で離鍵する。
    const last = render(22 * 64 - 4).at(-1)!;
    engine.noteOff(0, 60);
    const next = render(16);
    assert.ok(last > 0 && last < 0.03);
    assert.ok(Math.max(...next) < last * 1.05, `release jumped from ${last} to ${next[0]}`);
  });

  it("matches the minimum length of a one-block live press to the same scheduled note", () => {
    function play(id?: number) {
      const { engine, specs, render } = sample([], [], 48000);
      engine.noteOn(0, 60, 127, specs(), id);
      render(64);
      engine.noteOff(0, 60, id);
      assert.ok(engine.voices[0].releasePending);
      return render(4096);
    }
    assert.deepEqual(play(), play(1));
  });

  it("applies a deferred release before modulation at the minimum note boundary", () => {
    for (const rate of [32000, 44100, 48000, 96000]) {
      function play(off: number) {
        const { engine, specs, render } = sample(
          [
            [G.DelayVolEnv, -32768],
            [G.AttackVolEnv, -32768],
            [G.DelayModEnv, -32768],
            [G.AttackModEnv, -7200],
            [G.ModEnvToPitch, 1200],
            [G.ReleaseModEnv, -12000],
            [G.ReleaseVolEnv, 0],
          ],
          [],
          rate,
        );
        loadTimeline(
          engine,
          [
            {
              time: 0,
              type: "noteOn",
              isDrum: false,
              channel: 0,
              pitch: 60,
              velocity: 127,
              voices: specs(),
              noteId: 2,
            },
            { time: off, type: "noteOff", channel: 0, pitch: 60, noteId: 2 },
          ],
          1,
        );
        engine.play();
        return render(rate / 100 + 512);
      }
      const a = play(1 / rate);
      const b = play(0.01);
      assert.equal(
        a.findIndex((x, i) => x !== b[i]),
        -1,
        `sample rate ${rate}`,
      );
    }
  });

  it("renders the same modulation from a live note and any timeline or render offset", () => {
    function play(offset: number, slices: number[], timeline: boolean) {
      const { engine, specs, render } = sample([
        [G.DelayVolEnv, -32768],
        [G.AttackVolEnv, -32768],
        [G.DelayModEnv, -32768],
        [G.AttackModEnv, -4800],
        [G.ModEnvToPitch, 1200],
        [G.ModLfoToVolume, 120],
        [G.DelayModLfo, -32768],
        [G.VibLfoToPitch, 50],
        [G.DelayVibLfo, -32768],
      ]);
      const voices = specs();
      if (timeline) {
        const time = offset / 44100;
        loadTimeline(
          engine,
          [
            { type: "pitchBend", time, channel: 0, value: -4096 },
            {
              type: "noteOn",
              isDrum: false,
              time,
              channel: 0,
              pitch: 60,
              velocity: 127,
              noteId: 1,
              voices,
            },
          ],
          1,
        );
        engine.play();
      } else {
        engine.pitchBend(0, -4096);
        engine.noteOn(0, 60, 127, voices);
      }
      const pcm = new Float32Array(2048 + offset);
      let n = 0;
      for (let i = 0; n < pcm.length; i++) {
        const a = render(Math.min(slices[i % slices.length], pcm.length - n));
        pcm.set(a, n);
        n += a.length;
      }
      return pcm.subarray(offset);
    }
    const reference = play(0, [128], false);
    for (const frames of [0, 1, 31, 63, 64, 97]) {
      for (const slices of [[128], [1, 113, 31, 256]]) {
        const actual = play(frames, slices, true);
        const first = actual.findIndex((x, i) => x !== reference[i]);
        assert.equal(
          first,
          -1,
          `onset ${frames}, slices ${slices}, first different sample ${first}`,
        );
      }
    }
  });

  it("reaches zero continuously even when the LFO offsets the entire release attenuation", () => {
    const { engine, on, render } = sample([
      [G.DelayModLfo, -32768],
      [G.ModLfoToVolume, 960],
      [G.ReleaseVolEnv, -6763],
    ]);
    on();
    render(448);
    engine.noteOff(0, 60);
    const pcm = render(1100);
    const last = pcm.findLastIndex((x) => x !== 0);
    assert.ok(last > 800 && last < 1000);
    assert.ok(Math.abs(pcm[last]) < 0.01, `end amplitude ${pcm[last]}`);
  });

  it("holds the LFO phase when a new delay extends beyond the current note age", () => {
    const { engine, on, render } = sample(
      [
        [G.DelayModLfo, -12000],
        [G.ModLfoToVolume, 100],
      ],
      [mod(0x94, G.DelayModLfo, 24000)],
      48000,
    );
    const v = on();
    render(19 * 64);
    const level = v.modLfo.val;
    assert.equal(level, 0.7848766446113586);
    engine.controlChange(0, 20, 64);
    render(4096);
    assert.equal(v.modLfo.val, level);
    engine.controlChange(0, 121, 0);
    render(64);
    assert.equal(v.modLfo.val, 0.8284808993339539);
  });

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
    const p = resolveVoiceTiming(specs(74)[0]);
    const maxDelay = 17.95939064025879;
    assert.deepEqual([p.volEnvDelay, p.volEnvAttack, p.volEnvHold], [0, 0, 0]);
    assert.deepEqual([p.volEnvDecay, p.volEnvRelease], [2, 1 / 64]);
    assert.deepEqual([p.modEnvDelay, p.modEnvAttack, p.modEnvHold], [maxDelay, 100, maxDelay]);
    assert.deepEqual([p.modEnvDecay, p.modEnvRelease], [1 / 1024, 1 / 1024]);
    assert.deepEqual([p.modLfoDelay, p.vibLfoDelay], [maxDelay, 1 / 1024]);
    assert.equal(p.modLfoFreqHz, Math.fround(440 * 2 ** (-22900 / 1200)));
    assert.equal(p.vibLfoFreqHz, 110);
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
        v.volume.delay,
        v.volume.attack,
        v.volume.hold,
        v.volume.decay,
        v.volume.release,
        v.modulation.delay,
        v.modulation.attack,
        v.modulation.hold,
        v.modulation.decay,
        v.modulation.release,
        v.modLfo.delaySec,
        v.vibLfo.delaySec,
        v.modLfo.freqHz,
        v.vibLfo.freqHz,
        v.volume.sustain,
        v.modulation.sustain,
      ];
    }
    assert.deepEqual(times(), [
      0.5,
      0.5,
      0.25,
      0.25,
      0.5,
      0.5,
      0.5,
      0.25,
      0.25,
      0.5,
      0.5,
      16,
      cMinusOneHz / 2,
      cMinusOneHz / 2,
      0.75,
      0.75,
    ]);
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
      17.95939064025879,
      cMinusOneHz,
      cMinusOneHz,
      1,
      1,
    ]);
  });

  it("checks elapsed control blocks when in-flight attack, decay or release times shrink", () => {
    for (const [vol, modEnv] of [
      [G.AttackVolEnv, G.AttackModEnv],
      [G.DecayVolEnv, G.DecayModEnv],
      [G.ReleaseVolEnv, G.ReleaseModEnv],
    ] as const) {
      const releasing = vol === G.ReleaseVolEnv;
      const { engine, on, render } = sample(
        [
          [G.DelayVolEnv, -32768],
          [G.DelayModEnv, -32768],
          [G.HoldVolEnv, -32768],
          [G.HoldModEnv, -32768],
          [G.AttackVolEnv, vol === G.AttackVolEnv ? 0 : -32768],
          [G.AttackModEnv, vol === G.AttackVolEnv ? 0 : -32768],
          [G.DecayVolEnv, vol === G.DecayVolEnv ? 0 : -12000],
          [G.DecayModEnv, vol === G.DecayVolEnv ? 0 : -12000],
          [G.SustainVolEnv, releasing ? 0 : 700],
          [G.SustainModEnv, releasing ? 0 : 700],
          [G.ReleaseVolEnv, 0],
          [G.ReleaseModEnv, 0],
        ],
        [mod(0x94, vol, -4800), mod(0x94, modEnv, -4800)],
        48000,
      );
      const v = on();
      if (releasing) {
        render(4800);
        engine.noteOff(0, 60);
      }
      render(18432);
      assert.ok(v.volume.value > 0.3);
      engine.controlChange(0, 20, 64);
      render(64);
      if (releasing) assert.equal(engine.voices.length, 0);
      for (const env of [v.volume, v.modulation]) {
        assert.equal(env.value, releasing ? 0 : 0.2999999523162842);
      }
    }
  });

  it("keeps the final modulation block even when its residual moves the pitch by one cent", () => {
    const { on, render } = sample(
      [
        [G.DelayModEnv, -32768],
        [G.AttackModEnv, -32768],
        [G.HoldModEnv, -32768],
        [G.DecayModEnv, -2247],
        [G.SustainModEnv, 1000],
        [G.ModEnvToPitch, -237],
      ],
      [],
      32000,
    );
    const v = on();
    // アタック1区間とディケイ137区間。単精度の残差で5999セントになり、次の区間で6000へ戻る。
    render(138 * 64);
    assert.equal(v.step, 0.9994224905967712);
    render();
    assert.equal(v.step, 1);
  });

  it("selects the measured centibel steps during a one-second decay", () => {
    const { on, render, engine } = sample(
      [
        [G.DelayVolEnv, -32768],
        [G.AttackVolEnv, -32768],
        [G.HoldVolEnv, -32768],
        [G.DecayVolEnv, 0],
        [G.SustainVolEnv, 1000],
      ],
      [],
      48000,
    );
    engine.registerSampleBank("test", new Float32Array(110).fill(0.25));
    on();
    const pcm = render(502 * 64);
    // FluidSynth 2.6.4で一定値の標本を鳴らし、最初の64標本の立ち上がり後から測定。
    for (const [block, cb] of [
      [10, 12],
      [24, 30],
      [25, 32],
      [26, 33],
      [50, 64],
      [100, 128],
      [500, 640],
    ]) {
      assert.ok(Math.abs(200 * Math.log10(pcm[(block + 1) * 64] / pcm[64]) + cb) < 0.002);
    }
  });

  it("uses the centibel steps of the minimum and 31.25ms releases", () => {
    for (const [release, steps] of [
      [-12000, [79, 159, 239, 319, 399, 479, 559, 639, 719, 799]],
      [-6000, [40, 80, 120, 160, 200, 240, 280, 320, 360, 400]],
    ] as const) {
      const { on, engine, render } = sample([[G.ReleaseVolEnv, release]], [], 48000);
      const v = on();
      render(640);
      engine.noteOff(0, 60);
      for (const step of steps) {
        render();
        assert.equal(v.volAmp, 10 ** (-step / 200));
      }
    }
  });

  it("keeps the single-precision boundaries of the sustain attenuation", () => {
    for (const [amount, cb] of [
      [100, 96],
      [200, 191],
      [300, 288],
      [400, 383],
      [450, 432],
      [500, 480],
    ]) {
      const { on, render } = sample([[G.SustainVolEnv, amount]], [], 48000);
      const v = on();
      render(384);
      assert.equal(v.volAmp, 10 ** (-cb / 200));
    }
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
    // 1秒は751区間。12000標本の最後で188区間目の目標値が設定されている。
    const initial = 0.2503325045108795;
    assert.equal(a.volume.value, initial);
    engine.controlChange(0, 20, 64);
    engine.noteOn(1, 60, 127, shared);
    render(12000);
    const b = engine.voices[1];
    const after = 0.3749176859855652;
    assert.equal(a.volume.value, after);
    assert.equal(a.modulation.value, after);
    assert.equal(b.volume.value, initial);
    assert.equal(resolveVoiceTiming(shared[0]).volEnvAttack, 1);
  });

  it("retains explicit modulation when the exclusive class replaces the release generator", () => {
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
    assert.equal(v.volume.release, 2);
    const level = v.volAmp;
    on(61);
    assert.equal(v.volume.release, 0.6299605369567871);
    engine.controlChange(0, 20, 32);
    render(1);
    assert.equal(v.volume.release, 0.4454493820667267);
    assert.ok(v.volAmp > level * 0.9);
    render(255);
    assert.equal(engine.voices.length, 2);
    render(22050);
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
    const { engine, on, specs, render } = sample([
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
    engine.noteOn(0, 60, 127, specs());
    assert.equal(engine.voices.length, 0);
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
      assert.ok(Math.abs(v.filter.targetCents - (8000 - 2400 * expected)) < 6);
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
      // 変調の頂点は64標本区間の境界。区間全体のRMSでは前後の傾きまで平均してしまう。
      const pcm = render(100 * 64 + 2);
      return Array.from({ length: 96 }, (_, i) => {
        const edge = (i + 5) * 64;
        return rms(pcm.subarray(edge - 2, edge + 2));
      });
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
