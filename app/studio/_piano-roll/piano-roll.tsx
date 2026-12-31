import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import {
  getTotalTicks,
  type StudioNote,
  type StudioProject,
  type StudioTrack,
} from "@/lib/studio/project";
import { useRollZoom } from "./use-roll-zoom";
import {
  firstNote,
  notesInView,
  playheadLeft,
  selectionView,
  visibleControlsHeight,
  type RollZoom,
} from "@/lib/studio/grid";
import { keepNumberOnWheel } from "../number-input";
import { initialOctave, Keyboard, keyRows } from "./keyboard";
import { Ruler, columnAt, rollGrid } from "./ruler";
import type { NoteShift } from "@/lib/studio/selection";
import { Notes } from "./notes";
import { Velocity } from "./velocity";
interface StudioPianoRollProps {
  children: ReactNode;
  selectionKey: number;
  zoom: RollZoom;
  onZoom: (value: RollZoom) => void;
  project: StudioProject;
  activeTrack: StudioTrack;
  selected: ReadonlySet<string>;
  revealNotes?: readonly StudioNote[];
  selecting: boolean;
  onShift: (shift: NoteShift) => void;
  playheadTick: number;
  seekTarget: { tick: number; reveal?: boolean };
  seconds: number;
  onSeek: (tick: number, reveal?: boolean) => void;
  octaveOffset: number;
  onOctave: (octave: number) => void;
  showGhostNotes: boolean;
  onSelectNote: (ids: ReadonlySet<string>) => void;
  onRemoveNote: (id: string) => void;
  onAddNote: (pitch: number, startTick: number) => void;
  onMoveOrResizeNote: (
    noteId: string,
    patch: { pitch: number; startTick: number; durationTicks: number },
  ) => void;
  onPreviewPitch: (pitch: number) => void;
}

