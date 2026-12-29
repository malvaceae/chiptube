import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";
import type { usePublication } from "@/hooks/use-publication";
import type { TuneFieldsValue } from "./tune-fields";

export interface Payload {
  file: Blob;
  filename: string;
  notices: readonly MessageKey[];
}
export interface Submission extends Payload {
  fields: TuneFieldsValue;
}
export function Review({
  studio,
  submission,
  owner,
  publication,
  onBack,
}: {
  studio: boolean;
  submission: Submission;
  owner: string;
  publication: ReturnType<typeof usePublication>;
  onBack: () => void;
}) {
  const locale = useLocale();
  const { fields, filename, notices, file } = submission;
  const draft = fields.status === "draft";
  const { phase, busy, send, error, cancel } = publication;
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
      {notices.map((key) => (
        <p className="warn" key={key}>
          {t(locale, key)}
        </p>
      ))}
      {error && <p role="alert">{error}</p>}
      <div className="line">
        <button
          className="minor"
          type="button"
          disabled={phase === "committing"}
          onClick={() => {
            if (cancel()) onBack();
          }}
        >
          {t(locale, phase === "sending" ? "cancel" : "back")}
        </button>
        <button
          className="primary grow"
          type="button"
          disabled={busy}
          onClick={() => void send(file, fields)}
        >
          {t(
            locale,
            phase === "sending"
              ? "uploading"
              : phase === "committing"
                ? "finalizing"
                : draft
                  ? "saveDraft"
                  : "publishTune",
          )}
        </button>
      </div>
    </div>
  );
}
