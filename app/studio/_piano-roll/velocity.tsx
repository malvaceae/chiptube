import type { StudioNote } from "@/lib/studio/project";
import type { RollGrid } from "./ruler";

export function Velocity({
  notes,
  grid,
  scrollLeft,
}: {
  notes: StudioNote[];
  grid: RollGrid;
  scrollLeft: number;
}) {
  return (
    <div className="velocity">
      <b className="mono">VEL</b>
      <div
        style={{
          width: grid.width,
          transform: "translateX(" + -scrollLeft + "px)",
          background: grid.background,
        }}
      >
        {notes
          .filter((note) => note.startTick >= grid.startTick)
          .map((note) => (
            <i
              key={note.id}
              style={{
                height: note.velocity / 1.38 + "%",
                left: (note.startTick - grid.startTick) * grid.scale,
              }}
            />
          ))}
      </div>
    </div>
  );
}
