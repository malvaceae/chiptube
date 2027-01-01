import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PageControls } from "@/components/catalog/page-controls";
import { DisplayContext } from "@/hooks/use-preferences";
import { appendPost, mergePage } from "./pages";

test("pending page controls stay focusable with aria-disabled for both section retry and load more", () => {
  const display = {
    locale: "en",
    theme: "dark",
    color: "dark",
    setLocale() {},
    setTheme() {},
  } as const;
  function render(retryHeading?: React.RefObject<HTMLHeadingElement | null>, loading = true) {
    const controls = createElement(PageControls, {
      available: false,
      failed: !!retryHeading,
      loading,
      more: async () => {},
      retryHeading,
    });
    return renderToStaticMarkup(createElement(DisplayContext, { value: display }, controls));
  }
  const retry = render(createRef<HTMLHeadingElement>());
  assert.match(retry, / aria-disabled="true"/);
  assert.match(retry, / aria-busy="true"/);
  assert.doesNotMatch(retry, / disabled=/);
  assert.doesNotMatch(retry, /role="alert"/);
  const failed = render(createRef<HTMLHeadingElement>(), false);
  assert.match(failed, /role="alert"/);
  assert.doesNotMatch(failed, /disabled=/);
  const more = render();
  assert.match(more, / aria-disabled="true"/);
  assert.match(more, / aria-busy="true"/);
  assert.doesNotMatch(more, / disabled=/);
});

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
