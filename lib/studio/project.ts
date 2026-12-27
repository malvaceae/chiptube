import type { PsgWaveform } from "@/lib/audio";
import {
  GM_DRUM_CHANNEL,
  SmfParseError,
  bpmToMicroseconds,
  createMidiSong,
  gsPartModeEvent,
  midiChannelIndex,
  trackNameEvent,
  tempoEvent,
  timeSignatureEvent,
  type MidiChannelEvent,
  type MidiEvent,
  type MidiEventTrack,
  type MidiSong,
} from "@/lib/midi";

export type StudioSynthMode = "sf2" | "psg";
export type StudioGridDivision = 4 | 8 | 16;

export interface StudioNote {
  id: string;
  pitch: number;
  startTick: number;
  durationTicks: number;
  velocity: number;
}

export interface StudioTrack {
  id: string;
  name: string;
  port: number;
  channel: number;
  isDrum: boolean;
  synthMode: StudioSynthMode;
  bank: number;
  program: number;
  psgWaveform: PsgWaveform;
  volume: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  colorIndex: number;
  notes: StudioNote[];
}

export interface StudioProject {
  id: string;
  title: string;
  bpm: number;
  beatsPerBar: 3 | 4;
  bars: number;
  ppq: number;
  gridDivision: StudioGridDivision;
  tracks: StudioTrack[];
  updatedAt: number;
}

export interface StudioPresetOption {
  label: string;
  synthMode: StudioSynthMode;
  program: number;
  psgWaveform: PsgWaveform;
  isDrum?: boolean;
}

export const STUDIO_PRESET_OPTIONS: readonly StudioPresetOption[] = [
  { label: "SF2: Square Lead (80)", synthMode: "sf2", program: 80, psgWaveform: "pulse50" },
  { label: "SF2: Sawtooth Lead (81)", synthMode: "sf2", program: 81, psgWaveform: "pulse25" },
  { label: "SF2: Acoustic Grand Piano (0)", synthMode: "sf2", program: 0, psgWaveform: "pulse50" },
  { label: "SF2: Electric Piano (4)", synthMode: "sf2", program: 4, psgWaveform: "pulse50" },
  {
    label: "SF2: Chiptune Synth Bass (38)",
    synthMode: "sf2",
    program: 38,
    psgWaveform: "triangle",
  },
  { label: "SF2: Plucked Bass (33)", synthMode: "sf2", program: 33, psgWaveform: "triangle" },
  { label: "SF2: String Ensemble (48)", synthMode: "sf2", program: 48, psgWaveform: "pulse50" },
  { label: "SF2: Brass Section (61)", synthMode: "sf2", program: 61, psgWaveform: "pulse25" },
  { label: "SF2: Music Box (10)", synthMode: "sf2", program: 10, psgWaveform: "pulse125" },
  { label: "SF2: GM Drum Kit", synthMode: "sf2", program: 0, psgWaveform: "noise", isDrum: true },
  { label: "PSG: 50% Square", synthMode: "psg", program: 80, psgWaveform: "pulse50" },
  { label: "PSG: 25% Pulse", synthMode: "psg", program: 80, psgWaveform: "pulse25" },
  { label: "PSG: 12.5% Pulse", synthMode: "psg", program: 80, psgWaveform: "pulse125" },
  { label: "PSG: Triangle Bass", synthMode: "psg", program: 38, psgWaveform: "triangle" },
  {
    label: "PSG: Noise Percussion",
    synthMode: "psg",
    program: 0,
    psgWaveform: "noise",
    isDrum: true,
  },
];

export const STUDIO_DRUM_ROWS: readonly { pitch: number; label: string }[] = [
  { pitch: 49, label: "Crash" },
  { pitch: 46, label: "Open HH" },
  { pitch: 42, label: "Closed HH" },
  { pitch: 48, label: "Hi Tom" },
  { pitch: 45, label: "Mid Tom" },
  { pitch: 39, label: "Clap" },
  { pitch: 38, label: "Snare" },
  { pitch: 36, label: "Kick" },
];

