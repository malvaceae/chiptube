// @ts-check
import { tuningOffset } from "./midi-tuning.js";
import { Sf2Generator as G, evaluateModulator } from "./sf2-modulation.js";
import { centibelsToGain, resolveVoiceTiming } from "./sf2-parameters.js";

/** @param {number} cents */
function limitDepth(cents) {
  return Math.max(-12000, Math.min(12000, cents));
}

export class VoiceModulation {
  /** @type {number[]} */
  linkValues = [];
  modOffsets = new Float64Array(G.OverridingRootKey + 1);

  /** @param {import("./voice.js").Voice} v @param {import("./midi-channel.js").Channel} ch */
  apply(v, ch) {
    const newControllers = v.controllers !== ch;
    if (!newControllers && v.revision === ch.revision) return;
    v.controllers = ch;
    v.revision = ch.revision;
    const spec = v.spec;
    const sf = spec.source === "sample" ? spec : null;
    const offsets = this.modOffsets;
    if (spec.source === "sample" && ch.generatorOffsets) offsets.set(ch.generatorOffsets);
    else {
      offsets.fill(0);
      if (spec.source === "psg") {
        offsets[G.CoarseTune] = ch.rpnCoarseTune;
        offsets[G.FineTune] = ch.rpnFineTuneCents;
      }
    }
    for (const m of v.dynamicModulators) {
      offsets[m.destOper] += evaluateModulator(
        m,
        v.keynum,
        v.velocity,
        v.midiPitch,
        ch,
        this.linkValues,
      );
    }

    if (sf && (newControllers || v.hasTimingMods || v.timingRevision !== ch.timingRevision)) {
      v.timingRevision = ch.timingRevision;
      v.setTiming(resolveVoiceTiming(sf, offsets, v.exclusiveRelease));
    }

    // 逆方向の変調で相殺できるよう、初期値と変調の総和にだけ減衰の下限を適用する。
    v.targetDynGain = centibelsToGain(
      Math.max(0, (sf?.attenuationCb ?? 0) + offsets[G.InitialAttenuation]),
    );
    // ランダムパンは同じ押鍵の全レイヤーで共有し、シークやループでも位置を再現する。
    const notePan = ch.randomPan
      ? (Math.imul(v.noteId ?? v.midiPitch, 0x9e3779b1) >>> 0) / 4294967296 - 0.5
      : 0;
    v.targetPan = Math.max(
      -0.5,
      Math.min(0.5, (spec.pan ?? 0) + offsets[G.Pan] / 1000 + ch.master.pan + notePan),
    );
    v.targetPitchCents =
      tuningOffset(v.keyTuning, v.rootTuning, ch.partScale, v.rootKey, v.scaleTuning, v.keynum) +
      offsets[G.CoarseTune] * 100 +
      offsets[G.FineTune] +
      ch.master.fineTune +
      (v.rhythm ? 0 : (ch.master.coarseTune + ch.partShift) * 100);
    v.effReverbSend = Math.max(
      0,
      Math.min(1, (spec.reverbSend ?? 0) + offsets[G.ReverbEffectsSend] / 1000),
    );
    v.effChorusSend = Math.max(
      0,
      Math.min(1, (spec.chorusSend ?? 0) + offsets[G.ChorusEffectsSend] / 1000),
    );
    v.dynFilterFcCents = offsets[G.InitialFilterFc];
    v.dynFilterQDb = offsets[G.InitialFilterQ] / 10;
    v.vibToPitchCents = limitDepth((sf?.vibLfoToPitchCents ?? 0) + offsets[G.VibLfoToPitch]);
    v.modLfoToPitchCents = limitDepth((sf?.modLfoToPitchCents ?? 0) + offsets[G.ModLfoToPitch]);
    v.modLfoToFilterFcCents = limitDepth(
      (sf?.modLfoToFilterFcCents ?? 0) + offsets[G.ModLfoToFilterFc],
    );
    v.modLfoToVolumeCb = Math.max(
      -960,
      Math.min(960, (sf?.modLfoToVolumeCb ?? 0) + offsets[G.ModLfoToVolume]),
    );
    v.modEnvToPitchCents = limitDepth((sf?.modEnvToPitchCents ?? 0) + offsets[G.ModEnvToPitch]);
    v.modEnvToFilterFcCents = limitDepth(
      (sf?.modEnvToFilterFcCents ?? 0) + offsets[G.ModEnvToFilterFc],
    );
  }
}
