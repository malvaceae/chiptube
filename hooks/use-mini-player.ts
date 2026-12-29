import { createContext, useContext } from "react";
import type { TuneListItem } from "cdk-blocks";
import type { PlaybackSession } from "@/lib/audio";
import type { useVolume } from "./use-playback";
interface MiniPlayerContextValue {
  currentTune: TuneListItem | null;
  player: PlaybackSession;
  volume: ReturnType<typeof useVolume>;
  stop: () => void;
  playTune: (tune: TuneListItem) => Promise<void>;
}

export const MiniPlayerContext = createContext<MiniPlayerContextValue | null>(null);

export function useMiniPlayer(): MiniPlayerContextValue {
  const ctx = useContext(MiniPlayerContext);
  if (!ctx) {
    throw new Error("useMiniPlayer must be used within MiniPlayerProvider");
  }
  return ctx;
}
