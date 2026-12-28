"use client";

import Link from "next/link";
import type { TuneListItem } from "cdk-blocks";
import { useMiniPlayer } from "@/components/mini-player";
import { usePlaybackStatus } from "@/components/playback-provider";
import { TuneThumbnail } from "@/components/tune-thumbnail";
import { useLocale } from "@/components/use-preferences";
import { formatDurationMs, formatRelativeDate } from "@/lib/format";
import { t } from "@/lib/i18n";
import { feedHref, toggleTag, type TuneFilters } from "@/lib/tune-search";

export function TuneCard({
  tune,
  filters = { query: "", tags: [] },
}: {
  tune: TuneListItem;
  filters?: TuneFilters;
}) {
  const locale = useLocale();
  const { currentTune, player, playTune } = useMiniPlayer();
  const isCurrent = currentTune?.id === tune.id;
  const status = usePlaybackStatus(player, isCurrent);
  const action = status.starting ? "cancel" : status.playing ? "pause" : "play";
  const progressRatio =
    isCurrent && status.durationSeconds > 0 ? status.currentTime / status.durationSeconds : null;

  return (
    <article className="group flex flex-col">
      <div className="relative">
        <Link href={`/tunes/${tune.id}`} aria-label={tune.title} className="block rounded-panel">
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
          onClick={() => void playTune(tune)}
          aria-label={`${t(locale, action)} ${tune.title}`}
          title={t(locale, action)}
          className={`absolute bottom-3.5 left-2 inline-flex size-8 cursor-pointer items-center justify-center rounded-control border text-xs font-bold transition-colors ${
            isCurrent
              ? "border-accent bg-accent text-on-color"
              : "border-border bg-surface/90 text-text hover:border-accent hover:bg-accent hover:text-on-color"
          }`}
        >
          {status.starting ? "■" : status.playing ? "❚❚" : "▶"}
        </button>

        <span className="pointer-events-none absolute right-2 bottom-3.5 rounded-control bg-black/80 px-1.5 py-0.5 font-mono text-xs text-white">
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

        <div className="flex flex-wrap items-center gap-x-1.5 font-mono text-xs text-text-muted">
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
                href={feedHref({ ...filters, tags: toggleTag(filters.tags, tag.slug) })}
                className={`rounded-control bg-surface px-1.5 py-0.5 text-xs transition-colors hover:text-accent ${
                  filters.tags.includes(tag.slug) ? "text-accent" : "text-text-muted"
                }`}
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
