import { useMemo, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { exportStudioMidi } from "@/lib/studio/export";
import { audibleStudioTracks, type StudioProject } from "@/lib/studio/project";

export function ExportMidi({
  project,
  onDismiss,
}: {
  project: StudioProject;
  onDismiss: () => void;
}) {
  const locale = useLocale();
  const [all, setAll] = useState(false);
  const active = audibleStudioTracks(project.tracks).length;
  const output = useMemo(() => {
    try {
      return exportStudioMidi(project, all ? "all" : "mix");
    } catch {
      return null;
    }
  }, [all, project]);
  function save() {
    if (!output) return;
    const url = URL.createObjectURL(new Blob([output.bytes], { type: "audio/midi" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = (project.title.trim() || "chiptube-studio") + ".mid";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onDismiss();
  }
  return (
    <Dialog title={t(locale, "exportMid")} onDismiss={onDismiss}>
      <div className="stack">
        <div className="file line">
          <Icon name="waves" size={24} />
          <div className="grow">
            <b>{project.title}.mid</b>
            <p>
              {t(locale, "statTracks")} {all ? project.tracks.length : active} /{" "}
              {project.tracks.length}
            </p>
          </div>
        </div>
        {active !== project.tracks.length && (
          <label>
            {t(locale, "midiScope")}
            <select
              value={all ? "all" : "mix"}
              onChange={(e) => setAll(e.currentTarget.value === "all")}
            >
              <option value="mix">{t(locale, "midiMix")}</option>
              <option value="all">{t(locale, "midiAll")}</option>
            </select>
          </label>
        )}
        <p>{t(locale, "midiStudioInfo")}</p>
        {output ? (
          output.notices.map((key) => (
            <p className="warn" key={key}>
              {t(locale, key)}
            </p>
          ))
        ) : (
          <p role="alert">{t(locale, "exportFailed")}</p>
        )}
        <button type="button" className="primary" disabled={!output} onClick={save}>
          <Icon name="download" />
          {t(locale, "exportMid")}
        </button>
      </div>
    </Dialog>
  );
}
