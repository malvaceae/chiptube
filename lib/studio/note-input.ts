import { measureAt } from "./grid";
import {
  createStudioId,
  getStepTicks,
  getTotalTicks,
  type StudioNote,
  type StudioProject,
} from "./project";

export const NOTE_LENGTHS = ["auto", "grid", 1, 2, 4, 8, 16, 32] as const;
export type NoteLength = (typeof NOTE_LENGTHS)[number];
export const DEFAULT_VELOCITY = 92;

export function manualNote(
  project: StudioProject,
  pitch: number,
  startTick: number,
  length: NoteLength,
  velocity: number,
): StudioNote {
  const step = getStepTicks(project.ppq, project.gridDivision);
  // 端数のある分解能では1マスごとに幅が異なるため、次の境界を丸める。
  const ticks =
    length === "grid"
      ? Math.round((Math.round(startTick / step) + 1) * step) - startTick
      : length === "auto"
        ? Math.round(step * 1.8)
        : Math.max(1, Math.round((project.ppq * 4) / length));
  // 長さ0の原本は最初の音符を置くまで空のまま保つ。
  const end = getTotalTicks(project) || measureAt(project, 0).tickAtBar(1);
  return {
    id: createStudioId("n"),
    pitch,
    startTick,
    durationTicks: Math.min(ticks, end - startTick),
    velocity,
  };
}

function notePosition(project: StudioProject, startTick: number) {
  const position = measureAt(project, startTick);
  return {
    bar: position.bar + 1,
    beat: position.beat + 1,
    offset: startTick - position.tickAtBeat(position.beat),
  };
}

export function noteInput(project: StudioProject, note: StudioNote) {
  return {
    pitch: note.pitch,
    startTick: note.startTick,
    ...notePosition(project, note.startTick),
    durationTicks: note.durationTicks,
    velocity: note.velocity,
  };
}

export type NoteInput = Record<keyof ReturnType<typeof noteInput>, number | string>;

export interface NoteDraft {
  note: StudioNote;
  values: NoteInput;
  submitted: boolean;
}

export function noteDraft(project: StudioProject, note: StudioNote, pending: NoteDraft | null) {
  // 履歴では同じIDの音符にも別の版があり、変更していない音符は参照を共有する。
  return pending?.note === note
    ? pending
    : { note, values: noteInput(project, note), submitted: false };
}

function integer(value: number | string) {
  return typeof value === "number" ? value : /^\d+$/.test(value) ? Number(value) : NaN;
}

function invalid(value: number, min: number, max: number) {
  return !Number.isSafeInteger(value) || value < min || value > max;
}

function error(field: keyof NoteInput, min: number, max: number) {
  return { field, min, max };
}

function positionTick(project: StudioProject, input: NoteInput) {
  const bar = integer(input.bar);
  const beat = integer(input.beat);
  const offset = integer(input.offset);
  if (invalid(bar, 1, project.bars)) return error("bar", 1, project.bars);
  const end = getTotalTicks(project);
  const position = measureAt(project, measureAt(project, 0).tickAtBar(bar - 1));
  if (invalid(beat, 1, position.beats)) return error("beat", 1, position.beats);
  const start = position.tickAtBeat(beat - 1);
  // 変拍子の境界や曲末で終わる拍と、端数のあるPPQに合わせる。
  const limit =
    beat === position.beats ? Math.min(end, position.tickAtBar(bar)) : position.tickAtBeat(beat);
  const maxOffset = limit - start - 1;
  if (invalid(offset, 0, maxOffset)) return error("offset", 0, maxOffset);
  return start + offset;
}

export function changeNoteInput(
  project: StudioProject,
  input: NoteInput,
  field: keyof NoteInput,
  text: string,
): NoteInput {
  const next = { ...input, [field]: text };
  if (field !== "startTick" && field !== "bar" && field !== "beat" && field !== "offset")
    return next;
  const startTick = integer(next.startTick);
  // 入力途中の欄は別の欄から上書きせず、両方が有効なときだけ反対側を更新する。
  if (invalid(startTick, 0, getTotalTicks(project) - 1)) return next;
  const tick = positionTick(project, next);
  if (typeof tick !== "number") return next;
  if (field === "startTick") Object.assign(next, notePosition(project, startTick));
  else next.startTick = tick;
  return next;
}

export function resolveNoteInput(project: StudioProject, note: StudioNote, input: NoteInput) {
  const pitch = integer(input.pitch);
  const startTick = integer(input.startTick);
  const durationTicks = integer(input.durationTicks);
  const velocity = integer(input.velocity);
  if (invalid(pitch, 0, 127)) return error("pitch", 0, 127);
  const end = getTotalTicks(project);
  if (invalid(startTick, 0, end - 1)) return error("startTick", 0, end - 1);
  const tick = positionTick(project, input);
  if (typeof tick !== "number") return tick;
  // 原本の長さ0の音符や、曲の短縮で末尾を越えた音符も、音高や強さだけを変更できる。
  const minDuration = note.durationTicks === 0 ? 0 : 1;
  const maxDuration = Math.max(
    end - startTick,
    startTick <= note.startTick ? note.durationTicks : 0,
  );
  if (invalid(durationTicks, minDuration, maxDuration))
    return error("durationTicks", minDuration, maxDuration);
  if (invalid(velocity, 1, 127)) return error("velocity", 1, 127);
  return { pitch, startTick, durationTicks, velocity };
}
