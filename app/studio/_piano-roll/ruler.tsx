import { useLocale } from "@/hooks/use-preferences";
import { formatPosition } from "@/lib/format";
import { t } from "@/lib/i18n";
import { getTotalTicks, quantizeTick, type StudioProject } from "@/lib/studio/project";
import { intervalCount } from "@/lib/studio/meter";
import { gridWindow, measureAt, moveRuler } from "@/lib/studio/grid";

export type RollGrid = ReturnType<typeof gridWindow> & { background?: string };

export function columnAt(grid: RollGrid, tick: number) {
  return intervalCount(Math.max(0, Math.round(tick - grid.startTick)) + 1, grid.step) - 1;
}

export function moveByCells(tick: number, step: number, cells: number) {
  // 端数のあるPPQでも移動元と移動先の境界を個別に丸め、原本のグリッドからのずれを保つ。
  const next = tick + cells * step;
  return next <= 0 ? 0 : quantizeTick(next, step) + (tick - quantizeTick(tick, step));
}

export function rollGrid(
  project: StudioProject,
  page: number | { tick: number },
  viewport: { left: number; width: number; unit: number },
  zoom: number,
): RollGrid {
  const grid = gridWindow(project, page, viewport.left, viewport.width, viewport.unit, zoom);
  if (!project.source && grid.pages === 1) return grid;

  // 曲の途中で拍子が変わる場合や長い曲を分割した場合は、表示範囲の実際の拍・小節位置に線を引く。
  const lines = new Map<number, string>();
  for (const cell of grid.cells) {
    const x = (cell.tick - grid.startTick) * grid.scale;
    if (cell.beatBoundary) lines.set(x, "--bd");
    if (cell.barBoundary) lines.set(x, "--line");
  }
  for (const { bar, left } of grid.labels) {
    const measure = measureAt(project, Math.round(grid.startTick + left / grid.scale));
    if (measure.bar !== bar) continue;
    lines.set(left, "--line");
    for (let i = 1; i < measure.beats; i++) {
      const tick = measure.tickAtBeat(i);
      if (tick < grid.firstTick || tick >= grid.lastTick) continue;
      const x = (tick - grid.startTick) * grid.scale;
      if (!lines.has(x)) lines.set(x, "--bd");
    }
  }
  const stops = [...lines]
    .sort(([a], [b]) => a - b)
    .map(
      ([x, color]) => `transparent ${x}px, var(${color}) ${x}px ${x + 1}px, transparent ${x + 1}px`,
    );
  const spacing = (grid.pixels * project.gridDivision) / 16;
  const fine = `repeating-linear-gradient(90deg,color-mix(in srgb,var(--bd) 53%,transparent) 0 1px,transparent 1px ${spacing}px)`;
  return {
    ...grid,
    background: stops.length ? `linear-gradient(90deg,${stops.join(",")}),${fine}` : fine,
  };
}

export function Ruler({
  project,
  grid,
  playhead,
  tick,
  seconds,
  onSeek,
}: {
  project: StudioProject;
  grid: RollGrid;
  playhead: number | null;
  tick: number;
  seconds: number;
  onSeek: (tick: number, reveal?: boolean) => void;
}) {
  const locale = useLocale();
  const total = getTotalTicks(project);
  const position = measureAt(project, tick);
  const value = [
    position.bar + 1,
    t(locale, "metricBar"),
    position.beat + 1,
    t(locale, "metricBeat"),
    formatPosition(seconds),
  ].join(" ");
  return (
    <div className="ruler">
      <div className="corner mono">
        <span className="measureName">{t(locale, "metricBar")}</span>
        <span className="meter" title={t(locale, "studioMeter")}>
          <span className="sr">{t(locale, "studioMeter")}</span>
          {position.meter}
        </span>
      </div>
      <div
        className="rulerTrack"
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- 小節名の選択と目盛り上の位置指定を1つのスライダーで扱う。
        role="slider"
        tabIndex={0}
        aria-label={t(locale, "timeRuler")}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={Math.min(total, Math.round(tick))}
        aria-valuetext={value}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            event.shiftKey
          )
            return;
          let next: number;
          switch (event.key) {
            case "ArrowLeft":
            case "ArrowDown":
              next = moveRuler(project, tick, -1, false);
              break;
            case "ArrowRight":
            case "ArrowUp":
              next = moveRuler(project, tick, 1, false);
              break;
            case "PageDown":
              next = moveRuler(project, tick, -1, true);
              break;
            case "PageUp":
              next = moveRuler(project, tick, 1, true);
              break;
            case "Home":
              next = 0;
              break;
            case "End":
              next = total;
              break;
            default:
              return;
          }
          event.preventDefault();
          onSeek(next);
        }}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const bar = (event.target as Element).closest(".rulerBar b")?.parentElement?.dataset.bar;
          onSeek(
            bar
              ? position.tickAtBar(Number(bar) - 1)
              : grid.startTick + (event.clientX - rect.left) / grid.scale,
            false,
          );
        }}
      >
        <div className="measureLabels">
          {grid.labels.map(({ bar, left }) => {
            const length = (position.tickAtBar(bar + 1) - position.tickAtBar(bar)) * grid.scale;
            return (
              <span
                key={bar}
                className="rulerBar mono"
                data-bar={bar + 1}
                style={{
                  left,
                  width: Math.min(length, grid.width - left),
                  backgroundImage: grid.background
                    ? `repeating-linear-gradient(90deg,var(--track) 0 1px, transparent 1px ${(grid.pixels * project.gridDivision) / 16}px)`
                    : undefined,
                }}
              >
                <b>{bar + 1}</b>
              </span>
            );
          })}
        </div>
        {playhead !== null && <i className="cursor" style={{ left: playhead }} />}
      </div>
    </div>
  );
}
