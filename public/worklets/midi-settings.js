// @ts-check
export const MIDI_PORT_COUNT = 256;
export const MIDI_CHANNEL_COUNT = MIDI_PORT_COUNT * 16;
export const DEFAULT_MASTER_GAIN = 0.65;

/** @param {number} channel */
export function isMidiChannelIndex(channel) {
  return Number.isInteger(channel) && channel >= 0 && channel < MIDI_CHANNEL_COUNT;
}
