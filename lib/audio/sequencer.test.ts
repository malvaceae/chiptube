import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Sf2Generator as G } from "@/lib/sf2";
import { SynthEngine } from "../../public/worklets/synth-engine.js";
import type { TimelineEvent } from "./protocol";
import { rms, sample } from "./sample-fixture";
import { createPsgVoiceSpec } from "./timeline";
import { loadTimeline } from "./timeline-fixture";

const rate = 48000;

function on(
  time = 0,
  pitch = 60,
  noteId = 1,
  channel = 0,
): Extract<TimelineEvent, { type: "noteOn" }> {
  const velocity = 100;
  const voices = [createPsgVoiceSpec({ waveform: "triangle", pitch, velocity })];
  return { type: "noteOn", time, channel, noteId, pitch, velocity, voices, isDrum: false };
}

function off(time: number, pitch = 60, noteId = 1, channel = 0): TimelineEvent {
  return { type: "noteOff", time, channel, noteId, pitch };
}

function cc(time: number, controller: number, value: number, channel = 0): TimelineEvent {
  return { type: "cc", time, channel, controller, value };
}

function render(engine: SynthEngine, frames: number) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  engine.render(left, right);
  return { left, right };
}

describe("MIDI sequencer clock", () => {
  it("keeps event order, tempo changes and loop boundaries independent of render buffer size", () => {
    function play(size: number) {
      const engine = new SynthEngine(rate);
      loadTimeline(
        engine,
        [
          on(),
          cc(126.25 / rate, 10, 0),
          cc(127 / rate, 10, 64),
          cc(127 / rate, 10, 127),
          off(0.004),
          on(0.006, 67, 2),
          off(0.009, 67, 2),
        ],
        501.37 / rate,
      );
      engine.setLoop(true);
      engine.play();
      const left = new Float32Array(5000);
      const right = new Float32Array(5000);
      let pos = 0;
      for (const [end, speed] of [
        [127, 1],
        [833, 1.75],
        [4111, 0.77],
        [5000, 2],
      ]) {
        engine.setTempoScale(speed);
        while (pos < end) {
          const next = Math.min(pos + size, end);
          engine.render(left.subarray(pos, next), right.subarray(pos, next));
          pos = next;
        }
        if (end === 127) assert.equal(engine.ports.channels[0].cc[10], 64);
      }
      return { left, right, time: engine.currentTime };
    }
    const expected = play(1);
    assert.ok(expected.right.some((v) => v !== 0));
    for (const size of [47, 128, 4096]) assert.deepEqual(play(size), expected);
  });

  it("ignores a non-finite seek without stopping the song or losing its clock", () => {
    const engine = new SynthEngine(rate);
    loadTimeline(engine, [on(), off(1)], 2);
    engine.play();
    render(engine, 12000);
    for (const t of [NaN, Infinity, -Infinity]) {
      engine.seek(t);
      assert.equal(engine.currentTime, 0.25);
      assert.equal(engine.voices.length, 1);
    }
    render(engine, 12000);
    assert.equal(engine.currentTime, 0.5);
  });
});

