import assert from "node:assert/strict";
import { it } from "node:test";
import { createMidiSong, encodeSmf, parseSmf } from "@/lib/midi";
import { editorReducer, openProject, type EditorState } from "./editor";
import {
  createDefaultStudioProject,
  getTotalTicks,
  midiSongToStudioProject,
  studioProjectToMidiSong,
} from "./project";
import {
  copyNotes,
  pasteNotes,
  selectionSession,
  selectRectangle,
  shiftError,
  type NoteShift,
} from "./selection";
import { restoreProject, snapshotProject } from "./snapshot";
import { StudioRecorder } from "./recorder";

function select(state: EditorState, ...ids: string[]) {
  return editorReducer(state, { type: "selectNotes", ids: new Set(ids) });
}
function edit(state: EditorState, change: NoteShift | "delete") {
  return editorReducer(state, {
    type: "edit",
    edit: { type: "selection", trackId: state.activeTrackId, ids: state.selectedNoteIds, change },
  });
}

it("preserves the initial selection and remembers the confirmed viewer across failed checks", () => {
  const pending = selectionSession(undefined, undefined, 0, false);
  for (const viewer of [null, "viewer"]) {
    const confirmed = selectionSession(pending, viewer, 0, false);
    assert.equal(confirmed.key, pending.key);
    const offline = selectionSession(confirmed, undefined, 0, false);
    assert.equal(selectionSession(offline, viewer, 0, false).key, pending.key);
    assert.notEqual(selectionSession(offline, "other", 0, false).key, pending.key);
    assert.notEqual(selectionSession(offline, undefined, 1, false).key, pending.key);
    assert.notEqual(selectionSession(offline, undefined, 0, true).key, pending.key);
  }
  const signedOut = selectionSession(pending, undefined, 1, false);
  assert.notEqual(signedOut.key, pending.key);
  assert.notEqual(selectionSession(signedOut, "viewer", 1, false).key, signedOut.key);
});

it("discards a previous viewer's selection in both history directions without losing edits", () => {
  const project = createDefaultStudioProject();
  const first = select(openProject(project), project.tracks[0].notes[0].id);
  const second = edit(first, { ticks: 120, pitch: 0 });
  const third = edit(second, { ticks: 120, pitch: 0 });
  const current = editorReducer(third, { type: "undo" });
  const cleared = editorReducer(current, { type: "resetSelection" });
  assert.equal(cleared.selectedNoteIds.size, 0);
  assert.equal(cleared.revealNotes, undefined);
  for (const [type, expected] of [
    ["undo", first],
    ["redo", third],
  ] as const) {
    const next = editorReducer(cleared, { type });
    assert.equal(next.project, expected.project);
    assert.equal(next.selectedNoteIds.size, 0);
  }
});

it("includes crossing notes, excludes touching edges and uses only the requested rows", () => {
  const [track] = createDefaultStudioProject().tracks;
  const n = track.notes[0];
  const notes = [
    n,
    { ...n, id: "point", durationTicks: 0, startTick: 10 },
    { ...n, id: "left", durationTicks: 10 },
    { ...n, id: "right", startTick: 20 },
    { ...n, id: "drum", pitch: n.pitch + 2 },
  ];
  assert.deepEqual(
    selectRectangle(notes, new Set([n.pitch]), 10, 20, new Set(["kept"])),
    new Set(["kept", n.id, "point"]),
  );
});

it("keeps the complete selection across undo, filters on shortening and never edits stale IDs", () => {
  const project = createDefaultStudioProject();
  const [track, other] = project.tracks;
  const [a, b, c] = track.notes;
  b.startTick = 2300;
  const initial = openProject(project);
  const state = select(initial, b.id, a.id, b.id, other.notes[0].id, "missing");
  assert.deepEqual(state.selectedNoteIds, new Set([a.id, b.id]));
  assert.equal(state.project, initial.project);
  assert.equal(state.performance, initial.performance);
  assert.equal(state.past.length, 0);
  const short = editorReducer(state, {
    type: "edit",
    edit: { type: "project", patch: { bars: 1 } },
  });
  assert.deepEqual(short.selectedNoteIds, new Set([a.id]));
  assert.equal(short.project.tracks[0].notes, track.notes);
  assert.deepEqual(editorReducer(short, { type: "undo" }).selectedNoteIds, state.selectedNoteIds);
  const right = editorReducer(state, {
    type: "edit",
    edit: { type: "deleteNote", trackId: track.id, id: b.id },
  });
  assert.deepEqual(right.selectedNoteIds, new Set([a.id]));
  const stale = editorReducer(right, {
    type: "edit",
    edit: { type: "selection", trackId: track.id, ids: state.selectedNoteIds, change: "delete" },
  });
  assert.equal(stale, right);
  const erased = edit(state, "delete");
  assert.equal(erased.project.tracks[0].notes[0], c);
  assert.equal(erased.selectedNoteIds.size, 0);
  const back = editorReducer(erased, { type: "undo" });
  assert.deepEqual(back.selectedNoteIds, state.selectedNoteIds);
  assert.equal(back.project, project);
  const again = select(back, c.id);
  assert.equal(editorReducer(again, { type: "redo" }).project, erased.project);
  assert.equal(editorReducer(again, { type: "selectTrack", id: other.id }).selectedNoteIds.size, 0);
});

