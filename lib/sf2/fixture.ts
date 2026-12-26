import { Sf2Generator as G, type Sf2Modulator, type Sf2SampleHeader } from "./types";

export function mod(
  srcOper: number,
  destOper: number,
  amount: number,
  amtSrcOper = 0,
  transOper = 0,
): Sf2Modulator {
  return { srcOper, destOper, amount, amtSrcOper, transOper };
}

export function ascii(text: string, length = text.length): number[] {
  return [...Buffer.from(text.padEnd(length, "\0").slice(0, length), "ascii")];
}

export function word(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff];
}

export function dword(value: number): number[] {
  return [...word(value), ...word(value >>> 16)];
}

export function chunk(id: string, body: number[]): number[] {
  return [...ascii(id), ...dword(body.length), ...body, ...(body.length % 2 ? [0] : [])];
}

export interface TestZone {
  generators?: [number, number][];
  modulators?: Sf2Modulator[];
}

function zoneTables(zones: TestZone[]) {
  const bags: number[] = [];
  const generators: number[] = [];
  const modulators: number[] = [];
  for (const zone of [...zones, {}]) {
    bags.push(...word(generators.length / 4), ...word(modulators.length / 10));
    for (const [id, value] of zone.generators ?? []) generators.push(...word(id), ...word(value));
    for (const m of zone.modulators ?? []) {
      modulators.push(
        ...[m.srcOper, m.destOper, m.amount, m.amtSrcOper, m.transOper].flatMap(word),
      );
    }
  }
  generators.push(...dword(0));
  modulators.push(...Array(10).fill(0));
  return { bags, generators, modulators };
}

function sampleHeader(h: Partial<Sf2SampleHeader>, i: number) {
  const start = h.start ?? 110 * i;
  return [
    ...ascii(h.name ?? "Sine", 20),
    ...[
      start,
      h.end ?? start + 64,
      h.startLoop ?? start + 16,
      h.endLoop ?? start + 48,
      h.sampleRate ?? 44100,
    ].flatMap(dword),
    h.originalPitch ?? 60,
    h.pitchCorrection ?? 5,
    ...word(h.sampleLink ?? 0),
    ...word(h.sampleType ?? 1),
  ];
}

interface TestBank {
  preset?: TestZone[];
  instrument?: TestZone[];
  samples?: Partial<Sf2SampleHeader>[];
  pcm?: number[];
  lowBytes?: number[];
  minor?: number;
  edit?: (chunks: Record<string, number[]>) => void;
}

export function makeSf2({
  preset = [{ generators: [[G.Instrument, 0]] }],
  instrument = [{ generators: [[G.SampleID, 0]] }],
  samples = [{}],
  pcm = samples.flatMap(() => [
    ...Array.from({ length: 64 }, (_, i) => Math.round(Math.sin((i / 16) * Math.PI * 2) * 16384)),
    ...Array(46).fill(0),
  ]),
  lowBytes,
  minor = 4,
  edit,
}: TestBank = {}): Buffer {
  const p = zoneTables(preset);
  const i = zoneTables(instrument);
  const chunks: Record<string, number[]> = {
    ifil: [...word(2), ...word(minor)],
    isng: ascii("EMU8000", 8),
    INAM: ascii("Test Bank", 10),
    smpl: pcm.flatMap(word),
    phdr: [
      ...ascii("Synth", 20),
      ...Array(18).fill(0),
      ...ascii("EOP", 24),
      ...word(preset.length),
      ...Array(12).fill(0),
    ],
    pbag: p.bags,
    pmod: p.modulators,
    pgen: p.generators,
    inst: [...ascii("Wave", 22), ...ascii("EOI", 20), ...word(instrument.length)],
    ibag: i.bags,
    imod: i.modulators,
    igen: i.generators,
    shdr: [...samples.flatMap(sampleHeader), ...ascii("EOS", 46)],
  };
  if (lowBytes) chunks.sm24 = lowBytes;
  edit?.(chunks);
  const list = (type: string, names: string[]) =>
    chunk("LIST", [
      ...ascii(type),
      ...names.flatMap((name) => (chunks[name] ? chunk(name, chunks[name]) : [])),
    ]);
  return Buffer.from(
    chunk("RIFF", [
      ...ascii("sfbk"),
      ...list("INFO", ["ifil", "isng", "INAM", "irom", "iver", "Xtra"]),
      ...list("sdta", ["smpl", "sm24"]),
      ...list("pdta", ["phdr", "pbag", "pmod", "pgen", "inst", "ibag", "imod", "igen", "shdr"]),
    ]),
  );
}
