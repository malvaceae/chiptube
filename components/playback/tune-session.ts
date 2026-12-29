"use client";

import { tunes } from "cdk-blocks";
import { handleTuneAccessError } from "@/lib/tune-access";
import { downloadSong } from "@/lib/audio";

export async function loadTuneSong(
  id: string,
  signal: AbortSignal,
  accountId: string | null,
  onDetail?: (detail: Awaited<ReturnType<typeof tunes.open>>) => void,
) {
  const detail = await tunes.open(id, accountId).catch(handleTuneAccessError);
  signal.throwIfAborted();
  onDetail?.(detail);
  if (!detail) throw new Error("Tune not found.");
  // FileBucketのdownloadは中断用のsignalを受け付けない。
  const song = await downloadSong(detail.midiFileHandle.getUrl(), signal);
  signal.throwIfAborted();
  return { song, detail };
}

export function checkPlayback(id: string, accountId: string | null, onUnavailable: () => void) {
  return async (signal: AbortSignal) => {
    const allowed = await tunes.canPlay(id, accountId).catch(handleTuneAccessError);
    signal.throwIfAborted();
    if (!allowed) onUnavailable();
    return allowed === true;
  };
}
