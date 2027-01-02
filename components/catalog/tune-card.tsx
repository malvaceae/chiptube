"use client";

import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link, { useLinkStatus } from "next/link";
import { useRouter } from "next/navigation";
import type { TuneListItem } from "cdk-blocks";
import { Icon } from "@/components/ui/icon";
import { Avatar } from "@/components/ui/avatar";
import { Dialog } from "@/components/ui/dialog";
import { panelActivation } from "@/components/ui/panel-activation";
import { PlayButton } from "@/components/playback/controls";
import { useCurrentUser } from "@/hooks/use-current-user";
import { FeedNavigation } from "@/hooks/use-feed-navigation";
import { useMiniPlayer } from "@/hooks/use-mini-player";
import { usePlaybackStatus } from "@/hooks/use-playback";
import { watchHref } from "@/lib/tune-url";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import {
  formatBpm,
  formatDurationMs,
  formatCount,
  formatSpokenTime,
  formatTuneAction,
} from "@/lib/format";
import { feedHref } from "@/lib/tune-search";
import { profileHref } from "@/lib/profile-path";
import { CardLike } from "@/lib/card-like";
import { LikeButton } from "./like-button";
import { PublishedDate } from "./published-date";
import { Thumbnail } from "./thumbnail";
import { NavigationStatus } from "./navigation-status";

function OpeningTune() {
  const { pending } = useLinkStatus();
  const setOpeningTune = useContext(FeedNavigation)?.setOpeningTune;
  // 作品リンクが通知を引き受ける間だけ、一覧側の通知を止める。
  useLayoutEffect(() => {
    if (!pending || !setOpeningTune) return;
    setOpeningTune(true);
    return () => setOpeningTune(false);
  }, [pending, setOpeningTune]);
  const locale = useLocale();
  return <NavigationStatus pending={pending} message={t(locale, "openingTune")} />;
}

// 履歴で同じ一覧が復元されたときだけ、作品を開いた操作にフォーカスを戻す。
const returnFocus = new WeakMap<TuneListItem, { entry: string; selector: string }>();

interface TuneCardProps {
  tune: TuneListItem;
  compact?: boolean;
  selected?: string[];
  onTag?: (tag: string) => void;
  onUnlike?: () => void;
}
export function TuneCard({ tune, compact = false, selected, onTag, onUnlike }: TuneCardProps) {
  const locale = useLocale();
  const router = useRouter();
  const card = useRef<HTMLElement>(null);
  const entry = router.bfcacheId;
  const remember = (selector: string) => () => {
    returnFocus.set(tune, { entry, selector });
  };
  useEffect(() => {
    const saved = returnFocus.get(tune);
    if (saved?.entry !== entry) return;
    returnFocus.delete(tune);
    if (document.activeElement === document.body || document.activeElement?.id === "body")
      card.current?.querySelector<HTMLElement>(saved.selector)?.focus({ preventScroll: true });
  }, [tune, entry]);
  const { user } = useCurrentUser();
  const [menu, setMenu] = useState(false);
  const [cardLike] = useState(() => new CardLike());
  const { currentTune, player, playTune } = useMiniPlayer();
  const status = usePlaybackStatus(player, currentTune?.id === tune.id && !compact);
  const { id, title, author } = tune;
  const url = watchHref(id);
  const profile = profileHref(author.username);
  const tag = tune.tags[0];
  const actions = formatTuneAction(locale, "tuneActions", title);
  const progress = status.durationSeconds
    ? Math.min(100, (100 * status.currentTime) / status.durationSeconds)
    : 0;
  const dismiss = () => setMenu(false);
  return (
    <article className={compact ? "song compact" : "song"} ref={card} data-tune-id={id}>
      <div className={status.playing ? "cover live" : "cover"}>
        <Link
          className="artLink"
          href={url}
          onNavigate={remember(".artLink")}
          aria-label={formatTuneAction(locale, "openTune", title)}
          aria-description={formatSpokenTime(tune.durationMs / 1000, locale)}
        >
          <Thumbnail notes={tune.thumbnail} />
          <OpeningTune />
          <span className="duration" aria-hidden="true">
            {formatDurationMs(tune.durationMs)}
          </span>
        </Link>
        {!compact && (
          <PlayButton
            status={status}
            className="ib coverPlay"
            size={17}
            subject={title}
            preview
            onClick={() => void playTune(tune)}
          />
        )}
        {status.playing && <div className="smallProgress" style={{ width: progress + "%" }} />}
      </div>
      <div className="songInfo">
        {!compact && (
          <Link
            className="avatarBtn"
            href={profile}
            onNavigate={remember(".avatarBtn")}
            aria-label={
              author.displayName + (locale === "ja" ? "の" : " ") + t(locale, "authorPage")
            }
          >
            <Avatar username={author.username} image={author.avatar} />
          </Link>
        )}
        <div className="grow">
          <Link className="name" href={url} onNavigate={remember(".name")} aria-label={title}>
            {title}
            <OpeningTune />
          </Link>
          <div className="credit">
            <Link className="artist" href={profile} onNavigate={remember(".artist")}>
              {author.displayName}
            </Link>
            {!compact && tag && (
              <>
                <span className="sep">·</span>
                <button
                  type="button"
                  id={onTag ? "cardTag-" + id : undefined}
                  className="tagIn"
                  aria-pressed={selected?.includes(tag.slug)}
                  onClick={() => {
                    if (onTag) onTag(tag.slug);
                    else router.push(feedHref({ query: "", tags: [tag.slug] }));
                  }}
                >
                  #{tag.name}
                </button>
              </>
            )}
          </div>
          <div className="facts">
            <Icon name="eye" size={11} />
            <span className="sr">{formatCount(tune.playCount, locale, "view")}</span>
            <bdi aria-hidden="true">{tune.playCount.toLocaleString(locale)}</bdi>
            <span>·</span>
            {formatBpm(tune.bpm)} BPM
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
            title={actions}
            {...panelActivation}
            onClick={() => setMenu(true)}
          >
            <span className="sr">{actions}</span>
            <Icon name="dot" />
          </button>
        )}
      </div>
      {menu && (
        <Dialog title={title} onDismiss={dismiss}>
          <div className="menu">
            <Link href={url} className="row" onClick={dismiss} onNavigate={remember(".more")}>
              <Icon name="play" />
              {t(locale, "tunePage")}
              <Icon name="next" size={15} />
            </Link>
            <LikeButton
              key={user?.id}
              id={id}
              cardLike={cardLike}
              onDismiss={dismiss}
              onUnlike={onUnlike}
            />
            <Link href={profile} className="row" onClick={dismiss} onNavigate={remember(".more")}>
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
