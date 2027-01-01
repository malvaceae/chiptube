import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type RefObject,
} from "react";
import { getTrackColor } from "@/components/ui/track-color";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import {
  canExpandRoll,
  coveredNoteScroll,
  dragPreview,
  selectedNoteScroll,
  noteInView,
  noteSpan,
  notesInView,
  panPosition,
  selectionBox,
  rightClickTarget,
  type GridPan,
  type NoteDrag,
  type NoteViewport,
} from "@/lib/studio/grid";
import { selectRectangle, type NoteShift } from "@/lib/studio/selection";
import type { StudioNote, StudioTrack } from "@/lib/studio/project";
import type { KeyRow } from "./keyboard";
import { moveByCells, type RollGrid } from "./ruler";

interface Drag extends NoteDrag {
  pointer: number;
  touchTarget: HTMLDivElement | null;
  row: number;
  x: number;
  y: number;
  resize: boolean;
  toggle: boolean;
  moved: boolean;
}

interface NotesProps {
  track: StudioTrack;
  tracks: StudioTrack[];
  ghost: boolean;
  rows: KeyRow[];
  grid: RollGrid;
  row: number;
  column: number;
  total: number;
  playhead: number | null;
  visible: StudioNote[];
  selected: ReadonlySet<string>;
  selecting: boolean;
  onShift: (shift: NoteShift) => void;
  place: (row: number, column: number, page?: number) => void;
  onSelect: (ids: ReadonlySet<string>) => void;
  onRemove: (id: string) => void;
  onAdd: (pitch: number, startTick: number) => void;
  onPreview: (pitch: number) => void;
  onChange: (
    id: string,
    patch: { pitch: number; startTick: number; durationTicks: number },
  ) => void;
}

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

function noteViewport(pane: HTMLElement, ruler: HTMLElement): NoteViewport {
  return {
    left: pane.scrollLeft,
    top: pane.scrollTop,
    available: pane.clientHeight - ruler.offsetHeight,
  };
}

// 選択中の音符にだけ取り付け、ドラッグ中は外してポインターの基準を動かさない。
function keepSelectionInView(note: HTMLDivElement, pending: RefObject<NoteViewport | null>) {
  const pane = note.closest<HTMLElement>(".matrix");
  const ruler = pane?.querySelector<HTMLElement>(".ruler");
  const corner = ruler?.querySelector<HTMLElement>(".corner");
  const coarse = matchMedia("(pointer: coarse)").matches;
  if (!pane || !ruler || !corner || (!coarse && !pending.current)) return;

  const layout = () => ({
    expanded: !!document.querySelector(".workTop.expanded"),
    landscape: innerWidth > innerHeight,
    compact: canExpandRoll({ width: innerWidth, height: innerHeight }, true),
    width: pane.clientWidth,
    height: pane.clientHeight,
  });
  const visible = () => {
    const rect = note.getBoundingClientRect();
    const bounds = pane.getBoundingClientRect();
    return (
      rect.left < bounds.right &&
      rect.right > bounds.left + corner.offsetWidth &&
      rect.top < bounds.bottom &&
      rect.bottom > bounds.top + ruler.offsetHeight
    );
  };
  let previous = layout();
  let wasVisible = visible();
  const remember = () => {
    if (pane.clientWidth === previous.width && pane.clientHeight === previous.height)
      wasVisible = visible();
  };
  const observer = new ResizeObserver(() => {
    const next = layout();
    const turned =
      previous.landscape !== next.landscape &&
      previous.width !== next.width &&
      (previous.compact || next.compact);
    // 上欄の行数が変わることがあるので、編集面の再計測後の高さで一度だけ判定する。
    const before = pending.current;
    pending.current = null;
    if (before || (wasVisible && (turned || previous.expanded !== next.expanded))) {
      const rect = note.getBoundingClientRect();
      const bounds = pane.getBoundingClientRect();
      const top = rect.top - bounds.top - ruler.offsetHeight;
      if (!before)
        pane.scrollTop += selectedNoteScroll(top, rect.height, next.height - ruler.offsetHeight);
      else if (
        rect.left < bounds.left + next.width &&
        rect.right > bounds.left + corner.offsetWidth
      ) {
        const delta = coveredNoteScroll(top, rect.height, before, noteViewport(pane, ruler));
        if (delta) pane.scrollTop += delta;
      }
    }
    if (!coarse) return observer.disconnect();
    previous = next;
    remember();
  });
  observer.observe(pane);
  if (coarse) pane.addEventListener("scroll", remember);
  return () => {
    observer.disconnect();
    pane.removeEventListener("scroll", remember);
  };
}

