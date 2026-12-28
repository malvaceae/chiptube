import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { PlayButton, SeekBar, VolumeSlider } from "@/components/playback/controls";
import { Icon } from "@/components/ui/icon";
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
  hasStarted: boolean;
  onToggle: () => void;
}

export function PlayerStage({
  locale,
  player,
  status,
  duration,
  song,
  mutedChannels,
  hasStarted,
  onToggle,
}: PlayerStageProps) {
  const stage = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [loop, setLoop] = useState(false);
  const [tempo, setTempo] = useState(1);
  const [volume, setVolume] = useState(0.75);
  const [muted, setMuted] = useState(false);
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

  const changeVolume = (value: number) => {
    if (value > 0) setVolume(value);
    setMuted(value === 0);
    player.setMasterGain(value);
  };

  const toggleMute = () => changeVolume(muted ? volume : 0);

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
      if (key === "m") toggleMute();
      else void toggleFullscreen();
    }
  };

  return (
    <div
      ref={stage}
      className={`flex w-full flex-col overflow-hidden border border-border bg-surface ${fullscreen ? "h-full border-0" : "rounded-panel"}`}
    >
      <div className={`relative ${fullscreen ? "min-h-0 flex-1" : "aspect-video"}`}>
        <PianoRollCanvas
          song={song}
          currentTime={status.currentTime}
          mutedChannels={mutedChannels}
        />
        <button
          type="button"
          disabled={!status.ready && !status.starting}
          aria-label={`${t(locale, "visualizer")} · ${action}`}
          aria-keyshortcuts="Space ArrowLeft ArrowRight M F"
          onClick={onToggle}
          onKeyDown={handleKey}
          className="absolute inset-0 flex cursor-pointer items-center justify-center focus-visible:-outline-offset-4 disabled:cursor-default"
        >
          {status.ready && !hasStarted && !status.playing && (
            <span className="flex h-12 w-16 items-center justify-center rounded-panel border border-outline bg-surface text-accent">
              {status.starting ? (
                <span className="waiting">
                  <Icon name="close" />
                </span>
              ) : (
                <Icon name="play" />
              )}
            </span>
          )}
        </button>
      </div>
      <div className="max-h-[60dvh] overflow-y-auto border-t border-border px-2 pt-1 pb-2 sm:px-3">
        <SeekBar
          locale={locale}
          current={status.currentTime}
          duration={duration}
          disabled={!status.ready}
          onSeek={(seconds) => player.seek(seconds)}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-[1_1_9rem] items-center gap-1">
            <PlayButton
              locale={locale}
              status={status}
              disabled={!status.ready}
              onClick={onToggle}
            />
            <button
              type="button"
              className="button button-icon button-quiet button-mute"
              aria-label={t(locale, "muteOutput")}
              title={t(locale, "muteOutput")}
              aria-pressed={muted}
              onClick={toggleMute}
            >
              <Icon name={muted ? "silent" : "volume"} />
            </button>
            <div className="min-w-12 flex-1 sm:max-w-32">
              <VolumeSlider
                locale={locale}
                value={muted ? 0 : volume}
                max={1.2}
                onChange={changeVolume}
              />
            </div>
          </div>
          <span className="hidden font-mono text-xs text-text-muted lg:block">
            {t(locale, "voices")} {status.activeVoices}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-1">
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
              className="button min-w-[6ch] px-1 font-mono"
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
              aria-label={fullscreenLabel}
              title={fullscreenLabel}
              onClick={() => void toggleFullscreen()}
            >
              <Icon name={fullscreen ? "collapse" : "expand"} />
            </button>
          </div>
        </div>
        {fullscreenError && (
          <p role="alert" className="mt-2 text-danger">
            {t(locale, "fullscreenFailed")}
          </p>
        )}
      </div>
    </div>
  );
}
