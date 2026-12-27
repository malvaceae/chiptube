// @ts-check
import { createSeekIndex, nextHistoryEvent } from "./midi-seek.js";
import { BLOCK_SIZE } from "./sf2-parameters.js";

/** @typedef {import("../../lib/audio/protocol").TimelineEvent} TimelineEvent */

// tick換算とシーク・速度変更を経た時計との浮動小数点の差だけを許容する。
/** @param {number} seconds */
function clockTolerance(seconds) {
  return Number.EPSILON * Math.max(1, seconds) * 4;
}

// AudioWorkletには単調時計を前提にせず、命令数とボイスの制御区間数で処理を分割する。
/** @param {{limit: number, left:number}} budget @param {number} cost */
export function spent(budget, cost) {
  budget.left -= cost;
  if (budget.left > 0) return false;
  budget.left = budget.limit;
  return true;
}

export class MidiSequencer {
  /** @type {TimelineEvent[]} */
  events = [];
  index = createSeekIndex([]);
  cursor = 0;
  durationSeconds = 0;
  currentTime = 0;
  playing = false;
  loop = false;
  ended = false;
  tempoScale = 1;
  startTime = 0;
  elapsedFrames = 0;
  cycleFrames = 0;
  waitFrames = 0;
  repeatedCycle = false;

  /** @param {number} sampleRate */
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
  }

  /** @param {TimelineEvent[]} events @param {number} duration @param {ReturnType<typeof createSeekIndex>} [index] */
  load(events, duration, index) {
    this.events = events;
    this.index = index ?? createSeekIndex(events);
    this.durationSeconds = Number.isFinite(duration) ? Math.max(0, duration) : 0;
    this.playing = false;
    this.seek(0);
  }

  /** @param {number} seconds */
  seek(seconds) {
    this.ended = false;
    this.cursor = 0;
    this.repeatedCycle = false;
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

  /** @param {number} excess */
  restartLoop(excess) {
    // 1周が制御区間より短い場合だけ、直前の周の開始から64標本以上空ける。
    const gap = this.durationSeconds < (BLOCK_SIZE / this.sampleRate) * this.tempoScale;
    const wait = gap ? Math.max(0, BLOCK_SIZE - this.cycleFrames) : 0;
    this.seek(gap ? 0 : Math.max(0, excess) % this.durationSeconds);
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
    const event = this.events[this.cursor];
    if (event && event.time <= time + clockTolerance(time)) {
      this.cursor++;
      return event;
    }
  }

  /** @param {number} seconds */
  lowerBound(seconds) {
    const time = seconds - clockTolerance(seconds);
    let lo = 0,
      hi = this.events.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.events[mid].time < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * @param {number} minimumLength
   * @param {number} maxVoices
   * @param {{limit:number,left:number}} budget
   */
  *seekStart(minimumLength, maxVoices, budget) {
    // 最短発音の後にリリースが始まり、制御区間の端数と最後のフェードが続く。
    const tail = this.index.release + minimumLength + (3 * BLOCK_SIZE) / this.sampleRate;
    const lookback = tail * this.tempoScale;
    const { first, layers } = this.index;
    let start = first[this.lowerBound(this.currentTime - lookback)];
    // 今は消えた声でも、当時の発音枠を使って別の声を打ち切った可能性がある。
    // 発音数の上限を超え得る押鍵だけ、その時点で重なっていた範囲までさかのぼる。
    let end = this.cursor;
    while (start > 0) {
      let earlier = start;
      for (let i = start; i < end; i++) {
        if (spent(budget, 4)) yield;
        if (layers[i + 1] === layers[i]) continue;
        const overlap = first[this.lowerBound(this.events[i].time - lookback)];
        if (overlap >= start) break;
        if (layers[i + 1] - layers[overlap] > maxVoices) {
          earlier = overlap;
          break;
        }
      }
      if (earlier === start) break;
      end = start;
      start = earlier;
    }
    return start;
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
    this.cursor = Math.min(end, nextHistoryEvent(this.index, this.cursor, end));
    if (this.cursor < end) return this.events[this.cursor++];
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
    const event = this.events[this.cursor];
    const next = event ? Math.min(this.durationSeconds, event.time) : this.durationSeconds;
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
    this.elapsedFrames += frames;
    this.cycleFrames += frames;
    return this.currentTime >= this.durationSeconds - clockTolerance(this.durationSeconds);
  }
}
