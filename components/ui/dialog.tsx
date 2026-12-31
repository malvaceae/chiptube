import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Icon } from "./icon";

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
  const pendingClose = useRef<{ focus: Element | null; dismiss: boolean } | null>(null);
  const titleId = useId();
  const close = t(useLocale(), "close");
  useLayoutEffect(() => {
    const panel = modal.current!;
    panel.showModal();
    return () => panel.close();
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
      onKeyDown={(event) => {
        if (event.key === "Escape" && event.repeat && !event.nativeEvent.isComposing)
          event.preventDefault();
      }}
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
