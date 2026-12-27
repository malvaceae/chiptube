// @ts-check
import { changeChannelMode, defaultChannelMode, isChannelEnabled } from "./channel-mode.js";
import { Sf2Generator as G } from "./sf2-modulation.js";
import { resolveVoiceTiming } from "./sf2-parameters.js";

/** @typedef {import("../../lib/audio/protocol").TimelineEvent} TimelineEvent */

const PAGE = 128;

/** @param {TimelineEvent} event */
function replaceableControl(event) {
  switch (event.type) {
    case "pitchBend":
      return 128;
    case "channelPressure":
      return 129;
    case "polyPressure":
      return 130 + event.pitch;
    case "cc":
      // データエントリーやペダルなど、後続の命令に影響する値は省略しない。
      switch (event.controller) {
        case 1:
        case 7:
        case 8:
        case 10:
        case 11:
        case 91:
        case 93:
          return event.controller;
      }
  }
}

// ここでは発音開始の下限だけを求める。ペダルやレガートの実際の適用は通常の再生と共通。
class KeySpans {
  /** @type {Map<number,number>} */
  keys = new Map();
  pedals = 0;
  sustained = -1;
  connected = -1;

  /** @param {Uint8Array} active @param {boolean} linked */
  constructor(active, linked) {
    this.active = active;
    this.linked = linked;
  }

  /** @param {number} noteId @param {number} index */
  press(noteId, index) {
    // レガートでサンプル位置を引き継ぐ区間は、最初の押鍵からたどる。
    if (!this.keys.size) this.connected = index;
    const start = this.linked ? this.connected : index;
    this.keys.set(noteId, start);
    this.active[start] = 1;
  }

  /** @param {number | null} noteId */
  release(noteId) {
    if (noteId === null) return;
    const start = this.keys.get(noteId);
    if (start === undefined) return;
    this.keys.delete(noteId);
    if (this.linked && this.keys.size) return;
    if (this.pedals && (this.sustained < 0 || start < this.sustained)) {
      this.releasePedals();
      this.sustained = start;
    } else this.active[start] = 0;
  }

  releasePedals() {
    if (this.sustained >= 0) this.active[this.sustained] = 0;
    this.sustained = -1;
  }

  /** @param {number} controller @param {number} value */
  control(controller, value) {
    if (controller === 64 || controller === 66) {
      const bit = controller === 64 ? 1 : 2;
      if (value >= 64) this.pedals |= bit;
      else this.pedals &= ~bit;
      if (!this.pedals) this.releasePedals();
    } else if (controller === 121) {
      this.pedals = 0;
      this.releasePedals();
    } else if (controller === 120) {
      for (const index of this.keys.values()) this.active[index] = 0;
      this.keys.clear();
      this.releasePedals();
    } else if (controller === 123) {
      for (const key of this.keys.keys()) this.release(key);
    }
  }
}

/**
 * @param {TimelineEvent[]} events
 * @param {Uint8Array} modes
 * @param {Uint8Array} linked
 */
function firstSoundingKeys(events, modes, linked) {
  const first = new Uint32Array(events.length + 1);
  const active = new Uint8Array(events.length);
  const layers = new Uint32Array(events.length + 1);
  const maxLayers = new Uint32Array(4096);
  /** @type {Array<KeySpans | undefined>} */
  const channels = [];
  /** @type {Array<typeof defaultChannelMode | undefined>} */
  const channelModes = [];
  let oldest = 0;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    layers[i + 1] = layers[i];
    if (e.type === "systemReset") {
      channelModes[e.port] = undefined;
      for (let j = e.port * 16; j < e.port * 16 + 16; j++) {
        channels[j]?.control(120, 0);
        channels[j] = undefined;
      }
    } else if (e.type === "cc" && e.controller >= 124 && e.channel % 16 === 0) {
      const port = e.channel >>> 4;
      const next = changeChannelMode(
        channelModes[port] ?? defaultChannelMode,
        e.controller,
        e.value,
      );
      if (next) {
        channelModes[port] = next;
        for (let j = e.channel; j < e.channel + 16; j++) channels[j]?.control(120, 0);
      }
    } else if ("channel" in e && isChannelEnabled(channelModes[e.channel >>> 4], e.channel)) {
      const ch = e.channel;
      const state = (channels[ch] ??= new KeySpans(active, Boolean(modes[ch >>> 4] || linked[ch])));
      if (e.type === "noteOn" && e.velocity > 0) {
        state.press(e.noteId, i);
        maxLayers[ch] = Math.max(maxLayers[ch], e.voices.length);
        layers[i + 1] += e.voices.length;
      } else if (e.type === "noteOff" || e.type === "noteOn") {
        state.release(e.noteId);
        // モノでは離鍵時にも、以前の鍵に戻るため発音枠を使う場合がある。
        if (state.linked) layers[i + 1] += maxLayers[ch];
      } else if (e.type === "cc") state.control(e.controller, e.value);
      else if (e.type === "partMode" && e.resetControllers) state.control(121, 0);
      else if (e.type === "part" && e.parameter === "mono") state.control(123, 0);
    }
    while (oldest <= i && !active[oldest]) oldest++;
    first[i + 1] = oldest;
  }
  return { first, layers };
}

