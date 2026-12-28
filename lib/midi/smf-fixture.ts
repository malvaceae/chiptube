export const end = [0, 0xff, 0x2f, 0];

export function chunk(id: string, data: number[]): number[] {
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, data.length);
  return [...new TextEncoder().encode(id), ...size, ...data];
}

export function header(format = 0, count = 1, division = 480): number[] {
  const data = new DataView(new ArrayBuffer(6));
  data.setUint16(0, format);
  data.setUint16(2, count);
  data.setUint16(4, division);
  return chunk("MThd", [...new Uint8Array(data.buffer)]);
}

export function file(...events: number[]) {
  return Uint8Array.from([...header(), ...chunk("MTrk", events)]);
}
