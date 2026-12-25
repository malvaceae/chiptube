"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { getTrackColor } from "@/lib/format";
import { GM_DRUM_CHANNEL } from "@/lib/midi";
import {
  STUDIO_DRUM_ROWS,
  getStepTicks,
  getTotalTicks,
  type StudioNote,
  type StudioProject,
  type StudioTrack,
} from "@/lib/studio/project";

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
  playheadTimeSeconds: number;
  durationSeconds: number;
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
  playheadTimeSeconds,
  durationSeconds,
  octaveOffset,
  showGhostNotes,
  onSelectNote,
  onAddNote,
  onRemoveNote,
  onMoveOrResizeNote,
  onPreviewPitch,
}: StudioPianoRollProps) {
  const isDrumTrack = activeTrack.channel === GM_DRUM_CHANNEL;
  const stepTicks = getStepTicks(project.ppq, project.gridDivision);
  const totalTicks = getTotalTicks(project);
  const totalSteps = Math.max(1, Math.floor(totalTicks / stepTicks));
  const stepsPerBar = Math.max(1, Math.round((project.ppq * project.beatsPerBar) / stepTicks));
  const stepsPerBeat = Math.max(1, Math.round(project.ppq / stepTicks));
  const stepWidthPx = project.gridDivision === 16 ? 26 : project.gridDivision === 8 ? 36 : 52;
  const gridWidthPx = totalSteps * stepWidthPx;
  const rowHeightPx = isDrumTrack ? 34 : 22;

  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const rows = useMemo(() => {
    if (isDrumTrack) {
      return STUDIO_DRUM_ROWS.map((r) => ({ pitch: r.pitch, label: r.label, black: false }));
    }
    const baseHigh = activeTrack.name.toLowerCase().includes("bass") ? 60 : 84;
    const high = Math.max(36, Math.min(108, baseHigh + octaveOffset * 12));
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
  }, [activeTrack.name, isDrumTrack, octaveOffset]);

  const rowIndexByPitch = useMemo(() => {
    const map = new Map<number, number>();
    rows.forEach((row, idx) => map.set(row.pitch, idx));
    return map;
  }, [rows]);

  const ghostNotesByPitch = useMemo(() => {
    const map = new Map<number, Array<{ note: StudioNote; color: string }>>();
    if (!showGhostNotes || isDrumTrack) return map;
    for (const track of project.tracks) {
      if (track.id === activeTrack.id || track.muted || track.channel === GM_DRUM_CHANNEL) {
        continue;
      }
      const color = getTrackColor(track.colorIndex);
      for (const note of track.notes) {
        const list = map.get(note.pitch);
        if (list) list.push({ note, color });
        else map.set(note.pitch, [{ note, color }]);
      }
    }
    return map;
  }, [activeTrack.id, isDrumTrack, project.tracks, showGhostNotes]);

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
        const maxStart = Math.max(0, totalTicks - current.origDurationTicks);
        const nextStart = Math.max(
          0,
          Math.min(maxStart, current.origStartTick + deltaSteps * stepTicks),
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
        const maxDuration = Math.max(stepTicks, totalTicks - current.origStartTick);
        const nextDuration = Math.max(
          stepTicks,
          Math.min(maxDuration, current.origDurationTicks + deltaSteps * stepTicks),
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

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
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
  const playheadRatio =
    durationSeconds > 0 ? Math.min(1, playheadTimeSeconds / durationSeconds) : 0;
  const playheadX = playheadRatio * gridWidthPx;

  // ドラッグ中のノートは現在の仮ピッチ・仮位置へ投影する
  const displayedNotes = useMemo(() => {
    return activeTrack.notes.map((note) =>
      drag && drag.noteId === note.id
        ? {
            ...note,
            pitch: drag.pitch,
            startTick: drag.startTick,
            durationTicks: drag.durationTicks,
          }
        : note,
    );
  }, [activeTrack.notes, drag]);

  return (
    <div className="flex-1 overflow-auto bg-canvas select-none">
      <div className="flex" style={{ minWidth: `${gridWidthPx + 72}px` }}>
        {/* 左側ピッチ / ドラム鍵盤列 */}
        <div className="sticky left-0 z-20 w-[72px] shrink-0 border-r border-border bg-surface">
          <div className="sticky top-0 z-30 h-6 border-b border-border bg-elevated px-2 font-mono text-[10px] leading-6 text-text-muted">
            {isDrumTrack ? "KIT" : "KEY"}
          </div>
          {rows.map((row) => (
            <button
              key={row.pitch}
              type="button"
              onClick={() => onPreviewPitch(row.pitch)}
              style={{ height: `${rowHeightPx}px` }}
              className={`flex w-full cursor-pointer items-center justify-between border-b border-border/60 px-2 font-mono text-[10px] transition-colors hover:bg-elevated ${
                row.black ? "bg-canvas text-text-muted" : "bg-surface text-text"
              }`}
            >
              <span className="truncate">{row.label}</span>
            </button>
          ))}
        </div>

        {/* 右側タイムライングリッド */}
        <div className="relative flex-1" style={{ width: `${gridWidthPx}px` }}>
          {/* 小節ルーラー */}
          <div className="sticky top-0 z-10 flex h-6 border-b border-border bg-elevated">
            {Array.from({ length: project.bars }, (_, barIdx) => (
              <div
                key={barIdx}
                style={{ width: `${stepsPerBar * stepWidthPx}px` }}
                className="shrink-0 border-r border-border px-1.5 font-mono text-[10px] leading-6 text-text-muted"
              >
                BAR {barIdx + 1}
              </div>
            ))}
          </div>

          {/* ノートグリッド行 */}
          <div className="relative">
            {rows.map((row) => {
              const ghosts = ghostNotesByPitch.get(row.pitch);
              const rowNotes = displayedNotes.filter((n) => n.pitch === row.pitch);

              return (
                <div
                  key={row.pitch}
                  style={{ height: `${rowHeightPx}px` }}
                  className={`relative flex border-b border-border/40 ${
                    row.black ? "bg-surface/40" : "bg-canvas"
                  }`}
                >
                  {Array.from({ length: totalSteps }, (_, stepIdx) => {
                    const startTick = stepIdx * stepTicks;
                    const isBarBoundary = stepIdx % stepsPerBar === 0;
                    const isBeatBoundary = stepIdx % stepsPerBeat === 0;
                    return (
                      <button
                        key={stepIdx}
                        type="button"
                        aria-label={`Add note ${row.label} at step ${stepIdx + 1}`}
                        onClick={() => onAddNote(row.pitch, startTick)}
                        style={{ width: `${stepWidthPx}px` }}
                        className={`h-full shrink-0 cursor-crosshair border-r transition-colors hover:bg-elevated/60 ${
                          isBarBoundary
                            ? "border-l border-r-border/40 border-l-border"
                            : isBeatBoundary
                              ? "border-r-border/50"
                              : "border-r-border/25"
                        }`}
                      />
                    );
                  })}

                  {/* 他トラックのゴーストノート */}
                  {ghosts?.map(({ note, color }) => {
                    const leftPx = (note.startTick / stepTicks) * stepWidthPx;
                    const widthPx = Math.max(
                      10,
                      (note.durationTicks / stepTicks) * stepWidthPx - 2,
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
                    const leftPx = (note.startTick / stepTicks) * stepWidthPx;
                    const widthPx = Math.max(
                      14,
                      (note.durationTicks / stepTicks) * stepWidthPx - 2,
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

            {/* プレイヘッド */}
            <div
              aria-hidden="true"
              style={{ left: `${playheadX}px` }}
              className="pointer-events-none absolute inset-y-0 z-10 w-[1.5px] bg-accent"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
