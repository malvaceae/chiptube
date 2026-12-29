import { Icon } from "@/components/ui/icon";
import { Publication } from "@/components/publication/publication";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { exportStudioMidi } from "@/lib/studio/export";
import { audibleStudioTracks, type StudioProject } from "@/lib/studio/project";
import { parseSmf } from "@/lib/midi";
import { summarizeMidiUpload } from "@/lib/validation/schemas";

export function Publish({
  project,
  beforeSignIn,
  onDismiss,
}: {
  project: StudioProject;
  beforeSignIn: () => Promise<boolean>;
  onDismiss: () => void;
}) {
  const locale = useLocale();
  const filename = (project.title || t(locale, "studioUntitled")) + ".mid";
  function prepare() {
    const { bytes, notices } = exportStudioMidi(project, "publish");
    summarizeMidiUpload(parseSmf(bytes));
    return { filename, file: new Blob([bytes], { type: "audio/midi" }), notices };
  }
  return (
    <Publication
      prepare={prepare}
      filename={filename}
      beforeSignIn={beforeSignIn}
      onDismiss={onDismiss}
    >
      <div className="file line">
        <Icon name="waves" size={24} />
        <div className="grow">
          <b>{filename}</b>
          <p>
            SMF · {t(locale, "midiMix")} · {t(locale, "statTracks")}{" "}
            {audibleStudioTracks(project.tracks).length} / {project.tracks.length}
          </p>
        </div>
      </div>
    </Publication>
  );
}
