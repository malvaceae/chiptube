"use client";

import {
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useLocale } from "@/components/shell/preferences";
import { t } from "@/lib/i18n";
import { getTrackColor } from "@/components/ui/track-color";
import {
  STUDIO_DRUM_ROWS,
  getTotalTicks,
  type StudioNote,
  type StudioProject,
  type StudioTrack,
} from "@/lib/studio/project";
import { gridWindow } from "@/lib/studio/grid";

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;

function formatPitchLabel(pitch: number): string {
  const octave = Math.floor(pitch / 12) - 1;
  return `${NOTE_NAMES[pitch % 12]}${octave}`;
}

function isPlainKey(event: KeyboardEvent) {
  return (
    !event.defaultPrevented &&
    !event.nativeEvent.isComposing &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey
  );
}

function isBlackKey(pitch: number): boolean {
  const n = pitch % 12;
  return n === 1 || n === 3 || n === 6 || n === 8 || n === 10;
}

interface DragState {
  mode: "move" | "resize";
  noteId: string;
  startClientX: number;
  startClientY: number;
  origPitch: number;
  origStartTick: number;
  origDurationTicks: number;
  pitch: number;
  startTick: number;
  durationTicks: number;
  moved: boolean;
}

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
      const unit = Number.parseFloat(getComputedStyle(element).getPropertyValue("--step-unit"));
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
  const rowHeightPx = viewport.rowHeight;

  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const rows = useMemo(() => {
    if (isDrumTrack) {
      const pitches = new Map(STUDIO_DRUM_ROWS.map((row) => [row.pitch, row.label]));
      for (const { pitch } of activeTrack.notes)
        if (!pitches.has(pitch)) pitches.set(pitch, formatPitchLabel(pitch));
      return [...pitches]
        .sort(([a], [b]) => b - a)
        .map(([pitch, label]) => ({ pitch, label, black: false }));
    }
    const high = Math.max(36, Math.min(127, 84 + octaveOffset * 12));
    const low = Math.max(0, high - 36);
    const list: { pitch: number; label: string; black: boolean }[] = [];
    for (let pitch = high; pitch >= low; pitch--) {
      list.push({
        pitch,
        label: formatPitchLabel(pitch),
        black: isBlackKey(pitch),
      });
    }
    return list;
  }, [activeTrack.notes, isDrumTrack, octaveOffset]);

  const rowIndexByPitch = useMemo(() => {
    const map = new Map<number, number>();
    rows.forEach((row, idx) => map.set(row.pitch, idx));
    return map;
  }, [rows]);

  const ghostNotesByPitch = useMemo(() => {
    const map = new Map<number, Array<{ note: StudioNote; color: string }>>();
    if (!showGhostNotes || isDrumTrack) return map;
    for (const track of project.tracks) {
      if (track.id === activeTrack.id || track.muted || track.isDrum) {
        continue;
      }
      const color = getTrackColor(track.colorIndex);
      for (const note of track.notes) {
        if (note.startTick >= grid.lastTick || note.startTick + note.durationTicks < grid.firstTick)
          continue;
        const list = map.get(note.pitch);
        if (list) list.push({ note, color });
        else map.set(note.pitch, [{ note, color }]);
      }
    }
    return map;
  }, [activeTrack.id, isDrumTrack, project.tracks, showGhostNotes, grid.firstTick, grid.lastTick]);

  useEffect(() => {
    if (!drag) return;
    const onPointerMove = (e: PointerEvent) => {
      const current = dragRef.current;
      if (!current) return;

      const dx = e.clientX - current.startClientX;
      const dy = e.clientY - current.startClientY;
      const deltaSteps = Math.round(dx / stepWidthPx);
      const deltaRows = Math.round(dy / rowHeightPx);

      if (current.mode === "move") {
        const maxStart = Math.max(0, totalTicks - Math.max(1, current.origDurationTicks));
        const nextStart = Math.max(
          0,
          Math.min(maxStart, current.origStartTick + Math.round(deltaSteps * stepTicks)),
        );
        const origRowIdx = rowIndexByPitch.get(current.origPitch) ?? 0;
        const nextRowIdx = Math.max(0, Math.min(rows.length - 1, origRowIdx + deltaRows));
        const nextPitch = rows[nextRowIdx]?.pitch ?? current.origPitch;
        const moved =
          current.moved ||
          Math.abs(dx) > 3 ||
          Math.abs(dy) > 3 ||
          nextStart !== current.origStartTick ||
          nextPitch !== current.origPitch;

        if (nextPitch !== current.pitch) {
          onPreviewPitch(nextPitch);
        }

        const updated: DragState = {
          ...current,
          pitch: nextPitch,
          startTick: nextStart,
          moved,
        };
        dragRef.current = updated;
        setDrag(updated);
      } else {
        const maxDuration = Math.max(1, totalTicks - current.origStartTick);
        const nextDuration =
          deltaSteps === 0
            ? current.origDurationTicks
            : Math.max(
                1,
                Math.min(
                  maxDuration,
                  current.origDurationTicks + Math.round(deltaSteps * stepTicks),
                ),
              );
        const moved =
          current.moved || Math.abs(dx) > 3 || nextDuration !== current.origDurationTicks;
        const updated: DragState = {
          ...current,
          durationTicks: nextDuration,
          moved,
        };
        dragRef.current = updated;
        setDrag(updated);
      }
    };

    const onPointerUp = () => {
      const finished = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!finished) return;
      if (
        finished.moved &&
        (finished.pitch !== finished.origPitch ||
          finished.startTick !== finished.origStartTick ||
          finished.durationTicks !== finished.origDurationTicks)
      ) {
        onMoveOrResizeNote(finished.noteId, {
          pitch: finished.pitch,
          startTick: finished.startTick,
          durationTicks: finished.durationTicks,
        });
      }
    };

    const cancel = () => {
      dragRef.current = null;
      setDrag(null);
    };
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, [
    drag,
    onMoveOrResizeNote,
    onPreviewPitch,
    rowHeightPx,
    rowIndexByPitch,
    rows,
    stepTicks,
    stepWidthPx,
    totalTicks,
  ]);

  const startDrag = (e: ReactPointerEvent, note: StudioNote, mode: "move" | "resize") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelectNote(note.id);
    const initial: DragState = {
      mode,
      noteId: note.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origPitch: note.pitch,
      origStartTick: note.startTick,
      origDurationTicks: note.durationTicks,
      pitch: note.pitch,
      startTick: note.startTick,
      durationTicks: note.durationTicks,
      moved: false,
    };
    dragRef.current = initial;
    setDrag(initial);
  };

  const trackColor = getTrackColor(activeTrack.colorIndex);
  const placeCursor = (row: number, column: number, page = grid.pageIndex) =>
    setCursor({ row, column, page, target: seekTarget });
  const caret = useRef<HTMLButtonElement>(null);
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
  const displayedNotes = useMemo(() => {
    const grouped = new Map<number, StudioNote[]>();
    for (const original of activeTrack.notes) {
      const note =
        drag && drag.noteId === original.id
          ? {
              ...original,
              pitch: drag.pitch,
              startTick: drag.startTick,
              durationTicks: drag.durationTicks,
            }
          : original;
      if (note.startTick >= grid.lastTick || note.startTick + note.durationTicks < grid.firstTick)
        continue;
      const list = grouped.get(note.pitch);
      if (list) list.push(note);
      else grouped.set(note.pitch, [note]);
    }
    return grouped;
  }, [activeTrack.notes, drag, grid.firstTick, grid.lastTick]);

  const rowIndex = Math.min(cursor.row, rows.length - 1);
  const targetColumn =
    cursor.target === seekTarget
      ? cursor.column
      : Math.floor((seekTarget.tick - grid.startTick) / stepTicks);
  const column = Math.max(0, Math.min(targetColumn, Math.round(gridWidthPx / stepWidthPx) - 1));
  const currentRow = rows[rowIndex];
  const currentTick = Math.round(grid.startTick + column * stepTicks);
  const endTick = Math.min(totalTicks, Math.round(grid.startTick + gridWidthPx / grid.scale));
  const rangeStart = Math.round(grid.startTick);
  const caretLeft = column * stepWidthPx;
  const jump = (row: number, column: number) => {
    const nextColumn = Math.max(0, Math.min(Math.round(gridWidthPx / stepWidthPx) - 1, column));
    placeCursor(Math.max(0, Math.min(rows.length - 1, row)), nextColumn);
    requestAnimationFrame(() =>
      caret.current?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
  };

  const activateCell = (pitch: number, col: number) => {
    const start = Math.round(grid.startTick + col * stepTicks);
    if (start >= totalTicks) return;
    const end = Math.round(grid.startTick + (col + 1) * stepTicks);
    const hit = activeTrack.notes.find(
      (note) =>
        note.pitch === pitch && note.startTick < end && start < note.startTick + note.durationTicks,
    );
    if (hit) onSelectNote(hit.id);
    else onAddNote(pitch, start);
  };
  const noteBox = (note: StudioNote) => {
    const left = Math.max(0, (note.startTick - grid.startTick) * grid.scale);
    const right = Math.min(
      gridWidthPx,
      (note.startTick + note.durationTicks - grid.startTick) * grid.scale,
    );
    return { left: left + 1, width: Math.max(6, right - left - 2) };
  };
  const playhead =
    playheadX >= 0 && playheadX <= gridWidthPx ? (
      <span
        className="roll-playhead"
        style={{ left: Math.min(playheadX, gridWidthPx - 2) }}
        aria-hidden="true"
      />
    ) : null;

  const lines = grid.cells.map((cell) => (
    <i
      key={cell.column}
      style={{ left: cell.left }}
      data-boundary={cell.barBoundary ? "bar" : cell.beatBoundary ? "beat" : undefined}
    />
  ));

  return (
    <>
      {grid.pages > 1 && (
        <label className="flex items-center gap-1 px-3 py-1 font-mono text-xs text-text-muted">
          {t(locale, "rollPage")}
          <input
            type="number"
            min={1}
            max={grid.pages}
            value={grid.pageIndex + 1}
            className="field w-24 text-right"
            onChange={(event) => {
              const next = event.currentTarget.valueAsNumber;
              if (!Number.isSafeInteger(next)) return;
              placeCursor(rowIndex, 0, Math.min(grid.pages, Math.max(1, next)) - 1);
              if (pane.current) pane.current.scrollLeft = 0;
            }}
          />
          / {grid.pages}
        </label>
      )}
      <div
        ref={pane}
        className="roll-matrix"
        data-drum={isDrumTrack}
        onScroll={(event) => {
          const left = event.currentTarget.scrollLeft;
          setViewport((previous) => (previous.left === left ? previous : { ...previous, left }));
        }}
      >
        <div
          className="roll-paper"
          style={{ gridTemplateColumns: `var(--key-width) ${gridWidthPx}px` }}
        >
          <div className="roll-corner">
            <span>{t(locale, "barUnit")}</span>
            <span className="meter" title={t(locale, "meter")}>
              {meter}
            </span>
          </div>
          <div className="roll-ruler">
            <div className="roll-lines" aria-hidden="true">
              {lines}
            </div>
            {grid.labels.map(({ bar, left }) => (
              <b key={bar} style={{ left }}>
                {bar + 1}
              </b>
            ))}
            {playhead}
            <input
              type="range"
              min={rangeStart}
              max={endTick}
              step={1}
              value={Math.max(rangeStart, Math.min(endTick, playheadTick))}
              aria-label={t(locale, "timeRuler")}
              aria-valuetext={`${playheadTick} tick`}
              onChange={(event) => onSeek(event.currentTarget.valueAsNumber)}
              onKeyDown={(event) => {
                if (!isPlainKey(event)) return;
                if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                  event.preventDefault();
                  onSeek(
                    Math.round(playheadTick + (event.key === "ArrowLeft" ? -stepTicks : stepTicks)),
                  );
                }
              }}
            />
          </div>
          <fieldset className="roll-keys" ref={keys} aria-label={t(locale, "keyPreview")}>
            {rows.map((row, index) => (
              <button
                key={row.pitch}
                type="button"
                tabIndex={index === rowIndex ? 0 : -1}
                onFocus={() => placeCursor(index, column)}
                aria-keyshortcuts="ArrowUp ArrowDown Home End"
                onKeyDown={(event) => {
                  if (!isPlainKey(event)) return;
                  let next = index;
                  switch (event.key) {
                    case "ArrowUp":
                      next--;
                      break;
                    case "ArrowDown":
                      next++;
                      break;
                    case "Home":
                      next = 0;
                      break;
                    case "End":
                      next = rows.length - 1;
                      break;
                    default:
                      return;
                  }
                  event.preventDefault();
                  keys.current?.querySelectorAll("button")[next]?.focus();
                }}
                data-black={row.black}
                data-anchor={row.pitch % 12 === 0}
                aria-label={row.label}
                onClick={() => onPreviewPitch(row.pitch)}
              >
                {row.black ? "" : row.label}
              </button>
            ))}
          </fieldset>
          <div className="roll-notes">
            <button
              type="button"
              ref={caret}
              className="roll-caret"
              aria-label={`${t(locale, "editNotes")} · ${currentRow.label} · ${currentTick} tick`}
              style={{
                left: caretLeft,
                width: stepWidthPx,
                top: `calc(${rowIndex} * var(--row-height))`,
              }}
              onKeyDown={(event) => {
                if (!isPlainKey(event)) return;
                switch (event.key) {
                  case "ArrowLeft":
                    jump(rowIndex, column - 1);
                    break;
                  case "ArrowRight":
                    jump(rowIndex, column + 1);
                    break;
                  case "ArrowUp":
                    jump(rowIndex - 1, column);
                    break;
                  case "ArrowDown":
                    jump(rowIndex + 1, column);
                    break;
                  case "Escape":
                    onSelectNote(null);
                    break;
                  default:
                    return;
                }
                event.preventDefault();
              }}
              onClick={() => activateCell(currentRow.pitch, column)}
            />
            {rows.map((row, index) => (
              <div
                key={row.pitch}
                className="roll-lane"
                data-black={row.black}
                data-anchor={row.pitch % 12 === 0}
              >
                <button
                  type="button"
                  className="roll-empty"
                  tabIndex={-1}
                  aria-label={row.label}
                  onClick={(event) => {
                    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
                    const col =
                      event.detail === 0 ? column : Math.max(0, Math.floor(x / stepWidthPx));
                    placeCursor(index, col);
                    caret.current?.focus({ preventScroll: true });
                    activateCell(row.pitch, col);
                  }}
                />
                {ghostNotesByPitch.get(row.pitch)?.map(({ note, color }) => (
                  <i
                    key={note.id}
                    aria-hidden="true"
                    className="note-block ghost-note"
                    style={{ ...noteBox(note), backgroundColor: color }}
                  />
                ))}
                {displayedNotes.get(row.pitch)?.map((note) => (
                  <button
                    type="button"
                    key={note.id}
                    tabIndex={-1}
                    className="note-block"
                    style={{
                      ...noteBox(note),
                      backgroundColor: trackColor,
                    }}
                    aria-label={`${row.label} · ${t(locale, "velocity")} ${note.velocity}`}
                    aria-pressed={note.id === selectedNoteId}
                    onPointerDown={(event) => {
                      placeCursor(
                        index,
                        Math.max(0, Math.floor((note.startTick - grid.startTick) / stepTicks)),
                      );
                      startDrag(
                        event,
                        note,
                        event.target === event.currentTarget ? "move" : "resize",
                      );
                    }}
                    onClick={() => onSelectNote(note.id)}
                    onDoubleClick={() => onRemoveNote(note.id)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      onRemoveNote(note.id);
                    }}
                  >
                    {row.label}
                    <span aria-hidden="true" />
                  </button>
                ))}
              </div>
            ))}
            <div className="roll-lines" aria-hidden="true">
              {lines}
            </div>
            {playhead}
          </div>
        </div>
      </div>
      <div className="velocity-lane" aria-hidden="true">
        <b>VEL</b>
        <div style={{ width: gridWidthPx, transform: `translateX(${-viewport.left}px)` }}>
          <div className="roll-lines">{lines}</div>
          {Array.from(displayedNotes.values())
            .flat()
            .map((note) => (
              <i
                key={note.id}
                style={{
                  height: `${(note.velocity / 127) * 95}%`,
                  left: (note.startTick - grid.startTick) * grid.scale,
                  backgroundColor: trackColor,
                }}
              />
            ))}
        </div>
      </div>
    </>
  );
}
