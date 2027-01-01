import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractPianoRollThumbnail,
  createMidiSong,
  encodeSmf,
  parseSmf,
  summarizeSong,
  tempoEvent,
} from "@/lib/midi";
import {
  UPLOAD_ID_PATTERN,
  createTuneInputSchema,
  idSchema,
  profileLookupSchema,
  relatedLimitSchema,
  popularLimitSchema,
  commentLimitSchema,
  addCommentInputSchema,
  listTunesInputSchema,
  normalizeTagSlug,
  publishFields,
  requestUploadInputSchema,
  summarizeMidiUpload,
  profileChangesSchema,
  updateProfileInputSchema,
  updateTuneInputSchema,
} from "./schemas";

describe("validation schemas and thumbnail extraction", () => {
  for (const [field, schema, max] of [
    ["title", createTuneInputSchema.shape.title, 100],
    ["description", createTuneInputSchema.shape.description, 2000],
    ["edited title", updateTuneInputSchema.shape.title, 100],
    ["edited description", updateTuneInputSchema.shape.description, 2000],
    ["display name", profileChangesSchema.shape.displayName, 60],
    ["bio", profileChangesSchema.shape.bio, 400],
    ["comment", addCommentInputSchema.shape.body, 1000],
    ["query", listTunesInputSchema.shape.query, 100],
  ] as const) {
    it(`checks the trimmed ${field} in UTF-16 code units`, () => {
      for (const value of ["音".repeat(max), "🎹".repeat(max / 2), "音".repeat(max - 2) + "🎹"]) {
        assert.equal(schema.parse("　" + value + " "), value);
        assert.equal(schema.safeParse(value + "a").success, false);
      }
      assert.equal(schema.safeParse("音".repeat(max - 1) + "🎹").success, false);
    });
  }

  it("reports the same title overflow on publication, creation and editing", () => {
    const input = { uploadId: "upload01", status: "draft" };
    const expected = publishFields.safeParse({ ...input, title: "a".repeat(101) }).error?.issues;
    assert.equal(expected?.[0].code, "too_big");
    const title = "🎹".repeat(51);
    assert.deepEqual(publishFields.safeParse({ ...input, title }).error?.issues, expected);
    assert.deepEqual(createTuneInputSchema.safeParse({ ...input, title }).error?.issues, expected);
    assert.deepEqual(
      updateTuneInputSchema.safeParse({ id: "tune", title }).error?.issues,
      expected,
    );
  });

  it("rejects malformed scalar RPC arguments and text that cannot be stored", () => {
    for (const value of [null, undefined, {}, 0, [], " ", "aa/b", "a".repeat(65)]) {
      assert.equal(idSchema.safeParse(value).success, false);
      assert.equal(profileLookupSchema.safeParse(value).success, false);
    }
    for (const [schema, max] of [
      [relatedLimitSchema, 20],
      [popularLimitSchema, 24],
      [commentLimitSchema, 100],
    ] as const) {
      for (const value of [null, "2", -1, 0, 1.5, max + 1, Infinity, NaN]) {
        assert.equal(schema.safeParse(value).success, false);
      }
      assert.equal(schema.parse(1), 1);
      assert.equal(schema.parse(max), max);
    }
    for (const body of ["a\0b", "\ud800"]) {
      assert.equal(
        addCommentInputSchema.safeParse({ tuneId: "synthetic_1", requestId: "test_12345", body })
          .success,
        false,
      );
    }
    assert.equal(idSchema.parse(" _abc-9 "), "_abc-9");
  });

  it("accepts only nonempty validated changes to editable tune fields", () => {
    const visibility = { id: "example", status: "draft" };
    assert.deepEqual(updateTuneInputSchema.parse(visibility), visibility);
    assert.equal(updateTuneInputSchema.safeParse({ ...visibility, title: "" }).success, false);
    assert.equal(updateTuneInputSchema.safeParse({ id: "example" }).success, false);
    assert.equal(updateTuneInputSchema.safeParse({ ...visibility, owner: "other" }).success, false);
  });

  it("rounds exact half milliseconds once for PPQ and SMPTE songs", () => {
    for (const [division, endTick, ms] of [
      [1000, 1001, 501],
      [480, 3876, 4038],
      [{ frameCode: -29, ticksPerFrame: 80 }, 1200, 501],
    ] as const) {
      const song = createMidiSong({ format: 0, division, tracks: [{ endTick, events: [] }] });
      assert.equal(summarizeSong(song).durationMs, ms);
    }
  });

  it("rejects a half-millisecond overflow after an integral tempo sum exceeds 53 bits", () => {
    const start = 4194176249;
    const events = [tempoEvent(0, 0xffffff)];
    for (let tick = 0x0fffffff; tick < start; tick += 0x0fffffff) {
      events.push({ tick, type: "meta", metaType: 1, data: new Uint8Array() });
    }
    events.push(tempoEvent(start, 265949));
    for (let i = 1; i <= 16; i++) events.push(tempoEvent(start + i, 1));
    const at = (n: number) =>
      parseSmf(encodeSmf({ format: 0, division: 32767, tracks: [{ events, endTick: start + n }] }));
    assert.equal(summarizeMidiUpload(at(16)).durationMs, 0x7fffffff);
    const tooLong = at(17);
    assert.equal(summarizeSong(tooLong).durationMs, 0x80000000);
    assert.throws(() => summarizeMidiUpload(tooLong), { code: "DURATION_TOO_LONG" });
  });

  it("enforces the DB duration range only when preparing an upload", () => {
    // 25fps × 40tickで1tickが1ms。各デルタは4バイトのVLQに収める。
    const events = Array.from({ length: 8 }, (_, i) => ({
      tick: (i + 1) * 0x0fffffff,
      type: "meta" as const,
      metaType: 1,
      data: new Uint8Array(),
    }));
    const song = (endTick: number) =>
      parseSmf(
        encodeSmf({
          format: 0,
          division: { frameCode: -25, ticksPerFrame: 40 },
          tracks: [{ events, endTick }],
        }),
      );
    assert.equal(summarizeMidiUpload(song(0x7fffffff)).durationMs, 0x7fffffff);
    const tooLong = song(0x80000000);
    assert.equal(summarizeSong(tooLong).durationMs, 0x80000000);
    assert.throws(() => summarizeMidiUpload(tooLong), { code: "DURATION_TOO_LONG" });
  });

  it("accepts a single profile change without accepting extra or empty edits", () => {
    assert.deepEqual(profileChangesSchema.parse({ bio: "  " }), { bio: "" });
    assert.equal(profileChangesSchema.safeParse({}).success, false);
    assert.equal(profileChangesSchema.safeParse({ username: "invalid!" }).success, false);
    assert.equal(
      profileChangesSchema.safeParse({ email: "test@example.test", bio: "test" }).success,
      false,
    );
  });
  it("normalizes tag slugs while preserving musical symbols and non-Latin text", () => {
    assert.equal(normalizeTagSlug("  8-Bit Chiptune!  "), "8-bit-chiptune");
    assert.equal(normalizeTagSlug("チップチューン 8bit"), "チップチューン-8bit");
    assert.equal(normalizeTagSlug("か!\u3099"), "が");
    assert.equal(normalizeTagSlug("!!!"), "");
    assert.deepEqual(["Ｃ＃", "C++", "C", "Ｄ♭", "音楽", "가"].map(normalizeTagSlug), [
      "c#",
      "c++",
      "c",
      "d♭",
      "音楽",
      "가",
    ]);
  });

  it("validates each search tag independently of the publication limit", () => {
    const tags = Array.from({ length: 12 }, (_, i) => "tag" + i);
    assert.equal(listTunesInputSchema.safeParse({ tags }).success, true);
    for (const invalid of ["tag", ["8bit", "!!!"], ["x".repeat(33)]]) {
      assert.equal(listTunesInputSchema.safeParse({ tags: invalid }).success, false);
    }
  });

  it("requires explicit visibility on creation and preserves omitted visibility on edits", () => {
    const input = { uploadId: "upload01", title: "Example" };
    for (const status of [undefined, null, "", "public"])
      assert.equal(createTuneInputSchema.safeParse({ ...input, status }).success, false);
    const edit = { id: "example", title: "New" };
    assert.deepEqual(updateTuneInputSchema.parse(edit), edit);
  });

  it("only trims upload IDs on API input", () => {
    const schema = createTuneInputSchema.shape.uploadId;
    for (const id of ["aZ_0-123", "a".repeat(64)]) {
      assert.ok(UPLOAD_ID_PATTERN.test(id));
      assert.equal(UPLOAD_ID_PATTERN.test(" " + id), false);
      assert.equal(schema.parse(" " + id + " "), id);
    }
    for (const id of ["a".repeat(7), "a".repeat(65), "abcdefgh/"]) {
      assert.equal(UPLOAD_ID_PATTERN.test(id), false);
      assert.equal(schema.safeParse(id).success, false);
    }
  });

  it("enforces file size, content type, pagination, and field length limits", () => {
    const accepts = (fileSize: number) => requestUploadInputSchema.safeParse({ fileSize }).success;
    assert.equal(accepts(13), false);
    assert.equal(accepts(14), true);
    assert.equal(accepts(1024), true);
    for (const contentType of [
      "audio/midi",
      "audio/x-midi",
      "application/octet-stream",
      "text/html",
    ])
      assert.equal(
        requestUploadInputSchema.safeParse({ fileSize: 1024, contentType }).success,
        false,
      );
    assert.equal(accepts(2 * 1024 * 1024), true);
    assert.equal(accepts(2 * 1024 * 1024 + 1), false);

    assert.equal(
      createTuneInputSchema.safeParse({
        uploadId: "abc12345_xyz",
        title: "Chiptune Anthem",
        description: "Created in Studio",
        tags: ["8bit", "nes"],
        status: "published",
      }).success,
      true,
    );
    assert.equal(
      createTuneInputSchema.safeParse({
        uploadId: "../etc/passwd",
        title: "Bad ID",
        status: "draft",
      }).success,
      false,
    );

    assert.equal(listTunesInputSchema.safeParse({ limit: 50 }).success, true);
    assert.equal(listTunesInputSchema.safeParse({ limit: 51 }).success, false);
    assert.equal(listTunesInputSchema.safeParse({ offset: 1 }).success, false);
    for (const cursor of [
      { id: "work", at: "not-a-date" },
      { id: "work", at: "2020-01-01T00:00:00+22:00" },
      { id: "work", at: "0000-01-01T00:00:00Z" },
      { id: "../work", likes: 1, at: "2026-01-01T00:00:00Z" },
      { id: "work", likes: -1, at: "2026-01-01T00:00:00Z" },
      { id: "work", likes: 1, at: "not-a-date" },
      { id: "work", likes: 1, plays: 1 },
      { id: "work", at: "2026-01-01T00:00:00Z", likes: 5, plays: 0 },
    ])
      assert.equal(listTunesInputSchema.safeParse({ cursor }).success, false);
    assert.equal(
      updateProfileInputSchema.safeParse({
        username: "chip_maker-1",
        displayName: "Chip Maker",
        bio: "Making 8-bit tunes.",
      }).success,
      true,
    );
    assert.equal(
      updateProfileInputSchema.safeParse({
        username: "-invalid-",
        displayName: "Chip Maker",
        bio: "",
      }).success,
      false,
    );
  });

  it("extracts normalized piano-roll thumbnail notes with track color indices", () => {
    const song = createMidiSong({
      format: 1,
      division: 480,
      tracks: [
        {
          endTick: 960,
          events: [
            { tick: 0, type: "noteOn", channel: 0, pitch: 60, velocity: 127 },
            { tick: 480, type: "noteOff", channel: 0, pitch: 60, velocity: 0 },
            { tick: 480, type: "noteOn", channel: 9, pitch: 36, velocity: 100 },
            { tick: 720, type: "noteOff", channel: 9, pitch: 36, velocity: 0 },
          ],
        },
      ],
    });

    const preview = extractPianoRollThumbnail(song, 32);
    assert.equal(preview.length, 2);
    assert.equal(preview[0].x, 0);
    assert.equal(preview[0].w, 0.5);
    assert.equal(preview[0].c, 0);
    assert.ok(preview[0].y >= 0.2);
    assert.equal(preview[1].c, 2); // drum channel maps to coral (index 2)
    assert.ok(preview[1].y < 0.2); // drums stay in lower band
  });
});
