import { useLayoutEffect, useMemo, useRef } from "react";
import { readPianoColors } from "@/components/ui/track-color";
import { usePreferences } from "@/hooks/use-preferences";
import type { PlaybackSession } from "@/lib/audio";
import { t } from "@/lib/i18n";
import { midiChannelIndex, type MidiSong } from "@/lib/midi";
import { measureLines, noteWindow } from "@/lib/midi/roll-window";

const width = 880;
const height = 495;
const strike = 416;
const scale = 80;
const horizon = strike / scale;
const unit = width / 52;

function pianoKeys() {
  let white = 0;
  return Array.from({ length: 88 }, (_, i) => {
    const pitch = i + 21;
    const black = [1, 3, 6, 8, 10].includes(pitch % 12);
    const x = (black ? white - 0.3 : white++) * unit;
    return { pitch, black, x, width: black ? 0.6 * unit : unit };
  });
}
const keys = pianoKeys();
const keyOrder = keys.toSorted((a, b) => Number(a.black) - Number(b.black));

interface RollProps {
  song: MidiSong | null;
  player: PlaybackSession;
  muted: ReadonlySet<number>;
  frameRate: number;
  playing: boolean;
  showHud: boolean;
}

export function Visualizer({ song, player, muted, frameRate, playing, showHud }: RollProps) {
  const { color, locale } = usePreferences();
  const canvas = useRef<HTMLCanvasElement>(null);
  const tempo = useRef<HTMLElement>(null);
  const meter = useRef<HTMLSpanElement>(null);
  const notes = useMemo(() => song && noteWindow(song), [song]);
  const beats = useMemo(() => song && measureLines(song), [song]);

  useLayoutEffect(() => {
    const surface = canvas.current!;
    const context = surface.getContext("2d");
    if (!context) return;
    const ctx = context;
    const { tracks } = readPianoColors(surface);
    const first = song?.initialChannels[0];
    const lead =
      first && !first.isDrum ? midiChannelIndex(first.channel, first.port) : first ? 2 : 0;
    const background = ctx.createLinearGradient(0, 0, 0, height);
    background.addColorStop(0, "#0b0e18");
    background.addColorStop(1, "#151a26");
    let lastPosition = -1;

    function paint(now: number) {
      const snapshot = player.getSnapshot();
      // 発音通知はループを含む経過時間、音符と拍線は曲内の位置で引く。
      const elapsed = player.positionAt(now);
      const time =
        elapsed !== null && snapshot.durationSeconds
          ? elapsed % snapshot.durationSeconds
          : snapshot.currentTime;
      const lit = elapsed === null ? null : player.soundingKeysAt(elapsed);
      lastPosition = time;
      if (showHud && beats && tempo.current && meter.current) {
        const { bpm, numerator, denominator } = beats.info(time);
        const speed = String(Math.round(bpm));
        const signature = numerator + "/" + denominator;
        if (tempo.current.textContent !== speed) tempo.current.textContent = speed;
        if (meter.current.textContent !== signature) meter.current.textContent = signature;
      }

      ctx.fillStyle = background;
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = "#8293b8";
      ctx.lineWidth = 1;
      for (let i = 0; i <= 52; i++) {
        ctx.globalAlpha = i % 7 === 2 ? 0.23 : 0.065;
        ctx.beginPath();
        ctx.moveTo(i * unit, 0);
        ctx.lineTo(i * unit, strike);
        ctx.stroke();
      }
      ctx.strokeStyle = "#95a3c3";
      beats?.visit(time, time + horizon, 1 / scale, (at, bar) => {
        const y = strike - (at - time) * scale;
        ctx.globalAlpha = bar ? 0.28 : 0.12;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      });

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, width, strike);
      ctx.clip();
      notes?.(time, time + horizon, (n) => {
        const key = keys[n.pitch - 21];
        if (!key) return;
        const address = midiChannelIndex(n.channel, n.port);
        const silent = muted.has(address);
        const bottom = strike - (n.startTime - time) * scale;
        const length = Math.max(7, n.duration * scale);
        ctx.fillStyle = tracks[(n.isDrum ? 2 : address) % tracks.length];
        ctx.globalAlpha = silent ? 0.14 : key.black ? 0.85 : 1;
        ctx.beginPath();
        ctx.roundRect(key.x + 1.15, bottom - length, key.width - 2.3, length - 2, 2.8);
        ctx.fill();
        if (!silent) {
          ctx.fillStyle = "white";
          ctx.globalAlpha = 0.38;
          ctx.fillRect(key.x + 2.6, bottom - 4, key.width - 5, 1);
        }
      });
      ctx.restore();
      ctx.globalAlpha = 0.6;
      ctx.fillStyle = tracks[lead % tracks.length];
      ctx.fillRect(0, strike - 1, width, 2);
      ctx.globalAlpha = 1;
      ctx.lineWidth = 0.9;
      ctx.strokeStyle = "#101420";
      for (const key of keyOrder) {
        const code = lit?.[key.pitch] ?? 0;
        const address = Math.abs(code) - 1;
        const sounding = code !== 0 && !muted.has(address);
        ctx.fillStyle = sounding
          ? tracks[(code < 0 ? 2 : address) % tracks.length]
          : key.black
            ? "#131722"
            : "#dfe5f1";
        ctx.beginPath();
        ctx.roundRect(
          key.x,
          strike + 1,
          key.width,
          key.black ? 78 * 0.62 : 78,
          key.black ? 0.7 : 1,
        );
        ctx.fill();
        ctx.stroke();
      }
    }

    function resize() {
      const bounds = surface.getBoundingClientRect();
      const ratio = Math.min(devicePixelRatio, 2);
      const w = Math.round(bounds.width * ratio),
        h = Math.round(bounds.height * ratio);
      if (!w || !h) return;
      if (w === surface.width && h === surface.height && lastPosition >= 0) return;
      if (w !== surface.width) surface.width = w;
      if (h !== surface.height) surface.height = h;
      ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
      paint(performance.now());
    }

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(surface);
    window.addEventListener("resize", resize);
    const unsubscribe = player.subscribe(() => {
      const status = player.getSnapshot();
      if (!status.playing && status.currentTime !== lastPosition) paint(performance.now());
    });
    let frame = 0;
    const interval = 1000 / frameRate;
    let next = performance.now() + interval;
    function animate(now: number) {
      if (now + 0.5 >= next) {
        paint(now);
        next = now - next < interval ? next + interval : now + interval;
      }
      frame = requestAnimationFrame(animate);
    }
    if (playing) frame = requestAnimationFrame(animate);
    return () => {
      cancelAnimationFrame(frame);
      unsubscribe();
      observer.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, [player, playing, frameRate, color, notes, beats, muted, showHud, song]);

  return (
    <>
      <canvas ref={canvas} className="stageArt" aria-label={t(locale, "visualizer")} />
      {song && showHud && (
        <div className="hud">
          <b ref={tempo} /> BPM <i /> <span ref={meter} />
        </div>
      )}
    </>
  );
}
