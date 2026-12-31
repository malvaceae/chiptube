import { channelColorIndex } from "@/lib/midi";
import {
  getTotalTicks,
  presetAddress,
  nextStudioChannel,
  type StudioNote,
  type StudioPresetOption,
  type StudioProject,
  type StudioTrack,
} from "./project";

const MAX_HISTORY = 40;
export const CENTER_PAN = 64;

export function parseMidiValue(text: string, min: 0 | 1 = 0): number | null {
  const digits = text
    .trim()
    .replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - "０".charCodeAt(0)));
  if (!/^\d+$/.test(digits)) return null;
  const value = Number(digits);
  return value >= min && value <= 127 ? value : null;
}

interface Frame {
  project: StudioProject;
  activeTrackId: string;
  selectedNoteId: string | null;
}

export interface EditorState extends Frame {
  performance: { project: StudioProject; manualRevision: number };
  past: Frame[];
  future: Frame[];
  group?: string | symbol;
}

type ProjectFields = Pick<StudioProject, "title" | "bpm" | "bars" | "gridDivision">;
export type TrackFields = Pick<StudioTrack, "muted" | "solo" | "volume" | "pan">;
type NoteFields = Omit<StudioNote, "id">;

export type StudioEdit =
  | { type: "clearSolos" }
  | { type: "project"; patch: Partial<ProjectFields> }
  | { type: "addTrack"; id: string; preset: StudioPresetOption }
  | { type: "deleteTrack"; trackId: string }
  | { type: "track"; trackId: string; patch: Partial<TrackFields> }
  | { type: "instrument"; trackId: string; preset: StudioPresetOption }
  | { type: "insert"; trackId: string; notes: StudioNote[]; select?: boolean }
  | { type: "note"; trackId: string; id: string; patch: Partial<NoteFields> }
  | { type: "deleteNote"; trackId: string; id: string };

type Action =
  | { type: "open"; project: StudioProject }
  | { type: "selectTrack"; id: string }
  | { type: "selectNote"; id: string | null }
  | { type: "undo" | "redo" | "endGroup" }
  | { type: "edit"; edit: StudioEdit; group?: string | symbol };

export function openProject(
  project: StudioProject,
  selection?: Pick<Frame, "activeTrackId" | "selectedNoteId">,
): EditorState {
  const track = selection && project.tracks.find((t) => t.id === selection.activeTrackId);
  const note =
    selection?.selectedNoteId && track?.notes.find((n) => n.id === selection.selectedNoteId);
  return {
    project,
    activeTrackId: (track ?? project.tracks[0]).id,
    selectedNoteId: note && note.startTick < getTotalTicks(project) ? note.id : null,
    performance: { project, manualRevision: 0 },
    past: [],
    future: [],
  };
}

function frame({ project, activeTrackId, selectedNoteId }: Frame): Frame {
  return { project, activeTrackId, selectedNoteId };
}

function patch<T extends object>(value: T, change: Partial<NoInfer<T>>): T {
  for (const key of Object.keys(change) as (keyof T)[])
    if (change[key] !== value[key]) return { ...value, ...change };
  return value;
}

function updateTrack(
  project: StudioProject,
  track: StudioTrack,
  action: Extract<StudioEdit, { trackId: string }>,
) {
  switch (action.type) {
    case "track":
      return patch(track, action.patch);
    case "instrument": {
      const { synthMode, program, psgWaveform, isDrum = false } = action.preset;
      const address = presetAddress(project, track, isDrum);
      if (!address) return track;
      return patch(track, {
        name: action.preset.label,
        synthMode,
        program,
        psgWaveform,
        isDrum,
        ...address,
        colorIndex: channelColorIndex(address.channel, isDrum),
        bank: 0,
      });
    }
    case "insert": {
      if (!action.notes.length) return track;
      return { ...track, notes: track.notes.concat(action.notes) };
    }
    case "note":
    case "deleteNote": {
      const index = track.notes.findIndex((n) => n.id === action.id);
      if (index < 0) return track;
      if (action.type === "deleteNote") return { ...track, notes: track.notes.toSpliced(index, 1) };
      const note = patch(track.notes[index], action.patch);
      if (note === track.notes[index]) return track;
      return { ...track, notes: track.notes.with(index, note) };
    }
    case "deleteTrack":
      return null;
  }
}

