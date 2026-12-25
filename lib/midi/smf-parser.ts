import { TempoMap, type RawTempoChange } from "./tempo";
import {
  DEFAULT_SMF_LIMITS,
  GM_DRUM_CHANNEL,
  SF2_DRUM_BANK,
  SmfParseError,
  type MidiChannelPressure,
  type MidiControlEvent,
  type MidiNote,
  type MidiPitchBend,
  type MidiPresetRef,
  type MidiProgramChange,
  type MidiSong,
  type MidiSongSummary,
  type MidiTimeSignatureEvent,
  type MidiTrack,
  type SmfFormat,
  type SmfParseLimits,
} from "./types";

const MTHD_BYTES = [0x4d, 0x54, 0x68, 0x64] as const;
const MTRK_BYTES = [0x4d, 0x54, 0x72, 0x6b] as const;

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const latin1Decoder = new TextDecoder("latin1");

interface RawTimeSignature {
  tick: number;
  numerator: number;
  denominator: number;
  clocksPerClick: number;
  thirtySecondNotesPerQuarter: number;
}

interface PendingNote {
  id: number;
  channel: number;
  pitch: number;
  velocity: number;
  startTick: number;
}

function toUint8Array(input: Uint8Array | ArrayBuffer): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}

function matchesTag(bytes: Uint8Array, offset: number, tag: readonly number[]): boolean {
  if (offset + 4 > bytes.length) return false;
  return (
    bytes[offset] === tag[0] &&
    bytes[offset + 1] === tag[1] &&
    bytes[offset + 2] === tag[2] &&
    bytes[offset + 3] === tag[3]
  );
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readVlq(bytes: Uint8Array, startOffset: number, endOffset: number): [number, number] {
  let value = 0;
  let offset = startOffset;

  for (let i = 0; i < 4; i++) {
    if (offset >= endOffset) {
      throw new SmfParseError("UNEXPECTED_EOF", "Unexpected end of track while reading VLQ");
    }
    const byte = bytes[offset++];
    value = (value << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) {
      return [value, offset];
    }
  }

  throw new SmfParseError("MALFORMED_VLQ", "Variable-length quantity exceeds 4 bytes");
}

function decodeTrackName(bytes: Uint8Array): string {
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    return latin1Decoder.decode(bytes);
  }
}

export function isSmfHeader(input: Uint8Array | ArrayBuffer): boolean {
  const bytes = toUint8Array(input);
  if (bytes.length < 14) return false;
  if (!matchesTag(bytes, 0, MTHD_BYTES)) return false;
  const headerLength = readUint32BE(bytes, 4);
  return headerLength >= 6 && 8 + headerLength <= bytes.length;
}

export function resolveSoundFontFile(bank: number, program: number): string {
  if (bank === SF2_DRUM_BANK) {
    return "8000.sf2";
  }
  const clampedBank = bank & 0x7f;
  const clampedProgram = program & 0x7f;
  return `${clampedBank.toString(16).padStart(2, "0")}${clampedProgram.toString(16).padStart(2, "0")}.sf2`;
}

