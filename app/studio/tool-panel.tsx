import { useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { ClearSolos } from "@/components/playback/controls";
import { panelActivation, preventRepeatEnter } from "@/components/ui/panel-activation";
import { Icon, type IconName } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";

const titles = {
  actions: "projectMenu",
  tracks: "selectTrack",
  grid: "gridInput",
  midi: "webMidiInput",
  edit: "editOptions",
  zoom: "rollZoom",
  note: "noteProperties",
  selection: "selectMany",
  help: "editHelp",
} as const;

export type Tool = keyof typeof titles;
export interface OpenPanel {
  name: Tool;
  anchor: HTMLButtonElement;
}
export type OpenTool = (panel: OpenPanel) => void;

export function focusOtherEditTrigger(anchor: HTMLButtonElement) {
  if (!anchor.matches(".tools .smProject, .pTools .editTrigger")) return;
  const target = anchor.matches(".editTrigger") ? ".tools .smProject" : ".pTools .editTrigger";
  document.querySelector<HTMLButtonElement>(target)?.focus({ preventScroll: true });
}

export function toolTrigger(name: Tool, open: OpenTool) {
  return {
    popoverTarget: "toolPanel",
    "aria-expanded": false,
    ...panelActivation,
    onClick(event: MouseEvent<HTMLButtonElement>) {
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      open({ name, anchor: event.currentTarget });
    },
  };
}

export function ToolPanel({
  tool: { name, anchor },
  clearSolos,
  onClose,
  children,
}: {
  tool: OpenPanel;
  clearSolos?: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const locale = useLocale();
  function close() {
    onClose();
    anchor.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    const el = panel.current!;
    const viewport = el.closest<HTMLElement>(".studioViewport")!;
    let visibleHeight = 0;
    function place() {
      if (!el.matches(":popover-open")) return;
      if (!anchor.getClientRects().length) {
        const moveFocus = el.contains(document.activeElement);
        el.hidePopover();
        if (moveFocus) focusOtherEditTrigger(anchor);
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const { left: edge, width, height } = viewport.getBoundingClientRect();
      const start = rect.left - edge;
      const end = rect.right - edge;
      const below = height - rect.bottom - 14;
      const above = rect.top - 14;
      const down = below >= above || el.scrollHeight + 2 <= below;
      const w = el.offsetWidth;
      const beside =
        (name === "grid" || name === "zoom" || name === "edit") &&
        el.scrollHeight + 2 > Math.max(above, below) &&
        Math.max(start, width - end) >= w + 13;
      if (beside) el.style.removeProperty("--panel-room");
      else el.style.setProperty("--panel-room", (down ? below : above) + "px");
      const h = el.offsetHeight;
      const left = start > width / 2;
      const x = beside ? (left ? start - w - 5 : end + 5) : left ? end - w : start;
      const y = beside ? rect.top - h / 2 : down ? rect.bottom + 5 : rect.top - h - 5;
      el.style.setProperty("--panel-left", Math.max(8, Math.min(width - w - 8, x)) + "px");
      el.style.top = Math.max(8, Math.min(height - h - 8, y)) + "px";
      const previousHeight = visibleHeight;
      visibleHeight = el.clientHeight;
      const active = document.activeElement;
      if (visibleHeight >= previousHeight || !active || !el.contains(active)) return;
      const focus = active.getBoundingClientRect();
      const top = el.getBoundingClientRect().top + el.clientTop;
      const bottom = focus.bottom - top;
      if (focus.top >= top && bottom <= previousHeight && bottom > visibleHeight)
        el.scrollTop += bottom - visibleHeight;
    }
    function leave(event: FocusEvent) {
      if (event.target instanceof Node && !el.contains(event.target) && event.target !== anchor)
        el.hidePopover();
    }
    anchor.setAttribute("aria-expanded", "true");
    // メニューの差し替えで起点を失うとEscで元のボタンに戻れない。
    anchor.focus({ preventScroll: true });
    el.showPopover({ source: anchor });
    place();
    el.scrollTop = 0;
    const first =
      el.querySelector<HTMLButtonElement>(".gridOptions [aria-pressed=true]") ??
      el.querySelector<HTMLButtonElement>('.dialogIn button:enabled:not([aria-disabled="true"])') ??
      el.querySelector<HTMLButtonElement>(".dialogHead button");
    first?.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(el);
    observer.observe(anchor);
    observer.observe(viewport);
    window.addEventListener("resize", place);
    document.addEventListener("focusin", leave);
    return () => {
      observer.disconnect();
      document.removeEventListener("focusin", leave);
      window.removeEventListener("resize", place);
      anchor.setAttribute("aria-expanded", "false");
      el.hidePopover();
    };
  }, [anchor, name]);

  return (
    <section
      id="toolPanel"
      ref={panel}
      data-tool={name}
      popover="auto"
      aria-labelledby="toolTitle"
      onToggle={(event) => {
        if (!event.currentTarget.matches(":popover-open")) onClose();
      }}
    >
      <div className="dialogHead line">
        <h2 id="toolTitle">{t(locale, titles[name])}</h2>
        {name === "tracks" && clearSolos && <ClearSolos onClear={clearSolos} />}
        <button
          type="button"
          className="ib"
          aria-label={t(locale, "close")}
          title={t(locale, "close")}
          onClick={close}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="dialogIn">{children}</div>
    </section>
  );
}

export function ToolItem({
  icon,
  label,
  immediate,
  opensPanel,
  disabled,
  onClick,
}: {
  icon: IconName;
  label: string;
  immediate?: boolean;
  opensPanel?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="row"
      {...(opensPanel ? panelActivation : { onKeyDown: preventRepeatEnter })}
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : onClick}
    >
      <Icon name={icon} />
      {label}
      {!immediate && <Icon name="next" size={15} />}
    </button>
  );
}

export function Help() {
  const locale = useLocale();
  return (
    <>
      {(
        [
          ["studioTiming", "timeHelp"],
          ["initialTempo", "studioTempoHelp"],
          ["studioNotes", "studioNoteHelp"],
          ["noteProperties", "studioNoteInputHelp"],
          ["selectMany", "selectionHelp"],
          ["keyboardHelp", "gridHelp"],
          ["trackList", "studioTrackHelp"],
          ["webMidiInput", "studioRecordingHelp"],
        ] as const
      ).map(([title, details]) => (
        <div className="info" key={title}>
          <strong>{t(locale, title)}</strong>
          <p>{t(locale, details)}</p>
          {title === "noteProperties" && <p>{t(locale, "notePositionHelp")}</p>}
          {title === "studioNotes" && (
            <>
              <p>{t(locale, "dragOrTap")}</p>
              <p>{t(locale, "zoomHelp")}</p>
            </>
          )}
          {title === "keyboardHelp" && <p>{t(locale, "studioKeysHelp")}</p>}
        </div>
      ))}
    </>
  );
}
