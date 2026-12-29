// @ts-check
import { changeChannelMode, defaultChannelMode, isChannelEnabled } from "./channel-mode.js";
import { createChannelState, defaultMaster } from "./midi-channel.js";
import { TuningTable } from "./midi-tuning.js";
import { MIDI_CHANNEL_COUNT, MIDI_PORT_COUNT, isMidiChannelIndex } from "./midi-settings.js";

/** @typedef {ReturnType<typeof createChannelState>} Channel */
/** @typedef {import("../../lib/midi/types").MidiSystemMode} SystemMode */

/** @param {Channel} ch */
export function clearKeys(ch) {
  ch.songKeys.clear();
  ch.liveKeys.clear();
  ch.lastNoteHeld = false;
}

/** @param {Channel} ch @param {SystemMode | undefined} mode */
function setInitialBank(ch, mode) {
  ch.cc[0] = mode === "gm2" ? (ch.rhythm ? 120 : 121) : mode === "xg" && ch.rhythm ? 127 : 0;
}

export class MidiPorts {
  channels = Array.from({ length: 16 }, (_, i) => createChannelState(i === 9));
  indices = this.channels.map((_, i) => i);
  portamentoLsbSeen = new Uint8Array(MIDI_PORT_COUNT);
  /** @type {SystemMode[]} */
  portModes = [];
  /** @type {(typeof defaultMaster | undefined)[]} */
  masters = [];
  /** @type {(TuningTable | undefined)[]} */
  tunings = [];
  /** @type {(typeof defaultChannelMode)[]} */
  channelModes = [];

  /** @param {number} channel */
  channelState(channel) {
    if (!isMidiChannelIndex(channel)) return;
    let state = this.channels[channel];
    if (!state) {
      state = createChannelState(channel % 16 === 9, this.masters[channel >>> 4]);
      setInitialBank(state, this.portModes[channel >>> 4]);
      state.mono = this.channelModes[channel >>> 4]?.mono ?? false;
      this.channels[channel] = state;
      this.indices.push(channel);
    }
    return state;
  }

  /** @param {number} channel */
  performanceChannel(channel) {
    const mode = this.channelModes[channel >>> 4];
    if (!isChannelEnabled(mode, channel)) return;
    return this.channelState(channel);
  }

  /** @param {number} channel @param {number} controller @param {number} value */
  changeMode(channel, controller, value) {
    if (channel < 0 || channel >= MIDI_CHANNEL_COUNT || channel % 16 !== 0) return false;
    const port = channel >>> 4;
    const current = this.channelModes[port] ?? defaultChannelMode;
    const next = changeChannelMode(current, controller, value);
    if (!next) return false;
    this.channelModes[port] = next;
    for (let i = channel; i < channel + Math.max(current.count, next.count); i++) {
      const ch = this.channels[i];
      if (!ch) continue;
      clearKeys(ch);
      ch.mono = next.mono;
    }
    return true;
  }

  /** @param {number} i @param {SystemMode | undefined} mode */
  resetChannel(i, mode) {
    let ch = this.channels[i];
    if (!ch.revision && !ch.retained) {
      ch.lastNotePitch = -1;
      ch.lastNoteId = undefined;
      clearKeys(ch);
      ch.mono = false;
    } else {
      const next = createChannelState(i % 16 === 9);
      next.muted = ch.muted;
      ch = this.channels[i] = next;
    }
    ch.master = defaultMaster;
    setInitialBank(ch, mode);
  }

  reset() {
    this.portamentoLsbSeen.fill(0);
    this.portModes.length = 0;
    this.masters.length = 0;
    this.tunings.length = 0;
    this.channelModes.length = 0;
    for (const i of this.indices) this.resetChannel(i, undefined);
  }

  /** @param {number} port @param {SystemMode} mode */
  resetPort(port, mode) {
    if (!Number.isInteger(port) || port < 0 || port >= MIDI_PORT_COUNT) return false;
    this.portModes[port] = mode;
    this.masters[port] = undefined;
    this.tunings[port] = undefined;
    this.channelModes[port] = defaultChannelMode;
    this.portamentoLsbSeen[port] = 0;
    for (let i = port * 16; i < port * 16 + 16; i++) {
      if (this.channels[i]) this.resetChannel(i, mode);
    }
    return true;
  }

  /**
   * 発音中の音も再調律する場合だけ番号を返す。以降の押鍵用ならnull、対象外ならundefined。
   * @param {number} port
   * @param {import("../../lib/midi/types").MidiTuning} tuning
   */
  applyTuning(port, tuning) {
    if (!Number.isInteger(port) || port < 0 || port >= MIDI_PORT_COUNT) return;
    if (tuning.kind === "part") {
      const ch = this.performanceChannel(port * 16 + tuning.channel);
      if (!ch) return;
      ch.partScale ??= new Int8Array(12);
      ch.partScale.set(tuning.cents, tuning.start);
      ch.revision++;
      return null;
    }
    const table = (this.tunings[port] ??= new TuningTable());
    const program = table.update(tuning);
    for (let i = 0; i < 16; i++) {
      const selected = tuning.kind === "octave" && tuning.channels & (1 << i);
      const channel = port * 16 + i;
      const ch = selected ? this.channelState(channel) : this.channels[channel];
      if (!ch) continue;
      if (selected) ch.tuningProgram = program;
      if (selected || (tuning.realtime && ch.tuningProgram === program)) ch.revision++;
    }
    return tuning.realtime ? program : null;
  }

  /** @param {number} channel @param {Channel} ch */
  tuningProgram(channel, ch) {
    return ch.tuningProgram < 0
      ? undefined
      : this.tunings[channel >>> 4]?.programs.get(ch.tuningProgram);
  }

  /** @param {number} port @param {keyof typeof defaultMaster} parameter @param {number} value */
  masterControl(port, parameter, value) {
    if (
      !Number.isInteger(port) ||
      port < 0 ||
      port >= MIDI_PORT_COUNT ||
      !Number.isFinite(value) ||
      !Object.hasOwn(defaultMaster, parameter)
    )
      return false;
    const current = this.masters[port] ?? defaultMaster;
    if (current[parameter] === value) return false;
    // 同一ポートで共有する。前周のリリース音が参照するオブジェクトは上書きしない。
    const next = { ...current, [parameter]: value };
    this.masters[port] = next;
    for (let i = port * 16; i < port * 16 + 16; i++) {
      const ch = this.channels[i];
      if (ch) {
        ch.master = next;
        ch.revision++;
      }
    }
    return true;
  }
}
