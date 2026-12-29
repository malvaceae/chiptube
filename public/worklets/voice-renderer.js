// @ts-check
import { renderPsg } from "./psg-oscillator.js";
import { BLOCK_SIZE } from "./sf2-parameters.js";
import { renderSample } from "./sf2-sample.js";
import { StereoMixer } from "./stereo-mixer.js";

/** @typedef {import("./voice.js").Voice} Voice */
/** @typedef {{frame: number, voices: Voice[], mixer: StereoMixer, effectPort: number}} PausedSong */

export class VoiceRenderer {
  /** @type {PausedSong | null} */
  pausedSong = null;
  /** @type {StereoMixer | null} */
  liveMixer = null;
  effectPort = -1;
  /** @type {Int16Array | null} */
  keyChannels = null;

  /** @param {import("./voice-pool.js").VoicePool} pool */
  constructor(pool) {
    this.pool = pool;
    this.mixer = new StereoMixer(pool.sampleRate);
  }

  get paused() {
    return this.pausedSong !== null;
  }

  get quiet() {
    // 残響の左右の遅延経路を合わせても1秒未満。最後の入力から最低1秒は応答を待つ。
    return this.mixer === this.pausedSong?.mixer || this.mixer.quietFrames >= this.pool.sampleRate;
  }

  suspendSong() {
    this.pausedSong = {
      frame: this.pool.frame,
      voices: this.pool.active.filter((v) => v.noteId !== undefined),
      mixer: this.mixer,
      effectPort: this.effectPort,
    };
    this.pool.clear();
  }

  /** @param {PausedSong} song */
  alignPausedVoices(song) {
    // 試奏中も音声時計は進むため、曲の制御区間と離鍵予定を同じ標本数だけずらす。
    const elapsed = this.pool.frame - song.frame;
    for (const voice of song.voices) {
      voice.startFrame += elapsed;
      voice.nextControlFrame += elapsed;
      voice.earliestRelease += elapsed;
      voice.endFrame += elapsed;
    }
    song.frame = this.pool.frame;
  }

  controlledVoices() {
    if (!this.pausedSong?.voices.length) return this.pool.active;
    this.alignPausedVoices(this.pausedSong);
    return this.pool.active.concat(this.pausedSong.voices);
  }

  resumeSong() {
    const song = this.pausedSong;
    if (!song) return;
    this.pausedSong = null;
    if (this.mixer !== song.mixer) {
      this.liveMixer = this.mixer;
      this.liveMixer.clear();
      this.mixer = song.mixer;
    }
    this.effectPort = song.effectPort;
    this.alignPausedVoices(song);
    this.pool.resume(song.voices);
  }

  startAudition() {
    if (this.mixer === this.pausedSong?.mixer) {
      // 停止中の試奏だけ別の残響を使い、曲のディレイラインはそのまま保存する。
      this.mixer = this.liveMixer ?? new StereoMixer(this.pool.sampleRate);
      this.liveMixer = null;
      this.effectPort = -1;
    }
  }

  stopAudition() {
    this.pool.clear();
    if (this.mixer !== this.pausedSong?.mixer) {
      this.mixer.clear();
      this.effectPort = -1;
    }
  }

  /** @param {number} channel */
  discardPausedChannel(channel) {
    if (this.pausedSong) {
      this.pausedSong.voices = this.pausedSong.voices.filter((v) => v.channel !== channel);
    }
  }

  /** @param {number} port */
  resetPort(port) {
    // 複数ポートが同じ残響を使った場合は、ほかのポートの余韻を消さない。
    if (this.effectPort === port) {
      this.mixer.clear();
      this.effectPort = -1;
    }
    for (let i = this.pool.active.length - 1; i >= 0; i--) {
      if (this.pool.active[i].channel >>> 4 === port) this.pool.removeVoice(i);
    }
  }

  stopAllImmediate() {
    this.pausedSong = null;
    this.pool.clear();
    this.mixer.clear();
    this.effectPort = -1;
  }

