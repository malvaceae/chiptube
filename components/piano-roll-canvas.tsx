"use client";

import { useEffect, useMemo, useRef, type MouseEvent } from "react";
import { GM_DRUM_CHANNEL, type MidiNote, type MidiSong } from "@/lib/midi";
import { getTrackColor } from "@/lib/format";

interface PianoRollCanvasProps {
  song: MidiSong | null;
  currentTime: number;
  mutedChannels: ReadonlySet<number>;
  onSeek?: (seconds: number) => void;
}

const WINDOW_SECONDS = 8;
const PLAYHEAD_RATIO = 0.25;

export function PianoRollCanvas({
  song,
  currentTime,
  mutedChannels,
  onSeek,
}: PianoRollCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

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
    const height = Math.max(160, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
      canvas.width = width * dpr;
      canvas.height = height * dpr;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Canvas背景とピッチグリッド
    ctx.fillStyle = "#0B0D12";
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
        ctx.fillStyle = "rgba(19, 22, 32, 0.7)";
        ctx.fillRect(0, y, width, rowHeight);
      }

      if (noteInOctave === 0) {
        ctx.strokeStyle = "rgba(38, 44, 61, 0.75)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, y + rowHeight);
        ctx.lineTo(width, y + rowHeight);
        ctx.stroke();
      }
    }

    const windowStart = currentTime - WINDOW_SECONDS * PLAYHEAD_RATIO;
    const windowEnd = windowStart + WINDOW_SECONDS;
    const pxPerSec = width / WINDOW_SECONDS;

    // 2. 1秒ごとの縦グリッド
    const firstSec = Math.max(0, Math.floor(windowStart));
    ctx.strokeStyle = "rgba(38, 44, 61, 0.45)";
    ctx.lineWidth = 1;
    for (let s = firstSec; s <= Math.ceil(windowEnd); s++) {
      const x = (s - windowStart) * pxPerSec;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    // 3. ノート描画
    const noteHeight = Math.max(2, rowHeight - 1);
    for (const note of allNotes) {
      const noteEnd = note.startTime + Math.max(0.03, note.duration);
      if (noteEnd < windowStart || note.startTime > windowEnd) continue;

      const x = (note.startTime - windowStart) * pxPerSec;
      const w = Math.max(3, (noteEnd - note.startTime) * pxPerSec);
      const y = height - (note.pitch - minPitch + 1) * rowHeight + 0.5;
      const isMuted = mutedChannels.has(note.channel);
      const isActive = !isMuted && currentTime >= note.startTime && currentTime <= noteEnd;
      const colorIndex = note.channel === GM_DRUM_CHANNEL ? 2 : note.channel % 8;

      ctx.fillStyle = getTrackColor(colorIndex);
      ctx.globalAlpha = isMuted ? 0.16 : isActive ? 1.0 : 0.72;
      ctx.fillRect(x, y, w, noteHeight);

      if (isActive) {
        ctx.strokeStyle = "#F1F5F9";
        ctx.lineWidth = 1;
        ctx.strokeRect(x, y, w, noteHeight);
      }
    }
    ctx.globalAlpha = 1;

    // 4. プレイヘッド
    const playheadX = width * PLAYHEAD_RATIO;
    ctx.strokeStyle = "#22D3EE";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(playheadX, 0);
    ctx.lineTo(playheadX, height);
    ctx.stroke();
  }, [allNotes, currentTime, maxPitch, minPitch, mutedChannels]);

  const handleClick = (e: MouseEvent<HTMLCanvasElement>) => {
    if (!song || !onSeek || song.durationSeconds <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    const windowStart = currentTime - WINDOW_SECONDS * PLAYHEAD_RATIO;
    const clickedTime = Math.max(
      0,
      Math.min(song.durationSeconds, windowStart + ratio * WINDOW_SECONDS),
    );
    onSeek(clickedTime);
  };

  return (
    <div className="relative h-64 w-full overflow-hidden rounded-control border border-border bg-canvas sm:h-72">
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
