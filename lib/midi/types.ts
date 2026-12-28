export type SmfFormat = 0 | 1 | 2;

export interface SmpteDivision {
  readonly frameCode: -24 | -25 | -29 | -30;
  readonly ticksPerFrame: number;
}

/** 数値は四分音符単位の分解能。SMPTEではテンポにかかわらずtickの長さが一定になる。 */
export type MidiDivision = number | SmpteDivision;

export type MidiChannelEvent = {
  readonly tick: number;
  readonly channel: number;
} & (
  | { readonly type: "noteOn"; readonly pitch: number; readonly velocity: number }
  | { readonly type: "noteOff"; readonly pitch: number; readonly velocity: number }
  | { readonly type: "polyPressure"; readonly pitch: number; readonly pressure: number }
  | { readonly type: "cc"; readonly controller: number; readonly value: number }
  | { readonly type: "programChange"; readonly program: number }
  | { readonly type: "channelPressure"; readonly pressure: number }
  | { readonly type: "pitchBend"; readonly value: number }
);

export interface MidiMetaEvent {
  readonly type: "meta";
  readonly tick: number;
  readonly metaType: number;
  readonly data: Uint8Array;
}

export type MidiEvent =
  | MidiChannelEvent
  | MidiMetaEvent
  | {
      readonly type: "sysex";
      readonly tick: number;
      readonly status: 0xf0 | 0xf7;
      readonly data: Uint8Array;
    };

export interface MidiEventTrack {
  /** 同一tickでは配列順を保つ。終端メタはendTickで一意に表す。 */
  readonly events: readonly MidiEvent[];
  readonly endTick: number;
}

export interface SmfChunk {
  readonly beforeTrack: number;
  readonly id: number;
  readonly data: Uint8Array;
}

export interface MidiDocument {
  readonly format: SmfFormat;
  readonly division: MidiDivision;
  readonly tracks: readonly MidiEventTrack[];
  readonly headerExtension?: Uint8Array;
  readonly extraChunks?: readonly SmfChunk[];
}

export interface MidiTempoEvent {
  readonly tick: number;
  readonly time: number;
  readonly microsecondsPerQuarter: number;
  readonly bpm: number;
}

export interface MidiTimeSignatureEvent {
  readonly tick: number;
  readonly time: number;
  readonly numerator: number;
  readonly denominator: number;
  readonly clocksPerClick: number;
  readonly thirtySecondNotesPerQuarter: number;
}

export type MidiTuning =
  | {
      readonly kind: "octave";
      readonly realtime: boolean;
      readonly channels: number;
      readonly cents: readonly number[];
    }
  | {
      readonly kind: "notes";
      readonly realtime: boolean;
      readonly program: number;
      readonly changes: readonly { key: number; cents: number }[];
    }
  | {
      readonly kind: "part";
      readonly channel: number;
      readonly start: number;
      readonly cents: readonly number[];
    };

export type MidiPartControl = {
  readonly type: "part";
  readonly channel: number;
  readonly parameter: "mono" | "shift" | "randomPan";
  readonly value: number;
};

export type MidiMasterControl = {
  readonly type: "master";
  readonly parameter: "volume" | "balance" | "pan" | "fineTune" | "coarseTune";
  readonly value: number;
};

export type MidiSystemMode = "gm" | "gm2" | "gs" | "xg";

export interface MidiNote {
  readonly id: number;
  readonly onIndex: number;
  readonly offTrackIndex: number | null;
  readonly offIndex: number | null;
  readonly trackIndex: number;
  readonly port: number;
  readonly channel: number;
  readonly isDrum: boolean;
  readonly pitch: number;
  readonly velocity: number;
  readonly startTick: number;
  readonly durationTicks: number;
  readonly startTime: number;
  readonly duration: number;
}

export interface MidiInitialChannel {
  readonly mode: MidiSystemMode;
  readonly trackIndex: number;
  readonly bankSelectMsb: number;
  readonly bankSelectLsb: number;
  readonly port: number;
  readonly channel: number;
  readonly isDrum: boolean;
  readonly bank: number;
  readonly program: number;
  readonly volume: number;
  readonly pan: number;
}

