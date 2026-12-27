import { DEFAULT_MAX_VOICES } from "../../public/worklets/sf2-parameters.js";
import { generatorAttenuationCb } from "./math";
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

function mergeGenerators(preset: Sf2Zone, instrument: Sf2Zone) {
  const gen = defaults.slice();
  const local = instrument.generators;
  const offsets = preset.generators;
  for (const id in local) gen[+id] = local[id];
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

interface Layer {
  zone: Sf2Zone;
  index: number;
  start: number;
  end: number;
  right?: Layer;
  pairedRight?: boolean;
}

function selectLayers(sf2: Sf2Bank, zones: Sf2Zone[], key: number, velocity: number) {
  const layers: Layer[] = [];
  let stereo: Map<number, Layer[]> | undefined;
  for (let index = 0; index < zones.length; index++) {
    const zone = zones[index];
    if (!matchesZone(zone, key, velocity)) continue;
    const sample = sf2.samples[zone.targetIndex];
    // §8.1.1、§9.4で再生区間のオフセットは楽器のジェネレーターだけに依存する。
    const g = zone.generators;
    const start =
      sample.start +
      Math.max(0, (g[G.StartAddrsOffset] ?? 0) + (g[G.StartAddrsCoarseOffset] ?? 0) * 32768);
    const end =
      sample.end +
      Math.min(0, (g[G.EndAddrsOffset] ?? 0) + (g[G.EndAddrsCoarseOffset] ?? 0) * 32768);
    if (end <= start) continue;
    const layer: Layer = { zone, index, start, end };
    layers.push(layer);
    if (sample.sampleType === 1) continue;
    stereo ??= new Map();
    const group = stereo.get(zone.targetIndex);
    if (group) group.push(layer);
    else stereo.set(zone.targetIndex, [layer]);
  }
  if (stereo) {
    for (const [id, left] of stereo) {
      const sample = sf2.samples[id];
      if (sample.sampleType !== 4) continue;
      const right = stereo.get(sample.sampleLink);
      if (!right) continue;
      for (let i = 0; i < Math.min(left.length, right.length); i++) {
        left[i].right = right[i];
        right[i].pairedRight = true;
      }
    }
  }
  return { layers, hasSingle: layers.some((layer) => !layer.right && !layer.pairedRight) };
}

function resolveLayer(
  sf2: Sf2Bank,
  preset: Sf2Preset,
  presetZoneIndex: number,
  layer: Layer,
  midiKey: number,
  midiVelocity: number,
): ResolvedVoiceParams {
  const pZone = preset.zones[presetZoneIndex];
  const { zone: iZone, start, end } = layer;
  const instrument = sf2.instruments[pZone.targetIndex];
  const sample = sf2.samples[iZone.targetIndex];
  const gen = mergeGenerators(pZone, iZone);

  const rawKeynum = gen[G.Keynum];
  const keynum = rawKeynum >= 0 && rawKeynum <= 127 ? rawKeynum : midiKey;
  const rawVelocity = gen[G.Velocity];
  const velocity = rawVelocity > 0 && rawVelocity <= 127 ? rawVelocity : midiVelocity;

  const modulators = mergeModulators(
    instrument.globalModulators,
    iZone.modulators,
    preset.globalModulators,
    pZone.modulators,
  );
  const modOffsets = evaluateNoteOnModulators(modulators, keynum, velocity);
  gen[G.InitialAttenuation] = generatorAttenuationCb(gen[G.InitialAttenuation]);
  for (const id in modOffsets) gen[+id] += modOffsets[id];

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

  return {
    sampleIndex: iZone.targetIndex,
    presetId: preset.bank * 128 + preset.preset,
    // pbagとibagの添字はどちらも16bit。同じ標本を使う別ゾーンを区別する。
    zoneId: presetZoneIndex * 65536 + layer.index,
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
    fineTuneCents: gen[G.FineTune],
    pitchCorrection: sample.pitchCorrection,
    attenuationCb: gen[G.InitialAttenuation],
    pan: gen[G.Pan] / 1000,
    reverbSend: gen[G.ReverbEffectsSend] / 1000,
    chorusSend: gen[G.ChorusEffectsSend] / 1000,
    timingGenerators: Array.from(gen.subarray(G.DelayModLfo, G.KeynumToVolEnvDecay + 1)),
    modEnvToPitchCents: gen[G.ModEnvToPitch],
    modEnvToFilterFcCents: gen[G.ModEnvToFilterFc],
    initialFilterFcCents: gen[G.InitialFilterFc],
    initialFilterQDb: gen[G.InitialFilterQ] / 10,
    vibLfoToPitchCents: gen[G.VibLfoToPitch],
    modLfoToPitchCents: gen[G.ModLfoToPitch],
    modLfoToFilterFcCents: gen[G.ModLfoToFilterFc],
    modLfoToVolumeCb: gen[G.ModLfoToVolume],
    exclusiveClass: Math.max(0, gen[G.ExclusiveClass]),
    releaseModTc: modOffsets[G.ReleaseVolEnv] ?? 0,
    dynamicModulators: extractDynamicModulators(modulators),
  };
}

export function resolveVoiceParams(
  sf2: Sf2Bank,
  preset: Sf2Preset,
  midiKey: number,
  midiVelocity: number,
  maxVoices = DEFAULT_MAX_VOICES,
): ResolvedVoiceParams[] {
  const voices: ResolvedVoiceParams[] = [];
  if (preset.bank > 128 || preset.preset > 127 || !Number.isInteger(maxVoices) || maxVoices <= 0)
    return voices;
  // 同じ楽器を参照するプリセットゾーン間で無音の結果も共有する。
  const cache =
    preset.zones.length > 1 ? new Map<number, ReturnType<typeof selectLayers>>() : undefined;
  for (let i = 0; i < preset.zones.length; i++) {
    const pZone = preset.zones[i];
    if (!matchesZone(pZone, midiKey, midiVelocity)) continue;
    const id = pZone.targetIndex;
    let selection = cache?.get(id);
    if (!selection) {
      selection = selectLayers(sf2, sf2.instruments[id].zones, midiKey, midiVelocity);
      cache?.set(id, selection);
    }
    if (voices.length + 1 === maxVoices && !selection.hasSingle) continue;
    for (const layer of selection.layers) {
      if (layer.pairedRight || (layer.right && voices.length + 2 > maxVoices)) continue;
      const voice = resolveLayer(sf2, preset, i, layer, midiKey, midiVelocity);
      voices.push(voice);
      if (layer.right) {
        voice.stereoLeft = true;
        voices.push(resolveLayer(sf2, preset, i, layer.right, midiKey, midiVelocity));
      }
      if (voices.length === maxVoices) return voices;
    }
  }
  return voices;
}
