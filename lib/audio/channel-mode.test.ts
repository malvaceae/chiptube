import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMidiSong, type MidiEvent } from "@/lib/midi";
import { SynthEngine } from "../../public/worklets/synth-engine.js";
import { compileSongTimeline, createPsgVoiceSpec } from "./timeline";
import { loadTimeline } from "./timeline-fixture";

const cc = (tick: number, controller: number, value = 0, channel = 0): MidiEvent => ({
  tick,
  type: "cc",
  channel,
  controller,
  value,
});
const on = (tick: number, channel = 0, pitch = 60): MidiEvent => ({
  tick,
  type: "noteOn",
  channel,
  pitch,
  velocity: 96,
});
const song = (events: MidiEvent[]) =>
  createMidiSong({ format: 0, division: 480, tracks: [{ events, endTick: 960 }] });
function setup() {
  const e = new SynthEngine(48000);
  const play = (pitch: number, id?: number, channel = 0, velocity = 100) =>
    e.noteOn(
      channel,
      pitch,
      velocity,
      [createPsgVoiceSpec({ pitch, velocity, waveform: "triangle" })],
      id,
    );
  const held = () =>
    e.voices
      .filter((v) => !v.released && !v.releasePending)
      .map((v) => [v.channel, v.midiPitch, v.noteId, v.velocity]);
  const render = (frames = 512) => e.render(new Float32Array(frames), new Float32Array(frames));
  return { e, play, held, render };
}

