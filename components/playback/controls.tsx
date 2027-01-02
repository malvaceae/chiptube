import { createPortal } from "react-dom";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEventHandler,
  type PointerEvent,
  type SyntheticEvent,
} from "react";
import { useLocale } from "@/hooks/use-preferences";
import type { useVolume } from "@/hooks/use-playback";
import type { mixState } from "@/lib/mix";
import { formatSpokenTime, formatTuneAction } from "@/lib/format";
import { t } from "@/lib/i18n";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { panelActivation } from "@/components/ui/panel-activation";
import { Slider } from "@/components/ui/slider";

interface PlayButtonProps {
  status: { playing: boolean; starting: boolean };
  preview?: boolean;
  subject?: string;
  disabled?: boolean;
  className?: string;
  size?: number;
  onClick: MouseEventHandler<HTMLButtonElement>;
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
  const locale = useLocale();
  const action = starting ? "cancelStart" : playing ? "pause" : preview ? "preview" : "play";
  const label = subject ? formatTuneAction(locale, action, subject) : t(locale, action);
  return (
    <button
      type="button"
      className={className}
      title={label}
      aria-busy={starting}
      disabled={!starting && disabled}
      onClick={onClick}
    >
      <span className="sr">{label}</span>
      <Icon name={starting ? "close" : playing ? "pause" : "play"} size={size} />
    </button>
  );
}

