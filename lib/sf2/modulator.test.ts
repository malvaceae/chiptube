import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SF2_DEFAULT_MODULATORS,
  SF2_DEFAULT_NOTE_ON_MODULATORS,
  SF2_MOD_FLAG_CC,
  SF2_MOD_FLAG_NEGATIVE,
  SF2_MOD_TRANSFORM_LINEAR,
  SF2_MOD_TYPE_CONCAVE,
  SF2_MOD_TYPE_LINEAR,
  Sf2GeneralController,
  Sf2Generator,
  centibelsToGain,
  evaluateNoteOnModulators,
  extractDynamicModulators,
  mergeModulators,
  resolveVoiceParams,
  sf2Concave,
  sf2Convex,
  velocityToGain,
  type Sf2Bank,
} from "./index";

describe("SF2 modulators (FluidSynth reference)", () => {
  it("computes concave and convex curves consistently with FluidSynth", () => {
    assert.equal(sf2Concave(0), 0);
    assert.equal(sf2Concave(127), 1);
    assert.equal(sf2Convex(0), 0);
    assert.equal(sf2Convex(127), 1);

    // SF2 §8.4.1: Note-On Velocity -> InitialAttenuation (960 cB concave negative)
    // リニアゲインでは (vel / 127)^2 に一致する
    for (const vel of [32, 64, 96, 127]) {
      const offsets = evaluateNoteOnModulators(SF2_DEFAULT_NOTE_ON_MODULATORS, 60, vel);
      const gainFromMod = centibelsToGain(offsets[Sf2Generator.InitialAttenuation] ?? 0);
      const expectedGain = velocityToGain(vel);
      assert.ok(
        Math.abs(gainFromMod - expectedGain) < 0.01,
        `vel=${vel}: expected ~${expectedGain}, got ${gainFromMod}`,
      );
    }
  });

  it("matches FluidSynth default_vel2filter_mod (src2 velocity switch >= 64)", () => {
    // vel=127: src1 (negative linear) = 0 -> 0 cents
    const loud = evaluateNoteOnModulators(SF2_DEFAULT_NOTE_ON_MODULATORS, 60, 127);
    assert.equal(loud[Sf2Generator.InitialFilterFc] ?? 0, 0);

    // vel=64: src2 switch=1, src1 = (127-64)/127 ≈ 0.496 -> ~ -1190 cents
    const mid = evaluateNoteOnModulators(SF2_DEFAULT_NOTE_ON_MODULATORS, 60, 64);
    assert.ok((mid[Sf2Generator.InitialFilterFc] ?? 0) < -1100);
    assert.ok((mid[Sf2Generator.InitialFilterFc] ?? 0) > -1300);

    // vel=32: src2 switch=0 (< 64) -> 0 cents (FluidSynth fluid_synth.c 準拠)
    const soft = evaluateNoteOnModulators(SF2_DEFAULT_NOTE_ON_MODULATORS, 60, 32);
    assert.equal(soft[Sf2Generator.InitialFilterFc] ?? 0, 0);
  });

  it("allows instrument modulators to override defaults and preset modulators to add", () => {
    const disableVelAtt = {
      srcOper: Sf2GeneralController.NoteOnVelocity | SF2_MOD_FLAG_NEGATIVE | SF2_MOD_TYPE_CONCAVE,
      destOper: Sf2Generator.InitialAttenuation,
      amount: 0,
      amtSrcOper: Sf2GeneralController.NoController,
      transOper: SF2_MOD_TRANSFORM_LINEAR,
    };
    const keyToPan = {
      srcOper: Sf2GeneralController.NoteOnKeyNumber | SF2_MOD_TYPE_LINEAR,
      destOper: Sf2Generator.Pan,
      amount: 200,
      amtSrcOper: Sf2GeneralController.NoController,
      transOper: SF2_MOD_TRANSFORM_LINEAR,
    };
    const presetAddKeyToPan = {
      ...keyToPan,
      amount: 100,
    };

    const merged = mergeModulators([], [disableVelAtt, keyToPan], [], [presetAddKeyToPan]);
    const offsets = evaluateNoteOnModulators(merged, 127, 40);

    // Instrument override disabled velocity attenuation
    assert.equal(offsets[Sf2Generator.InitialAttenuation] ?? 0, 0);
    // Preset added +100 to instrument's +200 -> +300 at key 127
    assert.ok(Math.abs((offsets[Sf2Generator.Pan] ?? 0) - 300) < 1e-6);
  });

  it("includes all 10 SF2 §8.4 default modulators and extracts dynamic modulators cleanly", () => {
    assert.equal(SF2_DEFAULT_MODULATORS.length, 10);

    // 既定のままなら Note-On 2 種を除いた 8 種が動的モジュレーターとして抽出される
    const defaultDynamic = extractDynamicModulators(mergeModulators([], [], [], []));
    assert.equal(defaultDynamic.length, 8);

    // CC7 -> InitialAttenuation を amount=0 で無効化し、カスタム CC20 -> InitialFilterFc を追加
    const disableCc7 = {
      srcOper: 7 | SF2_MOD_FLAG_CC | SF2_MOD_FLAG_NEGATIVE | SF2_MOD_TYPE_CONCAVE,
      destOper: Sf2Generator.InitialAttenuation,
      amount: 0,
      amtSrcOper: Sf2GeneralController.NoController,
      transOper: SF2_MOD_TRANSFORM_LINEAR,
    };
    const customCc20 = {
      srcOper: 20 | SF2_MOD_FLAG_CC | SF2_MOD_TYPE_LINEAR,
      destOper: Sf2Generator.InitialFilterFc,
      amount: -3600,
      amtSrcOper: Sf2GeneralController.NoController,
      transOper: SF2_MOD_TRANSFORM_LINEAR,
    };

    const merged = mergeModulators([], [disableCc7, customCc20], [], []);
    const dynamic = extractDynamicModulators(merged);
    assert.equal(dynamic.length, 8); // 8 - 1 (CC7 disabled) + 1 (CC20 added)
    assert.equal(
      dynamic.some(
        (m) =>
          (m.srcOper & SF2_MOD_FLAG_CC) !== 0 &&
          (m.srcOper & 0x7f) === 7 &&
          m.destOper === Sf2Generator.InitialAttenuation,
      ),
      false,
    );
    assert.equal(
      dynamic.some(
        (m) =>
          (m.srcOper & SF2_MOD_FLAG_CC) !== 0 &&
          (m.srcOper & 0x7f) === 20 &&
          m.destOper === Sf2Generator.InitialFilterFc &&
          m.amount === -3600,
      ),
      true,
    );
  });

  it("defaults stereo sample pairs (Left=4 / Right=2) to hard left/right when Pan is unset", () => {
    const fakeBank: Sf2Bank = {
      name: "StereoTest",
      sampleData: new Float32Array(256),
      samples: [
        {
          name: "PianoL",
          start: 0,
          end: 128,
          startLoop: 0,
          endLoop: 128,
          sampleRate: 44100,
          originalPitch: 60,
          pitchCorrection: 0,
          sampleLink: 1,
          sampleType: 4, // Left
        },
        {
          name: "PianoR",
          start: 128,
          end: 256,
          startLoop: 128,
          endLoop: 256,
          sampleRate: 44100,
          originalPitch: 60,
          pitchCorrection: 0,
          sampleLink: 0,
          sampleType: 2, // Right
        },
      ],
      instruments: [
        {
          name: "StereoPiano",
          globalZone: null,
          zones: [
            {
              keyRange: { lo: 0, hi: 127 },
              velRange: { lo: 0, hi: 127 },
              generators: {},
              modulators: [],
              targetIndex: 0,
            },
            {
              keyRange: { lo: 0, hi: 127 },
              velRange: { lo: 0, hi: 127 },
              generators: {},
              modulators: [],
              targetIndex: 1,
            },
          ],
        },
      ],
      presets: [
        {
          name: "StereoPiano",
          preset: 0,
          bank: 0,
          globalZone: null,
          zones: [
            {
              keyRange: { lo: 0, hi: 127 },
              velRange: { lo: 0, hi: 127 },
              generators: {},
              modulators: [],
              targetIndex: 0,
            },
          ],
        },
      ],
    };

    const voices = resolveVoiceParams(fakeBank, fakeBank.presets[0], 60, 100);
    assert.equal(voices.length, 2);
    assert.equal(voices[0].pan, -0.5);
    assert.equal(voices[1].pan, 0.5);
    assert.equal(voices[0].dynamicModulators.length, 8);
  });
});
