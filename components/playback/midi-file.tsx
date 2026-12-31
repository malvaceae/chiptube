import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { usePlaybackStatus } from "@/hooks/use-playback";
import type { PlaybackSession } from "@/lib/audio";
import { Icon } from "@/components/ui/icon";
import { t } from "@/lib/i18n";
import { formatSeconds } from "@/lib/format";
import { PlayButton, SeekBar } from "./controls";
import { playbackError } from "./tune-session";

export function MidiFile({
  file,
  onFile,
  disabled,
  details,
  children,
}: {
  file: File | null;
  disabled?: boolean;
  details?: boolean;
  onFile: (file: File) => void;
  children?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const locale = useLocale();
  const [over, setOver] = useState(false);
  const pick = () => input.current?.click();
  const previewClass = children ? "info" : "info line";
  const drop = {
    className: (file ? (details ? previewClass : "file line") : "drop") + (over ? " dragging" : ""),
    onDragOver(event: DragEvent) {
      event.preventDefault();
      if (!disabled) setOver(true);
    },
    onDragLeave(event: DragEvent) {
      const target = event.relatedTarget;
      if (!(target instanceof Node && event.currentTarget.contains(target))) setOver(false);
    },
    onDrop(event: DragEvent) {
      event.preventDefault();
      setOver(false);
      const dropped = event.dataTransfer.files[0];
      if (!disabled && dropped) onFile(dropped);
    },
  };
  return (
    <>
      <input
        hidden
        type="file"
        aria-label={t(locale, "midiFileLabel")}
        accept=".mid,.midi,audio/midi,audio/x-midi"
        ref={input}
        disabled={disabled}
        onChange={(e) => {
          const picked = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (picked) onFile(picked);
        }}
      />
      {file ? (
        <div {...drop}>
          {details ? (
            <>
              <strong className="grow">{file.name}</strong>
              {children}
            </>
          ) : (
            <>
              <Icon name="waves" size={24} />
              <div className="grow">
                <b>{file.name}</b>
                {children}
              </div>
            </>
          )}
          <button className="chip" type="button" disabled={disabled} onClick={pick}>
            {t(locale, "changeFile")}
          </button>
        </div>
      ) : (
        <button type="button" {...drop} onClick={pick} disabled={disabled}>
          <Icon name="folder" size={25} />
          {t(locale, "chooseMidiFile")}
        </button>
      )}
    </>
  );
}

export function FilePlayback({ player }: { player: PlaybackSession }) {
  const status = usePlaybackStatus(player);
  const locale = useLocale();
  if (!status.ready)
    return (
      <p role={status.error ? "alert" : "status"}>
        {t(locale, status.error ? playbackError(status.error, false) : "loading")}
      </p>
    );
  return (
    <>
      <div className="line">
        <PlayButton
          preview
          status={status}
          onClick={() => {
            if (status.starting || status.playing) player.pause();
            else void player.play();
          }}
        />
        <span className="mono clock">{formatSeconds(status.currentTime)}</span>
        <SeekBar
          current={status.currentTime}
          duration={status.durationSeconds}
          disabled={!status.durationSeconds}
          onSeek={(v) => player.seek(v)}
        />
        <span className="mono dim">{formatSeconds(status.durationSeconds)}</span>
      </div>
      {status.error && <p role="alert">{t(locale, playbackError(status.error, true))}</p>}
    </>
  );
}
