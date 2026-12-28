import { useLocale } from "@/components/shell/preferences";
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
    <Dialog
      title={t(locale, "studioProjects")}
      closeLabel={t(locale, "close")}
      onDismiss={onDismiss}
    >
      <label className="grid gap-2">
        {t(locale, "projectTitle")}
        <input
          type="text"
          value={title}
          maxLength={MAX_TITLE_LENGTH}
          className="field"
          onChange={(event) => onTitle(event.currentTarget.value)}
          onBlur={endGroup}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="button" onClick={() => run(onNew)}>
          {t(locale, "studioNew")}
        </button>
        <button type="button" className="button" onClick={() => run(onTemplate)}>
          {t(locale, "studioTemplate")}
        </button>
        {canDuplicate && (
          <button type="button" className="button" onClick={() => run(onDuplicate)}>
            {t(locale, "studioDuplicate")}
          </button>
        )}
        {canSave && (
          <button type="button" className="button button-primary" onClick={() => run(onSave)}>
            {t(locale, "save")}
          </button>
        )}
      </div>
      {entries.length > 0 && (
        <div className="grid min-w-0 gap-1">
          {entries.map((entry) => (
            <button
              type="button"
              key={entry.id}
              className="button button-quiet flex-col items-start text-left"
              aria-pressed={entry.id === id}
              onClick={() => run(() => onSelect(entry.id))}
            >
              {entry.title || t(locale, "studioUntitled")}
              <span className="text-xs text-text-muted">
                {new Date(entry.updatedAt).toLocaleString(locale)}
              </span>
            </button>
          ))}
        </div>
      )}
      {canDelete && (
        <div>
          <DeleteButton
            locale={locale}
            subject={title || t(locale, "studioUntitled")}
            prompt={t(locale, "studioConfirmDelete")}
            onDelete={async () => {
              await onDelete();
              onDismiss();
            }}
          />
        </div>
      )}
    </Dialog>
  );
}
