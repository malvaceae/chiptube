import type { TuneListItem } from "cdk-blocks";
import type { PlaybackSession } from "./audio";

const PREFIX = "chiptube:play:";
const COOLDOWN_MS = 30 * 60 * 1000;
const SEND_TIMEOUT_MS = 15_000;
type RecordPlay = (id: string) => Promise<boolean>;

async function waitForCount(request: Promise<boolean>) {
  // 加算APIは中断できない。応答を待つ間だけロックを保持し、期限後の応答は使わない。
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), SEND_TIMEOUT_MS);
  });
  try {
    return await Promise.race([request, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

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
      if (!(await waitForCount(send(id)))) return false;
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

export function trackPlays(player: PlaybackSession, cooldown: PlayCooldown, send: RecordPlay) {
  let selection: { id: string; authorId: string } | null = null;
  let unsubscribe: (() => void) | undefined;
  let accountId: string | null | undefined;
  let confirmed: (() => boolean) | undefined;
  let pending: (() => void) | undefined;
  let seconds = 0;
  let songSeconds = 0;

  function clear() {
    unsubscribe?.();
    unsubscribe = undefined;
    selection = null;
    pending = undefined;
    seconds = songSeconds = 0;
  }

  function setAccount(id: string | null | undefined, isCurrentAccount: () => boolean) {
    // 未確定と匿名を区別し、再確認後に直前の利用者と照合する。
    if (id === undefined) {
      confirmed = undefined;
      return;
    }
    if ((accountId !== undefined && accountId !== id) || selection?.authorId === id) clear();
    accountId = id;
    confirmed = isCurrentAccount;
    // 親の認証フックが同じ描画のレイアウト効果で本人確認用の参照を更新する。
    if (pending)
      queueMicrotask(() => {
        if (!confirmed?.()) return;
        const submit = pending;
        pending = undefined;
        submit?.();
      });
  }

  function start(tune: Tune, onCounted?: () => void) {
    if (tune.status !== "published" || accountId === tune.author.id) return clear();
    if (selection?.id !== tune.id) {
      clear();
      selection = { id: tune.id, authorId: tune.author.id };
    } else unsubscribe?.();
    const selected = selection;
    const current = () => selection === selected && confirmed?.() === true;
    function submit() {
      function canSend() {
        // ロック取得中に再確認が始まった場合も、未送信の分だけ保留する。
        if (selection === selected && !confirmed) pending = submit;
        return current();
      }
      void cooldown.record(tune.id, send, canSend).then((counted) => {
        if (counted && current()) onCounted?.();
      });
    }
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
        if (confirmed) submit();
        else pending = submit;
      } else if (status.ended) {
        finished = true;
        seconds = songSeconds = 0;
      }
    });
  }

  return { start, clear, setAccount };
}
