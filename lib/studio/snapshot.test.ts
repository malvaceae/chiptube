import assert from "node:assert/strict";
import { it } from "node:test";
import { createMidiSong, encodeSmf, parseSmfDocument, tempoEvent } from "@/lib/midi";
import {
  createDefaultStudioProject,
  createEmptyStudioProject,
  midiSongToStudioProject,
  studioProjectToMidiSong,
} from "./project";
import { migrateLegacyProject, restoreProject, snapshotProject } from "./snapshot";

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

it("derives the restored part color from the channel even for drafts colored by track order", () => {
  const stored = snapshotProject(imported());
  stored.tracks[0].colorIndex = 0;
  const [track] = restoreProject(stored).tracks;
  assert.equal(track.channel, 3);
  assert.equal(track.colorIndex, 3);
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

it("assigns independent ids to new songs and migrates old drafts with missing channel fields", () => {
  const project = createDefaultStudioProject();
  assert.notEqual(project.id, createDefaultStudioProject().id);
  const blank = createEmptyStudioProject("Blank");
  assert.notEqual(project.id, blank.id);
  assert.equal(blank.tracks.length, 1);
  assert.equal(blank.tracks[0].notes.length, 0);
  assert.deepEqual(restoreProject(snapshotProject(blank)), blank);
  const legacy = { ...project, id: "default" };
  Reflect.deleteProperty(legacy, "beatUnit");
  for (const track of legacy.tracks) {
    for (const key of ["port", "bank", "isDrum"]) Reflect.deleteProperty(track, key);
  }
  assert.deepEqual(migrateLegacyProject(legacy), {
    ...createDefaultStudioProject(),
    id: "default",
    updatedAt: project.updatedAt,
  });
});

it("rejects corrupt metrical data, duplicate ids and references outside the original track", () => {
  const project = imported();
  const snapshot = snapshotProject(project);
  const track = snapshot.tracks[0];
  for (const change of [
    { tracks: [] },
    { bpm: NaN },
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
  assert.throws(() => migrateLegacyProject({ tracks: [] }));
});

it("rebuilds imported source indices from a version 1 document without losing subsequent edits", () => {
  const project = imported();
  project.tracks[0].notes.splice(1, 1);
  project.tracks[0].notes[0].velocity = 48;
  project.tracks[0].solo = true;
  project.bars = 1;
  const old = structuredClone(project);
  old.source!.parts.clear();
  old.source!.usedChannels.clear();
  assert.deepEqual(migrateLegacyProject(old), project);
  assert.throws(() => migrateLegacyProject({ ...old, source: { document: { tracks: [] } } }));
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
