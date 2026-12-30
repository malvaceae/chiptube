// @ts-check
import { changeChannelMode, defaultChannelMode, isChannelEnabled } from "./channel-mode.js";
import { createChannelState } from "./midi-channel.js";
import { evaluateModulator, SF2_MOD_FLAG_CC, Sf2Generator as G } from "./sf2-modulation.js";
import { computePlaybackRate, resolveVoiceTiming } from "./sf2-parameters.js";
import { MIDI_CHANNEL_COUNT, MIDI_PORT_COUNT } from "./midi-settings.js";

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

/** @typedef {import("../../lib/audio/protocol").WorkletVoiceSpec} VoiceSpec */

// 索引には、発音の可能性が残る区間だけを記録する。鍵やペダルによる実際の離鍵は通常の再生と共通。
class KeySpans {
  /** @type {Map<number,number>} */
  keys = new Map();
  /** @type {number[]} */
  held = [];
  /** @type {number[]} */
  chain = [];
  pedals = 0;
  tail = 0;

  /** @param {Float64Array} ends @param {Float32Array} tails @param {boolean} linked */
  constructor(ends, tails, linked) {
    this.ends = ends;
    this.tails = tails;
    this.linked = linked;
  }

  /** @param {number} noteId @param {number} index */
  press(noteId, index) {
    this.keys.set(noteId, index);
    if (this.linked) {
      // レガートで標本位置を引き継ぎ得る間は、最初の押鍵からたどる。
      this.chain.push(index);
      this.tail = Math.max(this.tail, this.tails[index]);
    }
  }

  /** @param {number} index @param {number} time */
  finish(index, time) {
    if (this.pedals) this.held.push(index);
    else this.ends[index] = time;
  }

  /** @param {number | null} noteId @param {number} time */
  release(noteId, time) {
    if (noteId === null) return;
    const index = this.keys.get(noteId);
    if (index === undefined) return;
    this.keys.delete(noteId);
    if (!this.linked) return this.finish(index, time);
    if (this.keys.size) return;
    for (const i of this.chain) {
      this.tails[i] = this.tail;
      this.finish(i, time);
    }
    this.chain.length = 0;
    this.tail = 0;
  }

  /** @param {number} time */
  releasePedals(time) {
    for (const index of this.held) this.ends[index] = time;
    this.held.length = 0;
  }

  /** @param {number} controller @param {number} value @param {number} time */
  control(controller, value, time) {
    if (controller === 64 || controller === 66) {
      const bit = controller === 64 ? 1 : 2;
      if (value >= 64) this.pedals |= bit;
      else this.pedals &= ~bit;
      if (!this.pedals) this.releasePedals(time);
    } else if (controller === 121) {
      this.pedals = 0;
      this.releasePedals(time);
    } else if (controller === 120 || controller === 123) {
      for (const key of this.keys.keys()) this.release(key, time);
      if (controller === 120) this.releasePedals(time);
    }
  }
}

const initial = createChannelState();
/** @type {Set<number>} */
const pitchGenerators = new Set([
  G.CoarseTune,
  G.FineTune,
  G.ModLfoToPitch,
  G.VibLfoToPitch,
  G.ModEnvToPitch,
]);

/** @param {number} source */
function otherController(source) {
  return source & SF2_MOD_FLAG_CC && (source & 127) !== 1;
}

/** @param {Extract<VoiceSpec,{source:"sample"}>} voice @param {number} rate */
function fixedSampleDuration(voice, rate) {
  if (
    voice.sampleMode !== "no-loop" ||
    voice.vibLfoToPitchCents ||
    voice.modLfoToPitchCents ||
    voice.modEnvToPitchCents
  )
    return Infinity;
  for (const m of voice.dynamicModulators) {
    if (!pitchGenerators.has(m.destOper)) continue;
    if (
      m.link ||
      otherController(m.srcOper) ||
      otherController(m.amtSrcOper) ||
      evaluateModulator(m, voice.keynum, voice.velocity, voice.keynum, initial)
    )
      return Infinity;
  }
  const step = computePlaybackRate({ ...voice, outputSampleRate: rate });
  return step > 0 ? Math.ceil((voice.end - voice.start) / step) / rate : Infinity;
}

