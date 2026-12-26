import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseSf2, resolveVoiceParams, Sf2Generator as G, type Sf2Modulator } from "@/lib/sf2";
import { makeSf2, mod } from "@/lib/sf2/fixture";
import { SynthEngine } from "../../public/worklets/synth-processor.js";
import { createPsgVoiceSpec, toWorkletVoiceSpec } from "./timeline";
import { sample } from "./sample-fixture";

const timecents = (sec: number) => Math.round(1200 * Math.log2(sec));

function playSine(
  engine: SynthEngine,
  pitch: number,
  velocity: number,
  generators: [number, number][],
  modulators: Sf2Modulator[] = [],
) {
  const hz = 440 * 2 ** ((pitch - 69) / 12);
  const end = 4410;
  const pcm = Array.from({ length: end }, (_, i) =>
    Math.round(32767 * Math.sin((2 * Math.PI * hz * i) / 44100)),
  );
  const bank = parseSf2(
    makeSf2({
      instrument: [
        { generators: [...generators, [G.SampleModes, 1], [G.SampleID, 0]], modulators },
      ],
      samples: [{ originalPitch: pitch, pitchCorrection: 0, end, startLoop: 0, endLoop: end }],
      pcm: [...pcm, ...Array(46).fill(0)],
    }),
  );
  const [voice] = resolveVoiceParams(bank, bank.presets[0], pitch, velocity);
  engine.registerSampleBank("test", bank.sampleData);
  engine.noteOn(0, pitch, velocity, [toWorkletVoiceSpec("test", voice)]);
}

function measureRms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / buf.length);
}

