import { tunes } from "cdk-blocks";
import { HomeFeed } from "@/components/home-feed";
import { tuneSearch } from "@/lib/tune-search";

export const dynamic = "force-dynamic";

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ sort?: string; q?: string; tag?: string | string[] }>;
}) {
  const params = await searchParams;
  const sort = params.sort === "popular" || params.sort === "latest" ? params.sort : undefined;
  const query = typeof params.q === "string" ? params.q.trim() : "";
  const tags = typeof params.tag === "string" ? [params.tag] : (params.tag ?? []);

  const search = tuneSearch(query, tags);
  const filters = { sort, ...(search ?? { query, tags: [...new Set(tags)] }) };
  const [result, popularTags] = await Promise.all([
    search ? tunes.list(filters) : { items: [], next: null, total: null },
    tunes.listPopularTags(12),
  ]);

  return (
    <HomeFeed
      key={JSON.stringify(filters)}
      initialPage={result}
      invalidSearch={!search}
      popularTags={popularTags}
      filters={filters}
    />
  );
}
