"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { TuneListItem } from "cdk-blocks";
import { PlayButton } from "@/components/playback/controls";
import { useMiniPlayer } from "@/hooks/use-mini-player";
import { usePlaybackStatus } from "@/hooks/use-playback";
import { useLocale } from "@/hooks/use-preferences";
import { useCurrentUser } from "@/hooks/use-current-user";
import { Avatar } from "@/components/ui/avatar";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { formatCount, formatDurationMs } from "@/lib/format";
import { t } from "@/lib/i18n";
import { feedHref, toggleTag, type TuneFilters } from "@/lib/tune-search";
import { PublishedDate } from "./published-date";
import { LikeButton } from "./like-button";
import { Thumbnail } from "./thumbnail";

export function TuneCard({
  tune,
  filters,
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
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const { user } = useCurrentUser();
  const detail = "/tunes/" + tune.id;
  const profile = "/users/" + encodeURIComponent(tune.author.username);
  const tag = tune.tags[0];
  const { playing, starting, durationSeconds, currentTime } = status;
  const progress = durationSeconds ? Math.min(100, (100 * currentTime) / durationSeconds) : 0;
  function select(slug: string) {
    setOpen(false);
    const search = filters ?? { query: "", tags: [] };
    router.push(feedHref({ ...search, tags: toggleTag(search.tags, slug) }));
  }
  return (
    <article className={compact ? "song compact" : "song"}>
      <div className={playing || starting ? "cover live" : "cover"}>
        <Link
          className="artLink"
          aria-label={t(locale, "openTune") + " " + tune.title}
          href={detail}
        >
          <Thumbnail notes={tune.thumbnail} />
          <span className="duration">{formatDurationMs(tune.durationMs)}</span>
        </Link>
        {!compact && (
          <PlayButton
            className="ib coverPlay"
            preview
            subject={tune.title}
            status={status}
            size={17}
            onClick={() => void playTune(tune)}
          />
        )}
        {playing && <div className="smallProgress" style={{ width: progress + "%" }} />}
      </div>
      <div className="songInfo">
        {!compact && (
          <Link className="avatarBtn" href={profile} aria-label={tune.author.displayName}>
            <Avatar username={tune.author.username} />
          </Link>
        )}
        <div className="grow">
          <Link className="name" href={detail}>
            {tune.title}
          </Link>
          <div className="credit">
            <Link className="artist" href={profile}>
              {tune.author.displayName}
            </Link>
            {!compact && tag && (
              <>
                <span className="sep">·</span>
                <button
                  className="tagIn"
                  type="button"
                  aria-pressed={filters?.tags.includes(tag.slug)}
                  onClick={() => select(tag.slug)}
                >
                  #{tag.name}
                </button>
              </>
            )}
          </div>
          <div className="facts">
            <Icon name="play" size={11} />
            <span className="sr">{formatCount(tune.playCount, locale, "play")}</span>
            <bdi aria-hidden="true">{tune.playCount.toLocaleString(locale)}</bdi>
            <span>·</span>
            {tune.bpm} BPM
            {!compact && (
              <>
                <span>·</span>
                <PublishedDate date={tune.publishedAt ?? tune.createdAt} locale={locale} />
              </>
            )}
          </div>
        </div>
        {!compact && (
          <button
            type="button"
            className="ib more"
            aria-label={t(locale, "tuneActions") + " " + tune.title}
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            <Icon name="dot" />
          </button>
        )}
      </div>
      {open && (
        <Dialog title={tune.title} onDismiss={() => setOpen(false)}>
          <div className="menu">
            <Link className="row" href={detail} onClick={() => setOpen(false)}>
              <Icon name="play" />
              {t(locale, "tunePage")}
              <Icon name="next" size={15} />
            </Link>
            <LikeButton id={tune.id} key={user?.id} onDismiss={() => setOpen(false)} />
            <Link className="row" href={profile} onClick={() => setOpen(false)}>
              <Icon name="person" />
              {t(locale, "authorPage")}
              <Icon name="next" size={15} />
            </Link>
          </div>
        </Dialog>
      )}
    </article>
  );
}
