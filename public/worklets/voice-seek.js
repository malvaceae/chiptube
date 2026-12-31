// @ts-check
import { spent } from "./midi-seek.js";
import { skipPsg } from "./psg-oscillator.js";
import { BLOCK_SIZE } from "./sf2-parameters.js";
import { skipSample } from "./sf2-sample.js";
import { SEEK_MIN_NOTE_SECONDS } from "./voice.js";

/** @typedef {import("./voice.js").Voice} Voice */
/** @typedef {import("./voice-renderer.js").VoiceRenderer} VoiceRenderer */
/** @typedef {import("./midi-seek.js").Budget} Budget */
/** @typedef {Budget & {releases: ReleaseCache}} SeekBudget */

// シーク直前の8制御区間だけは実波形を通してフィルターの履歴を作る。
const FILTER_PREROLL = BLOCK_SIZE * 8;

/**
 * @param {import("./midi-sequencer.js").MidiSequencer} seq
 * @param {import("./midi-performance.js").MidiPerformance} midi
 * @param {number} limit
 */
export function* restorePerformance(seq, midi, limit) {
  const { renderer, pool, ports } = midi;
  renderer.stopAllImmediate();
  ports.reset();
  const budget = { limit, left: limit, releases: new ReleaseCache() };
  const end = seq.cursor;
  const start = yield* seq.seekStart(SEEK_MIN_NOTE_SECONDS, pool.maxVoices, budget);
  const frame = pool.frame;
  seq.cursor = 0;
  try {
    let event;
    while ((event = seq.takeHistory(start))) {
      midi.dispatch(event, true);
      if (spent(budget, 1)) yield;
    }
    if (start < end) {
      pool.frame = frame - seq.framesBeforePosition(seq.reader.times[start]);
      pool.nextControlFrame = pool.frame;
      while (seq.cursor < end) {
        const next = seq.reader.read(seq.cursor++);
        const at = frame - seq.framesBeforePosition(next.time);
        if (at > pool.frame) yield* skipTo(renderer, at, frame - FILTER_PREROLL, budget);
        midi.dispatch(next);
        const cost = next.type === "noteOn" ? 32 * (1 + next.voices.length) : 4;
        if (spent(budget, cost + pool.active.length)) yield;
      }
      yield* skipTo(renderer, frame, frame - FILTER_PREROLL, budget);
    }
    if (!seq.playing) renderer.suspendSong();
  } finally {
    // 別のシークや全音停止が割り込んでも仮の時計や途中の命令位置を残さない。
    pool.frame = frame;
    seq.cursor = end;
  }
}

/**
 * @param {VoiceRenderer} renderer
 * @param {number} frame
 * @param {number} warmFrom
 * @param {SeekBudget} budget
 */
function* skipTo(renderer, frame, warmFrom, budget) {
  const { pool } = renderer;
  const start = pool.frame;
  if (frame <= start) return;
  const longSpan = frame - start > 65536 * BLOCK_SIZE;
  let next = Infinity;
  // 命令の間ではステレオの組だけが音程を共有する。発音時刻が違う声の制御区間は独立して進める。
  for (let i = 0; i < pool.active.length;) {
    /** @type {Voice | null} */
    let v = pool.active[i];
    /** @type {Voice | null} */
    let right = v.pitchSource?.pitchFollower ? v.pitchSource : null;
    pool.frame = start;
    while (v && pool.frame < frame) {
      const warm = pool.frame >= warmFrom;
      const until = warm ? frame : Math.min(frame, warmFrom);
      pool.nextControlFrame = Infinity;
      renderer.updateVoice(v, warm);
      if (right) renderer.updateVoice(right, warm);
      if (!warm && pool.nextControlFrame === pool.frame + BLOCK_SIZE) {
        if (v.released && !right && !v.pitchSource) {
          const skipped = skipRelease(v, until - pool.frame, budget);
          if (skipped < 0) {
            pool.removeVoice(i);
            v = null;
            if (spent(budget, 2)) yield;
            break;
          }
          pool.frame += skipped;
          pool.nextControlFrame += skipped;
        } else {
          pool.nextControlFrame += skipSteadyBlocks(v, right, until - pool.frame, longSpan, budget);
        }
      }
      const end = Math.min(pool.nextControlFrame, until);
      if (right && !skipSamples(right, pool.frame, end, warm)) {
        pool.removeVoice(i + 1);
        right = null;
      }
      if (!skipSamples(v, pool.frame, end, warm)) {
        pool.removeVoice(i);
        v = right;
        right = null;
      }
      pool.frame = end;
      if (spent(budget, (right ? 2 : 1) * (warm ? 16 : 2))) yield;
    }
    if (v) {
      next = Math.min(next, pool.nextControlFrame);
      i += right ? 2 : 1;
    }
  }
  pool.frame = frame;
  pool.nextControlFrame = next;
}

