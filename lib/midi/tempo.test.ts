import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TempoMap, bpmToMicroseconds, microsecondsToBpm } from "./tempo";

describe("TempoMap", () => {
  it("never converts invalid input to a non-finite or out-of-range SMF tempo", () => {
    for (const tempo of [-1, 0, 0.25, 0x1000000, Infinity, NaN])
      assert.throws(() => microsecondsToBpm(tempo), RangeError);
    for (const bpm of [-1, 0, 1, Number.MIN_VALUE, Number.MAX_VALUE, Infinity, NaN])
      assert.throws(() => bpmToMicroseconds(bpm), RangeError);
    for (const us of [1, 500000, 0xffffff])
      assert.equal(bpmToMicroseconds(microsecondsToBpm(us)), us);
  });

  it("does not accumulate fractional-second error across many tempo boundaries", () => {
    const events = Array.from({ length: 961 }, (_, tick) => ({
      tick,
      microsecondsPerQuarter: tick % 2 ? 600000 : 400000,
    }));
    const map = new TempoMap(480, events);
    assert.equal(map.tickToSeconds(960), 1);
    assert.equal(map.secondsToTick(1), 960);
    assert.equal(
      new TempoMap(480, [{ tick: 96, microsecondsPerQuarter: 1000000 }]).tickToSeconds(192),
      0.3,
    );
  });

  it("accepts unsorted tempo edits without reordering their source", () => {
    const source = Object.freeze([
      { tick: 960, microsecondsPerQuarter: 250_000 },
      { tick: 480, microsecondsPerQuarter: 1_000_000 },
      { tick: 480, microsecondsPerQuarter: 750_000 },
    ]);
    const map = new TempoMap(480, source);
    assert.equal(map.tickToSeconds(960), 1.25);
    assert.equal(map.secondsToTick(1.5), 1440);
    assert.equal(source[0].tick, 960);
  });

  it("defaults to 120 BPM when no tempo events are provided", () => {
    const map = new TempoMap(480, []);
    assert.equal(map.events.length, 1);
    assert.equal(map.events[0].bpm, 120);
    assert.equal(map.tickToSeconds(0), 0);
    assert.equal(map.tickToSeconds(480), 0.5);
    assert.equal(map.secondsToTick(0.5), 480);
  });

  it("integrates multiple tempo changes accurately in both directions", () => {
    // 0..480 ticks at 120 BPM (0.5s), 480..960 ticks at 60 BPM (1.0s), 960..1440 ticks at 240 BPM (0.25s)
    const map = new TempoMap(480, [
      { tick: 0, microsecondsPerQuarter: bpmToMicroseconds(120) },
      { tick: 480, microsecondsPerQuarter: bpmToMicroseconds(60) },
      { tick: 960, microsecondsPerQuarter: bpmToMicroseconds(240) },
    ]);

    assert.ok(Math.abs(map.tickToSeconds(480) - 0.5) < 1e-9);
    assert.ok(Math.abs(map.tickToSeconds(960) - 1.5) < 1e-9);
    assert.ok(Math.abs(map.tickToSeconds(1440) - 1.75) < 1e-9);

    assert.ok(Math.abs(map.secondsToTick(0.25) - 240) < 1e-6);
    assert.ok(Math.abs(map.secondsToTick(1.0) - 720) < 1e-6);
    assert.ok(Math.abs(map.secondsToTick(1.625) - 1200) < 1e-6);
  });

  it("keeps the last tempo when multiple events share the same tick", () => {
    const map = new TempoMap(480, [
      { tick: 0, microsecondsPerQuarter: 500_000 },
      { tick: 0, microsecondsPerQuarter: 250_000 },
    ]);

    assert.equal(map.events.length, 1);
    assert.equal(microsecondsToBpm(map.events[0].microsecondsPerQuarter), 240);
    assert.equal(map.tickToSeconds(480), 0.25);
  });
});
