"use client";

import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useResolvedTheme } from "@/components/use-preferences";
import { getTrackColor } from "@/lib/format";
import { GM_DRUM_CHANNEL, type MidiNote, type MidiSong } from "@/lib/midi";

interface PianoRollCanvasProps {
  song: MidiSong | null;
  currentTime: number;
  mutedChannels: ReadonlySet<number>;
  onSeek?: (seconds: number) => void;
  className?: string;
}

const WINDOW_SECONDS = 8;
const PLAYHEAD_RATIO = 0.24;
const KEY_STRIP_WIDTH = 28;

export function PianoRollCanvas({
  song,
  currentTime,
  mutedChannels,
  onSeek,
  className = "aspect-video w-full",
}: PianoRollCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const resolvedTheme = useResolvedTheme();
  const [sizeTick, setSizeTick] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setSizeTick((n) => n + 1));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  const { allNotes, minPitch, maxPitch } = useMemo(() => {
    if (!song) return { allNotes: [] as MidiNote[], minPitch: 48, maxPitch: 84 };
    const flat: MidiNote[] = [];
    let lo = 127;
    let hi = 0;
    for (const track of song.tracks) {
      for (const note of track.notes) {
        flat.push(note);
        if (note.pitch < lo) lo = note.pitch;
        if (note.pitch > hi) hi = note.pitch;
      }
    }
    if (flat.length === 0) return { allNotes: flat, minPitch: 48, maxPitch: 84 };
    return {
      allNotes: flat,
      minPitch: Math.max(0, lo - 3),
      maxPitch: Math.min(127, Math.max(lo + 16, hi + 3)),
    };
  }, [song]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const width = Math.max(300, Math.floor(rect.width));
    const height = Math.max(180, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
      canvas.width = width * dpr;
      canvas.height = height * dpr;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = resolvedTheme === "light";
    const bgCanvas = isLight ? "#F5F5F0" : "#0B0D12";
    const blackRowFill = isLight ? "rgba(226, 226, 218, 0.55)" : "rgba(19, 22, 32, 0.72)";
    const octaveLine = isLight ? "rgba(180, 180, 170, 0.85)" : "rgba(38, 44, 61, 0.78)";
    const gridLine = isLight ? "rgba(200, 200, 190, 0.55)" : "rgba(38, 44, 61, 0.45)";
    const keyWhite = isLight ? "#FFFFFF" : "#181D2B";
    const keyBlack = isLight ? "#D8D8CE" : "#0E1119";
    const keyText = isLight ? "#52525B" : "#94A3B8";
    const activeStroke = isLight ? "#18181B" : "#F1F5F9";
    const playheadColor = isLight ? "#0891B2" : "#22D3EE";

    const rollWidth = Math.max(120, width - KEY_STRIP_WIDTH);

    // 1. 背景とピッチグリッド
    ctx.fillStyle = bgCanvas;
    ctx.fillRect(0, 0, width, height);

    const pitchSpan = Math.max(1, maxPitch - minPitch + 1);
    const rowHeight = height / pitchSpan;

    for (let p = minPitch; p <= maxPitch; p++) {
      const y = height - (p - minPitch + 1) * rowHeight;
      const noteInOctave = p % 12;
      const isBlackKey =
        noteInOctave === 1 ||
        noteInOctave === 3 ||
        noteInOctave === 6 ||
        noteInOctave === 8 ||
        noteInOctave === 10;

      if (isBlackKey) {
        ctx.fillStyle = blackRowFill;
        ctx.fillRect(KEY_STRIP_WIDTH, y, rollWidth, rowHeight);
      }

      if (noteInOctave === 0) {
        ctx.strokeStyle = octaveLine;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(KEY_STRIP_WIDTH, y + rowHeight);
        ctx.lineTo(width, y + rowHeight);
        ctx.stroke();
      }
    }

    const windowStart = currentTime - WINDOW_SECONDS * PLAYHEAD_RATIO;
    const windowEnd = windowStart + WINDOW_SECONDS;
    const pxPerSec = rollWidth / WINDOW_SECONDS;

    // 2. 1秒ごとの縦グリッド
    const firstSec = Math.max(0, Math.floor(windowStart));
    ctx.strokeStyle = gridLine;
    ctx.lineWidth = 1;
    for (let s = firstSec; s <= Math.ceil(windowEnd); s++) {
      const x = KEY_STRIP_WIDTH + (s - windowStart) * pxPerSec;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    // 3. ノート描画 ＋ 発音中ピッチ記録 (左端ミニ鍵盤のリアルタイム発光用)
    const activePitchColors = new Map<number, string>();
    const noteHeight = Math.max(2, rowHeight - 1);

    ctx.save();
    ctx.beginPath();
    ctx.rect(KEY_STRIP_WIDTH, 0, rollWidth, height);
    ctx.clip();

    for (const note of allNotes) {
      const noteEnd = note.startTime + Math.max(0.03, note.duration);
      if (noteEnd < windowStart || note.startTime > windowEnd) continue;

      const x = KEY_STRIP_WIDTH + (note.startTime - windowStart) * pxPerSec;
      const w = Math.max(3, (noteEnd - note.startTime) * pxPerSec);
      const y = height - (note.pitch - minPitch + 1) * rowHeight + 0.5;
      const isMuted = mutedChannels.has(note.channel);
      const isActive = !isMuted && currentTime >= note.startTime && currentTime <= noteEnd;
      const colorIndex = note.channel === GM_DRUM_CHANNEL ? 2 : note.channel % 8;
      const color = getTrackColor(colorIndex);

      if (isActive) {
        activePitchColors.set(note.pitch, color);
      }

      ctx.fillStyle = color;
      ctx.globalAlpha = isMuted ? 0.16 : isActive ? 1.0 : 0.76;
      ctx.fillRect(x, y, w, noteHeight);

      if (isActive) {
        ctx.strokeStyle = activeStroke;
        ctx.lineWidth = 1;
        ctx.strokeRect(x, y, w, noteHeight);
      }
    }
    ctx.restore();
    ctx.globalAlpha = 1;

    // 4. プレイヘッド
    const playheadX = KEY_STRIP_WIDTH + rollWidth * PLAYHEAD_RATIO;
    ctx.strokeStyle = playheadColor;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(playheadX, 0);
    ctx.lineTo(playheadX, height);
    ctx.stroke();

    // 5. 左端ミニ鍵盤ストリップ
    ctx.fillStyle = bgCanvas;
    ctx.fillRect(0, 0, KEY_STRIP_WIDTH, height);

    ctx.font = "9px ui-monospace, monospace";
    ctx.textBaseline = "middle";

    for (let p = minPitch; p <= maxPitch; p++) {
      const y = height - (p - minPitch + 1) * rowHeight;
      const noteInOctave = p % 12;
      const isBlackKey =
        noteInOctave === 1 ||
        noteInOctave === 3 ||
        noteInOctave === 6 ||
        noteInOctave === 8 ||
        noteInOctave === 10;
      const litColor = activePitchColors.get(p);

      ctx.fillStyle = litColor ?? (isBlackKey ? keyBlack : keyWhite);
      ctx.fillRect(0, y, KEY_STRIP_WIDTH - 1, Math.max(1, rowHeight - 0.5));

      if (noteInOctave === 0 && rowHeight >= 6) {
        ctx.fillStyle = litColor ? "#0B0D12" : keyText;
        ctx.fillText(`C${Math.floor(p / 12) - 1}`, 3, y + rowHeight / 2);
      }
    }

    ctx.strokeStyle = octaveLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(KEY_STRIP_WIDTH - 0.5, 0);
    ctx.lineTo(KEY_STRIP_WIDTH - 0.5, height);
    ctx.stroke();
  }, [allNotes, currentTime, maxPitch, minPitch, mutedChannels, resolvedTheme, sizeTick]);

  const handleClick = (e: MouseEvent<HTMLCanvasElement>) => {
    if (!song || !onSeek || song.durationSeconds <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const localX = e.clientX - rect.left - KEY_STRIP_WIDTH;
    const rollWidth = Math.max(1, rect.width - KEY_STRIP_WIDTH);
    if (localX < 0) return;
    const ratio = localX / rollWidth;
    const windowStart = currentTime - WINDOW_SECONDS * PLAYHEAD_RATIO;
    const clickedTime = Math.max(
      0,
      Math.min(song.durationSeconds, windowStart + ratio * WINDOW_SECONDS),
    );
    onSeek(clickedTime);
  };

  return (
    <div className={`relative overflow-hidden bg-canvas ${className}`}>
      <canvas
        ref={canvasRef}
        onClick={handleClick}
        aria-label="MIDI piano roll visualizer"
        className="block h-full w-full cursor-pointer"
      />
      {!song && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center font-mono text-xs text-text-muted">
          LOADING MIDI &amp; SOUNDFONT...
        </div>
      )}
    </div>
  );
}
