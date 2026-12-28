import {
  DEFAULT_SMF_LIMITS,
  GM_DRUM_CHANNEL,
  midiChannelIndex,
  SmfParseError,
  bpmToMicroseconds,
  createMidiSong,
  gsPartModeEvent,
  tempoEvent,
  timeSignatureEvent,
  trackNameEvent,
  type MidiChannelEvent,
  type MidiDocument,
  type MidiEvent,
  type MidiEventTrack,
  type MidiSong,
} from "@/lib/midi";
import { MAX_VLQ } from "@/lib/midi/smf-format";
import type { StudioNote, StudioProject, StudioTrack } from "./project";
import { sourceNoteId, type SourcePart, type StudioSource } from "./source";

type KeyEvent = Extract<MidiChannelEvent, { type: "noteOn" | "noteOff" }>;
type RoutedEvent = { event: MidiEvent; port: number };
type NoteIds = Map<MidiChannelEvent, string>;

function midiValue(value: number, minimum = 0) {
  return Math.max(minimum, Math.min(127, Math.round(value)));
}

function portEvent(port: number, tick: number): MidiEvent {
  if (!Number.isInteger(port) || port < 0 || port > 255) throw new RangeError("Invalid MIDI port");
  return { type: "meta", metaType: 0x21, tick, data: Uint8Array.of(port) };
}

function setup(track: StudioTrack, tick: number, part?: SourcePart) {
  const events: MidiEvent[] = [];
  const { isDrum, program, bank, volume, pan } = track;
  const channel = part?.channel ?? track.channel;
  const mode = part?.mode ?? "gs";
  const drumChange = isDrum !== (part?.isDrum ?? channel === GM_DRUM_CHANNEL);
  if (drumChange && mode === "gs") events.push({ ...gsPartModeEvent(channel, isDrum), tick });
  if (volume !== part?.volume || drumChange)
    events.push({ type: "cc", tick, channel, controller: 7, value: midiValue(volume) });
  if (pan !== part?.pan || drumChange)
    events.push({ type: "cc", tick, channel, controller: 10, value: midiValue(pan) });
  if (drumChange || program !== part?.program || bank !== part?.bank) {
    if (mode === "gm2" || mode === "xg") {
      const msb = mode === "gm2" ? (isDrum ? 120 : 121) : isDrum ? 127 : 0;
      events.push(
        { type: "cc", tick, channel, controller: 0, value: msb },
        { type: "cc", tick, channel, controller: 32, value: midiValue(bank) },
      );
    } else if (!isDrum && (part || bank !== 0)) {
      events.push({ type: "cc", tick, channel, controller: 0, value: midiValue(bank) });
    }
    if (part || !isDrum || program !== 0)
      events.push({ type: "programChange", tick, channel, program: midiValue(program) });
    // 先頭の押鍵より前に、次のProgram Change用のバンクが選択済みの場合がある。
    if (part && mode !== "gm") {
      const msb = mode === "gs" ? bank : mode === "gm2" ? (isDrum ? 120 : 121) : isDrum ? 127 : 0;
      if (msb !== part.bankSelectMsb)
        events.push({ type: "cc", tick, channel, controller: 0, value: part.bankSelectMsb });
      if (mode !== "gs" && bank !== part.bankSelectLsb)
        events.push({ type: "cc", tick, channel, controller: 32, value: part.bankSelectLsb });
    }
  }
  return events;
}

function noteEvents(note: StudioNote, channel: number, endTick: number, ids: NoteIds) {
  const tick = Math.round(note.startTick);
  const pitch = midiValue(note.pitch);
  const on: KeyEvent = {
    type: "noteOn",
    tick,
    channel,
    pitch,
    velocity: midiValue(note.velocity, 1),
  };
  const off: KeyEvent = {
    type: "noteOff",
    tick: Math.min(endTick, tick + Math.max(1, Math.round(note.durationTicks))),
    channel,
    pitch,
    velocity: 0,
  };
  ids.set(on, note.id);
  ids.set(off, note.id);
  return [on, off];
}

