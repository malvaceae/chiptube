import type { ReactNode } from "react";
import { MiniPlayer } from "@/components/playback/mini-player";
export default function DockLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <MiniPlayer />
    </>
  );
}
