export type MidiInputHandler = (pitch: number, velocity: number) => (() => void) | undefined;

export class MidiInputKeys {
  // 選択トラックが変わっても押鍵時と同じ宛先へ離鍵を送る。
  private readonly held = new Map<number, () => void>();

  receive(data: Uint8Array | null, press: MidiInputHandler) {
    if (!data || data.length !== 3) return;
    const [status, pitch, velocity] = data;
    if (status < 0x80 || status >= 0xa0 || pitch >= 128 || velocity >= 128) return;
    const key = (status & 15) * 128 + pitch;
    const release = this.held.get(key);
    if (release) {
      this.held.delete(key);
      release();
    }
    if (status >= 0x90 && velocity > 0) {
      const next = press(pitch, velocity);
      if (next) this.held.set(key, next);
    }
  }

  releaseAll() {
    for (const release of this.held.values()) release();
    this.held.clear();
  }
}