function authoredTrack(
  track: StudioTrack,
  endTick: number,
  audible: boolean,
  ids: NoteIds,
): MidiEventTrack {
  const events: MidiEvent[] = [];
  if (track.name) events.push(trackNameEvent(track.name));
  if (track.port) events.push(portEvent(track.port, 0));
  if (audible) {
    events.push(...setup(track, 0));
    for (const note of track.notes) {
      if (note.startTick < 0 || note.startTick >= endTick) continue;
      events.push(...noteEvents(note, track.channel, endTick, ids));
    }
    // 描画したノートには元のイベント順がないため、同tickの再打鍵では先に離鍵する。
    events.sort(
      (a, b) => a.tick - b.tick || Number(a.type === "noteOn") - Number(b.type === "noteOn"),
    );
  }
  return { events, endTick };
}

// 差し替えは元の配列位置で指定し、時刻を動かした場合も他の同tickイベントの順序は変えない。
class TrackEdit {
  private changes = new Map<number, MidiEvent | null>();
  private additions: MidiEvent[] = [];
  private ports = new Map<MidiEvent, number>();
  private implicit: { on: KeyEvent; id: string; port: number }[] = [];
  private before = new Map<MidiEvent, MidiEvent[]>();

  constructor(readonly source: MidiEventTrack) {}

  change(index: number, event: MidiEvent | null, port?: number) {
    this.changes.set(index, event);
    if (event && port !== undefined && event.tick !== this.source.events[index].tick)
      this.ports.set(event, port);
  }

  insert(event: MidiEvent, port?: number) {
    this.additions.push(event);
    if (port !== undefined) this.ports.set(event, port);
  }

  keepEnd(on: KeyEvent, id: string, port: number) {
    this.implicit.push({ on, id, port });
  }

  insertBefore(event: MidiEvent, settings: MidiEvent[]) {
    this.before.set(event, settings);
  }

  render(endTick: number, extend: boolean, ids: NoteIds, parallel: RoutedEvent[]): MidiEventTrack {
    if (
      !this.changes.size &&
      !this.additions.length &&
      !this.before.size &&
      !extend &&
      this.source.endTick <= endTick
    )
      return this.source;
    // 途中で切れたSysExを先に除き、短縮で移動した離鍵を同じトラックに置けるようにする。
    let incomplete = Infinity;
    if (endTick < this.source.endTick) {
      for (let i = 0; i < this.source.events.length; i++) {
        const event = this.source.events[i];
        if (event.tick > endTick) break;
        if (event.type !== "sysex") continue;
        if (event.status === 0xf0) incomplete = i;
        if (event.data.at(-1) === 0xf7) incomplete = Infinity;
      }
    }
    const sorted: MidiEvent[] = [];
    for (let i = 0; i < this.source.events.length; i++) {
      if (i >= incomplete && this.source.events[i].type === "sysex") continue;
      const event = this.changes.get(i);
      if (event !== null) sorted.push(event ?? this.source.events[i]);
    }
    const extended =
      extend ||
      sorted.some((e) => e.tick > this.source.endTick) ||
      this.additions.some((e) => e.tick > this.source.endTick);
    const early = new Set<MidiEvent>(this.additions.filter((e) => e.type === "noteOff"));
    for (const { on, id, port } of this.implicit) {
      // 分割SysExをまたいで押鍵だけ別トラックに移ると、そこでの終端は元と異なる。
      if (!extended && !this.ports.has(on)) continue;
      const off: KeyEvent = {
        type: "noteOff",
        tick: this.source.endTick,
        channel: on.channel,
        pitch: on.pitch,
        velocity: 0,
      };
      ids.set(on, id);
      ids.set(off, id);
      sorted.push(off);
      this.ports.set(off, port);
    }
    // 追加の離鍵は既存の押鍵より先に置き、元イベント同士の順序は維持する。
    for (const event of this.additions) sorted.push(event);
    sorted.sort((a, b) => a.tick - b.tick || Number(early.has(b)) - Number(early.has(a)));
    const trackEnd = extend
      ? endTick
      : Math.min(endTick, Math.max(this.source.endTick, sorted.at(-1)?.tick ?? 0));
    const events: MidiEvent[] = [];
    let port = 0;
    let insidePacket = false;
    for (const event of sorted) {
      if (event.tick > endTick) break;
      if (event.type === "meta" && event.metaType === 0x21) port = event.data[0];
      const requested = this.ports.get(event);
      if (event.type === "sysex" && requested === undefined) {
        if (event.status === 0xf0) insidePacket = true;
        if (event.data.at(-1) === 0xf7) insidePacket = false;
      }
      // 分割SysExの途中にはチャンネル命令を置けない。移動した命令だけ別トラックに渡す。
      const target = requested ?? port;
      const before = this.before.get(event);
      if (insidePacket && requested !== undefined) {
        if (before) for (const setting of before) parallel.push({ event: setting, port: target });
        parallel.push({ event, port: target });
        continue;
      }
      // 移動先でポート指定が異なる場合は、このイベントだけに適用して直後に戻す。
      if (target !== port) events.push(portEvent(target, event.tick));
      if (before) events.push(...before);
      events.push(event);
      if (target !== port) events.push(portEvent(port, event.tick));
    }
    return { events, endTick: trackEnd };
  }
}

