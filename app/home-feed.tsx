"use client";

import { PopularTags } from "./popular-tags";
import { Icon } from "@/components/ui/icon";
import { usePages } from "@/components/tunes/use-pages";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { tunes, type Page, type PopularTagItem, type TuneListItem } from "cdk-blocks";
import { TuneCard } from "@/components/tunes/tune-card";
import { useLocale } from "@/components/shell/preferences";
import { t } from "@/lib/i18n";
import { feedHref, toggleTag, type TuneFilters } from "@/lib/tune-search";

interface HomeFeedProps {
  initialPage: Page<TuneListItem>;
  invalidSearch: boolean;
  popularTags: PopularTagItem[];
  filters: TuneFilters;
}

export function HomeFeed({ initialPage, invalidSearch, popularTags, filters }: HomeFeedProps) {
  const router = useRouter();
  const locale = useLocale();
  const { sort = "latest", query, tags } = filters;
  const filtered = !!query || tags.length > 0;
  const { items, controls } = usePages(initialPage, (cursor) => tunes.list({ ...filters, cursor }));

  const navigateWith = (next: Partial<TuneFilters>) => {
    router.push(feedHref({ ...filters, ...next }));
  };
  const selectTag = (slug: string) => navigateWith({ tags: toggleTag(tags, slug) });

  return (
    <div className="feed">
      <div className="feed-toolbar">
        <PopularTags
          items={popularTags}
          selected={tags}
          onSelect={(tags) => navigateWith({ tags })}
        />
        <fieldset aria-label={t(locale, "sortOrder")} className="feed-sort">
          {(["latest", "popular"] as const).map((mode) => (
            <button
              type="button"
              key={mode}
              aria-pressed={sort === mode}
              onClick={() => navigateWith({ sort: mode })}
            >
              {t(locale, mode === "latest" ? "sortLatest" : "sortPopular")}
            </button>
          ))}
        </fieldset>
      </div>
      {filtered && (
        <div className="mb-5 flex flex-wrap items-center gap-2 text-sm">
          {query && (
            <button
              type="button"
              onClick={() => navigateWith({ query: "" })}
              className="button button-compact filter-chip"
              aria-label={`${t(locale, "removeFilter")} ${query}`}
            >
              <span>{query}</span>
              <Icon name="close" />
            </button>
          )}
          {tags.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => selectTag(tag)}
              className="button button-compact filter-chip"
              aria-label={`${t(locale, "removeFilter")} #${tag}`}
            >
              <span>#{tag}</span>
              <Icon name="close" />
            </button>
          ))}
          {tags.length > 1 && (
            <button
              type="button"
              onClick={() => navigateWith({ tags: [] })}
              className="button button-compact button-quiet"
            >
              {t(locale, "clearTags")}
            </button>
          )}
        </div>
      )}

      <section
        aria-label={sort === "popular" ? t(locale, "popularTunes") : t(locale, "latestTunes")}
      >
        {invalidSearch ? (
          <output>{t(locale, "invalidSearch")}</output>
        ) : items.length === 0 ? (
          <div className="rounded-panel border border-border bg-surface px-6 py-14 text-center">
            <p className="mt-2 text-sm text-text">
              {filtered ? t(locale, "noTunesFiltered") : t(locale, "noTunesFound")}
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {filtered && (
                <button
                  type="button"
                  onClick={() => navigateWith({ query: "", tags: [] })}
                  className="button"
                >
                  {t(locale, "clearFilters")}
                </button>
              )}
              <Link href="/upload" className="button button-primary">
                {t(locale, "uploadMidiCta")}
              </Link>
              <Link href="/studio" className="button">
                {t(locale, "openStudioCta")}
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="tune-grid">
              {items.map((tune) => (
                <TuneCard key={tune.id} tune={tune} filters={filters} />
              ))}
            </div>

            {controls}
          </div>
        )}
      </section>
    </div>
  );
}
