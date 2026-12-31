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

export function noteInput(project: StudioProject, note: StudioNote) {
  const position = measureAt(project, note.startTick);
  return {
    pitch: note.pitch,
    bar: position.bar + 1,
    beat: position.beat + 1,
    offset: note.startTick - position.tickAtBeat(position.beat),
    durationTicks: note.durationTicks,
    velocity: note.velocity,
  };
}

export type NoteInput = ReturnType<typeof noteInput>;

function invalid(value: number, min: number, max: number) {
  return !Number.isSafeInteger(value) || value < min || value > max;
}

export function resolveNoteInput(project: StudioProject, note: StudioNote, input: NoteInput) {
  const { pitch, bar, beat, offset, durationTicks, velocity } = input;
  const error = (field: keyof NoteInput, min: number, max: number) => ({ field, min, max });
  if (invalid(pitch, 0, 127)) return error("pitch", 0, 127);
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
  const startTick = start + offset;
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
