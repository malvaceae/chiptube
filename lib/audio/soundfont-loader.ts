import { parseSf2, type Sf2Bank } from "@/lib/sf2";

export class SoundFontLoader {
  private readonly baseUrl: string;
  private readonly cache = new Map<string, Sf2Bank>();
  private readonly inflight = new Map<string, Promise<Sf2Bank>>();

  constructor(baseUrl = "/soundfonts") {
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  async load(fileName: string): Promise<Sf2Bank> {
    const cached = this.cache.get(fileName);
    if (cached) return cached;

    const pending = this.inflight.get(fileName);
    if (pending) return pending;

    const task = (async () => {
      const response = await fetch(`${this.baseUrl}/${fileName}`);
      if (!response.ok) {
        throw new Error(`Failed to fetch SoundFont "${fileName}" (${response.status})`);
      }
      const buffer = await response.arrayBuffer();
      const bank = parseSf2(buffer);
      this.cache.set(fileName, bank);
      return bank;
    })();

    this.inflight.set(fileName, task);
    try {
      return await task;
    } finally {
      this.inflight.delete(fileName);
    }
  }

  async loadMany(fileNames: readonly string[]): Promise<Map<string, Sf2Bank>> {
    const unique = [...new Set(fileNames)];
    const entries = await Promise.all(
      unique.map(async (fileName) => [fileName, await this.load(fileName)] as const),
    );
    return new Map(entries);
  }
}
