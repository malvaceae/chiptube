import { DEFAULT_SMF_LIMITS, isSmfHeader, parseSmf, SmfParseError } from "@/lib/midi";
import { PlaybackLoadError } from "./playback-error";

export async function downloadSong(url: string, signal: AbortSignal) {
  const bytes = await readMidiResponse(url, signal).catch((error) => {
    signal.throwIfAborted();
    if (error instanceof SmfParseError) throw error;
    throw new PlaybackLoadError("network", error);
  });
  return parseSmf(bytes);
}

export async function downloadMidi(url: string, signal: AbortSignal) {
  const bytes = await readMidiResponse(url, signal);
  if (!isSmfHeader(bytes)) throw new SmfParseError("INVALID_HEADER", "Invalid MIDI header");
  return bytes;
}

async function readMidiResponse(url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const response = await fetch(url, { signal });
  signal.throwIfAborted();
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download MIDI (${response.status}).`);
  }

  // Content-Lengthの有無にかかわらず、展開後の受信量で制限する。
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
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

  if (chunks.length === 1) return chunks[0];
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
