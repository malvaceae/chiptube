"use client";

import Link from "next/link";
import type { TuneListItem } from "cdk-blocks";
import { TuneThumbnail } from "@/components/tune-thumbnail";
import { useLocale } from "@/components/use-preferences";
import { formatDurationMs, formatRelativeDate } from "@/lib/format";
import { t } from "@/lib/i18n";

export function RelatedTuneList({ items }: { items: TuneListItem[] }) {
  const locale = useLocale();

  return (
    <aside aria-labelledby="related-heading" className="space-y-2.5">
      <h2 id="related-heading" className="text-xs font-semibold tracking-wide text-text-muted">
        {t(locale, "relatedTunes")}
      </h2>

      {items.length === 0 ? (
        <p className="py-3 text-xs text-text-muted">{t(locale, "noRelated")}</p>
      ) : (
        <div className="space-y-1.5">
          {items.map((item) => (
            <Link
              key={item.id}
              href={`/tunes/${item.id}`}
              className="group -mx-1.5 flex gap-2.5 rounded-panel p-1.5 transition-colors hover:bg-surface"
            >
              <div className="relative w-36 shrink-0">
                <TuneThumbnail notes={item.thumbnail} className="aspect-video w-full" />
                <span className="pointer-events-none absolute right-1 bottom-2.5 rounded-[3px] bg-black/80 px-1 py-0.5 font-mono text-[9px] text-white">
                  {formatDurationMs(item.durationMs)}
                </span>
              </div>

              <div className="flex min-w-0 flex-1 flex-col justify-between py-0.5">
                <div className="space-y-0.5">
                  <h3 className="line-clamp-2 text-xs leading-snug font-semibold text-text group-hover:text-accent">
                    {item.title}
                  </h3>
                  <p className="truncate text-[11px] text-text-muted">{item.author.displayName}</p>
                </div>
                <p className="font-mono text-[10px] text-text-muted">
                  {item.playCount} {t(locale, "playsUnit")} · {item.bpm} BPM ·{" "}
                  {formatRelativeDate(item.publishedAt ?? item.createdAt)}
                </p>
              </div>
            </Link>
          ))}
        </div>
      )}
    </aside>
  );
}
