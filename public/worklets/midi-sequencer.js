// @ts-check
import { nextHistoryEvent, seekStart } from "./midi-seek.js";
import { prepareTimeline, TimelineReader } from "./midi-timeline.js";
import { BLOCK_SIZE } from "./sf2-parameters.js";

const EMPTY = prepareTimeline([], 0);

// tick換算とシーク・速度変更を経た時計との浮動小数点の差だけを許容する。
/** @param {number} seconds */
function clockTolerance(seconds) {
  return Number.EPSILON * Math.max(1, seconds) * 4;
}

export class MidiSequencer {
  reader = new TimelineReader(EMPTY);
  /** @type {TimelineReader | null} */
  nextReader = null;
  cursor = 0;
  durationSeconds = 0;
  currentTime = 0;
  playing = false;
  loop = false;
  ended = false;
  tempoScale = 1;
  startTime = 0;
  elapsedFrames = 0;
  playedFrames = 0;
  scaledFrames = 0;
  cycleFrames = 0;
  waitFrames = 0;
  repeatedCycle = false;
  iteration = 0;

  /** @param {number} sampleRate */
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
  }

  /** @param {import("./midi-timeline.js").PlaybackTimeline | null} timeline */
  load(timeline) {
    this.nextReader = null;
    this.reader = new TimelineReader(timeline ?? EMPTY);
    const duration = timeline?.durationSeconds ?? 0;
    this.durationSeconds = Number.isFinite(duration) ? Math.max(0, duration) : 0;
    this.playing = false;
    this.playedFrames = this.scaledFrames = 0;
    this.seek(0);
  }

  /** @param {number} seconds */
  seek(seconds) {
    if (this.nextReader) {
      this.reader = this.nextReader;
      this.nextReader = null;
    }
    this.ended = false;
    this.cursor = 0;
    this.repeatedCycle = false;
    this.iteration = 0;
    this.waitFrames = 0;
    this.currentTime = Math.max(0, Math.min(this.durationSeconds, seconds));
    this.cycleFrames = this.framesBeforePosition(0);
    this.startTime = this.currentTime;
    this.elapsedFrames = 0;
  }

  /** @param {boolean} enabled */
  setLoop(enabled) {
    this.loop = enabled;
    if (!enabled && this.repeatedCycle && this.cycleFrames === 0) this.finish();
  }

  /** @param {number} scale */
  setTempoScale(scale) {
    if (!Number.isFinite(scale) || scale <= 0) return;
    this.startTime = this.currentTime;
    this.elapsedFrames = 0;
    this.tempoScale = Math.max(0.25, Math.min(4, scale));
  }

  /** @param {import("./midi-timeline.js").PlaybackTimeline} timeline */
  queueLoop(timeline) {
    if (timeline.durationSeconds !== this.durationSeconds) return false;
    this.nextReader = new TimelineReader(timeline);
    return true;
  }

  /** @param {number} excess */
  restartLoop(excess) {
    // 1周が制御区間より短い場合だけ、直前の周の開始から64標本以上空ける。
    const gap = this.durationSeconds < (BLOCK_SIZE / this.sampleRate) * this.tempoScale;
    const wait = gap ? Math.max(0, BLOCK_SIZE - this.cycleFrames) : 0;
    const next = this.iteration + 1;
    this.seek(gap ? 0 : Math.max(0, excess) % this.durationSeconds);
    this.iteration = next;
    this.cycleFrames = 0;
    this.waitFrames = wait;
    this.repeatedCycle = true;
  }

  finish() {
    this.currentTime = this.durationSeconds;
    this.playing = false;
    this.ended = true;
    this.repeatedCycle = false;
    this.waitFrames = 0;
  }

  /** @param {number} time */
  takeThrough(time) {
    if (
      this.cursor < this.reader.times.length &&
      this.reader.times[this.cursor] <= time + clockTolerance(time)
    )
      return this.reader.read(this.cursor++);
  }

  /** @param {number} seconds */
  lowerBound(seconds) {
    const time = seconds - clockTolerance(seconds);
    let lo = 0,
      hi = this.reader.times.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.reader.times[mid] < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * @param {number} minimumLength @param {number} maxVoices
   * @param {{limit:number,left:number}} budget
   */
  seekStart(minimumLength, maxVoices, budget) {
    // 最短発音に加え、リリースの制御区間の端数と終了時のフェードを含める。
    const margin = (minimumLength + (3 * BLOCK_SIZE) / this.sampleRate) * this.tempoScale;
    return seekStart(
      this.reader.index,
      this.reader.times,
      this.cursor,
      this.currentTime,
      this.tempoScale,
      margin,
      maxVoices,
      budget,
    );
  }

  /** @param {number} time */
  framesBeforePosition(time) {
    const seconds = this.currentTime - time;
    return Math.min(
      Math.floor(
        ((seconds + clockTolerance(this.currentTime)) * this.sampleRate) / this.tempoScale,
      ),
      Math.floor(Number.MAX_SAFE_INTEGER / 2),
    );
  }

  /** @param {number} end */
  takeHistory(end) {
    this.cursor = Math.min(end, nextHistoryEvent(this.reader.index, this.cursor, end));
    if (this.cursor < end) return this.reader.read(this.cursor++);
  }

  /** @param {number} frames */
  timeAfter(frames) {
    return this.startTime + ((this.elapsedFrames + frames) * this.tempoScale) / this.sampleRate;
  }

  /** @param {number} available */
  span(available) {
    if (!this.playing) return available;
    // 終端ちょうどへのシークでは、前の周に標本を足さず終端の命令だけを処理する。
    if (this.currentTime === this.durationSeconds) return 0;
    if (this.waitFrames > 0) return Math.min(this.waitFrames, available);
    const time = this.reader.times[this.cursor] ?? this.durationSeconds;
    const next = Math.min(this.durationSeconds, time);
    const boundary = next - clockTolerance(next);
    if (this.timeAfter(available - 1) < boundary) return available;
    // 秒→標本への逆算で整数の境界をわずかに越えた場合は、直前の標本を再判定する。
    const frames =
      Math.ceil(((next - this.startTime) * this.sampleRate) / this.tempoScale) - this.elapsedFrames;
    const count = Math.max(1, Math.min(available, frames));
    return count > 1 && this.timeAfter(count - 1) >= boundary ? count - 1 : count;
  }

  /** @param {number} frames */
  advance(frames) {
    if (!this.playing) return false;
    if (this.waitFrames) {
      this.waitFrames -= frames;
      return false;
    }
    // 秒の累積加算を避け、最後の速度変更からの標本数で時刻を求める。
    this.currentTime = this.timeAfter(frames);
    this.playedFrames += frames;
    this.scaledFrames += frames * this.tempoScale;
    this.elapsedFrames += frames;
    this.cycleFrames += frames;
    return this.currentTime >= this.durationSeconds - clockTolerance(this.durationSeconds);
  }
}
