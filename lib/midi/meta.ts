import type { MidiMetaEvent } from "./types";

const encoder = new TextEncoder();
const utf8 = new TextDecoder("utf-8", { fatal: true });
const shiftJis = new TextDecoder("shift_jis", { fatal: true });
const latin1 = new TextDecoder("windows-1252");

export function decodeTrackName(bytes: Uint8Array): string {
  for (const decoder of [utf8, shiftJis]) {
    try {
      return decoder.decode(bytes);
    } catch (err) {
      if (!(err instanceof TypeError)) throw err;
    }
  }
  return latin1.decode(bytes);
}

export function trackNameEvent(name: string): MidiMetaEvent {
  return { tick: 0, type: "meta", metaType: 0x03, data: encoder.encode(name) };
}

export function tempoEvent(tick: number, microsecondsPerQuarter: number): MidiMetaEvent {
  const us = microsecondsPerQuarter;
  if (!Number.isInteger(us) || us < 1 || us > 0xffffff) throw new RangeError("Invalid MIDI tempo");
  return { tick, type: "meta", metaType: 0x51, data: Uint8Array.of(us >>> 16, us >>> 8, us) };
}

export function timeSignatureEvent(
  tick: number,
  numerator: number,
  denominator: number,
): MidiMetaEvent {
  const exponent = Math.log2(denominator);
  if (
    !Number.isInteger(numerator) ||
    numerator < 1 ||
    numerator > 255 ||
    !Number.isInteger(exponent) ||
    exponent < 0 ||
    exponent > 255 ||
    2 ** exponent !== denominator
  )
    throw new RangeError("Invalid MIDI time signature");
  return { tick, type: "meta", metaType: 0x58, data: Uint8Array.of(numerator, exponent, 24, 8) };
}
