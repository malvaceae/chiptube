import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { tunes, type TuneListItem } from "cdk-blocks";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { DeleteButton } from "@/components/ui/delete-button";
import { panelActivation, preventRepeatEnter } from "@/components/ui/panel-activation";
import { useCurrentUser } from "@/hooks/use-current-user";
import { watchHref } from "@/lib/tune-url";
import { useLocale } from "@/hooks/use-preferences";
import { usePublicationExit } from "@/hooks/use-publication";
import { t, type MessageKey } from "@/lib/i18n";
import { updateTuneInputSchema } from "@/lib/validation/schemas";
import { TuneFields, type TuneFieldsValue } from "./tune-fields";

interface Props {
  tune: TuneListItem;
  onSaved: (updated: TuneListItem) => void;
  onDelete?: () => Promise<MessageKey | void>;
  deleteBlocked?: MessageKey;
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
    back: () => {
      if (edit?.confirmation) setEdit({ initial: edit.initial, state: "opened" });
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

export function EditTune({ tune, onSaved, onDelete, deleteBlocked }: Props) {
  const locale = useLocale();
  const edit = useTuneEdit({ tune, onSaved });
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        className="minor"
        aria-label={onDelete ? t(locale, "edit") + " " + tune.title : undefined}
        title={t(locale, "editTuneHeading")}
        {...panelActivation}
        onClick={edit.show}
      >
        <Icon name="pencil" size={16} />
        {t(locale, "edit")}
      </button>
      {edit.initial && (
        <EditTuneDialog
          tuneId={tune.id}
          initial={edit.initial}
          confirmation={edit.confirmation}
          saving={edit.saving}
          failed={edit.failed}
          onSubmit={edit.submit}
          onConfirm={() => {
            if (edit.confirmation) void edit.save(edit.confirmation);
          }}
          onBack={edit.back}
          onClose={edit.close}
          onDelete={onDelete}
          deleteBlocked={deleteBlocked}
        />
      )}
    </>
  );
}

function EditTuneDialog({
  tuneId,
  initial,
  confirmation,
  saving,
  failed,
  onSubmit,
  onConfirm,
  onBack,
  onClose,
  onDelete,
  deleteBlocked,
}: {
  tuneId: string;
  initial: TuneFieldsValue;
  confirmation?: TuneFieldsValue;
  saving: boolean;
  failed: boolean;
  onSubmit: (fields: TuneFieldsValue) => void;
  onConfirm: () => void;
  onBack: () => void;
  onClose: () => void;
  onDelete?: () => Promise<MessageKey | void>;
  deleteBlocked?: MessageKey;
}) {
  const locale = useLocale();
  const router = useRouter();
  const [edited, setEdited] = useState(false);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const deleteNoticeId = useId();
  const exit = usePublicationExit(edited, saving, true, onClose);

  function dismiss() {
    if (saving) return;
    if (confirmation) onBack();
    else exit.dismiss();
  }

  if (exit.leaving) return null;
  return (
    <Dialog
      title={t(locale, confirmation ? "changeVisibility" : "editTuneHeading")}
      deferCloseEnter
      onDismiss={dismiss}
      locked={saving}
    >
      <TuneFields
        initial={initial}
        hidden={!!confirmation}
        onEditedChange={setEdited}
        onSubmit={onSubmit}
        saving={saving}
        error={failed ? "updateFailed" : undefined}
      />
      {confirmation && (
        <VisibilityConfirmation
          title={confirmation.title}
          status={confirmation.status}
          saving={saving}
          failed={failed}
          onConfirm={onConfirm}
        />
      )}
      {!confirmation && onDelete && !saving && (
        <>
          <div className="line">
            <Link
              className="minor grow"
              href={watchHref(tuneId)}
              onNavigate={(event) => {
                if (saving) {
                  event.preventDefault();
                  return;
                }
                if (!edited) return;
                event.preventDefault();
                exit.confirm(() => router.push(watchHref(tuneId)));
              }}
            >
              {t(locale, "openTune")}
            </Link>
            <DeleteButton
              locale={locale}
              subject={initial.title}
              prompt={t(locale, "confirmDeleteTune")}
              blockedReason={deleteBlocked ? t(locale, deleteBlocked) : undefined}
              describedBy={deleteBlocked ? deleteNoticeId : undefined}
              onDelete={async () => {
                const failure = await onDelete();
                if (failure) return t(locale, failure);
              }}
              onDeleted={onClose}
            />
          </div>
          {deleteBlocked && <output id={deleteNoticeId}>{t(locale, deleteBlocked)}</output>}
        </>
      )}
      {exit.confirming && (
        <Dialog
          title={t(locale, "discardEdit")}
          deferCloseEnter
          onDismiss={exit.resume}
          initialFocus={keepEditing}
        >
          <p>{t(locale, "discardEditHint")}</p>
          <div className="actions">
            <button
              ref={keepEditing}
              type="button"
              className="primary grow"
              {...panelActivation}
              onClick={exit.resume}
            >
              {t(locale, "keepEditing")}
            </button>
            <button
              type="button"
              className="minor danger"
              {...panelActivation}
              onClick={exit.discard}
            >
              {t(locale, "discard")}
            </button>
          </div>
        </Dialog>
      )}
    </Dialog>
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
        {...panelActivation}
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
      <button
        className="primary"
        type="button"
        aria-disabled={saving || undefined}
        aria-busy={saving || undefined}
        onKeyDown={preventRepeatEnter}
        onClick={saving ? undefined : onConfirm}
      >
        {t(locale, saving ? "saving" : draft ? "restoreDraft" : "publishTune")}
      </button>
    </>
  );
}
