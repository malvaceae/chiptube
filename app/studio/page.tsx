import type { Metadata } from "next";
import { StudioWorkspace } from "@/components/studio-workspace";

export const metadata: Metadata = {
  title: "Studio",
  description:
    "Compose chiptune and MIDI tracks in your browser with SoundFont, PSG waveforms, and Web MIDI API.",
};

export default function StudioPage() {
  return <StudioWorkspace />;
}
