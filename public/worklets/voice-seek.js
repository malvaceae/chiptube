// @ts-check
import { spent } from "./midi-seek.js";
import { skipPsg } from "./psg-oscillator.js";
import { BLOCK_SIZE } from "./sf2-parameters.js";
import { skipSample } from "./sf2-sample.js";
import { SEEK_MIN_NOTE_SECONDS } from "./voice.js";

/** @typedef {import("./voice.js").Voice} Voice */
/** @typedef {import("./voice-renderer.js").VoiceRenderer} VoiceRenderer */
/** @typedef {import("./midi-seek.js").Budget} Budget */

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
  const budget = { limit, left: limit };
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
 * @param {Budget} budget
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

/** @param {Voice} v @param {number} available @param {Budget} budget */
function skipRelease(v, available, budget) {
  // 残り2区間は通常どおり処理し、直前と現在の利得から補間を復元する。
  const blocks = Math.min(256, budget.left - 2, Math.floor(available / BLOCK_SIZE) - 3);
  if (blocks < 2 || v.endFrame !== Infinity || v.volume.stage !== "release") return 0;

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
