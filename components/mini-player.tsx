"use client";

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { TuneListItem } from "cdk-blocks";
import { usePlaybackSession, usePlaybackStatus } from "@/components/playback-provider";
import { loadTuneSong, useRecordPlay, checkPlayback } from "@/components/tune-playback";
import { useLocale } from "@/components/use-preferences";
import type { PlaybackSession } from "@/lib/audio";
import { formatSeconds } from "@/lib/format";
import { t } from "@/lib/i18n";

interface MiniPlayerContextValue {
  currentTune: TuneListItem | null;
  player: PlaybackSession;
  playTune: (tune: TuneListItem) => Promise<void>;
}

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
  const player = usePlaybackSession(0.75);
  const recordPlay = useRecordPlay();
  const selected = useRef<string | null>(null);
  const [currentTune, setCurrentTune] = useState<TuneListItem | null>(null);
  const [volume, setVolume] = useState(0.75);

  const isDedicatedAudioRoute = pathname.startsWith("/tunes/") || pathname === "/studio";
  useLayoutEffect(() => {
    if (isDedicatedAudioRoute) player.pause();
  }, [isDedicatedAudioRoute, player]);

  const playTune = useCallback(
    async (tune: TuneListItem) => {
      const same = selected.current === tune.id;
      const { playing, starting, ready } = player.getSnapshot();
      if (same && (playing || starting)) {
        player.pause();
        return;
      }
      selected.current = tune.id;
      setCurrentTune(tune);
      const started =
        same && ready
          ? await player.play(
              checkPlayback(tune.id, null, () => {
                selected.current = null;
                setCurrentTune(null);
              }),
            )
          : await player.load(async (signal) => (await loadTuneSong(tune.id, signal, null)).song, {
              autoplay: true,
            });
      if (started && selected.current === tune.id) void recordPlay(tune);
    },
    [player, recordPlay],
  );

  const stop = () => {
    selected.current = null;
    player.stop();
    setCurrentTune(null);
  };

  const value = useMemo<MiniPlayerContextValue>(
    () => ({ currentTune: isDedicatedAudioRoute ? null : currentTune, player, playTune }),
    [currentTune, isDedicatedAudioRoute, player, playTune],
  );

  return (
    <MiniPlayerContext.Provider value={value}>
      {children}
      {!isDedicatedAudioRoute && currentTune && (
        <MiniPlayerDock
          tune={currentTune}
          volume={volume}
          onVolumeChange={(next) => {
            setVolume(next);
            player.setMasterGain(next);
          }}
          onClose={stop}
        />
      )}
    </MiniPlayerContext.Provider>
  );
}

interface MiniPlayerDockProps {
  tune: TuneListItem;
  volume: number;
  onVolumeChange: (volume: number) => void;
  onClose: () => void;
}

function MiniPlayerDock({ tune, volume, onVolumeChange, onClose }: MiniPlayerDockProps) {
  const { player, playTune } = useMiniPlayer();
  const status = usePlaybackStatus(player);
  const locale = useLocale();
  const action = status.starting ? "cancel" : status.playing ? "pause" : "play";
  const duration = Math.max(0.01, status.durationSeconds || tune.durationMs / 1000);

  return (
    <section
      aria-label="Mini player"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-accent/60 bg-surface"
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-2.5 sm:flex-nowrap sm:px-6">
        <button
          type="button"
          onClick={() => void playTune(tune)}
          aria-label={t(locale, action)}
          title={t(locale, action)}
          className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-control bg-accent text-xs font-bold text-accent-foreground transition-opacity hover:opacity-90"
        >
          {status.starting ? "■" : status.playing ? "❚❚" : "▶"}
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
            onChange={(e) => player.seek(Number(e.target.value))}
            disabled={!status.ready}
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

        {status.error && (
          <span role="alert" className="text-[11px] text-danger">
            {status.error.message || t(locale, "errorHeading")}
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
