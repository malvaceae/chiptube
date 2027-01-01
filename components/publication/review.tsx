import { preventRepeatEnter } from "@/components/ui/panel-activation";
import type { usePublication } from "@/hooks/use-publication";
import { useLocale } from "@/hooks/use-preferences";
import { formatBpm, formatDurationMs } from "@/lib/format";
import { t, type MessageKey } from "@/lib/i18n";
import type { MidiSongSummary } from "@/lib/midi";
import type { TuneFieldsValue } from "./tune-fields";

export interface Payload {
  filename: string;
  file: Blob;
  summary: MidiSongSummary;
  notices: readonly MessageKey[];
}

export interface Submission extends Payload {
  fields: TuneFieldsValue;
}

export function formatMidiTiming(summary: MidiSongSummary) {
  return formatBpm(summary.initialBpm) + " BPM · " + formatDurationMs(summary.durationMs);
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
  const { filename, file, fields, notices, summary } = submission;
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
          {t(locale, draft ? "reviewDraft" : "reviewPublic")}
          <br />
          <bdi>{filename}</bdi>
          <br />
          Format {summary.format} · {summary.trackCount}
          {t(locale, summary.trackCount === 1 ? "previewTrack" : "previewTracks")} ·{" "}
          {summary.noteCount}
          {t(locale, summary.noteCount === 1 ? "previewNote" : "previewNotes")}
          <br />
          <span className="mono">{formatMidiTiming(summary)}</span>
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
        {draft && <p>{t(locale, "draftUpload")}</p>}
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
          aria-disabled={phase === "committing" || undefined}
          onKeyDown={preventRepeatEnter}
          onClick={() => {
            if (phase !== "committing" && cancel()) onBack();
          }}
        >
          {t(locale, phase === "sending" ? "cancel" : "back")}
        </button>
        <button
          type="button"
          className="primary grow"
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          onKeyDown={preventRepeatEnter}
          onClick={() => {
            if (!busy) void send(file, fields);
          }}
        >
          {t(locale, action)}
        </button>
      </div>
    </div>
  );
}
