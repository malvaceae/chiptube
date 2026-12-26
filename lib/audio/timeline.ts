import type { MidiSong } from "@/lib/midi";
import { findPreset, resolveVoiceParams, type ResolvedVoiceParams, type Sf2Bank } from "@/lib/sf2";
import { soundFontPreset } from "./presets";
import type { PsgWaveform, TimelineEvent, WorkletVoiceSpec } from "./protocol";

export function toWorkletVoiceSpec(bankKey: string, params: ResolvedVoiceParams): WorkletVoiceSpec {
  return {
    source: "sample",
    bankKey,
    presetId: params.presetId,
    stereoRight: params.stereoRight,
    sampleRate: params.sampleRate,
    start: params.start,
    end: params.end,
    loopStart: params.loopStart,
    loopEnd: params.loopEnd,
    sampleMode: params.sampleMode,
    keynum: params.keynum,
    velocity: params.velocity,
    rootKey: params.rootKey,
    scaleTuning: params.scaleTuning,
    coarseTune: params.coarseTune,
    fineTuneCents: params.fineTuneCents,
    attenuationCb: params.attenuationCb,
    pan: params.pan,
    reverbSend: params.reverbSend,
    chorusSend: params.chorusSend,
    volEnvDelay: params.volEnvDelay,
    volEnvAttack: params.volEnvAttack,
    volEnvHold: params.volEnvHold,
    volEnvDecay: params.volEnvDecay,
    volEnvSustainGain: params.volEnvSustainGain,
    volEnvSustainLevel: Math.max(0, Math.min(1, 1 - params.volEnvSustainCb / 960)),
    volEnvRelease: params.volEnvRelease,
    modEnvDelay: params.modEnvDelay,
    modEnvAttack: params.modEnvAttack,
    modEnvHold: params.modEnvHold,
    modEnvDecay: params.modEnvDecay,
    modEnvSustain: params.modEnvSustain,
    modEnvRelease: params.modEnvRelease,
    modEnvToPitchCents: params.modEnvToPitchCents,
    modEnvToFilterFcCents: params.modEnvToFilterFcCents,
    initialFilterFcCents: params.initialFilterFcCents,
    initialFilterQDb: params.initialFilterQDb,
    vibLfoDelay: params.vibLfoDelay,
    vibLfoFreqHz: params.vibLfoFreqHz,
    vibLfoToPitchCents: params.vibLfoToPitchCents,
    modLfoDelay: params.modLfoDelay,
    modLfoFreqHz: params.modLfoFreqHz,
    modLfoToPitchCents: params.modLfoToPitchCents,
    modLfoToFilterFcCents: params.modLfoToFilterFcCents,
    modLfoToVolumeCb: params.modLfoToVolumeCb,
    exclusiveClass: params.exclusiveClass,
    dynamicModulators: params.dynamicModulators,
  };
}

export function createPsgVoiceSpec(params: {
  waveform: PsgWaveform;
  pitch: number;
  velocity: number;
  pan?: number;
  attack?: number;
  decay?: number;
  sustainGain?: number;
  release?: number;
}): WorkletVoiceSpec {
  const sustainGain = params.sustainGain ?? 0.7;
  const sustainLevel =
    sustainGain <= 0 ? 0 : Math.max(0, Math.min(1, 1 + (200 * Math.log10(sustainGain)) / 960));
  return {
    source: "psg",
    waveform: params.waveform,
    keynum: params.pitch,
    velocity: params.velocity,
    scaleTuning: 100,
    coarseTune: 0,
    fineTuneCents: 0,
    attenuationCb: 0,
    pan: params.pan ?? 0,
    reverbSend: 0.08,
    chorusSend: 0,
    volEnvDelay: 0,
    volEnvAttack: params.attack ?? 0.005,
    volEnvHold: 0,
    volEnvDecay: params.decay ?? 0.12,
    volEnvSustainGain: sustainGain,
    volEnvSustainLevel: sustainLevel,
    volEnvRelease: params.release ?? 0.06,
    exclusiveClass: 0,
  };
}

export function compileSongTimeline(
  song: MidiSong,
  banks: ReadonlyMap<string, Sf2Bank>,
  options?: { psgByChannel?: ReadonlyMap<number, PsgWaveform> },
): TimelineEvent[] {
  // 同じ発音条件の定義を共有し、Workletへの構造化複製でも重複させない。発音中の状態はボイスごとに持つ。
  const specs = new Map<number, WorkletVoiceSpec[]>();

  function resolveVoices(
    channel: number,
    program: number,
    bankMsb: number,
    pitch: number,
    velocity: number,
  ) {
    const override = options?.psgByChannel?.get(channel);
    if (override) return [createPsgVoiceSpec({ waveform: override, pitch, velocity })];
    const requested = soundFontPreset(channel, program, bankMsb);
    const {
      bank: bankNum,
      program: requestedProgram,
      soundFontFile: bankKey,
    } = bankMsb && !banks.has(requested.soundFontFile)
      ? soundFontPreset(channel, program)
      : requested;
    const bank = banks.get(bankKey);
    if (!bank) throw new Error(`Missing required SoundFont: ${bankKey}`);
    // 分割音源を追加バンクとして割り当てた場合も、同じプログラムの単一音色だけを使う。
    const preset =
      findPreset(bank, bankNum, requestedProgram) ??
      (bankNum > 0 && bankNum < 128 && bank.presets.length === 1
        ? findPreset(bank, 0, requestedProgram)
        : null);
    if (!preset) return [];
    return resolveVoiceParams(bank, preset, pitch, velocity).map((params) =>
      toWorkletVoiceSpec(bankKey, params),
    );
  }

  return song.sequence.map((event): TimelineEvent => {
    const { time } = event;
    switch (event.type) {
      case "noteOn": {
        const { note, program, bankMsb } = event;
        const { channel, pitch, velocity, id } = note;
        const key = (((channel * 128 + bankMsb) * 128 + program) * 128 + pitch) * 128 + velocity;
        let voices = specs.get(key);
        if (!voices) {
          voices = resolveVoices(channel, program, bankMsb, pitch, velocity);
          specs.set(key, voices);
        }
        return { type: "noteOn", time, channel, pitch, velocity, noteId: id, voices };
      }
      case "noteOff": {
        const { channel, pitch, id } = event.note;
        return { type: "noteOff", time, channel, pitch, noteId: id };
      }
      case "cc":
        return {
          type: "cc",
          time,
          channel: event.channel,
          controller: event.controller,
          value: event.value,
        };
      case "pitchBend":
        return { type: "pitchBend", time, channel: event.channel, value: event.value };
      case "channelPressure":
        return { type: "channelPressure", time, channel: event.channel, value: event.pressure };
      case "polyPressure":
        return {
          type: "polyPressure",
          time,
          channel: event.channel,
          pitch: event.pitch,
          value: event.pressure,
        };
    }
  });
}
