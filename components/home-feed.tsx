"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { tunes, type TuneListItem } from "cdk-blocks";
import { TuneCard } from "@/components/tune-card";
import { useLocale } from "@/components/use-preferences";
import { t } from "@/lib/i18n";
import type { TuneSort } from "@/lib/validation/schemas";

interface HomeFeedProps {
  initialItems: TuneListItem[];
  initialHasMore: boolean;
  initialSort: TuneSort;
  initialQuery: string;
  initialTag: string;
}

export function HomeFeed({
  initialItems,
  initialHasMore,
  initialSort,
  initialQuery,
  initialTag,
}: HomeFeedProps) {
  const router = useRouter();
  const locale = useLocale();
  const [items, setItems] = useState<TuneListItem[]>(initialItems);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [searchText, setSearchText] = useState(initialQuery);
  const [loadingMore, setLoadingMore] = useState(false);

  const navigateWith = (next: { sort?: TuneSort; q?: string; tag?: string }) => {
    const params = new URLSearchParams();
    const sort = next.sort ?? initialSort;
    const q = next.q ?? initialQuery;
    const tag = next.tag ?? initialTag;

    if (sort !== "latest") params.set("sort", sort);
    if (q.trim()) params.set("q", q.trim());
    if (tag.trim()) params.set("tag", tag.trim());

    const qs = params.toString();
    router.push(qs ? `/?${qs}` : "/");
  };

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    navigateWith({ q: searchText });
  };

  const handleLoadMore = async () => {
    setLoadingMore(true);
    try {
      const res = await tunes.list({
        sort: initialSort,
        query: initialQuery || undefined,
        tag: initialTag || undefined,
        limit: 24,
        offset: items.length,
      });
      setItems((prev) => [...prev, ...res.items]);
      setHasMore(res.hasMore);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-panel border border-border bg-surface p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <form onSubmit={handleSearch} className="flex flex-1 gap-2">
            <input
              type="search"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder={t(locale, "searchPlaceholder")}
              aria-label={t(locale, "searchButton")}
              className="w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted"
            />
            <button
              type="submit"
              className="shrink-0 cursor-pointer rounded-control border border-border bg-elevated px-3.5 py-2 text-xs font-medium text-text transition-colors hover:border-accent/60"
            >
              {t(locale, "searchButton")}
            </button>
          </form>

          <fieldset
            aria-label="Sort order"
            className="flex shrink-0 items-center rounded-control border border-border bg-canvas p-0.5"
          >
            {(["latest", "popular"] as const).map((mode) => {
              const active = initialSort === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => navigateWith({ sort: mode })}
                  className={`cursor-pointer rounded-[3px] px-3 py-1.5 text-xs font-medium transition-colors ${
                    active ? "bg-elevated text-accent" : "text-text-muted hover:text-text"
                  }`}
                >
                  {mode === "latest" ? t(locale, "sortLatest") : t(locale, "sortPopular")}
                </button>
              );
            })}
          </fieldset>
        </div>

        {(initialQuery || initialTag) && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3 text-xs">
            <span className="font-mono text-text-muted">FILTER:</span>
            {initialQuery && (
              <button
                type="button"
                onClick={() => navigateWith({ q: "" })}
                className="cursor-pointer rounded-control border border-border bg-elevated px-2 py-0.5 text-text hover:border-danger/60"
              >
                &ldquo;{initialQuery}&rdquo; ×
              </button>
            )}
            {initialTag && (
              <button
                type="button"
                onClick={() => navigateWith({ tag: "" })}
                className="cursor-pointer rounded-control border border-accent/50 bg-elevated px-2 py-0.5 text-accent hover:border-danger/60"
              >
                #{initialTag} ×
              </button>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="tunes-heading" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 id="tunes-heading" className="text-sm font-semibold tracking-wide text-text">
            {initialSort === "popular" ? t(locale, "popularTunes") : t(locale, "latestTunes")}
          </h2>
          <span className="font-mono text-xs text-text-muted">
            {items.length} {items.length === 1 ? "TUNE" : "TUNES"}
          </span>
        </div>

        {items.length === 0 ? (
          <div className="rounded-panel border border-border bg-surface px-6 py-12 text-center">
            <p className="font-accent text-xs tracking-wider text-text-muted">NO TUNES FOUND</p>
            <p className="mt-2 text-sm text-text">
              {initialQuery || initialTag
                ? t(locale, "noTunesFiltered")
                : t(locale, "noTunesFound")}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              {(initialQuery || initialTag) && (
                <button
                  type="button"
                  onClick={() => navigateWith({ q: "", tag: "" })}
                  className="cursor-pointer rounded-control border border-border bg-elevated px-3.5 py-1.5 text-xs font-medium text-text"
                >
                  {t(locale, "clearFilters")}
                </button>
              )}
              <Link
                href="/upload"
                className="rounded-control bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90"
              >
                {t(locale, "uploadMidiCta")}
              </Link>
            </div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((tune) => (
                <TuneCard key={tune.id} tune={tune} />
              ))}
            </div>

            {hasMore && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void handleLoadMore()}
                  className="cursor-pointer rounded-control border border-border bg-surface px-5 py-2 text-xs font-medium text-text transition-colors hover:border-accent/60 disabled:opacity-50"
                >
                  {loadingMore ? t(locale, "loading") : t(locale, "loadMore")}
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
