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
import { usePublication } from "./use-publication";
import { usePlaybackSession, usePlaybackStatus } from "@/components/playback-provider";
import { TuneThumbnail } from "@/components/tune-thumbnail";
import { useCurrentUser } from "@/components/use-auth";
import { useLocale } from "@/components/use-preferences";
import { formatDurationMs, formatSeconds } from "@/lib/format";
import { t } from "@/lib/i18n";
import {
  SmfParseError,
  extractPianoRollThumbnail,
  parseSmfBlob,
  type MidiSongSummary,
  type PianoRollNotePreview,
} from "@/lib/midi";
import {
  MAX_DESCRIPTION_LENGTH,
  publishFields,
  splitTags,
  MAX_TAGS_PER_TUNE,
  MAX_TITLE_LENGTH,
  summarizeMidiUpload,
  type TuneStatus,
} from "@/lib/validation/schemas";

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
  const playing = previewStatus.playing || previewStatus.starting;

  const [preview, setPreview] = useState<ParsedPreview | null>(null);
  const [dragging, setDragging] = useState(false);
  const { error } = previewStatus;
  const previewError =
    error &&
    (previewReady || error instanceof SmfParseError
      ? error.message
      : "Selected file is not a valid Standard MIDI File.");

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [status, setStatus] = useState<TuneStatus>("published");
  const [submitError, setSubmitError] = useState<string | null>(null);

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
      setTitle((current) => (current.trim() && current !== previous ? current : cleanName));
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
      setSubmitError("Please select a valid .mid file.");
      return;
    }

    const fields = publishFields.safeParse({
      title,
      description,
      tags: splitTags(tagsInput),
      status,
    });
    if (!fields.success) {
      setSubmitError(
        t(
          locale,
          fields.error.issues[0].path[0] === "tags" ? "studioCheckTags" : "studioCheckTitle",
        ),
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
          <p className="font-accent text-xs tracking-wider text-accent">UPLOAD</p>
          <h1 className="text-xl font-semibold tracking-tight text-text">
            {t(locale, "uploadHeading")}
          </h1>
        </div>
        <div className="rounded-panel border border-border bg-surface p-8 text-center">
          <p className="font-accent text-xs tracking-wider text-accent">
            {t(locale, "signInRequired")}
          </p>
          <p className="mt-2 text-sm text-text">{t(locale, "signInToUpload")}</p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={signIn}
              className="cursor-pointer rounded-control bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90"
            >
              {t(locale, "signIn")}
            </button>
            <Link
              href="/studio"
              className="rounded-control border border-border bg-elevated px-4 py-2 text-xs font-medium text-text hover:border-accent/60"
            >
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
        <p className="font-accent text-xs tracking-wider text-accent">UPLOAD</p>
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
              className="mt-3 cursor-pointer rounded-control border border-border bg-elevated px-3.5 py-1.5 text-xs font-medium text-text transition-colors hover:border-accent/60"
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

              {/* アップロード前の簡易試聴プレイヤー */}
              <div className="flex items-center gap-3 rounded-control border border-border bg-canvas px-3 py-2">
                <button
                  type="button"
                  disabled={!previewReady}
                  onClick={() => void handleTogglePreviewPlay()}
                  className="inline-flex min-w-20 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-control bg-accent px-3 py-1 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
                >
                  <span aria-hidden="true">{playing ? "❚❚" : "▶"}</span>
                  {playing ? t(locale, "pause") : t(locale, "play")}
                </button>
                <span className="w-10 shrink-0 text-right font-mono text-[11px] text-text-muted">
                  {formatSeconds(previewStatus.currentTime)}
                </span>
                <input
                  type="range"
                  min={0}
                  max={previewDuration}
                  step={0.05}
                  value={Math.min(previewStatus.currentTime, previewDuration)}
                  disabled={!previewReady}
                  onChange={(e) => player.seek(Number(e.target.value))}
                  aria-label="Preview seek"
                  className="h-1 flex-1 cursor-pointer accent-accent"
                />
                <span className="w-10 shrink-0 font-mono text-[11px] text-text-muted">
                  {formatSeconds(previewDuration)}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-4">
                <div className="rounded-control border border-border bg-canvas px-3 py-2">
                  <div className="text-[10px] text-text-muted">{t(locale, "statDuration")}</div>
                  <div className="mt-0.5 text-text">
                    {formatDurationMs(preview.summary.durationMs)}
                  </div>
                </div>
                <div className="rounded-control border border-border bg-canvas px-3 py-2">
                  <div className="text-[10px] text-text-muted">{t(locale, "statTempo")}</div>
                  <div className="mt-0.5 text-text">
                    {Math.round(preview.summary.initialBpm)} BPM
                  </div>
                </div>
                <div className="rounded-control border border-border bg-canvas px-3 py-2">
                  <div className="text-[10px] text-text-muted">{t(locale, "statTracks")}</div>
                  <div className="mt-0.5 text-text">{preview.summary.trackCount}</div>
                </div>
                <div className="rounded-control border border-border bg-canvas px-3 py-2">
                  <div className="text-[10px] text-text-muted">{t(locale, "statNotes")}</div>
                  <div className="mt-0.5 text-text">{preview.summary.noteCount}</div>
                </div>
              </div>
            </div>
          )}
        </section>

        <fieldset
          disabled={publication.locked}
          className="space-y-4 rounded-panel border border-border bg-surface p-5"
        >
          <div>
            <label htmlFor="tune-title" className="block text-xs font-semibold text-text">
              {t(locale, "fieldTitle")}
            </label>
            <input
              id="tune-title"
              type="text"
              required
              maxLength={MAX_TITLE_LENGTH}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t(locale, "fieldTitlePlaceholder")}
              className="mt-1.5 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted"
            />
          </div>

          <div>
            <label htmlFor="tune-description" className="block text-xs font-semibold text-text">
              {t(locale, "fieldDescription")}
            </label>
            <textarea
              id="tune-description"
              rows={4}
              maxLength={MAX_DESCRIPTION_LENGTH}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t(locale, "fieldDescriptionPlaceholder")}
              className="mt-1.5 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted"
            />
          </div>

          <div>
            <label htmlFor="tune-tags" className="block text-xs font-semibold text-text">
              {t(locale, "fieldTags")} ({splitTags(tagsInput).length}/{MAX_TAGS_PER_TUNE})
            </label>
            <input
              id="tune-tags"
              type="text"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder={t(locale, "fieldTagsPlaceholder")}
              className="mt-1.5 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted"
            />
          </div>

          <div>
            <span className="block text-xs font-semibold text-text">
              {t(locale, "fieldVisibility")}
            </span>
            <div className="mt-1.5 flex gap-2">
              {(
                [
                  { value: "published", label: t(locale, "visibilityPublic") },
                  { value: "draft", label: t(locale, "visibilityDraft") },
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
        </fieldset>

        {(submitError || publication.error) && (
          <p role="alert" className="text-xs text-danger">
            {submitError || publication.error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          {publication.phase === "sending" && (
            <button type="button" onClick={publication.cancel} className="text-sm text-text">
              {t(locale, "cancel")}
            </button>
          )}
          <button
            type="submit"
            disabled={
              publication.busy || (publication.phase !== "unknown" && (!preview || !title.trim()))
            }
            className="cursor-pointer rounded-control bg-accent px-5 py-2 text-sm font-semibold text-accent-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {publication.phase === "unknown"
              ? t(locale, "checkUpload")
              : publication.phase === "committing"
                ? t(locale, "finalizing")
                : publication.busy
                  ? t(locale, "uploading")
                  : status === "published"
                    ? t(locale, "publishTune")
                    : t(locale, "saveDraft")}
          </button>
        </div>
      </form>
    </div>
  );
}
