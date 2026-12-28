"use client";

import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { EMPTY_PLAYBACK, PlaybackManager, PlaybackSession } from "@/lib/audio";

const PlaybackContext = createContext<PlaybackManager | null>(null);

export function PlaybackProvider({ children }: { children: ReactNode }) {
  const [manager] = useState(() => new PlaybackManager());
  useLayoutEffect(
    () => () => {
      void manager.dispose().catch(() => console.error("Failed to close audio output."));
    },
    [manager],
  );
  return <PlaybackContext.Provider value={manager}>{children}</PlaybackContext.Provider>;
}

export function usePlaybackSession(gain?: number) {
  const manager = useContext(PlaybackContext);
  if (!manager) throw new Error("PlaybackProvider is required.");
  const [session] = useState(() => new PlaybackSession(manager, gain));
  useLayoutEffect(() => () => session.stop(), [session]);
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
