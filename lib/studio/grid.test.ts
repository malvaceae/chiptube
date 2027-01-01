import assert from "node:assert/strict";
import { it } from "node:test";
import { ToolItem, toolTrigger } from "@/app/studio/tool-panel";
import { initialOctave, keyRows } from "@/app/studio/_piano-roll/keyboard";
import { createMidiSong, timeSignatureEvent, tempoEvent } from "@/lib/midi";
import {
  midiSongToStudioProject,
  createDefaultStudioProject,
  getTotalTicks,
  nextStudioChannel,
  quantizeTick,
  studioTempoMap,
} from "./project";
import {
  canExpandRoll,
  dragPreview,
  studioViewport,
  visibleControlsHeight,
  selectedNoteScroll,
  coveredNoteScroll,
  selectionBox,
  selectionView,
  createZoomWheel,
  firstNote,
  zoomScroll,
  zoomValue,
  noteSpan,
  noteInView,
  notesInView,
  playheadLeft,
  gridWindow,
  measureAt,
  moveRuler,
  panPosition,
  isNoteDeleteKey,
  rightClickTarget,
} from "./grid";

it("fits whole controls above the ruler and scrolls oversized groups", () => {
  assert.equal(visibleControlsHeight(95, [49, 46]), 95);
  assert.equal(visibleControlsHeight(94, [49, 46]), 49);
  assert.equal(visibleControlsHeight(88, [56, 56, 56]), 56);
  assert.equal(visibleControlsHeight(112, [56, 56, 56]), 112);
  assert.equal(visibleControlsHeight(130, [56, 56]), 112);
  assert.equal(visibleControlsHeight(40, [56]), 40);
  assert.equal(visibleControlsHeight(96, [56, 180, 56]), 96);
  assert.equal(visibleControlsHeight(96, [56, 56, 92]), 92);
});

it("offers more room only on short landscape touch screens", () => {
  for (const [width, height] of [
    [480, 320],
    [568, 320],
    [820, 375],
    [959, 480],
  ] as const) {
    assert.ok(canExpandRoll({ width, height }, true));
    assert.ok(!canExpandRoll({ width, height }, false));
  }
  for (const [width, height] of [
    [375, 812],
    [479, 320],
    [480, 480],
    [820, 481],
    [960, 375],
  ] as const) {
    assert.ok(!canExpandRoll({ width, height }, true));
  }
});

it("keeps timing inputs visible when a keyboard shortens the viewport, but accepts rotation", () => {
  const tall = studioViewport(undefined, 600, 820, false);
  const typing = studioViewport(tall, 600, 364, true);
  assert.ok(!canExpandRoll(typing, true));
  const rotated = studioViewport(typing, 820, 375, true);
  assert.ok(canExpandRoll(rotated, true));
  assert.ok(!canExpandRoll(studioViewport(rotated, 820, 600, false), true));
});

it("reveals only the clipped part of a selected note on layout changes", () => {
  assert.equal(selectedNoteScroll(159, 16, 177), 0);
  assert.equal(selectedNoteScroll(159, 16, 131), 46);
  assert.equal(selectedNoteScroll(-3.5, 16, 131), -6);
  assert.equal(selectedNoteScroll(2, 16, 20), 0);
  assert.equal(selectedNoteScroll(94, 22, 20), 95);
  assert.equal(selectedNoteScroll(94, 22, 0), 0);
});

it("reveals a note only when the new footer completely covers it without manual scrolling", () => {
  const before = { left: 14, top: 576, available: 74 };
  const after = { ...before, available: 26 };
  assert.equal(coveredNoteScroll(50, 22, before, after), 48);
  assert.equal(coveredNoteScroll(26, 22, before, after), 24);
  assert.equal(coveredNoteScroll(25, 22, before, after), 0);
  assert.equal(coveredNoteScroll(74, 22, before, after), 0);
  assert.equal(coveredNoteScroll(50, 22, before, before), 0);
  assert.equal(coveredNoteScroll(50, 22, before, { ...after, top: 575 }), 0);
  assert.equal(coveredNoteScroll(50, 22, before, { ...after, left: 15 }), 0);
});

