import { getTrackColor } from "@/lib/format";
import type { PianoRollNotePreview } from "@/lib/midi";

interface TuneThumbnailProps {
  notes: PianoRollNotePreview[];
  className?: string;
  /** 0..1 の再生位置 (ミニプレイヤーで再生中のときのみ表示) */
  progressRatio?: number | null;
}

export function TuneThumbnail({
  notes,
  className = "aspect-video w-full",
  progressRatio = null,
}: TuneThumbnailProps) {
  const clampedProgress =
    progressRatio !== null && Number.isFinite(progressRatio)
      ? Math.max(0, Math.min(1, progressRatio))
      : null;

  return (
    <div
      aria-hidden="true"
      className={`relative overflow-hidden rounded-control border border-border bg-canvas ${className}`}
    >
      <svg viewBox="0 0 240 120" preserveAspectRatio="none" className="block h-full w-full">
        <line
          x1="0"
          y1="30"
          x2="240"
          y2="30"
          stroke="var(--border)"
          strokeWidth="0.7"
          opacity="0.55"
        />
        <line
          x1="0"
          y1="60"
          x2="240"
          y2="60"
          stroke="var(--border)"
          strokeWidth="0.7"
          opacity="0.55"
        />
        <line
          x1="0"
          y1="90"
          x2="240"
          y2="90"
          stroke="var(--border)"
          strokeWidth="0.7"
          opacity="0.55"
        />
        <line
          x1="60"
          y1="0"
          x2="60"
          y2="120"
          stroke="var(--border)"
          strokeWidth="0.6"
          opacity="0.35"
        />
        <line
          x1="120"
          y1="0"
          x2="120"
          y2="120"
          stroke="var(--border)"
          strokeWidth="0.6"
          opacity="0.35"
        />
        <line
          x1="180"
          y1="0"
          x2="180"
          y2="120"
          stroke="var(--border)"
          strokeWidth="0.6"
          opacity="0.35"
        />

        {notes.map((note, idx) => {
          const x = note.x * 240;
          const width = Math.max(3, note.w * 240);
          const height = note.y < 0.2 ? 3.5 : 5;
          const y = Math.max(2, Math.min(120 - height - 2, (1 - note.y) * 112 + 2));

          return (
            <rect
              key={idx}
              x={x}
              y={y}
              width={width}
              height={height}
              rx="1.2"
              fill={getTrackColor(note.c)}
              opacity={note.y < 0.2 ? 0.8 : 0.92}
            />
          );
        })}

        {clampedProgress !== null && (
          <line
            x1={clampedProgress * 240}
            y1="0"
            x2={clampedProgress * 240}
            y2="120"
            stroke="var(--accent)"
            strokeWidth="2"
          />
        )}
      </svg>

      {clampedProgress !== null && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-border/60">
          <div
            className="h-full bg-accent"
            style={{ width: `${Math.round(clampedProgress * 1000) / 10}%` }}
          />
        </div>
      )}
    </div>
  );
}
