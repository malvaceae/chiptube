"use client";
import { formatSeconds } from "@/lib/format";
import { useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { TuneListItem } from "cdk-blocks";
import { usePlaybackSession, usePlaybackStatus, useVolume } from "@/hooks/use-playback";
import { useRecordPlay } from "@/hooks/use-record-play";
import { MiniPlayerContext, useMiniPlayer, type LastTune } from "@/hooks/use-mini-player";
import { useCurrentUser } from "@/hooks/use-current-user";
import { watchHref } from "@/lib/tune-url";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Icon } from "@/components/ui/icon";
import { Notify } from "@/components/ui/notifications";
import { loadTuneSong, checkPlayback, playbackError } from "./tune-session";
import { PlayButton, SeekBar, VolumeControl } from "./controls";
export function MiniPlayerProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const volume = useVolume();
  const player = usePlaybackSession(volume.gain);
  const recordPlay = useRecordPlay(player);
  const notify = useContext(Notify);
  const { user, loading, problem } = useCurrentUser();
  const accountId = user && !user.deleting ? user.id : null;
  const lastTune = useRef<LastTune | null>(null);
  useLayoutEffect(() => {
    if (loading || problem || user?.deleting || lastTune.current?.accountId !== accountId) {
      lastTune.current = null;
    }
  }, [accountId, loading, problem, user?.deleting]);
  const selected = useRef<string | null>(null);
  const [currentTune, setCurrentTune] = useState<TuneListItem | null>(null);

  const isDedicatedAudioRoute = pathname === "/watch" || pathname === "/studio";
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
      function unavailable() {
        selected.current = null;
        setCurrentTune(null);
        notify("tuneNotFound");
      }
      const started =
        same && ready
          ? await player.play(checkPlayback(tune.id, null, unavailable))
          : await player.load(
              async (signal) =>
                (
                  await loadTuneSong(tune.id, signal, null, (detail) => {
                    if (!detail) unavailable();
                  })
                ).song,
              {
                autoplay: true,
              },
            );
      if (started && selected.current === tune.id) recordPlay(tune);
    },
    [notify, player, recordPlay],
  );

  const stop = () => {
    selected.current = null;
    player.stop();
    setCurrentTune(null);
  };

  return (
    <MiniPlayerContext
      value={{
        lastTune,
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
  const controls = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = dock.current;
    const row = controls.current;
    if (!element || !row) return;
    const root = document.documentElement;
    let frame = 0;
    element.style.setProperty("--controls-height", `${row.getBoundingClientRect().height}px`);
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const height = `${entry.borderBoxSize[0].blockSize}px`;
        if (entry.target === element) {
          root.style.setProperty("--dock-height", height);
        } else {
          // エラーの表示高が変わると、同じ通知中に親の再計測が必要になる。
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() =>
            element.style.setProperty("--controls-height", height),
          );
        }
      }
    });
    observer.observe(row, { box: "border-box" });
    observer.observe(element, { box: "border-box" });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      root.style.removeProperty("--dock-height");
    };
  }, []);

  const url = watchHref(tune.id);
  return (
    <aside className="dock" aria-label={t(locale, "miniPlayer")} ref={dock}>
      <div className="line frame" ref={controls}>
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
          onClick={() => {
            stop();
            document.querySelector<HTMLElement>(".top .logo")?.focus({ preventScroll: true });
          }}
          aria-label={t(locale, "close")}
          title={t(locale, "close")}
        >
          <Icon name="close" />
        </button>
      </div>
      {status.error && (
        <p role="alert" className="frame">
          {t(locale, playbackError(status.error, status.ready))}
        </p>
      )}
    </aside>
  );
}
