import { measureAt } from "./grid";
import { getTotalTicks, type StudioNote, type StudioProject } from "./project";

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
