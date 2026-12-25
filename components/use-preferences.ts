"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { Locale, ThemeMode } from "@/lib/i18n";

const LOCALE_KEY = "chiptube:locale";
const THEME_KEY = "chiptube:theme";
const PREF_EVENT = "chiptube:preferences";

function subscribePreferences(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => cb();
  window.addEventListener("storage", handler);
  window.addEventListener(PREF_EVENT, handler);
  return () => {
    window.removeEventListener("storage", handler);
    window.removeEventListener(PREF_EVENT, handler);
  };
}

function readLocale(): Locale {
  if (typeof window === "undefined") return "en";
  try {
    return window.localStorage.getItem(LOCALE_KEY) === "ja" ? "ja" : "en";
  } catch {
    return "en";
  }
}

function readTheme(): ThemeMode {
  if (typeof window === "undefined") return "dark";
  try {
    return window.localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

export function setLocalePreference(next: Locale): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCALE_KEY, next);
  } catch {
    // storage unavailable
  }
  document.documentElement.lang = next;
  window.dispatchEvent(new Event(PREF_EVENT));
}

export function setThemePreference(next: ThemeMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(THEME_KEY, next);
  } catch {
    // storage unavailable
  }
  if (next === "light") {
    document.documentElement.dataset.theme = "light";
  } else {
    delete document.documentElement.dataset.theme;
  }
  window.dispatchEvent(new Event(PREF_EVENT));
}

export function useLocale(): Locale {
  const locale = useSyncExternalStore<Locale>(subscribePreferences, readLocale, () => "en");

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  return locale;
}

export function useTheme(): ThemeMode {
  const theme = useSyncExternalStore<ThemeMode>(subscribePreferences, readTheme, () => "dark");

  useEffect(() => {
    if (theme === "light") {
      document.documentElement.dataset.theme = "light";
    } else {
      delete document.documentElement.dataset.theme;
    }
  }, [theme]);

  return theme;
}
