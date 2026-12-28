import { getTrackColor } from "@/components/ui/track-color";
import type { PianoRollNotePreview } from "@/lib/midi";

interface TuneThumbnailProps {
  notes: PianoRollNotePreview[];
  className?: string;
  /** 0..1 の再生位置 (ミニプレイヤーで再生中のときのみ表示) */
  progressRatio?: number | null;
}

// 4オクターブ分の黒鍵位置 (サムネイル下端の控えめな鍵盤シルエット用)
const MINI_BLACK_KEY_OFFSETS = [0.68, 1.68, 3.68, 4.68, 5.68];
const MINI_OCTAVES = 4;
const MINI_WHITE_W = 240 / (MINI_OCTAVES * 7);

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
      className={`relative overflow-hidden rounded-panel border border-border bg-canvas ${className}`}
    >
      <svg viewBox="0 0 240 120" preserveAspectRatio="none" className="block h-full w-full">
        <line
          x1="0"
          y1="27"
          x2="240"
          y2="27"
          stroke="var(--border)"
          strokeWidth="0.7"
          opacity="0.5"
        />
        <line
          x1="0"
          y1="54"
          x2="240"
          y2="54"
          stroke="var(--border)"
          strokeWidth="0.7"
          opacity="0.5"
        />
        <line
          x1="0"
          y1="81"
          x2="240"
          y2="81"
          stroke="var(--border)"
          strokeWidth="0.7"
          opacity="0.5"
        />
        <line
          x1="60"
          y1="0"
          x2="60"
          y2="108"
          stroke="var(--border)"
          strokeWidth="0.6"
          opacity="0.35"
        />
        <line
          x1="120"
          y1="0"
          x2="120"
          y2="108"
          stroke="var(--border)"
          strokeWidth="0.6"
          opacity="0.35"
        />
        <line
          x1="180"
          y1="0"
          x2="180"
          y2="108"
          stroke="var(--border)"
          strokeWidth="0.6"
          opacity="0.35"
        />

        {notes.map((note, idx) => {
          const x = note.x * 240;
          const width = Math.max(3, note.w * 240);
          const height = note.y < 0.2 ? 3.5 : 4.8;
          const y = Math.max(3, Math.min(105 - height, (1 - note.y) * 98 + 3));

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

        {/* 下端の極薄キーボードシルエット (ChipTube らしさのアクセント) */}
        <g opacity="0.32">
          <rect x="0" y="109" width="240" height="11" fill="var(--text)" />
          {Array.from({ length: MINI_OCTAVES * 7 }, (_, i) => (
            <line
              key={`w-${i}`}
              x1={i * MINI_WHITE_W}
              y1="109"
              x2={i * MINI_WHITE_W}
              y2="120"
              stroke="var(--canvas)"
              strokeWidth="0.6"
            />
          ))}
          {Array.from({ length: MINI_OCTAVES }, (_, oct) =>
            MINI_BLACK_KEY_OFFSETS.map((offset, kIdx) => (
              <rect
                key={`b-${oct}-${kIdx}`}
                x={(oct * 7 + offset) * MINI_WHITE_W}
                y="109"
                width={MINI_WHITE_W * 0.64}
                height="6.5"
                fill="var(--canvas)"
              />
            )),
          )}
        </g>

        {clampedProgress !== null && (
          <line
            x1={clampedProgress * 240}
            y1="0"
            x2={clampedProgress * 240}
            y2="109"
            stroke="var(--accent)"
            strokeWidth="2"
          />
        )}
      </svg>

      {clampedProgress !== null && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[2.5px] bg-border/60">
          <div
            className="h-full bg-accent"
            style={{ width: `${Math.round(clampedProgress * 1000) / 10}%` }}
          />
        </div>
      )}
    </div>
  );
}
