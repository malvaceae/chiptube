// @ts-check

export function createChannelState() {
  const cc = new Uint8Array(128);
  cc[7] = 100;
  cc[8] = 64;
  cc[10] = 64;
  cc[11] = cc[43] = 127;
  cc.fill(64, 70, 80);
  cc.fill(127, 98, 102);
  return {
    cc,
    revision: 0,
    channelPressure: 0,
    keyPressure: new Uint8Array(128),
    sustain: false,
    sostenuto: false,
    softPedal: false,
    portamentoOn: false,
    portamentoFromKey: -1,
    lastNotePitch: -1,
    pitchBend: 0,
    pitchBendRangeSemitones: 2,
    modulationDepthCents: 50,
    fineTuneCents: 0,
    coarseTune: 0,
    nrpnSelected: false,
    muted: false,
  };
}

/** @typedef {ReturnType<typeof createChannelState>} Channel */

/**
 * CC121は音色・音量・パン・音作りの設定を維持し、鍵ごとの圧力やペダルを戻す。
 * @param {Channel} ch
 */
export function resetChannelControllers(ch) {
  const next = createChannelState();
  next.muted = ch.muted;
  next.pitchBendRangeSemitones = ch.pitchBendRangeSemitones;
  next.modulationDepthCents = ch.modulationDepthCents;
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
  if (controller >= 98 && controller <= 101) {
    ch.nrpnSelected = controller < 100;
    // 別のパラメーターで使ったデータエントリーを持ち越さない。
    cc[6] = cc[38] = 0;
    return;
  }
  if ((controller !== 6 && controller !== 38) || ch.nrpnSelected || cc[101] !== 0) return;
  const msb = cc[6];
  const lsb = cc[38];
  switch (cc[100]) {
    case 0:
      // FluidSynthのベンド感度はLSBをセント、変調深度は半音の1/128として扱う。
      ch.pitchBendRangeSemitones = msb + lsb / 100;
      break;
    case 1:
      ch.fineTuneCents = ((msb * 128 + lsb - 8192) * 100) / 8192;
      break;
    case 2:
      ch.coarseTune = msb - 64;
      break;
    case 5:
      ch.modulationDepthCents = msb * 100 + (lsb * 100) / 128;
      break;
  }
}
