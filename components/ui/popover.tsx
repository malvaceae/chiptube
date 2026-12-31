import { useState, type ReactNode } from "react";
import { panelActivation } from "@/components/ui/panel-activation";

interface PopoverProps {
  id: string;
  label: string;
  className: string;
  button: ReactNode;
  deferEnter?: boolean;
  children: ReactNode;
}

export function Popover({
  id,
  label,
  button,
  className,
  deferEnter = true,
  children,
}: PopoverProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={label}
        title={label}
        aria-controls={id}
        aria-expanded={open}
        popoverTarget={id}
        {...(deferEnter && panelActivation)}
      >
        {button}
      </button>
      <section
        id={id}
        popover="auto"
        aria-label={label}
        onBlurCapture={(event) => {
          const panel = event.currentTarget;
          const next = event.relatedTarget;
          if (next && !panel.contains(next) && next !== panel.previousElementSibling)
            panel.hidePopover();
        }}
        onToggle={(event) => {
          const panel = event.currentTarget;
          const shown = panel.matches(":popover-open");
          setOpen(shown);
          if (shown)
            panel
              .querySelector<HTMLElement>(
                ".menu :is(button:enabled,a[href]), [aria-pressed=true], select",
              )
              ?.focus({ preventScroll: true });
        }}
      >
        {children}
      </section>
    </>
  );
}
