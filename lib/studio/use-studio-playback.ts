"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { PlaybackSession, PsgWaveform } from "@/lib/audio";
import { midiChannelIndex } from "@/lib/midi";
import { audibleStudioTracks, studioProjectToMidiSong, type StudioProject } from "./project";

function waveforms(project: StudioProject) {
  const result = new Map<number, PsgWaveform>();
  for (const track of project.tracks) {
    if (track.synthMode === "psg")
      result.set(midiChannelIndex(track.channel, track.port), track.psgWaveform);
  }
  return result;
}

function samePerformance(a: StudioProject, b: StudioProject) {
  return (
    a === b ||
    (a.id === b.id &&
      a.bpm === b.bpm &&
      a.bars === b.bars &&
      a.tracks.length === b.tracks.length &&
      a.tracks.every((track, i) => {
        const other = b.tracks[i];
        return (
          track === other ||
          (track.id === other.id &&
            track.notes === other.notes &&
            track.channel === other.channel &&
            track.port === other.port &&
            track.program === other.program &&
            track.isDrum === other.isDrum &&
            track.bank === other.bank &&
            track.synthMode === other.synthMode &&
            track.psgWaveform === other.psgWaveform &&
            track.volume === other.volume &&
            track.pan === other.pan)
        );
      }))
  );
}

export function useStudioPlayback(
  player: PlaybackSession,
  project: StudioProject,
  playing: boolean,
  recording: boolean,
  loop: boolean,
  setError: (message: string | null) => void,
) {
  const muted = useRef(new Set<number>());
  const sent = useRef<StudioProject | null>(null);
  const taking = useRef(false);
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

  const play = useCallback(async () => {
    setError(null);
    try {
      // 全パートを用意しておき、ミュートやソロの切り替えでは再生を中断しない。
      const song = studioProjectToMidiSong(project, "all");
      sent.current = project;
      player.setLoop(loop);
      return await player.load(song, { psgByChannel: waveforms(project), autoplay: true });
    } catch (error) {
      setError(error instanceof Error ? error.message : "Failed to prepare playback.");
      return false;
    }
  }, [loop, player, project, setError]);

  useEffect(() => {
    const nextLoop = recording || taking.current;
    taking.current = recording;
    if (!playing) {
      if (!player.getSnapshot().starting) sent.current = null;
      return;
    }
    if (!sent.current || samePerformance(sent.current, project)) return;
    // 連続操作をまとめる。演奏入力が続いても更新自体は先送りし続けない。
    const delay = Math.min(
      nextLoop ? 16 : 80,
      Math.max(0, lastUpdate.current + 150 - performance.now()),
    );
    const timer = setTimeout(() => {
      lastUpdate.current = performance.now();
      sent.current = project;
      void (async () => {
        try {
          const song = studioProjectToMidiSong(project, "all");
          await player.updateSong(song, { psgByChannel: waveforms(project), nextLoop });
        } catch (error) {
          if (sent.current !== project) return;
          player.stop();
          setError(error instanceof Error ? error.message : "Failed to update playback.");
        }
      })();
    }, delay);
    return () => clearTimeout(timer);
  }, [player, playing, project, recording, setError]);
  return play;
}
