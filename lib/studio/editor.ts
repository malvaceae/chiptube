import { validSelection, shiftError, type NoteShift } from "./selection";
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
  selectedNoteIds: ReadonlySet<string>;
}

export interface EditorState extends Frame {
  revealNotes?: readonly StudioNote[];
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
  | { type: "insert"; trackId: string; notes: StudioNote[]; select?: boolean | "reveal" }
  | { type: "note"; trackId: string; id: string; patch: Partial<NoteFields> }
  | { type: "selection"; trackId: string; ids: ReadonlySet<string>; change: NoteShift | "delete" }
  | { type: "deleteNote"; trackId: string; id: string };

type Action =
  | { type: "open"; project: StudioProject }
  | { type: "selectTrack"; id: string }
  | { type: "selectNotes"; ids: ReadonlySet<string> }
  | { type: "undo" | "redo" | "endGroup" | "resetSelection" }
  | { type: "edit"; edit: StudioEdit; group?: string | symbol };

export function openProject(
  project: StudioProject,
  selection?: Pick<Frame, "activeTrackId" | "selectedNoteIds">,
): EditorState {
  const track = selection && project.tracks.find((t) => t.id === selection.activeTrackId);

  return {
    project,
    activeTrackId: (track ?? project.tracks[0]).id,
    selectedNoteIds: track
      ? validSelection(track, selection.selectedNoteIds, getTotalTicks(project))
      : new Set<string>(),
    performance: { project, manualRevision: 0 },
    past: [],
    future: [],
  };
}

function frame({ project, activeTrackId, selectedNoteIds }: Frame): Frame {
  return { project, activeTrackId, selectedNoteIds };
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
    case "selection": {
      const { ids, change } = action;
      if (!ids.size) return track;
      if (change === "delete") {
        const notes = track.notes.filter((n) => !ids.has(n.id));
        return track.notes.length - notes.length === ids.size ? { ...track, notes } : track;
      }
      if (shiftError(track, ids, getTotalTicks(project), change)) return track;
      const notes = track.notes.map((n) =>
        ids.has(n.id)
          ? patch(n, {
              pitch: n.pitch + change.pitch,
              startTick: n.startTick + change.ticks,
              velocity: change.velocity ?? n.velocity,
            })
          : n,
      );
      return notes.some((n, i) => n !== track.notes[i]) ? { ...track, notes } : track;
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
  let { activeTrackId, selectedNoteIds } = current;
  const { tracks } = project;
  if (action.type === "project") {
    const next = patch(project, action.patch);
    if (selectedNoteIds.size && next.bars < project.bars) {
      const track = tracks.find((t) => t.id === activeTrackId)!;
      selectedNoteIds = validSelection(track, selectedNoteIds, getTotalTicks(next));
    }
    return { ...current, project: next, selectedNoteIds };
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
      selectedNoteIds: new Set<string>(),
    };
  }
  if (
    action.type === "selection" &&
    (action.trackId !== activeTrackId || action.ids !== selectedNoteIds)
  )
    return current;
  const index = tracks.findIndex((t) => t.id === action.trackId);
  if (index < 0) return current;
  const next = updateTrack(project, tracks[index], action);
  if (next === tracks[index] || (!next && tracks.length === 1)) return current;
  const updated = next ? tracks.with(index, next) : tracks.toSpliced(index, 1);
  if (!next && activeTrackId === action.trackId) {
    activeTrackId = updated[0].id;
    selectedNoteIds = new Set();
  }
  if (action.type === "selection" && action.change === "delete") selectedNoteIds = new Set();
  if (
    action.type === "deleteNote" &&
    action.trackId === activeTrackId &&
    selectedNoteIds.has(action.id)
  ) {
    const rest = new Set(selectedNoteIds);
    rest.delete(action.id);
    selectedNoteIds = rest;
  }
  if (action.type === "insert" && action.select) {
    activeTrackId = action.trackId;
    selectedNoteIds = new Set(action.notes.map((n) => n.id));
  }
  return { project: { ...project, tracks: updated }, activeTrackId, selectedNoteIds };
}

// 既に選択されている同じ音は追わず、履歴で復元・変更された音だけを表示候補にする。
function restoredNotes(before: Frame, after: Frame) {
  const ids = after.selectedNoteIds;
  if (!ids.size) return;
  const current = before.project.tracks.find((t) => t.id === before.activeTrackId)!;
  const target = after.project.tracks.find((t) => t.id === after.activeTrackId)!;
  if (current.notes === target.notes && before.selectedNoteIds === ids) return;
  const unchanged = new Set<StudioNote>();
  if (current.id === target.id && before.selectedNoteIds.size)
    for (const note of current.notes) if (before.selectedNoteIds.has(note.id)) unchanged.add(note);
  const notes = target.notes.filter((note) => ids.has(note.id) && !unchanged.has(note));
  return notes.length ? notes : undefined;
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
    case "resetSelection": {
      const selectedNoteIds = new Set<string>();
      const clear = (frame: Frame) =>
        frame.selectedNoteIds.size ? { ...frame, selectedNoteIds } : frame;
      return {
        ...state,
        selectedNoteIds,
        past: state.past.map(clear),
        future: state.future.map(clear),
        revealNotes: undefined,
        group: take,
      };
    }
    case "selectTrack":
      if (!state.project.tracks.some((t) => t.id === action.id)) return state;
      return {
        ...state,
        activeTrackId: action.id,
        revealNotes: undefined,
        selectedNoteIds: new Set<string>(),
        group: take,
      };
    case "selectNotes": {
      const track = state.project.tracks.find((t) => t.id === state.activeTrackId)!;
      const selectedNoteIds = validSelection(track, action.ids, getTotalTicks(state.project));
      return { ...state, selectedNoteIds, revealNotes: undefined, group: take };
    }
    case "endGroup":
      return typeof state.group === "string" ? { ...state, group: undefined } : state;
    case "undo": {
      const previous = state.past.at(-1);
      if (!previous) return state;
      return {
        ...previous,
        revealNotes: restoredNotes(state, previous),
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
        revealNotes: restoredNotes(state, next),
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
        revealNotes:
          action.edit.type === "insert" && action.edit.select === "reveal"
            ? action.edit.notes
            : undefined,
        performance: performanceAfter(state, next.project, typeof action.group === "symbol"),
        past: merge ? state.past : [...state.past.slice(1 - MAX_HISTORY), prev],
        future: [],
        group: action.group,
      };
    }
  }
}
