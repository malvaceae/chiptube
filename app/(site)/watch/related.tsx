import { useEffect, useEffectEvent, useRef } from "react";
import { tunes, type Page, type TuneListItem } from "cdk-blocks";
import { PageControls } from "@/components/catalog/page-controls";
import { TuneCard } from "@/components/catalog/tune-card";
import { usePages } from "@/hooks/use-pages";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import type { InitialPage } from "@/lib/pages";

export function Related({ id, initial }: { id: string; initial: InitialPage<TuneListItem> }) {
  const locale = useLocale();
  const heading = useRef<HTMLHeadingElement>(null);
  const { page, controls } = usePages(initial, (cursor) =>
    // 最初の6件より後は、スクロール中の待ち時間を減らすためまとめて取得する。
    tunes.listRelated(id, cursor, cursor ? 12 : 6),
  );
  return (
    <aside className="related">
      <h2 ref={heading} tabIndex={-1}>
        {t(locale, "relatedTunes")}
      </h2>
      {page ? (
        <>
          <RelatedList items={page.items} />
          <AutoLoad page={page} {...controls} />
        </>
      ) : (
        <PageControls {...controls} retryHeading={heading} />
      )}
    </aside>
  );
}

function AutoLoad({
  page,
  ...controls
}: Omit<Parameters<typeof PageControls>[0], "retryHeading"> & { page: Page<TuneListItem> }) {
  const end = useRef<HTMLDivElement>(null);
  const load = useEffectEvent(() => void controls.more());
  // 失敗後は自動で繰り返さず、再試行ボタンの操作を待つ。
  const enabled = controls.available && !controls.loading && !controls.failed;
  useEffect(() => {
    if (!enabled) return;
    // 追加後も末尾が見えていれば、監視し直すと続きを取得できる。
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        load();
      },
      { rootMargin: "0px 0px 250px" },
    );
    observer.observe(end.current!);
    return () => observer.disconnect();
  }, [enabled, page]);
  return (
    <div ref={end}>
      <PageControls {...controls} />
    </div>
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
