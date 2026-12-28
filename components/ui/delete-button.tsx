import { useState } from "react";
import { t, type Locale } from "@/lib/i18n";
import { Dialog } from "./dialog";

interface DeleteButtonProps {
  locale: Locale;
  subject: string;
  prompt: string;
  label?: string;
  onDelete: () => Promise<void>;
}

export function DeleteButton({
  locale,
  subject,
  prompt,
  label = t(locale, "delete"),
  onDelete,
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
      <button type="button" className="button button-danger" onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && (
        <Dialog
          title={label}
          closeLabel={t(locale, "close")}
          onDismiss={() => setOpen(false)}
          locked={busy}
        >
          <p className="font-semibold">{subject}</p>
          <p>{prompt}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" disabled={busy} className="button" onClick={() => setOpen(false)}>
              {t(locale, "cancel")}
            </button>
            <button
              type="button"
              disabled={busy}
              className="button button-danger"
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
