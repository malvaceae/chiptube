import { smpteTimebase } from "./tempo";
import type { MidiSong, MidiSongSummary } from "./types";

export function summarizeSong(song: MidiSong): MidiSongSummary {
  const initialBpm = song.tempos[0].bpm;
  let minBpm = initialBpm,
    maxBpm = initialBpm;
  const { division } = song.document;
  // 秒を経由すると0.5msの境界でDB上限の判定が変わる。区間の積も安全な整数範囲を超え得る。
  let units = 0n;
  let divisor: bigint;
  for (const [i, { bpm, tick, microsecondsPerQuarter }] of song.tempos.entries()) {
    minBpm = Math.min(minBpm, bpm);
    maxBpm = Math.max(maxBpm, bpm);
    if (typeof division === "number") {
      const end = song.tempos[i + 1]?.tick ?? song.durationTicks;
      units += BigInt(end - tick) * BigInt(microsecondsPerQuarter);
    }
  }
  if (typeof division === "number") divisor = BigInt(division * 1000);
  else {
    const { ticks, seconds } = smpteTimebase(division);
    units = BigInt(song.durationTicks) * BigInt(seconds * 1000);
    divisor = BigInt(ticks);
  }
  return {
    format: song.format,
    ppq: song.ppq,
    durationTicks: song.durationTicks,
    durationSeconds: song.durationSeconds,
    durationMs: Number((units + divisor / 2n) / divisor),
    initialBpm,
    minBpm,
    maxBpm,
    trackCount: song.tracks.length,
    noteCount: song.tracks.reduce((total, track) => total + track.notes.length, 0),
  };
}
