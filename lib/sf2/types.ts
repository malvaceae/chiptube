/** SoundFont 2.04 仕様 Table 8.1.2 のジェネレーターID */
export const Sf2Generator = {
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
} as const;

export type Sf2GeneratorId = (typeof Sf2Generator)[keyof typeof Sf2Generator];

/** プリセットレベルでは無効とされるジェネレーター (SF2 2.04 §9.4) */
export const INSTRUMENT_ONLY_GENERATORS = new Set<number>([
  Sf2Generator.StartAddrsOffset,
  Sf2Generator.EndAddrsOffset,
  Sf2Generator.StartLoopAddrsOffset,
  Sf2Generator.EndLoopAddrsOffset,
  Sf2Generator.StartAddrsCoarseOffset,
  Sf2Generator.EndAddrsCoarseOffset,
  Sf2Generator.StartLoopAddrsCoarseOffset,
  Sf2Generator.EndLoopAddrsCoarseOffset,
  Sf2Generator.Keynum,
  Sf2Generator.Velocity,
  Sf2Generator.SampleModes,
  Sf2Generator.ExclusiveClass,
  Sf2Generator.OverridingRootKey,
]);

export interface Sf2Range {
  lo: number;
  hi: number;
}

/** SF2 2.04 §7.4 / §7.8 モジュレーターエントリ (sfModList) */
export interface Sf2Modulator {
  /** ソース1演算子 (index, CC flag, direction, polarity, curve type) */
  srcOper: number;
  /** 変調先のジェネレーターID */
  destOper: number;
  /** 変調スケール量 */
  amount: number;
  /** ソース2演算子 (0 = 常に1.0) */
  amtSrcOper: number;
  /** 変換種別 (0 = Linear, 2 = Absolute) */
  transOper: number;
}

export interface Sf2Zone {
  keyRange: Sf2Range;
  velRange: Sf2Range;
  generators: Record<number, number>;
  modulators: Sf2Modulator[];
  /** プリセットゾーンでは instrumentIndex、インストゥルメントゾーンでは sampleIndex */
  targetIndex: number;
}

interface ZoneGroup {
  name: string;
  globalModulators: Sf2Modulator[];
  zones: Sf2Zone[];
}

export type Sf2Instrument = ZoneGroup;

export interface Sf2Preset extends ZoneGroup {
  preset: number;
  bank: number;
}

export interface Sf2SampleHeader {
  name: string;
  start: number;
  end: number;
  startLoop: number;
  endLoop: number;
  sampleRate: number;
  originalPitch: number;
  pitchCorrection: number;
  sampleLink: number;
  sampleType: number;
}

export interface Sf2Diagnostic {
  code:
    | "INVALID_INFO"
    | "IGNORED_SM24"
    | "SHORT_GUARD"
    | "NONSTANDARD_LOOP"
    | "UNPAIRED_ZONE"
    | "EMPTY_HEADER"
    | "INVALID_PRESET"
    | "INVALID_PITCH"
    | "IGNORED_GENERATOR"
    | "IGNORED_ZONE";
  chunk: string;
  index?: number;
}

export interface Sf2Bank {
  name: string;
  sampleBits: 16 | 24;
  diagnostics: Sf2Diagnostic[];
  presets: Sf2Preset[];
  instruments: Sf2Instrument[];
  samples: Sf2SampleHeader[];
  /** 正規化済みモノラルPCM (-1.0 ~ 1.0) */
  sampleData: Float32Array;
}

export type Sf2SampleMode = "no-loop" | "loop-continuous" | "loop-until-release";

export interface ResolvedVoiceParams {
  sampleIndex: number;
  presetId: number;
  /** 同時に発音するステレオペアの右側のボイス番号 */
  stereoRight?: number;
  sampleRate: number;
  start: number;
  end: number;
  loopStart: number;
  loopEnd: number;
  sampleMode: Sf2SampleMode;
  /** 再生ピッチ計算用の基準キーとチューニング */
  keynum: number;
  velocity: number;
  rootKey: number;
  scaleTuning: number;
  coarseTune: number;
  fineTuneCents: number;
  /** ジェネレーター由来の減衰量 (cB、FluidSynth の 0.4 補正前) */
  initialAttenuationCb: number;
  /** Note-On モジュレーター由来の減衰量 (cB、0.4 補正は掛けない) */
  modAttenuationCb: number;
  /** -0.5 (左端) ~ +0.5 (右端) */
  pan: number;
  /** センドエフェクト量 (0..1) */
  reverbSend: number;
  chorusSend: number;
  /** ボリュームエンベロープ (秒 / リニアサステイン 0..1 / cBサステイン 0..960) */
  volEnvDelay: number;
  volEnvAttack: number;
  volEnvHold: number;
  volEnvDecay: number;
  volEnvSustainGain: number;
  volEnvSustainCb: number;
  volEnvRelease: number;
  /** モジュレーションエンベロープ */
  modEnvDelay: number;
  modEnvAttack: number;
  modEnvHold: number;
  modEnvDecay: number;
  modEnvSustain: number;
  modEnvRelease: number;
  modEnvToPitchCents: number;
  modEnvToFilterFcCents: number;
  /** ローパスフィルタ */
  initialFilterFcCents: number;
  initialFilterQDb: number;
  /** ビブラート / モジュレーションLFO */
  vibLfoDelay: number;
  vibLfoFreqHz: number;
  vibLfoToPitchCents: number;
  modLfoDelay: number;
  modLfoFreqHz: number;
  modLfoToPitchCents: number;
  modLfoToFilterFcCents: number;
  modLfoToVolumeCb: number;
  /** 同時発音排他クラス (0 = なし) */
  exclusiveClass: number;
  /** 再生中に CC / ChannelPressure / PitchWheel で動的評価するモジュレーター群 */
  dynamicModulators: Sf2Modulator[];
}

export type Sf2ParseErrorCode =
  | "INVALID_RIFF"
  | "MISSING_CHUNK"
  | "MALFORMED_CHUNK"
  | "UNSUPPORTED_VERSION"
  | "UNSUPPORTED_SAMPLE"
  | "INVALID_SAMPLE"
  | "INVALID_REFERENCE"
  | "UNEXPECTED_EOF";

export class Sf2ParseError extends Error {
  readonly code: Sf2ParseErrorCode;

  constructor(code: Sf2ParseErrorCode, message: string) {
    super(message);
    this.name = "Sf2ParseError";
    this.code = code;
  }
}