/** @param {import("../../lib/audio/protocol").WorkletVoiceSpec} voice */
function releaseTime(voice) {
  if (voice.source === "psg") return voice.volEnvRelease;
  if (voice.dynamicModulators.some((m) => m.destOper === G.ReleaseVolEnv)) return 100;
  const seconds = resolveVoiceTiming(voice).volEnvRelease;
  return voice.exclusiveClass
    ? Math.max(seconds, resolveVoiceTiming(voice, undefined, true).volEnvRelease)
    : seconds;
}

/**
 * 無音で制御状態だけを復元する区間では、後の命令で完全に上書きされる値を読み飛ばせる。
 * @param {TimelineEvent[]} events
 */
export function createSeekIndex(events) {
  const end = events.length;
  const overwritten = new Uint32Array(end);
  const pages = new Uint32Array(Math.ceil(end / PAGE));
  if (!end)
    return {
      overwritten,
      pages,
      first: new Uint32Array(1),
      layers: new Uint32Array(1),
      release: 0,
    };

  const modes = new Uint8Array(256);
  const legato = new Uint8Array(4096);
  const linked = new Uint8Array(4096);
  const voices = new Set();
  let release = 0;
  let sample = false;
  let releaseNrpn = false;
  for (const event of events) {
    if (event.type === "noteOn") {
      for (const voice of event.voices) {
        if (voices.has(voice)) continue;
        voices.add(voice);
        if (voice.source === "sample") sample = true;
        release = Math.max(release, releaseTime(voice));
      }
    }
    if (event.type === "cc") {
      if (event.controller >= 124) modes[event.channel >>> 4] = 1;
      if (event.controller === 84) linked[event.channel] = 1;
      if (event.controller === 98 && event.value === G.ReleaseVolEnv) releaseNrpn = true;
    }
    if (
      (event.type === "cc" && event.controller === 68) ||
      (event.type === "part" && event.parameter === "mono")
    )
      legato[event.channel] = linked[event.channel] = 1;
  }
  const nextKey = new Uint32Array(4096).fill(end);
  /** @type {Map<number,number>} */
  const controls = new Map();
  for (let i = end - 1; i >= 0; i--) {
    const event = events[i];
    let next = end;
    // モードによって後の命令が無効になるポートは順にたどる。
    if ("channel" in event && !modes[event.channel >>> 4]) {
      const channel = event.channel;
      if ((event.type === "noteOn" || event.type === "noteOff") && !legato[channel]) {
        // ポリでは次の押鍵が直前の鍵とポルタメントの開始鍵をともに置き換える。
        next = nextKey[channel];
        if (event.type === "noteOn" && event.velocity > 0) nextKey[channel] = i;
      } else {
        const id = replaceableControl(event);
        if (id !== undefined) {
          const key = channel * 512 + id;
          next = controls.get(key) ?? end;
          controls.set(key, i);
        }
      }
    }
    overwritten[i] = next;
    const page = Math.floor(i / PAGE);
    pages[page] = Math.max(pages[page], next);
  }
  const { first, layers } = firstSoundingKeys(events, modes, linked);
  return { overwritten, pages, first, layers, release: sample && releaseNrpn ? 100 : release };
}

/**
 * @param {ReturnType<typeof createSeekIndex>} index
 * @param {number} cursor
 * @param {number} end
 */
export function nextHistoryEvent(index, cursor, end) {
  const { pages, overwritten } = index;
  while (cursor < end) {
    const page = Math.floor(cursor / PAGE);
    if (pages[page] < end) cursor = (page + 1) * PAGE;
    else if (overwritten[cursor] < end) cursor++;
    else break;
  }
  return cursor;
}
