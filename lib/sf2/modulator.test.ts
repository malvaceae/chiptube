import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SF2_DEFAULT_NOTE_ON_MODULATORS,
  SF2_MOD_FLAG_NEGATIVE,
  SF2_MOD_TRANSFORM_LINEAR,
  SF2_MOD_TYPE_CONCAVE,
  SF2_MOD_TYPE_LINEAR,
  Sf2GeneralController,
  Sf2Generator,
  centibelsToGain,
  evaluateNoteOnModulators,
  mergeModulators,
  sf2Concave,
  sf2Convex,
  velocityToGain,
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
});
