import assert from "node:assert/strict";
import { it } from "node:test";
import { midiFilename } from "@/app/studio/project-title";
import { formatBpm } from "@/lib/format";
import {
  createMidiSong,
  encodeSmf,
  parseSmf,
  parseSmfDocument,
  summarizeSong,
  tempoEvent,
  trackNameEvent,
  type MidiDocument,
  type MidiEventTrack,
} from "@/lib/midi";
import { exportStudioMidi, prepareStudioUpload } from "./export";
import {
  createDefaultStudioProject,
  createEmptyStudioProject,
  midiSongToStudioProject,
} from "./project";
import { restoreProject, snapshotProject } from "./snapshot";

it("uses the localized untitled name for blank MIDI filenames", () => {
  assert.equal(midiFilename("", "ja"), "無題のプロジェクト.mid");
  assert.equal(midiFilename(" 　", "en"), "Untitled project.mid");
  assert.equal(midiFilename("  Test  ", "ja"), "Test.mid");
});

const on = { type: "noteOn", channel: 0, pitch: 63, velocity: 100, tick: 0 } as const;
const off = { type: "noteOff", channel: 0, pitch: 63, velocity: 33, tick: 120 } as const;

it("keeps muted notes on full downloads and omits them from mixes and uploads", () => {
  const project = createDefaultStudioProject();
  const [lead, bass, drums] = project.tracks;
  lead.solo = true;
  drums.muted = true;
  bass.synthMode = "psg";
  const full = exportStudioMidi(project, "all");
  assert.deepEqual(full.notices, ["midiIncludeMuted", "midiPsg"]);
  assert.deepEqual(
    parseSmf(full.bytes)
      .tracks.slice(1)
      .map((t) => t.notes.length),
    project.tracks.map((t) => t.notes.length),
  );
  for (const target of ["mix", "publish"] as const) {
    const mix = exportStudioMidi(project, target);
    assert.deepEqual(
      mix.notices,
      target === "publish" ? ["midiOmitMuted", "midiEmbeddedData"] : ["midiOmitMuted"],
    );
    assert.deepEqual(
      parseSmf(mix.bytes)
        .tracks.slice(1)
        .map((t) => t.notes.length),
      [lead.notes.length, 0, 0],
    );
  }
  assert.equal(bass.synthMode, "psg");
});

it("warns about nested keys and clipped tails without changing the saved notes", () => {
  const project = createEmptyStudioProject("Lengths");
  const notes = (project.tracks[0].notes = [
    { id: "outer", startTick: 0, durationTicks: 480, velocity: 100, pitch: 60 },
    { id: "inner", startTick: 120, durationTicks: 120, velocity: 95, pitch: 60 },
  ]);
  const nested = exportStudioMidi(project, "mix");
  assert.deepEqual(nested.notices, ["midiPairing"]);
  assert.deepEqual(
    parseSmf(nested.bytes).tracks[1].notes.map((n) => n.durationTicks),
    [240, 360],
  );
  notes[1].durationTicks = 510;
  assert.deepEqual(exportStudioMidi(project, "all").notices, []);
  notes[1].durationTicks = 10000;
  const cropped = exportStudioMidi(project, "mix");
  assert.deepEqual(cropped.notices, ["midiCut"]);
  assert.equal(notes[1].durationTicks, 10000);
  assert.equal(restoreProject(snapshotProject(project)).tracks[0].notes[1].durationTicks, 10000);
});

it("preserves the original document for download and warns about metadata before upload", () => {
  const input: MidiDocument = {
    format: 0,
    division: 120,
    headerExtension: Uint8Array.of(1),
    tracks: [
      {
        endTick: 960,
        events: [
          tempoEvent(0, 500000),
          trackNameEvent("Original"),
          on,
          off,
          { type: "sysex", status: 0xf0, tick: 240, data: Uint8Array.of(0x7d, 1) },
          { type: "sysex", status: 0xf7, tick: 720, data: Uint8Array.of(2, 0xf7) },
        ],
      },
    ],
  };
  const project = midiSongToStudioProject(createMidiSong(input));
  const full = exportStudioMidi(project, "all");
  assert.deepEqual(full.notices, []);
  assert.deepEqual(full.bytes, encodeSmf(input));
  assert.deepEqual(exportStudioMidi(project, "publish").notices, ["midiEmbeddedData"]);
  project.bars = 1;
  assert.deepEqual(exportStudioMidi(project, "all").notices, ["midiCut"]);
  project.bars = 2;
  project.tracks[0].notes[0].startTick = 360;
  const split = exportStudioMidi(project, "all");
  assert.deepEqual(split.notices, ["midiSplitTrack"]);
  assert.equal(parseSmf(split.bytes).format, 1);
});

