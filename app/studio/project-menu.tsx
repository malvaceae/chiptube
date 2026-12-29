import { ToolItem } from "./tool-panel";
import { useLocale } from "@/hooks/use-preferences";
import { DeleteButton } from "@/components/ui/delete-button";
import { Dialog } from "@/components/ui/dialog";
import { t } from "@/lib/i18n";
import type { DraftInfo } from "@/lib/studio/storage";
import { MAX_TITLE_LENGTH } from "@/lib/validation/schemas";

interface ProjectMenuProps {
  title: string;
  id: string;
  entries: DraftInfo[];
  canSave: boolean;
  canDelete: boolean;
  canDuplicate: boolean;
  onTitle: (title: string) => void;
  endGroup: () => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onImport: () => void;
  onTemplate: () => void;
  onDuplicate: () => void;
  onDelete: () => Promise<void>;
  onSave: () => void;
  onDismiss: () => void;
}

export function ProjectMenu({
  title,
  id,
  entries,
  canSave,
  canDelete,
  canDuplicate,
  onSelect,
  onNew,
  onImport,
  onTemplate,
  onDuplicate,
  onDelete,
  onSave,
  onDismiss,
  onTitle,
  endGroup,
}: ProjectMenuProps) {
  const locale = useLocale();
  const run = (action: () => void) => {
    onDismiss();
    action();
  };
  return (
    <Dialog title={t(locale, "studioProjects")} onDismiss={onDismiss}>
      <div className="stack">
        <label>
          {t(locale, "projectTitle")}
          <input
            id="draftName"
            maxLength={MAX_TITLE_LENGTH}
            value={title}
            onChange={(e) => onTitle(e.target.value)}
            onBlur={endGroup}
          />
        </label>
        <button type="button" className="primary" disabled={!canSave} onClick={() => run(onSave)}>
          {t(locale, "saveLocal")}
        </button>
        <div className="menu">
          <ToolItem icon="plus" label={t(locale, "studioNew")} onClick={() => run(onNew)} />
          <ToolItem
            icon="studio"
            label={t(locale, "studioTemplate")}
            onClick={() => run(onTemplate)}
          />
          <ToolItem
            icon="copy"
            label={t(locale, "studioDuplicate")}
            onClick={() => run(onDuplicate)}
            disabled={!canDuplicate}
          />
          <ToolItem icon="folder" label={t(locale, "openMidi")} onClick={() => run(onImport)} />
        </div>
        {entries.length > 0 && (
          <div className="menu">
            {entries.map((entry) => (
              <ToolItem
                key={entry.id}
                icon={entry.id === id ? "check" : "studio"}
                label={entry.title || t(locale, "studioUntitled")}
                disabled={entry.id === id}
                onClick={() => run(() => onSelect(entry.id))}
              />
            ))}
          </div>
        )}
        {canDelete && (
          <DeleteButton
            locale={locale}
            subject={title}
            prompt={t(locale, "studioConfirmDelete")}
            onDelete={async () => {
              await onDelete();
              onDismiss();
            }}
          />
        )}
      </div>
    </Dialog>
  );
}
