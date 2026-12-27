// @ts-check
import { HeldKeys } from "./channel-mode.js";
import {
  mapModulatorSource,
  sf2Concave,
  sf2Convex,
  SF2_MOD_FLAG_BIPOLAR,
  SF2_MOD_FLAG_CC,
  SF2_MOD_TYPE_CONCAVE,
  SF2_NRPN_SCALE,
  Sf2Generator as G,
} from "./sf2-modulation.js";
import { centibelsToGain, PEAK_ATTENUATION_CB } from "./sf2-parameters.js";

const BALANCE = SF2_MOD_FLAG_CC | SF2_MOD_FLAG_BIPOLAR | SF2_MOD_TYPE_CONCAVE | 8;

export const defaultMaster = { volume: 1, balance: 0, pan: 0, fineTune: 0, coarseTune: 0 };

export function createChannelState(rhythm = false, master = defaultMaster) {
  const cc = new Uint8Array(128);
  cc[7] = 100;
  cc[8] = 64;
  cc[10] = 64;
  cc[11] = cc[43] = 127;
  cc.fill(64, 70, 80);
  cc.fill(127, 98, 102);
  return {
    cc,
    rhythm,
    master,
    retained: false,
    revision: 0,
    channelPressure: 0,
    keyPressure: new Uint8Array(128),
    sustain: false,
    timelineSustain: false,
    sostenuto: false,
    balanceLeft: 1,
    balanceRight: 1,
    portamentoFromKey: -1,
    lastNotePitch: -1,
    lastNoteId: /** @type {number | undefined} */ (undefined),
    lastNoteHeld: false,
    songKeys: new HeldKeys(),
    liveKeys: new HeldKeys(),
    mono: false,
    partShift: 0,
    partScale: /** @type {Int8Array|null} */ (null),
    tuningBank: 0,
    tuningProgram: -1,
    tuningRevision: 0,
    randomPan: false,
    pitchBend: 0,
    pitchBendRangeSemitones: 2,
    modulationDepthCents: 50,
    rpnFineTuneCents: 0,
    rpnCoarseTune: 0,
    nrpnSelected: false,
    nrpnExtended: false,
    nrpnGenerator: -1,
    generatorOffsets: /** @type {Float64Array | null} */ (null),
    timingRevision: 0,
    muted: false,
  };
}

/** @typedef {ReturnType<typeof createChannelState>} Channel */

/**
 * @param {Channel} ch
 * @param {boolean} useLsb
 * @param {number} distance
 */
export function portamentoMilliseconds(ch, useLsb, distance) {
  if (!distance) return 0;
  const msb = ch.cc[5];
  if (useLsb) return (msb << 7) + ch.cc[37];
  // FluidSynthのXG/GS曲線は3オクターブ分の時間を整数にしてから音程差で補正する。
  const x = sf2Concave(msb);
  const ms = Math.trunc(600000 * x * sf2Concave(128 * x) + 400 * sf2Convex(msb / 4));
  return Math.round((Math.min(480000, ms) * Math.abs(distance)) / 36);
}

/**
 * FluidSynthと同じくRPN1・2とNRPN52・51はそれぞれ同じ調律値を更新する。
 * @param {Channel} ch
 * @param {number} id
 * @param {number} offset
 */
function setGeneratorOffset(ch, id, offset) {
  if ((ch.generatorOffsets?.[id] ?? 0) === offset) return;
  ch.generatorOffsets ??= new Float64Array(G.OverridingRootKey + 1);
  ch.generatorOffsets[id] = offset;
  if (id >= G.DelayModLfo && id <= G.KeynumToVolEnvDecay) ch.timingRevision++;
}

/**
 * CC121は音色・音量・パン・音作りの設定を維持し、鍵ごとの圧力やペダルを戻す。
 * @param {Channel} ch
 */
