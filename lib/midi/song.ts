import { changeChannelMode, defaultChannelMode } from "../../public/worklets/channel-mode.js";
import { decodeTrackName } from "./meta";
import {
  readTempo,
  requireClosedSysex,
  sysexContinues,
  validateChannelEvent,
  validateMeta,
  validateTrackCount,
} from "./smf-format";
import { SystemExclusiveReader } from "./system-exclusive";
import { TempoMap, type RawTempoChange } from "./tempo";
import {
  GM_DRUM_CHANNEL,
  SmfParseError,
  type MidiSystemMode,
  midiChannelIndex,
  type MidiEvent,
  type MidiChannelEvent,
  type MidiDocument,
  type MidiEventTrack,
  type MidiInitialChannel,
  type MidiMetaEvent,
  type MidiNote,
  type MidiSequenceEvent,
  type MidiSong,
  type MidiTimeSignatureEvent,
} from "./types";

function selectTracks(document: MidiDocument, patternIndex?: number): readonly MidiEventTrack[] {
  if (document.format !== 2) {
    if (patternIndex !== undefined) throw new RangeError("Only Format 2 has independent patterns");
    return document.tracks;
  }
  if (patternIndex === undefined) {
    throw new SmfParseError(
      "PATTERN_REQUIRED",
      "Format 2 contains independent patterns. Select a pattern or export it as Format 0 or 1.",
    );
  }
  if (!Number.isInteger(patternIndex) || !document.tracks[patternIndex])
    throw new RangeError("Invalid pattern index");
  return [document.tracks[patternIndex]];
}

function readTiming(division: MidiDocument["division"], tracks: readonly MidiEventTrack[]) {
  const tempos: RawTempoChange[] = [];
  const signatures: MidiMetaEvent[] = [];
  let misplacedTempoEvents = 0;
  let misplacedMetaEvents = 0;
  let durationTicks = 0;
  for (let i = 0; i < tracks.length; i++) {
    // Format 1では先頭を優先し、欠けた種類だけを最初に出現したトラックから回復する。
    const useTempos = tempos.length === 0;
    const useSignatures = signatures.length === 0;
    const { events, endTick } = tracks[i];
    let previous = 0;
    let hasMessage = false;
    let hasSequenceNumber = false;
    let openSysex = false;
    for (const e of events) {
      if (!Number.isSafeInteger(e.tick) || e.tick < previous) {
        throw new SmfParseError(
          "INVALID_TRACK",
          "MIDI event ticks must be ordered nonnegative integers",
        );
      }
      previous = e.tick;
      if (e.type !== "meta") {
        hasMessage = true;
        if (e.type === "sysex") {
          openSysex = sysexContinues(openSysex, e.status, e.data);
        } else {
          requireClosedSysex(openSysex);
          validateChannelEvent(e);
        }
        continue;
      }
      validateMeta(e.metaType, e.data);
      if (
        (e.metaType === 3 && e.tick > 0) ||
        (e.metaType === 0 && (i > 0 || hasSequenceNumber || e.tick > 0 || hasMessage)) ||
        (e.metaType === 0x54 && (i > 0 || e.tick > 0 || hasMessage)) ||
        (e.metaType === 0x58 && i > 0)
      )
        misplacedMetaEvents++;
      if (e.metaType === 0) hasSequenceNumber = true;
      if (e.metaType === 0x51) {
        if (i > 0) misplacedTempoEvents++;
        if (useTempos) tempos.push({ tick: e.tick, microsecondsPerQuarter: readTempo(e.data) });
      } else if (e.metaType === 0x58 && useSignatures) {
        signatures.push(e);
      }
    }
    requireClosedSysex(openSysex);
    if (!Number.isSafeInteger(endTick) || endTick < previous) {
      throw new SmfParseError("INVALID_TRACK", "Invalid track end tick");
    }
    durationTicks = Math.max(durationTicks, endTick);
  }
  const map = new TempoMap(division, tempos);
  const timeSignatures: MidiTimeSignatureEvent[] = [
    {
      tick: 0,
      time: 0,
      numerator: 4,
      denominator: 4,
      clocksPerClick: 24,
      thirtySecondNotesPerQuarter: 8,
    },
  ];
  for (const { tick, data } of signatures) {
    const signature = {
      tick,
      time: map.tickToSeconds(tick),
      numerator: data[0],
      denominator: 2 ** data[1],
      clocksPerClick: data[2],
      thirtySecondNotesPerQuarter: data[3],
    };
    if (timeSignatures.at(-1)?.tick === tick) timeSignatures.pop();
    timeSignatures.push(signature);
  }
  return { map, timeSignatures, durationTicks, misplacedTempoEvents, misplacedMetaEvents };
}

