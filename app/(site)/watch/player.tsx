"use client";

import { useRouter } from "next/navigation";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { TuneCommentItem, TuneListItem } from "cdk-blocks";
import { checkPlayback, loadTuneSong, playbackError } from "@/components/playback/tune-session";
import { PageCopy } from "@/components/shell/page-copy";
import { AccountProblem } from "@/components/shell/current-user";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useMiniPlayer } from "@/hooks/use-mini-player";
import { usePlaybackSession } from "@/hooks/use-playback";
import { useLocale } from "@/hooks/use-preferences";
import { WatchVisit } from "@/hooks/use-watch-visit";
import { TuneDisplay } from "@/lib/audio/tune-display";
import { t } from "@/lib/i18n";
import { midiChannelIndex, type MidiSong } from "@/lib/midi";
import type { InitialPage } from "@/lib/pages";
import NotFoundMessage from "@/app/(site)/not-found";
import { Comments } from "./comments";
import type { DeckSettings } from "./deck";
import { Details } from "./details";
import { isAudible, mixState } from "@/lib/mix";
import { Mixer } from "./mixer";
import { Related } from "./related";
import { Stage } from "./stage";

const defaultSettings: DeckSettings = { frameRate: 30, loop: false, rate: 1 };

interface TunePageData {
  id: string;
  initialTune: TuneListItem | null;
  comments: InitialPage<TuneCommentItem> | null;
  related: InitialPage<TuneListItem>;
}

export function TunePlayer(data: TunePageData) {
  const locale = useLocale();
  const { user, loading, problem } = useCurrentUser();
  if (loading && !problem)
    return (
      <main id="body" tabIndex={-1} className="frame view">
        <output>{t(locale, "loading")}</output>
      </main>
    );
  const accountId = user && !user.deleting ? user.id : null;
  return <TuneView key={JSON.stringify([data.id, accountId])} {...data} accountId={accountId} />;
}

function toggle(values: ReadonlySet<number>, id: number) {
  const next = new Set(values);
  if (!next.delete(id)) next.add(id);
  return next;
}

