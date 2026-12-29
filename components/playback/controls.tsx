import { useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import type { useVolume } from "@/hooks/use-playback";
import { useLocale } from "@/hooks/use-preferences";
import { Icon } from "@/components/ui/icon";
import { Slider } from "@/components/ui/slider";
import { formatSeconds } from "@/lib/format";
import { t } from "@/lib/i18n";

interface PlayButtonProps {
  status: { playing: boolean; starting: boolean };
  preview?: boolean;
  subject?: string;
  disabled?: boolean;
  className?: string;
  size?: number;
  onClick: () => void;
}
export function PlayButton({
  status,
  preview,
  subject,
  disabled,
  className = "ib primary",
  size = 19,
  onClick,
}: PlayButtonProps) {
  const locale = useLocale();
  const label = t(
    locale,
    status.starting ? "cancelStart" : status.playing ? "pause" : preview ? "preview" : "play",
  );
  return (
    <button
      type="button"
      onClick={onClick}
      className={className}
      title={label}
      aria-label={subject ? label + " " + subject : label}
      aria-busy={status.starting}
      disabled={disabled && !status.starting}
    >
      <Icon name={status.starting ? "close" : status.playing ? "pause" : "play"} size={size} />
    </button>
  );
}

export function SeekBar({
  current,
  duration,
  disabled,
  onSeek,
}: {
  current: number;
  duration: number;
  disabled: boolean;
  onSeek: (seconds: number) => void;
}) {
  const locale = useLocale();
  const time = formatSeconds(current),
    end = formatSeconds(duration);
  return (
    <div className="dockSeek line">
      <span className="mono clock">{time}</span>
      <div className="seek">
        <Slider
          label={t(locale, "seek")}
          max={duration}
          step={0.05}
          value={current}
          valueText={time + " / " + end}
          disabled={disabled || !duration}
          onChange={onSeek}
        />
      </div>
      <span className="mono">{end}</span>
    </div>
  );
}

export function VolumeControl({
  control,
  max = 1,
}: {
  control: ReturnType<typeof useVolume>;
  max?: number;
}) {
  const locale = useLocale();
  const { value, toggle, change } = control;
  const [open, setOpen] = useState(false);
  const controls = (
    <div className="vol line">
      <button
        className="ib volBtn"
        type="button"
        aria-label={t(locale, "muteOutput")}
        title={t(locale, "muteOutput")}
        aria-pressed={!value}
        onClick={toggle}
      >
        <Icon name={value ? "speaker" : "muted"} />
      </button>
      <Slider
        label={t(locale, "volume")}
        value={value}
        max={max}
        step={0.01}
        valueText={Math.round(100 * value) + "%"}
        onChange={change}
      />
    </div>
  );
  return (
    <>
      {controls}
      <button
        type="button"
        className="ib openVolume"
        aria-haspopup="dialog"
        aria-label={t(locale, "volume")}
        onClick={() => setOpen(true)}
      >
        <Icon name={value ? "speaker" : "muted"} />
      </button>
      {open && (
        <Dialog title={t(locale, "volume")} onDismiss={() => setOpen(false)}>
          {controls}
        </Dialog>
      )}
    </>
  );
}
export function ChannelButtons({
  name,
  muted,
  solo,
  onMute,
  onSolo,
}: {
  name: string;
  muted: boolean;
  solo: boolean;
  onMute: () => void;
  onSolo: () => void;
}) {
  const locale = useLocale();
  return (
    <>
      <button
        type="button"
        className="ms m"
        aria-label={t(locale, "mute") + " " + name}
        title={t(locale, "mute")}
        aria-pressed={muted}
        onClick={onMute}
      >
        M
      </button>
      <button
        type="button"
        className="ms s"
        aria-label={t(locale, "solo") + " " + name}
        title={t(locale, "solo")}
        aria-pressed={solo}
        onClick={onSolo}
      >
        S
      </button>
    </>
  );
}
