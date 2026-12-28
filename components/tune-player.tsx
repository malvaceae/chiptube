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
import { TuneComments } from "@/components/tune-comments";
import { tunes, type TuneListItem, type Page, type TuneCommentItem } from "cdk-blocks";
import { PianoRollCanvas } from "@/components/piano-roll-canvas";
import { usePlaybackSession, usePlaybackStatus } from "@/components/playback-provider";
import { loadTuneSong, useRecordPlay, checkPlayback } from "@/components/tune-playback";
import { useCurrentUser } from "@/components/use-auth";
import { useLocale } from "@/components/use-preferences";
import { formatRelativeDate, formatSeconds, getTrackColor } from "@/lib/format";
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

const TEMPO_SCALES = [0.5, 0.75, 1, 1.25, 1.5] as const;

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
        <p className="font-accent text-xs tracking-wider text-text-muted">404</p>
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

  const stageRef = useRef<HTMLDivElement | null>(null);
  const player = usePlaybackSession(0.75);
  const status = usePlaybackStatus(player);
  const { ready } = status;
  const playing = status.playing || status.starting;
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
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [loop, setLoop] = useState(false);
  const [tempoScale, setTempoScale] = useState<number>(1);
  const [volume, setVolume] = useState(0.75);
  const [masterMuted, setMasterMuted] = useState(false);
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

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === stageRef.current);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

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

  const handleToggleMasterMute = useCallback(() => {
    const next = !masterMuted;
    setMasterMuted(next);
    player.setMasterGain(next ? 0 : volume);
  }, [masterMuted, player, volume]);

  const handleToggleFullscreen = useCallback(async () => {
    const el = stageRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      // Fullscreen API unavailable
    }
  }, []);

  // YouTube風のキーボードショートカット (Space: 再生/一時停止, ←/→: ±5秒, M: ミュート, F: 全画面)
  useEffect(() => {
    if (!ready) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        void handleTogglePlay();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        player.seek(player.getSnapshot().currentTime - 5);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        player.seek(player.getSnapshot().currentTime + 5);
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        handleToggleMasterMute();
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        void handleToggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleToggleFullscreen, handleToggleMasterMute, handleTogglePlay, player, ready]);

  const handleLoopToggle = () => {
    const next = !loop;
    setLoop(next);
    player.setLoop(next);
  };

  const handleCycleTempo = () => {
    const idx = TEMPO_SCALES.indexOf(tempoScale as (typeof TEMPO_SCALES)[number]);
    const next = TEMPO_SCALES[(idx + 1) % TEMPO_SCALES.length];
    setTempoScale(next);
    player.setTempoScale(next);
  };

  const handleVolumeChange = (nextVolume: number) => {
    setVolume(nextVolume);
    setMasterMuted(nextVolume === 0);
    player.setMasterGain(nextVolume);
  };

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
      {loadError.message || t(locale, "errorHeading")}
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
        {errorNotice || "LOADING TUNE..."}
      </div>
    );
  }

  const duration = Math.max(0.01, status.durationSeconds || tune.durationMs / 1000);

  return (
    <div className="space-y-4">
      {/* 1. 16:9 縦落ち88鍵プレイヤー ＋ YouTube風オーバーレイ操作バー */}
      <div
        ref={stageRef}
        className={`group/player relative overflow-hidden border border-border bg-canvas ${
          isFullscreen ? "h-full w-full rounded-none border-0" : "aspect-video w-full rounded-panel"
        }`}
      >
        <PianoRollCanvas
          song={song}
          currentTime={status.currentTime}
          mutedChannels={effectiveMutedChannels}
          className="h-full w-full"
        />

        {/* クリックで再生 / 一時停止トグルする全面オーバーレイ */}
        <button
          type="button"
          disabled={!ready}
          onClick={() => void handleTogglePlay()}
          aria-label={playing ? t(locale, "pause") : t(locale, "play")}
          className={`absolute inset-0 z-10 flex cursor-pointer items-center justify-center transition-colors disabled:cursor-wait ${
            !hasStarted && !playing ? "bg-black/30 hover:bg-black/20" : "bg-transparent"
          }`}
        >
          {!hasStarted && !playing && ready && (
            <span className="inline-flex h-14 w-20 items-center justify-center rounded-panel border border-white/20 bg-black/70 text-xl text-accent backdrop-blur-xs transition-transform group-hover/player:scale-105">
              ▶
            </span>
          )}
        </button>

        {/* 再生中・ホバー時・一時停止時の下部オーバーレイ操作バー */}
        {hasStarted && (
          <div
            className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/85 via-black/55 to-transparent px-3 pt-8 pb-2.5 text-white transition-opacity duration-200 ${
              playing
                ? "opacity-0 group-hover/player:opacity-100 focus-within:opacity-100"
                : "opacity-100"
            }`}
          >
            <input
              type="range"
              aria-label="Seek position"
              min={0}
              max={duration}
              step={0.05}
              value={Math.min(duration, status.currentTime)}
              disabled={!ready}
              onChange={(e) => player.seek(Number(e.target.value))}
              className="mb-2 block h-1 w-full cursor-pointer accent-accent"
            />

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={!ready}
                  onClick={() => void handleTogglePlay()}
                  aria-label={playing ? t(locale, "pause") : t(locale, "play")}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-control bg-white/10 text-xs text-white transition-colors hover:bg-white/20"
                >
                  {playing ? "❚❚" : "▶"}
                </button>

                <button
                  type="button"
                  onClick={handleToggleMasterMute}
                  aria-label={masterMuted ? "Unmute" : "Mute"}
                  className={`cursor-pointer rounded-control px-1.5 py-0.5 font-mono text-[11px] transition-colors ${
                    masterMuted ? "bg-danger/80 text-white" : "text-white/85 hover:text-white"
                  }`}
                >
                  {masterMuted ? "MUTE" : "VOL"}
                </button>

                <input
                  type="range"
                  aria-label="Master volume"
                  min={0}
                  max={1.2}
                  step={0.05}
                  value={masterMuted ? 0 : volume}
                  onChange={(e) => handleVolumeChange(Number(e.target.value))}
                  className="hidden h-1 w-16 cursor-pointer accent-accent sm:block"
                />

                <span className="font-mono text-[11px] text-white/90">
                  {formatSeconds(status.currentTime)} / {formatSeconds(duration)}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <span className="hidden font-mono text-[10px] text-white/70 md:inline">
                  VOICES {status.activeVoices}
                </span>

                <button
                  type="button"
                  onClick={handleLoopToggle}
                  className={`cursor-pointer rounded-control border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                    loop
                      ? "border-accent bg-accent/20 text-accent"
                      : "border-white/20 bg-black/30 text-white/80 hover:text-white"
                  }`}
                >
                  LOOP
                </button>

                <button
                  type="button"
                  onClick={handleCycleTempo}
                  aria-label="Playback speed"
                  title="Playback speed"
                  className="cursor-pointer rounded-control border border-white/20 bg-black/30 px-2 py-0.5 font-mono text-[11px] text-white/90 transition-colors hover:border-accent/70 hover:text-white"
                >
                  {tempoScale}x
                </button>

                <button
                  type="button"
                  onClick={() => void handleToggleFullscreen()}
                  aria-label={isFullscreen ? t(locale, "exitFullscreen") : t(locale, "fullscreen")}
                  title={isFullscreen ? t(locale, "exitFullscreen") : t(locale, "fullscreen")}
                  className="cursor-pointer rounded-control border border-white/20 bg-black/30 px-2 py-0.5 font-mono text-[11px] text-white/90 transition-colors hover:border-accent/70 hover:text-white"
                >
                  {isFullscreen ? "⤡" : "⤢"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {errorNotice}

      {/* 2. チャンネルミキサー (細い1行ストリップ) */}
      {channelMetas.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border pb-3">
          {channelMetas.map((meta) => {
            const color = getTrackColor(meta.isDrum ? 2 : meta.channel % 8);
            const isMuted = effectiveMutedChannels.has(meta.channel);
            const isSolo = soloChannel === meta.channel;

            return (
              <div
                key={meta.channel}
                className="flex items-center gap-1.5 rounded-control border border-border bg-surface px-2 py-1"
              >
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: color, opacity: isMuted ? 0.25 : 1 }}
                  aria-hidden="true"
                />
                <span className="font-mono text-[10px] text-text-muted">{meta.label}</span>
                <span
                  className={`max-w-32 truncate text-[11px] ${
                    isMuted ? "text-text-muted line-through" : "text-text"
                  }`}
                >
                  {meta.instrumentName}
                </span>
                <button
                  type="button"
                  onClick={() => handleToggleMute(meta.channel)}
                  aria-label={`Mute ${meta.label}`}
                  className={`cursor-pointer rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px] ${
                    mutedChannels.has(meta.channel)
                      ? "border-danger bg-elevated text-danger"
                      : "border-border bg-canvas text-text-muted hover:text-text"
                  }`}
                >
                  M
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleSolo(meta.channel)}
                  aria-label={`Solo ${meta.label}`}
                  className={`cursor-pointer rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px] ${
                    isSolo
                      ? "border-track-2 bg-elevated text-track-2"
                      : "border-border bg-canvas text-text-muted hover:text-text"
                  }`}
                >
                  S
                </button>
              </div>
            );
          })}

          {soloChannel !== null && (
            <button
              type="button"
              onClick={() => setSoloChannel(null)}
              className="ml-auto cursor-pointer font-mono text-[11px] text-accent hover:underline"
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
            <span className="rounded-control border border-track-2/50 bg-elevated px-2 py-0.5 font-accent text-[10px] tracking-wider text-track-2">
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
              className="rounded-control border border-track-4/60 bg-surface px-3 py-1.5 text-xs font-medium text-track-4 transition-colors hover:border-track-4"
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
                  className="cursor-pointer rounded-control border border-danger/50 bg-surface px-3 py-1.5 text-xs font-medium text-danger transition-colors hover:bg-danger hover:text-danger-foreground disabled:opacity-40"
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
                className="cursor-pointer rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-accent-foreground disabled:opacity-40"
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
