import {
  MAX_TAGS_PER_TUNE,
  MAX_TAG_LENGTH,
  normalizeTagSlug,
  splitTags,
  tagInputSchema,
} from "./validation/schemas";

export function tagListPlacement(above: number, below: number, toSubmit: number) {
  // 欄との隙間4pxに加えて、隣の操作領域まで6px空ける。
  const spaceBelow = Math.min(below, toSubmit);
  const up = spaceBelow < 175 && (above > spaceBelow || toSubmit < 72);
  return { up, available: up ? above : spaceBelow };
}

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
    if (!tagInputSchema.safeParse(name).success) {
      const tooLong = name.length > MAX_TAG_LENGTH || key.length > MAX_TAG_LENGTH;
      if (key && !name.includes("\0") && name.isWellFormed() && tooLong)
        return { error: "tagTooLong" } as const;
      return { error: "checkTuneTags" } as const;
    }
    if (slugs.has(key)) continue;
    if (tags.length === MAX_TAGS_PER_TUNE) return { error: "tagLimit" } as const;
    slugs.add(key);
    tags.push(name);
  }
  return { tags };
}
