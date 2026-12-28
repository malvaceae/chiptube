import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { PlayButton, VolumeControl, useVolume } from "@/components/playback/controls";
import { Icon } from "@/components/ui/icon";
import { Slider } from "@/components/ui/slider";
import { formatSeconds } from "@/lib/format";
import type { EMPTY_PLAYBACK, PlaybackSession } from "@/lib/audio";
import { t, type Locale } from "@/lib/i18n";
import type { MidiSong } from "@/lib/midi";
import { PianoRollCanvas } from "./visualizer";

const TEMPO_SCALES = [0.5, 0.75, 1, 1.25, 1.5];

interface PlayerStageProps {
  locale: Locale;
  player: PlaybackSession;
  status: typeof EMPTY_PLAYBACK;
  duration: number;
  song: MidiSong | null;
  mutedChannels: ReadonlySet<number>;
  onToggle: () => void;
}

export function PlayerStage({
  locale,
  player,
  status,
  duration,
  song,
  mutedChannels,
  onToggle,
}: PlayerStageProps) {
  const stage = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [loop, setLoop] = useState(false);
  const [tempo, setTempo] = useState(1);
  const volume = useVolume(player);
  const [frameRate, setFrameRate] = useState(30);
  const options = useId();
  const fullscreenLabel = t(locale, fullscreen ? "exitFullscreen" : "fullscreen");
  const action = t(locale, status.starting ? "cancelStart" : status.playing ? "pause" : "play");

  useEffect(() => {
    const update = () => {
      setFullscreen(document.fullscreenElement === stage.current);
      setFullscreenError(false);
    };
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  const toggleFullscreen = async () => {
    const element = stage.current;
    if (!element) return;
    try {
      if (element === document.fullscreenElement) await document.exitFullscreen();
      else await element.requestFullscreen();
    } catch {
      setFullscreenError(true);
    }
  };

  const handleKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (
      event.nativeEvent.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      event.defaultPrevented
    )
      return;
    const key = event.key.toLowerCase();
    if (key === "arrowleft" || key === "arrowright") {
      event.preventDefault();
      player.seek(player.getSnapshot().currentTime + (key === "arrowleft" ? -5 : 5));
    } else if (!event.repeat && (key === "m" || key === "f")) {
      event.preventDefault();
      if (key === "m") volume.toggle();
      else void toggleFullscreen();
    }
  };

  return (
    <div ref={stage} className="viewer">
      <div className="stage">
        <PianoRollCanvas
          song={song}
          player={player}
          frameRate={frameRate}
          loop={loop}
          playing={status.playing}
          currentTime={status.currentTime}
          mutedChannels={mutedChannels}
        />
        <button
          type="button"
          className="center-play"
          disabled={!status.ready && !status.starting}
          aria-label={`${t(locale, "visualizer")} · ${action}`}
          aria-keyshortcuts="Space ArrowLeft ArrowRight M F"
          onClick={onToggle}
          onKeyDown={handleKey}
        >
          {status.ready && !status.playing && (
            <span>
              {status.starting ? (
                <span className="waiting">
                  <Icon name="close" />
                </span>
              ) : (
                <Icon name="play" size={32} />
              )}
            </span>
          )}
        </button>
      </div>
      <div className="player-deck">
        <Slider
          className="stage-seek"
          label={t(locale, "seek")}
          max={duration}
          step={0.05}
          disabled={!status.ready}
          value={status.currentTime}
          valueText={`${formatSeconds(status.currentTime)} / ${formatSeconds(duration)}`}
          onChange={(value) => player.seek(value)}
        />
        <div className="deck-row">
          <PlayButton
            locale={locale}
            status={status}
            className="button-quiet text-accent"
            disabled={!status.ready}
            onClick={onToggle}
          />
          <span className="deck-clock">
            {formatSeconds(status.currentTime)}
            <span> / {formatSeconds(duration)}</span>
          </span>
          <div className="grow" />
          <VolumeControl locale={locale} max={1.2} control={volume} />
          <button
            type="button"
            className="button button-icon button-quiet"
            aria-pressed={loop}
            aria-label={t(locale, "loop")}
            title={t(locale, "loop")}
            onClick={() => {
              player.setLoop(!loop);
              setLoop(!loop);
            }}
          >
            <Icon name="loop" />
          </button>
          <button
            type="button"
            className="button button-quiet speed"
            aria-label={`${t(locale, "speed")} ${tempo}×`}
            title={t(locale, "speed")}
            onClick={() => {
              const next = TEMPO_SCALES[(TEMPO_SCALES.indexOf(tempo) + 1) % TEMPO_SCALES.length];
              player.setTempoScale(next);
              setTempo(next);
            }}
          >
            {tempo}×
          </button>
          <button
            type="button"
            className="button button-icon button-quiet"
            popoverTarget={options}
            aria-label={t(locale, "frameOptions")}
            title={t(locale, "frameOptions")}
          >
            <Icon name="gear" size={19} />
          </button>
          <button
            type="button"
            className="button button-icon button-quiet"
            aria-label={fullscreenLabel}
            title={fullscreenLabel}
            onClick={() => void toggleFullscreen()}
          >
            <Icon name={fullscreen ? "collapse" : "expand"} />
          </button>
        </div>
        {fullscreenError && (
          <p role="alert" className="text-danger">
            {t(locale, "fullscreenFailed")}
          </p>
        )}
      </div>
      <div popover="auto" id={options} className="display-options">
        <fieldset>
          <legend className="font-bold">{t(locale, "frameLimit")}</legend>
          <div className="my-2 flex gap-1">
            {[24, 30, 60].map((rate) => (
              <button
                type="button"
                key={rate}
                className="button"
                aria-pressed={frameRate === rate}
                onClick={() => setFrameRate(rate)}
              >
                {rate}fps
              </button>
            ))}
          </div>
        </fieldset>
        <div className="flex items-center justify-between text-xs text-text-muted">
          <span>{t(locale, "voices")}</span>
          <span className="font-mono">{status.activeVoices}</span>
        </div>
      </div>
    </div>
  );
}
