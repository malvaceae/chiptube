// @ts-check
import { createCutoffTable } from "./sf2-filter.js";
import { DEFAULT_MAX_VOICES } from "./sf2-parameters.js";
import { validRegion } from "./sf2-sample.js";
import { Voice } from "./voice.js";
import { VoiceModulation } from "./voice-modulation.js";

/** @typedef {import("../../lib/audio/protocol").WorkletVoiceSpec} VoiceSpec */
/** @typedef {import("./channel-mode.js").HeldKey} HeldKey */

/** @param {Voice | null} v @param {VoiceSpec} spec */
function sameLayer(v, spec) {
  if (!v?.legatoSource || v.source !== spec.source) return false;
  if (spec.source === "psg") return v.waveform === spec.waveform;
  return (
    v.spec.source === "sample" &&
    v.bankKey === spec.bankKey &&
    v.presetId === spec.presetId &&
    v.spec.zoneId === spec.zoneId &&
    v.spec.sampleIndex === spec.sampleIndex
  );
}

export class VoicePool {
  /** @type {Voice[]} */
  active = [];
  /** @type {Voice[]} */
  pending = [];
  /** @type {Map<string, Float32Array>} */
  sampleBanks = new Map();
  modulation = new VoiceModulation();
  frame = 0;
  nextControlFrame = Infinity;

  /** @param {number} sampleRate @param {import("./midi-ports.js").MidiPorts} ports @param {number} [limit] */
  constructor(sampleRate, ports, limit = DEFAULT_MAX_VOICES) {
    this.sampleRate = sampleRate;
    this.ports = ports;
    this.maxVoices = Number.isFinite(limit)
      ? Math.max(8, Math.min(128, Math.trunc(limit)))
      : DEFAULT_MAX_VOICES;
    this.cutoffTable = createCutoffTable(sampleRate);
  }

  clear() {
    this.active.length = 0;
    this.nextControlFrame = Infinity;
  }

  /** @param {Voice[]} saved */
  resume(saved) {
    this.active = saved.concat(this.active);
    while (this.active.length > this.maxVoices) this.stealVoice();
    this.nextControlFrame = this.frame;
  }

  /** @param {number} channel @param {HeldKey} key @param {number} portaStartKey @param {boolean} legato */
  start(channel, key, portaStartKey, legato) {
    const ch = this.ports.channels[channel];
    const voiceSpecs = key.voices;
    // ペアは左右を一度に確保する。ゾーン順や上限によって片側だけが採用されるのを防ぐ。
    const pending = this.pending;
    for (let i = 0; i < voiceSpecs.length && pending.length < this.maxVoices; i++) {
      const spec = voiceSpecs[i];
      const stereo = spec.source === "sample" && spec.stereoLeft;
      const right = stereo ? voiceSpecs[++i] : undefined;
      if (stereo && (pending.length + 2 > this.maxVoices || !right)) continue;
      if (legato) {
        const reused = this.takeLegatoLayer(spec, right);
        if (reused) {
          reused.retrigger(ch, key, spec, portaStartKey, this.ports, this.modulation);
          pending.push(reused);
          if (right && reused.pitchSource) {
            reused.pitchSource.retrigger(
              ch,
              key,
              right,
              portaStartKey,
              this.ports,
              this.modulation,
            );
            pending.push(reused.pitchSource);
          }
          continue;
        }
      }
      const voice = this.createVoice(channel, key, spec, portaStartKey);
      if (!voice) continue;
      if (right === undefined) {
        pending.push(voice);
      } else {
        const partner = this.createVoice(channel, key, right, portaStartKey);
        if (!partner) continue;
        voice.pitchSource = partner;
        partner.pitchFollower = voice;
        voice.step = partner.step * (voice.sampleRate / partner.sampleRate);
        pending.push(voice, partner);
      }
    }
    if (legato) {
      for (const voice of this.active) {
        if (!voice.legatoSource) continue;
        voice.legatoSource = false;
        voice.sostenuto = false;
        this.releaseKey(voice);
      }
    }
    if (!pending.length) return;

    // 同じNote Onのレイヤーを除外し、すべての排他対象を確定してから発音枠を空ける。
    for (const voice of pending) {
      if (!voice.exclusiveClass) continue;
      for (const existing of this.active) {
        if (
          existing.channel === channel &&
          existing.bankKey === voice.bankKey &&
          existing.presetId === voice.presetId &&
          existing.exclusiveClass === voice.exclusiveClass
        )
          this.releaseExclusive(existing);
      }
    }
    while (this.active.length + pending.length > this.maxVoices) this.stealVoice();
    this.active.push(...pending);
    pending.length = 0;
    this.nextControlFrame = this.frame;
  }

