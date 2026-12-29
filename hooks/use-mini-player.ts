import { createContext, useContext, type RefObject } from "react";
import type { TuneListItem } from "cdk-blocks";
import type { PlaybackSession } from "@/lib/audio";
import type { useVolume } from "./use-playback";
export interface LastTune {
  id: string;
  accountId: string | null;
  seconds: number;
  loop: boolean;
  rate: number;
  frameRate: number;
  mutes: ReadonlySet<number>;
  solos: ReadonlySet<number>;
}

interface MiniPlayerContextValue {
  lastTune: RefObject<LastTune | null>;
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
