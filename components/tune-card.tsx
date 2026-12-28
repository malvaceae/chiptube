"use client";

import Link from "next/link";
import type { TuneListItem } from "cdk-blocks";
import { useMiniPlayer } from "@/components/mini-player";
import { usePlaybackStatus } from "@/components/playback-provider";
import { TuneThumbnail } from "@/components/tune-thumbnail";
import { useLocale } from "@/components/use-preferences";
import { formatDurationMs, formatRelativeDate } from "@/lib/format";
import { t } from "@/lib/i18n";

export function TuneCard({ tune }: { tune: TuneListItem }) {
  const locale = useLocale();
  const { currentTune, player, playTune } = useMiniPlayer();
  const isCurrent = currentTune?.id === tune.id;
  const status = usePlaybackStatus(player, isCurrent);
  const isPlaying = status.playing;
  const isLoading = status.starting;
  const progressRatio =
    isCurrent && status.durationSeconds > 0 ? status.currentTime / status.durationSeconds : null;

  return (
    <article className="group flex flex-col">
      <div className="relative">
        <Link href={`/tunes/${tune.id}`} className="block">
          <TuneThumbnail
            notes={tune.thumbnail}
            progressRatio={progressRatio}
            className={`aspect-video w-full transition-colors ${
              isCurrent ? "border-accent ring-1 ring-accent" : "group-hover:border-accent/60"
            }`}
          />
        </Link>

        <button
          type="button"
          disabled={isLoading}
          onClick={() => void playTune(tune)}
          aria-label={
            isPlaying ? `${t(locale, "pause")} ${tune.title}` : `${t(locale, "play")} ${tune.title}`
          }
          className={`absolute bottom-3.5 left-2 inline-flex size-8 cursor-pointer items-center justify-center rounded-control border text-xs font-bold transition-colors disabled:opacity-50 ${
            isCurrent
              ? "border-accent bg-accent text-accent-foreground"
              : "border-border bg-surface/90 text-text hover:border-accent hover:bg-accent hover:text-accent-foreground"
          }`}
        >
          {isLoading ? "…" : isPlaying ? "❚❚" : "▶"}
        </button>

        <span className="pointer-events-none absolute right-2 bottom-3.5 rounded-[3px] bg-black/80 px-1.5 py-0.5 font-mono text-[10px] text-white">
          {formatDurationMs(tune.durationMs)}
        </span>
      </div>

      <div className="mt-2.5 flex flex-col gap-0.5 px-0.5">
        <Link
          href={`/tunes/${tune.id}`}
          className={`line-clamp-2 text-sm leading-snug font-semibold transition-colors ${
            isCurrent ? "text-accent" : "text-text group-hover:text-accent"
          }`}
        >
          {tune.title}
        </Link>

        <Link
          href={`/users/${encodeURIComponent(tune.author.username)}`}
          className="mt-0.5 w-fit text-xs text-text-muted transition-colors hover:text-text"
        >
          {tune.author.displayName}
        </Link>

        <div className="flex flex-wrap items-center gap-x-1.5 font-mono text-[11px] text-text-muted">
          <span>
            {tune.playCount} {t(locale, "playsUnit")}
          </span>
          <span aria-hidden="true">·</span>
          <span>{tune.bpm} BPM</span>
          <span aria-hidden="true">·</span>
          <span>{formatRelativeDate(tune.publishedAt ?? tune.createdAt)}</span>
        </div>

        {tune.tags.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {tune.tags.slice(0, 3).map((tag) => (
              <Link
                key={tag.slug}
                href={`/?tag=${encodeURIComponent(tag.slug)}`}
                className="rounded-control bg-surface px-1.5 py-0.5 text-[11px] text-text-muted transition-colors hover:text-accent"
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
