import { validateDivision } from "./smf-format";
import { DEFAULT_MICROSECONDS_PER_QUARTER, type MidiDivision, type MidiTempoEvent } from "./types";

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
  readonly ppq: number | null;
  readonly events: readonly MidiTempoEvent[];
  private readonly clock:
    | { unitsPerSecond: number; offsets: number[] }
    | { ticksPerSecond: number };

  constructor(division: MidiDivision, rawTempos: readonly RawTempoChange[]) {
    validateDivision(division);
    this.ppq = typeof division === "number" ? division : null;
    // SMPTEの−29は30ドロップフレーム。テンポ指定は表示に使い、秒換算には適用しない。
    this.clock =
      typeof division === "number"
        ? { unitsPerSecond: division * 1_000_000, offsets: [0] }
        : {
            ticksPerSecond:
              (division.frameCode === -29 ? 30000 / 1001 : -division.frameCode) *
              division.ticksPerFrame,
          };

    const tempos: MidiTempoEvent[] = [
      {
        tick: 0,
        time: 0,
        microsecondsPerQuarter: DEFAULT_MICROSECONDS_PER_QUARTER,
        bpm: microsecondsToBpm(DEFAULT_MICROSECONDS_PER_QUARTER),
      },
    ];
    const ordered = rawTempos.some((event, i) => i > 0 && event.tick < rawTempos[i - 1].tick)
      ? [...rawTempos].sort((a, b) => a.tick - b.tick)
      : rawTempos;
    for (const item of ordered) {
      if (
        !Number.isSafeInteger(item.tick) ||
        item.tick < 0 ||
        !Number.isInteger(item.microsecondsPerQuarter) ||
        item.microsecondsPerQuarter < 1 ||
        item.microsecondsPerQuarter > 0xffffff
      )
        throw new RangeError("Invalid MIDI tempo event");
      const last = tempos.length - 1;
      const prev = tempos[last];
      const index = prev.tick === item.tick ? last : last + 1;
      let time: number;
      if ("ticksPerSecond" in this.clock) {
        time = item.tick / this.clock.ticksPerSecond;
      } else {
        // 区間ごとの秒数の丸めを避けるため、tick数と四分音符のマイクロ秒数の積を累積する。
        const { offsets, unitsPerSecond } = this.clock;
        offsets[index] = offsets[last] + (item.tick - prev.tick) * prev.microsecondsPerQuarter;
        time = offsets[index] / unitsPerSecond;
      }
      const event = {
        tick: item.tick,
        time,
        microsecondsPerQuarter: item.microsecondsPerQuarter,
        bpm: microsecondsToBpm(item.microsecondsPerQuarter),
      };
      tempos[index] = event;
    }
    this.events = tempos;
  }

  private segmentIndex(value: number, field: "tick" | "time"): number {
    let lo = 0,
      hi = this.events.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (this.events[mid][field] <= value) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  tickToSeconds(tick: number): number {
    if (tick <= 0) return 0;
    if ("ticksPerSecond" in this.clock) return tick / this.clock.ticksPerSecond;
    const i = this.segmentIndex(tick, "tick");
    const seg = this.events[i];
    return (
      (this.clock.offsets[i] + (tick - seg.tick) * seg.microsecondsPerQuarter) /
      this.clock.unitsPerSecond
    );
  }

  secondsToTick(seconds: number): number {
    if (seconds <= 0) return 0;
    if ("ticksPerSecond" in this.clock) return seconds * this.clock.ticksPerSecond;
    const seg = this.events[this.segmentIndex(seconds, "time")];
    return (
      seg.tick + ((seconds - seg.time) * this.clock.unitsPerSecond) / seg.microsecondsPerQuarter
    );
  }
}
