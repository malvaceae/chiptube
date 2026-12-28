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
import { PlayButton, SeekBar, VolumeSlider } from "./controls";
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
    <section
      ref={dock}
      aria-label={t(locale, "miniPlayer")}
      className="sticky bottom-0 z-30 max-h-[60dvh] overflow-y-auto border-t border-accent bg-surface pb-[env(safe-area-inset-bottom)]"
    >
      <div className="mx-auto grid max-w-6xl grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-2 px-3 py-2 sm:gap-x-4 sm:px-6 md:grid-cols-[auto_minmax(0,1fr)_minmax(0,2fr)_8rem_auto]">
        <PlayButton locale={locale} status={status} onClick={() => void playTune(tune)} />
        <div className="min-w-0">
          <Link
            href={`/tunes/${tune.id}`}
            className="block truncate font-semibold hover:text-accent"
            title={tune.title}
          >
            {tune.title}
          </Link>
          <div className="flex items-center gap-2 text-xs text-text-muted">
            <Link
              href={`/users/${encodeURIComponent(tune.author.username)}`}
              className="truncate hover:underline"
            >
              {tune.author.displayName}
            </Link>
            <span className="hidden shrink-0 font-mono lg:inline">{tune.bpm} BPM</span>
          </div>
        </div>
        <div className="col-span-full row-start-2 md:col-span-1 md:row-auto">
          <SeekBar
            locale={locale}
            current={status.currentTime}
            duration={duration}
            disabled={!status.ready}
            onSeek={(seconds) => player.seek(seconds)}
          />
        </div>
        <div className="flex w-20 items-center gap-1 text-text-muted sm:w-32">
          <Icon name={volume === 0 ? "silent" : "volume"} />
          <VolumeSlider locale={locale} value={volume} max={1} onChange={onVolumeChange} />
        </div>
        <div className="flex items-center gap-2">
          <Link href={`/tunes/${tune.id}`} className="button hidden lg:inline-flex">
            {t(locale, "openPlayer")}
          </Link>
          <button
            type="button"
            onClick={onClose}
            aria-label={t(locale, "closePlayer")}
            className="button button-icon button-quiet"
            title={t(locale, "closePlayer")}
          >
            <Icon name="close" />
          </button>
        </div>
        {status.error && (
          <p role="alert" className="col-span-full text-sm text-danger">
            {t(locale, status.ready ? "playbackFailed" : "playbackLoadingFailed")}
          </p>
        )}
      </div>
    </section>
  );
}
