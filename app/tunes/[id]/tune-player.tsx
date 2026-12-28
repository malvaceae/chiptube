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
import { ChannelMixer, type ChannelMeta } from "./channel-mixer";
import {
  TuneFields,
  initialTuneFields,
  tuneInput,
  type TuneFormValue,
} from "@/components/tunes/tune-fields";
import { PublishedDate } from "@/components/tunes/published-date";
import { Avatar } from "@/components/ui/avatar";
import { Icon } from "@/components/ui/icon";
import { DeleteButton } from "@/components/ui/delete-button";
import { usePlaybackSession, usePlaybackStatus } from "@/components/playback/provider";
import { loadTuneSong, useRecordPlay, checkPlayback } from "@/components/playback/tune-session";
import { useCurrentUser } from "@/components/shell/current-user";
import { useLocale } from "@/components/shell/preferences";
import { formatCount } from "@/lib/format";
import { handleTuneAccessError } from "@/lib/tune-access";
import { finishRemoval } from "@/lib/removal";
import { t, type MessageKey } from "@/lib/i18n";
import { GM_DRUM_CHANNEL, midiChannelIndex, getGmInstrumentName, type MidiSong } from "@/lib/midi";
import { updateTuneInputSchema } from "@/lib/validation/schemas";

interface TunePlayerProps {
  tuneId: string;
  initialTune: TuneListItem | null;
  initialComments: Page<TuneCommentItem> | null;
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
        <Link href="/" className="button mt-4">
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
  const [mutedChannels, setMutedChannels] = useState<Set<number>>(() => new Set());
  const [soloChannel, setSoloChannel] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState<MessageKey | null>(null);
  const [likePending, setLikePending] = useState(false);

  // 本人向けその場編集フォーム状態
  const [editing, setEditing] = useState<TuneFormValue | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<MessageKey | null>(null);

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
    } catch {
      setActionError("likeFailed");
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
      if (!signal.aborted) setActionError("downloadFailed");
    } finally {
      downloading.current = null;
    }
  };

  const openEditForm = () => {
    if (!tune) return;
    setEditError(null);
    setEditing(initialTuneFields(tune));
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!tune || !editing) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      const input = updateTuneInputSchema.safeParse({ id: tune.id, ...tuneInput(editing) });
      if (!input.success) {
        setEditError(input.error.issues[0].path[0] === "tags" ? "checkTuneTags" : "checkTuneTitle");
        return;
      }
      setTune(await tunes.update(input.data));
      setEditing(null);
      router.refresh();
    } catch {
      setEditError("updateFailed");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async () => {
    if (!tune) return;
    try {
      const done = await finishRemoval(() => tunes.remove(tune.id));
      router.replace(done ? "/" : "/settings?tab=tunes");
    } catch {
      setActionError("deleteFailed");
    }
  };

  const errorNotice = loadError && (
    <p role="alert" className="flex items-center gap-2 text-xs text-danger">
      {t(locale, ready ? "playbackFailed" : "playbackLoadingFailed")}
      {!ready && (
        <button type="button" onClick={load} className="button">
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
    <div className="min-w-0">
      <PlayerStage
        locale={locale}
        player={player}
        status={status}
        duration={duration}
        song={song}
        mutedChannels={effectiveMutedChannels}
        onToggle={() => void handleTogglePlay()}
      />
      {errorNotice}
      <ChannelMixer
        channels={channelMetas}
        muted={mutedChannels}
        solo={soloChannel}
        onMute={handleToggleMute}
        onSolo={handleToggleSolo}
        clearSolo={() => setSoloChannel(null)}
      />

      <section className="tune-information">
        <h1>{tune.title}</h1>
        {tune.status === "draft" && (
          <span className="text-sm text-warning">{t(locale, "visibilityDraft")}</span>
        )}
        <div className="detail-actions">
          <Link href={`/users/${encodeURIComponent(tune.author.username)}`} className="byline">
            <Avatar username={tune.author.username} />
            <span>{tune.author.displayName}</span>
          </Link>
          <div className="tune-actions">
            <Link
              href={`/studio?tune=${encodeURIComponent(tune.id)}`}
              className="button button-primary"
            >
              <Icon name="studio" />
              {t(locale, "openInStudio")}
            </Link>
            {tune.status === "published" && (
              <>
                <button
                  type="button"
                  className="button like"
                  disabled={likePending || !!problem || user?.deleting}
                  aria-label={`${t(locale, "like")} ${tune.likeCount.toLocaleString(locale)}`}
                  aria-pressed={likedByMe}
                  onClick={() => void handleToggleLike()}
                >
                  <Icon name="heart" filled={likedByMe} />
                  {tune.likeCount.toLocaleString(locale)}
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={() => void handleShare()}
                  aria-label={t(locale, copied ? "copiedUrl" : "share")}
                >
                  <Icon name={copied ? "check" : "share"} />
                  <span>{t(locale, copied ? "copiedUrl" : "share")}</span>
                </button>
              </>
            )}
            <button
              type="button"
              className="button"
              aria-label={t(locale, "downloadMidi")}
              onClick={() => void handleDownload()}
            >
              <Icon name="download" />
              <span>MIDI</span>
            </button>
          </div>
        </div>
        {manualShare && (
          <input
            className="field mt-2 w-full"
            readOnly
            aria-label={t(locale, "linkLabel")}
            value={manualShare}
            onFocus={(event) => event.currentTarget.select()}
          />
        )}
        {actionError && (
          <p role="alert" className="mt-2 text-danger">
            {t(locale, actionError)}
          </p>
        )}
        {isOwner && (
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button type="button" className="button" onClick={openEditForm}>
              {t(locale, "edit")}
            </button>
            <DeleteButton
              locale={locale}
              subject={tune.title}
              prompt={t(locale, "confirmDeleteTune")}
              onDelete={handleDelete}
            />
          </div>
        )}
        {editing && (
          <form
            onSubmit={(e) => void handleSaveEdit(e)}
            className="space-y-3 rounded-panel border border-accent/60 bg-surface p-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-text">{t(locale, "editTuneHeading")}</h2>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => setEditing(null)}
                className="button button-quiet"
              >
                {t(locale, "cancel")}
              </button>
            </div>
            <TuneFields value={editing} onChange={setEditing} disabled={savingEdit} />
            <div className="flex justify-end gap-2">
              <button
                type="submit"
                disabled={savingEdit || !editing.title.trim()}
                className="button button-primary"
              >
                {savingEdit ? t(locale, "saving") : t(locale, "save")}
              </button>
            </div>
            {editError && (
              <p role="alert" className="text-xs text-danger">
                {t(locale, editError)}
              </p>
            )}
          </form>
        )}

        <div className="tune-description">
          <div className="tune-facts">
            {formatCount(tune.playCount, locale, "play")}
            <span aria-hidden="true">·</span>
            <PublishedDate date={tune.publishedAt ?? tune.createdAt} locale={locale} />
            <span aria-hidden="true">·</span>
            <span>{tune.bpm} BPM</span>
            {tune.tags.map((tag) => (
              <Link
                key={tag.slug}
                className="ml-1 inline-flex min-h-6 items-center text-accent hover:underline"
                href={`/?tag=${encodeURIComponent(tag.slug)}`}
              >
                #{tag.name}
              </Link>
            ))}
          </div>
          {tune.description && <p className="mt-1.5 whitespace-pre-wrap">{tune.description}</p>}
        </div>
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
