"use client";

import { useCallback, useRef } from "react";
import { tunes, type TuneListItem } from "cdk-blocks";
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

export function useRecordPlay() {
  const recorded = useRef<Set<string> | null>(null);
  return useCallback(async (tune: TuneListItem) => {
    if (tune.status !== "published") return false;
    recorded.current ??= new Set();
    if (recorded.current.has(tune.id)) return false;
    recorded.current.add(tune.id);
    try {
      const counted = await tunes.recordPlay(tune.id);
      if (!counted) recorded.current.delete(tune.id);
      return counted;
    } catch {
      recorded.current.delete(tune.id);
      console.warn("Failed to record tune playback.");
      return false;
    }
  }, []);
}
