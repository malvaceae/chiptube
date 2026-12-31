import assert from "node:assert/strict";
import { it } from "node:test";
import { createMidiSong, timeSignatureEvent } from "@/lib/midi";
import { editorReducer, openProject } from "./editor";
import {
  changeNoteDraft,
  DEFAULT_VELOCITY,
  manualNote,
  noteDraft,
  noteInput,
  resolveNoteInput,
  type NoteInput,
} from "./note-input";
import {
  createDefaultStudioProject,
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
  const initial = noteDraft(project, { ...original, durationTicks: 1 }, null);
  for (let startTick = 0; startTick < 340; startTick++) {
    const note: StudioNote = { ...original, startTick, durationTicks: 1 };
    const values = noteInput(project, note);
    const typed = changeNoteDraft(project, initial, "startTick", String(startTick));
    assert.deepEqual(typed.values, { ...values, startTick: String(startTick) });
    const metric = changeNoteDraft(project, typed, "offset", String(values.offset));
    assert.equal(metric.values.startTick, startTick);
    assert.deepEqual(resolveNoteInput(project, note, values), {
      pitch: original.pitch,
      startTick,
      durationTicks: 1,
      velocity: original.velocity,
    });
  }
});

it("keeps both start positions in sync without committing other drafts", () => {
  const project = createEmptyStudioProject("Example");
  const note = manualNote(project, 64, 240, 8, 104);
  let draft = noteDraft(project, note, null);
  let input = draft.values;
  function change(field: keyof NoteInput, text: string) {
    draft = changeNoteDraft(project, draft, field, text);
    input = draft.values;
    return resolveNoteInput(project, note, input);
  }
  change("pitch", "65");
  change("velocity", "");
  change("beat", "2");
  assert.equal(input.startTick, 720);
  change("startTick", "721");
  assert.deepEqual([input.bar, input.beat, input.offset], [1, 2, 241]);
  change("offset", "361");
  assert.equal(input.startTick, 841);
  change("offset", "480");
  assert.deepEqual(change("startTick", "960"), { field: "offset", min: 0, max: 479 });
  assert.equal(input.offset, "480");
  change("offset", "001");
  assert.equal(input.startTick, 481);
  for (const text of ["", "-", "1.5", "1e2", "1e", "7680", "-1", "9".repeat(512)]) {
    change("startTick", text);
    assert.deepEqual(change("beat", "3"), { field: "startTick", min: 0, max: 7679 });
    assert.equal(input.startTick, text);
    assert.equal(input.offset, "001");
  }
  assert.deepEqual(change("startTick", "000"), { field: "velocity", min: 1, max: 127 });
  assert.deepEqual([input.bar, input.beat, input.offset], [1, 1, 0]);
  change("velocity", "100");
  assert.deepEqual(change("startTick", "7679"), { field: "durationTicks", min: 1, max: 1 });
  assert.deepEqual(change("durationTicks", "1"), {
    pitch: 65,
    startTick: 7679,
    durationTicks: 1,
    velocity: 100,
  });
  assert.equal(note.startTick, 240);
});

it("resynchronizes the last edited position when undo restores the song length", () => {
  const project = createDefaultStudioProject();
  const track = project.tracks[0];
  const note = track.notes[1];
  const initial = openProject(project, {
    activeTrackId: track.id,
    selectedNoteIds: new Set([note.id]),
  });
  const short = editorReducer(initial, {
    type: "edit",
    edit: { type: "project", patch: { bars: 3 } },
  });
  const long = editorReducer(short, { type: "undo" });
  const again = editorReducer(long, { type: "redo" });
  for (const field of ["bar", "startTick"] as const) {
    let draft = noteDraft(short.project, note, null);
    draft = changeNoteDraft(short.project, draft, field, field === "bar" ? "4" : "6000");
    draft = changeNoteDraft(short.project, draft, "velocity", "90");
    for (const state of [short, long, again, long]) {
      draft = noteDraft(state.project, state.project.tracks[0].notes[1], draft);
      const result = resolveNoteInput(state.project, note, draft.values);
      if (state.project.bars === 3) {
        assert.ok("field" in result);
        assert.equal(result.field, field);
      } else {
        const { startTick, bar, beat, offset } = draft.values;
        assert.deepEqual([startTick, bar, beat, offset].map(Number), [6000, 4, 1, 240]);
        assert.deepEqual(result, { pitch: 64, startTick: 6000, durationTicks: 240, velocity: 90 });
      }
    }
  }
});

