import Link from "next/link";
import { useState } from "react";
import { tunes, type TuneListItem } from "cdk-blocks";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { DeleteButton } from "@/components/ui/delete-button";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { updateTuneInputSchema } from "@/lib/validation/schemas";
import { TuneFields, type TuneFieldsValue } from "./tune-fields";

interface Props {
  tune: TuneListItem;
  onSaved: (updated: TuneListItem) => void;
  onDelete?: () => Promise<void>;
}

function fieldsOf(tune: TuneListItem): TuneFieldsValue {
  return {
    title: tune.title,
    description: tune.description,
    tags: tune.tags.map((tag) => tag.name),
    status: tune.status,
  };
}

function useTuneEdit({ tune, onSaved }: Props) {
  const { recheckAccount, isCurrentAccount } = useCurrentUser();
  const [edit, setEdit] = useState<{
    initial: TuneFieldsValue;
    confirmation?: TuneFieldsValue;
    state: "opened" | "saving" | "failed";
  } | null>(null);
  const saving = edit?.state === "saving";
  const close = () => setEdit(null);
  async function save(fields: Partial<TuneFieldsValue>) {
    if (!edit || saving) return;
    // 一覧の再取得が編集開始後に完了しても、入力時点から変えた項目だけを送る。
    const { initial } = edit;
    const { title, description, tags, status } = fields;
    const changes: Partial<TuneFieldsValue> = {};
    if (title !== undefined && title !== initial.title) changes.title = title;
    if (description !== undefined && description !== initial.description)
      changes.description = description;
    if (
      tags &&
      (tags.length !== initial.tags.length || tags.some((tag, i) => tag !== initial.tags[i]))
    )
      changes.tags = tags;
    if (status !== undefined && status !== initial.status) changes.status = status;
    if (!Object.keys(changes).length) return close();
    setEdit({ ...edit, state: "saving" });
    try {
      const result = await tunes.update(
        tune.author.id,
        updateTuneInputSchema.parse({ id: tune.id, ...changes }),
      );
      if (!isCurrentAccount()) return;
      close();
      onSaved(result);
    } catch (error) {
      recheckAccount(error);
      setEdit({ ...edit, state: "failed" });
    }
  }
  function submit(fields: TuneFieldsValue) {
    if (!edit || saving) return;
    if (fields.status === edit.initial.status) return void save(fields);
    setEdit({ initial: edit.initial, confirmation: fields, state: "opened" });
  }
  return {
    show: () => setEdit({ initial: fieldsOf(tune), state: "opened" }),
    dismiss: () => {
      if (edit?.confirmation) setEdit({ initial: edit.initial, state: "opened" });
      else close();
    },
    close,
    submit,
    save,
    saving,
    initial: edit?.initial,
    confirmation: edit?.confirmation,
    failed: edit?.state === "failed",
  };
}

export function EditTune({ tune, onSaved, onDelete }: Props) {
  const locale = useLocale();
  const edit = useTuneEdit({ tune, onSaved });
  const { confirmation } = edit;
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        className="minor"
        aria-label={onDelete ? t(locale, "edit") + " " + tune.title : undefined}
        title={t(locale, "editTuneHeading")}
        onClick={edit.show}
      >
        <Icon name="pencil" size={16} />
        {t(locale, "edit")}
      </button>
      {edit.initial && (
        <Dialog
          title={t(locale, confirmation ? "changeVisibility" : "editTuneHeading")}
          onDismiss={edit.dismiss}
          locked={edit.saving}
        >
          <TuneFields
            initial={edit.initial}
            hidden={!!confirmation}
            onSubmit={edit.submit}
            saving={edit.saving}
            error={edit.failed ? "updateFailed" : undefined}
          />
          {confirmation && (
            <VisibilityConfirmation
              title={confirmation.title}
              status={confirmation.status}
              saving={edit.saving}
              failed={edit.failed}
              onConfirm={() => void edit.save(confirmation)}
            />
          )}
          {!confirmation && onDelete && !edit.saving && (
            <div className="line">
              <Link className="minor grow" href={"/tunes/" + tune.id}>
                {t(locale, "openTune")}
              </Link>
              <DeleteButton
                locale={locale}
                subject={edit.initial.title}
                prompt={t(locale, "confirmDeleteTune")}
                onDelete={async () => {
                  await onDelete();
                  edit.close();
                }}
              />
            </div>
          )}
        </Dialog>
      )}
    </>
  );
}

export function ChangeVisibility({ tune, onSaved }: Props) {
  const locale = useLocale();
  const edit = useTuneEdit({ tune, onSaved });
  const status = edit.initial?.status === "published" ? "draft" : "published";
  return (
    <>
      <button
        type="button"
        className="minor"
        aria-haspopup="dialog"
        aria-label={t(locale, "changeVisibility") + " " + tune.title}
        onClick={edit.show}
      >
        {t(locale, "changeVisibility")}
      </button>
      {edit.initial && (
        <Dialog title={t(locale, "changeVisibility")} onDismiss={edit.close} locked={edit.saving}>
          <VisibilityConfirmation
            title={edit.initial.title}
            status={status}
            saving={edit.saving}
            failed={edit.failed}
            onConfirm={() => void edit.save({ status })}
          />
        </Dialog>
      )}
    </>
  );
}

function VisibilityConfirmation({
  title,
  status,
  saving,
  failed,
  onConfirm,
}: Pick<TuneFieldsValue, "title" | "status"> & {
  saving: boolean;
  failed: boolean;
  onConfirm: () => void;
}) {
  const locale = useLocale();
  const draft = status === "draft";
  return (
    <>
      <div className="info">
        <strong>{title}</strong>
        <p>{t(locale, draft ? "restoreDraftHint" : "publishHint")}</p>
      </div>
      {failed && <p role="alert">{t(locale, "updateFailed")}</p>}
      <button className="primary" type="button" disabled={saving} onClick={onConfirm}>
        {t(locale, saving ? "saving" : draft ? "restoreDraft" : "publishTune")}
      </button>
    </>
  );
}
