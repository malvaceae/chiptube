import type { MidiMetaEvent, MidiSong } from "./types";

export const textKinds = ["text", "lyrics", "copyright"] as const;
type Kind = (typeof textKinds)[number];

interface TextList {
  tracks: Map<number, MidiMetaEvent[]>;
  count: number;
}

export function midiTexts(song: MidiSong) {
  const lists: Record<Kind, TextList> = {
    text: { tracks: new Map(), count: 0 },
    lyrics: { tracks: new Map(), count: 0 },
    copyright: { tracks: new Map(), count: 0 },
  };
  // Format 2では選択したパターンだけを対象にし、原文は表示するページだけで復号する。
  for (const { index } of song.tracks) {
    for (const event of song.document.tracks[index].events) {
      if (event.type !== "meta" || !event.data.length) continue;
      const type = event.metaType;
      if (type < 1 || type > 9) continue;
      const list = type === 2 ? lists.copyright : type === 5 ? lists.lyrics : lists.text;
      const entries = list.tracks.get(index);
      if (entries) entries.push(event);
      else list.tracks.set(index, [event]);
      list.count++;
    }
  }
  return lists;
}

export const TEXT_PAGE_SIZE = 12;

export function midiTextPage(list: TextList, page: number) {
  const entries: { track: number; event: MidiMetaEvent }[] = [];
  let skip = page * TEXT_PAGE_SIZE;
  for (const [track, events] of list.tracks) {
    if (skip >= events.length) {
      skip -= events.length;
      continue;
    }
    for (let i = skip; i < events.length; i++) {
      entries.push({ track, event: events[i] });
      if (entries.length === TEXT_PAGE_SIZE) return entries;
    }
    skip = 0;
  }
  return entries;
}

export const textEncodings = ["UTF-8", "Shift_JIS", "windows-1252"] as const;
export type TextEncoding = (typeof textEncodings)[number];

export function readMidiText(bytes: Uint8Array, encoding: TextEncoding) {
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    if (text && !/(?![\t\n\r])[\p{Cc}\p{Bidi_Control}]/u.test(text)) return text;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  return bytes;
}

export function midiTextChunk(source: string | Uint8Array, page: number) {
  // 単一のメタイベントだけでファイル上限に達し得る。表示する文字列も分割する。
  const size = typeof source === "string" ? 1024 : 256;
  const pages = Math.ceil(source.length / size);
  const start = page * size;
  if (typeof source !== "string") {
    const bytes = source.subarray(start, start + size);
    return {
      pages,
      text: Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(" "),
    };
  }
  const boundary = (index: number) => {
    const code = source.charCodeAt(index);
    return code >= 0xdc00 && code <= 0xdfff ? index - 1 : index;
  };
  const from = boundary(start);
  return { pages, start: from, text: source.slice(from, boundary(start + size)) };
}