/** @param {VoiceSpec} voice */
function releaseTime(voice) {
  if (voice.source === "psg") return voice.volEnvRelease;
  if (voice.dynamicModulators.some((m) => m.destOper === G.ReleaseVolEnv)) return 100;
  const seconds = resolveVoiceTiming(voice).volEnvRelease;
  return voice.exclusiveClass
    ? Math.max(seconds, resolveVoiceTiming(voice, undefined, true).volEnvRelease)
    : seconds;
}

/**
 * @param {TimelineEvent[]} events
 * @param {number} [sampleRate]
 */
export function createSeekIndex(events, sampleRate) {
  const end = events.length;
  const overwritten = new Uint32Array(end);
  const pages = new Uint32Array(Math.ceil(end / PAGE));
  const modes = new Uint8Array(end ? MIDI_PORT_COUNT : 0);
  const mono = new Uint8Array(modes.length);
  const legato = new Uint8Array(end ? MIDI_CHANNEL_COUNT : 0);
  const linked = new Uint8Array(legato.length);
  const variablePitch = new Uint8Array(legato.length);
  const releaseNrpn = new Uint8Array(legato.length);
  const maxLayers = new Uint32Array(legato.length);
  let total = 0;
  for (const event of events) {
    if (
      event.type === "tuning" ||
      (event.type === "master" &&
        (event.parameter === "fineTune" || event.parameter === "coarseTune"))
    ) {
      variablePitch.fill(1, event.port * 16, (event.port + 1) * 16);
      continue;
    }
    if (!("channel" in event)) continue;
    const ch = event.channel;
    if (event.type === "noteOn") {
      total++;
      maxLayers[ch] = Math.max(maxLayers[ch], event.voices.length);
    } else if (event.type === "cc") {
      const cc = event.controller;
      if (cc >= 124) modes[ch >>> 4] = 1;
      if (cc === 126) mono[ch >>> 4] = 1;
      if (cc === 68 && event.value >= 64) legato[ch] = linked[ch] = 1;
      if (cc === 84) linked[ch] = 1;
      if (cc === 98 && event.value === G.ReleaseVolEnv) releaseNrpn[ch] = 1;
      if (
        (cc === 1 && event.value > 0) ||
        cc === 6 ||
        cc === 38 ||
        (cc === 65 && event.value >= 64)
      )
        variablePitch[ch] = 1;
    } else if (event.type === "part" && event.parameter === "mono") {
      legato[ch] = linked[ch] = 1;
    } else if (
      (event.type === "pitchBend" ||
        event.type === "channelPressure" ||
        event.type === "polyPressure" ||
        (event.type === "part" && event.parameter === "shift")) &&
      event.value !== 0
    )
      variablePitch[ch] = 1;
  }
  const nextKey = new Uint32Array(legato.length).fill(end);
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

  const attacks = new Uint32Array(total);
  const ends = new Float64Array(total).fill(Infinity);
  const tails = new Float32Array(total);
  const weights = new Uint8Array(total);
  /** @type {Map<VoiceSpec, {release:number,duration:number}>} */
  const cache = new Map();
  /** @type {Array<KeySpans|undefined>} */
  const channels = [];
  /** @type {Array<typeof defaultChannelMode | undefined>} */
  const channelModes = [];
  let count = 0;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.type === "systemReset") {
      channelModes[e.port] = undefined;
      for (let j = e.port * 16; j < e.port * 16 + 16; j++) {
        channels[j]?.control(120, 0, e.time);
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
        for (let j = e.channel; j < e.channel + 16; j++) channels[j]?.control(120, 0, e.time);
      }
    } else if ("channel" in e && isChannelEnabled(channelModes[e.channel >>> 4], e.channel)) {
      const ch = e.channel;

      const state = (channels[ch] ??= new KeySpans(
        ends,
        tails,
        Boolean(mono[ch >>> 4] || linked[ch]),
      ));
      if (e.type === "noteOn" && e.velocity > 0) {
        const fixed =
          !variablePitch[ch] &&
          !state.linked &&
          !e.voices.some((v) => v.source === "sample" && v.stereoLeft);
        let release = 0,
          duration = 0;
        for (const v of e.voices) {
          let info = cache.get(v);
          if (!info) {
            info = {
              release: releaseTime(v),
              duration:
                sampleRate && v.source === "sample" ? fixedSampleDuration(v, sampleRate) : Infinity,
            };
            cache.set(v, info);
          }
          release = Math.max(
            release,
            v.source === "sample" && releaseNrpn[ch] ? 100 : info.release,
          );
          duration = Math.max(duration, info.duration);
        }
        attacks[count] = i;
        // モノは離鍵時に以前の鍵へ戻るための発音枠も数える。
        weights[count] = Math.min(128, state.linked ? maxLayers[ch] * 2 : e.voices.length);
        if (fixed && duration <= release) {
          // 単発の波形がリリースより短いときは、押鍵後に読み終わる時刻が上限になる。
          ends[count] = e.time;
          tails[count] = duration;
        } else {
          tails[count] = release;
          state.press(e.noteId, count);
        }
        count++;
      } else if (e.type === "noteOff" || e.type === "noteOn") state.release(e.noteId, e.time);
      else if (e.type === "cc") state.control(e.controller, e.value, e.time);
      else if (e.type === "partMode" && e.resetControllers) state.control(121, 0, e.time);
      else if (e.type === "part" && e.parameter === "mono") state.control(123, 0, e.time);
    }
  }
  // 最速の4倍速でも終了したページを、シーク時に二分探索で読み飛ばす。
  const horizon = new Float64Array(Math.ceil(count / PAGE));
  let latest = 0;
  for (let i = 0; i < count; i++) {
    latest = Math.max(latest, ends[i] + 4 * tails[i]);
    horizon[Math.floor(i / PAGE)] = latest;
  }
  return { overwritten, pages, attacks: attacks.subarray(0, count), ends, tails, weights, horizon };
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

