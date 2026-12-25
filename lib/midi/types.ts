export type SmfFormat = 0 | 1 | 2;

export interface MidiTempoEvent {
  tick: number;
  time: number;
  microsecondsPerQuarter: number;
  bpm: number;
}

export interface MidiTimeSignatureEvent {
  tick: number;
  time: number;
  numerator: number;
  denominator: number;
  clocksPerClick: number;
  thirtySecondNotesPerQuarter: number;
}

export interface MidiNote {
  id: number;
  channel: number;
  pitch: number;
  velocity: number;
  startTick: number;
  durationTicks: number;
  startTime: number;
  duration: number;
}

export interface MidiProgramChange {
  tick: number;
  time: number;
  channel: number;
  bankMsb: number;
  bankLsb: number;
  program: number;
}

export interface MidiControlEvent {
  tick: number;
  time: number;
  channel: number;
  controller: number;
  value: number;
}

export interface MidiPitchBend {
  tick: number;
  time: number;
  channel: number;
  /** -8192 ~ 8191 (0 が中央) */
  value: number;
}

export interface MidiChannelPressure {
  tick: number;
  time: number;
  channel: number;
  pressure: number;
}

export interface MidiTrack {
  index: number;
  name: string;
  notes: MidiNote[];
  programChanges: MidiProgramChange[];
  controlChanges: MidiControlEvent[];
  pitchBends: MidiPitchBend[];
  channelPressures: MidiChannelPressure[];
}

export interface MidiSong {
  format: SmfFormat;
  ppq: number;
  tracks: MidiTrack[];
  tempos: MidiTempoEvent[];
  timeSignatures: MidiTimeSignatureEvent[];
  durationTicks: number;
  durationSeconds: number;
}

export interface MidiPresetRef {
  /** GMドラムチャンネル (ch9) は SoundFont 2 規約に従い bank=128 とする */
  bank: number;
  program: number;
  soundFontFile: string;
}

export interface MidiSongSummary {
  format: SmfFormat;
  ppq: number;
  durationTicks: number;
  durationSeconds: number;
  durationMs: number;
  initialBpm: number;
  minBpm: number;
  maxBpm: number;
  trackCount: number;
  noteCount: number;
  usedPresets: MidiPresetRef[];
}

export interface SmfParseLimits {
  maxBytes: number;
  maxTracks: number;
  maxNotes: number;
  maxEvents: number;
}

export const DEFAULT_SMF_LIMITS: Readonly<SmfParseLimits> = {
  maxBytes: 2 * 1024 * 1024,
  maxTracks: 128,
  maxNotes: 200_000,
  maxEvents: 1_000_000,
};

export const DEFAULT_MICROSECONDS_PER_QUARTER = 500_000;
export const GM_DRUM_CHANNEL = 9;
export const SF2_DRUM_BANK = 128;

export type SmfParseErrorCode =
  | "FILE_TOO_LARGE"
  | "INVALID_HEADER"
  | "UNSUPPORTED_FORMAT"
  | "UNSUPPORTED_TIME_DIVISION"
  | "TOO_MANY_TRACKS"
  | "TOO_MANY_NOTES"
  | "TOO_MANY_EVENTS"
  | "MALFORMED_VLQ"
  | "UNEXPECTED_EOF"
  | "INVALID_RUNNING_STATUS";

export class SmfParseError extends Error {
  readonly code: SmfParseErrorCode;

  constructor(code: SmfParseErrorCode, message: string) {
    super(message);
    this.name = "SmfParseError";
    this.code = code;
  }
}
