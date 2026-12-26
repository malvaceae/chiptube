// @ts-check
/** @typedef {import("../../lib/sf2/types").Sf2Modulator} Modulator */

/** SoundFont 2.04仕様§8.1.2のジェネレーターID */
export const Sf2Generator = /** @type {const} */ ({
  StartAddrsOffset: 0,
  EndAddrsOffset: 1,
  StartLoopAddrsOffset: 2,
  EndLoopAddrsOffset: 3,
  StartAddrsCoarseOffset: 4,
  ModLfoToPitch: 5,
  VibLfoToPitch: 6,
  ModEnvToPitch: 7,
  InitialFilterFc: 8,
  InitialFilterQ: 9,
  ModLfoToFilterFc: 10,
  ModEnvToFilterFc: 11,
  EndAddrsCoarseOffset: 12,
  ModLfoToVolume: 13,
  ChorusEffectsSend: 15,
  ReverbEffectsSend: 16,
  Pan: 17,
  DelayModLfo: 21,
  FreqModLfo: 22,
  DelayVibLfo: 23,
  FreqVibLfo: 24,
  DelayModEnv: 25,
  AttackModEnv: 26,
  HoldModEnv: 27,
  DecayModEnv: 28,
  SustainModEnv: 29,
  ReleaseModEnv: 30,
  KeynumToModEnvHold: 31,
  KeynumToModEnvDecay: 32,
  DelayVolEnv: 33,
  AttackVolEnv: 34,
  HoldVolEnv: 35,
  DecayVolEnv: 36,
  SustainVolEnv: 37,
  ReleaseVolEnv: 38,
  KeynumToVolEnvHold: 39,
  KeynumToVolEnvDecay: 40,
  Instrument: 41,
  KeyRange: 43,
  VelRange: 44,
  StartLoopAddrsCoarseOffset: 45,
  Keynum: 46,
  Velocity: 47,
  InitialAttenuation: 48,
  EndLoopAddrsCoarseOffset: 50,
  CoarseTune: 51,
  FineTune: 52,
  SampleID: 53,
  SampleModes: 54,
  ScaleTuning: 56,
  ExclusiveClass: 57,
  OverridingRootKey: 58,
});

/** SF2 §8.2.1 汎用コントローラー種別 (CCフラグ=0のとき) */
export const Sf2GeneralController = /** @type {const} */ ({
  NoController: 0,
  NoteOnVelocity: 2,
  NoteOnKeyNumber: 3,
  PolyPressure: 10,
  ChannelPressure: 13,
  PitchWheel: 14,
  PitchWheelSensitivity: 16,
  Link: 127,
});

export const SF2_MOD_FLAG_CC = 1 << 7;
export const SF2_MOD_FLAG_NEGATIVE = 1 << 8;
export const SF2_MOD_FLAG_BIPOLAR = 1 << 9;
export const SF2_MOD_TYPE_LINEAR = 0 << 10;
export const SF2_MOD_TYPE_CONCAVE = 1 << 10;
export const SF2_MOD_TYPE_CONVEX = 2 << 10;
export const SF2_MOD_TYPE_SWITCH = 3 << 10;

export const SF2_MOD_TRANSFORM_LINEAR = 0;
export const SF2_MOD_TRANSFORM_ABSOLUTE = 2;

const G = Sf2Generator;
// SF2 §9.6のリアルタイム操作に対応する宛先と、FluidSynthのジェネレーター別のNRPN倍率。
/** @type {Readonly<Record<number,number>>} */
export const SF2_NRPN_SCALE = Object.freeze({
  [G.ModLfoToPitch]: 2,
  [G.VibLfoToPitch]: 2,
  [G.ModEnvToPitch]: 2,
  [G.InitialFilterFc]: 2,
  [G.InitialFilterQ]: 1,
  [G.ModLfoToFilterFc]: 2,
  [G.ModEnvToFilterFc]: 2,
  [G.ModLfoToVolume]: 1,
  [G.ChorusEffectsSend]: 1,
  [G.ReverbEffectsSend]: 1,
  [G.Pan]: 1,
  [G.DelayModLfo]: 2,
  [G.FreqModLfo]: 4,
  [G.DelayVibLfo]: 2,
  [G.FreqVibLfo]: 4,
  [G.DelayModEnv]: 2,
  [G.AttackModEnv]: 2,
  [G.HoldModEnv]: 2,
  [G.DecayModEnv]: 2,
  [G.SustainModEnv]: 1,
  [G.ReleaseModEnv]: 2,
  [G.KeynumToModEnvHold]: 1,
  [G.KeynumToModEnvDecay]: 1,
  [G.DelayVolEnv]: 2,
  [G.AttackVolEnv]: 2,
  [G.HoldVolEnv]: 2,
  [G.DecayVolEnv]: 2,
  [G.SustainVolEnv]: 1,
  [G.ReleaseVolEnv]: 2,
  [G.KeynumToVolEnvHold]: 1,
  [G.KeynumToVolEnvDecay]: 1,
  [G.InitialAttenuation]: 1,
  [G.CoarseTune]: 1,
  [G.FineTune]: 1,
});

