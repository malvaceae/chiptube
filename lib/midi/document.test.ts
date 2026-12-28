import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SMF_LIMITS,
  TempoMap,
  createMidiSong,
  encodeSmf,
  parseSmf,
  parseSmfDocument,
  tempoEvent,
  timeSignatureEvent,
  trackNameEvent,
  type MidiDocument,
  type MidiEvent,
  type MidiEventTrack,
} from "./index";

const on = { tick: 0, type: "noteOn", channel: 0, pitch: 60, velocity: 100 } as const;
const off = { tick: 480, type: "noteOff", channel: 0, pitch: 60, velocity: 55 } as const;
function documentWith(events: readonly MidiEvent[], endTick = 960): MidiDocument {
  return { format: 0, division: 480, tracks: [{ events, endTick }] };
}

describe("MIDI documents", () => {
  it("preserves undecoded data, explicit releases and the original positions of non-track chunks", () => {
    const name = Uint8Array.of(0x83, 0x65, 0x83, 0x58, 0x83, 0x67);
    const events: MidiEvent[] = [
      { tick: 0, type: "meta", metaType: 3, data: name },
      { tick: 0, type: "meta", metaType: 2, data: Uint8Array.of(0x80, 0x81, 0x82) },
      { tick: 0, type: "meta", metaType: 0x51, data: Uint8Array.of(7, 161, 32, 0xfe) },
      { tick: 0, type: "meta", metaType: 0x58, data: Uint8Array.of(6, 3, 36, 8, 0xff) },
      { tick: 0, type: "meta", metaType: 0x54, data: Uint8Array.of(0, 0, 1, 0, 0) },
      { tick: 0, type: "meta", metaType: 0x59, data: Uint8Array.of(0xfe, 1) },
      { tick: 0, type: "sysex", status: 0xf0, data: Uint8Array.of(0x7d, 1) },
      { tick: 1, type: "meta", metaType: 5, data: Uint8Array.of(1, 255, 2) },
      { tick: 2, type: "sysex", status: 0xf7, data: Uint8Array.of(2, 0xf7) },
      { tick: 3, type: "sysex", status: 0xf7, data: Uint8Array.of(0xf8, 0xff) },
      { ...on, tick: 10 },
      { tick: 55, type: "polyPressure", channel: 0, pitch: 60, pressure: 48 },
      { tick: 56, type: "channelPressure", channel: 0, pressure: 51 },
      { tick: 57, type: "pitchBend", channel: 0, value: -8192 },
      { tick: 58, type: "pitchBend", channel: 0, value: 8191 },
      { tick: 59, type: "meta", metaType: 0x7e, data: Uint8Array.of(255, 79, 0) },
      off,
      { ...on, tick: 480 },
      { ...on, tick: 480, velocity: 0 },
    ];
    const doc: MidiDocument = {
      ...documentWith(events),
      headerExtension: Uint8Array.of(0, 0xde, 0xad),
      extraChunks: [
        { beforeTrack: 0, id: 0x58414243, data: Uint8Array.of(3, 2, 1) },
        { beforeTrack: 1, id: 0x58414244, data: new Uint8Array() },
      ],
    };
    const bytes = encodeSmf(doc);
    const container = Buffer.alloc(bytes.length + 19, 0x55);
    container.set(bytes, 7);
    const parsed = parseSmf(container.subarray(7, 7 + bytes.length));
    container.fill(0);
    assert.deepEqual(parsed.document, doc);
    assert.equal(parsed.tracks[0].name, "テスト");
    assert.equal(parsed.tracks[0].notes[1].durationTicks, 0);
    assert.equal(parsed.timeSignatures[0].denominator, 8);
    assert.deepEqual(encodeSmf(parsed), bytes);
    assert.deepEqual(parseSmf(encodeSmf(parsed)).document, doc);
  });

  it("locates both source events across tracks and leaves implicit releases unbound", () => {
    const song = createMidiSong({
      format: 1,
      division: 480,
      tracks: [
        { endTick: 960, events: [trackNameEvent("Keys"), on, on, on] },
        {
          endTick: 960,
          events: [
            off,
            { ...on, tick: 480, velocity: 0 },
            { type: "cc", channel: 0, tick: 500, controller: 123, value: 0 },
            { ...on, tick: 720 },
          ],
        },
      ],
    });
    assert.deepEqual(
      song.tracks.flatMap((t) =>
        t.notes.map((n) => [n.trackIndex, n.onIndex, n.offTrackIndex, n.offIndex, n.durationTicks]),
      ),
      [
        [0, 1, 1, 0, 480],
        [0, 2, 1, 1, 480],
        [0, 3, null, null, 500],
        [1, 3, null, null, 240],
      ],
    );
  });

  it("retains uninterpreted bytes and per-track rests across a targeted edit", () => {
    const original: MidiDocument = {
      format: 1,
      division: 480,
      tracks: [
        {
          endTick: 1920,
          events: [trackNameEvent("試験"), tempoEvent(0, 500000), tempoEvent(480, 1000000)],
        },
        {
          endTick: 960,
          events: [
            on,
            { tick: 30, type: "meta", metaType: 6, data: Uint8Array.of(255, 1, 128) },
            off,
          ],
        },
      ],
    };
    const parsed = parseSmf(encodeSmf(original));
    const [tempo, part] = parsed.document.tracks;
    const edited = {
      ...parsed.document,
      tracks: [
        tempo,
        {
          ...part,
          events: part.events.map((e) => (e.type === "noteOn" ? { ...e, velocity: 18 } : e)),
        },
      ],
    };
    const result = parseSmf(encodeSmf(edited));
    assert.equal(result.durationSeconds, 3.5);
    assert.equal(result.tracks[0].name, "試験");
    assert.deepEqual(
      result.tracks.map((t) => t.endTick),
      [1920, 960],
    );
    assert.deepEqual(result.document.tracks[0], original.tracks[0]);
    assert.deepEqual(result.document.tracks[1].events.slice(1), original.tracks[1].events.slice(1));
    assert.equal(result.tracks[1].notes[0].velocity, 18);
    assert.equal(parsed.tracks[1].notes[0].velocity, 100);
  });

  it("reads independent Format 2 patterns without merging their clocks, meters or programs", () => {
    const doc: MidiDocument = {
      format: 2,
      division: 480,
      tracks: [
        {
          endTick: 480,
          events: [
            tempoEvent(0, 500000),
            timeSignatureEvent(0, 3, 4),
            { tick: 0, type: "programChange", channel: 0, program: 4 },
            on,
            off,
          ],
        },
        { endTick: 480, events: [tempoEvent(0, 1000000), timeSignatureEvent(0, 6, 8), on, off] },
      ],
    };
    const bytes = encodeSmf(doc);
    assert.throws(() => parseSmf(bytes), { code: "PATTERN_REQUIRED" });
    const parsed = parseSmfDocument(bytes);
    assert.deepEqual(parsed, doc);
    assert.throws(() => createMidiSong(parsed, { patternIndex: 2 }), RangeError);
    assert.throws(() => createMidiSong(documentWith([]), { patternIndex: 0 }), RangeError);
    const a = createMidiSong(parsed, { patternIndex: 0 }),
      b = createMidiSong(parsed, { patternIndex: 1 });
    assert.deepEqual([a.durationSeconds, b.durationSeconds], [0.5, 1]);
    assert.deepEqual([a.timeSignatures[0].numerator, b.timeSignatures[0].numerator], [3, 6]);
    assert.equal(a.initialChannels[0].program, 4);
    assert.equal(b.initialChannels[0].program, 0);
    assert.equal(b.tracks[0].index, 1);
    assert.equal(a.tracks.length, 1);
    assert.equal(b.tracks.length, 1);
    assert.deepEqual(encodeSmf(b), bytes);
  });

  it("uses fixed SMPTE frame rates including 30 drop-frame regardless of tempo changes", () => {
    for (const frameCode of [-24, -25, -29, -30] as const) {
      const division = { frameCode, ticksPerFrame: 40 };
      const tick = (frameCode === -29 ? 30000 : -frameCode) * division.ticksPerFrame;
      const seconds = frameCode === -29 ? 1001 : 1;
      const doc = {
        ...documentWith([on, tempoEvent(4, 250000), { ...off, tick }], tick),
        division,
      };
      const song = parseSmf(encodeSmf(doc));
      assert.equal(song.ppq, null);
      assert.deepEqual(song.document, doc);
      assert.ok(Math.abs(song.tracks[0].notes[0].duration - seconds) < 1e-8);
      assert.ok(Math.abs(song.durationSeconds - seconds) < 1e-8);
      assert.ok(Math.abs(song.tempos[1].time - (seconds * 4) / tick) < 1e-8);
      assert.ok(Math.abs(new TempoMap(division, []).secondsToTick(seconds) - tick) < 1e-8);
    }
    const bytes = encodeSmf({
      ...documentWith([]),
      division: { frameCode: -25, ticksPerFrame: 40 },
    });
    assert.deepEqual(Array.from(bytes.subarray(12, 14)), [0xe7, 40]);
    bytes[13] = 0;
    assert.throws(() => parseSmf(bytes), { code: "UNSUPPORTED_TIME_DIVISION" });
  });

  it("gives the Format 1 conductor precedence but diagnoses misplaced tempo events", () => {
    const doc: MidiDocument = {
      format: 1,
      division: 480,
      tracks: [
        { endTick: 480, events: [tempoEvent(0, 500000), timeSignatureEvent(0, 3, 4)] },
        { endTick: 480, events: [tempoEvent(0, 1000000), timeSignatureEvent(0, 4, 4), on, off] },
      ],
    };
    const parsed = parseSmf(encodeSmf(doc));
    assert.equal(parsed.durationSeconds, 0.5);
    assert.equal(parsed.timeSignatures[0].numerator, 3);
    assert.equal(parsed.diagnostics.misplacedTempoEvents, 1);
    assert.deepEqual(parsed.document, doc);
    const recovered = createMidiSong({
      ...doc,
      tracks: [{ endTick: 0, events: [] }, doc.tracks[1]],
    });
    assert.equal(recovered.durationSeconds, 1);
    assert.equal(recovered.diagnostics.misplacedTempoEvents, 1);
  });

  it("links note releases across tracks, recovers dangling notes only in the derived song", () => {
    const doc: MidiDocument = {
      format: 1,
      division: 480,
      tracks: [
        { endTick: 480, events: [on, { ...on, tick: 60, velocity: 50 }] },
        {
          endTick: 960,
          events: [
            { ...off, tick: 120 },
            { ...off, tick: 121, pitch: 61 },
          ],
        },
      ],
    };
    const song = parseSmf(encodeSmf(doc));
    assert.deepEqual(
      song.tracks[0].notes.map((n) => n.durationTicks),
      [120, 420],
    );
    assert.deepEqual(
      song.sequence.filter((e) => e.type === "noteOff").map((e) => e.tick),
      [120, 480],
    );
    assert.equal(song.diagnostics.unclosedNotes, 1);
    assert.equal(song.diagnostics.unmatchedNoteOffs, 1);
    assert.deepEqual(parseSmfDocument(encodeSmf(song)), doc);
  });

  it("reports misplaced metadata and preserves its bytes and position", () => {
    const seq = { tick: 0, type: "meta", metaType: 0, data: Uint8Array.of(0, 1) } as const;
    const doc: MidiDocument = {
      format: 1,
      division: 480,
      tracks: [
        { events: [seq, seq], endTick: 0 },
        { events: [seq, on, { ...trackNameEvent("Late"), tick: 10 }, off], endTick: 480 },
      ],
    };
    const parsed = parseSmf(encodeSmf(doc));
    assert.equal(parsed.diagnostics.misplacedMetaEvents, 3);
    assert.deepEqual(parsed.document, doc);
  });

  it("checks the writable domain before producing bytes", () => {
    const invalid: MidiEventTrack[] = [
      { events: [on, off], endTick: 479 },
      { events: [off, on], endTick: 480 },
      { events: [{ ...on, tick: 0.5 }], endTick: 480 },
      { events: [{ ...on, pitch: 128 }], endTick: 480 },
      { events: [{ ...on, channel: 16 }], endTick: 480 },
      { events: [{ tick: 0, type: "pitchBend", channel: 0, value: -8193 }], endTick: 480 },
      {
        events: [{ tick: 0, type: "sysex", status: 0xf0, data: Uint8Array.of(0x7d) }],
        endTick: 480,
      },
      { events: [{ tick: 0, type: "meta", metaType: 0x2f, data: new Uint8Array() }], endTick: 480 },
      { events: [], endTick: 0x10000000 },
    ];
    for (const track of invalid)
      assert.throws(() => encodeSmf({ format: 0, division: 480, tracks: [track] }));
    for (const track of invalid.slice(0, -1)) {
      assert.throws(() => createMidiSong({ format: 0, division: 480, tracks: [track] }));
    }
    const incomplete = JSON.parse(JSON.stringify(documentWith([on, off])));
    delete incomplete.tracks[0].events[0].velocity;
    assert.throws(() => encodeSmf(incomplete));
    assert.throws(() => createMidiSong(incomplete));
    assert.throws(() => encodeSmf({ ...documentWith([]), division: 0 }));
    assert.throws(() => encodeSmf({ ...documentWith([]), division: 32768 }));
    assert.throws(() => encodeSmf({ ...documentWith([]), tracks: [] }));
    const doc = documentWith([on, off]);
    assert.throws(() => encodeSmf(doc, { maxEvents: 2 }), { code: "TOO_MANY_EVENTS" });
    assert.throws(() => encodeSmf(doc, { maxNotes: 0 }), { code: "TOO_MANY_NOTES" });
    const limit = encodeSmf(doc).length;
    assert.throws(() => encodeSmf(doc, { maxBytes: limit - 1 }), { code: "FILE_TOO_LARGE" });
    assert.equal(encodeSmf(doc, { maxBytes: limit }).length, limit);
    assert.throws(
      () => parseSmf(new Uint8Array(DEFAULT_SMF_LIMITS.maxBytes + 1), { maxBytes: 3e6 }),
      { code: "FILE_TOO_LARGE" },
    );
    assert.throws(() => tempoEvent(0, 0), RangeError);
    assert.throws(() => timeSignatureEvent(0, 3, 10), RangeError);
  });
});
