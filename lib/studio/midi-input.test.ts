import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MidiInputKeys } from "./midi-input";

function recorder() {
  const log: string[] = [];
  const target = (track: number) => (pitch: number, velocity: number) => {
    log.push(`on ${track} ${pitch} ${velocity}`);
    return () => {
      log.push(`off ${track} ${pitch}`);
    };
  };
  return { log, target };
}

describe("Web MIDI input notes", () => {
  it("remembers the note destination separately for each input channel and device", () => {
    const { log, target } = recorder();
    const a = new MidiInputKeys();
    const b = new MidiInputKeys();
    a.receive(Uint8Array.of(0x90, 60, 90), target(0));
    b.receive(Uint8Array.of(0x90, 60, 91), target(1));
    a.receive(Uint8Array.of(0x9f, 60, 92), target(2));
    a.receive(Uint8Array.of(0x8f, 60, 127), target(3));
    b.releaseAll();
    b.releaseAll();
    a.receive(Uint8Array.of(0x90, 60, 0), target(3));
    a.releaseAll();
    assert.deepEqual(log, [
      "on 0 60 90",
      "on 1 60 91",
      "on 2 60 92",
      "off 2 60",
      "off 1 60",
      "off 0 60",
    ]);
  });

  it("ignores malformed, unrelated and unmatched input without masking data bytes", () => {
    const { log, target } = recorder();
    const keys = new MidiInputKeys();
    keys.receive(null, target(0));
    keys.receive(Uint8Array.of(0x90, 60, 127), target(1));
    for (const bytes of [
      [],
      [0x90, 60],
      [0x80, 60],
      [0x90, 60, 128],
      [0x80, 188, 64],
      [0x90, 188, 64],
      [0x90, 60, 112, 0],
      [0xb0, 60, 0],
      [0x81, 60, 64],
      [0x80, 61, 64],
    ]) {
      keys.receive(Uint8Array.from(bytes), target(0));
    }
    assert.deepEqual(log, ["on 1 60 127"]);
    keys.releaseAll();
    assert.deepEqual(log, ["on 1 60 127", "off 1 60"]);
  });

  it("releases the previous destination before retriggering on a different track", () => {
    const { log, target } = recorder();
    const keys = new MidiInputKeys();
    keys.receive(Uint8Array.of(0x9a, 127, 1), target(0));
    keys.receive(Uint8Array.of(0x9a, 127, 100), target(1));
    keys.receive(Uint8Array.of(0x8a, 127, 0), target(2));
    assert.deepEqual(log, ["on 0 127 1", "off 0 127", "on 1 127 100", "off 1 127"]);
  });
});

it("carries Web MIDI timestamps through key retriggers, release velocity and disconnection", () => {
  const keys = new MidiInputKeys();
  const times: number[][] = [];
  const press = (pitch: number, velocity: number, at: number) => {
    return (end: number, off: number) => times.push([pitch, velocity, at, end, off]);
  };
  keys.receive(Uint8Array.of(0x90, 60, 91), press, 20);
  keys.receive(Uint8Array.of(0x90, 60, 93), press, 35);
  keys.receive(Uint8Array.of(0x80, 60, 52), press, 155);
  keys.receive(Uint8Array.of(0x91, 62, 111), press, 172);
  keys.releaseAll(200);
  assert.deepEqual(times, [
    [60, 91, 20, 35, 0],
    [60, 93, 35, 155, 52],
    [62, 111, 172, 200, 0],
  ]);
});
