import { GM_DRUM_CHANNEL, type MidiSong } from "./types";

export interface WaveformBar {
  /** 0..1 の正規化エネルギー (ノート密度 + ベロシティ) */
  level: number;
  /** 0..7 のトラックパレットインデックス */
  colorIndex: number;
}

const DEFAULT_BAR_COUNT = 48;

/**
 * 自動生成サムネイル用の軽量な波形・ノート密度バー配列を抽出する。
 * 一覧画面で全曲の .mid を取得せずに視覚的なサムネイルを描画するためにDBへ保存する。
 */
export function extractWaveformBars(song: MidiSong, barCount = DEFAULT_BAR_COUNT): WaveformBar[] {
  const count = Math.max(8, Math.min(128, Math.floor(barCount)));
  const energy = new Float64Array(count);
  const dominantColor = new Int16Array(count).fill(-1);
  const dominantWeight = new Float64Array(count);

  const duration = song.durationSeconds;
  if (duration <= 0) {
    return Array.from({ length: count }, () => ({ level: 0, colorIndex: 0 }));
  }

  for (const track of song.tracks) {
    for (const note of track.notes) {
      const startRatio = Math.max(0, Math.min(1, note.startTime / duration));
      const endRatio = Math.max(
        startRatio,
        Math.min(1, (note.startTime + note.duration) / duration),
      );
      const startBucket = Math.min(count - 1, Math.floor(startRatio * count));
      // 隣接ノートが境界バケットで重複加算されないよう半開区間 [start, end) で丸める
      const endBucket =
        endRatio > startRatio
          ? Math.max(startBucket, Math.min(count - 1, Math.ceil(endRatio * count) - 1))
          : startBucket;

      // ドラムチャンネルはパレット色2 (Coral)、それ以外はチャンネル番号を8色へ循環割り当て
      const colorIndex = note.channel === GM_DRUM_CHANNEL ? 2 : note.channel % 8;
      const weight = (note.velocity / 127) * (note.channel === GM_DRUM_CHANNEL ? 0.85 : 1.0);

      for (let b = startBucket; b <= endBucket; b++) {
        energy[b] += weight;
        if (weight > dominantWeight[b]) {
          dominantWeight[b] = weight;
          dominantColor[b] = colorIndex;
        }
      }
    }
  }

  let maxEnergy = 0;
  for (let i = 0; i < count; i++) {
    if (energy[i] > maxEnergy) maxEnergy = energy[i];
  }

  const bars: WaveformBar[] = [];
  for (let i = 0; i < count; i++) {
    const level = maxEnergy > 0 ? Math.round((energy[i] / maxEnergy) * 1000) / 1000 : 0;
    bars.push({
      level,
      colorIndex: dominantColor[i] >= 0 ? dominantColor[i] : 0,
    });
  }
  return bars;
}
