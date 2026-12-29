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

it("adds the selected instrument on a free channel and undoes the whole addition", () => {
  const original = sheet(9, gm);
  for (const isDrum of [true, false]) {
    const sound = preset(isDrum);
    const next = editorReducer(original, {
      type: "edit",
      edit: { type: "addTrack", id: "new", preset: sound },
    });
    const track = next.project.tracks.at(-1)!;
    assert.equal(track.name, sound.label);
    assert.equal(track.synthMode, sound.synthMode);
    assert.equal(track.program, sound.program);
    assert.equal(track.isDrum, isDrum);
    assert.equal(track.channel === 9, isDrum);
    assert.ok(track.port !== 0 || track.channel !== 9);
    assert.equal(next.activeTrackId, track.id);
    const previous = editorReducer(next, { type: "undo" });
    assert.equal(previous.project, original.project);
    assert.equal(editorReducer(previous, { type: "redo" }).project, next.project);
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
    state = editorReducer(state, {
      type: "edit",
      edit: { type: "addTrack", id: "new", preset: preset(false) },
    });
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

const press = { type: "noteOn", channel: 1, pitch: 60, tick: 0, velocity: 90 } as const;
const release = { ...press, type: "noteOff", tick: 60, velocity: 0 } as const;
function switchToDrums(events: MidiEvent[]) {
  const original = openProject(
    midiSongToStudioProject(
      createMidiSong({
        format: 0,
        division: 120,
        tracks: [{ endTick: 960, events: [gm, press, ...events] }],
      }),
    ),
  );
  return editorReducer(original, {
    type: "edit",
    edit: { type: "instrument", trackId: original.activeTrackId, preset: preset(true) },
  }).project;
}

it("keeps disabled channels silent through GM rhythm changes and mute", () => {
  const project = switchToDrums([
    release,
    { type: "cc", channel: 0, controller: 124, value: 0, tick: 90 },
    { ...press, tick: 120 },
    { ...release, tick: 240 },
  ]);
  for (const muted of [false, true]) {
    project.tracks[0].muted = muted;
    const output = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    assert.deepEqual(
      output.tracks[0].notes.map((n) => n.startTick),
      muted ? [] : [0],
    );
  }
});

it("keeps global resets and channel-mode endings across GM1 routing even if channel 10 is occupied", () => {
  for (const close of [
    { ...gm, tick: 120 },
    { type: "cc", tick: 120, channel: 0, controller: 124, value: 0 },
  ] as const) {
    const project = switchToDrums([
      { ...press, channel: 9, tick: 5 },
      { ...release, channel: 9 },
      close,
    ]);
    const output = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    assert.deepEqual(
      output.tracks[0].notes.map((n) => [n.isDrum, n.durationTicks]),
      [
        [true, 120],
        [true, 55],
      ],
    );
    assert.equal(output.diagnostics.unclosedNotes, 0);
  }
});

it("does not add a pair of port events per key when switching many GM1 notes", () => {
  const project = switchToDrums([release]);
  const first = project.tracks[0].notes[0];
  for (let i = 1; i < 120; i++)
    project.tracks[0].notes.push({ ...first, startTick: i * 8, durationTicks: 4, id: "key" + i });
  const output = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
  assert.equal(output.tracks[0].notes.length, 120);
  assert.ok(output.document.tracks[0].events.length < 250);
});

it("uses the pending bank at the first remaining attack after deleting the original first note", () => {
  const settings = [
    { msb: 8, lsb: 0, bank: 8, drum: false, reset: [] },
    {
      msb: 120,
      lsb: 0,
      bank: 0,
      drum: true,
      reset: [{ ...gm, data: Uint8Array.of(0x7e, 0x7f, 9, 3, 0xf7) }],
    },
    {
      msb: 0,
      lsb: 16,
      bank: 16,
      drum: false,
      reset: [{ ...gm, data: Uint8Array.of(0x43, 0x10, 0x4c, 0, 0, 0x7e, 0, 0xf7) }],
    },
  ];
  for (const { msb, lsb, bank, drum, reset } of settings) {
    const project = midiSongToStudioProject(
      createMidiSong({
        format: 0,
        division: 120,
        tracks: [
          {
            endTick: 480,
            events: [
              ...reset,
              { type: "programChange", channel: 1, program: 5, tick: 0 },
              press,
              release,
              { type: "cc", channel: 1, controller: 0, value: msb, tick: 90 },
              { type: "cc", channel: 1, controller: 32, value: lsb, tick: 90 },
              { ...press, tick: 120 },
              { ...release, tick: 150 },
              { type: "programChange", channel: 1, program: 9, tick: 180 },
              { ...press, tick: 240 },
              { ...release, tick: 270 },
            ],
          },
        ],
      }),
    );
    project.tracks[0].notes.shift();
    project.tracks[0].program = 80;
    const song = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    assert.deepEqual(
      song.sequence
        .filter((e) => e.type === "noteOn")
        .map((e) => [e.program, e.bank, e.note.isDrum]),
      [
        [80, 0, false],
        [9, bank, drum],
      ],
    );
  }
});

it("reserves a rhythm channel for a later GM1 section after the first note was deleted", () => {
  let state = openProject(
    midiSongToStudioProject(
      createMidiSong({
        format: 0,
        division: 120,
        tracks: [
          {
            endTick: 480,
            events: [
              press,
              release,
              { ...gm, tick: 90 },
              { ...press, tick: 120 },
              { ...release, tick: 150 },
            ],
          },
        ],
      }),
    ),
  );
  const trackId = state.activeTrackId;
  state = editorReducer(state, {
    type: "edit",
    edit: { type: "deleteNote", trackId, id: state.project.tracks[0].notes[0].id },
  });
  state = editorReducer(state, {
    type: "edit",
    edit: { type: "instrument", trackId, preset: preset(true) },
  });
  const output = parseSmf(encodeSmf(studioProjectToMidiSong(state.project)));
  assert.deepEqual(
    output.tracks[0].notes.map((n) => [n.channel, n.isDrum, n.startTick]),
    [[9, true, 120]],
  );
});
