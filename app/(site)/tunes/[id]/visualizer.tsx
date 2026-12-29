import { useLayoutEffect, useMemo, useRef } from "react";
import { usePreferences } from "@/hooks/use-preferences";
import { readPianoColors } from "@/components/ui/track-color";
import type { PlaybackSession } from "@/lib/audio";
import { t } from "@/lib/i18n";
import { midiChannelIndex, type MidiSong } from "@/lib/midi";
import { measureLines, noteWindow } from "@/lib/midi/roll-window";

const width = 880,
  height = 495,
  rollHeight = 416,
  keyWidth = width / 52;
const keys = Array.from({ length: 88 }, (_, i) => i + 21);
let white = 0;
const keyboard = keys.map((pitch) => {
  const black = [1, 3, 6, 8, 10].includes(pitch % 12);
  const x = (black ? white - 0.3 : white++) * keyWidth;
  return { pitch, x, black, w: black ? 0.6 * keyWidth : keyWidth, h: black ? 48.4 : 78 };
});
const ordered = keyboard.toSorted((a, b) => Number(a.black) - Number(b.black));
const secondsAhead = 3.2;
const scale = rollHeight / secondsAhead;

interface VisualizerProps {
  song: MidiSong | null;
  player: PlaybackSession;
  mutedChannels: ReadonlySet<number>;
  playing: boolean;
  frameRate: number;
  position: number;
}

export function Visualizer({
  song,
  player,
  mutedChannels,
  playing,
  frameRate,
  position,
}: VisualizerProps) {
  const { locale, color } = usePreferences();
  const canvas = useRef<HTMLCanvasElement>(null);
  const notes = useMemo(() => song && noteWindow(song), [song]);
  const lines = useMemo(() => song && measureLines(song), [song]);
  const bpm = useRef<HTMLElement>(null);
  const meter = useRef<HTMLSpanElement>(null);
  const repaint = useRef<((time: number) => void) | null>(null);
  useLayoutEffect(() => {
    const element = canvas.current!;
    const ctx = element.getContext("2d");
    if (!ctx) return;
    const colors = readPianoColors(element);
    const fill = ctx.createLinearGradient(0, 0, 0, height);
    fill.addColorStop(0, "#0b0e18");
    fill.addColorStop(1, "#151a26");
    function draw(time: number, lit: Int16Array | null = null) {
      if (!ctx) return;
      if (lines && bpm.current && meter.current) {
        const info = lines.info(time);
        const tempo = String(Math.round(info.bpm));
        const signature = info.numerator + "/" + info.denominator;
        if (bpm.current.textContent !== tempo) bpm.current.textContent = tempo;
        if (meter.current.textContent !== signature) meter.current.textContent = signature;
      }
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = "#8293b8";
      ctx.lineWidth = 1;
      for (let k = 0; k <= 52; k++) {
        ctx.globalAlpha = k % 7 === 2 ? 0.23 : 0.065;
        ctx.beginPath();
        ctx.moveTo(k * keyWidth, 0);
        ctx.lineTo(k * keyWidth, rollHeight);
        ctx.stroke();
      }
      ctx.strokeStyle = "#95a3c3";
      lines?.visit(time, time + secondsAhead, 1 / scale, (at, bar) => {
        const y = rollHeight - (at - time) * scale;
        ctx.globalAlpha = bar ? 0.28 : 0.12;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      });
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, width, rollHeight);
      ctx.clip();
      notes?.(time, time + secondsAhead, (n) => {
        const key = keyboard[n.pitch - 21];
        if (!key) return;
        const channel = midiChannelIndex(n.channel, n.port);
        const muted = mutedChannels.has(channel);
        const ink = colors.tracks[(n.isDrum ? 2 : channel) % colors.tracks.length];
        const y = rollHeight - (n.startTime - time) * scale;
        const length = Math.max(n.duration * scale, 7);
        ctx.fillStyle = ink;
        ctx.globalAlpha = muted ? 0.14 : key.black ? 0.85 : 1;
        ctx.beginPath();
        ctx.roundRect(key.x + 1.15, y - length, key.w - 2.3, length - 2, 2.8);
        ctx.fill();
        if (!muted) {
          ctx.fillStyle = "white";
          ctx.globalAlpha = 0.38;
          ctx.fillRect(key.x + 2.6, y - 4, key.w - 5, 1);
        }
      });
      ctx.restore();
      ctx.fillStyle = colors.tracks[0];
      ctx.globalAlpha = 0.6;
      ctx.fillRect(0, rollHeight - 1, width, 2);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "#101420";
      ctx.lineWidth = 0.9;
      for (const key of ordered) {
        const code = lit?.[key.pitch] ?? 0;
        const channel = Math.abs(code) - 1;
        ctx.fillStyle =
          code && !mutedChannels.has(channel)
            ? colors.tracks[(code < 0 ? 2 : channel) % colors.tracks.length]
            : key.black
              ? "#131722"
              : "#dfe5f1";
        ctx.beginPath();
        ctx.roundRect(key.x, 417, key.w, key.h, key.black ? 0.7 : 1);
        ctx.fill();
        ctx.stroke();
      }
    }
    function paint(now: number) {
      const snapshot = player.getSnapshot();
      // ループを解除した周も音声時計にはそれまでの周回数が含まれる。
      const position = playing ? player.positionAt(now) : null;
      if (position === null || !snapshot.durationSeconds) draw(snapshot.currentTime);
      else draw(position % snapshot.durationSeconds, player.soundingKeysAt(position));
    }
    function resize() {
      const rect = element.getBoundingClientRect(),
        ratio = Math.min(2, devicePixelRatio);
      const w = Math.round(rect.width * ratio),
        h = Math.round(rect.height * ratio);
      if (!w || !h || !ctx) return;
      if (element.width !== w) element.width = w;
      if (element.height !== h) element.height = h;
      ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
      paint(performance.now());
    }
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    window.addEventListener("resize", resize);
    resize();
    repaint.current = draw;
    let frame = 0,
      next = 0;
    const interval = 1000 / frameRate;
    function animate(now: number) {
      if (now >= next) {
        paint(now);
        next = now - next > interval ? now + interval : next + interval;
      }
      frame = requestAnimationFrame(animate);
    }
    if (playing) frame = requestAnimationFrame(animate);
    return () => {
      repaint.current = null;
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, [color, frameRate, lines, mutedChannels, notes, player, playing]);
  useLayoutEffect(() => {
    if (!playing) repaint.current?.(position);
  }, [playing, position]);
  return (
    <>
      <canvas className="stageArt" ref={canvas} aria-label={t(locale, "visualizer")} />
      {lines && (
        <div className="hud">
          <b ref={bpm} /> BPM <i /> <span ref={meter} />
        </div>
      )}
    </>
  );
}
