import {
  GM_DRUM_CHANNEL,
  DEFAULT_SMF_LIMITS,
  SmfParseError,
  gsPartModeEvent,
  createMidiSong,
  midiChannelIndex,
  type MidiDocument,
  type MidiChannelEvent,
  type MidiInitialChannel,
  type MidiEvent,
} from "@/lib/midi";
import { visitEvents } from "@/lib/midi/song";
import { SystemExclusiveReader } from "@/lib/midi/system-exclusive";
import { changeChannelMode, defaultChannelMode } from "../../public/worklets/channel-mode.js";
import type { StudioTrack } from "./project";
import type { StudioSource } from "./source";
import { MIDI_PORT_COUNT } from "../../public/worklets/midi-settings.js";

type NoteIds = Map<MidiChannelEvent, string>;

export function midiValue(value: number, minimum = 0) {
  return Math.max(minimum, Math.min(127, Math.round(value)));
}

export function portEvent(port: number, tick: number): MidiEvent {
  if (!Number.isInteger(port) || port < 0 || port >= MIDI_PORT_COUNT)
    throw new RangeError("Invalid MIDI port");
  return { type: "meta", metaType: 0x21, tick, data: Uint8Array.of(port) };
}

export function setup(track: StudioTrack, tick: number, part?: MidiInitialChannel) {
  const events: MidiEvent[] = [];
  const { isDrum, program, bank, volume, pan } = track;
  const channel = part?.channel ?? track.channel;
  const mode = part?.mode ?? "gs";
  const drumChange = isDrum !== (part?.isDrum ?? channel === GM_DRUM_CHANNEL);
  if (mode === "gm" && drumChange)
    throw new Error("GM rhythm changes require a free MIDI channel.");
  if (drumChange && mode === "gs") events.push({ ...gsPartModeEvent(channel, isDrum), tick });
  if (volume !== part?.volume || drumChange)
    events.push({ type: "cc", tick, channel, controller: 7, value: midiValue(volume) });
  if (pan !== part?.pan || drumChange)
    events.push({ type: "cc", tick, channel, controller: 10, value: midiValue(pan) });
  if (drumChange || program !== part?.program || bank !== part?.bank) {
    if (mode === "gm2" || mode === "xg") {
      const msb = mode === "gm2" ? (isDrum ? 120 : 121) : isDrum ? 127 : 0;
      events.push(
        { type: "cc", tick, channel, controller: 0, value: msb },
        { type: "cc", tick, channel, controller: 32, value: midiValue(bank) },
      );
    } else if (!isDrum && (part || bank !== 0)) {
      events.push({ type: "cc", tick, channel, controller: 0, value: midiValue(bank) });
    }
    if (part || !isDrum || program !== 0)
      events.push({ type: "programChange", tick, channel, program: midiValue(program) });
    // 先頭の押鍵より前に、次のProgram Change用のバンクが選択済みの場合がある。
    if (part && mode !== "gm") {
      const msb = mode === "gs" ? bank : mode === "gm2" ? (isDrum ? 120 : 121) : isDrum ? 127 : 0;
      if (msb !== part.bankSelectMsb)
        events.push({ type: "cc", tick, channel, controller: 0, value: part.bankSelectMsb });
      if (mode !== "gs" && bank !== part.bankSelectLsb)
        events.push({ type: "cc", tick, channel, controller: 32, value: part.bankSelectLsb });
    }
  }
  return events;
}

