"use client";
import { useRouter } from "next/navigation";
import { useCurrentUser } from "@/hooks/use-current-user";
import { AccountProblem } from "@/components/shell/current-user";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Uploads } from "./uploads";
import { Likes } from "./likes";
import { Profile } from "./profile";

const tabs = { tunes: "tabMyTunes", likes: "tabLikes", profile: "tabProfile" } as const;
export function SettingsPanel({ tab }: { tab: keyof typeof tabs }) {
  const { user, loading, problem, signIn } = useCurrentUser();
  const locale = useLocale();
  const router = useRouter();
  return (
    <main id="body" className="frame subpage" tabIndex={-1}>
      <h1>{t(locale, "navSettings")}</h1>
      {loading ? (
        <output>{t(locale, "loading")}</output>
      ) : problem ? (
        <AccountProblem />
      ) : !user ? (
        <div className="narrow stack">
          <p>{t(locale, "signInToSettings")}</p>
          <button type="button" className="primary" onClick={signIn}>
            {t(locale, "signIn")}
          </button>
        </div>
      ) : user.deleting ? (
        <Profile key={user.id} user={user} />
      ) : (
        <>
          <fieldset aria-label={t(locale, "settingsTabs")} className="line stabs">
            {(["tunes", "likes", "profile"] as const).map((mode) => (
              <button
                type="button"
                className="chip"
                key={mode}
                aria-pressed={tab === mode}
                onClick={() => router.push("/settings?tab=" + mode, { scroll: false })}
              >
                {t(locale, tabs[mode])}
              </button>
            ))}
          </fieldset>
          {tab === "tunes" ? (
            <Uploads key={user.id} user={user} />
          ) : tab === "likes" ? (
            <Likes key={user.id} id={user.id} />
          ) : (
            <Profile key={user.id} user={user} />
          )}
        </>
      )}
    </main>
  );
}
