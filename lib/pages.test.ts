import assert from "node:assert/strict";
import { test } from "node:test";
import { appendPost, mergePage } from "./pages";

test("later pages place local comments at their server position exactly once", () => {
  const next = { id: "first", at: "2020-01-01T00:00:00Z" };
  const post = { id: "mine" };
  const initial = appendPost({ items: [{ id: "first" }], total: 4, next }, post);
  assert.equal(appendPost(initial, post).total, 5);
  const more = mergePage(initial, { items: [{ id: "second" }], total: 6, next });
  assert.deepEqual(more.posted, [post]);
  const last = mergePage(more, {
    items: [{ id: "second" }, { id: "third" }, { id: "fourth" }, post, { id: "other" }],
    total: 6,
    next: null,
  });
  assert.equal(last.posted, undefined);
  assert.deepEqual(
    last.items.map((row) => row.id),
    ["first", "second", "third", "fourth", "mine", "other"],
  );
  assert.equal(last.total, 6);
});