describe("MIDI channel modes", () => {
  it("restores mono returns for the next glide on seek or mute without starting skipped keys", () => {
    const input = song([
      cc(0, 126),
      cc(0, 65, 127),
      cc(0, 5, 1),
      cc(0, 37),
      on(0),
      on(192, 0, 72),
      { type: "noteOff", tick: 384, channel: 0, pitch: 72, velocity: 0 },
      { type: "noteOff", tick: 576, channel: 0, pitch: 60, velocity: 0 },
      on(768, 0, 67),
    ]);
    const events = compileSongTimeline(input, new Map(), {
      psgByChannel: new Map([[0, "triangle"]]),
    });
    for (const mode of [
      "play",
      "mute",
      "seek",
      "seek while held",
      "mute while held",
      "pause while held",
    ]) {
      const { e, render } = setup();
      loadTimeline(e, events, 1);
      e.play();
      if (mode === "seek") e.seek(0.7);
      else if (mode === "seek while held") {
        e.seek(0.3);
        render(19200);
      } else if (mode === "mute while held" || mode === "pause while held") {
        render(14400);
        if (mode === "mute while held") {
          e.setChannelMuted(0, true);
          e.setChannelMuted(0, false);
        } else {
          e.pause();
          e.play();
        }
        render(19200);
      } else {
        if (mode === "mute") e.setChannelMuted(0, true);
        render(33600);
        e.setChannelMuted(0, false);
      }
      assert.equal(e.voices.length, 0, mode);
      render(4801);
      assert.equal(e.voices.length, 1, mode);
      assert.equal(e.voices[0].portaCents, -700, mode);
    }
  });

  it("does not use a live key as the source for a mono song glide or vice versa", () => {
    const { e, play, render } = setup();
    e.controlChange(0, 126, 1);
    e.controlChange(0, 65, 127);
    e.controlChange(0, 5, 1);
    e.controlChange(0, 37, 0);
    play(60, 1);
    render(8192);
    play(84);
    render(8192);
    play(64, 2);
    assert.equal(e.voices.find((v) => v.noteId === 2)?.portaCents, -400);
    play(79);
    assert.equal(e.voices.find((v) => v.noteId === undefined)?.portaCents, 500);
    render(8192);
    e.noteOff(0, 64, 2);
    e.noteOff(0, 79);
    render(8192);
    e.noteOff(0, 60, 1);
    e.noteOff(0, 84);
    play(62, 3);
    assert.equal(e.voices.find((v) => v.noteId === 3)?.portaCents, -200);
  });
  it("releases sustained and sostenuto voices even when the new group cannot receive pedal up", () => {
    for (const pedal of [64, 66]) {
      const { e, play, render } = setup();
      play(60, 1, 1);
      play(60, 2, 17);
      render(4800);
      e.controlChange(1, pedal, 127);
      e.noteOff(1, 60, 1);
      assert.equal(e.voices[0].sustained, true);
      e.controlChange(0, 124, 0);
      e.controlChange(1, pedal, 0);
      render(48000);
      assert.deepEqual(
        e.voices.map((v) => v.channel),
        [17],
      );
    }
  });
  it("honors the port's basic channel, remembers Mono M across Omni and ignores an invalid group", () => {
    const input = song([
      on(0, 2),
      cc(1, 126, 1, 2),
      cc(2, 126, 2),
      on(3, 1),
      on(3, 2),
      cc(4, 124),
      on(5, 2),
      on(5, 1),
      cc(6, 126, 17),
      on(7, 2),
      cc(8, 127),
      on(9, 1),
      cc(10, 126, 0),
      on(11, 15),
      cc(12, 125),
      on(13, 2),
      cc(14, 127),
      on(15, 1),
    ]);
    assert.deepEqual(
      input.tracks[0].notes.map((n) => [n.channel, n.startTick, n.durationTicks]),
      [
        [2, 0, 2],
        [1, 3, 1],
        [2, 3, 1],
        [1, 5, 3],
        [15, 11, 1],
        [2, 13, 1],
        [1, 15, 945],
      ],
    );
    const e = new SynthEngine(48000);
    const timeline = compileSongTimeline(input, new Map(), {
      psgByChannel: new Map([
        [1, "triangle"],
        [2, "triangle"],
        [15, "triangle"],
      ]),
    });
    loadTimeline(e, timeline, 1);
    e.seek(0.005);
    const test = (channel: number) =>
      e.noteOn(channel, 60, 127, [
        createPsgVoiceSpec({ pitch: 60, velocity: 127, waveform: "triangle" }),
      ]);
    test(2);
    test(1);
    test(16);
    assert.deepEqual(
      e.voices.map((v) => v.channel),
      [1, 16],
    );
    e.seek(0.015);
    test(2);
    assert.equal(e.voices.length, 1);
    e.seek(0);
    test(15);
    assert.equal(e.voices.length, 1);
  });
  it("plays the last held key per channel and restores its velocity and ID on release", () => {
    const { e, play, held } = setup();
    e.controlChange(0, 126, 1);
    play(60, 1, 0, 72);
    play(65, 2);
    play(67, 3);
    play(62, 4, 1);
    assert.deepEqual(held(), [
      [0, 67, 3, 100],
      [1, 62, 4, 100],
    ]);
    e.noteOff(0, 65, 2);
    e.noteOff(0, 67, 3);
    assert.deepEqual(held().sort(), [
      [0, 60, 1, 72],
      [1, 62, 4, 100],
    ]);
    e.noteOff(0, 60, 1);
    e.noteOff(1, 62, 4);
    assert.deepEqual(held(), []);
  });
  it("switches temporarily on CC68, retaining the last poly key without capturing other channels", () => {
    const { e, play, held } = setup();
    play(55, 1);
    play(60, 2);
    e.controlChange(0, 68, 64);
    play(64, 3);
    play(60, 5, 1);
    play(64, 6, 1);
    assert.deepEqual(held(), [
      [0, 55, 1, 100],
      [0, 64, 3, 100],
      [1, 60, 5, 100],
      [1, 64, 6, 100],
    ]);
    e.noteOff(0, 64, 3);
    assert.ok(held().some(([, pitch]) => pitch === 60));
    play(67, 4);
    e.controlChange(0, 68, 63);
    e.noteOff(0, 67, 4);
    assert.deepEqual(held(), [
      [0, 55, 1, 100],
      [1, 60, 5, 100],
      [1, 64, 6, 100],
    ]);
  });
  it("does not recall a key cleared by mute, pause, sound off, notes off, or leaving mono", () => {
    for (const action of [120, 123, 127, "mute", "pause"]) {
      const { e, play, held } = setup();
      e.controlChange(0, 126, 0);
      play(60, 1);
      play(62, 2);
      if (action === "mute") {
        e.setChannelMuted(0, true);
        e.setChannelMuted(0, false);
      } else if (action === "pause") e.pause();
      else e.controlChange(0, Number(action), 0);
      e.noteOff(0, 62, 2);
      play(63, 3);
      e.noteOff(0, 63, 3);
      assert.deepEqual(held(), [], String(action));
    }
  });
  it("remembers ten held notes independently for playback and live input, including same-key repeats", () => {
    const { e, play, held } = setup();
    e.controlChange(0, 126, 1);
    for (let i = 0; i < 11; i++) play(60 + i, i);
    play(70, 11);
    play(75);
    play(79);
    e.noteOff(0, 70, 10);
    e.noteOff(0, 79);
    assert.deepEqual(held().sort(), [
      [0, 70, 11, 100],
      [0, 75, undefined, 100],
    ]);
    e.noteOff(0, 70, 11);
    e.noteOff(0, 75);
    for (let i = 9; i >= 2; i--) e.noteOff(0, 60 + i, i);
    assert.deepEqual(held(), []);
  });
  it("releases the last pedal-held mono key when starting a new phrase", () => {
    const { e, play, held, render } = setup();
    e.controlChange(0, 126, 0);
    e.controlChange(0, 64, 127);
    play(60, 1);
    render();
    e.noteOff(0, 60, 1);
    assert.equal(e.voices[0].sustained, true);
    play(64, 2);
    assert.deepEqual(held(), [[0, 64, 2, 100]]);
    play(65, 3);
    e.noteOff(0, 65, 3);
    assert.deepEqual(held(), [[0, 64, 2, 100]]);
    e.controlChange(0, 121, 0);
    play(66, 4);
    e.noteOff(0, 66, 4);
    assert.deepEqual(held(), [[0, 64, 2, 100]]);
  });
});
