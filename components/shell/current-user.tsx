"use client";
import { useState, type ReactNode } from "react";
import { CurrentUser, useAccountSession, useCurrentUser } from "@/hooks/use-current-user";
import {
  DisplayContext,
  useDisplaySettings,
  useLocale,
  type InitialDisplay,
} from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Notifications } from "@/components/ui/notifications";
import { MidiImportContext, type MidiImport } from "@/hooks/use-midi-import";
export function AppProviders({
  initial,
  children,
}: {
  initial: InitialDisplay;
  children: ReactNode;
}) {
  const account = useAccountSession(),
    display = useDisplaySettings(initial);
  const [incoming, setIncoming] = useState<MidiImport | null>(null);
  return (
    <DisplayContext value={display}>
      <CurrentUser value={account}>
        <MidiImportContext value={{ incoming, setIncoming }}>
          <a href="#body" className="skip">
            {t(display.locale, "skipContent")}
          </a>
          <Notifications>{children}</Notifications>
        </MidiImportContext>
      </CurrentUser>
    </DisplayContext>
  );
}

export function AccountProblem() {
  const { problem, retry, signOut } = useCurrentUser();
  const locale = useLocale();
  if (!problem) return null;
  const reset = problem === "sessionExpired" || problem === "signOutFailed";
  return (
    <div className="stack">
      <p role="alert">{t(locale, problem)}</p>
      <button type="button" className="minor" onClick={reset ? signOut : retry}>
        {t(locale, reset ? "signOut" : "tryAgain")}
      </button>
    </div>
  );
}
