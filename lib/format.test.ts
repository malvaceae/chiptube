import assert from "node:assert/strict";
import { it } from "node:test";
import {
  formatBarUnit,
  formatBpm,
  formatCount,
  formatDate,
  formatDaysAgo,
  formatPosition,
  formatSeconds,
  formatSpokenTime,
  formatTuneAction,
  parsePosition,
} from "./format";
import { bpmToMicroseconds, microsecondsToBpm } from "./midi/tempo";

it("uses the singular bar unit only for one bar in English", () => {
  assert.equal(formatBarUnit("en", 1), "bar");
  assert.equal(formatBarUnit("en", 2), "bars");
  assert.equal(formatBarUnit("en"), "bars");
  assert.equal(formatBarUnit("ja", 1), "小節");
  assert.equal(formatBarUnit("ja", 2), "小節");
});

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
  assert.equal(formatCount(1, "en", "view"), "1 view");
  assert.equal(formatCount(0, "en", "view"), "0 views");
  assert.equal(formatCount(2301, "en", "view"), "2,301 views");
  assert.equal(formatCount(0, "ja", "view"), "0 回再生");
  assert.equal(formatCount(2301, "ja", "view"), "2,301 回再生");
  assert.equal(formatCount(2, "ja", "like"), "2いいね");
  assert.equal(formatCount(3, "ja", "tune"), "3作品");
  assert.equal(formatCount(0, "en", "like"), "0 likes");
  assert.equal(formatDate("2026-01-01T08:59:00+09:00", "ja"), "2025年12月31日");
  assert.equal(formatDate("invalid", "en"), "");
  assert.equal(formatDaysAgo(0, "ja"), "今日");
  assert.equal(formatDaysAgo(2, "ja"), "2日前");
  assert.equal(formatDaysAgo(1000, "ja"), "1,000日前");
  assert.equal(formatDaysAgo(1, "en"), "1 day ago");
  assert.equal(formatDaysAgo(2, "en"), "2 days ago");
});

it("names the tune and gives spoken times at the precision of the playback clock", () => {
  assert.equal(formatTuneAction("ja", "openTune", "曲"), "「曲」を開く");
  assert.equal(formatTuneAction("ja", "tuneActions", "曲"), "「曲」の操作");
  assert.equal(formatTuneAction("ja", "play", "曲"), "「曲」を再生");
  assert.equal(formatTuneAction("en", "play", "Demo"), "Play Demo");
  assert.equal(formatTuneAction("ja", "preview", "曲"), "「曲」を試聴");
  assert.equal(formatTuneAction("ja", "pause", "曲"), "「曲」を一時停止");
  assert.equal(formatTuneAction("ja", "cancelStart", "曲"), "「曲」の再生待ちを取り消す");
  assert.equal(formatTuneAction("en", "preview", "Demo"), "Preview Demo");
  assert.equal(formatSpokenTime(0, "ja"), "0秒");
  assert.equal(formatSpokenTime(61.9, "ja"), "1分1秒");
  assert.equal(formatSpokenTime(61, "en"), "1 minute 1 second");
  assert.equal(formatSpokenTime(120, "en"), "2 minutes 0 seconds");
});
