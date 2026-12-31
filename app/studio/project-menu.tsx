import { useContext, useState } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { DeleteButton } from "@/components/ui/delete-button";
import { Dialog } from "@/components/ui/dialog";
import { Notify } from "@/components/ui/notifications";
import { t, type MessageKey } from "@/lib/i18n";
import type { DraftInfo } from "@/lib/studio/storage";
import { MAX_TITLE_LENGTH } from "@/lib/validation/schemas";
import { ToolItem } from "./tool-panel";
import { projectTitle } from "./project-title";

interface ProjectMenuProps {
  id: string;
  title: string;
  entries: DraftInfo[];
  canSave: boolean;
  canDelete: boolean;
  problem: MessageKey | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onImport: () => void;
  onTemplate: () => void;
  onDuplicate: () => void;
  onDelete: () => Promise<void>;
  onSave: (title: string) => Promise<boolean>;
  onDismiss: () => void;
}

export function ProjectMenu({
  id,
  title,
  entries,
  canSave,
  canDelete,
  problem,
  onSelect,
  onNew,
  onImport,
  onTemplate,
  onDuplicate,
  onDelete,
  onSave,
  onDismiss,
}: ProjectMenuProps) {
  const locale = useLocale();
  const notify = useContext(Notify);
  const [name, setName] = useState(title);
  const [busy, setBusy] = useState(false);
  async function save() {
    if (busy || !canSave) return;
    setBusy(true);
    const stored = await onSave(projectTitle(name, locale));
    setBusy(false);
    if (stored) {
      onDismiss();
      notify("studioSaved");
    }
  }
  return (
    <Dialog locked={busy} title={t(locale, "studioProjects")} onDismiss={onDismiss}>
      <div className="stack">
        <label>
          {t(locale, "projectTitle")}
          <span className="fieldFrame">
            <input
              id="draftName"
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.currentTarget.value)}
              maxLength={MAX_TITLE_LENGTH}
            />
          </span>
        </label>
        <button
          type="button"
          className="primary"
          disabled={!canSave || busy}
          onClick={() => void save()}
        >
          {t(locale, busy ? "studioSaving" : "saveLocal")}
        </button>
        {problem && <p role="alert">{t(locale, problem)}</p>}
        <ToolItem
          icon="plus"
          label={t(locale, "studioNewProject")}
          onClick={onNew}
          disabled={busy}
        />
        <ToolItem
          opensPanel
          icon="folder"
          label={t(locale, "openMidi")}
          onClick={onImport}
          disabled={busy}
        />
        {entries.map((entry) => (
          <ToolItem
            key={entry.id}
            icon="studio"
            label={entry.title || t(locale, "studioUntitled")}
            onClick={() => onSelect(entry.id)}
            disabled={busy || entry.id === id}
          />
        ))}
        <ToolItem
          icon="studio"
          label={t(locale, "studioTemplate")}
          onClick={onTemplate}
          disabled={busy}
        />
        <ToolItem
          icon="copy"
          label={t(locale, "studioDuplicate")}
          onClick={onDuplicate}
          disabled={!canSave || busy}
        />
        {canDelete && (
          <DeleteButton
            deferEnter
            subject={title}
            locale={locale}
            prompt={t(locale, "studioConfirmDelete")}
            onDelete={onDelete}
            disabled={busy}
          />
        )}
      </div>
    </Dialog>
  );
}
