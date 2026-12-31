import assert from "node:assert/strict";
import { it } from "node:test";
import { audibleStudioTracks, createDefaultStudioProject } from "./project";
import { CENTER_PAN, editorReducer, openProject, parseMidiValue, type StudioEdit } from "./editor";
import { gridWindow } from "./grid";

it("restores only a valid selection on return without creating an edit or carrying it to another project", () => {
  const project = createDefaultStudioProject();
  const [first, second] = project.tracks;
  const selection = {
    activeTrackId: second.id,
    selectedNoteIds: new Set<string>([second.notes[0].id]),
  };
  const restored = openProject(project, selection);
  assert.equal(restored.activeTrackId, second.id);
  assert.deepEqual(restored.selectedNoteIds, selection.selectedNoteIds);
  assert.equal(restored.project, project);
  assert.deepEqual(restored.past, []);
  assert.deepEqual(restored.future, []);
  const switched = editorReducer(restored, { type: "open", project: createDefaultStudioProject() });
  assert.equal(switched.activeTrackId, first.id);
  assert.deepEqual(switched.selectedNoteIds, new Set());

  const missing = openProject(project, {
    activeTrackId: "missing",
    selectedNoteIds: new Set<string>([first.notes[0].id]),
  });
  assert.equal(missing.activeTrackId, first.id);
  assert.deepEqual(missing.selectedNoteIds, new Set());
  const wrongTrack = openProject(project, {
    ...selection,
    selectedNoteIds: new Set<string>([first.notes[0].id]),
  });
  assert.equal(wrongTrack.activeTrackId, second.id);
  assert.deepEqual(wrongTrack.selectedNoteIds, new Set());
  second.notes[0].startTick = project.ppq * project.beatsPerBar * project.bars;
  assert.deepEqual(openProject(project, selection).selectedNoteIds, new Set());
});

it("clears every solo as one edit and restores the latest mutes without rebuilding playback", () => {
  const project = createDefaultStudioProject();
  const [first, second, third] = project.tracks;
  const clear = { type: "edit", edit: { type: "clearSolos" } } as const;
  const initial = openProject(project);
  assert.equal(editorReducer(initial, clear), initial);
  const selected = editorReducer(initial, {
    type: "selectNotes",
    ids: new Set([first.notes[0].id]),
  });
  const edit = (
    state: typeof initial,
    trackId: string,
    patch: { muted?: boolean; solo?: boolean },
  ) => editorReducer(state, { type: "edit", edit: { type: "track", trackId, patch } });
  const audible = (state: typeof initial) =>
    audibleStudioTracks(state.project.tracks).map((track) => track.id);
  const muted = edit(selected, first.id, { muted: true });
  assert.deepEqual(audible(muted), [second.id, third.id]);
  const solos = edit(edit(muted, first.id, { solo: true }), second.id, { solo: true });
  const before = edit(solos, second.id, { muted: true });
  assert.deepEqual(audible(before), [first.id, second.id]);
  const after = editorReducer(before, clear);
  assert.deepEqual(audible(after), [third.id]);
  assert.equal(after.past.length, before.past.length + 1);
  assert.equal(after.activeTrackId, first.id);
  assert.deepEqual(after.selectedNoteIds, new Set([first.notes[0].id]));
  assert.equal(after.performance, initial.performance);
  assert.equal(after.project.tracks[2], third);
  assert.equal(editorReducer(after, clear), after);
  const undo = editorReducer(after, { type: "undo" });
  assert.equal(undo.project, before.project);
  assert.equal(editorReducer(undo, { type: "redo" }).project, after.project);
});

it("requests only the notes restored by history, not unchanged selections or manual input", () => {
  const project = createDefaultStudioProject();
  const { id: trackId, notes } = project.tracks[0];
  const [a, b] = notes;
  const selected = editorReducer(openProject(project), {
    type: "selectNotes",
    ids: new Set([a.id, b.id]),
  });
  const removed = editorReducer(selected, {
    type: "edit",
    edit: { type: "deleteNote", id: a.id, trackId },
  });
  const restored = editorReducer(removed, { type: "undo" });
  assert.deepEqual(restored.revealNotes, [a]);
  assert.equal(editorReducer(restored, { type: "redo" }).revealNotes, undefined);
  const moved = editorReducer(restored, {
    type: "edit",
    edit: { type: "note", id: b.id, trackId, patch: { startTick: 1234 } },
  });
  const back = editorReducer(moved, { type: "undo" });
  assert.deepEqual(back.revealNotes, [b]);
  assert.equal(editorReducer(back, { type: "redo" }).revealNotes?.[0].startTick, 1234);
  const insert = { type: "insert" as const, trackId, notes: [{ ...a, id: "new" }] };
  const manual = editorReducer(selected, { type: "edit", edit: { ...insert, select: true } });
  assert.equal(manual.revealNotes, undefined);
  const paste = editorReducer(selected, { type: "edit", edit: { ...insert, select: "reveal" } });
  assert.deepEqual(paste.revealNotes, insert.notes);
  const tempo = editorReducer(paste, {
    type: "edit",
    edit: { type: "project", patch: { bpm: 95 } },
  });
  assert.equal(editorReducer(tempo, { type: "undo" }).revealNotes, undefined);
});

