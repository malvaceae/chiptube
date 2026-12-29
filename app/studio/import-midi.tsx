import MidiPreview from "@/components/playback/midi-preview";
import type { MidiImport } from "@/hooks/use-midi-import";
import { midiSongToStudioProject, type StudioProject } from "@/lib/studio/project";
import { midiReadError } from "@/components/playback/midi-read-error";
import type { MessageKey } from "@/lib/i18n";

export function importMidi(
  { song, title }: MidiImport,
  onProject: (project: StudioProject) => void,
  onError: (error: MessageKey) => void,
) {
  try {
    onProject(midiSongToStudioProject(song, title));
  } catch (error) {
    onError(midiReadError(error));
  }
}
export function ImportMidi({
  onDismiss,
  onProject,
  onError,
}: {
  onDismiss: () => void;
  onProject: (project: StudioProject) => void;
  onError: (error: MessageKey) => void;
}) {
  return (
    <MidiPreview
      onDismiss={onDismiss}
      onEdit={(midi) => {
        onDismiss();
        importMidi(midi, onProject, onError);
      }}
    />
  );
}
