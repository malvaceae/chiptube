import assert from "node:assert/strict";
import { test } from "node:test";
import { CardLike } from "./card-like";

test("a reopened card waits for the same like without submitting it again", async () => {
  const card = new CardLike();
  const pending = Promise.withResolvers<{ liked: boolean; likeCount: number }>();
  const first = card.submit("listener", () => pending.promise);
  const reopened = card.forAccount("listener");
  assert.equal(reopened, pending.promise);
  assert.equal(await card.submit("listener", () => assert.fail("duplicate like")), null);
  const result = { liked: true, likeCount: 5 };
  pending.resolve(result);
  assert.deepEqual(await first, result);
  assert.deepEqual(await reopened, result);
  assert.equal(card.forAccount("listener"), null);
});

test("a previous account's response cannot clear a new request and failure allows retry", async () => {
  const card = new CardLike();
  const old = card.submit("first", async () => ({ liked: true, likeCount: 1 }));
  assert.equal(card.forAccount("second"), null);
  const pending = Promise.withResolvers<{ liked: boolean; likeCount: number }>();
  const current = card.submit("second", () => pending.promise);
  await old;
  assert.equal(card.forAccount("second"), pending.promise);
  pending.reject(new Error("offline"));
  await assert.rejects(current, /offline/);
  assert.equal(card.forAccount("second"), null);
  const result = { liked: false, likeCount: 0 };
  assert.deepEqual(await card.submit("second", async () => result), result);
});
