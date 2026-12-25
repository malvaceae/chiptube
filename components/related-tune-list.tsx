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
    <aside aria-labelledby="related-heading" className="space-y-3">
      <h2 id="related-heading" className="text-sm font-semibold text-text">
        {t(locale, "relatedTunes")}
      </h2>

      {items.length === 0 ? (
        <div className="rounded-panel border border-border bg-surface p-4 text-xs text-text-muted">
          {t(locale, "noRelated")}
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((item) => (
            <Link
              key={item.id}
              href={`/tunes/${item.id}`}
              className="group flex gap-3 rounded-panel border border-border bg-surface p-2 transition-colors hover:border-accent/60"
            >
              <div className="relative w-32 shrink-0">
                <TuneThumbnail notes={item.thumbnail} className="aspect-video w-full" />
                <span className="pointer-events-none absolute right-1 bottom-1 rounded-[3px] border border-border bg-canvas/90 px-1 py-0.5 font-mono text-[9px] text-text">
                  {formatDurationMs(item.durationMs)}
                </span>
              </div>

              <div className="flex min-w-0 flex-1 flex-col justify-between py-0.5">
                <div className="space-y-0.5">
                  <h3 className="line-clamp-2 text-xs font-semibold text-text group-hover:text-accent">
                    {item.title}
                  </h3>
                  <p className="truncate text-[11px] text-text-muted">{item.author.displayName}</p>
                </div>
                <p className="font-mono text-[10px] text-text-muted">
                  {item.bpm} BPM · {item.playCount} PLAY ·{" "}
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
