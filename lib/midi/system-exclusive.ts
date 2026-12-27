import {
  GM_DRUM_CHANNEL,
  type MidiEvent,
  type MidiMasterControl,
  type MidiSystemMode,
} from "./types";

type SystemCommand =
  | (MidiMasterControl & { mode?: "gs" | "xg" })
  | { type: "systemReset"; mode: MidiSystemMode }
  | { type: "partMode"; mode: "gs" | "xg"; channel: number; isDrum: boolean };

type Packet = Extract<MidiEvent, { type: "sysex" }>;

// 対応する最長のDT1 (4バイト値、チェックサム、終端を含む) まで。大きなダンプを連結しない。
const MAX_COMMAND_BYTES = 13;

function gsPart(channel: number) {
  return channel === GM_DRUM_CHANNEL ? 0 : channel < GM_DRUM_CHANNEL ? channel + 1 : channel;
}

export function gsPartModeEvent(channel: number, isDrum: boolean): Packet {
  const block = 0x10 + gsPart(channel);
  const value = Number(isDrum);
  const checksum = -(0x40 + block + 0x15 + value) & 127;
  return {
    type: "sysex",
    status: 0xf0,
    tick: 0,
    data: Uint8Array.of(0x41, 0x10, 0x42, 0x12, 0x40, block, 0x15, value, checksum, 0xf7),
  };
}

function universalMaster(bytes: Uint8Array): MidiMasterControl | undefined {
  if (bytes.length !== 7 || bytes[2] !== 4) return;
  const [, , , id, lsb, msb] = bytes;
  const value = msb * 128 + lsb;
  switch (id) {
    case 1:
      return { type: "master", parameter: "volume", value: value / 16383 };
    case 2:
      return {
        type: "master",
        parameter: "balance",
        value: (value - 8192) / (value < 8192 ? 8192 : 8191),
      };
    case 3:
      return { type: "master", parameter: "fineTune", value: ((value - 8192) * 100) / 8192 };
    case 4:
      if (msb >= 40 && msb <= 88)
        return { type: "master", parameter: "coarseTune", value: msb - 64 };
  }
}

function vendorMaster(
  mode: "gs" | "xg",
  parameter: number,
  bytes: Uint8Array,
): SystemCommand | undefined {
  const offset = mode === "gs" ? 7 : 6;
  const length = bytes.length - (mode === "gs" ? 9 : 7);
  if (parameter === 0 && length === 4) {
    // GSとXGは上位から4bitずつ送る。中央は0x400、単位は0.1セント。
    let tune = 0;
    for (let i = offset; i < offset + 4; i++) {
      if (bytes[i] > 15) return;
      tune = tune * 16 + bytes[i];
    }
    if (mode === "gs" ? tune < 24 || tune > 2024 : tune > 2047) return;
    return { type: "master", mode, parameter: "fineTune", value: (tune - 1024) / 10 };
  }
  if (length !== 1) return;
  const value = bytes[offset];
  if (parameter === 4) return { type: "master", mode, parameter: "volume", value: value / 127 };
  if (parameter === (mode === "gs" ? 5 : 6) && value >= 40 && value <= 88)
    return { type: "master", mode, parameter: "coarseTune", value: value - 64 };
  if (mode === "gs" && parameter === 6 && value > 0)
    return { type: "master", mode, parameter: "pan", value: (value - 64) / 126 };
}

function gsCommand(bytes: Uint8Array): SystemCommand | undefined {
  if (bytes.length < 10 || bytes[2] !== 0x42 || bytes[3] !== 0x12) return;
  let sum = 0;
  for (let i = 4; i < bytes.length - 1; i++) sum += bytes[i];
  if (sum & 127) return;
  const [, , , , high, block, parameter, value] = bytes;
  if (block === 0 && parameter === 0x7f && bytes.length === 10) {
    if (high === 0x40 && (value === 0 || value === 0x7f))
      return { type: "systemReset", mode: value === 0 ? "gs" : "gm" };
    if (high === 0 && value <= 1) return { type: "systemReset", mode: "gs" };
  }
  if (high === 0x40 && block === 0) return vendorMaster("gs", parameter, bytes);
  if (bytes.length !== 10) return;
  if (high !== 0x40 || block < 0x10 || block > 0x1f) return;
  const part = block & 15;
  const channel = part === 0 ? GM_DRUM_CHANNEL : part <= 9 ? part - 1 : part;
  if (parameter === 0x15 && value <= 2)
    return { type: "partMode", mode: "gs", channel, isDrum: value !== 0 };
}

function xgCommand(bytes: Uint8Array): SystemCommand | undefined {
  if (bytes[2] !== 0x4c || bytes.length < 8) return;
  const [, , , high, channel, parameter, value] = bytes;
  if (
    bytes.length === 8 &&
    high === 0 &&
    channel === 0 &&
    (parameter === 0x7e || parameter === 0x7f) &&
    value === 0
  )
    return { type: "systemReset", mode: "xg" };
  if (high === 0 && channel === 0) return vendorMaster("xg", parameter, bytes);
  if (bytes.length !== 8 || high !== 8 || channel >= 16) return;
  if (parameter === 7 && value <= 3)
    return { type: "partMode", mode: "xg", channel, isDrum: value !== 0 };
}

function decode(bytes: Uint8Array): SystemCommand | undefined {
  // FluidSynth既定のデバイスIDと一斉指定だけを受け取る。
  const [manufacturer, device, group, command] = bytes;
  if (device !== 0x10 && device !== 0x7f) return;
  switch (manufacturer) {
    case 0x7f:
      return universalMaster(bytes);
    case 0x7e:
      if (bytes.length === 5 && group === 9 && (command === 1 || command === 3))
        return { type: "systemReset", mode: command === 3 ? "gm2" : "gm" };
      return;
    case 0x41:
      return gsCommand(bytes);
    case 0x43:
      return xgCommand(bytes);
  }
}

export class SystemExclusiveReader {
  private readonly partial = new Map<number, { port: number; bytes: Uint8Array; size: number }>();

  read({ status, data }: Packet, track: number, port: number) {
    const end = data.at(-1) === 0xf7;
    if (status === 0xf0 && end) {
      if (data.length > MAX_COMMAND_BYTES) return;
      const command = decode(data);
      return command && { port, command };
    }
    if (status === 0xf0) {
      if (data.length >= MAX_COMMAND_BYTES) return;
      this.partial.set(track, { port, bytes: new Uint8Array(MAX_COMMAND_BYTES), size: 0 });
    }
    const packet = this.partial.get(track);
    // 単独のF7は任意のバイト列を含むエスケープとして扱う。
    if (!packet) return;
    if (end || packet.size + data.length >= MAX_COMMAND_BYTES) this.partial.delete(track);
    if (packet.size + data.length > MAX_COMMAND_BYTES) return;
    packet.bytes.set(data, packet.size);
    packet.size += data.length;
    if (!end) return;
    const command = decode(packet.bytes.subarray(0, packet.size));
    return command && { port: packet.port, command };
  }
}