function editFrame(current: Frame, action: StudioEdit): Frame {
  const { project } = current;
  let { activeTrackId, selectedNoteId } = current;
  const { tracks } = project;
  if (action.type === "project") {
    const next = patch(project, action.patch);
    if (selectedNoteId && next.bars < project.bars) {
      const track = tracks.find((t) => t.id === activeTrackId);
      const note = track?.notes.find((n) => n.id === selectedNoteId);
      if (note && note.startTick >= getTotalTicks(next)) selectedNoteId = null;
    }
    return { ...current, project: next, selectedNoteId };
  }
  if (action.type === "clearSolos") {
    if (!tracks.some((track) => track.solo)) return current;
    return {
      ...current,
      project: {
        ...project,
        tracks: tracks.map((track) => (track.solo ? { ...track, solo: false } : track)),
      },
    };
  }
  if (action.type === "addTrack") {
    const { label, isDrum = false, synthMode, program, psgWaveform } = action.preset;
    const channel = nextStudioChannel(project, isDrum);
    if (!channel || tracks.some((t) => t.id === action.id)) return current;
    const added: StudioTrack = {
      ...channel,
      id: action.id,
      name: label,
      isDrum,
      synthMode,
      bank: 0,
      program,
      psgWaveform,
      volume: 100,
      pan: CENTER_PAN,
      muted: false,
      solo: false,
      colorIndex: channelColorIndex(channel.channel, isDrum),
      notes: [],
    };
    return {
      project: { ...project, tracks: tracks.concat(added) },
      activeTrackId: added.id,
      selectedNoteId: null,
    };
  }
  const index = tracks.findIndex((t) => t.id === action.trackId);
  if (index < 0) return current;
  const next = updateTrack(project, tracks[index], action);
  if (next === tracks[index] || (!next && tracks.length === 1)) return current;
  const updated = next ? tracks.with(index, next) : tracks.toSpliced(index, 1);
  if (!next && activeTrackId === action.trackId) {
    activeTrackId = updated[0].id;
    selectedNoteId = null;
  }
  if (
    action.type === "deleteNote" &&
    action.id === selectedNoteId &&
    action.trackId === activeTrackId
  )
    selectedNoteId = null;
  if (action.type === "insert" && action.select) {
    activeTrackId = action.trackId;
    selectedNoteId = action.notes.at(-1)!.id;
  }
  return { project: { ...project, tracks: updated }, activeTrackId, selectedNoteId };
}

function samePerformance(a: StudioProject, b: StudioProject) {
  return (
    a === b ||
    (a.id === b.id &&
      a.bpm === b.bpm &&
      a.bars === b.bars &&
      a.tracks.length === b.tracks.length &&
      a.tracks.every((track, i) => {
        const other = b.tracks[i];
        return (
          track === other ||
          (track.id === other.id &&
            track.notes === other.notes &&
            track.channel === other.channel &&
            track.port === other.port &&
            track.program === other.program &&
            track.isDrum === other.isDrum &&
            track.bank === other.bank &&
            track.synthMode === other.synthMode &&
            track.psgWaveform === other.psgWaveform &&
            track.volume === other.volume &&
            track.pan === other.pan)
        );
      }))
  );
}

function performanceAfter(state: EditorState, project: StudioProject, recorded = false) {
  if (samePerformance(state.project, project)) return state.performance;
  // 複数の編集をまとめて再生側に渡す場合も、手で変更した分は次周まで保留しない。
  return { project, manualRevision: state.performance.manualRevision + (recorded ? 0 : 1) };
}

export function editorReducer(state: EditorState, action: Action): EditorState {
  // 録音はテイクごとに一意なので、選択や入力欄のフォーカス移動で区切らない。
  const take = typeof state.group === "symbol" ? state.group : undefined;
  switch (action.type) {
    case "open":
      return openProject(action.project);
    case "selectTrack":
      if (!state.project.tracks.some((t) => t.id === action.id)) return state;
      return { ...state, activeTrackId: action.id, selectedNoteId: null, group: take };
    case "selectNote":
      if (
        action.id !== null &&
        !state.project.tracks
          .find((t) => t.id === state.activeTrackId)
          ?.notes.some((n) => n.id === action.id)
      )
        return state;
      return { ...state, selectedNoteId: action.id, group: take };
    case "endGroup":
      return typeof state.group === "string" ? { ...state, group: undefined } : state;
    case "undo": {
      const previous = state.past.at(-1);
      if (!previous) return state;
      return {
        ...previous,
        performance: performanceAfter(state, previous.project),
        past: state.past.slice(0, -1),
        future: [...state.future, frame(state)],
      };
    }
    case "redo": {
      const next = state.future.at(-1);
      if (!next) return state;
      return {
        ...next,
        performance: performanceAfter(state, next.project),
        past: [...state.past, frame(state)],
        future: state.future.slice(0, -1),
      };
    }
    case "edit": {
      const prev = frame(state);
      const next = editFrame(prev, action.edit);
      if (next.project === prev.project) return state;
      const merge = action.group !== undefined && action.group === state.group;
      return {
        ...next,
        performance: performanceAfter(state, next.project, typeof action.group === "symbol"),
        past: merge ? state.past : [...state.past.slice(1 - MAX_HISTORY), prev],
        future: [],
        group: action.group,
      };
    }
  }
}
