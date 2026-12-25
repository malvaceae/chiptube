import type { WaveformBar } from "@/lib/midi";
import { getTrackColor } from "@/lib/format";

export function WaveformThumbnail({
  waveform,
  className = "h-24 w-full",
}: {
  waveform: WaveformBar[];
  className?: string;
}) {
  const bars =
    waveform.length > 0
      ? waveform
      : Array.from({ length: 32 }, (_, i) => ({ level: 0.12, colorIndex: i % 8 }));

  return (
    <div
      aria-hidden="true"
      className={`relative flex items-center gap-[2px] overflow-hidden rounded-control border border-border bg-canvas px-3 py-2 ${className}`}
    >
      <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-border/60" />
      {bars.map((bar, idx) => {
        const heightPct = Math.max(8, Math.round(bar.level * 100));
        return (
          <div key={idx} className="relative flex h-full flex-1 items-center justify-center">
            <span
              className="block w-full rounded-[1px]"
              style={{
                height: `${heightPct}%`,
                backgroundColor: getTrackColor(bar.colorIndex),
                opacity: bar.level > 0 ? 0.9 : 0.2,
              }}
            />
          </div>
        );
      })}
    </div>
  );
}
