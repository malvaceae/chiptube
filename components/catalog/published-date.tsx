import { useSyncExternalStore } from "react";
import { formatDate, formatDaysAgo } from "@/lib/format";
import type { Locale } from "@/lib/i18n";

const dayMs = 86400000;
function localDay(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / dayMs;
}
const today = () => localDay(new Date());

function subscribe(callback: () => void) {
  document.addEventListener("visibilitychange", callback);
  return () => document.removeEventListener("visibilitychange", callback);
}

export function PublishedDate({ date, locale }: { date: string | undefined; locale: Locale }) {
  const now = useSyncExternalStore(subscribe, today, () => null);
  if (!date) return null;
  const absolute = formatDate(date, locale);
  if (!absolute) return null;
  const elapsed = now === null ? -1 : now - localDay(new Date(date));
  const label = elapsed < 0 ? absolute : formatDaysAgo(elapsed, locale);
  return (
    <time title={absolute} dateTime={date}>
      {label}
    </time>
  );
}
