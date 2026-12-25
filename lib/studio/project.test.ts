import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encodeSmf, parseSmf } from "@/lib/midi";
import {
  createDefaultStudioProject,
  getStepTicks,
  midiSongToStudioProject,
  quantizeTick,
  studioProjectToMidiSong,
} from "./project";

describe("StudioProject conversion & quantization", () => {
  it("converts a default StudioProject into a valid MidiSong that round-trips through SMF", () => {
    const project = createDefaultStudioProject();
    const song = studioProjectToMidiSong(project);

    assert.equal(song.ppq, 480);
    assert.equal(song.tempos[0].bpm, 128);
    assert.equal(song.tracks.length, 3);
    assert.equal(song.tracks[0].notes.length, 6);
    assert.equal(song.tracks[2].notes[0].channel, 9);

    const smfBytes = encodeSmf(song);
    const reparsed = parseSmf(smfBytes);
    assert.equal(reparsed.ppq, 480);
    // Conductor track + 3 instrument tracks
    assert.equal(reparsed.tracks.length, 4);
    assert.equal(reparsed.tracks[1].notes.length, 6);
    assert.equal(reparsed.tracks[3].notes.length, 8);
  });

  it("respects mute and solo when exporting StudioProject to MidiSong", () => {
    const project = createDefaultStudioProject();
    project.tracks[1].solo = true;

    const song = studioProjectToMidiSong(project);
    assert.equal(song.tracks[0].notes.length, 0);
    assert.equal(song.tracks[1].notes.length, 2);
    assert.equal(song.tracks[2].notes.length, 0);
  });

  it("quantizes ticks cleanly to the active grid division", () => {
    const sixteenth = getStepTicks(480, 16);
    assert.equal(sixteenth, 120);
    assert.equal(quantizeTick(175, sixteenth), 120);
    assert.equal(quantizeTick(185, sixteenth), 240);
  });

  it("imports a parsed MidiSong back into an editable StudioProject", () => {
    const original = createDefaultStudioProject();
    const smf = encodeSmf(studioProjectToMidiSong(original));
    const imported = midiSongToStudioProject(parseSmf(smf), "Imported Sketch");

    assert.equal(imported.title, "Imported Sketch");
    assert.equal(imported.bpm, 128);
    assert.equal(imported.tracks.length, 3);
    assert.equal(imported.tracks[0].notes.length, 6);
  });
});
