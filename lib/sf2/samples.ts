import { readText } from "./riff";
import { Sf2ParseError, type Sf2Diagnostic, type Sf2SampleHeader } from "./types";

function checkPair(samples: Sf2SampleHeader[], index: number) {
  const s = samples[index];
  const other = samples[s.sampleLink];
  if (
    !other ||
    other.sampleType !== (s.sampleType === 2 ? 4 : 2) ||
    other.sampleLink !== index ||
    other.sampleRate !== s.sampleRate ||
    other.end - other.start !== s.end - s.start ||
    other.startLoop - other.start !== s.startLoop - s.start ||
    other.endLoop - other.start !== s.endLoop - s.start
  ) {
    throw new Sf2ParseError("INVALID_REFERENCE", "Incompatible stereo sample pair");
  }
}

export function requirePcm(data: DataView, smpl: DataView | undefined, hasRom: boolean) {
  for (let off = 0; off < data.byteLength - 46; off += 46) {
    const type = data.getUint16(off + 44, true);
    if (type & 0x8000 && !hasRom) {
      throw new Sf2ParseError("INVALID_REFERENCE", "ROM sample without irom");
    }
    if (type !== 1 && type !== 2 && type !== 4) {
      throw new Sf2ParseError("UNSUPPORTED_SAMPLE", "Expected embedded mono or stereo PCM");
    }
  }
  if (!smpl) throw new Sf2ParseError("MISSING_CHUNK", "Missing smpl chunk");
  return smpl;
}

export function readSampleHeaders(
  data: DataView,
  sampleCount: number,
  diagnostics: Sf2Diagnostic[],
): Sf2SampleHeader[] {
  const samples: Sf2SampleHeader[] = [];
  for (let off = 0; off < data.byteLength - 46; off += 46) {
    const sampleType = data.getUint16(off + 44, true);
    const start = data.getUint32(off + 20, true);
    const end = data.getUint32(off + 24, true);
    const startLoop = data.getUint32(off + 28, true);
    const endLoop = data.getUint32(off + 32, true);
    const sampleRate = data.getUint32(off + 36, true);
    const pitch = data.getUint8(off + 40);
    if (
      start >= end ||
      end > sampleCount ||
      startLoop >= sampleCount ||
      endLoop > sampleCount ||
      !sampleRate
    ) {
      throw new Sf2ParseError("INVALID_SAMPLE", "Invalid sample bounds or rate");
    }
    if (startLoop - start < 8 || endLoop - startLoop < 32 || end - endLoop < 8) {
      diagnostics.push({ code: "NONSTANDARD_LOOP", chunk: "shdr", index: samples.length });
    }
    if (pitch > 127 && pitch !== 255) {
      diagnostics.push({ code: "INVALID_PITCH", chunk: "shdr", index: samples.length });
    }
    samples.push({
      name: readText(data, off, 20),
      start,
      end,
      startLoop,
      endLoop,
      sampleRate,
      originalPitch: pitch <= 127 ? pitch : 60,
      pitchCorrection: data.getInt8(off + 41),
      sampleLink: data.getUint16(off + 42, true),
      sampleType,
    });
  }
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].sampleType !== 1) checkPair(samples, i);
  }
  return samples;
}

export function decodeSampleData(
  smpl: DataView,
  sm24: DataView | undefined,
  minor: number,
  samples: Sf2SampleHeader[],
  diagnostics: Sf2Diagnostic[],
) {
  const count = smpl.byteLength / 2;
  if (sm24 && (minor < 4 || sm24.byteLength !== count + (count & 1))) {
    diagnostics.push({ code: "IGNORED_SM24", chunk: "sm24" });
    sm24 = undefined;
  }
  const sampleData = new Float32Array(count);
  if (sm24) {
    for (let i = 0; i < count; i++) {
      sampleData[i] = (smpl.getInt16(i * 2, true) * 256 + sm24.getUint8(i)) / 8_388_608;
    }
  } else {
    for (let i = 0; i < count; i++) sampleData[i] = smpl.getInt16(i * 2, true) / 32_768;
  }

  // SF2 §6.1の46点に満たない音源も、補間を各サンプルの範囲内に限って再生する。
  for (let i = 0; i < samples.length; i++) {
    const { end } = samples[i];
    for (let j = end; j < end + 46; j++) {
      if (j >= count || sampleData[j] !== 0) {
        diagnostics.push({ code: "SHORT_GUARD", chunk: "shdr", index: i });
        break;
      }
    }
  }
  const sampleBits: 16 | 24 = sm24 ? 24 : 16;
  return { sampleBits, sampleData };
}
