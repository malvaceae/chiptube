import type { StudioNote, StudioProject } from "./project";
import { getStepTicks, getTotalTicks } from "./project";
import { intervalCount, barAt, sectionAt, tickAtBar } from "./meter";

// 途中で切れる行の高さを譜面に返す。どの行も単独で操作できる高さは残す。
export function visibleControlsHeight(available: number, rows: readonly number[]) {
  let used = 0;
  for (const height of rows) {
    if (used + height > available) return Math.min(available, Math.max(used, ...rows));
    used += height;
  }
  return used;
}

export function isNoteDeleteKey(key: string, gridFocused: boolean) {
  return gridFocused && (key === "Delete" || key === "Backspace");
}

export function rightClickTarget(event: Pick<PointerEvent, "pointerType" | "button" | "target">) {
  return event.pointerType === "mouse" && event.button === 2 ? event.target : null;
}

export interface GridPan {
  x: number;
  y: number;
  left: number;
  top: number;
  scrolling: boolean;
}

export function panPosition(start: GridPan, x: number, y: number) {
  const dx = x - start.x;
  const dy = y - start.y;
  if (!start.scrolling && Math.hypot(dx, dy) < 6) return null;
  return { left: start.left - dx, top: start.top - dy };
}

export function selectionBox(
  start: { left: number; top: number },
  x: number,
  y: number,
  view: { left: number; top: number; right: number; bottom: number; rowHeight: number },
) {
  const { rowHeight } = view;
  const left = Math.max(view.left, Math.min(start.left, x));
  const right = Math.min(view.right, Math.max(start.left, x, left + 1));
  const top = Math.max(view.top, Math.min(start.top, y));
  const bottom = Math.min(view.bottom, Math.max(start.top, y));
  // 行の上下2pxの余白しか見えないときは、隠れた音符を選ばない。
  const first = Math.floor(Math.max(top, view.top + 2) / rowHeight);
  const after = Math.max(
    0,
    Math.min(
      Math.ceil((view.bottom - 2) / rowHeight),
      Math.max(Math.floor(top / rowHeight) + 1, Math.ceil(bottom / rowHeight)),
    ),
  );
  return { left, right, top, bottom, first, after };
}

interface StudioViewport {
  width: number;
  height: number;
}

// 数値入力中にソフトキーボードが開いても、回転などで幅が変わるまでは元の高さで判定する。
export function studioViewport(
  previous: StudioViewport | undefined,
  width: number,
  height: number,
  typing: boolean,
) {
  return typing && previous?.width === width && height < previous.height
    ? previous
    : { width, height };
}

export function canExpandRoll({ width, height }: StudioViewport, coarse: boolean) {
  return coarse && width >= 480 && width <= 959 && height <= 480 && width > height;
}

// 音符の上下2pxには選択枠を描く。1行入らないときは音符の中央を見せる。
export function selectedNoteScroll(top: number, height: number, available: number) {
  if (available <= 0) return 0;
  if (height + 4 > available) return top + (height - available) / 2;
  if (top < 2) return Math.floor(top - 2);
  return Math.max(0, Math.ceil(top + height + 2 - available));
}

export interface NoteViewport {
  left: number;
  top: number;
  available: number;
}

export function coveredNoteScroll(
  top: number,
  height: number,
  before: NoteViewport,
  after: NoteViewport,
) {
  if (
    before.left !== after.left ||
    before.top !== after.top ||
    top >= before.available ||
    top < after.available
  )
    return 0;
  return selectedNoteScroll(top, height, after.available);
}

export const normalZoom = { time: 100, pitch: 100 };
export type RollZoom = typeof normalZoom;

export function zoomValue(axis: keyof RollZoom, percent: number) {
  return axis === "time"
    ? Math.max(50, Math.min(400, Math.round(percent)))
    : Math.max(75, Math.min(200, Math.round(percent)));
}

export function zoomScroll(scroll: number, center: number, ratio: number, limit: number) {
  return Math.max(0, Math.min(limit, (scroll + center) * ratio - center));
}

export function createZoomWheel() {
  let pending = 0;
  let lastAxis: keyof RollZoom | undefined;
  return (axis: keyof RollZoom, event: Pick<WheelEvent, "deltaMode" | "deltaX" | "deltaY">) => {
    const delta = event.deltaY || event.deltaX;
    // 高精度ホイールの細かな連続入力だけをまとめ、通常の1ノッチは1段に保つ。
    if (axis !== lastAxis || delta * pending < 0) pending = 0;
    lastAxis = axis;
    pending += delta;
    if (event.deltaMode === 0 && Math.abs(pending) < 40) return 0;
    pending = 0;
    return -25 * Math.sign(delta);
  };
}

