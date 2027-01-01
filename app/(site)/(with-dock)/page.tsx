import { cache } from "react";
import type { Metadata } from "next";
import { tunes } from "cdk-blocks";
import { initialDisplay } from "@/app/initial-display";
import { metadataPreview } from "@/app/metadata-preview";
import { PageCopy, WebsiteJsonLd } from "@/components/shell/page-copy";
import { feedMetadataState, fixedMetadata } from "@/lib/page-metadata";
import { readFeedSearch, type TuneFilters } from "@/lib/tune-search";
import { Feed, ResumeFeed } from "./feed";

const loadFeed = cache(async (q: string, sort: TuneFilters["sort"]) => {
  const { filters: search, invalidSearch } = readFeedSearch(q);
  const filters: TuneFilters = { sort, ...search };
  const [initialPage, popularTags] = await Promise.all([
    invalidSearch ? { items: [], next: null, total: null } : tunes.list(filters),
    tunes.listPopularTags(12),
  ]);
  return { filters, invalidSearch, initialPage, popularTags };
});

function feedSort(value: string | string[] | undefined) {
  const sort = Array.isArray(value) ? value[0] : value;
  return sort === "popular" || sort === "latest" ? sort : undefined;
}

export async function generateMetadata({ searchParams }: PageProps<"/">): Promise<Metadata> {
  const [params, { locale }] = await Promise.all([searchParams, initialDisplay()]);
  const { page, query } = feedMetadataState(params);
  if (page === "home") await loadFeed(query, feedSort(params.sort));
  return fixedMetadata(page, locale, metadataPreview(), query);
}

export default async function HomePage({ searchParams }: PageProps<"/">) {
  const params = await searchParams;
  const { page, query } = feedMetadataState(params);
  if (page === "resume") {
    return (
      <>
        <PageCopy page={page} path="/" />
        <ResumeFeed />
      </>
    );
  }
  const feed = await loadFeed(query, feedSort(params.sort));
  return (
    <>
      <PageCopy page={page} path="/" query={query} />
      {page === "home" && !metadataPreview() && <WebsiteJsonLd />}
      <Feed {...feed} />
    </>
  );
}