it("keeps other patterns locally and uploads only the edited pattern as Format 0", () => {
  const first: MidiEventTrack = { endTick: 240, events: [trackNameEvent("Other"), on, off] };
  const second: MidiEventTrack = { endTick: 400, events: [on, off] };
  const input: MidiDocument = {
    format: 2,
    division: 240,
    tracks: [first, second],
    headerExtension: Uint8Array.of(1, 2),
    extraChunks: [{ id: 0x61626364, beforeTrack: 1, data: Uint8Array.of(3) }],
  };
  const project = midiSongToStudioProject(createMidiSong(input, { patternIndex: 1 }));
  project.tracks[0].notes[0].pitch = 69;
  const restored = restoreProject(structuredClone(snapshotProject(project)));
  const local = exportStudioMidi(restored, "mix");
  assert.deepEqual(local.notices, ["midiAllPatterns"]);
  const doc = parseSmfDocument(local.bytes);
  assert.deepEqual(doc.tracks[0], first);
  assert.deepEqual(doc.extraChunks, input.extraChunks);
  assert.deepEqual(doc.headerExtension, input.headerExtension);
  assert.equal(createMidiSong(doc, { patternIndex: 1 }).tracks[0].notes[0].pitch, 69);
  const uploaded = exportStudioMidi(restored, "publish");
  assert.deepEqual(uploaded.notices, ["midiOnePattern"]);
  assert.deepEqual(parseSmf(uploaded.bytes).document, {
    format: 0,
    division: 240,
    tracks: [doc.tracks[1]],
  });
});

it("keeps fractional tempo changes when reopening and preparing a Studio upload", async () => {
  const events = [tempoEvent(0, 607595), on, off, tempoEvent(240, 475719)];
  const bytes = encodeSmf({ format: 0, division: 480, tracks: [{ events, endTick: 480 }] });
  const project = midiSongToStudioProject(parseSmf(bytes));
  const { file, summary } = prepareStudioUpload(project);
  assert.equal(formatBpm(summary.initialBpm), "98.75");
  assert.equal(summary.initialBpm, project.bpm);
  const reopened = parseSmf(new Uint8Array(await file.arrayBuffer()));
  assert.deepEqual(reopened.tempos, parseSmf(bytes).tempos);
  assert.equal(formatBpm(reopened.tempos[1].bpm), "126.125");
});

it("summarizes the exact MIDI upload after pattern selection and conversion", async () => {
  const project = midiSongToStudioProject(
    createMidiSong(
      {
        format: 2,
        division: 240,
        tracks: [
          { endTick: 240, events: [trackNameEvent("Other")] },
          { endTick: 480, events: [tempoEvent(0, 600000), on, off] },
        ],
      },
      { patternIndex: 1 },
    ),
  );
  const { file, summary, notices } = prepareStudioUpload(project);
  assert.equal(file.type, "audio/midi");
  assert.deepEqual(notices, ["midiOnePattern"]);
  assert.deepEqual(summary, summarizeSong(parseSmf(new Uint8Array(await file.arrayBuffer()))));
  assert.equal(summary.format, 0);
  assert.equal(summary.trackCount, 1);
  assert.equal(summary.noteCount, 1);
  assert.equal(summary.initialBpm, 100);
  assert.equal(summary.durationMs, 1200);
});

it("detects a reassigned unmatched release and ignores an unchanged implicit end", () => {
  const project = midiSongToStudioProject(
    createMidiSong({
      format: 0,
      division: 240,
      tracks: [{ endTick: 960, events: [off, { ...on, tick: 480 }] }],
    }),
  );
  assert.deepEqual(exportStudioMidi(project, "all").notices, []);
  project.tracks[0].notes.push({
    id: "extra",
    startTick: 0,
    durationTicks: 240,
    velocity: 71,
    pitch: on.pitch,
  });
  const changed = exportStudioMidi(project, "all");
  assert.deepEqual(changed.notices, ["midiPairing"]);
  assert.equal(parseSmf(changed.bytes).tracks[0].notes[0].durationTicks, 120);
});

