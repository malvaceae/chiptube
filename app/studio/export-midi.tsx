import { useMemo, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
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
  const filename = (project.title.trim() || t(locale, "studioUntitled")) + ".mid";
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
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onDismiss();
  }
  return (
    <Dialog title={t(locale, "writeMidi")} onDismiss={onDismiss}>
      <div className="info">
        <strong>{filename}</strong>
        <p>
          {t(locale, all ? "midiAll" : "midiMix")} · {t(locale, "statTracks")}{" "}
          {all ? project.tracks.length : active} / {project.tracks.length}
        </p>
        <p>{t(locale, "midiStudioInfo")}</p>
      </div>
      {active < project.tracks.length && (
        <label>
          {t(locale, "midiScope")}
          <select
            value={all ? "all" : "mix"}
            onChange={(event) => setAll(event.currentTarget.value === "all")}
          >
            <option value="mix">{t(locale, "midiMix")}</option>
            <option value="all">{t(locale, "midiAll")}</option>
          </select>
        </label>
      )}
      {output ? (
        output.notices.map((notice) => <p key={notice}>{t(locale, notice)}</p>)
      ) : (
        <p role="alert">{t(locale, "exportFailed")}</p>
      )}
      <button type="button" className="primary" onClick={save} disabled={!output}>
        {t(locale, "exportMid")}
      </button>
    </Dialog>
  );
}
