import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { Sf2Generator, Sf2ParseError, findPreset, parseSf2, resolveVoiceParams } from "./index";

function asciiBytes(text: string, fixedLength?: number): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    bytes.push(text.charCodeAt(i) & 0x7f);
  }
  if (fixedLength !== undefined) {
    while (bytes.length < fixedLength) bytes.push(0);
    return bytes.slice(0, fixedLength);
  }
  return bytes;
}

function u16le(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff];
}

function i16le(v: number): number[] {
  return u16le(v & 0xffff);
}

function u32le(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

function riffChunk(id: string, body: number[]): number[] {
  const pad = body.length & 1 ? [0] : [];
  return [...asciiBytes(id, 4), ...u32le(body.length), ...body, ...pad];
}

function listChunk(type: string, children: number[][]): number[] {
  const body = [...asciiBytes(type, 4), ...children.flat()];
  return riffChunk("LIST", body);
}

function buildSyntheticSf2(): Uint8Array {
  // 16 samples of simple sine-like PCM16
  const pcm: number[] = [];
  for (let i = 0; i < 16; i++) {
    const sample = Math.round(Math.sin((i / 16) * Math.PI * 2) * 16384);
    pcm.push(...i16le(sample));
  }

  const info = listChunk("INFO", [riffChunk("INAM", [...asciiBytes("Test Bank"), 0])]);
  const sdta = listChunk("sdta", [riffChunk("smpl", pcm)]);

  // Preset: 1 preset ("Synth") with global zone (coarseTune +2, ignored exclusiveClass=9) + local zone (key 48..72 -> inst 0, fineTune +15)
  const phdr = riffChunk("phdr", [
    ...asciiBytes("Synth", 20),
    ...u16le(0),
    ...u16le(0),
    ...u16le(0),
    ...u32le(0),
    ...u32le(0),
    ...u32le(0),
    ...asciiBytes("EOP", 20),
    ...u16le(0),
    ...u16le(0),
    ...u16le(2),
    ...u32le(0),
    ...u32le(0),
    ...u32le(0),
  ]);

  // pbag: bag 0 -> gen 0..2 (global), bag 1 -> gen 2..5 (local), sentinel bag 2 -> gen 5
  const pbag = riffChunk("pbag", [
    ...u16le(0),
    ...u16le(0),
    ...u16le(2),
    ...u16le(0),
    ...u16le(5),
    ...u16le(0),
  ]);

  const pgen = riffChunk("pgen", [
    // Global zone: coarseTune +2, exclusiveClass 9 (must be ignored at preset level!)
    ...u16le(Sf2Generator.CoarseTune),
    ...i16le(2),
    ...u16le(Sf2Generator.ExclusiveClass),
    ...i16le(9),
    // Local zone: keyRange 48..72, fineTune +15, instrument 0
    ...u16le(Sf2Generator.KeyRange),
    48,
    72,
    ...u16le(Sf2Generator.FineTune),
    ...i16le(15),
    ...u16le(Sf2Generator.Instrument),
    ...u16le(0),
  ]);

  // Instrument: "Wave" with global zone (coarseTune +1, decayVolEnv 0 = 1s) + local zone (keyRange 60..72, sampleModes=1, fineTune +10, exclusiveClass=3, sampleID=0)
  const inst = riffChunk("inst", [
    ...asciiBytes("Wave", 20),
    ...u16le(0),
    ...asciiBytes("EOI", 20),
    ...u16le(2),
  ]);

  const ibag = riffChunk("ibag", [
    ...u16le(0),
    ...u16le(0),
    ...u16le(2),
    ...u16le(0),
    ...u16le(7),
    ...u16le(0),
  ]);

  const igen = riffChunk("igen", [
    // Global zone
    ...u16le(Sf2Generator.CoarseTune),
    ...i16le(1),
    ...u16le(Sf2Generator.DecayVolEnv),
    ...i16le(0),
    // Local zone
    ...u16le(Sf2Generator.KeyRange),
    60,
    72,
    ...u16le(Sf2Generator.SampleModes),
    ...i16le(1),
    ...u16le(Sf2Generator.FineTune),
    ...i16le(10),
    ...u16le(Sf2Generator.ExclusiveClass),
    ...i16le(3),
    ...u16le(Sf2Generator.SampleID),
    ...u16le(0),
  ]);

  const shdr = riffChunk("shdr", [
    ...asciiBytes("Sine16", 20),
    ...u32le(0),
    ...u32le(16),
    ...u32le(2),
    ...u32le(14),
    ...u32le(44100),
    60, // originalPitch
    5, // pitchCorrection (+5 cents)
    ...u16le(0),
    ...u16le(1), // monoSample
    ...asciiBytes("EOS", 20),
    ...u32le(0),
    ...u32le(0),
    ...u32le(0),
    ...u32le(0),
    ...u32le(0),
    0,
    0,
    ...u16le(0),
    ...u16le(0),
  ]);

  const pdta = listChunk("pdta", [phdr, pbag, pgen, inst, ibag, igen, shdr]);
  const sfbk = [...asciiBytes("sfbk", 4), ...info, ...sdta, ...pdta];
  return Uint8Array.from(riffChunk("RIFF", sfbk));
}

describe("SF2 parser and zone resolver", () => {
  it("parses synthetic SF2 and applies instrument override + preset additive rules", () => {
    const sf2 = parseSf2(buildSyntheticSf2());
    assert.equal(sf2.name, "Test Bank");
    assert.equal(sf2.presets.length, 1);
    assert.equal(sf2.instruments.length, 1);
    assert.equal(sf2.samples.length, 1);
    assert.equal(sf2.sampleData.length, 16);

    const preset = findPreset(sf2, 0, 0);
    assert.ok(preset);

    // Out-of-range key (55 is inside preset 48..72 but outside instrument 60..72)
    assert.equal(resolveVoiceParams(sf2, preset, 55, 100).length, 0);

    // In-range key 64
    const voices = resolveVoiceParams(sf2, preset, 64, 100);
    assert.equal(voices.length, 1);

    const v = voices[0];
    // coarseTune: instrument global (+1) + preset global (+2) = +3
    assert.equal(v.coarseTune, 3);
    // fineTuneCents: instrument local (+10) + preset local (+15) + sample pitchCorrection (+5) = +30
    assert.equal(v.fineTuneCents, 30);
    // exclusiveClass: instrument local (3); preset level (9) MUST be ignored per SF2 §9.4
    assert.equal(v.exclusiveClass, 3);
    assert.equal(v.sampleMode, "loop-continuous");
    assert.equal(v.loopStart, 2);
    assert.equal(v.loopEnd, 14);
    assert.ok(Math.abs(v.volEnvDecay - 1.0) < 1e-9);
  });

  it("rejects non-RIFF or incomplete SF2 files", () => {
    assert.throws(
      () => parseSf2(new TextEncoder().encode("NOT_A_SOUNDFONT_FILE")),
      (err: unknown) => err instanceof Sf2ParseError && err.code === "INVALID_RIFF",
    );

    const missingPdta = Uint8Array.from(
      riffChunk("RIFF", [
        ...asciiBytes("sfbk", 4),
        ...listChunk("sdta", [riffChunk("smpl", [0, 0, 0, 0])]),
      ]),
    );
    assert.throws(
      () => parseSf2(missingPdta),
      (err: unknown) => err instanceof Sf2ParseError && err.code === "MISSING_CHUNK",
    );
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
    // Closed Hi-Hat (MIDI 42) and Kick (MIDI 36) should resolve
    const kickVoices = resolveVoiceParams(drum, drumPreset, 36, 100);
    const hihatVoices = resolveVoiceParams(drum, drumPreset, 42, 100);
    assert.ok(kickVoices.length >= 1);
    assert.ok(hihatVoices.length >= 1);
  });
});
