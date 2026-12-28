import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createMidiSong,
  encodeSmf,
  parseSmf,
  tempoEvent,
  timeSignatureEvent,
  trackNameEvent,
  type MidiDocument,
  type MidiChannelEvent,
} from "@/lib/midi";
import { midiSongToStudioProject, studioProjectToMidiSong, getTotalTicks } from "./project";

const on = { type: "noteOn", tick: 0, channel: 1, pitch: 60, velocity: 90 } as const;
const off = { type: "noteOff", tick: 960, channel: 1, pitch: 60, velocity: 43 } as const;
const doc: MidiDocument = {
  format: 1,
  division: 960,
  headerExtension: Uint8Array.of(22, 44),
  extraChunks: [{ beforeTrack: 2, id: 0x41424344, data: Uint8Array.of(17, 8) }],
  tracks: [
    {
      endTick: 5760,
      events: [tempoEvent(0, 500000), timeSignatureEvent(0, 6, 8), tempoEvent(480, 400000)],
    },
    {
      endTick: 1920,
      events: [
        { type: "meta", metaType: 3, tick: 0, data: Uint8Array.of(0x83, 0x65) },
        on,
        { type: "cc", tick: 180, channel: 1, controller: 11, value: 90 },
        { type: "meta", tick: 230, metaType: 6, data: Uint8Array.of(65) },
        { type: "programChange", tick: 300, channel: 1, program: 6 },
        { type: "pitchBend", tick: 301, channel: 1, value: -50 },
        { type: "sysex", tick: 450, status: 0xf0, data: Uint8Array.of(0x7d, 1, 0xf7) },
        { type: "meta", tick: 458, metaType: 0x78, data: Uint8Array.of(1, 2, 3) },
      ],
    },
    { endTick: 1300, events: [off, { ...on, tick: 960 }, { ...on, tick: 970, velocity: 0 }] },
    { endTick: 321, events: [trackNameEvent("Silent")] },
  ],
};
function projectFrom(input: MidiDocument = doc) {
  return midiSongToStudioProject(parseSmf(encodeSmf(input)));
}
describe("Studio source document", () => {
  it("retains original timebase, track boundaries, markers, automation, ports and exact note endings", () => {
    const project = projectFrom();
    assert.equal(project.ppq, 960);
    assert.equal(project.bars, 2);
    assert.equal(getTotalTicks(project), 5760);
    project.title = "Local title";
    project.gridDivision = 16;
    const song = studioProjectToMidiSong(structuredClone(project));
    assert.equal(song.durationSeconds, 2.45);
    assert.deepEqual(song.document, doc);
    assert.deepEqual(encodeSmf(song), encodeSmf(doc));
  });
  it("does not drop channels, truncate long songs or round odd ticks", () => {
    const tracks = Array.from({ length: 17 }, (_, index) => ({
      endTick: 160000 + index,
      events: [
        { type: "meta" as const, tick: 0, metaType: 0x21, data: Uint8Array.of(index >> 4) },
        { ...on, channel: index % 16, tick: 149999 },
        { ...off, channel: index % 16, tick: 150000 },
      ],
    }));
    const input = { format: 1 as const, division: 97, tracks };
    const project = projectFrom(input);
    assert.equal(project.tracks.length, 17);
    assert.equal(project.tracks[16].notes[0].startTick, 149999);
    assert.equal(project.tracks[16].notes[0].durationTicks, 1);
    assert.ok(project.bars > 32);
    assert.deepEqual(studioProjectToMidiSong(project).document, input);
  });

  it("changes only the targeted press and release, including across tracks", () => {
    const project = projectFrom();
    const [first, second] = project.tracks[0].notes;
    Object.assign(first, { pitch: 70, startTick: 12, durationTicks: 600, velocity: 72 });
    second.durationTicks = 60;
    const expected = structuredClone(doc);
    Object.assign(expected.tracks[1].events[1], { tick: 12, pitch: 70, velocity: 72 });
    Object.assign(expected.tracks[2].events[0], { tick: 612, pitch: 70 });
    Object.assign(expected.tracks[2].events[2], { tick: 1020 });
    const song = studioProjectToMidiSong(project);
    assert.deepEqual(parseSmf(encodeSmf(song)).document, expected);
    assert.deepEqual(
      song.tracks.flatMap((t) => t.notes.map((n) => n.durationTicks)),
      [600, 60],
    );
    assert.deepEqual(projectFrom().tracks[0].notes[0].pitch, 60);
  });
  it("deletes only the original pair while keeping unmatched, implicit and zero-length events intact", () => {
    const events: MidiChannelEvent[] = [
      { ...off, tick: 0 },
      on,
      on,
      { ...on, tick: 0, velocity: 0 },
      off,
      { ...on, tick: 999 },
    ];
    const input = { format: 0 as const, division: 960, tracks: [{ events, endTick: 1050 }] };
    const project = projectFrom(input);
    assert.deepEqual(
      project.tracks[0].notes.map((n) => n.durationTicks),
      [0, 960, 51],
    );
    project.tracks[0].notes.splice(1, 1);
    const result = studioProjectToMidiSong(project);
    assert.deepEqual(
      result.document.tracks[0].events,
      events.filter((_, i) => i !== 2 && i !== 4),
    );
    assert.equal(result.diagnostics.unclosedNotes, 1);
    assert.equal(result.diagnostics.unmatchedNoteOffs, 1);
  });
  it("preserves every independent pattern when editing one Format 2 pattern", () => {
    const a = { endTick: 960, events: [on, off] };
    const input: MidiDocument = { format: 2, division: 480, tracks: [a, structuredClone(a)] };
    const project = midiSongToStudioProject(createMidiSong(input, { patternIndex: 1 }));
    project.tracks[0].notes[0].velocity = 24;
    const result = studioProjectToMidiSong(project);
    assert.equal(result.tracks[0].index, 1);
    assert.deepEqual(result.document.tracks[0], a);
    assert.deepEqual(result.document.tracks[1].events, [{ ...on, velocity: 24 }, off]);
  });

  it("keeps a moved note on its original port and restores the next port", () => {
    const port = { type: "meta" as const, metaType: 0x21, tick: 120, data: Uint8Array.of(7) };
    const project = projectFrom({
      format: 0,
      division: 480,
      tracks: [
        { endTick: 960, events: [on, { ...off, tick: 60 }, port, { ...on, tick: 240 }, off] },
      ],
    });
    project.tracks[0].notes[0].startTick = 180;
    const parsed = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    assert.deepEqual(
      parsed.tracks[0].notes.map((n) => [n.port, n.startTick, n.durationTicks]),
      [
        [0, 180, 60],
        [7, 240, 720],
      ],
    );
    assert.equal(parsed.diagnostics.unmatchedNoteOffs, 0);
  });
  it("edits initial values before the first sounding key and retains later changes", () => {
    const project = projectFrom();
    project.bpm = 60;
    Object.assign(project.tracks[0], { volume: 50, pan: 80, program: 12 });
    const song = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    assert.deepEqual(
      song.tempos.map((t) => t.bpm),
      [60, 150],
    );
    assert.deepEqual(
      song.sequence.filter((e) => e.type === "noteOn").map((e) => e.program),
      [12, 6],
    );
    assert.equal(song.initialChannels[0].volume, 50);
    assert.equal(song.initialChannels[0].pan, 80);
    assert.deepEqual(song.document.tracks[1].events.slice(-5), doc.tracks[1].events.slice(-5));
  });
  it("does not shift a tempo change to zero when editing the implicit tempo", () => {
    const project = projectFrom({
      format: 0,
      division: 96,
      tracks: [{ events: [tempoEvent(48, 600000)], endTick: 123 }],
    });
    assert.equal(getTotalTicks(project), 123);
    project.bpm = 90;
    const song = studioProjectToMidiSong(project);
    assert.deepEqual(
      song.tempos.map((t) => [t.tick, t.microsecondsPerQuarter]),
      [
        [0, 666667],
        [48, 600000],
      ],
    );
    assert.equal(song.durationTicks, 123);
  });
  it("keeps a partial last measure, extends by the final meter and leaves the original measures intact", () => {
    const project = projectFrom({
      format: 1,
      division: 480,
      tracks: [
        { events: [timeSignatureEvent(0, 3, 4), timeSignatureEvent(1440, 7, 8)], endTick: 3333 },
        { events: [], endTick: 45 },
      ],
    });
    assert.equal(project.bars, 3);
    assert.equal(getTotalTicks(project), 3333);
    project.bars = 4;
    assert.equal(getTotalTicks(project), 6480);
    const song = studioProjectToMidiSong(project);
    assert.deepEqual(
      song.tracks.map((t) => t.endTick),
      [6480, 45],
    );
    project.bars = 3;
    assert.equal(getTotalTicks(project), 3333);
  });

  it("crops playback at a shorter range without destroying the underlying notes or controller data", () => {
    const input: MidiDocument = {
      format: 1,
      division: 120,
      tracks: [
        { endTick: 960, events: [] },
        {
          endTick: 720,
          events: [
            on,
            { ...off, tick: 700 },
            { type: "cc", channel: 1, tick: 701, controller: 7, value: 100 },
          ],
        },
      ],
    };
    const project = projectFrom(input);
    project.bars = 1;
    const cropped = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    assert.equal(cropped.durationTicks, 480);
    assert.equal(cropped.tracks[1].notes[0].durationTicks, 480);
    assert.equal(cropped.diagnostics.unclosedNotes, 0);
    project.bars = 2;
    assert.deepEqual(studioProjectToMidiSong(project).document, input);
  });
  it("allows drawing the first note in a zero-duration document without extending the untouched original", () => {
    const project = projectFrom({ format: 0, division: 120, tracks: [{ endTick: 0, events: [] }] });
    assert.equal(studioProjectToMidiSong(project).durationTicks, 0);
    project.tracks[0].notes.push({
      id: "new",
      pitch: 60,
      velocity: 96,
      startTick: 0,
      durationTicks: 120,
    });
    const song = studioProjectToMidiSong(project);
    assert.equal(song.tracks[0].notes.length, 1);
    assert.equal(song.tracks[0].notes[0].durationTicks, 120);
    assert.equal(song.durationTicks, getTotalTicks(project));
  });
  it("excludes source notes exactly at a shortened boundary and preserves the old implicit release on extension", () => {
    const cropped = projectFrom({
      format: 0,
      division: 120,
      tracks: [
        {
          events: [
            { ...on, tick: 480 },
            { ...off, tick: 560 },
          ],
          endTick: 960,
        },
      ],
    });
    cropped.bars = 1;
    assert.equal(studioProjectToMidiSong(cropped).tracks[0].notes.length, 0);
    const extended = projectFrom({
      format: 0,
      division: 120,
      tracks: [{ events: [on], endTick: 480 }],
    });
    extended.bars = 2;
    const output = parseSmf(encodeSmf(studioProjectToMidiSong(extended)));
    assert.equal(output.tracks[0].notes[0].durationTicks, 480);
    assert.equal(output.durationTicks, 960);
  });
  it("puts a new release before an existing same-key retrigger without reordering any other source events", () => {
    const project = projectFrom({
      format: 0,
      division: 120,
      tracks: [
        {
          events: [
            { ...on, tick: 240 },
            { ...off, tick: 300 },
          ],
          endTick: 480,
        },
      ],
    });
    project.tracks[0].notes.push({
      id: "draw",
      pitch: 60,
      startTick: 120,
      durationTicks: 120,
      velocity: 77,
    });
    assert.deepEqual(
      studioProjectToMidiSong(project).sequence.map((e) => e.type),
      ["noteOn", "noteOff", "noteOn", "noteOff"],
    );
  });
  it("puts additional notes in the earliest sounding source track even when it comes later in the file", () => {
    const project = projectFrom({
      format: 1,
      division: 120,
      tracks: [240, 120].map((tick) => ({
        events: [
          { ...on, tick },
          { ...off, tick: tick + 40 },
        ],
        endTick: 480,
      })),
    });
    project.tracks[0].notes.push({
      id: "new",
      pitch: 70,
      startTick: 60,
      durationTicks: 10,
      velocity: 77,
    });
    assert.deepEqual(
      studioProjectToMidiSong(project).tracks.map((t) => t.notes.length),
      [1, 2],
    );
  });
  it("retains the end tick of a muted track even if the resulting gap is too long for a single delta", () => {
    const tick = 0xfffffff;
    const project = projectFrom({
      format: 0,
      division: 480,
      tracks: [
        {
          events: [
            { ...on, tick },
            { ...off, tick: tick + 240 },
          ],
          endTick: tick + 1200,
        },
      ],
    });
    project.tracks[0].muted = true;
    const parsed = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    assert.equal(parsed.durationTicks, tick + 1200);
    assert.equal(parsed.tracks[0].notes.length, 0);
  });

  it("keeps split SysEx intact when a key moves into its transmission interval and omits incomplete packets on crop", () => {
    const input: MidiDocument = {
      format: 0,
      division: 120,
      tracks: [
        {
          endTick: 960,
          events: [
            { type: "meta", tick: 0, metaType: 0x21, data: Uint8Array.of(3) },
            on,
            { ...off, tick: 120 },
            { type: "sysex", status: 0xf0, tick: 240, data: Uint8Array.of(0x7d, 1) },
            { type: "meta", tick: 300, metaType: 6, data: Uint8Array.of(4) },
            { type: "sysex", status: 0xf7, tick: 720, data: Uint8Array.of(2, 0xf7) },
          ],
        },
      ],
    };
    const project = projectFrom(input);
    project.bars = 1;
    const crop = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    assert.deepEqual(
      crop.document.tracks[0].events,
      input.tracks[0].events.filter((e) => e.type !== "sysex"),
    );
    project.bars = 2;
    assert.deepEqual(studioProjectToMidiSong(project).document, input);
    project.tracks[0].notes[0].startTick = 360;
    const moved = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    assert.equal(moved.format, 1);
    assert.deepEqual(
      moved.document.tracks[0].events.filter((e) => e.type === "sysex"),
      input.tracks[0].events.filter((e) => e.type === "sysex"),
    );
    assert.deepEqual(
      moved.tracks.flatMap((t) => t.notes.map((n) => [n.port, n.startTick, n.durationTicks])),
      [[3, 360, 120]],
    );
    const pattern = midiSongToStudioProject(
      createMidiSong({ ...input, format: 2 }, { patternIndex: 0 }),
    );
    pattern.tracks[0].notes[0].startTick = 360;
    assert.throws(() => studioProjectToMidiSong(pattern), { code: "INVALID_SYSEX" });
    const full = projectFrom({
      ...input,
      format: 1,
      tracks: [
        ...input.tracks,
        ...Array.from({ length: 127 }, () => ({ events: [], endTick: 960 })),
      ],
    });
    full.tracks[0].notes[0].startTick = 360;
    const output = parseSmf(encodeSmf(studioProjectToMidiSong(full)));
    assert.equal(output.tracks.length, 128);
    assert.equal(output.tracks[1].notes[0].port, 3);
    assert.equal(output.tracks[1].notes[0].startTick, 360);
  });
  it("keeps pending bank selectors for the next program when the first preset changes", () => {
    for (const gm2 of [false, true]) {
      const controller = gm2 ? 32 : 0;
      const project = projectFrom({
        format: 0,
        division: 480,
        tracks: [
          {
            endTick: 960,
            events: [
              ...(gm2
                ? [
                    {
                      type: "sysex" as const,
                      status: 0xf0 as const,
                      tick: 0,
                      data: Uint8Array.of(0x7e, 0x7f, 9, 3, 0xf7),
                    },
                  ]
                : []),
              { type: "programChange", channel: 1, program: 5, tick: 0 },
              { type: "cc", channel: 1, controller, value: 8, tick: 0 },
              on,
              { ...off, tick: 100 },
              { type: "programChange", channel: 1, program: 9, tick: 200 },
              { ...on, tick: 240 },
              off,
            ],
          },
        ],
      });
      project.tracks[0].program = 80;
      const output = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
      assert.deepEqual(
        output.sequence.filter((e) => e.type === "noteOn").map((e) => [e.program, e.bank]),
        [
          [80, 0],
          [9, 8],
        ],
      );
    }
  });

  it("uses audible defaults for new notes in an empty channel with silent controls", () => {
    const project = projectFrom({
      format: 0,
      division: 480,
      tracks: [
        {
          endTick: 960,
          events: [
            { tick: 0, channel: 0, type: "programChange", program: 72 },
            { tick: 0, channel: 0, type: "cc", controller: 7, value: 0 },
          ],
        },
      ],
    });
    project.tracks[0].notes.push({
      id: "new",
      startTick: 0,
      durationTicks: 80,
      velocity: 80,
      pitch: 64,
    });
    const first = parseSmf(encodeSmf(studioProjectToMidiSong(project))).initialChannels[0];
    assert.equal(first.volume, project.tracks[0].volume);
    assert.equal(first.program, project.tracks[0].program);
  });

  const split = [
    { type: "sysex", status: 0xf0, tick: 240, data: Uint8Array.of(0x7d, 1) },
    { type: "sysex", status: 0xf7, tick: 720, data: Uint8Array.of(2, 0xf7) },
  ] as const;
  it("discards a cropped SysEx before assigning the shortened release to a track", () => {
    for (const format of [0, 2] as const) {
      const source = createMidiSong(
        {
          format,
          division: 120,
          tracks: [{ endTick: 960, events: [on, ...split, { ...off, tick: 780 }] }],
        },
        { patternIndex: format === 2 ? 0 : undefined },
      );
      const project = midiSongToStudioProject(source);
      project.bars = 1;
      const result = studioProjectToMidiSong(project);
      assert.equal(result.format, format);
      assert.deepEqual(result.document.tracks[0].events, [on, { ...off, tick: 480 }]);
    }
  });
  it("keeps an implicit release on the original time boundary when a note moves to a parallel track", () => {
    const project = projectFrom({
      format: 1,
      division: 120,
      tracks: [
        { endTick: 960, events: [on, ...split] },
        { endTick: 1440, events: [] },
      ],
    });
    Object.assign(project.tracks[0].notes[0], { startTick: 360, durationTicks: 600 });
    const result = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    assert.equal(result.tracks.flatMap((t) => t.notes)[0].durationTicks, 600);
  });
  it("ends unclosed notes after controllers at the original end of track", () => {
    const project = projectFrom({
      format: 0,
      division: 120,
      tracks: [
        {
          endTick: 480,
          events: [on, { type: "cc", controller: 64, value: 127, tick: 480, channel: 1 }],
        },
      ],
    });
    project.bars = 2;
    const result = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    assert.deepEqual(
      result.sequence.map((e) => e.type),
      ["noteOn", "cc", "noteOff"],
    );
  });
});
