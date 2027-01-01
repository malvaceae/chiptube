import assert from "node:assert/strict";
import { test } from "node:test";
import { feedHref, parseTuneSearch, readFeedSearch, toggleTag, tuneSearch } from "./tune-search";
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
    "/?sort=latest&q=Night+C%23+%23chiptune+%238bit+%23c%23",
  );
  assert.equal(feedHref({ query: "", tags: [] }), "/");
});

test("feed URLs combine keywords and tag keys in one form-encoded search value", () => {
  assert.equal(feedHref({ query: "game", tags: ["midi", "chip"] }), "/?q=game+%23midi+%23chip");
  assert.equal(feedHref({ query: "", tags: ["c++"] }), "/?q=%23c%2B%2B");
  assert.equal(feedHref({ query: "#", tags: ["#"] }), "/?q=%23+%23%23");
  for (const text of [
    "  #MIDI game ＃ｃｈｉｐ #midi  music  ",
    "# #Ｃ＃ C# + %23 & = ? / : 🎹 #++ ＃＃",
    "＃ #_ #♯ #♭ #é #e\u0301 #和音 #lo-fi #A+B",
    "🎹".repeat(50) + " #" + "𠮷".repeat(16),
  ]) {
    const search = parseTuneSearch(text);
    assert.ok(typeof search !== "string");
    const url = new URL(feedHref(search), "https://example.test");
    assert.deepEqual([...url.searchParams.keys()], ["q"]);
    assert.equal(url.hash, "");
    assert.deepEqual(parseTuneSearch(url.searchParams.get("q")!), search);
  }
  const spaced = tuneSearch("", ["Chip Tune", "ＣＨＩＰ-Tune"]);
  assert.deepEqual(spaced, { query: "", tags: ["chip-tune"] });
  assert.equal(feedHref(spaced), "/?q=%23chip-tune");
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

test("invalid feed searches keep valid tags removable and bad input editable", () => {
  for (const query of ["x".repeat(101), "game #!!!"]) {
    const initial = readFeedSearch(`＃ＭＩＤＩ ${query} #midi`);
    assert.deepEqual(initial, { filters: { query, tags: ["midi"] }, invalidSearch: true });
    const toggle = (tags: string[]) =>
      feedHref({ sort: "popular", query, tags: toggleTag(tags, "chip") });
    const url = new URL(toggle(initial.filters.tags), "https://example.test");
    assert.deepEqual(
      [...url.searchParams],
      [
        ["sort", "popular"],
        ["q", `${query} #midi #chip`],
      ],
    );
    const after = readFeedSearch(url.searchParams.get("q")!);
    assert.equal(after.invalidSearch, true);
    assert.equal(toggle(after.filters.tags), feedHref({ ...initial.filters, sort: "popular" }));
    assert.deepEqual(parseTuneSearch("game", after.filters.tags), {
      query: "game",
      tags: ["midi", "chip"],
    });
  }
});

test("toggling a tag preserves the remaining filters, including an explicit default sort", () => {
  const filters = { sort: "latest" as const, query: "Night", tags: ["chiptune"] };
  const tags = toggleTag(filters.tags, "8bit");
  assert.equal(feedHref({ ...filters, tags }), "/?sort=latest&q=Night+%23chiptune+%238bit");
  assert.deepEqual(toggleTag(tags, "chiptune"), ["8bit"]);
});