describe("pause and resume", () => {
  it("freezes the envelopes, phase, pedals and effect tails across live input", () => {
    function play(pause: boolean) {
      const { engine, specs, on: live } = sample([], [], rate);
      loadTimeline(
        engine,
        [
          cc(0, 91, 100),
          cc(0, 93, 100),
          { ...on(), voices: specs() },
          cc(0.04, 66, 127),
          off(0.05),
          on(0.06, 67, 2, 17),
          cc(0.08, 84, 55),
          on(0.11, 64, 3),
          cc(0.12, 66, 0),
          off(0.16, 64, 3),
          off(0.17, 67, 2, 17),
        ],
        0.4,
      );
      engine.play();
      render(engine, 4501);
      if (pause) {
        engine.pause();
        engine.pause();
        assert.equal(engine.voices.length, 0);
        assert.equal(rms(render(engine, 3123).left), 0);
        live(72);
        assert.ok(rms(render(engine, 2011).left) > 0);
        engine.noteOff(0, 72);
        render(engine, rate);
        assert.equal(engine.currentTime, 4501 / rate);
        assert.equal(engine.ports.channels[0].portamentoFromKey, 55);
        engine.play();
      }
      assert.equal(engine.voices.length, 2);
      assert.ok(engine.voices[0].sostenuto && engine.voices[0].sustained);
      const output = render(engine, 13000);
      assert.ok(rms(output.left) > 0);
      return output;
    }
    const uninterrupted = play(false);
    const resumed = play(true);
    assert.deepEqual(resumed, uninterrupted);
  });

  it("keeps a pending minimum-length release on the song clock", () => {
    const engine = new SynthEngine(rate);
    loadTimeline(engine, [on(), off(1 / rate)], 1);
    engine.play();
    render(engine, 67);
    engine.pause();
    render(engine, 5500);
    engine.play();
    render(engine, 173);
    assert.equal(engine.voices[0].released, false);
    render(engine, 1);
    assert.equal(engine.voices[0].released, true);
  });

  it("accepts live keys held across resume within the voice limit", () => {
    const engine = new SynthEngine(rate, { maxVoices: 8 });
    loadTimeline(
      engine,
      Array.from({ length: 8 }, (_, i) => on(0, 60 + i, i + 1)),
      1,
    );
    engine.play();
    render(engine, 4800);
    engine.pause();
    engine.noteOn(0, 72, 100, on(0, 72).voices);
    render(engine, 34);
    engine.play();
    assert.equal(engine.voices.length, 8);
    const live = engine.voices.find((v) => v.noteId === undefined);
    assert.ok(live && !live.released);
    engine.noteOff(0, 72);
    render(engine, 4800);
    assert.equal(engine.voices.length, 7);
  });

  it("keeps muted keys, old live notes and discarded songs silent on resume", () => {
    for (const action of ["mute", "panic", "replace"]) {
      const { engine, on: live } = sample([], [], rate);
      loadTimeline(engine, [on(), on(0, 67, 2, 17)], 1);
      engine.play();
      live(70);
      render(engine, 768);
      engine.pause();
      if (action === "mute") {
        engine.setChannelMuted(0, true);
        engine.setChannelMuted(0, false);
      } else if (action === "panic") {
        engine.stopAllImmediate();
        engine.resetControllers();
      } else loadTimeline(engine, [], 1);
      engine.play();
      render(engine, 1024);
      assert.deepEqual(
        engine.voices.map((v) => v.noteId),
        action === "mute" ? [2] : [],
        action,
      );
    }
  });
});

describe("indexed MIDI history", () => {
  it("matches a full replay on both sides of events across ports, RPN, pedals and channel modes", () => {
    const events: TimelineEvent[] = [];
    for (let i = 0; i < 500; i++) {
      const time = i / 20;
      const channel = [0, 17, 32, 49][i % 4];
      const pitch = 48 + (i % 19);
      if (i === 0) events.push(cc(time, 126, 1, 32), cc(time, 68, 127, 17));
      if (i === 125) events.push(cc(time, 124, 0, 48));
      if (i === 230) events.push({ type: "systemReset", time, port: 3, mode: "gm2" });
      if (i % 17 === 0) events.push(cc(time, 84, 69, channel));
      if (i % 23 === 0) events.push(cc(time, 121, 0, channel));
      if (i % 9 === 0)
        events.push(
          cc(time, 101, 0, channel),
          cc(time, 100, 0, channel),
          cc(time, 6, i % 10, channel),
        );
      events.push(
        cc(time, 65, i % 128, channel),
        cc(time, 64, i % 128, channel),
        cc(time, 7, i % 120, channel),
        { type: "pitchBend", time, channel, value: i },
        { type: "polyPressure", time, channel, pitch, value: i % 128 },
        { ...on(time, pitch, i, channel), voices: [] },
      );
      if (i >= 8) events.push(off(time, 48 + ((i - 8) % 19), i - 8, channel));
    }
    const reference = new SynthEngine(rate);
    const indexed = new SynthEngine(rate);
    loadTimeline(indexed, events, 26);
    const states = (engine: SynthEngine) =>
      [0, 17, 32, 49].map((ch) => ({
        ...engine.ports.channels[ch],
        revision: 0,
      }));
    let cursor = 0;
    for (const t of [0, 0.001, 4, 6.25, 6.251, 11.5, 12, 24.999]) {
      while (cursor < events.length && events[cursor].time < t) {
        reference.dispatchTimelineEvent(events[cursor++]);
      }
      indexed.seek(t);
      assert.equal(indexed.sequencer.cursor, cursor);
      assert.deepEqual(states(indexed), states(reference));
    }
    indexed.seek(6.25);
    assert.equal(indexed.sequencer.reader.times[indexed.sequencer.cursor], 6.25);
    const empty = new SynthEngine(rate);
    empty.seek(1);
    assert.equal(empty.currentTime, 0);
  });
});

