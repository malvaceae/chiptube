import type { StudioProject } from "./project";
import { getStepTicks, getTotalTicks } from "./project";
import { sectionAt, tickAtBar } from "./meter";

// 極端に長い曲でもブラウザのスクロール可能な幅を超えないよう、長さを分割する。
const PAGE_STEPS = 8192;
export function gridWindow(
  project: StudioProject,
  page: number,
  scrollLeft: number,
  width: number,
) {
  const step = getStepTicks(project.ppq, project.gridDivision);
  const pixels = project.gridDivision === 16 ? 26 : project.gridDivision === 8 ? 36 : 52;
  const total = Math.max(1, Math.ceil(getTotalTicks(project) / step));
  const pages = Math.ceil(total / PAGE_STEPS);
  const pageIndex = Math.max(0, Math.min(pages - 1, page));
  const first = pageIndex * PAGE_STEPS;
  const count = Math.min(PAGE_STEPS, total - first);
  const offset = Math.min(
    Math.max(0, count - Math.ceil(width / pixels)),
    Math.floor(scrollLeft / pixels),
  );
  const from = first + Math.max(0, offset - 3);
  const to = first + Math.min(count, offset + Math.ceil(width / pixels) + 4);
  const sections = project.source?.meters ?? [
    {
      tick: 0,
      bar: 0,
      ticksPerBeat: (project.ppq * 4) / project.beatUnit,
      ticksPerBar: (project.ppq * 4 * project.beatsPerBar) / project.beatUnit,
    },
  ];
  const cells = Array.from({ length: to - from }, (_, index) => {
    const column = index + from;
    const tick = Math.round(column * step);
    const section = sectionAt(sections, tick, "tick");
    const within = tick - section.tick;
    const bar = section.bar + Math.floor(within / section.ticksPerBar);
    return {
      column,
      tick,
      left: (column - first) * pixels,
      barBoundary: tickAtBar(sections, bar) === tick,
      beatBoundary:
        Math.abs(within - Math.round(within / section.ticksPerBeat) * section.ticksPerBeat) < 0.5,
    };
  });
  const labels: { bar: number; left: number }[] = [];
  const scale = pixels / step;
  const startTick = first * step;
  // 1マスより短い小節を大量に含む場合も、画面の解像度を超えるラベルは作らない。
  for (const cell of cells) {
    const section = sectionAt(sections, cell.tick, "tick");
    const bar = section.bar + Math.floor((cell.tick - section.tick) / section.ticksPerBar);
    if (labels.at(-1)?.bar === bar) continue;
    const left = (tickAtBar(sections, bar) - startTick) * scale;
    if (left < 0 || left - (labels.at(-1)?.left ?? -Infinity) < pixels) continue;
    labels.push({ bar, left });
  }
  return {
    cells,
    labels,
    step,
    pixels,
    pages,
    pageIndex,
    scale,
    startTick,
    firstTick: from * step,
    lastTick: to * step,
    width: count * pixels,
  };
}
