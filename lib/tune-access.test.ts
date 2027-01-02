import assert from "node:assert/strict";
import { test } from "node:test";
import { handleTuneAccessError, loadTuneSections } from "./tune-access";

test("a failed tune section preserves the other result, including an empty list", async () => {
  const empty = { items: [], total: 0, next: null };
  const failure = new Error("private details");
  assert.deepEqual(await loadTuneSections(Promise.reject(failure), Promise.resolve(empty)), {
    comments: { failed: true },
    related: empty,
  });
  assert.deepEqual(await loadTuneSections(Promise.resolve(empty), Promise.reject(failure)), {
    comments: empty,
    related: { failed: true },
  });
  assert.deepEqual(await loadTuneSections(Promise.reject(failure), Promise.reject(failure)), {
    comments: { failed: true },
    related: { failed: true },
  });
});

test("a failed refresh invalidates both lists recovered after an earlier failure", async () => {
  const fail = () =>
    loadTuneSections(Promise.reject({ status: 503 }), Promise.reject({ status: 503 }));
  const first = await fail();
  const refreshed = await fail();
  assert.notEqual(first.comments, refreshed.comments);
  assert.notEqual(first.related, refreshed.related);
});

test("only transport failures produce a single warning without exception details", async (ctx) => {
  const warn = ctx.mock.method(console, "warn", () => {});
  const api = { status: 503 };
  await loadTuneSections(Promise.reject(api), Promise.reject(api));
  assert.equal(warn.mock.callCount(), 0);
  const failure = new TypeError("private details");
  await loadTuneSections(Promise.reject(failure), Promise.reject(failure));
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [["Failed to fetch tune sections."]],
  );
});

test("an expired or changed account denies access to a loaded tune", () => {
  for (const status of [401, 403, 409]) {
    assert.equal(handleTuneAccessError({ status }), null);
  }
});

test("transport and server failures remain retryable without discarding the tune", () => {
  for (const failure of [new TypeError("Network unavailable"), { status: 500 }, { status: 429 }]) {
    assert.throws(
      () => handleTuneAccessError(failure),
      (actual: unknown) => actual === failure,
    );
  }
});
