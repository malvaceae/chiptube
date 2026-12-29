import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { getTotalTicks, type StudioProject, type StudioTrack } from "@/lib/studio/project";
import { gridWindow } from "@/lib/studio/grid";
import { Keyboard, keyRows } from "./keyboard";
import { Ruler } from "./ruler";
import { Notes } from "./notes";
import { Velocity } from "./velocity";
interface StudioPianoRollProps {
  project: StudioProject;
  activeTrack: StudioTrack;
  selectedNoteId: string | null;
  playheadTick: number;
  seekTarget: { tick: number };
  meter: string;
  onSeek: (tick: number) => void;
  octaveOffset: number;
  showGhostNotes: boolean;
  onSelectNote: (noteId: string | null) => void;
  onAddNote: (pitch: number, startTick: number) => void;
  onRemoveNote: (noteId: string) => void;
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
  meter,
  onSeek,
  octaveOffset,
  showGhostNotes,
  onSelectNote,
  onAddNote,
  onRemoveNote,
  onMoveOrResizeNote,
  onPreviewPitch,
}: StudioPianoRollProps) {
  const locale = useLocale();
  const isDrumTrack = activeTrack.isDrum;
  const totalTicks = getTotalTicks(project);
  const pane = useRef<HTMLDivElement>(null);
  const keys = useRef<HTMLFieldSetElement>(null);
  const [viewport, setViewport] = useState({ left: 0, width: 1000, unit: 12, rowHeight: 24 });
  const [cursor, setCursor] = useState({
    row: 0,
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
      const rowHeight = keyboard.firstElementChild?.getBoundingClientRect().height ?? 24;
      setViewport({
        left: element.scrollLeft,
        width: Math.max(1, element.clientWidth - keyboard.offsetWidth),
        unit,
        rowHeight,
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(keyboard);
    measure();
    return () => observer.disconnect();
  }, []);
  const grid = useMemo(
    () => gridWindow(project, page, viewport.left, viewport.width, viewport.unit),
    [project, page, viewport],
  );
  const { step: stepTicks, pixels: stepWidthPx, width: gridWidthPx } = grid;
  const rows = useMemo(() => keyRows(activeTrack, octaveOffset), [activeTrack, octaveOffset]);
  const placeCursor = (row: number, column: number, page = grid.pageIndex) =>
    setCursor({ row, column, page, target: seekTarget });
  const playheadX = (playheadTick - grid.startTick) * grid.scale;
  const lastSeek = useRef<typeof seekTarget | null>(null);
  useLayoutEffect(() => {
    const element = pane.current;
    if (!element || lastSeek.current === seekTarget) return;
    const tick = Math.min(seekTarget.tick, totalTicks);
    lastSeek.current = seekTarget;
    const x = (tick - grid.startTick) * grid.scale;
    if (x < element.scrollLeft || x >= element.scrollLeft + viewport.width - 2) {
      element.scrollLeft = Math.max(0, x - viewport.width / 4);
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
    cursor.target === seekTarget
      ? cursor.column
      : Math.floor((seekTarget.tick - grid.startTick) / stepTicks);
  const column = Math.max(0, Math.min(targetColumn, Math.round(gridWidthPx / stepWidthPx) - 1));
  const endTick = Math.min(totalTicks, Math.round(grid.startTick + gridWidthPx / grid.scale));
  return (
    <>
      {grid.pages > 1 && (
        <label className="line gridPage">
          {t(locale, "rollPage")}{" "}
          <input
            type="number"
            min={1}
            max={grid.pages}
            value={grid.pageIndex + 1}
            onChange={(e) => {
              const index = e.currentTarget.valueAsNumber;
              if (!Number.isSafeInteger(index)) return;
              placeCursor(rowIndex, 0, Math.max(0, Math.min(grid.pages, index) - 1));
              if (pane.current) pane.current.scrollLeft = 0;
            }}
          />{" "}
          / {grid.pages}
        </label>
      )}
      <div
        className="matrix"
        ref={pane}
        onScroll={(e) => {
          const left = e.currentTarget.scrollLeft;
          setViewport((v) => (left === v.left ? v : { ...v, left }));
        }}
      >
        <div className="paper" style={{ width: "calc(var(--left) + " + grid.width + "px)" }}>
          <Ruler
            grid={grid}
            position={playheadTick}
            end={endTick}
            meter={meter}
            head={playheadX}
            onSeek={onSeek}
          />
          <Keyboard
            ref={keys}
            rows={rows}
            drums={isDrumTrack}
            current={rowIndex}
            onFocus={(index) => placeCursor(index, column)}
            onPreview={onPreviewPitch}
          />
          <Notes
            track={activeTrack}
            tracks={project.tracks}
            ghost={showGhostNotes}
            rows={rows}
            grid={grid}
            row={rowIndex}
            column={column}
            rowHeight={viewport.rowHeight}
            total={totalTicks}
            head={playheadX}
            visible={visible}
            selected={selectedNoteId}
            place={placeCursor}
            onSelect={onSelectNote}
            onAdd={onAddNote}
            onRemove={onRemoveNote}
            onChange={onMoveOrResizeNote}
            onPreview={onPreviewPitch}
          />
        </div>
      </div>
      <Velocity notes={visible} grid={grid} left={viewport.left} />
    </>
  );
}
