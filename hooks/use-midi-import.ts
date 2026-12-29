"use client";
import { createContext, useContext } from "react";
import type { MidiSong } from "@/lib/midi";
export interface MidiImport {
  song: MidiSong;
  title: string;
}
export const MidiImportContext = createContext<{
  incoming: MidiImport | null;
  setIncoming: (input: MidiImport | null) => void;
} | null>(null);
export function useMidiImport() {
  const value = useContext(MidiImportContext);
  if (!value) throw Error("Missing MIDI import context");
  return value;
}
