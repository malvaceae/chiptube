import {
  HEADER_CHUNK,
  MAX_VLQ,
  TRACK_CHUNK,
  SmfEventBudget,
  requireClosedSysex,
  smfLimits,
  sysexContinues,
  validateChannelEvent,
  validateDivision,
  validateMeta,
  validateTrackCount,
} from "./smf-format";
import {
  SmfParseError,
  type MidiChannelEvent,
  type MidiDocument,
  type MidiEventTrack,
  type MidiSong,
  type SmfParseLimits,
} from "./types";

function inRange(value: number, max: number): number {
  if (!Number.isInteger(value) || value < 0 || value > max)
    throw new RangeError("MIDI value out of range");
  return value;
}

function appendVlq(bytes: { push(n: number): void }, n: number) {
  inRange(n, MAX_VLQ);
  if (n >= 0x200000) bytes.push((n >>> 21) | 0x80);
  if (n >= 0x4000) bytes.push(((n >>> 14) & 127) | 0x80);
  if (n >= 0x80) bytes.push(((n >>> 7) & 127) | 0x80);
  bytes.push(n & 127);
}

class Writer {
  private bytes = new Uint8Array(0);
  private size = 0;
  private running = 0;
  private readonly budget: SmfEventBudget;

  constructor(private readonly limits: SmfParseLimits) {
    this.budget = new SmfEventBudget(limits);
  }

  private reserve(count: number) {
    const needed = this.size + count;
    if (needed > this.limits.maxBytes)
      throw new SmfParseError("FILE_TOO_LARGE", "Encoded MIDI exceeds the size limit");
    if (needed <= this.bytes.length) return;
    const next = new Uint8Array(
      Math.min(this.limits.maxBytes, Math.max(256, needed, this.bytes.length * 2)),
    );
    next.set(this.bytes);
    this.bytes = next;
  }

  push(n: number) {
    this.reserve(1);
    this.bytes[this.size++] = n;
  }

  private uint16(n: number) {
    this.push(n >>> 8);
    this.push(n & 255);
  }

  private uint32(n: number) {
    this.uint16(n >>> 16);
    this.uint16(n & 0xffff);
  }

  private append(data: Uint8Array) {
    this.reserve(data.byteLength);
    this.bytes.set(data, this.size);
    this.size += data.length;
  }

  private message(status: number, a: number, b?: number) {
    if (status !== this.running) this.push(status);
    this.running = status;
    this.push(a);
    if (b !== undefined) this.push(b);
  }

  private channelEvent(event: MidiChannelEvent) {
    validateChannelEvent(event);
    const ch = event.channel;
    switch (event.type) {
      case "noteOn":
        if (event.velocity > 0) this.budget.note();
        this.message(0x90 | ch, event.pitch, event.velocity);
        break;
      case "noteOff":
        this.message(0x80 | ch, event.pitch, event.velocity);
        break;
      case "polyPressure":
        this.message(0xa0 | ch, event.pitch, event.pressure);
        break;
      case "cc":
        this.message(0xb0 | ch, event.controller, event.value);
        break;
      case "programChange":
        this.message(0xc0 | ch, event.program);
        break;
      case "channelPressure":
        this.message(0xd0 | ch, event.pressure);
        break;
      case "pitchBend": {
        const raw = event.value + 8192;
        this.message(0xe0 | ch, raw & 127, raw >>> 7);
        break;
      }
    }
  }

  private track(track: MidiEventTrack) {
    this.uint32(TRACK_CHUNK);
    const lengthOffset = this.size;
    this.uint32(0);
    this.running = 0;
    let tick = 0;
    let openSysex = false;
    for (const ev of track.events) {
      this.budget.event();
      appendVlq(this, ev.tick - tick);
      tick = ev.tick;
      if (ev.type === "meta" || ev.type === "sysex") {
        this.running = 0;
        if (ev.type === "meta") {
          validateMeta(ev.metaType, ev.data);
          this.push(0xff);
          this.push(ev.metaType);
        } else {
          openSysex = sysexContinues(openSysex, ev.status, ev.data);
          this.push(ev.status);
        }
        appendVlq(this, ev.data.length);
        this.append(ev.data);
      } else {
        requireClosedSysex(openSysex);
        this.channelEvent(ev);
      }
    }
    requireClosedSysex(openSysex);
    this.budget.event();
    appendVlq(this, track.endTick - tick);
    this.push(0xff);
    this.push(0x2f);
    this.push(0);
    new DataView(this.bytes.buffer).setUint32(lengthOffset, this.size - lengthOffset - 4);
  }

  write(doc: MidiDocument) {
    const { format, division, tracks, headerExtension, extraChunks = [] } = doc;
    validateTrackCount(format, tracks.length, this.limits);
    validateDivision(division);
    this.uint32(HEADER_CHUNK);
    this.uint32(6 + (headerExtension?.length ?? 0));
    this.uint16(format);
    this.uint16(tracks.length);
    this.uint16(
      typeof division === "number"
        ? division
        : ((division.frameCode & 255) << 8) | division.ticksPerFrame,
    );
    if (headerExtension) this.append(headerExtension);

    let extra = 0;
    for (let index = 0; index <= tracks.length; index++) {
      while (extraChunks[extra]?.beforeTrack === index) {
        const { id, data } = extraChunks[extra++];
        if (id === HEADER_CHUNK || id === TRACK_CHUNK)
          throw new RangeError("Reserved MIDI chunk ID");
        this.uint32(inRange(id, 0xffffffff));
        this.uint32(data.length);
        this.append(data);
      }
      if (index < tracks.length) this.track(tracks[index]);
    }
    if (extra !== extraChunks.length) throw new RangeError("Invalid MIDI chunk position");
  }

  finish(): Uint8Array<ArrayBuffer> {
    return this.bytes.length === this.size ? this.bytes : this.bytes.slice(0, this.size);
  }
}

export function encodeVlq(value: number): number[] {
  const bytes: number[] = [];
  appendVlq(bytes, value);
  return bytes;
}

export function encodeSmf(
  input: MidiDocument | MidiSong,
  customLimits?: Partial<SmfParseLimits>,
): Uint8Array<ArrayBuffer> {
  const writer = new Writer(smfLimits(customLimits));
  writer.write("document" in input ? input.document : input);
  return writer.finish();
}