export function parseSmf(
  input: Uint8Array | ArrayBuffer,
  customLimits?: Partial<SmfParseLimits>,
): MidiSong {
  const bytes = toUint8Array(input);
  const limits: SmfParseLimits = { ...DEFAULT_SMF_LIMITS, ...customLimits };

  if (bytes.length > limits.maxBytes) {
    throw new SmfParseError(
      "FILE_TOO_LARGE",
      `SMF size ${bytes.length} bytes exceeds limit of ${limits.maxBytes} bytes`,
    );
  }

  if (bytes.length < 14 || !matchesTag(bytes, 0, MTHD_BYTES)) {
    throw new SmfParseError("INVALID_HEADER", "Missing or invalid MThd header");
  }

  const headerLength = readUint32BE(bytes, 4);
  if (headerLength < 6 || 8 + headerLength > bytes.length) {
    throw new SmfParseError("INVALID_HEADER", "Truncated or invalid MThd chunk length");
  }

  const rawFormat = readUint16BE(bytes, 8);
  if (rawFormat !== 0 && rawFormat !== 1 && rawFormat !== 2) {
    throw new SmfParseError("UNSUPPORTED_FORMAT", `Unsupported SMF format: ${rawFormat}`);
  }
  const format: SmfFormat = rawFormat;

  const declaredTrackCount = readUint16BE(bytes, 10);
  if (declaredTrackCount > limits.maxTracks) {
    throw new SmfParseError(
      "TOO_MANY_TRACKS",
      `Track count ${declaredTrackCount} exceeds limit of ${limits.maxTracks}`,
    );
  }

  const rawDivision = readUint16BE(bytes, 12);
  if ((rawDivision & 0x8000) !== 0) {
    throw new SmfParseError("UNSUPPORTED_TIME_DIVISION", "SMPTE time division is not supported");
  }
  if (rawDivision === 0) {
    throw new SmfParseError("INVALID_HEADER", "Ticks per quarter note (PPQ) must be positive");
  }
  const ppq = rawDivision;

  const rawTempos: RawTempoChange[] = [];
  const rawTimeSignatures: RawTimeSignature[] = [];
  const tracks: MidiTrack[] = [];

  let offset = 8 + headerLength;
  let totalEvents = 0;
  let totalNotes = 0;
  let nextNoteId = 1;
  let maxTick = 0;

  while (offset + 8 <= bytes.length) {
    const isTrack = matchesTag(bytes, offset, MTRK_BYTES);
    const chunkLength = readUint32BE(bytes, offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkLength;

    if (chunkEnd > bytes.length) {
      throw new SmfParseError("UNEXPECTED_EOF", "Chunk length exceeds remaining file bytes");
    }

    offset = chunkEnd;

    if (!isTrack) {
      continue;
    }

    if (tracks.length >= limits.maxTracks) {
      throw new SmfParseError(
        "TOO_MANY_TRACKS",
        `Track count exceeds limit of ${limits.maxTracks}`,
      );
    }

    const trackIndex = tracks.length;
    let trackName = "";
    const notes: MidiNote[] = [];
    const programChanges: MidiProgramChange[] = [];
    const controlChanges: MidiControlEvent[] = [];
    const pitchBends: MidiPitchBend[] = [];
    const channelPressures: MidiChannelPressure[] = [];

    const bankMsb = new Uint8Array(16);
    const bankLsb = new Uint8Array(16);
    const activeNotes = new Map<number, PendingNote[]>();

    let cursor = chunkStart;
    let tick = 0;
    let runningStatus = 0;

    while (cursor < chunkEnd) {
      const [deltaTicks, afterDelta] = readVlq(bytes, cursor, chunkEnd);
      cursor = afterDelta;
      tick += deltaTicks;

      if (cursor >= chunkEnd) {
        throw new SmfParseError("UNEXPECTED_EOF", "Unexpected end of track after delta-time");
      }

      totalEvents++;
      if (totalEvents > limits.maxEvents) {
        throw new SmfParseError(
          "TOO_MANY_EVENTS",
          `Event count exceeds limit of ${limits.maxEvents}`,
        );
      }

      let statusByte = bytes[cursor];
      if ((statusByte & 0x80) !== 0) {
        cursor++;
        if (statusByte < 0xf0) {
          runningStatus = statusByte;
        } else {
          // SMF 1.0 仕様により SysEx / Meta はランニングステータスを解除する
          runningStatus = 0;
        }
      } else {
        if (runningStatus === 0) {
          throw new SmfParseError(
            "INVALID_RUNNING_STATUS",
            `Data byte 0x${statusByte.toString(16)} encountered without running status`,
          );
        }
        statusByte = runningStatus;
      }

      if (statusByte === 0xff) {
        if (cursor >= chunkEnd) {
          throw new SmfParseError("UNEXPECTED_EOF", "Unexpected end of track in meta event");
        }
        const metaType = bytes[cursor++];
        const [metaLength, metaStart] = readVlq(bytes, cursor, chunkEnd);
        const metaEnd = metaStart + metaLength;
        if (metaEnd > chunkEnd) {
          throw new SmfParseError("UNEXPECTED_EOF", "Meta event length exceeds track boundary");
        }
        cursor = metaEnd;

        if (metaType === 0x03 && trackName === "") {
          trackName = decodeTrackName(bytes.subarray(metaStart, metaEnd));
        } else if (metaType === 0x51 && metaLength === 3) {
          const usPerQuarter =
            (bytes[metaStart] << 16) | (bytes[metaStart + 1] << 8) | bytes[metaStart + 2];
          if (usPerQuarter > 0) {
            rawTempos.push({ tick, microsecondsPerQuarter: usPerQuarter });
          }
        } else if (metaType === 0x58 && metaLength === 4) {
          rawTimeSignatures.push({
            tick,
            numerator: bytes[metaStart],
            denominator: 1 << bytes[metaStart + 1],
            clocksPerClick: bytes[metaStart + 2],
            thirtySecondNotesPerQuarter: bytes[metaStart + 3],
          });
        } else if (metaType === 0x2f) {
          break;
        }
        continue;
      }

      if (statusByte === 0xf0 || statusByte === 0xf7) {
        const [sysexLength, sysexStart] = readVlq(bytes, cursor, chunkEnd);
        const sysexEnd = sysexStart + sysexLength;
        if (sysexEnd > chunkEnd) {
          throw new SmfParseError("UNEXPECTED_EOF", "SysEx event length exceeds track boundary");
        }
        cursor = sysexEnd;
        continue;
      }

      const eventType = statusByte & 0xf0;
      const channel = statusByte & 0x0f;

      if (eventType === 0xc0 || eventType === 0xd0) {
        if (cursor >= chunkEnd) {
          throw new SmfParseError("UNEXPECTED_EOF", "Unexpected end of track in channel message");
        }
        const data1 = bytes[cursor++] & 0x7f;

        if (eventType === 0xc0) {
          programChanges.push({
            tick,
            time: 0,
            channel,
            bankMsb: bankMsb[channel],
            bankLsb: bankLsb[channel],
            program: data1,
          });
        } else {
          channelPressures.push({
            tick,
            time: 0,
            channel,
            pressure: data1,
          });
        }
        continue;
      }

      if (cursor + 2 > chunkEnd) {
        throw new SmfParseError("UNEXPECTED_EOF", "Unexpected end of track in channel message");
      }
      const data1 = bytes[cursor++] & 0x7f;
      const data2 = bytes[cursor++] & 0x7f;

      if (eventType === 0x90 && data2 > 0) {
        totalNotes++;
        if (totalNotes > limits.maxNotes) {
          throw new SmfParseError(
            "TOO_MANY_NOTES",
            `Note count exceeds limit of ${limits.maxNotes}`,
          );
        }

        const key = (channel << 7) | data1;
        let queue = activeNotes.get(key);
        if (!queue) {
          queue = [];
          activeNotes.set(key, queue);
        }
        queue.push({
          id: nextNoteId++,
          channel,
          pitch: data1,
          velocity: data2,
          startTick: tick,
        });
      } else if (eventType === 0x80 || (eventType === 0x90 && data2 === 0)) {
        const key = (channel << 7) | data1;
        const queue = activeNotes.get(key);
        const pending = queue?.shift();
        if (pending) {
          notes.push({
            id: pending.id,
            channel: pending.channel,
            pitch: pending.pitch,
            velocity: pending.velocity,
            startTick: pending.startTick,
            durationTicks: Math.max(0, tick - pending.startTick),
            startTime: 0,
            duration: 0,
          });
        }
      } else if (eventType === 0xb0) {
        if (data1 === 0) {
          bankMsb[channel] = data2;
        } else if (data1 === 32) {
          bankLsb[channel] = data2;
        }
        controlChanges.push({
          tick,
          time: 0,
          channel,
          controller: data1,
          value: data2,
        });
      } else if (eventType === 0xe0) {
        const raw14 = (data2 << 7) | data1;
        pitchBends.push({
          tick,
          time: 0,
          channel,
          value: raw14 - 8192,
        });
      }
      // 0xA0 (Polyphonic Key Pressure) は読み飛ばす
    }

    // 閉じられなかったノートはトラック終端で閉じる
    for (const queue of activeNotes.values()) {
      for (const pending of queue) {
        notes.push({
          id: pending.id,
          channel: pending.channel,
          pitch: pending.pitch,
          velocity: pending.velocity,
          startTick: pending.startTick,
          durationTicks: Math.max(0, tick - pending.startTick),
          startTime: 0,
          duration: 0,
        });
      }
    }

    notes.sort((a, b) => a.startTick - b.startTick || a.pitch - b.pitch || a.id - b.id);

    if (tick > maxTick) {
      maxTick = tick;
    }

    tracks.push({
      index: trackIndex,
      name: trackName,
      notes,
      programChanges,
      controlChanges,
      pitchBends,
      channelPressures,
    });
  }

  const tempoMap = new TempoMap(ppq, rawTempos);

  const sortedTimeSigs = [...rawTimeSignatures].sort((a, b) => a.tick - b.tick);
  const timeSignatures: MidiTimeSignatureEvent[] = [];
  for (const ts of sortedTimeSigs) {
    const prev = timeSignatures[timeSignatures.length - 1];
    const event: MidiTimeSignatureEvent = {
      ...ts,
      time: tempoMap.tickToSeconds(ts.tick),
    };
    if (prev && prev.tick === ts.tick) {
      timeSignatures[timeSignatures.length - 1] = event;
    } else {
      timeSignatures.push(event);
    }
  }
  if (timeSignatures.length === 0 || timeSignatures[0].tick > 0) {
    timeSignatures.unshift({
      tick: 0,
      time: 0,
      numerator: 4,
      denominator: 4,
      clocksPerClick: 24,
      thirtySecondNotesPerQuarter: 8,
    });
  }

  for (const track of tracks) {
    for (const note of track.notes) {
      const startTime = tempoMap.tickToSeconds(note.startTick);
      const endTick = note.startTick + note.durationTicks;
      const endTime = tempoMap.tickToSeconds(endTick);
      note.startTime = startTime;
      note.duration = Math.max(0, endTime - startTime);
      if (endTick > maxTick) {
        maxTick = endTick;
      }
    }
    for (const pc of track.programChanges) {
      pc.time = tempoMap.tickToSeconds(pc.tick);
    }
    for (const cc of track.controlChanges) {
      cc.time = tempoMap.tickToSeconds(cc.tick);
    }
    for (const pb of track.pitchBends) {
      pb.time = tempoMap.tickToSeconds(pb.tick);
    }
    for (const cp of track.channelPressures) {
      cp.time = tempoMap.tickToSeconds(cp.tick);
    }
  }

  return {
    format,
    ppq,
    tracks,
    tempos: [...tempoMap.events],
    timeSignatures,
    durationTicks: maxTick,
    durationSeconds: tempoMap.tickToSeconds(maxTick),
  };
}

export function summarizeSong(song: MidiSong): MidiSongSummary {
  let noteCount = 0;
  const presetMap = new Map<string, MidiPresetRef>();
  const channelsWithNotes = new Set<number>();
  const channelsWithProgram = new Set<number>();

  const registerPreset = (bank: number, program: number) => {
    const normalizedBank = bank === SF2_DRUM_BANK ? SF2_DRUM_BANK : 0;
    const normalizedProgram = normalizedBank === SF2_DRUM_BANK ? 0 : program & 0x7f;
    const soundFontFile = resolveSoundFontFile(normalizedBank, normalizedProgram);
    if (!presetMap.has(soundFontFile)) {
      presetMap.set(soundFontFile, {
        bank: normalizedBank,
        program: normalizedProgram,
        soundFontFile,
      });
    }
  };

  for (const track of song.tracks) {
    noteCount += track.notes.length;
    for (const note of track.notes) {
      channelsWithNotes.add(note.channel);
    }
    for (const pc of track.programChanges) {
      channelsWithProgram.add(pc.channel);
      if (pc.channel === GM_DRUM_CHANNEL) {
        registerPreset(SF2_DRUM_BANK, 0);
      } else {
        registerPreset(0, pc.program);
      }
    }
  }

  // Program Change 未指定でノートが存在するチャンネルは GM 既定音色 (0 / ドラムは bank 128) を補う
  for (const channel of channelsWithNotes) {
    if (channel === GM_DRUM_CHANNEL) {
      registerPreset(SF2_DRUM_BANK, 0);
    } else if (!channelsWithProgram.has(channel)) {
      registerPreset(0, 0);
    }
  }

  const bpms = song.tempos.map((t) => t.bpm);
  const initialBpm = bpms[0] ?? 120;
  const minBpm = bpms.length > 0 ? Math.min(...bpms) : initialBpm;
  const maxBpm = bpms.length > 0 ? Math.max(...bpms) : initialBpm;

  const usedPresets = [...presetMap.values()].sort(
    (a, b) => a.bank - b.bank || a.program - b.program,
  );

  return {
    format: song.format,
    ppq: song.ppq,
    durationTicks: song.durationTicks,
    durationSeconds: song.durationSeconds,
    durationMs: Math.round(song.durationSeconds * 1000),
    initialBpm,
    minBpm,
    maxBpm,
    trackCount: song.tracks.length,
    noteCount,
    usedPresets,
  };
}
