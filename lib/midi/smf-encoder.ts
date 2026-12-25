import { bpmToMicroseconds } from "./tempo";
import type { MidiSong, MidiTrack } from "./types";

const utf8Encoder = new TextEncoder();

interface RawTrackEvent {
  tick: number;
  order: number;
  bytes: number[];
}

function pushUint16BE(out: number[], value: number): void {
  out.push((value >>> 8) & 0xff, value & 0xff);
}

function pushUint32BE(out: number[], value: number): void {
  out.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

export function encodeVlq(value: number): number[] {
  const clamped = Math.max(0, Math.floor(value));
  const bytes: number[] = [clamped & 0x7f];
  let rest = clamped >>> 7;
  while (rest > 0) {
    bytes.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  bytes.reverse();
  return bytes;
}

function buildTrackChunk(events: RawTrackEvent[]): number[] {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const body: number[] = [];
  let prevTick = 0;

  for (const ev of events) {
    const delta = Math.max(0, ev.tick - prevTick);
    prevTick = ev.tick;
    body.push(...encodeVlq(delta), ...ev.bytes);
  }

  // End of Track (0xFF 0x2F 0x00)
  body.push(0x00, 0xff, 0x2f, 0x00);

  const chunk: number[] = [0x4d, 0x54, 0x72, 0x6b];
  pushUint32BE(chunk, body.length);
  chunk.push(...body);
  return chunk;
}

function buildConductorTrack(song: MidiSong): number[] {
  const events: RawTrackEvent[] = [];

  for (const tempo of song.tempos) {
    const us = Math.max(
      1,
      Math.min(0xffffff, Math.round(tempo.microsecondsPerQuarter || bpmToMicroseconds(tempo.bpm))),
    );
    events.push({
      tick: Math.max(0, Math.round(tempo.tick)),
      order: 1,
      bytes: [0xff, 0x51, 0x03, (us >>> 16) & 0xff, (us >>> 8) & 0xff, us & 0xff],
    });
  }

  for (const ts of song.timeSignatures) {
    const denomPow = Math.max(0, Math.round(Math.log2(Math.max(1, ts.denominator))));
    events.push({
      tick: Math.max(0, Math.round(ts.tick)),
      order: 2,
      bytes: [
        0xff,
        0x58,
        0x04,
        ts.numerator & 0xff,
        denomPow & 0xff,
        ts.clocksPerClick & 0xff,
        ts.thirtySecondNotesPerQuarter & 0xff,
      ],
    });
  }

  return buildTrackChunk(events);
}

function buildInstrumentTrack(track: MidiTrack): number[] {
  const events: RawTrackEvent[] = [];

  if (track.name) {
    const nameBytes = utf8Encoder.encode(track.name);
    events.push({
      tick: 0,
      order: 0,
      bytes: [0xff, 0x03, ...encodeVlq(nameBytes.length), ...nameBytes],
    });
  }

  for (const cc of track.controlChanges) {
    events.push({
      tick: Math.max(0, Math.round(cc.tick)),
      order: 10,
      bytes: [0xb0 | (cc.channel & 0x0f), cc.controller & 0x7f, cc.value & 0x7f],
    });
  }

  for (const pc of track.programChanges) {
    events.push({
      tick: Math.max(0, Math.round(pc.tick)),
      order: 20,
      bytes: [0xc0 | (pc.channel & 0x0f), pc.program & 0x7f],
    });
  }

  for (const pb of track.pitchBends) {
    const raw14 = Math.max(0, Math.min(16383, Math.round(pb.value) + 8192));
    events.push({
      tick: Math.max(0, Math.round(pb.tick)),
      order: 30,
      bytes: [0xe0 | (pb.channel & 0x0f), raw14 & 0x7f, (raw14 >>> 7) & 0x7f],
    });
  }

  for (const cp of track.channelPressures) {
    events.push({
      tick: Math.max(0, Math.round(cp.tick)),
      order: 35,
      bytes: [0xd0 | (cp.channel & 0x0f), cp.pressure & 0x7f],
    });
  }

  for (const note of track.notes) {
    const ch = note.channel & 0x0f;
    const pitch = note.pitch & 0x7f;
    const velocity = Math.max(1, Math.min(127, Math.round(note.velocity)));
    const startTick = Math.max(0, Math.round(note.startTick));
    const endTick = startTick + Math.max(0, Math.round(note.durationTicks));

    // 同一tickで再打鍵されるケースに備え、別ノートのNote Off (40) を Note On (50) より先に並べる
    events.push({
      tick: startTick,
      order: 50,
      bytes: [0x90 | ch, pitch, velocity],
    });
    events.push({
      tick: endTick,
      order: endTick === startTick ? 51 : 40,
      bytes: [0x80 | ch, pitch, 0],
    });
  }

  return buildTrackChunk(events);
}

export function encodeSmf(song: MidiSong): Uint8Array {
  const ppq = Math.max(1, Math.min(0x7fff, Math.round(song.ppq)));

  const hasNonEmptyConductorOnly =
    song.tracks.length === 1 &&
    song.tracks[0].notes.length === 0 &&
    song.tracks[0].programChanges.length === 0 &&
    song.tracks[0].controlChanges.length === 0 &&
    song.tracks[0].pitchBends.length === 0 &&
    song.tracks[0].channelPressures.length === 0 &&
    song.tracks[0].name === "";

  const instrumentTracks = hasNonEmptyConductorOnly ? [] : song.tracks;
  const trackChunks = [
    buildConductorTrack(song),
    ...instrumentTracks.map((track) => buildInstrumentTrack(track)),
  ];

  const out: number[] = [0x4d, 0x54, 0x68, 0x64];
  pushUint32BE(out, 6);
  pushUint16BE(out, 1); // Format 1
  pushUint16BE(out, trackChunks.length);
  pushUint16BE(out, ppq);

  for (const chunk of trackChunks) {
    out.push(...chunk);
  }

  return Uint8Array.from(out);
}
