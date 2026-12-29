import { memo } from "react";
import { getTrackColor } from "@/components/ui/track-color";
import type { PianoRollNotePreview } from "@/lib/midi";

const grid = (
  <>
    {Array.from({ length: 21 }, (_, x) => (
      <path key={x} d={"M" + x * 16 + " 0V169"} stroke="#bfcae9" opacity={x % 4 ? 0.045 : 0.12} />
    ))}
    {Array.from({ length: 14 }, (_, y) => (
      <path key={y} d={"M0 " + y * 12 + "H320"} stroke="#a6beda" opacity=".05" />
    ))}
  </>
);
const unit = 320 / 38;
const keyboard = (
  <g transform="translate(0 166)" stroke="#101420" strokeWidth=".55">
    {Array.from({ length: 38 }, (_, i) => (
      <rect
        key={i}
        x={(i * unit).toFixed(2)}
        width={unit.toFixed(2)}
        height="14"
        rx="1"
        fill="#dfe5f1"
      />
    ))}
    {Array.from(
      { length: 37 },
      (_, i) =>
        ![1, 4].includes(i % 7) && (
          <rect
            key={i}
            x={((i + 0.7) * unit).toFixed(2)}
            width={(unit * 0.6).toFixed(2)}
            height="8.7"
            rx=".7"
            fill="#131722"
          />
        ),
    )}
  </g>
);
export const Thumbnail = memo(function Thumbnail({ notes }: { notes: PianoRollNotePreview[] }) {
  return (
    <svg
      className="rollArt"
      viewBox="0 0 320 180"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <rect width="320" height="180" fill="#0c0f19" />
      <rect width="320" height="180" fill={getTrackColor(notes[0]?.c ?? 0)} opacity=".067" />
      {grid}
      {notes.map(({ x, y, w, c }, i) => (
        <rect
          key={i}
          x={Math.round(x * 320)}
          y={Math.round(142 - y * 128)}
          width={Math.max(3, Math.round(w * 320) - 1)}
          height="4"
          rx=".95"
          fill={getTrackColor(c)}
          opacity={y < 0.2 ? 0.82 : 1}
        />
      ))}
      {keyboard}
    </svg>
  );
});
