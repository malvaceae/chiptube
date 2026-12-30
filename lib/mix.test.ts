import assert from "node:assert/strict";
import { it } from "node:test";
import { mixState, isAudible } from "./mix";

it("distinguishes mute settings from silence caused by other solos", () => {
  for (const [muted, solo, hasSolo, state, audible] of [
    [false, false, false, "mixNormal", true],
    [true, false, false, "mixMuted", false],
    [false, true, true, "solo", true],
    [true, true, true, "soloOverMute", true],
    [false, false, true, "excludedBySolo", false],
    [true, false, true, "mutedAndExcluded", false],
  ] as const) {
    const actual = mixState(muted, solo, hasSolo);
    assert.equal(actual, state);
    assert.equal(isAudible(actual), audible);
  }
});
