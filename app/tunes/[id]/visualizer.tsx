"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useResolvedTheme } from "@/components/shell/preferences";
import { readPianoColors } from "@/components/ui/track-color";
import type { PlaybackSession } from "@/lib/audio";
import { t } from "@/lib/i18n";
import { midiChannelIndex, type MidiNote, type MidiSong } from "@/lib/midi";

interface PianoRollCanvasProps {
  song: MidiSong | null;
  currentTime: number;
  mutedChannels: ReadonlySet<number>;
  player: PlaybackSession;
  playing: boolean;
  loop: boolean;
  frameRate: number;
}

const LOOKAHEAD_SECONDS = 3.2;
const FIRST_MIDI_KEY = 21; // A0
const LAST_MIDI_KEY = 108; // C8
const WHITE_KEY_COUNT = 52;

interface KeyLayout {
  pitch: number;
  isBlack: boolean;
  /** 白鍵単位での左端位置 (0..52) */
  whitePos: number;
}

const PIANO_KEYS: readonly KeyLayout[] = (() => {
  const list: KeyLayout[] = [];
  let whiteIndex = 0;
  for (let pitch = FIRST_MIDI_KEY; pitch <= LAST_MIDI_KEY; pitch++) {
    const n = pitch % 12;
    const isBlack = n === 1 || n === 3 || n === 6 || n === 8 || n === 10;
    if (isBlack) {
      // 黒鍵は直前の白鍵と次の白鍵の境界に配置する
      list.push({ pitch, isBlack: true, whitePos: whiteIndex - 0.32 });
    } else {
      list.push({ pitch, isBlack: false, whitePos: whiteIndex });
      whiteIndex += 1;
    }
  }
  return list;
})();

const WHITE_KEYS = PIANO_KEYS.filter((k) => !k.isBlack);
const BLACK_KEYS = PIANO_KEYS.filter((k) => k.isBlack);
const KEY_BY_PITCH = new Map<number, KeyLayout>(PIANO_KEYS.map((k) => [k.pitch, k]));
const OCTAVE_GUIDE_POSITIONS = WHITE_KEYS.filter(
  (k) => k.pitch % 12 === 0 || k.pitch % 12 === 5,
).map((k) => k.whitePos);

