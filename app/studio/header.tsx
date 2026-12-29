import { Logo } from "@/components/shell/logo";
import { AccountMenu } from "@/components/shell/account-menu";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import type { OpenTool } from "./tool-panel";

interface HeaderProps {
  title: string;
  loading: boolean;
  saved: boolean | null;
  saving: boolean;
  onProjects: () => void;
  onImport: () => void;
  onExport: () => void;
  onPublish: () => void;
  beforeSignIn: () => Promise<boolean>;
  openTool: OpenTool;
}
export function StudioHeader({
  title,
  saved,
  loading,
  saving,
  onProjects,
  onImport,
  onExport,
  onPublish,
  beforeSignIn,
  openTool,
}: HeaderProps) {
  const locale = useLocale();
  return (
    <header className="workTop line">
      <Logo />
      <div className="project line grow">
        <button
          type="button"
          className="projname"
          aria-label={t(locale, "studioProjects") + " " + title}
          onClick={onProjects}
        >
          <b>{title || t(locale, "studioUntitled")}</b>
          <Icon name="down" size={15} />
        </button>
        <output className={saved || saving ? "saved" : "saved warn"}>
          {saved && <Icon name="check" size={13} />}
          {t(locale, saving ? "studioSaving" : saved ? "studioSaved" : "studioUnsaved")}
        </output>
      </div>
      <div className="outputs line">
        <button className="txtBtn" type="button" onClick={onImport}>
          <Icon name="folder" />
          {t(locale, "importMid")}
        </button>
        <button className="minor" type="button" disabled={loading} onClick={onExport}>
          <Icon name="download" />
          {t(locale, "exportMid")}
        </button>
        <button className="primary" type="button" disabled={loading} onClick={onPublish}>
          <Icon name="up" />
          {t(locale, "navUpload")}
        </button>
      </div>
      <button
        type="button"
        className="ib smProject"
        aria-label={t(locale, "projectActions")}
        onClick={(e) => openTool("actions", e.currentTarget)}
      >
        <Icon name="menu" />
      </button>
      <AccountMenu beforeSignIn={beforeSignIn} onImport={onImport} />
    </header>
  );
}
