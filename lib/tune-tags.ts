import {
  MAX_TAGS_PER_TUNE,
  MAX_TAG_LENGTH,
  normalizeTagSlug,
  splitTags,
  tagInputSchema,
} from "./validation/schemas";
export function tagName(value: string) {
  return value
    .trim()
    .replace(/^[#＃]/, "")
    .trim();
}
export function addTags(selected: string[], draft: string | readonly string[]) {
  const tags = [...selected];
  const slugs = new Set(tags.map(normalizeTagSlug));
  const names = typeof draft === "string" ? splitTags(draft).map(tagName) : draft;
  for (const name of names) {
    const key = normalizeTagSlug(name);
    if (name.length > MAX_TAG_LENGTH || key.length > MAX_TAG_LENGTH)
      return { error: "tagTooLong" } as const;
    if (!tagInputSchema.safeParse(name).success) return { error: "checkTuneTags" } as const;
    if (slugs.has(key)) continue;
    if (tags.length === MAX_TAGS_PER_TUNE) return { error: "tagLimit" } as const;
    slugs.add(key);
    tags.push(name);
  }
  return { tags };
}
