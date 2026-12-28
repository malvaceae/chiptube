import { createMidiSong } from "./song";
import {
  HEADER_CHUNK,
  TRACK_CHUNK,
  SmfEventBudget,
  requireClosedSysex,
  smfLimits,
  sysexContinues,
  validateDivision,
  validateMeta,
  validateTrackCount,
} from "./smf-format";
import {
  DEFAULT_SMF_LIMITS,
  SmfParseError,
  type MidiChannelEvent,
  type MidiDivision,
  type MidiDocument,
  type MidiEvent,
  type MidiEventTrack,
  type MidiSong,
  type SmfChunk,
  type SmfParseLimits,
} from "./types";

function viewOf(input: Uint8Array | ArrayBuffer): DataView {
  return input instanceof Uint8Array
    ? new DataView(input.buffer, input.byteOffset, input.byteLength)
    : new DataView(input);
}

function headerPresent(view: DataView): boolean {
  if (view.byteLength < 14 || view.getUint32(0) !== HEADER_CHUNK) return false;
  const length = view.getUint32(4);
  return length >= 6 && length <= view.byteLength - 8;
}

export function isSmfHeader(input: Uint8Array | ArrayBuffer): boolean {
  return headerPresent(viewOf(input));
}

function readDivision(value: number): MidiDivision {
  const division =
    value < 0x8000 ? value : { frameCode: (value >>> 8) - 256, ticksPerFrame: value & 255 };
  validateDivision(division);
  return division;
}

class TrackReader {
  private offset = 0;
  private running = 0;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly budget: SmfEventBudget,
  ) {}

  private byte(): number {
    if (this.offset >= this.bytes.length) {
      throw new SmfParseError("UNEXPECTED_EOF", "Unexpected end of MIDI track");
    }
    return this.bytes[this.offset++];
  }

  private dataByte(): number {
    const value = this.byte();
    if (value >= 0x80) throw new SmfParseError("INVALID_EVENT", "Expected a 7-bit MIDI data byte");
    return value;
  }

  private vlq(): number {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const byte = this.byte();
      if (i === 0 && byte === 0x80)
        throw new SmfParseError(
          "MALFORMED_VLQ",
          "Redundant leading group in variable-length quantity",
        );
      value = (value << 7) | (byte & 0x7f);
      if (byte < 0x80) return value;
    }
    throw new SmfParseError("MALFORMED_VLQ", "Variable-length quantity exceeds 4 bytes");
  }

  private payload(): Uint8Array {
    const length = this.vlq();
    const start = this.offset;
    this.offset += length;
    if (this.offset > this.bytes.length) {
      throw new SmfParseError("UNEXPECTED_EOF", "Event exceeds MIDI track boundary");
    }
    return this.bytes.slice(start, this.offset);
  }

  private channelEvent(tick: number, status: number): MidiChannelEvent {
    const channel = status & 15;
    const value = this.dataByte();
    switch (status & 0xf0) {
      case 0x80:
        return { tick, type: "noteOff", channel, pitch: value, velocity: this.dataByte() };
      case 0x90: {
        const velocity = this.dataByte();
        if (velocity > 0) this.budget.note();
        return { tick, type: "noteOn", channel, pitch: value, velocity };
      }
      case 0xa0:
        return { tick, type: "polyPressure", channel, pitch: value, pressure: this.dataByte() };
      case 0xb0:
        return { tick, type: "cc", channel, controller: value, value: this.dataByte() };
      case 0xc0:
        return { tick, type: "programChange", channel, program: value };
      case 0xd0:
        return { tick, type: "channelPressure", channel, pressure: value };
      case 0xe0:
        return { tick, type: "pitchBend", channel, value: ((this.dataByte() << 7) | value) - 8192 };
      default:
        throw new SmfParseError("INVALID_EVENT", "Invalid MIDI channel message");
    }
  }

  read(): MidiEventTrack {
    const events: MidiEvent[] = [];
    let tick = 0;
    let openSysex = false;
    while (this.offset < this.bytes.length) {
      this.budget.event();
      tick += this.vlq();
      let status = this.byte();
      if (status < 0x80) {
        if (!this.running)
          throw new SmfParseError("INVALID_RUNNING_STATUS", "Missing MIDI running status");
        status = this.running;
        this.offset--;
      }
      this.running = status < 0xf0 ? status : 0;
      if (status === 0xff) {
        const metaType = this.dataByte();
        const data = this.payload();
        if (metaType === 0x2f) {
          requireClosedSysex(openSysex);
          if (data.length || this.offset !== this.bytes.length) {
            throw new SmfParseError("INVALID_TRACK", "End of Track must be empty and last");
          }
          return { events, endTick: tick };
        }
        validateMeta(metaType, data);
        events.push({ tick, type: "meta", metaType, data });
      } else if (status === 0xf0 || status === 0xf7) {
        const data = this.payload();
        openSysex = sysexContinues(openSysex, status, data);
        events.push({ tick, type: "sysex", status, data });
      } else {
        if (status >= 0xf0) {
          throw new SmfParseError("INVALID_EVENT", "Unsupported system status in MIDI track");
        }
        requireClosedSysex(openSysex);
        events.push(this.channelEvent(tick, status));
      }
    }
    throw new SmfParseError("INVALID_TRACK", "Missing End of Track");
  }
}

