"use client";

import { Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { feedHref, parseTuneSearch } from "@/lib/tune-search";
import { BrandIcon } from "@/components/brand-icon";
import { useCurrentUser } from "@/components/use-auth";
import {
  setLocalePreference,
  setThemePreference,
  useLocale,
  useTheme,
} from "@/components/use-preferences";
import { t, type Locale, type ThemeMode } from "@/lib/i18n";

function HeaderSearchInput({ initialQuery }: { initialQuery: string }) {
  const router = useRouter();
  const locale = useLocale();
  const params = useSearchParams();
  const path = usePathname();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [text, setText] = useState(initialQuery);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const search = parseTuneSearch(text, path === "/" ? params.getAll("tag") : []);
    inputRef.current?.setCustomValidity(search ? "" : t(locale, "invalidSearch"));
    if (!search) {
      inputRef.current?.reportValidity();
      return;
    }
    const sort = path === "/" ? params.get("sort") : null;
    setText(search.query);
    router.push(
      feedHref({ ...search, sort: sort === "popular" || sort === "latest" ? sort : undefined }),
    );
  };

  return (
    <form noValidate onSubmit={handleSubmit} className="relative flex w-full max-w-md items-center">
      <input
        ref={inputRef}
        type="search"
        value={text}
        onChange={(e) => {
          e.target.setCustomValidity("");
          setText(e.target.value);
        }}
        placeholder={t(locale, "searchPlaceholder")}
        aria-label={t(locale, "searchButton")}
        className="w-full rounded-control border border-border bg-canvas py-1.5 pr-16 pl-3 text-xs text-text placeholder:text-text-muted focus:border-accent/70 focus:outline-none"
      />
      <button
        type="submit"
        className="absolute right-1 cursor-pointer rounded-[3px] border border-border bg-elevated px-2 py-0.5 text-[11px] font-medium text-text-muted transition-colors hover:border-accent/60 hover:text-text"
      >
        {t(locale, "searchButton")}
      </button>
    </form>
  );
}

function HeaderSearchWithParams() {
  const searchParams = useSearchParams();
  const q = searchParams.get("q") ?? "";
  return <HeaderSearchInput key={q} initialQuery={q} />;
}

