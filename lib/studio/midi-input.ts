export interface WebMidiHandlers {
  onNoteOn: (pitch: number, velocity: number) => void;
  onNoteOff: (pitch: number) => void;
}

export class MidiInputKeys {
  // 選択トラックが変わっても押鍵時と同じ宛先へ離鍵を送る。
  private readonly held = new Map<number, WebMidiHandlers["onNoteOff"]>();

  receive(data: Uint8Array | null, handlers: WebMidiHandlers) {
    if (!data || data.length !== 3) return;
    const [status, pitch, velocity] = data;
    if (status < 0x80 || status >= 0xa0 || pitch >= 128 || velocity >= 128) return;
    const key = (status & 15) * 128 + pitch;
    const release = this.held.get(key);
    if (release) {
      this.held.delete(key);
      release(pitch);
    }
    if (status >= 0x90 && velocity > 0) {
      this.held.set(key, handlers.onNoteOff);
      handlers.onNoteOn(pitch, velocity);
    }
  }

  releaseAll() {
    for (const [key, release] of this.held) release(key % 128);
    this.held.clear();
  }
}
