import assert from "node:assert/strict";
import { it } from "node:test";
import { editorReducer, openProject } from "./editor";
import { rememberStudioPosition, takeStudioEntry } from "./entry";
import { createDefaultStudioProject } from "./project";
import { StudioRecorder } from "./recorder";
import { StudioDraft } from "./storage";

const studio = new URL("https://example.test/studio");

it("keeps the position for the first held key finalized on exit, but not an untouched new project", () => {
  const project = createDefaultStudioProject();
  const draft = new StudioDraft(project);
  const track = project.tracks[1];
  const position = {
    activeTrackId: track.id,
    selectedNoteId: track.notes[0].id,
    tick: 720,
    viewerId: null,
  };
  const empty = { project: null, entries: [], revision: 0 };
  rememberStudioPosition(draft, position);
  assert.equal(takeStudioEntry(studio, empty).initialPosition, undefined);

  const recorder = new StudioRecorder(project, false, false);
  recorder.press(track.id, 64, 100, 0.5, 500);
  rememberStudioPosition(draft, position);
  const [edit] = recorder.finish(700);
  const recorded = editorReducer(openProject(project, position), { type: "edit", edit });
  const recovery = { ...empty, project: recorded.project, recovery: draft };
  const { initialPosition } = takeStudioEntry(studio, recovery);
  assert.deepEqual(initialPosition, position);
  const reopened = openProject(recorded.project, initialPosition);
  assert.equal(reopened.selectedNoteId, position.selectedNoteId);
  assert.equal(reopened.project.tracks[1].notes.length, track.notes.length + 1);
  assert.equal(reopened.past.length, 0);
  assert.equal(takeStudioEntry(studio, recovery).initialPosition, undefined);
});

it("uses only the current URL to distinguish an explicit import from returning to a saved remix", () => {
  const project = createDefaultStudioProject();
  const draft = new StudioDraft(project, 1);
  const library = { project, entries: [], revision: 1 };
  const position = {
    activeTrackId: project.tracks[0].id,
    selectedNoteId: null,
    tick: 480,
    viewerId: "viewer",
  };
  const url = new URL("?tune=source", studio);
  rememberStudioPosition(draft, position);
  assert.deepEqual(takeStudioEntry(url, library), { initialTuneId: "source" });
  url.searchParams.delete("tune");
  assert.equal(takeStudioEntry(url, library).initialPosition, undefined);
  rememberStudioPosition(draft, position);
  assert.deepEqual(takeStudioEntry(url, library), {
    initialTuneId: null,
    initialPosition: position,
  });
  for (const query of ["?resume=publish", "?tune=a&tune=b", "?tune="]) {
    rememberStudioPosition(draft, position);
    assert.deepEqual(takeStudioEntry(new URL(query, studio), library), { initialTuneId: null });
  }
});