function TuneView({
  id,
  initialTune,
  comments,
  related,
  accountId,
}: TunePageData & {
  accountId: string | null;
}) {
  const locale = useLocale();
  const router = useRouter();
  const { refresh, problem } = useCurrentUser();
  const { volume, lastTune: lastTuneRef } = useMiniPlayer();
  const player = usePlaybackSession(volume.gain);
  const takeVisit = useContext(WatchVisit);
  const error = useSyncExternalStore(
    player.subscribe,
    () => player.getSnapshot().error,
    () => null,
  );
  const ready = useSyncExternalStore(
    player.subscribe,
    () => player.getSnapshot().ready,
    () => false,
  );
  const [retryError, setRetryError] = useState<Error | null>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const viewer = useRef<HTMLFieldSetElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [tune, setTune] = useState(initialTune);
  const [song, setSong] = useState<MidiSong | null>(null);
  const display = useMemo(() => song && new TuneDisplay(song), [song]);
  const [liked, setLiked] = useState<boolean>();
  const [owner, setOwner] = useState(false);
  const [full, setFull] = useState(false);
  const [settings, setSettings] = useState<DeckSettings | null>(null);
  const [mutes, setMutes] = useState<ReadonlySet<number>>(() => new Set());
  const [solos, setSolos] = useState<ReadonlySet<number>>(() => new Set());
  const start = useRef(0);
  const applied = useRef<ReadonlySet<number>>(new Set());

  useLayoutEffect(() => {
    const saved = lastTuneRef.current;
    if (saved?.accountId !== accountId) return setSettings(defaultSettings);
    const { frameRate, loop, rate } = saved;
    setSettings({ frameRate, loop, rate });
    if (saved.id !== id) return;
    start.current = saved.seconds;
    setMutes(saved.mutes);
    setSolos(saved.solos);
  }, [id, accountId, lastTuneRef]);

  const { loop, rate } = settings ?? defaultSettings;
  useLayoutEffect(() => player.setLoop(loop), [player, loop]);
  useLayoutEffect(() => player.setTempoScale(rate), [player, rate]);
  useLayoutEffect(() => {
    if (!settings || unavailable || problem) return;
    const saved = { id, accountId, ...settings, mutes, solos, seconds: start.current };
    lastTuneRef.current = saved;
    function remember() {
      const status = player.getSnapshot();
      if (status.ready) saved.seconds = status.currentTime;
    }
    remember();
    return player.subscribe(remember);
  }, [id, accountId, lastTuneRef, player, settings, mutes, solos, unavailable, problem]);

  const deny = useCallback(() => {
    player.stop();
    if (lastTuneRef.current?.id === id && lastTuneRef.current.accountId === accountId)
      lastTuneRef.current = null;
    setUnavailable(true);
    setTune(null);
    setSong(null);
    setFull(false);
    if (accountId) refresh();
  }, [accountId, refresh, player, lastTuneRef, id]);

  const load = useCallback(
    (initial: boolean) => {
      void player
        .load(
          async (signal) => {
            const result = await loadTuneSong(
              id,
              signal,
              accountId,
              (detail) => {
                if (!detail) return deny();
                setTune(detail.tune);
                setLiked(detail.likedByMe);
                setOwner(detail.isOwner);
              },
              initial ? takeVisit : undefined,
            );
            signal.throwIfAborted();
            setSong(result.song);
            return result.song;
          },
          { reportKeys: true },
        )
        .then((ready) => {
          if (ready && start.current > 0) player.seek(start.current);
        });
    },
    [accountId, deny, id, player, takeVisit],
  );

  useEffect(() => load(true), [load]);

  useLayoutEffect(() => {
    if (!retryError || (!ready && !error)) return;
    if (ready && document.activeElement === retryButton.current) {
      const stage = viewer.current;
      const icon = stage?.querySelector(".centerplay svg");
      const selector =
        icon && getComputedStyle(icon).visibility === "hidden" ? ".transport" : ".centerplay";
      stage?.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
    }
    // oxlint-disable-next-line react/set-state-in-effect -- 再生ボタンが有効になった描画でフォーカスを移してから再試行ボタンを外す。
    setRetryError(null);
  }, [error, ready, retryError]);

  const muted = useMemo(() => {
    if (!song || !solos.size) return mutes;
    const silent = new Set<number>();
    for (const { channel, port } of song.initialChannels) {
      const address = midiChannelIndex(channel, port);
      if (!isAudible(mixState(mutes.has(address), solos.has(address), true))) silent.add(address);
    }
    return silent;
  }, [mutes, solos, song]);

  useLayoutEffect(() => {
    for (const channel of applied.current) {
      if (!muted.has(channel)) player.setChannelMuted(channel, false);
    }
    for (const channel of muted) {
      if (!applied.current.has(channel)) player.setChannelMuted(channel, true);
    }
    applied.current = muted;
  }, [player, muted]);

  function togglePlay() {
    const { playing, starting } = player.getSnapshot();
    if (playing || starting) return player.pause();
    if (tune) void player.play(checkPlayback(id, accountId, deny));
  }

  const visibleError = error ?? retryError;
  const errorMessage =
    visibleError && t(locale, playbackError(visibleError, !!song && !retryError));
  const failure = visibleError && (
    <div className="line mediaFailure">
      <span>
        <span role="alert">{error && errorMessage}</span>
        {!error && <span aria-hidden="true">{errorMessage}</span>}
      </span>
      {(!song || retryError) && (
        <button
          ref={retryButton}
          type="button"
          className="minor"
          aria-disabled={!!retryError}
          onKeyDown={(event) => {
            if (event.key === "Enter" && event.repeat) event.preventDefault();
          }}
          onClick={() => {
            if (!error || retryError) return;
            if (tune) setRetryError(error);
            load(false);
          }}
        >
          {t(locale, "tryAgain")}
        </button>
      )}
    </div>
  );

  if (unavailable) {
    return <NotFoundMessage privateWatch>{problem && <AccountProblem />}</NotFoundMessage>;
  }

  return (
    <main id="body" tabIndex={-1} className={full ? "frame view full" : "frame view"}>
      {owner && tune?.status === "draft" ? (
        <PageCopy page="draft" path="/watch" privateWatch />
      ) : !initialTune ? (
        <PageCopy page="missing" path="/watch" privateWatch />
      ) : null}
      <div className="focusCol">
        {tune ? (
          <>
            <Stage
              viewer={viewer}
              player={player}
              display={display}
              duration={tune.durationMs / 1000}
              muted={muted}
              settings={settings ?? defaultSettings}
              setSettings={setSettings}
              full={full}
              setFull={setFull}
              failure={full && failure}
              onToggle={togglePlay}
            />
            <Mixer
              display={retryError ? null : display}
              failure={!full && failure}
              mutes={mutes}
              solos={solos}
              clearSolos={() => setSolos(new Set())}
              mute={(address) => setMutes((previous) => toggle(previous, address))}
              solo={(address) => setSolos((previous) => toggle(previous, address))}
            />
            <Details
              tune={tune}
              playbackOnly={song?.ppq === null}
              liked={liked}
              owner={owner}
              accountId={accountId}
              onUnavailable={deny}
              onSaved={(updated) => {
                setTune(updated);
                router.refresh();
              }}
            />
            <Comments tune={tune} initial={comments} />
          </>
        ) : (
          failure || <output>{t(locale, "loading")}</output>
        )}
        {problem && <AccountProblem />}
      </div>
      {tune?.status === "published" && <Related id={id} initial={related} />}
    </main>
  );
}
