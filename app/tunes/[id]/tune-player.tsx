"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { TuneComments } from "./comments";
import { tunes, type TuneListItem, type Page, type TuneCommentItem } from "cdk-blocks";
import { PlayerStage } from "./player-stage";
import { ChannelButtons } from "@/components/playback/controls";
import { usePlaybackSession, usePlaybackStatus } from "@/components/playback/provider";
import { loadTuneSong, useRecordPlay, checkPlayback } from "@/components/playback/tune-session";
import { useCurrentUser } from "@/components/shell/current-user";
import { useLocale } from "@/components/shell/preferences";
import { getTrackColor } from "@/components/ui/track-color";
import { formatRelativeDate } from "@/lib/format";
import { handleTuneAccessError } from "@/lib/tune-access";
import { finishRemoval } from "@/lib/removal";
import { t } from "@/lib/i18n";
import { GM_DRUM_CHANNEL, midiChannelIndex, getGmInstrumentName, type MidiSong } from "@/lib/midi";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_TAGS_PER_TUNE,
  splitTags,
  updateTuneInputSchema,
  MAX_TITLE_LENGTH,
  type TuneStatus,
} from "@/lib/validation/schemas";

interface TunePlayerProps {
  tuneId: string;
  initialTune: TuneListItem | null;
  initialComments: Page<TuneCommentItem> | null;
}

interface ChannelMeta {
  channel: number;
  label: string;
  isDrum: boolean;
  instrumentName: string;
}

export function TunePlayer(props: TunePlayerProps) {
  const { user, loading } = useCurrentUser();
  const locale = useLocale();
  if (loading) return <output>{t(locale, "loading")}</output>;
  return <TuneAccess key={JSON.stringify([props.tuneId, user?.id])} {...props} />;
}

function TuneAccess(props: TunePlayerProps) {
  const locale = useLocale();
  const [notFoundState, setNotFoundState] = useState(false);
  const onUnavailable = useCallback(() => setNotFoundState(true), []);
  if (notFoundState) {
    return (
      <div className="py-12 text-center">
        <p className="text-xs font-semibold tracking-wider text-text-muted">404</p>
        <p className="mt-2 text-sm text-text">{t(locale, "tuneNotFound")}</p>
        <Link
          href="/"
          className="mt-4 inline-flex rounded-control border border-border bg-elevated px-3.5 py-1.5 text-xs font-medium text-text hover:border-accent/60"
        >
          {t(locale, "backToHome")}
        </Link>
      </div>
    );
  }

  return <TunePlayback {...props} onUnavailable={onUnavailable} />;
}

