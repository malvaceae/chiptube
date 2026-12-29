import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { getTotalTicks, type StudioProject, type StudioTrack } from "@/lib/studio/project";
import { Keyboard, keyRows } from "./keyboard";
import { Ruler, columnAt, rollGrid } from "./ruler";
import { Notes } from "./notes";
import { Velocity } from "./velocity";
interface StudioPianoRollProps {
  project: StudioProject;
  activeTrack: StudioTrack;
  selectedNoteId: string | null;
  playheadTick: number;
  seekTarget: { tick: number; reveal?: boolean };
  seconds: number;
  onSeek: (tick: number, reveal?: boolean) => void;
  octaveOffset: number;
  showGhostNotes: boolean;
  onSelectNote: (noteId: string | null) => void;
  onAddNote: (pitch: number, startTick: number) => void;
  onMoveOrResizeNote: (
    noteId: string,
    patch: { pitch: number; startTick: number; durationTicks: number },
  ) => void;
  onPreviewPitch: (pitch: number) => void;
}

export function StudioPianoRoll({
  project,
  activeTrack,
  selectedNoteId,
  playheadTick,
  seekTarget,
  seconds,
  onSeek,
  octaveOffset,
  showGhostNotes,
  onSelectNote,
  onAddNote,
  onMoveOrResizeNote,
  onPreviewPitch,
}: StudioPianoRollProps) {
  const locale = useLocale();
  const isDrumTrack = activeTrack.isDrum;
  const totalTicks = getTotalTicks(project);
  const pane = useRef<HTMLDivElement>(null);
  const keys = useRef<HTMLFieldSetElement>(null);
  const [viewport, setViewport] = useState({ left: 0, width: 1000, unit: 12 });
  const [cursor, setCursor] = useState({
    row: 9,
    column: 0,
    page: 0,
    target: null as typeof seekTarget | null,
  });
  // 位置を指定したときだけ表示ページを切り替え、再生中は手動のスクロールを優先する。
  const page = cursor.target === seekTarget ? cursor.page : seekTarget;
  useLayoutEffect(() => {
    const element = pane.current;
    const keyboard = keys.current;
    if (!element || !keyboard) return;
    const measure = () => {
      const unit = Number.parseFloat(getComputedStyle(element).getPropertyValue("--unit")) || 12;
      setViewport({
        left: element.scrollLeft,
        width: Math.max(1, element.clientWidth - keyboard.offsetWidth),
        unit,
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(keyboard);
    measure();
    return () => observer.disconnect();
  }, []);
  const grid = useMemo(() => rollGrid(project, page, viewport), [project, page, viewport]);
  const { pixels: stepWidthPx, width: gridWidthPx } = grid;
  const rows = useMemo(() => keyRows(activeTrack, octaveOffset), [activeTrack, octaveOffset]);
  useLayoutEffect(() => {
    // タッチ用の鍵盤は1画面に収まらない。トラックを開いたときだけ音符の位置を合わせる。
    const element = pane.current;
    if (!element || !window.matchMedia("(pointer: coarse)").matches) return;
    const note = element.querySelector<HTMLElement>(".notes .block:not(.ghost)");
    if (!note) return;
    const height = element.clientHeight - element.querySelector(".ruler")!.clientHeight;
    const top = note.offsetTop;
    if (top < element.scrollTop || top + note.offsetHeight > element.scrollTop + height)
      element.scrollTop = top - (height - note.offsetHeight) / 2;
  }, [activeTrack.id]);
  const placeCursor = (row: number, column: number, page = grid.pageIndex) =>
    setCursor({ row, column, page, target: seekTarget });
  const playheadX = (playheadTick - grid.startTick) * grid.scale;
  const lastSeek = useRef<typeof seekTarget | null>(null);
  useLayoutEffect(() => {
    const element = pane.current;
    if (!element || lastSeek.current === seekTarget) return;
    const tick = Math.min(seekTarget.tick, totalTicks);
    lastSeek.current = seekTarget;
    if (seekTarget.reveal === false) return;
    const x = (tick - grid.startTick) * grid.scale;
    if (x < element.scrollLeft || x >= element.scrollLeft + viewport.width - 2) {
      element.scrollLeft = Math.max(0, x - viewport.width * 0.27);
    }
  }, [grid, seekTarget, totalTicks, viewport.width]);
  const visible = useMemo(
    () =>
      activeTrack.notes.filter(
        (n) => n.startTick < grid.lastTick && n.startTick + n.durationTicks > grid.firstTick,
      ),
    [activeTrack.notes, grid.firstTick, grid.lastTick],
  );
  const rowIndex = Math.min(cursor.row, rows.length - 1);
  const targetColumn =
    cursor.page === grid.pageIndex ? cursor.column : columnAt(grid, seekTarget.tick);
  const column = Math.max(0, Math.min(targetColumn, Math.round(gridWidthPx / stepWidthPx) - 1));
  return (
    <>
      {grid.pages > 1 && (
        <label className="rollPage line">
          {t(locale, "rollPage")}
          <input
            type="number"
            min={1}
            max={grid.pages}
            key={grid.pageIndex}
            defaultValue={grid.pageIndex + 1}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            onBlur={(event) => {
              const input = event.currentTarget;
              const page = input.valueAsNumber - 1;
              if (!input.validity.valid || Number.isNaN(page))
                input.value = String(grid.pageIndex + 1);
              else if (page !== grid.pageIndex) {
                placeCursor(rowIndex, 0, page);
                pane.current?.scrollTo({ left: 0 });
              }
            }}
          />
          / {grid.pages}
        </label>
      )}
      <div
        className="matrix"
        ref={pane}
        onScroll={(event) => {
          const left = event.currentTarget.scrollLeft;
          setViewport((state) => (state.left === left ? state : { ...state, left }));
        }}
      >
        <div className="paper" style={{ width: "calc(var(--left) + " + grid.width + "px)" }}>
          <Ruler
            project={project}
            grid={grid}
            playhead={playheadX}
            tick={playheadTick}
            seconds={seconds}
            onSeek={onSeek}
          />
          <Keyboard
            ref={keys}
            rows={rows}
            current={rowIndex}
            drums={isDrumTrack}
            onFocus={(r) => placeCursor(r, column)}
            onPreview={onPreviewPitch}
          />
          <Notes
            key={activeTrack.id}
            track={activeTrack}
            tracks={project.tracks}
            ghost={showGhostNotes}
            rows={rows}
            grid={grid}
            row={rowIndex}
            column={column}
            total={totalTicks}
            playhead={playheadX}
            visible={visible}
            selected={selectedNoteId}
            place={placeCursor}
            onSelect={onSelectNote}
            onAdd={onAddNote}
            onPreview={onPreviewPitch}
            onChange={onMoveOrResizeNote}
          />
        </div>
      </div>
      <Velocity notes={visible} grid={grid} scrollLeft={viewport.left} />
    </>
  );
}
