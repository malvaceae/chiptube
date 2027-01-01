import { searchQuerySchema, tagInputSchema, tagSlugs, type TuneSort } from "./validation/schemas";

export interface TuneFilters {
  sort?: TuneSort;
  query: string;
  tags: string[];
}

export function tuneSearch(query: string, names: readonly string[]) {
  const term = searchQuerySchema.safeParse(query);
  if (!term.success) return "term" as const;
  if (names.some((name) => !tagInputSchema.safeParse(name).success)) return "tag" as const;
  return { query: term.data, tags: tagSlugs(names) };
}

export function parseTuneSearch(text: string, selected: readonly string[] = []) {
  const names = [...selected];
  const query = text.replace(/(?:^|\s)[#＃](\S+)/gu, (_, name: string) => {
    names.push(name);
    return "";
  });
  return tuneSearch(query, names);
}

export function toggleTag(tags: string[], slug: string) {
  if (tags.includes(slug)) return tags.filter((tag) => tag !== slug);
  return [...tags, slug];
}

export function feedHref({ sort, query, tags }: TuneFilters) {
  const params = new URLSearchParams();
  if (sort) params.set("sort", sort);
  const text = [query, ...tags.map((tag) => "#" + tag)].join(" ").trim();
  if (text) params.set("q", text);
  return params.size ? "/?" + params.toString() : "/";
}