export const DEFAULT_PPQ = 480;
export const MIN_STUDIO_BARS = 2;
export const MAX_STUDIO_BARS = 32;

export function availableMelodicChannel(tracks: readonly StudioTrack[], port = 0): number {
  const used = new Set(tracks.filter((track) => track.port === port).map((track) => track.channel));
  for (let channel = 0; channel < 16; channel++) {
    if (channel !== GM_DRUM_CHANNEL && !used.has(channel)) return channel;
  }
  throw new RangeError("No available melodic MIDI channel");
}

export function channelForInstrument(
  tracks: readonly StudioTrack[],
  track: StudioTrack,
  isDrum: boolean,
) {
  if (track.isDrum === isDrum) return track.channel;
  if (!isDrum)
    return track.channel === GM_DRUM_CHANNEL
      ? availableMelodicChannel(tracks, track.port)
      : track.channel;
  const occupied = tracks.some((t) => t.port === track.port && t.channel === GM_DRUM_CHANNEL);
  return occupied ? track.channel : GM_DRUM_CHANNEL;
}

function studioMidiValue(value: number, minimum = 0) {
  return Math.max(minimum, Math.min(127, Math.round(value)));
}

export function audibleStudioTracks(tracks: readonly StudioTrack[]) {
  const hasSolo = tracks.some((track) => track.solo);
  return tracks.filter((track) => (hasSolo ? track.solo : !track.muted));
}

export function getStepTicks(ppq: number, gridDivision: StudioGridDivision): number {
  return Math.max(1, Math.round((ppq * 4) / gridDivision));
}

export function getTotalTicks(
  project: Pick<StudioProject, "ppq" | "beatsPerBar" | "bars">,
): number {
  return project.ppq * project.beatsPerBar * project.bars;
}

export function quantizeTick(tick: number, stepTicks: number): number {
  return Math.max(0, Math.round(tick / stepTicks) * stepTicks);
}

export function createStudioId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createDefaultStudioProject(): StudioProject {
  const ppq = DEFAULT_PPQ;
  const step = ppq / 2; // 8th note

  return {
    id: "default",
    title: "Untitled Chip Sketch",
    bpm: 128,
    beatsPerBar: 4,
    bars: 4,
    ppq,
    gridDivision: 8,
    updatedAt: Date.now(),
    tracks: [
      {
        id: "trk_lead",
        name: "Square Lead",
        port: 0,
        channel: 0,
        isDrum: false,
        synthMode: "sf2",
        bank: 0,
        program: 80,
        psgWaveform: "pulse50",
        volume: 105,
        pan: 64,
        muted: false,
        solo: false,
        colorIndex: 0,
        notes: [
          { id: "n1", pitch: 60, startTick: 0, durationTicks: step, velocity: 104 },
          { id: "n2", pitch: 64, startTick: step, durationTicks: step, velocity: 104 },
          { id: "n3", pitch: 67, startTick: step * 2, durationTicks: step, velocity: 110 },
          { id: "n4", pitch: 72, startTick: step * 3, durationTicks: step * 2, velocity: 112 },
          { id: "n5", pitch: 67, startTick: step * 6, durationTicks: step, velocity: 100 },
          { id: "n6", pitch: 64, startTick: step * 7, durationTicks: step, velocity: 100 },
        ],
      },
      {
        id: "trk_bass",
        name: "Synth Bass",
        port: 0,
        channel: 1,
        isDrum: false,
        synthMode: "sf2",
        bank: 0,
        program: 38,
        psgWaveform: "triangle",
        volume: 100,
        pan: 64,
        muted: false,
        solo: false,
        colorIndex: 1,
        notes: [
          { id: "b1", pitch: 36, startTick: 0, durationTicks: ppq, velocity: 110 },
          { id: "b2", pitch: 43, startTick: ppq * 2, durationTicks: ppq, velocity: 110 },
        ],
      },
      {
        id: "trk_drums",
        name: "GM Drums",
        port: 0,
        channel: GM_DRUM_CHANNEL,
        isDrum: true,
        synthMode: "sf2",
        bank: 0,
        program: 0,
        psgWaveform: "noise",
        volume: 110,
        pan: 64,
        muted: false,
        solo: false,
        colorIndex: 2,
        notes: [
          { id: "d1", pitch: 36, startTick: 0, durationTicks: step, velocity: 116 },
          { id: "d2", pitch: 42, startTick: step, durationTicks: step / 2, velocity: 90 },
          { id: "d3", pitch: 38, startTick: step * 2, durationTicks: step, velocity: 112 },
          { id: "d4", pitch: 42, startTick: step * 3, durationTicks: step / 2, velocity: 90 },
          { id: "d5", pitch: 36, startTick: step * 4, durationTicks: step, velocity: 116 },
          { id: "d6", pitch: 42, startTick: step * 5, durationTicks: step / 2, velocity: 90 },
          { id: "d7", pitch: 38, startTick: step * 6, durationTicks: step, velocity: 112 },
          { id: "d8", pitch: 46, startTick: step * 7, durationTicks: step, velocity: 95 },
        ],
      },
    ],
  };
}

