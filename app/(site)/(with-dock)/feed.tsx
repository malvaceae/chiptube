"use client";
import { useLayoutEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { tunes, type Page, type PopularTagItem, type TuneListItem } from "cdk-blocks";
import { PageControls } from "@/components/catalog/page-controls";
import { TuneCard } from "@/components/catalog/tune-card";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { usePages } from "@/hooks/use-pages";
import { t } from "@/lib/i18n";
import { feedHref, toggleTag, type TuneFilters } from "@/lib/tune-search";
import { TagFilter } from "./tag-filter";

interface FeedProps {
  initialPage: Page<TuneListItem>;
  filters: TuneFilters;
  invalidSearch: boolean;
  popularTags: PopularTagItem[];
}
export function Feed({ popularTags, ...props }: FeedProps) {
  const { filters } = props;
  const { sort = "latest", tags, query } = filters;
  const router = useRouter(),
    locale = useLocale();
  function apply(patch: Partial<TuneFilters>) {
    router.push(feedHref({ ...filters, ...patch }));
  }
  function pill(text: string, clear: Partial<TuneFilters>) {
    return (
      <button
        type="button"
        key={text}
        className="chosenFilter"
        aria-label={t(locale, "removeFilter") + " " + text}
        onClick={() => apply(clear)}
      >
        <span>{text}</span>
        <Icon name="close" size={14} />
      </button>
    );
  }
  return (
    <main id="body" className="frame feed" tabIndex={-1}>
      <h1 className="sr">{t(locale, "discover")}</h1>
      <div className="line filter">
        <TagFilter items={popularTags} selected={tags} onSelect={(tags) => apply({ tags })} />
        <fieldset className="sort line" aria-label={t(locale, "sortOrder")}>
          {(["latest", "popular"] as const).map((mode) => (
            <button
              type="button"
              key={mode}
              aria-pressed={sort === mode}
              onClick={() => apply({ sort: mode })}
            >
              {t(locale, mode === "latest" ? "sortLatest" : "sortPopular")}
            </button>
          ))}
        </fieldset>
      </div>
      {(query || tags.length > 0) && (
        <fieldset aria-label={t(locale, "filtering")} className="result line">
          <span>{t(locale, "filtering")}</span>
          {query && pill(query, { query: "" })}
          {tags.map((tag) => pill("#" + tag, { tags: toggleTag(tags, tag) }))}
          {tags.length > 1 && (
            <button className="clearGenres" type="button" onClick={() => apply({ tags: [] })}>
              {t(locale, "clearTags")}
            </button>
          )}
        </fieldset>
      )}
      <Results key={feedHref(filters)} {...props} onClear={() => apply({ query: "", tags: [] })} />
    </main>
  );
}
// 戻る操作でNext.jsが同じ初期ページを再利用する間だけ、追加取得した公開作品も復元する。
const expanded = new WeakMap<Page<TuneListItem>, Page<TuneListItem>>();
function Results({
  initialPage,
  filters,
  invalidSearch,
  onClear,
}: Omit<FeedProps, "popularTags"> & { onClear: () => void }) {
  const locale = useLocale();
  const { page, items, controls } = usePages(expanded.get(initialPage) ?? initialPage, (cursor) =>
    tunes.list({ ...filters, cursor }),
  );
  useLayoutEffect(() => {
    if (page && page !== initialPage) expanded.set(initialPage, page);
  }, [initialPage, page]);
  const filtered = filters.query !== "" || filters.tags.length > 0;
  if (!items.length)
    return (
      <div className="empty">
        <h2>
          {t(
            locale,
            invalidSearch ? "invalidSearch" : filtered ? "noTunesFiltered" : "noTunesFound",
          )}
        </h2>
        {filtered ? (
          <button type="button" className="primary" onClick={onClear}>
            {t(locale, "clearFilters")}
          </button>
        ) : (
          <Link className="primary" href="/studio">
            {t(locale, "openStudioCta")}
          </Link>
        )}
      </div>
    );
  return (
    <>
      <div className="cards">
        {items.map((tune) => (
          <TuneCard key={tune.id} tune={tune} filters={filters} />
        ))}
      </div>
      <PageControls {...controls} />
    </>
  );
}
