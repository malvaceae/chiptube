import { MiniPlayer } from "@/components/playback/mini-player";
import type { ReactNode } from "react";
export default function DockLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <MiniPlayer />
    </>
  );
}