function projectTrack(track: MidiEventTrack, index: number) {
  const name = track.events.find((e) => e.type === "meta" && e.metaType === 3);
  return {
    index,
    name: name?.type === "meta" ? decodeTrackName(name.data) : "",
    endTick: track.endTick,
    notes: new Array<MidiNote>(),
  };
}

type PendingNote = MidiNote & {
  duration: number;
  durationTicks: number;
  offTrackIndex: number | null;
  offIndex: number | null;
};

export function visitEvents(
  tracks: readonly MidiEventTrack[],
  visit: (event: MidiEvent, trackIndex: number, eventIndex: number) => void,
) {
  if (tracks.length === 1) {
    const events = tracks[0].events;
    for (let i = 0; i < events.length; i++) visit(events[i], 0, i);
    return;
  }

  // 全イベント分のソート用配列を作らず、各トラックの先頭だけを最小ヒープで比較する。
  const heap = tracks.flatMap(({ events }, trackIndex) =>
    events.length ? [{ events, trackIndex, index: 0, tick: events[0].tick }] : [],
  );
  type Cursor = (typeof heap)[number];
  function before(a: Cursor, b: Cursor) {
    return a.tick < b.tick || (a.tick === b.tick && a.trackIndex < b.trackIndex);
  }
  function siftDown(index: number) {
    const cursor = heap[index];
    for (let child = index * 2 + 1; child < heap.length; child = index * 2 + 1) {
      if (child + 1 < heap.length && before(heap[child + 1], heap[child])) child++;
      if (!before(heap[child], cursor)) break;
      heap[index] = heap[child];
      index = child;
    }
    heap[index] = cursor;
  }
  for (let i = Math.floor(heap.length / 2) - 1; i >= 0; i--) siftDown(i);
  while (heap.length) {
    const cursor = heap[0];
    visit(cursor.events[cursor.index], cursor.trackIndex, cursor.index);
    cursor.index++;
    if (cursor.index === cursor.events.length) {
      const last = heap.pop();
      if (!last || !heap.length) break;
      heap[0] = last;
    } else {
      cursor.tick = cursor.events[cursor.index].tick;
    }
    siftDown(0);
  }
}

export interface MidiSongOptions {
  patternIndex?: number;
  /** SMFにノートIDはない。編集元で押鍵と離鍵の対応が分かる場合だけ参照する。 */
  sourceNoteIds?: ReadonlyMap<MidiChannelEvent, string>;
}

