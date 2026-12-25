"use client";

import { useMemo } from "react";
import { GM_DRUM_CHANNEL } from "@/lib/midi";
import { getTrackColor } from "@/lib/format";
import {
  STUDIO_DRUM_ROWS,
  getStepTicks,
  getTotalTicks,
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

interface StudioPianoRollProps {
  project: StudioProject;
  activeTrack: StudioTrack;
  selectedNoteId: string | null;
  playheadTimeSeconds: number;
  durationSeconds: number;
  onSelectNote: (noteId: string | null) => void;
  onAddNote: (pitch: number, startTick: number) => void;
  onRemoveNote: (noteId: string) => void;
  onPreviewPitch: (pitch: number) => void;
}

export function StudioPianoRoll({
  project,
  activeTrack,
  selectedNoteId,
  playheadTimeSeconds,
  durationSeconds,
  onSelectNote,
  onAddNote,
  onRemoveNote,
  onPreviewPitch,
}: StudioPianoRollProps) {
  const isDrumTrack = activeTrack.channel === GM_DRUM_CHANNEL;
  const stepTicks = getStepTicks(project.ppq, project.gridDivision);
  const totalTicks = getTotalTicks(project);
  const totalSteps = Math.max(1, Math.floor(totalTicks / stepTicks));
  const stepsPerBar = Math.max(1, Math.round((project.ppq * project.beatsPerBar) / stepTicks));
  const stepsPerBeat = Math.max(1, Math.round(project.ppq / stepTicks));
  const stepWidthPx = project.gridDivision === 16 ? 26 : project.gridDivision === 8 ? 34 : 48;
  const gridWidthPx = totalSteps * stepWidthPx;

  const rows = useMemo(() => {
    if (isDrumTrack) {
      return STUDIO_DRUM_ROWS.map((r) => ({ pitch: r.pitch, label: r.label, black: false }));
    }
    const list: { pitch: number; label: string; black: boolean }[] = [];
    // C6 (84) down to C3 (48) — 3 octaves (bass tracks shift down to C2..C5)
    const high = activeTrack.name.toLowerCase().includes("bass") ? 60 : 84;
    const low = high - 36;
    for (let pitch = high; pitch >= low; pitch--) {
      list.push({
        pitch,
        label: formatPitchLabel(pitch),
        black: isBlackKey(pitch),
      });
    }
    return list;
  }, [activeTrack.name, isDrumTrack]);

  const rowHeightPx = isDrumTrack ? 32 : 22;
  const trackColor = getTrackColor(activeTrack.colorIndex);
  const playheadRatio =
    durationSeconds > 0 ? Math.min(1, playheadTimeSeconds / durationSeconds) : 0;
  const playheadX = playheadRatio * gridWidthPx;

  return (
    <div className="overflow-hidden rounded-panel border border-border bg-canvas">
      <div className="max-h-[460px] overflow-auto">
        <div className="flex" style={{ minWidth: `${gridWidthPx + 72}px` }}>
          {/* 左側ピッチ / ドラム鍵盤列 */}
          <div className="sticky left-0 z-10 w-[72px] shrink-0 border-r border-border bg-surface">
            <div className="h-6 border-b border-border bg-elevated px-2 font-mono text-[10px] leading-6 text-text-muted">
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
              {rows.map((row) => (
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

                  {/* 該当ピッチのノートブロック */}
                  {activeTrack.notes
                    .filter((n) => n.pitch === row.pitch)
                    .map((note) => {
                      const leftPx = (note.startTick / stepTicks) * stepWidthPx;
                      const widthPx = Math.max(
                        12,
                        (note.durationTicks / stepTicks) * stepWidthPx - 2,
                      );
                      const isSelected = selectedNoteId === note.id;
                      const opacity = 0.55 + (note.velocity / 127) * 0.45;

                      return (
                        <button
                          key={note.id}
                          type="button"
                          aria-label={`${row.label} velocity ${note.velocity}`}
                          title={`${row.label} · vel ${note.velocity} (click to select, double-click to remove)`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectNote(isSelected ? null : note.id);
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            onRemoveNote(note.id);
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onRemoveNote(note.id);
                          }}
                          style={{
                            left: `${leftPx + 1}px`,
                            width: `${widthPx}px`,
                            height: `${rowHeightPx - 4}px`,
                            backgroundColor: trackColor,
                            opacity,
                          }}
                          className={`absolute top-[2px] cursor-pointer rounded-[2px] border text-left transition-transform ${
                            isSelected ? "z-10 border-text ring-1 ring-text" : "border-canvas/70"
                          }`}
                        />
                      );
                    })}
                </div>
              ))}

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
    </div>
  );
}
