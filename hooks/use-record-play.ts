import { useCallback, useLayoutEffect, useRef } from "react";
import { tunes, type TuneListItem } from "cdk-blocks";
import type { PlaybackSession } from "@/lib/audio";
import { PlayCooldown, trackPlays } from "@/lib/play-count";
import { useCurrentUser } from "./use-current-user";

const cooldown = new PlayCooldown();

export function useRecordPlay(player: PlaybackSession) {
  const { user, loading, problem, isCurrentAccount, signOutVersion } = useCurrentUser();
  const blocked = user?.deleting || problem === "sessionExpired" || problem === "signOutFailed";
  const accountId = loading || problem ? undefined : (user?.id ?? null);
  const tracker = useRef<ReturnType<typeof trackPlays> | null>(null);
  useLayoutEffect(() => {
    if (blocked) return;
    const active = trackPlays(player, cooldown, (id) => tunes.recordPlay(id));
    tracker.current = active;
    return () => {
      tracker.current = null;
      active.clear();
    };
  }, [player, signOutVersion, blocked]);
  useLayoutEffect(() => {
    tracker.current?.setAccount(accountId, isCurrentAccount);
  }, [player, signOutVersion, blocked, accountId, isCurrentAccount]);
  return useCallback((tune: TuneListItem, onCounted?: () => void) => {
    tracker.current?.start(tune, onCounted);
  }, []);
}
