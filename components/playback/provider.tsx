"use client";

import { useLayoutEffect, useState, type ReactNode } from "react";
import { PlaybackContext } from "@/hooks/use-playback";
import { PlaybackManager } from "@/lib/audio";

export function PlaybackProvider({ children }: { children: ReactNode }) {
  const [output] = useState(() => new PlaybackManager());
  useLayoutEffect(
    () => () => {
      void output.dispose().catch(() => console.error("Failed to close audio output."));
    },
    [output],
  );
  return <PlaybackContext value={output}>{children}</PlaybackContext>;
}