  /** @param {Voice} v @param {boolean} interpolate */
  updateVoice(v, interpolate) {
    const ch = v.tailChannel ?? this.pool.ports.channels[v.channel];
    if (v.releasePending) {
      if (this.pool.frame >= v.earliestRelease) v.enterRelease();
      else this.pool.nextControlFrame = Math.min(this.pool.nextControlFrame, v.earliestRelease);
    }
    this.pool.modulation.apply(v, ch);
    if (v.nextControlFrame === this.pool.frame) {
      v.nextControlFrame += BLOCK_SIZE;
      const age = this.pool.frame - v.startFrame;
      if (age === 0) {
        const port = v.channel >>> 4;
        if (this.effectPort === -1) this.effectPort = port;
        else if (this.effectPort !== port) this.effectPort = -2;
      }
      v.advanceModulation(age);
      const source = v.pitchSource;
      if (source && !source.pitchFollower) {
        this.pool.modulation.apply(source, ch);
        source.advanceModulation(age);
        v.step = source.step * (v.sampleRate / source.sampleRate);
      }
      v.updateGain(ch, this.pool.frame);
      v.updateFilter(this.pool.frame, interpolate);
    }
    this.pool.nextControlFrame = Math.min(this.pool.nextControlFrame, v.nextControlFrame);
  }

  updateVoices() {
    this.pool.nextControlFrame = Infinity;
    // 発音したフレームから64標本ごとに更新する。呼び出し側のバッファ境界には依存しない。
    for (const v of this.pool.active) {
      this.updateVoice(v, true);
      // 通知の合間に始まって終わる短い音も、音量の制御周期で拾う。シーク中の復元や試奏は含めない。
      if (
        this.keyChannels &&
        v.noteId !== undefined &&
        (v.gain || v.gainStep) &&
        !this.pool.ports.channels[v.channel].muted
      ) {
        this.keyChannels[v.midiPitch] = (v.channel + 1) * (v.rhythm ? -1 : 1);
      }
    }
  }

  /** @param {Float32Array} leftOut @param {Float32Array} rightOut @param {number} start @param {number} end @param {number} gain */
  renderFrames(leftOut, rightOut, start, end, gain) {
    const pool = this.pool;
    if (this.mixer === this.pausedSong?.mixer) {
      leftOut.fill(0, start, end);
      rightOut.fill(0, start, end);
      pool.frame += end - start;
      return;
    }
    const voices = pool.active;
    const mixer = this.mixer;
    if (!voices.length) {
      for (let f = start; f < end; f++) {
        // ミュートで残響を消さないよう、マスター音量を掛ける前の左右の電力で約−193dBFSを判定する。
        const power = mixer.write(gain, leftOut, rightOut, f);
        mixer.quietFrames = power < 2 ** -64 ? mixer.quietFrames + 1 : 0;
      }
      pool.frame += end - start;
      return;
    }
    mixer.quietFrames = 0;
    for (let f = start; f < end; f++) {
      const frame = pool.frame;
      if (frame === pool.nextControlFrame) this.updateVoices();

      for (let i = voices.length - 1; i >= 0; i--) {
        const v = voices[i];

        if (frame + 1 >= v.endFrame) {
          pool.removeVoice(i);
          continue;
        }
        const quiet = v.gain === 0 && v.gainStep === 0;

        let sample;
        if (v.sampleData) {
          sample = renderSample(v.sampleData, v, quiet);
          if (sample === null) {
            pool.removeVoice(i);
            continue;
          }
          // 波形の末尾を読み終えた標本もミックスに含める。
          if (v.pos >= v.end) pool.removeVoice(i);
        } else {
          sample = renderPsg(v);
        }

        // 遅延中も標本位置だけは進め、無音の期間にフィルターへ信号を入れない。
        if (quiet) continue;
        if (v.filter) sample = v.filter.process(sample);

        const mono = sample * v.gain;
        v.gain = v.gain * v.fadeFactor + v.gainStep;
        if (!Number.isFinite(mono)) {
          if (voices[i] === v) pool.removeVoice(i);
          continue;
        }
        mixer.add(mono, v.mix, v.nextControlFrame - frame);
      }

      mixer.write(gain, leftOut, rightOut, f);
      pool.frame = frame + 1;
    }
  }
}
