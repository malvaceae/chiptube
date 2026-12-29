import type { TuneListItem } from "cdk-blocks";
import { TuneCard } from "@/components/catalog/tune-card";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";

export function Related({ tunes }: { tunes: TuneListItem[] }) {
  const locale = useLocale();
  return (
    <aside className="related">
      <h2>{t(locale, "relatedTunes")}</h2>
      {tunes.length ? (
        <div className="relGrid">
          {tunes.map((tune) => (
            <TuneCard key={tune.id} tune={tune} compact />
          ))}
        </div>
      ) : (
        <p className="dim">{t(locale, "noRelated")}</p>
      )}
    </aside>
  );
}