it("recognizes extra bytes after the defined data of fixed MIDI meta events", () => {
  for (const [metaType, data] of [
    [0x20, [1]],
    [0x21, [1]],
    [0x51, [7, 161, 32]],
    [0x54, [0, 1, 2, 3, 4]],
    [0x58, [4, 2, 24, 8]],
    [0x59, [0, 0]],
  ] as const) {
    function prepare(extra: number[]) {
      const project = midiSongToStudioProject(
        createMidiSong({
          format: 0,
          division: 480,
          tracks: [
            {
              endTick: 480,
              events: [
                { type: "meta", tick: 0, metaType, data: Uint8Array.from([...data, ...extra]) },
                on,
                off,
              ],
            },
          ],
        }),
      );
      return exportStudioMidi(project, "publish");
    }
    assert.deepEqual(prepare([]).notices, []);
    const withBytes = prepare([97, 98, 99]);
    assert.deepEqual(withBytes.notices, ["midiEmbeddedData"]);
    const meta = parseSmf(withBytes.bytes).document.tracks[0].events[0];
    assert.ok(meta.type === "meta");
    assert.deepEqual(meta.data, Uint8Array.from([...data, 97, 98, 99]));
  }
});

it("warns when a nested key would change the note ended by a channel message", () => {
  for (const controller of [120, 123]) {
    const project = midiSongToStudioProject(
      createMidiSong({
        format: 0,
        division: 480,
        tracks: [
          {
            endTick: 480,
            events: [on, { type: "cc", controller, tick: 240, value: 0, channel: 0 }],
          },
        ],
      }),
    );
    assert.deepEqual(exportStudioMidi(project, "mix").notices, []);
    project.tracks[0].notes.push({
      id: "nested",
      startTick: 120,
      durationTicks: 60,
      pitch: on.pitch,
      velocity: 80,
    });
    const output = exportStudioMidi(project, "mix");
    assert.deepEqual(
      parseSmf(output.bytes).tracks[0].notes.map((n) => n.durationTicks),
      [180, 120],
    );
    assert.deepEqual(output.notices, ["midiPairing"]);
  }
});

it("warns before sending track names even for a project without a source document", () => {
  const project = createEmptyStudioProject("Local");
  project.tracks[0].name = "Custom track";
  assert.deepEqual(exportStudioMidi(project, "publish").notices, ["midiEmbeddedData"]);
  project.tracks[0].name = "";
  assert.deepEqual(exportStudioMidi(project, "publish").notices, []);
});

it("removes even ignored key events of excluded parts while preserving other ports and patterns", () => {
  const keys: MidiEventTrack = {
    endTick: 480,
    events: [
      { ...on, channel: 1 },
      { ...off, channel: 1, tick: 60 },
      { type: "cc", tick: 90, channel: 0, controller: 124, value: 0 },
      { ...on, tick: 120, channel: 1 },
      { ...off, tick: 240, channel: 1 },
      { type: "meta", tick: 240, metaType: 0x21, data: Uint8Array.of(3) },
      { ...on, tick: 250, channel: 1 },
      { ...off, tick: 360, channel: 1 },
    ],
  };
  for (const format of [0, 1, 2] as const) {
    const patternIndex = format === 2 ? 1 : undefined;
    const input: MidiDocument = {
      format,
      division: 120,
      tracks: format === 2 ? [keys, keys] : [keys],
    };
    const project = midiSongToStudioProject(createMidiSong(input, { patternIndex }));
    const muted = project.tracks.find((t) => t.port === 0)!;
    assert.equal(muted.notes.length, 1);
    muted.muted = true;
    assert.deepEqual(parseSmfDocument(exportStudioMidi(project, "all").bytes), input);
    for (const target of ["mix", "publish"] as const) {
      const doc = parseSmfDocument(exportStudioMidi(project, target).bytes);
      const selected = doc.tracks.at(-1)!;
      assert.deepEqual(
        selected.events
          .filter((e) => e.type === "noteOn" || e.type === "noteOff")
          .map((e) => e.tick),
        [250, 360],
      );
      assert.deepEqual(selected.events[0], keys.events[2]);
      if (format === 2 && target === "mix") assert.deepEqual(doc.tracks[0], keys);
    }
    assert.deepEqual(parseSmfDocument(exportStudioMidi(project, "all").bytes), input);
  }
});

it("checks the exact database duration only for the pattern being published", () => {
  function longPattern(last: number): MidiEventTrack {
    return { endTick: 21474837, events: [tempoEvent(0, 100000), tempoEvent(21474836, last)] };
  }
  const doc: MidiDocument = {
    format: 2,
    division: 1,
    tracks: [longPattern(47000), longPattern(48000)],
  };
  const project = (patternIndex: number) =>
    midiSongToStudioProject(createMidiSong(doc, { patternIndex }));
  assert.equal(parseSmf(exportStudioMidi(project(0), "publish").bytes).durationTicks, 21474837);
  const long = project(1);
  assert.deepEqual(parseSmfDocument(exportStudioMidi(long, "all").bytes), doc);
  assert.throws(() => exportStudioMidi(long, "publish"), { code: "DURATION_TOO_LONG" });
});
