import type { Metadata } from "next";
import { StudioWorkspace } from "./workspace";

export const metadata: Metadata = {
  title: "Studio",
  description:
    "Compose chiptune and MIDI tracks in your browser with SoundFont, PSG waveforms, and Web MIDI API.",
};

export default async function StudioPage({ searchParams }: PageProps<"/studio">) {
  const { tune } = await searchParams;
  return (
    <div className="studioViewport">
      <StudioWorkspace key={typeof tune === "string" ? tune : null} />
    </div>
  );
}
