import { Sf2Generator, type Sf2Modulator } from "./types";

/** SF2 §8.2.1 汎用コントローラー種別 (CCフラグ=0のとき) */
export const Sf2GeneralController = {
  NoController: 0,
  NoteOnVelocity: 2,
  NoteOnKeyNumber: 3,
  PolyPressure: 10,
  ChannelPressure: 13,
  PitchWheel: 14,
  PitchWheelSensitivity: 16,
} as const;

export const SF2_MOD_FLAG_CC = 1 << 7;
export const SF2_MOD_FLAG_NEGATIVE = 1 << 8;
export const SF2_MOD_FLAG_BIPOLAR = 1 << 9;
export const SF2_MOD_TYPE_LINEAR = 0 << 10;
export const SF2_MOD_TYPE_CONCAVE = 1 << 10;
export const SF2_MOD_TYPE_CONVEX = 2 << 10;
export const SF2_MOD_TYPE_SWITCH = 3 << 10;

export const SF2_MOD_TRANSFORM_LINEAR = 0;
export const SF2_MOD_TRANSFORM_ABSOLUTE = 2;

/**
 * SF2 2.04 §8.4 / FluidSynth fluid_mod.c の Note-On 時点既定モジュレーター。
 * インストゥルメントやプリセット側に同一 (srcOper, destOper, amtSrcOper) のモジュレーターがあれば
 * SF2 仕様に従い上書きされる。
 */
export const SF2_DEFAULT_NOTE_ON_MODULATORS: readonly Sf2Modulator[] = [
  // §8.4.1 Note-On Velocity -> Initial Attenuation (Concave, Negative, Unipolar, 960 cB)
  {
    srcOper: Sf2GeneralController.NoteOnVelocity | SF2_MOD_FLAG_NEGATIVE | SF2_MOD_TYPE_CONCAVE,
    destOper: Sf2Generator.InitialAttenuation,
    amount: 960,
    amtSrcOper: Sf2GeneralController.NoController,
    transOper: SF2_MOD_TRANSFORM_LINEAR,
  },
  // §8.4.2 Note-On Velocity -> Initial Filter Cutoff (FluidSynth fluid_synth.c 準拠:
  // src1 = Velocity Linear/Negative/Unipolar, src2 = Velocity Switch/Positive/Unipolar, -2400 cents)
  {
    srcOper: Sf2GeneralController.NoteOnVelocity | SF2_MOD_FLAG_NEGATIVE | SF2_MOD_TYPE_LINEAR,
    destOper: Sf2Generator.InitialFilterFc,
    amount: -2400,
    amtSrcOper: Sf2GeneralController.NoteOnVelocity | SF2_MOD_TYPE_SWITCH,
    transOper: SF2_MOD_TRANSFORM_LINEAR,
  },
];

/**
 * FluidSynth fluid_concave / SF2 §9.6:
 * x (0..127) を凹カーブ (0..1) へ変換する。x=0 で 0、x=127 で 1。
 */
export function sf2Concave(x: number): number {
  const clamped = Math.max(0, Math.min(127, x));
  if (clamped <= 0) return 0;
  if (clamped >= 127) return 1;
  const v = (-20 / 96) * Math.log10(((127 - clamped) / 127) ** 2);
  return Math.max(0, Math.min(1, v));
}

/** SF2 §9.6 凸カーブ: convex(x) = 1 - concave(127 - x) */
export function sf2Convex(x: number): number {
  const clamped = Math.max(0, Math.min(127, x));
  if (clamped <= 0) return 0;
  if (clamped >= 127) return 1;
  return 1 - sf2Concave(127 - clamped);
}

/**
 * SF2 §8.2.4 モジュレーターソース演算子のカーブ・極性・方向変換を評価する。
 * rawValue は 0..127 の範囲を受け取る。
 */
export function mapModulatorSource(srcOper: number, rawValue: number): number {
  const directionNeg = (srcOper & SF2_MOD_FLAG_NEGATIVE) !== 0;
  const bipolar = (srcOper & SF2_MOD_FLAG_BIPOLAR) !== 0;
  const curveType = (srcOper >>> 10) & 0x3f;
  const clamped = Math.max(0, Math.min(127, rawValue));

  let mapped = 0;

  if (!bipolar) {
    const v = directionNeg ? 127 - clamped : clamped;
    switch (curveType) {
      case 0: // Linear
        mapped = v / 127;
        break;
      case 1: // Concave
        mapped = sf2Concave(v);
        break;
      case 2: // Convex
        mapped = sf2Convex(v);
        break;
      case 3: // Switch
        mapped = v >= 64 ? 1 : 0;
        break;
      default:
        mapped = v / 127;
        break;
    }
  } else {
    // Bipolar (-1..+1): FluidSynth fluid_mod_get_value に準拠
    const centered = clamped - 64;
    const sign = directionNeg ? -1 : 1;
    const absNorm = Math.min(127, Math.abs(centered) * 2);
    switch (curveType) {
      case 0: // Linear
        mapped = sign * (centered / 64);
        break;
      case 1: // Concave
        mapped = (centered >= 0 ? sign : -sign) * sf2Concave(absNorm);
        break;
      case 2: // Convex
        mapped = (centered >= 0 ? sign : -sign) * sf2Convex(absNorm);
        break;
      case 3: // Switch
        mapped = clamped >= 64 ? sign : -sign;
        break;
      default:
        mapped = sign * (centered / 64);
        break;
    }
  }

  return mapped;
}

