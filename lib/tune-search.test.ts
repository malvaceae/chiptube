import assert from "node:assert/strict";
import { test } from "node:test";
import { feedHref, parseTuneSearch, toggleTag, tuneSearch } from "./tune-search";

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
