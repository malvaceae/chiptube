"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { Locale, ResolvedTheme, ThemeMode } from "@/lib/i18n";

const LOCALE_KEY = "chiptube:locale";
const THEME_KEY = "chiptube:theme";
const PREF_EVENT = "chiptube:preferences";

function subscribePreferences(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => cb();
  const mq = window.matchMedia("(prefers-color-scheme: light)");
  window.addEventListener("storage", handler);
  window.addEventListener(PREF_EVENT, handler);
  mq.addEventListener("change", handler);
  return () => {
    window.removeEventListener("storage", handler);
    window.removeEventListener(PREF_EVENT, handler);
    mq.removeEventListener("change", handler);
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
    const raw = window.localStorage.getItem(THEME_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") return raw;
    return "dark";
  } catch {
    return "dark";
  }
}

function resolveThemeValue(mode: ThemeMode): ResolvedTheme {
  if (mode === "light") return "light";
  if (mode === "dark") return "dark";
  if (typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: light)").matches) {
    return "light";
  }
  return "dark";
}

function readResolvedTheme(): ResolvedTheme {
  return resolveThemeValue(readTheme());
}

function applyResolvedTheme(resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  if (resolved === "light") {
    document.documentElement.dataset.theme = "light";
  } else {
    delete document.documentElement.dataset.theme;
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
  applyResolvedTheme(resolveThemeValue(next));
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
  const resolved = useSyncExternalStore<ResolvedTheme>(
    subscribePreferences,
    readResolvedTheme,
    () => "dark",
  );

  useEffect(() => {
    applyResolvedTheme(resolved);
  }, [resolved]);

  return theme;
}

export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore<ResolvedTheme>(subscribePreferences, readResolvedTheme, () => "dark");
}