it("refuses partial moves or invalid velocity without losing redo, interval or release velocity", () => {
  const project = createDefaultStudioProject();
  const [track] = project.tracks;
  const [a, b, c] = track.notes;
  Object.assign(a, { pitch: 0, startTick: 0, releaseVelocity: 7 });
  Object.assign(b, {
    pitch: 126,
    startTick: getTotalTicks(project) - b.durationTicks - 1,
    releaseVelocity: 85,
  });
  const state = select(openProject(project), a.id, b.id);
  const valid = edit(state, { pitch: 1, ticks: 1, velocity: 1 });
  assert.equal(valid.performance.manualRevision, 1);
  assert.equal(valid.past.length, 1);
  assert.deepEqual(
    valid.project.tracks[0].notes.slice(0, 2),
    [a, b].map((n) => ({ ...n, pitch: n.pitch + 1, startTick: n.startTick + 1, velocity: 1 })),
  );
  assert.equal(valid.project.tracks[0].notes[2], c);
  const undone = editorReducer(valid, { type: "undo" });
  for (const change of [
    { ticks: -1 },
    { ticks: 2 },
    { ticks: Infinity },
    { pitch: -1 },
    { pitch: 2 },
    { pitch: 0.5 },
    { velocity: 0 },
    { velocity: 128 },
    { velocity: NaN },
    { velocity: 1.5 },
    {},
  ])
    assert.equal(edit(undone, { ticks: 0, pitch: 0, ...change }), undone);
  assert.deepEqual(editorReducer(undone, { type: "redo" }).project, valid.project);
  assert.equal(
    edit(valid, { ticks: 0, pitch: 0, velocity: 127 }).project.tracks[0].notes[0].velocity,
    127,
  );
});

it("duplicates independent imported attacks and releases across tracks and ports", () => {
  const port = { type: "meta" as const, metaType: 0x21, tick: 0, data: Uint8Array.of(3) };
  const on = { type: "noteOn" as const, pitch: 57, tick: 11, velocity: 1, channel: 4 };
  const off = { ...on, type: "noteOff" as const, tick: 38, velocity: 73 };
  const project = midiSongToStudioProject(
    createMidiSong({
      format: 1,
      division: 97,
      tracks: [
        { endTick: 400, events: [port, on, { ...on, tick: 44, velocity: 127 }] },
        { endTick: 400, events: [port, off, { ...off, tick: 83, velocity: 19 }] },
        { endTick: 400, events: [on, off] },
      ],
    }),
  );
  const track = project.tracks.find((t) => t.port === 3)!;
  const ids = new Set(track.notes.map((n) => n.id));
  const state = openProject(project, { activeTrackId: track.id, selectedNoteIds: ids });
  const copy = copyNotes(project, track, ids)!;
  assert.equal(copy.end, 83);
  const notes = pasteNotes(project, copy, copy.end);
  assert.ok(Array.isArray(notes));
  assert.deepEqual(
    notes.map((n) => [n.startTick, n.durationTicks, n.velocity, n.releaseVelocity]),
    [
      [83, 27, 1, 73],
      [116, 39, 127, 19],
    ],
  );
  const repeat = pasteNotes(project, copy, 328);
  assert.ok(Array.isArray(repeat));
  assert.equal(new Set([...track.notes, ...notes, ...repeat].map((n) => n.id)).size, 6);
  for (const at of [-1, 0.5, 329, 400, Number.NaN])
    assert.equal(pasteNotes(project, copy, at), "pasteTimeError");
  const after = editorReducer(state, {
    type: "edit",
    edit: { type: "insert", trackId: track.id, notes, select: true },
  });
  assert.deepEqual(after.selectedNoteIds, new Set(notes.map((n) => n.id)));
  const undo = editorReducer(after, { type: "undo" });
  assert.deepEqual(undo.selectedNoteIds, ids);
  assert.equal(editorReducer(undo, { type: "redo" }).project, after.project);
  const restored = restoreProject(structuredClone(snapshotProject(after.project)));
  const song = parseSmf(encodeSmf(studioProjectToMidiSong(restored)));
  assert.deepEqual(song.document.tracks[1].events, [port, off, { ...off, tick: 83, velocity: 19 }]);
  assert.deepEqual(song.document.tracks[2].events, [on, off]);
  assert.deepEqual(
    song.document.tracks[0].events
      .filter((e) => e.type === "noteOff")
      .map((e) => [e.tick, e.velocity]),
    [
      [110, 73],
      [155, 19],
    ],
  );
  const imported = midiSongToStudioProject(song);
  assert.equal(imported.tracks.find((t) => t.port === 3)!.notes.length, 4);
  assert.deepEqual(
    encodeSmf(studioProjectToMidiSong(edit(after, "delete").project)),
    encodeSmf(studioProjectToMidiSong(project)),
  );
});

