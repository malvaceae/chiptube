import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SMF_LIMITS,
  SmfParseError,
  encodeSmf,
  encodeVlq,
  parseSmf,
  parseSmfBlob,
  parseSmfDocumentBlob,
  createMidiSong,
  summarizeSong,
} from "./index";

const end = [0, 0xff, 0x2f, 0];
const note = [0, 0x90, 60, 100, 1, 0x80, 60, 55];

function chunk(id: string, data: number[]): number[] {
  const n = data.length;
  return [
    ...new TextEncoder().encode(id),
    n >>> 24,
    (n >>> 16) & 255,
    (n >>> 8) & 255,
    n & 255,
    ...data,
  ];
}

function header(format = 0, count = 1, division = 480): number[] {
  return chunk("MThd", [0, format, count >>> 8, count & 255, division >>> 8, division & 255]);
}

function file(...events: number[]): Uint8Array {
  return Uint8Array.from([...header(), ...chunk("MTrk", events)]);
}

function repeated(count: number, events: number[]): Uint8Array {
  const size = count * events.length + end.length;
  const result = new Uint8Array(22 + size);
  result.set([...header(), ...chunk("MTrk", [])]);
  new DataView(result.buffer).setUint32(18, size);
  for (let i = 0; i < count; i++) result.set(events, 22 + i * events.length);
  result.set(end, result.length - end.length);
  return result;
}

