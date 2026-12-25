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
import { useRouter } from "next/navigation";
import { tunes } from "cdk-blocks";
import { TuneThumbnail } from "@/components/tune-thumbnail";
import { useCurrentUser } from "@/components/use-auth";
import { useLocale } from "@/components/use-preferences";
import { MidiPlayer, type PlaybackStatus } from "@/lib/audio";
import { formatDurationMs, formatSeconds } from "@/lib/format";
import { t } from "@/lib/i18n";
import {
  DEFAULT_SMF_LIMITS,
  SmfParseError,
  extractPianoRollThumbnail,
  parseSmf,
  summarizeSong,
  type MidiSong,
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
  song: MidiSong;
  summary: MidiSongSummary;
  thumbnail: PianoRollNotePreview[];
}

export function UploadForm() {
  const router = useRouter();
  const { authState, loading, signIn } = useCurrentUser();
  const locale = useLocale();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const playerRef = useRef<MidiPlayer | null>(null);

  const [preview, setPreview] = useState<ParsedPreview | null>(null);
  const [dragging, setDragging] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [previewReady, setPreviewReady] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<PlaybackStatus>({
    currentTime: 0,
    durationSeconds: 0,
    playing: false,
    ended: false,
    activeVoices: 0,
  });

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [status, setStatus] = useState<TuneStatus>("published");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (playerRef.current) {
        void playerRef.current.dispose();
        playerRef.current = null;
      }
    };
  }, []);

  const loadFile = async (file: File | undefined) => {
    setParseError(null);
    setSubmitError(null);
    setPreviewReady(false);
    playerRef.current?.pause();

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
      setPreview({ file, song, summary, thumbnail });
      setPreviewStatus({
        currentTime: 0,
        durationSeconds: song.durationSeconds,
        playing: false,
        ended: false,
        activeVoices: 0,
      });

      if (!title.trim()) {
        const cleanName = file.name.replace(/\.(mid|midi)$/i, "").slice(0, MAX_TITLE_LENGTH);
        setTitle(cleanName);
      }

      if (!playerRef.current) {
        const player = new MidiPlayer();
        player.subscribe((next) => setPreviewStatus(next));
        playerRef.current = player;
      }
      await playerRef.current.loadSong(song);
      setPreviewReady(true);
    } catch (err: unknown) {
      setPreview(null);
      setParseError(
        err instanceof SmfParseError
          ? err.message
          : "Selected file is not a valid Standard MIDI File.",
      );
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    void loadFile(e.target.files?.[0]);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void loadFile(file);
    }
  };

  const handleTogglePreviewPlay = async () => {
    const player = playerRef.current;
    if (!player || !previewReady) return;
    if (previewStatus.playing) {
      player.pause();
    } else {
      await player.play();
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!preview) {
      setSubmitError("Please select a valid .mid file.");
      return;
    }

    playerRef.current?.pause();
    setSubmitting(true);
    setSubmitError(null);

    try {
      const tags = tagsInput
        .split(",")
        .map((item) => item.trim())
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
        {t(locale, "loading")}
      </div>
    );
  }

  if (authState?.state !== "signedIn") {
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
              onClick={() => fileInputRef.current?.click()}
              className="mt-3 cursor-pointer rounded-control border border-border bg-elevated px-3.5 py-1.5 text-xs font-medium text-text transition-colors hover:border-accent/60"
            >
              {preview ? t(locale, "changeMidiFile") : t(locale, "chooseMidiFile")}
            </button>
          </div>

          {parseError && (
            <p role="alert" className="mt-3 text-xs text-danger">
              {parseError}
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
                  <span aria-hidden="true">{previewStatus.playing ? "❚❚" : "▶"}</span>
                  {previewStatus.playing ? t(locale, "pause") : t(locale, "play")}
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
                  onChange={(e) => playerRef.current?.seek(Number(e.target.value))}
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

        <section className="space-y-4 rounded-panel border border-border bg-surface p-5">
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
              {t(locale, "fieldTags")} ({MAX_TAGS_PER_TUNE})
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
    </div>
  );
}
