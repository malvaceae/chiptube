import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { Icon } from "./icon";

interface DialogProps {
  title: string;
  closeLabel: string;
  children: ReactNode;
  onDismiss: () => void;
  locked?: boolean;
}

export function Dialog({ title, closeLabel, children, onDismiss, locked = false }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      className="dialog"
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!locked) onDismiss();
      }}
    >
      <div className="dialog-heading">
        <h2 id={titleId}>{title}</h2>
        <button
          type="button"
          className="button button-icon button-quiet"
          aria-label={closeLabel}
          disabled={locked}
          onClick={onDismiss}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}
