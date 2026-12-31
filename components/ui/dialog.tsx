import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Icon } from "./icon";

let openModals = 0;
let modalScrollY = 0;

interface DialogProps {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  onDismiss: () => void;
  locked?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
}
export function Dialog({
  title,
  action,
  children,
  onDismiss,
  locked = false,
  initialFocus,
}: DialogProps) {
  const modal = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const close = t(useLocale(), "close");
  useLayoutEffect(() => {
    const panel = modal.current!;
    if (openModals++ === 0) {
      modalScrollY = window.scrollY;
      const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
      document.documentElement.style.setProperty("--dialog-scrollbar-width", `${scrollbarWidth}px`);
    }
    panel.showModal();
    window.scrollTo(0, modalScrollY);
    return () => {
      panel.close();
      if (--openModals === 0) {
        document.documentElement.style.removeProperty("--dialog-scrollbar-width");
        window.scrollTo(0, modalScrollY);
      }
    };
  }, []);
  useLayoutEffect(() => {
    const panel = modal.current!;
    panel.scrollTop = 0;
    const target =
      initialFocus?.current ?? panel.querySelector<HTMLButtonElement>(".dialogHead .ib:enabled");
    target?.focus({ preventScroll: true });
  }, [title, initialFocus]);
  return (
    <dialog
      ref={modal}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.stopPropagation();
        event.preventDefault();
        if (!locked) onDismiss();
      }}
    >
      <div className="dialogHead line">
        <h2 id={titleId}>{title}</h2>
        {action}
        <button
          type="button"
          className="ib"
          aria-label={close}
          title={close}
          onClick={onDismiss}
          disabled={locked}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="dialogIn">{children}</div>
    </dialog>
  );
}
