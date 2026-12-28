import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { ascii, makeSf2, word } from "./fixture";
import {
  Sf2Generator as G,
  Sf2ParseError,
  findPreset,
  parseSf2,
  resolveVoiceParams,
  resolveVoiceTiming,
} from "./index";

function editedBank(edit: (chunks: Record<string, number[]>) => void) {
  return makeSf2({ edit });
}

function rejects(bytes: Uint8Array, code: Sf2ParseError["code"], id?: string) {
  assert.throws(
    () => parseSf2(bytes),
    (err: unknown) =>
      err instanceof Sf2ParseError &&
      err.code === code &&
      (!id || code !== "MISSING_CHUNK" || err.message.includes(id)),
    id,
  );
}

describe("SF2 parser and zone resolver", () => {
  it("parses synthetic SF2 and applies instrument override + preset additive rules", () => {
    const sf2 = parseSf2(
      makeSf2({
        preset: [
          {
            generators: [
              [G.CoarseTune, 2],
              [G.ExclusiveClass, 9],
            ],
          },
          {
            generators: [
              [G.KeyRange, 48 | (72 << 8)],
              [G.FineTune, 15],
              [G.Instrument, 0],
            ],
          },
        ],
        instrument: [
          {
            generators: [
              [G.CoarseTune, 1],
              [G.DecayVolEnv, 0],
            ],
          },
          {
            generators: [
              [G.KeyRange, 60 | (72 << 8)],
              [G.SampleModes, 1],
              [G.FineTune, 10],
              [G.ExclusiveClass, 3],
              [G.SampleID, 0],
            ],
          },
        ],
      }),
    );
    assert.equal(sf2.name, "Test Bank");
    assert.equal(sf2.presets.length, 1);
    assert.equal(sf2.instruments.length, 1);
    assert.equal(sf2.samples.length, 1);
    assert.equal(sf2.sampleData.length, 110);

    const preset = findPreset(sf2, 0, 0);
    assert.ok(preset);

    assert.equal(resolveVoiceParams(sf2, preset, 55, 100).length, 0);

    const voices = resolveVoiceParams(sf2, preset, 64, 100);
    assert.equal(voices.length, 1);

    const v = voices[0];
    assert.equal(v.coarseTune, 3);
    assert.deepEqual([v.fineTuneCents, v.pitchCorrection], [25, 5]);
    assert.equal(v.exclusiveClass, 3);
    assert.equal(v.sampleMode, "loop-continuous");
    assert.equal(v.loopStart, 16);
    assert.equal(v.loopEnd, 48);
    assert.ok(Math.abs(resolveVoiceTiming(v).volEnvDecay - 1.0) < 1e-9);
  });

  it("rejects non-RIFF or incomplete SF2 files", () => {
    rejects(new TextEncoder().encode("NOT_A_SOUNDFONT_FILE"), "INVALID_RIFF");
    const bank = makeSf2();
    for (const id of ["INFO", "sdta", "pdta"]) {
      const start = bank.indexOf(id) - 8;
      const next = start + 8 + bank.readUInt32LE(start + 4);
      const bytes = Buffer.concat([bank.subarray(0, start), bank.subarray(next)]);
      bytes.writeUInt32LE(bytes.length - 8, 4);
      rejects(bytes, "MISSING_CHUNK", id);
    }
  });

  it("parses bundled public-domain SoundFonts (0000.sf2 piano and 8000.sf2 drums)", () => {
    const pianoBytes = readFileSync(resolve(process.cwd(), "public/soundfonts/0000.sf2"));
    const piano = parseSf2(pianoBytes);
    const pianoPreset = findPreset(piano, 0, 0);
    assert.ok(pianoPreset);
    assert.ok(piano.sampleData.length > 0);
    const pianoVoices = resolveVoiceParams(piano, pianoPreset, 60, 100);
    assert.ok(pianoVoices.length >= 1);

    const drumBytes = readFileSync(resolve(process.cwd(), "public/soundfonts/8000.sf2"));
    const drum = parseSf2(drumBytes);
    const drumPreset = findPreset(drum, 128, 0);
    assert.ok(drumPreset);
    const kickVoices = resolveVoiceParams(drum, drumPreset, 36, 100);
    const hihatVoices = resolveVoiceParams(drum, drumPreset, 42, 100);
    assert.ok(kickVoices.length >= 1);
    assert.ok(hihatVoices.length >= 1);
  });
});

