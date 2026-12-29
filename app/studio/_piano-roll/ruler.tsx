import { moveRuler, type gridWindow } from "@/lib/studio/grid";
import type { StudioProject } from "@/lib/studio/project";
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
  project,
  meter,
  position,
  head,
  end,
  onSeek,
}: {
  grid: RollGrid;
  project: StudioProject;
  meter: string;
  position: number;
  head: number;
  end: number;
  onSeek: (tick: number) => void;
}) {
  const locale = useLocale();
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
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- 小節の頭出しと拍・小節単位の移動を1つの目盛りで扱う。
        role="slider"
        aria-label={t(locale, "timeRuler")}
        aria-valuemin={0}
        aria-valuemax={end}
        tabIndex={0}
        aria-valuenow={Math.max(0, Math.min(Math.round(position), end))}
        onClick={(e) => {
          const left = e.currentTarget.getBoundingClientRect().left;
          const x =
            e.target instanceof HTMLElement && e.target.tagName === "B"
              ? e.target.parentElement!.getBoundingClientRect().left - left
              : e.clientX - left;
          onSeek(Math.round(grid.startTick + x / grid.scale));
        }}
        onKeyDown={(e) => {
          if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.nativeEvent.isComposing) return;
          let tick;
          switch (e.key) {
            case "Home":
              tick = 0;
              break;
            case "End":
              tick = end;
              break;
            case "ArrowLeft":
            case "ArrowDown":
            case "PageDown":
              tick = moveRuler(project, position, -1, e.key === "PageDown");
              break;
            case "ArrowRight":
            case "ArrowUp":
            case "PageUp":
              tick = moveRuler(project, position, 1, e.key === "PageUp");
              break;
            default:
              return;
          }
          e.preventDefault();
          onSeek(tick);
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
