import assert from "node:assert/strict";
import { it } from "node:test";
import {
  formatBpm,
  formatCount,
  formatDate,
  formatPosition,
  formatSeconds,
  parsePosition,
} from "./format";
import { bpmToMicroseconds, microsecondsToBpm } from "./midi/tempo";

it("shortens SMF tempos without rounding manually entered fractions to nearby integers", () => {
  for (const bpm of [126, 140, 126.5, 98.75, 126.125]) {
    assert.equal(formatBpm(microsecondsToBpm(bpmToMicroseconds(bpm))), String(bpm));
  }
  assert.equal(formatBpm(126.0001), "126.0001");
  for (const us of [1, 476191, 12345678, 0xfffffe, 0xffffff]) {
    const displayed = Number(formatBpm(microsecondsToBpm(us)));
    assert.ok(displayed >= microsecondsToBpm(0xffffff));
    assert.equal(bpmToMicroseconds(displayed), us);
  }
});

it("rounds the Studio clock to milliseconds without changing the elapsed full seconds", () => {
  assert.equal(formatSeconds(59.9999), "00:59");
  assert.equal(formatPosition(59.9999), "01:00.000");
  assert.equal(formatPosition(6001.05), "100:01.050");
  for (const time of [0, 0.001, 59.123, 60, 300.9, 6001.05]) {
    assert.equal(parsePosition(formatPosition(time)), time);
  }
  assert.equal(parsePosition(" 2:03,250 "), 123.25);
  assert.equal(parsePosition("123.25"), 123.25);
  for (const value of ["", "1:60", "-1", "1:20:0", "NaN", "1e4", "3a", "9".repeat(500)]) {
    assert.equal(parsePosition(value), null);
  }
});

it("formats counts and UTC dates consistently for each language", () => {
  assert.equal(formatCount(1, "en", "play"), "1 play");
  assert.equal(formatCount(2301, "ja", "play"), "2,301回再生");
  assert.equal(formatCount(0, "en", "like"), "0 likes");
  assert.equal(formatDate("2026-01-01T08:59:00+09:00", "ja"), "2025年12月31日");
  assert.equal(formatDate("invalid", "en"), "");
});
