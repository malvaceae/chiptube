import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createMidiSong,
  encodeSmf,
  extractPianoRollThumbnail,
  midiChannelIndex,
  parseSmf,
} from "@/lib/midi";
import {
  availableMelodicChannel,
  channelForInstrument,
  audibleStudioTracks,
  createDefaultStudioProject,
  getStepTicks,
  midiSongToStudioProject,
  quantizeTick,
  studioProjectToMidiSong,
} from "./project";

describe("StudioProject conversion & quantization", () => {
  it("matches the thumbnail and mixer across sparse channels and separate MIDI ports", () => {
    const input = createDefaultStudioProject();
    const [lead, bass] = input.tracks;
    lead.channel = 6;
    bass.channel = 6;
    bass.port = 1;
    bass.name = "";
    const song = parseSmf(encodeSmf(studioProjectToMidiSong(input)));
    const mix = {
      mutes: new Set([midiChannelIndex(6, 0)]),
      solos: new Set([midiChannelIndex(6, 1)]),
    };
    const { tracks } = midiSongToStudioProject(song, "Mix", mix);
    assert.deepEqual(
      tracks.map((track) => [track.port, track.channel, track.colorIndex, track.muted, track.solo]),
      [
        [0, 6, 6, true, false],
        [1, 6, 6, false, true],
        [0, 9, 2, false, false],
      ],
    );
    assert.equal(tracks[0].name, lead.name);
    assert.equal(tracks[1].name, "Synth Bass 1");
    assert.deepEqual(audibleStudioTracks(tracks), [tracks[1]]);
    assert.deepEqual(new Set(extractPianoRollThumbnail(song).map((n) => n.c)), new Set([2, 6]));
    assert.ok(midiSongToStudioProject(song).tracks.every((track) => !track.muted && !track.solo));
  });

  it("keeps independent rhythm parts on distinct channels when changing instruments", () => {
    const tracks = createDefaultStudioProject().tracks;
    assert.equal(channelForInstrument(tracks, tracks[1], true), 1);
    tracks[1].port = 3;
    assert.equal(channelForInstrument(tracks, tracks[1], true), 9);
    assert.equal(channelForInstrument(tracks, tracks[2], false), 1);
  });

  it("preserves a melodic channel 10 and a rhythm part on another channel", () => {
    const project = createDefaultStudioProject();
    project.tracks[0].channel = 9;
    project.tracks[2].channel = 0;
    const input = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    assert.deepEqual(
      input.initialChannels.map((t) => [t.channel, t.isDrum]),
      [
        [0, true],
        [1, false],
        [9, false],
      ],
    );
    const reloaded = midiSongToStudioProject(input);
    assert.deepEqual(
      reloaded.tracks.map((t) => [t.channel, t.isDrum, t.program]),
      project.tracks.map((t) => [t.channel, t.isDrum, t.program]),
    );
  });

  it("retains the first committed GS or GM2 variation through Studio playback and SMF export", () => {
    for (const gm2 of [false, true]) {
      const input = createMidiSong({
        format: 0,
        division: 480,
        tracks: [
          {
            endTick: 480,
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
              { type: "cc", channel: 1, controller: 0, value: gm2 ? 121 : 4, tick: 0 },
              { type: "cc", channel: 1, controller: 32, value: 7, tick: 0 },
              { type: "programChange", channel: 1, program: 10, tick: 0 },
              { type: "cc", channel: 1, controller: gm2 ? 32 : 0, value: 3, tick: 0 },
              { type: "noteOn", channel: 1, pitch: 60, velocity: 90, tick: 0 },
              { type: "programChange", channel: 1, program: 20, tick: 1 },
              { type: "noteOff", channel: 1, pitch: 60, velocity: 0, tick: 240 },
            ],
          },
        ],
      });
      const playback = studioProjectToMidiSong(midiSongToStudioProject(input));
      for (const song of [input, playback, parseSmf(encodeSmf(playback))]) {
        const note = song.sequence.find((e) => e.type === "noteOn");
        assert.deepEqual([note?.bank, note?.program], [gm2 ? 7 : 4, 10]);
      }
    }
  });

  it("keeps matching channels on different ports separate through import and export", () => {
    const project = createDefaultStudioProject();
    project.tracks = project.tracks.slice(0, 2);
    const [first, second] = project.tracks;
    first.channel = second.channel = 0;
    first.program = 5;
    second.program = 42;
    second.port = 255;
    const reloaded = midiSongToStudioProject(parseSmf(encodeSmf(studioProjectToMidiSong(project))));
    assert.deepEqual(
      reloaded.tracks.map((t) => [t.port, t.channel, t.program, t.notes.length]),
      [
        [0, 0, 5, first.notes.length],
        [255, 0, 42, second.notes.length],
      ],
    );
    assert.equal(availableMelodicChannel(reloaded.tracks, 1), 0);
    assert.equal(availableMelodicChannel(reloaded.tracks, 255), 1);
    second.port = 256;
    assert.throws(() => studioProjectToMidiSong(project), RangeError);
  });

  it("retains authored pairs for nested notes without inventing note IDs in the SMF", () => {
    const project = createDefaultStudioProject();
    project.tracks = project.tracks.slice(0, 1);
    project.tracks[0].notes = [
      { id: "outer", pitch: 60, velocity: 95, startTick: 0, durationTicks: 480 },
      { id: "inner", pitch: 60, velocity: 60, startTick: 120, durationTicks: 120 },
    ];
    const song = studioProjectToMidiSong(project);
    assert.deepEqual(
      song.tracks[1].notes.map((n) => n.durationTicks),
      [480, 120],
    );
    assert.deepEqual(
      song.sequence.filter((e) => e.type === "noteOff").map((e) => e.note.id),
      [2, 1],
    );
    const parsed = parseSmf(encodeSmf(song));
    assert.deepEqual(parsed.document, song.document);
    assert.deepEqual(
      parsed.tracks[1].notes.map((n) => n.durationTicks),
      [240, 360],
    );
  });

  it("assigns unused melodic channels and excludes muted controls from other tracks", () => {
    const project = createDefaultStudioProject();
    assert.equal(availableMelodicChannel(project.tracks), 2);
    const [lead, , other] = project.tracks;
    lead.program = 80;
    other.channel = lead.channel;
    other.program = 0;
    other.muted = true;
    other.synthMode = "psg";
    assert.equal(audibleStudioTracks(project.tracks).includes(other), false);
    const parsed = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    const ons = parsed.sequence.filter(
      (e) => e.type === "noteOn" && e.note.channel === lead.channel,
    );
    assert.equal(ons.length, lead.notes.length);
    assert.ok(ons.every((e) => e.type === "noteOn" && e.program === 80));
    assert.ok(parsed.document.tracks[3].events.every((e) => e.type === "meta"));
  });

  it("rounds and clamps MIDI controls and velocities without changing the project", () => {
    const project = createDefaultStudioProject();
    const track = project.tracks[0];
    track.volume = 127.5;
    track.pan = -1;
    track.notes[0].velocity = 100.5;
    track.notes[1].velocity = 0;
    const song = studioProjectToMidiSong(project);
    assert.equal(song.tracks[1].notes[0].velocity, 101);
    const parsed = parseSmf(encodeSmf(song));
    assert.equal(parsed.tracks[1].notes[0].velocity, 101);
    assert.equal(parsed.tracks[1].notes[1].velocity, 1);
    const events = parsed.document.tracks[1].events;
    assert.ok(events.some((e) => e.type === "cc" && e.controller === 7 && e.value === 127));
    assert.ok(events.some((e) => e.type === "cc" && e.controller === 10 && e.value === 0));
    assert.equal(project.tracks[0].notes[0].velocity, 100.5);
  });

  it("uses the state at the first sounding note even when controls are in another track", () => {
    const song = createMidiSong({
      format: 1,
      division: 960,
      tracks: [
        {
          endTick: 0,
          events: [
            { type: "cc", channel: 2, controller: 7, value: 30, tick: 0 },
            { type: "cc", channel: 2, controller: 7, value: 45, tick: 0 },
            { type: "programChange", channel: 2, program: 10, tick: 0 },
          ],
        },
        {
          endTick: 960,
          events: [
            { type: "noteOn", channel: 2, pitch: 62, velocity: 88, tick: 0 },
            { type: "programChange", channel: 2, program: 90, tick: 0 },
            { type: "cc", channel: 2, controller: 10, value: 4, tick: 0 },
            { type: "noteOff", channel: 2, pitch: 62, velocity: 0, tick: 2 },
          ],
        },
      ],
    });
    const project = midiSongToStudioProject(song);
    const [track] = project.tracks;
    assert.equal(track.program, 10);
    assert.equal(track.volume, 45);
    assert.equal(track.pan, 64);
    assert.equal(project.ppq, 960);
    assert.equal(track.notes[0].durationTicks, 2);
    assert.equal(
      studioProjectToMidiSong(project).tracks[1].notes[0].duration,
      song.tracks[1].notes[0].duration,
    );
  });

  it("leaves fixed-rate SMPTE playable but fails explicitly for the PPQ editor", () => {
    const song = createMidiSong({
      format: 0,
      division: { frameCode: -25, ticksPerFrame: 40 },
      tracks: [{ endTick: 1000, events: [] }],
    });
    assert.equal(song.durationSeconds, 1);
    assert.throws(() => midiSongToStudioProject(song), { code: "UNSUPPORTED_TIME_DIVISION" });
  });

  it("exports the default Studio project to SMF and imports it for editing", () => {
    const project = createDefaultStudioProject();
    const song = studioProjectToMidiSong(project);

    assert.equal(song.ppq, 480);
    assert.equal(song.tempos[0].bpm, 128);
    assert.equal(song.tracks.length, 4);
    assert.equal(song.tracks[0].notes.length, 0);
    assert.equal(song.tracks[1].notes.length, 6);
    assert.equal(song.tracks[3].notes[0].channel, 9);

    const reparsed = parseSmf(encodeSmf(song));
    assert.equal(reparsed.ppq, 480);
    assert.equal(reparsed.durationTicks, song.durationTicks);
    assert.equal(reparsed.durationSeconds, 7.5);
    assert.equal(reparsed.tracks.length, 4);
    assert.equal(reparsed.tracks[1].notes.length, 6);
    assert.equal(reparsed.tracks[3].notes.length, 8);

    const imported = midiSongToStudioProject(reparsed, "Imported Sketch");
    assert.equal(imported.title, "Imported Sketch");
    assert.equal(imported.bpm, 128);
    assert.equal(imported.tracks.length, 3);
    assert.equal(imported.tracks[0].notes.length, 6);
  });

  it("preserves the selected bar count and end tick through a silent export", () => {
    const project = createDefaultStudioProject();
    for (const track of project.tracks) track.muted = true;
    const parsed = parseSmf(encodeSmf(studioProjectToMidiSong(project)));
    assert.equal(parsed.durationTicks, 7680);
    assert.equal(parsed.durationSeconds, 7.5);
    const restored = midiSongToStudioProject(parsed);
    assert.equal(restored.bars, project.bars);
    assert.ok(restored.tracks.every((track) => !track.notes.length));
  });

  it("respects mute and solo when exporting StudioProject to MidiSong", () => {
    const project = createDefaultStudioProject();
    project.tracks[1].solo = true;

    const song = studioProjectToMidiSong(project);
    assert.equal(song.tracks[0].notes.length, 0);
    assert.equal(song.tracks[1].notes.length, 0);
    assert.equal(song.tracks[2].notes.length, 2);
    assert.equal(song.tracks[3].notes.length, 0);
  });

  it("quantizes ticks cleanly to the active grid division", () => {
    const sixteenth = getStepTicks(480, 16);
    assert.equal(sixteenth, 120);
    assert.equal(quantizeTick(175, sixteenth), 120);
    assert.equal(quantizeTick(185, sixteenth), 240);
  });
});
