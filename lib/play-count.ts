import type { TuneListItem } from "cdk-blocks";
import type { PlaybackSession } from "./audio";

const PREFIX = "chiptube:play:";
const COOLDOWN_MS = 30 * 60 * 1000;
type RecordPlay = (id: string) => Promise<boolean>;

function active(expiry: number, now: number) {
  return expiry > now && expiry <= now + COOLDOWN_MS;
}

function stored(key: string) {
  try {
    const storage = window.localStorage;
    for (let i = storage.length - 1; i >= 0; i--) {
      const name = storage.key(i);
      if (name?.startsWith(PREFIX) && !active(Number(storage.getItem(name)), Date.now()))
        storage.removeItem(name);
    }
    return active(Number(storage.getItem(key)), Date.now());
  } catch {
    // 保存領域が無効なときも、このページ内の重複は防ぐ。
    return false;
  }
}

export class PlayCooldown {
  private readonly pending = new Set<string>();
  private readonly expires = new Map<string, number>();

  async record(id: string, send: RecordPlay, current: () => boolean) {
    const key = PREFIX + id;
    if (this.pending.has(key)) return false;
    this.pending.add(key);
    let submitted = false;
    const submit = async () => {
      const now = Date.now();
      for (const [name, expiry] of this.expires) {
        if (!active(expiry, now)) this.expires.delete(name);
      }
      if (stored(key) || this.expires.has(key) || !current()) return false;
      submitted = true;
      if (!(await send(id))) return false;
      const expiry = Date.now() + COOLDOWN_MS;
      this.expires.set(key, expiry);
      try {
        window.localStorage.setItem(key, String(expiry));
      } catch {
        // 容量超過などで書けなくても加算は成功している。
      }
      return true;
    };
    try {
      try {
        if (navigator.locks)
          return await navigator.locks.request(key, { ifAvailable: true }, (lock) =>
            lock ? submit() : false,
          );
      } catch (error) {
        // 保存領域の制限でロック取得も拒まれる場合がある。送信済みなら再送しない。
        if (submitted) throw error;
      }
      return await submit();
    } catch {
      console.warn("Failed to record tune playback.");
      return false;
    } finally {
      this.pending.delete(key);
    }
  }
}

type Tune = Pick<TuneListItem, "id" | "status"> & { author: { id: string } };

export function trackPlays(
  player: PlaybackSession,
  accountId: string | null,
  isCurrentAccount: () => boolean,
  cooldown: PlayCooldown,
  send: RecordPlay,
) {
  let selection: { id: string } | null = null;
  let unsubscribe: (() => void) | undefined;
  let seconds = 0;
  let songSeconds = 0;

  function clear() {
    unsubscribe?.();
    unsubscribe = undefined;
    selection = null;
    seconds = songSeconds = 0;
  }

  function start(tune: Tune, onCounted?: () => void) {
    if (tune.status !== "published" || accountId === tune.author.id || !isCurrentAccount())
      return clear();
    if (selection?.id !== tune.id) {
      clear();
      selection = { id: tune.id };
    } else unsubscribe?.();
    const selected = selection;
    const current = () => selection === selected && isCurrentAccount();
    const previousSeconds = seconds;
    const previousSongSeconds = songSeconds;
    let finished = false;
    unsubscribe = player.subscribe(() => {
      const status = player.getSnapshot();
      if (!status.ready) return clear();
      if (status.starting) finished = true;
      if (finished) return;
      seconds = previousSeconds + (status.playedSeconds ?? 0);
      songSeconds = previousSongSeconds + (status.playedSongSeconds ?? 0);
      if (
        status.durationSeconds > 0 &&
        (seconds >= 10 || songSeconds >= status.durationSeconds / 2)
      ) {
        finished = true;
        seconds = songSeconds = 0;
        void cooldown.record(tune.id, send, current).then((counted) => {
          if (counted && current()) onCounted?.();
        });
      } else if (status.ended) {
        finished = true;
        seconds = songSeconds = 0;
      }
    });
  }

  return { start, clear };
}
