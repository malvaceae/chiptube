"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { tunes, type TuneListItem } from "cdk-blocks";
import { useLocale } from "@/components/use-preferences";
import { MidiPlayer, type PlaybackStatus } from "@/lib/audio";
import { formatSeconds } from "@/lib/format";
import { t } from "@/lib/i18n";
import { parseSmfBlob } from "@/lib/midi";

interface MiniPlayerContextValue {
  currentTune: TuneListItem | null;
  status: PlaybackStatus;
  loadingTuneId: string | null;
  error: string | null;
  playTune: (tune: TuneListItem) => Promise<void>;
  togglePlay: () => Promise<void>;
  seek: (seconds: number) => void;
  stop: () => void;
}

const INITIAL_STATUS: PlaybackStatus = {
  currentTime: 0,
  durationSeconds: 0,
  playing: false,
  ended: false,
  activeVoices: 0,
};

const MiniPlayerContext = createContext<MiniPlayerContextValue | null>(null);

export function useMiniPlayer(): MiniPlayerContextValue {
  const ctx = useContext(MiniPlayerContext);
  if (!ctx) {
    throw new Error("useMiniPlayer must be used within MiniPlayerProvider");
  }
  return ctx;
}

export function MiniPlayerProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const playerRef = useRef<MidiPlayer | null>(null);
  const requestSeqRef = useRef(0);
  const recordedIdsRef = useRef<Set<string>>(new Set());

  const [currentTune, setCurrentTune] = useState<TuneListItem | null>(null);
  const [status, setStatus] = useState<PlaybackStatus>(INITIAL_STATUS);
  const [loadingTuneId, setLoadingTuneId] = useState<string | null>(null);
  const [volume, setVolume] = useState(0.75);
  const [error, setError] = useState<string | null>(null);

  const ensurePlayer = useCallback((): MidiPlayer => {
    if (!playerRef.current) {
      const player = new MidiPlayer();
      player.setMasterGain(volume);
      player.subscribe((next) => setStatus(next));
      playerRef.current = player;
    }
    return playerRef.current;
  }, [volume]);

  useEffect(() => {
    return () => {
      if (playerRef.current) {
        void playerRef.current.dispose();
        playerRef.current = null;
      }
    };
  }, []);

  const stop = useCallback(() => {
    requestSeqRef.current += 1;
    playerRef.current?.pause();
    setCurrentTune(null);
    setLoadingTuneId(null);
    setError(null);
    setStatus(INITIAL_STATUS);
  }, []);

  // 詳細再生ページやStudioへ遷移したときは音の重複を避けるためミニプレイヤーを止める
  const isDedicatedAudioRoute = pathname.startsWith("/tunes/") || pathname === "/studio";
  useEffect(() => {
    if (isDedicatedAudioRoute && playerRef.current) {
      playerRef.current.pause();
    }
  }, [isDedicatedAudioRoute]);

  const playTune = useCallback(
    async (tune: TuneListItem) => {
      const player = ensurePlayer();

      if (currentTune?.id === tune.id && loadingTuneId === null) {
        if (status.playing) {
          player.pause();
        } else {
          await player.play();
        }
        return;
      }

      const seq = ++requestSeqRef.current;
      player.pause();
      setCurrentTune(tune);
      setLoadingTuneId(tune.id);
      setError(null);
      setStatus({
        ...INITIAL_STATUS,
        durationSeconds: tune.durationMs / 1000,
      });

      try {
        const detail = await tunes.get(tune.id);
        if (seq !== requestSeqRef.current) return;
        if (!detail) {
          throw new Error("Tune not found.");
        }

        const blob = await detail.midiFileHandle.download();
        if (seq !== requestSeqRef.current) return;

        const song = await parseSmfBlob(blob);
        if (seq !== requestSeqRef.current) return;
        await player.loadSong(song);
        if (seq !== requestSeqRef.current) return;

        player.setMasterGain(volume);
        setLoadingTuneId(null);
        await player.play();

        if (tune.status === "published" && !recordedIdsRef.current.has(tune.id)) {
          recordedIdsRef.current.add(tune.id);
          void tunes.recordPlay(tune.id);
        }
      } catch (err: unknown) {
        if (seq !== requestSeqRef.current) return;
        setLoadingTuneId(null);
        setError(err instanceof Error ? err.message : "Failed to play tune.");
      }
    },
    [currentTune?.id, ensurePlayer, loadingTuneId, status.playing, volume],
  );

  const togglePlay = useCallback(async () => {
    const player = playerRef.current;
    if (!player || !currentTune || loadingTuneId !== null) return;
    if (status.playing) {
      player.pause();
    } else {
      await player.play();
    }
  }, [currentTune, loadingTuneId, status.playing]);

  const seek = useCallback((seconds: number) => {
    playerRef.current?.seek(seconds);
  }, []);

  const handleVolumeChange = useCallback((nextVolume: number) => {
    setVolume(nextVolume);
    playerRef.current?.setMasterGain(nextVolume);
  }, []);

  const value = useMemo<MiniPlayerContextValue>(
    () => ({
      currentTune: isDedicatedAudioRoute ? null : currentTune,
      status,
      loadingTuneId,
      error,
      playTune,
      togglePlay,
      seek,
      stop,
    }),
    [
      currentTune,
      error,
      isDedicatedAudioRoute,
      loadingTuneId,
      playTune,
      seek,
      status,
      stop,
      togglePlay,
    ],
  );

  return (
    <MiniPlayerContext.Provider value={value}>
      {children}
      {!isDedicatedAudioRoute && currentTune && (
        <MiniPlayerDock
          tune={currentTune}
          status={status}
          loading={loadingTuneId === currentTune.id}
          error={error}
          volume={volume}
          onTogglePlay={() => void togglePlay()}
          onSeek={seek}
          onVolumeChange={handleVolumeChange}
          onClose={stop}
        />
      )}
    </MiniPlayerContext.Provider>
  );
}

