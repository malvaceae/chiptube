import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SmfParseError,
  encodeSmf,
  encodeVlq,
  isSmfHeader,
  parseSmf,
  summarizeSong,
  type MidiDocument,
  trackNameEvent,
  tempoEvent,
  timeSignatureEvent,
} from "./index";

function makeChunk(tag: string, body: number[]): number[] {
  const len = body.length;
  return [
    tag.charCodeAt(0),
    tag.charCodeAt(1),
    tag.charCodeAt(2),
    tag.charCodeAt(3),
    (len >>> 24) & 0xff,
    (len >>> 16) & 0xff,
    (len >>> 8) & 0xff,
    len & 0xff,
    ...body,
  ];
}

function makeHeader(format: number, tracks: number, division: number): number[] {
  return makeChunk("MThd", [
    (format >>> 8) & 0xff,
    format & 0xff,
    (tracks >>> 8) & 0xff,
    tracks & 0xff,
    (division >>> 8) & 0xff,
    division & 0xff,
  ]);
}

describe("SMF parser & encoder", () => {
  it("parses Format 0 SMF with running status, Note On vel=0, tempo, and drum channel", () => {
    const trackBytes = [
      // Tempo 150 BPM (400,000 us = 0x061A80) at tick 0
      0x00,
      0xff,
      0x51,
      0x03,
      0x06,
      0x1a,
      0x80,
      // Program Change ch 0 -> 80 (Square Lead)
      0x00,
      0xc0,
      80,
      // Note On ch 0 pitch 60 vel 100 at tick 0
      0x00,
      0x90,
      60,
      100,
      // Running status: Note On ch 0 pitch 60 vel 0 (Note Off) at tick 480
      ...encodeVlq(480),
      60,
      0,
      // Drum Note On ch 9 pitch 36 vel 110 at tick 480
      0x00,
      0x99,
      36,
      110,
      // Drum Note Off at tick 720
      ...encodeVlq(240),
      0x89,
      36,
      0,
      // End of Track
      0x00,
      0xff,
      0x2f,
      0x00,
    ];

    const bytes = Uint8Array.from([...makeHeader(0, 1, 480), ...makeChunk("MTrk", trackBytes)]);

    assert.equal(isSmfHeader(bytes), true);

    const song = parseSmf(bytes);
    assert.equal(song.format, 0);
    assert.equal(song.ppq, 480);
    assert.equal(song.tracks.length, 1);
    assert.equal(song.tempos[0].bpm, 150);

    const notes = song.tracks[0].notes;
    assert.equal(notes.length, 2);
    assert.equal(notes[0].pitch, 60);
    assert.equal(notes[0].velocity, 100);
    assert.equal(notes[0].startTick, 0);
    assert.equal(notes[0].durationTicks, 480);
    assert.ok(Math.abs(notes[0].duration - 0.4) < 1e-9);

    assert.equal(notes[1].channel, 9);
    assert.equal(notes[1].pitch, 36);
    assert.equal(notes[1].startTick, 480);
    assert.equal(notes[1].durationTicks, 240);

    const summary = summarizeSong(song);
    assert.equal(summary.initialBpm, 150);
    assert.equal(summary.noteCount, 2);
    assert.deepEqual(
      song.initialChannels.map(({ channel, program }) => [channel, program]),
      [
        [0, 80],
        [9, 0],
      ],
    );
  });

  it("auto-closes dangling Note On events at the end of track and handles overlapping same pitch", () => {
    const trackBytes = [
      0x00,
      0x90,
      64,
      90,
      ...encodeVlq(120),
      0x90,
      64,
      110,
      ...encodeVlq(120),
      0x80,
      64,
      0,
      ...encodeVlq(240),
      0xff,
      0x2f,
      0x00,
    ];

    const bytes = Uint8Array.from([...makeHeader(0, 1, 480), ...makeChunk("MTrk", trackBytes)]);
    const song = parseSmf(bytes);

    assert.equal(song.tracks[0].notes.length, 2);
    // First Note On (tick 0) closed by Note Off at tick 240
    assert.equal(song.tracks[0].notes[0].startTick, 0);
    assert.equal(song.tracks[0].notes[0].durationTicks, 240);
    // Second Note On (tick 120) auto-closed at track end tick 480
    assert.equal(song.tracks[0].notes[1].startTick, 120);
    assert.equal(song.tracks[0].notes[1].durationTicks, 360);
  });

  it("round-trips a multi-track MIDI document through encodeSmf and parseSmf", () => {
    const original: MidiDocument = {
      format: 1,
      division: 480,
      tracks: [
        {
          events: [tempoEvent(0, 500_000), timeSignatureEvent(0, 3, 4), tempoEvent(960, 400_000)],
          endTick: 1440,
        },
        {
          events: [
            trackNameEvent("Lead Synth"),
            { tick: 0, type: "cc", channel: 0, controller: 7, value: 100 },
            { tick: 0, type: "cc", channel: 0, controller: 10, value: 48 },
            { tick: 0, type: "programChange", channel: 0, program: 80 },
            { tick: 0, type: "noteOn", channel: 0, pitch: 60, velocity: 100 },
            { tick: 480, type: "pitchBend", channel: 0, value: 2048 },
            { tick: 480, type: "noteOff", channel: 0, pitch: 60, velocity: 0 },
            { tick: 480, type: "noteOn", channel: 0, pitch: 60, velocity: 110 },
            { tick: 960, type: "noteOff", channel: 0, pitch: 60, velocity: 0 },
            { tick: 960, type: "noteOn", channel: 0, pitch: 67, velocity: 120 },
            { tick: 1440, type: "noteOff", channel: 0, pitch: 67, velocity: 0 },
          ],
          endTick: 1440,
        },
        {
          events: [
            trackNameEvent("Drums"),
            { tick: 0, type: "noteOn", channel: 9, pitch: 36, velocity: 127 },
            { tick: 120, type: "noteOff", channel: 9, pitch: 36, velocity: 0 },
          ],
          endTick: 120,
        },
      ],
    };
    const encoded = encodeSmf(original);
    assert.equal(isSmfHeader(encoded), true);

    const decoded = parseSmf(encoded);
    assert.equal(decoded.format, 1);
    assert.equal(decoded.ppq, 480);
    assert.equal(decoded.tempos.length, 2);
    assert.equal(decoded.tempos[1].bpm, 150);
    assert.equal(decoded.timeSignatures[0].numerator, 3);
    assert.equal(decoded.timeSignatures[0].denominator, 4);

    // Track 0 is conductor track, Tracks 1 and 2 are the instrument tracks
    assert.equal(decoded.tracks.length, 3);
    assert.equal(decoded.tracks[1].name, "Lead Synth");
    assert.equal(decoded.tracks[1].notes.length, 3);
    assert.equal(decoded.tracks[1].notes[0].durationTicks, 480);
    assert.equal(decoded.tracks[1].notes[1].startTick, 480);
    assert.equal(decoded.tracks[1].notes[1].durationTicks, 480);
    assert.equal(decoded.sequence.find((event) => event.type === "pitchBend")?.value, 2048);
    assert.deepEqual(decoded.document, original);
    const events = decoded.document.tracks[1].events;
    assert.equal(events.filter((e) => e.type === "cc").length, 2);
    assert.equal(events.find((e) => e.type === "programChange")?.program, 80);
    assert.equal(decoded.sequence.filter((e) => e.type === "cc").length, 2);
    assert.equal(decoded.initialChannels[0].program, 80);

    assert.equal(decoded.tracks[2].name, "Drums");
    assert.equal(decoded.tracks[2].notes[0].channel, 9);
    assert.equal(decoded.tracks[2].notes[0].pitch, 36);
  });

  it("rejects invalid headers, oversized files, invalid SMPTE division, and limit violations", () => {
    assert.equal(isSmfHeader(new Uint8Array([0x00, 0x01, 0x02])), false);

    assert.throws(
      () => parseSmf(new TextEncoder().encode("NOT_A_MIDI_FILE_DATA")),
      (err: unknown) => err instanceof SmfParseError && err.code === "INVALID_HEADER",
    );

    assert.throws(
      () => parseSmf(new Uint8Array(64), { maxBytes: 32 }),
      (err: unknown) => err instanceof SmfParseError && err.code === "FILE_TOO_LARGE",
    );

    assert.throws(() => parseSmf(Uint8Array.from(makeHeader(0, 1, 0xe728))), {
      code: "INVALID_TRACK",
    });
    const smpteHeader = Uint8Array.from(makeHeader(0, 1, 0xe628));
    assert.throws(
      () => parseSmf(smpteHeader),
      (err: unknown) => err instanceof SmfParseError && err.code === "UNSUPPORTED_TIME_DIVISION",
    );

    const tooManyTracks = Uint8Array.from(makeHeader(1, 200, 480));
    assert.throws(
      () => parseSmf(tooManyTracks, { maxTracks: 16 }),
      (err: unknown) => err instanceof SmfParseError && err.code === "TOO_MANY_TRACKS",
    );

    const twoNotesTrack = [
      0x00, 0x90, 60, 100, 0x10, 0x80, 60, 0, 0x00, 0x90, 62, 100, 0x10, 0x80, 62, 0, 0x00, 0xff,
      0x2f, 0x00,
    ];
    const twoNotesSmf = Uint8Array.from([
      ...makeHeader(0, 1, 480),
      ...makeChunk("MTrk", twoNotesTrack),
    ]);
    assert.throws(
      () => parseSmf(twoNotesSmf, { maxNotes: 1 }),
      (err: unknown) => err instanceof SmfParseError && err.code === "TOO_MANY_NOTES",
    );

    const malformedVlqTrack = [0x80, 0x80, 0x80, 0x80, 0x00, 0xff, 0x2f, 0x00];
    const badVlqSmf = Uint8Array.from([
      ...makeHeader(0, 1, 480),
      ...makeChunk("MTrk", malformedVlqTrack),
    ]);
    assert.throws(
      () => parseSmf(badVlqSmf),
      (err: unknown) => err instanceof SmfParseError && err.code === "MALFORMED_VLQ",
    );
  });
});