export function studioProjectToMidiSong(project: StudioProject): MidiSong {
  const bpm = Math.max(40, Math.min(240, Math.round(project.bpm)));
  const endTick = getTotalTicks(project);
  const audible = new Set(audibleStudioTracks(project.tracks));
  const sourceNoteIds = new Map<MidiChannelEvent, string>();
  const tracks: MidiEventTrack[] = [
    {
      events: [
        tempoEvent(0, bpmToMicroseconds(bpm)),
        timeSignatureEvent(0, project.beatsPerBar, 4),
      ],
      endTick,
    },
  ];
  for (const track of project.tracks) {
    const channel = track.channel;
    const events: MidiEvent[] = [];
    if (track.name) events.push(trackNameEvent(track.name));
    const port = track.port;
    if (!Number.isInteger(port) || port < 0 || port > 255)
      throw new RangeError("Invalid MIDI port");
    if (port) events.push({ type: "meta", metaType: 0x21, tick: 0, data: Uint8Array.of(port) });
    if (audible.has(track)) {
      if (track.isDrum !== (channel === GM_DRUM_CHANNEL))
        events.push(gsPartModeEvent(channel, track.isDrum));
      events.push(
        { type: "cc", tick: 0, channel, controller: 7, value: studioMidiValue(track.volume) },
        { type: "cc", tick: 0, channel, controller: 10, value: studioMidiValue(track.pan) },
      );
      if (!track.isDrum && track.bank !== 0)
        events.push({
          type: "cc",
          tick: 0,
          channel,
          controller: 0,
          value: studioMidiValue(track.bank),
        });
      if (!track.isDrum || track.program !== 0) {
        events.push({
          type: "programChange",
          tick: 0,
          channel,
          program: studioMidiValue(track.program),
        });
      }
      for (const note of track.notes) {
        const startTick = Math.round(note.startTick);
        if (startTick < 0 || startTick >= endTick) continue;
        const pitch = studioMidiValue(note.pitch);
        const velocity = studioMidiValue(note.velocity, 1);
        const off = Math.min(endTick, startTick + Math.max(1, Math.round(note.durationTicks)));
        const noteOn: MidiChannelEvent = {
          tick: startTick,
          type: "noteOn",
          channel,
          pitch,
          velocity,
        };
        const noteOff: MidiChannelEvent = {
          tick: off,
          type: "noteOff",
          channel,
          pitch,
          velocity: 0,
        };
        sourceNoteIds.set(noteOn, note.id);
        sourceNoteIds.set(noteOff, note.id);
        events.push(noteOn, noteOff);
      }
      // 描画したノートには元のイベント順がないため、同tickの再打鍵では先に離鍵する。
      events.sort(
        (a, b) => a.tick - b.tick || Number(a.type === "noteOn") - Number(b.type === "noteOn"),
      );
    }
    tracks.push({ events, endTick });
  }
  return createMidiSong({ format: 1, division: project.ppq, tracks }, { sourceNoteIds });
}