export function resetChannelControllers(ch) {
  const next = createChannelState(ch.rhythm, ch.master);
  next.revision = ch.revision + 1;
  next.mono = ch.mono;
  next.partShift = ch.partShift;
  next.partScale = ch.partScale;
  next.tuningBank = ch.tuningBank;
  next.tuningProgram = ch.tuningProgram;
  next.tuningRevision = ch.tuningRevision;
  next.randomPan = ch.randomPan;
  next.songKeys = ch.songKeys;
  next.liveKeys = ch.liveKeys;
  if (!next.mono) {
    next.songKeys.keepLast();
    next.liveKeys.keepLast();
  }
  next.lastNoteHeld = ch.lastNoteHeld;
  next.lastNotePitch = ch.lastNotePitch;
  next.lastNoteId = ch.lastNoteId;
  next.muted = ch.muted;
  next.pitchBendRangeSemitones = ch.pitchBendRangeSemitones;
  next.modulationDepthCents = ch.modulationDepthCents;
  next.balanceLeft = ch.balanceLeft;
  next.balanceRight = ch.balanceRight;
  for (const id of [0, 7, 8, 10, 32, 39, 40, 42]) next.cc[id] = ch.cc[id];
  next.cc.set(ch.cc.subarray(70, 80), 70);
  next.cc.set(ch.cc.subarray(91, 96), 91);
  return next;
}

/**
 * @param {Channel} ch
 * @param {number} controller
 * @param {number} value
 */
export function setController(ch, controller, value) {
  ch.revision++;
  const { cc } = ch;
  cc[controller] = value;
  if (controller === 10) ch.randomPan = false;
  if (controller === 8) {
    // FluidSynthのCC8は指定方向の反対側だけを最大96dB減衰させ、センドには掛けない。
    const cb = mapModulatorSource(BALANCE, value) * PEAK_ATTENUATION_CB;
    ch.balanceLeft = centibelsToGain(Math.max(0, cb));
    ch.balanceRight = centibelsToGain(Math.max(0, -cb));
    return;
  }
  if (controller >= 98 && controller <= 101) {
    ch.nrpnSelected = controller < 100;
    ch.nrpnGenerator = -1;
    if (controller === 98 && cc[99] === 120) {
      // §9.6.2の100・101・102は100以上の番号の前置指定。続く下2桁だけで別の宛先を選ばない。
      if (value < 100) {
        if (!ch.nrpnExtended && Object.hasOwn(SF2_NRPN_SCALE, value)) ch.nrpnGenerator = value;
        ch.nrpnExtended = false;
      } else if (value <= 102) ch.nrpnExtended = true;
    } else ch.nrpnExtended = false;
    // 別のパラメーターで使ったデータエントリーを持ち越さない。
    cc[6] = cc[38] = 0;
    return;
  }
  if (controller !== 6 && controller !== 38) return;
  const msb = cc[6];
  const lsb = cc[38];
  if (ch.nrpnSelected) {
    const id = ch.nrpnGenerator;
    if (controller !== 6 || id < 0) return;
    // §9.6.3ではMSB受信時にだけ確定し、中央値8192を差分0とする。
    setGeneratorOffset(ch, id, (msb * 128 + lsb - 8192) * SF2_NRPN_SCALE[id]);
    return;
  }
  if (cc[101] !== 0) return;
  switch (cc[100]) {
    case 0:
      // FluidSynthのベンド感度はLSBをセント、変調深度は半音の1/128として扱う。
      ch.pitchBendRangeSemitones = msb + lsb / 100;
      break;
    case 1:
      ch.rpnFineTuneCents = ((msb * 128 + lsb - 8192) * 100) / 8192;
      setGeneratorOffset(ch, G.FineTune, ch.rpnFineTuneCents);
      break;
    case 2:
      ch.rpnCoarseTune = msb - 64;
      setGeneratorOffset(ch, G.CoarseTune, ch.rpnCoarseTune);
      break;
    case 3:
      ch.tuningProgram = ch.tuningBank * 128 + msb;
      ch.tuningRevision++;
      break;
    case 4:
      ch.tuningBank = msb;
      break;
    case 5:
      if (!ch.rhythm) ch.modulationDepthCents = msb * 100 + (lsb * 100) / 128;
      break;
  }
}
