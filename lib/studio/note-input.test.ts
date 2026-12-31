import assert from "node:assert/strict";
import { it } from "node:test";
import { createMidiSong, timeSignatureEvent } from "@/lib/midi";
import { editorReducer, openProject } from "./editor";
import { DEFAULT_VELOCITY, manualNote, noteInput, resolveNoteInput } from "./note-input";
import {
  createEmptyStudioProject,
  getTotalTicks,
  midiSongToStudioProject,
  type StudioNote,
} from "./project";

it("keeps the original automatic length and follows grid changes only in linked modes", () => {
  const project = createEmptyStudioProject("Example");
  const first = manualNote(project, 60, 0, "auto", DEFAULT_VELOCITY);
  assert.equal(first.durationTicks, 216);
  assert.equal(first.velocity, 92);
  assert.equal(manualNote(project, 60, 0, "grid", 1).durationTicks, 120);
  const coarse = { ...project, gridDivision: 4 as const };
  assert.equal(manualNote(coarse, 60, 0, "auto", 1).durationTicks, 864);
  assert.equal(manualNote(coarse, 60, 0, "grid", 1).durationTicks, 480);
  for (const [length, ticks] of [
    [1, 1920],
    [2, 960],
    [4, 480],
    [8, 240],
    [16, 120],
    [32, 60],
  ] as const) {
    for (const p of [project, coarse]) {
      const note = manualNote(p, 62, 480, length, 127);
      assert.equal(note.startTick, 480);
      assert.equal(note.durationTicks, ticks);
      assert.equal(note.velocity, 127);
    }
  }
  assert.equal(manualNote({ ...project, ppq: 2 }, 60, 0, 32, 1).durationTicks, 1);
});

it("adds the first note to an empty 3/4 import and restores the original on undo", () => {
  const project = midiSongToStudioProject(
    createMidiSong({
      format: 0,
      division: 120,
      tracks: [{ endTick: 0, events: [timeSignatureEvent(0, 3, 4)] }],
    }),
  );
  const note = manualNote(project, 60, 0, 1, 1);
  assert.equal(note.durationTicks, 360);
  assert.equal(getTotalTicks(project), 0);
  const inserted = editorReducer(openProject(project), {
    type: "edit",
    edit: { type: "insert", trackId: project.tracks[0].id, notes: [note], select: true },
  });
  assert.equal(getTotalTicks(inserted.project), 360);
  const undone = editorReducer(inserted, { type: "undo" });
  assert.equal(undone.project, project);
  assert.deepEqual(editorReducer(undone, { type: "redo" }).project.tracks[0].notes, [note]);
});

function example() {
  return midiSongToStudioProject(
    createMidiSong({
      format: 0,
      division: 97,
      tracks: [
        {
          events: [
            timeSignatureEvent(0, 3, 4),
            { type: "noteOn", tick: 113, channel: 0, pitch: 60, velocity: 80 },
            { type: "noteOff", tick: 139, channel: 0, pitch: 60, velocity: 48 },
            timeSignatureEvent(230, 6, 8),
          ],
          endTick: 340,
        },
      ],
    }),
  );
}

it("uses adjacent rounded boundaries and clips manual notes at the imported end", () => {
  const project = example();
  assert.equal(manualNote(project, 60, 24, "grid", 1).durationTicks, 25);
  assert.equal(manualNote(project, 60, 49, "grid", 1).durationTicks, 24);
  assert.equal(manualNote(project, 60, 243, 4, 1).durationTicks, 97);
  for (const length of ["grid", "auto", 1] as const)
    assert.equal(manualNote(project, 60, 315, length, 1).durationTicks, 25);
});

it("round-trips each tick through a partial bar, a meter change and fractional beats", () => {
  const project = example();
  const original = project.tracks[0].notes[0];
  for (let startTick = 0; startTick < 340; startTick++) {
    const note: StudioNote = { ...original, startTick, durationTicks: 1 };
    const values = noteInput(project, note);
    assert.deepEqual(resolveNoteInput(project, note, values), {
      pitch: original.pitch,
      startTick,
      durationTicks: 1,
      velocity: original.velocity,
    });
  }
});

it("rejects invalid MIDI values, non-integers, unavailable beats and offsets beyond a cut", () => {
  const project = example();
  const note = project.tracks[0].notes[0];
  const initial = noteInput(project, note);
  const resolve = (edit: Partial<typeof initial>) =>
    resolveNoteInput(project, note, { ...initial, ...edit });
  for (const edit of [
    { pitch: -1 },
    { pitch: 128 },
    { pitch: 60.5 },
    { bar: NaN },
    { bar: 0 },
    { bar: 3 },
    { beat: 4 },
    { offset: -1 },
    { durationTicks: 0 },
    { durationTicks: 228 },
    { velocity: 0 },
    { velocity: 128 },
    { velocity: Infinity },
  ])
    assert.ok("field" in resolve(edit));
  assert.deepEqual(resolve({ beat: 3, offset: 36 }), { field: "offset", min: 0, max: 35 });
  assert.deepEqual(resolve({ bar: 2, beat: 4 }), { field: "beat", min: 1, max: 3 });
  assert.deepEqual(resolve({ bar: 2, beat: 3, offset: 13 }), { field: "offset", min: 0, max: 12 });
  assert.deepEqual(resolve({ bar: 2, beat: 3, offset: 12, durationTicks: 2 }), {
    field: "durationTicks",
    min: 1,
    max: 1,
  });
});

it("applies numeric fields as one undoable edit and preserves the original release velocity", () => {
  const project = example();
  const track = project.tracks[0];
  const note = { ...track.notes[0], releaseVelocity: 48 };
  track.notes[0] = note;
  const start = editorReducer(openProject(project), {
    type: "selectNotes",
    ids: new Set([note.id]),
  });
  const patch = resolveNoteInput(project, note, {
    pitch: 127,
    bar: 2,
    beat: 2,
    offset: 11,
    durationTicks: 50,
    velocity: 1,
  });
  assert.ok("startTick" in patch);
  assert.equal(patch.startTick, 290);
  const updated = editorReducer(start, {
    type: "edit",
    edit: { type: "note", trackId: track.id, id: note.id, patch },
  });
  assert.deepEqual(updated.project.tracks[0].notes[0], { ...note, ...patch });
  const undone = editorReducer(updated, { type: "undo" });
  assert.equal(undone.project, project);
  assert.deepEqual(undone.selectedNoteIds, new Set([note.id]));
  assert.equal(editorReducer(undone, { type: "redo" }).project, updated.project);
});

it("keeps an imported zero-length or trimmed note intact when only velocity changes", () => {
  const project = example();
  for (const durationTicks of [0, 300]) {
    const note = { ...project.tracks[0].notes[0], durationTicks };
    assert.deepEqual(
      resolveNoteInput(project, note, { ...noteInput(project, note), velocity: 100 }),
      {
        startTick: note.startTick,
        durationTicks,
        pitch: note.pitch,
        velocity: 100,
      },
    );
  }
});
