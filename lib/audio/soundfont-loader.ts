import { parseSf2, type Sf2Bank } from "@/lib/sf2";
import { waitFor } from "./cancellation";
import { PlaybackLoadError } from "./playback-error";

interface PendingBank {
  controller: AbortController;
  result: Promise<Sf2Bank>;
  users: number;
}

export class SoundFontLoader {
  private readonly baseUrl: string;
  private readonly cache = new Map<string, Sf2Bank>();
  private readonly inflight = new Map<string, PendingBank>();

  constructor(baseUrl = "/soundfonts") {
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  private async fetchBank(file: string, signal: AbortSignal): Promise<Sf2Bank> {
    try {
      const response = await fetch(`${this.baseUrl}/${file}`, { signal });
      signal.throwIfAborted();
      if (!response.ok) throw new Error(`Failed to fetch SoundFont "${file}" (${response.status})`);
      const buffer = await response.arrayBuffer();
      signal.throwIfAborted();
      const bank = parseSf2(buffer);
      this.cache.set(file, bank);
      return bank;
    } catch (error) {
      signal.throwIfAborted();
      throw new PlaybackLoadError("soundFont", error);
    }
  }

  async load(file: string, signal?: AbortSignal): Promise<Sf2Bank> {
    signal?.throwIfAborted();
    const cached = this.cache.get(file);
    if (cached) return cached;
    return (await this.loadMany([file], signal)).get(file)!;
  }

  private release(pending: Map<string, PendingBank>) {
    for (const [file, bank] of pending) {
      if (--bank.users || this.inflight.get(file) !== bank) continue;
      this.inflight.delete(file);
      if (!this.cache.has(file)) bank.controller.abort();
    }
    pending.clear();
  }

  retainForHandoff() {
    if (!this.inflight.size) return;
    // 次の再生元が同じ操作内で必要な音源を登録してから、引き継がなかった取得だけを中断する。
    const pending = new Map(this.inflight);
    for (const bank of pending.values()) bank.users++;
    queueMicrotask(() => this.release(pending));
  }

  async loadMany(files: readonly string[], signal?: AbortSignal): Promise<Map<string, Sf2Bank>> {
    signal?.throwIfAborted();
    const pending = new Map<string, PendingBank>();
    const entries = [...new Set(files)].map(async (file) => {
      const cached = this.cache.get(file);
      if (cached) return [file, cached] as const;
      let bank = this.inflight.get(file);
      if (!bank) {
        const controller = new AbortController();
        bank = { controller, result: this.fetchBank(file, controller.signal), users: 0 };
        this.inflight.set(file, bank);
      }
      bank.users++;
      pending.set(file, bank);
      return [file, await bank.result] as const;
    });

    // 直後の再要求が中断済みの通信に合流しないよう、取り消した時点で登録を外す。
    const release = () => this.release(pending);
    signal?.addEventListener("abort", release, { once: true });
    try {
      const task = Promise.all(entries);
      return new Map(await (signal ? waitFor(task, signal) : task));
    } finally {
      signal?.removeEventListener("abort", release);
      release();
    }
  }

  dispose() {
    for (const bank of this.inflight.values()) bank.controller.abort();
    this.inflight.clear();
    this.cache.clear();
  }
}