interface MiniPlayerDockProps {
  tune: TuneListItem;
  status: PlaybackStatus;
  loading: boolean;
  error: string | null;
  volume: number;
  onTogglePlay: () => void;
  onSeek: (seconds: number) => void;
  onVolumeChange: (volume: number) => void;
  onClose: () => void;
}

function MiniPlayerDock({
  tune,
  status,
  loading,
  error,
  volume,
  onTogglePlay,
  onSeek,
  onVolumeChange,
  onClose,
}: MiniPlayerDockProps) {
  const locale = useLocale();
  const duration = Math.max(0.01, status.durationSeconds || tune.durationMs / 1000);

  return (
    <section
      aria-label="Mini player"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-accent/60 bg-surface"
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-2.5 sm:flex-nowrap sm:px-6">
        <button
          type="button"
          disabled={loading}
          onClick={onTogglePlay}
          aria-label={status.playing ? t(locale, "pause") : t(locale, "play")}
          className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-control bg-accent text-xs font-bold text-accent-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          {loading ? "…" : status.playing ? "❚❚" : "▶"}
        </button>

        <div className="min-w-0 flex-1 sm:max-w-52 sm:flex-none">
          <Link
            href={`/tunes/${tune.id}`}
            className="block truncate text-xs font-semibold text-text hover:text-accent"
          >
            {tune.title}
          </Link>
          <div className="flex items-center gap-1.5 truncate text-[11px] text-text-muted">
            <Link
              href={`/users/${encodeURIComponent(tune.author.username)}`}
              className="truncate hover:text-text"
            >
              {tune.author.displayName}
            </Link>
            <span aria-hidden="true">·</span>
            <span className="font-mono">{tune.bpm} BPM</span>
          </div>
        </div>

        <div className="flex w-full items-center gap-2.5 sm:w-auto sm:flex-1">
          <span className="w-10 shrink-0 text-right font-mono text-[11px] text-text-muted">
            {formatSeconds(status.currentTime)}
          </span>
          <input
            type="range"
            min={0}
            max={duration}
            step={0.1}
            value={Math.min(status.currentTime, duration)}
            onChange={(e) => onSeek(Number(e.target.value))}
            aria-label="Seek mini player"
            className="h-1 flex-1 cursor-pointer accent-accent"
          />
          <span className="w-10 shrink-0 font-mono text-[11px] text-text-muted">
            {formatSeconds(duration)}
          </span>
        </div>

        <label className="hidden items-center gap-1.5 font-mono text-[10px] text-text-muted md:inline-flex">
          VOL
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            onChange={(e) => onVolumeChange(Number(e.target.value))}
            aria-label="Mini player volume"
            className="w-16 cursor-pointer accent-accent"
          />
        </label>

        {error && (
          <span role="alert" className="text-[11px] text-danger">
            {error}
          </span>
        )}

        <div className="flex shrink-0 items-center gap-1.5">
          <Link
            href={`/tunes/${tune.id}`}
            className="hidden rounded-control border border-border bg-elevated px-2.5 py-1 text-[11px] font-medium text-text transition-colors hover:border-accent/60 sm:inline-flex"
          >
            {t(locale, "openPlayer")} ↗
          </Link>
          <button
            type="button"
            onClick={onClose}
            aria-label={t(locale, "closePlayer")}
            className="cursor-pointer rounded-control border border-border bg-canvas px-2 py-1 font-mono text-xs text-text-muted transition-colors hover:border-danger/60 hover:text-text"
          >
            ×
          </button>
        </div>
      </div>
    </section>
  );
}
