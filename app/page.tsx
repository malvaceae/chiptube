import { tunes } from "cdk-blocks";
import { HomeFeed } from "@/components/home-feed";
import { listTunesInputSchema, type TuneSort } from "@/lib/validation/schemas";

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

  const input = listTunesInputSchema.safeParse({ sort, query, tag });
  const [result, popularTags] = await Promise.all([
    input.success ? tunes.list(input.data) : { items: [], next: null, total: null },
    tunes.listPopularTags(12),
  ]);

  return (
    <HomeFeed
      key={JSON.stringify([sort, query, tag])}
      initialPage={result}
      invalidSearch={!input.success}
      popularTags={popularTags}
      initialSort={sort}
      initialQuery={query}
      initialTag={tag}
    />
  );
}
