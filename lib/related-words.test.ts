import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_RELATED_WORDS, relatedWords } from "./related-words";

const words = (...texts: string[]) => relatedWords(...texts).map(({ word }) => word);

test("English words are normalized, singularized, deduplicated and filtered", () => {
  assert.deepEqual(words("The ＺＥＢＲＡS and a zebra, it is my MIDI song 123 ok", "Glass chess"), [
    "zebra",
    "glass",
    "chess",
  ]);
});

test("Japanese content words remain while particles, short kana and generic words are dropped", () => {
  const result = words("夜明けのゲーム", "これは空の曲です。よろしくお願いしました。");
  assert.ok(result.includes("ゲーム"));
  assert.ok(result.some((word) => word.startsWith("夜明")));
  for (const word of ["の", "です", "これは", "空", "曲", "しました"]) {
    assert.ok(!result.includes(word), word);
  }
});

test("links, punctuation and empty text give no words and long text is bounded", () => {
  assert.deepEqual(words("https://example.test/watch?v=abc", "!!! %_\\ ...", ""), []);
  const many = Array.from({ length: 100 }, (_, i) => "word" + i).join(" ");
  assert.equal(relatedWords(many).length, MAX_RELATED_WORDS);
});
