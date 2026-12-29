import type { StudioNote } from "@/lib/studio/project";
import type { gridWindow } from "@/lib/studio/grid";
import { GridLines } from "./ruler";
export function Velocity({
  notes,
  left,
  grid,
}: {
  notes: StudioNote[];
  left: number;
  grid: ReturnType<typeof gridWindow>;
}) {
  return (
    <div className="velocity" aria-hidden="true">
      <b className="mono">VEL</b>
      <div style={{ width: grid.width, transform: "translateX(" + -left + "px)" }}>
        <GridLines grid={grid} />
        {notes.map((n) => (
          <i
            key={n.id}
            style={{
              height: n.velocity / 1.38 + "%",
              left: (n.startTick - grid.startTick) * grid.scale,
            }}
          />
        ))}
      </div>
    </div>
  );
}
