import {
  evaluateModulator,
  SF2_DEFAULT_MODULATORS,
  SF2_MOD_FLAG_BIPOLAR,
  SF2_MOD_FLAG_CC,
  SF2_MOD_TRANSFORM_ABSOLUTE,
  SF2_MOD_TRANSFORM_LINEAR,
  Sf2GeneralController as C,
} from "../../public/worklets/sf2-modulation.js";
import {
  INSTRUMENT_ONLY_GENERATORS,
  Sf2Generator as G,
  type Sf2Diagnostic,
  type Sf2LinkStep,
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

function isLink(oper: number) {
  return (oper & 255) === C.Link;
}

function isBipolar(oper: number) {
  return (oper & 255) !== C.NoController && (oper & SF2_MOD_FLAG_BIPOLAR) !== 0;
}

function validSource(oper: number, allowLink = false) {
  if (!allowLink && isLink(oper)) return false;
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

function validModulator(m: Sf2Modulator, fromZone = false) {
  return (
    validSource(m.srcOper, fromZone || !!m.link) &&
    validSource(m.amtSrcOper) &&
    (destinations.has(m.destOper) || (fromZone && (m.destOper & 0x8000) !== 0)) &&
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

type ModIssue = "IGNORED_MODULATOR" | "INVALID_LINK";

function compileLink(
  root: number,
  records: Sf2Modulator[],
  inputs: Map<number, number[]>,
  issues: (ModIssue | undefined)[],
): Sf2Modulator | undefined {
  // 各レコードの宛先は1つ。ジェネレーターを終点として逆にたどると循環を含む枝には入らない。
  const order: number[] = [];
  const pending = [root];
  while (pending.length) {
    const index = pending.pop()!;
    order.push(index);
    const children = inputs.get(index);
    if (children) for (const child of children) pending.push(child);
  }

  // 深い連結でも再帰や入れ子の転送を避けるため、入力が先に並ぶ評価順に変換する。
  const steps: Sf2LinkStep[] = [];
  const silent = new Set<number>();
  let dynamic = false;
  for (let i = order.length - 1; i >= 0; i--) {
    const index = order[i];
    const m = records[index];
    let count = 0;
    let min = 0;
    let max = 0;
    if (isLink(m.srcOper)) {
      for (const child of inputs.get(index) ?? []) {
        if (issues[child]) continue;
        count++;
        // 幅0の枝は接続されたまま出力が0に固定され、次の合算の幅にも寄与しない。
        if (silent.has(child)) continue;
        const { srcOper, amtSrcOper, amount, transOper } = records[child];
        if (transOper === SF2_MOD_TRANSFORM_ABSOLUTE) {
          max += Math.abs(amount);
        } else if (isBipolar(srcOper) || isBipolar(amtSrcOper)) {
          min -= Math.abs(amount);
          max += Math.abs(amount);
        } else {
          min += Math.min(0, amount);
          max += Math.max(0, amount);
        }
      }
      if (!count) continue;
      if (min === max) silent.add(index);
    }
    issues[index] = undefined;
    dynamic ||= (!count && !staticSource(m.srcOper)) || !staticSource(m.amtSrcOper);
    steps.push({ ...m, inputs: count, min, span: max - min });
  }
  if (issues[root]) return;
  return { ...records[root], link: { steps, dynamic } };
}

export function readModulators(
  data: DataView,
  start: number,
  end: number,
  chunk: "pmod" | "imod",
  diagnostics: Sf2Diagnostic[],
): Sf2Modulator[] {
  if (start === end) return [];
  const records: Sf2Modulator[] = [];
  const last = new Map<number, number>();
  const issues: (ModIssue | undefined)[] = [];
  for (let index = 0; index < end - start; index++) {
    const off = (start + index) * 10;
    const m = {
      srcOper: data.getUint16(off, true),
      destOper: data.getUint16(off + 2, true),
      amount: data.getInt16(off + 4, true),
      amtSrcOper: data.getUint16(off + 6, true),
      transOper: data.getUint16(off + 8, true),
    };
    records.push(m);
    // §7.4・§7.8のリンク先は無効・重複レコードも数えたゾーン先頭からの相対位置。
    const linked = m.destOper & 0x8000 || isLink(m.srcOper) || isLink(m.amtSrcOper);
    if (linked) issues[index] = "INVALID_LINK";
    if (!validModulator(m, true)) {
      if (!linked) issues[index] = "IGNORED_MODULATOR";
      continue;
    }
    const key = zoneKey(m);
    const old = last.get(key);
    if (old !== undefined) issues[old] = undefined;
    last.set(key, index);
  }

  const inputs = new Map<number, number[]>();
  for (const index of last.values()) {
    const dest = records[index].destOper;
    if (!(dest & 0x8000)) continue;
    const target = dest & 0x7fff;
    if (target >= records.length || !isLink(records[target].srcOper)) continue;
    const list = inputs.get(target);
    if (list) list.push(index);
    else inputs.set(target, [index]);
  }

  const mods: Sf2Modulator[] = [];
  for (const index of last.values()) {
    const m = records[index];
    if (m.destOper & 0x8000) continue;
    const mod = isLink(m.srcOper) ? compileLink(index, records, inputs, issues) : m;
    if (mod) mods.push(mod);
  }
  for (const [i, code] of issues.entries()) {
    if (code) diagnostics.push({ code, chunk, index: start + i });
  }
  return mods;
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
  if (!presetGlobal.length && !presetLocal.length) return [...result.values()];
  const extra: Sf2Modulator[] = [];
  const preset = new Map<number, Sf2Modulator>();
  for (const list of [presetGlobal, presetLocal]) {
    for (const mod of list) preset.set(identity(mod), mod);
  }
  for (const [key, mod] of preset) {
    const original = result.get(key);
    // 終点の演算子が同じでも、連結元は階層ごとに異なる。両方の出力を足す。
    if (original && mod.link) extra.push(mod);
    else result.set(key, original ? { ...mod, amount: original.amount + mod.amount } : mod);
  }
  return [...result.values(), ...extra];
}

function staticSource(oper: number) {
  const source = oper & 255;
  return source === C.NoController || source === C.NoteOnVelocity || source === C.NoteOnKeyNumber;
}

function isStatic(mod: Sf2Modulator) {
  return mod.link ? !mod.link.dynamic : staticSource(mod.srcOper) && staticSource(mod.amtSrcOper);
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
  const uses = (m: Sf2Modulator) => (m.srcOper & 255) === source || (m.amtSrcOper & 255) === source;
  return modulators.some(
    (m) => m.destOper === dest && (m.link ? m.link.steps.some(uses) : uses(m)),
  );
}

export function extractDynamicModulators(modulators: readonly Sf2Modulator[]): Sf2Modulator[] {
  return modulators.filter((m) => m.amount !== 0 && !isStatic(m) && validModulator(m));
}