it("clips a marquee at the visible keys, ruler and footer after scrolling", () => {
  const view = { left: 240, top: 18, right: 600, bottom: 82, rowHeight: 20 };
  const start = { left: 300, top: 55 };
  assert.deepEqual(selectionBox(start, 700, 190, view), {
    left: 300,
    top: 55,
    right: 600,
    bottom: 82,
    first: 2,
    after: 4,
  });
  assert.deepEqual(selectionBox(start, 200, -10, view), {
    left: 240,
    top: 18,
    right: 300,
    bottom: 55,
    first: 1,
    after: 3,
  });
  assert.equal(selectionBox(start, 500, 90, { ...view, bottom: 83 }).after, 5);
  assert.equal(selectionBox(start, 500, 0, { ...view, top: 17 }).first, 0);
  assert.deepEqual(selectionBox(start, 300, 60, view), {
    left: 300,
    top: 55,
    right: 301,
    bottom: 60,
    first: 2,
    after: 3,
  });
});

it("excludes a note when only its trailing gap is visible beyond the keyboard", () => {
  const project = createDefaultStudioProject();
  project.bars = 600;
  const grid = gridWindow(project, 0, 0, 1280);
  const note = { ...project.tracks[0].notes[0], durationTicks: grid.step };
  assert.equal(noteInView(note, grid, grid.pixels - 2, 1280), true);
  assert.equal(noteInView(note, grid, grid.pixels - 1, 1280), false);
  assert.equal(noteInView({ ...note, durationTicks: 0 }, grid, 0, 1280), true);
});

it("reveals offscreen results once without displacing visible notes or leaving their page", () => {
  const project = createDefaultStudioProject();
  project.bars = 1024;
  const grid = gridWindow(project, 0, 1800, 720, 12, 125);
  const a = { ...project.tracks[0].notes[0], startTick: 0, pitch: 60 };
  const b = { ...a, startTick: 125 * grid.step };
  const next = { ...a, startTick: grid.endTick };
  const rows = [{ pitch: 61 }, { pitch: 60 }, { pitch: 59 }];
  const view = { left: 1800, top: 20, width: 720, height: 20, rowHeight: 20 };
  assert.equal(selectionView([a], grid, rows, view)?.left, 0);
  assert.equal(selectionView([a, b], grid, rows, view), undefined);
  assert.equal(selectionView([{ ...a, durationTicks: grid.endTick }], grid, rows, view), undefined);
  assert.equal(selectionView([{ ...b, pitch: 59 }], grid, rows, view)?.top, 40);
  assert.equal(selectionView([{ ...b, pitch: 61 }], grid, rows, view)?.left, 1800);
  assert.equal(selectionView([next], grid, rows, view)?.page, 1);
  assert.equal(selectionView([next, a], grid, rows, view)?.page, 0);
  const high = { ...b, pitch: 127 };
  assert.equal(selectionView([high], grid, rows, view)?.note, high);
});

it("zooms a fitted song without changing note timing or grid division", () => {
  const project = createDefaultStudioProject();
  const note = project.tracks[0].notes[1];
  for (const division of [4, 8, 16] as const) {
    project.gridDivision = division;
    const small = gridWindow(project, 0, 0, 1280, 12, 50);
    const large = gridWindow(project, 0, 0, 1280, 12, 400);
    assert.equal(small.width, 640);
    assert.equal(large.width, 5120);
    assert.equal(large.step, small.step);
    assert.equal(noteSpan(note, large).left, 8 * noteSpan(note, small).left);
    assert.equal(project.gridDivision, division);
  }
});

