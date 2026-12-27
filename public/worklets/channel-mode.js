// @ts-check

export const defaultChannelMode = { omni: true, mono: false, monoChannels: 0, count: 16 };

/**
 * @param {typeof defaultChannelMode} current
 * @param {number} controller
 * @param {number} value
 */
export function changeChannelMode(current, controller, value) {
  const omni = controller === 124 ? false : controller === 125 ? true : current.omni;
  const mono = controller === 126 ? true : controller === 127 ? false : current.mono;
  // CC126のチャンネル数はオムニをオフにした時点でも使う。0はポートの全チャンネル。
  const monoChannels = controller === 126 ? value : current.monoChannels;
  const count = omni ? 16 : mono ? monoChannels || 16 : 1;
  if (count <= 16) return { omni, mono, monoChannels, count };
}

/** @param {typeof defaultChannelMode | undefined} mode @param {number} channel */
export function isChannelEnabled(mode, channel) {
  return !mode || channel % 16 < mode.count;
}

/** @typedef {{pitch:number, velocity:number,isDrum:boolean, noteId:number|undefined, voices:import("../../lib/audio/protocol").WorkletVoiceSpec[]}} HeldKey */

export class HeldKeys {
  /** @type {HeldKey[]} */
  notes = [];
  lastPitch = -1;

  get current() {
    return this.notes.at(-1);
  }

  clear() {
    this.notes.length = 0;
    this.lastPitch = -1;
  }

  keepLast() {
    const last = this.notes.at(-1);
    if (last) {
      this.notes[0] = last;
      this.notes.length = 1;
    }
  }

  /**
   * @param {boolean} mono
   * @param {number} pitch
   * @param {number} velocity
   * @param {HeldKey["voices"]} voices
   * @param {number|undefined} noteId
   * @param {boolean} isDrum
   */
  press(mono, pitch, velocity, voices, noteId, isDrum) {
    const notes = this.notes;
    if (!mono) {
      // ポリ演奏中も、CC68を踏んで次の鍵へつなぐため直近の押鍵だけ残す。
      const last = notes[0];
      if (last) {
        last.pitch = pitch;
        last.velocity = velocity;
        last.voices = voices;
        last.noteId = noteId;
        last.isDrum = isDrum;
      } else notes.push({ pitch, velocity, voices, noteId, isDrum });
      return;
    }
    const previous = notes.at(-1);
    if (noteId === undefined) {
      const index = notes.findIndex((n) => n.pitch === pitch);
      if (index !== -1) notes.splice(index, 1);
    }
    // FluidSynthのFLUID_CHANNEL_SIZE_MONOLISTと同じ直近10鍵。
    if (notes.length === 10) notes.shift();
    notes.push({ pitch, velocity, voices, noteId, isDrum });
    return previous;
  }

  /** @param {number} pitch @param {number|undefined} noteId */
  release(pitch, noteId) {
    const notes = this.notes;
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i];
      if (n.pitch !== pitch || n.noteId !== noteId) continue;
      if (i === notes.length - 1) {
        notes.pop();
        return notes.at(-1);
      }
      notes.splice(i, 1);
      return;
    }
  }
}
