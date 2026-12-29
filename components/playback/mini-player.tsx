"use client";
import { formatSeconds } from "@/lib/format";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { TuneListItem } from "cdk-blocks";
import { usePlaybackSession, usePlaybackStatus, useVolume } from "@/hooks/use-playback";
import { useRecordPlay } from "@/hooks/use-record-play";
import { MiniPlayerContext, useMiniPlayer } from "@/hooks/use-mini-player";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Icon } from "@/components/ui/icon";
import { loadTuneSong, checkPlayback } from "./tune-session";
import { PlayButton, SeekBar, VolumeControl } from "./controls";
export function MiniPlayerProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const volume = useVolume();
  const player = usePlaybackSession(volume.gain);
  const recordPlay = useRecordPlay();
  const selected = useRef<string | null>(null);
  const [currentTune, setCurrentTune] = useState<TuneListItem | null>(null);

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

  return (
    <MiniPlayerContext
      value={{
        currentTune: isDedicatedAudioRoute ? null : currentTune,
        playTune,
        player,
        volume,
        stop,
      }}
    >
      {children}
    </MiniPlayerContext>
  );
}
export function MiniPlayer() {
  const { currentTune } = useMiniPlayer();
  return currentTune && <Dock tune={currentTune} />;
}
function Dock({ tune }: { tune: TuneListItem }) {
  const { volume, stop, player, playTune } = useMiniPlayer();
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

  const url = "/tunes/" + tune.id;
  return (
    <aside className="dock" aria-label={t(locale, "miniPlayer")} ref={dock}>
      <div className="line frame">
        <PlayButton status={status} onClick={() => void playTune(tune)} />
        <div className="miniId grow">
          <Link className="name" href={url}>
            {tune.title}
          </Link>
          <small>{tune.author.displayName}</small>
        </div>
        <div className="dockSeek line">
          <span className="mono clock">
            <span>{formatSeconds(status.currentTime)}</span>
          </span>
          <SeekBar
            current={status.currentTime}
            duration={duration}
            disabled={!status.ready}
            onSeek={(time) => player.seek(time)}
          />
          <span className="mono">{formatSeconds(duration)}</span>
        </div>
        <VolumeControl control={volume} />
        <Link
          href={url}
          className="ib wideOnly"
          aria-label={t(locale, "openTune")}
          title={t(locale, "openTune")}
        >
          <Icon name="expand" />
        </Link>
        <button
          type="button"
          className="ib"
          onClick={stop}
          aria-label={t(locale, "close")}
          title={t(locale, "close")}
        >
          <Icon name="close" />
        </button>
      </div>
      {status.error && (
        <p role="alert" className="frame">
          {t(locale, status.ready ? "playbackFailed" : "playbackLoadingFailed")}
        </p>
      )}
    </aside>
  );
}
