"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { tunes, type TuneListItem } from "cdk-blocks";
import { PianoRollCanvas } from "@/components/piano-roll-canvas";
import { useCurrentUser } from "@/components/use-auth";
import { useLocale } from "@/components/use-preferences";
import { MidiPlayer, type PlaybackStatus } from "@/lib/audio";
import { formatRelativeDate, formatSeconds, getTrackColor } from "@/lib/format";
import { t } from "@/lib/i18n";
import { GM_DRUM_CHANNEL, parseSmf, type MidiSong } from "@/lib/midi";

const TEMPO_SCALES = [0.5, 0.75, 1, 1.25, 1.5] as const;

interface TunePlayerProps {
  tuneId: string;
  initialTune: TuneListItem | null;
}

export function TunePlayer({ tuneId, initialTune }: TunePlayerProps) {
  const router = useRouter();
  const { authState, signIn } = useCurrentUser();
  const locale = useLocale();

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
  const [mutedChannels, setMutedChannels] = useState<Set<number>>(() => new Set());
  const [soloChannel, setSoloChannel] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [likePending, setLikePending] = useState(false);

  const activeChannels = useMemo(() => {
    if (!song) return [] as number[];
    const set = new Set<number>();
    for (const track of song.tracks) {
      for (const note of track.notes) {
        set.add(note.channel);
      }
    }
    return [...set].sort((a, b) => a - b);
  }, [song]);

  const effectiveMutedChannels = useMemo(() => {
    if (soloChannel === null) return mutedChannels;
    const set = new Set<number>();
    for (const ch of activeChannels) {
      if (ch !== soloChannel) set.add(ch);
    }
    return set;
  }, [activeChannels, mutedChannels, soloChannel]);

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

  // ミュート / ソロ状態を AudioWorklet へ同期する
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !ready) return;
    for (let ch = 0; ch < 16; ch++) {
      player.setChannelMuted(ch, effectiveMutedChannels.has(ch));
    }
  }, [effectiveMutedChannels, ready]);

  const handleTogglePlay = async () => {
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
  };

  const handleSeek = (seconds: number) => {
    playerRef.current?.seek(seconds);
  };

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
      <section className="space-y-4 rounded-panel border border-border bg-surface p-4 sm:p-5">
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
            <div className="flex flex-wrap items-center gap-3 text-xs text-text-muted">
              <Link
                href={`/users/${encodeURIComponent(tune.author.username)}`}
                className="font-medium text-text hover:text-accent"
              >
                {tune.author.displayName}
              </Link>
              <span className="font-mono">
                {formatRelativeDate(tune.publishedAt ?? tune.createdAt)}
              </span>
              <span className="font-mono">{tune.bpm} BPM</span>
              <span className="font-mono">{tune.playCount} PLAYS</span>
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
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleDelete()}
                className="cursor-pointer rounded-control border border-danger/50 bg-elevated px-3 py-1.5 text-xs font-medium text-danger transition-colors hover:bg-danger hover:text-danger-foreground disabled:opacity-40"
              >
                {deleting ? "Deleting..." : "Delete"}
              </button>
            )}
          </div>
        </div>

        <PianoRollCanvas
          song={song}
          currentTime={status.currentTime}
          mutedChannels={effectiveMutedChannels}
          onSeek={handleSeek}
        />

        {loadError && (
          <p role="alert" className="text-xs text-danger">
            {loadError}
          </p>
        )}

        {/* トランスポートバー */}
        <div className="space-y-3 rounded-control border border-border bg-canvas p-3">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={!ready}
              onClick={() => void handleTogglePlay()}
              className="inline-flex min-w-24 cursor-pointer items-center justify-center gap-2 rounded-control bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span
                className={`size-2 rounded-full ${status.playing ? "bg-canvas" : "bg-accent-foreground/60"}`}
                aria-hidden="true"
              />
              {status.playing ? t(locale, "pause") : t(locale, "play")}
            </button>

            <div className="flex min-w-44 flex-1 items-center gap-3">
              <span className="w-11 shrink-0 font-mono text-xs text-text">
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
              <span className="w-11 shrink-0 text-right font-mono text-xs text-text-muted">
                {formatSeconds(duration)}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleLoopToggle}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-control border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                  loop
                    ? "border-accent bg-elevated text-accent"
                    : "border-border bg-surface text-text-muted hover:text-text"
                }`}
              >
                <span
                  className={`size-1.5 rounded-full ${loop ? "bg-accent" : "bg-border"}`}
                  aria-hidden="true"
                />
                LOOP
              </button>

              <div className="flex items-center gap-1 rounded-control border border-border bg-surface p-0.5">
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

            <div className="flex items-center gap-3">
              <span className="font-mono text-[11px] text-text-muted">
                VOICES {status.activeVoices}
              </span>
              <label className="flex items-center gap-2 font-mono text-[11px] text-text-muted">
                VOL
                <input
                  type="range"
                  aria-label="Master volume"
                  min={0}
                  max={1.2}
                  step={0.05}
                  value={volume}
                  onChange={(e) => handleVolumeChange(Number(e.target.value))}
                  className="h-1.5 w-20 cursor-pointer accent-accent"
                />
              </label>
            </div>
          </div>
        </div>

        {/* チャンネルミキサー (Mute / Solo) */}
        {activeChannels.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] text-text-muted">CHANNELS</span>
              {soloChannel !== null && (
                <button
                  type="button"
                  onClick={() => setSoloChannel(null)}
                  className="cursor-pointer font-mono text-[11px] text-accent hover:underline"
                >
                  CLEAR SOLO
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {activeChannels.map((ch) => {
                const isDrum = ch === GM_DRUM_CHANNEL;
                const color = getTrackColor(isDrum ? 2 : ch % 8);
                const isMuted = effectiveMutedChannels.has(ch);
                const isSolo = soloChannel === ch;

                return (
                  <div
                    key={ch}
                    className="flex items-center gap-2 rounded-control border border-border bg-canvas px-2.5 py-1.5"
                  >
                    <span
                      className="size-2 rounded-full"
                      style={{ backgroundColor: color, opacity: isMuted ? 0.25 : 1 }}
                      aria-hidden="true"
                    />
                    <span className="font-mono text-[11px] text-text">
                      {isDrum ? "DRUM" : `CH${String(ch + 1).padStart(2, "0")}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleToggleMute(ch)}
                      aria-label={`Mute channel ${ch + 1}`}
                      className={`cursor-pointer rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px] ${
                        mutedChannels.has(ch)
                          ? "border-danger bg-elevated text-danger"
                          : "border-border bg-surface text-text-muted hover:text-text"
                      }`}
                    >
                      M
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleSolo(ch)}
                      aria-label={`Solo channel ${ch + 1}`}
                      className={`cursor-pointer rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px] ${
                        isSolo
                          ? "border-track-2 bg-elevated text-track-2"
                          : "border-border bg-surface text-text-muted hover:text-text"
                      }`}
                    >
                      S
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {(tune.description || tune.tags.length > 0) && (
          <div className="space-y-3 border-t border-border pt-4">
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