it("preserves a fractional point across zooms and clamps at the viewport edges", () => {
  const left = zoomScroll(218, 53.25, 1.25, 700);
  assert.equal(zoomScroll(left, 53.25, 0.8, 700), 218);
  assert.equal(zoomScroll(0, 30, 0.75, 100), 0);
  assert.equal(zoomScroll(120, 40, 2, 150), 150);
  assert.deepEqual([zoomValue("time", 10), zoomValue("time", 800)], [50, 400]);
  assert.deepEqual([zoomValue("pitch", 10), zoomValue("pitch", 800)], [75, 200]);
});

it("groups slow and fast wheel input without carrying it across axes or reversals", () => {
  const step = createZoomWheel();
  const wheel = (deltaY: number, timeStamp: number, axis: "time" | "pitch" = "time") => {
    const event = { deltaY, deltaX: 0, deltaMode: 0, timeStamp };
    return step(axis, event);
  };
  for (let i = 0; i < 9; i++) assert.equal(wheel(-4, i * 10), 0);
  assert.equal(wheel(-4, 90), 25);
  assert.equal(wheel(120, 100), -25);
  assert.equal(wheel(30, 110), 0);
  assert.equal(wheel(30, 120, "pitch"), 0);
  assert.equal(wheel(30, 600, "pitch"), -25);
  assert.equal(wheel(30, 605, "pitch"), 0);
  assert.equal(wheel(-30, 610, "pitch"), 0);
  assert.equal(wheel(-10, 620, "pitch"), 25);
  assert.equal(step("time", { deltaX: 1, deltaY: 0, deltaMode: 1 }), -25);
  for (const gap of [90, 350]) {
    const changes = [0, 1, 2, 3].map((i) => wheel(-33.3, 1000 + i * gap));
    assert.deepEqual(changes, [0, 25, 0, 25]);
  }
});

it("keeps a note ending at the last tick resizable and the playhead on screen", () => {
  const project = createDefaultStudioProject();
  const end = getTotalTicks(project);
  const note = { ...project.tracks[0].notes[0], startTick: end - 480, durationTicks: 480 };
  for (const zoom of [50, 100, 400]) {
    const grid = gridWindow(project, 0, 0, 962, 12, zoom);
    assert.equal(noteSpan(note, grid).resize, true);
    assert.equal(noteSpan({ ...note, durationTicks: 479 }, grid).resize, true);
    assert.equal(playheadLeft(end, grid), grid.width - 2);
    assert.equal(playheadLeft(end + 1, grid), null);
    assert.ok(Math.abs(playheadLeft(end / 2, grid)! - grid.width / 2) < 0.01);
  }
});

it("keeps the captured note in track order when scrolling past its original position", () => {
  const [a, b, c] = createDefaultStudioProject().tracks[0].notes;
  const notes = [a, b, c];
  assert.deepEqual(notesInView(notes, b.startTick, c.startTick + 1), [b, c]);
  assert.deepEqual(notesInView(notes, b.startTick, c.startTick + 1, a), [a, b, c]);
  assert.deepEqual(notesInView(notes, 0, b.startTick, c), [a, c]);
  assert.deepEqual(notesInView(notes, 10000, 12000, b), [b]);
});

it("keeps the single note holding pointer capture across either page edge", () => {
  const project = createDefaultStudioProject();
  project.bars = 600;
  const first = gridWindow(project, 0, 0, 1280);
  const second = gridWindow(project, 1, 0, 1280);
  const note = project.tracks[0].notes[0];
  const left = { ...note, startTick: first.endTick - 600 };
  const right = { ...note, startTick: second.startTick + 240 };
  for (const [grid, original, preview] of [
    [first, left, right],
    [second, right, left],
  ] as const) {
    assert.equal(dragPreview(original, { original, preview, group: null }, grid), preview);
    const span = noteSpan(preview, grid);
    assert.ok(span.left >= 0 && span.left + span.width <= grid.width);
    const group = new Set([note.id, "other"]);
    assert.equal(dragPreview(original, { original, preview, group }, grid), null);
  }
});

