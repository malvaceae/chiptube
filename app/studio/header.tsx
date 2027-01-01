import { useLayoutEffect, useRef, useState } from "react";
import { studioViewport } from "@/lib/studio/grid";
import { Logo } from "@/components/shell/logo";
import { AccountMenu } from "@/components/shell/account-menu";
import { Icon } from "@/components/ui/icon";
import { panelActivation } from "@/components/ui/panel-activation";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { focusOtherEditTrigger, ToolItem, toolTrigger, type OpenTool } from "./tool-panel";

interface ProjectActions {
  onProjects: () => void;
  onImport: () => void;
  onExport: () => void;
  onPublish: () => void;
  loading: boolean;
}

function useRollExpansion(editorKey: number) {
  const eligibility = useRef<HTMLSpanElement>(null);
  const [available, setAvailable] = useState(false);
  const [expandedFor, setExpandedFor] = useState<number | null>(null);
  const requested = expandedFor === editorKey;
  useLayoutEffect(() => {
    const controller = new AbortController();
    let frame = 0;
    const probe = eligibility.current!;
    let viewport: { width: number; height: number; fits: boolean } | undefined;
    function measure() {
      const active = document.activeElement;
      // 入力中の縮小では画面の適合判定だけを保持し、ポインターの変更は反映する。
      viewport = studioViewport(
        viewport,
        { width: innerWidth, height: innerHeight, fits: probe.offsetWidth > 0 },
        !!active?.matches("input, textarea, select, [contenteditable=true]"),
      );
      const next = viewport.fits && probe.offsetHeight > 0;
      // 回転で拡大表示に戻るとき、入力中の欄を隠すと意図せず確定してしまう。
      if (
        next &&
        requested &&
        active?.closest(".tools .numbers, .workTop .project, .workTop .logo")
      ) {
        active.addEventListener("blur", afterBlur, { once: true, signal: controller.signal });
        return;
      }
      if (!next && active?.matches(".expandRoll")) {
        document.querySelector<HTMLElement>(".notes")?.focus({ preventScroll: true });
      } else if (active instanceof HTMLButtonElement && !active.offsetWidth) {
        focusOtherEditTrigger(active);
      }
      setAvailable(next);
    }
    function afterBlur() {
      frame = requestAnimationFrame(measure);
    }
    measure();
    window.addEventListener("resize", measure, { signal: controller.signal });
    const observer = new ResizeObserver(measure);
    observer.observe(probe);
    return () => {
      observer.disconnect();
      controller.abort();
      cancelAnimationFrame(frame);
    };
  }, [requested]);
  const expanded = available && requested;
  return {
    eligibility,
    available,
    expanded,
    toggle: () => setExpandedFor(expanded ? null : editorKey),
  };
}

export function StudioHeader({
  editorKey,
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
  editorKey: number;
  title: string;
  saved: boolean | null;
  saving: boolean;
  source: string | null;
  beforeSignIn: () => Promise<boolean>;
  openTool: OpenTool;
}) {
  const locale = useLocale();
  const { eligibility, available, expanded, toggle } = useRollExpansion(editorKey);
  const expandLabel = t(locale, expanded ? "restoreStudio" : "expandRoll");
  const state = loading
    ? "studioOpening"
    : saved
      ? "studioSaved"
      : saving
        ? "studioSaving"
        : source
          ? "studioSource"
          : "studioUnsaved";
  return (
    <header className={expanded ? "workTop line expanded" : "workTop line"}>
      <span ref={eligibility} className="expandRollEligibility" aria-hidden="true" />
      <Logo />
      <div className="project line grow">
        <button
          type="button"
          className="projname"
          aria-label={t(locale, "studioProjects")}
          title={t(locale, "studioProjects")}
          {...panelActivation}
          onClick={onProjects}
        >
          <b>{title || t(locale, "studioUntitled")}</b>
          <Icon name="down" size={15} />
        </button>
        <span
          className={
            state === "studioUnsaved"
              ? "saved warn"
              : state === "studioSaved"
                ? "saved success"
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
        <button type="button" className="txtBtn" {...panelActivation} onClick={onImport}>
          <Icon name="folder" />
          {t(locale, "importMid")}
        </button>
        <button
          type="button"
          className="minor"
          disabled={loading}
          {...panelActivation}
          onClick={onExport}
        >
          <Icon name="download" />
          {t(locale, "exportMid")}
        </button>
        <button
          type="button"
          className="primary"
          disabled={loading}
          {...panelActivation}
          onClick={onPublish}
        >
          <Icon name="up" />
          {t(locale, "navUpload")}
        </button>
      </div>
      {available && (
        <button
          type="button"
          className="ib expandRoll"
          title={expandLabel}
          aria-label={expandLabel}
          aria-expanded={expanded}
          aria-controls="body"
          onKeyDown={(event) => {
            if (event.repeat && event.key === "Enter") event.preventDefault();
          }}
          onClick={toggle}
        >
          <Icon name={expanded ? "contract" : "expand"} />
        </button>
      )}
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
      <ToolItem opensPanel icon="folder" label={t(locale, "studioProjects")} onClick={onProjects} />
      <ToolItem opensPanel icon="folder" label={t(locale, "importMid")} onClick={onImport} />
      <ToolItem
        opensPanel
        icon="download"
        label={t(locale, "writeMidi")}
        onClick={onExport}
        disabled={loading}
      />
      <ToolItem
        opensPanel
        icon="up"
        label={t(locale, "navUpload")}
        onClick={onPublish}
        disabled={loading}
      />
      <ToolItem opensPanel icon="waves" label={t(locale, "howTo")} onClick={onHelp} />
    </div>
  );
}
