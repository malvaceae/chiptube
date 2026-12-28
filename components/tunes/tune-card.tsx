"use client";

import { useState } from "react";
import Link from "next/link";
import type { TuneListItem } from "cdk-blocks";
import { PlayButton } from "@/components/playback/controls";
import { useMiniPlayer } from "@/components/playback/mini-player";
import { usePlaybackStatus } from "@/components/playback/provider";
import { useLocale } from "@/components/shell/preferences";
import { Avatar } from "@/components/ui/avatar";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { formatCount, formatDurationMs } from "@/lib/format";
import { t } from "@/lib/i18n";
import { feedHref, toggleTag, type TuneFilters } from "@/lib/tune-search";
import { PublishedDate } from "./published-date";
import { TuneThumbnail } from "./thumbnail";

export function TuneCard({
  tune,
  filters = { query: "", tags: [] },
  compact = false,
}: {
  tune: TuneListItem;
  filters?: TuneFilters;
  compact?: boolean;
}) {
  const locale = useLocale();
  const { currentTune, player, playTune } = useMiniPlayer();
  const current = currentTune?.id === tune.id;
  const status = usePlaybackStatus(player, current);
  const progress =
    current && status.durationSeconds > 0 ? status.currentTime / status.durationSeconds : null;
  const [open, setOpen] = useState(false);
  const detail = `/tunes/${tune.id}`;
  const profile = `/users/${encodeURIComponent(tune.author.username)}`;
  const tag = tune.tags[0];
  const close = () => setOpen(false);
  return (
    <article className={`tune-card ${compact ? "tune-compact" : ""}`}>
      <div className="tune-cover" data-current={current}>
        <Link href={detail} aria-label={tune.title}>
          <TuneThumbnail notes={tune.thumbnail} progressRatio={progress} />
          <span className="tune-duration">{formatDurationMs(tune.durationMs)}</span>
        </Link>
        {!compact && (
          <PlayButton
            locale={locale}
            mode="preview"
            subject={tune.title}
            status={status}
            className="preview-button"
            onClick={() => void playTune(tune)}
          />
        )}
      </div>
      <div className="tune-caption">
        {!compact && (
          <Link href={profile} aria-label={tune.author.displayName} className="mt-[3px] shrink-0">
            <Avatar username={tune.author.username} />
          </Link>
        )}
        <div className="min-w-0 flex-1">
          <Link href={detail} className="tune-name">
            {tune.title}
          </Link>
          <div className="tune-credit">
            <Link href={profile}>{tune.author.displayName}</Link>
            {!compact && tag && (
              <>
                <span aria-hidden="true">·</span>
                <Link
                  href={feedHref({ ...filters, tags: toggleTag(filters.tags, tag.slug) })}
                  className="font-mono text-xs"
                  data-selected={filters.tags.includes(tag.slug)}
                >
                  #{tag.name}
                </Link>
              </>
            )}
          </div>
          <div className="tune-facts">
            <Icon name="play" size={11} />
            <span className="sr-only">{formatCount(tune.playCount, locale, "play")}</span>
            <span aria-hidden="true">{tune.playCount.toLocaleString(locale)}</span>
            <span aria-hidden="true">·</span>
            <span>{tune.bpm} BPM</span>
            {!compact && (
              <>
                <span aria-hidden="true">·</span>
                <PublishedDate date={tune.publishedAt ?? tune.createdAt} locale={locale} />
              </>
            )}
          </div>
        </div>
        {!compact && (
          <button
            type="button"
            className="tune-more"
            aria-label={`${t(locale, "tuneActions")} ${tune.title}`}
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            <Icon name="dot" />
          </button>
        )}
      </div>
      {open && (
        <Dialog title={tune.title} closeLabel={t(locale, "close")} onDismiss={close}>
          <div className="action-list">
            <Link href={detail} onClick={close}>
              <Icon name="play" />
              {t(locale, "openTune")}
            </Link>
            <Link href={`/studio?tune=${encodeURIComponent(tune.id)}`} onClick={close}>
              <Icon name="studio" />
              {t(locale, "openInStudio")}
            </Link>
            <Link href={profile} onClick={close}>
              <Icon name="user" />
              {tune.author.displayName}
            </Link>
          </div>
          {tune.tags.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {tune.tags.map((item) => (
                <Link
                  key={item.slug}
                  href={feedHref({ ...filters, tags: toggleTag(filters.tags, item.slug) })}
                  className="text-accent hover:underline"
                  onClick={close}
                >
                  #{item.name}
                </Link>
              ))}
            </div>
          )}
        </Dialog>
      )}
    </article>
  );
}
