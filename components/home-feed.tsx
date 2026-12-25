"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { tunes, type PopularTagItem, type TuneListItem } from "cdk-blocks";
import { TuneCard } from "@/components/tune-card";
import { useLocale } from "@/components/use-preferences";
import { t } from "@/lib/i18n";
import type { TuneSort } from "@/lib/validation/schemas";

interface HomeFeedProps {
  initialItems: TuneListItem[];
  initialHasMore: boolean;
  popularTags: PopularTagItem[];
  initialSort: TuneSort;
  initialQuery: string;
  initialTag: string;
}

export function HomeFeed({
  initialItems,
  initialHasMore,
  popularTags,
  initialSort,
  initialQuery,
  initialTag,
}: HomeFeedProps) {
  const router = useRouter();
  const locale = useLocale();
  const [items, setItems] = useState<TuneListItem[]>(initialItems);
  const [hasMore, setHasMore] = useState(initialHasMore);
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
    <div className="space-y-5">
      {/* YouTube風の1行カテゴリ(タグ)チップ ＋ 並び替えバー */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => navigateWith({ tag: "" })}
            className={`shrink-0 cursor-pointer rounded-control border px-3 py-1 text-xs font-medium transition-colors ${
              !initialTag
                ? "border-accent bg-elevated text-accent"
                : "border-border bg-surface text-text-muted hover:border-border hover:text-text"
            }`}
          >
            {t(locale, "allTags")}
          </button>

          {popularTags.map((tag) => {
            const active = initialTag.toLowerCase() === tag.slug.toLowerCase();
            return (
              <button
                key={tag.slug}
                type="button"
                onClick={() => navigateWith({ tag: active ? "" : tag.slug })}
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
            const active = initialSort === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => navigateWith({ sort: mode })}
                className={`cursor-pointer rounded-[3px] px-3 py-1 text-xs font-medium transition-colors ${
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
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-mono text-text-muted">FILTER:</span>
          {initialQuery && (
            <button
              type="button"
              onClick={() => navigateWith({ q: "" })}
              className="cursor-pointer rounded-control border border-border bg-surface px-2 py-0.5 text-text hover:border-danger/60"
            >
              &ldquo;{initialQuery}&rdquo; ×
            </button>
          )}
          {initialTag && (
            <button
              type="button"
              onClick={() => navigateWith({ tag: "" })}
              className="cursor-pointer rounded-control border border-accent/50 bg-surface px-2 py-0.5 text-accent hover:border-danger/60"
            >
              #{initialTag} ×
            </button>
          )}
        </div>
      )}

      <section
        aria-label={
          initialSort === "popular" ? t(locale, "popularTunes") : t(locale, "latestTunes")
        }
      >
        {items.length === 0 ? (
          <div className="rounded-panel border border-border bg-surface px-6 py-14 text-center">
            <p className="font-accent text-xs tracking-wider text-text-muted">NO TUNES</p>
            <p className="mt-2 text-sm text-text">
              {initialQuery || initialTag
                ? t(locale, "noTunesFiltered")
                : t(locale, "noTunesFound")}
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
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
                <TuneCard key={tune.id} tune={tune} />
              ))}
            </div>

            {hasMore && (
              <div className="flex justify-center pt-1">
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
          </div>
        )}
      </section>
    </div>
  );
}
