import type { Locale } from "./i18n";

export function formatDurationMs(durationMs: number): string {
  return formatSeconds(durationMs / 1000);
}

export function formatSeconds(seconds: number): string {
  const time = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(time / 60)).padStart(2, "0")}:${String(time % 60).padStart(2, "0")}`;
}

export function formatPosition(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  return `${formatDurationMs(ms)}.${String(ms % 1000).padStart(3, "0")}`;
}

const dates = {
  en: new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }),
  ja: new Intl.DateTimeFormat("ja-JP", { dateStyle: "long", timeZone: "UTC" }),
};

export function formatDate(iso: string | null, locale: Locale): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : dates[locale].format(date);
}

export function formatCount(value: number, locale: Locale, type: "play" | "like" | "tune"): string {
  const count = value.toLocaleString(locale);
  if (locale === "en") return `${count} ${type}${value === 1 ? "" : "s"}`;
  const unit = { play: "回再生", like: "いいね", tune: "作品" };
  return count + unit[type];
}
