import type { Metadata } from "next";
import { StudioWorkspace } from "./workspace";

export const metadata: Metadata = {
  title: "Studio",
  description:
    "Compose chiptune and MIDI tracks in your browser with SoundFont, PSG waveforms, and Web MIDI API.",
};

export default async function StudioPage({
  searchParams,
}: {
  searchParams: Promise<{ tune?: string }>;
}) {
  const { tune } = await searchParams;
  const initialTuneId = typeof tune === "string" && tune.trim() ? tune.trim() : null;
  const projectKey = initialTuneId ?? "local";
  return <StudioWorkspace key={projectKey} initialTuneId={initialTuneId} />;
}
