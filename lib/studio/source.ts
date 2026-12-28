import {
  midiChannelIndex,
  SmfParseError,
  type MidiDocument,
  type MidiInitialChannel,
  type MidiNote,
  type MidiSong,
  type MidiSystemMode,
  type MidiTempoEvent,
} from "@/lib/midi";
import { barCount, meterSections, type MeterSection } from "./meter";
import type { StudioProject, StudioTrack } from "./project";

export interface SourcePart extends MidiInitialChannel {
  trackIndex: number;
  mode: MidiSystemMode;
  notes: MidiNote[];
}

export interface StudioSource {
  document: MidiDocument;
  patternIndex?: number;
  parts: Map<string, SourcePart>;
  usedChannels: Set<number>;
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
  const modes: MidiSystemMode[] = [];
  const firstPress = new Map<number, { mode: MidiSystemMode; trackIndex: number }>();
  for (const event of song.sequence) {
    if (event.type === "systemReset") modes[event.port] = event.mode;
    if (event.type !== "noteOn") continue;
    const key = midiChannelIndex(event.note.channel, event.port);
    if (!firstPress.has(key))
      firstPress.set(key, { trackIndex: event.trackIndex, mode: modes[event.port] ?? "gs" });
  }
  for (const track of song.tracks) {
    for (const note of track.notes) {
      const key = midiChannelIndex(note.channel, note.port);
      const partId = `part-${key}`;
      let part = parts.get(partId);
      if (!part) {
        const state = initial.get(key);
        if (!state) throw new Error("Missing MIDI channel settings");
        part = { ...state, ...firstPress.get(key)!, notes: [] };
        parts.set(partId, part);
      }
      part.notes.push(note);
    }
  }
  if (!parts.size)
    parts.set("part-0", {
      trackIndex: song.tracks.at(-1)!.index,
      port: 0,
      channel: 0,
      mode: modes[0] ?? "gs",
      bank: 0,
      program: 0,
      isDrum: false,
      volume: 100,
      pan: 64,
      notes: [],
    });
  const patternIndex = song.format === 2 ? song.tracks[0].index : undefined;
  const usedChannels = new Set<number>();
  for (const { index } of song.tracks) {
    let port = 0;
    for (const e of song.document.tracks[index].events) {
      if (e.type === "meta" && e.metaType === 0x21) port = e.data[0];
      else if ("channel" in e) usedChannels.add(midiChannelIndex(e.channel, port));
    }
  }
  const tracks: StudioTrack[] = [];
  for (const [partId, part] of parts) {
    const { port, channel, isDrum, bank, program, volume, pan } = part;
    const track = song.tracks[patternIndex === undefined ? part.trackIndex : 0];
    tracks.push({
      id: partId,
      name: track.name || (isDrum ? "GM Drums" : `Channel ${channel + 1}`),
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
      colorIndex: isDrum ? 2 : tracks.length % 8,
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
    title: title.slice(0, 100),
    bpm: song.tempos[0].bpm,
    beatsPerBar: song.timeSignatures[0].numerator,
    beatUnit: song.timeSignatures[0].denominator,
    bars,
    ppq: song.ppq,
    gridDivision: 8,
    tracks,
    updatedAt: Date.now(),
    source: {
      document: song.document,
      patternIndex,
      parts,
      usedChannels,
      meters,
      tempos: song.tempos,
      durationTicks: song.durationTicks,
      bars,
    },
  };
}
