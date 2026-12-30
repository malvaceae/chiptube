import {
  channelColorIndex,
  getGmInstrumentName,
  midiChannelIndex,
  SmfParseError,
  type MidiDocument,
  type MidiInitialChannel,
  type MidiNote,
  type MidiSong,
  type MidiTempoEvent,
} from "@/lib/midi";
import { limitTitle } from "@/lib/validation/schemas";
import { barCount, meterSections, type MeterSection } from "./meter";
import type { StudioProject, StudioTrack } from "./project";
import { MIDI_CHANNEL_COUNT } from "../../public/worklets/midi-settings.js";

export interface SourcePart extends MidiInitialChannel {
  trackNames: Set<string>;
  notes: MidiNote[];
}

export interface StudioSource {
  document: MidiDocument;
  patternIndex?: number;
  parts: Map<string, SourcePart>;
  usedChannels: Set<number>;
  reservedPorts: Set<number>;
  groupPorts: Set<number>;
  gmPorts: Set<number>;
  usedPorts: Set<number>;
  meters: MeterSection[];
  tempos: readonly MidiTempoEvent[];
  durationTicks: number;
  bars: number;
}

export function sourceNoteId(note: MidiNote) {
  return `note-${note.id}`;
}

export function importSong(song: MidiSong, id: string, title: string): StudioProject {
  if (song.ppq === null) {
    throw new SmfParseError(
      "UNSUPPORTED_TIME_DIVISION",
      "Studio requires MIDI with ticks per quarter note. SMPTE playback is available outside Studio.",
    );
  }
  const meters = meterSections(song.ppq, song.timeSignatures);
  const bars = Math.max(1, barCount(meters, song.durationTicks));
  const initial = new Map(
    song.initialChannels.map((c) => [midiChannelIndex(c.channel, c.port), c]),
  );
  const parts = new Map<string, SourcePart>();
  for (const track of song.tracks) {
    const name = track.name.trim();
    for (const note of track.notes) {
      const key = midiChannelIndex(note.channel, note.port);
      const partId = `part-${key}`;
      let part = parts.get(partId);
      if (!part) {
        const state = initial.get(key);
        if (!state) throw new Error("Missing MIDI channel settings");
        part = { ...state, trackNames: new Set(), notes: [] };
        parts.set(partId, part);
      }
      if (name) part.trackNames.add(name);
      part.notes.push(note);
    }
  }
  const patternIndex = song.format === 2 ? song.tracks[0].index : undefined;
  const usedChannels = new Set<number>();
  const reservedPorts = new Set<number>();
  const groupPorts = new Set<number>();
  const gmPorts = new Set<number>();
  const usedPorts = new Set<number>();
  for (const event of song.sequence) {
    usedPorts.add(event.port);
    if (event.type === "systemReset" && event.mode === "gm") gmPorts.add(event.port);
    if (event.type === "cc" && event.controller >= 124) groupPorts.add(event.port);
    if (event.type === "systemReset" || groupPorts.has(event.port)) reservedPorts.add(event.port);
    if ("channel" in event) usedChannels.add(midiChannelIndex(event.channel, event.port));
  }
  for (const { index } of song.tracks) {
    let port = 0;
    for (const e of song.document.tracks[index].events) {
      if (e.type === "meta" && e.metaType === 0x21) port = e.data[0];
      else if (e.type !== "meta") {
        usedPorts.add(port);
        if ("channel" in e) usedChannels.add(midiChannelIndex(e.channel, port));
      }
    }
  }
  if (!parts.size) {
    let address = 0;
    while (
      address < MIDI_CHANNEL_COUNT &&
      (reservedPorts.has(address >>> 4) || usedChannels.has(address) || address % 16 === 9)
    )
      address++;
    if (address === MIDI_CHANNEL_COUNT) address = 0;
    parts.set(`part-${address}`, {
      trackIndex: song.tracks.at(-1)!.index,
      port: address >>> 4,
      channel: address % 16,
      mode: "gs",
      bankSelectMsb: 0,
      bankSelectLsb: 0,
      bank: 0,
      program: 0,
      isDrum: false,
      volume: 100,
      pan: 64,
      trackNames: new Set(),
      notes: [],
    });
  }
  const tracks: StudioTrack[] = [];
  for (const [partId, part] of parts) {
    const { port, channel, isDrum, bank, program, volume, pan } = part;
    const track = song.tracks[patternIndex === undefined ? part.trackIndex : 0];
    tracks.push({
      id: partId,
      name: track.name || getGmInstrumentName(program, isDrum),
      port,
      channel,
      isDrum,
      bank,
      program,
      volume,
      pan,
      synthMode: "sf2",
      psgWaveform: isDrum ? "noise" : "pulse50",
      muted: false,
      solo: false,
      colorIndex: channelColorIndex(channel, isDrum),
      notes: part.notes.map((n) => ({
        id: sourceNoteId(n),
        pitch: n.pitch,
        startTick: n.startTick,
        durationTicks: n.durationTicks,
        velocity: n.velocity,
      })),
    });
  }
  return {
    id,
    title: limitTitle(title),
    bpm: song.tempos[0].bpm,
    beatsPerBar: song.timeSignatures[0].numerator,
    beatUnit: song.timeSignatures[0].denominator,
    bars,
    ppq: song.ppq,
    gridDivision: 16,
    tracks,
    updatedAt: Date.now(),
    source: {
      document: song.document,
      patternIndex,
      parts,
      usedChannels,
      reservedPorts,
      groupPorts,
      gmPorts,
      usedPorts,
      meters,
      tempos: song.tempos,
      durationTicks: song.durationTicks,
      bars,
    },
  };
}
