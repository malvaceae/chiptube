import { useState, type FormEvent } from "react";
import { useCurrentUser } from "@/components/shell/current-user";
import { useLocale } from "@/components/shell/preferences";
import { TuneFields, tuneInput, type TuneFormValue } from "@/components/tunes/tune-fields";
import { usePublication } from "@/components/tunes/use-publication";
import { Dialog } from "@/components/ui/dialog";
import { t, type MessageKey } from "@/lib/i18n";
import { publishFields } from "@/lib/validation/schemas";

export interface StudioPublication {
  onTitle: (value: string) => void;
  onTitleBlur: () => void;
  prepare: () => Uint8Array<ArrayBuffer> | null;
}

export function PublishDialog({
  open,
  onDismiss,
  title,
  onTitle,
  onTitleBlur,
  prepare,
}: StudioPublication & { open: boolean; onDismiss: () => void; title: string }) {
  const locale = useLocale();
  const { user, signIn, problem, loading: accountLoading } = useCurrentUser();
  const publication = usePublication(user?.id);
  const [publishInfo, setPublishInfo] = useState<Omit<TuneFormValue, "title">>({
    description: "",
    tagsInput: "chiptune, studio",
    status: "published",
  });
  const [publishError, setPublishError] = useState<MessageKey | null>(null);
  if (!open) return null;

  const handlePublish = async (e: FormEvent) => {
    e.preventDefault();
    setPublishError(null);
    if (publication.phase === "unknown") return publication.send();
    try {
      const fields = publishFields.safeParse(tuneInput({ ...publishInfo, title }));
      if (!fields.success) {
        const field = fields.error.issues[0].path[0];
        setPublishError(field === "tags" ? "checkTuneTags" : "checkTuneTitle");
        return;
      }
      const bytes = prepare();
      if (!bytes) return;
      await publication.send(new Blob([bytes], { type: "audio/midi" }), fields.data);
    } catch {
      setPublishError("publishFailed");
    }
  };

  return (
    <Dialog
      title={t(locale, "publishToChipTube")}
      closeLabel={t(locale, "close")}
      locked={publication.phase === "committing"}
      onDismiss={() => {
        if (publication.phase === "unknown" || publication.cancel()) onDismiss();
      }}
    >
      {accountLoading || problem || user?.deleting ? (
        <output>{t(locale, problem ?? (accountLoading ? "loading" : "removalPending"))}</output>
      ) : !user ? (
        <div className="mt-4 space-y-4 text-center">
          <p className="text-sm text-text-muted">{t(locale, "studioSignInToPublish")}</p>
          <button type="button" onClick={signIn} className="button button-primary">
            {t(locale, "signIn")}
          </button>
        </div>
      ) : (
        <form onSubmit={(e) => void handlePublish(e)} className="space-y-3">
          <TuneFields
            value={{ ...publishInfo, title }}
            disabled={publication.locked}
            onChange={({ title: nextTitle, ...info }) => {
              if (nextTitle !== title) onTitle(nextTitle);
              else setPublishInfo(info);
            }}
            onTitleBlur={onTitleBlur}
          />

          {(publishError || publication.error) && (
            <p role="alert" className="text-xs text-danger">
              {publishError ? t(locale, publishError) : publication.error}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={publication.phase === "committing" || publication.phase === "unknown"}
              onClick={() => {
                if (publication.cancel()) onDismiss();
              }}
              className="button"
            >
              {t(locale, "cancel")}
            </button>
            <button type="submit" disabled={publication.busy} className="button button-primary">
              {publication.phase === "unknown"
                ? t(locale, "checkUpload")
                : publication.phase === "committing"
                  ? t(locale, "finalizing")
                  : publication.busy
                    ? t(locale, "uploading")
                    : t(locale, publishInfo.status === "draft" ? "saveDraft" : "publishTune")}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
