"use client";
import { formatSeconds } from "@/lib/format";
import { useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { TuneListItem } from "cdk-blocks";
import { usePlaybackSession, usePlaybackStatus, useVolume } from "@/hooks/use-playback";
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
      if (same && ready) {
        await player.play(checkPlayback(tune.id, null, unavailable));
      } else {
        await player.load(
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
      }
    },
    [notify, player],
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
  return (
    currentTune && (
      <div className="dockSlot">
        <Dock tune={currentTune} />
      </div>
    )
  );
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
    let previousHeight = 0;
    const root = document.documentElement.style;
    // ブラウザーのフォーカス移動後に輪郭が隠れた分だけ、反対側に収まる範囲で送る。
    function reveal(target: Element, dockTop: number) {
      const style = getComputedStyle(target);
      const ring = Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
      const bounds = target.getBoundingClientRect();
      // preventScrollで画面外に戻したフォーカスは追わない。
      if (bounds.bottom <= 0 || bounds.top >= innerHeight) return;
      const headerBottom = document.querySelector(".top")?.getBoundingClientRect().bottom ?? 0;
      const above = Math.floor(bounds.top - ring - headerBottom);
      const below = Math.floor(dockTop - bounds.bottom - ring);
      if (below < 0 && above > 0) window.scrollBy(0, Math.min(-below, above));
      else if (above < 0 && below > 0) window.scrollBy(0, -Math.min(-above, below));
    }
    // タブに戻ると同じ要素にもfocusinが届く。手動で送った本文の位置を保つ。
    let focusAtBlur: Element | null = null;
    const rememberFocus = () => {
      focusAtBlur = document.activeElement;
    };
    let frame = 0;
    const revealFocus = (event: FocusEvent) => {
      const target = event.target;
      const restored = target === focusAtBlur;
      focusAtBlur = null;
      if (
        !restored &&
        target instanceof HTMLElement &&
        target.matches("#body :focus-visible") &&
        !target.closest("dialog")
      ) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (
            document.activeElement === target &&
            document.hasFocus() &&
            !document.querySelector("dialog[open]")
          )
            reveal(target, element.getBoundingClientRect().top);
        });
      }
    };
    const observer = new ResizeObserver(([entry]) => {
      const height = entry.borderBoxSize[0].blockSize;
      root.setProperty("--dock-occupied", `${height}px`);
      // 初回表示では押した位置を保ち、再生欄が広がって隠れた末尾の操作だけを戻す。
      if (
        previousHeight > 0 &&
        height > previousHeight &&
        !document.querySelector("dialog[open]")
      ) {
        const button = document.querySelector("#body .pageControls button");
        const bounds = button?.getBoundingClientRect();
        if (
          button &&
          bounds &&
          bounds.bottom <= innerHeight &&
          bounds.bottom > innerHeight - height &&
          (bounds.bottom <= innerHeight - previousHeight || button === document.activeElement)
        ) {
          reveal(button, element.getBoundingClientRect().top);
        }
      }
      previousHeight = height;
    });
    observer.observe(element, { box: "border-box" });
    window.addEventListener("blur", rememberFocus);
    document.addEventListener("focusin", revealFocus);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      root.removeProperty("--dock-occupied");
      window.removeEventListener("blur", rememberFocus);
      document.removeEventListener("focusin", revealFocus);
    };
  }, []);

  useLayoutEffect(() => {
    const element = dock.current;
    const row = element?.querySelector(".line");
    const alert = element?.querySelector('[role="alert"]');
    if (!element || !row || !alert) return;
    const root = document.documentElement.style;
    // 最小文字サイズで伸びた操作行とエラー1行を、初回の描画から確保する。
    const measure = () => {
      const line = getComputedStyle(element).lineHeight;
      const height = `${row.getBoundingClientRect().height}px`;
      if (element.style.getPropertyValue("--dock-controls") !== height)
        element.style.setProperty("--dock-controls", height);
      if (root.getPropertyValue("--dock-line") !== line) root.setProperty("--dock-line", line);
    };
    measure();
    // 最小文字サイズの変更ではresizeが発生せず、固定高の操作行でも曲名の高さは変わる。
    // 親の再生欄も監視しているため、高さの反映は次の描画にまとめる。
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(row, { box: "border-box" });
    const title = row.querySelector(".miniId");
    if (title) observer.observe(title);
    // エラーからボタンに移るときは、押している途中で再生欄を動かさない。
    const showError = () => {
      if (alert.matches(":focus-visible")) alert.setAttribute("data-reading", "");
    };
    const leaveDock = (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node && element.contains(event.relatedTarget)))
        alert.removeAttribute("data-reading");
    };
    alert.addEventListener("focus", showError);
    element.addEventListener("focusout", leaveDock);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      alert.removeEventListener("focus", showError);
      element.removeEventListener("focusout", leaveDock);
      window.removeEventListener("resize", measure);
      element.style.removeProperty("--dock-controls");
      root.removeProperty("--dock-line");
    };
  }, [status.error]);

  const url = watchHref(tune.id);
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