function editPart(
  part: SourcePart,
  track: StudioTrack | undefined,
  edits: TrackEdit[],
  endTick: number,
  cropped: boolean,
  ids: NoteIds,
) {
  const current = track?.notes ?? [];
  let offset = 0;
  let remaining: Map<string, StudioNote> | undefined;
  let first: { event: MidiEvent; track: number } | undefined;
  function include(on: MidiEvent, trackIndex: number) {
    if (
      !first ||
      on.tick < first.event.tick ||
      (on.tick === first.event.tick && trackIndex < first.track)
    )
      first = { event: on, track: trackIndex };
  }
  for (const original of part.notes) {
    const { trackIndex, onIndex, offTrackIndex, offIndex, port } = original;
    const origin = edits[trackIndex];
    const id = sourceNoteId(original);
    // 追加だけならノート列を順にたどり、削除や並べ替えで対応がずれた場合だけ索引を作る。
    let note: StudioNote | undefined;
    if (!remaining && current[offset]?.id === id) note = current[offset++];
    else if (offset < current.length || remaining) {
      if (!remaining) {
        remaining = new Map();
        for (; offset < current.length; offset++)
          remaining.set(current[offset].id, current[offset]);
      }
      note = remaining.get(id);
      remaining.delete(id);
    }
    if (!note || note.startTick > endTick || (cropped && note.startTick === endTick)) {
      origin.change(onIndex, null);
      if (offTrackIndex !== null && offIndex !== null) edits[offTrackIndex].change(offIndex, null);
      continue;
    }
    const sourceOn = origin.source.events[onIndex] as KeyEvent;
    const pitch = note.pitch;
    const start = note.startTick;
    const stop = Math.min(endTick, start + note.durationTicks);
    const moved = start !== original.startTick || pitch !== original.pitch;
    const resized = stop !== original.startTick + original.durationTicks;
    let on = sourceOn;
    if (moved || note.velocity !== original.velocity) {
      on = { ...sourceOn, tick: start, pitch, velocity: midiValue(note.velocity, 1) };
      origin.change(onIndex, on, port);
    }
    include(on, trackIndex);
    if (!resized && offIndex === null && stop === origin.source.endTick)
      origin.keepEnd(on, id, port);
    if (!moved && !resized) continue;
    ids.set(on, id);
    if (offTrackIndex !== null && offIndex !== null) {
      const dest = edits[offTrackIndex];
      const sourceOff = dest.source.events[offIndex] as KeyEvent;
      const off = { ...sourceOff, tick: stop, pitch };
      dest.change(offIndex, off, port);
      ids.set(off, id);
    } else if (resized) {
      const off: KeyEvent = {
        type: "noteOff",
        channel: original.channel,
        tick: stop,
        pitch,
        velocity: 0,
      };
      origin.insert(off, port);
      ids.set(off, id);
    }
  }
  if (!track) return;
  for (const note of remaining?.values() ?? current.slice(offset)) {
    if (note.startTick >= endTick) continue;
    const [on, off] = noteEvents(note, part.channel, endTick, ids);
    edits[part.trackIndex].insert(on, part.port);
    edits[part.trackIndex].insert(off, part.port);
    include(on, part.trackIndex);
  }
  if (first) {
    const settings = setup(track, first.event.tick, part.notes.length ? part : undefined);
    if (settings.length) edits[first.track].insertBefore(first.event, settings);
  }
}

