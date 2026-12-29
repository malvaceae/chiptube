"use client";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { TuneListItem, Page, TuneCommentItem } from "cdk-blocks";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { usePlaybackSession } from "@/hooks/use-playback";
import { useRecordPlay } from "@/hooks/use-record-play";
import { checkPlayback, loadTuneSong } from "@/components/playback/tune-session";
import { AccountProblem } from "@/components/shell/current-user";
import { GM_DRUM_CHANNEL, midiChannelIndex, getGmInstrumentName, type MidiSong } from "@/lib/midi";
import { t } from "@/lib/i18n";
import { PlayerStage } from "./stage";
import { ChannelMixer, type ChannelMeta } from "./mixer";
import { Details } from "./details";
import { TuneComments } from "./comments";

interface TunePlayerProps {
  tuneId: string;
  initialTune: TuneListItem | null;
  initialComments: Page<TuneCommentItem> | null;
}

export function TunePlayer(props: TunePlayerProps) {
  const { user, loading } = useCurrentUser();
  const locale = useLocale();
  if (loading) return <output>{t(locale, "loading")}</output>;
  return <TuneAccess key={JSON.stringify([props.tuneId, user?.id, user?.deleting])} {...props} />;
}

function TuneAccess(props: TunePlayerProps) {
  const locale = useLocale();
  const [notFoundState, setNotFoundState] = useState(false);
  const { refresh, user } = useCurrentUser();
  const viewer = user?.id;
  const onUnavailable = useCallback(() => {
    setNotFoundState(true);
    if (viewer) refresh();
  }, [refresh, viewer]);
  if (notFoundState)
    return (
      <div className="empty">
        <h1>{t(locale, "tuneNotFound")}</h1>
        <Link className="primary" href="/">
          {t(locale, "backToHome")}
        </Link>
      </div>
    );
  return <TunePlayback {...props} onUnavailable={onUnavailable} />;
}

function TunePlayback({
  tuneId,
  initialTune,
  initialComments,
  onUnavailable,
}: TunePlayerProps & { onUnavailable: () => void }) {
  const router = useRouter();
  const { user, problem } = useCurrentUser();
  const locale = useLocale();

  const player = usePlaybackSession(0.75);
  const ready = useSyncExternalStore(
    player.subscribe,
    () => player.getSnapshot().ready,
    () => false,
  );
  const loadError = useSyncExternalStore(
    player.subscribe,
    () => player.getSnapshot().error,
    () => null,
  );
  const recordPlay = useRecordPlay();

  const [tune, setTune] = useState<TuneListItem | null>(initialTune);
  const [song, setSong] = useState<MidiSong | null>(null);
  const accountId = user?.deleting ? null : (user?.id ?? null);
  const [likedByMe, setLikedByMe] = useState<boolean>();
  const [isOwner, setIsOwner] = useState(false);
  const [mutedChannels, setMutedChannels] = useState<Set<number>>(() => new Set());
  const [soloChannel, setSoloChannel] = useState<number | null>(null);
  const channelMetas = useMemo<ChannelMeta[]>(() => {
    if (!song) return [];
    return song.initialChannels.map(({ port, channel, program, isDrum }) => {
      return {
        channel: midiChannelIndex(channel, port),
        label:
          (port ? `P${port + 1} ` : "") +
          (isDrum && channel === GM_DRUM_CHANNEL ? "DRUM" : `CH${channel + 1}`),
        isDrum,
        instrumentName: getGmInstrumentName(program, isDrum),
      };
    });
  }, [song]);

  const effectiveMutedChannels = useMemo(() => {
    if (soloChannel === null) return mutedChannels;
    const set = new Set<number>();
    for (const meta of channelMetas) {
      if (meta.channel !== soloChannel) set.add(meta.channel);
    }
    return set;
  }, [channelMetas, mutedChannels, soloChannel]);

  const load = useCallback(() => {
    void player.load(
      async (signal) => {
        const { song } = await loadTuneSong(tuneId, signal, accountId, (detail) => {
          if (!detail) {
            onUnavailable();
            return;
          }
          setTune(detail.tune);
          setLikedByMe(detail.likedByMe);
          setIsOwner(detail.isOwner);
        });
        signal.throwIfAborted();
        setSong(song);
        return song;
      },
      { reportKeys: true },
    );
  }, [player, tuneId, accountId, onUnavailable]);

  useEffect(load, [load]);

  useEffect(() => {
    if (!ready) return;
    for (const { channel: ch } of channelMetas) {
      player.setChannelMuted(ch, effectiveMutedChannels.has(ch));
    }
  }, [channelMetas, effectiveMutedChannels, player, ready]);

  const handleTogglePlay = useCallback(async () => {
    const { playing, starting } = player.getSnapshot();
    if (playing || starting) {
      player.pause();
      return;
    }
    if (!(await player.play(checkPlayback(tuneId, accountId, onUnavailable)))) return;
    if (tune && (await recordPlay(tune))) {
      setTune((prev) => (prev ? { ...prev, playCount: prev.playCount + 1 } : prev));
    }
  }, [player, recordPlay, tune, tuneId, accountId, onUnavailable]);

  const handleToggleMute = (ch: number) => {
    setSoloChannel(null);
    setMutedChannels((prev) => {
      const next = new Set(prev);
      if (next.has(ch)) next.delete(ch);
      else next.add(ch);
      return next;
    });
  };

  const handleToggleSolo = (ch: number) => {
    setSoloChannel((prev) => (prev === ch ? null : ch));
  };

  const error = loadError && (
    <div className="line wrap" role="alert">
      {t(locale, ready ? "playbackFailed" : "playbackLoadingFailed")}
      {!ready && (
        <button type="button" className="minor" onClick={load}>
          {t(locale, "tryAgain")}
        </button>
      )}
    </div>
  );
  if (!tune)
    return (
      <div className="empty">
        {error || <output>{t(locale, "loading")}</output>}
        {problem && <AccountProblem />}
      </div>
    );
  return (
    <>
      <PlayerStage
        player={player}
        duration={tune.durationMs / 1000}
        song={song}
        mutedChannels={effectiveMutedChannels}
        onToggle={() => void handleTogglePlay()}
      />
      {error}
      <ChannelMixer
        channels={channelMetas}
        muted={mutedChannels}
        solo={soloChannel}
        onMute={handleToggleMute}
        onSolo={handleToggleSolo}
        clearSolo={() => setSoloChannel(null)}
      />
      <Details
        tune={tune}
        initialLike={likedByMe}
        isOwner={isOwner}
        accountId={accountId}
        onUnavailable={() => {
          player.stop();
          onUnavailable();
        }}
        onSaved={(next) => {
          setTune(next);
          router.refresh();
        }}
      />
      {problem && <AccountProblem />}
      <TuneComments
        tuneId={tune.id}
        tuneOwnerId={tune.author.id}
        published={tune.status === "published"}
        initialComments={initialComments}
      />
    </>
  );
}
