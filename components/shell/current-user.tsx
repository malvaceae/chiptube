"use client";

import { useState, type ReactNode } from "react";
import { CurrentUser, useAccountSession, useCurrentUser } from "@/hooks/use-current-user";
import {
  DisplayContext,
  useDisplaySettings,
  useLocale,
  type InitialDisplay,
} from "@/hooks/use-preferences";
import { MidiImportContext, type MidiImport } from "@/hooks/use-midi-import";
import { Notifications } from "@/components/ui/notifications";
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
          <Notifications>{children}</Notifications>
        </MidiImportContext>
      </DisplayContext>
    </CurrentUser>
  );
}

export function AccountProblem() {
  const locale = useLocale();
  const { problem, retry, signOut } = useCurrentUser();
  if (!problem) return null;
  const reset = problem === "sessionExpired" || problem === "signOutFailed";
  return (
    <div className="info">
      <p role="alert">{t(locale, problem)}</p>
      <button type="button" className="minor" onClick={reset ? signOut : retry}>
        {t(locale, reset ? "signOut" : "tryAgain")}
      </button>
    </div>
  );
}
