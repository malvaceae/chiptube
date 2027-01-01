import { t, type Locale } from "./i18n";
import { bpmToMicroseconds, microsecondsToBpm } from "./midi/tempo";

export function formatBarUnit(locale: Locale, bars?: number) {
  if (locale === "ja") return "小節";
  return bars === 1 ? "bar" : "bars";
}

export function formatBpm(bpm: number): string {
  const us = bpmToMicroseconds(bpm);
  // SMFから換算した値だけ、同じ整数マイクロ秒に戻せる桁まで短くする。
  if (microsecondsToBpm(us) === bpm) {
    for (let digits = 0; digits <= 7; digits++) {
      const rounded = Number(bpm.toFixed(digits));
      if (rounded >= 60_000_000 / 0xffffff && bpmToMicroseconds(rounded) === us) {
        return String(rounded);
      }
    }
  }
  return String(Number(bpm.toFixed(6)));
}

export function formatChannel(channel: number, port: number, multiPort: boolean) {
  const number = String(channel + 1).padStart(2, "0");
  return multiPort ? `P${port + 1} · ${number}` : number;
}

export function formatDurationMs(durationMs: number): string {
  return formatSeconds(durationMs / 1000);
}

export function formatSpokenTime(seconds: number, locale: Locale): string {
  const time = Math.max(0, Math.floor(seconds));
  const min = Math.floor(time / 60);
  const sec = time % 60;
  if (locale === "ja") return (min ? `${min}分` : "") + `${sec}秒`;
  const minutes = min ? `${min} minute${min === 1 ? "" : "s"} ` : "";
  return `${minutes}${sec} second${sec === 1 ? "" : "s"}`;
}

export function formatTuneAction(
  locale: Locale,
  action: "openTune" | "tuneActions" | "play" | "preview" | "pause" | "cancelStart",
  title: string,
): string {
  if (locale === "en") return `${t(locale, action)} ${title}`;
  if (action === "openTune") return `「${title}」を開く`;
  if (action === "tuneActions") return `「${title}」の操作`;
  return `「${title}」${action === "cancelStart" ? "の" : "を"}${t(locale, action)}`;
}

export function formatSeconds(seconds: number): string {
  const time = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(time / 60)).padStart(2, "0")}:${String(time % 60).padStart(2, "0")}`;
}

export function formatPosition(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  return `${formatDurationMs(ms)}.${String(ms % 1000).padStart(3, "0")}`;
}

export function parsePosition(input: string): number | null {
  const text = input.trim().replace(",", ".");
  const parts = /^(\d+):([0-5]?\d(?:\.\d+)?)$/.exec(text);
  const value = parts
    ? Number(parts[1]) * 60 + Number(parts[2])
    : /^(?:\d+\.?\d*|\.\d+)$/.test(text)
      ? Number(text)
      : NaN;
  return Number.isFinite(value) ? value : null;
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

const daysAgo = new Intl.RelativeTimeFormat("en");

export function formatDaysAgo(days: number, locale: Locale): string {
  if (days === 0) return t(locale, "today");
  return locale === "ja" ? `${days.toLocaleString(locale)}日前` : daysAgo.format(-days, "day");
}

export function formatCount(value: number, locale: Locale, type: "view" | "like" | "tune"): string {
  const count = value.toLocaleString(locale);
  if (locale === "en") return `${count} ${type}${value === 1 ? "" : "s"}`;
  if (type === "view") return `閲覧数${count}回`;
  return count + (type === "like" ? "いいね" : "作品");
}
