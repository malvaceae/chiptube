import { useRef, useState, type RefObject } from "react";
import { tunes, type TuneListItem } from "cdk-blocks";
import { PageControls } from "@/components/catalog/page-controls";
import { TuneCard } from "@/components/catalog/tune-card";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";

export function Related({ id, initial }: { id: string; initial: TuneListItem[] | null }) {
  const locale = useLocale();
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <aside className="related">
      <h2 ref={heading} tabIndex={-1}>
        {t(locale, "relatedTunes")}
      </h2>
      {initial ? <RelatedList items={initial} /> : <RetryRelated id={id} heading={heading} />}
    </aside>
  );
}

function RetryRelated({
  id,
  heading,
}: {
  id: string;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const [items, setItems] = useState<TuneListItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  async function retry() {
    if (loading) return;
    setLoading(true);
    try {
      setItems(await tunes.listRelated(id));
    } catch {
      setLoading(false);
    }
  }
  return items ? (
    <RelatedList items={items} />
  ) : (
    <PageControls
      loading={loading}
      failed={!loading}
      available={false}
      more={retry}
      retryHeading={heading}
    />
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
