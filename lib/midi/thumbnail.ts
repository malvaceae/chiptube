import { type MidiNote, type MidiSong } from "./types";

export interface PianoRollNotePreview {
  /** 開始位置 (0..1) */
  x: number;
  /** 音高位置 (0=下端, 1=上端) */
  y: number;
  /** ノート幅 (0..1) */
  w: number;
  /** 0..7 のトラックパレットインデックス */
  c: number;
}

const DEFAULT_MAX_NOTES = 180;

export function channelColorIndex(channel: number, isDrum: boolean) {
  return isDrum ? 2 : channel % 8;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * 自動生成サムネイル用の軽量なピアノロール矩形配列を抽出する。
 * 一覧画面で全曲の .mid を取得せずに時間×音高×トラック色のプレビューを描画するためにDBへ保存する。
 */
export function extractPianoRollThumbnail(
  song: MidiSong,
  maxNotes = DEFAULT_MAX_NOTES,
): PianoRollNotePreview[] {
  const duration = song.durationSeconds;
  if (duration <= 0) return [];

  const allNotes: MidiNote[] = [];
  let minMelodicPitch = 127;
  let maxMelodicPitch = 0;

  for (const track of song.tracks) {
    for (const note of track.notes) {
      allNotes.push(note);
      if (!note.isDrum) {
        if (note.pitch < minMelodicPitch) minMelodicPitch = note.pitch;
        if (note.pitch > maxMelodicPitch) maxMelodicPitch = note.pitch;
      }
    }
  }

  if (allNotes.length === 0) return [];

  // ノート数が多い曲は時間順にソートしたうえで等間隔に間引き、曲全体の輪郭を残す
  allNotes.sort((a, b) => a.startTime - b.startTime || a.pitch - b.pitch);
  const limit = Math.max(16, Math.min(320, Math.floor(maxNotes)));
  const sampled: MidiNote[] = [];
  if (allNotes.length <= limit) {
    sampled.push(...allNotes);
  } else {
    const stride = allNotes.length / limit;
    for (let i = 0; i < limit; i++) {
      sampled.push(allNotes[Math.min(allNotes.length - 1, Math.floor(i * stride))]);
    }
  }

  const hasMelodic = minMelodicPitch <= maxMelodicPitch;
  const lowPitch = hasMelodic ? minMelodicPitch : 48;
  const highPitch = hasMelodic ? Math.max(lowPitch + 18, maxMelodicPitch) : 84;
  const pitchSpan = Math.max(1, highPitch - lowPitch);

  const previews: PianoRollNotePreview[] = [];
  for (const note of sampled) {
    const isDrum = note.isDrum;
    const x = Math.max(0, Math.min(0.99, note.startTime / duration));
    const rawW = Math.max(0.012, note.duration / duration);
    const w = Math.min(1 - x, isDrum ? Math.min(rawW, 0.025) : rawW);
    // ドラムはサムネイル下端帯 (0.04 ~ 0.14) に寄せてメロディ音域の圧縮を防ぐ
    const y = isDrum
      ? 0.04 + ((note.pitch % 5) / 4) * 0.1
      : 0.22 + ((note.pitch - lowPitch) / pitchSpan) * 0.72;
    const c = channelColorIndex(note.channel, isDrum);

    previews.push({
      x: round3(x),
      y: round3(Math.max(0.02, Math.min(0.96, y))),
      w: round3(w),
      c,
    });
  }

  return previews;
}
