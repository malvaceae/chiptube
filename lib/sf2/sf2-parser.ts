import { readSoundFontChunks, readText } from "./riff";
import { decodeSampleData, readSampleHeaders, requirePcm } from "./samples";
import {
  INSTRUMENT_ONLY_GENERATORS,
  Sf2Generator as G,
  Sf2ParseError,
  type Sf2Bank,
  type Sf2Diagnostic,
  type Sf2Modulator,
  type Sf2Zone,
} from "./types";

const generators = new Set<number>(Object.values(G));
type ZoneData = Omit<Sf2Zone, "targetIndex">;

function tableCount(data: DataView, stride: number) {
  // 各表の最終レコードは終端で、参照可能なレコード数には含めない。
  const count = data.byteLength / stride - 1;
  if (!Number.isInteger(count) || count < 0 || count > 0xffff) {
    throw new Sf2ParseError("MALFORMED_CHUNK", "Invalid SF2 table size");
  }
  return count;
}

function checkIndices(data: DataView, stride: number, field: number, terminal: number) {
  let last = 0;
  for (let pos = field; pos < data.byteLength; pos += stride) {
    const index = data.getUint16(pos, true);
    if ((pos === field && index !== 0) || index < last || index > terminal) {
      throw new Sf2ParseError("INVALID_REFERENCE", "Invalid SF2 table index");
    }
    last = index;
  }
  if (last !== terminal) throw new Sf2ParseError("INVALID_REFERENCE", "Incorrect terminal index");
}

function readLayer(
  sf: ReturnType<typeof readSoundFontChunks>,
  layer: "preset" | "instrument",
  targets: number,
  diagnostics: Sf2Diagnostic[],
) {
  const preset = layer === "preset";
  const target = preset ? G.Instrument : G.SampleID;
  const heads = sf.table(preset ? "phdr" : "inst");
  const bags = sf.table(preset ? "pbag" : "ibag");
  const genId = preset ? "pgen" : "igen";
  const gens = sf.table(genId);
  const mods = sf.table(preset ? "pmod" : "imod");
  const stride = preset ? 38 : 22;
  const bagField = preset ? 24 : 20;
  const count = tableCount(heads, stride);
  if (!count) throw new Sf2ParseError("MALFORMED_CHUNK", "Empty SF2 header table");
  checkIndices(heads, stride, bagField, tableCount(bags, 4));
  checkIndices(bags, 4, 0, tableCount(gens, 4));
  checkIndices(bags, 4, 2, tableCount(mods, 10));

  function readZone(bag: number, global: ZoneData | null) {
    const start = bags.getUint16(bag * 4, true);
    const end = bags.getUint16(bag * 4 + 4, true);
    const zone: ZoneData = {
      keyRange: global?.keyRange ?? { lo: 0, hi: 127 },
      velRange: global?.velRange ?? { lo: 0, hi: 127 },
      generators: { ...global?.generators },
      modulators: [],
    };
    let targetIndex: number | null = null;
    for (let g = start; g < end; g++) {
      const op = gens.getUint16(4 * g, true);
      const value = gens.getUint16(4 * g + 2, true);
      if (op === target) {
        if (value >= targets)
          throw new Sf2ParseError("INVALID_REFERENCE", "Invalid instrument or sample index");
        targetIndex = value;
        if (g + 1 < end)
          diagnostics.push({ code: "IGNORED_GENERATOR", chunk: genId, index: g + 1 });
        break;
      }
      if (op === G.KeyRange || op === G.VelRange) {
        const lo = value & 255;
        const hi = value >>> 8;
        if (
          lo <= hi &&
          hi <= 127 &&
          (g === start ||
            (op === G.VelRange &&
              g === start + 1 &&
              gens.getUint16(4 * start, true) === G.KeyRange))
        ) {
          zone[op === G.KeyRange ? "keyRange" : "velRange"] = { lo, hi };
          continue;
        }
      } else if (
        generators.has(op) &&
        op !== G.SampleID &&
        op !== G.Instrument &&
        !(preset && INSTRUMENT_ONLY_GENERATORS.has(op))
      ) {
        zone.generators[op] = gens.getInt16(4 * g + 2, true);
        continue;
      }
      diagnostics.push({ code: "IGNORED_GENERATOR", chunk: genId, index: g });
    }
    const modStart = bags.getUint16(bag * 4 + 2, true);
    const modEnd = bags.getUint16(bag * 4 + 6, true);
    for (let m = modStart; m < modEnd; m++) {
      const off = m * 10;
      const mod: Sf2Modulator = {
        srcOper: mods.getUint16(off, true),
        destOper: mods.getUint16(off + 2, true),
        amount: mods.getInt16(off + 4, true),
        amtSrcOper: mods.getUint16(off + 6, true),
        transOper: mods.getUint16(off + 8, true),
      };
      zone.modulators.push(mod);
    }
    return { zone, targetIndex };
  }

  return Array.from({ length: count }, (_, index) => {
    const off = index * stride;
    const first = heads.getUint16(off + bagField, true);
    const end = heads.getUint16(off + stride + bagField, true);
    let globalZone: ZoneData | null = null;
    const zones: Sf2Zone[] = [];
    for (let b = first; b < end; b++) {
      const { zone, targetIndex } = readZone(b, globalZone);
      if (targetIndex !== null) {
        zones.push({ ...zone, targetIndex });
      } else if (
        b === first &&
        (bags.getUint16(b * 4, true) !== bags.getUint16(b * 4 + 4, true) || zone.modulators.length)
      ) {
        if (zone.generators[G.SampleModes] !== undefined) {
          delete zone.generators[G.SampleModes];
          diagnostics.push({ code: "IGNORED_GENERATOR", chunk: "ibag", index: b });
        }
        globalZone = zone;
      } else {
        diagnostics.push({ code: "IGNORED_ZONE", chunk: preset ? "pbag" : "ibag", index: b });
      }
    }
    if (!zones.length)
      diagnostics.push({ code: "EMPTY_HEADER", chunk: preset ? "phdr" : "inst", index });
    // モジュレーター数とゾーン数の積に比例した展開を避け、共有分は発音対象の選択後に結合する。
    return {
      name: readText(heads, off, 20),
      globalModulators: globalZone?.modulators ?? [],
      zones,
    };
  });
}

