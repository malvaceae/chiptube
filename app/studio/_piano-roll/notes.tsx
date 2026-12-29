import {
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { getTrackColor } from "@/components/ui/track-color";
import type { gridWindow } from "@/lib/studio/grid";
import type { StudioNote, StudioTrack } from "@/lib/studio/project";
import type { KeyRow } from "./keyboard";
import { GridLines } from "./ruler";
interface Drag {
  original: StudioNote;
  note: StudioNote;
  pointer: number;
  x: number;
  y: number;
  resize: boolean;
  row: number;
}
interface NotesProps {
  track: StudioTrack;
  tracks: StudioTrack[];
  ghost: boolean;
  rows: KeyRow[];
  grid: ReturnType<typeof gridWindow>;
  row: number;
  column: number;
  rowHeight: number;
  total: number;
  head: number;
  visible: StudioNote[];
  selected: string | null;
  place: (row: number, column: number) => void;
  onSelect: (id: string | null) => void;
  onAdd: (pitch: number, start: number) => void;
  onPreview: (pitch: number) => void;
  onChange: (
    id: string,
    patch: { pitch: number; startTick: number; durationTicks: number },
  ) => void;
  onRemove: (id: string) => void;
}
export function Notes({
  track,
  tracks,
  ghost,
  rows,
  grid,
  row,
  column,
  rowHeight,
  total,
  head,
  visible,
  selected,
  place,
  onSelect,
  onAdd,
  onPreview,
  onChange,
  onRemove,
}: NotesProps) {
  const locale = useLocale();
  const caret = useRef<HTMLButtonElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const byPitch = useMemo(() => new Map(rows.map((key, i) => [key.pitch, i])), [rows]);
  const shades = useMemo(() => {
    if (!ghost || track.isDrum) return [];
    return tracks
      .filter((part) => part !== track && !part.isDrum && !part.muted)
      .flatMap((part) =>
        part.notes
          .filter(
            (n) => n.startTick < grid.lastTick && n.startTick + n.durationTicks > grid.firstTick,
          )
          .map((note) => ({ note, color: part.colorIndex })),
      );
  }, [ghost, track, tracks, grid.firstTick, grid.lastTick]);
  const last = Math.round(grid.width / grid.pixels) - 1;
  const tick = (col: number) => Math.round(grid.startTick + col * grid.step);
  function activate(i: number, col: number) {
    if (!rows[i] || col < 0 || col > last) return;
    const pitch = rows[i].pitch,
      start = tick(col);
    if (start >= total) return;
    place(i, col);
    const hit = track.notes.find(
      (n) =>
        n.pitch === pitch && n.startTick < tick(col + 1) && n.startTick + n.durationTicks > start,
    );
    if (hit) onSelect(hit.id);
    else onAdd(pitch, start);
  }
  function start(e: PointerEvent<HTMLButtonElement>, note: StudioNote, i: number) {
    if (e.button !== 0 || !e.isPrimary) return;
    const target = e.currentTarget;
    const box = target.getBoundingClientRect();
    const resize = e.clientX >= box.right - Math.min(9, box.width * 0.35);
    const col = Math.floor((note.startTick - grid.startTick) / grid.step);
    place(i, Math.max(0, col));
    onSelect(note.id);
    target.setPointerCapture(e.pointerId);
    setDrag({
      pointer: e.pointerId,
      original: note,
      note,
      x: e.clientX,
      y: e.clientY,
      resize,
      row: i,
    });
  }
  function move(e: PointerEvent) {
    if (!drag || drag.pointer !== e.pointerId) return;
    const { original, resize } = drag;
    const dx = Math.round((e.clientX - drag.x) / grid.pixels) * grid.step;
    const dy = Math.round((e.clientY - drag.y) / rowHeight);
    const next = rows[Math.max(0, Math.min(rows.length - 1, drag.row + dy))];
    const note = resize
      ? {
          ...original,
          durationTicks: Math.max(
            1,
            Math.min(
              Math.max(total - original.startTick, original.durationTicks),
              original.durationTicks + Math.round(dx),
            ),
          ),
        }
      : {
          ...original,
          startTick: Math.max(
            0,
            Math.min(
              Math.max(total - original.durationTicks, original.startTick),
              original.startTick + Math.round(dx),
            ),
          ),
          pitch: next.pitch,
        };
    if (note.pitch !== drag.note.pitch) onPreview(note.pitch);
    if (
      note.pitch !== drag.note.pitch ||
      note.durationTicks !== drag.note.durationTicks ||
      note.startTick !== drag.note.startTick
    )
      setDrag({ ...drag, note });
  }
  function finish(e: PointerEvent) {
    if (!drag || drag.pointer !== e.pointerId) return;
    setDrag(null);
    const { pitch, startTick, durationTicks } = drag.note;
    const n = drag.original;
    if (n.pitch !== pitch || n.startTick !== startTick || n.durationTicks !== durationTicks)
      onChange(n.id, { pitch, startTick, durationTicks });
  }
  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.nativeEvent.isComposing) return;
    const key = e.key;
    if (key === "Escape") onSelect(null);
    else if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key)) {
      place(
        Math.max(
          0,
          Math.min(rows.length - 1, row + (key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0)),
        ),
        Math.max(
          0,
          Math.min(last, column + (key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0)),
        ),
      );
      caret.current?.focus({ preventScroll: true });
      requestAnimationFrame(() =>
        caret.current?.scrollIntoView({ block: "nearest", inline: "nearest" }),
      );
    } else return;
    e.preventDefault();
  }
  function block(original: StudioNote, color: number, inactive: boolean) {
    const note = !inactive && drag?.original.id === original.id ? drag.note : original;
    const i = byPitch.get(note.pitch);
    if (i === undefined) return null;
    const from = Math.max(0, (note.startTick - grid.startTick) * grid.scale);
    const to = Math.min(
      grid.width,
      (note.startTick + note.durationTicks - grid.startTick) * grid.scale,
    );
    const style = {
      left: from,
      top: "calc(" + i + " * var(--rh) + 2px)",
      width: Math.max(5, to - from - 1),
      "--velocity": note.velocity / 127,
      "--tone": getTrackColor(color),
    } as CSSProperties;
    if (inactive) return <div key={note.id} className="ghost block" style={style} />;
    return (
      <button
        type="button"
        tabIndex={-1}
        key={note.id}
        className={selected === note.id ? "chosen block" : "block"}
        data-note={note.id}
        style={style}
        aria-label={rows[i].label + " · " + t(locale, "velocity") + " " + note.velocity}
        aria-pressed={note.id === selected}
        onPointerDown={(e) => start(e, note, i)}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={() => setDrag(null)}
        onKeyDown={onKeyDown}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(note.id);
        }}
        onDoubleClick={() => onRemove(note.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          onRemove(note.id);
        }}
      >
        {rows[i].label}
      </button>
    );
  }
  return (
    <div className="notes">
      {rows.map(({ pitch, label, black }, i) => (
        <button
          type="button"
          key={pitch}
          tabIndex={-1}
          className={black ? "lane half" : "lane"}
          aria-label={label}
          onClick={(e) => {
            const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
            caret.current?.focus({ preventScroll: true });
            activate(i, Math.floor(x / grid.pixels));
          }}
        />
      ))}
      <GridLines grid={grid} />
      <button
        type="button"
        className="cellFocus"
        ref={caret}
        aria-label={
          t(locale, "editNotes") + " · " + rows[row].label + " · " + tick(column) + " tick"
        }
        onKeyDown={onKeyDown}
        onClick={() => activate(row, column)}
        style={{
          left: column * grid.pixels,
          top: "calc(var(--rh) * " + row + ")",
          width: grid.pixels,
        }}
      />
      {shades.map(({ note, color }) => block(note, color, true))}
      {visible.map((note) => block(note, track.colorIndex, false))}
      {head >= 0 && head <= grid.width && (
        <div className="cursor" style={{ left: Math.min(grid.width - 2, head) }} />
      )}
    </div>
  );
}