export function Notes({
  track,
  tracks,
  ghost,
  rows,
  grid,
  row,
  column,
  total,
  playhead,
  visible,
  selected,
  selecting,
  onShift,
  place,
  onSelect,
  onRemove,
  onAdd,
  onPreview,
  onChange,
}: NotesProps) {
  const locale = useLocale();
  const caret = useRef<HTMLSpanElement>(null);
  const pan = useRef<(GridPan & { pointer: number; pane: HTMLElement }) | null>(null);
  const rightClick = useRef<EventTarget | null>(null);
  const allowClick = useRef(false);
  const reveal = useRef(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const beforeSelection = useRef<NoteViewport | null>(null);
  function rememberSelection() {
    if (selected.size || selecting || pan.current) return;
    const pane = caret.current?.closest<HTMLElement>(".matrix");
    const ruler = pane?.querySelector<HTMLElement>(".ruler");
    if (
      pane &&
      ruler &&
      pane.closest(".roll")?.querySelector<HTMLElement>(".footline")?.offsetHeight === 0
    )
      beforeSelection.current = noteViewport(pane, ruler);
  }
  const keepSelected = useCallback((note: HTMLDivElement | null) => {
    if (!note) return;
    return keepSelectionInView(note, beforeSelection);
  }, []);
  const last = Math.round(grid.width / grid.pixels) - 1;
  const byPitch = useMemo(() => new Map(rows.map(({ pitch }, i) => [pitch, i])), [rows]);
  const shadows = useMemo(() => {
    if (!ghost) return [];
    return tracks.flatMap((part) => {
      if (part === track || part.isDrum !== track.isDrum) return [];
      return part.notes
        .filter(
          (note) =>
            byPitch.has(note.pitch) &&
            note.startTick < grid.lastTick &&
            note.startTick + note.durationTicks > grid.firstTick,
        )
        .map((note) => ({ part, note }));
    });
  }, [ghost, tracks, track, byPitch, grid.firstTick, grid.lastTick]);

  useLayoutEffect(() => {
    if (!reveal.current) return;
    reveal.current = false;
    caret.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [column, row, grid.pageIndex]);

  const fallback = useRef<{ primary: number; companion: Touch | null } | null>(null);
  const [remaining, setRemaining] = useState<Touch | null>(null);
  function clearTouches() {
    if (fallback.current) fallback.current.companion = null;
    if (remaining) setRemaining(null);
  }

  const touchTarget = drag?.touchTarget ?? remaining?.target;
  useLayoutEffect(() => {
    if (!(touchTarget instanceof HTMLElement)) return;
    const moveTarget = remaining ? touchTarget : touchTarget.parentElement;
    if (!moveTarget) return;
    // Reactのタッチイベントはpassiveなので、直後のタップを奪うChromiumの慣性を直接防ぐ。
    const preventFling = (event: TouchEvent) => {
      if (remaining) {
        // 音符を離した後に残った指の移動でも、慣性が始まる。
        if (event.touches.length !== 1 || event.touches[0].identifier !== remaining.identifier)
          return setRemaining(null);
      } else if (event.type === "touchstart") {
        if (event.touches.length !== 1) return;
        // 慣性スクロール中は開始も最初の移動も取り消せないことがある。
        if (!event.cancelable) {
          fallback.current = { primary: event.touches[0].identifier, companion: null };
          moveTarget.addEventListener("touchmove", preventFling, { passive: false });
        }
      } else {
        const touch = fallback.current;
        if (!touch) return;
        const id = event.changedTouches[0].identifier;
        if (id !== touch.primary) {
          if (id !== touch.companion?.identifier || event.touches.length !== 2) return;
          const [a, b] = event.touches;
          if (a.identifier !== touch.primary && b.identifier !== touch.primary) return;
        }
      }
      if (event.cancelable) event.preventDefault();
    };
    if (remaining) moveTarget.addEventListener("touchmove", preventFling, { passive: false });
    else touchTarget.addEventListener("touchstart", preventFling, { passive: false, once: true });
    return () => {
      fallback.current = null;
      touchTarget.removeEventListener("touchstart", preventFling);
      moveTarget.removeEventListener("touchmove", preventFling);
    };
  }, [touchTarget, remaining]);

  const box = useRef<HTMLDivElement>(null);
  const range = useRef<{
    pointer: number;
    x: number;
    y: number;
    left: number;
    top: number;
    extend: boolean;
    active: boolean;
  } | null>(null);
  function cancelBox() {
    range.current = null;
    if (box.current) box.current.hidden = true;
  }
  function toggle(id: string) {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    onSelect(next);
  }
  function updateBox(event: PointerEvent<HTMLDivElement>, finish = false) {
    const start = range.current;
    if (!start || event.pointerId !== start.pointer || !box.current) return false;
    const area = event.currentTarget;
    const pane = area.closest<HTMLElement>(".matrix");
    if (!pane) return false;
    const rect = area.getBoundingClientRect();
    const viewLeft = pane.scrollLeft;
    const viewRight = Math.min(rect.width, viewLeft + pane.clientWidth - area.offsetLeft);
    const { left, right, top, bottom, first, after } = selectionBox(
      start,
      event.clientX - rect.left,
      event.clientY - rect.top,
      {
        left: viewLeft,
        top: pane.scrollTop,
        right: viewRight,
        bottom: Math.min(rect.height, pane.scrollTop + pane.clientHeight - area.offsetTop),
        rowHeight: rect.height / rows.length,
      },
    );
    start.active ||= Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 6;
    if (start.active) {
      box.current.hidden = false;
      Object.assign(box.current.style, {
        left: left + "px",
        top: top + "px",
        width: Math.max(1, right - left) + "px",
        height: Math.max(1, bottom - top) + "px",
      });
    }
    if (finish) {
      cancelBox();
      if (start.active) {
        const pitches = new Set(rows.slice(first, after).map((r) => r.pitch));
        onSelect(
          selectRectangle(
            visible.filter((note) => noteInView(note, grid, viewLeft, viewRight)),
            pitches,
            grid.startTick + left / grid.scale,
            Math.min(total, grid.startTick + right / grid.scale),
            start.extend ? selected : undefined,
          ),
        );
      } else if (!start.extend) onSelect(new Set());
    }
    return true;
  }
  function abortGesture() {
    beforeSelection.current = null;
    cancelBox();
    pan.current = null;
    allowClick.current = false;
    setDrag(null);
  }
  useLayoutEffect(() => {
    const cancelReveal = () => {
      beforeSelection.current = null;
    };
    // 2本目の指が編集面の外に置かれた場合も補正を取り消す。
    window.addEventListener("pointerdown", cancelReveal, true);
    window.addEventListener("resize", cancelReveal);
    window.addEventListener("blur", abortGesture);
    return () => {
      window.removeEventListener("pointerdown", cancelReveal, true);
      window.removeEventListener("resize", cancelReveal);
      window.removeEventListener("blur", abortGesture);
    };
  }, []);
  function activate(r: number, c: number, extend = selecting) {
    const start = Math.round(grid.startTick + c * grid.step);
    if (!rows[r] || start >= Math.max(1, total) || c < 0 || c > last) return;
    const pitch = rows[r].pitch;
    const next = Math.min(total, Math.round(grid.startTick + (c + 1) * grid.step));
    const hit = track.notes.find(
      (note) =>
        note.pitch === pitch &&
        note.startTick < next &&
        note.startTick + Math.max(1, note.durationTicks) > start,
    );
    place(r, c);
    if (hit) rememberSelection();
    if (extend) {
      if (hit) toggle(hit.id);
      return;
    }
    if (hit) onSelect(new Set([hit.id]));
    else onAdd(pitch, start);
  }

  function begin(event: PointerEvent<HTMLDivElement>, note: StudioNote, r: number) {
    if (event.button !== 0 || !event.isPrimary) return;
    const el = event.currentTarget;
    const area = el.parentElement;
    if (!area) return;
    const rect = el.getBoundingClientRect();
    const bounds = area.getBoundingClientRect();
    const left = bounds.left;
    const column = clamp(Math.floor((event.clientX - left) / grid.pixels), 0, last);

    area.focus({ preventScroll: true });
    place(r, column);
    rememberSelection();
    const toggle = selecting || event.ctrlKey || event.metaKey;
    const group = selected.has(note.id) && (selected.size > 1 || toggle) ? selected : null;
    (group ? area : el).setPointerCapture(event.pointerId);
    if (!toggle && !group) onSelect(new Set([note.id]));
    setDrag({
      toggle,
      group,
      moved: false,
      pointer: event.pointerId,
      touchTarget: event.pointerType === "touch" ? el : null,
      original: note,
      preview: note,
      row: r,
      x: event.clientX - left,
      y: event.clientY - bounds.top,
      resize:
        !group &&
        !toggle &&
        !el.classList.contains("continuing") &&
        event.clientX >= rect.right - Math.min(9, rect.width * 0.35),
    });
  }

  function beginPan(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary && event.pointerType === "touch") {
      allowClick.current = false;
      cancelBox();
      if (drag?.toggle || drag?.group) setDrag(null);
    }
    rightClick.current = rightClickTarget(event);
    if (!event.isPrimary || event.button !== 0) return;
    allowClick.current = false;
    if ((event.target as Element).closest(".block")) return;
    // ズームを閉じるために押した空白には音符を置かない。
    if (document.querySelector("#toolPanel:popover-open .zoomOptions")) return;
    if (selecting || (event.shiftKey && event.pointerType === "mouse")) {
      const area = event.currentTarget;
      area.focus({ preventScroll: true });
      area.setPointerCapture(event.pointerId);
      const rect = area.getBoundingClientRect();
      range.current = {
        pointer: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        left: event.clientX - rect.left,
        top: event.clientY - rect.top,
        active: false,
        extend: event.ctrlKey || event.metaKey,
      };
      return;
    }
    // タッチのスクロールとタップの判定はブラウザーに任せる。
    if (event.pointerType !== "mouse") {
      allowClick.current = true;
      return;
    }
    const pane = event.currentTarget.closest<HTMLElement>(".matrix");
    if (!pane) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pan.current = {
      pointer: event.pointerId,
      pane,
      x: event.clientX,
      y: event.clientY,
      left: pane.scrollLeft,
      top: pane.scrollTop,
      scrolling: false,
    };
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    const start = pan.current;
    if (!start || start.pointer !== event.pointerId) return;
    const position = panPosition(start, event.clientX, event.clientY);
    if (position) {
      start.scrolling = true;
      start.pane.scrollTo(position);
    }
    return start;
  }

  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (range.current?.pointer === event.pointerId) cancelBox();
    if (pan.current?.pointer === event.pointerId) pan.current = null;
    if (drag?.pointer === event.pointerId) {
      beforeSelection.current = null;
      setDrag(null);
    }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    if (updateBox(event) || movePan(event)) return;
    if (!drag || event.pointerId !== drag.pointer) return;
    const { original, resize, preview } = drag;
    const rect = event.currentTarget.getBoundingClientRect();
    const distanceX = event.clientX - rect.left - drag.x;
    const distanceY = event.clientY - rect.top - drag.y;
    if ((drag.toggle || drag.group) && !drag.moved) {
      if (Math.hypot(distanceX, distanceY) < 6) return;
      setDrag({ ...drag, moved: true });
    }
    if (drag.toggle && !drag.group) return;
    const dy = Math.round((distanceY * rows.length) / rect.height);
    const dx = Math.round(distanceX / grid.pixels);
    const note = resize
      ? {
          ...original,
          durationTicks: clamp(
            moveByCells(original.startTick + original.durationTicks, grid.step, dx) -
              original.startTick,
            1,
            Math.max(original.durationTicks, total - original.startTick),
          ),
        }
      : {
          ...original,
          pitch:
            drag.group && !track.isDrum
              ? original.pitch - dy
              : rows[clamp(drag.row + dy, 0, rows.length - 1)].pitch,
          startTick: drag.group
            ? original.startTick + dx * grid.step < 0
              ? Math.round(original.startTick + dx * grid.step)
              : moveByCells(original.startTick, grid.step, dx)
            : clamp(
                moveByCells(original.startTick, grid.step, dx),
                0,
                Math.max(original.startTick, total - original.durationTicks),
              ),
        };
    if (note.pitch !== preview.pitch && note.pitch >= 0 && note.pitch <= 127) onPreview(note.pitch);
    if (
      note.pitch !== preview.pitch ||
      note.startTick !== preview.startTick ||
      note.durationTicks !== preview.durationTicks
    )
      setDrag({ ...drag, moved: true, preview: note });
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (updateBox(event, true)) return;
    const start = movePan(event);
    if (start) {
      pan.current = null;
      allowClick.current =
        !start.scrolling &&
        event.currentTarget.contains(document.elementFromPoint(event.clientX, event.clientY));
      return;
    }
    if (!drag || event.pointerId !== drag.pointer) return;
    setDrag(null);
    if (drag.group && drag.group !== selected) return;
    if (!drag.moved) {
      if (drag.toggle) toggle(drag.original.id);
      else if (drag.group) onSelect(new Set([drag.original.id]));
      return;
    }
    beforeSelection.current = null;
    const {
      original,
      preview: { pitch, startTick, durationTicks },
    } = drag;
    if (
      pitch !== original.pitch ||
      startTick !== original.startTick ||
      durationTicks !== original.durationTicks
    ) {
      if (fallback.current?.companion) setRemaining(fallback.current.companion);
      if (drag.group)
        onShift({ ticks: startTick - original.startTick, pitch: pitch - original.pitch });
      else onChange(original.id, { pitch, startTick, durationTicks });
    }
  }

  function block(part: StudioTrack, source: StudioNote) {
    const active = part === track;
    const note = active && drag ? dragPreview(source, drag, grid) : source;
    if (!note) return null;
    const r = byPitch.get(note.pitch);
    if (r === undefined) return null;
    const span = noteSpan(note, grid);
    const classes = !active ? "block ghost" : selected.has(note.id) ? "block chosen" : "block";
    return (
      <div
        key={part.id + ":" + note.id}
        className={classes + (span.resize ? "" : " continuing")}
        ref={
          active && selected.size === 1 && selected.has(note.id) && !drag ? keepSelected : undefined
        }
        data-note={active ? note.id : undefined}
        aria-hidden={!active}
        style={
          {
            left: span.left,
            top: "calc(" + (100 * r) / rows.length + "% + 2px)",
            width: span.width,
            paddingLeft: Math.min(4, span.width),
            "--velocity": note.velocity / 127,
            "--tone": getTrackColor(part.colorIndex),
          } as CSSProperties
        }
        onPointerDown={active ? (event) => begin(event, note, r) : undefined}
        onTouchEnd={(event) => {
          // 選択後に指の下に現れた編集欄へ、タップ由来のマウス操作を送らない。
          if (active && event.cancelable) event.preventDefault();
        }}
      >
        {active ? rows[r].label : null}
      </div>
    );
  }
  const captured = drag?.group ? undefined : drag?.original;
  const rendered = useMemo(
    () =>
      captured && !visible.includes(captured)
        ? notesInView(track.notes, grid.firstTick, grid.lastTick, captured)
        : visible,
    [visible, captured, track.notes, grid.firstTick, grid.lastTick],
  );
  return (
    <div
      className="notes"
      data-selecting={selecting}
      data-multiple={selected.size > 1}
      aria-multiselectable="true"
      role="grid"
      aria-rowcount={rows.length}
      aria-colcount={last + 1}
      aria-activedescendant={"cell-" + row + "-" + column}
      tabIndex={0}
      aria-label={t(locale, selecting ? "selectHint" : "editNotes")}
      onPointerDown={beginPan}
      onTouchStart={(event) => {
        clearTouches();
        // 2本目を置いた後、音符を動かさずに離す場合もある。
        const touch = fallback.current;
        if (!touch || event.touches.length !== 2) return;
        const other = event.nativeEvent.changedTouches[0];
        if (
          other.target instanceof HTMLElement &&
          other.target !== touchTarget &&
          other.target.matches(".lane, [data-note]")
        )
          touch.companion = other;
      }}
      onTouchCancel={clearTouches}
      onTouchEnd={(event) => {
        if (!remaining || event.target === remaining.target) clearTouches();
      }}
      onBlur={() => {
        clearTouches();
        abortGesture();
      }}
      onContextMenu={(event) => {
        const target = rightClick.current;
        rightClick.current = null;
        if (event.button !== 2 || event.target !== target || !(target instanceof HTMLElement))
          return;
        const id = target.dataset.note;
        if (!id) return;
        event.preventDefault();
        onRemove(id);
      }}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onClick={(event) => {
        const el = event.currentTarget;
        el.focus({ preventScroll: true });
        if (!allowClick.current || (event.target as Element).closest(".block")) return;
        allowClick.current = false;
        const rect = el.getBoundingClientRect();
        const c = clamp(Math.floor((event.clientX - rect.left) / grid.pixels), 0, last);
        const r = clamp(
          Math.floor(((event.clientY - rect.top) * rows.length) / rect.height),
          0,
          rows.length - 1,
        );
        activate(r, c);
      }}
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.nativeEvent.keyCode === 229 ||
          event.nativeEvent.isComposing ||
          event.target !== event.currentTarget
        )
          return;
        if ((drag || range.current) && event.key !== "Escape") {
          if (event.key === "Tab") abortGesture();
          else event.preventDefault();
          return;
        }
        if (
          !event.altKey &&
          !event.shiftKey &&
          event.ctrlKey !== event.metaKey &&
          event.key.toLowerCase() === "a" &&
          document.getSelection()?.isCollapsed !== false &&
          track.notes.some((n) => n.startTick < total)
        ) {
          event.preventDefault();
          if (!event.repeat)
            onSelect(new Set(track.notes.filter((n) => n.startTick < total).map((n) => n.id)));
          return;
        }
        if (
          event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          event.key === "Enter"
        ) {
          event.preventDefault();
          if (!event.repeat) activate(row, column, true);
          return;
        }
        if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
        const { key } = event;
        if (key === "Escape") {
          event.preventDefault();
          if (!drag && !range.current && !pan.current) onSelect(new Set());
          clearTouches();
          abortGesture();
        } else if (key === "Enter") {
          event.preventDefault();
          if (!event.repeat) {
            caret.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
            activate(row, column);
          }
        } else if (
          key === "ArrowUp" ||
          key === "ArrowDown" ||
          key === "ArrowLeft" ||
          key === "ArrowRight"
        ) {
          event.preventDefault();
          const r = row + Number(key === "ArrowDown") - Number(key === "ArrowUp");
          const c = column + Number(key === "ArrowRight") - Number(key === "ArrowLeft");
          reveal.current = true;
          if (c > last && grid.pageIndex + 1 < grid.pages) place(row, 0, grid.pageIndex + 1);
          else if (c < 0 && grid.pageIndex > 0)
            place(row, Number.MAX_SAFE_INTEGER, grid.pageIndex - 1);
          else place(clamp(r, 0, rows.length - 1), clamp(c, 0, last));
        }
      }}
    >
      {rows.map(({ pitch, black, label }, index) => (
        <div
          key={pitch}
          className={black ? "lane half" : "lane"}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- 時刻をまたぐ音符を編集するため、表組みを使わず鍵盤と同じ高さの行を並べる。
          role="row"
          aria-rowindex={index + 1}
        >
          <span
            id={"cell-" + index + "-" + column}
            className="sr"
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- 仮想グリッドで現在の列の音名だけを読み上げる。
            role="gridcell"
            aria-colindex={column + 1}
          >
            {label}
          </span>
        </div>
      ))}
      <div className="lines" style={{ background: grid.background }} />
      <span
        className="cellFocus"
        ref={caret}
        style={{
          left: column * grid.pixels,
          top: (100 * row) / rows.length + "%",
          width: grid.pixels,
        }}
      />
      <div ref={box} className="selectionRect" hidden aria-hidden="true" />
      {shadows.map(({ part, note }) => block(part, note))}
      {rendered.map((note) => block(track, note))}
      {playhead !== null && <div className="cursor" style={{ left: playhead }} />}
    </div>
  );
}
