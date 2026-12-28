import { useState, type FormEvent } from "react";
import { tunes, type TuneListItem } from "cdk-blocks";
import { useLocale } from "@/components/shell/preferences";
import { Dialog } from "@/components/ui/dialog";
import { t, type MessageKey } from "@/lib/i18n";
import { updateTuneInputSchema } from "@/lib/validation/schemas";
import { TuneFields, initialTuneFields, tuneInput, type TuneFormValue } from "./tune-fields";

export function EditTuneButton({
  tune,
  onSaved,
}: {
  tune: TuneListItem;
  onSaved: (tune: TuneListItem) => void;
}) {
  const locale = useLocale();
  const [value, setValue] = useState<TuneFormValue | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const close = () => setValue(null);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!value || saving) return;
    const input = updateTuneInputSchema.safeParse({ id: tune.id, ...tuneInput(value) });
    if (!input.success) {
      setError(input.error.issues[0].path[0] === "tags" ? "checkTuneTags" : "checkTuneTitle");
      return;
    }
    setSaving(true);
    setError(null);
    let updated: TuneListItem;
    try {
      updated = await tunes.update(input.data);
    } catch {
      setError("updateFailed");
      return;
    } finally {
      setSaving(false);
    }
    close();
    onSaved(updated);
  };
  return (
    <>
      <button
        type="button"
        className="button"
        aria-haspopup="dialog"
        onClick={() => {
          setError(null);
          setValue(initialTuneFields(tune));
        }}
      >
        {t(locale, "edit")}
      </button>
      {value && (
        <Dialog
          title={t(locale, "editTuneHeading")}
          closeLabel={t(locale, "close")}
          locked={saving}
          onDismiss={close}
        >
          <form className="space-y-4" onSubmit={(event) => void save(event)}>
            <TuneFields value={value} onChange={setValue} disabled={saving} />
            {error && (
              <p role="alert" className="text-sm text-danger">
                {t(locale, error)}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="button" onClick={close} disabled={saving}>
                {t(locale, "cancel")}
              </button>
              <button
                type="submit"
                className="button button-primary"
                disabled={saving || !value.title.trim()}
              >
                {t(locale, saving ? "saving" : "saveChanges")}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
