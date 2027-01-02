"use client";

import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { EMPTY_PLAYBACK, PlaybackManager, PlaybackSession } from "@/lib/audio";

export const PlaybackContext = createContext<PlaybackManager | null>(null);

export function usePlaybackSession(gain?: number) {
  const manager = useContext(PlaybackContext);
  if (!manager) throw new Error("PlaybackProvider is required.");
  const [session] = useState(() => new PlaybackSession(manager, gain));
  useLayoutEffect(() => () => session.stop(), [session]);
  useLayoutEffect(() => {
    if (gain !== undefined) session.setMasterGain(gain);
  }, [session, gain]);
  return session;
}

const subscribeNone = () => () => {};
const idle = () => EMPTY_PLAYBACK;

export function usePlaybackStatus(session: PlaybackSession, active = true) {
  return useSyncExternalStore(
    active ? session.subscribe : subscribeNone,
    active ? session.getSnapshot : idle,
    idle,
  );
}

export function useVolume() {
  const [volume, setVolume] = useState(100);
  const [muted, setMuted] = useState(false);
  const change = (next: number) => {
    if (next > 0) setVolume(next);
    setMuted(next === 0);
  };
  return {
    value: muted ? 0 : volume,
    gain: muted ? 0 : volume / 100,
    change,
    toggle: () => setMuted((v) => !v),
  };
}
