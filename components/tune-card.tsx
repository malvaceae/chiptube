"use client";

import Link from "next/link";
import type { TuneListItem } from "cdk-blocks";
import { useMiniPlayer } from "@/components/mini-player";
import { TuneThumbnail } from "@/components/tune-thumbnail";
import { useLocale } from "@/components/use-preferences";
import { formatDurationMs, formatRelativeDate } from "@/lib/format";
import { t } from "@/lib/i18n";

export function TuneCard({ tune }: { tune: TuneListItem }) {
  const locale = useLocale();
  const { currentTune, status, loadingTuneId, playTune } = useMiniPlayer();
  const isCurrent = currentTune?.id === tune.id;
  const isPlaying = isCurrent && status.playing;
  const isLoading = loadingTuneId === tune.id;
  const progressRatio =
    isCurrent && status.durationSeconds > 0 ? status.currentTime / status.durationSeconds : null;

  return (
    <article
      className={`group flex flex-col rounded-panel border bg-surface p-3 transition-colors ${
        isCurrent ? "border-accent" : "border-border hover:border-accent/60"
      }`}
    >
      <div className="relative">
        <Link href={`/tunes/${tune.id}`} className="block">
          <TuneThumbnail
            notes={tune.thumbnail}
            progressRatio={progressRatio}
            className="aspect-video w-full"
          />
        </Link>

        <button
          type="button"
          disabled={isLoading}
          onClick={() => void playTune(tune)}
          aria-label={
            isPlaying ? `${t(locale, "pause")} ${tune.title}` : `${t(locale, "play")} ${tune.title}`
          }
          className={`absolute bottom-2 left-2 inline-flex size-8 cursor-pointer items-center justify-center rounded-control border text-xs font-bold transition-colors disabled:opacity-50 ${
            isCurrent
              ? "border-accent bg-accent text-accent-foreground"
              : "border-border bg-surface/90 text-text hover:border-accent hover:bg-accent hover:text-accent-foreground"
          }`}
        >
          {isLoading ? "…" : isPlaying ? "❚❚" : "▶"}
        </button>

        <span className="pointer-events-none absolute right-2 bottom-2 rounded-control border border-border bg-canvas/90 px-1.5 py-0.5 font-mono text-[10px] text-text">
          {formatDurationMs(tune.durationMs)}
        </span>
      </div>

      <div className="mt-2.5 flex flex-col gap-1">
        <Link
          href={`/tunes/${tune.id}`}
          className={`line-clamp-1 text-sm font-semibold transition-colors ${
            isCurrent ? "text-accent" : "text-text group-hover:text-accent"
          }`}
        >
          {tune.title}
        </Link>

        <div className="flex items-center justify-between gap-2 text-xs text-text-muted">
          <Link
            href={`/users/${encodeURIComponent(tune.author.username)}`}
            className="truncate transition-colors hover:text-text"
          >
            {tune.author.displayName}
          </Link>
          <span className="shrink-0 font-mono text-[11px]">{tune.bpm} BPM</span>
        </div>

        <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-text-muted">
          <span>
            {tune.playCount} PLAY · {formatRelativeDate(tune.publishedAt ?? tune.createdAt)}
          </span>
          <span>{tune.likeCount} LIKE</span>
        </div>

        {tune.tags.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {tune.tags.slice(0, 3).map((tag) => (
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
      </div>
    </article>
  );
}
