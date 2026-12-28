import assert from "node:assert/strict";
import { it } from "node:test";
import { createMidiSong, encodeSmf, parseSmf, gsPartModeEvent, type MidiEvent } from "@/lib/midi";
import { midiSongToStudioProject, studioProjectToMidiSong } from "./project";
import { openProject, editorReducer } from "./editor";

const gm: MidiEvent = {
  type: "sysex",
  status: 0xf0,
  tick: 0,
  data: Uint8Array.of(0x7e, 0x7f, 9, 1, 0xf7),
};
const sheet = (channel: number, setup: MidiEvent) =>
  openProject(
    midiSongToStudioProject(
      createMidiSong({
        format: 0,
        division: 120,
        tracks: [
          {
            endTick: 480,
            events: [
              setup,
              { type: "noteOn", tick: 0, channel, pitch: 38, velocity: 90 },
              { type: "cc", tick: 10, channel, controller: 11, value: 77 },
              { type: "noteOff", tick: 120, channel, pitch: 38, velocity: 12 },
            ],
          },
        ],
      }),
    ),
  );
const preset = (isDrum: boolean) => ({
  label: "Example",
  isDrum,
  synthMode: "sf2" as const,
  program: isDrum ? 0 : 4,
  psgWaveform: "pulse50" as const,
});

it("routes GM1 rhythm changes without losing controllers or altering the source", () => {
  for (const channel of [0, 9]) {
    const state = sheet(channel, gm);
    const changed = editorReducer(state, {
      type: "edit",
      edit: { type: "instrument", trackId: state.activeTrackId, preset: preset(channel !== 9) },
    });
    const output = parseSmf(encodeSmf(studioProjectToMidiSong(changed.project)));
    const [first] = output.initialChannels;
    assert.equal(first.isDrum, channel !== 9);
    assert.equal(first.channel, changed.project.tracks[0].channel);
    const cc = output.sequence.find((e) => e.type === "cc" && e.controller === 11);
    assert.ok(cc?.type === "cc" && cc.port === first.port && cc.channel === first.channel);
    assert.equal(output.diagnostics.unclosedNotes, 0);
    const restored = editorReducer(changed, { type: "undo" });
    assert.deepEqual(
      studioProjectToMidiSong(restored.project).document,
      state.project.source!.document,
    );
  }
});

it("isolates new parts from channel modes, rhythm assignments, GM2 and XG", () => {
  for (const setup of [
    gsPartModeEvent(1, true),
    { type: "cc", channel: 0, tick: 0, controller: 124, value: 0 } as const,
    { ...gm, data: Uint8Array.of(0x7e, 0x7f, 9, 3, 0xf7) },
    { ...gm, data: Uint8Array.of(0x43, 0x10, 0x4c, 0, 0, 0x7e, 0, 0xf7) },
  ]) {
    let state = sheet(0, setup);
    state = editorReducer(state, { type: "edit", edit: { type: "addTrack", id: "new" } });
    state = editorReducer(state, {
      type: "edit",
      edit: {
        type: "insert",
        trackId: "new",
        notes: [{ id: "key", pitch: 42, startTick: 12, durationTicks: 12, velocity: 99 }],
      },
    });
    for (const isDrum of [false, true]) {
      state = editorReducer(state, {
        type: "edit",
        edit: { type: "instrument", trackId: "new", preset: preset(isDrum) },
      });
      const song = parseSmf(encodeSmf(studioProjectToMidiSong(state.project)));
      assert.deepEqual(
        song.sequence.filter((e) => e.type === "noteOn").map((e) => e.note.isDrum),
        [false, isDrum],
      );
    }
  }
});
