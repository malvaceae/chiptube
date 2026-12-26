import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeSf2, mod } from "./fixture";
import {
  Sf2Generator as G,
  type Sf2Modulator,
  type Sf2Diagnostic,
  evaluateNoteOnModulators,
  extractDynamicModulators,
  parseSf2,
  resolveVoiceParams,
  sf2Concave,
  sf2Convex,
} from "./index";
import { readModulators } from "./modulator";

const link = 127;
const to = (index: number) => 0x8000 | index;

function bankWith(modulators: Sf2Modulator[]) {
  return parseSf2(
    makeSf2({
      instrument: [{ generators: [[G.SampleID, 0]], modulators }],
    }),
  );
}

function panAt(modulators: Sf2Modulator[], velocity = 64) {
  const b = bankWith(modulators);
  assert.deepEqual(b.diagnostics, []);
  const mods = b.instruments[0].zones[0].modulators;
  assert.equal(extractDynamicModulators(mods).length, 0);
  return evaluateNoteOnModulators(mods, 32, velocity)[G.Pan];
}

describe("SoundFont linked modulators", () => {
  it("sums contributions before shaping the input regardless of record order", () => {
    // §9.5.4の合流。入力は速度64で50、鍵32で75、合計は範囲0 ~ 400の31.25%。
    for (const index of [0, 1, 2]) {
      const mods = [mod(2, to(index), 100), mod(3, to(index), 300)];
      mods.splice(index, 0, mod(0x200 | link, G.Pan, 400));
      assert.equal(panAt(mods), -150);
    }
  });

  it("uses each branch's own range in a multi-level tree with secondary sources", () => {
    // (0.5 × 0.25) と (1 − 0.25) を重み1:3で合算し、最後に速度を掛ける。
    assert.equal(
      panAt([
        mod(link, to(2), 100, 3),
        mod(3, to(4), 50),
        mod(link, G.Pan, 320, 2),
        mod(2, to(0), 400),
        mod(0x100 | link, to(2), 300),
      ]),
      95,
    );
  });

  it("normalizes negative, bipolar and absolute outputs and honors the link curve", () => {
    const value = (src: number, amount: number, trans = 0, flags = 0, secondary = 0) =>
      panAt([mod(src, to(1), amount, secondary, trans), mod(flags | link, G.Pan, 400)]);
    assert.equal(value(3, -100), 300);
    assert.equal(value(0x203, 100), 100);
    assert.equal(value(0x203, -100), 300);
    assert.equal(value(2, 100, 0, 0, 0x203), 150);
    assert.equal(value(0x203, -32768, 2), 200);
    assert.equal(value(3, -100, 2), 100);
    assert.equal(value(3, 100, 0, 0x400), 400 * sf2Concave(32));
    assert.equal(value(3, 100, 0, 0x800), 400 * sf2Convex(32));
    assert.equal(value(3, 100, 0, 0xc00), 0);
    assert.equal(value(2, 100, 0, 0xc00), 400);
    assert.equal(value(3, 0, 0, 0x300), 0);
    assert.equal(value(0, 200), 400);
  });

  it("does not widen input ranges for silent branches or polarity flags on constant sources", () => {
    const zero = [mod(2, to(1), 0), mod(link, to(2), -100), mod(link, G.Pan, 400)];
    assert.equal(panAt(zero), 0);
    assert.equal(panAt([...zero, mod(3, to(2), 100)]), 100);
    assert.equal(panAt([mod(3, to(1), 100, 0x200), mod(link, G.Pan, 400)]), 100);
    assert.equal(panAt([mod(0x200, to(1), 100, 3), mod(link, G.Pan, 400)]), 100);
  });

  it("indexes the original zone before omitting invalid and duplicate definitions", () => {
    const b = bankWith([
      mod(2, to(3), 100),
      mod(1, G.Pan, 200),
      mod(2, to(3), 300),
      mod(link, G.Pan, 400),
      mod(3, to(3), 100),
    ]);
    assert.deepEqual(b.diagnostics, [{ code: "IGNORED_MODULATOR", chunk: "imod", index: 1 }]);
    const [voice] = resolveVoiceParams(b, b.presets[0], 32, 64);
    assert.equal(voice.pan, 0.175);
  });

  it("keeps zone-relative references and adds independent instrument and preset chains", () => {
    const route = (src: number, amount: number) => [mod(link, G.Pan, amount), mod(src, to(0), 200)];
    const b = parseSf2(
      makeSf2({
        instrument: [
          { modulators: route(0, 400) },
          { generators: [[G.SampleID, 0]], modulators: route(2, 200) },
        ],
        preset: [
          { modulators: route(0, -300) },
          { generators: [[G.Instrument, 0]], modulators: route(3, -100) },
        ],
      }),
    );
    assert.deepEqual(b.diagnostics, []);
    assert.equal(resolveVoiceParams(b, b.presets[0], 32, 64)[0].pan, 0.075);
  });

  it("applies the transform within each independent preset and instrument chain", () => {
    const branch = (amount: number) => [mod(3, to(1), 100), mod(link, G.Pan, amount, 0, 2)];
    const b = parseSf2(
      makeSf2({
        instrument: [{ generators: [[G.SampleID, 0]], modulators: branch(400) }],
        preset: [{ generators: [[G.Instrument, 0]], modulators: branch(-400) }],
      }),
    );
    assert.deepEqual(b.diagnostics, []);
    assert.equal(resolveVoiceParams(b, b.presets[0], 32, 64)[0].pan, 0.2);
  });

  it("ignores cycles, missing inputs, illegal amount sources and out-of-zone targets", () => {
    const b = bankWith([
      mod(link, to(1), 10),
      mod(link, to(0), 20),
      mod(2, to(1), 30),
      mod(link, to(3), 40),
      mod(link, G.FineTune, 50),
      mod(2, G.FineTune, 60, link | 0x100),
      mod(3, to(11), 70),
      mod(2, to(8), 80),
      mod(3, G.Pan, 100),
      mod(2, to(10), 90),
      mod(link, G.Pan, 200),
    ]);
    assert.deepEqual(
      b.diagnostics,
      Array.from({ length: 8 }, (_, index) => ({ code: "INVALID_LINK", chunk: "imod", index })),
    );
    assert.equal(resolveVoiceParams(b, b.presets[0], 32, 64)[0].pan, 0.125);
    const raw = [mod(link, G.Pan, 20), mod(0, to(0), 20)];
    assert.deepEqual(evaluateNoteOnModulators(raw, 60, 64), {});
    assert.deepEqual(extractDynamicModulators(raw), []);
  });

  it("keeps valid siblings when an input lacks its own source", () => {
    const b = bankWith([mod(link, to(2), 300), mod(2, to(2), 100), mod(link, G.Pan, 200)]);
    assert.deepEqual(b.diagnostics, [{ code: "INVALID_LINK", chunk: "imod", index: 0 }]);
    assert.equal(resolveVoiceParams(b, b.presets[0], 60, 64)[0].pan, 0.1);
  });

  it("rejects a cross-zone reference even if the next preset zone starts at that record", () => {
    const b = parseSf2(
      makeSf2({
        preset: [
          { generators: [[G.Instrument, 0]], modulators: [mod(2, to(1), 100)] },
          { generators: [[G.Instrument, 0]], modulators: [mod(link, G.Pan, 200)] },
        ],
      }),
    );
    assert.deepEqual(b.diagnostics, [
      { code: "INVALID_LINK", chunk: "pmod", index: 0 },
      { code: "INVALID_LINK", chunk: "pmod", index: 1 },
    ]);
    assert.deepEqual(
      resolveVoiceParams(b, b.presets[0], 32, 64).map((v) => v.pan),
      [0, 0],
    );
  });

  it("can load, transfer and evaluate the full 15-bit chain without recursion", () => {
    const length = 32768;
    const data = new DataView(new ArrayBuffer(length * 10));
    for (let i = 0; i < length; i++) {
      data.setUint16(i * 10, i ? link : 2, true);
      data.setUint16(i * 10 + 2, i + 1 === length ? G.Pan : to(i + 1), true);
      data.setInt16(i * 10 + 4, 200, true);
    }
    const diagnostics: Sf2Diagnostic[] = [];
    const mods = readModulators(data, 0, length, "pmod", diagnostics);
    assert.equal(diagnostics.length, 0);
    assert.equal(mods.length, 1);
    assert.equal(evaluateNoteOnModulators(structuredClone(mods), 32, 64)[G.Pan], 100);
  });
});