// AudioWorkletには単調時計を前提にせず、命令数とボイスの制御区間数で処理を分割する。
/** @param {{limit: number, left:number}} budget @param {number} cost */
export function spent(budget, cost) {
  budget.left -= cost;
  if (budget.left > 0) return false;
  budget.left = budget.limit;
  return true;
}

/** @typedef {ReturnType<typeof createSeekIndex>} SeekIndex */
/** @typedef {{limit:number,left:number}} Budget */

/**
 * @param {SeekIndex} index @param {number} time @param {number} cursor
 * @param {number} speed @param {number} margin @param {Budget} budget
 */
function* earliest(index, time, cursor, speed, margin, budget) {
  const { horizon, attacks, ends, tails } = index;
  let lo = 0,
    hi = horizon.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (horizon[mid] < time - margin) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo * PAGE; i < attacks.length && attacks[i] < cursor; i++) {
    if (ends[i] + tails[i] * speed >= time - margin) return i;
    if (spent(budget, 1)) yield;
  }
  return -1;
}

/**
 * @param {SeekIndex} index @param {Float64Array} times @param {number} cursor
 * @param {number} time @param {number} speed @param {number} margin
 * @param {number} maxVoices @param {Budget} budget
 */
export function* seekStart(index, times, cursor, time, speed, margin, maxVoices, budget) {
  const { attacks, ends, tails, weights } = index;
  let first = yield* earliest(index, time, cursor, speed, margin, budget);
  if (first < 0) return cursor;
  // 今は消えた声も、当時の発音枠を使って別の声を打ち切った可能性がある。
  // 発音数の上限を超え得る区間だけ、その時点で重なっていた音までさかのぼる。
  let limit = cursor;
  /** @type {number[]} */
  const active = [];
  while (first > 0) {
    const at = times[attacks[first]];
    const earlier = yield* earliest(index, at, attacks[first], speed, margin, budget);
    if (earlier < 0) break;
    active.length = 0;
    let previousEnd = at;
    for (let i = earlier; i < attacks.length && attacks[i] < limit; i++) {
      const onset = Math.max(at, times[attacks[i]]);
      if (onset > previousEnd) break;
      const end = ends[i] + tails[i] * speed + margin;
      if (spent(budget, 4)) yield;
      if (end < onset) continue;
      if (i < first) previousEnd = Math.max(previousEnd, end);
      else {
        for (let j = active.length - 1; j >= 0; j--) {
          if (active[j] < onset) {
            active[j] = active[active.length - 1];
            active.pop();
          }
        }
      }
      for (let j = 0; j < weights[i]; j++) active.push(end);
      if (active.length > maxVoices) break;
    }
    if (active.length <= maxVoices) break;
    limit = attacks[first];
    first = earlier;
  }
  return attacks[first];
}
