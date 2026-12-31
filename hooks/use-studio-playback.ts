"use client";

import { useCallback, useLayoutEffect, useRef, useEffectEvent, type RefObject } from "react";
import type { PlaybackSession, PsgWaveform } from "@/lib/audio";
import { midiChannelIndex } from "@/lib/midi";
import type { EditorState } from "@/lib/studio/editor";
import { StudioRecorder } from "@/lib/studio/recorder";
import {
  audibleStudioTracks,
  studioProjectToMidiSong,
  type StudioProject,
} from "@/lib/studio/project";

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
  { playing, starting }: { playing: boolean; starting: boolean },
  loop: boolean,
  recorderRef: RefObject<StudioRecorder | null>,
  setError: (error: Error | null) => void,
) {
  const muted = useRef(new Set<number>());
  const active = playing || starting;
  const sent = useRef<EditorState["performance"] | null>(null);
  const latest = useEffectEvent(() => version);
  const pending = useRef<AbortController | null>(null);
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

  const play = useCallback(
    (position: number | "pending" = 0) => {
      setError(null);
      try {
        // 全パートを用意しておき、ミュートやソロの切り替えでは再生を中断しない。
        const song = studioProjectToMidiSong(version.project, "all");
        sent.current = version;
        player.setLoop(loop);
        void player.load(song, {
          psgByChannel: waveforms(version.project),
          autoplay: true,
          keepStartTick: position === "pending",
        });
        if (position !== "pending" && position > 0) player.seek(position);
      } catch (error) {
        player.stop();
        setError(error instanceof Error ? error : new Error("Failed to prepare playback."));
      }
    },
    [loop, player, version, setError],
  );

  useLayoutEffect(() => {
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [active, player, version.manualRevision]);

  useLayoutEffect(() => {
    if (!active) {
      sent.current = null;
      return;
    }
    // 録音の追加は準備中の音源を使う。先行する更新の完了後に最新の録音を次周へ渡す。
    if (!sent.current || sent.current === version || pending.current) return;
    const nextLoop = version.manualRevision === sent.current.manualRevision;
    if (starting) {
      if (!nextLoop) play("pending");
      return;
    }
    const delay = Math.min(
      nextLoop ? 16 : 80,
      Math.max(0, lastUpdate.current + 150 - performance.now()),
    );
    const update = async () => {
      const request = new AbortController();
      pending.current = request;
      const { signal } = request;
      lastUpdate.current = performance.now();
      try {
        let next = version;
        while (!signal.aborted && sent.current && sent.current !== next) {
          const song = studioProjectToMidiSong(next.project, "all");
          const updated = await player.updateSong(song, {
            signal,
            psgByChannel: waveforms(next.project),
            nextLoop: sent.current.manualRevision === next.manualRevision,
          });
          if (!updated || signal.aborted) return;
          sent.current = next;
          recorderRef.current?.synchronize(performance.now());
          next = latest();
        }
      } catch (error) {
        if (signal.aborted) return;
        player.stop();
        setError(error instanceof Error ? error : new Error("Failed to update playback."));
      } finally {
        if (pending.current === request) pending.current = null;
      }
    };
    const timer = setTimeout(() => void update(), delay);
    return () => clearTimeout(timer);
  }, [player, play, active, starting, version, setError, recorderRef]);
  const startRecording = (quantize: boolean, seconds: number) => {
    const current = player.getSnapshot();
    recorderRef.current = new StudioRecorder(
      project,
      loop,
      quantize,
      current.playing ? sent.current?.project : undefined,
    );
    if (!current.playing && !current.starting) play(seconds);
  };
  return { play, startRecording };
}
