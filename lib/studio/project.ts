import type { PsgWaveform } from "@/lib/audio";
import {
  GM_DRUM_CHANNEL,
  TempoMap,
  bpmToMicroseconds,
  type MidiNote,
  type MidiSong,
  type MidiTrack,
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
  channel: number;
  synthMode: StudioSynthMode;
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
        channel: 0,
        synthMode: "sf2",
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
        channel: 1,
        synthMode: "sf2",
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
        channel: GM_DRUM_CHANNEL,
        synthMode: "sf2",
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
  const usPerQuarter = bpmToMicroseconds(bpm);
  const tempoMap = new TempoMap(project.ppq, [{ tick: 0, microsecondsPerQuarter: usPerQuarter }]);
  const totalTicks = getTotalTicks(project);

  const hasSolo = project.tracks.some((t) => t.solo);
  let nextNoteId = 1;

  const midiTracks: MidiTrack[] = project.tracks.map((track, idx) => {
    const audible = hasSolo ? track.solo : !track.muted;
    const ch = track.channel & 0x0f;

    const notes: MidiNote[] = audible
      ? track.notes
          .filter((n) => n.startTick >= 0 && n.startTick < totalTicks)
          .map((n) => {
            const startTime = tempoMap.tickToSeconds(n.startTick);
            const endTick = Math.min(totalTicks, n.startTick + Math.max(1, n.durationTicks));
            const endTime = tempoMap.tickToSeconds(endTick);
            return {
              id: nextNoteId++,
              channel: ch,
              pitch: Math.max(0, Math.min(127, n.pitch)),
              velocity: Math.max(1, Math.min(127, n.velocity)),
              startTick: n.startTick,
              durationTicks: Math.max(1, endTick - n.startTick),
              startTime,
              duration: Math.max(0.01, endTime - startTime),
            };
          })
          .sort((a, b) => a.startTick - b.startTick || a.pitch - b.pitch)
      : [];

    return {
      index: idx,
      name: track.name,
      notes,
      programChanges:
        ch === GM_DRUM_CHANNEL
          ? []
          : [
              {
                tick: 0,
                time: 0,
                channel: ch,
                bankMsb: 0,
                bankLsb: 0,
                program: track.program & 0x7f,
              },
            ],
      controlChanges: [
        { tick: 0, time: 0, channel: ch, controller: 7, value: track.volume & 0x7f },
        { tick: 0, time: 0, channel: ch, controller: 10, value: track.pan & 0x7f },
      ],
      pitchBends: [],
      channelPressures: [],
    };
  });

  return {
    format: 1,
    ppq: project.ppq,
    tracks: midiTracks,
    tempos: [...tempoMap.events],
    timeSignatures: [
      {
        tick: 0,
        time: 0,
        numerator: project.beatsPerBar,
        denominator: 4,
        clocksPerClick: 24,
        thirtySecondNotesPerQuarter: 8,
      },
    ],
    durationTicks: totalTicks,
    durationSeconds: tempoMap.tickToSeconds(totalTicks),
  };
}

export function midiSongToStudioProject(song: MidiSong, title = "Imported MIDI"): StudioProject {
  const ppq = DEFAULT_PPQ;
  const tickScale = song.ppq > 0 ? ppq / song.ppq : 1;
  const bpm = Math.max(40, Math.min(240, Math.round(song.tempos[0]?.bpm ?? 120)));
  const beatsPerBar: 3 | 4 = song.timeSignatures[0]?.numerator === 3 ? 3 : 4;

  const groupedByChannel = new Map<
    number,
    { name: string; program: number; volume: number; pan: number; notes: StudioNote[] }
  >();

  for (const track of song.tracks) {
    for (const note of track.notes) {
      const ch = note.channel & 0x0f;
      let entry = groupedByChannel.get(ch);
      if (!entry) {
        const pc = track.programChanges.find((p) => p.channel === ch);
        const vol = track.controlChanges.find((c) => c.channel === ch && c.controller === 7);
        const pan = track.controlChanges.find((c) => c.channel === ch && c.controller === 10);
        entry = {
          name: track.name || (ch === GM_DRUM_CHANNEL ? "GM Drums" : `Channel ${ch + 1}`),
          program: pc ? pc.program : 0,
          volume: vol ? vol.value : 100,
          pan: pan ? pan.value : 64,
          notes: [],
        };
        groupedByChannel.set(ch, entry);
      }

      entry.notes.push({
        id: createStudioId("n"),
        pitch: note.pitch,
        startTick: Math.max(0, Math.round(note.startTick * tickScale)),
        durationTicks: Math.max(30, Math.round(note.durationTicks * tickScale)),
        velocity: note.velocity,
      });
    }
  }

  const tracks: StudioTrack[] = [...groupedByChannel.entries()]
    .slice(0, 8)
    .map(([channel, entry], idx) => ({
      id: createStudioId("trk"),
      name: entry.name.slice(0, 32),
      channel,
      synthMode: "sf2",
      program: entry.program,
      psgWaveform: channel === GM_DRUM_CHANNEL ? "noise" : "pulse50",
      volume: entry.volume,
      pan: entry.pan,
      muted: false,
      solo: false,
      colorIndex: channel === GM_DRUM_CHANNEL ? 2 : idx % 8,
      notes: entry.notes,
    }));

  const maxEndTick = tracks.reduce(
    (max, t) => t.notes.reduce((m, n) => Math.max(m, n.startTick + n.durationTicks), max),
    ppq * beatsPerBar * 2,
  );
  const rawBars = Math.ceil(maxEndTick / (ppq * beatsPerBar));
  const bars = Math.max(2, Math.min(32, rawBars));

  return {
    id: createStudioId("proj"),
    title: title.slice(0, 100),
    bpm,
    beatsPerBar,
    bars,
    ppq,
    gridDivision: 8,
    tracks: tracks.length > 0 ? tracks : createDefaultStudioProject().tracks,
    updatedAt: Date.now(),
  };
}
