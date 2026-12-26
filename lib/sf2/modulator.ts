import {
  evaluateModulator,
  SF2_DEFAULT_MODULATORS,
  SF2_MOD_FLAG_CC,
  SF2_MOD_TRANSFORM_ABSOLUTE,
  SF2_MOD_TRANSFORM_LINEAR,
  Sf2GeneralController as C,
} from "../../public/worklets/sf2-modulation.js";
import {
  INSTRUMENT_ONLY_GENERATORS,
  Sf2Generator as G,
  type Sf2Diagnostic,
  type Sf2Modulator,
} from "./types";

const controllers = new Set<number>(Object.values(C));
const destinations = new Set<number>(
  Object.values(G).filter(
    (id) =>
      id !== G.Instrument &&
      id !== G.SampleID &&
      id !== G.KeyRange &&
      id !== G.VelRange &&
      id !== G.ScaleTuning &&
      !INSTRUMENT_ONLY_GENERATORS.has(id),
  ),
);

function validSource(oper: number) {
  if (oper >>> 10 > 3) return false;
  const index = oper & 127;
  if (!(oper & SF2_MOD_FLAG_CC)) return controllers.has(index);
  // SF2 §8.2.1の予約済みCCと、上位7bitに対応する下位バイトは単独の変調元にはできない。
  return (
    index !== 0 &&
    index !== 6 &&
    (index < 32 || index > 63) &&
    (index < 98 || index > 101) &&
    index < 120
  );
}

function validModulator(m: Sf2Modulator) {
  return (
    validSource(m.srcOper) &&
    validSource(m.amtSrcOper) &&
    destinations.has(m.destOper) &&
    (m.transOper === SF2_MOD_TRANSFORM_LINEAR || m.transOper === SF2_MOD_TRANSFORM_ABSOLUTE)
  );
}

// 各16bitの3項目はNumberで正確に保持できる。ゾーン内の重複と階層間の同一性は判定条件が異なる。
function zoneKey(m: Sf2Modulator) {
  return (m.srcOper * 65536 + m.destOper) * 65536 + m.amtSrcOper;
}

function identity(m: Sf2Modulator) {
  return zoneKey(m) * 4 + m.transOper;
}

export function readModulators(
  data: DataView,
  start: number,
  end: number,
  chunk: "pmod" | "imod",
  diagnostics: Sf2Diagnostic[],
): Sf2Modulator[] {
  if (start === end) return [];
  const mods = new Map<number, Sf2Modulator>();
  for (let index = start; index < end; index++) {
    const off = index * 10;
    const m = {
      srcOper: data.getUint16(off, true),
      destOper: data.getUint16(off + 2, true),
      amount: data.getInt16(off + 4, true),
      amtSrcOper: data.getUint16(off + 6, true),
      transOper: data.getUint16(off + 8, true),
    };
    if (!validModulator(m)) {
      const link = m.destOper & 0x8000 || (m.srcOper & 255) === 127;
      diagnostics.push({ code: link ? "UNSUPPORTED_LINK" : "IGNORED_MODULATOR", chunk, index });
      continue;
    }
    mods.set(zoneKey(m), m);
  }
  return [...mods.values()];
}

export function mergeModulators(
  instGlobal: readonly Sf2Modulator[],
  instLocal: readonly Sf2Modulator[],
  presetGlobal: readonly Sf2Modulator[],
  presetLocal: readonly Sf2Modulator[],
): Sf2Modulator[] {
  const result = new Map<number, Sf2Modulator>();
  for (const list of [SF2_DEFAULT_MODULATORS, instGlobal, instLocal]) {
    for (const mod of list) result.set(identity(mod), mod);
  }
  if (presetGlobal.length || presetLocal.length) {
    const preset = new Map<number, Sf2Modulator>();
    for (const list of [presetGlobal, presetLocal]) {
      for (const mod of list) preset.set(identity(mod), mod);
    }
    for (const [key, mod] of preset) {
      const original = result.get(key);
      result.set(key, original ? { ...mod, amount: original.amount + mod.amount } : mod);
    }
  }
  return [...result.values()];
}

function staticSource(oper: number) {
  const source = oper & 255;
  return source === C.NoController || source === C.NoteOnVelocity || source === C.NoteOnKeyNumber;
}

function isStatic(mod: Sf2Modulator) {
  return staticSource(mod.srcOper) && staticSource(mod.amtSrcOper);
}

export function evaluateNoteOnModulators(
  modulators: readonly Sf2Modulator[],
  keynum: number,
  velocity: number,
): Record<number, number> {
  const offsets: Record<number, number> = {};
  for (const m of modulators) {
    if (!m.amount || !isStatic(m) || !validModulator(m)) continue;
    const delta = evaluateModulator(m, keynum, velocity, keynum);
    offsets[m.destOper] = (offsets[m.destOper] ?? 0) + delta;
  }
  return offsets;
}

export function usesController(modulators: readonly Sf2Modulator[], cc: number, dest: number) {
  const source = cc | SF2_MOD_FLAG_CC;
  return modulators.some(
    (m) => m.destOper === dest && ((m.srcOper & 255) === source || (m.amtSrcOper & 255) === source),
  );
}

export function extractDynamicModulators(modulators: readonly Sf2Modulator[]): Sf2Modulator[] {
  return modulators.filter((m) => m.amount !== 0 && !isStatic(m) && validModulator(m));
}
