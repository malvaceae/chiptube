import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LinkedText } from "../components/ui/linked-text";
import { findLinks } from "./linked-text";

const urls = (text: string) => findLinks(text).map(({ url }) => url);

test("links only HTTP(S) URLs and leaves surrounding punctuation outside", () => {
  for (const [text, expected] of [
    ["見て https://example.com/a。次", ["https://example.com/a"]],
    ["詳しくはhttps://example.com/をご覧ください", ["https://example.com/"]],
    ["see https://example.com/a., then", ["https://example.com/a"]],
    ["(https://example.com/a).", ["https://example.com/a"]],
    ["https://example.com/A_(b)_[c]!", ["https://example.com/A_(b)_[c]"]],
    ["(see https://example.com/A_(b))", ["https://example.com/A_(b)"]],
    ["https://example.com（公式） https://example.com(公式)", Array(2).fill("https://example.com")],
    [
      "[https://example.com/a](http://example.net)",
      ["https://example.com/a", "http://example.net"],
    ],
    ["'HTTPS://EXAMPLE.COM/?q=1'", ["HTTPS://EXAMPLE.COM/?q=1"]],
    [
      "https://example.com/?u=http://example.net/a",
      ["https://example.com/?u=http://example.net/a"],
    ],
    ["http://[::1]/ <https://example.com>", ["http://[::1]/", "https://example.com"]],
    ["javascript:alert(1) data:text/html,x ftp://example.com //example.com", []],
    ["http:// http://... https:///path https://? http://[", []],
  ] as const)
    assert.deepEqual(urls(text), expected, text);
});

test("renders user text as text with safe links", () => {
  const html = renderToStaticMarkup(
    createElement(LinkedText, { text: '<img src=x>\nhttps://example.com/a?b=1&c=2"\n終わり' }),
  );
  assert.equal(
    html,
    '&lt;img src=x&gt;\n<a class="textLink" href="https://example.com/a?b=1&amp;c=2" rel="ugc nofollow noopener" target="_blank">https://example.com/a?b=1&amp;c=2</a>&quot;\n終わり',
  );
});

test("a URL cut by a page boundary keeps its whole destination on both pages", () => {
  const text = "ab https://example.com/path cd";
  for (const [start, end, shown] of [
    [0, 10, "https:/"],
    [10, text.length, "/example.com/path"],
  ] as const) {
    const html = renderToStaticMarkup(createElement(LinkedText, { text, start, end }));
    assert.ok(html.includes(`href="https://example.com/path"`));
    assert.ok(html.includes(`>${shown}</a>`), html);
  }
});