export type MidiControlEvent = Extract<MidiChannelEvent, { type: "cc" }> & {
  readonly time: number;
};
export type MidiPitchBend = Extract<MidiChannelEvent, { type: "pitchBend" }> & {
  readonly time: number;
};
export type MidiChannelPressure = Extract<MidiChannelEvent, { type: "channelPressure" }> & {
  readonly time: number;
};
export type MidiPolyPressure = Extract<MidiChannelEvent, { type: "polyPressure" }> & {
  readonly time: number;
};

export type MidiSequenceEvent = { readonly trackIndex: number; readonly port: number } & (
  | {
      readonly type: "tuning";
      readonly tick: number;
      readonly time: number;
      readonly tuning: MidiTuning;
    }
  | (MidiPartControl & { readonly tick: number; readonly time: number })
  | (MidiMasterControl & { readonly tick: number; readonly time: number })
  | {
      readonly type: "systemReset";
      readonly tick: number;
      readonly time: number;
      readonly mode: MidiSystemMode;
    }
  | {
      readonly type: "partMode";
      readonly tick: number;
      readonly time: number;
      readonly channel: number;
      readonly isDrum: boolean;
      readonly resetControllers: boolean;
    }
  | {
      readonly type: "noteOn";
      readonly tick: number;
      readonly time: number;
      readonly note: MidiNote;
      readonly bank: number;
      readonly bankMsb: number;
      readonly bankLsb: number;
      readonly program: number;
    }
  | {
      readonly type: "noteOff";
      readonly tick: number;
      readonly time: number;
      readonly note: MidiNote;
    }
  | {
      readonly type: "unmatchedNoteOff";
      readonly tick: number;
      readonly time: number;
      readonly channel: number;
      readonly pitch: number;
    }
  | MidiControlEvent
  | MidiPitchBend
  | MidiChannelPressure
  | MidiPolyPressure
);

export interface MidiTrack {
  readonly index: number;
  readonly name: string;
  readonly endTick: number;
  readonly notes: readonly MidiNote[];
}

export interface MidiSong {
  readonly document: MidiDocument;
  readonly format: SmfFormat;
  readonly ppq: number | null;
  readonly tracks: readonly MidiTrack[];
  readonly sequence: readonly MidiSequenceEvent[];
  /** 最初の発音時点の状態。ポート、チャンネル番号の順。 */
  readonly initialChannels: readonly MidiInitialChannel[];
  readonly tempos: readonly MidiTempoEvent[];
  readonly timeSignatures: readonly MidiTimeSignatureEvent[];
  readonly durationTicks: number;
  readonly durationSeconds: number;
  readonly diagnostics: {
    readonly unmatchedNoteOffs: number;
    readonly unclosedNotes: number;
    readonly misplacedTempoEvents: number;
    readonly misplacedMetaEvents: number;
  };
}

export interface MidiSongSummary {
  format: SmfFormat;
  ppq: number | null;
  durationTicks: number;
  durationSeconds: number;
  durationMs: number;
  initialBpm: number;
  minBpm: number;
  maxBpm: number;
  trackCount: number;
  noteCount: number;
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

/** 演奏先を1つの番号で扱う。SMFのチャンネル番号はポートごとに0 ~ 15。 */
export function midiChannelIndex(channel: number, port = 0): number {
  return port * 16 + channel;
}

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
  | "INVALID_RUNNING_STATUS"
  | "INVALID_TRACK"
  | "INVALID_EVENT"
  | "INVALID_SYSEX"
  | "PATTERN_REQUIRED"
  | "DURATION_TOO_LONG";

export class SmfParseError extends Error {
  readonly code: SmfParseErrorCode;

  constructor(code: SmfParseErrorCode, message: string) {
    super(message);
    this.name = "SmfParseError";
    this.code = code;
  }
}
