import { useRef, useState } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { usePlaybackStatus } from "@/hooks/use-playback";
import { Icon } from "@/components/ui/icon";
import type { PlaybackSession } from "@/lib/audio";

import { t } from "@/lib/i18n";
import { PlayButton, SeekBar } from "./controls";

export function MidiFile({
  file,
  disabled,
  onFile,
}: {
  file: File | null;
  disabled?: boolean;
  onFile: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const locale = useLocale();
  const [dragging, setDragging] = useState(false);
  return (
    <>
      <input
        hidden
        type="file"
        ref={input}
        disabled={disabled}
        aria-label={t(locale, "midiFileLabel")}
        accept=".mid,.midi,audio/midi,audio/x-midi"
        onChange={(e) => {
          const next = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (next) onFile(next);
        }}
      />
      <div
        className={(file ? "file line" : "filePicker") + (dragging ? " dragging" : "")}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const next = e.dataTransfer.files[0];
          if (next && !disabled) onFile(next);
        }}
      >
        {file ? (
          <>
            <Icon name="waves" size={24} />
            <div className="grow">
              <b>{file.name}</b>
              <small>{Math.ceil(file.size / 1024)} KiB</small>
            </div>
            <button
              className="chip"
              type="button"
              aria-label={t(locale, "changeMidiFile")}
              disabled={disabled}
              onClick={() => input.current?.click()}
            >
              {t(locale, "changeFile")}
            </button>
          </>
        ) : (
          <button
            className="drop"
            type="button"
            disabled={disabled}
            onClick={() => input.current?.click()}
          >
            <Icon name="folder" size={25} />
            {t(locale, "chooseMidiFile")}
          </button>
        )}
      </div>
    </>
  );
}
export function FilePlayback({ player }: { player: PlaybackSession }) {
  const status = usePlaybackStatus(player);
  const locale = useLocale();
  if (!status.ready) return null;
  return (
    <>
      <div className="line localPlayback">
        <PlayButton
          status={status}
          preview
          className="ib minor"
          onClick={() => {
            if (status.playing || status.starting) player.pause();
            else void player.play();
          }}
        />
        <SeekBar
          current={status.currentTime}
          duration={status.durationSeconds}
          disabled={!status.durationSeconds}
          onSeek={(time) => player.seek(time)}
        />
      </div>
      {status.error && <p role="alert">{t(locale, "playbackFailed")}</p>}
    </>
  );
}
