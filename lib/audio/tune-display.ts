import type { MidiSong } from "@/lib/midi";
import { channelPrograms } from "@/lib/midi/roll-window";
import type { PlaybackSession } from "./playback-session";

export class TuneDisplay {
  readonly programs;
  private change = 0;
  private readonly listeners = new Set<() => void>();

  constructor(readonly song: MidiSong) {
    this.programs = channelPrograms(song);
  }

  getProgramTime = () => this.change;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  frame(player: PlaybackSession, now: number) {
    const { currentTime, durationSeconds } = player.getSnapshot();
    // 発音通知はループを含む経過時間、音符・拍線・音色は同じ描画時点の曲内位置で引く。
    const elapsed = player.positionAt(now);
    let time = currentTime;
    if (elapsed !== null && durationSeconds) {
      // 出力待ちの間だけ曲内位置を固定し、鍵盤は発音通知の時刻まで点灯させない。
      const start = player.playbackStart;
      time = start && elapsed <= start.position ? start.time : elapsed % durationSeconds;
    }
    const change = this.programs.lastChange(time);
    if (change !== this.change) {
      this.change = change;
      for (const listener of this.listeners) listener();
    }
    return { time, lit: elapsed === null ? null : player.soundingKeysAt(elapsed) };
  }
}
