import { GM_DRUM_CHANNEL, midiChannelIndex, type MidiSong } from "@/lib/midi";
import type { PsgWaveform } from "./protocol";

const SF2_DRUM_BANK = 128;

export function resolveSoundFontFile(bank: number, program: number): string {
  if (
    !Number.isInteger(bank) ||
    bank < 0 ||
    bank > SF2_DRUM_BANK ||
    !Number.isInteger(program) ||
    program < 0 ||
    program > 127
  ) {
    throw new RangeError("Invalid SoundFont bank or program");
  }
  if (bank === SF2_DRUM_BANK) return "8000.sf2";
  return bank.toString(16).padStart(2, "0") + program.toString(16).padStart(2, "0") + ".sf2";
}

export function soundFontPreset(channel: number, program: number, bank = 0) {
  if (channel === GM_DRUM_CHANNEL) {
    bank = SF2_DRUM_BANK;
    program = 0;
  }
  return { bank, program, soundFontFile: resolveSoundFontFile(bank, program) };
}

export function requiredPresets(song: MidiSong, psgByChannel?: ReadonlyMap<number, PsgWaveform>) {
  // 同梱の分割ファイルはGMのメロディ128音色とドラム1キット。追加バンクは読込済みの場合だけ使う。
  const presets = new Map<number, ReturnType<typeof soundFontPreset>>();
  for (const event of song.sequence) {
    if (event.type !== "noteOn") continue;
    const { channel } = event.note;
    if (psgByChannel?.has(midiChannelIndex(channel, event.port))) continue;
    const key = channel === GM_DRUM_CHANNEL ? SF2_DRUM_BANK : event.program;
    if (!presets.has(key)) presets.set(key, soundFontPreset(channel, event.program));
  }
  return [...presets.values()].sort((a, b) => a.bank - b.bank || a.program - b.program);
}
