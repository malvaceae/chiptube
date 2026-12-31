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
  position: "startTick" | "metric";
  submitted: boolean;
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

export function noteDraft(
  project: StudioProject,
  note: StudioNote,
  pending: NoteDraft | null,
): NoteDraft {
  // 履歴では同じIDの音符にも別の版があり、変更していない音符は参照を共有する。
  if (pending?.note !== note)
    return { note, values: noteInput(project, note), position: "startTick", submitted: false };

  // 曲の長さや拍子だけが変わっても、最後に入力した側から計算し直す。
  const { values } = pending;
  const startTick = integer(values.startTick);
  const tick = positionTick(project, values);
  const validStart = !invalid(startTick, 0, getTotalTicks(project) - 1);
  // 文字列は直接入力、数値は計算結果。範囲外でも直接入力した文字は上書きしない。
  if (pending.position === "metric") {
    if (typeof tick !== "number" || tick === values.startTick) return pending;
    if (!validStart && typeof values.startTick === "string") return pending;
    return { ...pending, values: { ...values, startTick: tick } };
  }
  if (!validStart) return pending;
  const typedMetric =
    typeof values.bar === "string" ||
    typeof values.beat === "string" ||
    typeof values.offset === "string";
  if (typedMetric && typeof tick !== "number") return pending;
  if (!typedMetric && tick === startTick) return pending;
  return { ...pending, values: { ...values, ...notePosition(project, startTick) } };
}

export function changeNoteDraft(
  project: StudioProject,
  draft: NoteDraft,
  field: keyof NoteInput,
  text: string,
): NoteDraft {
  const next = { ...draft, values: { ...draft.values, [field]: text } };
  if (field === "startTick") next.position = "startTick";
  else if (field === "bar" || field === "beat" || field === "offset") next.position = "metric";
  else return next;
  return noteDraft(project, draft.note, next);
}

export function resolveNoteInput(project: StudioProject, note: StudioNote, input: NoteInput) {
  const pitch = integer(input.pitch);
  const startTick = integer(input.startTick);
  const durationTicks = integer(input.durationTicks);
  const velocity = integer(input.velocity);
  if (invalid(pitch, 0, 127)) return error("pitch", 0, 127);
  const end = getTotalTicks(project);
  const tick = positionTick(project, input);
  if (invalid(startTick, 0, end - 1)) {
    if (typeof input.startTick === "number" && typeof tick !== "number") return tick;
    return error("startTick", 0, end - 1);
  }
  if (typeof tick !== "number") return tick;
  if (tick !== startTick) return error("startTick", tick, tick);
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
