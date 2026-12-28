import {
  createStudioId,
  getStepTicks,
  getTotalTicks,
  quantizeTick,
  studioTempoMap,
  type StudioProject,
  type StudioNote,
} from "./project";
import type { StudioEdit } from "./editor";

type Insertion = Extract<StudioEdit, { type: "insert" }>;
type Key = { trackId: string; pitch: number; velocity: number; start: number };

export class StudioRecorder {
  readonly group = createStudioId("take");
  private readonly held = new Set<Key>();
  private readonly map;
  private readonly ticks;
  private readonly duration;
  private readonly step;
  private last = 0;
  private stopped = false;
  constructor(
    project: StudioProject,
    private readonly loop: boolean,
    quantize: boolean,
  ) {
    this.map = studioTempoMap(project);
    this.ticks = getTotalTicks(project);
    this.duration = this.map.tickToSeconds(this.ticks);
    this.step = quantize ? getStepTicks(project.ppq, project.gridDivision) : null;
  }

  press(trackId: string, pitch: number, velocity: number, time: number) {
    if (
      this.stopped ||
      !(this.duration > 0) ||
      !Number.isFinite(time) ||
      time < 0 ||
      (!this.loop && time >= this.duration)
    )
      return;
    const key = { trackId, pitch, velocity, start: time };
    this.held.add(key);
    this.last = Math.max(this.last, time);
    return (end: number | null, releaseVelocity: number): Insertion | undefined => {
      if (!this.held.delete(key)) return;
      return { type: "insert", trackId, notes: this.capture(key, end, releaseVelocity) };
    };
  }

  finish(time: number | null, ended = false): Insertion[] {
    this.stopped = true;
    const groups = new Map<string, StudioNote[]>();
    for (const key of this.held) {
      const notes = groups.get(key.trackId) ?? [];
      const stop = ended ? (Math.floor(key.start / this.duration) + 1) * this.duration : time;
      notes.push(...this.capture(key, stop, 0));
      groups.set(key.trackId, notes);
    }
    this.held.clear();
    return Array.from(groups, ([trackId, notes]) => ({ type: "insert", trackId, notes }));
  }

  private capture(key: Key, end: number | null, releaseVelocity: number) {
    const { duration, ticks, map, step } = this;
    const { pitch, velocity, start } = key;
    const stop = Math.max(start, end !== null && Number.isFinite(end) ? end : this.last);
    this.last = Math.max(this.last, stop);
    const cycle = Math.floor(start / duration) * duration;
    const onset = map.secondsToTick(start - cycle);
    // テンポ変更をまたぐため両端を別々に変換する。スナップは押鍵だけに適用する。
    const elapsed = Math.min(duration, stop - start);
    const offset = start - cycle + elapsed;
    const release =
      offset > duration ? ticks + map.secondsToTick(offset - duration) : map.secondsToTick(offset);
    const length = Math.min(ticks, Math.max(1, Math.round(release) - Math.round(onset)));
    const rounded = step ? quantizeTick(onset, step) : Math.round(onset);
    const at = rounded >= ticks ? (this.loop ? 0 : ticks - 1) : rounded;
    const note = (startTick: number, durationTicks: number, off: number): StudioNote => ({
      id: createStudioId("n"),
      pitch,
      velocity,
      startTick,
      durationTicks,
      ...(off ? { releaseVelocity: off } : {}),
    });
    // 1周を超える長押しは同じ区間に重ねず、曲末をまたぐときだけ2音に分ける。
    if (this.loop && at + length > ticks)
      return [note(at, ticks - at, 0), note(0, at + length - ticks, releaseVelocity)];
    return [note(at, Math.min(length, ticks - at), releaseVelocity)];
  }
}
