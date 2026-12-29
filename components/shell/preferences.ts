import type { Locale, ThemeMode } from "@/lib/i18n";
export const DISPLAY_COOKIE = "chiptube-display";
export function preferences(
  language?: string | null,
  mode?: string | null,
): { locale: Locale; theme: ThemeMode } {
  return {
    locale: language === "ja" ? "ja" : "en",
    theme: mode === "system" || mode === "light" ? mode : "dark",
  };
}