export function parseSf2(input: Uint8Array | ArrayBuffer): Sf2Bank {
  const sf = readSoundFontChunks(input);
  const diagnostics: Sf2Diagnostic[] = [];
  function infoString(chunk: string) {
    const data = sf.info.get(chunk);
    if (data && data.byteLength <= 256 && data.byteLength % 2 === 0 && data.byteLength >= 2) {
      const value = readText(data, 0, data.byteLength);
      if (
        value &&
        value.length >= data.byteLength - 2 &&
        data.getUint8(data.byteLength - 1) === 0
      ) {
        return value;
      }
    }
    if (data || chunk !== "irom") diagnostics.push({ code: "INVALID_INFO", chunk });
    return "";
  }
  const name = infoString("INAM");
  infoString("isng");
  const shdr = sf.table("shdr");
  const sampleCount = tableCount(shdr, 46);
  if (!sampleCount) throw new Sf2ParseError("MALFORMED_CHUNK", "Empty sample table");
  const smpl = requirePcm(shdr, sf.smpl, !!infoString("irom"));
  const samples = readSampleHeaders(shdr, smpl.byteLength / 2, diagnostics);
  const instruments = readLayer(sf, "instrument", sampleCount, diagnostics);
  for (const [index, instrument] of instruments.entries()) {
    const stereo = new Set<number>();
    for (const zone of instrument.zones) {
      const id = zone.targetIndex;
      if (samples[id].sampleType !== 1) stereo.add(id);
    }
    for (const id of stereo) {
      if (!stereo.has(samples[id].sampleLink)) {
        diagnostics.push({ code: "UNPAIRED_ZONE", chunk: "inst", index });
        break;
      }
    }
  }
  const phdr = sf.table("phdr");
  const presets = readLayer(sf, "preset", instruments.length, diagnostics).map((header, index) => {
    const preset = phdr.getUint16(index * 38 + 20, true);
    const bank = phdr.getUint16(index * 38 + 22, true);
    if (preset > 127 || bank > 128)
      diagnostics.push({ code: "INVALID_PRESET", chunk: "phdr", index });
    return { ...header, preset, bank };
  });
  return {
    name,
    presets,
    instruments,
    samples,
    diagnostics,
    ...decodeSampleData(smpl, sf.sm24, sf.minor, samples, diagnostics),
  };
}
