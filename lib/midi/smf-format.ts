import {
  DEFAULT_SMF_LIMITS,
  SmfParseError,
  type MidiChannelEvent,
  type MidiDivision,
  type SmfParseLimits,
  type SmfFormat,
} from "./types";

export const HEADER_CHUNK = 0x4d546864;
export const TRACK_CHUNK = 0x4d54726b;
export const MAX_VLQ = 0x0fffffff;

export function smfLimits(requested: Partial<SmfParseLimits> = {}): SmfParseLimits {
  const result = { ...DEFAULT_SMF_LIMITS };
  for (const key of Object.keys(result) as (keyof SmfParseLimits)[]) {
    const value = requested[key] ?? result[key];
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Invalid SMF limit");
    result[key] = Math.min(result[key], value);
  }
  return result;
}

export function validateTrackCount(
  format: number,
  count: number,
  limits: SmfParseLimits = DEFAULT_SMF_LIMITS,
): asserts format is SmfFormat {
  if (format !== 0 && format !== 1 && format !== 2) {
    throw new SmfParseError("UNSUPPORTED_FORMAT", "Unsupported SMF format");
  }
  if (count > limits.maxTracks) {
    throw new SmfParseError("TOO_MANY_TRACKS", "Too many MIDI tracks");
  }
  if (!Number.isInteger(count) || count < 1 || (format === 0 && count !== 1)) {
    throw new SmfParseError("INVALID_HEADER", "Invalid track count for the SMF format");
  }
}

export function validateDivision(
  division: number | { frameCode: number; ticksPerFrame: number },
): asserts division is MidiDivision {
  if (typeof division === "number") {
    if (!Number.isInteger(division) || division < 1 || division > 0x7fff) {
      throw new SmfParseError("INVALID_HEADER", "Invalid ticks per quarter note");
    }
  } else if (
    ![-24, -25, -29, -30].includes(division.frameCode) ||
    !Number.isInteger(division.ticksPerFrame) ||
    division.ticksPerFrame < 1 ||
    division.ticksPerFrame > 255
  ) {
    throw new SmfParseError("UNSUPPORTED_TIME_DIVISION", "Invalid SMPTE time division");
  }
}

export function validateTempo(us: number) {
  if (!Number.isInteger(us) || us < 1 || us > 0xffffff) throw new RangeError("Invalid MIDI tempo");
}

export const META_MIN_LENGTH: Readonly<Record<number, number>> = {
  0x00: 2,
  0x20: 1,
  0x21: 1,
  0x51: 3,
  0x54: 5,
  0x58: 4,
  0x59: 2,
  0x7f: 1,
};

export function validateMeta(type: number, data: Uint8Array) {
  // SMF 1.0第4章では既知のメタにも末尾の拡張を認める。終端はトラック側で処理する。
  if (
    !Number.isInteger(type) ||
    type < 0 ||
    type > 127 ||
    type === 0x2f ||
    data.length < (META_MIN_LENGTH[type] ?? 0)
  ) {
    throw new SmfParseError("INVALID_EVENT", "Invalid MIDI meta event type or length");
  }
  if (type === 0x51 && readTempo(data) === 0) {
    throw new SmfParseError("INVALID_EVENT", "MIDI tempo must be positive");
  }
  if (type === 0x58 && data[0] === 0) {
    throw new SmfParseError("INVALID_EVENT", "Time signature numerator must be positive");
  }
  if (type === 0x20 && data[0] > 15) {
    throw new SmfParseError("INVALID_EVENT", "Invalid MIDI channel prefix");
  }
  if (type === 0x59 && ((data[0] > 7 && data[0] < 249) || data[1] > 1)) {
    throw new SmfParseError("INVALID_EVENT", "Invalid MIDI key signature");
  }
  if (type === 0x54) {
    const [hour, minute, second, frame, fraction] = data;
    // 時の上位2ビットにMTCのフレームレート、末尾に1/100フレームを記録する。
    const rate = hour >>> 5;
    const fps = [24, 25, 30, 30][rate];
    if (
      !fps ||
      (hour & 31) >= 24 ||
      minute >= 60 ||
      second >= 60 ||
      frame >= fps ||
      // SMPTE ST 12-1のドロップフレームは10分の倍数を除く各分の先頭2番号を飛ばす。
      (rate === 2 && minute % 10 !== 0 && second === 0 && frame < 2) ||
      fraction >= 100
    ) {
      throw new SmfParseError("INVALID_EVENT", "Invalid SMPTE offset");
    }
  }
  if (
    type === 0x7f &&
    (data[0] > 127 || (data[0] === 0 && (data.length < 3 || data[1] > 127 || data[2] > 127)))
  ) {
    throw new SmfParseError("INVALID_EVENT", "Invalid sequencer-specific manufacturer ID");
  }
}

function channelValue(value: number, max = 127, min = 0) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new SmfParseError("INVALID_EVENT", "MIDI channel value out of range");
}

export function validateChannelEvent(event: MidiChannelEvent) {
  channelValue(event.channel, 15);
  switch (event.type) {
    case "noteOn":
    case "noteOff":
      channelValue(event.pitch);
      channelValue(event.velocity);
      return;
    case "polyPressure":
      channelValue(event.pitch);
      channelValue(event.pressure);
      return;
    case "cc":
      channelValue(event.controller);
      channelValue(event.value);
      return;
    case "programChange":
      channelValue(event.program);
      return;
    case "channelPressure":
      channelValue(event.pressure);
      return;
    case "pitchBend":
      channelValue(event.value, 8191, -8192);
      return;
    default:
      throw new SmfParseError("INVALID_EVENT", "Unknown MIDI channel event");
  }
}

export function readTempo(data: Uint8Array): number {
  return (data[0] << 16) | (data[1] << 8) | data[2];
}

export function sysexContinues(open: boolean, status: number, data: Uint8Array): boolean {
  if (status === 0xf7 && !open) return false;
  if (status !== (open ? 0xf7 : 0xf0)) {
    throw new SmfParseError("INVALID_SYSEX", "Expected a SysEx continuation");
  }
  const terminated = data.at(-1) === 0xf7;
  const end = terminated ? data.length - 1 : data.length;
  for (let i = 0; i < end; i++) {
    if (data[i] >= 0x80) throw new SmfParseError("INVALID_SYSEX", "Invalid SysEx data");
  }
  return !terminated;
}

export function requireClosedSysex(open: boolean) {
  if (open) throw new SmfParseError("INVALID_SYSEX", "Unterminated SysEx message");
}

export class SmfEventBudget {
  private events = 0;
  private notes = 0;

  constructor(private readonly limits: SmfParseLimits) {}

  event() {
    if (++this.events > this.limits.maxEvents) {
      throw new SmfParseError("TOO_MANY_EVENTS", "Too many MIDI events");
    }
  }

  note() {
    if (++this.notes > this.limits.maxNotes) {
      throw new SmfParseError("TOO_MANY_NOTES", "Too many MIDI notes");
    }
  }
}
