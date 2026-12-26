import { applyKeynumToTimecents, centibelsToGain, centsToHertz, timecentsToSeconds } from "./math";
import { evaluateNoteOnModulators, extractDynamicModulators, mergeModulators } from "./modulator";
import {
  INSTRUMENT_ONLY_GENERATORS,
  Sf2Generator,
  type ResolvedVoiceParams,
  type Sf2Bank,
  type Sf2Preset,
  type Sf2SampleMode,
  type Sf2Zone,
} from "./types";

/** SF2 2.04 仕様 Table 8.1.3 既定値 */
const DEFAULT_GENERATORS: Readonly<Record<number, number>> = {
  [Sf2Generator.StartAddrsOffset]: 0,
  [Sf2Generator.EndAddrsOffset]: 0,
  [Sf2Generator.StartLoopAddrsOffset]: 0,
  [Sf2Generator.EndLoopAddrsOffset]: 0,
  [Sf2Generator.StartAddrsCoarseOffset]: 0,
  [Sf2Generator.EndAddrsCoarseOffset]: 0,
  [Sf2Generator.StartLoopAddrsCoarseOffset]: 0,
  [Sf2Generator.EndLoopAddrsCoarseOffset]: 0,
  [Sf2Generator.ModLfoToPitch]: 0,
  [Sf2Generator.VibLfoToPitch]: 0,
  [Sf2Generator.ModEnvToPitch]: 0,
  [Sf2Generator.InitialFilterFc]: 13500,
  [Sf2Generator.InitialFilterQ]: 0,
  [Sf2Generator.ModLfoToFilterFc]: 0,
  [Sf2Generator.ModEnvToFilterFc]: 0,
  [Sf2Generator.ModLfoToVolume]: 0,
  [Sf2Generator.ChorusEffectsSend]: 0,
  [Sf2Generator.ReverbEffectsSend]: 0,
  [Sf2Generator.Pan]: 0,
  [Sf2Generator.DelayModLfo]: -12000,
  [Sf2Generator.FreqModLfo]: 0,
  [Sf2Generator.DelayVibLfo]: -12000,
  [Sf2Generator.FreqVibLfo]: 0,
  [Sf2Generator.DelayModEnv]: -12000,
  [Sf2Generator.AttackModEnv]: -12000,
  [Sf2Generator.HoldModEnv]: -12000,
  [Sf2Generator.DecayModEnv]: -12000,
  [Sf2Generator.SustainModEnv]: 0,
  [Sf2Generator.ReleaseModEnv]: -12000,
  [Sf2Generator.KeynumToModEnvHold]: 0,
  [Sf2Generator.KeynumToModEnvDecay]: 0,
  [Sf2Generator.DelayVolEnv]: -12000,
  [Sf2Generator.AttackVolEnv]: -12000,
  [Sf2Generator.HoldVolEnv]: -12000,
  [Sf2Generator.DecayVolEnv]: -12000,
  [Sf2Generator.SustainVolEnv]: 0,
  [Sf2Generator.ReleaseVolEnv]: -12000,
  [Sf2Generator.KeynumToVolEnvHold]: 0,
  [Sf2Generator.KeynumToVolEnvDecay]: 0,
  [Sf2Generator.Keynum]: -1,
  [Sf2Generator.Velocity]: -1,
  [Sf2Generator.InitialAttenuation]: 0,
  [Sf2Generator.CoarseTune]: 0,
  [Sf2Generator.FineTune]: 0,
  [Sf2Generator.SampleModes]: 0,
  [Sf2Generator.ScaleTuning]: 100,
  [Sf2Generator.ExclusiveClass]: 0,
  [Sf2Generator.OverridingRootKey]: -1,
};

function matchesZone(zone: Sf2Zone, key: number, velocity: number): boolean {
  return (
    key >= zone.keyRange.lo &&
    key <= zone.keyRange.hi &&
    velocity >= zone.velRange.lo &&
    velocity <= zone.velRange.hi
  );
}

function decodeSampleMode(raw: number): Sf2SampleMode {
  const mode = raw & 0x03;
  if (mode === 1) return "loop-continuous";
  if (mode === 3) return "loop-until-release";
  return "no-loop";
}

function mergeGenerators(
  instGlobal: Sf2Zone | null,
  instLocal: Sf2Zone,
  presetGlobal: Sf2Zone | null,
  presetLocal: Sf2Zone,
): Record<number, number> {
  // 1. 仕様既定値から開始し、インストゥルメントのグローバル→ローカルで上書き (SF2 §8.1.3)
  const merged: Record<number, number> = { ...DEFAULT_GENERATORS };

  if (instGlobal) {
    for (const [k, v] of Object.entries(instGlobal.generators)) {
      merged[Number(k)] = v;
    }
  }
  for (const [k, v] of Object.entries(instLocal.generators)) {
    merged[Number(k)] = v;
  }

  // 2. プリセットのグローバル→ローカルを結合し、許可されたジェネレーターのみ加算 (SF2 §9.4)
  const presetOffset: Record<number, number> = {};
  if (presetGlobal) {
    for (const [k, v] of Object.entries(presetGlobal.generators)) {
      presetOffset[Number(k)] = v;
    }
  }
  for (const [k, v] of Object.entries(presetLocal.generators)) {
    presetOffset[Number(k)] = v;
  }

  for (const [k, v] of Object.entries(presetOffset)) {
    const id = Number(k);
    if (!INSTRUMENT_ONLY_GENERATORS.has(id)) {
      merged[id] = (merged[id] ?? 0) + v;
    }
  }

  return merged;
}

