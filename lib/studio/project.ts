import { isAudible, mixState } from "@/lib/mix";
import type { PsgWaveform } from "@/lib/audio";
import {
  DEFAULT_SMF_LIMITS,
  GM_DRUM_CHANNEL,
  TempoMap,
  bpmToMicroseconds,
  midiChannelIndex,
  type MidiSong,
} from "@/lib/midi";
import { compileStudioSong } from "./document";
import { tickAtBar } from "./meter";
import { importSong, type StudioSource } from "./source";
import { MIDI_PORT_COUNT } from "../../public/worklets/midi-settings.js";

type StudioSynthMode = "sf2" | "psg";
export type StudioGridDivision = 4 | 8 | 16;

export interface StudioNote {
  id: string;
  pitch: number;
  startTick: number;
  durationTicks: number;
  velocity: number;
  releaseVelocity?: number;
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
  beatsPerBar: number;
  beatUnit: number;
  source?: StudioSource;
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

export const DEFAULT_PROJECT_TITLE = "Untitled Chip Sketch";
export const DEFAULT_LEAD_NAME = "Square Lead";

export const STUDIO_PRESET_OPTIONS: readonly StudioPresetOption[] = [
  { label: DEFAULT_LEAD_NAME, synthMode: "sf2", program: 80, psgWaveform: "pulse50" },
  { label: "Sawtooth Lead", synthMode: "sf2", program: 81, psgWaveform: "pulse25" },
  { label: "Acoustic Grand Piano", synthMode: "sf2", program: 0, psgWaveform: "pulse50" },
  { label: "Electric Piano", synthMode: "sf2", program: 4, psgWaveform: "pulse50" },
  {
    label: "Chiptune Synth Bass",
    synthMode: "sf2",
    program: 38,
    psgWaveform: "triangle",
  },
  { label: "Plucked Bass", synthMode: "sf2", program: 33, psgWaveform: "triangle" },
  { label: "String Ensemble", synthMode: "sf2", program: 48, psgWaveform: "pulse50" },
  { label: "Brass Section", synthMode: "sf2", program: 61, psgWaveform: "pulse25" },
  { label: "Music Box", synthMode: "sf2", program: 10, psgWaveform: "pulse125" },
  { label: "GM Drum Kit", synthMode: "sf2", program: 0, psgWaveform: "noise", isDrum: true },
  { label: "50% Square", synthMode: "psg", program: 80, psgWaveform: "pulse50" },
  { label: "25% Pulse", synthMode: "psg", program: 80, psgWaveform: "pulse25" },
  { label: "12.5% Pulse", synthMode: "psg", program: 80, psgWaveform: "pulse125" },
  { label: "Triangle Bass", synthMode: "psg", program: 38, psgWaveform: "triangle" },
  {
    label: "Noise Percussion",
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

const DEFAULT_PPQ = 480;
export function nextStudioChannel(project: StudioProject, drum = false, exceptId?: string) {
  if (!project.source && project.tracks.length >= DEFAULT_SMF_LIMITS.maxTracks - 1) return null;
  const { source } = project;
  const origin = exceptId ? source?.parts.get(exceptId) : undefined;
  const used = new Set<number>();
  const isolated = new Set<number>();
  const ports = new Set<number>();
  for (const track of project.tracks) {
    if (track.id === exceptId) continue;
    used.add(midiChannelIndex(track.channel, track.port));
    ports.add(track.port);
    const part = source?.parts.get(track.id);
    if (part && part.port !== track.port) isolated.add(track.port);
  }
  function free(port: number) {
    for (let channel = 0; channel < 16; channel++) {
      const key = midiChannelIndex(channel, port);
      if (
        (channel === GM_DRUM_CHANNEL) === drum &&
        !used.has(key) &&
        !source?.usedChannels.has(key)
      )
        return { port, channel };
    }
  }
  // GM1の移動先は同じポートを優先し、グループの受信範囲が変わる曲では専用のポートを使う。
  if (source && origin && !source.groupPorts.has(origin.port)) {
    const address = free(origin.port);
    if (address) return address;
  }
  for (let port = 0; port < MIDI_PORT_COUNT; port++) {
    if (
      origin
        ? ports.has(port) || source?.usedPorts.has(port)
        : isolated.has(port) || source?.reservedPorts.has(port)
    )
      continue;
    const address = free(port);
    if (address) return address;
  }
  return null;
}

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
  if (!isDrum) {
    if (track.channel !== GM_DRUM_CHANNEL) return track.channel;
    const used = new Set(tracks.filter((t) => t.port === track.port).map((t) => t.channel));
    return used.size === 16 ? track.channel : availableMelodicChannel(tracks, track.port);
  }
  const occupied = tracks.some((t) => t.port === track.port && t.channel === GM_DRUM_CHANNEL);
  return occupied ? track.channel : GM_DRUM_CHANNEL;
}

export function presetAddress(project: StudioProject, track: StudioTrack, isDrum: boolean) {
  const part = project.source?.parts.get(track.id);
  if (part) {
    // GM1ではドラムと旋律の切り替えに使えるのは演奏先だけ。
    if (project.source?.gmPorts.has(part.port) && isDrum !== (part.channel === GM_DRUM_CHANNEL))
      return nextStudioChannel(project, isDrum, track.id);
    return { port: part.port, channel: part.channel };
  }
  return {
    port: track.port,
    channel: project.source ? track.channel : channelForInstrument(project.tracks, track, isDrum),
  };
}

export function audibleStudioTracks(tracks: readonly StudioTrack[]) {
  const hasSolo = tracks.some((track) => track.solo);
  return tracks.filter(({ muted, solo }) => isAudible(mixState(muted, solo, hasSolo)));
}

export function getStepTicks(ppq: number, gridDivision: StudioGridDivision): number {
  return Math.max(1, (ppq * 4) / gridDivision);
}

export function getTotalTicks(project: StudioProject): number {
  const { source, bars } = project;
  if (!source) return Math.round((project.ppq * 4 * project.beatsPerBar * bars) / project.beatUnit);
  if (
    bars === source.bars &&
    (source.durationTicks || !project.tracks.some((t) => t.notes.some((n) => n.durationTicks > 0)))
  )
    return source.durationTicks;
  return tickAtBar(source.meters, bars);
}

export function studioTempoMap(project: StudioProject) {
  const tempos = project.source?.tempos;
  if (tempos && project.bpm === tempos[0].bpm) return new TempoMap(project.ppq, tempos);
  return new TempoMap(project.ppq, [
    { tick: 0, microsecondsPerQuarter: bpmToMicroseconds(project.bpm) },
    ...(tempos?.slice(1) ?? []),
  ]);
}

export function quantizeTick(tick: number, stepTicks: number): number {
  return Math.max(0, Math.round(Math.round(tick / stepTicks) * stepTicks));
}

export function createStudioId(prefix: string): string {
  return `${prefix}_${crypto.getRandomValues(new Uint32Array(3)).join("-")}`;
}

export function createDefaultStudioProject(): StudioProject {
  const ppq = DEFAULT_PPQ;
  const step = ppq / 2; // 8th note

  return {
    id: createStudioId("proj"),
    title: DEFAULT_PROJECT_TITLE,
    bpm: 128,
    beatsPerBar: 4,
    beatUnit: 4,
    bars: 4,
    ppq,
    gridDivision: 16,
    updatedAt: Date.now(),
    tracks: [
      {
        id: "trk_lead",
        name: DEFAULT_LEAD_NAME,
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

export function createEmptyStudioProject(title: string): StudioProject {
  const base = createDefaultStudioProject();
  return { ...base, title, tracks: [{ ...base.tracks[0], notes: [] }] };
}

export function studioProjectToMidiSong(
  project: StudioProject,
  scope: "all" | "mix" = "mix",
): MidiSong {
  return compileStudioSong(
    project,
    getTotalTicks(project),
    new Set(scope === "all" ? project.tracks : audibleStudioTracks(project.tracks)),
  );
}

export function midiSongToStudioProject(
  song: MidiSong,
  title = "Imported MIDI",
  mix?: { mutes: ReadonlySet<number>; solos: ReadonlySet<number> },
): StudioProject {
  const project = importSong(song, createStudioId("proj"), title);
  if (mix) {
    for (const track of project.tracks) {
      const address = midiChannelIndex(track.channel, track.port);
      track.muted = mix.mutes.has(address);
      track.solo = mix.solos.has(address);
    }
  }
  return project;
}
