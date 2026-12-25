import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractWaveformBars, type MidiSong } from "@/lib/midi";
import {
  createTuneInputSchema,
  listTunesInputSchema,
  normalizeTagSlug,
  requestUploadInputSchema,
  sanitizeUsername,
  updateProfileInputSchema,
} from "./schemas";

describe("validation schemas and waveform extraction", () => {
  it("normalizes tag slugs and usernames safely", () => {
    assert.equal(normalizeTagSlug("  8-Bit Chiptune!  "), "8-bit-chiptune");
    assert.equal(normalizeTagSlug("チップチューン 8bit"), "チップチューン-8bit");
    assert.equal(normalizeTagSlug("!!!"), "");

    assert.equal(sanitizeUsername("Demo Composer!"), "democomposer");
    assert.equal(sanitizeUsername("a"), "composer");
  });

  it("enforces file size, content type, pagination, and field length limits", () => {
    assert.equal(
      requestUploadInputSchema.safeParse({ fileSize: 1024, contentType: "audio/midi" }).success,
      true,
    );
    assert.equal(
      requestUploadInputSchema.safeParse({ fileSize: 10, contentType: "audio/midi" }).success,
      false,
    );
    assert.equal(
      requestUploadInputSchema.safeParse({ fileSize: 5 * 1024 * 1024, contentType: "audio/midi" })
        .success,
      false,
    );
    assert.equal(
      requestUploadInputSchema.safeParse({ fileSize: 1024, contentType: "text/html" }).success,
      false,
    );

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
      }).success,
      false,
    );

    assert.equal(listTunesInputSchema.safeParse({ limit: 100 }).success, false);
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

  it("extracts normalized waveform bars with track color indices", () => {
    const song: MidiSong = {
      format: 1,
      ppq: 480,
      tempos: [{ tick: 0, time: 0, microsecondsPerQuarter: 500_000, bpm: 120 }],
      timeSignatures: [],
      durationTicks: 960,
      durationSeconds: 1.0,
      tracks: [
        {
          index: 0,
          name: "Lead",
          programChanges: [],
          controlChanges: [],
          pitchBends: [],
          channelPressures: [],
          notes: [
            {
              id: 1,
              channel: 0,
              pitch: 60,
              velocity: 127,
              startTick: 0,
              durationTicks: 480,
              startTime: 0,
              duration: 0.5,
            },
            {
              id: 2,
              channel: 9,
              pitch: 36,
              velocity: 100,
              startTick: 480,
              durationTicks: 480,
              startTime: 0.5,
              duration: 0.5,
            },
          ],
        },
      ],
    };

    const bars = extractWaveformBars(song, 16);
    assert.equal(bars.length, 16);
    assert.equal(bars[0].level, 1);
    assert.equal(bars[0].colorIndex, 0);
    assert.equal(bars[15].colorIndex, 2); // drum channel maps to coral (index 2)
  });
});
