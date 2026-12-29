"use client";
import { useState } from "react";
import { useCurrentUser } from "@/hooks/use-current-user";
import { usePlaybackSession } from "@/hooks/use-playback";
import { Publication } from "@/components/publication/publication";
import { parseSmfBlob, type MidiSongSummary } from "@/lib/midi";
import { summarizeMidiUpload } from "@/lib/validation/schemas";
import { FileInput } from "./file-input";

export function Upload() {
  const { user } = useCurrentUser();
  return <UploadEditor key={user?.id} />;
}
function UploadEditor() {
  const player = usePlaybackSession();
  const [file, setFile] = useState<File | null>(null);
  const [summary, setSummary] = useState<MidiSongSummary | null>(null);
  function select(next: File) {
    setFile(next);
    setSummary(null);
    void player.load(async (signal) => {
      const song = await parseSmfBlob(next, signal);
      signal.throwIfAborted();
      setSummary(summarizeMidiUpload(song));
      return song;
    });
  }
  return (
    <Publication
      filename={file?.name}
      prepare={
        file && summary
          ? () => {
              player.pause();
              return { file, filename: file.name, notices: ["midiEmbeddedData"] };
            }
          : undefined
      }
    >
      <FileInput player={player} file={file} summary={summary} onFile={select} />
    </Publication>
  );
}
