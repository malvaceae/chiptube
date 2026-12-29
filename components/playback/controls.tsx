import { createPortal } from "react-dom";
import { useLayoutEffect, useRef, useState } from "react";
import { useLocale } from "@/hooks/use-preferences";
import type { useVolume } from "@/hooks/use-playback";
import { formatSeconds } from "@/lib/format";
import { t } from "@/lib/i18n";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Slider } from "@/components/ui/slider";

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
  status: { playing, starting },
  preview,
  subject,
  disabled,
  className = "ib primary",
  size = 19,
  onClick,
}: PlayButtonProps) {
  const action = t(
    useLocale(),
    starting ? "cancelStart" : playing ? "pause" : preview ? "preview" : "play",
  );
  const label = subject ? action + " " + subject : action;
  return (
    <button
      type="button"
      className={className}
      aria-label={label}
      title={label}
      aria-busy={starting}
      disabled={!starting && disabled}
      onClick={onClick}
    >
      <Icon name={starting ? "close" : playing ? "pause" : "play"} size={size} />
    </button>
  );
}

interface SeekBarProps {
  current: number;
  duration: number;
  disabled: boolean;
  onSeek: (seconds: number) => void;
}
export function SeekBar({ current, duration, disabled, onSeek }: SeekBarProps) {
  const label = t(useLocale(), "seek");
  return (
    <div className="seek">
      <Slider
        label={label}
        value={duration > 0 ? (current * 100) / duration : 0}
        max={100}
        valueText={formatSeconds(current) + " / " + formatSeconds(duration)}
        disabled={disabled || !duration}
        onChange={(percent) => onSeek((percent * duration) / 100)}
      />
    </div>
  );
}

export function VolumeControl({ control }: { control: ReturnType<typeof useVolume> }) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const input = bar.current!.querySelector("input")!;
    const handle = () => setCollapsed(!input.getClientRects().length);
    const observer = new ResizeObserver(handle);
    observer.observe(input);
    handle();
    return () => observer.disconnect();
  }, []);
  const mute = t(locale, control.value ? "muteOutput" : "unmuteOutput");
  const volume = t(locale, "volume");
  const icon = <Icon name={control.value ? "speaker" : "muted"} />;
  const slider = (
    <Slider
      label={volume}
      value={control.value}
      max={100}
      valueText={control.value + "%"}
      onChange={control.change}
    />
  );
  return (
    <>
      <div ref={bar} className="vol line">
        <button
          type="button"
          className="ib volBtn"
          title={collapsed ? volume : mute}
          aria-label={collapsed ? volume : mute}
          aria-haspopup={collapsed ? "dialog" : undefined}
          onClick={collapsed ? () => setOpen(true) : control.toggle}
        >
          {icon}
        </button>
        {slider}
      </div>
      {open &&
        createPortal(
          <Dialog title={volume} onDismiss={() => setOpen(false)}>
            <div className="vol line">
              <button
                type="button"
                className="ib volBtn"
                title={mute}
                aria-label={mute}
                onClick={control.toggle}
              >
                {icon}
              </button>
              {slider}
            </div>
          </Dialog>,
          document.body,
        )}
    </>
  );
}

interface ChannelButtonsProps {
  name: string;
  muted: boolean;
  solo: boolean;
  onMute: () => void;
  onSolo: () => void;
}
export function ChannelButtons({ name, muted, solo, onMute, onSolo }: ChannelButtonsProps) {
  const locale = useLocale();
  const m = name + " " + t(locale, "mute");
  const s = name + " " + t(locale, "solo");
  return (
    <>
      <button
        type="button"
        className="ms m"
        aria-label={m}
        title={m}
        aria-pressed={muted}
        onClick={onMute}
      >
        M
      </button>
      <button
        type="button"
        className="ms s"
        aria-label={s}
        title={s}
        aria-pressed={solo}
        onClick={onSolo}
      >
        S
      </button>
    </>
  );
}
