import {
  Sf2Generator,
  Sf2ParseError,
  type Sf2Bank,
  type Sf2Instrument,
  type Sf2Modulator,
  type Sf2Preset,
  type Sf2Range,
  type Sf2SampleHeader,
  type Sf2Zone,
} from "./types";

const asciiDecoder = new TextDecoder("latin1");

interface ChunkSlice {
  start: number;
  end: number;
}

function toUint8Array(input: Uint8Array | ArrayBuffer): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

function readNullTerminatedAscii(bytes: Uint8Array, offset: number, maxLength: number): string {
  let end = offset;
  const limit = Math.min(bytes.length, offset + maxLength);
  while (end < limit && bytes[end] !== 0) {
    end++;
  }
  return asciiDecoder.decode(bytes.subarray(offset, end)).trim();
}

function parseListSubchunks(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  end: number,
): Map<string, ChunkSlice> {
  const chunks = new Map<string, ChunkSlice>();
  let cursor = start;

  while (cursor + 8 <= end) {
    const id = readFourCC(bytes, cursor);
    const size = view.getUint32(cursor + 4, true);
    const dataStart = cursor + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > end) {
      throw new Sf2ParseError("UNEXPECTED_EOF", `Subchunk "${id}" exceeds parent LIST boundary`);
    }
    chunks.set(id, { start: dataStart, end: dataEnd });
    // RIFF 仕様により奇数サイズチャンクは 1 バイトのパディングを持つ
    cursor = dataEnd + (size & 1);
  }

  return chunks;
}

function decodeRange(raw: number): Sf2Range {
  return {
    lo: raw & 0xff,
    hi: (raw >>> 8) & 0xff,
  };
}

function buildZones(
  bagGenStarts: Uint16Array,
  bagModStarts: Uint16Array,
  bagStartIdx: number,
  bagEndIdx: number,
  view: DataView,
  genBaseOffset: number,
  genCount: number,
  modBaseOffset: number,
  modCount: number,
  targetGenId: number,
): { globalZone: Sf2Zone | null; zones: Sf2Zone[] } {
  let globalZone: Sf2Zone | null = null;
  const zones: Sf2Zone[] = [];

  for (let b = bagStartIdx; b < bagEndIdx; b++) {
    const genStart = bagGenStarts[b];
    const genEnd = bagGenStarts[b + 1];
    if (genStart > genEnd || genEnd > genCount) {
      throw new Sf2ParseError("MALFORMED_CHUNK", "Invalid generator index range in bag chunk");
    }

    const modStart = bagModStarts[b];
    const modEnd = bagModStarts[b + 1];

    let keyRange: Sf2Range = { lo: 0, hi: 127 };
    let velRange: Sf2Range = { lo: 0, hi: 127 };
    let targetIndex: number | null = null;
    const generators: Record<number, number> = {};
    const modulators: Sf2Modulator[] = [];

    for (let g = genStart; g < genEnd; g++) {
      const off = genBaseOffset + g * 4;
      const oper = view.getUint16(off, true);
      if (oper === Sf2Generator.KeyRange) {
        keyRange = decodeRange(view.getUint16(off + 2, true));
      } else if (oper === Sf2Generator.VelRange) {
        velRange = decodeRange(view.getUint16(off + 2, true));
      } else if (oper === targetGenId) {
        targetIndex = view.getUint16(off + 2, true);
      } else {
        generators[oper] = view.getInt16(off + 2, true);
      }
    }

    if (modCount > 0 && modStart <= modEnd && modEnd <= modCount) {
      for (let m = modStart; m < modEnd; m++) {
        const off = modBaseOffset + m * 10;
        modulators.push({
          srcOper: view.getUint16(off, true),
          destOper: view.getUint16(off + 2, true),
          amount: view.getInt16(off + 4, true),
          amtSrcOper: view.getUint16(off + 6, true),
          transOper: view.getUint16(off + 8, true),
        });
      }
    }

    const zone: Sf2Zone = { keyRange, velRange, generators, modulators, targetIndex };
    // SF2 §7.3: 先頭ゾーンのみ target (instrument / sampleID) を持たない場合にグローバルゾーンとなる
    if (b === bagStartIdx && targetIndex === null) {
      globalZone = zone;
    } else if (targetIndex !== null) {
      zones.push(zone);
    }
  }

  return { globalZone, zones };
}