export function SiteHeader() {
  const pathname = usePathname();
  const { problem, retry, user, loading, signIn, signOut } = useCurrentUser();
  const locale = useLocale();
  const theme = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const isHome = pathname === "/";
  const isStudio = pathname === "/studio";
  const isUpload = pathname === "/upload";
  const signedIn = Boolean(user);
  const displayName = user?.displayName ?? t(locale, "navSettings");
  const initialLetter = displayName.trim().charAt(0).toUpperCase() || "C";

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-surface">
      <div
        className={`flex h-14 items-center justify-between gap-3 ${
          isStudio ? "w-full px-3 sm:px-4" : "mx-auto max-w-[1600px] px-4 sm:px-6"
        }`}
      >
        <div className="flex shrink-0 items-center gap-3 sm:gap-4">
          <Link
            href="/"
            className="flex items-center gap-2 rounded-control text-text transition-opacity hover:opacity-90"
          >
            <BrandIcon className="size-7 shrink-0" />
            <span className="font-accent text-sm tracking-wide sm:text-base">ChipTube</span>
          </Link>

          <nav aria-label="Main navigation" className="flex items-center gap-1">
            <Link
              href="/"
              aria-current={isHome ? "page" : undefined}
              className={`flex items-center gap-1.5 rounded-control border px-2.5 py-1.5 text-xs font-medium transition-colors sm:text-sm ${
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
              className={`flex items-center gap-1.5 rounded-control border px-2.5 py-1.5 text-xs font-medium transition-colors sm:text-sm ${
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
          </nav>
        </div>

        <div className="hidden flex-1 justify-center px-2 md:flex">
          <Suspense fallback={<div className="h-8 w-full max-w-md rounded-control bg-canvas" />}>
            <HeaderSearchWithParams />
          </Suspense>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            aria-label={t(locale, "searchButton")}
            onClick={() => setMobileSearchOpen((v) => !v)}
            className="cursor-pointer rounded-control border border-border bg-canvas px-2 py-1.5 text-xs text-text-muted hover:text-text md:hidden"
          >
            ⌕
          </button>

          <Link
            href="/upload"
            aria-current={isUpload ? "page" : undefined}
            className={`inline-flex items-center gap-1.5 rounded-control border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              isUpload
                ? "border-accent bg-elevated text-accent"
                : "border-border bg-elevated text-text hover:border-accent/60"
            }`}
          >
            <span className="font-mono text-accent" aria-hidden="true">
              +
            </span>
            <span className="hidden sm:inline">{t(locale, "navUpload")}</span>
          </Link>

          <div ref={menuRef} className="relative flex items-center gap-2">
            {loading ? (
              <span className="h-8 w-20 rounded-control border border-border bg-elevated" />
            ) : problem ? (
              <>
                <output>{t(locale, problem)}</output>
                {problem === "sessionExpired" || problem === "signOutFailed" ? (
                  <button type="button" onClick={() => void signOut()}>
                    {t(locale, "signOut")}
                  </button>
                ) : (
                  <button type="button" onClick={retry}>
                    {t(locale, "tryAgain")}
                  </button>
                )}
              </>
            ) : signedIn ? (
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-2 rounded-control border border-border bg-canvas px-2 py-1 text-xs text-text transition-colors hover:border-accent/60"
              >
                <span className="inline-flex size-6 items-center justify-center rounded-[3px] bg-elevated font-mono text-[11px] font-semibold text-accent">
                  {initialLetter}
                </span>
                <span className="hidden max-w-28 truncate sm:inline">{displayName}</span>
                <span className="font-mono text-[10px] text-text-muted" aria-hidden="true">
                  ▾
                </span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  aria-label="Display preferences"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen((v) => !v)}
                  className="cursor-pointer rounded-control border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-text-muted transition-colors hover:border-accent/60 hover:text-text"
                >
                  ⋮
                </button>
                <button
                  type="button"
                  onClick={signIn}
                  className="cursor-pointer rounded-control bg-accent px-3 py-1.5 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90"
                >
                  {t(locale, "signIn")}
                </button>
              </>
            )}

            {menuOpen && (
              <div
                role="menu"
                className="absolute top-full right-0 z-40 mt-2 w-60 rounded-panel border border-border bg-surface p-2 shadow-xl"
              >
                {signedIn && (
                  <div className="mb-2 border-b border-border px-2 pb-2">
                    <div className="truncate text-xs font-semibold text-text">{displayName}</div>
                    {user?.username && (
                      <div className="truncate font-mono text-[11px] text-text-muted">
                        @{user.username}
                      </div>
                    )}
                    <div className="mt-2 flex flex-col gap-0.5">
                      {user?.username && (
                        <Link
                          href={`/users/${encodeURIComponent(user.username)}`}
                          onClick={() => setMenuOpen(false)}
                          className="rounded-control px-2 py-1.5 text-xs text-text hover:bg-elevated"
                        >
                          {t(locale, "navMyChannel")}
                        </Link>
                      )}
                      <Link
                        href="/settings?tab=likes"
                        onClick={() => setMenuOpen(false)}
                        className="rounded-control px-2 py-1.5 text-xs text-text hover:bg-elevated"
                      >
                        {t(locale, "navLikedTunes")}
                      </Link>
                      <Link
                        href="/settings"
                        onClick={() => setMenuOpen(false)}
                        className="rounded-control px-2 py-1.5 text-xs text-text hover:bg-elevated"
                      >
                        {t(locale, "navSettings")}
                      </Link>
                    </div>
                  </div>
                )}

                <div className="space-y-2 px-2 py-1">
                  <div>
                    <div className="mb-1 font-mono text-[10px] text-text-muted">
                      {t(locale, "themeLabel")}
                    </div>
                    <div className="grid grid-cols-3 gap-1 rounded-control border border-border bg-canvas p-0.5">
                      {(
                        [
                          { id: "dark", label: t(locale, "themeDark") },
                          { id: "light", label: t(locale, "themeLight") },
                          { id: "system", label: t(locale, "themeSystem") },
                        ] as { id: ThemeMode; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setThemePreference(opt.id)}
                          className={`cursor-pointer rounded-[3px] py-1 text-[11px] font-medium transition-colors ${
                            theme === opt.id
                              ? "bg-elevated text-accent"
                              : "text-text-muted hover:text-text"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1 font-mono text-[10px] text-text-muted">
                      {t(locale, "languageLabel")}
                    </div>
                    <div className="grid grid-cols-2 gap-1 rounded-control border border-border bg-canvas p-0.5">
                      {(
                        [
                          { id: "en", label: "English" },
                          { id: "ja", label: "日本語" },
                        ] as { id: Locale; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setLocalePreference(opt.id)}
                          className={`cursor-pointer rounded-[3px] py-1 text-[11px] font-medium transition-colors ${
                            locale === opt.id
                              ? "bg-elevated text-accent"
                              : "text-text-muted hover:text-text"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {signedIn && (
                  <div className="mt-2 border-t border-border pt-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        void signOut();
                      }}
                      className="w-full cursor-pointer rounded-control px-2 py-1.5 text-left text-xs text-danger hover:bg-elevated"
                    >
                      {t(locale, "signOut")}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {mobileSearchOpen && (
        <div className="border-t border-border bg-surface px-4 py-2 md:hidden">
          <Suspense fallback={<div className="h-8 w-full rounded-control bg-canvas" />}>
            <HeaderSearchWithParams />
          </Suspense>
        </div>
      )}
    </header>
  );
}
