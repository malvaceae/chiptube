import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Publication } from "@/components/publication/publication";
import { panelActivation } from "@/components/ui/panel-activation";
import { useLocale } from "@/hooks/use-preferences";
import { usePublicationDraft } from "@/hooks/use-publication";
import { t } from "@/lib/i18n";
import { prepareStudioUpload } from "@/lib/studio/export";
import { audibleStudioTracks, type StudioProject } from "@/lib/studio/project";
import { midiFilename, projectTitle } from "./project-title";

export function ResumePublish({
  project,
  username,
  onContinue,
  onDismiss,
}: {
  project: StudioProject;
  username: string;
  onContinue: () => void;
  onDismiss: () => void;
}) {
  const locale = useLocale();
  return (
    <Dialog title={t(locale, "fromStudio")} onDismiss={onDismiss}>
      <div className="stack">
        <div className="info">
          <strong>{projectTitle(project.title, locale)}</strong>
          <p>
            {t(locale, "postingAs")} @{username}
          </p>
        </div>
        <div className="actions">
          <button type="button" className="minor" onClick={onDismiss}>
            {t(locale, "studioBackToEdit")}
          </button>
          <button type="button" className="primary" {...panelActivation} onClick={onContinue}>
            {t(locale, "continueUpload")}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

export function Publish({
  project,
  beforeSignIn,
  onDismiss,
}: {
  project: StudioProject;
  beforeSignIn: () => Promise<string | null>;
  onDismiss: () => void;
}) {
  const locale = useLocale();
  const filename = midiFilename(project.title, locale);
  const draft = usePublicationDraft();
  const parts = audibleStudioTracks(project.tracks).length;
  const count = parts === project.tracks.length ? parts : parts + " / " + project.tracks.length;
  return (
    <Publication
      draft={draft}
      filename={filename}
      prepare={() => ({ filename, ...prepareStudioUpload(project) })}
      beforeSignIn={beforeSignIn}
      onDismiss={onDismiss}
    >
      <div className="file line">
        <Icon name="waves" size={24} />
        <div className="grow">
          <b>{filename}</b>
          <p>
            SMF · {t(locale, "midiMix")} ·{" "}
            {locale === "ja"
              ? count + t(locale, "partCount")
              : t(locale, "partCount") + " " + count}
          </p>
        </div>
      </div>
    </Publication>
  );
}