export function parseSf2(input: Uint8Array | ArrayBuffer): Sf2Bank {
  const bytes = toUint8Array(input);
  if (bytes.length < 12) {
    throw new Sf2ParseError("INVALID_RIFF", "SF2 file is smaller than RIFF header");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readFourCC(bytes, 0) !== "RIFF" || readFourCC(bytes, 8) !== "sfbk") {
    throw new Sf2ParseError("INVALID_RIFF", "Missing RIFF/sfbk signature");
  }

  const riffSize = view.getUint32(4, true);
  const riffEnd = Math.min(bytes.length, 8 + riffSize);

  let infoSlice: ChunkSlice | null = null;
  let sdtaSlice: ChunkSlice | null = null;
  let pdtaSlice: ChunkSlice | null = null;

  let cursor = 12;
  while (cursor + 8 <= riffEnd) {
    const id = readFourCC(bytes, cursor);
    const size = view.getUint32(cursor + 4, true);
    const dataStart = cursor + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.length) {
      throw new Sf2ParseError("UNEXPECTED_EOF", `Top-level chunk "${id}" exceeds file size`);
    }

    if (id === "LIST" && size >= 4) {
      const listType = readFourCC(bytes, dataStart);
      const slice: ChunkSlice = { start: dataStart + 4, end: dataEnd };
      if (listType === "INFO") infoSlice = slice;
      else if (listType === "sdta") sdtaSlice = slice;
      else if (listType === "pdta") pdtaSlice = slice;
    }

    cursor = dataEnd + (size & 1);
  }

  if (!sdtaSlice || !pdtaSlice) {
    throw new Sf2ParseError("MISSING_CHUNK", "SF2 must contain both sdta and pdta LIST chunks");
  }

  let bankName = "";
  if (infoSlice) {
    const infoChunks = parseListSubchunks(bytes, view, infoSlice.start, infoSlice.end);
    const inam = infoChunks.get("INAM");
    if (inam) {
      bankName = readNullTerminatedAscii(bytes, inam.start, inam.end - inam.start);
    }
  }

  const sdtaChunks = parseListSubchunks(bytes, view, sdtaSlice.start, sdtaSlice.end);
  const smpl = sdtaChunks.get("smpl");
  if (!smpl) {
    throw new Sf2ParseError("MISSING_CHUNK", "Missing smpl chunk in sdta");
  }
  const sampleCount = (smpl.end - smpl.start) >>> 1;
  const sampleData = new Float32Array(sampleCount);
  const sm24 = sdtaChunks.get("sm24");
  const hasValidSm24 = sm24 !== undefined && sm24.end - sm24.start >= sampleCount;

  for (let i = 0; i < sampleCount; i++) {
    const hi16 = view.getInt16(smpl.start + i * 2, true);
    if (hasValidSm24 && sm24) {
      const lo8 = bytes[sm24.start + i];
      const pcm24 = (hi16 << 8) | lo8;
      sampleData[i] = pcm24 / 8_388_608;
    } else {
      sampleData[i] = hi16 / 32_768;
    }
  }

  const pdtaChunks = parseListSubchunks(bytes, view, pdtaSlice.start, pdtaSlice.end);
  const requiredPdta = ["phdr", "pbag", "pgen", "inst", "ibag", "igen", "shdr"] as const;
  for (const name of requiredPdta) {
    if (!pdtaChunks.has(name)) {
      throw new Sf2ParseError("MISSING_CHUNK", `Missing required pdta subchunk "${name}"`);
    }
  }

  const phdr = pdtaChunks.get("phdr")!;
  const pbag = pdtaChunks.get("pbag")!;
  const pmod = pdtaChunks.get("pmod");
  const pgen = pdtaChunks.get("pgen")!;
  const inst = pdtaChunks.get("inst")!;
  const ibag = pdtaChunks.get("ibag")!;
  const imod = pdtaChunks.get("imod");
  const igen = pdtaChunks.get("igen")!;
  const shdr = pdtaChunks.get("shdr")!;

  const pbagCount = Math.floor((pbag.end - pbag.start) / 4);
  const pbagGenStarts = new Uint16Array(pbagCount);
  const pbagModStarts = new Uint16Array(pbagCount);
  for (let i = 0; i < pbagCount; i++) {
    pbagGenStarts[i] = view.getUint16(pbag.start + i * 4, true);
    pbagModStarts[i] = view.getUint16(pbag.start + i * 4 + 2, true);
  }
  const pgenCount = Math.floor((pgen.end - pgen.start) / 4);
  const pmodCount = pmod ? Math.floor((pmod.end - pmod.start) / 10) : 0;

  const phdrCount = Math.floor((phdr.end - phdr.start) / 38);
  if (phdrCount < 2) {
    throw new Sf2ParseError("MALFORMED_CHUNK", "phdr chunk must contain at least 1 preset + EOP");
  }

  const presets: Sf2Preset[] = [];
  for (let i = 0; i < phdrCount - 1; i++) {
    const off = phdr.start + i * 38;
    const nextOff = phdr.start + (i + 1) * 38;
    const name = readNullTerminatedAscii(bytes, off, 20);
    const presetNum = view.getUint16(off + 20, true);
    const bankNum = view.getUint16(off + 22, true);
    const bagStartIdx = view.getUint16(off + 24, true);
    const bagEndIdx = view.getUint16(nextOff + 24, true);

    if (bagStartIdx > bagEndIdx || bagEndIdx >= pbagGenStarts.length) {
      throw new Sf2ParseError("MALFORMED_CHUNK", `Invalid pbag index range for preset "${name}"`);
    }

    const { globalZone, zones } = buildZones(
      pbagGenStarts,
      pbagModStarts,
      bagStartIdx,
      bagEndIdx,
      view,
      pgen.start,
      pgenCount,
      pmod ? pmod.start : 0,
      pmodCount,
      Sf2Generator.Instrument,
    );

    presets.push({
      name,
      preset: presetNum,
      bank: bankNum,
      globalZone,
      zones,
    });
  }

  const ibagCount = Math.floor((ibag.end - ibag.start) / 4);
  const ibagGenStarts = new Uint16Array(ibagCount);
  const ibagModStarts = new Uint16Array(ibagCount);
  for (let i = 0; i < ibagCount; i++) {
    ibagGenStarts[i] = view.getUint16(ibag.start + i * 4, true);
    ibagModStarts[i] = view.getUint16(ibag.start + i * 4 + 2, true);
  }
  const igenCount = Math.floor((igen.end - igen.start) / 4);
  const imodCount = imod ? Math.floor((imod.end - imod.start) / 10) : 0;

  const instCount = Math.floor((inst.end - inst.start) / 22);
  if (instCount < 2) {
    throw new Sf2ParseError(
      "MALFORMED_CHUNK",
      "inst chunk must contain at least 1 instrument + EOI",
    );
  }

  const instruments: Sf2Instrument[] = [];
  for (let i = 0; i < instCount - 1; i++) {
    const off = inst.start + i * 22;
    const nextOff = inst.start + (i + 1) * 22;
    const name = readNullTerminatedAscii(bytes, off, 20);
    const bagStartIdx = view.getUint16(off + 20, true);
    const bagEndIdx = view.getUint16(nextOff + 20, true);

    if (bagStartIdx > bagEndIdx || bagEndIdx >= ibagGenStarts.length) {
      throw new Sf2ParseError(
        "MALFORMED_CHUNK",
        `Invalid ibag index range for instrument "${name}"`,
      );
    }

    const { globalZone, zones } = buildZones(
      ibagGenStarts,
      ibagModStarts,
      bagStartIdx,
      bagEndIdx,
      view,
      igen.start,
      igenCount,
      imod ? imod.start : 0,
      imodCount,
      Sf2Generator.SampleID,
    );

    instruments.push({
      name,
      globalZone,
      zones,
    });
  }

  const shdrCount = Math.floor((shdr.end - shdr.start) / 46);
  const samples: Sf2SampleHeader[] = [];
  for (let i = 0; i < shdrCount - 1; i++) {
    const off = shdr.start + i * 46;
    samples.push({
      name: readNullTerminatedAscii(bytes, off, 20),
      start: view.getUint32(off + 20, true),
      end: view.getUint32(off + 24, true),
      startLoop: view.getUint32(off + 28, true),
      endLoop: view.getUint32(off + 32, true),
      sampleRate: view.getUint32(off + 36, true),
      originalPitch: bytes[off + 40],
      pitchCorrection: view.getInt8(off + 41),
      sampleLink: view.getUint16(off + 42, true),
      sampleType: view.getUint16(off + 44, true),
    });
  }

  return {
    name: bankName,
    presets,
    instruments,
    samples,
    sampleData,
  };
}