it("keeps notes beyond a shortened partial cell out of the selection but restores them on undo", () => {
  const project = createDefaultStudioProject();
  Object.assign(project, { ppq: 480, beatsPerBar: 3, beatUnit: 8, gridDivision: 4 });
  const note = project.tracks[0].notes[0];
  note.startTick = 800;
  const selected = editorReducer(openProject(project), {
    type: "selectNotes",
    ids: new Set([note.id]),
  });
  const short = editorReducer(selected, {
    type: "edit",
    edit: { type: "project", patch: { bars: 1 } },
  });
  assert.deepEqual(short.selectedNoteIds, new Set());
  assert.equal(gridWindow(short.project, 0, 0, 1200).lastTick, 720);
  assert.equal(short.project.tracks, project.tracks);
  assert.deepEqual(editorReducer(short, { type: "undo" }).selectedNoteIds, new Set([note.id]));
});

it("keeps selection and immutable project data when undoing track and note operations", () => {
  const project = createDefaultStudioProject();
  const [track] = project.tracks;
  const id = track.notes[0].id;
  const selected = editorReducer(openProject(project), { type: "selectNotes", ids: new Set([id]) });
  const removed = editorReducer(selected, {
    type: "edit",
    edit: { type: "deleteNote", trackId: track.id, id },
  });
  assert.deepEqual(removed.selectedNoteIds, new Set());
  assert.equal(removed.project.tracks[0].notes.length, track.notes.length - 1);
  assert.equal(removed.project.tracks[1], project.tracks[1]);
  const undo = editorReducer(removed, { type: "undo" });
  assert.deepEqual(undo.selectedNoteIds, new Set([id]));
  assert.equal(undo.project, project);
  const deleted = editorReducer(undo, {
    type: "edit",
    edit: { type: "deleteTrack", trackId: track.id },
  });
  assert.deepEqual(deleted.selectedNoteIds, new Set());
  assert.equal(deleted.activeTrackId, project.tracks[1].id);
  assert.equal(editorReducer(deleted, { type: "redo" }), deleted);
  const back = editorReducer(deleted, { type: "undo" });
  assert.equal(back.activeTrackId, track.id);
  assert.deepEqual(back.selectedNoteIds, new Set([id]));
  assert.equal(editorReducer(back, { type: "redo" }).project, deleted.project);
});

it("deletes only the targeted note and preserves a different selection through undo and redo", () => {
  const project = createDefaultStudioProject();
  const [track, other] = project.tracks;
  const [selected, target] = track.notes;
  const before = editorReducer(openProject(project), {
    type: "selectNotes",
    ids: new Set([selected.id]),
  });
  const after = editorReducer(before, {
    type: "edit",
    edit: { type: "deleteNote", trackId: track.id, id: target.id },
  });
  assert.deepEqual(after.selectedNoteIds, new Set([selected.id]));
  assert.deepEqual(
    after.project.tracks[0].notes,
    track.notes.filter((note) => note !== target),
  );
  assert.equal(after.project.tracks[1], other);
  const undo = editorReducer(after, { type: "undo" });
  assert.equal(undo.project, project);
  assert.deepEqual(undo.selectedNoteIds, new Set([selected.id]));
  const redo = editorReducer(undo, { type: "redo" });
  assert.equal(redo.project, after.project);
  assert.deepEqual(redo.selectedNoteIds, new Set([selected.id]));
});

it("accepts only complete decimal volume and pan values in the MIDI range", () => {
  assert.equal(parseMidiValue("0"), 0);
  assert.equal(parseMidiValue("064"), 64);
  assert.equal(parseMidiValue("127"), 127);
  assert.equal(parseMidiValue("０"), 0);
  assert.equal(parseMidiValue("　１2７　"), 127);
  for (const text of ["４５", "4５", "４5", " 45 ", "４５\r\n", "\t4５\n"])
    assert.equal(parseMidiValue(text), 45);
  for (const text of [
    "　",
    "１２８",
    "4 ５",
    "４\r\n5",
    "４\t５",
    "＋１",
    "－１",
    "１．５",
    "１e２",
    "四五",
    "④⑤",
    "²",
  ])
    assert.equal(parseMidiValue(text), null);
  for (const text of ["", " ", "-1", "+1", "1.5", "1e2", "4x2", "1\n2", "128", "9".repeat(500)])
    assert.equal(parseMidiValue(text), null);
});

