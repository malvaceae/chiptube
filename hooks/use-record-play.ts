import { useCallback, useRef } from "react";
import { tunes, type TuneListItem } from "cdk-blocks";
export function useRecordPlay() {
  const recorded = useRef<Set<string> | null>(null);
  return useCallback(async (tune: TuneListItem) => {
    if (tune.status !== "published") return false;
    recorded.current ??= new Set();
    if (recorded.current.has(tune.id)) return false;
    recorded.current.add(tune.id);
    try {
      const counted = await tunes.recordPlay(tune.id);
      if (!counted) recorded.current.delete(tune.id);
      return counted;
    } catch {
      recorded.current.delete(tune.id);
      console.warn("Failed to record tune playback.");
      return false;
    }
  }, []);
}
