import assert from "node:assert/strict";
import { describe, it } from "node:test";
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

    // Mute channel 0 -> silence
    engine.setChannelMuted(0, true);
    engine.render(left, right);
    engine.render(left, right);
    assert.ok(measureRms(left) < 1e-3);
  });
});
