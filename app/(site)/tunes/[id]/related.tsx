"use client";
import type { TuneListItem } from "cdk-blocks";
import { useLocale } from "@/hooks/use-preferences";
import { TuneCard } from "@/components/catalog/tune-card";
import { t } from "@/lib/i18n";
export function RelatedTuneList({ items }: { items: TuneListItem[] }) {
  const locale = useLocale();
  return (
    <aside className="related">
      <h2>{t(locale, "relatedTunes")}</h2>
      {items.length ? (
        <div className="relGrid">
          {items.map((tune) => (
            <TuneCard key={tune.id} tune={tune} compact />
          ))}
        </div>
      ) : (
        <p className="dim">{t(locale, "noRelated")}</p>
      )}
    </aside>
  );
}