function TunePlayback({
  tuneId,
  initialTune,
  initialComments,
  onUnavailable,
}: TunePlayerProps & { onUnavailable: () => void }) {
  const router = useRouter();
  const { user, problem, signIn } = useCurrentUser();
  const locale = useLocale();

  const player = usePlaybackSession(0.75);
  const status = usePlaybackStatus(player);
  const { ready } = status;
  const loadError = status.error;
  const recordPlay = useRecordPlay();

  const [tune, setTune] = useState<TuneListItem | null>(initialTune);
  const [song, setSong] = useState<MidiSong | null>(null);
  const accountId = user?.deleting ? null : (user?.id ?? null);
  const downloading = useRef<AbortController | null>(null);
  const [manualShare, setManualShare] = useState("");
  useLayoutEffect(
    () => () => {
      const active = downloading.current;
      active?.abort();
    },
    [],
  );
  const [likedByMe, setLikedByMe] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [hasStarted, setHasStarted] = useState(false);
  const [mutedChannels, setMutedChannels] = useState<Set<number>>(() => new Set());
  const [soloChannel, setSoloChannel] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [likePending, setLikePending] = useState(false);

  // 本人向けその場編集フォーム状態
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editStatus, setEditStatus] = useState<TuneStatus>("published");
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const channelMetas = useMemo<ChannelMeta[]>(() => {
    if (!song) return [];
    return song.initialChannels.map(({ port, channel, program, isDrum }) => {
      return {
        channel: midiChannelIndex(channel, port),
        label:
          (port ? `P${port + 1} ` : "") +
          (isDrum && channel === GM_DRUM_CHANNEL ? "DRUM" : `CH${channel + 1}`),
        isDrum,
        instrumentName: getGmInstrumentName(program, isDrum),
      };
    });
  }, [song]);

  const effectiveMutedChannels = useMemo(() => {
    if (soloChannel === null) return mutedChannels;
    const set = new Set<number>();
    for (const meta of channelMetas) {
      if (meta.channel !== soloChannel) set.add(meta.channel);
    }
    return set;
  }, [channelMetas, mutedChannels, soloChannel]);

  const load = useCallback(() => {
    void player.load(async (signal) => {
      const { song } = await loadTuneSong(tuneId, signal, accountId, (detail) => {
        if (!detail) {
          onUnavailable();
          return;
        }
        setTune(detail.tune);
        setLikedByMe(detail.likedByMe);
        setIsOwner(detail.isOwner);
      });
      signal.throwIfAborted();
      setSong(song);
      return song;
    });
  }, [player, tuneId, accountId, onUnavailable]);

  useEffect(load, [load]);

  useEffect(() => {
    if (!ready) return;
    for (const { channel: ch } of channelMetas) {
      player.setChannelMuted(ch, effectiveMutedChannels.has(ch));
    }
  }, [channelMetas, effectiveMutedChannels, player, ready]);

  const handleTogglePlay = useCallback(async () => {
    const { playing, starting } = player.getSnapshot();
    if (playing || starting) {
      player.pause();
      return;
    }
    if (!(await player.play(checkPlayback(tuneId, accountId, onUnavailable)))) return;
    setHasStarted(true);
    if (tune && (await recordPlay(tune))) {
      setTune((prev) => (prev ? { ...prev, playCount: prev.playCount + 1 } : prev));
    }
  }, [player, recordPlay, tune, tuneId, accountId, onUnavailable]);

  const handleToggleMute = (ch: number) => {
    setSoloChannel(null);
    setMutedChannels((prev) => {
      const next = new Set(prev);
      if (next.has(ch)) next.delete(ch);
      else next.add(ch);
      return next;
    });
  };

  const handleToggleSolo = (ch: number) => {
    setSoloChannel((prev) => (prev === ch ? null : ch));
  };

  const handleToggleLike = async () => {
    if (!tune) return;
    if (problem || user?.deleting) return;
    if (!user) {
      signIn();
      return;
    }
    setActionError(null);
    setLikePending(true);
    try {
      const result = await tunes.setLike(user.id, { tuneId: tune.id, liked: !likedByMe });
      setLikedByMe(result.liked);
      setTune((prev) => (prev ? { ...prev, likeCount: result.likeCount } : prev));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t(locale, "errorHeading"));
    } finally {
      setLikePending(false);
    }
  };

  const handleShare = async () => {
    if (tune?.status !== "published") return;
    const url = new URL("/tunes/" + tune.id, window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      setManualShare("");
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setManualShare(url);
    }
  };

  const handleDownload = async () => {
    if (!tune || downloading.current) return;
    const controller = new AbortController();
    downloading.current = controller;
    const { signal } = controller;
    setActionError(null);
    try {
      const file = await tunes.download(tune.id, accountId).catch(handleTuneAccessError);
      signal.throwIfAborted();
      if (!file) {
        player.stop();
        onUnavailable();
        return;
      }
      const response = await fetch(file.getUrl(), { signal });
      if (!response.ok) throw new Error("Download failed");
      const blob = await response.blob();
      signal.throwIfAborted();
      const anchor = document.createElement("a");
      anchor.href = URL.createObjectURL(blob);
      anchor.download = tune.title + ".mid";
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
    } catch {
      if (!signal.aborted) setActionError(t(locale, "errorHeading"));
    } finally {
      downloading.current = null;
    }
  };

  const openEditForm = () => {
    if (!tune) return;
    setEditTitle(tune.title);
    setEditDescription(tune.description);
    setEditTags(tune.tags.map((tg) => tg.name).join(", "));
    setEditStatus(tune.status);
    setEditError(null);
    setEditing(true);
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!tune) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      const input = updateTuneInputSchema.safeParse({
        id: tune.id,
        title: editTitle,
        description: editDescription,
        tags: splitTags(editTags),
        status: editStatus,
      });
      if (!input.success) {
        setEditError(
          t(
            locale,
            input.error.issues[0].path[0] === "tags" ? "studioCheckTags" : "studioCheckTitle",
          ),
        );
        return;
      }
      setTune(await tunes.update(input.data));
      setEditing(false);
      router.refresh();
    } catch (err: unknown) {
      setEditError(err instanceof Error ? err.message : "Failed to update tune.");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async () => {
    if (!tune) return;
    if (!window.confirm(t(locale, "confirmDeleteTune"))) return;
    setDeleting(true);
    try {
      const done = await finishRemoval(() => tunes.remove(tune.id));
      router.replace(done ? "/" : "/settings?tab=tunes");
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t(locale, "removalFailure"));
    } finally {
      setDeleting(false);
    }
  };

  const errorNotice = loadError && (
    <p role="alert" className="flex items-center gap-2 text-xs text-danger">
      {t(locale, ready ? "playbackFailed" : "playbackLoadingFailed")}
      {!ready && (
        <button
          type="button"
          onClick={load}
          className="rounded-control border border-border bg-elevated px-3 py-1.5 font-medium text-text hover:border-accent/60"
        >
          {t(locale, "tryAgain")}
        </button>
      )}
    </p>
  );

  if (!tune) {
    return (
      <div className="flex aspect-video w-full items-center justify-center rounded-panel border border-border bg-surface font-mono text-xs text-text-muted">
        {errorNotice || t(locale, "loading")}
      </div>
    );
  }

  const duration = Math.max(0.01, status.durationSeconds || tune.durationMs / 1000);

  return (
    <div className="space-y-4">
      <PlayerStage
        locale={locale}
        player={player}
        status={status}
        duration={duration}
        song={song}
        mutedChannels={effectiveMutedChannels}
        hasStarted={hasStarted}
        onToggle={() => void handleTogglePlay()}
      />

      {errorNotice}

      {/* 2. チャンネルミキサー (細い1行ストリップ) */}
      {channelMetas.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border pb-3">
          {channelMetas.map((meta) => {
            const color = getTrackColor(meta.isDrum ? 2 : meta.channel);
            const isMuted = effectiveMutedChannels.has(meta.channel);
            const isSolo = soloChannel === meta.channel;

            return (
              <div
                key={meta.channel}
                className="flex max-w-full min-w-0 items-center gap-1.5 rounded-control border border-border bg-surface px-2 py-1"
              >
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: color, opacity: isMuted ? 0.25 : 1 }}
                  aria-hidden="true"
                />
                <span className="font-mono text-xs text-text-muted">{meta.label}</span>
                <span
                  className={`max-w-32 truncate text-xs ${
                    isMuted ? "text-text-muted line-through" : "text-text"
                  }`}
                >
                  {meta.instrumentName}
                </span>
                <ChannelButtons
                  locale={locale}
                  name={meta.label}
                  muted={mutedChannels.has(meta.channel)}
                  solo={isSolo}
                  onMute={() => handleToggleMute(meta.channel)}
                  onSolo={() => handleToggleSolo(meta.channel)}
                />
              </div>
            );
          })}

          {soloChannel !== null && (
            <button
              type="button"
              onClick={() => setSoloChannel(null)}
              className="button button-compact ml-auto"
            >
              {t(locale, "clearSolo")}
            </button>
          )}
        </div>
      )}

      {/* 3. YouTube風フラットなタイトル・メタ・アクション行 */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight text-text">{tune.title}</h1>
          {tune.status === "draft" && (
            <span className="rounded-control border border-warning/50 bg-elevated px-2 py-0.5 text-xs font-semibold tracking-wider text-warning">
              DRAFT
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex flex-wrap items-center gap-2.5 text-xs text-text-muted">
            <Link
              href={`/users/${encodeURIComponent(tune.author.username)}`}
              className="inline-flex items-center gap-2 font-semibold text-text hover:text-accent"
            >
              <span className="inline-flex size-7 items-center justify-center rounded-control border border-border bg-surface font-mono text-xs text-accent">
                {tune.author.displayName.trim().charAt(0).toUpperCase() || "C"}
              </span>
              {tune.author.displayName}
            </Link>
            <span>·</span>
            <span className="font-mono">
              {tune.playCount} {t(locale, "playsUnit")}
            </span>
            <span>·</span>
            <span className="font-mono">{tune.bpm} BPM</span>
            <span>·</span>
            <span className="font-mono">
              {formatRelativeDate(tune.publishedAt ?? tune.createdAt)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={likePending || !!problem || user?.deleting || tune.status !== "published"}
              onClick={() => void handleToggleLike()}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-control border px-3 py-1.5 font-mono text-xs transition-colors disabled:opacity-40 ${
                likedByMe
                  ? "border-danger bg-surface text-danger"
                  : "border-border bg-surface text-text-muted hover:text-text"
              }`}
            >
              <span
                className={`size-1.5 rounded-full ${likedByMe ? "bg-danger" : "bg-border"}`}
                aria-hidden="true"
              />
              LIKE {tune.likeCount}
            </button>
            {actionError && (
              <p role="alert" className="text-xs text-danger">
                {actionError}
              </p>
            )}

            <Link
              href={`/studio?tune=${encodeURIComponent(tune.id)}`}
              className="rounded-control border border-accent/60 bg-surface px-3 py-1.5 text-xs font-medium text-accent transition-colors hover:border-accent"
            >
              {t(locale, "openInStudio")}
            </Link>

            {tune.status === "published" && (
              <>
                <button
                  type="button"
                  onClick={() => void handleShare()}
                  className="cursor-pointer rounded-control border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text-muted transition-colors hover:text-text"
                >
                  {copied ? t(locale, "copiedUrl") : t(locale, "share")}
                </button>
                {manualShare && (
                  <input
                    readOnly
                    aria-label={t(locale, "share")}
                    value={manualShare}
                    onFocus={(event) => event.currentTarget.select()}
                  />
                )}
              </>
            )}
            <button
              type="button"
              onClick={() => void handleDownload()}
              className="cursor-pointer rounded-control border border-border bg-surface px-3 py-1.5 font-mono text-xs text-text-muted transition-colors hover:text-text"
            >
              .MID
            </button>

            {isOwner && (
              <>
                <button
                  type="button"
                  onClick={openEditForm}
                  className="cursor-pointer rounded-control border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text transition-colors hover:border-accent/60"
                >
                  {t(locale, "edit")}
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void handleDelete()}
                  className="cursor-pointer rounded-control border border-danger/50 bg-surface px-3 py-1.5 text-xs font-medium text-danger transition-colors hover:bg-danger hover:text-on-color disabled:opacity-40"
                >
                  {deleting ? "..." : t(locale, "delete")}
                </button>
              </>
            )}
          </div>
        </div>

        {/* 本人向けその場編集フォーム */}
        {editing && (
          <form
            onSubmit={(e) => void handleSaveEdit(e)}
            className="space-y-3 rounded-panel border border-accent/60 bg-surface p-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-text">{t(locale, "editTuneHeading")}</h2>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="cursor-pointer text-xs text-text-muted hover:text-text"
              >
                {t(locale, "cancel")}
              </button>
            </div>
            <div>
              <label htmlFor="inline-edit-title" className="block text-xs text-text-muted">
                {t(locale, "fieldTitle")}
              </label>
              <input
                id="inline-edit-title"
                type="text"
                required
                maxLength={MAX_TITLE_LENGTH}
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-1.5 text-sm text-text"
              />
            </div>
            <div>
              <label htmlFor="inline-edit-desc" className="block text-xs text-text-muted">
                {t(locale, "fieldDescription")}
              </label>
              <textarea
                id="inline-edit-desc"
                rows={3}
                maxLength={MAX_DESCRIPTION_LENGTH}
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-1.5 text-sm text-text"
              />
            </div>
            <div>
              <label htmlFor="inline-edit-tags" className="block text-xs text-text-muted">
                {t(locale, "fieldTags")} ({splitTags(editTags).length}/{MAX_TAGS_PER_TUNE})
              </label>
              <input
                id="inline-edit-tags"
                type="text"
                value={editTags}
                onChange={(e) => setEditTags(e.target.value)}
                className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-1.5 text-sm text-text"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-2">
                {(["published", "draft"] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setEditStatus(st)}
                    className={`cursor-pointer rounded-control border px-3 py-1 text-xs ${
                      editStatus === st
                        ? "border-accent bg-elevated text-accent"
                        : "border-border bg-canvas text-text-muted"
                    }`}
                  >
                    {st === "published"
                      ? t(locale, "visibilityPublic")
                      : t(locale, "visibilityDraftShort")}
                  </button>
                ))}
              </div>
              <button
                type="submit"
                disabled={savingEdit || !editTitle.trim()}
                className="cursor-pointer rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-on-color disabled:opacity-40"
              >
                {savingEdit ? t(locale, "saving") : t(locale, "save")}
              </button>
            </div>
            {editError && (
              <p role="alert" className="text-xs text-danger">
                {editError}
              </p>
            )}
          </form>
        )}

        {/* 説明文・タグ */}
        {(tune.description || tune.tags.length > 0) && (
          <div className="space-y-2.5 rounded-panel bg-surface/70 px-4 py-3">
            {tune.description && (
              <p className="text-sm leading-relaxed whitespace-pre-wrap text-text-muted">
                {tune.description}
              </p>
            )}
            {tune.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {tune.tags.map((tag) => (
                  <Link
                    key={tag.slug}
                    href={`/?tag=${encodeURIComponent(tag.slug)}`}
                    className="rounded-control bg-elevated px-2 py-0.5 text-xs text-text-muted transition-colors hover:text-accent"
                  >
                    #{tag.name}
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
      <TuneComments
        tuneId={tune.id}
        tuneOwnerId={tune.author.id}
        published={tune.status === "published"}
        initialComments={initialComments}
      />
    </div>
  );
}
