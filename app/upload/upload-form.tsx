"use client";

import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from "react";
import Link from "next/link";
import { TuneFields, tuneInput, type TuneFormValue } from "@/components/tunes/tune-fields";
import { usePublication } from "@/components/tunes/use-publication";
import { PlayButton, SeekBar } from "@/components/playback/controls";
import { usePlaybackSession, usePlaybackStatus } from "@/components/playback/provider";
import { TuneThumbnail } from "@/components/tunes/thumbnail";
import { useCurrentUser } from "@/components/shell/current-user";
import { useLocale } from "@/components/shell/preferences";
import { formatDurationMs } from "@/lib/format";
import { t, type MessageKey } from "@/lib/i18n";
import { midiReadError } from "@/components/tunes/midi-read-error";
import {
  extractPianoRollThumbnail,
  parseSmfBlob,
  type MidiSongSummary,
  type PianoRollNotePreview,
} from "@/lib/midi";
import { publishFields, MAX_TITLE_LENGTH, summarizeMidiUpload } from "@/lib/validation/schemas";

interface ParsedPreview {
  file: File;
  summary: MidiSongSummary;
  thumbnail: PianoRollNotePreview[];
}

export function UploadForm() {
  const session = useCurrentUser();
  return <UploadEditor key={session.user?.id ?? "anonymous"} {...session} />;
}

