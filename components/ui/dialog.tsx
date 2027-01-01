import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { panelActivation } from "@/components/ui/panel-activation";
import { Icon } from "./icon";
import { handleDialogKey } from "./dialog-key";

let openModals = 0;
let modalScrollY = 0;

interface DialogProps {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  onDismiss: () => void;
  locked?: boolean;
  deferCloseEnter?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
}
export function Dialog({
  title,
  action,
  children,
  onDismiss,
  locked = false,
  deferCloseEnter,
  initialFocus,
}: DialogProps) {
  const modal = useRef<HTMLDialogElement>(null);
  const pendingClose = useRef<{ focus: Element | null; dismiss: boolean } | null>(null);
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
    const head = panel.querySelector(".dialogHead")!;
    const observer = new ResizeObserver(([entry]) => {
      panel.style.scrollPaddingTop = entry.borderBoxSize[0].blockSize + "px";
    });
    observer.observe(head, { box: "border-box" });
    window.scrollTo(0, modalScrollY);
    return () => {
      observer.disconnect();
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
      initialFocus?.current ??
      panel.querySelector<HTMLButtonElement>('.dialogHead .ib:not([aria-disabled="true"])') ??
      panel.querySelector<HTMLButtonElement>(".dialogHead .ib");
    target?.focus({ preventScroll: true });
  }, [title, initialFocus]);
  return (
    <dialog
      ref={modal}
      aria-labelledby={titleId}
      onKeyDown={(event) => handleDialogKey(event, locked, onDismiss)}
      onCancel={(event) => {
        event.stopPropagation();
        // Escの連打などで取消不能なときは、親が閉じる前に子の確認を開かない。
        if (!event.cancelable) {
          pendingClose.current = { focus: document.activeElement, dismiss: !locked };
          return;
        }
        event.preventDefault();
        if (!locked) onDismiss();
      }}
      onClose={(event) => {
        event.stopPropagation();
        const panel = event.currentTarget;
        if (panel !== modal.current || panel.open || !panel.isConnected) return;
        const request = pendingClose.current;
        pendingClose.current = null;
        panel.showModal();
        if (request?.focus instanceof HTMLElement && panel.contains(request.focus))
          request.focus.focus({ preventScroll: true });
        if (request?.dismiss && !locked) onDismiss();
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
          {...(deferCloseEnter && panelActivation)}
          onClick={locked ? undefined : onDismiss}
          aria-disabled={locked || undefined}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="dialogIn">{children}</div>
    </dialog>
  );
}
