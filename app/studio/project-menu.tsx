import { useContext, useRef, useState } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { DeleteButton } from "@/components/ui/delete-button";
import { Dialog } from "@/components/ui/dialog";
import { Notify } from "@/components/ui/notifications";
import { preventRepeatEnter } from "@/components/ui/panel-activation";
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
  onSelect: (id: string) => Promise<void>;
  onNew: () => Promise<void>;
  onImport: () => void;
  onTemplate: () => Promise<void>;
  onDuplicate: () => Promise<void>;
  onDelete: () => Promise<string | void>;
  onDeleted: () => void;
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
  onDeleted,
  onSave,
  onDismiss,
}: ProjectMenuProps) {
  const locale = useLocale();
  const notify = useContext(Notify);
  const [name, setName] = useState(title);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const composing = useRef(false);
  async function run(action: () => Promise<unknown>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await action();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function save() {
    if (busyRef.current || !canSave) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const stored = await onSave(projectTitle(name, locale));
      if (stored) {
        onDismiss();
        notify("studioSaved");
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog locked={busy} title={t(locale, "studioProjects")} onDismiss={onDismiss}>
      <div className="stack">
        <form
          className="stack"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
        >
          <label>
            {t(locale, "projectTitle")}
            <span className="fieldFrame">
              <input
                id="draftName"
                value={name}
                readOnly={busy}
                aria-disabled={busy || undefined}
                onChange={(event) => setName(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                    if (event.key === "Enter") event.preventDefault();
                    return;
                  }
                  if (event.key === "Enter") {
                    if (event.repeat || composing.current) event.preventDefault();
                    return;
                  }
                  if (
                    event.key === "Escape" &&
                    !event.repeat &&
                    !composing.current &&
                    !busy &&
                    name !== title
                  ) {
                    event.preventDefault();
                    event.stopPropagation();
                    setName(title);
                  }
                }}
                maxLength={MAX_TITLE_LENGTH}
              />
            </span>
          </label>
          <button
            type="submit"
            className="primary"
            aria-disabled={!canSave || busy || undefined}
            aria-busy={busy || undefined}
            onKeyDown={preventRepeatEnter}
          >
            {t(locale, busy ? "studioSaving" : "saveLocal")}
          </button>
        </form>
        {problem && <p role="alert">{t(locale, problem)}</p>}
        <ToolItem
          icon="plus"
          label={t(locale, "studioNewProject")}
          onClick={() => void run(onNew)}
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
            onClick={() => void run(() => onSelect(entry.id))}
            disabled={busy || entry.id === id}
          />
        ))}
        <ToolItem
          icon="studio"
          label={t(locale, "studioTemplate")}
          onClick={() => void run(onTemplate)}
          disabled={busy}
        />
        <ToolItem
          icon="copy"
          label={t(locale, "studioDuplicate")}
          onClick={() => void run(onDuplicate)}
          disabled={!canSave || busy}
        />
        {canDelete && (
          <DeleteButton
            deferEnter
            subject={title}
            locale={locale}
            prompt={t(locale, "studioConfirmDelete")}
            onDelete={onDelete}
            onDeleted={onDeleted}
            disabled={busy}
          />
        )}
      </div>
    </Dialog>
  );
}