const C = Sf2GeneralController;
const cc = SF2_MOD_FLAG_CC;
const negative = SF2_MOD_FLAG_NEGATIVE;
const bipolar = SF2_MOD_FLAG_BIPOLAR;
const concaveNegative = SF2_MOD_TYPE_CONCAVE | negative;

/**
 * @param {number} srcOper
 * @param {number} destOper
 * @param {number} amount
 * @param {number} [amtSrcOper]
 * @returns {Modulator}
 */
function mod(srcOper, destOper, amount, amtSrcOper = 0) {
  return { srcOper, destOper, amount, amtSrcOper, transOper: SF2_MOD_TRANSFORM_LINEAR };
}

export const SF2_DEFAULT_NOTE_ON_MODULATORS = [
  mod(C.NoteOnVelocity | concaveNegative, G.InitialAttenuation, 960),
  mod(
    C.NoteOnVelocity | negative,
    G.InitialFilterFc,
    -2400,
    C.NoteOnVelocity | SF2_MOD_TYPE_SWITCH,
  ),
];
export const DEFAULT_DYNAMIC_MODULATORS = [
  mod(C.ChannelPressure, G.VibLfoToPitch, 50),
  mod(cc | 1, G.VibLfoToPitch, 50),
  mod(cc | 7 | concaveNegative, G.InitialAttenuation, 960),
  mod(cc | 10 | bipolar, G.Pan, 500),
  mod(cc | 11 | concaveNegative, G.InitialAttenuation, 960),
  mod(cc | 91, G.ReverbEffectsSend, 200),
  mod(cc | 93, G.ChorusEffectsSend, 200),
  mod(C.PitchWheel | bipolar, G.FineTune, 12700, C.PitchWheelSensitivity),
];
export const SF2_DEFAULT_MODULATORS = [
  ...SF2_DEFAULT_NOTE_ON_MODULATORS,
  ...DEFAULT_DYNAMIC_MODULATORS,
];

const concave = new Float64Array(128);
for (let i = 1; i < 127; i++) concave[i] = (-40 / 96) * Math.log10((127 - i) / 127);
concave[127] = 1;

/** @param {number} x */
export function sf2Concave(x) {
  if (x <= 0) return 0;
  if (x >= 127) return 1;
  const index = Math.floor(x);
  return concave[index] + (concave[index + 1] - concave[index]) * (x - index);
}

/** @param {number} x */
export function sf2Convex(x) {
  return 1 - sf2Concave(127 - x);
}

/**
 * FluidSynth 2.6.4の正規化に合わせ、7bitと14bitで中央と最大値を区別する。
 * @param {number} oper
 * @param {number} value
 */
export function mapModulatorSource(oper, value) {
  const source = oper & 255;
  if (source === 0) return 1;
  const range = source === C.PitchWheel ? 16384 : 128;
  // RPN0の感度は127半音にLSBのセント値を加えた実数まで取る。
  const raw = source === C.PitchWheelSensitivity ? value : Math.max(0, Math.min(range - 1, value));
  const max = (range - 1) / range;
  return applyCurve(oper, (oper & negative ? range - 1 - raw : raw) / range, max);
}

