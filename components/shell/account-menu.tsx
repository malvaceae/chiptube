import { useId, useRef } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import { t } from "@/lib/i18n";
import { useCurrentUser } from "./current-user";
import { setLocalePreference, setThemePreference, useLocale, useTheme } from "./preferences";

const themes = [
  ["dark", "themeDark"],
  ["light", "themeLight"],
  ["system", "themeSystem"],
] as const;
const languages = [
  ["en", "English"],
  ["ja", "日本語"],
] as const;

export function AccountMenu() {
  const { problem, retry, user, loading, signIn, signOut } = useCurrentUser();
  const locale = useLocale();
  const theme = useTheme();
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const label = t(locale, "accountMenu");
  const close = () => menu.current?.hidePopover();
  const needsSignOut = problem === "sessionExpired" || problem === "signOutFailed";
  const initial = user && Array.from(user.displayName.trim())[0];

  return (
    <>
      <button
        type="button"
        ref={trigger}
        popoverTarget={menuId}
        aria-label={problem ? `${label} · ${t(locale, problem)}` : label}
        title={label}
        className={`button button-icon shrink-0 ${problem ? "button-danger" : "button-quiet"}`}
      >
        {problem ? (
          <Icon name="alert" />
        ) : initial ? (
          <span
            aria-hidden="true"
            className="grid size-7 place-items-center rounded-control bg-elevated text-accent"
          >
            {initial}
          </span>
        ) : (
          <Icon name="user" />
        )}
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        className="account-menu"
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (next && !event.currentTarget.contains(next) && next !== trigger.current) close();
        }}
      >
        <div className="mb-3 border-b border-border pb-3">
          {loading ? (
            <output>{t(locale, "loading")}</output>
          ) : problem ? (
            <div className="space-y-2">
              <p role="alert" className="text-danger">
                {t(locale, problem)}
              </p>
              <button
                type="button"
                className="button w-full"
                onClick={needsSignOut ? signOut : retry}
              >
                {t(locale, needsSignOut ? "signOut" : "tryAgain")}
              </button>
            </div>
          ) : user ? (
            <>
              <p className="font-semibold">{user.displayName}</p>
              {user.username && <p className="mb-2 text-xs text-text-muted">@{user.username}</p>}
              <div className="grid">
                {user.username && (
                  <Link
                    href={`/users/${encodeURIComponent(user.username)}`}
                    onClick={close}
                    className="button button-quiet justify-start"
                  >
                    {t(locale, "navMyChannel")}
                  </Link>
                )}
                <Link
                  href="/settings?tab=likes"
                  onClick={close}
                  className="button button-quiet justify-start"
                >
                  {t(locale, "navLikedTunes")}
                </Link>
                <Link
                  href="/settings"
                  onClick={close}
                  className="button button-quiet justify-start"
                >
                  {t(locale, "navSettings")}
                </Link>
              </div>
            </>
          ) : (
            <button type="button" onClick={signIn} className="button button-primary w-full">
              {t(locale, "signIn")}
            </button>
          )}
        </div>
        <fieldset className="grid grid-cols-3 gap-1">
          <legend className="mb-2 text-xs font-semibold text-text-muted">
            {t(locale, "themeLabel")}
          </legend>
          {themes.map(([id, key]) => (
            <button
              key={id}
              type="button"
              className="button button-compact"
              aria-pressed={theme === id}
              onClick={() => setThemePreference(id)}
            >
              {t(locale, key)}
            </button>
          ))}
        </fieldset>
        <fieldset className="mt-3 grid grid-cols-2 gap-1">
          <legend className="mb-2 text-xs font-semibold text-text-muted">
            {t(locale, "languageLabel")}
          </legend>
          {languages.map(([code, name]) => (
            <button
              type="button"
              key={code}
              lang={code}
              className="button button-compact"
              aria-pressed={locale === code}
              onClick={() => setLocalePreference(code)}
            >
              {name}
            </button>
          ))}
        </fieldset>
        {user && !problem && (
          <button
            type="button"
            onClick={() => void signOut()}
            className="button button-quiet mt-3 w-full"
          >
            {t(locale, "signOut")}
          </button>
        )}
      </div>
    </>
  );
}
