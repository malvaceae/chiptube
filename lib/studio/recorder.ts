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
type Key = {
  trackId: string;
  pitch: number;
  velocity: number;
  start: number;
  timeStamp: number;
  previousStart?: number;
};

export class StudioRecorder {
  readonly group = Symbol("take");
  private readonly held = new Set<Key>();
  private readonly map;
  private readonly ticks;
  private readonly duration;
  private readonly step;
  private stopped = false;
  private readonly previous?: {
    map: ReturnType<typeof studioTempoMap>;
    duration: number;
    until: number;
  };

  constructor(
    project: StudioProject,
    private readonly loop: boolean,
    quantize: boolean,
    playing?: StudioProject,
  ) {
    this.map = studioTempoMap(project);
    this.ticks = getTotalTicks(project);
    this.duration = this.map.tickToSeconds(this.ticks);
    this.step = quantize ? getStepTicks(project.ppq, project.gridDivision) : null;
    if (playing && (playing.bpm !== project.bpm || playing.bars !== project.bars)) {
      const map = studioTempoMap(playing);
      const duration = map.tickToSeconds(getTotalTicks(playing));
      if (duration > 0) this.previous = { map, duration, until: Infinity };
    }
  }

  synchronize(timeStamp: number) {
    if (this.previous?.until === Infinity) this.previous.until = timeStamp;
  }

  private fromPrevious(time: number) {
    if (!this.previous) return time;
    const { map, duration } = this.previous;
    const cycles = Math.floor(time / duration);
    const tick = map.secondsToTick(time - cycles * duration);
    return cycles * this.duration + this.map.tickToSeconds(Math.min(tick, this.ticks));
  }

  get holding() {
    return this.held.size > 0;
  }

  press(trackId: string, pitch: number, velocity: number, time: number, timeStamp: number) {
    if (
      this.stopped ||
      !(this.duration > 0) ||
      !Number.isFinite(time) ||
      !Number.isFinite(timeStamp) ||
      time < 0
    )
      return;
    const previousStart = this.previous?.until === Infinity ? time : undefined;
    const start = previousStart === undefined ? time : this.fromPrevious(previousStart);
    if (!this.loop && start >= this.duration) return;
    const key = { trackId, pitch, velocity, start, timeStamp, previousStart };
    this.held.add(key);
    return (end: number, releaseVelocity: number): Insertion | undefined => {
      if (!this.held.delete(key)) return;
      return { type: "insert", trackId, notes: this.capture(key, end, releaseVelocity) };
    };
  }

  finish(timeStamp: number, ended = false): Insertion[] {
    this.stopped = true;
    const groups = new Map<string, StudioNote[]>();
    for (const key of this.held) {
      const notes = groups.get(key.trackId) ?? [];
      notes.push(...this.capture(key, timeStamp, 0, ended));
      groups.set(key.trackId, notes);
    }
    this.held.clear();
    return Array.from(groups, ([trackId, notes]) => ({ type: "insert", trackId, notes }));
  }

  private capture(key: Key, end: number, releaseVelocity: number, ended = false) {
    const { duration, ticks, map, step } = this;
    const { pitch, velocity, start } = key;
    const cycle = Math.floor(start / duration) * duration;
    const onset = map.secondsToTick(start - cycle);
    // 出力デバイスが起動中でも入力の時刻は進む。Studioは等速再生で、離鍵時には出力遅延を引き直さない。
    let held = Number.isFinite(end) ? Math.max(0, (end - key.timeStamp) / 1000) : 0;
    if (this.previous && key.previousStart !== undefined) {
      // 音源待ちにRECを開始した場合、差し替えまでの時間だけ元のテンポでtickに戻す。
      const before = Math.min(held, Math.max(0, (this.previous.until - key.timeStamp) / 1000));
      held = this.fromPrevious(key.previousStart + before) - start + (held - before);
    }
    const elapsed = ended ? duration - (start - cycle) : Math.min(duration, held);
    // テンポ変更をまたぐため両端を別々に変換する。スナップは押鍵だけに適用する。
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