export function parseSmfDocument(
  input: Uint8Array | ArrayBuffer,
  customLimits?: Partial<SmfParseLimits>,
): MidiDocument {
  const limits = smfLimits(customLimits);
  if (input.byteLength > limits.maxBytes)
    throw new SmfParseError("FILE_TOO_LARGE", "MIDI file exceeds the size limit");
  const view = viewOf(input);
  if (!headerPresent(view))
    throw new SmfParseError("INVALID_HEADER", "Missing or invalid MThd header");
  const headerEnd = 8 + view.getUint32(4);
  const format = view.getUint16(8);
  const count = view.getUint16(10);
  validateTrackCount(format, count, limits);
  const division = readDivision(view.getUint16(12));
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const tracks: MidiEventTrack[] = [];
  const extraChunks: SmfChunk[] = [];
  const budget = new SmfEventBudget(limits);
  let offset = headerEnd;
  while (offset < bytes.length) {
    if (bytes.length - offset < 8)
      throw new SmfParseError("UNEXPECTED_EOF", "Incomplete MIDI chunk header");
    const id = view.getUint32(offset);
    const length = view.getUint32(offset + 4);
    const start = offset + 8;
    offset = start + length;
    if (offset > bytes.length)
      throw new SmfParseError("UNEXPECTED_EOF", "MIDI chunk exceeds file boundary");
    if (id === HEADER_CHUNK) throw new SmfParseError("INVALID_HEADER", "Duplicate MIDI header");
    if (id === TRACK_CHUNK) {
      if (tracks.length >= count) {
        throw new SmfParseError("INVALID_TRACK", "More tracks than declared");
      }
      tracks.push(new TrackReader(bytes.subarray(start, offset), budget).read());
    } else {
      extraChunks.push({ beforeTrack: tracks.length, id, data: bytes.slice(start, offset) });
    }
  }
  if (tracks.length !== count)
    throw new SmfParseError("INVALID_TRACK", "Missing declared MIDI track");
  return {
    format,
    division,
    tracks,
    ...(headerEnd > 14 && { headerExtension: bytes.slice(14, headerEnd) }),
    ...(extraChunks.length && { extraChunks }),
  };
}

export function parseSmf(
  input: Uint8Array | ArrayBuffer,
  customLimits?: Partial<SmfParseLimits>,
): MidiSong {
  return createMidiSong(parseSmfDocument(input, customLimits));
}

export async function parseSmfDocumentBlob(
  blob: Blob,
  signal?: AbortSignal,
): Promise<MidiDocument> {
  signal?.throwIfAborted();
  if (blob.size > DEFAULT_SMF_LIMITS.maxBytes) {
    throw new SmfParseError(
      "FILE_TOO_LARGE",
      `File exceeds maximum size of ${DEFAULT_SMF_LIMITS.maxBytes / (1024 * 1024)} MiB.`,
    );
  }
  const buffer = await blob.arrayBuffer();
  signal?.throwIfAborted();
  return parseSmfDocument(buffer);
}

export async function parseSmfBlob(blob: Blob, signal?: AbortSignal): Promise<MidiSong> {
  const document = await parseSmfDocumentBlob(blob, signal);
  signal?.throwIfAborted();
  return createMidiSong(document);
}
