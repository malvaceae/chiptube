import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encodeSmf, parseSmf } from "@/lib/midi";
import { parseSf2, Sf2Generator as G } from "@/lib/sf2";
import { makeSf2 } from "@/lib/sf2/fixture";
import { SynthEngine } from "../../public/worklets/synth-engine.js";
import { compileSongTimeline, createPsgVoiceSpec } from "./timeline";
import { assertSampleVoice, mod, rms, sample } from "./sample-fixture";
import { loadTimeline } from "./timeline-fixture";

function nrpn(engine: SynthEngine, generator: number, value: number, channel = 0) {
  const data = value + 8192;
  engine.controlChange(channel, 99, 120);
  engine.controlChange(channel, 98, generator);
  engine.controlChange(channel, 38, data & 127);
  engine.controlChange(channel, 6, data >> 7);
}

describe("SoundFont NRPN", () => {
  it("retires an instrument that naturally decays to silence even with extra NRPN attenuation", () => {
    const { engine, on, render } = sample([[G.SustainVolEnv, 1000]]);
    nrpn(engine, G.SustainVolEnv, 1);
    on();
    render(2048);
    assert.equal(engine.voices.length, 0);
    nrpn(engine, G.SustainVolEnv, -1000);
    assert.equal(rms(render(1024)), 0);
    on();
    assert.ok(rms(render(1024).subarray(512)) > 0.01);
  });

  it("shares each SF2 tuning destination with RPN while keeping PSG on RPN tuning", () => {
    const { engine, on, render } = sample();
    const first = on();
    const rpn = (id: number, msb: number, lsb: number) => {
      engine.controlChange(0, 101, 0);
      engine.controlChange(0, 100, id);
      engine.controlChange(0, 6, msb);
      engine.controlChange(0, 38, lsb);
    };
    rpn(1, 96, 1);
    rpn(2, 66, 0);
    nrpn(engine, G.CoarseTune, -1);
    nrpn(engine, G.FineTune, -10);
    const second = on();
    engine.noteOn(0, 62, 127, [
      createPsgVoiceSpec({ waveform: "triangle", pitch: 62, velocity: 127 }),
    ]);
    const psg = engine.voices.at(-1)!;
    render();
    const pitch = () => [first, second, psg].map((v) => v.targetPitchCents);
    const tuned = 250 + 100 / 8192;
    assert.deepEqual(pitch(), [-110, -110, tuned]);
    rpn(1, 96, 1);
    rpn(2, 66, 0);
    render();
    assert.deepEqual(pitch(), [tuned, tuned, tuned]);
    nrpn(engine, G.CoarseTune, 0);
    render();
    assert.deepEqual(pitch(), [tuned - 200, tuned - 200, tuned]);
  });

  it("restores the selected generator and partial data entry across a seek and clears them on restart", () => {
    const song = parseSmf(
      encodeSmf({
        format: 0,
        division: 480,
        tracks: [
          {
            endTick: 480,
            events: [
              { tick: 10, type: "cc", channel: 0, controller: 99, value: 120 },
              { tick: 10, type: "cc", channel: 0, controller: 98, value: G.FineTune },
              { tick: 20, type: "cc", channel: 0, controller: 38, value: 37 },
              { tick: 30, type: "cc", channel: 0, controller: 6, value: 64 },
              { tick: 30, type: "noteOn", channel: 0, pitch: 60, velocity: 127 },
              { tick: 120, type: "noteOff", channel: 0, pitch: 60, velocity: 0 },
            ],
          },
        ],
      }),
    );
    const bank = parseSf2(
      makeSf2({
        samples: [{ pitchCorrection: 0 }],
        instrument: [
          {
            generators: [
              [G.SampleModes, 1],
              [G.SampleID, 0],
            ],
          },
        ],
      }),
    );
    const engine = new SynthEngine(48000);
    engine.registerSampleBank("0000.sf2", bank.sampleData);
    loadTimeline(
      engine,
      compileSongTimeline(song, new Map([["0000.sf2", bank]])),
      song.durationSeconds,
    );
    engine.seek(25 / 960);
    engine.play();
    engine.render(new Float32Array(512), new Float32Array(512));
    assert.equal(engine.voices[0].targetPitchCents, 37);
    engine.seek(0);
    assert.equal(engine.ports.channels[0].generatorOffsets, null);
    engine.controlChange(0, 6, 66);
    assert.equal(engine.ports.channels[0].generatorOffsets, null);
  });

  it("uses the FluidSynth scale for each realtime generator, including signed 14-bit endpoints", () => {
    const engine = new SynthEngine(48000);
    const groups = [
      [9, 13, 15, 16, 17, 29, 31, 32, 37, 39, 40, 48, 51, 52],
      [5, 6, 7, 8, 10, 11, 21, 23, 25, 26, 27, 28, 30, 33, 34, 35, 36, 38],
      [22, 24],
    ];
    for (const [index, ids] of groups.entries()) {
      for (const id of ids) {
        for (const value of [-8192, -1, 0, 1, 8191]) {
          nrpn(engine, id, value);
          assert.equal(
            engine.ports.channels[0].generatorOffsets?.[id],
            value * (1 << index),
            `generator ${id}, value ${value}`,
          );
        }
      }
    }
    for (const id of [0, 4, 12, 14, 18, 20, 41, 43, 44, 46, 47, 50, 53, 54, 56, 57, 58, 60, 99]) {
      nrpn(engine, id, 111);
      assert.equal(engine.ports.channels[0].generatorOffsets?.[id] ?? 0, 0);
    }
  });

  it("applies only on Data Entry MSB, keeps the target and never adds repeated values twice", () => {
    const { engine, on, render } = sample([[G.Pan, 50]]);
    const v = on();
    const cc = (id: number, value: number) => {
      engine.controlChange(0, id, value);
      render();
    };
    cc(99, 120);
    cc(98, G.Pan);
    cc(38, 60);
    assert.equal(v.targetPan, 0.05);
    cc(6, 64);
    assert.equal(v.targetPan, 0.11);
    cc(38, 100);
    assert.equal(v.targetPan, 0.11);
    cc(6, 64);
    cc(6, 64);
    assert.ok(Math.abs(v.targetPan - 0.15) < 1e-10);
    cc(38, 0);
    cc(6, 64);
    assert.equal(v.targetPan, 0.05);
    assert.equal(engine.ports.channels[0].generatorOffsets?.[0], 0);
  });

  it("drops unsupported extensions, invalid targets and unrelated RPN data", () => {
    const { engine, on, render } = sample();
    const v = on();
    const cc = (id: number, value: number) => engine.controlChange(0, id, value);
    nrpn(engine, G.Pan, 25);
    for (const prefix of [100, 101, 102]) {
      cc(98, prefix);
      cc(98, G.Pan);
      cc(38, 1);
      cc(6, 64);
      render();
      assert.equal(v.targetPan, 0.025);
      cc(98, G.Pan);
      cc(38, 25);
      cc(6, 64);
      render();
      assert.equal(v.targetPan, 0.025);
    }
    cc(98, 127);
    cc(6, 0);
    cc(99, 119);
    cc(98, G.Pan);
    cc(6, 0);
    cc(99, 120);
    cc(6, 10);
    cc(101, 0);
    cc(100, 2);
    cc(6, 66);
    render();
    assert.equal(v.targetPan, 0.025);
    assert.equal(v.targetPitchCents, 200);
    cc(98, G.Pan);
    cc(38, 10);
    cc(6, 64);
    render();
    assert.equal(v.targetPan, 0.01);
    assert.equal(v.targetPitchCents, 200);
  });

  it("combines channel offsets with note and CC modulation before clamping, including future notes", () => {
    const { engine, on, render, specs } = sample(
      [
        [G.InitialFilterFc, 13300],
        [G.InitialFilterQ, 40],
        [G.InitialAttenuation, 300],
      ],
      [mod(0, G.InitialFilterFc, 600), mod(0x94, G.InitialFilterFc, -400)],
      48000,
    );
    engine.controlChange(0, 7, 127);
    engine.controlChange(0, 20, 64);
    const first = on();
    assert.equal(first.filter.targetCents, 13500);
    nrpn(engine, G.InitialFilterFc, -400);
    nrpn(engine, G.InitialFilterQ, 60);
    nrpn(engine, G.InitialAttenuation, -120);
    nrpn(engine, G.FineTune, -37);
    nrpn(engine, G.CoarseTune, 12);
    nrpn(engine, G.ReverbEffectsSend, 500);
    nrpn(engine, G.ModLfoToVolume, -100);
    const second = on();
    engine.noteOn(1, 60, 127, specs());
    const other = engine.voices.at(-1);
    assertSampleVoice(other);
    render();
    for (const v of [first, second]) {
      assert.deepEqual(
        [
          v.filter.targetCents,
          v.filter.targetQDb,
          v.targetPitchCents,
          v.targetDynGain,
          v.effReverbSend,
          v.modLfoToVolumeCb,
        ],
        [12900, 10, 1163, 1, 0.5, -100],
      );
    }
    assert.deepEqual(
      [other.filter.targetCents, other.filter.targetQDb, other.targetPitchCents],
      [13500, 4, 0],
    );
    engine.controlChange(0, 121, 0);
    render();
    assert.deepEqual(
      [first.filter.targetCents, first.filter.targetQDb, first.targetPitchCents],
      [13500, 4, 0],
    );
    assert.equal(first.effReverbSend, 0);
  });

  it("changes envelopes and LFO rates on instruments without timing modulators", () => {
    const { engine, on, render } = sample(
      [
        [G.DelayVolEnv, -32768],
        [G.AttackVolEnv, 0],
        [G.HoldVolEnv, 0],
        [G.FreqModLfo, 0],
      ],
      [],
      48000,
    );
    const v = on(59);
    render(12000);
    assert.equal(v.volume.value, 0.2503325045108795);
    nrpn(engine, G.AttackVolEnv, 600);
    nrpn(engine, G.KeynumToVolEnvHold, -1200);
    nrpn(engine, G.FreqModLfo, 300);
    render(12000);
    assert.equal(v.volume.attack, 2);
    assert.equal(v.volume.hold, 0.5);
    assert.equal(v.volume.value, 0.3749176859855652);
    assert.equal(v.modLfo.freqHz, 16.351598739624023);
    nrpn(engine, G.AttackVolEnv, 0);
    render();
    assert.equal(v.volume.attack, 1);
    engine.controlChange(0, 121, 0);
    render();
    assert.equal(v.volume.hold, 1);
  });

  it("restores a sustained voice after silent NRPN sustain without affecting PSG voices", () => {
    const { engine, on, render } = sample();
    nrpn(engine, G.SustainVolEnv, 1000);
    nrpn(engine, G.Pan, -500);
    const voice = on();
    assert.equal(rms(render(1024).subarray(512)), 0);
    assert.ok(engine.voices.includes(voice));
    nrpn(engine, G.SustainVolEnv, 0);
    assert.ok(rms(render(1024).subarray(512)) > 0.01);
    engine.noteOn(0, 72, 127, [
      createPsgVoiceSpec({ waveform: "pulse50", pitch: 72, velocity: 127 }),
    ]);
    assert.equal(engine.voices.at(-1)!.targetPan, 0);
    assert.equal(voice.targetPan, -0.5);
  });
});
