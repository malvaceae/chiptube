import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { t, type Locale } from "@/lib/i18n";
import { panelActivation } from "@/components/ui/panel-activation";
import { Dialog } from "./dialog";

interface DeleteButtonProps {
  locale: Locale;
  subject: string;
  prompt: string;
  label?: string;
  deferEnter?: boolean;
  disabled?: boolean;
  blockedReason?: string;
  describedBy?: string;
  onDelete: () => Promise<string | void>;
  onDeleted?: () => void;
}

export function DeleteButton({
  locale,
  subject,
  prompt,
  label = t(locale, "delete"),
  deferEnter = true,
  disabled,
  blockedReason,
  describedBy,
  onDelete,
  onDeleted,
}: DeleteButtonProps) {
  const [state, setState] = useState<"idle" | "confirm" | "pending">("idle");
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const alertId = useId();
  const pending = state === "pending";
  const reason = blockedReason ?? error;
  const cancel = () => {
    setError(null);
    setState("idle");
  };
  async function remove() {
    if (state !== "confirm" || blockedReason || submitting.current) return;
    submitting.current = true;
    setState("pending");
    setError(null);
    try {
      const failure = await onDelete();
      if (failure) {
        setError(failure);
        setState("confirm");
        return;
      }
      if (onDeleted) flushSync(cancel);
      else cancel();
      onDeleted?.();
    } catch {
      setError(t(locale, "deleteFailed"));
      setState("confirm");
    } finally {
      submitting.current = false;
    }
  }
  return (
    <>
      <button
        type="button"
        className="minor danger"
        aria-disabled={disabled || undefined}
        aria-describedby={describedBy}
        {...(deferEnter && panelActivation)}
        onClick={() => {
          if (disabled) return;
          setError(null);
          setState("confirm");
        }}
      >
        {label}
      </button>
      {state !== "idle" && (
        <Dialog title={label} deferCloseEnter onDismiss={cancel} locked={pending}>
          <div className="info">
            <strong>{subject}</strong>
            <p>{prompt}</p>
          </div>
          {reason && (
            <p id={alertId} role="alert">
              {reason}
            </p>
          )}
          <div className="line">
            <button
              type="button"
              className="minor"
              aria-disabled={pending || undefined}
              onClick={pending ? undefined : cancel}
            >
              {t(locale, "cancel")}
            </button>
            <button
              type="button"
              className="minor danger grow"
              aria-disabled={pending || !!blockedReason || undefined}
              aria-describedby={reason ? alertId : undefined}
              {...panelActivation}
              onClick={remove}
            >
              {pending ? t(locale, "deletePending") : error ? t(locale, "tryAgain") : label}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
