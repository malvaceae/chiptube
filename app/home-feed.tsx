"use client";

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
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-1">
          <button
            type="button"
            aria-pressed={tags.length === 0}
            onClick={() => navigateWith({ tags: [] })}
            className={`shrink-0 cursor-pointer rounded-control border px-3 py-1 text-xs font-medium transition-colors ${
              tags.length === 0
                ? "border-accent bg-elevated text-accent"
                : "border-border bg-surface text-text-muted hover:border-border hover:text-text"
            }`}
          >
            {t(locale, "allTags")}
          </button>

          {popularTags.map((tag) => {
            const active = tags.includes(tag.slug);
            return (
              <button
                key={tag.slug}
                type="button"
                aria-pressed={active}
                onClick={() => selectTag(tag.slug)}
                className={`shrink-0 cursor-pointer rounded-control border px-2.5 py-1 text-xs transition-colors ${
                  active
                    ? "border-accent bg-elevated font-medium text-accent"
                    : "border-border bg-surface text-text-muted hover:text-text"
                }`}
              >
                #{tag.name}
              </button>
            );
          })}
        </div>

        <fieldset
          aria-label="Sort order"
          className="flex shrink-0 items-center rounded-control border border-border bg-surface p-0.5"
        >
          {(["latest", "popular"] as const).map((mode) => {
            const active = sort === mode;
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={active}
                onClick={() => navigateWith({ sort: mode })}
                className={`cursor-pointer rounded-control px-3 py-1 text-xs font-medium transition-colors ${
                  active ? "bg-elevated text-accent" : "text-text-muted hover:text-text"
                }`}
              >
                {mode === "latest" ? t(locale, "sortLatest") : t(locale, "sortPopular")}
              </button>
            );
          })}
        </fieldset>
      </div>

      {filtered && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-mono text-text-muted">FILTER:</span>
          {query && (
            <button
              type="button"
              onClick={() => navigateWith({ query: "" })}
              className="max-w-full cursor-pointer rounded-control border border-border bg-surface px-2 py-0.5 wrap-anywhere text-text hover:border-danger/60"
            >
              &ldquo;{query}&rdquo; ×
            </button>
          )}
          {tags.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => selectTag(tag)}
              className="max-w-full cursor-pointer rounded-control border border-accent/50 bg-surface px-2 py-0.5 wrap-anywhere text-accent hover:border-danger/60"
            >
              #{tag} ×
            </button>
          ))}
          {tags.length > 1 && (
            <button
              type="button"
              onClick={() => navigateWith({ tags: [] })}
              className="cursor-pointer text-text-muted hover:text-text"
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
            <p className="text-xs font-semibold tracking-wider text-text-muted">NO TUNES</p>
            <p className="mt-2 text-sm text-text">
              {filtered ? t(locale, "noTunesFiltered") : t(locale, "noTunesFound")}
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {filtered && (
                <button
                  type="button"
                  onClick={() => navigateWith({ query: "", tags: [] })}
                  className="cursor-pointer rounded-control border border-border bg-elevated px-3.5 py-1.5 text-xs font-medium text-text"
                >
                  {t(locale, "clearFilters")}
                </button>
              )}
              <Link
                href="/upload"
                className="rounded-control bg-accent px-3.5 py-1.5 text-xs font-semibold text-on-color transition-opacity hover:opacity-90"
              >
                {t(locale, "uploadMidiCta")}
              </Link>
              <Link
                href="/studio"
                className="rounded-control border border-border bg-elevated px-3.5 py-1.5 text-xs font-medium text-text transition-colors hover:border-accent/60"
              >
                {t(locale, "openStudioCta")}
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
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
