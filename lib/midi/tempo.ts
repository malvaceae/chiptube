import { DEFAULT_MICROSECONDS_PER_QUARTER, type MidiTempoEvent } from "./types";

export interface RawTempoChange {
  tick: number;
  microsecondsPerQuarter: number;
}

export function microsecondsToBpm(microsecondsPerQuarter: number): number {
  return 60_000_000 / microsecondsPerQuarter;
}

export function bpmToMicroseconds(bpm: number): number {
  return Math.max(1, Math.round(60_000_000 / bpm));
}

export class TempoMap {
  readonly ppq: number;
  readonly events: readonly MidiTempoEvent[];

  constructor(ppq: number, rawTempos: readonly RawTempoChange[]) {
    if (!Number.isFinite(ppq) || ppq <= 0) {
      throw new RangeError(`Invalid PPQ: ${ppq}`);
    }
    this.ppq = ppq;

    // 同一tickに複数テンポがある場合は後続の指定を採用する
    const sorted = [...rawTempos]
      .filter((t) => t.tick >= 0 && t.microsecondsPerQuarter > 0)
      .sort((a, b) => a.tick - b.tick);

    const deduped: RawTempoChange[] = [];
    for (const item of sorted) {
      const prev = deduped[deduped.length - 1];
      if (prev && prev.tick === item.tick) {
        prev.microsecondsPerQuarter = item.microsecondsPerQuarter;
      } else {
        deduped.push({ ...item });
      }
    }

    if (deduped.length === 0 || deduped[0].tick > 0) {
      deduped.unshift({
        tick: 0,
        microsecondsPerQuarter: DEFAULT_MICROSECONDS_PER_QUARTER,
      });
    }

    const built: MidiTempoEvent[] = [];
    let currentTime = 0;

    for (let i = 0; i < deduped.length; i++) {
      const item = deduped[i];
      if (i > 0) {
        const prev = deduped[i - 1];
        const deltaTicks = item.tick - prev.tick;
        currentTime += (deltaTicks * prev.microsecondsPerQuarter) / (ppq * 1_000_000);
      }
      built.push({
        tick: item.tick,
        time: currentTime,
        microsecondsPerQuarter: item.microsecondsPerQuarter,
        bpm: microsecondsToBpm(item.microsecondsPerQuarter),
      });
    }

    this.events = built;
  }

  tickToSeconds(tick: number): number {
    if (tick <= 0) return 0;

    let lo = 0;
    let hi = this.events.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (this.events[mid].tick <= tick) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }

    const seg = this.events[lo];
    const deltaTicks = tick - seg.tick;
    return seg.time + (deltaTicks * seg.microsecondsPerQuarter) / (this.ppq * 1_000_000);
  }

  secondsToTick(seconds: number): number {
    if (seconds <= 0) return 0;

    let lo = 0;
    let hi = this.events.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (this.events[mid].time <= seconds) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }

    const seg = this.events[lo];
    const deltaSeconds = seconds - seg.time;
    return seg.tick + (deltaSeconds * this.ppq * 1_000_000) / seg.microsecondsPerQuarter;
  }
}