function UploadEditor({ user, loading, signIn, problem }: ReturnType<typeof useCurrentUser>) {
  const publication = usePublication(user?.id);
  const fileTitle = useRef("");
  const locale = useLocale();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const player = usePlaybackSession();
  const previewStatus = usePlaybackStatus(player);
  const previewReady = previewStatus.ready;

  const [preview, setPreview] = useState<ParsedPreview | null>(null);
  const [dragging, setDragging] = useState(false);
  const { error } = previewStatus;
  const previewError = error && t(locale, previewReady ? "playbackFailed" : midiReadError(error));
  const [value, setValue] = useState<TuneFormValue>({
    title: "",
    description: "",
    tagsInput: "",
    status: "published",
  });
  const [submitError, setSubmitError] = useState<MessageKey | null>(null);

  useEffect(() => {
    if (!user) player.pause();
  }, [user, player]);

  const loadFile = (file: File | undefined) => {
    if (publication.locked) return;
    publication.cancel();
    setSubmitError(null);
    setPreview(null);
    if (!file) {
      player.stop();
      return;
    }
    void player.load(async (signal) => {
      const song = await parseSmfBlob(file, signal);
      signal.throwIfAborted();
      const summary = summarizeMidiUpload(song);
      const thumbnail = extractPianoRollThumbnail(song);
      setPreview({ file, summary, thumbnail });
      const cleanName = file.name.replace(/\.(mid|midi)$/i, "").slice(0, MAX_TITLE_LENGTH);
      const previous = fileTitle.current;
      fileTitle.current = cleanName;
      setValue((current) =>
        current.title.trim() && current.title !== previous
          ? current
          : { ...current, title: cleanName },
      );
      return song;
    });
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    loadFile(e.target.files?.[0]);
    e.target.value = "";
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      loadFile(file);
    }
  };

  const handleTogglePreviewPlay = async () => {
    const { playing, starting } = player.getSnapshot();
    if (playing || starting) player.pause();
    else await player.play();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (publication.phase === "unknown") return publication.send();
    if (!preview) {
      setSubmitError("readMidiFailed");
      return;
    }

    const fields = publishFields.safeParse(tuneInput(value));
    if (!fields.success) {
      setSubmitError(
        fields.error.issues[0].path[0] === "tags" ? "checkTuneTags" : "checkTuneTitle",
      );
      return;
    }
    player.pause();
    setSubmitError(null);
    await publication.send(preview.file, fields.data);
  };

  if (loading) {
    return (
      <div className="rounded-panel border border-border bg-surface p-6 text-sm text-text-muted">
        {t(locale, "loading")}
      </div>
    );
  }

  if (problem) return <output>{t(locale, problem)}</output>;
  if (user?.deleting) return <Link href="/settings">{t(locale, "resumeRemoval")}</Link>;
  if (!user) {
    return (
      <div className="space-y-6">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-text">
            {t(locale, "uploadHeading")}
          </h1>
        </div>
        <div className="rounded-panel border border-border bg-surface p-8 text-center">
          <p className="text-xs font-semibold tracking-wider text-accent">
            {t(locale, "signInRequired")}
          </p>
          <p className="mt-2 text-sm text-text">{t(locale, "signInToUpload")}</p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <button type="button" onClick={signIn} className="button button-primary">
              {t(locale, "signIn")}
            </button>
            <Link href="/studio" className="button">
              {t(locale, "openStudioCta")}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const previewDuration = Math.max(0.01, previewStatus.durationSeconds);
  const progressRatio =
    preview && previewDuration > 0 && (previewStatus.playing || previewStatus.currentTime > 0)
      ? previewStatus.currentTime / previewDuration
      : null;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-text">
          {t(locale, "uploadHeading")}
        </h1>
      </div>
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-6">
        <section className="rounded-panel border border-border bg-surface p-5">
          <label
            htmlFor="midi-file"
            className="block text-xs font-semibold tracking-wide text-text"
          >
            {t(locale, "midiFileLabel")}
          </label>
          <p className="mt-1 text-xs text-text-muted">{t(locale, "midiFileHelp")}</p>

          {/* ドラッグ＆ドロップゾーン */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            className={`mt-3 rounded-control border border-dashed p-5 text-center transition-colors ${
              dragging
                ? "border-accent bg-elevated"
                : "border-border bg-canvas hover:border-accent/60"
            }`}
          >
            <input
              ref={fileInputRef}
              id="midi-file"
              type="file"
              disabled={publication.locked}
              accept=".mid,.midi,audio/midi,audio/x-midi"
              onChange={handleFileChange}
              className="sr-only"
            />
            <p className="text-xs text-text">
              {preview
                ? `${preview.file.name} (${(preview.file.size / 1024).toFixed(1)} KB)`
                : t(locale, "dropMidiPrompt")}
            </p>
            <button
              type="button"
              disabled={publication.locked}
              onClick={() => fileInputRef.current?.click()}
              className="button mt-3"
            >
              {preview ? t(locale, "changeMidiFile") : t(locale, "chooseMidiFile")}
            </button>
          </div>

          {previewError && (
            <p role="alert" className="mt-3 text-xs text-danger">
              {previewError}
            </p>
          )}

          {preview && (
            <div className="mt-4 space-y-3 border-t border-border pt-4">
              <TuneThumbnail
                notes={preview.thumbnail}
                progressRatio={progressRatio}
                className="h-32 w-full"
              />

              <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2">
                <PlayButton
                  locale={locale}
                  mode="preview"
                  status={previewStatus}
                  disabled={!previewReady}
                  onClick={() => void handleTogglePreviewPlay()}
                />
                <SeekBar
                  locale={locale}
                  current={previewStatus.currentTime}
                  duration={previewDuration}
                  disabled={!previewReady}
                  onSeek={(seconds) => player.seek(seconds)}
                />
              </div>

              <div className="grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-4">
                <div className="rounded-control border border-border bg-canvas px-3 py-2">
                  <div className="text-xs text-text-muted">{t(locale, "statDuration")}</div>
                  <div className="mt-0.5 text-text">
                    {formatDurationMs(preview.summary.durationMs)}
                  </div>
                </div>
                <div className="rounded-control border border-border bg-canvas px-3 py-2">
                  <div className="text-xs text-text-muted">{t(locale, "statTempo")}</div>
                  <div className="mt-0.5 text-text">
                    {Math.round(preview.summary.initialBpm)} BPM
                  </div>
                </div>
                <div className="rounded-control border border-border bg-canvas px-3 py-2">
                  <div className="text-xs text-text-muted">{t(locale, "statTracks")}</div>
                  <div className="mt-0.5 text-text">{preview.summary.trackCount}</div>
                </div>
                <div className="rounded-control border border-border bg-canvas px-3 py-2">
                  <div className="text-xs text-text-muted">{t(locale, "statNotes")}</div>
                  <div className="mt-0.5 text-text">{preview.summary.noteCount}</div>
                </div>
              </div>
            </div>
          )}
        </section>

        <section className="rounded-panel border border-border bg-surface p-5">
          <TuneFields value={value} onChange={setValue} disabled={publication.locked} />
        </section>

        {(submitError || publication.error) && (
          <p role="alert" className="text-xs text-danger">
            {submitError ? t(locale, submitError) : publication.error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          {publication.phase === "sending" && (
            <button type="button" onClick={publication.cancel} className="button">
              {t(locale, "cancel")}
            </button>
          )}
          <button
            type="submit"
            disabled={
              publication.busy ||
              (publication.phase !== "unknown" && (!preview || !value.title.trim()))
            }
            className="button button-primary"
          >
            {publication.phase === "unknown"
              ? t(locale, "checkUpload")
              : publication.phase === "committing"
                ? t(locale, "finalizing")
                : publication.busy
                  ? t(locale, "uploading")
                  : value.status === "published"
                    ? t(locale, "publishTune")
                    : t(locale, "saveDraft")}
          </button>
        </div>
      </form>
    </div>
  );
}
