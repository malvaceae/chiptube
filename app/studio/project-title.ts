import { t, type Locale } from "@/lib/i18n";

export function projectTitle(title: string, locale: Locale) {
  return title.trim() || t(locale, "studioUntitled");
}

export function midiFilename(title: string, locale: Locale) {
  return projectTitle(title, locale) + ".mid";
}
