import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Icon } from "./icon";

export function Dialog({
  title,
  children,
  onDismiss,
  locked = false,
  initialFocus,
}: {
  title: string;
  children: ReactNode;
  onDismiss: () => void;
  locked?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    id = useId(),
    locale = useLocale();
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    initialFocus?.current?.focus();
    return () => el.close();
  }, [initialFocus]);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) onDismiss();
      }}
    >
      <div className="dialogHead line">
        <h2 id={id}>{title}</h2>
        <button
          type="button"
          className="ib"
          aria-label={t(locale, "close")}
          disabled={locked}
          onClick={onDismiss}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="dialogIn">{children}</div>
    </dialog>
  );
}