export function notesInView(
  notes: StudioNote[],
  firstTick: number,
  lastTick: number,
  captured?: StudioNote,
) {
  // 捕捉中の音符を別の位置に挿入し直しても捕捉が外れるため、元の並び順を保つ。
  return notes.filter(
    (note) =>
      note === captured ||
      (note.startTick < lastTick && note.startTick + Math.max(1, note.durationTicks) > firstTick),
  );
}

export interface NoteDrag {
  original: StudioNote;
  preview: StudioNote;
  group: ReadonlySet<string> | null;
}

export function dragPreview(
  source: StudioNote,
  { original, preview, group }: NoteDrag,
  grid: ReturnType<typeof gridWindow>,
) {
  // 単音は音符自身がポインターを捕捉するため、ページ外でも離すまで要素を残す。
  if (!group) return source === original ? preview : source;
  if (!group.has(source.id)) return source;
  const note =
    source === original
      ? preview
      : {
          ...source,
          startTick: source.startTick + (preview.startTick - original.startTick),
          pitch: source.pitch + (preview.pitch - original.pitch),
        };
  if (
    note.startTick < grid.startTick - note.durationTicks ||
    note.startTick >= grid.startTick + grid.width / grid.scale
  )
    return null;
  return note;
}

export function noteSpan(note: StudioNote, grid: ReturnType<typeof gridWindow>) {
  const start = (note.startTick - grid.startTick) * grid.scale;
  const endTick = note.startTick + note.durationTicks;
  const end = (endTick - grid.startTick) * grid.scale;
  const left = Math.max(0, Math.min(grid.width - 1, start));
  return {
    left,
    width: Math.max(1, Math.min(grid.width, end) - left - 1),
    resize: endTick <= grid.endTick,
  };
}

export function noteInView(
  note: StudioNote,
  grid: ReturnType<typeof gridWindow>,
  left: number,
  right: number,
) {
  const span = noteSpan(note, grid);
  return span.left + span.width > left && span.left < right;
}

export function selectionView(
  notes: readonly StudioNote[],
  grid: ReturnType<typeof gridWindow>,
  pitches: readonly { pitch: number }[],
  view: { left: number; top: number; width: number; height: number; rowHeight: number },
) {
  const { left, top, width, height, rowHeight } = view;
  const rows = new Map(pitches.map(({ pitch }, i) => [pitch, i]));
  let first: StudioNote | undefined;
  let local: StudioNote | undefined;
  for (const note of notes) {
    if (!first || note.startTick < first.startTick) first = note;
    if (
      note.startTick >= grid.endTick ||
      note.startTick + Math.max(1, note.durationTicks) <= grid.startTick
    )
      continue;
    if (!local || note.startTick < local.startTick) local = note;
    const row = rows.get(note.pitch);
    if (
      row === undefined ||
      row * rowHeight + 2 >= top + height ||
      (row + 1) * rowHeight - 2 <= top
    )
      continue;
    if (noteInView(note, grid, left, left + width)) return;
  }
  // 1音でも見えていれば移動しない。別ページへ移るのは今のページに候補がないときだけ。
  const note = local ?? first;
  if (!note) return;
  const page = local ? grid.pageIndex : Math.floor(note.startTick / (PAGE_STEPS * grid.step));
  const row = rows.get(note.pitch);
  if (!local || row === undefined) return { note, page };
  const span = noteSpan(note, grid);
  const right = span.left + span.width;
  const y = row * rowHeight;
  return {
    note,
    page,
    left:
      right <= left
        ? Math.max(0, Math.floor(span.left - 2))
        : span.left >= left + width
          ? Math.min(Math.floor(span.left), Math.ceil(right + 2 - width))
          : left,
    top:
      y + rowHeight - 2 <= top || y + 2 >= top + height
        ? top + selectedNoteScroll(y + 2 - top, rowHeight - 4, height)
        : top,
  };
}

export function playheadLeft(tick: number, grid: ReturnType<typeof gridWindow>) {
  if (tick < grid.startTick || tick > grid.endTick) return null;
  return Math.min((tick - grid.startTick) * grid.scale, Math.max(0, grid.width - 2));
}

export function firstNote(notes: readonly StudioNote[], from = 0, to = Infinity) {
  // 追加・移動後の配列は開始順とは限らない。左端から続く音も対象にする。
  let first: StudioNote | undefined;
  for (const note of notes) {
    if (note.startTick >= to || note.startTick + note.durationTicks <= from) continue;
    if (!first || note.startTick < first.startTick) first = note;
  }
  return first;
}

