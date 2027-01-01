import { useCallback, useLayoutEffect, useRef } from "react";
import { tunes, type TuneListItem } from "cdk-blocks";
import type { PlaybackSession } from "@/lib/audio";
import { PlayCooldown, trackPlays } from "@/lib/play-count";
import { useCurrentUser } from "./use-current-user";

const cooldown = new PlayCooldown();

export function useRecordPlay(player: PlaybackSession) {
  const { user, loading, problem, isCurrentAccount } = useCurrentUser();
  const accountId = user?.id ?? null;
  const tracker = useRef<ReturnType<typeof trackPlays> | null>(null);
  useLayoutEffect(() => {
    if (loading || problem || user?.deleting) return;
    const active = trackPlays(player, accountId, isCurrentAccount, cooldown, (id) =>
      tunes.recordPlay(id),
    );
    tracker.current = active;
    return () => {
      tracker.current = null;
      active.clear();
    };
  }, [player, loading, problem, user?.deleting, accountId, isCurrentAccount]);
  return useCallback((tune: TuneListItem, onCounted?: () => void) => {
    tracker.current?.start(tune, onCounted);
  }, []);
}
