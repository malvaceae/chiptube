import type { Metadata } from "next";
import { tuneIdFromQuery } from "@/lib/tune-url";
import { StudioWorkspace } from "./workspace";

export const metadata: Metadata = {
  title: "Studio",
  description:
    "Compose chiptune and MIDI tracks in your browser with SoundFont, PSG waveforms, and Web MIDI API.",
};

export default async function StudioPage({ searchParams }: PageProps<"/studio">) {
  const id = tuneIdFromQuery((await searchParams).v);
  return (
    <div className="studioViewport">
      <StudioWorkspace key={id ?? undefined} />
    </div>
  );
}