function moveChannels(
  document: MidiDocument,
  source: StudioSource,
  moved: Map<number, StudioTrack>,
  ids: NoteIds,
) {
  const { patternIndex } = source;
  const selected = patternIndex === undefined ? document.tracks : [document.tracks[patternIndex]];
  const events = selected.map(() => new Array<MidiEvent>());
  const inputs = new Uint8Array(events.length);
  const outputs = new Uint8Array(events.length);
  const copies = new Map<number, number[]>();
  for (const [address, dest] of moved) {
    const port = address >>> 4;
    if (port === dest.port) continue;
    const ports = copies.get(port) ?? [];
    ports.push(dest.port);
    copies.set(port, ports);
  }

  let budget = DEFAULT_SMF_LIMITS.maxEvents;
  const modes = new Map<number, typeof defaultChannelMode>();
  const reader = new SystemExclusiveReader();
  function emit(track: number, port: number, event: MidiEvent) {
    if (outputs[track] !== port) {
      events[track].push(portEvent(port, event.tick));
      outputs[track] = port;
      budget--;
    }
    if (--budget < 0) throw new SmfParseError("TOO_MANY_EVENTS", "Too many routed events");
    events[track].push(event);
  }
  // トラックをまたぐ初期化とチャンネルの無効化を、演奏と同じ順に適用する。
  visitEvents(selected, (event, i) => {
    const port = inputs[i];
    if (event.type === "meta") {
      if (event.metaType === 0x21) inputs[i] = outputs[i] = event.data[0];
      events[i].push(event);
      return;
    }
    if (event.type === "sysex") {
      emit(i, port, event);
      if (!copies.size) return;
      const message = reader.read(event, i, port);
      if (!message) return;
      const { command, data } = message;
      if (command.type === "systemReset") modes.delete(message.port);
      if (command.type === "systemReset" || command.type === "master" || command.type === "tuning")
        for (const target of copies.get(message.port) ?? [])
          emit(i, target, { type: "sysex", status: 0xf0, tick: event.tick, data });
      return;
    }
    const mode = modes.get(port) ?? defaultChannelMode;
    if (event.type === "cc" && event.controller >= 124) {
      emit(i, port, event);
      if (event.channel !== 0) return;
      const next = changeChannelMode(mode, event.controller, event.value);
      if (!next) return;
      modes.set(port, next);
      // 専用ポートでは元の受信可否を転送前に判定し、一斉離鍵とモノ/ポリだけを引き継ぐ。
      for (const target of copies.get(port) ?? [])
        emit(i, target, { ...event, controller: next.mono ? 126 : 127, value: 0 });
      return;
    }
    const dest = moved.get(midiChannelIndex(event.channel, port));
    if (!dest || event.channel >= mode.count) {
      emit(i, port, event);
      return;
    }
    const changed = { ...event, channel: dest.channel };
    const id = ids.get(event);
    if (id !== undefined) ids.set(changed, id);
    emit(i, dest.port, changed);
  });
  const tracks = document.tracks.map((track, i) =>
    patternIndex === undefined || patternIndex === i
      ? { ...track, events: events[patternIndex === undefined ? i : 0] }
      : track,
  );
  return { ...document, tracks };
}

export function applyChannelSettings(
  document: MidiDocument,
  source: StudioSource,
  audible: ReadonlySet<StudioTrack>,
  ids: NoteIds,
) {
  const moved = new Map<number, StudioTrack>();
  const changed = new Map<
    number,
    { track: StudioTrack; instrument: boolean; volume: boolean; pan: boolean }
  >();
  for (const track of audible) {
    const part = source.parts.get(track.id);
    if (!part || !track.notes.length) continue;
    if (track.channel !== part.channel || track.port !== part.port)
      moved.set(midiChannelIndex(part.channel, part.port), track);
    const instrument =
      part.program !== track.program || part.bank !== track.bank || part.isDrum !== track.isDrum;
    const volume = part.volume !== track.volume;
    const pan = part.pan !== track.pan;
    if (instrument || volume || pan || !part.notes.length)
      changed.set(midiChannelIndex(track.channel, track.port), {
        track,
        instrument: instrument || !part.notes.length,
        volume: volume || !part.notes.length,
        pan: pan || !part.notes.length,
      });
  }
  const routed = moved.size ? moveChannels(document, source, moved, ids) : document;
  if (!changed.size) return routed;

  // 先頭のノートの移動・削除後は、次の押鍵までに変化したバンクやモードを使う。
  const song = createMidiSong(routed, { patternIndex: source.patternIndex, sourceNoteIds: ids });
  const states = new Map(song.initialChannels.map((c) => [midiChannelIndex(c.channel, c.port), c]));
  const before = new Map<number, Map<number, MidiEvent[]>>();
  for (const entry of song.sequence) {
    if (entry.type !== "noteOn") continue;
    const { channel, port, trackIndex, onIndex } = entry.note;
    const key = midiChannelIndex(channel, port);
    const edit = changed.get(key);
    if (!edit) continue;
    changed.delete(key);
    const state = states.get(key)!;
    const { track } = edit;
    const settings = setup(
      {
        ...track,
        program: edit.instrument ? track.program : state.program,
        bank: edit.instrument ? track.bank : state.bank,
        isDrum: edit.instrument ? track.isDrum : state.isDrum,
        volume: edit.volume ? track.volume : state.volume,
        pan: edit.pan ? track.pan : state.pan,
      },
      entry.tick,
      state,
    );
    if (settings.length) {
      const byIndex = before.get(trackIndex) ?? new Map<number, MidiEvent[]>();
      byIndex.set(onIndex, settings);
      before.set(trackIndex, byIndex);
    }
    if (!changed.size) break;
  }
  if (!before.size) return routed;
  const tracks = routed.tracks.map((track, index) => {
    const edits = before.get(index);
    if (!edits) return track;
    const events: MidiEvent[] = [];
    for (let i = 0; i < track.events.length; i++) {
      const settings = edits.get(i);
      if (settings) events.push(...settings);
      events.push(track.events[i]);
    }
    return { ...track, events };
  });
  return { ...routed, tracks };
}
