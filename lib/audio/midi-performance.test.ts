import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MidiPerformance } from "../../public/worklets/midi-performance.js";
import { MidiPorts } from "../../public/worklets/midi-ports.js";
import { VoicePool } from "../../public/worklets/voice-pool.js";
import { VoiceRenderer } from "../../public/worklets/voice-renderer.js";
import { createPsgVoiceSpec } from "./timeline";

function setup() {
  const ports = new MidiPorts();
  const pool = new VoicePool(48000, ports);
  const renderer = new VoiceRenderer(pool);
  const transport = { playing: true };
  const midi = new MidiPerformance(renderer, transport);
  const note = {
    type: "noteOn" as const,
    time: 0,
    noteId: 3,
    channel: 16,
    pitch: 60,
    velocity: 88,
    isDrum: false,
    voices: [createPsgVoiceSpec({ waveform: "pulse25", pitch: 60, velocity: 88 })],
  };
  return { midi, renderer, pool, ports, transport, note };
}

describe("MIDI performance", () => {
  it("releases identical live and sequenced keys independently under both pedals", () => {
    const { midi, pool, note } = setup();
    midi.dispatch(note);
    midi.controlChange(16, 66, 127);
    midi.noteOn(16, 60, 88, note.voices);
    const [song, live] = pool.active;
    assert.ok(song.sostenuto);
    assert.equal(live.sostenuto, false);
    midi.controlChange(16, 64, 127);
    midi.noteOff(16, 60);
    assert.ok(live.sustained);
    assert.equal(song.sustained, false);
    midi.dispatch({ type: "noteOff", time: 0, channel: 16, pitch: 60, noteId: 3 });
    midi.controlChange(16, 64, 0);
    assert.ok(live.released);
    assert.ok(song.sustained);
    midi.controlChange(16, 66, 0);
    assert.equal(song.sustained, false);
    assert.ok(song.releasePending);
    assert.equal(pool.active.length, 2);
  });

  it("preserves CC84 through a paused audition and consumes it for a silent timeline key", () => {
    const { midi, renderer, ports, pool, transport, note } = setup();
    midi.controlChange(16, 84, 47);
    transport.playing = false;
    renderer.suspendSong();
    midi.noteOn(16, 60, 88, note.voices);
    assert.equal(ports.channels[16].portamentoFromKey, 47);
    midi.noteOff(16, 60);
    renderer.stopAudition();
    renderer.resumeSong();
    transport.playing = true;
    midi.dispatch(note, true);
    assert.equal(ports.channels[16].portamentoFromKey, -1);
    assert.equal(ports.channels[16].songKeys.current?.noteId, note.noteId);
    assert.equal(pool.active.length, 0);
  });
});
