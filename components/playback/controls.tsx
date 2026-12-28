import { Icon } from "@/components/ui/icon";
import { Slider } from "@/components/ui/slider";
import { formatSeconds } from "@/lib/format";
import { t, type Locale } from "@/lib/i18n";

interface PlayButtonProps {
  locale: Locale;
  status: { playing: boolean; starting: boolean };
  mode?: "preview" | "play" | "studio";
  subject?: string;
  disabled?: boolean;
  className?: string;
  onClick: () => void;
}

export function PlayButton({
  locale,
  status,
  mode = "play",
  subject,
  disabled,
  className = "button-primary",
  onClick,
}: PlayButtonProps) {
  const action = status.starting
    ? "cancelStart"
    : status.playing
      ? mode === "studio"
        ? "stop"
        : "pause"
      : mode === "preview"
        ? "preview"
        : "play";
  const label = t(locale, action);
  return (
    <button
      type="button"
      className={`button button-icon ${className}`}
      aria-label={subject ? `${label} ${subject}` : label}
      title={label}
      aria-busy={status.starting}
      disabled={disabled && !status.starting}
      onClick={onClick}
    >
      {action === "cancelStart" ? (
        <span className="waiting">
          <Icon name="close" />
        </span>
      ) : (
        <Icon name={action === "preview" ? "play" : action} />
      )}
    </button>
  );
}

export function SeekBar({
  locale,
  current,
  duration,
  disabled,
  onSeek,
}: {
  locale: Locale;
  current: number;
  duration: number;
  disabled: boolean;
  onSeek: (seconds: number) => void;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 font-mono text-xs text-text-muted">
      <span className="shrink-0">{formatSeconds(current)}</span>
      <Slider
        className="w-full"
        label={t(locale, "seek")}
        max={duration}
        step={0.05}
        value={current}
        valueText={`${formatSeconds(current)} / ${formatSeconds(duration)}`}
        disabled={disabled}
        onChange={onSeek}
      />
      <span className="shrink-0">{formatSeconds(duration)}</span>
    </div>
  );
}

export function VolumeSlider({
  locale,
  value,
  max,
  onChange,
}: {
  locale: Locale;
  value: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <Slider
      label={t(locale, "volume")}
      className="w-full"
      max={max}
      step={0.05}
      value={value}
      valueText={`${Math.round(value * 100)}%`}
      onChange={onChange}
    />
  );
}

export function ChannelButtons({
  locale,
  name,
  muted,
  solo,
  onMute,
  onSolo,
}: {
  locale: Locale;
  name: string;
  muted: boolean;
  solo: boolean;
  onMute: () => void;
  onSolo: () => void;
}) {
  return (
    <>
      <button
        type="button"
        className="button button-channel button-mute"
        aria-pressed={muted}
        aria-label={`${t(locale, "mute")} ${name}`}
        title={t(locale, "mute")}
        onClick={onMute}
      >
        M
      </button>
      <button
        type="button"
        className="button button-channel button-solo"
        aria-pressed={solo}
        aria-label={`${t(locale, "solo")} ${name}`}
        title={t(locale, "solo")}
        onClick={onSolo}
      >
        S
      </button>
    </>
  );
}
