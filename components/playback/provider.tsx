"use client";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { PlaybackManager } from "@/lib/audio";
import { PlaybackContext } from "@/hooks/use-playback";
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