  /** @param {VoiceSpec} spec @param {VoiceSpec | undefined} right */
  takeLegatoLayer(spec, right) {
    for (let i = 0; i < this.active.length; i++) {
      const v = this.active[i];
      if (!sameLayer(v, spec) || v.pitchFollower || Boolean(v.pitchSource) !== Boolean(right))
        continue;
      // 片側が既に終わった組は両側を新しく鳴らす。左右の音程制御は切り離さない。
      if (right && (this.active[i + 1] !== v.pitchSource || !sameLayer(v.pitchSource, right)))
        continue;
      this.active.splice(i, right ? 2 : 1);
      return v;
    }
  }

  /** @param {number} channel @param {HeldKey} key @param {VoiceSpec} spec @param {number} portaStartKey */
  createVoice(channel, key, spec, portaStartKey) {
    const ch = this.ports.channels[channel];
    let sampleData = null;
    if (spec.source === "sample") {
      sampleData = this.sampleBanks.get(spec.bankKey);
      if (!sampleData || !validRegion(spec, sampleData)) return null;
    } else if (spec.source !== "psg") return null;
    const v = new Voice(
      channel,
      key,
      spec,
      sampleData,
      this.cutoffTable,
      this.sampleRate,
      this.frame,
    );
    v.captureTuning(this.ports.tuningProgram(channel, ch));
    v.setPortamento(ch, portaStartKey, this.ports);
    this.modulation.apply(v, ch);
    v.updateSampleStep();
    v.updateFilter(this.frame, false);
    return v;
  }

  /** @param {Voice} voice */
  releaseKey(voice) {
    // 離鍵とペダルの判定は元の順序で済ませ、発音が短い場合だけリリースの開始を待つ。
    if (this.frame < voice.earliestRelease && !voice.released) {
      voice.releasePending = true;
      this.nextControlFrame = Math.min(this.nextControlFrame, voice.earliestRelease);
    } else voice.enterRelease();
  }

  /** @param {Voice} voice */
  releaseExclusive(voice) {
    if (voice.endFrame !== Infinity) return;
    voice.exclusiveClass = 0;
    voice.exclusiveRelease = true;
    voice.sustained = false;
    voice.sostenuto = false;
    voice.controllers = null;
    this.modulation.apply(voice, voice.tailChannel ?? this.ports.channels[voice.channel]);
    this.releaseKey(voice);
  }

  /** @param {number} index */
  removeVoice(index) {
    const v = this.active[index];
    if (v.pitchSource) v.pitchSource.pitchFollower = null;
    // §7.10で右の音程制御は左右共通。右だけが終了しても左からの参照は残す。
    v.pitchFollower = null;
    this.active.splice(index, 1);
  }

  /** @param {Voice} voice */
  voicePriority(voice) {
    if (voice.endFrame !== Infinity || voice.exclusiveRelease) return -Infinity;
    // FluidSynthの既定の優先度。発音直後の無音区間はアタック完了時の音量で比較する。
    const status = voice.rhythm
      ? 4000
      : voice.released || voice.releasePending
        ? -2000
        : voice.sustained
          ? -1000
          : 0;
    const age = Math.max(1, this.frame - voice.startFrame);
    const starting = voice.volume.stage === "delay" || voice.volume.stage === "attack";
    const gain = voice.baseGain * voice.targetDynGain * (starting ? 1 : voice.volAmp);
    const attenuationCb = Math.max(0.1, -200 * Math.log10(gain));
    return status + (1000 * this.sampleRate) / age + 500 / attenuationCb;
  }

  stealVoice() {
    let index = 0;
    let lowest = Infinity;
    for (let i = 0; i < this.active.length; i++) {
      const voice = this.active[i];
      if (voice.pitchSource?.pitchFollower) continue;
      // 大きい側を残せるよう、ステレオは優先度の高い側で1組として比較する。
      let priority = this.voicePriority(voice);
      if (voice.pitchFollower)
        priority = Math.max(priority, this.voicePriority(voice.pitchFollower));
      if (priority < lowest) {
        lowest = priority;
        index = i;
      }
    }
    const partner = this.active[index].pitchFollower;
    this.removeVoice(index);
    if (partner) this.removeVoice(this.active.indexOf(partner));
  }
}
