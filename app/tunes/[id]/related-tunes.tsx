"use client";

import type { TuneListItem } from "cdk-blocks";
import { useLocale } from "@/components/shell/preferences";
import { TuneCard } from "@/components/tunes/tune-card";
import { t } from "@/lib/i18n";

export function RelatedTuneList({ items }: { items: TuneListItem[] }) {
  const locale = useLocale();
  return (
    <aside aria-labelledby="related-heading" className="min-w-0">
      <h2 id="related-heading" className="mb-3.5 text-[1.0625rem] font-bold">
        {t(locale, "relatedTunes")}
      </h2>
      {items.length ? (
        <div className="related-grid">
          {items.map((item) => (
            <TuneCard key={item.id} compact tune={item} />
          ))}
        </div>
      ) : (
        <p className="text-sm text-text-muted">{t(locale, "noRelated")}</p>
      )}
    </aside>
  );
}
