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
import { usePlaybackSession, usePlaybackStatus } from "./provider";
import { loadTuneSong, useRecordPlay, checkPlayback } from "./tune-session";
import { useLocale } from "@/components/shell/preferences";
import type { PlaybackSession } from "@/lib/audio";
import { Icon } from "@/components/ui/icon";
import { PlayButton, SeekBar, VolumeControl, useVolume } from "./controls";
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
  const volume = useVolume(player);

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
        <MiniPlayerDock tune={currentTune} volume={volume} onClose={stop} />
      )}
    </MiniPlayerContext.Provider>
  );
}

interface MiniPlayerDockProps {
  tune: TuneListItem;
  volume: ReturnType<typeof useVolume>;
  onClose: () => void;
}

function MiniPlayerDock({ tune, volume, onClose }: MiniPlayerDockProps) {
  const { player, playTune } = useMiniPlayer();
  const status = usePlaybackStatus(player);
  const locale = useLocale();
  const duration = status.durationSeconds || tune.durationMs / 1000;
  const dock = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const element = dock.current;
    if (!element) return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      root.style.setProperty("--dock-height", `${element.offsetHeight}px`);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--dock-height");
    };
  }, []);

  return (
    <section ref={dock} aria-label={t(locale, "miniPlayer")} className="player-dock">
      <div className="page-frame dock-row">
        <PlayButton locale={locale} status={status} onClick={() => void playTune(tune)} />
        <div className="dock-title">
          <Link
            href={`/tunes/${tune.id}`}
            className="block truncate font-bold hover:text-accent"
            title={tune.title}
          >
            {tune.title}
          </Link>
          <Link
            href={`/users/${encodeURIComponent(tune.author.username)}`}
            className="block truncate text-xs text-text-muted hover:underline"
          >
            {tune.author.displayName}
          </Link>
        </div>
        <div className="dock-seek">
          <SeekBar
            locale={locale}
            current={status.currentTime}
            duration={duration}
            disabled={!status.ready}
            onSeek={(seconds) => player.seek(seconds)}
          />
        </div>
        <VolumeControl locale={locale} control={volume} max={1} />
        <Link
          href={`/tunes/${tune.id}`}
          className="button button-icon button-quiet dock-detail"
          aria-label={t(locale, "openPlayer")}
          title={t(locale, "openPlayer")}
        >
          <Icon name="expand" />
        </Link>
        <button
          type="button"
          onClick={onClose}
          aria-label={t(locale, "closePlayer")}
          title={t(locale, "closePlayer")}
          className="button button-quiet button-icon"
        >
          <Icon name="close" />
        </button>
      </div>
      {status.error && (
        <p role="alert" className="page-frame pb-2 text-danger">
          {t(locale, status.ready ? "playbackFailed" : "playbackLoadingFailed")}
        </p>
      )}
    </section>
  );
}
