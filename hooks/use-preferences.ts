"use client";
import { createContext, useContext, useState, useLayoutEffect, useCallback } from "react";
import { DISPLAY_COOKIE, preferences } from "@/components/shell/preferences";
import type { Locale, ResolvedTheme, ThemeMode } from "@/lib/i18n";
const LOCALE = "chiptube:locale",
  THEME = "chiptube:theme";
export type InitialDisplay = { locale: Locale; theme: ThemeMode; color: ResolvedTheme };

function read(initial: InitialDisplay) {
  try {
    const locale = localStorage.getItem(LOCALE),
      theme = localStorage.getItem(THEME);
    return locale === null && theme === null ? initial : preferences(locale, theme);
  } catch {
    return initial;
  }
}
function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 保存が許可されていない場合もこのタブの選択を使う。
    return;
  }
}
export function useDisplaySettings(serverDisplay: InitialDisplay) {
  const [initial] = useState(serverDisplay);
  const [value, set] = useState(initial);
  useLayoutEffect(() => {
    const scheme = window.matchMedia("(prefers-color-scheme: light)");
    const update = (options: ReturnType<typeof preferences>) =>
      set({
        ...options,
        color: options.theme === "system" ? (scheme.matches ? "light" : "dark") : options.theme,
      });
    const onSystem = () =>
      set((current) =>
        current.theme === "system"
          ? { ...current, color: scheme.matches ? "light" : "dark" }
          : current,
      );
    const onStorage = (e: StorageEvent) => {
      if (e.key === null) update(preferences());
      else if (e.key === LOCALE || e.key === THEME) update(read(initial));
    };
    update(read(initial));
    scheme.addEventListener("change", onSystem);
    window.addEventListener("storage", onStorage);
    return () => {
      scheme.removeEventListener("change", onSystem);
      window.removeEventListener("storage", onStorage);
    };
  }, [initial]);
  useLayoutEffect(() => {
    const { locale, theme, color } = value;
    const root = document.documentElement;
    root.lang = locale;
    if (color === "light") root.dataset.theme = color;
    else delete root.dataset.theme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", color === "light" ? "#F5F5F0" : "#0B0D12");
    if (value === initial) return;
    // 初期HTMLの言語と配色を合わせるため、表示設定だけを同一ホストに渡す。
    try {
      const hint = [locale, theme, color].join(".");
      const pair = DISPLAY_COOKIE + "=" + hint;
      const defaultValue = hint === "en.dark.dark";
      if (
        defaultValue
          ? !document.cookie.split("; ").some((v) => v.startsWith(DISPLAY_COOKIE + "="))
          : document.cookie.split("; ").includes(pair)
      )
        return;
      document.cookie =
        pair +
        "; Path=/; SameSite=Lax; Max-Age=" +
        (defaultValue ? 0 : 31536000) +
        (location.protocol === "https:" ? "; Secure" : "");
    } catch {
      return;
    }
  }, [value, initial]);
  const setLocale = useCallback((locale: Locale) => {
    set((v) => ({ ...v, locale }));
    save(LOCALE, locale);
  }, []);
  const setTheme = useCallback((theme: ThemeMode) => {
    const color =
      theme === "system"
        ? window.matchMedia("(prefers-color-scheme: light)").matches
          ? "light"
          : "dark"
        : theme;
    set((v) => ({ ...v, theme, color }));
    save(THEME, theme);
  }, []);
  return { ...value, setLocale, setTheme };
}
export const DisplayContext = createContext<ReturnType<typeof useDisplaySettings> | null>(null);
export function usePreferences() {
  const value = useContext(DisplayContext);
  if (!value) throw Error("Missing display settings");
  return value;
}
export function useLocale() {
  return usePreferences().locale;
}
