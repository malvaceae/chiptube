// @ts-check
import { createSeekIndex } from "./midi-seek.js";

/** @typedef {import("../../lib/audio/protocol").TimelineEvent} TimelineEvent */
/** @typedef {import("../../lib/audio/protocol").WorkletVoiceSpec} VoiceSpec */

const OTHER = 0;
const NOTE_ON = 1;
const DRUM_ON = 2;
const NOTE_OFF = 3;
const CONTROL = 4;
const BEND = 5;
const PRESSURE = 6;
const POLY_PRESSURE = 7;

/** @param {number} seconds @param {{ratio:number,until:number}} tempo */
export function timeAfterEdit(seconds, tempo) {
  // 先頭のテンポ区間だけが伸縮する。変更点より後はその時間差だけずらす。
  return seconds + Math.min(seconds, tempo.until) * (tempo.ratio - 1);
}

/**
 * @param {TimelineEvent[]} events
 * @param {number} durationSeconds
 * @param {number} [sampleRate]
 */
export function prepareTimeline(events, durationSeconds, sampleRate) {
  const n = events.length;
  // シークの境界を丸めないよう秒数は倍精度のままにし、チャンネルにはポート番号も含める。
  const times = new Float64Array(n);
  const channels = new Uint16Array(n);
  const kinds = new Uint8Array(n);
  const keys = new Uint8Array(n);
  const velocities = new Uint8Array(n);
  // 押鍵IDと符号付きベンドを格納し、対応する押鍵のない離鍵は−1で区別する。
  const values = new Int32Array(n);
  const instruments = new Uint32Array(n);
  /** @type {VoiceSpec[][]} */
  const voices = [];
  /** @type {Map<VoiceSpec[],number>} */
  const ids = new Map();
  /** @type {TimelineEvent[]} */
  const others = [];
  for (let i = 0; i < n; i++) {
    const e = events[i];
    times[i] = e.time;
    if ("channel" in e) channels[i] = e.channel;
    switch (e.type) {
      case "noteOn": {
        kinds[i] = e.isDrum ? DRUM_ON : NOTE_ON;
        keys[i] = e.pitch;
        velocities[i] = e.velocity;
        values[i] = e.noteId;
        let id = ids.get(e.voices);
        if (id === undefined) {
          id = voices.length;
          ids.set(e.voices, id);
          voices.push(e.voices);
        }
        instruments[i] = id;
        break;
      }
      case "noteOff":
        kinds[i] = NOTE_OFF;
        keys[i] = e.pitch;
        values[i] = e.noteId ?? -1;
        break;
      case "cc":
        kinds[i] = CONTROL;
        keys[i] = e.controller;
        values[i] = e.value;
        break;
      case "pitchBend":
        kinds[i] = BEND;
        values[i] = e.value;
        break;
      case "polyPressure":
        kinds[i] = POLY_PRESSURE;
        keys[i] = e.pitch;
        values[i] = e.value;
        break;
      case "channelPressure":
        kinds[i] = PRESSURE;
        values[i] = e.value;
        break;
      default:
        kinds[i] = OTHER;
        values[i] = others.length;
        others.push(e);
    }
  }
  return {
    durationSeconds,
    arrays: { times, channels, kinds, keys, velocities, values, instruments },
    voices,
    others,
    index: createSeekIndex(events, sampleRate),
  };
}

/** @typedef {ReturnType<typeof prepareTimeline>} PlaybackTimeline */

/** @param {PlaybackTimeline} timeline */
export function timelineBuffers(timeline) {
  return [...Object.values(timeline.arrays), ...Object.values(timeline.index)].map(
    (view) => view.buffer,
  );
}

/** @template {TimelineEvent["type"]} T @typedef {Extract<TimelineEvent, {type:T}>} EventOf */

export class TimelineReader {
  /** @type {EventOf<"noteOn">} */
  on = {
    type: "noteOn",
    time: 0,
    channel: 0,
    pitch: 0,
    velocity: 0,
    noteId: 0,
    isDrum: false,
    voices: [],
  };
  /** @type {EventOf<"noteOff">} */
  off = { type: "noteOff", time: 0, channel: 0, pitch: 0, noteId: null };
  /** @type {EventOf<"cc">} */
  cc = { type: "cc", time: 0, channel: 0, controller: 0, value: 0 };
  /** @type {EventOf<"pitchBend">} */
  bend = { type: "pitchBend", time: 0, channel: 0, value: 0 };
  /** @type {EventOf<"channelPressure">} */
  pressure = { type: "channelPressure", time: 0, channel: 0, value: 0 };
  /** @type {EventOf<"polyPressure">} */
  poly = { type: "polyPressure", time: 0, channel: 0, pitch: 0, value: 0 };

  /** @param {PlaybackTimeline} timeline */
  constructor(timeline) {
    this.timeline = timeline;
    this.times = timeline.arrays.times;
    this.index = timeline.index;
  }

  // 命令の入れ物は再利用する。次の読み出しまでに適用し、保持するのはボイス定義と個々の値だけにする。
  /** @param {number} i @returns {TimelineEvent} */
  read(i) {
    const { arrays, voices, others } = this.timeline;
    const kind = arrays.kinds[i];
    const value = arrays.values[i];
    let event;
    switch (kind) {
      case NOTE_ON:
      case DRUM_ON:
        event = this.on;
        event.pitch = arrays.keys[i];
        event.velocity = arrays.velocities[i];
        event.noteId = value;
        event.isDrum = kind === DRUM_ON;
        event.voices = voices[arrays.instruments[i]];
        break;
      case NOTE_OFF:
        event = this.off;
        event.pitch = arrays.keys[i];
        event.noteId = value < 0 ? null : value;
        break;
      case CONTROL:
        event = this.cc;
        event.controller = arrays.keys[i];
        event.value = value;
        break;
      case BEND:
        event = this.bend;
        event.value = value;
        break;
      case POLY_PRESSURE:
        event = this.poly;
        event.pitch = arrays.keys[i];
        event.value = value;
        break;
      case PRESSURE:
        event = this.pressure;
        event.value = value;
        break;
      default:
        return others[value];
    }
    event.channel = arrays.channels[i];
    event.time = this.times[i];
    return event;
  }
}
