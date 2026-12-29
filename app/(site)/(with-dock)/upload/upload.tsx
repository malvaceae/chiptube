"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Publication } from "@/components/publication/publication";
import { useCurrentUser } from "@/hooks/use-current-user";
import { usePlaybackSession } from "@/hooks/use-playback";
import { parseSmfBlob } from "@/lib/midi";
import { summarizeMidiUpload } from "@/lib/validation/schemas";
import { FileInput, OriginalPreview, type SelectedMidi } from "./file-input";

export function Upload({ intercepted = false }: { intercepted?: boolean }) {
  const { user } = useCurrentUser();
  const router = useRouter();
  return (
    <UploadEditor
      key={user?.id}
      onDismiss={() => (intercepted ? router.back() : router.replace("/"))}
    />
  );
}

function UploadEditor({ onDismiss }: { onDismiss: () => void }) {
  const player = usePlaybackSession();
  const [selected, setSelected] = useState<SelectedMidi | null>(null);
  const [previewing, setPreviewing] = useState(false);

  function select(file: File) {
    setSelected({ file });
    void player.load(async (signal) => {
      const song = await parseSmfBlob(file, signal);
      signal.throwIfAborted();
      const summary = summarizeMidiUpload(song);
      setSelected({ file, summary: { ...summary, parts: song.initialChannels.length } });
      return song;
    });
  }

  const summary = selected?.summary;
  return (
    <Publication
      filename={selected?.file.name}
      onDismiss={onDismiss}
      prepare={
        summary
          ? () => ({
              file: selected.file,
              filename: selected.file.name,
              summary,
              notices: ["fileContentsNotice"],
            })
          : undefined
      }
      preview={
        previewing &&
        summary && (
          <OriginalPreview
            player={player}
            name={selected.file.name}
            summary={summary}
            onBack={() => {
              player.pause();
              setPreviewing(false);
            }}
          />
        )
      }
    >
      <FileInput
        player={player}
        selected={selected}
        onFile={select}
        onPreview={() => {
          setPreviewing(true);
          void player.play();
        }}
      />
    </Publication>
  );
}
