import { Logo } from "@/components/shell/logo";
import { AccountMenu } from "@/components/shell/account-menu";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { ToolItem, toolTrigger, type OpenTool } from "./tool-panel";

interface ProjectActions {
  onProjects: () => void;
  onImport: () => void;
  onExport: () => void;
  onPublish: () => void;
  loading: boolean;
}

export function StudioHeader({
  title,
  saved,
  saving,
  source,
  loading,
  onProjects,
  onImport,
  onExport,
  onPublish,
  beforeSignIn,
  openTool,
}: ProjectActions & {
  title: string;
  saved: boolean | null;
  saving: boolean;
  source: string | null;
  beforeSignIn: () => Promise<boolean>;
  openTool: OpenTool;
}) {
  const locale = useLocale();
  const state = loading
    ? "studioOpening"
    : saved
      ? "studioSaved"
      : saving
        ? "studioSaving"
        : source && saved === null
          ? "studioImportStorageHint"
          : "studioUnsaved";
  return (
    <header className="workTop line">
      <Logo />
      <div className="project line grow">
        <button
          type="button"
          className="projname"
          aria-label={t(locale, "studioProjects")}
          title={t(locale, "studioProjects")}
          onClick={onProjects}
        >
          <b>{title || t(locale, "studioUntitled")}</b>
          <Icon name="down" size={15} />
        </button>
        <span
          className={
            state === "studioUnsaved"
              ? "saved warn"
              : state === "studioImportStorageHint"
                ? "saved importHint"
                : "saved"
          }
          aria-live="polite"
          title={source ? t(locale, "loadedFrom") + " " + source : undefined}
        >
          {state === "studioSaved" && <Icon name="check" size={13} />}
          {t(locale, state)}
        </span>
      </div>
      <div className="outputs line">
        <button type="button" className="txtBtn" onClick={onImport}>
          <Icon name="folder" />
          {t(locale, "importMid")}
        </button>
        <button type="button" className="minor" disabled={loading} onClick={onExport}>
          <Icon name="download" />
          {t(locale, "exportMid")}
        </button>
        <button type="button" className="primary" disabled={loading} onClick={onPublish}>
          <Icon name="up" />
          {t(locale, "navUpload")}
        </button>
      </div>
      <button
        type="button"
        className="ib smProject"
        title={t(locale, "projectActions")}
        aria-label={t(locale, "projectActions")}
        {...toolTrigger("actions", openTool)}
      >
        <Icon name="menu" />
      </button>
      <AccountMenu beforeSignIn={beforeSignIn} onImport={onImport} />
    </header>
  );
}

export function ProjectActionsMenu({
  onProjects,
  onImport,
  onExport,
  onPublish,
  onHelp,
  loading,
}: ProjectActions & { onHelp: () => void }) {
  const locale = useLocale();
  return (
    <div className="menu">
      <ToolItem icon="folder" label={t(locale, "studioProjects")} onClick={onProjects} />
      <ToolItem icon="folder" label={t(locale, "importMid")} onClick={onImport} />
      <ToolItem
        icon="download"
        label={t(locale, "writeMidi")}
        onClick={onExport}
        disabled={loading}
      />
      <ToolItem icon="up" label={t(locale, "navUpload")} onClick={onPublish} disabled={loading} />
      <ToolItem icon="waves" label={t(locale, "howTo")} onClick={onHelp} />
    </div>
  );
}
