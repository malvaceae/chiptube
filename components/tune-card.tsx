import Link from "next/link";
import type { TuneListItem } from "cdk-blocks";
import { WaveformThumbnail } from "@/components/waveform-thumbnail";
import { formatDurationMs } from "@/lib/format";

export function TuneCard({ tune }: { tune: TuneListItem }) {
  return (
    <article className="group flex flex-col rounded-panel border border-border bg-surface p-3.5 transition-colors hover:border-accent/60">
      <Link href={`/tunes/${tune.id}`} className="block space-y-3">
        <WaveformThumbnail waveform={tune.waveform} className="h-24 w-full" />

        <div className="space-y-1.5">
          <div className="flex items-start justify-between gap-2">
            <h3 className="line-clamp-1 text-sm font-semibold text-text group-hover:text-accent">
              {tune.title}
            </h3>
            <span className="shrink-0 rounded-control border border-border bg-canvas px-1.5 py-0.5 font-mono text-[11px] text-text-muted">
              {formatDurationMs(tune.durationMs)}
            </span>
          </div>
        </div>
      </Link>

      <Link
        href={`/users/${encodeURIComponent(tune.author.username)}`}
        className="mt-1 w-fit text-xs text-text-muted transition-colors hover:text-text"
      >
        {tune.author.displayName}
      </Link>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 font-mono text-[11px] text-text-muted">
        <div className="flex items-center gap-2.5">
          <span>{tune.bpm} BPM</span>
          <span>{tune.trackCount} TRK</span>
        </div>
        <div className="flex items-center gap-2.5">
          <span>{tune.playCount} PLAY</span>
          <span>{tune.likeCount} LIKE</span>
        </div>
      </div>

      {tune.tags.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {tune.tags.slice(0, 4).map((tag) => (
            <Link
              key={tag.slug}
              href={`/?tag=${encodeURIComponent(tag.slug)}`}
              className="rounded-control border border-border bg-elevated px-1.5 py-0.5 text-[11px] text-text-muted transition-colors hover:border-accent/50 hover:text-text"
            >
              #{tag.name}
            </Link>
          ))}
        </div>
      )}
    </article>
  );
}
