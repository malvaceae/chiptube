import assert from "node:assert/strict";
import { test } from "node:test";
import { handleTuneAccessError } from "./tune-access";

test("an expired or changed account denies access to a loaded tune", async () => {
  for (const status of [401, 403, 409]) {
    assert.equal(await Promise.reject({ status }).catch(handleTuneAccessError), null);
  }
});

test("transport and server failures remain retryable without discarding the tune", async () => {
  for (const failure of [new TypeError("Network unavailable"), { status: 500 }, { status: 429 }]) {
    await assert.rejects(
      Promise.reject(failure).catch(handleTuneAccessError),
      (actual: unknown) => actual === failure,
    );
  }
});