it("clips notes that span many pages without exposing a false resize handle", () => {
  const project = createDefaultStudioProject();
  project.bars = 10000000;
  project.gridDivision = 4;
  const note = {
    ...project.tracks[0].notes[0],
    startTick: 0,
    durationTicks: getTotalTicks(project),
  };
  const page = gridWindow(project, 12, 1800000, 320, 14, 400);
  assert.equal(page.width, 1835008);
  assert.ok(page.cells.length < 10);
  assert.deepEqual(noteSpan(note, page), { left: 0, width: page.width - 1, resize: false });
  const boundary = 13 * 8192 * project.ppq;
  assert.equal(noteSpan({ ...note, durationTicks: boundary }, page).resize, true);
  assert.equal(noteSpan({ ...note, durationTicks: boundary + 1 }, page).resize, false);
  assert.equal(playheadLeft(boundary, page), page.width - 2);
  assert.equal(playheadLeft(boundary + 1, page), null);
  const next = gridWindow(project, 13, 0, 320, 14, 400);
  assert.equal(playheadLeft(boundary - 1, next), null);
  assert.equal(playheadLeft(boundary, next), 0);
  const last = gridWindow(project, page.pages - 1, 0, 320, 14, 400);
  assert.equal(noteSpan(note, last).resize, true);
});

it("keeps the lowest and highest MIDI keys visible at the octave limits", () => {
  const track = createDefaultStudioProject().tracks[0];
  for (const [pitch, octave] of [
    [0, -5],
    [127, 4],
  ]) {
    assert.equal(initialOctave(pitch), octave);
    assert.ok(keyRows(track, octave).some((row) => row.pitch === pitch));
  }
});

it("activates a tool once on Enter release while the trigger keeps focus", () => {
  let clicks = 0;
  const currentTarget = { click: () => clicks++ } as unknown as HTMLButtonElement;
  const trigger = toolTrigger("note", () => assert.fail("unexpected activation"));
  const nativeEvent = { isComposing: false, keyCode: 13 };
  function down(key: string, repeat = false) {
    const event = new Event("keydown", { cancelable: true });
    trigger.onKeyDown({
      key,
      repeat,
      currentTarget,
      nativeEvent,
      preventDefault: () => event.preventDefault(),
    });
    return event.defaultPrevented;
  }
  const release = () => trigger.onKeyUp({ key: "Enter", currentTarget, nativeEvent });
  assert.ok(down("Enter"));
  for (let i = 0; i < 3; i++) assert.ok(down("Enter", true));
  assert.equal(clicks, 0);
  release();
  assert.equal(clicks, 1);
  down("Enter");
  trigger.onBlur({ currentTarget });
  down("Enter", true);
  release();
  assert.equal(clicks, 1);
  for (const key of [" ", "Escape", "Tab", "ArrowDown"]) assert.equal(down(key), false);
});
it("lets an ordinary menu row activate on the first Enter press and suppresses repeats", () => {
  let clicks = 0;
  const { onClick, onKeyDown, onKeyUp } = ToolItem({
    icon: "plus",
    label: "Paste",
    onClick: () => clicks++,
  }).props;
  function down(key: string, repeat: boolean) {
    const event = new Event("keydown", { cancelable: true });
    onKeyDown({ key, repeat, preventDefault: () => event.preventDefault() });
    if (key === "Enter" && !event.defaultPrevented) onClick();
    return event.defaultPrevented;
  }
  assert.equal(onKeyUp, undefined);
  assert.equal(down("Enter", false), false);
  assert.equal(clicks, 1);
  for (let i = 0; i < 3; i++) assert.ok(down("Enter", true));
  assert.equal(clicks, 1);
  for (const key of [" ", "Escape", "Tab", "ArrowDown"]) assert.equal(down(key, true), false);
  assert.equal(down("Enter", false), false);
  assert.equal(clicks, 2);
});
it("activates a menu row that opens a panel only on Enter release", () => {
  let clicks = 0;
  const item = { icon: "search", label: "Zoom", onClick: () => clicks++ } as const;
  const button = ToolItem({ ...item, opensPanel: true });
  const { onKeyDown, onKeyUp, onBlur } = button.props;
  const event = {
    key: "Enter",
    repeat: false,
    currentTarget: { click: item.onClick } as unknown as HTMLButtonElement,
    preventDefault() {},
    nativeEvent: { isComposing: false, keyCode: 13 },
  };
  for (const nativeEvent of [
    { isComposing: true, keyCode: 13 },
    { isComposing: false, keyCode: 229 },
  ]) {
    onKeyDown({ ...event, nativeEvent });
    onKeyUp(event);
    onKeyDown(event);
    onKeyUp({ ...event, nativeEvent });
  }
  onKeyDown(event);
  onBlur(event);
  onKeyDown({ ...event, repeat: true });
  onKeyUp(event);
  onKeyDown(event);
  onKeyDown({ ...event, repeat: true });
  assert.equal(clicks, 0);
  onKeyUp(event);
  onKeyUp(event);
  assert.equal(clicks, 1);
});
it("accepts Backspace and Delete only with focus on the grid", () => {
  for (const key of ["Backspace", "Delete"]) {
    assert.ok(isNoteDeleteKey(key, true));
    assert.equal(isNoteDeleteKey(key, false), false);
  }
  assert.equal(isNoteDeleteKey("Enter", true), false);
});

