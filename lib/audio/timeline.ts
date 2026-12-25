import { GM_DRUM_CHANNEL, SF2_DRUM_BANK, resolveSoundFontFile, type MidiSong } from "@/lib/midi";
import { findPreset, resolveVoiceParams, type ResolvedVoiceParams, type Sf2Bank } from "@/lib/sf2";
import type { PsgWaveform, TimelineEvent, WorkletVoiceSpec } from "./protocol";

export function toWorkletVoiceSpec(bankKey: string, params: ResolvedVoiceParams): WorkletVoiceSpec {
  return {
    source: "sample",
    bankKey,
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
    initialAttenuationCb: params.initialAttenuationCb,
    modAttenuationCb: params.modAttenuationCb,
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
    initialAttenuationCb: 0,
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

interface OrderedTimelineItem {
  time: number;
  order: number;
  event: TimelineEvent;
}

interface ProgramTimelineEntry {
  time: number;
  program: number;
}

interface BankTimelineEntry {
  time: number;
  msb?: number;
  lsb?: number;
}

function resolveProgramAt(entries: ProgramTimelineEntry[], time: number): number {
  let program = 0;
  for (const entry of entries) {
    if (entry.time <= time) {
      program = entry.program;
    } else {
      break;
    }
  }
  return program;
}

function resolveBankAt(entries: BankTimelineEntry[], time: number): number {
  let msb = 0;
  for (const entry of entries) {
    if (entry.time <= time) {
      if (entry.msb !== undefined) msb = entry.msb;
    } else {
      break;
    }
  }
  return msb;
}

/**
 * MidiSong とロード済み SF2 バンクから、AudioWorklet へ渡す時間順タイムラインを生成する。
 * SF2 ゾーン解決をメインスレッド側で前計算することで、音声スレッドの処理負荷を一定に保つ。
 */
export function compileSongTimeline(
  song: MidiSong,
  banks: ReadonlyMap<string, Sf2Bank>,
  options?: { psgByChannel?: ReadonlyMap<number, PsgWaveform> },
): TimelineEvent[] {
  const programByChannel: ProgramTimelineEntry[][] = Array.from({ length: 16 }, () => []);
  const bankByChannel: BankTimelineEntry[][] = Array.from({ length: 16 }, () => []);

  for (const track of song.tracks) {
    for (const pc of track.programChanges) {
      programByChannel[pc.channel & 0x0f].push({ time: pc.time, program: pc.program & 0x7f });
    }
    for (const cc of track.controlChanges) {
      if (cc.controller === 0) {
        bankByChannel[cc.channel & 0x0f].push({ time: cc.time, msb: cc.value & 0x7f });
      } else if (cc.controller === 32) {
        bankByChannel[cc.channel & 0x0f].push({ time: cc.time, lsb: cc.value & 0x7f });
      }
    }
  }
  for (const list of programByChannel) {
    list.sort((a, b) => a.time - b.time);
  }
  for (const list of bankByChannel) {
    list.sort((a, b) => a.time - b.time);
  }

  const items: OrderedTimelineItem[] = [];

  for (const track of song.tracks) {
    for (const cc of track.controlChanges) {
      items.push({
        time: cc.time,
        order: 10,
        event: {
          time: cc.time,
          type: "cc",
          channel: cc.channel,
          controller: cc.controller,
          value: cc.value,
        },
      });
    }

    for (const pb of track.pitchBends) {
      items.push({
        time: pb.time,
        order: 20,
        event: {
          time: pb.time,
          type: "pitchBend",
          channel: pb.channel,
          value: pb.value,
        },
      });
    }

    for (const cp of track.channelPressures) {
      items.push({
        time: cp.time,
        order: 25,
        event: {
          time: cp.time,
          type: "channelPressure",
          channel: cp.channel,
          value: cp.pressure,
        },
      });
    }

    for (const note of track.notes) {
      const ch = note.channel & 0x0f;
      const isDrum = ch === GM_DRUM_CHANNEL;
      const requestedBank = isDrum
        ? SF2_DRUM_BANK
        : resolveBankAt(bankByChannel[ch], note.startTime);
      const program = isDrum ? 0 : resolveProgramAt(programByChannel[ch], note.startTime);
      const requestedKey = resolveSoundFontFile(requestedBank, program);
      const fallbackKey = resolveSoundFontFile(isDrum ? SF2_DRUM_BANK : 0, program);
      const bankKey = banks.has(requestedKey) ? requestedKey : fallbackKey;
      const bankNum = banks.has(requestedKey) ? requestedBank : isDrum ? SF2_DRUM_BANK : 0;
      const bank = banks.get(bankKey);

      const psgOverride = options?.psgByChannel?.get(ch);
      let voices: WorkletVoiceSpec[] = [];
      if (psgOverride) {
        voices = [
          createPsgVoiceSpec({
            waveform: psgOverride,
            pitch: note.pitch,
            velocity: note.velocity,
          }),
        ];
      } else if (bank) {
        const preset = findPreset(bank, bankNum, program);
        if (preset) {
          voices = resolveVoiceParams(bank, preset, note.pitch, note.velocity).map((v) =>
            toWorkletVoiceSpec(bankKey, v),
          );
        }
      }

      // 対象SF2が未ロードでも無音にならないよう PSG 矩形波へフォールバックする
      if (voices.length === 0) {
        voices = [
          createPsgVoiceSpec({
            waveform: isDrum ? "noise" : "pulse50",
            pitch: note.pitch,
            velocity: note.velocity,
          }),
        ];
      }

      const endTime = note.startTime + Math.max(0.005, note.duration);

      items.push({
        time: note.startTime,
        order: 40,
        event: {
          time: note.startTime,
          type: "noteOn",
          channel: ch,
          pitch: note.pitch,
          velocity: note.velocity,
          voices,
        },
      });

      items.push({
        time: endTime,
        order: 30,
        event: {
          time: endTime,
          type: "noteOff",
          channel: ch,
          pitch: note.pitch,
        },
      });
    }
  }

  items.sort((a, b) => a.time - b.time || a.order - b.order);
  return items.map((item) => item.event);
}
