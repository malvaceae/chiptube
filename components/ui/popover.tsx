import { useRef, useState, type ReactNode } from "react";
interface PopoverProps {
  id: string;
  label: string;
  button: ReactNode;
  className: string;
  children: ReactNode;
}
export function Popover({ id, label, button, className, children }: PopoverProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        ref={trigger}
        className={className}
        type="button"
        popoverTarget={id}
        aria-label={label}
        title={label}
        aria-controls={id}
        aria-expanded={open}
      >
        {button}
      </button>
      <section
        id={id}
        popover="auto"
        aria-label={label}

        onToggle={(event) => {
          const panel = event.currentTarget,
            anchor = trigger.current;
          const shown = panel.matches(":popover-open");
          setOpen(shown);
          if (!shown || !anchor) return;

          panel
            .querySelector<HTMLElement>("button:not(:disabled),a[href],select,input")
            ?.focus({ preventScroll: true });
        }}
      >
        {children}
      </section>
    </>
  );
}