describe("SynthEngine (AudioWorklet DSP core)", () => {
  it("renders non-zero bounded stereo PCM for SF2 sample playback", () => {
    const engine = new SynthEngine(44100, { maxVoices: 16 });
    playSine(engine, 69, 100, [
      [G.DelayVolEnv, -32768],
      [G.AttackVolEnv, timecents(0.002)],
      [G.HoldVolEnv, -32768],
      [G.DecayVolEnv, timecents(0.1)],
      [G.SustainVolEnv, 20],
      [G.ReleaseVolEnv, timecents(0.05)],
    ]);

    const left = new Float32Array(512);
    const right = new Float32Array(512);
    engine.render(left, right);

    assert.ok(measureRms(left) > 0.05, "left channel should produce audible signal");
    assert.ok(measureRms(right) > 0.05, "right channel should produce audible signal");
    for (let i = 0; i < left.length; i++) {
      assert.ok(Number.isFinite(left[i]) && Math.abs(left[i]) <= 1.0);
      assert.ok(Number.isFinite(right[i]) && Math.abs(right[i]) <= 1.0);
    }
  });

  it("renders PSG chiptune waveforms (pulse, triangle, noise)", () => {
    const engine = new SynthEngine(44100);
    for (const waveform of ["pulse50", "pulse25", "triangle", "noise"] as const) {
      engine.stopAllImmediate();
      engine.noteOn(0, 60, 110, [createPsgVoiceSpec({ waveform, pitch: 60, velocity: 110 })]);
      const left = new Float32Array(512);
      const right = new Float32Array(512);
      engine.render(left, right);
      assert.ok(measureRms(left) > 0.05, `PSG waveform "${waveform}" should render audible output`);
    }
  });

  it("enforces maxVoices polyphony limit via voice stealing", () => {
    const engine = new SynthEngine(44100, { maxVoices: 8 });
    for (let i = 0; i < 20; i++) {
      const pitch = 48 + i;
      engine.noteOn(0, pitch, 100, [
        createPsgVoiceSpec({ waveform: "pulse50", pitch, velocity: 100 }),
      ]);
    }
    assert.equal(engine.voices.length, 8);
  });

  it("releases previous same-key layers on retrigger and honors sustain and sostenuto", () => {
    for (const pedal of [0, 64, 66]) {
      const { engine, specs, render } = sample([[G.ReleaseVolEnv, -7200]], [], 48000);
      const layers = [...specs(), ...specs()];
      engine.noteOn(0, 60, 127, layers, 1);
      render(4800);
      if (pedal) engine.controlChange(0, pedal, 127);
      engine.noteOn(0, 60, 127, layers, 2);
      render(4800);
      assert.deepEqual(
        engine.voices.map((v) => v.noteId),
        pedal ? [1, 1, 2, 2] : [2, 2],
      );
      if (pedal) engine.controlChange(0, pedal, 0);
      render(4800);
      assert.deepEqual(
        engine.voices.map((v) => v.noteId),
        [2, 2],
      );
      engine.noteOff(0, 60, 1);
      assert.ok(engine.voices.every((v) => !v.released));
    }
  });

  it("releases repeated live keys independently of the song and silent retriggers", () => {
    const { engine, specs, render } = sample([[G.ReleaseVolEnv, -7200]]);
    engine.noteOn(0, 60, 127, specs(), 1);
    engine.noteOn(0, 60, 127, specs());
    render(4410);
    engine.noteOn(0, 60, 127, specs());
    render(4410);
    assert.deepEqual(
      engine.voices.map((v) => v.noteId),
      [1, undefined],
    );
    engine.noteOn(0, 60, 127, [], 2);
    render(4410);
    assert.deepEqual(
      engine.voices.map((v) => v.noteId),
      [undefined],
    );
  });

  it("applies the SF2 exclusive class once and honors the minimum note length even with sustain", () => {
    const { engine, specs, render } = sample(
      [
        [G.ExclusiveClass, 1],
        [G.ReleaseVolEnv, -7200],
      ],
      [mod(0, G.ReleaseVolEnv, 1200)],
      48000,
    );
    engine.controlChange(9, 64, 127);
    const hit = (pitch: number) => engine.noteOn(9, pitch, 127, specs(pitch));
    hit(46);
    render(64);
    hit(42);
    const first = engine.voices[0];
    assert.equal(first.releasePending, true);
    assert.equal(first.sustained, false);
    assert.equal(first.volume.release, 2 ** (-800 / 1200));
    render(448);
    assert.equal(first.released, true);
    assert.equal(engine.voices[1].released, false);
    render(4800);
    const level = first.volume.value;
    hit(44);
    render(64);
    assert.ok(first.volume.value < level);
    render(33000);
    assert.equal(engine.voices[0].midiPitch, 44);
    assert.equal(engine.voices.length, 1);
  });

  it("holds notes during sustain pedal (CC64) and releases when pedal lifts", () => {
    const engine = new SynthEngine(44100);
    engine.controlChange(0, 64, 127);
    engine.noteOn(0, 60, 100, [
      createPsgVoiceSpec({ waveform: "pulse50", pitch: 60, velocity: 100, release: 0.01 }),
    ]);
    engine.noteOff(0, 60);

    assert.equal(engine.voices.length, 1);
    assert.equal(engine.voices[0].sustained, true);
    assert.equal(engine.voices[0].released, false);

    // Pedal up -> enters release and fades out
    engine.controlChange(0, 64, 0);
    assert.equal(engine.voices[0].released, true);

    const left = new Float32Array(1024);
    const right = new Float32Array(1024);
    engine.render(left, right);
    assert.equal(engine.voices.length, 0);
  });

  it("plays timeline events accurately and honors seek, loop, and channel mute", () => {
    const engine = new SynthEngine(44100);
    const noteSpec = [createPsgVoiceSpec({ waveform: "pulse50", pitch: 60, velocity: 100 })];

    engine.loadTimeline(
      [
        { time: 0.0, type: "noteOn", channel: 0, pitch: 60, velocity: 100, voices: noteSpec },
        { time: 0.05, type: "noteOff", channel: 0, pitch: 60 },
      ],
      0.1,
    );
    engine.setLoop(true);
    engine.play();

    const left = new Float32Array(1024);
    const right = new Float32Array(1024);
    engine.render(left, right);
    assert.ok(measureRms(left) > 0.05);
    assert.equal(engine.playing, true);

    // Render past 0.1s duration -> loops cleanly back near start
    for (let i = 0; i < 6; i++) {
      engine.render(left, right);
    }
    assert.equal(engine.playing, true);
    assert.ok(engine.currentTime < 0.1);

    // Mute channel 0 -> silence (allow reverb tail to decay after kill)
    engine.setChannelMuted(0, true);
    engine.mixer.reverb.clear();
    engine.render(left, right);
    engine.render(left, right);
    assert.ok(measureRms(left) < 1e-3);
  });

  it("transitions smoothly from mid-attack into FluidSynth logarithmic release without clipping", () => {
    const engine = new SynthEngine(44100);
    engine.controlChange(0, 91, 0); // dry only
    playSine(engine, 69, 110, [
      [G.DelayVolEnv, -32768],
      [G.AttackVolEnv, timecents(0.2)],
      [G.DecayVolEnv, timecents(0.2)],
      [G.SustainVolEnv, 200],
      [G.ReleaseVolEnv, timecents(0.1)],
    ]);

    const left = new Float32Array(2048);
    const right = new Float32Array(2048);
    engine.render(left, right); // ~46ms into 200ms attack
    const ampBeforeRelease = engine.voices[0].volAmp;
    assert.ok(ampBeforeRelease > 0.1 && ampBeforeRelease < 0.5);

    engine.noteOff(0, 69);
    const leftAfter = new Float32Array(256);
    const rightAfter = new Float32Array(256);
    engine.render(leftAfter, rightAfter);
    const ampAfterRelease = engine.voices[0]?.volAmp ?? 0;

    // 音量がアタック途中から跳ね上がらず滑らかに減衰していること
    assert.ok(ampAfterRelease <= ampBeforeRelease + 0.05);
    for (let i = 0; i < leftAfter.length; i++) {
      assert.ok(Number.isFinite(leftAfter[i]) && Math.abs(leftAfter[i]) <= 1.0);
    }
  });

  it("applies ModEnv dynamic lowpass filter, Freeverb reverb tail, and stereo chorus", () => {
    const engine = new SynthEngine(44100);
    engine.controlChange(0, 91, 127); // max reverb send
    engine.controlChange(0, 93, 127); // max chorus send
    playSine(engine, 81, 120, [
      [G.ReverbEffectsSend, 500],
      [G.ChorusEffectsSend, 500],
      [G.AttackVolEnv, timecents(0.002)],
      [G.ReleaseVolEnv, timecents(0.01)],
      [G.InitialFilterFc, 6000],
      [G.InitialFilterQ, 40],
      [G.AttackModEnv, timecents(0.01)],
      [G.DecayModEnv, timecents(0.1)],
      [G.SustainModEnv, 800],
      [G.ModEnvToFilterFc, 3600],
      [G.FreqModLfo, Math.round(6900 + 1200 * Math.log2(6 / 440))],
      [G.ModLfoToVolume, 20],
    ]);

    const left = new Float32Array(2048);
    const right = new Float32Array(2048);
    engine.render(left, right);
    assert.ok(measureRms(left) > 0.02);

    // Note off and let dry voice finish; Freeverb tail should remain audible and stereo
    engine.noteOff(0, 81);
    for (let i = 0; i < 4; i++) {
      engine.render(left, right);
    }
    assert.equal(engine.voices.length, 0);
    assert.ok(measureRms(left) > 0.0005, "reverb tail should still resonate after dry voice ends");
    assert.ok(measureRms(right) > 0.0005);
  });

  it("holds only pre-existing notes under Sostenuto pedal (CC66)", () => {
    const engine = new SynthEngine(44100);
    engine.noteOn(0, 60, 100, [
      createPsgVoiceSpec({ waveform: "pulse50", pitch: 60, velocity: 100, release: 0.01 }),
    ]);
    engine.controlChange(0, 66, 127); // sostenuto down -> captures C4
    engine.noteOn(0, 64, 100, [
      createPsgVoiceSpec({ waveform: "pulse50", pitch: 64, velocity: 100, release: 0.01 }),
    ]);

    engine.noteOff(0, 60);
    engine.noteOff(0, 64);

    const left = new Float32Array(1024);
    const right = new Float32Array(1024);
    engine.render(left, right);

    // E4 (64) finished releasing, while C4 (60) is still held by Sostenuto
    assert.equal(engine.voices.length, 1);
    assert.equal(engine.voices[0].midiPitch, 60);

    engine.controlChange(0, 66, 0); // sostenuto up -> releases C4
    engine.render(left, right);
    assert.equal(engine.voices.length, 0);
  });

  it("evaluates custom SF2 dynamic CC modulators and respects disabled default modulators", () => {
    const engine = new SynthEngine(44100);
    engine.controlChange(0, 7, 0);
    engine.controlChange(0, 20, 0);
    playSine(
      engine,
      69,
      100,
      [[G.InitialFilterFc, 10000]],
      [mod(0x587, G.InitialAttenuation, 0), mod(0x94, G.InitialFilterFc, -4800)],
    );

    const left = new Float32Array(512);
    const right = new Float32Array(512);
    engine.render(left, right);

    // CC7 モジュレーターが外れているので CC7=0 でも発音される
    const openRms = measureRms(left);
    assert.ok(openRms > 0.05, `expected audible output with disabled CC7, got ${openRms}`);

    // CC20の最大値は127/128なのでカットオフの変化は−4762.5セント。
    engine.controlChange(0, 20, 127);
    engine.render(left, right); // 過渡応答を通過させる
    engine.render(left, right);
    const filteredRms = measureRms(left);
    assert.equal(engine.voices[0].dynFilterFcCents, -4762.5);
    assert.equal(engine.voices[0].filter.targetCents, 5237.5);
    assert.ok(
      filteredRms < openRms * 0.3,
      `expected LPF attenuation (${filteredRms} vs ${openRms})`,
    );
  });

  it("advances FluidSynth triangle LFO linearly between -1 and +1", () => {
    const engine = new SynthEngine(44100);
    engine.noteOn(0, 60, 100, [
      {
        ...createPsgVoiceSpec({ waveform: "pulse50", pitch: 60, velocity: 100 }),
        vibLfoDelay: 0,
        vibLfoFreqHz: 10, // 周期 0.1s、0.025s でピーク +1 に到達
        vibLfoToPitchCents: 50,
      },
    ]);

    const left = new Float32Array(64);
    const right = new Float32Array(64);
    const samples: number[] = [];
    for (let i = 0; i < 80; i++) {
      engine.render(left, right);
      samples.push(engine.voices[0].vibLfo.val);
    }

    const maxVal = Math.max(...samples);
    const minVal = Math.min(...samples);
    assert.ok(maxVal > 0.9 && maxVal <= 1.0, `expected triangle peak near +1, got ${maxVal}`);
    assert.ok(minVal < -0.9 && minVal >= -1.0, `expected triangle trough near -1, got ${minVal}`);
    // 立ち上がり区間 (先頭数ブロック) が等差増加 (三角波) であること
    const d1 = samples[1] - samples[0];
    const d2 = samples[2] - samples[1];
    assert.ok(Math.abs(d1 - d2) < 1e-6, `triangle LFO slope should be linear (${d1} vs ${d2})`);
  });

  it("uses the same CC65 and CC5 glide for PSG voices", () => {
    const engine = new SynthEngine(44100);
    engine.controlChange(0, 65, 127); // Portamento On
    engine.controlChange(0, 5, 64);

    engine.noteOn(0, 60, 100, [
      createPsgVoiceSpec({ waveform: "pulse50", pitch: 60, velocity: 100 }),
    ]);
    // 2音目: 60 -> 72 (+1200 cents) なので開始時は -1200 cents からのグライド
    engine.noteOn(0, 72, 100, [
      createPsgVoiceSpec({ waveform: "pulse50", pitch: 72, velocity: 100 }),
    ]);

    const secondVoice = engine.voices[1];
    assert.equal(secondVoice.portaCents, -1200);

    const left = new Float32Array(2048);
    const right = new Float32Array(2048);
    engine.render(left, right); // ~46ms 経過
    assert.ok(secondVoice.portaCents > -1200 && secondVoice.portaCents < -100);

    // 十分時間が経てば 0 cents に収束する
    for (let i = 0; i < 20; i++) {
      engine.render(left, right);
    }
    assert.equal(secondVoice.portaCents, 0);
  });
});
