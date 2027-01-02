"use client";

import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef } from "react";
import { AccountProblem } from "@/components/shell/current-user";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Likes } from "./likes";
import { Profile } from "./profile";
import { Uploads } from "./uploads";

const tabs = [
  ["tunes", "tabMyTunes"],
  ["likes", "tabLikes"],
  ["profile", "tabProfile"],
] as const;

export function SettingsPanel({ tab }: { tab: (typeof tabs)[number][0] }) {
  const locale = useLocale();
  const { user, loading, problem, signIn } = useCurrentUser();
  const router = useRouter();
  const body = useRef<HTMLElement>(null);
  function focusBody() {
    window.scrollTo(0, 0);
    body.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(focusBody, [tab]);
  return (
    <main
      id="body"
      className={tab === "profile" ? "frame subpage settingsProfile" : "frame subpage"}
      tabIndex={-1}
      ref={body}
    >
      <h1>{t(locale, "navSettings")}</h1>
      {problem ? (
        <AccountProblem retryTarget={body} />
      ) : loading ? (
        <output>{t(locale, "loading")}</output>
      ) : !user ? (
        <div className="narrow stack">
          <p>{t(locale, "signInToSettings")}</p>
          <button type="button" className="primary" onClick={() => signIn()}>
            {t(locale, "signIn")}
          </button>
        </div>
      ) : !user.deleting ? (
        <>
          <fieldset aria-label={t(locale, "settingsTabs")} className="line stabs">
            {tabs.map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="chip"
                aria-pressed={tab === id}
                onClick={() => {
                  if (tab === id) focusBody();
                  router.push("/settings?tab=" + id, { scroll: false });
                }}
              >
                {t(locale, label)}
              </button>
            ))}
          </fieldset>
          {tab === "likes" ? (
            <Likes key={user.id} id={user.id} />
          ) : tab === "tunes" ? (
            <Uploads key={user.id} id={user.id} />
          ) : null}
        </>
      ) : null}
      {!problem && !loading && user && (user.deleting || tab === "profile") && (
        <Profile key={user.id} user={user} />
      )}
    </main>
  );
}
