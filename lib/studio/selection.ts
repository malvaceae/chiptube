import { DEFAULT_SMF_LIMITS } from "@/lib/midi";
import {
  createStudioId,
  getTotalTicks,
  type StudioNote,
  type StudioProject,
  type StudioTrack,
} from "./project";
import { sourceNoteId } from "./source";

export type NoteShift = { ticks: number; pitch: number; velocity?: number };
export type CopiedNotes = { notes: Omit<StudioNote, "id">[]; end: number };

interface SelectionSession {
  owner: string | null | undefined;
  signOutVersion: number;
  revoked: boolean;
  key: number;
}

export function selectionSession(
  previous: SelectionSession | undefined,
  viewer: string | null | undefined,
  signOutVersion: number,
  revoked: boolean,
): SelectionSession {
  const signedOut = previous && previous.signOutVersion !== signOutVersion;
  // 未確認の間は直近の利用者を保つ。匿名の確定 (null) や明示的なログアウトとは区別する。
  const owner = viewer !== undefined ? viewer : signedOut || revoked ? null : previous?.owner;
  if (previous && !signedOut && previous.owner === owner && previous.revoked === revoked)
    return previous;
  const changed =
    signedOut ||
    (revoked && !previous?.revoked) ||
    (previous?.owner !== undefined && previous.owner !== owner);
  return { owner, signOutVersion, revoked, key: (previous?.key ?? 0) + Number(changed) };
}

export function validSelection(track: StudioTrack, ids: ReadonlySet<string>, end: number) {
  const result = new Set<string>();
  if (ids.size)
    for (const n of track.notes) if (ids.has(n.id) && n.startTick < end) result.add(n.id);
  return result;
}

export function selectRectangle(
  notes: StudioNote[],
  pitches: ReadonlySet<number>,
  from: number,
  to: number,
  keep?: ReadonlySet<string>,
) {
  const ids = new Set(keep);
  for (const n of notes) {
    if (
      pitches.has(n.pitch) &&
      n.startTick < to &&
      (n.durationTicks === 0 ? n.startTick >= from : n.startTick + n.durationTicks > from)
    )
      ids.add(n.id);
  }
  return ids;
}

export function shiftError(
  track: StudioTrack,
  ids: ReadonlySet<string>,
  end: number,
  { ticks, pitch, velocity }: NoteShift,
) {
  if (
    !Number.isSafeInteger(ticks) ||
    !Number.isSafeInteger(pitch) ||
    (velocity !== undefined && (!Number.isSafeInteger(velocity) || velocity < 1 || velocity > 127))
  )
    return "invalidSelectionInput";
  let count = 0;
  for (const note of track.notes) {
    if (!ids.has(note.id)) continue;
    count++;
    if (note.pitch + pitch < 0 || note.pitch + pitch > 127) return "shiftPitchError";
    const start = note.startTick + ticks;
    if (
      note.startTick >= end ||
      start < 0 ||
      start >= end ||
      (ticks > 0 && note.durationTicks > end - start)
    )
      return "shiftTimeError";
  }
  return count !== ids.size ? "selectionLost" : null;
}

export function copyNotes(
  project: StudioProject,
  track: StudioTrack,
  ids: ReadonlySet<string>,
): CopiedNotes | null {
  const selected = track.notes.filter((n) => ids.has(n.id));
  if (!selected.length || selected.length !== ids.size) return null;
  let first = Infinity,
    end = 0;
  const total = getTotalTicks(project);
  for (const n of selected) {
    if (n.startTick >= total) return null;
    first = Math.min(first, n.startTick);
    end = Math.max(end, n.startTick + n.durationTicks);
  }
  // 取り込んだ音の離鍵強さはStudioNoteにはなく、押鍵とは別トラックにあることもある。
  const releases = new Map<string, number>();
  const source = project.source;
  const part = source?.parts.get(track.id);
  if (source && part)
    for (const original of part.notes) {
      const { offTrackIndex, offIndex } = original;
      if (offTrackIndex === null || offIndex === null) continue;
      const id = sourceNoteId(original);
      if (!ids.has(id)) continue;
      const off = source.document.tracks[offTrackIndex].events[offIndex];
      if (off.type === "noteOff") releases.set(id, off.velocity);
    }
  return {
    end,
    notes: selected.map(({ id, startTick, ...fields }) => ({
      ...fields,
      startTick: startTick - first,
      releaseVelocity: fields.releaseVelocity ?? releases.get(id),
    })),
  };
}

export function pasteNotes(project: StudioProject, clip: CopiedNotes, tick: number) {
  const total = getTotalTicks(project);
  if (!Number.isSafeInteger(tick) || tick < 0 || tick >= total) return "pasteTimeError";
  // 新規イベントでは離鍵が押鍵より最低1tick後になる。原本と違う長さを黙って作らない。
  if (clip.notes.some((n) => n.durationTicks === 0)) return "pasteZeroError";
  if (clip.notes.some((n) => n.startTick + n.durationTicks > total - tick)) return "pasteTimeError";
  const size = project.tracks.reduce(
    (count, track) => count + track.notes.length,
    clip.notes.length,
  );
  if (size > DEFAULT_SMF_LIMITS.maxNotes) return "pasteLimit";
  const used = new Set<string>();
  for (const track of project.tracks) for (const n of track.notes) used.add(n.id);
  // 原本IDはnote-で始まる。1操作ごとの名前と連番で、大量の複製でも乱数取得を繰り返さない。
  const prefix = createStudioId("n") + "-";
  let next = 0;
  return clip.notes.map((n) => {
    while (used.has(prefix + next)) next++;
    return { ...n, id: prefix + next++, startTick: tick + n.startTick };
  });
}
