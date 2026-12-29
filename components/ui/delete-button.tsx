import { useState } from "react";
import { t, type Locale } from "@/lib/i18n";
import { Dialog } from "./dialog";

interface DeleteButtonProps {
  locale: Locale;
  subject: string;
  prompt: string;
  label?: string;
  disabled?: boolean;
  onDelete: () => Promise<void>;
}

export function DeleteButton({
  locale,
  subject,
  prompt,
  label = t(locale, "delete"),
  onDelete,
  disabled,
}: DeleteButtonProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onDelete();
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="minor danger"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      {open && (
        <Dialog title={label} locked={busy} onDismiss={() => setOpen(false)}>
          <strong>{subject}</strong>
          <p>{prompt}</p>
          <div className="line actions">
            <button type="button" className="minor" disabled={busy} onClick={() => setOpen(false)}>
              {t(locale, "cancel")}
            </button>
            <button
              type="button"
              className="minor danger"
              disabled={busy}
              onClick={() => void confirm()}
            >
              {busy ? t(locale, "removalPending") : label}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
