import { DEFAULT_SMF_LIMITS, parseSmf, SmfParseError } from "@/lib/midi";

export async function downloadSong(url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const response = await fetch(url, { signal });
  signal.throwIfAborted();
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download MIDI (${response.status}).`);
  }

  // Content-Lengthの有無にかかわらず、展開後の受信量で制限する。
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > DEFAULT_SMF_LIMITS.maxBytes) {
        await reader.cancel();
        throw new SmfParseError("FILE_TOO_LARGE", "MIDI file exceeds the size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (chunks.length === 1) return parseSmf(chunks[0]);
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return parseSmf(bytes);
}