/** @param {number} oper @param {number} x @param {number} max */
function applyCurve(oper, x, max) {
  const signed = (oper & bipolar) !== 0;
  if (signed && x !== max) x = 2 * x - 1;
  switch (oper >>> 10) {
    case 0:
      return x;
    case 1:
      return x < 0 ? -sf2Concave(-x * 128) : Math.min(max, sf2Concave(x * 128));
    case 2:
      return x < 0 ? -sf2Convex(-x * 128) : Math.min(max, sf2Convex(x * 128));
    case 3:
      return signed ? (x >= 0 ? 1 : -1) : x >= 0.5 ? 1 : 0;
    default:
      return 0;
  }
}

/**
 * @typedef {ReturnType<typeof import("./midi-channel.js").createChannelState>} Controllers
 * @param {number} oper
 * @param {number} key
 * @param {number} velocity
 * @param {number} pitch
 * @param {Controllers} [channel]
 */
function readSource(oper, key, velocity, pitch, channel) {
  const index = oper & 127;
  if (oper & cc) return channel ? mapModulatorSource(oper, channel.cc[index]) : 0;
  switch (index) {
    case C.NoController:
      return 1;
    case C.NoteOnKeyNumber:
      return mapModulatorSource(oper, key);
    case C.NoteOnVelocity:
      return mapModulatorSource(oper, velocity);
    case C.PolyPressure:
      return channel ? mapModulatorSource(oper, channel.keyPressure[pitch]) : 0;
    case C.ChannelPressure:
      return channel ? mapModulatorSource(oper, channel.channelPressure) : 0;
    case C.PitchWheel:
      return channel ? mapModulatorSource(oper, channel.pitchBend + 8192) : 0;
    case C.PitchWheelSensitivity:
      return channel ? mapModulatorSource(oper, channel.pitchBendRangeSemitones) : 0;
    default:
      return 0;
  }
}

/** @param {Modulator} m @param {number} primary @param {number} secondary */
function transform(m, primary, secondary) {
  const amount = m.amount * primary * secondary;
  if (m.transOper === SF2_MOD_TRANSFORM_ABSOLUTE) return Math.abs(amount);
  return m.transOper === SF2_MOD_TRANSFORM_LINEAR ? amount : 0;
}

/**
 * @param {readonly import("../../lib/sf2/types").Sf2LinkStep[]} steps
 * @param {number[]} stack
 * @param {number} key
 * @param {number} velocity
 * @param {number} pitch
 * @param {Controllers} [channel]
 */
function evaluateLink(steps, stack, key, velocity, pitch, channel) {
  let depth = 0;
  for (const step of steps) {
    let primary;
    if (!step.inputs) {
      primary = readSource(step.srcOper, key, velocity, pitch, channel);
    } else {
      let sum = 0;
      for (let i = 0; i < step.inputs; i++) sum += stack[--depth];
      // 連結元の出力範囲から正規化する。範囲が空なら反転や双極指定でも変調しない。
      const x = step.span ? Math.max(0, Math.min(1, (sum - step.min) / step.span)) : 0;
      primary = step.span ? applyCurve(step.srcOper, step.srcOper & negative ? 1 - x : x, 1) : 0;
    }
    const secondary = readSource(step.amtSrcOper, key, velocity, pitch, channel);
    stack[depth++] = transform(step, primary, secondary);
  }
  return stack[0];
}

/**
 * @param {Modulator} m
 * @param {number} key
 * @param {number} velocity
 * @param {number} pitch
 * @param {Controllers} [channel]
 * @param {number[]} [stack]
 */
export function evaluateModulator(m, key, velocity, pitch, channel, stack) {
  if (m.amount === 0) return 0;
  if (m.link) return evaluateLink(m.link.steps, stack ?? [], key, velocity, pitch, channel);
  // FluidSynthの旧式の既定変調は登録されるが評価値は0。別の副入力や2.04の明示指定は有効。
  if (
    m.destOper === G.InitialFilterFc &&
    m.srcOper === (negative | C.NoteOnVelocity) &&
    m.amtSrcOper === (SF2_MOD_TYPE_SWITCH | C.NoteOnVelocity)
  )
    return 0;
  let primary = readSource(m.srcOper, key, velocity, pitch, channel);
  if (
    channel &&
    (m.srcOper & 255) === (cc | 1) &&
    (m.destOper === G.VibLfoToPitch || m.destOper === G.ModLfoToPitch)
  ) {
    primary *= channel.modulationDepthCents / 50;
  }
  return transform(m, primary, readSource(m.amtSrcOper, key, velocity, pitch, channel));
}
