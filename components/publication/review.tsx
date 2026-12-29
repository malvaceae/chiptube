import type { usePublication } from "@/hooks/use-publication";
import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";
import type { TuneFieldsValue } from "./tune-fields";

export interface Payload {
  filename: string;
  file: Blob;
  notices: readonly MessageKey[];
}

export interface Submission extends Payload {
  fields: TuneFieldsValue;
}

export function Review({
  submission,
  owner,
  studio,
  publication,
  onBack,
}: {
  submission: Submission;
  owner: string;
  studio: boolean;
  publication: ReturnType<typeof usePublication>;
  onBack: () => void;
}) {
  const locale = useLocale();
  const { filename, file, fields, notices } = submission;
  const draft = fields.status === "draft";
  const { phase, busy, send, cancel, error, memoryOnly } = publication;
  const confirm = draft ? "saveDraft" : "publishTune";
  const action =
    phase === "sending" ? "uploading" : phase === "committing" ? "finalizing" : confirm;
  return (
    <div className="stack">
      <div className="info">
        <strong>{fields.title}</strong>
        <p>
          {t(locale, draft ? "visibilityDraftShort" : "visibilityPublic")} ·{" "}
          {t(locale, draft ? "savePrivate" : "makePublic")}
          <br />
          {filename}
        </p>
      </div>
      <div className="info">
        <strong>{t(locale, "reviewDetails")}</strong>
        <p>
          {owner}
          <br />
          {t(locale, "fieldDescription")}　{fields.description || t(locale, "noValue")}
          <br />
          {t(locale, "fieldTags")}　
          {fields.tags.map((tag) => "#" + tag).join("　") || t(locale, "noValue")}
        </p>
      </div>
      <div className="info">
        <strong>{t(locale, "reviewContents")}</strong>
        <p>{t(locale, studio ? "studioUpload" : "originalUpload")}</p>
      </div>
      {notices.map((notice) => (
        <p key={notice}>{t(locale, notice)}</p>
      ))}
      {memoryOnly && <p role="alert">{t(locale, "uploadNotRemembered")}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="line">
        <button
          type="button"
          className="minor"
          disabled={phase === "committing"}
          onClick={() => {
            if (cancel()) onBack();
          }}
        >
          {t(locale, phase === "sending" ? "cancel" : "back")}
        </button>
        <button
          type="button"
          className="primary grow"
          disabled={busy}
          onClick={() => void send(file, fields)}
        >
          {t(locale, action)}
        </button>
      </div>
    </div>
  );
}
