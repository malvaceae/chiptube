"use client";

import { useCallback, useLayoutEffect, useRef } from "react";
import type { PlaybackSession, PsgWaveform } from "@/lib/audio";
import { midiChannelIndex } from "@/lib/midi";
import type { EditorState } from "./editor";
import { audibleStudioTracks, studioProjectToMidiSong, type StudioProject } from "./project";

function waveforms(project: StudioProject) {
  const result = new Map<number, PsgWaveform>();
  for (const track of project.tracks) {
    if (track.synthMode === "psg")
      result.set(midiChannelIndex(track.channel, track.port), track.psgWaveform);
  }
  return result;
}

export function useStudioPlayback(
  player: PlaybackSession,
  { project, performance: version }: EditorState,
  active: boolean,
  loop: boolean,
  setError: (message: string | null) => void,
) {
  const muted = useRef(new Set<number>());
  const sent = useRef<EditorState["performance"] | null>(null);
  const lastUpdate = useRef(0);
  useLayoutEffect(() => {
    const audible = new Set(audibleStudioTracks(project.tracks));
    const next = new Set<number>();
    for (const track of project.tracks)
      if (!audible.has(track)) next.add(midiChannelIndex(track.channel, track.port));
    for (const address of muted.current)
      if (!next.has(address)) player.setChannelMuted(address, false);
    for (const address of next)
      if (!muted.current.has(address)) player.setChannelMuted(address, true);
    muted.current = next;
  }, [player, project.tracks]);

  const play = useCallback(() => {
    setError(null);
    try {
      // 全パートを用意しておき、ミュートやソロの切り替えでは再生を中断しない。
      const song = studioProjectToMidiSong(version.project, "all");
      sent.current = version;
      player.setLoop(loop);
      void player.load(song, { psgByChannel: waveforms(version.project), autoplay: true });
    } catch (error) {
      player.stop();
      setError(error instanceof Error ? error.message : "Failed to prepare playback.");
    }
  }, [loop, player, version, setError]);

  useLayoutEffect(() => {
    if (!active) {
      sent.current = null;
      return;
    }
    const previous = sent.current;
    if (!previous || previous === version) return;
    if (player.getSnapshot().starting) {
      play();
      return;
    }
    const nextLoop = version.manualRevision === previous.manualRevision;
    const request = new AbortController();
    const { signal } = request;
    // 連続操作をまとめる。次の処理を待っている間も、古い音源の準備は直ちに取り消す。
    const delay = Math.min(
      nextLoop ? 16 : 80,
      Math.max(0, lastUpdate.current + 150 - performance.now()),
    );
    const update = async () => {
      lastUpdate.current = performance.now();
      try {
        const song = studioProjectToMidiSong(version.project, "all");
        if (
          await player.updateSong(song, {
            signal,
            psgByChannel: waveforms(version.project),
            nextLoop,
          })
        )
          sent.current = version;
      } catch (error) {
        if (signal.aborted) return;
        player.stop();
        setError(error instanceof Error ? error.message : "Failed to update playback.");
      }
    };
    const timer = setTimeout(() => void update(), delay);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [player, play, active, version, setError]);
  return play;
}
