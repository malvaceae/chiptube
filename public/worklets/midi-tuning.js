// @ts-check

/** @typedef {import("../../lib/midi/types").MidiTuning} MidiTuning */
/** @typedef {{octave?:readonly number[],notes?:Map<number,number>}} Program */

/** @param {Program|undefined} program @param {number} key */
export function keyOffset(program, key) {
  return program?.notes?.get(key) ?? program?.octave?.[key % 12] ?? 0;
}

/** @param {number} keyCents @param {number} rootCents @param {Int8Array|null} part @param {number} root @param {number} scale @param {number} key */
export function tuningOffset(keyCents, rootCents, part, root, scale, key) {
  if (!keyCents && !rootCents && !part) return 0;
  // FluidSynthは原音の鍵も調律し、その音程を基準にscaleTuningを掛ける。
  const origin = Math.fround(root * 100 + rootCents + (part?.[root % 12] ?? 0));
  const pitch = Math.fround(key * 100 + keyCents + (part?.[key % 12] ?? 0));
  const distance = Math.fround(pitch - origin);
  const adjusted = Math.fround(origin + Math.fround(Math.fround(scale / 100) * distance));
  return adjusted - (root * 100 + (key - root) * scale);
}

export class TuningTable {
  /** @type {Map<number,Program>} */
  programs = new Map();

  /** @param {Exclude<MidiTuning,{kind:"part"}>} tuning */
  update(tuning) {
    if (tuning.kind === "octave") {
      // Scale/OctaveはFluidSynthのバンク0・プログラム0を書き換える。
      this.programs.set(0, { octave: tuning.cents });
      return 0;
    }
    let program = this.programs.get(tuning.program);
    if (!program) {
      program = {};
      this.programs.set(tuning.program, program);
    }
    // SMFで大量のプログラムを指定されても、変更した鍵の分だけ持つ。
    const notes = (program.notes ??= new Map());
    for (const { key, cents } of tuning.changes) notes.set(key, cents);
    return tuning.program;
  }
}
