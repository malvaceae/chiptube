import { applyKeynumToTimecents, centibelsToGain, centsToHertz, timecentsToSeconds } from "./math";
import { evaluateNoteOnModulators, extractDynamicModulators, mergeModulators } from "./modulator";
import {
  Sf2Generator as G,
  type ResolvedVoiceParams,
  type Sf2Bank,
  type Sf2Preset,
  type Sf2SampleMode,
  type Sf2Zone,
} from "./types";

const defaults = new Float64Array(G.OverridingRootKey + 1);
defaults[G.InitialFilterFc] = 13500;
defaults[G.Keynum] = defaults[G.Velocity] = defaults[G.OverridingRootKey] = -1;
defaults[G.ScaleTuning] = 100;
for (const id of [
  G.DelayModLfo,
  G.DelayVibLfo,
  G.DelayVolEnv,
  G.AttackVolEnv,
  G.HoldVolEnv,
  G.DecayVolEnv,
  G.ReleaseVolEnv,
  G.DelayModEnv,
  G.AttackModEnv,
  G.HoldModEnv,
  G.DecayModEnv,
  G.ReleaseModEnv,
])
  defaults[id] = -12000;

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

function mergeGenerators(preset: Sf2Zone, instrument: Sf2Zone, sampleType: number) {
  const gen = defaults.slice();
  const local = instrument.generators;
  const offsets = preset.generators;
  for (const id in local) gen[+id] = local[id];
  if (local[G.Pan] === undefined && offsets[G.Pan] === undefined) {
    if (sampleType === 4) gen[G.Pan] = -500;
    if (sampleType === 2) gen[G.Pan] = 500;
  }
  for (const id in offsets) gen[+id] += offsets[id];
  // ジェネレーターの範囲はベンドやサンプル固有の音程補正を加える前に適用する。
  gen[G.ScaleTuning] = Math.max(0, Math.min(1200, gen[G.ScaleTuning]));
  gen[G.CoarseTune] = Math.max(-120, Math.min(120, gen[G.CoarseTune]));
  gen[G.FineTune] = Math.max(-99, Math.min(99, gen[G.FineTune]));
  return gen;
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
  const presetId = preset.bank * 128 + preset.preset;

  for (const pZone of preset.zones) {
    if (!matchesZone(pZone, midiKey, midiVelocity)) {
      continue;
    }
    const instrument = sf2.instruments[pZone.targetIndex];
    let stereo: Map<number, number> | undefined;

    for (const iZone of instrument.zones) {
      if (!matchesZone(iZone, midiKey, midiVelocity)) {
        continue;
      }
      const sample = sf2.samples[iZone.targetIndex];

      const gen = mergeGenerators(pZone, iZone, sample.sampleType);

      // SF2 §8.1.2: keynum / velocity ジェネレーターはゾーン一致後に実効値を上書きする
      const rawKeynum = gen[G.Keynum];
      const keynum = rawKeynum >= 0 && rawKeynum <= 127 ? rawKeynum : midiKey;
      const rawVelocity = gen[G.Velocity];
      const velocity = rawVelocity > 0 && rawVelocity <= 127 ? rawVelocity : midiVelocity;

      // SF2 §8.4: 既定モジュレーター + pmod/imod の Note-On 評価を適用
      const modulators = mergeModulators(
        instrument.globalModulators,
        iZone.modulators,
        preset.globalModulators,
        pZone.modulators,
      );
      const modOffsets = evaluateNoteOnModulators(modulators, keynum, velocity);
      // InitialAttenuation だけはジェネレーター値に FLUID_ATTEN_FACTOR (0.4) を掛け、
      // モジュレーター値には掛けない (FluidSynth fluid_voice.c 準拠)
      const modAttenuationCb = Math.max(0, modOffsets[G.InitialAttenuation] ?? 0);
      for (const [genIdStr, delta] of Object.entries(modOffsets)) {
        const genId = Number(genIdStr);
        if (genId === G.InitialAttenuation) continue;
        gen[genId] = (gen[genId] ?? 0) + delta;
      }

      const start = Math.max(
        sample.start,
        Math.trunc(sample.start + gen[G.StartAddrsOffset] + gen[G.StartAddrsCoarseOffset] * 32768),
      );
      const end = Math.min(
        sample.end,
        Math.trunc(sample.end + gen[G.EndAddrsOffset] + gen[G.EndAddrsCoarseOffset] * 32768),
      );
      if (end <= start) continue;
      const loopStart = Math.trunc(
        sample.startLoop + gen[G.StartLoopAddrsOffset] + gen[G.StartLoopAddrsCoarseOffset] * 32768,
      );
      const loopEnd = Math.trunc(
        sample.endLoop + gen[G.EndLoopAddrsOffset] + gen[G.EndLoopAddrsCoarseOffset] * 32768,
      );
      const validLoop = loopStart >= start && loopEnd <= end && loopEnd - loopStart >= 2;
      const sampleMode = validLoop ? decodeSampleMode(gen[G.SampleModes]) : "no-loop";
      const root = gen[G.OverridingRootKey];
      const rootKey = root >= 0 && root <= 127 ? root : sample.originalPitch;

      const volHoldTc = applyKeynumToTimecents(
        gen[G.HoldVolEnv],
        keynum,
        gen[G.KeynumToVolEnvHold],
      );
      const volDecayTc = applyKeynumToTimecents(
        gen[G.DecayVolEnv],
        keynum,
        gen[G.KeynumToVolEnvDecay],
      );
      const modHoldTc = applyKeynumToTimecents(
        gen[G.HoldModEnv],
        keynum,
        gen[G.KeynumToModEnvHold],
      );
      const modDecayTc = applyKeynumToTimecents(
        gen[G.DecayModEnv],
        keynum,
        gen[G.KeynumToModEnvDecay],
      );

      // FluidSynth fluid_voice.c 準拠: volEnvSustain は 0..1000 cB で、エンベロープ空間では 1 - cB/1000
      const sustainVolRawCb = Math.max(0, Math.min(1000, gen[G.SustainVolEnv]));
      const volEnvSustainGain = sustainVolRawCb >= 1000 ? 0 : centibelsToGain(sustainVolRawCb);
      const sustainVolCb = Math.min(960, sustainVolRawCb);
      const modEnvSustain = Math.max(0, Math.min(1, 1 - gen[G.SustainModEnv] / 1000));

      if (sample.sampleType !== 1) {
        stereo ??= new Map();
        stereo.set(iZone.targetIndex, voices.length);
      }

      const dynamicModulators = extractDynamicModulators(modulators);

      voices.push({
        sampleIndex: iZone.targetIndex,
        presetId,
        sampleRate: sample.sampleRate,
        start,
        end,
        loopStart: validLoop ? loopStart : start,
        loopEnd: validLoop ? loopEnd : start,
        sampleMode,
        keynum,
        velocity,
        rootKey,
        scaleTuning: gen[G.ScaleTuning],
        coarseTune: gen[G.CoarseTune],
        fineTuneCents: gen[G.FineTune] + sample.pitchCorrection,
        initialAttenuationCb: Math.max(0, gen[G.InitialAttenuation]),
        modAttenuationCb,
        pan: Math.max(-0.5, Math.min(0.5, gen[G.Pan] / 1000)),
        reverbSend: Math.max(0, Math.min(1, gen[G.ReverbEffectsSend] / 1000)),
        chorusSend: Math.max(0, Math.min(1, gen[G.ChorusEffectsSend] / 1000)),
        volEnvDelay: timecentsToSeconds(gen[G.DelayVolEnv]),
        volEnvAttack: timecentsToSeconds(gen[G.AttackVolEnv]),
        volEnvHold: timecentsToSeconds(volHoldTc),
        volEnvDecay: timecentsToSeconds(volDecayTc),
        volEnvSustainGain,
        volEnvSustainCb: sustainVolCb,
        volEnvRelease: Math.max(0.002, timecentsToSeconds(gen[G.ReleaseVolEnv])),
        modEnvDelay: timecentsToSeconds(gen[G.DelayModEnv]),
        modEnvAttack: timecentsToSeconds(gen[G.AttackModEnv]),
        modEnvHold: timecentsToSeconds(modHoldTc),
        modEnvDecay: timecentsToSeconds(modDecayTc),
        modEnvSustain,
        modEnvRelease: Math.max(0.002, timecentsToSeconds(gen[G.ReleaseModEnv])),
        modEnvToPitchCents: gen[G.ModEnvToPitch],
        modEnvToFilterFcCents: gen[G.ModEnvToFilterFc],
        initialFilterFcCents: Math.max(1500, Math.min(13500, gen[G.InitialFilterFc])),
        initialFilterQDb: Math.max(0, Math.min(96, gen[G.InitialFilterQ] / 10)),
        vibLfoDelay: timecentsToSeconds(gen[G.DelayVibLfo]),
        vibLfoFreqHz: centsToHertz(gen[G.FreqVibLfo]),
        vibLfoToPitchCents: gen[G.VibLfoToPitch],
        modLfoDelay: timecentsToSeconds(gen[G.DelayModLfo]),
        modLfoFreqHz: centsToHertz(gen[G.FreqModLfo]),
        modLfoToPitchCents: gen[G.ModLfoToPitch],
        modLfoToFilterFcCents: gen[G.ModLfoToFilterFc],
        modLfoToVolumeCb: gen[G.ModLfoToVolume],
        exclusiveClass: Math.max(0, gen[G.ExclusiveClass]),
        dynamicModulators,
      });
    }
    if (stereo) {
      for (const [id, index] of stereo) {
        const sample = sf2.samples[id];
        if (sample.sampleType === 4) voices[index].stereoRight = stereo.get(sample.sampleLink);
      }
    }
  }

  return voices;
}
