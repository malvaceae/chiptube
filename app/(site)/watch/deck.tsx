import { useLayoutEffect, useRef, useState, type MouseEventHandler } from "react";
import { PlayButton, SeekBar, VolumeControl } from "@/components/playback/controls";
import { Icon } from "@/components/ui/icon";
import { panelActivation } from "@/components/ui/panel-activation";
import { useLocale } from "@/hooks/use-preferences";
import { useMiniPlayer, type LastTune } from "@/hooks/use-mini-player";
import { usePlaybackStatus } from "@/hooks/use-playback";
import type { PlaybackSession } from "@/lib/audio";
import { formatSeconds } from "@/lib/format";
import { framePanelPosition } from "@/lib/frame-panel";
import { t } from "@/lib/i18n";

const rates = [1, 1.25, 1.5, 0.5, 0.75];
export type DeckSettings = Pick<LastTune, "frameRate" | "loop" | "rate">;
interface DeckProps {
  player: PlaybackSession;
  duration: number;
  settings: DeckSettings;
  setSettings: (settings: DeckSettings) => void;
  full: boolean;
  toggleFull: () => void;
  onToggle: MouseEventHandler<HTMLButtonElement>;
  wake: () => void;
}

export function Deck({
  player,
  duration,
  settings,
  setSettings,
  full,
  toggleFull,
  onToggle,
  wake,
}: DeckProps) {
  const locale = useLocale();
  const status = usePlaybackStatus(player);
  const { volume } = useMiniPlayer();
  const { frameRate, loop, rate } = settings;
  const [panelOpen, setPanelOpen] = useState(false);
  const gear = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLFieldSetElement>(null);
  const expand = t(locale, full ? "exitFullscreen" : "fullscreen");
  const fpsLabel = t(locale, "frameOptions");
  const speed = `${t(locale, "speed")} ${rate}${locale === "ja" ? "倍" : "×"}`;
  const total = status.durationSeconds || duration;
  const durationText = formatSeconds(total);
  // 分が3桁以上になる曲は、再生中に行が折り返さないよう全長と同じ桁数を確保する。
  const elapsedWidth = durationText.length > 5 ? durationText.length + "ch" : undefined;

  useLayoutEffect(() => {
    if (!panelOpen) return;
    const settings = panel.current!;
    const button = gear.current!;
    function align() {
      const style = getComputedStyle(settings);
      const { left, top } = framePanelPosition(
        button.getBoundingClientRect(),
        settings.getBoundingClientRect(),
        {
          width: document.documentElement.clientWidth,
          height: window.innerHeight,
          safeLeft: parseFloat(style.getPropertyValue("--site-left")),
          safeRight: parseFloat(style.getPropertyValue("--site-right")),
          safeBottom: parseFloat(style.getPropertyValue("--safe-bottom")),
        },
      );
      settings.style.left = left + "px";
      settings.style.top = top + "px";
    }
    align();
    settings
      .querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
      ?.focus({ preventScroll: true });
    const resize = new ResizeObserver(align);
    resize.observe(settings);
    resize.observe(button);
    resize.observe(settings.parentElement!);
    window.addEventListener("resize", align);
    window.addEventListener("scroll", align, { capture: true, passive: true });
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", align);
      window.removeEventListener("scroll", align, true);
    };
  }, [panelOpen]);

  function closeRates() {
    panel.current?.hidePopover();
    gear.current?.focus({ preventScroll: true });
  }

  return (
    <div className="deck">
      <SeekBar
        current={status.currentTime}
        duration={total}
        disabled={!status.ready || !total}
        scrollOnTouch
        onSeek={(seconds) => player.seek(seconds)}
      />
      <div className="line">
        <div className="line">
          <PlayButton
            status={status}
            className="ib transport"
            size={21}
            disabled={!status.ready && !status.starting}
            onClick={onToggle}
          />
          <VolumeControl control={volume} />
          <span className="mono clock">
            <span style={{ minWidth: elapsedWidth }}>{formatSeconds(status.currentTime)}</span>
            <span className="dim"> / {durationText}</span>
          </span>
        </div>
        <div className="line">
          <button
            type="button"
            className="ib"
            aria-label={t(locale, "loop")}
            title={t(locale, "loop")}
            aria-pressed={loop}
            onClick={() => setSettings({ ...settings, loop: !loop })}
          >
            <Icon name="loop" />
          </button>
          <button
            type="button"
            className="speed"
            aria-label={speed}
            onClick={() => {
              const next = rates[(rates.indexOf(rate) + 1) % rates.length];
              setSettings({ ...settings, rate: next });
            }}
          >
            <span aria-hidden="true" title={t(locale, "speed")}>
              {rate}×
            </span>
          </button>
          <button
            type="button"
            className="ib frameBtn"
            ref={gear}
            popoverTarget="ratePanel"
            {...panelActivation}
            onClick={(event) => {
              // toggle通知は初回描画より遅れるため、開閉した操作の中で配置を確定する。
              event.preventDefault();
              const settings = panel.current!;
              settings.togglePopover({ source: event.currentTarget });
              setPanelOpen(settings.matches(":popover-open"));
            }}
            aria-expanded={panelOpen}
            aria-controls="ratePanel"
            aria-label={fpsLabel}
            title={fpsLabel}
          >
            <Icon name="gear" size={19} />
          </button>
          <button
            type="button"
            className="ib expBtn"
            aria-label={expand}
            title={expand}
            onClick={toggleFull}
          >
            <Icon name="expand" />
          </button>
        </div>
      </div>
      {/* Chromiumではパネルをコンテナの兄弟にすると、マウスで開いたときに操作行の寸法が0になる。 */}
      <fieldset
        ref={panel}
        popover="auto"
        id="ratePanel"
        aria-label={fpsLabel}
        onToggle={(event) => {
          setPanelOpen(event.currentTarget.matches(":popover-open"));
          wake();
        }}
      >
        <strong>{t(locale, "frameLimit")}</strong>
        <div className="line">
          {[24, 30, 60].map((fps) => (
            <button
              key={fps}
              type="button"
              className="chip"
              title={fps + " fps"}
              aria-label={fps + " fps"}
              aria-pressed={fps === frameRate}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                closeRates();
              }}
              onClick={() => {
                setSettings({ ...settings, frameRate: fps });
                closeRates();
              }}
            >
              {fps} fps
            </button>
          ))}
        </div>
        <small>{t(locale, "frameHint")}</small>
      </fieldset>
    </div>
  );
}
