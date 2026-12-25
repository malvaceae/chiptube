import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SF2_MOD_FLAG_CC,
  SF2_MOD_TRANSFORM_LINEAR,
  SF2_MOD_TYPE_LINEAR,
  Sf2GeneralController,
  Sf2Generator,
} from "@/lib/sf2";
import { SynthEngine } from "../../public/worklets/synth-processor.js";
import { createPsgVoiceSpec } from "./timeline";

function makeSineSample(length = 4410, freqHz = 440, sampleRate = 44100): Float32Array {
  const data = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    data[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return data;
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
    const sample = makeSineSample(4410, 440, 44100);
    engine.registerSampleBank("0000.sf2", sample);

    engine.noteOn(0, 69, 100, [
      {
        source: "sample",
        bankKey: "0000.sf2",
        sampleRate: 44100,
        start: 0,
        end: sample.length,
        loopStart: 0,
        loopEnd: sample.length,
        sampleMode: "loop-continuous",
        keynum: 69,
        velocity: 100,
        rootKey: 69,
        scaleTuning: 100,
        coarseTune: 0,
        fineTuneCents: 0,
        initialAttenuationCb: 0,
        pan: 0,
        volEnvDelay: 0,
        volEnvAttack: 0.002,
        volEnvHold: 0,
        volEnvDecay: 0.1,
        volEnvSustainGain: 0.8,
        volEnvRelease: 0.05,
        initialFilterFcCents: 13500,
        initialFilterQDb: 0,
        vibLfoDelay: 0,
        vibLfoFreqHz: 5,
        vibLfoToPitchCents: 0,
        exclusiveClass: 0,
      },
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

  it("chokes existing voices sharing the same exclusiveClass on the same channel", () => {
    const engine = new SynthEngine(44100);
    const hihatSpec = (pitch: number) => ({
      ...createPsgVoiceSpec({ waveform: "noise", pitch, velocity: 100, release: 0.5 }),
      exclusiveClass: 1,
    });

    engine.noteOn(9, 46, 100, [hihatSpec(46)]);
    assert.equal(engine.voices.length, 1);
    assert.equal(engine.voices[0].released, false);

    // Closed Hi-Hat (42) triggers same exclusiveClass=1 -> Open Hi-Hat (46) enters fast kill release
    engine.noteOn(9, 42, 100, [hihatSpec(42)]);
    assert.equal(engine.voices.length, 2);
    assert.equal(engine.voices[0].released, true);
    assert.equal(engine.voices[1].released, false);

    // After 10ms (441 samples), choked voice should be completely gone
    const left = new Float32Array(512);
    const right = new Float32Array(512);
    engine.render(left, right);
    assert.equal(engine.voices.length, 1);
    assert.equal(engine.voices[0].midiPitch, 42);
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
    engine.reverb.clear();
    engine.render(left, right);
    engine.render(left, right);
    assert.ok(measureRms(left) < 1e-3);
  });

  it("transitions smoothly from mid-attack into FluidSynth logarithmic release without clipping", () => {
    const engine = new SynthEngine(44100);
    engine.controlChange(0, 91, 0); // dry only
    const sample = makeSineSample(4410, 440, 44100);
    engine.registerSampleBank("0000.sf2", sample);

    engine.noteOn(0, 69, 110, [
      {
        source: "sample",
        bankKey: "0000.sf2",
        sampleRate: 44100,
        start: 0,
        end: sample.length,
        loopStart: 0,
        loopEnd: sample.length,
        sampleMode: "loop-continuous",
        keynum: 69,
        velocity: 110,
        rootKey: 69,
        volEnvAttack: 0.2,
        volEnvDecay: 0.2,
        volEnvSustainLevel: 0.8,
        volEnvRelease: 0.1,
        exclusiveClass: 0,
      },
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
    const sample = makeSineSample(4410, 880, 44100);
    engine.registerSampleBank("0000.sf2", sample);

    engine.noteOn(0, 81, 120, [
      {
        source: "sample",
        bankKey: "0000.sf2",
        sampleRate: 44100,
        start: 0,
        end: sample.length,
        loopStart: 0,
        loopEnd: sample.length,
        sampleMode: "loop-continuous",
        keynum: 81,
        velocity: 120,
        rootKey: 81,
        reverbSend: 0.5,
        chorusSend: 0.5,
        volEnvAttack: 0.002,
        volEnvRelease: 0.01,
        initialFilterFcCents: 6000,
        initialFilterQDb: 4,
        modEnvAttack: 0.01,
        modEnvDecay: 0.1,
        modEnvSustain: 0.2,
        modEnvToFilterFcCents: 3600,
        modLfoFreqHz: 6,
        modLfoToVolumeCb: 20,
        exclusiveClass: 0,
      },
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
    const sample = makeSineSample(4410, 440, 44100);
    engine.registerSampleBank("0000.sf2", sample);

    // 既定の CC7 を外し、CC20 -> InitialFilterFc (-4800 cents) のみを有効にする
    engine.controlChange(0, 7, 0); // 既定なら無音になるはず
    engine.controlChange(0, 20, 0); // 最初はフィルタ全開 (10000 cents ≈ 2637 Hz)

    engine.noteOn(0, 69, 100, [
      {
        source: "sample",
        bankKey: "0000.sf2",
        sampleRate: 44100,
        start: 0,
        end: sample.length,
        loopStart: 0,
        loopEnd: sample.length,
        sampleMode: "loop-continuous",
        keynum: 69,
        velocity: 100,
        rootKey: 69,
        initialFilterFcCents: 10000,
        dynamicModulators: [
          {
            srcOper: 20 | SF2_MOD_FLAG_CC | SF2_MOD_TYPE_LINEAR,
            destOper: Sf2Generator.InitialFilterFc,
            amount: -4800,
            amtSrcOper: Sf2GeneralController.NoController,
            transOper: SF2_MOD_TRANSFORM_LINEAR,
          },
        ],
        exclusiveClass: 0,
      },
    ]);

    const left = new Float32Array(512);
    const right = new Float32Array(512);
    engine.render(left, right);

    // CC7 モジュレーターが外れているので CC7=0 でも発音される
    const openRms = measureRms(left);
    assert.ok(openRms > 0.05, `expected audible output with disabled CC7, got ${openRms}`);

    // CC20=127 でフィルタカットオフが -4800 cents (≈ 165 Hz) へ下がり、440 Hz サイン波が減衰する
    engine.controlChange(0, 20, 127);
    engine.render(left, right); // 過渡応答を通過させる
    engine.render(left, right);
    const filteredRms = measureRms(left);
    assert.ok(Math.abs(engine.voices[0].dynFilterFcCents - -4800) < 1e-3);
    assert.ok(Math.abs(engine.voices[0].lastFilterFcCents - 5200) < 10);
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

  it("glides pitch smoothly when Portamento (CC65/CC5/CC84) is enabled", () => {
    const engine = new SynthEngine(44100);
    engine.controlChange(0, 65, 127); // Portamento On
    engine.controlChange(0, 5, 64); // Portamento Time (~90ms)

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