it("accepts mixed-width MIDI attack velocities and rejects note-off values", () => {
  assert.equal(parseMidiValue("　１2７\r\n", 1), 127);
  assert.equal(parseMidiValue("０1", 1), 1);
  for (const text of ["0", "００", "１２8", "1.5", "", "1\n2", "１ ２"])
    assert.equal(parseMidiValue(text, 1), null);
});

it("undoes volume, pan and returning to center separately and ignores a repeated reset", () => {
  const initial = openProject(createDefaultStudioProject());
  const trackId = initial.activeTrackId;
  let state = initial;
  function edit(patch: { volume?: number; pan?: number }) {
    state = editorReducer(state, { type: "edit", edit: { type: "track", trackId, patch } });
  }
  edit({ volume: 0 });
  edit({ pan: 127 });
  edit({ pan: CENTER_PAN });
  edit({ pan: CENTER_PAN });
  assert.equal(state.project.tracks[0].pan, 64);
  assert.equal(state.past.length, 3);
  const right = editorReducer(state, { type: "undo" });
  assert.equal(right.project.tracks[0].pan, 127);
  assert.equal(editorReducer(right, { type: "redo" }).project, state.project);
  const quiet = editorReducer(right, { type: "undo" });
  assert.equal(quiet.project.tracks[0].volume, 0);
  assert.equal(quiet.project.tracks[0].pan, 64);
  assert.equal(editorReducer(quiet, { type: "undo" }).project, initial.project);
});

it("groups one slider gesture and one rename without losing redo on a no-op", () => {
  const project = createDefaultStudioProject();
  let state = openProject(project);
  function edit(action: StudioEdit, group: string) {
    state = editorReducer(state, { type: "edit", edit: action, group });
  }
  edit({ type: "project", patch: { title: "A" } }, "title");
  edit({ type: "project", patch: { title: "AB" } }, "title");
  const trackId = project.tracks[0].id;
  for (let volume = 0; volume <= 75; volume++)
    edit({ type: "track", trackId, patch: { volume } }, "vol");
  state = editorReducer(state, { type: "endGroup" });
  edit({ type: "track", trackId, patch: { volume: 85 } }, "vol");
  assert.equal(state.past.length, 3);
  state = editorReducer(state, { type: "undo" });
  edit({ type: "track", trackId, patch: { volume: 75 } }, "vol");
  assert.equal(state.future.length, 1);
  assert.equal(state.project.tracks[0].volume, 75);
  assert.equal(state.project.title, "AB");
  assert.equal(
    editorReducer(editorReducer(state, { type: "undo" }), { type: "undo" }).project,
    project,
  );
});

it("bounds history per project and discards stale edits after opening another", () => {
  const initial = openProject(createDefaultStudioProject());
  let state = initial;
  for (let i = 0; i < 50; i++)
    state = editorReducer(state, {
      type: "edit",
      edit: { type: "project", patch: { title: String(i) } },
    });
  assert.equal(state.past.length, 40);
  state = editorReducer(state, { type: "undo" });
  assert.equal(state.future.length, 1);
  const next = editorReducer(state, { type: "open", project: { ...initial.project, id: "other" } });
  assert.equal(next.past.length, 0);
  assert.equal(next.future.length, 0);
  assert.equal(
    editorReducer(next, { type: "edit", edit: { type: "deleteTrack", trackId: "missing" } }),
    next,
  );
});

it("keeps manual changes immediate when multiple edits reach playback together", () => {
  const project = createDefaultStudioProject();
  const [track] = project.tracks;
  const trackId = track.id;
  let state = openProject(project);
  const before = state.performance;
  function edit(edit: StudioEdit, group?: symbol) {
    state = editorReducer(state, { type: "edit", edit, group });
  }
  edit({ type: "project", patch: { title: "New title" } });
  edit({ type: "track", trackId, patch: { muted: true } });
  assert.equal(state.performance, before);
  const group = Symbol("take");
  const record = (id: string) =>
    edit({ type: "insert", trackId, notes: [{ ...track.notes[0], id }] }, group);
  record("first");
  assert.notEqual(state.performance, before);
  assert.equal(state.performance.manualRevision, before.manualRevision);
  edit({ type: "track", trackId, patch: { volume: 0 } });
  record("second");
  assert.equal(state.performance.project.tracks[0].volume, 0);
  assert.notEqual(state.performance.manualRevision, before.manualRevision);
  const after = state.performance;
  const undo = editorReducer(state, { type: "undo" });
  assert.notEqual(undo.performance.manualRevision, after.manualRevision);
  assert.notEqual(
    editorReducer(undo, { type: "redo" }).performance.manualRevision,
    undo.performance.manualRevision,
  );
});
