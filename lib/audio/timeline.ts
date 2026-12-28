import { midiChannelIndex, type MidiSong } from "@/lib/midi";
import { findPreset, resolveVoiceParams, type ResolvedVoiceParams, type Sf2Bank } from "@/lib/sf2";
import { gainToEnvelopeLevel } from "../../public/worklets/sf2-parameters.js";
import { soundFontPreset } from "./presets";
import type { PsgWaveform, TimelineEvent, WorkletVoiceSpec } from "./protocol";

export function toWorkletVoiceSpec(bankKey: string, params: ResolvedVoiceParams) {
  return { source: "sample", bankKey, ...params } satisfies WorkletVoiceSpec;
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
  return {
    source: "psg",
    waveform: params.waveform,
    keynum: params.pitch,
    velocity: params.velocity,
    pan: params.pan ?? 0,
    reverbSend: 0.08,
    chorusSend: 0,
    volEnvAttack: Math.max(0.001, params.attack ?? 0.005),
    volEnvDecay: Math.max(0.001, params.decay ?? 0.12),
    volEnvSustainLevel: gainToEnvelopeLevel(params.sustainGain ?? 0.7),
    volEnvRelease: Math.max(0.002, params.release ?? 0.06),
  };
}

export function compileSongTimeline(
  song: MidiSong,
  banks: ReadonlyMap<string, Sf2Bank>,
  options?: { psgByChannel?: ReadonlyMap<number, PsgWaveform> },
): TimelineEvent[] {
  const instruments = new Map<number, ReturnType<typeof resolveInstrument>>();
  const specs = new Map<string, Map<number, WorkletVoiceSpec[]>>();

  function resolveInstrument(program: number, variation: number, isDrum: boolean) {
    const requested = soundFontPreset(isDrum, program, variation);
    const {
      bank: bankNum,
      program: requestedProgram,
      soundFontFile: bankKey,
    } = variation && !banks.has(requested.soundFontFile)
      ? soundFontPreset(isDrum, program)
      : requested;
    const bank = banks.get(bankKey);
    if (!bank) throw new Error(`Missing required SoundFont: ${bankKey}`);
    // 分割音源を追加バンクとして割り当てた場合も、同じプログラムの単一音色だけを使う。
    const preset =
      findPreset(bank, bankNum, requestedProgram) ??
      (bankNum > 0 && bankNum < 128 && bank.presets.length === 1
        ? findPreset(bank, 0, requestedProgram)
        : null);
    return { bankKey, bank, preset };
  }

  function instrument(program: number, variation: number, isDrum: boolean) {
    const key = isDrum ? -1 : variation * 128 + program;
    let value = instruments.get(key);
    if (!value) {
      value = resolveInstrument(program, variation, isDrum);
      instruments.set(key, value);
    }
    return value;
  }

  return song.sequence.map((event): TimelineEvent => {
    const { time, port } = event;
    if (event.type === "tuning") return { type: "tuning", port, time, tuning: event.tuning };
    if (event.type === "master")
      return { type: event.type, time, port, parameter: event.parameter, value: event.value };
    if (event.type === "systemReset") return { type: "systemReset", time, port, mode: event.mode };
    const channel = midiChannelIndex("note" in event ? event.note.channel : event.channel, port);
    switch (event.type) {
      case "part":
        return { type: "part", time, channel, parameter: event.parameter, value: event.value };
      case "partMode":
        return {
          type: "partMode",
          time,
          channel,
          isDrum: event.isDrum,
          resetControllers: event.resetControllers,
        };
      case "noteOn": {
        const { note, program, bank } = event;
        const { pitch, velocity, id, isDrum } = note;
        // 同じ分割音源またはPSG波形ならポートをまたいで共有できる。演奏中の制御値はボイス側で適用する。
        const source = options?.psgByChannel?.get(channel) ?? instrument(program, bank, isDrum);
        const name = typeof source === "string" ? source : source.bankKey;
        let byNote = specs.get(name);
        if (!byNote) {
          byNote = new Map();
          specs.set(name, byNote);
        }
        const key = pitch * 128 + velocity;
        let voices = byNote.get(key);
        if (!voices) {
          if (typeof source === "string") {
            voices = [createPsgVoiceSpec({ waveform: source, pitch, velocity })];
          } else {
            voices = source.preset
              ? resolveVoiceParams(source.bank, source.preset, pitch, velocity).map((params) =>
                  toWorkletVoiceSpec(source.bankKey, params),
                )
              : [];
          }
          byNote.set(key, voices);
        }
        return { type: "noteOn", time, channel, pitch, velocity, noteId: id, isDrum, voices };
      }
      case "noteOff": {
        const { pitch, id } = event.note;
        return { type: "noteOff", time, channel, pitch, noteId: id };
      }
      case "unmatchedNoteOff":
        return { type: "noteOff", time, channel, pitch: event.pitch, noteId: null };
      case "cc":
        return {
          type: "cc",
          time,
          channel,
          controller: event.controller,
          value: event.value,
        };
      case "pitchBend":
        return { type: "pitchBend", time, channel, value: event.value };
      case "channelPressure":
        return { type: "channelPressure", time, channel, value: event.pressure };
      case "polyPressure":
        return {
          type: "polyPressure",
          time,
          channel,
          pitch: event.pitch,
          value: event.pressure,
        };
    }
  });
}