describe("notes at the seek position", () => {
  it("restores held and pedalled keys at the elapsed phase on playing and paused seeks", () => {
    function play(action: "play" | "seek" | "paused") {
      const engine = new SynthEngine(rate);
      const dry = (time: number, pitch: number, id: number) => {
        const note = on(time, pitch, id);
        note.voices[0].reverbSend = 0;
        return note;
      };
      loadTimeline(
        engine,
        [
          dry(0.032, 60, 1),
          cc(0.05, 66, 127),
          off(0.052),
          dry(0.07, 67, 2),
          cc(0.09, 64, 127),
          off(0.1, 67, 2),
          dry(0.12, 72, 3),
          { time: 0.2, type: "pitchBend", channel: 0, value: 2048 },
          cc(0.42, 64, 0),
          off(0.44, 72, 3),
          cc(0.48, 66, 0),
        ],
        1,
      );
      engine.setTempoScale(1.5);
      if (action === "paused") {
        engine.seek(0.375);
        assert.equal(rms(render(engine, 2079).left), 0);
      }
      engine.play();
      if (action === "play") render(engine, 12000);
      if (action === "seek") engine.seek(0.375);
      assert.equal(engine.currentTime, 0.375);
      assert.deepEqual(
        engine.voices.map((v) => [v.noteId, v.sustained, v.sostenuto]),
        [
          [1, true, true],
          [2, true, false],
          [3, false, false],
        ],
      );
      const output = render(engine, 6400);
      assert.equal(engine.voices.length, 0);
      return output.left;
    }
    const expected = play("play");
    for (const action of ["seek", "paused"] as const) {
      const actual = play(action);
      assert.ok(rms(actual) > 0.001);
      for (let i = 0; i < actual.length; i++)
        assert.ok(Math.abs(actual[i] - expected[i]) < 1e-5, `frame ${i}`);
    }
  });

  it("does not replay a sample that already ended or process a boundary note twice", () => {
    const { engine, specs } = sample([], [], rate);
    const short = specs().map((v) => ({ ...v, sampleMode: "no-loop" as const }));
    loadTimeline(
      engine,
      [{ ...on(), voices: short }, on(0.125, 65, 2), on(0.4, 67, 3), off(0.45, 65, 2)],
      1,
    );
    engine.play();
    engine.seek(0.4);
    assert.deepEqual(
      engine.voices.map((v) => v.noteId),
      [2],
    );
    render(engine, 1);
    assert.deepEqual(
      engine.voices.map((v) => v.noteId),
      [2, 3],
    );
    engine.seek(0.05);
    assert.equal(engine.voices.length, 0);
  });

  it("keeps the SF2 release envelope and sample loop while rebuilding the filter history", () => {
    const { engine, specs } = sample(
      [
        [G.ReleaseVolEnv, 0],
        [G.InitialFilterFc, 6000],
        [G.InitialFilterQ, 30],
      ],
      [],
      rate,
    );
    const voices = specs().map((v) => ({ ...v, reverbSend: 0, chorusSend: 0 }));
    loadTimeline(engine, [{ ...on(), voices }, cc(0.1, 1, 84), off(0.25)], 2);
    engine.play();
    render(engine, 18000);
    const expected = engine.voices[0];
    const pos = expected.pos,
      phase = expected.phase,
      gain = expected.gain;
    assert.ok(expected.hasLooped && expected.released);
    const pcm = render(engine, 1024).left;
    assert.ok(rms(pcm) > 0.00001);
    engine.seek(0.375);
    const voice = engine.voices[0];
    assert.ok(voice.released && voice.hasLooped);
    assert.equal(voice.pos, pos);
    assert.ok(Math.abs(voice.phase - phase) < 1e-7);
    assert.ok(Math.abs(voice.gain - gain) < 1e-7);
    const resumed = render(engine, 1024).left;
    assert.ok(resumed.every((v, i) => Math.abs(v - pcm[i]) < 1e-5));
    engine.seek(1.5);
    assert.equal(engine.voices.length, 0);
  });

  it("advances a long modulated release within one seek slice and preserves the envelope and filter", () => {
    const { engine, specs } = sample(
      [
        [G.ReleaseVolEnv, 2400],
        [G.ReleaseModEnv, 2400],
        [G.ModEnvToFilterFc, 1000],
        [G.ModEnvToPitch, 30],
        [G.VibLfoToPitch, 16],
        [G.InitialFilterFc, 8400],
        [G.ModLfoToVolume, 42],
      ],
      [],
      rate,
    );
    const voices = specs().map((v) => ({ ...v, reverbSend: 0, chorusSend: 0 }));
    const frames = 81619;
    loadTimeline(
      engine,
      [
        { ...on(), voices },
        off(0.02),
        cc(0.53, 7, 82),
        { type: "pitchBend", time: 1.15, channel: 0, value: -1177 },
      ],
      6,
    );
    engine.play();
    render(engine, frames);
    const capture = () => {
      const v = engine.voices[0];
      assert.ok(v.released);
      return [
        v.pos,
        v.phase,
        v.volume.value,
        v.volume.ticks,
        v.modulation.value,
        v.modLfo.val,
        v.vibLfo.val,
        v.targetGain,
      ];
    };
    const expected = capture();
    const reference = render(engine, 1024).left;
    const job = engine.beginSeek(frames / rate, 2048);
    assert.ok(job?.next().done);
    assert.deepEqual(capture(), expected);
    const resumed = render(engine, 1024).left;
    assert.ok(rms(reference) > 1e-6);
    assert.ok(resumed.every((v, i) => Math.abs(v - reference[i]) < 1e-6));
    engine.seek(4.5);
    assert.equal(engine.voices.length, 0);
  });

  it("restores mono legato sample position and returns to a held note, except on a muted channel", () => {
    const { engine, specs } = sample([], [], rate);
    const first = { ...on(), voices: specs() };
    const second = { ...on(0.05, 64, 2), voices: specs(64) };
    loadTimeline(engine, [cc(0, 68, 127), first, second, off(0.1, 64, 2), off(1.2)], 2);
    engine.play();
    render(engine, rate);
    const { pos, phase } = engine.voices[0];
    engine.seek(1);
    assert.equal(engine.voices.length, 1);
    assert.equal(engine.voices[0].noteId, 1);
    assert.equal(engine.voices[0].pos, pos);
    assert.ok(Math.abs(engine.voices[0].phase - phase) < 1e-7);
    engine.setChannelMuted(0, true);
    engine.seek(0.075);
    engine.setChannelMuted(0, false);
    render(engine, 8000);
    assert.equal(engine.voices.length, 0);
  });

  it("ages vibrato and noise without resetting their phase or restarting an attack on a long seek", () => {
    const note = on();
    note.voices = [
      { ...createPsgVoiceSpec({ waveform: "noise", pitch: 60, velocity: 100 }), reverbSend: 0 },
    ];
    const engine = new SynthEngine(rate);
    loadTimeline(engine, [cc(0, 1, 104), note], 600);
    engine.play();
    render(engine, rate * 3);
    const expected = render(engine, 1024).left;
    engine.seek(3);
    assert.deepEqual(render(engine, 1024).left, expected);
    engine.seek(300);
    assert.equal(engine.voices[0].volume.stage, "sustain");
    assert.equal(engine.pool.frame - engine.voices[0].startFrame, rate * 300);
    assert.ok(rms(render(engine, 256).left) > 0.001);
  });
});