export function createMidiSong(
  document: MidiDocument,
  { patternIndex, sourceNoteIds }: MidiSongOptions = {},
): MidiSong {
  validateTrackCount(document.format, document.tracks.length);
  const sources = selectTracks(document, patternIndex);
  const { map, timeSignatures, durationTicks, misplacedTempoEvents, misplacedMetaEvents } =
    readTiming(document.division, sources);
  const tracks = sources.map((track, i) => projectTrack(track, patternIndex ?? i));
  const sequence: MidiSequenceEvent[] = [];
  const diagnostics = {
    unmatchedNoteOffs: 0,
    unclosedNotes: 0,
    misplacedTempoEvents,
    misplacedMetaEvents,
  };
  const ports = new Uint8Array(tracks.length);
  const modes: MidiSystemMode[] = [];
  const channelModes: (typeof defaultChannelMode)[] = [];
  const sysex = new SystemExclusiveReader();
  const initialChannels = new Map<number, MidiInitialChannel>();
  function createChannel(channel: number, mode: MidiSystemMode) {
    const isDrum = channel === GM_DRUM_CHANNEL;
    const bankMsb = mode === "gm2" ? (isDrum ? 120 : 121) : mode === "xg" && isDrum ? 127 : 0;
    return {
      pending: new Map<number | string, { notes: PendingNote[]; head: number }>(),
      program: 0,
      isDrum,
      nextDrum: isDrum,
      bank: 0,
      bankMsb,
      bankLsb: 0,
      activeMsb: bankMsb,
      activeLsb: 0,
      variation: 0,
      volume: 100,
      pan: 64,
    };
  }
  type Channel = ReturnType<typeof createChannel>;
  const channels = new Map<number, Channel>();
  function channelState(channel: number, port: number) {
    const index = midiChannelIndex(channel, port);
    let state = channels.get(index);
    if (!state) {
      state = createChannel(channel, modes[port] ?? "gs");
      channels.set(index, state);
    }
    return state;
  }
  let nextId = 1;

  function finishNote(note: PendingNote, tick: number, time: number) {
    note.durationTicks = tick - note.startTick;
    note.duration = time - note.startTime;
  }

  // 明示的な離鍵のない音だけ、再生上の終端を押鍵元のトラックから補う。
  function closePendingNote(
    note: PendingNote,
    modeChange?: { tick: number; trackIndex: number; time: number },
  ) {
    const { trackIndex } = note;
    const tick = document.tracks[trackIndex].endTick;
    if (
      modeChange &&
      (modeChange.tick < tick || (modeChange.tick === tick && modeChange.trackIndex <= trackIndex))
    ) {
      finishNote(note, modeChange.tick, modeChange.time);
      return;
    }
    const time = map.tickToSeconds(tick);
    finishNote(note, tick, time);
    sequence.push({ type: "noteOff", trackIndex, port: note.port, tick, time, note });
    diagnostics.unclosedNotes++;
  }

  function closeChannel(
    state: Channel,
    change?: { tick: number; time: number; trackIndex: number },
  ) {
    for (const { notes, head } of state.pending.values()) {
      for (let i = head; i < notes.length; i++) closePendingNote(notes[i], change);
    }
    state.pending.clear();
  }

  function handle(ev: MidiEvent, trackIndex: number, eventIndex: number) {
    if (ev.type === "meta") {
      if (ev.metaType === 0x21) ports[trackIndex] = ev.data[0];
      return;
    }
    if (ev.type !== "sysex") {
      handleChannel(ev, trackIndex, ports[trackIndex], eventIndex);
      return;
    }
    const message = sysex.read(ev, trackIndex, ports[trackIndex]);
    if (!message) return;
    const { command, port } = message;
    const { tick } = ev;
    const at = { tick, trackIndex: tracks[trackIndex].index, port, time: map.tickToSeconds(tick) };
    if (command.type === "systemReset") {
      modes[port] = command.mode;
      channelModes[port] = defaultChannelMode;
      for (let i = 0; i < 16; i++) {
        const index = midiChannelIndex(i, port);
        const state = channels.get(index);
        if (!state) continue;
        closeChannel(state, at);
        channels.delete(index);
      }
      sequence.push({ ...command, ...at });
      return;
    }
    if (command.mode !== undefined && command.mode !== (modes[port] ?? "gs")) return;
    if (command.type === "tuning") {
      sequence.push({ ...at, type: "tuning", tuning: command.tuning });
      return;
    }
    if (command.type === "master") {
      sequence.push({ ...at, type: "master", parameter: command.parameter, value: command.value });
      return;
    }
    const { channel } = command;
    if (channel >= (channelModes[port] ?? defaultChannelMode).count) return;
    // 対応するチャンネルメッセージがある場合はバンクの確定も含めて同じ順序で処理する。
    if (command.type === "cc") {
      handleChannel(
        { type: "cc", tick, channel, controller: command.controller, value: command.value },
        trackIndex,
        port,
        eventIndex,
      );
      return;
    }
    if (command.type === "programChange") {
      if (command.msb !== undefined)
        handleChannel(
          { type: "cc", tick, channel, controller: 0, value: command.msb },
          trackIndex,
          port,
          eventIndex,
        );
      handleChannel(
        { type: "programChange", tick, channel, program: command.program },
        trackIndex,
        port,
        eventIndex,
      );
      return;
    }
    const state = channelState(channel, port);
    if (command.type === "part") {
      if (command.parameter === "mono") closeChannel(state, at);
      if (command.parameter === "randomPan") state.pan = 64;
      sequence.push({
        ...at,
        channel,
        type: "part",
        parameter: command.parameter,
        value: command.value,
      });
      return;
    }
    const { isDrum } = command;
    state.isDrum = state.nextDrum = isDrum;
    state.bank = state.variation = state.bankLsb = state.activeLsb = 0;
    state.bankMsb = state.activeMsb = command.mode === "xg" && isDrum ? 127 : 0;
    state.program = 0;
    sequence.push({
      ...at,
      type: "partMode",
      channel,
      isDrum,
      resetControllers: command.mode === "gs",
    });
  }

  function handleChannel(
    ev: MidiChannelEvent,
    trackIndex: number,
    port: number,
    eventIndex: number,
  ) {
    const { tick, channel } = ev;
    const track = tracks[trackIndex];
    const group = channelModes[port] ?? defaultChannelMode;
    if (channel >= group.count) return;
    // 1ポートを先頭チャンネルから始まる1グループとして扱う。
    if (ev.type === "cc" && ev.controller >= 124) {
      if (channel !== 0) return;
      const next = changeChannelMode(group, ev.controller, ev.value);
      if (!next) return;
      const change = { ...ev, trackIndex: track.index, port, time: map.tickToSeconds(tick) };
      for (let i = 0; i < group.count; i++) {
        const state = channels.get(midiChannelIndex(i, port));
        if (state) closeChannel(state, change);
      }
      channelModes[port] = next;
      sequence.push(change);
      return;
    }
    const mode = modes[port] ?? "gs";
    const index = midiChannelIndex(channel, port);
    const state = channelState(channel, port);
    switch (ev.type) {
      case "noteOn":
      case "noteOff": {
        const time = map.tickToSeconds(tick);
        const key = sourceNoteIds?.get(ev) ?? ev.pitch;
        let queue = state.pending.get(key);
        if (ev.type === "noteOn" && ev.velocity > 0) {
          if (!initialChannels.has(index))
            initialChannels.set(index, {
              mode,
              trackIndex: track.index,
              bankSelectMsb: state.bankMsb,
              bankSelectLsb: state.bankLsb,
              port,
              channel,
              bank: state.bank,
              program: state.program,
              volume: state.volume,
              pan: state.pan,
              isDrum: state.isDrum,
            });
          if (!queue) {
            queue = { notes: [], head: 0 };
            state.pending.set(key, queue);
          }
          const note = {
            id: nextId++,
            onIndex: eventIndex,
            offTrackIndex: null,
            offIndex: null,
            trackIndex: track.index,
            port,
            channel,
            isDrum: state.isDrum,
            pitch: ev.pitch,
            velocity: ev.velocity,
            startTick: tick,
            startTime: time,
            durationTicks: 0,
            duration: 0,
          };
          track.notes.push(note);
          queue.notes.push(note);
          sequence.push({
            type: "noteOn",
            trackIndex: track.index,
            port,
            tick,
            time,
            note,
            bank: state.bank,
            bankMsb: state.activeMsb,
            bankLsb: state.activeLsb,
            program: state.program,
          });
        } else if (queue && queue.head < queue.notes.length) {
          const note = queue.notes[queue.head++];
          note.offTrackIndex = track.index;
          note.offIndex = eventIndex;
          finishNote(note, tick, time);
          sequence.push({ type: "noteOff", trackIndex: track.index, port, tick, time, note });
          if (queue.head === queue.notes.length) {
            if (typeof key === "string") state.pending.delete(key);
            else {
              queue.head = 0;
              queue.notes.length = 0;
            }
          }
        } else {
          diagnostics.unmatchedNoteOffs++;
          // 一斉離鍵後の明示的な離鍵も、ポルタメントの開始鍵を更新する。
          sequence.push({
            type: "unmatchedNoteOff",
            trackIndex: track.index,
            port,
            tick,
            time,
            channel,
            pitch: ev.pitch,
          });
        }
        break;
      }
      case "programChange":
        state.isDrum = state.nextDrum;
        state.bank = state.isDrum ? 0 : state.variation;
        state.program = ev.program;
        state.activeMsb = state.bankMsb;
        state.activeLsb = state.bankLsb;
        break;
      case "cc": {
        const time = map.tickToSeconds(tick);
        if (ev.controller === 0) {
          const rhythm = state.nextDrum;
          state.bankMsb = ev.value;
          if (mode === "gs") state.variation = ev.value;
          if (mode === "gm2" && (ev.value === 120 || ev.value === 121))
            state.nextDrum = ev.value === 120;
          if (mode === "xg")
            state.nextDrum = ev.value === 120 || ev.value === 126 || ev.value === 127;
          if (state.nextDrum) state.variation = 0;
          // RPN5の可否にはCC0をすぐ反映し、音色はProgram Changeまで変えない。
          if (state.nextDrum !== rhythm)
            sequence.push({
              type: "partMode",
              trackIndex: track.index,
              tick,
              port,
              time,
              channel,
              isDrum: state.nextDrum,
              resetControllers: false,
            });
        }
        if (ev.controller === 32) {
          state.bankLsb = ev.value;
          if ((mode === "gm2" || mode === "xg") && !state.nextDrum) state.variation = ev.value;
        }
        if (ev.controller === 7) state.volume = ev.value;
        if (ev.controller === 10) state.pan = ev.value;
        // チャンネルモードで離鍵済みの音を次の同鍵のNote Offと結び付けない。
        const change = { ...ev, trackIndex: track.index, port, time };
        if (ev.controller === 120 || ev.controller === 123) {
          closeChannel(state, change);
        }
        sequence.push(change);
        break;
      }
      case "channelPressure":
      case "polyPressure":
      case "pitchBend":
        sequence.push({ ...ev, trackIndex: track.index, port, time: map.tickToSeconds(tick) });
        break;
    }
  }

  visitEvents(sources, handle);

  for (const state of channels.values()) closeChannel(state);
  if (diagnostics.unclosedNotes)
    sequence.sort((a, b) => a.tick - b.tick || a.trackIndex - b.trackIndex);
  return {
    document,
    format: document.format,
    ppq: map.ppq,
    tracks,
    sequence,
    initialChannels: [...initialChannels.values()].sort(
      (a, b) => a.port - b.port || a.channel - b.channel,
    ),
    tempos: map.events,
    timeSignatures,
    durationTicks,
    durationSeconds: map.tickToSeconds(durationTicks),
    diagnostics,
  };
}