function changeTempo(edits: TrackEdit[], source: StudioSource, bpm: number) {
  if (bpm === source.tempos[0].bpm) return;
  const start = source.patternIndex ?? 0;
  const target =
    edits
      .slice(start, source.patternIndex === undefined ? undefined : start + 1)
      .find((e) => e.source.events.some((v) => v.type === "meta" && v.metaType === 0x51)) ??
    edits[start];
  const tempo = tempoEvent(0, bpmToMicroseconds(bpm));
  // 途中からテンポが指定される曲では、先頭の暗黙の120BPMだけを置き換える。
  const index = target.source.events.findLastIndex(
    (e) => e.tick === 0 && e.type === "meta" && e.metaType === 0x51,
  );
  const previous = target.source.events[index];
  if (previous?.type === "meta") {
    const data = previous.data.slice();
    data.set(tempo.data);
    target.change(index, { ...previous, data });
  } else target.insert(tempo);
}

function routeParts(
  document: MidiDocument,
  project: StudioProject,
  source: StudioSource,
  ids: NoteIds,
) {
  const moved = new Map<number, StudioTrack>();
  for (const track of project.tracks) {
    const part = source.parts.get(track.id);
    if (part && (track.port !== part.port || track.channel !== part.channel))
      moved.set(midiChannelIndex(part.channel, part.port), track);
  }
  if (!moved.size) return document;
  const tracks = document.tracks.map((track, index) => {
    if (source.patternIndex !== undefined && index !== source.patternIndex) return track;
    let port = 0;
    const events: MidiEvent[] = [];
    for (const event of track.events) {
      if (event.type === "meta" && event.metaType === 0x21) port = event.data[0];
      // チャンネルモードはポート全体を制御するため、1パートの移動先には送らない。
      if (!("channel" in event) || (event.type === "cc" && event.controller >= 124)) {
        events.push(event);
        continue;
      }
      const dest = moved.get(midiChannelIndex(event.channel, port));
      if (!dest) {
        events.push(event);
        continue;
      }
      const changed = { ...event, channel: dest.channel };
      const id = ids.get(event);
      if (id !== undefined) ids.set(changed, id);
      if (port !== dest.port) events.push(portEvent(dest.port, event.tick));
      events.push(changed);
      if (port !== dest.port) events.push(portEvent(port, event.tick));
    }
    return { ...track, events };
  });
  return { ...document, tracks };
}