it("records a context menu target only for a right mouse press", () => {
  const target = new EventTarget();
  const press = { target, pointerType: "mouse", button: 2 };
  assert.equal(rightClickTarget(press), target);
  assert.equal(rightClickTarget({ ...press, button: 0 }), null);
  assert.equal(rightClickTarget({ ...press, button: 1 }), null);
  assert.equal(rightClickTarget({ ...press, pointerType: "touch" }), null);
  assert.equal(rightClickTarget({ ...press, pointerType: "pen" }), null);
});

it("keeps a grid drag scrolling even when the pointer returns to the press point", () => {
  const start = { x: 180, y: 90, left: 10, top: 30, scrolling: false };
  assert.equal(panPosition(start, 183, 94), null);
  assert.deepEqual(panPosition(start, 174, 90), { left: 16, top: 30 });
  assert.deepEqual(panPosition(start, 15, 110), { left: 175, top: 10 });
  assert.deepEqual(panPosition({ ...start, scrolling: true }, 180, 90), { left: 10, top: 30 });
});

it("finds the first sounding note inside the viewport after out-of-order edits", () => {
  const note = (startTick: number) => ({
    id: String(startTick),
    startTick,
    durationTicks: 60,
    pitch: 60,
    velocity: 90,
  });
  const notes = [note(240), note(0), note(150), note(90)];
  assert.equal(firstNote(notes), notes[1]);
  assert.equal(firstNote(notes, 60, 240), notes[3]);
  assert.equal(firstNote(notes, 135, 240), notes[3]);
  assert.equal(firstNote(notes, 210, 240), undefined);
});

