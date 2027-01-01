"use client";

import { useCallback, useId, useState, type ReactNode, type RefObject } from "react";
import { CurrentUser, useAccountSession, useCurrentUser } from "@/hooks/use-current-user";
import {
  DisplayContext,
  useDisplaySettings,
  useLocale,
  type InitialDisplay,
} from "@/hooks/use-preferences";
import { MidiImportContext, type MidiImport } from "@/hooks/use-midi-import";
import { Notifications } from "@/components/ui/notifications";
import { preventRepeatEnter } from "@/components/ui/panel-activation";
import { t } from "@/lib/i18n";

export function AppProviders({
  initial,
  children,
}: {
  initial: InitialDisplay;
  children: ReactNode;
}) {
  const display = useDisplaySettings(initial);
  const session = useAccountSession();
  const [incoming, setIncoming] = useState<MidiImport | null>(null);
  return (
    <CurrentUser value={session}>
      <DisplayContext value={display}>
        <MidiImportContext value={{ incoming, setIncoming }}>
          <a className="skip" href="#body">
            {t(display.locale, "skipContent")}
          </a>
          <Notifications
            failedSignOut={session.problem === "signOutFailed" ? session.signOutVersion : null}
          >
            {children}
          </Notifications>
        </MidiImportContext>
      </DisplayContext>
    </CurrentUser>
  );
}

export function AccountProblem({
  retryTarget,
  inModal,
}: {
  retryTarget?: RefObject<HTMLElement | null>;
  inModal?: boolean;
}) {
  const locale = useLocale();
  const { problem, loading, retry, signOut } = useCurrentUser();
  const descriptionId = useId();
  const retryButton = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) return;
      return () => {
        if (document.activeElement === button) retryTarget?.current?.focus({ preventScroll: true });
      };
    },
    [retryTarget],
  );
  if (!problem) return null;
  const reset = problem === "sessionExpired" || problem === "signOutFailed";
  return (
    <div className="info">
      {loading ? (
        <output id={descriptionId}>{t(locale, "loading")}</output>
      ) : (
        <p id={descriptionId} role={problem === "signOutFailed" && !inModal ? undefined : "alert"}>
          {t(locale, problem)}
        </p>
      )}
      <button
        ref={retryButton}
        type="button"
        className="minor"
        aria-describedby={descriptionId}
        aria-disabled={loading || undefined}
        onKeyDown={preventRepeatEnter}
        onClick={loading ? undefined : reset ? signOut : retry}
      >
        {t(locale, reset ? "signOut" : "tryAgain")}
      </button>
    </div>
  );
}
