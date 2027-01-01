import type { MidiSong } from "@/lib/midi";
import { waitFor } from "./cancellation";
import { STOPPED, type MidiPlayer } from "./midi-player";
import type { PlaybackManager } from "./playback-manager";
import type { PlaybackStatus, PsgWaveform } from "./protocol";
import { DEFAULT_MASTER_GAIN, isMidiChannelIndex } from "../../public/worklets/midi-settings.js";
import { timeAfterEdit } from "../../public/worklets/midi-timeline.js";

type StartCheck = (signal: AbortSignal) => Promise<boolean>;
type SongSource = MidiSong | ((signal: AbortSignal) => Promise<MidiSong>);

function tempoChange(previous: MidiSong, song: MidiSong) {
  return {
    ratio: song.tempos[0].microsecondsPerQuarter / previous.tempos[0].microsecondsPerQuarter,
    until: previous.tempos[1]?.time ?? previous.durationSeconds,
  };
}

interface PlaybackSnapshot extends PlaybackStatus {
  tempos: MidiSong["tempos"] | null;
  ready: boolean;
  loading: boolean;
  starting: boolean;
  error: Error | null;
}

export const EMPTY_PLAYBACK: PlaybackSnapshot = {
  ...STOPPED,
  tempos: null,
  ready: false,
  loading: false,
  starting: false,
  error: null,
};

