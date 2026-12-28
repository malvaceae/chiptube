import { useState } from "react";
import { AccountMenu } from "@/components/shell/account-menu";
import { Brand } from "@/components/shell/brand";
import { useLocale } from "@/components/shell/preferences";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { t } from "@/lib/i18n";

interface StudioHeaderProps {
  title: string;
  saved: boolean | null;
  saving: boolean;
  onProjects: () => void;
  onImport: () => void;
  onExport: () => void;
  onPublish: () => void;
}

export function StudioHeader({
  title,
  saved,
  saving,
  onProjects,
  onImport,
  onExport,
  onPublish,
}: StudioHeaderProps) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const actions = (
    <>
      <button
        type="button"
        className="button button-quiet"
        onClick={() => {
          close();
          onImport();
        }}
      >
        <Icon name="folder" />
        {t(locale, "importMid")}
      </button>
      <button
        type="button"
        className="button"
        onClick={() => {
          close();
          onExport();
        }}
      >
        <Icon name="download" />
        {t(locale, "exportMid")}
      </button>
      <button
        type="button"
        className="button button-primary"
        onClick={() => {
          close();
          onPublish();
        }}
      >
        <Icon name="upload" />
        {t(locale, "navUpload")}
      </button>
    </>
  );

  return (
    <header className="studio-header">
      <Brand />
      <div className="project-info">
        <button
          type="button"
          onClick={onProjects}
          aria-haspopup="dialog"
          title={t(locale, "studioProjects")}
        >
          <strong>{title || t(locale, "studioUntitled")}</strong>
          <Icon name="down" size={15} />
        </button>
        <output className={saved === false ? "text-warning" : "text-text-muted"}>
          {saved && <Icon name="check" size={13} />}
          {t(locale, saving ? "studioSaving" : saved ? "studioSaved" : "studioUnsaved")}
        </output>
      </div>
      <div className="studio-outputs">{actions}</div>
      <button
        type="button"
        className="button button-icon button-quiet studio-actions"
        aria-label={t(locale, "projectActions")}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Icon name="menu" />
      </button>
      <AccountMenu />
      {open && (
        <Dialog
          title={t(locale, "projectActions")}
          closeLabel={t(locale, "close")}
          onDismiss={close}
        >
          <div className="action-list">{actions}</div>
        </Dialog>
      )}
    </header>
  );
}