export function findPreset(bank: Sf2Bank, bankNumber: number, program: number): Sf2Preset | null {
  if (bankNumber < 0 || bankNumber > 128 || program < 0 || program > 127) return null;
  return (
    bank.presets.find((p) => p.zones.length && p.bank === bankNumber && p.preset === program) ??
    null
  );
}

export function resolveVoiceParams(
  sf2: Sf2Bank,
  preset: Sf2Preset,
  midiKey: number,
  midiVelocity: number,
): ResolvedVoiceParams[] {
  const voices: ResolvedVoiceParams[] = [];
  if (preset.bank > 128 || preset.preset > 127) return voices;
  const totalSamples = sf2.sampleData.length;

  for (const pZone of preset.zones) {
    if (pZone.targetIndex === null || !matchesZone(pZone, midiKey, midiVelocity)) {
      continue;
    }
    const instrument = sf2.instruments[pZone.targetIndex];
    if (!instrument) continue;

    for (const iZone of instrument.zones) {
      if (iZone.targetIndex === null || !matchesZone(iZone, midiKey, midiVelocity)) {
        continue;
      }
      const sample = sf2.samples[iZone.targetIndex];
      if (!sample || sample.end <= sample.start) continue;

      const gen = mergeGenerators(instrument.globalZone, iZone, preset.globalZone, pZone);

      // SF2 §8.1.2: keynum / velocity ジェネレーターはゾーン一致後に実効値を上書きする
      const rawKeynum = gen[Sf2Generator.Keynum];
      const keynum = rawKeynum >= 0 && rawKeynum <= 127 ? rawKeynum : midiKey;
      const rawVelocity = gen[Sf2Generator.Velocity];
      const velocity = rawVelocity >= 0 && rawVelocity <= 127 ? rawVelocity : midiVelocity;

      // SF2 §8.4: 既定モジュレーター + pmod/imod の Note-On 評価を適用
      const modulators = mergeModulators(
        instrument.globalZone?.modulators ?? [],
        iZone.modulators,
        preset.globalZone?.modulators ?? [],
        pZone.modulators,
      );
      const modOffsets = evaluateNoteOnModulators(modulators, keynum, velocity);
      // InitialAttenuation だけはジェネレーター値に FLUID_ATTEN_FACTOR (0.4) を掛け、
      // モジュレーター値には掛けない (FluidSynth fluid_voice.c 準拠)
      const modAttenuationCb = Math.max(0, modOffsets[Sf2Generator.InitialAttenuation] ?? 0);
      for (const [genIdStr, delta] of Object.entries(modOffsets)) {
        const genId = Number(genIdStr);
        if (genId === Sf2Generator.InitialAttenuation) continue;
        gen[genId] = (gen[genId] ?? 0) + delta;
      }

      const start = Math.max(
        0,
        Math.min(
          totalSamples,
          sample.start +
            gen[Sf2Generator.StartAddrsOffset] +
            gen[Sf2Generator.StartAddrsCoarseOffset] * 32768,
        ),
      );
      const end = Math.max(
        start,
        Math.min(
          totalSamples,
          sample.end +
            gen[Sf2Generator.EndAddrsOffset] +
            gen[Sf2Generator.EndAddrsCoarseOffset] * 32768,
        ),
      );
      if (end <= start) continue;

      const loopStart = Math.max(
        start,
        Math.min(
          end,
          sample.startLoop +
            gen[Sf2Generator.StartLoopAddrsOffset] +
            gen[Sf2Generator.StartLoopAddrsCoarseOffset] * 32768,
        ),
      );
      const loopEnd = Math.max(
        loopStart,
        Math.min(
          end,
          sample.endLoop +
            gen[Sf2Generator.EndLoopAddrsOffset] +
            gen[Sf2Generator.EndLoopAddrsCoarseOffset] * 32768,
        ),
      );

      let sampleMode = decodeSampleMode(gen[Sf2Generator.SampleModes]);
      if (sampleMode !== "no-loop" && loopEnd <= loopStart) {
        sampleMode = "no-loop";
      }

      const overridingRoot = gen[Sf2Generator.OverridingRootKey];
      const rootKey =
        overridingRoot >= 0 && overridingRoot <= 127
          ? overridingRoot
          : sample.originalPitch <= 127
            ? sample.originalPitch
            : 60;

      const volHoldTc = applyKeynumToTimecents(
        gen[Sf2Generator.HoldVolEnv],
        keynum,
        gen[Sf2Generator.KeynumToVolEnvHold],
      );
      const volDecayTc = applyKeynumToTimecents(
        gen[Sf2Generator.DecayVolEnv],
        keynum,
        gen[Sf2Generator.KeynumToVolEnvDecay],
      );
      const modHoldTc = applyKeynumToTimecents(
        gen[Sf2Generator.HoldModEnv],
        keynum,
        gen[Sf2Generator.KeynumToModEnvHold],
      );
      const modDecayTc = applyKeynumToTimecents(
        gen[Sf2Generator.DecayModEnv],
        keynum,
        gen[Sf2Generator.KeynumToModEnvDecay],
      );

      // FluidSynth fluid_voice.c 準拠: volEnvSustain は 0..1000 cB で、エンベロープ空間では 1 - cB/1000
      const sustainVolRawCb = Math.max(0, Math.min(1000, gen[Sf2Generator.SustainVolEnv]));
      const volEnvSustainGain = sustainVolRawCb >= 1000 ? 0 : centibelsToGain(sustainVolRawCb);
      const sustainVolCb = Math.min(960, sustainVolRawCb);
      const modEnvSustain = Math.max(0, Math.min(1, 1 - gen[Sf2Generator.SustainModEnv] / 1000));

      // SF2 §7.10: ステレオサンプル (Left=4 / Right=2) で Pan が未指定 (0) の場合は左右端へ既定配置
      let resolvedPan = gen[Sf2Generator.Pan] / 1000;
      if (gen[Sf2Generator.Pan] === 0) {
        if (sample.sampleType === 4) resolvedPan = -0.5;
        else if (sample.sampleType === 2) resolvedPan = 0.5;
      }

      const dynamicModulators = extractDynamicModulators(modulators);

      voices.push({
        sampleIndex: iZone.targetIndex,
        sampleRate: sample.sampleRate > 0 ? sample.sampleRate : 44100,
        start,
        end,
        loopStart,
        loopEnd,
        sampleMode,
        keynum,
        velocity,
        rootKey,
        scaleTuning: gen[Sf2Generator.ScaleTuning],
        coarseTune: gen[Sf2Generator.CoarseTune],
        fineTuneCents: gen[Sf2Generator.FineTune] + sample.pitchCorrection,
        initialAttenuationCb: Math.max(0, gen[Sf2Generator.InitialAttenuation]),
        modAttenuationCb,
        pan: Math.max(-0.5, Math.min(0.5, resolvedPan)),
        reverbSend: Math.max(0, Math.min(1, gen[Sf2Generator.ReverbEffectsSend] / 1000)),
        chorusSend: Math.max(0, Math.min(1, gen[Sf2Generator.ChorusEffectsSend] / 1000)),
        volEnvDelay: timecentsToSeconds(gen[Sf2Generator.DelayVolEnv]),
        volEnvAttack: timecentsToSeconds(gen[Sf2Generator.AttackVolEnv]),
        volEnvHold: timecentsToSeconds(volHoldTc),
        volEnvDecay: timecentsToSeconds(volDecayTc),
        volEnvSustainGain,
        volEnvSustainCb: sustainVolCb,
        volEnvRelease: Math.max(0.002, timecentsToSeconds(gen[Sf2Generator.ReleaseVolEnv])),
        modEnvDelay: timecentsToSeconds(gen[Sf2Generator.DelayModEnv]),
        modEnvAttack: timecentsToSeconds(gen[Sf2Generator.AttackModEnv]),
        modEnvHold: timecentsToSeconds(modHoldTc),
        modEnvDecay: timecentsToSeconds(modDecayTc),
        modEnvSustain,
        modEnvRelease: Math.max(0.002, timecentsToSeconds(gen[Sf2Generator.ReleaseModEnv])),
        modEnvToPitchCents: gen[Sf2Generator.ModEnvToPitch],
        modEnvToFilterFcCents: gen[Sf2Generator.ModEnvToFilterFc],
        initialFilterFcCents: Math.max(1500, Math.min(13500, gen[Sf2Generator.InitialFilterFc])),
        initialFilterQDb: Math.max(0, Math.min(96, gen[Sf2Generator.InitialFilterQ] / 10)),
        vibLfoDelay: timecentsToSeconds(gen[Sf2Generator.DelayVibLfo]),
        vibLfoFreqHz: centsToHertz(gen[Sf2Generator.FreqVibLfo]),
        vibLfoToPitchCents: gen[Sf2Generator.VibLfoToPitch],
        modLfoDelay: timecentsToSeconds(gen[Sf2Generator.DelayModLfo]),
        modLfoFreqHz: centsToHertz(gen[Sf2Generator.FreqModLfo]),
        modLfoToPitchCents: gen[Sf2Generator.ModLfoToPitch],
        modLfoToFilterFcCents: gen[Sf2Generator.ModLfoToFilterFc],
        modLfoToVolumeCb: gen[Sf2Generator.ModLfoToVolume],
        exclusiveClass: Math.max(0, gen[Sf2Generator.ExclusiveClass]),
        dynamicModulators,
      });
    }
  }

  return voices;
}
