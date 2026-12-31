import assert from "node:assert/strict";
import { it } from "node:test";
import { createMidiSong, encodeSmf, parseSmf, tempoEvent } from "@/lib/midi";
import { STUDIO_PRESET_OPTIONS, midiSongToStudioProject, studioProjectToMidiSong } from "./project";
import { StudioRecorder } from "./recorder";
import { editorReducer, openProject } from "./editor";
import { snapshotProject, restoreProject } from "./snapshot";

function sheet() {
  return midiSongToStudioProject(
    createMidiSong({
      format: 0,
      division: 480,
      tracks: [
        {
          events: [tempoEvent(0, 500000), tempoEvent(480, 1000000)],
          endTick: 960,
        },
      ],
    }),
  );
}

it("records elapsed ticks across tempo changes and retains attack and release velocity in a saved SMF", () => {
  const project = sheet();
  const recorder = new StudioRecorder(project, false, false);
  const state = openProject(project);
  const release = recorder.press(state.activeTrackId, 65, 113, 0.25, 350)!;
  const edit = release(1100, 37)!;
  assert.equal(release(1400, 50), undefined);
  assert.deepEqual(edit.notes, [
    {
      id: edit.notes[0].id,
      startTick: 240,
      durationTicks: 480,
      pitch: 65,
      velocity: 113,
      releaseVelocity: 37,
    },
  ]);
  const next = editorReducer(state, { type: "edit", edit, group: recorder.group });
  const restored = restoreProject(structuredClone(snapshotProject(next.project)));
  const output = parseSmf(encodeSmf(studioProjectToMidiSong(restored)));
  assert.equal(output.tracks[0].notes[0].startTime, 0.25);
  assert.equal(output.tracks[0].notes[0].duration, 0.75);
  assert.deepEqual(output.document.tracks[0].events.at(-1), {
    tick: 720,
    type: "noteOff",
    pitch: 65,
    channel: 0,
    velocity: 37,
  });
});

it("snaps only the attack and keeps short and long notes separate", () => {
  const recorder = new StudioRecorder(sheet(), false, true);
  const first = recorder.press("part", 60, 127, 0.27, 370)!;
  const second = recorder.press("part", 61, 59, 0.28, 380)!;
  const a = first(470, 0)!.notes[0];
  const b = second(580, 0)!.notes[0];
  assert.deepEqual(
    [a.startTick, a.durationTicks, b.startTick, b.durationTicks],
    [240, 96, 240, 192],
  );
  assert.equal(recorder.press("part", 62, 90, 0.325, 425)!(425, 0)!.notes[0].durationTicks, 1);
});

it("splits a held key at the seam and bounds multi-loop holds to one cycle", () => {
  const recorder = new StudioRecorder(sheet(), true, false);
  const split = recorder.press("part", 64, 80, 4.25, 4350)!(4850, 55)!;
  assert.deepEqual(
    split.notes.map((n) => [n.startTick, n.durationTicks, n.releaseVelocity]),
    [
      [840, 120, undefined],
      [0, 240, 55],
    ],
  );
  const full = recorder.press("part", 63, 110, 0.25, 350)!(500500, 0)!;
  assert.deepEqual(
    full.notes.map((n) => [n.startTick, n.durationTicks]),
    [
      [240, 720],
      [0, 240],
    ],
  );
  const next = new StudioRecorder(sheet(), true, true).press("part", 62, 60, 1.49, 1590)!(1700, 0)!;
  assert.deepEqual(
    next.notes.map((n) => [n.startTick, n.durationTicks]),
    [[0, 101]],
  );
});

it("closes remaining keys on their original tracks once and undoes a take in one operation", () => {
  let state = openProject(sheet());
  state = editorReducer(state, {
    type: "edit",
    edit: { type: "addTrack", id: "other", preset: STUDIO_PRESET_OPTIONS[0] },
  });
  state = editorReducer(state, { type: "selectTrack", id: state.project.tracks[0].id });
  const before = state;
  const input = new StudioRecorder(state.project, false, false);
  const a = state.project.tracks[0].id;
  const release = input.press(a, 70, 100, 0.25, 350)!;
  const insert = release(850, 0)!;
  state = editorReducer(state, { type: "edit", edit: insert, group: input.group });
  state = editorReducer(state, { type: "selectNotes", ids: new Set([insert.notes[0].id]) });
  state = editorReducer(state, { type: "selectTrack", id: "other" });
  state = editorReducer(state, { type: "endGroup" });
  const held = input.press(state.activeTrackId, 65, 110, 1, 1100)!;
  for (const edit of input.finish(1800, true))
    state = editorReducer(state, { type: "edit", edit, group: input.group });
  assert.deepEqual(
    state.project.tracks.map((t) => t.notes.map((n) => [n.pitch, n.durationTicks])),
    [[[70, 360]], [[65, 240]]],
  );
  assert.deepEqual(input.finish(2100), []);
  assert.equal(held(2100, 5), undefined);
  assert.equal(editorReducer(state, { type: "undo" }).project, before.project);
});

it("does not wrap a non-looping take or accept invalid timing", () => {
  const recorder = new StudioRecorder(sheet(), false, false);
  for (const time of [1.5, 1.51, Infinity, -1, NaN])
    assert.equal(recorder.press("track", 60, 90, time, 100), undefined);
  const note = recorder.press("track", 60, 90, 1.25, 1350)!(2100, 0)!.notes[0];
  assert.deepEqual([note.startTick, note.durationTicks], [840, 120]);
});

it("measures a release while the audio context still reports position zero", () => {
  const input = new StudioRecorder(sheet(), false, false);
  const release = input.press("track", 60, 70, 0, 3500)!;
  assert.equal(release(3800, 64)!.notes[0].durationTicks, 288);
});

it("uses the audible clock before a pending tempo edit and splits elapsed time at the update", () => {
  const before = sheet();
  before.bars = 2;
  const after = { ...before, bpm: before.bpm * 2 };
  const input = new StudioRecorder(after, false, false, before);
  const early = input.press("a", 50, 70, 0.125, 1000)!(1125, 0)!.notes[0];
  assert.deepEqual([early.startTick, early.durationTicks], [120, 120]);
  const crossing = input.press("a", 51, 70, 0.125, 1200)!;
  input.synchronize(1325);
  input.synchronize(1450);
  const held = crossing(1450, 0)!.notes[0];
  assert.deepEqual([held.startTick, held.durationTicks], [120, 360]);
  const next = input.press("a", 52, 70, 0.125, 1450)!(1512.5, 0)!.notes[0];
  assert.deepEqual([next.startTick, next.durationTicks], [240, 120]);
});

it("keeps a late non-looping press when a faster first tempo is not audible yet", () => {
  const before = sheet();
  const after = { ...before, bpm: 240 };
  const input = new StudioRecorder(after, false, false, before);
  const tail = input.press("a", 60, 90, 1.375, 1500)!(1562.5, 53)!.notes[0];
  assert.deepEqual([tail.startTick, tail.durationTicks, tail.releaseVelocity], [900, 30, 53]);
  const looping = new StudioRecorder(after, true, false, before);
  const split = looping.press("a", 60, 90, 2.875, 1500)!(1750, 42)!.notes;
  assert.deepEqual(
    split.map((n) => [n.startTick, n.durationTicks]),
    [
      [900, 60],
      [0, 120],
    ],
  );
});