interface SeekBarProps {
  current: number;
  duration: number;
  disabled: boolean;
  scrollOnTouch?: boolean;
  onSeek: (seconds: number) => void;
}
export function SeekBar({ current, duration, disabled, scrollOnTouch, onSeek }: SeekBarProps) {
  const locale = useLocale();
  const elapsed = formatSpokenTime(current, locale);
  const total = formatSpokenTime(duration, locale);
  const gesture = useRef<{
    id: number;
    x: number;
    y: number;
    direction: "pending" | "seek" | "scroll";
    tap: boolean;
    last: number;
  } | null>(null);

  function focusForPointer(event: PointerEvent<HTMLDivElement>) {
    const input = event.currentTarget.querySelector("input")!;
    input.setAttribute("data-pointer-seek", "");
    input.focus({ preventScroll: true });
  }

  function clearPointerFocus(event: SyntheticEvent<HTMLDivElement>) {
    event.currentTarget.querySelector("input")!.removeAttribute("data-pointer-seek");
  }

  function endSeek(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current?.id !== event.pointerId) return;
    gesture.current = null;
    event.currentTarget.removeAttribute("data-seek-gesture");
  }

  function seekAt(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current!;
    const input = event.currentTarget.querySelector("input")!;
    const { left, width } = input.getBoundingClientRect();
    const percent = Math.round(Math.max(0, Math.min(1, (event.clientX - left) / width)) * 100);
    if (percent === active.last) return;
    active.last = percent;
    onSeek((percent * duration) / 100);
  }

  const pointerHandlers = scrollOnTouch && {
    onKeyDown: clearPointerFocus,
    onBlur: clearPointerFocus,
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (event.button !== 0 || !event.isPrimary || disabled || !duration) return;
      event.preventDefault();
      const touch = event.pointerType === "touch";
      gesture.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        direction: touch ? "pending" : "seek",
        tap: touch,
        last: -1,
      };
      event.currentTarget.setAttribute("data-seek-gesture", "");
      event.currentTarget.setPointerCapture(event.pointerId);
      if (!touch) {
        focusForPointer(event);
        seekAt(event);
      }
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const active = gesture.current;
      if (!active || event.pointerId !== active.id || disabled || !duration) return;
      if (active.direction === "pending") {
        const dx = Math.abs(event.clientX - active.x);
        const dy = Math.abs(event.clientY - active.y);
        if (Math.hypot(dx, dy) >= 8) active.tap = false;
        // 縦パンをブラウザーが検出する前の小さな横ぶれではシークを始めない。
        if (dy >= 8 && dy >= dx) active.direction = "scroll";
        else if (dx >= 16 && dx >= 2 * dy) {
          active.direction = "seek";
          focusForPointer(event);
        }
      }
      if (active.direction === "seek") seekAt(event);
    },
    onPointerUp(event: PointerEvent<HTMLDivElement>) {
      const active = gesture.current;
      if (!active || event.pointerId !== active.id) return;
      const tap =
        active.direction === "pending" &&
        active.tap &&
        Math.hypot(event.clientX - active.x, event.clientY - active.y) < 8;
      if ((tap || active.direction === "seek") && !disabled && duration) {
        if (tap) focusForPointer(event);
        seekAt(event);
      }
      endSeek(event);
    },
    onPointerCancel: endSeek,
    onLostPointerCapture: endSeek,
  };

  return (
    <div className={scrollOnTouch ? "seek scrollSeek" : "seek"} {...pointerHandlers}>
      <Slider
        label={t(locale, "seek")}
        value={duration > 0 ? (current * 100) / duration : 0}
        max={100}
        valueText={locale === "ja" ? `${total}のうち${elapsed}` : `${elapsed} of ${total}`}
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
  const label = collapsed ? `${volume} ${control.value}%` : mute;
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
          title={label}
          aria-haspopup={collapsed ? "dialog" : undefined}
          {...(collapsed && panelActivation)}
          onClick={collapsed ? () => setOpen(true) : control.toggle}
        >
          <span className="sr">{label}</span>
          {icon}
        </button>
        {slider}
      </div>
      {open &&
        createPortal(
          <Dialog title={volume} onDismiss={() => setOpen(false)}>
            <div className="vol line">
              <button type="button" className="ib volBtn" title={mute} onClick={control.toggle}>
                <span className="sr">{mute}</span>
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

export function ClearSolos({ onClear }: { onClear: () => void }) {
  const enterPressed = useRef(false);
  const locale = useLocale();
  return (
    <button
      type="button"
      className="chip clearSolos"
      title={t(locale, "clearAllSolos")}
      // 押し続けたEnterで解除後のフォーカス先を操作しないよう、離したときに確定する。
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (!event.repeat) enterPressed.current = true;
      }}
      onBlur={() => {
        enterPressed.current = false;
      }}
      onKeyUp={(event) => {
        if (event.key !== "Enter" || !enterPressed.current) return;
        enterPressed.current = false;
        event.currentTarget.click();
      }}
      onClick={(event) => {
        const button = event.currentTarget;
        if (button === document.activeElement) {
          const scope = button.closest(".mixbar, .rack, .dialogHead, .trackMix");
          scope?.querySelector<HTMLButtonElement>("button:not(.clearSolos):enabled")?.focus();
        }
        onClear();
      }}
    >
      {t(locale, "clearSolos")}
    </button>
  );
}

interface ChannelButtonsProps {
  state: ReturnType<typeof mixState>;
  name: string;
  muted: boolean;
  solo: boolean;
  onMute: () => void;
  onSolo: () => void;
}
export function ChannelButtons({ name, state, muted, solo, onMute, onSolo }: ChannelButtonsProps) {
  const locale = useLocale();
  const descriptionId = useId();
  const description = t(locale, state);
  const m = name + " " + t(locale, "mute");
  const s = name + " " + t(locale, "solo");
  return (
    <>
      <span hidden id={descriptionId}>
        {description}
      </span>
      <button
        type="button"
        className="ms m"
        aria-label={m}
        title={m + " · " + description}
        aria-describedby={descriptionId}
        data-mix={state}
        aria-pressed={muted}
        onClick={onMute}
      >
        M
      </button>
      <button
        type="button"
        className="ms s"
        aria-label={s}
        title={s + " · " + description}
        aria-describedby={descriptionId}
        data-mix={state}
        aria-pressed={solo}
        onClick={onSolo}
      >
        S
      </button>
    </>
  );
}
