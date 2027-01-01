import { useRef } from "react";
import { tunes, type TuneListItem } from "cdk-blocks";
import { PageControls } from "@/components/catalog/page-controls";
import { TuneCard } from "@/components/catalog/tune-card";
import { usePages } from "@/hooks/use-pages";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { singlePage, type InitialPage } from "@/lib/pages";

export function Related({ id, initial }: { id: string; initial: InitialPage<TuneListItem> }) {
  const locale = useLocale();
  const heading = useRef<HTMLHeadingElement>(null);
  const { page, controls } = usePages(initial, async () => singlePage(await tunes.listRelated(id)));
  return (
    <aside className="related">
      <h2 ref={heading} tabIndex={-1}>
        {t(locale, "relatedTunes")}
      </h2>
      {page ? (
        <RelatedList items={page.items} />
      ) : (
        <PageControls {...controls} retryHeading={heading} />
      )}
    </aside>
  );
}

function RelatedList({ items }: { items: TuneListItem[] }) {
  const locale = useLocale();
  if (!items.length) return <p className="dim">{t(locale, "noRelated")}</p>;
  return (
    <div className="relGrid">
      {items.map((tune) => (
        <TuneCard key={tune.id} tune={tune} compact />
      ))}
    </div>
  );
}
