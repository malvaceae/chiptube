import assert from "node:assert/strict";
import { test } from "node:test";
import { handleTuneAccessError } from "./tune-access";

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
