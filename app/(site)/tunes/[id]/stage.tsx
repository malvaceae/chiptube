import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { useVolume, usePlaybackStatus } from "@/hooks/use-playback";
import type { PlaybackSession } from "@/lib/audio";
import type { MidiSong } from "@/lib/midi";
import { t } from "@/lib/i18n";
import { Deck } from "./deck";
import { Visualizer } from "./visualizer";

interface PlayerStageProps {
  player: PlaybackSession;
  duration: number;
  song: MidiSong | null;
  mutedChannels: ReadonlySet<number>;
  onToggle: () => void;
}

export function PlayerStage({ player, duration, song, mutedChannels, onToggle }: PlayerStageProps) {
  const status = usePlaybackStatus(player);
  const stage = useRef<HTMLFieldSetElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [loop, setLoop] = useState(false);

  const volume = useVolume(player);
  const [frameRate, setFrameRate] = useState(30);
  const locale = useLocale();
  const revealTap = useRef(false);
  const fadeTimer = useRef<number | undefined>(undefined);
  const wake = useCallback(() => {
    clearTimeout(fadeTimer.current);
    const viewer = stage.current;
    if (!viewer) return;
    const deck = viewer.querySelector<HTMLElement>(".deck")!;
    deck.inert = false;
    viewer.classList.remove("asleep");
    if (!status.playing || !viewer.classList.contains("over")) return;
    fadeTimer.current = window.setTimeout(() => {
      if (
        !viewer.isConnected ||
        viewer.querySelector(":popover-open,dialog[open]") ||
        deck.matches(":has(:focus-visible)") ||
        (deck.matches(":hover") && matchMedia("(hover:hover)").matches)
      )
        return;
      viewer.classList.add("asleep");
      deck.inert = true;
    }, 2400);
  }, [status.playing]);
  useLayoutEffect(() => {
    const viewer = stage.current!;
    const panel = viewer.querySelector<HTMLElement>("#ratePanel")!;
    function adapt() {
      const full = document.fullscreenElement === viewer;
      setFullscreen(full);
      viewer.classList.toggle("over", full && innerHeight < (innerWidth * 9) / 16 + 74);
      wake();
    }
    function align() {
      const pos = viewer.querySelector(".frameBtn")!.getBoundingClientRect();
      panel.style.left =
        Math.max(
          8,
          Math.min(
            pos.right - panel.offsetWidth,
            document.documentElement.clientWidth - panel.offsetWidth - 8,
          ),
        ) + "px";
      panel.style.top = Math.max(8, pos.top - panel.offsetHeight - 6) + "px";
    }
    function toggle() {
      if (panel.matches(":popover-open")) align();
    }
    const resize = new ResizeObserver(() => {
      adapt();
      toggle();
    });
    resize.observe(viewer);
    panel.addEventListener("toggle", toggle);
    document.addEventListener("fullscreenchange", adapt);
    window.addEventListener("scroll", toggle, { passive: true, capture: true });
    adapt();
    return () => {
      resize.disconnect();
      clearTimeout(fadeTimer.current);
      panel.removeEventListener("toggle", toggle);
      document.removeEventListener("fullscreenchange", adapt);
      window.removeEventListener("scroll", toggle, true);
    };
  }, [wake]);

  const toggleFullscreen = async () => {
    const element = stage.current;
    if (!element) return;
    setFullscreenError(false);
    try {
      if (element === document.fullscreenElement) await document.exitFullscreen();
      else await element.requestFullscreen();
    } catch {
      setFullscreenError(true);
    }
  };

  function handleKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    const key = event.key.toLowerCase();
    if (![" ", "arrowleft", "arrowright", "m", "f"].includes(key)) return;
    event.preventDefault();
    if (key === "arrowleft" || key === "arrowright") {
      player.seek(player.getSnapshot().currentTime + (key === "arrowleft" ? -5 : 5));
      return;
    }
    if (event.repeat) return;
    if (key === "m") volume.toggle();
    else if (key === "f") void toggleFullscreen();
    else if (status.ready || status.starting) onToggle();
  }
  const label = t(locale, status.starting ? "cancelStart" : status.playing ? "pause" : "play");
  return (
    <>
      <fieldset
        className="viewer"
        ref={stage}
        aria-label={t(locale, "playControls")}
        onPointerMove={(e) => {
          if (e.pointerType === "mouse") wake();
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse" && !e.currentTarget.classList.contains("asleep")) wake();
        }}
        onFocusCapture={wake}

        onPointerDownCapture={(e) => {
          revealTap.current = e.currentTarget.classList.contains("asleep");
          if (!revealTap.current) wake();
        }}
        onClickCapture={(e) => {
          if (
            e.detail > 0 &&
            revealTap.current &&
            e.target instanceof Element &&
            e.target.closest(".stage")
          ) {
            e.preventDefault();
            e.stopPropagation();
          }
          revealTap.current = false;
          wake();
        }}
      >
        <div className="stage">
          <Visualizer
            song={song}
            player={player}
            mutedChannels={mutedChannels}
            playing={status.playing}
            frameRate={frameRate}
            position={status.currentTime}
          />
          <button
            type="button"
            className={status.playing ? "centerplay on" : "centerplay"}
            aria-label={label}
            aria-keyshortcuts="Space ArrowLeft ArrowRight M F"
            onKeyDown={(e) => {
              wake();
              handleKey(e);
            }}
            aria-busy={status.starting}
            onClick={onToggle}
            disabled={!status.ready && !status.starting}
          >
            {!status.playing && <Icon name={status.starting ? "close" : "play"} size={32} />}
          </button>
        </div>
        <Deck
          player={player}
          status={status}
          duration={status.durationSeconds || duration}
          volume={volume}
          loop={loop}
          setLoop={setLoop}
          fullscreen={fullscreen}
          onFullscreen={() => void toggleFullscreen()}
          onToggle={onToggle}
          frameRate={frameRate}
          setFrameRate={setFrameRate}
          onWake={wake}
        />
        {fullscreenError && <p role="alert">{t(locale, "fullscreenFailed")}</p>}
      </fieldset>
    </>
  );
}
