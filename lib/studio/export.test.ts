import assert from "node:assert/strict";
import { it } from "node:test";
import {
  createMidiSong,
  encodeSmf,
  parseSmf,
  parseSmfDocument,
  tempoEvent,
  trackNameEvent,
  type MidiDocument,
  type MidiEventTrack,
} from "@/lib/midi";
import { exportStudioMidi } from "./export";
import {
  createDefaultStudioProject,
  createEmptyStudioProject,
  midiSongToStudioProject,
} from "./project";
import { restoreProject, snapshotProject } from "./snapshot";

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
    assert.deepEqual(mix.notices, ["midiOmitMuted"]);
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