it("keeps the grid on the original ticks with a fractional step and a meter change", () => {
  const song = createMidiSong({
    format: 0,
    division: 97,
    tracks: [
      {
        events: [
          timeSignatureEvent(0, 3, 4),
          tempoEvent(97, 1000000),
          timeSignatureEvent(291, 6, 8),
        ],
        endTick: 582,
      },
    ],
  });
  const project = midiSongToStudioProject(song);
  assert.equal(project.gridDivision, 16);
  const window = gridWindow(project, 0, 0, 1200);
  const enlarged = gridWindow(project, 0, 900, 1200, 12, 200);
  assert.equal(enlarged.labels.find((label) => label.bar === 1)?.left, 291 * enlarged.scale);
  assert.equal(enlarged.cells.find((cell) => cell.barBoundary)?.tick, 291);
  assert.deepEqual(
    window.cells.filter((c) => c.barBoundary).map((c) => c.tick),
    [0, 291],
  );
  assert.deepEqual(
    window.cells.map((c) => quantizeTick(c.tick, window.step)),
    window.cells.map((c) => c.tick),
  );
  const position = measureAt(project, 340);
  assert.equal(position.meter, "6/8");
  assert.equal(position.bar, 1);
  assert.equal(position.beat, 1);
  assert.equal(position.tickAtBeat(1), 340);
  assert.equal(position.tickAtBar(1), 291);
  assert.equal(measureAt(project, 582).beat, 5);
  assert.equal(moveRuler(project, 291, -1, false), 194);
  assert.equal(moveRuler(project, 291, 1, false), 340);
  assert.equal(moveRuler(project, 340, 1, false), 388);
  assert.equal(moveRuler(project, 291, -1, true), 0);
  assert.equal(moveRuler(project, 291, 1, true), 582);
  assert.equal(studioTempoMap(project).secondsToTick(1.5), 194);
  project.bpm = 60;
  assert.equal(studioTempoMap(project).secondsToTick(2), 194);
});

it("bounds grid allocation even near the end of a long silent track and reserves control-only channels", () => {
  const endTick = 0xfffffff;
  const song = createMidiSong({
    format: 0,
    division: 1,
    tracks: [{ events: [{ type: "cc", channel: 1, tick: 0, controller: 11, value: 60 }], endTick }],
  });
  const project = midiSongToStudioProject(song);
  assert.deepEqual(nextStudioChannel(project), { port: 0, channel: 2 });
  project.gridDivision = 8;
  const page = gridWindow(project, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, 1200);
  assert.equal(page.cells.at(-1)?.tick, endTick - 1);
  assert.ok(page.cells.length < 100);
  project.gridDivision = 16;
  const finer = gridWindow(project, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, 1200);
  assert.equal(finer.cells.length, Math.ceil(1200 / finer.pixels) + 3);
  assert.equal(finer.cells.at(-1)?.tick, endTick - 1);
  assert.ok(page.labels.length <= page.cells.length);
  const jump = gridWindow(project, { tick: endTick - 1 }, 0, 320);
  assert.equal(jump.pageIndex, page.pageIndex);
  assert.ok(jump.startTick <= endTick - 1);
  assert.equal(
    gridWindow(project, { tick: jump.startTick - 1 }, 0, 320).pageIndex,
    page.pageIndex - 1,
  );
});

it("rounds the same fractional bar boundary on input, output and a meter change", () => {
  for (const endTick of [145, 146, 147, 291]) {
    const project = midiSongToStudioProject(
      createMidiSong({
        format: 0,
        division: 97,
        tracks: [{ events: [timeSignatureEvent(0, 3, 8)], endTick }],
      }),
    );
    assert.equal(project.bars, endTick <= 146 ? 1 : 2);
  }
  const project = midiSongToStudioProject(
    createMidiSong({
      format: 0,
      division: 97,
      tracks: [
        { events: [timeSignatureEvent(0, 3, 8), timeSignatureEvent(146, 4, 4)], endTick: 534 },
      ],
    }),
  );
  assert.equal(project.bars, 2);
  assert.deepEqual(
    gridWindow(project, 0, 0, 1600).labels.map((l) => l.bar),
    [0, 1],
  );
});

it("rounds half-tick boundaries consistently after a time signature with a different beat scale", () => {
  const events = [
    { type: "meta", metaType: 0x58, tick: 404, data: Uint8Array.of(5, 3, 24, 24) },
  ] as const;
  const read = (endTick: number) =>
    midiSongToStudioProject(
      createMidiSong({ format: 0, division: 101, tracks: [{ events, endTick }] }),
    );
  const shortened = { ...read(960), bars: 4 };
  const end = getTotalTicks(shortened);
  assert.equal(end, 657);
  assert.equal(read(end).bars, 4);
  assert.equal(read(end + 1).bars, 5);
});
