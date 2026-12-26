import { Sf2ParseError } from "./types";

const decoder = new TextDecoder("latin1");

export function readText(data: DataView, offset: number, length: number): string {
  const bytes = new Uint8Array(data.buffer, data.byteOffset + offset, length);
  const end = bytes.indexOf(0);
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end));
}

function id(data: DataView, i: number): string {
  return String.fromCharCode(
    data.getUint8(i),
    data.getUint8(i + 1),
    data.getUint8(i + 2),
    data.getUint8(i + 3),
  );
}

function* chunks(parent: DataView, offset: number) {
  while (offset < parent.byteLength) {
    if (parent.byteLength - offset < 8) {
      throw new Sf2ParseError("UNEXPECTED_EOF", "Incomplete RIFF chunk header");
    }
    const name = id(parent, offset);
    const size = parent.getUint32(offset + 4, true);
    const start = offset + 8;
    // RIFFの長さに含まれないパディングも親チャンクの内側になければならない。
    offset = start + size + (size & 1);
    if (offset > parent.byteLength) {
      throw new Sf2ParseError("UNEXPECTED_EOF", "Chunk exceeds parent boundary");
    }
    yield { name, data: new DataView(parent.buffer, parent.byteOffset + start, size) };
  }
}

function required(list: Map<string, DataView>, name: string): DataView {
  const data = list.get(name);
  if (!data) throw new Sf2ParseError("MISSING_CHUNK", `Missing ${name} chunk`);
  return data;
}

const tables = ["phdr", "pbag", "pmod", "pgen", "inst", "ibag", "imod", "igen", "shdr"] as const;
type TableId = (typeof tables)[number];

function readList(list: DataView, order?: readonly string[]) {
  const entries = new Map<string, DataView>();
  let previous = -1;
  for (const { name, data } of chunks(list, 4)) {
    if (order) {
      const position = order.indexOf(name);
      if (position <= previous) {
        throw new Sf2ParseError("MALFORMED_CHUNK", "Unexpected or misplaced SF2 subchunk");
      }
      previous = position;
    } else if (!["ifil", "isng", "INAM", "irom"].includes(name)) continue;
    if (entries.has(name)) {
      throw new Sf2ParseError("MALFORMED_CHUNK", "Duplicate SF2 subchunk");
    }
    entries.set(name, data);
  }
  return entries;
}

export function readSoundFontChunks(input: Uint8Array | ArrayBuffer) {
  const file =
    input instanceof Uint8Array
      ? new DataView(input.buffer, input.byteOffset, input.byteLength)
      : new DataView(input);
  if (file.byteLength < 12 || id(file, 0) !== "RIFF" || id(file, 8) !== "sfbk") {
    throw new Sf2ParseError("INVALID_RIFF", "Missing RIFF/sfbk signature");
  }
  const end = file.getUint32(4, true) + 8;
  if (end !== file.byteLength) {
    throw new Sf2ParseError(
      end > file.byteLength ? "UNEXPECTED_EOF" : "INVALID_RIFF",
      "Incorrect RIFF size",
    );
  }

  const lists = new Map<string, DataView>();
  const order = ["INFO", "sdta", "pdta"];
  for (const { name, data } of chunks(file, 12)) {
    if (name !== "LIST" || data.byteLength < 4) {
      throw new Sf2ParseError("MALFORMED_CHUNK", "Expected a complete LIST");
    }
    const type = id(data, 0);
    if (!order.includes(type) || lists.has(type)) {
      throw new Sf2ParseError("MALFORMED_CHUNK", "Unknown or repeated LIST");
    }
    lists.set(type, data);
  }
  for (const name of order) required(lists, name);
  if ([...lists.keys()].some((key, i) => key !== order[i])) {
    throw new Sf2ParseError("MALFORMED_CHUNK", "Invalid LIST order");
  }
  const info = readList(required(lists, "INFO"));
  const ifil = required(info, "ifil");
  if (ifil.byteLength !== 4) throw new Sf2ParseError("MALFORMED_CHUNK", "Invalid ifil size");
  if (ifil.getUint16(0, true) !== 2) {
    throw new Sf2ParseError("UNSUPPORTED_VERSION", "Expected SoundFont 2");
  }
  const sdta = readList(required(lists, "sdta"), ["smpl", "sm24"]);
  const smpl = sdta.get("smpl");
  if (smpl && (!smpl.byteLength || smpl.byteLength % 2)) {
    throw new Sf2ParseError("MALFORMED_CHUNK", "Invalid smpl size");
  }
  const pdta = readList(required(lists, "pdta"), tables);
  return {
    info,
    minor: ifil.getUint16(2, true),
    smpl,
    sm24: sdta.get("sm24"),
    table: (name: TableId) => required(pdta, name),
  };
}
