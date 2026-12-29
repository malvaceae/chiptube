import { useSyncExternalStore } from "react";
import { formatDate } from "@/lib/format";
import { t, type Locale } from "@/lib/i18n";

const relative = { en: new Intl.RelativeTimeFormat("en"), ja: new Intl.RelativeTimeFormat("ja") };

const dayMs = 86400000;
function localDay(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / dayMs;
}
const today = () => localDay(new Date());

function subscribe(callback: () => void) {
  document.addEventListener("visibilitychange", callback);
  return () => document.removeEventListener("visibilitychange", callback);
}

export function PublishedDate({ date, locale }: { date: string; locale: Locale }) {
  const now = useSyncExternalStore(subscribe, today, () => null);
  const absolute = formatDate(date, locale);
  if (!absolute) return null;
  const elapsed = now === null ? -1 : now - localDay(new Date(date));
  const label =
    elapsed === 0
      ? t(locale, "today")
      : elapsed > 0
        ? relative[locale].format(-elapsed, "day")
        : absolute;
  return (
    <time dateTime={date} title={absolute}>
      {label}
    </time>
  );
}
