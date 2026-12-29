import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { Icon, type IconName } from "@/components/ui/icon";
import { t } from "@/lib/i18n";

export type Tool = "actions" | "midi" | "tracks" | "grid" | "edit" | "help" | "note";
export type OpenTool = (name: Tool, button: HTMLButtonElement) => void;

export function ToolPanel({
  anchor,
  title,
  onDismiss,
  children,
}: {
  anchor: HTMLButtonElement;
  title: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const locale = useLocale();
  useLayoutEffect(() => {
    const el = ref.current!;
    const clamp = (value: number, max: number) => Math.max(8, Math.min(value, max - 8));
    function position() {
      if (!el.matches(":popover-open")) return;
      if (!anchor.offsetWidth) {
        el.hidePopover();
        return;
      }
      const rect = anchor.getBoundingClientRect(),
        below = innerHeight - rect.bottom - 14,
        above = rect.top - 14;
      const down = below >= above || el.scrollHeight + 2 <= below;
      el.style.maxHeight = Math.min(innerHeight - 20, Math.max(160, down ? below : above)) + "px";
      const w = el.offsetWidth,
        h = el.offsetHeight;
      el.style.left =
        clamp(rect.left > innerWidth / 2 ? rect.right - w : rect.left, innerWidth - w) + "px";
      el.style.top = clamp(down ? rect.bottom + 5 : rect.top - h - 5, innerHeight - h) + "px";
    }
    el.showPopover({ source: anchor });
    anchor.setAttribute("aria-expanded", "true");
    anchor.setAttribute("aria-controls", "toolPanel");
    position();
    el.querySelector<HTMLElement>(".dialogIn button:not(:disabled),.dialogIn input")?.focus({
      preventScroll: true,
    });
    const observer = new ResizeObserver(position);
    observer.observe(anchor);
    observer.observe(el);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      anchor.removeAttribute("aria-expanded");
      anchor.removeAttribute("aria-controls");
      if (el.matches(":popover-open")) el.hidePopover();
    };
  }, [anchor]);
  return (
    <section
      popover="auto"
      id="toolPanel"
      aria-labelledby="toolTitle"
      ref={ref}
      onToggle={(e) => {
        if (!e.currentTarget.matches(":popover-open")) onDismiss();
      }}
    >
      <div className="dialogHead line">
        <h2 id="toolTitle">{title}</h2>
        <button
          type="button"
          className="ib"
          aria-label={t(locale, "close")}
          onClick={() => {
            anchor.focus({ preventScroll: true });
            onDismiss();
          }}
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
  disabled,
  onClick,
}: {
  icon: IconName;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="row" disabled={disabled} onClick={onClick}>
      <Icon name={icon} />
      {label}
      <Icon name="next" size={15} />
    </button>
  );
}