it("keeps zero-length originals and cropped releases unchanged and does not paste a partial group", () => {
  const project = createDefaultStudioProject();
  const [track] = project.tracks;
  const [a, b] = track.notes;
  a.durationTicks = 0;
  b.durationTicks = getTotalTicks(project);
  const state = select(openProject(project), a.id, b.id);
  const changed = edit(state, { pitch: 1, ticks: 0, velocity: 67 });
  assert.deepEqual(
    changed.project.tracks[0].notes.slice(0, 2).map((n) => n.durationTicks),
    [0, b.durationTicks],
  );
  assert.equal(
    shiftError(track, state.selectedNoteIds, getTotalTicks(project), { ticks: 1, pitch: 0 }),
    "shiftTimeError",
  );
  const clip = copyNotes(project, track, state.selectedNoteIds)!;
  assert.equal(pasteNotes(project, clip, 0), "pasteZeroError");
});

it("groups an uninterrupted recording across selection and copy, then separates a manual move", () => {
  const project = createDefaultStudioProject();
  const take = new StudioRecorder(project, false, false);
  const [track] = project.tracks;
  let state = openProject(project);
  for (const start of [0, 250]) {
    const release = take.press(track.id, 60, 90, start / 1000, start)!;
    state = editorReducer(state, {
      type: "edit",
      edit: release(start + 100, 50)!,
      group: take.group,
    });
    state = select(state, ...track.notes.slice(0, 2).map((n) => n.id));
    assert.ok(copyNotes(state.project, state.project.tracks[0], state.selectedNoteIds));
  }
  assert.equal(state.past.length, 1);
  assert.equal(state.performance.manualRevision, 0);
  const moved = edit(state, { ticks: 90, pitch: 1 });
  assert.equal(moved.performance.manualRevision, 1);
  assert.equal(editorReducer(moved, { type: "undo" }).project, state.project);
  assert.equal(editorReducer(state, { type: "undo" }).project, project);
});

it("keeps same-key releases independent when pasting over existing notes and moving the originals", () => {
  const project = createDefaultStudioProject(),
    track = project.tracks[0];
  const a = { ...track.notes[0], durationTicks: 80, releaseVelocity: 61 };
  const b = { ...a, id: "custom", startTick: 12, durationTicks: 14, releaseVelocity: 2 };
  track.notes = [a, b];
  const selected = select(openProject(project), a.id, b.id);
  const clip = copyNotes(project, track, selected.selectedNoteIds)!;
  const moved = edit(selected, { ticks: 6, pitch: 0 });
  const notes = pasteNotes(moved.project, clip, 0);
  assert.ok(Array.isArray(notes));
  const pasted = editorReducer(moved, {
    type: "edit",
    edit: { type: "insert", trackId: track.id, notes, select: true },
  });
  const restored = restoreProject(structuredClone(snapshotProject(pasted.project)));
  const song = studioProjectToMidiSong(restored);
  assert.deepEqual(
    song.tracks[1].notes.map((note) => [note.startTick, note.durationTicks]),
    [
      [0, 80],
      [6, 80],
      [12, 14],
      [18, 14],
    ],
  );
  assert.deepEqual(
    song.document.tracks[1].events
      .filter((e) => e.type === "noteOff")
      .map((e) => [e.tick, e.velocity]),
    [
      [26, 2],
      [32, 2],
      [80, 61],
      [86, 61],
    ],
  );
  assert.deepEqual(
    editorReducer(pasted, { type: "undo" }).selectedNoteIds,
    selected.selectedNoteIds,
  );
});
