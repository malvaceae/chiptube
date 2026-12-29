import { useRef, useState } from "react";
import { PlayButton, VolumeControl } from "@/components/playback/controls";
import { Icon } from "@/components/ui/icon";
import { Slider } from "@/components/ui/slider";
import { useLocale } from "@/hooks/use-preferences";
import type { useVolume } from "@/hooks/use-playback";
import type { EMPTY_PLAYBACK, PlaybackSession } from "@/lib/audio";
import { formatSeconds } from "@/lib/format";
import { t } from "@/lib/i18n";

const speeds = [0.5, 0.75, 1, 1.25, 1.5];
interface DeckProps {
  status: typeof EMPTY_PLAYBACK;
  player: PlaybackSession;
  duration: number;
  volume: ReturnType<typeof useVolume>;
  loop: boolean;
  setLoop: (loop: boolean) => void;
  fullscreen: boolean;
  onFullscreen: () => void;
  onToggle: () => void;
  frameRate: number;
  setFrameRate: (rate: number) => void;
  onWake: () => void;
}
export function Deck({
  status,
  player,
  duration,
  volume,
  loop,
  setLoop,
  fullscreen,
  onFullscreen,
  onToggle,
  frameRate,
  setFrameRate,
  onWake,
}: DeckProps) {
  const locale = useLocale();
  const [speed, setSpeed] = useState(1);
  const [expanded, setExpanded] = useState(false);
  const rateButton = useRef<HTMLButtonElement>(null);
  const time = formatSeconds(status.currentTime),
    end = formatSeconds(duration);
  const expand = t(locale, fullscreen ? "exitFullscreen" : "fullscreen");
  function cycle() {
    const next = speeds[(speeds.indexOf(speed) + 1) % speeds.length];
    player.setTempoScale(next);
    setSpeed(next);
  }
  return (
    <>
      <div className="deck">
        <div className="seek">
          <Slider
            label={t(locale, "seek")}
            disabled={!status.ready || !duration}
            max={duration}
            step={0.05}
            value={status.currentTime}
            valueText={time + " / " + end}
            onChange={(seconds) => player.seek(seconds)}
          />
        </div>
        <div className="line">
          <PlayButton
            status={status}
            disabled={!status.ready}
            className="ib transport"
            size={21}
            onClick={onToggle}
          />
          <span className="mono clock">
            <span>{time}</span>
            <span className="dim"> / {end}</span>
          </span>
          <div className="grow" />
          <VolumeControl control={volume} />
          <button
            type="button"
            className="ib"
            aria-label={t(locale, "loop")}
            title={t(locale, "loop")}
            aria-pressed={loop}
            onClick={() => {
              player.setLoop(!loop);
              setLoop(!loop);
            }}
          >
            <Icon name="loop" />
          </button>
          <button
            type="button"
            className="speed"
            title={t(locale, "speed")}
            aria-label={t(locale, "speed") + " " + speed + "×"}
            onClick={cycle}
          >
            {speed}×
          </button>
          <button
            type="button"
            className="ib frameBtn"
            ref={rateButton}
            aria-label={t(locale, "frameOptions")}
            title={t(locale, "frameOptions")}
            popoverTarget="ratePanel"
            aria-expanded={expanded}
            aria-controls="ratePanel"
          >
            <Icon name="gear" size={19} />
          </button>
          <button
            type="button"
            className="ib expBtn"
            aria-label={expand}
            title={expand}
            onClick={onFullscreen}
          >
            <Icon name={fullscreen ? "fit" : "expand"} />
          </button>
        </div>
      </div>
      <fieldset
        popover="auto"
        id="ratePanel"
        aria-label={t(locale, "frameOptions")}
        onToggle={(e) => {
          const panel = e.currentTarget,
            open = panel.matches(":popover-open");
          setExpanded(open);
          onWake();
          if (!open) return;
          panel
            .querySelector<HTMLButtonElement>("[aria-pressed=true]")
            ?.focus({ preventScroll: true });
        }}
      >
        <strong>{t(locale, "frameLimit")}</strong>
        <div className="line">
          {[24, 30, 60].map((n) => (
            <button
              key={n}
              type="button"
              className="chip"
              aria-pressed={n === frameRate}
              onClick={(event) => {
                setFrameRate(n);
                event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
                rateButton.current?.focus({ preventScroll: true });
              }}
            >
              {n} fps
            </button>
          ))}
        </div>
        <small>{t(locale, "frameHint")}</small>
      </fieldset>
    </>
  );
}