/** @param {Voice} v @param {number} start @param {number} end @param {boolean} warm */
function skipSamples(v, start, end, warm) {
  if (end >= v.endFrame) return false;
  const count = end - start;
  if (!v.sampleData) skipPsg(v, count);
  else if (!skipSample(v.sampleData, v, count, warm && (v.gain || v.gainStep) ? v.filter : null))
    return false;
  v.gain = v.fadeFactor === 1 ? v.gain + count * v.gainStep : v.gain * v.fadeFactor ** count;
  return true;
}

/** @param {Voice} v @param {number} available @param {SeekBudget} budget */
function skipRelease(v, available, budget) {
  // 残り2区間は通常どおり処理し、直前と現在の利得から補間を復元する。
  const blocks = Math.min(256, budget.left - 2, Math.floor(available / BLOCK_SIZE) - 3);
  if (blocks < 2 || v.endFrame !== Infinity || v.volume.stage !== "release") return 0;

  // 全候補を最後まで照合して外れても、区間の再計算と直後の2単位を残り予算に収める。
  if (
    blocks >= 16 &&
    budget.left >= blocks + 2 + 1 + RELEASE_PROBES &&
    v.sampleData &&
    !v.pitchFollower &&
    v.fadeFactor === 1 &&
    v.portaCents === 0 &&
    !v.portaInitial &&
    v.modulation.stage === "release"
  ) {
    return budget.releases.advance(v, blocks, budget);
  }
  return advanceRelease(v, blocks, budget);
}

/** @param {Voice} v @param {number} blocks @param {Budget} budget */
function advanceRelease(v, blocks, budget) {
  // 音程変調と単精度の減算は1区間ずつ進め、波形を使わない区間の利得とフィルター係数は求めない。
  const rate = v.outputSampleRate;
  for (let i = 0; i < blocks; i++) {
    budget.left--;
    if (!skipSamples(v, v.nextControlFrame - BLOCK_SIZE, v.nextControlFrame, false)) return -1;
    v.volume.advance(rate / BLOCK_SIZE);
    // 音量0の後のフェードは最長でも1区間なので、次の命令までに必ず消える。
    if (v.volume.value === 0) return -1;
    v.advanceModulation(v.nextControlFrame - v.startFrame);
    v.nextControlFrame += BLOCK_SIZE;
  }
  return blocks * BLOCK_SIZE;
}

const RELEASE_PROBES = 4;

// 音程・包絡・LFOの丸めを保つため、同じシーク内で計算した区間の終値だけを再利用する。
class ReleaseCache {
  /** @type {ReleaseResult[]} */
  slots = [];
  /** @type {number[]} */
  input = [];
  turn = 0;

  /** @param {Voice} v @param {number} blocks @param {Budget} budget */
  advance(v, blocks, budget) {
    const age = v.nextControlFrame - v.startFrame;
    // 波形を読まず、次の制御境界で各声のtargetGainから利得と傾きを再計算してから命令や出力に戻る。
    const key = this.input;
    let i = 0;
    key[i++] = blocks;
    key[i++] = age;
    key[i++] = v.pos;
    key[i++] = v.phase;
    key[i++] = v.step;
    key[i++] = +v.hasLooped;
    key[i++] = v.end;
    key[i++] = v.loopStart;
    key[i++] = v.loopEnd;
    key[i++] = +(v.sampleMode === "loop-continuous");
    key[i++] = v.keynum;
    key[i++] = v.rootKey;
    key[i++] = v.scaleTuning;
    key[i++] = v.sampleRootHz;
    key[i++] = v.coarseTune;
    key[i++] = v.fineTuneCents;
    key[i++] = v.targetPitchCents;
    key[i++] = v.modEnvToPitchCents;
    key[i++] = v.modLfoToPitchCents;
    key[i++] = v.vibToPitchCents;
    key[i++] = v.volume.release;
    key[i++] = v.volume.ticks;
    key[i++] = v.volume.value;
    key[i++] = v.modulation.release;
    key[i++] = v.modulation.ticks;
    key[i++] = v.modulation.value;
    key[i++] = v.vibLfo.delaySec;
    key[i++] = v.vibLfo.freqHz;
    key[i++] = v.vibLfo.direction;
    key[i++] = v.vibLfo.val;
    key[i++] = v.modLfo.delaySec;
    key[i++] = v.modLfo.freqHz;
    key[i++] = v.modLfo.direction;
    key[i++] = v.modLfo.val;
    // 同じ鍵の複数層が互いを追い出さないよう、隣の鍵と重なりにくい間隔で256枠を探す。
    const index = v.keynum + 53 * Math.floor(age / BLOCK_SIZE);
    let slot;
    for (let n = 0; n < RELEASE_PROBES; n++) {
      const at = (index + n * 61) & 255;
      const candidate = this.slots[at];
      if (!candidate) {
        slot = this.slots[at] = new ReleaseResult();
        break;
      }
      if (candidate.matches(key, budget)) {
        budget.left -= 8;
        return candidate.restore(v);
      }
    }
    budget.left--;
    if (!slot) {
      slot = this.slots[(index + this.turn * 61) & 255];
      this.turn = (this.turn + 1) % RELEASE_PROBES;
    }
    this.input = slot.input;
    slot.input = key;
    const frames = advanceRelease(v, blocks, budget);
    slot.save(v, frames);
    return frames;
  }
}