export function StudioPianoRoll({
  children,
  selectionKey,
  zoom,
  onZoom,
  project,
  activeTrack,
  selected,
  revealNotes,
  selecting,
  onShift,
  playheadTick,
  seekTarget,
  seconds,
  onSeek,
  octaveOffset,
  onOctave,
  showGhostNotes,
  onSelectNote,
  onRemoveNote,
  onAddNote,
  onMoveOrResizeNote,
  onPreviewPitch,
}: StudioPianoRollProps) {
  const locale = useLocale();
  const isDrumTrack = activeTrack.isDrum;
  const totalTicks = getTotalTicks(project);
  const pane = useRef<HTMLDivElement>(null);
  const keys = useRef<HTMLFieldSetElement>(null);
  const [viewport, setViewport] = useState({ left: 0, width: 0, unit: 12 });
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
    const editor = element.parentElement!;
    const workspace = element.closest<HTMLElement>(".workspace")!;
    const transport = workspace.querySelector<HTMLElement>(".tools")!;
    const notices = workspace.querySelector<HTMLElement>(".studioNotices")!;
    const toolbar = workspace.querySelector<HTMLElement>(".pTools")!;
    const numbers = transport.querySelector<HTMLElement>(".numbers")!;
    const clock = transport.querySelector<HTMLElement>(".clockField")!;
    const stamp = clock.querySelector("input")!;
    const pack = transport.querySelector<HTMLElement>(".pack")!;
    const settings = transport.querySelector<HTMLElement>(".smProject")!;
    let noticeTop: number | null = null;
    const measure = () => {
      // 折り返した後も、先頭行の操作間に時刻を戻せるかを同じ幅で判定する。
      const separateClock =
        (numbers.offsetHeight > 0 || getComputedStyle(transport).display === "grid") &&
        stamp.offsetWidth +
          2 *
            (parseFloat(getComputedStyle(clock).paddingLeft) +
              parseFloat(getComputedStyle(transport).columnGap)) >
          settings.offsetLeft - pack.offsetLeft - pack.offsetWidth;
      const atStart = !workspace.scrollTop;
      const newRow = separateClock && !workspace.hasAttribute("data-wrap-clock");
      workspace.toggleAttribute("data-wrap-clock", separateClock);
      const style = getComputedStyle(element);
      if (getComputedStyle(editor).position === "sticky") {
        const minimum =
          Math.ceil(parseFloat(style.minHeight)) + editor.offsetHeight - element.offsetHeight;
        const available = workspace.parentElement!.clientHeight - workspace.offsetTop;
        const page = workspace.querySelector<HTMLElement>(".rollPage");
        // ページ欄が複数行でも、音色に止めた位置から番号欄の一部だけが覗かないようにする。
        toolbar.style.setProperty("--page-height", (page?.offsetHeight ?? 0) + "px");
        const controlsHeight = transport.offsetHeight;
        const expandedWrap = separateClock && !numbers.offsetHeight;
        const scrollClock =
          expandedWrap && controlsHeight + minimum + toolbar.offsetHeight > available;
        const startsScrolling = scrollClock && !workspace.hasAttribute("data-scroll-clock");
        workspace.toggleAttribute("data-scroll-clock", scrollClock);
        workspace.style.setProperty("--transport-height", controlsHeight + "px");
        workspace.style.setProperty(
          "--clock-height",
          separateClock ? "0px" : clock.offsetHeight + "px",
        );
        const fixed = parseFloat(getComputedStyle(workspace).scrollPaddingTop);
        const controls = [toolbar.offsetHeight];
        if (page) controls.push(page.offsetHeight);
        for (const notice of Array.from(notices.children).reverse()) {
          if (notice instanceof HTMLElement) controls.unshift(notice.offsetHeight);
        }
        if (numbers.offsetHeight) {
          const lines = new Set<number>();
          for (const child of numbers.children) {
            if (child instanceof HTMLElement && child.offsetHeight) lines.add(child.offsetTop);
          }
          const count = Math.max(1, lines.size);
          controls.unshift(...Array<number>(count).fill(numbers.offsetHeight / count));
          if (separateClock) controls.unshift(clock.offsetHeight);
        }
        if (scrollClock)
          controls.unshift(
            controlsHeight - fixed + parseFloat(getComputedStyle(transport).marginBottom),
          );
        const required = fixed + minimum + toolbar.offsetHeight;
        workspace.style.setProperty("--required-height", required + "px");
        const height = workspace.clientHeight;
        const room = height - minimum - fixed;
        const visible = visibleControlsHeight(room, controls);
        editor.style.setProperty("--editor-basis", height - fixed - visible + "px");
        // Tabで移動した操作が、上下に固定した再生欄や編集面の裏に隠れないようにする。
        workspace.style.setProperty("--editor-height", editor.offsetHeight + "px");
        // 高さの再計測で時刻も送れるようになると、ブラウザーが音色行に吸着する。
        if ((newRow || startsScrolling) && (atStart || stamp === document.activeElement)) {
          const focused = workspace.querySelector(
            ".pTools :focus, .rollPage :focus, .studioNotice :focus",
          );
          if (focused) focused.scrollIntoView({ block: "nearest", inline: "nearest" });
          else workspace.scrollTop = 0;
        }
        if (
          notices.offsetHeight &&
          noticeTop !== fixed &&
          !workspace.querySelector("input:focus")
        ) {
          notices.scrollIntoView({ block: "start", inline: "nearest" });
        }
        noticeTop = notices.offsetHeight ? fixed : null;
      }
      const unit = Number.parseFloat(style.getPropertyValue("--unit")) || 12;
      setViewport({
        left: element.scrollLeft,
        width: Math.max(1, element.clientWidth - keyboard.offsetWidth),
        unit,
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(workspace.parentElement!);
    observer.observe(workspace);
    observer.observe(notices);
    observer.observe(numbers);
    observer.observe(stamp);
    observer.observe(toolbar);
    observer.observe(editor);
    observer.observe(transport);
    observer.observe(element);
    observer.observe(keyboard);
    measure();
    return () => observer.disconnect();
  }, []);
  const grid = useMemo(
    () => rollGrid(project, page, viewport, zoom.time),
    [project, page, viewport, zoom.time],
  );
  const { pixels: stepWidthPx, width: gridWidthPx } = grid;
  const rows = useMemo(() => keyRows(activeTrack, octaveOffset), [activeTrack, octaveOffset]);
  const placeCursor = (row: number, column: number, page = grid.pageIndex) =>
    setCursor({ row, column, page, target: seekTarget });
  const playheadX = playheadLeft(playheadTick, grid);
  const rememberScroll = useRollZoom(pane, keys, zoom, onZoom, (left) => {
    setViewport((state) => (state.left === left ? state : { ...state, left }));
  });
  const lastSeek = useRef<typeof seekTarget | null>(null);
  useLayoutEffect(() => {
    const element = pane.current;
    if (!element || !viewport.width || lastSeek.current === seekTarget) return;
    const tick = Math.min(seekTarget.tick, totalTicks);
    lastSeek.current = seekTarget;
    if (seekTarget.reveal === false) return;
    const x = (tick - grid.startTick) * grid.scale;
    if (x < element.scrollLeft || x >= element.scrollLeft + viewport.width - 2) {
      element.scrollLeft = Math.max(0, x - viewport.width * 0.27);
    }
  }, [grid, seekTarget, totalTicks, viewport.width]);
  const visible = useMemo(
    () => notesInView(activeTrack.notes, grid.firstTick, grid.lastTick),
    [activeTrack.notes, grid.firstTick, grid.lastTick],
  );
  const openedTrack = useRef<string | null>(null);
  const shown = useRef<typeof revealNotes>(undefined);
  useLayoutEffect(() => {
    if (!revealNotes || shown.current === revealNotes) return;
    const element = pane.current;
    const keyboard = keys.current;
    if (!element || !keyboard || !viewport.width) return;
    openedTrack.current = activeTrack.id;
    const target = selectionView(revealNotes, grid, rows, {
      left: element.scrollLeft,
      top: element.scrollTop,
      width: element.clientWidth - keyboard.offsetWidth,
      height: element.clientHeight - keyboard.offsetTop,
      rowHeight: keyboard.getBoundingClientRect().height / rows.length,
    });
    if (target) {
      const row = rows.findIndex((r) => r.pitch === target.note.pitch);
      if (target.page !== grid.pageIndex || row < 0) {
        if (row < 0) onOctave(initialOctave(target.note.pitch));
        if (target.page !== grid.pageIndex)
          setCursor({ row: Math.max(0, row), column: 0, page: target.page, target: seekTarget });
        return;
      }
      element.scrollTo({ left: target.left, top: target.top });
      // スクロール通知を待たず、描画前に仮想化した音符と目盛りを揃える。
      rememberScroll(element);
    }
    shown.current = revealNotes;
  }, [
    activeTrack.id,
    grid,
    onOctave,
    rememberScroll,
    revealNotes,
    rows,
    seekTarget,
    viewport.width,
  ]);
  useLayoutEffect(() => {
    // 描画用に前後の音符も読み込むが、初期位置は実際に見える時間範囲から選ぶ。
    const element = pane.current;
    const keyboard = keys.current;
    if (!element || !keyboard || !viewport.width || openedTrack.current === activeTrack.id) return;
    const from = grid.startTick + element.scrollLeft / grid.scale;
    const note =
      firstNote(visible, from, from + viewport.width / grid.scale) ?? firstNote(activeTrack.notes);
    const octave = note && !activeTrack.isDrum ? initialOctave(note.pitch) : 0;
    if (octave !== octaveOffset) {
      onOctave(octave);
      return;
    }
    openedTrack.current = activeTrack.id;
    if (!note) return;
    const key = keyboard.elements.item(rows.findIndex((row) => row.pitch === note.pitch));
    if (!(key instanceof HTMLElement)) return;
    const height = element.clientHeight - keyboard.offsetTop;
    if (
      key.offsetTop < element.scrollTop ||
      key.offsetTop + key.offsetHeight > element.scrollTop + height
    )
      element.scrollTop = key.offsetTop - (height - key.offsetHeight) / 2;
  }, [activeTrack, grid, octaveOffset, onOctave, rows, viewport.width, visible]);
  const rowIndex = Math.min(cursor.row, rows.length - 1);
  const targetColumn =
    cursor.page === grid.pageIndex ? cursor.column : columnAt(grid, seekTarget.tick);
  const column = Math.max(0, Math.min(targetColumn, Math.round(gridWidthPx / stepWidthPx) - 1));
  return (
    <>
      {grid.pages > 1 && (
        <label className="rollPage line">
          {t(locale, "rollPage")}
          <span className="pageField">
            <input
              type="number"
              onWheel={keepNumberOnWheel}
              min={1}
              max={grid.pages}
              className="mono"
              style={{ minWidth: `calc(${String(grid.pages).length}ch + 2em)` }}
              key={grid.pageIndex}
              defaultValue={grid.pageIndex + 1}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing)
                  event.currentTarget.blur();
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
          </span>
          / {grid.pages}
        </label>
      )}
      <div
        className="rollEditor"
        style={{ "--row-height": "calc(var(--rh) * " + zoom.pitch / 100 + ")" } as CSSProperties}
      >
        <div
          className="matrix"
          ref={pane}
          onScroll={(event) => rememberScroll(event.currentTarget)}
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
              key={selectionKey + ":" + activeTrack.id}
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
              selected={selected}
              selecting={selecting}
              onShift={onShift}
              place={placeCursor}
              onSelect={onSelectNote}
              onAdd={onAddNote}
              onRemove={onRemoveNote}
              onPreview={onPreviewPitch}
              onChange={onMoveOrResizeNote}
            />
          </div>
        </div>
        <Velocity notes={visible} grid={grid} scrollLeft={viewport.left} />
        {children}
      </div>
    </>
  );
}
