import type { MidiTimeSignatureEvent } from "@/lib/midi";

export interface MeterSection {
  tick: number;
  bar: number;
  ticksPerBar: number;
  ticksPerBeat: number;
}

// 途中で拍子が変わった場合は、そのtickで小節を区切る。小節ごとの配列は作らない。
export function meterSections(
  ppq: number,
  signatures: readonly MidiTimeSignatureEvent[],
): MeterSection[] {
  const sections: MeterSection[] = [];
  for (const signature of signatures) {
    const { tick, numerator, denominator, thirtySecondNotesPerQuarter } = signature;
    const previous = sections.at(-1);
    const bar = previous
      ? previous.bar + intervalCount(tick - previous.tick, previous.ticksPerBar)
      : 0;
    const ticksPerBeat = (ppq * 32) / ((thirtySecondNotesPerQuarter || 8) * denominator);
    sections.push({
      tick,
      bar,
      ticksPerBeat: Math.max(1, ticksPerBeat),
      ticksPerBar: Math.max(1, ticksPerBeat * numerator),
    });
  }
  return sections;
}

export function sectionAt(sections: readonly MeterSection[], value: number, field: "tick" | "bar") {
  let lo = 0,
    hi = sections.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (sections[mid][field] <= value) lo = mid;
    else hi = mid - 1;
  }
  return sections[lo];
}

// 書き出した小節境界を同じ小節として読み直せるよう、小数tickは境界ごとに丸める。
export function barAt(section: MeterSection, tick: number) {
  const elapsed = tick - section.tick;
  const whole = Math.floor(elapsed / section.ticksPerBar);
  return section.bar + whole + Number(Math.round((whole + 1) * section.ticksPerBar) <= elapsed);
}

export function intervalCount(ticks: number, interval: number) {
  const whole = Math.floor(ticks / interval);
  return whole + Number(Math.round(whole * interval) < ticks);
}

export function barCount(sections: readonly MeterSection[], endTick: number) {
  const section = sectionAt(sections, endTick, "tick");
  return section.bar + intervalCount(endTick - section.tick, section.ticksPerBar);
}

export function tickAtBar(sections: readonly MeterSection[], bar: number) {
  const section = sectionAt(sections, bar, "bar");
  return Math.round(section.tick + (bar - section.bar) * section.ticksPerBar);
}