class ReleaseResult {
  /** @type {number[]} */
  input = [];
  frames = 0;
  pos = 0;
  phase = 0;
  step = 0;
  hasLooped = false;
  volume = 0;
  modulation = 0;
  vib = 0;
  vibDirection = 0;
  mod = 0;
  modDirection = 0;

  /** @param {number[]} key @param {Budget} budget */
  matches(key, budget) {
    for (let i = 0; i < key.length; i++) {
      if (Object.is(key[i], this.input[i])) continue;
      // 先頭8項目までは4候補で全照合1回分以内。それを超えた不一致だけ個別に計上する。
      if (i >= 8) budget.left--;
      return false;
    }
    return true;
  }

  /** @param {Voice} v @param {number} frames */
  save(v, frames) {
    this.frames = frames;
    this.pos = v.pos;
    this.phase = v.phase;
    this.step = v.step;
    this.hasLooped = v.hasLooped;
    this.volume = v.volume.value;
    this.modulation = v.modulation.value;
    this.vib = v.vibLfo.val;
    this.vibDirection = v.vibLfo.direction;
    this.mod = v.modLfo.val;
    this.modDirection = v.modLfo.direction;
  }

  /** @param {Voice} v */
  restore(v) {
    if (this.frames < 0) return -1;
    v.nextControlFrame += this.frames;
    v.pos = this.pos;
    v.phase = this.phase;
    v.step = this.step;
    v.hasLooped = this.hasLooped;
    v.volume.ticks += this.frames / BLOCK_SIZE;
    v.volume.value = this.volume;
    v.modulation.ticks += this.frames / BLOCK_SIZE;
    v.modEnvValue = v.modulation.value = this.modulation;
    v.vibLfo.val = this.vib;
    v.vibLfo.direction = this.vibDirection;
    v.modLfo.val = this.mod;
    v.modLfo.direction = this.modDirection;
    return this.frames;
  }
}

/**
 * @param {Voice} v
 * @param {Voice | null} right
 * @param {number} available
 * @param {boolean} longSpan
 * @param {Budget} budget
 */
function skipSteadyBlocks(v, right, available, longSpan, budget) {
  // 終点直前の2区間は実際の制御値から音量の傾きと音程を決め直す。
  let blocks = Math.floor(available / BLOCK_SIZE) - 2;
  const source = v.pitchSource ?? v;
  if (
    blocks < 2 ||
    v.volume.stage !== "sustain" ||
    v.modulation.stage !== "sustain" ||
    source.modulation.stage !== "sustain" ||
    source.portaCents ||
    v.releasePending ||
    v.endFrame !== Infinity ||
    (right &&
      (right.volume.stage !== "sustain" || right.endFrame !== Infinity || right.releasePending))
  )
    return 0;
  const rate = v.outputSampleRate;
  const age = v.nextControlFrame - v.startFrame;
  const modulated = source.vibToPitchCents || source.modLfoToPitchCents;
  if (modulated && (!longSpan || blocks <= 1024)) {
    // 変調中の音程は制御区間ごとに違う。波形を読まずに各区間の位相増分を合算する。
    blocks = Math.min(256, blocks);
    budget.left -= blocks;
    let total = source.step;
    for (let i = 0; i < blocks; i++) {
      const at = age + BLOCK_SIZE * i;
      source.vibLfo.advance(at, rate, BLOCK_SIZE / rate);
      source.modLfo.advance(at, rate, BLOCK_SIZE / rate);
      source.updateSampleStep();
      total += source.step;
    }
    source.step = total / (blocks + 1);
    if (source !== v) v.step = source.step * (v.sampleRate / source.sampleRate);
  } else {
    // 長大な定常音は残り時間に応じて間隔を縮め、LFOの周期と一定の間隔が重なるのを避ける。
    if (modulated) blocks = Math.ceil(blocks / 128);
    skipLfos(source, age, blocks);
  }
  if (source !== v) skipLfos(v, age, blocks);
  v.nextControlFrame += blocks * BLOCK_SIZE;
  if (right) right.nextControlFrame += blocks * BLOCK_SIZE;
  return blocks * BLOCK_SIZE;
}

/** @param {Voice} v @param {number} age @param {number} blocks */
function skipLfos(v, age, blocks) {
  const rate = v.outputSampleRate;
  v.vibLfo.skip(age, blocks, rate, BLOCK_SIZE / rate);
  v.modLfo.skip(age, blocks, rate, BLOCK_SIZE / rate);
}