describe("transport boundaries", () => {
  it("plays the first tick again after a zero-duration song ends or is sought", () => {
    const engine = new SynthEngine(rate);
    loadTimeline(engine, [on(), off(0)], 0);
    engine.setLoop(true);
    for (const action of ["initial", "replay", "seek"]) {
      if (action === "seek") engine.seek(0);
      engine.play();
      assert.ok(engine.ended);
      assert.ok(rms(render(engine, 480).left) > 0.001, action);
      render(engine, 4800);
      assert.equal(engine.voices.length, 0);
    }
  });

  it("begins the next loop on the first sample when seeking exactly to the end", () => {
    const engine = new SynthEngine(rate);
    loadTimeline(engine, [on(), off(1)], 1);
    engine.setLoop(true);
    engine.play();
    engine.seek(1);
    render(engine, 1);
    assert.equal(engine.currentTime, 1 / rate);
    assert.equal(engine.voices.length, 2);
    assert.ok(engine.voices[0].released);
    assert.equal(engine.voices[1].startFrame, 0);
  });

  it("counts restored frames toward the minimum loop period, including a seek to the very end", () => {
    for (const [length, offset, speed] of [
      [24, 12, 1],
      [24, 24, 1],
      [63, 63, 2],
      [7, 3, 0.5],
    ]) {
      const engine = new SynthEngine(rate);
      const duration = (length * speed) / rate;
      loadTimeline(engine, [on(), off(duration)], duration);
      engine.setTempoScale(speed);
      engine.setLoop(true);
      engine.seek((offset * speed) / rate);
      engine.play();
      render(engine, 64 - offset);
      assert.deepEqual(
        engine.voices.map((v) => v.startFrame),
        [-offset],
      );
      render(engine, 1);
      assert.deepEqual(
        engine.voices.map((v) => v.startFrame),
        [-offset, 64 - offset],
      );
    }
  });

  it("applies live pedal and channel commands to paused song voices on the song clock", () => {
    for (const [pedal, command] of [
      [64, 64],
      [66, 66],
      [64, 120],
      [66, 121],
      [64, 126],
    ]) {
      const engine = new SynthEngine(rate);
      loadTimeline(engine, [on(), cc(1 / rate, pedal, 127), off(2 / rate)], 1);
      engine.play();
      render(engine, 100);
      assert.ok(engine.voices[0].sustained);
      engine.pause();
      render(engine, 1024);
      engine.controlChange(0, command, 0);
      render(engine, 1024);
      engine.play();
      if (command !== 120) {
        assert.ok(engine.voices[0].releasePending, String(command));
        render(engine, 141);
        assert.ok(engine.voices[0].released);
      }
      render(engine, 4800);
      assert.equal(engine.voices.length, 0, String(command));
    }
  });
});

