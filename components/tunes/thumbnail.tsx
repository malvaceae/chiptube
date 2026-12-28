import { memo } from "react";
import { getTrackColor } from "@/components/ui/track-color";
import type { PianoRollNotePreview } from "@/lib/midi";

const keyWidth = 320 / 38;
const keys = Array.from({ length: 38 }, (_, i) => i);
const black = keys.filter((i) => i < keys.length - 1 && ![1, 4].includes(i % 7));

const keyboard = (
  <g transform="translate(0 166)" stroke="var(--black-key)" strokeWidth=".55">
    {keys.map((i) => (
      <rect key={i} x={keyWidth * i} width={keyWidth} height={14} rx={1} fill="var(--white-key)" />
    ))}
    {black.map((i) => (
      <rect
        key={i}
        x={keyWidth * (i + 0.7)}
        width={keyWidth * 0.6}
        height={8.7}
        rx={0.7}
        fill="var(--black-key)"
      />
    ))}
  </g>
);

const grid = (
  <g stroke="var(--text-muted)">
    {Array.from({ length: 21 }, (_, i) => (
      <path key={i} d={`M${i * 16} 0V166`} opacity={i % 4 ? 0.07 : 0.17} />
    ))}
    {Array.from({ length: 14 }, (_, i) => (
      <path key={i} d={`M0 ${i * 12}H320`} opacity=".07" />
    ))}
  </g>
);

const RollArt = memo(function RollArt({ notes }: { notes: PianoRollNotePreview[] }) {
  return (
    <svg viewBox="0 0 320 180" className="block h-full w-full" preserveAspectRatio="none">
      <rect width={320} height={180} fill="var(--canvas)" />
      <rect width={320} height={180} fill={getTrackColor(notes[0]?.c ?? 0)} opacity=".067" />
      {grid}
      {notes.map(({ x, y, w, c }, index) => (
        <rect
          key={index}
          x={x * 320}
          y={14 + (1 - y) * 128}
          width={Math.max(3, w * 320 - 0.6)}
          height={4.2}
          rx={0.95}
          fill={getTrackColor(c)}
          opacity={y < 0.2 ? 0.8 : 1}
        />
      ))}
      {keyboard}
    </svg>
  );
});

export function TuneThumbnail({
  notes,
  className = "aspect-video w-full",
  progressRatio,
}: {
  notes: PianoRollNotePreview[];
  className?: string;
  progressRatio?: number | null;
}) {
  return (
    <div aria-hidden="true" className={`relative overflow-hidden rounded-panel ${className}`}>
      <RollArt notes={notes} />
      {progressRatio != null && Number.isFinite(progressRatio) && (
        <div
          className="absolute bottom-0 h-[3px] bg-accent"
          style={{ width: `${Math.max(0, Math.min(1, progressRatio)) * 100}%` }}
        />
      )}
    </div>
  );
}
