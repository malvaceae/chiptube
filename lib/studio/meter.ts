import type { MidiTimeSignatureEvent } from "@/lib/midi";

export interface MeterSection {
  tick: number;
  bar: number;
  barTicks: number;
  barDivisor: number;
  ticksPerBeat: number;
  numerator: number;
  denominator: number;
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
      ? previous.bar + intervalCount(tick - previous.tick, previous.barTicks, previous.barDivisor)
      : 0;
    const units = (thirtySecondNotesPerQuarter || 8) * denominator;
    const ticksPerBeat = (ppq * 32) / units;
    sections.push({
      tick,
      bar,
      numerator,
      denominator,
      ticksPerBeat: Math.max(1, ticksPerBeat),
      barTicks: Math.max(units, ppq * 32 * numerator),
      barDivisor: units,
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

// 先に1小節の長さを小数にすると、累積時にちょうど半tickの境界が切り下がる。
function boundary(count: number, section: MeterSection) {
  return Math.round((count * section.barTicks) / section.barDivisor);
}

export function barAt(section: MeterSection, tick: number) {
  const elapsed = tick - section.tick;
  const whole = Math.floor(elapsed / (section.barTicks / section.barDivisor));
  return section.bar + whole + Number(boundary(whole + 1, section) <= elapsed);
}

export function intervalCount(ticks: number, numerator: number, denominator = 1) {
  const whole = Math.floor(ticks / (numerator / denominator));
  return whole + Number(Math.round((whole * numerator) / denominator) < ticks);
}

export function barCount(sections: readonly MeterSection[], endTick: number) {
  const section = sectionAt(sections, endTick, "tick");
  return section.bar + intervalCount(endTick - section.tick, section.barTicks, section.barDivisor);
}

export function tickAtBar(sections: readonly MeterSection[], bar: number) {
  const section = sectionAt(sections, bar, "bar");
  return section.tick + boundary(bar - section.bar, section);
}