function applyEdits(
  project: StudioProject,
  source: StudioSource,
  endTick: number,
  audible: ReadonlySet<StudioTrack>,
  ids: NoteIds,
): MidiDocument {
  const { document, parts, patternIndex } = source;
  const edits = document.tracks.map((track) => new TrackEdit(track));
  const active = new Map(Array.from(audible, (track) => [track.id, track]));
  for (const [id, part] of parts)
    editPart(part, active.get(id), edits, endTick, endTick < source.durationTicks, ids);
  changeTempo(edits, source, project.bpm);
  const extra: MidiEventTrack[] = [];
  for (const track of project.tracks) {
    if (parts.has(track.id)) continue;
    const created = authoredTrack(track, endTick, audible.has(track), ids);
    if (document.format === 1 && edits.length + extra.length < DEFAULT_SMF_LIMITS.maxTracks) {
      extra.push(created);
    } else {
      const target = edits[patternIndex ?? edits.length - 1];
      for (const event of created.events) {
        if (event.type !== "meta") target.insert(event, track.port);
      }
    }
  }
  const extended = endTick > source.durationTicks;
  const parallel: RoutedEvent[] = [];
  const tracks = edits.map((edit, i) => {
    if (patternIndex !== undefined && i !== patternIndex) return edit.source;
    // 延長は先頭トラックだけで行い、他トラックの終端で補われる離鍵は動かさない。
    return edit.render(endTick, extended && i === (patternIndex ?? 0), ids, parallel);
  });
  tracks.push(...extra);
  if (!parallel.length) return { ...document, tracks };
  if (patternIndex !== undefined)
    throw new SmfParseError(
      "INVALID_SYSEX",
      "Cannot put a note inside a split SysEx in an independent pattern.",
    );
  parallel.sort((a, b) => a.event.tick - b.event.tick);
  if (tracks.length === DEFAULT_SMF_LIMITS.maxTracks) {
    const last = parallel.at(-1)!.event.tick;
    const index = tracks.findIndex(
      (t) =>
        t.endTick >= last &&
        !t.events.some((e) => e.type === "sysex" && e.status === 0xf0 && e.data.at(-1) !== 0xf7),
    );
    if (index < 0)
      throw new SmfParseError(
        "TOO_MANY_TRACKS",
        "No track available for events inside a split SysEx.",
      );
    const target = new TrackEdit(tracks[index]);
    for (const { event, port } of parallel) target.insert(event, port);
    tracks[index] = target.render(endTick, false, ids, []);
  } else {
    let active = 0;
    const events: MidiEvent[] = [];
    for (const { event, port } of parallel) {
      if (port !== active) events.push(portEvent(port, event.tick));
      events.push(event);
      active = port;
    }
    tracks.push({ events, endTick });
  }
  return { ...document, format: 1, tracks };
}

// ノートの削除やミュートでデルタタイムの上限を超えた休符は、空のテキストで分割する。
function splitLongRests(document: MidiDocument): MidiDocument {
  let budget = DEFAULT_SMF_LIMITS.maxEvents;
  const tracks = document.tracks.map((track) => {
    budget -= track.events.length + 1;
    if (budget < 0) throw new SmfParseError("TOO_MANY_EVENTS", "Too many MIDI events");
    if (track.endTick <= MAX_VLQ) return track;
    let expanded: MidiEvent[] | undefined;
    let tick = 0;
    for (let i = 0; i <= track.events.length; i++) {
      const event = track.events[i];
      const next = event?.tick ?? track.endTick;
      if (next - tick > MAX_VLQ) {
        budget -= Math.ceil((next - tick) / MAX_VLQ) - 1;
        if (budget < 0)
          throw new SmfParseError("TOO_MANY_EVENTS", "MIDI rest exceeds the event limit");
        expanded ??= track.events.slice(0, i);
        while (next - tick > MAX_VLQ) {
          tick += MAX_VLQ;
          expanded.push({ type: "meta", tick, metaType: 1, data: new Uint8Array() });
        }
      }
      tick = next;
      if (event) expanded?.push(event);
    }
    return expanded ? { events: expanded, endTick: track.endTick } : track;
  });
  return { ...document, tracks };
}

export function compileStudioSong(
  project: StudioProject,
  endTick: number,
  audible: ReadonlySet<StudioTrack>,
): MidiSong {
  const sourceNoteIds: NoteIds = new Map();
  const source = project.source;
  if (source) {
    const document = routeParts(
      applyEdits(project, source, endTick, audible, sourceNoteIds),
      project,
      source,
      sourceNoteIds,
    );
    return createMidiSong(splitLongRests(document), {
      patternIndex: source.patternIndex,
      sourceNoteIds,
    });
  }
  const tracks: MidiEventTrack[] = [
    {
      events: [
        tempoEvent(0, bpmToMicroseconds(project.bpm)),
        timeSignatureEvent(0, project.beatsPerBar, project.beatUnit),
      ],
      endTick,
    },
  ];
  for (const track of project.tracks)
    tracks.push(authoredTrack(track, endTick, audible.has(track), sourceNoteIds));
  return createMidiSong(splitLongRests({ format: 1, division: project.ppq, tracks }), {
    sourceNoteIds,
  });
}
