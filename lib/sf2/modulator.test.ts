import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeSf2 } from "./fixture";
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
  type Sf2Modulator,
  centibelsToGain,
  evaluateNoteOnModulators,
  extractDynamicModulators,
  mergeModulators,
  mapModulatorSource,
  resolveVoiceParams,
  sf2Concave,
  sf2Convex,
  velocityToGain,
  parseSf2,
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

  it("disables the legacy default velocity switch but honors explicit filter curves", () => {
    const explicit = { ...SF2_DEFAULT_NOTE_ON_MODULATORS[1], amtSrcOper: 0 };
    for (let velocity = 1; velocity <= 127; velocity++) {
      const defaults = evaluateNoteOnModulators(SF2_DEFAULT_NOTE_ON_MODULATORS, 60, velocity);
      assert.equal(defaults[Sf2Generator.InitialFilterFc] ?? 0, 0);
      const offsets = evaluateNoteOnModulators([explicit], 60, velocity);
      assert.equal(offsets[Sf2Generator.InitialFilterFc], (-2400 * (127 - velocity)) / 128 || 0);
    }
  });

  it("maps unipolar, bipolar, reverse, switch and 14-bit sources with FluidSynth endpoints", () => {
    for (const input of [0, 1, 63, 64, 65, 126, 127]) {
      assert.equal(mapModulatorSource(2, input), input / 128);
      assert.equal(mapModulatorSource(0x102, input), (127 - input) / 128);
      assert.equal(mapModulatorSource(0x28a, input), input === 127 ? 127 / 128 : input / 64 - 1);
      assert.equal(
        mapModulatorSource(0x302, input),
        input === 0 ? 127 / 128 : (127 - input) / 64 - 1,
      );
      assert.equal(mapModulatorSource(0xc02, input), input >= 64 ? 1 : 0);
      assert.equal(mapModulatorSource(0xd02, input), input >= 64 ? 0 : 1);
    }
    assert.equal(mapModulatorSource(0x20e, 8192), 0);
    assert.equal(mapModulatorSource(0x20e, 16383), 16383 / 16384);
    assert.equal(mapModulatorSource(0x20e, 0), -1);
    assert.equal(mapModulatorSource(0x502, 0), 127 / 128);
    assert.equal(mapModulatorSource(0x602, 0), -1);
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
    assert.equal(offsets[Sf2Generator.Pan], (300 * 127) / 128);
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
    const bank = parseSf2(
      makeSf2({
        samples: [
          { sampleLink: 1, sampleType: 4 },
          { sampleLink: 0, sampleType: 2 },
        ],
        instrument: [
          { generators: [[Sf2Generator.SampleID, 0]] },
          { generators: [[Sf2Generator.SampleID, 1]] },
        ],
      }),
    );
    const voices = resolveVoiceParams(bank, bank.presets[0], 60, 100);
    assert.equal(voices.length, 2);
    assert.equal(voices[0].pan, -0.5);
    assert.equal(voices[1].pan, 0.5);
    assert.equal(voices[0].dynamicModulators.length, 8);
  });
});

const mod = (overrides: Partial<Sf2Modulator>): Sf2Modulator => ({
  srcOper: 0,
  destOper: Sf2Generator.Pan,
  amount: 100,
  amtSrcOper: 0,
  transOper: 0,
  ...overrides,
});

describe("SF2 modulator records", () => {
  it("skips unsupported transforms, controller functions, source curves, and non-value destinations", () => {
    const invalid = [
      ...[0, 6, 32, 33, 38, 63, 98, 99, 100, 101, 120, 127].map((id) => mod({ srcOper: 128 | id })),
      mod({ amtSrcOper: 0x86 }),
      mod({ srcOper: 1 }),
      mod({ srcOper: 0x1002 }),
      mod({ transOper: 99 }),
      ...[0, 12, 14, 41, 43, 44, 46, 47, 53, 54, 55, 56, 57, 58, 59].map((destOper) =>
        mod({ destOper }),
      ),
    ];
    const b = parseSf2(
      makeSf2({ instrument: [{ generators: [[Sf2Generator.SampleID, 0]], modulators: invalid }] }),
    );
    assert.deepEqual(b.instruments[0].zones[0].modulators, []);
    assert.deepEqual(
      b.diagnostics,
      invalid.map((_, index) => ({ code: "IGNORED_MODULATOR", chunk: "imod", index })),
    );
    assert.deepEqual(evaluateNoteOnModulators(invalid, 60, 100), {});
    assert.deepEqual(extractDynamicModulators(invalid), []);
  });

  it("uses the last of three-field duplicates within a zone and transform-aware identity across zones", () => {
    const id = Sf2Generator.Pan;
    const original = mod({ amount: 230 });
    const absolute = mod({ amount: -100, transOper: 2 });
    const b = parseSf2(
      makeSf2({
        instrument: [
          { modulators: [original] },
          { generators: [[Sf2Generator.SampleID, 0]], modulators: [original, absolute] },
        ],
        preset: [
          { modulators: [mod({ amount: 20 })] },
          { generators: [[Sf2Generator.Instrument, 0]], modulators: [mod({ amount: -10 })] },
        ],
      }),
    );
    assert.deepEqual(b.instruments[0].zones[0].modulators, [absolute]);
    assert.equal(evaluateNoteOnModulators([absolute], 60, 100)[id], 100);
    assert.equal(resolveVoiceParams(b, b.presets[0], 60, 100)[0].pan, 0.32);
  });

  it("retains the controller assignment when a preset cancels an instrument amount", () => {
    const cc = mod({ srcOper: 0x80 | 74, destOper: Sf2Generator.InitialFilterFc });
    const b = parseSf2(
      makeSf2({
        instrument: [{ generators: [[Sf2Generator.SampleID, 0]], modulators: [cc] }],
        preset: [
          {
            generators: [[Sf2Generator.Instrument, 0]],
            modulators: [{ ...cc, amount: -cc.amount }],
          },
        ],
      }),
    );
    const [voice] = resolveVoiceParams(b, b.presets[0], 60, 64);
    assert.equal(voice.hasCc74Mod, true);
    assert.equal(voice.hasCc71Mod, false);
    assert.equal(
      voice.dynamicModulators.some((m) => m.srcOper === cc.srcOper),
      false,
    );
  });

  it("counts a negative attenuation and a zero-amount override separately", () => {
    const b = parseSf2(
      makeSf2({
        instrument: [
          {
            generators: [
              [Sf2Generator.InitialAttenuation, 500],
              [Sf2Generator.SampleID, 0],
            ],
            modulators: [
              { ...SF2_DEFAULT_NOTE_ON_MODULATORS[0], amount: 0 },
              mod({ destOper: Sf2Generator.InitialAttenuation, amount: -250 }),
            ],
          },
        ],
      }),
    );
    assert.equal(resolveVoiceParams(b, b.presets[0], 60, 20)[0].attenuationCb, -50);
  });
});