describe("SMF boundaries", () => {
  it("checks blob size before allocating an ArrayBuffer", async () => {
    class OversizedBlob extends Blob {
      override get size() {
        return DEFAULT_SMF_LIMITS.maxBytes + 1;
      }
      override arrayBuffer(): Promise<ArrayBuffer> {
        throw new Error("Unexpected read");
      }
    }
    await assert.rejects(parseSmfBlob(new OversizedBlob()), { code: "FILE_TOO_LARGE" });
    await assert.rejects(parseSmfDocumentBlob(new OversizedBlob()), { code: "FILE_TOO_LARGE" });
    const bytes = file(...note, ...end);
    assert.deepEqual(await parseSmfBlob(new Blob([Uint8Array.from(bytes)])), parseSmf(bytes));
  });

  it("reads an independent-pattern file as a document without choosing a song", async () => {
    const blob = new Blob([
      Uint8Array.from([
        ...header(2, 2),
        ...chunk("MTrk", end),
        ...chunk("MTrk", [...note, ...end]),
      ]),
    ]);
    await assert.rejects(parseSmfBlob(blob), { code: "PATTERN_REQUIRED" });
    const doc = await parseSmfDocumentBlob(blob);
    assert.equal(doc.tracks.length, 2);
    assert.equal(createMidiSong(doc, { patternIndex: 1 }).tracks[0].notes.length, 1);
    assert.equal(createMidiSong(doc, { patternIndex: 0 }).tracks[0].notes.length, 0);
  });

  it("skips a cancelled file before reading and before parsing the result", async () => {
    const controller = new AbortController();
    const read = Promise.withResolvers<ArrayBuffer>();
    let reads = 0;
    class SlowBlob extends Blob {
      override arrayBuffer() {
        reads++;
        return read.promise;
      }
    }
    const pending = parseSmfBlob(new SlowBlob(), controller.signal);
    controller.abort();
    read.resolve(new ArrayBuffer(0));
    await assert.rejects(pending, { name: "AbortError" });
    await assert.rejects(parseSmfBlob(new SlowBlob(), controller.signal), { name: "AbortError" });
    assert.equal(reads, 1);
  });

  it("checks every chunk boundary, the declared count and the format", () => {
    const track = chunk("MTrk", end);
    for (const bytes of [
      header(),
      header(1, 0),
      [...header(0, 2), ...track, ...track],
      [...header(1, 2), ...track],
      [...header(1), ...track, ...track],
      [...header(), ...track, 0],
      [...header(), ...track, ...header()],
      [...header(), ...track.slice(0, -1)],
      [...header(), ...chunk("MTrk", [])],
    ])
      assert.throws(() => parseSmf(Uint8Array.from(bytes)), SmfParseError);
    assert.equal(parseSmf(file(...end)).durationTicks, 0);
  });

  it("requires one final End of Track, even in an empty track", () => {
    for (const events of [note, [...end, ...note], [...end, ...end], [0, 255, 47, 1, 0]]) {
      assert.throws(() => parseSmf(file(...events)), SmfParseError);
    }
  });
  it("rejects status bytes in channel data, direct system messages and malformed metadata", () => {
    for (const event of [
      [0x90, 0x81, 1],
      [0x80, 1, 0x90],
      [0xc0, 0xff],
      [0xd0, 0x80],
      [0xe0, 4, 0x80],
      [0xf1, 1, 2],
      [0xf2, 1, 2],
      [0xf8, 1, 2],
      [0xff, 0x80, 0],
      [0xff, 0x51, 2, 1, 2],
      [0xff, 0x51, 3, 0, 0, 0],
      [0xff, 0x58, 3, 4, 2, 24],
      [0xff, 0x59, 2, 8, 0],
      [0xff, 0x59, 2, 248, 0],
      [0xff, 0x59, 2, 0, 2],
      [0xff, 0x7f, 0],
      [0xff, 0x7f, 2, 0, 1],
      [0xff, 0x54, 5, 24, 0, 0, 0, 0],
      [0xff, 0x54, 5, 23, 60, 0, 0, 0],
      [0xff, 0x54, 5, 23, 59, 60, 0, 0],
      [0xff, 0x54, 5, 23, 59, 59, 24, 0],
      [0xff, 0x54, 5, 23, 59, 59, 23, 100],
    ])
      assert.throws(() => parseSmf(file(0, ...event, ...end)), SmfParseError);
  });
  it("rejects skipped drop-frame numbers in both parser and encoder", () => {
    for (const frame of [0, 1]) {
      for (const [hour, minute, second] of [
        [0x40, 1, 0],
        [0x57, 59, 0],
        [0x40, 10, 0],
        [0x40, 1, 1],
        [0x60, 1, 0],
      ]) {
        const data = Uint8Array.of(hour, minute, second, frame, 0);
        const bytes = file(0, 255, 0x54, 5, ...data, ...end);
        const event = { type: "meta" as const, tick: 0, metaType: 0x54, data };
        const encode = () =>
          encodeSmf({ format: 0, division: 480, tracks: [{ endTick: 0, events: [event] }] });
        if (hour < 0x60 && minute % 10 && second === 0) {
          assert.throws(() => parseSmf(bytes), { code: "INVALID_EVENT" });
          assert.throws(encode, { code: "INVALID_EVENT" });
        } else {
          assert.deepEqual(encodeSmf(parseSmf(bytes)), bytes);
          assert.deepEqual(encode(), bytes);
        }
      }
    }
    const valid = file(0, 255, 0x54, 5, 0x40, 1, 0, 2, 0, ...end);
    assert.deepEqual(encodeSmf(parseSmf(valid)), valid);
  });

  it("keeps valid key signatures, SMPTE offsets and manufacturer data", () => {
    const input = file(
      0,
      255,
      0x54,
      5,
      0x57,
      59,
      59,
      29,
      99,
      0,
      255,
      0x59,
      2,
      249,
      1,
      0,
      255,
      0x59,
      2,
      7,
      0,
      0,
      255,
      0x7f,
      4,
      0,
      1,
      2,
      255,
      ...end,
    );
    assert.deepEqual(encodeSmf(parseSmf(input)), input);
  });
  it("distinguishes fragmented SysEx from arbitrary F7 escapes", () => {
    const start = [0, 0xf0, 2, 0x7d, 1];
    const finish = [4, 0xf7, 2, 2, 0xf7];
    assert.equal(
      parseSmf(file(...start, 0, 0xff, 1, 0, ...finish, 0, 0xf7, 2, 0xf8, 0xfa, ...end))
        .durationTicks,
      4,
    );
    for (const body of [
      start,
      [...start, ...note, ...finish],
      [...start, ...start, ...finish],
      [...start, 0, 0xf7, 1, 0x12],
    ]) {
      assert.throws(() => parseSmf(file(...body, ...end)), SmfParseError);
    }
  });
  it("clears running status at every Meta and SysEx boundary", () => {
    for (const event of [
      [0xff, 1, 0],
      [0xf0, 2, 0x7d, 0xf7],
      [0xf7, 1, 0xf8],
    ]) {
      assert.throws(() => parseSmf(file(0, 0x90, 60, 10, 0, ...event, 1, 60, 0, ...end)), {
        code: "INVALID_RUNNING_STATUS",
      });
    }
  });
  it("reads known prefixes of longer meta events without 32-bit wraparound", () => {
    const song = parseSmf(
      file(0, 0xff, 0x51, 4, 6, 0x1a, 0x80, 99, 0, 0xff, 0x58, 5, 3, 31, 24, 8, 99, ...end),
    );
    assert.equal(song.tempos[0].bpm, 150);
    assert.equal(song.timeSignatures[0].denominator, 2 ** 31);
  });
  it("enforces the note and event limits across all tracks including meta events", () => {
    const t = chunk("MTrk", [...note, ...end]);
    const input = Uint8Array.from([...header(1, 2), ...t, ...t]);
    assert.throws(() => parseSmf(input, { maxNotes: 1 }), { code: "TOO_MANY_NOTES" });
    assert.throws(() => parseSmf(input, { maxEvents: 5 }), { code: "TOO_MANY_EVENTS" });
    assert.equal(summarizeSong(parseSmf(input, { maxNotes: 2, maxEvents: 6 })).noteCount, 2);
  });
  it("rejects non-minimal VLQs in delta times and event lengths", () => {
    assert.throws(() => parseSmf(file(0x81, 0x80, 0x80, 0x80, 0, 255, 47, 0)), {
      code: "MALFORMED_VLQ",
    });
    for (const bad of [
      [128, 0, 255, 47, 0],
      [0, 255, 47, 128, 0],
      [0, 255, 1, 128, 1, 65, ...end],
      [0, 247, 128, 0, ...end],
    ]) {
      assert.throws(() => parseSmf(file(...bad)), { code: "MALFORMED_VLQ" });
    }
  });

  it("encodes only integer VLQs of at most four bytes", () => {
    assert.deepEqual(encodeVlq(0), [0]);
    assert.deepEqual(encodeVlq(127), [127]);
    assert.deepEqual(encodeVlq(128), [129, 0]);
    assert.deepEqual(encodeVlq(0x0fffffff), [255, 255, 255, 127]);
    for (const n of [-1, 0.5, 0x10000000, 2 ** 32, NaN, Infinity])
      assert.throws(() => encodeVlq(n), RangeError);
  });
  it("keeps Format 0, the original track and the trailing rest on multiple writes", () => {
    const bytes = file(...note, ...encodeVlq(1919), 255, 47, 0);
    let song = parseSmf(bytes);
    for (let i = 0; i < 2; i++) {
      song = parseSmf(encodeSmf(song));
      assert.equal(song.format, 0);
      assert.equal(song.tracks.length, 1);
      assert.equal(song.durationTicks, 1920);
      assert.equal(song.durationSeconds, 2);
    }
  });
  it("round-trips 128 tracks without adding conductors", () => {
    const count = DEFAULT_SMF_LIMITS.maxTracks;
    const input = Uint8Array.from([
      ...header(1, count),
      ...Array.from({ length: count }, () => chunk("MTrk", end)).flat(),
    ]);
    assert.equal(parseSmf(encodeSmf(parseSmf(input))).tracks.length, count);
  });
  it("encodes a large single track and summarizes dense tempo changes", () => {
    const bytes = repeated(20_000, note);
    const reparsed = parseSmf(encodeSmf(parseSmf(bytes)));
    assert.equal(summarizeSong(reparsed).noteCount, 20_000);
    const dense = repeated(140_000, [1, 255, 81, 3, 6, 26, 128]);
    const summary = summarizeSong(parseSmf(dense));
    assert.equal(summary.minBpm, 120);
    assert.equal(summary.maxBpm, 150);
  });
});