export class PlaybackSession {
  private player: MidiPlayer | null = null;
  private song: MidiSong | null = null;
  private psgByChannel?: ReadonlyMap<number, PsgWaveform>;
  private installed = false;
  private reportKeys = false;
  private request: AbortController | null = null;
  private loop = false;
  private tempoScale = 1;
  private readonly muted = new Set<number>();
  private snapshot = EMPTY_PLAYBACK;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly manager: PlaybackManager,
    private gain = DEFAULT_MASTER_GAIN,
  ) {}

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private update(next: Partial<PlaybackSnapshot>) {
    this.snapshot = { ...this.snapshot, ...next };
    for (const listener of this.listeners) listener();
  }

  private readonly owner = {
    receive: (status: PlaybackStatus) => {
      if (this.snapshot.starting) return;
      if (!this.installed) this.update({ activeVoices: status.activeVoices });
      // 終端の余韻を切るシークは送らず、画面には次の再生開始位置を返す。
      else if (status.ended) {
        this.cancel();
        this.update({ ...status, currentTime: 0 });
      } else this.update(status);
    },
    deactivate: (error?: Error) => {
      this.player = null;
      this.installed = false;
      this.cancel();
      this.update({
        playing: false,
        activeVoices: 0,
        starting: false,
        loading: false,
        error: error ?? null,
      });
    },
  };

  private acquire() {
    if (this.player) return this.player;
    const player = this.manager.acquire(this.owner);
    this.player = player;
    player.setMasterGain(this.gain);
    player.setTempoScale(this.tempoScale);
    player.setLoop(this.loop);
    for (const channel of this.muted) player.setChannelMuted(channel, true);
    return player;
  }

  private cancel() {
    this.request?.abort();
    this.request = null;
  }

  load(
    source: SongSource,
    options?: {
      autoplay?: boolean;
      keepStartTick?: boolean;
      reportKeys?: boolean;
      psgByChannel?: ReadonlyMap<number, PsgWaveform>;
    },
  ) {
    const autoplay = options?.autoplay ?? false;
    let startTime = 0;
    if (options?.keepStartTick) {
      if (!autoplay || typeof source === "function" || !this.snapshot.starting || !this.song)
        return Promise.resolve(false);
      startTime = timeAfterEdit(this.snapshot.currentTime, tempoChange(this.song, source));
    }
    // 同じ画面で試奏から用意済みの曲へ移るときは取得中の音源も使い回す。
    this.reset(!autoplay || typeof source === "function");
    this.psgByChannel = options?.psgByChannel;
    this.reportKeys = options?.reportKeys ?? false;
    const started = this.run(source, autoplay);
    if (startTime > 0) this.seek(startTime);
    return started;
  }

  play(check?: StartCheck): Promise<boolean> {
    if (!this.song || this.snapshot.playing || this.snapshot.starting)
      return Promise.resolve(false);
    return this.run(null, true, check);
  }

  private prepare(song: MidiSong) {
    this.song = song;
    this.update({
      ready: true,
      loading: false,
      durationSeconds: song.durationSeconds,
      tempos: song.tempos,
    });
  }

  private async run(
    source: SongSource | null,
    autoplay: boolean,
    check?: StartCheck,
  ): Promise<boolean> {
    const request = new AbortController();
    this.request = request;
    const { signal } = request;
    this.update({ starting: autoplay, loading: typeof source === "function", error: null });
    try {
      const player = autoplay ? this.acquire() : null;
      if (check) {
        // 利用者の操作中に音声を有効化する。確認中の一時停止や選曲で再生開始を取り消せるようにする。
        const [allowed] = await waitFor(Promise.all([check(signal), player?.resume()]), signal);
        signal.throwIfAborted();
        if (!allowed) {
          this.stop();
          return false;
        }
      }
      if (typeof source === "function") {
        // 同じ操作で音声を有効化し、再開に失敗しても先に解析できた曲は次の操作に残す。
        const loading = source(signal).then((song) => {
          signal.throwIfAborted();
          this.prepare(song);
        });
        await waitFor(Promise.all([loading, player?.resume()]), signal);
      } else if (source) {
        this.prepare(source);
      }
      signal.throwIfAborted();
      if (!player) return true;
      if (!this.song) return false;
      if (this.snapshot.currentTime > 0 && this.snapshot.currentTime >= this.song.durationSeconds) {
        if (this.installed) player.seek(0);
        this.update({ currentTime: 0 });
      }
      const started = this.installed
        ? await player.play()
        : await player.loadSong(this.song, {
            reportKeys: this.reportKeys,
            psgByChannel: this.psgByChannel,
            startTime: this.snapshot.currentTime,
          });
      if (!started || signal.aborted) return false;
      this.installed = true;
      this.update({
        starting: false,
        playing: true,
        ended: false,
        playedSeconds: 0,
        playedSongSeconds: 0,
      });
      return true;
    } catch (error) {
      if (!signal.aborted) {
        this.manager.release(this.owner);
        request.abort();
        this.update({
          error: error instanceof Error ? error : new Error("Failed to play MIDI."),
          starting: false,
          loading: false,
          playing: false,
        });
      }
      return false;
    } finally {
      if (this.request === request) this.request = null;
    }
  }

  async updateSong(
    song: MidiSong,
    options: {
      psgByChannel?: ReadonlyMap<number, PsgWaveform>;
      nextLoop: boolean;
      signal?: AbortSignal;
    },
  ) {
    if (
      !this.player ||
      options.signal?.aborted ||
      !this.installed ||
      !this.snapshot.playing ||
      this.snapshot.starting ||
      !this.song
    )
      return false;
    this.cancel();
    const request = new AbortController();
    this.request = request;
    const signal = options.signal
      ? AbortSignal.any([request.signal, options.signal])
      : request.signal;
    const previous = this.song;
    const tempo = tempoChange(previous, song);
    const timingChanged = song.durationSeconds !== previous.durationSeconds || tempo.ratio !== 1;
    try {
      const updated = await this.player.updateSong(song, {
        signal,
        psgByChannel: options.psgByChannel,
        nextLoop: options.nextLoop && !timingChanged,
        tempo,
      });
      if (!updated || signal.aborted) return false;
      this.song = song;
      this.psgByChannel = options.psgByChannel;
      if (timingChanged) {
        // 復元中は新しい時計が届かないため、最後のシーク位置もテンポと同時に切り替える。
        this.update({
          tempos: song.tempos,
          durationSeconds: song.durationSeconds,
          currentTime: Math.min(
            song.durationSeconds,
            timeAfterEdit(this.snapshot.currentTime, tempo),
          ),
        });
      }
      return true;
    } catch (error) {
      if (!signal.aborted) throw error;
      return false;
    } finally {
      if (this.request === request) this.request = null;
    }
  }

  pause() {
    if (this.snapshot.starting || this.installed) this.cancel();
    if (!this.player) return;
    if (!this.installed) {
      this.manager.release(this.owner);
      return;
    }
    this.player.pause();
    this.player.suspend();
    this.update({ playing: false, activeVoices: 0, starting: false });
  }

  stop() {
    this.reset(true);
  }

  private reset(releaseOutput: boolean) {
    this.cancel();
    if (releaseOutput) this.manager.release(this.owner);
    this.installed = false;
    this.song = null;
    this.psgByChannel = undefined;
    this.update(EMPTY_PLAYBACK);
  }

  seek(seconds: number) {
    if (!Number.isFinite(seconds) || !this.song) return;
    const currentTime = Math.max(0, Math.min(seconds, this.song.durationSeconds));
    this.update({ currentTime, ended: false });
    this.player?.seek(currentTime);
  }

  get playbackStart() {
    return this.player?.playbackStart;
  }

  soundingKeysAt(position: number) {
    return this.installed && this.snapshot.playing
      ? (this.player?.soundingKeysAt(position) ?? null)
      : null;
  }

  positionAt(timeStamp: number) {
    return this.installed && this.snapshot.playing
      ? (this.player?.positionAt(timeStamp) ?? null)
      : null;
  }

  setLoop(loop: boolean) {
    this.loop = loop;
    this.player?.setLoop(loop);
  }

  setTempoScale(scale: number) {
    if (!Number.isFinite(scale) || scale <= 0) return;
    this.tempoScale = scale;
    this.player?.setTempoScale(scale);
  }

  setMasterGain(gain: number) {
    if (!Number.isFinite(gain)) return;
    this.gain = gain;
    this.player?.setMasterGain(gain);
  }

  setChannelMuted(channel: number, muted: boolean) {
    if (!isMidiChannelIndex(channel)) return;
    if (muted) this.muted.add(channel);
    else this.muted.delete(channel);
    this.player?.setChannelMuted(channel, muted);
  }

  pressNote(params: Parameters<MidiPlayer["pressNote"]>[0]) {
    if (this.snapshot.error) this.update({ error: null });
    return this.acquire().pressNote(params);
  }
}
