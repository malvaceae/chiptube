"use client";

import { tunes } from "cdk-blocks";
import { handleTuneAccessError } from "@/lib/tune-access";
import { downloadSong, PlaybackLoadError } from "@/lib/audio";
import type { MessageKey } from "@/lib/i18n";
import { SmfParseError } from "@/lib/midi";
import { midiReadError } from "./midi-read-error";

class TuneUnavailable extends Error {}

export function playbackError(error: unknown, ready: boolean): MessageKey {
  if (error instanceof TuneUnavailable) return "tuneNotFound";
  if (error instanceof PlaybackLoadError)
    return error.source === "network" ? "playbackNetworkFailed" : "playbackSoundFontFailed";
  if (error instanceof SmfParseError) {
    const key = midiReadError(error);
    return key === "readMidiFailed" ? "playbackMidiFailed" : key;
  }
  if (error instanceof Error && error.name === "NotAllowedError") return "playbackBlocked";
  return ready ? "playbackFailed" : "playbackLoadingFailed";
}

function requestFailed(error: unknown) {
  if (
    error instanceof TypeError ||
    (error instanceof DOMException && error.name === "NetworkError")
  )
    throw new PlaybackLoadError("network", error);
  return handleTuneAccessError(error);
}

export async function loadTuneSong(
  id: string,
  signal: AbortSignal,
  accountId: string | null,
  onDetail?: (detail: Awaited<ReturnType<typeof tunes.open>>) => void,
  takeVisit?: (id: string, accountId: string | null) => boolean,
) {
  // Strict Modeで直後に破棄される再生要求には署名を発行しない。
  await Promise.resolve();
  signal.throwIfAborted();
  const open = takeVisit?.(id, accountId)
    ? tunes.open(id, accountId, "watch")
    : tunes.open(id, accountId);
  const detail = await open.catch(requestFailed);
  signal.throwIfAborted();
  onDetail?.(detail);
  if (!detail) throw new TuneUnavailable("Tune not found.");
  // FileBucketのdownloadは中断用のsignalを受け付けない。
  const song = await downloadSong(detail.midiFileHandle.getUrl(), signal);
  signal.throwIfAborted();
  return { song, detail };
}

export function checkPlayback(id: string, accountId: string | null, onUnavailable: () => void) {
  return async (signal: AbortSignal) => {
    const allowed = await tunes.canPlay(id, accountId).catch(requestFailed);
    signal.throwIfAborted();
    if (!allowed) onUnavailable();
    return allowed === true;
  };
}