export function midiSongToStudioProject(song: MidiSong, title = "Imported MIDI"): StudioProject {
  if (song.ppq === null) {
    throw new SmfParseError(
      "UNSUPPORTED_TIME_DIVISION",
      "Studio requires MIDI with ticks per quarter note. SMPTE playback is available outside Studio.",
    );
  }
  const ppq = DEFAULT_PPQ;
  const tickScale = ppq / song.ppq;
  const bpm = Math.max(40, Math.min(240, Math.round(song.tempos[0]?.bpm ?? 120)));
  const beatsPerBar: 3 | 4 = song.timeSignatures[0]?.numerator === 3 ? 3 : 4;

  const initialChannels = new Map(
    song.initialChannels.map((c) => [midiChannelIndex(c.channel, c.port), c]),
  );
  const groupedByChannel = new Map<
    number,
    Pick<StudioTrack, "name" | "isDrum" | "bank" | "program" | "volume" | "pan" | "notes">
  >();

  for (const track of song.tracks) {
    for (const note of track.notes) {
      const ch = midiChannelIndex(note.channel, note.port);
      let entry = groupedByChannel.get(ch);
      if (!entry) {
        const initial = initialChannels.get(ch);
        if (!initial) throw new Error("Missing MIDI channel settings");
        entry = {
          name: track.name || (initial.isDrum ? "GM Drums" : `Channel ${note.channel + 1}`),
          isDrum: initial.isDrum,
          bank: initial.bank,
          program: initial.program,
          volume: initial.volume,
          pan: initial.pan,
          notes: [],
        };
        groupedByChannel.set(ch, entry);
      }

      entry.notes.push({
        id: createStudioId("n"),
        pitch: note.pitch,
        startTick: Math.max(0, Math.round(note.startTick * tickScale)),
        durationTicks: Math.max(
          1,
          Math.round((note.startTick + note.durationTicks) * tickScale) -
            Math.round(note.startTick * tickScale),
        ),
        velocity: note.velocity,
      });
    }
  }

  if (!groupedByChannel.size) {
    groupedByChannel.set(0, {
      name: "Track 1",
      isDrum: false,
      bank: 0,
      program: 0,
      volume: 100,
      pan: 64,
      notes: [],
    });
  }
  const tracks: StudioTrack[] = [...groupedByChannel.entries()]
    .slice(0, 8)
    .map(([index, entry], idx) => {
      const channel = index % 16;
      return {
        id: createStudioId("trk"),
        name: entry.name.slice(0, 32),
        port: index >>> 4,
        channel,
        isDrum: entry.isDrum,
        synthMode: "sf2",
        bank: entry.bank,
        program: entry.program,
        psgWaveform: entry.isDrum ? "noise" : "pulse50",
        volume: entry.volume,
        pan: entry.pan,
        muted: false,
        solo: false,
        colorIndex: entry.isDrum ? 2 : idx % 8,
        notes: entry.notes,
      };
    });

  const maxEndTick = tracks.reduce(
    (max, t) => t.notes.reduce((m, n) => Math.max(m, n.startTick + n.durationTicks), max),
    Math.round(song.durationTicks * tickScale),
  );
  const rawBars = Math.ceil(maxEndTick / (ppq * beatsPerBar));
  const bars = Math.max(MIN_STUDIO_BARS, Math.min(MAX_STUDIO_BARS, rawBars));

  return {
    id: createStudioId("proj"),
    title: title.slice(0, 100),
    bpm,
    beatsPerBar,
    bars,
    ppq,
    gridDivision: 8,
    tracks,
    updatedAt: Date.now(),
  };
}
