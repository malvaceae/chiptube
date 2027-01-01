import assert from "node:assert/strict";
import { test } from "node:test";
import { feedHref, parseTuneSearch, toggleTag, tuneSearch } from "./tune-search";
import { addTags } from "./tune-tags";
import { listTunesInputSchema, publishFields } from "./validation/schemas";

test("search and publication limit both the original tag and its normalized key", () => {
  const query = "🎹".repeat(50);
  const name = "𝔸".repeat(16);
  const fields = { title: "Test", status: "draft" };
  assert.deepEqual(parseTuneSearch(` ${query} ＃${name} `, []), { query, tags: ["a".repeat(16)] });
  assert.deepEqual(addTags([], ` #${name} `), { tags: [name] });
  assert.deepEqual(publishFields.parse({ ...fields, tags: [` ${name} `] }).tags, [name]);
  assert.equal(listTunesInputSchema.safeParse({ query, tags: [name] }).success, true);
  assert.equal(parseTuneSearch(query + "a", []), "term");
  assert.equal(listTunesInputSchema.safeParse({ query: query + "a" }).success, false);

  const expanded = "𠮷".repeat(14) + "㍿";
  assert.deepEqual(parseTuneSearch("#" + expanded, []), {
    query: "",
    tags: ["𠮷".repeat(14) + "株式会社"],
  });
  for (const tag of [name + "a", expanded + "a"]) {
    assert.equal(parseTuneSearch("#" + tag, []), "tag");
    assert.deepEqual(addTags([], "#" + tag), { error: "tagTooLong" });
    assert.equal(publishFields.safeParse({ ...fields, tags: [tag] }).success, false);
    assert.equal(listTunesInputSchema.safeParse({ tags: [tag] }).success, false);
  }
});

test("search adds normalized tags to the selection and keeps C# in the title", () => {
  const search = parseTuneSearch("  Night #ChipTune C#　＃８bit #C# ", ["chiptune"]);
  assert.deepEqual(search, { query: "Night C#", tags: ["chiptune", "8bit", "c#"] });
  assert.equal(
    feedHref({ ...search, sort: "latest" }),
    "/?sort=latest&q=Night+C%23&tag=chiptune&tag=8bit&tag=c%23",
  );
  assert.equal(feedHref({ query: "", tags: [] }), "/");
});

test("search keeps every distinct tag, even beyond the publication limit", () => {
  const tags = Array.from({ length: 8 }, (_, i) => "tag" + i);
  assert.deepEqual(parseTuneSearch("#TAG0", tags), { query: "", tags });
  assert.deepEqual(tuneSearch("", [...tags, "ＴＡＧ０"]), { query: "", tags });
  assert.deepEqual(parseTuneSearch("#extra", tags), { query: "", tags: [...tags, "extra"] });
  assert.deepEqual(toggleTag(tags, "extra"), [...tags, "extra"]);
});

test("search reports the invalid field and checks the term before tags", () => {
  assert.equal(tuneSearch("bad\0query", []), "term");
  assert.equal(parseTuneSearch("#8bit #!!!", []), "tag");
  assert.equal(parseTuneSearch("x".repeat(101), []), "term");
  assert.equal(parseTuneSearch("x".repeat(101) + " #!!!", []), "term");
  assert.equal(parseTuneSearch("x".repeat(100) + " #" + "x".repeat(33), []), "tag");
});

test("toggling a tag preserves the remaining filters, including an explicit default sort", () => {
  const filters = { sort: "latest" as const, query: "Night", tags: ["chiptune"] };
  const tags = toggleTag(filters.tags, "8bit");
  assert.equal(feedHref({ ...filters, tags }), "/?sort=latest&q=Night&tag=chiptune&tag=8bit");
  assert.deepEqual(toggleTag(tags, "chiptune"), ["8bit"]);
});