export function isSameModulator(a: Sf2Modulator, b: Sf2Modulator): boolean {
  return (
    a.srcOper === b.srcOper &&
    a.destOper === b.destOper &&
    a.amtSrcOper === b.amtSrcOper &&
    a.transOper === b.transOper
  );
}

/**
 * SF2 §8.4 / §9.4 の規則でモジュレーターリストを統合する:
 * 1. 既定モジュレーターから開始
 * 2. インストゥルメントのグローバル→ローカルで同一モジュレーターを上書き (一致しなければ追加)
 * 3. プリセットのグローバル→ローカルは同一モジュレーターの amount を加算 (一致しなければ追加)
 */
export function mergeModulators(
  instGlobal: readonly Sf2Modulator[],
  instLocal: readonly Sf2Modulator[],
  presetGlobal: readonly Sf2Modulator[],
  presetLocal: readonly Sf2Modulator[],
): Sf2Modulator[] {
  const result: Sf2Modulator[] = SF2_DEFAULT_NOTE_ON_MODULATORS.map((m) => ({ ...m }));

  const applyInstrumentOverride = (list: readonly Sf2Modulator[]) => {
    for (const mod of list) {
      const idx = result.findIndex((existing) => isSameModulator(existing, mod));
      if (idx >= 0) {
        result[idx] = { ...mod };
      } else {
        result.push({ ...mod });
      }
    }
  };

  applyInstrumentOverride(instGlobal);
  applyInstrumentOverride(instLocal);

  const presetCombined: Sf2Modulator[] = [];
  for (const mod of presetGlobal) {
    presetCombined.push({ ...mod });
  }
  for (const mod of presetLocal) {
    const idx = presetCombined.findIndex((existing) => isSameModulator(existing, mod));
    if (idx >= 0) {
      presetCombined[idx] = { ...mod };
    } else {
      presetCombined.push({ ...mod });
    }
  }

  for (const mod of presetCombined) {
    const idx = result.findIndex((existing) => isSameModulator(existing, mod));
    if (idx >= 0) {
      result[idx] = { ...result[idx], amount: result[idx].amount + mod.amount };
    } else {
      result.push({ ...mod });
    }
  }

  return result;
}

function readNoteOnSourceValue(oper: number, velocity: number, keynum: number): number | null {
  const isCc = (oper & SF2_MOD_FLAG_CC) !== 0;
  if (isCc) return null;

  const index = oper & 0x7f;
  if (index === Sf2GeneralController.NoController) return 127;
  if (index === Sf2GeneralController.NoteOnVelocity) return velocity;
  if (index === Sf2GeneralController.NoteOnKeyNumber) return keynum;
  return null;
}

/**
 * Note-On 時点で値が確定するモジュレーター (NoteOnVelocity / NoteOnKeyNumber / NoController) を評価し、
 * 各ジェネレーターIDへの加算オフセットを返す。
 */
export function evaluateNoteOnModulators(
  modulators: readonly Sf2Modulator[],
  keynum: number,
  velocity: number,
): Record<number, number> {
  const offsets: Record<number, number> = {};

  for (const mod of modulators) {
    if (mod.amount === 0) continue;

    const src1Raw = readNoteOnSourceValue(mod.srcOper, velocity, keynum);
    if (src1Raw === null) continue;

    const amtSrcIndex = mod.amtSrcOper & 0x7f;
    const amtSrcIsCc = (mod.amtSrcOper & SF2_MOD_FLAG_CC) !== 0;
    let src2Mapped = 1;
    if (amtSrcIsCc || amtSrcIndex !== Sf2GeneralController.NoController) {
      const src2Raw = readNoteOnSourceValue(mod.amtSrcOper, velocity, keynum);
      if (src2Raw === null) continue;
      src2Mapped = mapModulatorSource(mod.amtSrcOper, src2Raw);
    }

    const src1Mapped =
      (mod.srcOper & SF2_MOD_FLAG_CC) === 0 &&
      (mod.srcOper & 0x7f) === Sf2GeneralController.NoController
        ? 1
        : mapModulatorSource(mod.srcOper, src1Raw);

    let delta = mod.amount * src1Mapped * src2Mapped;
    if (mod.transOper === SF2_MOD_TRANSFORM_ABSOLUTE) {
      delta = Math.abs(delta);
    }

    offsets[mod.destOper] = (offsets[mod.destOper] ?? 0) + delta;
  }

  return offsets;
}
