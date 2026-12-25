"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BrandIcon } from "@/components/brand-icon";
import { useCurrentUser } from "@/components/use-auth";
import {
  setLocalePreference,
  setThemePreference,
  useLocale,
  useTheme,
} from "@/components/use-preferences";
import { t } from "@/lib/i18n";

export function SiteHeader() {
  const pathname = usePathname();
  const { authState, user, loading, signIn, signOut } = useCurrentUser();
  const locale = useLocale();
  const theme = useTheme();

  const isHome = pathname === "/";
  const isStudio = pathname === "/studio";
  const isUpload = pathname === "/upload";

  return (
    <header className="sticky top-0 z-20 border-b border-border bg-surface">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex items-center gap-4 sm:gap-5">
          <Link
            href="/"
            className="flex items-center gap-2.5 rounded-control text-text transition-opacity hover:opacity-90"
          >
            <BrandIcon className="size-7 shrink-0" />
            <span className="font-accent text-base tracking-wide">ChipTube</span>
          </Link>

          <nav aria-label="Main navigation" className="flex items-center gap-1">
            <Link
              href="/"
              aria-current={isHome ? "page" : undefined}
              className={`flex items-center gap-2 rounded-control border px-2.5 py-1.5 text-sm font-medium transition-colors sm:px-3 ${
                isHome
                  ? "border-border bg-elevated text-text"
                  : "border-transparent text-text-muted hover:border-border hover:bg-elevated hover:text-text"
              }`}
            >
              <span
                className={`size-1.5 rounded-full ${isHome ? "bg-accent" : "bg-border"}`}
                aria-hidden="true"
              />
              {t(locale, "navHome")}
            </Link>
            <Link
              href="/studio"
              aria-current={isStudio ? "page" : undefined}
              className={`flex items-center gap-2 rounded-control border px-2.5 py-1.5 text-sm font-medium transition-colors sm:px-3 ${
                isStudio
                  ? "border-border bg-elevated text-text"
                  : "border-transparent text-text-muted hover:border-border hover:bg-elevated hover:text-text"
              }`}
            >
              <span
                className={`size-1.5 rounded-full ${isStudio ? "bg-track-4" : "bg-border"}`}
                aria-hidden="true"
              />
              {t(locale, "navStudio")}
            </Link>
            <Link
              href="/upload"
              aria-current={isUpload ? "page" : undefined}
              className={`flex items-center gap-2 rounded-control border px-2.5 py-1.5 text-sm font-medium transition-colors sm:px-3 ${
                isUpload
                  ? "border-border bg-elevated text-text"
                  : "border-transparent text-text-muted hover:border-border hover:bg-elevated hover:text-text"
              }`}
            >
              <span
                className={`size-1.5 rounded-full ${isUpload ? "bg-track-2" : "bg-border"}`}
                aria-hidden="true"
              />
              {t(locale, "navUpload")}
            </Link>
          </nav>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="Toggle language"
            onClick={() => setLocalePreference(locale === "en" ? "ja" : "en")}
            className="cursor-pointer rounded-control border border-border bg-canvas px-2 py-1.5 font-mono text-[11px] text-text-muted transition-colors hover:border-accent/60 hover:text-text"
          >
            {locale === "en" ? "EN" : "JA"}
          </button>

          <button
            type="button"
            aria-label="Toggle color theme"
            onClick={() => setThemePreference(theme === "dark" ? "light" : "dark")}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-control border border-border bg-canvas px-2 py-1.5 font-mono text-[11px] text-text-muted transition-colors hover:border-accent/60 hover:text-text"
          >
            <span
              className={`size-1.5 rounded-full ${theme === "dark" ? "bg-accent" : "bg-track-2"}`}
              aria-hidden="true"
            />
            <span className="hidden sm:inline">{theme === "dark" ? "DARK" : "LIGHT"}</span>
          </button>

          {loading ? (
            <span className="h-8 w-20 rounded-control border border-border bg-elevated" />
          ) : authState?.state === "signedIn" ? (
            <div className="flex items-center gap-2">
              <Link
                href="/settings"
                className="hidden items-center gap-1.5 rounded-control border border-border bg-canvas px-2.5 py-1 text-xs text-text transition-colors hover:border-accent/60 md:inline-flex"
              >
                <span className="size-1.5 rounded-full bg-track-5" aria-hidden="true" />
                {user?.displayName ?? authState.user?.username ?? t(locale, "navSettings")}
              </Link>
              <Link
                href="/settings"
                className="rounded-control border border-border bg-elevated px-2.5 py-1.5 text-xs font-medium text-text md:hidden"
              >
                {t(locale, "navSettings")}
              </Link>
              <button
                type="button"
                onClick={() => void signOut()}
                className="cursor-pointer rounded-control border border-border bg-elevated px-3 py-1.5 text-xs font-medium text-text-muted transition-colors hover:text-text"
              >
                {t(locale, "signOut")}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={signIn}
              className="cursor-pointer rounded-control bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90"
            >
              {t(locale, "signIn")}
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
