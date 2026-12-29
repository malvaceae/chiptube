import { useSyncExternalStore } from "react";
import { formatDate } from "@/lib/format";
import type { Locale } from "@/lib/i18n";

const relative = { en: new Intl.RelativeTimeFormat("en"), ja: new Intl.RelativeTimeFormat("ja") };

const dayMs = 86400000;
const today = () => Math.floor(Date.now() / dayMs);

function subscribe(callback: () => void) {
  document.addEventListener("visibilitychange", callback);
  return () => document.removeEventListener("visibilitychange", callback);
}

export function PublishedDate({ date, locale }: { date: string; locale: Locale }) {
  const now = useSyncExternalStore(subscribe, today, () => null);
  const absolute = formatDate(date, locale);
  if (!absolute) return null;
  const elapsed = now === null ? -1 : now - Math.floor(Date.parse(date) / dayMs);
  const label = elapsed > 0 && elapsed < 31 ? relative[locale].format(-elapsed, "day") : absolute;
  return (
    <time dateTime={date} title={absolute}>
      {label}
    </time>
  );
}
