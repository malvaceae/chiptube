import { useState } from "react";
import { tunes, type TuneListItem } from "cdk-blocks";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { updateTuneInputSchema } from "@/lib/validation/schemas";
import { TuneFields, type TuneFieldsValue } from "./tune-fields";

export function EditTune({
  tune,
  onSaved,
}: {
  tune: TuneListItem;
  onSaved: (next: TuneListItem) => void;
}) {
  const { recheckAccount } = useCurrentUser();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  async function save(fields: TuneFieldsValue) {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      const updated = await tunes.update(updateTuneInputSchema.parse({ id: tune.id, ...fields }));
      setOpen(false);
      onSaved(updated);
    } catch (error) {
      recheckAccount(error);
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="minor"
        aria-haspopup="dialog"
        onClick={() => {
          setFailed(false);
          setOpen(true);
        }}
      >
        <Icon name="pencil" size={16} />
        {t(locale, "edit")}
      </button>
      {open && (
        <Dialog
          title={t(locale, "editTuneHeading")}
          onDismiss={() => setOpen(false)}
          locked={saving}
        >
          <TuneFields
            initial={{
              title: tune.title,
              description: tune.description,
              status: tune.status,
              tags: tune.tags.map((tag) => tag.name),
            }}
            locked={saving}
            onSubmit={save}
          >
            {failed && <p role="alert">{t(locale, "updateFailed")}</p>}
            <button type="submit" className="primary" disabled={saving}>
              {t(locale, saving ? "saving" : "save")}
            </button>
          </TuneFields>
        </Dialog>
      )}
    </>
  );
}
