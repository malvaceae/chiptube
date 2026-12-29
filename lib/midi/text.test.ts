import assert from "node:assert/strict";
import { it } from "node:test";
import { createMidiSong } from "./song";
import { midiTextChunk, midiTextPage, midiTexts, readMidiText, TEXT_PAGE_SIZE } from "./text";
import type { MidiDocument, MidiMetaEvent } from "./types";

function text(metaType: number, value: string): MidiMetaEvent {
  return { type: "meta", tick: 0, metaType, data: new TextEncoder().encode(value) };
}

it("separates non-empty text, lyrics and copyright in the selected Format 2 pattern", () => {
  const doc: MidiDocument = {
    format: 2,
    division: 480,
    tracks: [
      {
        events: [text(1, "Example"), text(3, "First"), text(5, ""), text(0x7f, "Other")],
        endTick: 0,
      },
      { events: [text(2, "Example author"), text(5, "Example syllable")], endTick: 0 },
    ],
  };
  const first = midiTexts(createMidiSong(doc, { patternIndex: 0 }));
  const second = midiTexts(createMidiSong(doc, { patternIndex: 1 }));
  assert.equal(first.text.count, 2);
  assert.equal(first.lyrics.count, 0);
  assert.equal(first.copyright.count, 0);
  assert.equal(second.text.count, 0);
  assert.equal(second.lyrics.count, 1);
  assert.equal(second.copyright.count, 1);
  assert.deepEqual(midiTextPage(second.lyrics, 0), [{ track: 1, event: doc.tracks[1].events[1] }]);
});

it("pages across tracks without decoding the entire list or losing empty tracks' numbering", () => {
  const count = TEXT_PAGE_SIZE * 2 + 1;
  const events = Array.from({ length: count }, (_, i) => text(1, String(i)));
  const list = midiTexts(
    createMidiSong({
      format: 1,
      division: 480,
      tracks: [
        { events: events.slice(0, 2), endTick: 0 },
        { events: [], endTick: 0 },
        { events: events.slice(2), endTick: 0 },
      ],
    }),
  ).text;
  assert.equal(list.count, count);
  const pages = [0, 1, 2].map((page) => midiTextPage(list, page));
  assert.deepEqual(
    pages.map((page) => page.length),
    [TEXT_PAGE_SIZE, TEXT_PAGE_SIZE, 1],
  );
  assert.equal(pages[0][2].track, 2);
  assert.deepEqual(
    pages.flat().map((entry) => entry.event),
    events,
  );
});

it("respects explicit character encoding and shows unreadable or misleading bytes unchanged", () => {
  const data = Uint8Array.of(0x82, 0xa0);
  assert.equal(readMidiText(data, "UTF-8"), data);
  assert.equal(readMidiText(data, "Shift_JIS"), "あ");
  assert.deepEqual(data, Uint8Array.of(0x82, 0xa0));
  assert.equal(readMidiText(Uint8Array.of(0xe9), "windows-1252"), "é");
  assert.equal(readMidiText(text(1, "a\tb\r\nc").data, "UTF-8"), "a\tb\r\nc");
  for (const bytes of [Uint8Array.of(0, 1, 255), Uint8Array.of(0), text(1, "test\u202e").data]) {
    assert.equal(readMidiText(bytes, "UTF-8"), bytes);
  }
  assert.deepEqual(midiTextChunk(Uint8Array.of(0, 15, 255), 0), { pages: 1, text: "00 0f ff" });
});

it("bounds long text and binary displays and preserves surrogate pairs across pages", () => {
  const value = "x".repeat(1023) + "🎹" + "x".repeat(1022) + "🎹";
  const chunks = [0, 1, 2].map((page) => midiTextChunk(value, page));
  assert.equal(chunks[0].pages, 3);
  assert.equal(chunks[0].text.length, 1023);
  assert.ok(chunks.every((chunk) => chunk.text.isWellFormed()));
  assert.equal(chunks.map((chunk) => chunk.text).join(""), value);
  const binary = new Uint8Array(257);
  binary[256] = 73;
  assert.equal(midiTextChunk(binary, 0).pages, 2);
  assert.equal(midiTextChunk(binary, 1).text, "49");
});
