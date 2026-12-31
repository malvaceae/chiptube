import { useState } from "react";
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
  onDelete: () => Promise<void>;
}

export function DeleteButton({
  locale,
  subject,
  prompt,
  label = t(locale, "delete"),
  deferEnter,
  disabled,
  onDelete,
}: DeleteButtonProps) {
  const [state, setState] = useState<"idle" | "confirm" | "pending">("idle");
  const pending = state === "pending";
  const cancel = () => setState("idle");
  async function remove() {
    if (state !== "confirm") return;
    setState("pending");
    try {
      await onDelete();
    } finally {
      cancel();
    }
  }
  return (
    <>
      <button
        type="button"
        className="minor danger"
        disabled={disabled}
        {...(deferEnter && panelActivation)}
        onClick={() => setState("confirm")}
      >
        {label}
      </button>
      {state !== "idle" && (
        <Dialog title={label} onDismiss={cancel} locked={pending}>
          <div className="info">
            <strong>{subject}</strong>
            <p>{prompt}</p>
          </div>
          <div className="line">
            <button type="button" className="minor" disabled={pending} onClick={cancel}>
              {t(locale, "cancel")}
            </button>
            <button type="button" className="minor danger grow" disabled={pending} onClick={remove}>
              {pending ? t(locale, "deletePending") : label}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
