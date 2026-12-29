import type { gridWindow } from "@/lib/studio/grid";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
type RollGrid = ReturnType<typeof gridWindow>;
export function GridLines({ grid }: { grid: RollGrid }) {
  return (
    <div className="lines" aria-hidden="true">
      {grid.cells.map((cell) => (
        <i
          key={cell.column}
          style={{ left: cell.left }}
          className={cell.barBoundary ? "bar" : cell.beatBoundary ? "beat" : undefined}
        />
      ))}
    </div>
  );
}
export function Ruler({
  grid,
  meter,
  position,
  head,
  end,
  onSeek,
}: {
  grid: RollGrid;
  meter: string;
  position: number;
  head: number;
  end: number;
  onSeek: (tick: number) => void;
}) {
  const locale = useLocale();
  const start = Math.round(grid.startTick);
  return (
    <div className="ruler">
      <div className="corner mono">
        <span className="measureName">{t(locale, "metricBar")}</span>
        <span className="meter" title={t(locale, "meter")}>
          <span className="sr">{t(locale, "meter")}</span>
          {meter}
        </span>
      </div>
      <div
        className="rulerTrack"
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- 小節ラベルの頭出しと目盛りのグリッド単位の移動を1つの操作として扱う。
        role="slider"
        aria-label={t(locale, "timeRuler")}
        aria-valuemin={start}
        aria-valuemax={end}
        tabIndex={0}
        aria-valuenow={Math.max(start, Math.min(Math.round(position), end))}
        onClick={(e) => {
          const left = e.currentTarget.getBoundingClientRect().left;
          const x =
            e.target instanceof HTMLElement && e.target.tagName === "B"
              ? e.target.parentElement!.getBoundingClientRect().left - left
              : e.clientX - left;
          onSeek(Math.round(grid.startTick + Math.round(x / grid.pixels) * grid.step));
        }}
        onKeyDown={(e) => {
          if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.nativeEvent.isComposing) return;
          const value =
            e.key === "Home"
              ? start
              : e.key === "End"
                ? end
                : e.key === "ArrowLeft" || e.key === "ArrowDown"
                  ? position - grid.step
                  : e.key === "ArrowRight" || e.key === "ArrowUp"
                    ? position + grid.step
                    : null;
          if (value !== null) {
            e.preventDefault();
            onSeek(Math.max(start, Math.min(end, value)));
          }
        }}
      >
        <div className="measureLabels">
          {grid.labels.map(({ bar, left }, i) => (
            <div
              key={bar}
              className="rulerBar"
              style={{
                left,
                width: (grid.labels[i + 1]?.left ?? grid.width) - left,
                backgroundSize: grid.pixels * 16 + "px 5px",
              }}
            >
              <b>{bar + 1}</b>
            </div>
          ))}
        </div>
        {head >= 0 && head <= grid.width && (
          <i className="cursor" style={{ left: Math.min(head, grid.width - 2) }} />
        )}
      </div>
    </div>
  );
}
