import type { Metadata } from "next";
import { StudioWorkspace } from "./workspace";

export const metadata: Metadata = {
  title: "Studio",
  description:
    "Compose chiptune and MIDI tracks in your browser with SoundFont, PSG waveforms, and Web MIDI API.",
};

export default async function StudioPage({ searchParams }: PageProps<"/studio">) {
  const { tune } = await searchParams;
  const initialTuneId = typeof tune === "string" ? tune.trim() || null : null;
  return <StudioWorkspace key={initialTuneId} initialTuneId={initialTuneId} />;
}
