import { tunes } from "cdk-blocks";
import { tuneSearch, type TuneFilters } from "@/lib/tune-search";
import { Feed } from "./feed";

export default async function HomePage({ searchParams }: PageProps<"/">) {
  const { sort, q, tag } = await searchParams;
  const tags = typeof tag === "string" ? [tag] : (tag ?? []);
  const query = typeof q === "string" ? q.trim() : "";
  const search = tuneSearch(query, tags);
  const filters: TuneFilters = {
    sort: sort === "popular" || sort === "latest" ? sort : undefined,
    ...(search ?? { query, tags: [...new Set(tags)] }),
  };
  const [initialPage, popularTags] = await Promise.all([
    search ? tunes.list(filters) : { items: [], next: null, total: null },
    tunes.listPopularTags(12),
  ]);
  return (
    <Feed
      filters={filters}
      invalidSearch={!search}
      popularTags={popularTags}
      initialPage={initialPage}
    />
  );
}
