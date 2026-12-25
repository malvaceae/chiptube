"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { tunes, type TuneListItem } from "cdk-blocks";
import { PianoRollCanvas } from "@/components/piano-roll-canvas";
import { useCurrentUser } from "@/components/use-auth";
import { useLocale } from "@/components/use-preferences";
import { MidiPlayer, type PlaybackStatus } from "@/lib/audio";
import { formatRelativeDate, formatSeconds, getTrackColor } from "@/lib/format";
import { t } from "@/lib/i18n";
import { GM_DRUM_CHANNEL, getGmInstrumentName, parseSmf, type MidiSong } from "@/lib/midi";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_TAGS_PER_TUNE,
  MAX_TITLE_LENGTH,
  type TuneStatus,
} from "@/lib/validation/schemas";

const TEMPO_SCALES = [0.5, 0.75, 1, 1.25, 1.5] as const;

interface TunePlayerProps {
  tuneId: string;
  initialTune: TuneListItem | null;
}

interface ChannelMeta {
  channel: number;
  isDrum: boolean;
  instrumentName: string;
}

export function TunePlayer({ tuneId, initialTune }: TunePlayerProps) {
  const router = useRouter();
  const { authState, signIn } = useCurrentUser();
  const locale = useLocale();

  const stageRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<MidiPlayer | null>(null);
  const playRecordedRef = useRef(false);

  const [tune, setTune] = useState<TuneListItem | null>(initialTune);
  const [notFoundState, setNotFoundState] = useState(false);
  const [song, setSong] = useState<MidiSong | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [likedByMe, setLikedByMe] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [status, setStatus] = useState<PlaybackStatus>({
    currentTime: 0,
    durationSeconds: (initialTune?.durationMs ?? 0) / 1000,
    playing: false,
    ended: false,
    activeVoices: 0,
  });
  const [loop, setLoop] = useState(false);
  const [tempoScale, setTempoScale] = useState<number>(1);
  const [volume, setVolume] = useState(0.75);
  const [masterMuted, setMasterMuted] = useState(false);
  const [mutedChannels, setMutedChannels] = useState<Set<number>>(() => new Set());
  const [soloChannel, setSoloChannel] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [deleting, setDeleting] = useState(false);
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
    const activeSet = new Set<number>();
    const firstProgram = new Map<number, number>();

    for (const track of song.tracks) {
      for (const pc of track.programChanges) {
        if (!firstProgram.has(pc.channel)) {
          firstProgram.set(pc.channel, pc.program);
        }
      }
      for (const note of track.notes) {
        activeSet.add(note.channel);
      }
    }

    return [...activeSet]
      .sort((a, b) => a - b)
      .map((channel) => {
        const isDrum = channel === GM_DRUM_CHANNEL;
        const program = firstProgram.get(channel) ?? 0;
        return {
          channel,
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

  useEffect(() => {
    const player = new MidiPlayer();
    playerRef.current = player;
    const unsubscribe = player.subscribe((nextStatus) => {
      setStatus(nextStatus);
    });

    let cancelled = false;
    (async () => {
      try {
        const detail = await tunes.get(tuneId);
        if (cancelled) return;
        if (!detail) {
          setNotFoundState(true);
          return;
        }
        setTune(detail.tune);
        setLikedByMe(detail.likedByMe);
        setIsOwner(detail.isOwner);
        setDownloadUrl(detail.midiFileHandle.getUrl());

        const blob = await detail.midiFileHandle.download();
        if (cancelled) return;
        const parsed = parseSmf(await blob.arrayBuffer());
        setSong(parsed);

        await player.loadSong(parsed);
        if (!cancelled) {
          setReady(true);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : "Failed to load MIDI audio.");
        }
      }
    })();

    return () => {
      cancelled = true;
      unsubscribe();
      void player.dispose();
      playerRef.current = null;
    };
  }, [tuneId]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player || !ready) return;
    for (let ch = 0; ch < 16; ch++) {
      player.setChannelMuted(ch, effectiveMutedChannels.has(ch));
    }
  }, [effectiveMutedChannels, ready]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === stageRef.current);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  const handleTogglePlay = useCallback(async () => {
    const player = playerRef.current;
    if (!player || !ready) return;

    if (status.playing) {
      player.pause();
      return;
    }

    await player.play();
    if (!playRecordedRef.current && tune && tune.status === "published") {
      playRecordedRef.current = true;
      void tunes.recordPlay(tune.id).then(() => {
        setTune((prev) => (prev ? { ...prev, playCount: prev.playCount + 1 } : prev));
      });
    }
  }, [ready, status.playing, tune]);

  const handleSeek = useCallback((seconds: number) => {
    playerRef.current?.seek(seconds);
  }, []);

  const handleToggleMasterMute = useCallback(() => {
    setMasterMuted((prev) => {
      const next = !prev;
      playerRef.current?.setMasterGain(next ? 0 : volume);
      return next;
    });
  }, [volume]);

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
        handleSeek(Math.max(0, status.currentTime - 5));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        const maxDur = Math.max(0, status.durationSeconds || (tune?.durationMs ?? 0) / 1000);
        handleSeek(Math.min(maxDur, status.currentTime + 5));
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
  }, [
    handleSeek,
    handleToggleFullscreen,
    handleToggleMasterMute,
    handleTogglePlay,
    status.currentTime,
    status.durationSeconds,
    tune?.durationMs,
  ]);

  const handleLoopToggle = () => {
    const next = !loop;
    setLoop(next);
    playerRef.current?.setLoop(next);
  };

  const handleTempoChange = (nextScale: number) => {
    setTempoScale(nextScale);
    playerRef.current?.setTempoScale(nextScale);
  };

  const handleVolumeChange = (nextVolume: number) => {
    setVolume(nextVolume);
    setMasterMuted(nextVolume === 0);
    playerRef.current?.setMasterGain(nextVolume);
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
    if (authState?.state !== "signedIn") {
      signIn();
      return;
    }
    setLikePending(true);
    try {
      const result = await tunes.toggleLike(tune.id);
      setLikedByMe(result.liked);
      setTune((prev) => (prev ? { ...prev, likeCount: result.likeCount } : prev));
    } finally {
      setLikePending(false);
    }
  };

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable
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
      const tags = editTags
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, MAX_TAGS_PER_TUNE);

      await tunes.update({
        id: tune.id,
        title: editTitle.trim(),
        description: editDescription.trim(),
        tags,
        status: editStatus,
      });

      const refreshed = await tunes.get(tune.id);
      if (refreshed) {
        setTune(refreshed.tune);
      }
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
    if (!window.confirm("Delete this tune and its MIDI file permanently?")) return;
    setDeleting(true);
    try {
      await tunes.remove(tune.id);
      router.push("/");
    } finally {
      setDeleting(false);
    }
  };

  if (notFoundState) {
    return (
      <div className="rounded-panel border border-border bg-surface p-8 text-center">
        <p className="font-accent text-xs tracking-wider text-text-muted">404</p>
        <p className="mt-2 text-sm text-text">Tune not found or private.</p>
        <Link
          href="/"
          className="mt-4 inline-flex rounded-control border border-border bg-elevated px-3.5 py-1.5 text-xs font-medium text-text hover:border-accent/60"
        >
          Back to Home
        </Link>
      </div>
    );
  }

  if (!tune) {
    return (
      <div className="rounded-panel border border-border bg-surface p-8 text-center font-mono text-xs text-text-muted">
        LOADING TUNE...
      </div>
    );
  }

  const duration = Math.max(0.01, status.durationSeconds || tune.durationMs / 1000);

  return (
    <div className="space-y-4">
      {/* 1. 最上段: 16:9 再生ステージ (フルスクリーン対応) */}
      <div
        ref={stageRef}
        className={`overflow-hidden border border-border bg-surface ${
          isFullscreen ? "flex h-full flex-col rounded-none" : "rounded-panel"
        }`}
      >
        <div className={`relative ${isFullscreen ? "flex-1" : ""}`}>
          <PianoRollCanvas
            song={song}
            currentTime={status.currentTime}
            mutedChannels={effectiveMutedChannels}
            onSeek={handleSeek}
            className={isFullscreen ? "h-full w-full" : "aspect-video w-full"}
          />
          <div className="pointer-events-none absolute top-2.5 right-3 hidden items-center gap-2 rounded-control border border-border bg-surface/85 px-2 py-0.5 font-mono text-[10px] text-text-muted sm:flex">
            <span>VOICES {status.activeVoices}</span>
            <span>·</span>
            <span>SPACE / ← → / F</span>
          </div>
        </div>

        {/* 一体型トランスポートバー */}
        <div className="space-y-2.5 border-t border-border bg-surface px-3.5 py-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={!ready}
              onClick={() => void handleTogglePlay()}
              className="inline-flex min-w-22 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-control bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span aria-hidden="true">{status.playing ? "❚❚" : "▶"}</span>
              {status.playing ? t(locale, "pause") : t(locale, "play")}
            </button>

            <span className="w-10 shrink-0 text-right font-mono text-xs text-text">
              {formatSeconds(status.currentTime)}
            </span>
            <input
              type="range"
              aria-label="Seek position"
              min={0}
              max={duration}
              step={0.05}
              value={Math.min(duration, status.currentTime)}
              disabled={!ready}
              onChange={(e) => handleSeek(Number(e.target.value))}
              className="h-1.5 w-full cursor-pointer accent-accent"
            />
            <span className="w-10 shrink-0 font-mono text-xs text-text-muted">
              {formatSeconds(duration)}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleLoopToggle}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-control border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                  loop
                    ? "border-accent bg-elevated text-accent"
                    : "border-border bg-canvas text-text-muted hover:text-text"
                }`}
              >
                <span
                  className={`size-1.5 rounded-full ${loop ? "bg-accent" : "bg-border"}`}
                  aria-hidden="true"
                />
                LOOP
              </button>

              <div className="flex items-center gap-0.5 rounded-control border border-border bg-canvas p-0.5">
                {TEMPO_SCALES.map((scale) => (
                  <button
                    key={scale}
                    type="button"
                    onClick={() => handleTempoChange(scale)}
                    className={`cursor-pointer rounded-[3px] px-2 py-0.5 font-mono text-[11px] ${
                      tempoScale === scale
                        ? "bg-elevated text-accent"
                        : "text-text-muted hover:text-text"
                    }`}
                  >
                    {scale}x
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleToggleMasterMute}
                aria-label={masterMuted ? "Unmute" : "Mute"}
                className={`cursor-pointer rounded-control border px-2 py-1 font-mono text-[11px] ${
                  masterMuted
                    ? "border-danger bg-elevated text-danger"
                    : "border-border bg-canvas text-text-muted hover:text-text"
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
                className="h-1.5 w-20 cursor-pointer accent-accent"
              />
              <button
                type="button"
                onClick={() => void handleToggleFullscreen()}
                aria-label={isFullscreen ? t(locale, "exitFullscreen") : t(locale, "fullscreen")}
                title={isFullscreen ? t(locale, "exitFullscreen") : t(locale, "fullscreen")}
                className="cursor-pointer rounded-control border border-border bg-canvas px-2.5 py-1 font-mono text-[11px] text-text-muted transition-colors hover:border-accent/60 hover:text-text"
              >
                {isFullscreen ? "⤡" : "⤢"}
              </button>
            </div>
          </div>
        </div>

        {/* チャンネルミキサー (GM音色名 ＋ M/S) */}
        {channelMetas.length > 0 && (
          <div className="border-t border-border bg-canvas px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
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
                    <span className="font-mono text-[10px] text-text-muted">
                      {meta.isDrum ? "DRUM" : `CH${meta.channel + 1}`}
                    </span>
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
                      aria-label={`Mute channel ${meta.channel + 1}`}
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
                      aria-label={`Solo channel ${meta.channel + 1}`}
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
                  CLEAR SOLO
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {loadError && (
        <p role="alert" className="text-xs text-danger">
          {loadError}
        </p>
      )}

      {/* 2. タイトル・投稿者・アクションバー */}
      <section className="space-y-3 rounded-panel border border-border bg-surface p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold tracking-tight text-text sm:text-xl">
                {tune.title}
              </h1>
              {tune.status === "draft" && (
                <span className="rounded-control border border-track-2/50 bg-elevated px-2 py-0.5 font-accent text-[10px] tracking-wider text-track-2">
                  DRAFT
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2.5 text-xs text-text-muted">
              <Link
                href={`/users/${encodeURIComponent(tune.author.username)}`}
                className="font-medium text-text hover:text-accent"
              >
                {tune.author.displayName}
              </Link>
              <span>·</span>
              <span className="font-mono">{tune.playCount} PLAYS</span>
              <span>·</span>
              <span className="font-mono">{tune.bpm} BPM</span>
              <span>·</span>
              <span className="font-mono">
                {formatRelativeDate(tune.publishedAt ?? tune.createdAt)}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={likePending || tune.status !== "published"}
              onClick={() => void handleToggleLike()}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-control border px-3 py-1.5 font-mono text-xs transition-colors disabled:opacity-40 ${
                likedByMe
                  ? "border-danger bg-elevated text-danger"
                  : "border-border bg-elevated text-text-muted hover:text-text"
              }`}
            >
              <span
                className={`size-1.5 rounded-full ${likedByMe ? "bg-danger" : "bg-border"}`}
                aria-hidden="true"
              />
              LIKE {tune.likeCount}
            </button>

            <Link
              href={`/studio?tune=${encodeURIComponent(tune.id)}`}
              className="rounded-control border border-track-4/60 bg-elevated px-3 py-1.5 text-xs font-medium text-track-4 transition-colors hover:border-track-4"
            >
              {t(locale, "openInStudio")}
            </Link>

            <button
              type="button"
              onClick={() => void handleShare()}
              className="cursor-pointer rounded-control border border-border bg-elevated px-3 py-1.5 text-xs font-medium text-text-muted transition-colors hover:text-text"
            >
              {copied ? t(locale, "copiedUrl") : t(locale, "share")}
            </button>

            {downloadUrl && (
              <a
                href={downloadUrl}
                download={`${tune.title}.mid`}
                className="rounded-control border border-border bg-elevated px-3 py-1.5 font-mono text-xs text-text-muted transition-colors hover:text-text"
              >
                .MID
              </a>
            )}

            {isOwner && (
              <>
                <button
                  type="button"
                  onClick={openEditForm}
                  className="cursor-pointer rounded-control border border-border bg-elevated px-3 py-1.5 text-xs font-medium text-text transition-colors hover:border-accent/60"
                >
                  {t(locale, "edit")}
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void handleDelete()}
                  className="cursor-pointer rounded-control border border-danger/50 bg-elevated px-3 py-1.5 text-xs font-medium text-danger transition-colors hover:bg-danger hover:text-danger-foreground disabled:opacity-40"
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
            className="space-y-3 rounded-control border border-accent/60 bg-canvas p-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-text">Edit Tune</h2>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="cursor-pointer text-xs text-text-muted hover:text-text"
              >
                Cancel
              </button>
            </div>
            <div>
              <label htmlFor="inline-edit-title" className="block text-xs text-text-muted">
                Title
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
                Description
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
                Tags (comma separated)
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
                        : "border-border bg-surface text-text-muted"
                    }`}
                  >
                    {st === "published" ? "Public" : "Draft"}
                  </button>
                ))}
              </div>
              <button
                type="submit"
                disabled={savingEdit || !editTitle.trim()}
                className="cursor-pointer rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-accent-foreground disabled:opacity-40"
              >
                {savingEdit ? t(locale, "loading") : "Save"}
              </button>
            </div>
            {editError && (
              <p role="alert" className="text-xs text-danger">
                {editError}
              </p>
            )}
          </form>
        )}

        {(tune.description || tune.tags.length > 0) && (
          <div className="space-y-2.5 border-t border-border pt-3">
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
                    className="rounded-control border border-border bg-elevated px-2 py-0.5 text-xs text-text-muted transition-colors hover:border-accent/50 hover:text-text"
                  >
                    #{tag.name}
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