function projectMeters(project: StudioProject) {
  return (
    project.source?.meters ?? [
      {
        bar: 0,
        tick: 0,
        numerator: project.beatsPerBar,
        denominator: project.beatUnit,
        ticksPerBeat: (project.ppq * 4) / project.beatUnit,
        barTicks: project.ppq * 4 * project.beatsPerBar,
        barDivisor: project.beatUnit,
      },
    ]
  );
}

export function measureAt(project: StudioProject, tick: number) {
  const meters = projectMeters(project);
  const end = getTotalTicks(project);
  const at = Math.max(0, Math.min(end - 1, Math.round(tick)));
  const section = sectionAt(meters, at, "tick");
  const bar = barAt(section, at);
  const limit = Math.min(tickAtBar(meters, bar + 1), end);
  const { numerator, denominator, ticksPerBeat } = section;
  const beatTick = (index: number) =>
    section.tick +
    Math.round(
      ((bar - section.bar) * section.barTicks) / section.barDivisor + index * ticksPerBeat,
    );
  // 最後の小節と拍子変更直前の小節は途中で終わることがある。
  let beats = 1;
  let current = 0;
  while (beats < numerator && beatTick(beats) < limit) {
    if (beatTick(beats) <= at) current = beats;
    beats++;
  }
  return {
    bar,
    beat: current,
    beats,
    meter: `${numerator}/${denominator}`,
    tickAtBeat: beatTick,
    tickAtBar: (index: number) => tickAtBar(meters, index),
  };
}

export function moveRuler(project: StudioProject, tick: number, direction: -1 | 1, byBar: boolean) {
  const end = getTotalTicks(project);
  const position = Math.round(tick);
  const m = measureAt(project, direction < 0 ? position - 1 : position);
  const start = byBar ? m.tickAtBar(m.bar) : m.tickAtBeat(m.beat);
  const next = byBar
    ? m.tickAtBar(m.bar + 1)
    : Math.min(m.tickAtBeat(m.beat + 1), m.tickAtBar(m.bar + 1));
  const length = Math.max(1, Math.min(next, end) - start);
  return Math.max(0, Math.min(end, position + direction * length));
}

// 極端に長い曲でもブラウザのスクロール可能な幅を超えないよう、長さを分割する。
const PAGE_STEPS = 8192;
export function gridWindow(
  project: StudioProject,
  page: number | { tick: number },
  scrollLeft: number,
  width: number,
  unit = 12,
  zoom = 100,
) {
  const step = getStepTicks(project.ppq, project.gridDivision);
  const end = getTotalTicks(project);
  const total = Math.max(1, intervalCount(end, step));
  const pages = Math.ceil(total / PAGE_STEPS);
  const requested = typeof page === "number" ? page : Math.floor(page.tick / (PAGE_STEPS * step));
  const pageIndex = Math.max(0, Math.min(pages - 1, requested));
  const first = pageIndex * PAGE_STEPS;
  const count = Math.min(PAGE_STEPS, total - first);
  const pixels = (Math.max((unit * 16) / project.gridDivision, width / count) * zoom) / 100;
  const offset = Math.min(
    Math.max(0, count - Math.ceil(width / pixels)),
    Math.floor(scrollLeft / pixels),
  );
  const from = first + Math.max(0, offset - 3);
  const to = first + Math.min(count, offset + Math.ceil(width / pixels) + 4);
  const sections = projectMeters(project);
  const cells = Array.from({ length: to - from }, (_, index) => {
    const column = index + from;
    const tick = Math.round(column * step);
    const section = sectionAt(sections, tick, "tick");
    const within = tick - section.tick;
    const bar = barAt(section, tick);
    return {
      column,
      tick,
      left: (column - first) * pixels,
      barBoundary: tickAtBar(sections, bar) === tick,
      beatBoundary:
        Math.round(Math.round(within / section.ticksPerBeat) * section.ticksPerBeat) === within,
    };
  });
  const labels: { bar: number; left: number }[] = [];
  const scale = pixels / step;
  const startTick = first * step;
  // 1マスより短い小節を大量に含む場合も、画面の解像度を超えるラベルは作らない。
  for (const cell of cells) {
    const section = sectionAt(sections, cell.tick, "tick");
    const bar = barAt(section, cell.tick);
    if (labels.at(-1)?.bar === bar) continue;
    const left = (tickAtBar(sections, bar) - startTick) * scale;
    if (left < 0 || left - (labels.at(-1)?.left ?? -Infinity) < pixels) continue;
    labels.push({ bar, left });
  }
  return {
    cells,
    labels,
    step,
    pixels,
    pages,
    pageIndex,
    scale,
    startTick,
    // ピクセルに換算すると丸め誤差で曲末がページ外になることがある。
    endTick: pageIndex === pages - 1 ? end : (first + count) * step,
    firstTick: from * step,
    lastTick: Math.min(end, to * step),
    width: count * pixels,
  };
}