describe("voices affected by earlier MIDI events", () => {
  it("keeps both layers gliding when seeking into a portamento release", () => {
    const { engine, specs, render } = sample([[G.ReleaseVolEnv, 0]], [], rate);
    const [voice] = specs();
    // CC5とCC37で移動時間を512msにし、離鍵後も音程が鍵48から60へ移る途中でシークする。
    loadTimeline(
      engine,
      [cc(0, 5, 4), cc(0, 37, 0), cc(0, 84, 48), { ...on(), voices: [voice, voice] }, off(1 / 16)],
      1,
    );
    engine.play();
    render(rate / 4);
    const expected = render(1024);
    assert.ok(rms(expected) > 1e-6);
    engine.seek(0.25);
    assert.equal(engine.voices.length, 2);
    const resumed = render(1024);
    assert.ok(resumed.every((v, i) => Math.abs(v - expected[i]) < 1e-6));
  });

  it("distinguishes equal sample positions that diverge after release", () => {
    const { engine, specs } = sample(
      [
        [G.DelayVibLfo, -3600],
        [G.DelayModLfo, -3600],
        [G.ReleaseVolEnv, 0],
      ],
      [],
      rate,
    );
    const voice = specs()[0];
    const vibrato = { ...voice, vibLfoToPitchCents: 80 };
    const mod = { ...voice, modLfoToPitchCents: 80 };
    const low = { ...voice, coarseTune: -60 };
    function timing(id: number, value: number) {
      const timingGenerators = voice.timingGenerators.slice();
      timingGenerators[id - G.DelayModLfo] = value;
      return timingGenerators;
    }
    const positions = () => engine.voices.map((v) => [v.pos, v.phase, v.step]);
    for (const [name, left, right, bend] of [
      ["vibrato depth", voice, vibrato],
      ["modulation depth", voice, mod],
      ["vibrato delay", vibrato, { ...vibrato, timingGenerators: timing(G.DelayVibLfo, -3000) }],
      ["vibrato frequency", vibrato, { ...vibrato, timingGenerators: timing(G.FreqVibLfo, 1200) }],
      ["modulation delay", mod, { ...mod, timingGenerators: timing(G.DelayModLfo, -3000) }],
      ["modulation frequency", mod, { ...mod, timingGenerators: timing(G.FreqModLfo, 1200) }],
      ["sub-cent bend", vibrato, vibrato, true],
      ["loop until release", low, { ...low, sampleMode: "loop-until-release" }],
    ] as const) {
      const events: TimelineEvent[] = [
        { ...on(), voices: [left] },
        { ...on(0, 60, 2, 1), voices: [right] },
      ];
      if (bend)
        events.push(
          { type: "pitchBend", time: 0, channel: 0, value: 8 },
          { type: "pitchBend", time: 0, channel: 1, value: 30 },
        );
      events.push(off(1 / 16), off(1 / 16, 60, 2, 1));
      loadTimeline(engine, events, 1);
      engine.play();
      render(engine, rate / 4);
      const expected = positions();
      assert.notDeepEqual(expected[0], expected[1], name);
      engine.seek(0.25);
      assert.deepEqual(positions(), expected, name);
    }
  });

  it("restores the first loop and both LFO reversals across unequal channel gains", () => {
    const { engine, specs } = sample(
      [
        [G.DelayVibLfo, -3600],
        [G.DelayModLfo, -3600],
        [G.FreqVibLfo, -1200],
        [G.FreqModLfo, -1200],
        [G.ReleaseVolEnv, 0],
      ],
      [],
      rate,
    );
    // 最初の折り返しが離鍵後、フィルター履歴の復元より前に来るようにする。
    const voices = specs().map((v) => ({ ...v, coarseTune: -84 }));
    loadTimeline(
      engine,
      [
        cc(0, 7, 42, 1),
        { ...on(), voices },
        { ...on(0, 60, 2, 1), voices },
        off(1 / 16),
        off(1 / 16, 60, 2, 1),
      ],
      1,
    );
    engine.play();
    engine.seek(0.25);
    assert.equal(engine.voices.length, 2);
    for (const v of engine.voices) {
      assert.ok(v.hasLooped);
      assert.equal(v.vibLfo.direction, -1);
      assert.equal(v.modLfo.direction, -1);
    }
    assert.ok(engine.voices[0].gain > engine.voices[1].gain);
  });

  it("charges repeated releases and unsuccessful searches to the seek budget", () => {
    const { engine, specs } = sample([[G.ReleaseVolEnv, 0]], [], rate);
    const voice = specs()[0];
    // 照合の計上を省くと2048単位の中断が1回減る境界。後者は同じ鍵の全候補が外れる。
    for (const [layers, release, different, slices] of [
      [9, 0.01, false, 1],
      [23, 0.025, true, 4],
    ] as const) {
      const voices = Array.from({ length: layers }, (_, i) => ({
        ...voice,
        coarseTune: -84,
        fineTuneCents: different ? i : 0,
      }));
      loadTimeline(engine, [{ ...on(), voices }, off(release)], 1);
      engine.play();
      const job = engine.beginSeek(0.25, 2048)!;
      for (let i = 0; i < slices; i++) assert.ok(!job.next().done);
      assert.ok(job.next().done);
      assert.equal(engine.voices.length, layers);
    }
  });

  for (const layered of [false, true]) {
    const scenario = layered ? "two layers, varying velocity" : "one layer";
    it(`shortens dense seeks without changing stolen voices or boundary audio (${scenario})`, () => {
      const { engine, specs } = sample(
        [
          [G.ReleaseVolEnv, 0],
          [G.ReleaseModEnv, 0],
          [G.VibLfoToPitch, 12],
          [G.ModLfoToPitch, 5],
          [G.ModLfoToVolume, 30],
        ],
        [],
        rate,
      );
      const events: TimelineEvent[] = [];
      const keys = layered ? 4 : 8;
      const layers = Array.from({ length: keys }, (_, j) => specs(60 + j));
      for (let i = 0; i <= 32; i++) {
        const time = i / 8;
        if (i === 24) events.push(cc(time, 1, 67), cc(time, 64, 127));
        if (i === 26) events.push(cc(time, 64, 0));
        for (const [j, layer] of layers.entries()) {
          const note = on(time, 60 + j, i * 8 + j);
          if (layered) {
            note.velocity = 60 + i;
            const voice = specs(note.pitch, note.velocity)[0];
            note.voices = [-4, 4].map((fineTuneCents) => ({ ...voice, fineTuneCents }));
          } else note.voices = layer;
          events.push(note);
        }
        for (let j = 0; j < keys; j++) events.push(off(time + 3 / 32, 60 + j, i * 8 + j));
      }
      loadTimeline(engine, events, 5);
      engine.play();
      function restore(limit: number) {
        const job = engine.beginSeek(4, limit)!;
        let slices = 0;
        while (!job.next().done) assert.ok(++slices < 30000);
        const voices = engine.voices.map((v) => [
          v.noteId,
          v.pos,
          v.phase,
          v.volume.value,
          v.modulation.value,
          v.modLfo.val,
          v.vibLfo.val,
          v.gain,
        ]);
        assert.equal(voices.length, 64);
        assert.ok(voices.every(([id]) => id !== undefined && id < 256));
        const pcm = render(engine, 1024);
        assert.ok(rms(pcm.left) > 0);
        assert.equal(engine.voices.filter((v) => v.noteId! >= 256).length, 8);
        return { slices, voices, pcm };
      }
      // 小さい予算では再利用の対象になる長さまで区間をまとめられない。
      const reference = restore(16);
      const actual = restore(2048);
      assert.deepEqual(actual.voices, reference.voices);
      assert.deepEqual(actual.pcm, reference.pcm);
      assert.ok(actual.slices < 100, String(actual.slices));
    });
  }

  it("ignores pedal changes received while the channel is disabled during a seek", () => {
    const engine = new SynthEngine(rate);
    loadTimeline(
      engine,
      [
        cc(0, 64, 127, 17),
        cc(0.1, 124, 0, 16),
        cc(0.2, 64, 0, 17),
        cc(0.3, 125, 0, 16),
        on(0.4, 60, 1, 17),
        off(0.5, 60, 1, 17),
        cc(1.1, 64, 0, 17),
      ],
      1.5,
    );
    engine.play();
    render(engine, rate);
    assert.ok(engine.voices[0].sustained);
    engine.seek(1);
    assert.ok(engine.ports.channels[17].sustain);
    assert.equal(engine.voices.length, 1);
    assert.ok(engine.voices[0].sustained);
    render(engine, rate / 4);
    assert.equal(engine.voices.length, 0);
  });

  it("does not resurrect a voice stolen by an attack while earlier drums were still sounding", () => {
    for (const limit of [8, 64]) {
      const engine = new SynthEngine(rate, { maxVoices: limit });
      const drums = Array.from({ length: limit - 1 }, (_, i) => ({
        ...on(0, 30 + i, i + 1, 9),
        isDrum: true,
      }));
      loadTimeline(
        engine,
        [
          ...drums,
          on(0.1, 60, limit),
          on(1, 64, limit + 1),
          ...drums.map((note) => off(1.1, note.pitch, note.noteId, 9)),
        ],
        2,
      );
      engine.play();
      render(engine, rate * 1.5);
      assert.deepEqual(
        engine.voices.map((v) => v.noteId),
        [limit + 1],
      );
      engine.seek(1.5);
      assert.deepEqual(
        engine.voices.map((v) => v.noteId),
        [limit + 1],
      );
    }
  });

  it("skips expired one-shots with long releases while keeping pitch-shifted samples", () => {
    const { engine, specs } = sample([[G.ReleaseVolEnv, 8000]], [], rate);
    const voices = specs().map((v) => ({ ...v, sampleMode: "no-loop" as const }));
    const events: TimelineEvent[] = [];
    for (let i = 0; i < 256; i++) {
      events.push({ ...on(i / 10, 60, i, 9), voices }, off(i / 10 + 0.05, 60, i, 9));
    }
    events.push(on(25.6, 64, 257));
    loadTimeline(engine, events, 30);
    engine.play();
    const job = engine.beginSeek(25.65, 2048);
    assert.ok(job?.next().done);
    assert.deepEqual(
      engine.voices.map((v) => v.noteId),
      [257],
    );

    loadTimeline(
      engine,
      [
        cc(0, 101, 0),
        cc(0, 100, 0),
        cc(0, 6, 48),
        { type: "pitchBend", channel: 0, time: 0, value: -8192 },
        { ...on(), voices },
      ],
      1,
    );
    engine.play();
    render(engine, 900);
    assert.equal(engine.voices.length, 1);
    const pos = engine.voices[0].pos;
    engine.seek(900 / rate);
    assert.equal(engine.voices.length, 1);
    assert.equal(engine.voices[0].pos, pos);
  });
});
