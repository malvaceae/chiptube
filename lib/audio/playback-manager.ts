import { MidiPlayer } from "./midi-player";
import type { PlaybackStatus } from "./protocol";

interface Owner {
  receive: (status: PlaybackStatus) => void;
  deactivate: (error?: Error) => void;
}

export class PlaybackManager {
  private player: MidiPlayer | null = null;
  private owner: Owner | null = null;

  acquire(owner: Owner): MidiPlayer {
    if (!this.player) {
      const player = new MidiPlayer({
        onFailure: (error) => {
          if (this.player !== player) return;
          this.player = null;
          this.detach({ error });
        },
      });
      player.subscribe((status) => this.owner?.receive(status));
      this.player = player;
    }
    if (this.owner !== owner) {
      this.detach({ handoff: true });
      this.owner = owner;
    }
    return this.player;
  }

  private detach(options?: { handoff?: boolean; error?: Error }) {
    const owner = this.owner;
    if (!owner) return;
    this.owner = null;
    this.player?.unload(options?.handoff);
    owner.deactivate(options?.error);
  }

  release(owner: Owner) {
    if (this.owner !== owner) return;
    this.detach();
    // 同じ操作で次の曲を選んだ場合はコンテキストの休止と再開を挟まない。
    queueMicrotask(() => {
      if (!this.owner) this.player?.suspend();
    });
  }

  async dispose() {
    const player = this.player;
    this.player = null;
    this.detach();
    await player?.dispose();
  }
}
