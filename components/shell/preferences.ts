"use client";

import { useSyncExternalStore } from "react";
import type { Locale, ResolvedTheme, ThemeMode } from "@/lib/i18n";

const LOCALE_KEY = "chiptube:locale";
const THEME_KEY = "chiptube:theme";
const listeners = new Set<() => void>();
let scheme: MediaQueryList | undefined;
let locale: Locale = "en";
let theme: ThemeMode = "dark";
let color: ResolvedTheme = "dark";

function apply(nextLocale: Locale, nextTheme: ThemeMode) {
  const resolved = nextTheme === "system" ? (scheme?.matches ? "light" : "dark") : nextTheme;
  const changed = nextLocale !== locale || nextTheme !== theme || resolved !== color;
  locale = nextLocale;
  theme = nextTheme;
  color = resolved;
  const root = document.documentElement;
  root.lang = locale;
  if (color === "light") root.dataset.theme = color;
  else delete root.dataset.theme;
  if (changed) for (const notify of listeners) notify();
}

function readPreferences() {
  let savedLocale: string | null;
  let savedTheme: string | null;
  try {
    savedLocale = localStorage.getItem(LOCALE_KEY);
    savedTheme = localStorage.getItem(THEME_KEY);
  } catch {
    apply(locale, theme);
    return;
  }
  apply(
    savedLocale === "ja" ? "ja" : "en",
    savedTheme === "light" || savedTheme === "system" ? savedTheme : "dark",
  );
}

function onColorChange() {
  if (theme === "system") apply(locale, theme);
}

function onStorage(event: StorageEvent) {
  if (event.key === null) readPreferences();
  if (event.key === LOCALE_KEY) apply(event.newValue === "ja" ? "ja" : "en", theme);
  if (event.key === THEME_KEY)
    apply(
      locale,
      event.newValue === "light" || event.newValue === "system" ? event.newValue : "dark",
    );
}

function subscribe(notify: () => void) {
  if (!listeners.size) {
    scheme = window.matchMedia("(prefers-color-scheme: light)");
    scheme.addEventListener("change", onColorChange);
    window.addEventListener("storage", onStorage);
    readPreferences();
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (listeners.size) return;
    window.removeEventListener("storage", onStorage);
    scheme?.removeEventListener("change", onColorChange);
    scheme = undefined;
  };
}

function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 保存を拒否された場合も開いているタブの選択を維持する。
    return;
  }
}

export function setLocalePreference(next: Locale) {
  apply(next, theme);
  remember(LOCALE_KEY, next);
}

export function setThemePreference(next: ThemeMode) {
  apply(locale, next);
  remember(THEME_KEY, next);
}

export function useLocale(): Locale {
  return useSyncExternalStore<Locale>(
    subscribe,
    () => locale,
    () => "en",
  );
}
export function useTheme(): ThemeMode {
  return useSyncExternalStore<ThemeMode>(
    subscribe,
    () => theme,
    () => "dark",
  );
}
export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore<ResolvedTheme>(
    subscribe,
    () => color,
    () => "dark",
  );
}