export function PianoRollCanvas({
  song,
  currentTime: position,
  mutedChannels,
  player,
  playing,
  frameRate,
  loop,
}: PianoRollCanvasProps) {
  const [frameTime, setFrameTime] = useState(0);
  useEffect(() => {
    if (!playing) return;
    let frame: number;
    let next = 0;
    const interval = 1000 / frameRate;
    const paint = (time: number) => {
      if (time >= next) {
        const status = player.getSnapshot();
        const seconds = player.positionAt(time) ?? status.currentTime;
        const duration = status.durationSeconds;
        setFrameTime(loop && duration > 0 ? seconds % duration : Math.min(seconds, duration));
        next = time - next > interval ? time + interval : next + interval;
      }
      frame = requestAnimationFrame(paint);
    };
    frame = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(frame);
  }, [player, playing, frameRate, loop]);
  const currentTime = playing ? frameTime : position;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const locale = useLocale();
  const resolvedTheme = useResolvedTheme();
  const palette = useRef<ReturnType<typeof readPianoColors> | null>(null);

  useEffect(() => {
    if (canvasRef.current) palette.current = readPianoColors(canvasRef.current);
  }, [resolvedTheme]);

  const [sizeTick, setSizeTick] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setSizeTick((n) => n + 1));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  const allNotes = useMemo<MidiNote[]>(() => {
    if (!song) return [];
    const flat: MidiNote[] = [];
    for (const track of song.tracks) {
      for (const note of track.notes) {
        flat.push(note);
      }
    }
    return flat;
  }, [song]);

  // 現在時刻におけるテンポと拍子を解決する (鍵盤左上の BPM / BEAT 表示用)
  const hudInfo = useMemo(() => {
    if (!song) return null;
    let bpm = song.tempos[0]?.bpm ?? 120;
    for (const tempo of song.tempos) {
      if (tempo.time <= currentTime) bpm = tempo.bpm;
      else break;
    }
    let num = song.timeSignatures[0]?.numerator ?? 4;
    let den = song.timeSignatures[0]?.denominator ?? 4;
    for (const ts of song.timeSignatures) {
      if (ts.time <= currentTime) {
        num = ts.numerator;
        den = ts.denominator;
      } else {
        break;
      }
    }
    return { bpm: Math.round(bpm), beat: `${num}/${den}` };
  }, [currentTime, song]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const width = Math.max(320, Math.floor(rect.width));
    const height = Math.max(180, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
      canvas.width = width * dpr;
      canvas.height = height * dpr;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const colors = palette.current;
    if (!colors) return;

    const whiteKeyW = width / WHITE_KEY_COUNT;
    const keyboardH = height * 0.157;
    const blackKeyW = whiteKeyW * 0.64;
    const blackKeyH = keyboardH * 0.63;
    const rollH = height - keyboardH;
    const pxPerSec = rollH / LOOKAHEAD_SECONDS;

    // 1. 背景
    ctx.fillStyle = colors.background;
    ctx.fillRect(0, 0, width, height);

    // 2. 縦のオクターブ / C-F 境界ガイド線
    ctx.strokeStyle = colors.line;
    ctx.lineWidth = 1;
    for (const pos of OCTAVE_GUIDE_POSITIONS) {
      const x = Math.round(pos * whiteKeyW) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, rollH);
      ctx.stroke();
    }

    // 3. 上から下へ流れる拍ガイド線
    const secPerBeat = hudInfo ? 60 / Math.max(40, hudInfo.bpm) : 0.5;
    const firstBeat = Math.floor(currentTime / secPerBeat);
    const lastBeat = Math.ceil((currentTime + LOOKAHEAD_SECONDS) / secPerBeat);
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = 1;
    for (let b = firstBeat; b <= lastBeat; b++) {
      const beatTime = b * secPerBeat;
      const y = rollH - (beatTime - currentTime) * pxPerSec;
      if (y < 0 || y > rollH) continue;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(width, Math.round(y) + 0.5);
      ctx.stroke();
    }

    // 4. 縦落ちノート描画 ＋ 現在発音中ピッチの記録
    ctx.globalAlpha = 1;
    const activeKeyColors = new Map<number, string>();
    const windowEnd = currentTime + LOOKAHEAD_SECONDS;

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, rollH);
    ctx.clip();

    for (const note of allNotes) {
      const noteEnd = note.startTime + Math.max(0.05, note.duration);
      if (noteEnd < currentTime || note.startTime > windowEnd) continue;

      const key = KEY_BY_PITCH.get(note.pitch);
      if (!key) continue;

      const isMuted = mutedChannels.has(midiChannelIndex(note.channel, note.port));
      const isDrum = note.isDrum;
      const color = colors.tracks[isDrum ? 2 : note.channel % colors.tracks.length];
      const isActive = !isMuted && currentTime >= note.startTime && currentTime <= noteEnd;

      if (isActive && !isDrum) {
        activeKeyColors.set(note.pitch, color);
      }

      const x = key.whitePos * whiteKeyW + 0.5;
      const w = Math.max(2, (key.isBlack ? blackKeyW : whiteKeyW) - 1);
      const yBottom = rollH - (note.startTime - currentTime) * pxPerSec;
      const yTop = rollH - (noteEnd - currentTime) * pxPerSec;
      const rectH = Math.max(isDrum ? 5 : 4, yBottom - yTop);
      const drawY = yBottom - rectH;

      ctx.fillStyle = color;
      ctx.globalAlpha = isMuted ? 0.14 : isActive ? 1.0 : key.isBlack ? 0.88 : 0.82;
      ctx.beginPath();
      ctx.roundRect(x, drawY, w, rectH, 2);
      ctx.fill();
    }
    ctx.restore();
    ctx.globalAlpha = 1;

    // 5. 鍵盤上端のアクセント境界線
    ctx.fillStyle = colors.line;
    ctx.fillRect(0, rollH - 1, width, 1.5);

    // 6. 88鍵盤: 白鍵 → 黒鍵の順に描画
    for (const key of WHITE_KEYS) {
      const x = key.whitePos * whiteKeyW;
      const litColor = activeKeyColors.get(key.pitch);
      ctx.fillStyle = litColor ?? colors.whiteKey;
      ctx.fillRect(x, rollH, whiteKeyW, keyboardH);
      ctx.strokeStyle = colors.keyEdge;
      ctx.lineWidth = 0.8;
      ctx.strokeRect(x, rollH, whiteKeyW, keyboardH);
    }

    for (const key of BLACK_KEYS) {
      const x = key.whitePos * whiteKeyW;
      const litColor = activeKeyColors.get(key.pitch);
      ctx.fillStyle = litColor ?? colors.blackKey;
      ctx.fillRect(x, rollH, blackKeyW, blackKeyH);
      ctx.strokeStyle = colors.line;
      ctx.lineWidth = 0.8;
      ctx.strokeRect(x, rollH, blackKeyW, blackKeyH);
    }
  }, [allNotes, currentTime, hudInfo, mutedChannels, resolvedTheme, sizeTick]);

  return (
    <div className="absolute inset-0 overflow-hidden bg-canvas">
      <canvas
        ref={canvasRef}
        aria-label={t(locale, "visualizer")}
        className="block h-full w-full"
      />
      {hudInfo && (
        <div className="stage-hud">
          <b>{hudInfo.bpm}</b> BPM <i aria-hidden="true" />
          {hudInfo.beat}
        </div>
      )}
      {!song && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center font-mono text-xs text-text-muted">
          {t(locale, "loading")}
        </div>
      )}
    </div>
  );
}
