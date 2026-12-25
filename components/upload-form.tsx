"use client";

import { useState, type ChangeEvent, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { tunes } from "cdk-blocks";
import { useCurrentUser } from "@/components/use-auth";
import { useLocale } from "@/components/use-preferences";
import { TuneThumbnail } from "@/components/tune-thumbnail";
import { formatDurationMs } from "@/lib/format";
import { t } from "@/lib/i18n";
import {
  DEFAULT_SMF_LIMITS,
  SmfParseError,
  extractPianoRollThumbnail,
  parseSmf,
  summarizeSong,
  type MidiSongSummary,
  type PianoRollNotePreview,
} from "@/lib/midi";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_TAGS_PER_TUNE,
  MAX_TITLE_LENGTH,
  type TuneStatus,
} from "@/lib/validation/schemas";

interface ParsedPreview {
  file: File;
  summary: MidiSongSummary;
  thumbnail: PianoRollNotePreview[];
}

export function UploadForm() {
  const router = useRouter();
  const { authState, loading, signIn } = useCurrentUser();
  const locale = useLocale();

  const [preview, setPreview] = useState<ParsedPreview | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [status, setStatus] = useState<TuneStatus>("published");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setParseError(null);
    setSubmitError(null);

    if (!file) {
      setPreview(null);
      return;
    }

    if (file.size > DEFAULT_SMF_LIMITS.maxBytes) {
      setPreview(null);
      setParseError(
        `File exceeds maximum size of ${(DEFAULT_SMF_LIMITS.maxBytes / (1024 * 1024)).toFixed(0)} MB.`,
      );
      return;
    }

    try {
      const buffer = await file.arrayBuffer();
      const song = parseSmf(buffer);
      const summary = summarizeSong(song);
      const thumbnail = extractPianoRollThumbnail(song);
      setPreview({ file, summary, thumbnail });
      if (!title.trim()) {
        const cleanName = file.name.replace(/\.(mid|midi)$/i, "").slice(0, MAX_TITLE_LENGTH);
        setTitle(cleanName);
      }
    } catch (err: unknown) {
      setPreview(null);
      setParseError(
        err instanceof SmfParseError
          ? err.message
          : "Selected file is not a valid Standard MIDI File.",
      );
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!preview) {
      setSubmitError("Please select a valid .mid file.");
      return;
    }

    setSubmitting(true);
    setSubmitError(null);

    try {
      const tags = tagsInput
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, MAX_TAGS_PER_TUNE);

      const { uploadId, uploadHandle } = await tunes.requestUpload({
        fileSize: preview.file.size,
        contentType: "audio/midi",
      });

      await uploadHandle.upload(preview.file);

      const created = await tunes.create({
        uploadId,
        title: title.trim(),
        description: description.trim(),
        tags,
        status,
      });

      router.push(`/tunes/${created.id}`);
    } catch (err: unknown) {
      setSubmitError(err instanceof Error ? err.message : "Upload failed.");
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-panel border border-border bg-surface p-6 text-sm text-text-muted">
        Checking session...
      </div>
    );
  }

  if (authState?.state !== "signedIn") {
    return (
      <div className="rounded-panel border border-border bg-surface p-8 text-center">
        <p className="font-accent text-xs tracking-wider text-accent">SIGN IN REQUIRED</p>
        <p className="mt-2 text-sm text-text">{t(locale, "signInToUpload")}</p>
        <button
          type="button"
          onClick={signIn}
          className="mt-5 cursor-pointer rounded-control bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90"
        >
          {t(locale, "signIn")}
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-6">
      <section className="rounded-panel border border-border bg-surface p-5">
        <label htmlFor="midi-file" className="block text-xs font-semibold tracking-wide text-text">
          MIDI File (.mid / .midi)
        </label>
        <p className="mt-1 text-xs text-text-muted">
          Standard MIDI File up to 2 MB. Parsed locally before upload and verified on the server.
        </p>

        <input
          id="midi-file"
          type="file"
          accept=".mid,.midi,audio/midi,audio/x-midi"
          onChange={(e) => void handleFileChange(e)}
          className="mt-3 block w-full cursor-pointer rounded-control border border-border bg-elevated px-3 py-2 text-xs text-text file:mr-3 file:cursor-pointer file:rounded-control file:border-0 file:bg-accent file:px-3 file:py-1 file:text-xs file:font-semibold file:text-accent-foreground"
        />

        {parseError && (
          <p role="alert" className="mt-3 text-xs text-danger">
            {parseError}
          </p>
        )}

        {preview && (
          <div className="mt-4 space-y-3 border-t border-border pt-4">
            <TuneThumbnail notes={preview.thumbnail} className="h-28 w-full" />
            <div className="grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-4">
              <div className="rounded-control border border-border bg-canvas px-3 py-2">
                <div className="text-[10px] text-text-muted">DURATION</div>
                <div className="mt-0.5 text-text">
                  {formatDurationMs(preview.summary.durationMs)}
                </div>
              </div>
              <div className="rounded-control border border-border bg-canvas px-3 py-2">
                <div className="text-[10px] text-text-muted">TEMPO</div>
                <div className="mt-0.5 text-text">{Math.round(preview.summary.initialBpm)} BPM</div>
              </div>
              <div className="rounded-control border border-border bg-canvas px-3 py-2">
                <div className="text-[10px] text-text-muted">TRACKS</div>
                <div className="mt-0.5 text-text">{preview.summary.trackCount}</div>
              </div>
              <div className="rounded-control border border-border bg-canvas px-3 py-2">
                <div className="text-[10px] text-text-muted">NOTES</div>
                <div className="mt-0.5 text-text">{preview.summary.noteCount}</div>
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="space-y-4 rounded-panel border border-border bg-surface p-5">
        <div>
          <label htmlFor="tune-title" className="block text-xs font-semibold text-text">
            Title
          </label>
          <input
            id="tune-title"
            type="text"
            required
            maxLength={MAX_TITLE_LENGTH}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Midnight Pulse 8-Bit"
            className="mt-1.5 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted"
          />
        </div>

        <div>
          <label htmlFor="tune-description" className="block text-xs font-semibold text-text">
            Description
          </label>
          <textarea
            id="tune-description"
            rows={4}
            maxLength={MAX_DESCRIPTION_LENGTH}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Notes about arrangement, synth setup, or inspiration..."
            className="mt-1.5 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted"
          />
        </div>

        <div>
          <label htmlFor="tune-tags" className="block text-xs font-semibold text-text">
            Tags (comma separated, up to {MAX_TAGS_PER_TUNE})
          </label>
          <input
            id="tune-tags"
            type="text"
            value={tagsInput}
            onChange={(e) => setTagsInput(e.target.value)}
            placeholder="chiptune, 8bit, synthwave"
            className="mt-1.5 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted"
          />
        </div>

        <div>
          <span className="block text-xs font-semibold text-text">Visibility</span>
          <div className="mt-1.5 flex gap-2">
            {(
              [
                { value: "published", label: "Public" },
                { value: "draft", label: "Draft (Only me)" },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setStatus(option.value)}
                className={`cursor-pointer rounded-control border px-3.5 py-1.5 text-xs font-medium transition-colors ${
                  status === option.value
                    ? "border-accent bg-elevated text-accent"
                    : "border-border bg-canvas text-text-muted hover:text-text"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {submitError && (
        <p role="alert" className="text-xs text-danger">
          {submitError}
        </p>
      )}

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={!preview || !title.trim() || submitting}
          className="cursor-pointer rounded-control bg-accent px-5 py-2 text-sm font-semibold text-accent-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {submitting
            ? t(locale, "uploading")
            : status === "published"
              ? t(locale, "publishTune")
              : t(locale, "saveDraft")}
        </button>
      </div>
    </form>
  );
}
