"use client";

import { useLayoutEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Publication } from "@/components/publication/publication";
import { useCurrentUser } from "@/hooks/use-current-user";
import { usePlaybackSession } from "@/hooks/use-playback";
import { usePublicationDraft } from "@/hooks/use-publication";
import { parseSmfBlob } from "@/lib/midi";
import { summarizeMidiUpload } from "@/lib/validation/schemas";
import { FileInput, OriginalPreview, type SelectedMidi } from "./file-input";

export function Upload({ intercepted = false }: { intercepted?: boolean }) {
  const draft = usePublicationDraft();
  const router = useRouter();
  return (
    <UploadEditor
      key={draft.accountId}
      draft={draft}
      onDismiss={() => (intercepted ? router.back() : router.replace("/"))}
    />
  );
}

function UploadEditor({
  draft,
  onDismiss,
}: {
  draft: ReturnType<typeof usePublicationDraft>;
  onDismiss: () => void;
}) {
  const { user } = useCurrentUser();
  const player = usePlaybackSession();
  const [selected, setSelected] = useState<SelectedMidi | null>(null);
  const [previewing, setPreviewing] = useState(false);
  useLayoutEffect(() => {
    if (!user && previewing) player.pause();
  }, [user, previewing, player]);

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
      draft={draft}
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
