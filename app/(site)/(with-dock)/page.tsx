import { tunes } from "cdk-blocks";
import { readFeedSearch, type TuneFilters } from "@/lib/tune-search";
import { Feed, ResumeFeed } from "./feed";

export default async function HomePage({ searchParams }: PageProps<"/">) {
  const params = await searchParams;
  if (params.resume === "feed") return <ResumeFeed />;
  const sort = Array.isArray(params.sort) ? params.sort[0] : params.sort;
  const q = Array.isArray(params.q) ? params.q[0] : params.q;
  const { filters: search, invalidSearch } = readFeedSearch(q ?? "");
  const filters: TuneFilters = {
    sort: sort === "popular" || sort === "latest" ? sort : undefined,
    ...search,
  };
  const [initialPage, popularTags] = await Promise.all([
    invalidSearch ? { items: [], next: null, total: null } : tunes.list(filters),
    tunes.listPopularTags(12),
  ]);
  return (
    <Feed
      filters={filters}
      invalidSearch={invalidSearch}
      popularTags={popularTags}
      initialPage={initialPage}
    />
  );
}