it("uses the last position edit when both become valid and keeps unfinished text", () => {
  const project = createDefaultStudioProject();
  const note = project.tracks[0].notes[1];
  const shorter = { ...project, bars: 3 };
  const initial = noteDraft(shorter, note, null);
  const metric = changeNoteDraft(shorter, initial, "bar", "4");
  const tick = changeNoteDraft(shorter, initial, "startTick", "6001");
  const tickLast = changeNoteDraft(shorter, metric, "startTick", "6001");
  const barLast = changeNoteDraft(shorter, tick, "bar", "4");
  assert.equal(noteDraft(project, note, tickLast).values.offset, 241);
  assert.equal(noteDraft(project, note, barLast).values.startTick, 6000);
  assert.ok("field" in resolveNoteInput(project, note, tickLast.values));
  for (const text of ["", "1e", "1.5"]) {
    const partial = changeNoteDraft(shorter, metric, "offset", text);
    const pending = changeNoteDraft(shorter, partial, "startTick", "6001");
    assert.equal(noteDraft(project, note, pending).values.offset, text);
    const incomplete = changeNoteDraft(shorter, initial, "startTick", text);
    const edited = changeNoteDraft(shorter, incomplete, "bar", "4");
    assert.equal(noteDraft(project, note, edited).values.startTick, text);
  }
});

it("recalculates the derived position across meter changes and partial beats", () => {
  const project = createDefaultStudioProject();
  const note = project.tracks[0].notes[1];
  const initial = noteDraft(project, note, null);
  const triple = { ...project, beatsPerBar: 3 };
  const fourthBeat = changeNoteDraft(project, initial, "startTick", "1680");
  const moved = noteDraft(triple, note, fourthBeat);
  assert.deepEqual([moved.values.bar, moved.values.beat, moved.values.offset], [2, 1, 240]);
  assert.deepEqual(noteDraft(project, note, moved).values, fourthBeat.values);
  const secondBar = changeNoteDraft(project, initial, "bar", "2");
  assert.equal(noteDraft(triple, note, secondBar).values.startTick, 1680);
  const partialBar = example();
  const imported = { ...partialBar.tracks[0].notes[0], durationTicks: 1 };
  const extended = { ...partialBar, bars: 3 };
  const last = changeNoteDraft(
    partialBar,
    noteDraft(partialBar, imported, null),
    "startTick",
    "339",
  );
  const pastEnd = changeNoteDraft(partialBar, last, "offset", "13");
  assert.deepEqual(resolveNoteInput(partialBar, imported, pastEnd.values), {
    field: "offset",
    min: 0,
    max: 12,
  });
  const valid = noteDraft(extended, imported, pastEnd);
  assert.equal(valid.values.startTick, 340);
  assert.deepEqual(
    resolveNoteInput(partialBar, imported, noteDraft(partialBar, imported, valid).values),
    { field: "offset", min: 0, max: 12 },
  );
});

it("drops drafts and validation errors when history restores another note or version", () => {
  const project = createDefaultStudioProject();
  const track = project.tracks[0];
  const [first, second] = track.notes;
  for (const original of [first, second]) {
    const start = openProject(project, {
      activeTrackId: track.id,
      selectedNoteIds: new Set([original.id]),
    });
    const edited = editorReducer(start, {
      type: "edit",
      edit: { type: "note", trackId: track.id, id: original.id, patch: { startTick: 360 } },
    });
    const selected = editorReducer(edited, { type: "selectNotes", ids: new Set([second.id]) });
    const note = selected.project.tracks[0].notes[1];
    const draft = changeNoteDraft(
      selected.project,
      noteDraft(selected.project, note, null),
      "velocity",
      "90",
    );
    const undone = editorReducer(selected, { type: "undo" });
    assert.deepEqual(undone.selectedNoteIds, new Set([original.id]));
    const restored = noteDraft(undone.project, original, draft);
    assert.deepEqual(restored.values, noteInput(project, original));
    const redone = editorReducer(undone, { type: "redo" });
    assert.equal(redone.project.tracks[0].notes[1], note);
    assert.deepEqual(
      noteDraft(redone.project, note, restored).values,
      noteInput(redone.project, note),
    );

    const invalid = { ...draft, values: { ...draft.values, startTick: "" }, submitted: true };
    assert.deepEqual(noteDraft(undone.project, original, invalid), restored);
  }
});

it("keeps unfinished input when another edit leaves the selected note untouched", () => {
  const project = createDefaultStudioProject();
  const track = project.tracks[0];
  const note = track.notes[1];
  const draft = changeNoteDraft(project, noteDraft(project, note, null), "offset", "");
  const edited = editorReducer(openProject(project), {
    type: "edit",
    edit: { type: "note", trackId: track.id, id: track.notes[0].id, patch: { velocity: 60 } },
  });
  assert.equal(noteDraft(edited.project, edited.project.tracks[0].notes[1], draft), draft);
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
  assert.deepEqual(resolve({ startTick: 339, bar: 2, beat: 3, offset: 12, durationTicks: 2 }), {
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
  let draft = noteDraft(project, note, null);
  draft = changeNoteDraft(project, draft, "pitch", "127");
  draft = changeNoteDraft(project, draft, "durationTicks", "50");
  draft = changeNoteDraft(project, draft, "velocity", "1");
  const { values: input } = changeNoteDraft(project, draft, "startTick", "290");
  assert.deepEqual([input.bar, input.beat, input.offset], [2, 2, 11]);
  const patch = resolveNoteInput(project, note, input);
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
