"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { tunes, type Page, type PopularTagItem, type TuneListItem } from "cdk-blocks";
import { t } from "@/lib/i18n";
import { takeFeedReturnPath } from "@/lib/auth-return";
import { feedHref, toggleTag, type TuneFilters } from "@/lib/tune-search";
import { FeedNavigation } from "@/hooks/use-feed-navigation";
import { useLocale } from "@/hooks/use-preferences";
import { usePages } from "@/hooks/use-pages";
import { Icon } from "@/components/ui/icon";
import { TuneCard } from "@/components/catalog/tune-card";
import { NavigationStatus } from "@/components/catalog/navigation-status";
import { PageControls } from "@/components/catalog/page-controls";
import { TagFilter } from "./tag-filter";

export function ResumeFeed() {
  const router = useRouter();
  const target = useRef<string | null>(null);
  useEffect(() => {
    if (target.current) return;
    target.current = takeFeedReturnPath();
    router.replace(target.current);
  }, [router]);
  const locale = useLocale();
  return (
    <main id="body" className="frame feed" tabIndex={-1}>
      <output>{t(locale, "loading")}</output>
    </main>
  );
}

interface ResultsProps {
  filters: TuneFilters;
  initialPage: Page<TuneListItem>;
  invalidSearch: boolean;
}
type FilterFocus = "search" | number | { card: string };
export function Feed({ popularTags, ...props }: ResultsProps & { popularTags: PopularTagItem[] }) {
  const locale = useLocale();
  const { pending, updating, navigate } = useContext(FeedNavigation)!;
  const selected = pending ?? props.filters;
  const { tags, query, sort = "latest" } = selected;
  const nextFocus = useRef<FilterFocus | null>(null);
  useLayoutEffect(() => {
    const next = nextFocus.current;
    if (next === null || (typeof next === "object" && pending)) return;
    nextFocus.current = null;
    if (typeof next === "object") {
      if (document.activeElement === document.body)
        document.getElementById("cardTag-" + next.card)?.focus({ preventScroll: true });
    } else if (next === "search") {
      const trigger = document.querySelector<HTMLButtonElement>(".top .smSearch");
      (trigger?.offsetWidth
        ? trigger
        : document.querySelector<HTMLElement>(".top .searchButton")
      )?.focus();
    } else {
      const pills = document.querySelectorAll<HTMLElement>(".result [data-tag]");
      (
        pills[Math.min(next, pills.length - 1)] ??
        document.querySelector<HTMLElement>("#topics .tag")
      )?.focus();
    }
  }, [selected, pending]);
  function apply(values: Partial<TuneFilters>, focus?: FilterFocus) {
    nextFocus.current = focus ?? null;
    navigate({ ...selected, ...values });
  }
  function pill(id: string, text: string, remove: Partial<TuneFilters>, focus: "search" | number) {
    const label = t(locale, focus === "search" ? "removeQuery" : "removeSearchTag").replace(
      "{value}",
      () => text,
    );
    return (
      <button
        key={id}
        type="button"
        className="chosenFilter"
        data-tag={typeof focus === "number" ? focus : undefined}
        title={label}
        aria-label={label}
        onClick={() => apply(remove, focus)}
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
          <button
            type="button"
            aria-pressed={sort === "latest"}
            onClick={() => apply({ sort: "latest" })}
          >
            {t(locale, "sortLatest")}
          </button>
          <button
            type="button"
            aria-pressed={sort === "popular"}
            onClick={() => apply({ sort: "popular" })}
          >
            {t(locale, "sortPopular")}
          </button>
        </fieldset>
      </div>
      {(query || tags.length > 0) && (
        <fieldset aria-label={t(locale, "filterGroup")} className="result line">
          <span>{t(locale, "filtering")}</span>
          {query && pill("query", query, { query: "" }, "search")}
          {tags.map((tag, i) => pill("tag:" + tag, "#" + tag, { tags: toggleTag(tags, tag) }, i))}
          {tags.length > 1 && (
            <button type="button" className="clearGenres" onClick={() => apply({ tags: [] }, 0)}>
              {t(locale, "clearTags")}
            </button>
          )}
        </fieldset>
      )}
      <NavigationStatus pending={updating} message={t(locale, "updatingResults")} />
      <Results
        key={feedHref(props.filters)}
        busy={updating}
        {...props}
        selected={tags}
        onTag={(tag, card) => apply({ tags: toggleTag(tags, tag) }, { card })}
        onClear={() => apply({ tags: [], query: "" }, 0)}
      />
      <footer className="feedAbout dim">
        <p>{t(locale, "aboutChipTube")}</p>
        <Link href="/terms">{t(locale, "terms")}</Link>
        <Link href="/privacy">{t(locale, "privacy")}</Link>
      </footer>
    </main>
  );
}

// 戻る操作で同じ初期ページが復元された場合にだけ、追加で読んだ公開作品も表示する。
const expanded = new WeakMap<Page<TuneListItem>, Page<TuneListItem>>();

function Results({
  busy,
  initialPage,
  filters,
  invalidSearch,
  onClear,
  selected,
  onTag,
}: ResultsProps & {
  busy: boolean;
  onClear: () => void;
  selected: string[];
  onTag: (tag: string, card: string) => void;
}) {
  const locale = useLocale();
  const initial = useMemo(() => expanded.get(initialPage) ?? initialPage, [initialPage]);
  const { items, page, controls } = usePages(initial, (cursor) =>
    tunes.list({ ...filters, cursor }),
  );
  useLayoutEffect(() => {
    if (page && page !== initialPage) expanded.set(initialPage, page);
  }, [initialPage, page]);
  if (!items.length) {
    const filtered = !!filters.query || filters.tags.length > 0;
    return (
      <div className="empty" aria-busy={busy}>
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
          <div className="actions">
            <Link className="primary" href="/studio">
              <Icon name="studio" />
              {t(locale, "openStudioCta")}
            </Link>
            <Link className="minor" href="/upload" scroll={false}>
              <Icon name="up" />
              {t(locale, "uploadMidiCta")}
            </Link>
          </div>
        )}
      </div>
    );
  }
  return (
    <>
      <div className="cards" aria-busy={busy}>
        {items.map((tune) => (
          <TuneCard
            key={tune.id}
            tune={tune}
            selected={selected}
            onTag={(tag) => onTag(tag, tune.id)}
          />
        ))}
      </div>
      <PageControls {...controls} />
    </>
  );
}
