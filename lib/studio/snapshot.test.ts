import assert from "node:assert/strict";
import { it } from "node:test";
import {
  createMidiSong,
  encodeSmf,
  parseSmfDocument,
  tempoEvent,
  trackNameEvent,
} from "@/lib/midi";
import { editorReducer, openProject } from "./editor";
import {
  STUDIO_PRESET_OPTIONS,
  createDefaultStudioProject,
  createEmptyStudioProject,
  midiSongToStudioProject,
  studioProjectToMidiSong,
} from "./project";
import { restoreProject, snapshotProject } from "./snapshot";

it("keeps the original note-on track names per port and channel after changing the sound", () => {
  const part = (name: string, port: number, channel: number, tick: number) => ({
    endTick: 480,
    events: [
      trackNameEvent(name),
      { type: "meta" as const, tick: 0, metaType: 0x21, data: Uint8Array.of(port) },
      { type: "noteOn" as const, channel, pitch: 60, tick, velocity: 90 },
      { type: "noteOff" as const, channel, pitch: 60, tick: tick + 60, velocity: 0 },
    ],
  });
  const project = midiSongToStudioProject(
    createMidiSong({
      format: 1,
      division: 480,
      tracks: [
        part("First", 0, 3, 120),
        part("Second", 0, 3, 0),
        part("First", 0, 3, 240),
        part("Other", 1, 3, 0),
        part("", 0, 9, 0),
      ],
    }),
  );
  const trackId = project.tracks[0].id;
  const preset = STUDIO_PRESET_OPTIONS[1];
  const edited = editorReducer(openProject(project), {
    type: "edit",
    edit: { type: "instrument", trackId, preset },
  });
  const restored = restoreProject(snapshotProject(edited.project));
  assert.equal(restored.tracks[0].name, preset.label);
  assert.deepEqual(
    restored.tracks.map(({ id }) => [...restored.source!.parts.get(id)!.trackNames]),
    [["First", "Second"], ["Other"], []],
  );
  assert.deepEqual(
    studioProjectToMidiSong(restored).tracks.map((track) => track.name),
    ["First", "Second", "First", "Other", ""],
  );
});

function imported() {
  const bytes = encodeSmf({
    format: 2,
    division: 97,
    tracks: [
      { events: [tempoEvent(0, 400000)], endTick: 512 },
      {
        events: [
          tempoEvent(0, 500000),
          ...Array.from({ length: 10 }, (_, i) => [
            { type: "noteOn" as const, channel: 3, pitch: 60, tick: i * 50, velocity: 90 },
            { type: "noteOff" as const, channel: 3, pitch: 60, tick: i * 50 + 45, velocity: 73 },
          ]).flat(),
        ],
        endTick: 530,
      },
    ],
  });
  return midiSongToStudioProject(createMidiSong(parseSmfDocument(bytes), { patternIndex: 1 }));
}

it("omits colors and derives them from the channel and drum mode on restore", () => {
  for (const project of [imported(), createDefaultStudioProject()]) {
    const snapshot = snapshotProject(project);
    for (const track of snapshot.tracks) assert.equal("colorIndex" in track, false);
    assert.deepEqual(restoreProject(snapshot), project);
    snapshot.tracks[0].channel = 7;
    assert.equal(restoreProject(snapshot).tracks[0].colorIndex, 7);
    snapshot.tracks[0].isDrum = true;
    assert.equal(restoreProject(snapshot).tracks[0].colorIndex, 2);
  }
});

it("saves the original patterns once and restores inserted, deleted, changed and hidden notes", () => {
  const project = imported();
  const track = project.tracks[0];
  track.synthMode = "psg";
  track.psgWaveform = "triangle";
  track.muted = true;
  track.notes.splice(2, 1);
  track.notes[4] = { ...track.notes[4], pitch: 70 };
  track.notes.push({ id: "extra", pitch: 80, startTick: 530, velocity: 83, durationTicks: 97 });
  project.bars = 1;
  const snapshot = structuredClone(snapshotProject(project));
  assert.equal(snapshot.tracks[0].notes.length, 5);
  assert.deepEqual(snapshot.tracks[0].notes[0], { from: 0, count: 2 });
  const restored = restoreProject(snapshot);
  assert.deepEqual(restored, project);
  for (const draft of [project, restored]) {
    draft.bars = 3;
    draft.tracks[0].muted = false;
  }
  assert.deepEqual(
    encodeSmf(studioProjectToMidiSong(restored)),
    encodeSmf(studioProjectToMidiSong(project)),
  );
});

it("assigns independent ids to new songs", () => {
  const project = createDefaultStudioProject();
  assert.notEqual(project.id, createDefaultStudioProject().id);
  const blank = createEmptyStudioProject("Blank");
  assert.notEqual(project.id, blank.id);
  assert.equal(blank.tracks.length, 1);
  assert.equal(blank.tracks[0].notes.length, 0);
  assert.deepEqual(restoreProject(snapshotProject(blank)), blank);
});

it("rejects corrupt metrical data, duplicate ids and references outside the original track", () => {
  const project = imported();
  const snapshot = snapshotProject(project);
  const track = snapshot.tracks[0];
  for (const change of [
    { tracks: [] },
    { bpm: NaN },
    { beatUnit: undefined },
    { tracks: [{ ...track, port: undefined }] },
    { tracks: [{ ...track, bank: undefined }] },
    { tracks: [{ ...track, isDrum: undefined }] },
    { ppq: 480 },
    { bars: Number.MAX_SAFE_INTEGER },
    { tracks: [{ ...track, notes: [{ from: 0, count: 11 }] }] },
    {
      tracks: [
        {
          ...track,
          notes: [
            { from: 0, count: 2 },
            { from: 1, count: 1 },
          ],
        },
      ],
    },
    { tracks: [{ ...track, notes: [{ ...project.tracks[0].notes[0], pitch: 130 }] }] },
    { tracks: [{ ...track, notes: Array(2).fill(project.tracks[0].notes[0]) }] },
    { source: { bytes: Uint8Array.of(1) } },
    { source: { ...snapshot.source, patternIndex: 8 } },
  ])
    assert.throws(() => restoreProject({ ...snapshot, ...change }));
});

it("rejects duplicate track ids and outputs before expanding note ranges", () => {
  const snapshot = snapshotProject(imported());
  const [track] = snapshot.tracks;
  const other = { ...track, id: "extra", notes: [] };
  const repeated = { ...track, notes: [{ from: 0, count: Number.MAX_SAFE_INTEGER }] };
  for (const second of [{ ...track, channel: track.channel + 1, notes: [] }, other]) {
    assert.throws(
      () => restoreProject({ ...snapshot, tracks: [repeated, second] }),
      /Duplicate Studio track/,
    );
  }
  const restored = restoreProject({
    ...snapshot,
    tracks: [track, { ...other, port: track.port + 1 }],
  });
  assert.equal(restored.tracks.length, 2);
});