describe("SF2 structure", () => {
  it("validates the entire bundled bank set and reports missing guard points", () => {
    let count = 0;
    for (let i = 0; i <= 128; i++) {
      const file = i === 128 ? "8000" : i.toString(16).padStart(4, "0");
      const b = parseSf2(readFileSync(resolve(process.cwd(), "public/soundfonts", file + ".sf2")));
      assert.equal(b.sampleBits, 16);
      assert.equal(b.presets.length, 1);
      assert.equal(b.presets[0].bank, i === 128 ? 128 : 0);
      assert.equal(b.presets[0].preset, i === 128 ? 0 : i);
      assert.deepEqual(
        b.diagnostics,
        b.samples.map((_, index) => ({ code: "SHORT_GUARD", chunk: "shdr", index })),
        file,
      );
      count += b.samples.length;
    }
    assert.equal(count, 468);
  });

  it("checks declared RIFF and LIST sizes, ordering, uniqueness, and padding", () => {
    const valid = editedBank((c) => {
      c.Xtra = [1, 2, 3];
    });
    const sub = Buffer.concat([Buffer.from([42]), valid]).subarray(1);
    assert.equal(parseSf2(sub).name, "Test Bank");
    for (const size of [valid.length - 64, valid.length - 7, 0xffff_ffff]) {
      const copy = Buffer.from(valid);
      copy.writeUInt32LE(size, 4);
      rejects(copy, size < valid.length - 8 ? "INVALID_RIFF" : "UNEXPECTED_EOF");
    }
    for (const length of [0, 11]) rejects(valid.subarray(0, length), "INVALID_RIFF");
    for (const length of [12, valid.length - 1])
      rejects(valid.subarray(0, length), "UNEXPECTED_EOF");
    // 外枠の長さを合わせ、LISTヘッダーと本体の途中で切れた場合を検査する。
    for (const length of [12 + 7, valid.length - 1]) {
      const truncated = Buffer.from(valid.subarray(0, length));
      truncated.writeUInt32LE(length - 8, 4);
      rejects(truncated, "UNEXPECTED_EOF");
    }
    for (const mutate of [
      (b: Buffer) => b.writeUInt32LE(3, 16),
      (b: Buffer) => b.writeUInt32LE(b.readUInt32LE(16) - 1, 16),
      (b: Buffer) => b.write("ifil", b.indexOf("Xtra")),
      (b: Buffer) => b.write("pmod", b.indexOf("pbag")),
      (b: Buffer) => b.write("Xtra", b.indexOf("pbag")),
      (b: Buffer) => {
        b.write("pgen", b.indexOf("pbag"));
        b.write("pbag", b.lastIndexOf("pgen"));
      },
    ]) {
      const copy = Buffer.from(valid);
      mutate(copy);
      assert.throws(() => parseSf2(copy), Sf2ParseError);
    }
  });

  it("requires ifil, PCM and all nine complete tables including terminals", () => {
    for (const id of [
      "ifil",
      "smpl",
      "phdr",
      "pbag",
      "pmod",
      "pgen",
      "inst",
      "ibag",
      "imod",
      "igen",
      "shdr",
    ]) {
      const missing = editedBank((c) => {
        delete c[id];
      });
      rejects(missing, "MISSING_CHUNK", id);
      rejects(
        editedBank((c) => c[id].push(0)),
        "MALFORMED_CHUNK",
        id,
      );
      rejects(
        editedBank((c) => c[id].splice(0)),
        "MALFORMED_CHUNK",
        id,
      );
    }
    const unsupported = editedBank((c) => {
      c.ifil[0] = 3;
    });
    rejects(unsupported, "UNSUPPORTED_VERSION");
    const bank = parseSf2(
      editedBank((c) => {
        delete c.INAM;
        delete c.isng;
      }),
    );
    assert.equal(bank.name, "");
    assert.equal(bank.diagnostics.length, 2);
  });

  it("rejects unaddressable targets and inconsistent header, generator or modulator indices", () => {
    for (const [id, offset] of [
      ["phdr", 24],
      ["phdr", 62],
      ["inst", 20],
      ["inst", 42],
      ["pbag", 0],
      ["pbag", 2],
      ["pbag", 4],
      ["pbag", 6],
      ["ibag", 0],
      ["ibag", 2],
      ["ibag", 4],
      ["ibag", 6],
      ["pgen", 2],
      ["igen", 2],
    ] as const) {
      const b = editedBank((c) => {
        c[id][offset] = 2;
      });
      assert.throws(() => parseSf2(b), Sf2ParseError, id + " " + offset);
    }
    for (const offset of [4, 6]) {
      const b = makeSf2({
        instrument: [{}, {}, { generators: [[G.SampleID, 0]] }],
        edit: (c) => {
          c.ibag[offset] = 1;
        },
      });
      assert.throws(() => parseSf2(b), Sf2ParseError);
    }
    assert.throws(() => parseSf2(editedBank((c) => c.igen.splice(-4))), Sf2ParseError);
  });

  it("decodes signed 24-bit PCM only with version and exact padded length", () => {
    const pcm = [-32768, -1, 0, 32767, ...Array(107).fill(0)];
    const lowBytes = [0, 255, 128, 255, ...Array(108).fill(0)];
    const good = parseSf2(makeSf2({ pcm, lowBytes }));
    assert.deepEqual(Array.from(good.sampleData.subarray(0, 4)), [
      -1,
      -1 / 8388608,
      128 / 8388608,
      1 - 1 / 8388608,
    ]);
    assert.equal(good.sampleData.length, 111);
    assert.equal(good.sampleBits, 24);
    for (const options of [
      { minor: 1, lowBytes },
      { lowBytes: lowBytes.slice(1) },
      { lowBytes: [...lowBytes, 0, 0] },
    ]) {
      const bank = parseSf2(makeSf2({ pcm, ...options }));
      assert.equal(bank.sampleBits, 16);
      assert.equal(bank.sampleData[1], -1 / 32768);
      assert.ok(bank.diagnostics.some((d) => d.code === "IGNORED_SM24"));
    }
  });

  it("checks sample bounds, type and reciprocal stereo links before decoding PCM", () => {
    rejects(makeSf2({ samples: [{ startLoop: 110 }] }), "INVALID_SAMPLE");
    for (const s of [
      { start: 64 },
      { end: 111 },
      { endLoop: 500 },
      { sampleType: 0 },
      { sampleType: 8 },
      { sampleType: 2, sampleLink: 1 },
    ]) {
      assert.throws(() => parseSf2(makeSf2({ samples: [s] })), Sf2ParseError);
    }
    const left = { sampleType: 4, sampleLink: 1 };
    const right = { sampleType: 2, sampleLink: 0 };
    for (const s of [
      { sampleLink: 1 },
      { sampleType: 4 },
      { start: 174 },
      { end: 221 },
      { startLoop: 220 },
    ]) {
      assert.throws(
        () => parseSf2(makeSf2({ samples: [left, { ...right, ...s }] })),
        Sf2ParseError,
      );
    }
    const pair = parseSf2(
      makeSf2({
        samples: [left, right],
        instrument: [{ generators: [[G.SampleID, 0]] }, { generators: [[G.SampleID, 1]] }],
      }),
    );
    assert.equal(pair.samples.length, 2);
    assert.deepEqual(pair.diagnostics, []);
    assert.equal(
      parseSf2(makeSf2({ samples: [left, right] })).diagnostics[0].code,
      "UNPAIRED_ZONE",
    );
    const recovered = parseSf2(makeSf2({ samples: [{ originalPitch: 255 }] }));
    assert.equal(recovered.samples[0].originalPitch, 60);
    assert.deepEqual(recovered.diagnostics, []);
  });

  it("reports an illegal zero sample rate and preserves other playable rates", () => {
    const bank = parseSf2(makeSf2({ samples: [{ sampleRate: 0 }, { sampleRate: 96000 }] }));
    assert.deepEqual(
      bank.samples.map((s) => s.sampleRate),
      [400, 96000],
    );
    assert.deepEqual(bank.diagnostics, [{ code: "INVALID_SAMPLE_RATE", chunk: "shdr", index: 0 }]);
  });

  it("allows independent stereo ends and loop markers corrected by the instrument", () => {
    for (const loop of [0, 1]) {
      const b = parseSf2(
        makeSf2({
          samples: [
            { sampleType: 4, sampleLink: 1 },
            { sampleType: 2, sampleLink: 0, startLoop: 128, endLoop: 160, end: 176 },
          ],
          instrument: [
            {
              generators: [
                [G.Pan, -500],
                [G.SampleModes, loop],
                [G.SampleID, 0],
              ],
            },
            {
              generators: [
                [G.StartLoopAddrsOffset, -2],
                [G.EndLoopAddrsOffset, -2],
                [G.Pan, 500],
                [G.SampleModes, loop],
                [G.SampleID, 1],
              ],
            },
          ],
        }),
      );
      const [left, right] = resolveVoiceParams(b, b.presets[0], 60, 100);
      assert.equal(left.stereoLeft, true);
      assert.deepEqual([left.pan, right.pan], [-0.5, 0.5]);
      for (const voice of [left, right]) {
        assert.deepEqual([voice.loopStart - voice.start, voice.loopEnd - voice.start], [16, 48]);
        assert.equal(voice.sampleMode, loop ? "loop-continuous" : "no-loop");
      }
    }
  });

  it("distinguishes unsupported ROM audio from broken references with or without PCM", () => {
    for (const withPcm of [true, false]) {
      for (const withRom of [true, false]) {
        const data = makeSf2({
          samples: [{ sampleType: 0x8001 }],
          edit: (c) => {
            if (withRom) {
              c.irom = ascii("ROM", 4);
              c.iver = [1, 0, 0, 0];
            }
            if (!withPcm) delete c.smpl;
          },
        });
        rejects(data, withRom ? "UNSUPPORTED_SAMPLE" : "INVALID_REFERENCE");
      }
    }
  });

  it("keeps recoverable metadata and sample diagnostics separate from structural failures", () => {
    for (const bad of [
      [65, 0, 66, 0],
      [65, 65, 0],
      [65, 65],
    ]) {
      const b = parseSf2(
        editedBank((c) => {
          c.INAM = bad;
        }),
      );
      assert.equal(b.name, "");
      assert.deepEqual(b.diagnostics, [{ code: "INVALID_INFO", chunk: "INAM" }]);
    }
    const b = parseSf2(
      makeSf2({ samples: [{ sampleLink: 500, originalPitch: 254, startLoop: 0 }] }),
    );
    assert.equal(b.samples[0].originalPitch, 60);
    assert.deepEqual(
      b.diagnostics.map((d) => d.code),
      ["NONSTANDARD_LOOP", "INVALID_PITCH"],
    );
  });

  it("keeps source indices but skips empty and unplayable presets during selection", () => {
    const b = parseSf2(editedBank((c) => c.phdr.unshift(...c.phdr.slice(0, 38))));
    assert.equal(b.diagnostics[0].code, "EMPTY_HEADER");
    assert.equal(findPreset(b, 0, 0), b.presets[1]);
    assert.equal(findPreset(b, 1, 0), null);
    const bad = parseSf2(
      editedBank((c) => {
        c.phdr[20] = 145;
        c.phdr[22] = 180;
      }),
    );
    assert.equal(bad.diagnostics[0].code, "INVALID_PRESET");
    assert.equal(findPreset(bad, 0, 0), null);
    assert.equal(findPreset(bad, 180, 145), null);
    assert.deepEqual(resolveVoiceParams(bad, bad.presets[0], 60, 100), []);
  });

  it("ignores out-of-order ranges, operations after the target, and targetless local zones", () => {
    const bank = parseSf2(
      makeSf2({
        instrument: [
          {
            generators: [
              [G.FineTune, 1],
              [G.FineTune, 2],
              [G.KeyRange, 0],
              [G.VelRange, 0],
              [G.SampleID, 0],
              [G.FineTune, 12],
              [G.SampleID, 99],
            ],
          },
          { generators: [[G.Pan, 10]] },
        ],
        edit: (c) => {
          c.igen.splice(-4, 2, ...word(13));
        },
      }),
    );
    const zones = bank.instruments[0].zones;
    assert.equal(zones.length, 1);
    assert.equal(zones[0].generators[G.FineTune], 2);
    assert.equal(resolveVoiceParams(bank, bank.presets[0], 60, 100).length, 1);
    assert.ok(bank.diagnostics.length > 0);
  });
});
