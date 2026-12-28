import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeSf2 } from "@/lib/sf2/fixture";
import { parseSf2, Sf2Generator as G } from "@/lib/sf2";
import { SynthEngine } from "../../public/worklets/synth-engine.js";
import { createMidiSong, encodeSmf, parseSmf } from "@/lib/midi";
import { compileSongTimeline } from "./timeline";
import { mod, sample } from "./sample-fixture";
import { loadTimeline } from "./timeline-fixture";

describe("SoundFont modulation in the worklet", () => {
  it("rounds each pitch modulation product before adding it to the absolute cents", () => {
    for (const [mod, vib] of [
      [566, 0],
      [0, 566],
      [101, 465],
    ]) {
      const { on, render } = sample(
        [
          [G.ModLfoToPitch, mod],
          [G.VibLfoToPitch, vib],
        ],
        [],
        48000,
      );
      const v = on();
      render(26 * 64);
      // 25回目の変調量を単精度で掛けると、絶対音程は6514セントから6515セントになる。
      assert.equal(v.step, 1.3464555740356445);
    }
  });

  it("applies channel tuning and bend without an implicit glide", () => {
    const { engine, on, render } = sample();
    const v = on();
    render();
    engine.controlChange(0, 101, 0);
    engine.controlChange(0, 100, 2);
    engine.controlChange(0, 6, 76);
    render();
    assert.equal(v.step, 2);
    engine.controlChange(0, 100, 0);
    engine.controlChange(0, 6, 127);
    engine.controlChange(0, 38, 99);
    engine.pitchBend(0, -8192);
    render();
    assert.equal(v.targetPitchCents, 1200 - (12700 * 127.99) / 128);
    assert.equal(v.step, 0.0013043077196925879);
    engine.pitchBend(0, 0);
    render();
    assert.equal(v.step, 2);
  });

  it("retains the default modulation depth on the rhythm channel only", () => {
    const { engine, specs, render } = sample();
    for (const ch of [0, 9]) {
      engine.controlChange(ch, 1, 64);
      engine.noteOn(ch, 60, 127, specs());
      engine.controlChange(ch, 101, 0);
      engine.controlChange(ch, 100, 5);
      engine.controlChange(ch, 6, 12);
    }
    render();
    assert.deepEqual(
      engine.voices.map((v) => v.vibToPitchCents),
      [600, 25],
    );
  });

  it("consumes CC84 once, starting at the specified key without needing CC65", () => {
    for (const [from, scale, interval, step] of [
      [48, 100, -1200, 0.7062903046607971],
      [72, 100, 1200, 1.415030598640442],
      [48, 50, -600, 0.8404107689857483],
      [48, 0, 0, 1],
    ]) {
      const { engine, on, render } = sample([[G.ScaleTuning, scale]], [], 48000);
      engine.controlChange(0, 5, 64);
      engine.controlChange(0, 84, from);
      const first = on();
      render();
      assert.equal(first.portaCents, interval);
      assert.equal(on(61).portaCents, 0);
      // CC5=64で1オクターブは711ms。48kHzでは64標本ずつ533回で到達する。
      render(266 * 64);
      assert.equal(first.portaCents, (interval / 1200) * 601.121826171875);
      assert.equal(first.step, step);
      render(266 * 64);
      assert.equal(first.portaCents, (interval / 1200) * 2.248307704925537);
      render();
      assert.equal(first.portaCents, 0);
      assert.equal(first.step, 1);
    }
  });

  it("consumes CC84 before evaluating the next voice even for start key zero", () => {
    const { engine, on } = sample([], [mod(0x80 | 84, G.CoarseTune, 8)]);
    engine.controlChange(0, 5, 32);
    for (const from of [0, 64]) {
      engine.controlChange(0, 84, from);
      const v = on();
      assert.equal(v.portaCents, (from - 60) * 100);
      assert.equal(v.targetPitchCents, 0);
    }
  });

  it("counts silent, muted and skipped keys when consuming a one-shot CC84", () => {
    for (const mode of ["silent", "muted", "seek"]) {
      for (const enabled of [false, true]) {
        const { engine, on, specs } = sample();
        loadTimeline(
          engine,
          [
            { type: "cc", channel: 0, time: 0, controller: 5, value: 64 },
            { type: "cc", channel: 0, time: 0, controller: 65, value: enabled ? 127 : 0 },
            { type: "cc", channel: 0, time: 0, controller: 84, value: 48 },
            {
              type: "noteOn",
              isDrum: false,
              channel: 0,
              time: 0.1,
              noteId: 1,
              pitch: 72,
              velocity: 100,
              voices: mode === "silent" ? [] : specs(72),
            },
            { type: "noteOff", channel: 0, time: 0.2, noteId: 1, pitch: 72 },
          ],
          1,
        );
        if (mode === "seek") engine.seek(0.3);
        else {
          engine.setChannelMuted(0, mode === "muted");
          engine.dispatchThrough(0.3);
          engine.setChannelMuted(0, false);
        }
        assert.equal(engine.voices.length, 0);
        assert.equal(on().portaCents, enabled ? 1200 : 0, mode);
      }
    }
  });

  it("retains the previous key across CC121 and distinguishes all-notes-off from a held key", () => {
    for (const cc of [120, 121, 123]) {
      const { engine, on } = sample();
      engine.controlChange(0, 65, 127);
      on(48);
      if (cc === 121) engine.noteOff(0, 48);
      engine.controlChange(0, cc, 0);
      if (cc !== 121) engine.controlChange(0, 65, 0);
      engine.controlChange(0, 65, 127);
      engine.controlChange(0, 5, 64);
      assert.equal(on().portaCents, cc === 121 ? -1200 : 0);
    }
  });

  it("does not forget a newer held key on a stale or live release", () => {
    const { engine, specs, on } = sample();
    for (const id of [1, 2]) engine.noteOn(0, 48, 127, specs(48), id);
    engine.noteOff(0, 48, 1);
    engine.noteOff(0, 48);
    engine.controlChange(0, 65, 127);
    engine.controlChange(0, 5, 64);
    assert.equal(on(60).portaCents, -1200);
  });

  it("uses 14-bit milliseconds across channels after CC37 until the synth resets", () => {
    const { engine, on, render } = sample([], [], 48000);
    function note(msb: number, from: number) {
      engine.controlChange(0, 5, msb);
      engine.controlChange(0, 84, from);
      return on();
    }
    assert.equal(note(0, 48).portaCents, 0);
    engine.controlChange(1, 37, 0);
    engine.controlChange(0, 121, 0);
    const first = note(1, 48);
    render(49 * 64);
    assert.equal(first.portaCents, -600);
    engine.controlChange(0, 37, 64);
    const second = note(0, 72);
    render(25 * 64);
    assert.equal(second.portaCents, 600);
    engine.stopAllImmediate();
    engine.resetControllers();
    const afterReset = note(1, 48);
    render(4 * 64);
    assert.equal(afterReset.portaCents, 0);
  });

  it("forgets a released source key when portamento was off or is turned off", () => {
    for (const [enabled, disable, expected] of [
      [0, 0, 0],
      [127, 0, -1200],
      [127, 1, 0],
    ]) {
      const { engine, on } = sample();
      engine.controlChange(0, 5, 64);
      engine.controlChange(0, 65, enabled);
      on(48);
      engine.noteOff(0, 48);
      if (disable) engine.controlChange(0, 65, 0);
      engine.controlChange(0, 65, 127);
      assert.equal(on(60).portaCents, expected);
    }
  });

  it("remaps a mixed key-pressure and velocity sum after transfer without sharing voice state", () => {
    const { engine, specs, render } = sample(
      [],
      [mod(2, 0x8002, 100), mod(10, 0x8002, 300), mod(0x27f, G.Pan, 400)],
    );
    const voices = structuredClone(specs(60, 64));
    engine.noteOn(0, 60, 64, voices);
    engine.noteOn(1, 60, 64, voices);
    const [a, b] = engine.voices;
    const pan = () => [a.targetPan, b.targetPan];
    assert.deepEqual(pan(), [-0.3, -0.3]);
    engine.polyPressure(0, 60, 64);
    engine.polyPressure(1, 60, 96);
    render();
    assert.deepEqual(pan(), [0, 0.15]);
    engine.controlChange(1, 121, 0);
    render();
    assert.deepEqual(pan(), [0, -0.3]);
  });

  it("uses linked amounts for timing and avoids reapplying controllers inside a chain", () => {
    const { engine, on, render } = sample(
      [
        [G.InitialFilterFc, 8000],
        [G.AttackVolEnv, 0],
      ],
      [
        mod(0x80 | 74, 0x8001, 100),
        mod(127, 0x8002, 200, 0x94),
        mod(127, G.InitialFilterFc, 1600),
        mod(0, 0x8004, 100),
        mod(127, G.AttackVolEnv, -2400, 0x95),
      ],
    );
    const v = on();
    assert.equal(v.volume.attack, 1);
    assert.equal(v.filter.targetCents, 8000);
    engine.controlChange(0, 74, 32);
    engine.controlChange(0, 20, 64);
    engine.controlChange(0, 21, 64);
    render();
    assert.equal(v.volume.attack, 0.5);
    assert.equal(v.filter.targetCents, 8200);
  });

  it("limits LFO and envelope depths after adding both modulation sources", () => {
    const targets = [
      G.VibLfoToPitch,
      G.ModLfoToPitch,
      G.ModEnvToPitch,
      G.ModLfoToFilterFc,
      G.ModEnvToFilterFc,
      G.ModLfoToVolume,
    ];
    const { engine, on, render } = sample(
      targets.map((id) => [id, 300]),
      targets.flatMap((id) => [mod(0, id, 15000), mod(0x94, id, -30000)]),
    );
    const v = on();
    function depths() {
      return [
        v.vibToPitchCents,
        v.modLfoToPitchCents,
        v.modEnvToPitchCents,
        v.modLfoToFilterFcCents,
        v.modEnvToFilterFcCents,
        v.modLfoToVolumeCb,
      ];
    }
    assert.deepEqual(depths(), [12000, 12000, 12000, 12000, 12000, 960]);
    engine.controlChange(0, 20, 64);
    render();
    assert.deepEqual(depths(), [300, 300, 300, 300, 300, 300]);
    engine.controlChange(0, 20, 127);
    render();
    assert.deepEqual(depths(), [-12000, -12000, -12000, -12000, -12000, -960]);
  });

  it("applies CC71 and CC74 once when a filter uses them as secondary inputs", () => {
    const { engine, on } = sample(
      [
        [G.InitialFilterFc, 8000],
        [G.InitialFilterQ, 60],
      ],
      [mod(2, G.InitialFilterFc, 1600, 0x80 | 74), mod(2, G.InitialFilterQ, 80, 0x80 | 71)],
    );
    engine.controlChange(0, 71, 32);
    engine.controlChange(0, 74, 32);
    const v = on(60, 64);
    assert.deepEqual([v.filter.targetCents, v.filter.targetQDb], [8200, 7]);
  });

  it("retains overshoot until opposite controller offsets are applied", () => {
    const { engine, on, render } = sample(
      [
        [G.Pan, 450],
        [G.ChorusEffectsSend, 950],
        [G.ReverbEffectsSend, 50],
        [G.InitialFilterFc, 1800],
        [G.InitialFilterQ, 50],
      ],
      [
        mod(0, G.Pan, 200),
        mod(0x94, G.Pan, -400),
        mod(0, G.ChorusEffectsSend, 200),
        mod(0x94, G.ChorusEffectsSend, -400),
        mod(0, G.ReverbEffectsSend, -200),
        mod(0x94, G.ReverbEffectsSend, 400),
        mod(0, G.InitialFilterFc, -800),
        mod(0x94, G.InitialFilterFc, 1600),
        mod(0, G.InitialFilterQ, -100),
        mod(0x94, G.InitialFilterQ, 200),
      ],
    );
    const v = on();
    assert.deepEqual([v.targetPan, v.effChorusSend, v.effReverbSend], [0.5, 1, 0]);
    assert.deepEqual([v.filter.targetCents, v.filter.targetQDb], [1500, 0]);
    engine.controlChange(0, 20, 64);
    render();
    assert.ok(Math.abs(v.targetPan - 0.45) < 1e-12);
    assert.ok(Math.abs(v.effChorusSend - 0.95) < 1e-12);
    assert.ok(Math.abs(v.effReverbSend - 0.05) < 1e-12);
    assert.deepEqual([v.filter.targetCents, v.filter.targetQDb], [1800, 5]);
    engine.controlChange(0, 20, 0);
    render();
    assert.deepEqual([v.targetPan, v.effChorusSend, v.effReverbSend], [0.5, 1, 0]);
  });

  it("does not modulate the non-realtime scale tuning generator", () => {
    const { engine, on, render } = sample(
      [[G.ScaleTuning, 100]],
      [mod(2, G.ScaleTuning, 100), mod(0x94, G.ScaleTuning, 100)],
    );
    const v = on(72, 64);
    assert.equal(v.step, 2);
    engine.controlChange(0, 20, 64);
    render();
    assert.equal(v.step, 2);
  });

  it("keeps pitch sensitivity and modulation depth separate across RPN and NRPN selections", () => {
    const { engine, on, render } = sample();
    const cc = (id: number, value: number) => engine.controlChange(0, id, value);
    function rpn(id: number, msb: number, lsb: number) {
      cc(101, 0);
      cc(100, id);
      cc(6, msb);
      cc(38, lsb);
    }
    rpn(0, 48, 50);
    cc(1, 64);
    engine.pitchBend(0, 4096);
    const v = on();
    const pitch = (12700 * 0.5 * 48.5) / 128;
    assert.equal(v.targetPitchCents, pitch);
    cc(99, 1);
    cc(98, 2);
    cc(6, 9);
    render();
    assert.equal(v.targetPitchCents, pitch);
    cc(101, 127);
    cc(100, 127);
    cc(6, 2);
    render();
    assert.equal(v.targetPitchCents, pitch);
    rpn(1, 96, 0);
    rpn(2, 76, 0);
    rpn(5, 1, 64);
    render();
    assert.equal(v.targetPitchCents, pitch + 50 + 1200);
    assert.equal(v.vibToPitchCents, 75);
    rpn(0, 2, 50);
    render();
    assert.equal(v.targetPitchCents, 1250 + (12700 * 0.5 * 2.5) / 128);
  });

  it("addresses pressure by the original MIDI key even when the instrument forces another key", () => {
    const b = parseSf2(
      makeSf2({
        instrument: [
          {
            generators: [
              [G.Keynum, 69],
              [G.SampleModes, 1],
              [G.SampleID, 0],
            ],
            modulators: [mod(10, G.FineTune, 200)],
          },
        ],
      }),
    );
    const song = parseSmf(
      encodeSmf({
        format: 0,
        division: 480,
        tracks: [
          {
            endTick: 480,
            events: [
              { tick: 0, type: "polyPressure", channel: 0, pitch: 62, pressure: 64 },
              { tick: 1, type: "noteOn", channel: 0, pitch: 60, velocity: 80 },
              { tick: 1, type: "noteOn", channel: 0, pitch: 62, velocity: 80 },
              { tick: 240, type: "noteOff", channel: 0, pitch: 62, velocity: 0 },
              { tick: 240, type: "noteOff", channel: 0, pitch: 60, velocity: 0 },
            ],
          },
        ],
      }),
    );
    const engine = new SynthEngine(48000);
    engine.registerSampleBank("0000.sf2", b.sampleData);
    loadTimeline(
      engine,
      compileSongTimeline(song, new Map([["0000.sf2", b]])),
      song.durationSeconds,
    );
    engine.seek(0.0005);
    engine.play();
    const render = () => engine.render(new Float32Array(128), new Float32Array(128));
    render();
    assert.deepEqual(
      engine.voices.map((v) => [v.keynum, v.targetPitchCents]),
      [
        [69, 0],
        [69, 100],
      ],
    );
    engine.polyPressure(0, 60, 32);
    engine.polyPressure(1, 62, 16);
    render();
    assert.deepEqual(
      engine.voices.map((v) => v.targetPitchCents),
      [50, 100],
    );
    engine.controlChange(0, 121, 0);
    render();
    assert.deepEqual(
      engine.voices.map((v) => v.targetPitchCents),
      [0, 0],
    );
  });

  it("preserves volume and pan in both the initial snapshot and CC121 reset", () => {
    const song = createMidiSong({
      format: 0,
      division: 480,
      tracks: [
        {
          endTick: 480,
          events: [
            { tick: 0, type: "cc", channel: 0, controller: 7, value: 77 },
            { tick: 0, type: "cc", channel: 0, controller: 10, value: 39 },
            { tick: 0, type: "cc", channel: 0, controller: 121, value: 0 },
            { tick: 0, type: "noteOn", channel: 0, pitch: 60, velocity: 100 },
            { tick: 100, type: "noteOff", channel: 0, pitch: 60, velocity: 0 },
          ],
        },
      ],
    });
    assert.deepEqual(song.initialChannels, [
      {
        mode: "gs",
        trackIndex: 0,
        bankSelectMsb: 0,
        bankSelectLsb: 0,
        port: 0,
        channel: 0,
        isDrum: false,
        bank: 0,
        program: 0,
        volume: 77,
        pan: 39,
      },
    ]);
    const { engine, on, render } = sample();
    for (const [id, value] of [
      [7, 77],
      [10, 39],
      [11, 95],
      [74, 75],
      [91, 12],
      [64, 127],
      [101, 0],
      [100, 0],
      [6, 12],
    ]) {
      engine.controlChange(0, id, value);
    }
    engine.pitchBend(0, 4096);
    const v = on();
    render(512);
    engine.noteOff(0, 60);
    assert.equal(v.released, false);
    engine.controlChange(0, 121, 0);
    const c = engine.ports.channels[0];
    assert.equal(v.released, true);
    assert.equal(c.pitchBendRangeSemitones, 12);
    assert.equal(c.pitchBend, 0);
    assert.deepEqual(
      [7, 10, 11, 74, 91, 100, 101].map((k) => c.cc[k]),
      [77, 39, 127, 75, 12, 127, 127],
    );
  });

  it("uses the same source mapping for note-on and active controllers", () => {
    const { engine, on, render } = sample();
    engine.controlChange(0, 1, 127);
    engine.controlChange(0, 10, 127);
    engine.channelPressure(0, 127);
    engine.pitchBend(0, -8192);
    const voice = on();
    assert.equal(voice.targetPan, 0.49609375);
    assert.equal(voice.vibToPitchCents, 99.21875);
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
    // CC7の119.049…cBと固定・動的変調の合計99.049…cBを整数にする。
    assert.ok(Math.abs(voice.targetDynGain - 10 ** (-99 / 200)) < 1e-10);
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
