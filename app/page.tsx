import { tunes } from "cdk-blocks";
import { HomeFeed } from "@/components/home-feed";
import type { TuneSort } from "@/lib/validation/schemas";

export const dynamic = "force-dynamic";

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ sort?: string; q?: string; tag?: string }>;
}) {
  const params = await searchParams;
  const sort: TuneSort = params.sort === "popular" ? "popular" : "latest";
  const query = typeof params.q === "string" ? params.q.trim() : "";
  const tag = typeof params.tag === "string" ? params.tag.trim() : "";

  const [result, popularTags] = await Promise.all([
    tunes.list({
      sort,
      query: query || undefined,
      tag: tag || undefined,
      limit: 24,
      offset: 0,
    }),
    tunes.listPopularTags(12),
  ]);

  return (
    <HomeFeed
      key={`${sort}:${query}:${tag}`}
      initialItems={result.items}
      initialHasMore={result.hasMore}
      popularTags={popularTags}
      initialSort={sort}
      initialQuery={query}
      initialTag={tag}
    />
  );
}
