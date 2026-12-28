"use client";

import {
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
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
  octaveOffset,
  showGhostNotes,
  onSelectNote,
  onAddNote,
  onRemoveNote,
  onMoveOrResizeNote,
  onPreviewPitch,
}: StudioPianoRollProps) {
  const isDrumTrack = activeTrack.isDrum;
  const totalTicks = getTotalTicks(project);
  const pane = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ left: 0, width: 1000 });
  const [page, setPage] = useState(0);
  useLayoutEffect(() => {
    const element = pane.current!;
    const measure = () => setViewport({ left: element.scrollLeft, width: element.clientWidth });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  const grid = useMemo(
    () => gridWindow(project, page, viewport.left, viewport.width),
    [project, page, viewport],
  );
  const { step: stepTicks, pixels: stepWidthPx, width: gridWidthPx } = grid;
  const rowHeightPx = isDrumTrack ? 34 : 22;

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
  const playheadX = (playheadTick - grid.startTick) * grid.scale;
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

  return (
    <>
      {grid.pages > 1 && (
        <label className="flex items-center gap-1 px-3 py-1 font-mono text-xs text-text-muted">
          PAGE
          <input
            type="number"
            min={1}
            max={grid.pages}
            value={grid.pageIndex + 1}
            className="w-24 bg-canvas text-right text-text"
            onChange={(e) => {
              setPage(Math.min(grid.pages, Math.max(1, Math.round(Number(e.target.value)))) - 1);
              if (pane.current) pane.current.scrollLeft = 0;
            }}
          />
          / {grid.pages}
        </label>
      )}
      <div
        ref={pane}
        onScroll={(e) => {
          const left = e.currentTarget.scrollLeft;
          setViewport((prev) => (prev.left === left ? prev : { ...prev, left }));
        }}
        className="flex-1 overflow-auto bg-canvas select-none"
      >
        <div className="flex" style={{ minWidth: `${gridWidthPx + 72}px` }}>
          {/* 左側ピッチ / ドラム鍵盤列 */}
          <div className="sticky left-0 z-20 w-[72px] shrink-0 border-r border-border bg-surface">
            <div className="sticky top-0 z-30 h-6 border-b border-border bg-elevated px-2 font-mono text-xs leading-6 text-text-muted">
              {isDrumTrack ? "KIT" : "KEY"}
            </div>
            {rows.map((row) => (
              <button
                key={row.pitch}
                type="button"
                onClick={() => onPreviewPitch(row.pitch)}
                style={{ height: `${rowHeightPx}px` }}
                className={`flex w-full cursor-pointer items-center justify-between border-b border-border/60 px-2 font-mono text-xs transition-colors hover:bg-elevated ${
                  row.black ? "bg-canvas text-text-muted" : "bg-surface text-text"
                }`}
              >
                <span className="truncate">{row.label}</span>
              </button>
            ))}
          </div>

          {/* 右側タイムライングリッド */}
          <div className="relative flex-1 overflow-clip" style={{ width: `${gridWidthPx}px` }}>
            {/* 小節ルーラー */}
            <div className="sticky top-0 z-10 flex h-6 border-b border-border bg-elevated">
              {grid.labels.map(({ bar, left }) => (
                <div
                  key={bar}
                  style={{ left }}
                  className="absolute border-l border-border px-1.5 font-mono text-xs leading-6 whitespace-nowrap text-text-muted"
                >
                  BAR {bar + 1}
                </div>
              ))}
            </div>

            {/* ノートグリッド行 */}
            <div className="relative">
              {rows.map((row) => {
                const ghosts = ghostNotesByPitch.get(row.pitch);
                const rowNotes = displayedNotes.get(row.pitch) ?? [];

                return (
                  <div
                    key={row.pitch}
                    style={{ height: `${rowHeightPx}px` }}
                    className={`relative flex border-b border-border/40 ${
                      row.black ? "bg-surface/40" : "bg-canvas"
                    }`}
                  >
                    {grid.cells.map(
                      ({
                        column: stepIdx,
                        tick: startTick,
                        left,
                        barBoundary: isBarBoundary,
                        beatBoundary: isBeatBoundary,
                      }) => (
                        <button
                          key={stepIdx}
                          type="button"
                          aria-label={`Add note ${row.label} at step ${stepIdx + 1}`}
                          onClick={() => onAddNote(row.pitch, startTick)}
                          style={{ width: stepWidthPx, left }}
                          className={`absolute h-full cursor-crosshair border-r transition-colors hover:bg-elevated/60 ${
                            isBarBoundary
                              ? "border-l border-r-border/40 border-l-border"
                              : isBeatBoundary
                                ? "border-r-border/50"
                                : "border-r-border/25"
                          }`}
                        />
                      ),
                    )}

                    {/* 他トラックのゴーストノート */}
                    {ghosts?.map(({ note, color }) => {
                      const leftPx = Math.max(0, (note.startTick - grid.startTick) * grid.scale);
                      const widthPx = Math.max(
                        10,
                        Math.min(
                          gridWidthPx,
                          (note.startTick + note.durationTicks - grid.startTick) * grid.scale,
                        ) -
                          leftPx -
                          2,
                      );
                      return (
                        <span
                          key={note.id}
                          aria-hidden="true"
                          style={{
                            left: `${leftPx + 1}px`,
                            width: `${widthPx}px`,
                            height: `${rowHeightPx - 6}px`,
                            backgroundColor: color,
                          }}
                          className="pointer-events-none absolute top-[3px] rounded-[2px] opacity-20"
                        />
                      );
                    })}

                    {/* アクティブトラックのノートブロック (ドラッグ移動 + 右端ドラッグ伸縮) */}
                    {rowNotes.map((note) => {
                      const leftPx = Math.max(0, (note.startTick - grid.startTick) * grid.scale);
                      const widthPx = Math.max(
                        14,
                        Math.min(
                          gridWidthPx,
                          (note.startTick + note.durationTicks - grid.startTick) * grid.scale,
                        ) -
                          leftPx -
                          2,
                      );
                      const isSelected = selectedNoteId === note.id;
                      const opacity = 0.58 + (note.velocity / 127) * 0.42;

                      return (
                        <div
                          key={note.id}
                          style={{
                            left: `${leftPx + 1}px`,
                            width: `${widthPx}px`,
                            height: `${rowHeightPx - 4}px`,
                            backgroundColor: trackColor,
                            opacity,
                          }}
                          className={`absolute top-[2px] flex items-stretch rounded-[2px] border ${
                            isSelected ? "z-10 border-text ring-1 ring-text" : "border-canvas/70"
                          }`}
                        >
                          <button
                            type="button"
                            aria-label={`${row.label} velocity ${note.velocity}`}
                            title={`${row.label} · vel ${note.velocity} (drag to move, drag right edge to resize, double-click to remove)`}
                            onPointerDown={(e) => startDrag(e, note, "move")}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              onRemoveNote(note.id);
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              onRemoveNote(note.id);
                            }}
                            className="h-full flex-1 cursor-grab active:cursor-grabbing"
                          />
                          <button
                            type="button"
                            tabIndex={-1}
                            aria-label={`Resize ${row.label}`}
                            onPointerDown={(e) => startDrag(e, note, "resize")}
                            className="h-full w-1.5 shrink-0 cursor-ew-resize bg-canvas/35 hover:bg-canvas/70"
                          />
                        </div>
                      );
                    })}
                  </div>
                );
              })}

              {playheadX >= 0 && playheadX <= gridWidthPx && (
                <div
                  aria-hidden="true"
                  style={{ left: `${playheadX}px` }}
                  className="pointer-events-none absolute inset-y-0 z-10 w-[1.5px] bg-accent"
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
