import type { MidiSong, MidiSongSummary } from "./types";

export function summarizeSong(song: MidiSong): MidiSongSummary {
  const initialBpm = song.tempos[0].bpm;
  let minBpm = initialBpm,
    maxBpm = initialBpm;
  for (const { bpm } of song.tempos) {
    minBpm = Math.min(minBpm, bpm);
    maxBpm = Math.max(maxBpm, bpm);
  }
  return {
    format: song.format,
    ppq: song.ppq,
    durationTicks: song.durationTicks,
    durationSeconds: song.durationSeconds,
    durationMs: Math.round(song.durationSeconds * 1000),
    initialBpm,
    minBpm,
    maxBpm,
    trackCount: song.tracks.length,
    noteCount: song.tracks.reduce((total, track) => total + track.notes.length, 0),
  };
}
