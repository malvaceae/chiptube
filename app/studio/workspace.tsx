"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  useEffectEvent,
} from "react";
import { flushSync } from "react-dom";
import { StudioSkeleton } from "./skeleton";
import { useMiniPlayer } from "@/hooks/use-mini-player";
import { usePlaybackSession, usePlaybackStatus } from "@/hooks/use-playback";
import { useMidiImport } from "@/hooks/use-midi-import";
import { TimingFields } from "./timing-fields";
import { StudioHeader, ProjectActionsMenu } from "./header";
import { ProjectMenu } from "./project-menu";
import { Help, ToolPanel, type Tool, type OpenPanel, type OpenTool } from "./tool-panel";
import { ImportMidi, importMidi } from "./import-midi";
import { ExportMidi } from "./export-midi";
import { Publish, ResumePublish } from "./publish";
import { mixState } from "@/lib/mix";
import { TrackRack, trackLabel } from "./track-rack";
import { takePublishTarget } from "@/lib/auth-return";
import { tuneIdFromQuery } from "@/lib/tune-url";
import { formatChannel } from "@/lib/format";
import { TrackSettings } from "./track-settings";
import { Transport } from "./transport";
import { MidiInput } from "./midi-input";
import { Toolbar, EditOptions, GridOptions, ZoomOptions } from "./_piano-roll/toolbar";
import { StudioPianoRoll } from "./_piano-roll/piano-roll";
import { SelectionBar, SelectionTools, type RunCommand } from "./_piano-roll/selection-tools";
import {
  copyNotes,
  pasteNotes,
  selectionSession,
  shiftError,
  type CopiedNotes,
} from "@/lib/studio/selection";
import { NoteEditor, NoteTools, type NoteChange } from "./_piano-roll/note-editor";
import { getTrackColor } from "@/components/ui/track-color";
import { DEFAULT_VELOCITY, manualNote, type NoteLength } from "@/lib/studio/note-input";
import { isNoteDeleteKey, measureAt, normalZoom, type RollZoom } from "@/lib/studio/grid";
import { loadTuneSong, playbackError } from "@/components/playback/tune-session";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { useStudioPlayback } from "@/hooks/use-studio-playback";
import { t, type MessageKey } from "@/lib/i18n";
import { TempoMap } from "@/lib/midi";
import {
  nextStudioChannel,
  studioTempoMap,
  createDefaultStudioProject,
  createEmptyStudioProject,
  createStudioId,
  getTotalTicks,
  getStepTicks,
  midiSongToStudioProject,
  type StudioProject,
  type StudioTrack,
} from "@/lib/studio/project";
import { loadStudioLibrary, type DraftInfo } from "@/lib/studio/storage";
import {
  rememberStudioPosition,
  takeStudioEntry,
  type StudioEntry,
  type WorkspaceDrafts,
} from "@/lib/studio/entry";
import { restoreWorkspace, useStudioDrafts } from "@/hooks/use-studio-drafts";
import { editorReducer, openProject, type StudioEdit, type TrackFields } from "@/lib/studio/editor";
import type { StudioRecorder } from "@/lib/studio/recorder";
import { useWebMidi } from "@/hooks/use-web-midi";
import { limitTitle } from "@/lib/validation/schemas";

function clearStudioParameter(key: "v" | "resume", expectedTune?: string) {
  const url = new URL(window.location.href);
  if (url.pathname !== "/studio" || !url.searchParams.has(key)) return;
  if (expectedTune && tuneIdFromQuery(url.searchParams.getAll(key)) !== expectedTune) return;
  url.searchParams.delete(key);
  window.history.replaceState(null, "", url);
}

export function StudioWorkspace() {
  const { user } = useCurrentUser();
  const [privateOwner, setPrivateOwner] = useState<string | null>(null);
  const [revoked, setRevoked] = useState(false);
  if (!revoked && privateOwner && (user?.id !== privateOwner || user.deleting)) setRevoked(true);
  useLayoutEffect(() => {
    if (revoked) clearStudioParameter("v");
  }, [revoked]);
  const [library, setLibrary] = useState<WorkspaceDrafts | null>();
  const [entry, setEntry] = useState<StudioEntry>({ initialTuneId: null });
  const [publishTarget, setPublishTarget] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const restored = (saved: WorkspaceDrafts | null) => {
      if (!active) return;
      const url = new URL(window.location.href);
      const target = takePublishTarget(url);
      setEntry(takeStudioEntry(url, saved, window.navigation?.currentEntry?.key));
      clearStudioParameter("resume");
      if (saved) setPublishTarget(target);
      setLibrary(saved);
    };
    void restoreWorkspace().then(restored, () => restored(null));
    return () => {
      active = false;
    };
  }, []);

  const focusTarget = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (library !== undefined && focusTarget.current && document.activeElement === document.body) {
      document.querySelector<HTMLElement>(focusTarget.current)?.focus({ preventScroll: true });
    }
  }, [library]);
  if (library === undefined) return <StudioSkeleton focusTarget={focusTarget} />;
  return (
    <StudioEditor
      key={String(revoked)}
      initialTuneId={revoked ? null : entry.initialTuneId}
      historyKey={entry.historyKey}
      library={library}
      initialPosition={revoked ? undefined : entry.initialPosition}
      publishTarget={revoked ? null : publishTarget}
      setPrivateOwner={setPrivateOwner}
    />
  );
}

function StudioEditor({
  initialTuneId,
  historyKey,
  initialPosition,
  library,
  publishTarget,
  setPrivateOwner,
}: StudioEntry & {
  library: WorkspaceDrafts | null;
  publishTarget: string | null;
  setPrivateOwner: (owner: string | null) => void;
}) {
  const { user, loading: accountLoading, problem, refresh, signOutVersion } = useCurrentUser();
  const locale = useLocale();
  const [panel, setPanel] = useState<
    | { name: "projects" | "import" | "add" }
    | { name: "resume"; accountId: string; editorKey: number }
    | { name: "export" | "publish"; project: StudioProject; editorKey: number }
    | null
  >(null);

  const [tool, setTool] = useState<OpenPanel | null>(null);
  const openTool: OpenTool = (next) =>
    setTool((current) =>
      current?.anchor === next.anchor && current.name === next.name ? null : next,
    );
  const switchTool = (name: Tool) => setTool((current) => current && { ...current, name });
  const { incoming, setIncoming } = useMidiImport();
  const [soundId, setSoundId] = useState<string | null>(null);
  const viewerId = user?.deleting ? null : (user?.id ?? null);
  const knownViewer = !accountLoading && !problem && !user?.deleting;
  const [resumePosition] = useState(
    knownViewer && !incoming && initialPosition?.viewerId === viewerId
      ? initialPosition
      : undefined,
  );
  const [cursor, setCursor] = useState<{ tick: number; reveal?: boolean }>({
    tick: resumePosition?.tick ?? 0,
  });
  const initialLoad = useRef<AbortController | null>(null);
  const fileLoad = useRef<AbortController | null>(null);
  const cancelImport = useCallback(() => {
    fileLoad.current?.abort();
    fileLoad.current = null;
  }, []);
  const recorder = useRef<StudioRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [quantize, setQuantize] = useState(true);
  const [editor, dispatch] = useReducer(editorReducer, library, (initial) =>
    openProject(initial?.project ?? createDefaultStudioProject(), resumePosition),
  );
  const { project, past, future, activeTrackId, selectedNoteIds } = editor;
  const [edited, setEdited] = useState(Boolean(library?.recovery));
  const {
    draft,
    editorKey,
    canSave,
    saving,
    saved,
    saveWarning,
    entries,
    activate,
    flush,
    listFailed,
  } = useStudioDrafts(library, project, edited, closeRecording);
  const { lastTune } = useMiniPlayer();
  const player = usePlaybackSession();
  function closeRecording() {
    const take = recorder.current;
    if (!take) return null;
    const edits = take.finish(performance.now(), player.getSnapshot().ended);
    recorder.current = null;
    let final = editor;
    for (const edit of edits)
      final = editorReducer(final, { type: "edit", edit, group: take.group });
    return final === editor ? null : final.project;
  }
  const status = usePlaybackStatus(player);
  const playing = status.playing || status.starting;
  const [loadingTune, setLoadingTune] = useState(
    Boolean(initialTuneId && !library?.recovery && !resumePosition),
  );
  const [source, setSource] = useState<string | null>(null);
  const [tuneLoadError, setTuneLoadError] = useState<MessageKey | null>(null);
  const [previewError, setPreviewError] = useState<Error | null>(null);
  const soundError = previewError ?? status.error;
  useEffect(() => {
    if (!initialTuneId || !saved) return;
    if (!resumePosition && (!edited || (library?.recovery && editorKey === 0))) return;
    if (historyKey && historyKey !== window.navigation?.currentEntry?.key) return;
    clearStudioParameter("v", initialTuneId);
  }, [initialTuneId, edited, saved, resumePosition, historyKey, library?.recovery, editorKey]);
  const [noteVelocity, setNoteVelocity] = useState(DEFAULT_VELOCITY);
  const [magnification, setMagnification] = useState({ editorKey, zoom: normalZoom });
  const zoom = magnification.editorKey === editorKey ? magnification.zoom : normalZoom;
  const changeZoom = (value: RollZoom) => setMagnification({ editorKey, zoom: value });
  const [noteLength, setNoteLength] = useState<NoteLength>("auto");
  const [showGhostNotes, setShowGhostNotes] = useState<boolean>(true);
  const [loop, setLoop] = useState(false);
  const activeTrack: StudioTrack = useMemo(
    () => project.tracks.find((tr) => tr.id === activeTrackId) ?? project.tracks[0],
    [activeTrackId, project.tracks],
  );
  const [octaveOffset, setOctaveOffset] = useState(0);
  const selectedNoteId = selectedNoteIds.size === 1 ? selectedNoteIds.values().next().value : null;
  const selectedNote = useMemo(
    () =>
      selectedNoteId ? (activeTrack.notes.find((n) => n.id === selectedNoteId) ?? null) : null,
    [activeTrack.notes, selectedNoteId],
  );

  // 音源の準備中も、シークと再生位置の表示は再生中の曲のテンポで換算する。
  const tempoMap = useMemo(
    () =>
      playing && status.tempos ? new TempoMap(project.ppq, status.tempos) : studioTempoMap(project),
    [playing, status.tempos, project],
  );
  const totalTicks = getTotalTicks(project);
  const durationSeconds = tempoMap.tickToSeconds(totalTicks);
  const playheadTick = playing
    ? tempoMap.secondsToTick(status.currentTime)
    : Math.min(cursor.tick, totalTicks);
  const position = measureAt(project, playheadTick);
  const seconds = playing ? status.currentTime : tempoMap.tickToSeconds(playheadTick);

  const rememberPosition = useEffectEvent(() => {
    const tick = Math.min(playheadTick, totalTicks);
    const imported =
      initialTuneId && historyKey && (source !== null || (resumePosition && editorKey === 0))
        ? { tuneId: initialTuneId, historyKey }
        : undefined;
    rememberStudioPosition(
      draft,
      knownViewer ? { activeTrackId, selectedNoteIds, tick, viewerId, imported } : null,
    );
  });
  useLayoutEffect(() => () => rememberPosition(), []);

  const canAdd = useMemo(
    () => !!(nextStudioChannel(project) ?? nextStudioChannel(project, true)),
    [project],
  );

  const { play: playProject, startRecording } = useStudioPlayback(
    player,
    editor,
    status,
    loop,
    recorder,
    setPreviewError,
  );

  const [feedback, setFeedback] = useState<{
    key: MessageKey;
    count: number;
    error: boolean;
  } | null>(null);
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(null), feedback.error ? 6000 : 3000);
    return () => clearTimeout(timer);
  }, [feedback]);
  const beginEdit = useCallback(() => {
    initialLoad.current?.abort();
    cancelImport();
    setLoadingTune(false);
    setTuneLoadError(null);
    // 一度編集したプロジェクトは端末の制作データとして維持する。
    setPrivateOwner(null);
    setEdited(true);
  }, [cancelImport, setPrivateOwner]);

  const stopRecording = useCallback(() => {
    const take = recorder.current;
    if (!take) return;
    recorder.current = null;
    const edits = take.finish(performance.now(), player.getSnapshot().ended);
    if (edits.length) beginEdit();
    for (const edit of edits) dispatch({ type: "edit", edit, group: take.group });
    setRecording(false);
    return edits;
  }, [beginEdit, player]);

  useEffect(() => {
    const finishHeld = (event: BeforeUnloadEvent) => {
      if (!recorder.current?.holding) return;
      flushSync(stopRecording);
      void flush();
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", finishHeld);
    return () => window.removeEventListener("beforeunload", finishHeld);
  }, [flush, stopRecording]);

  function finishForOutput() {
    let next = editor;
    flushSync(() => {
      const edits = stopRecording();
      if (edits) for (const edit of edits) next = editorReducer(next, { type: "edit", edit });
    });
    return next.project;
  }

  useLayoutEffect(() => {
    let running = player.getSnapshot().playing;
    return player.subscribe(() => {
      const status = player.getSnapshot();
      if (running && status.ended) setCursor({ tick: 0 });
      if (status.error || status.ended || (running && !status.playing && !status.starting))
        stopRecording();
      running = status.playing;
    });
  }, [player, stopRecording]);

  const commitEdit = useCallback(
    (edit: StudioEdit, group?: string | symbol) => {
      if (
        edit.type === "deleteTrack" ||
        (edit.type === "project" &&
          ("bpm" in edit.patch || "bars" in edit.patch || "gridDivision" in edit.patch))
      )
        stopRecording();
      if (typeof group !== "symbol") setFeedback(null);
      beginEdit();
      dispatch({ type: "edit", edit, group });
    },
    [beginEdit, stopRecording],
  );
  const endGroup = () => dispatch({ type: "endGroup" });
  const handleUndo = useCallback(() => {
    stopRecording();
    if (!past.length) return;
    beginEdit();
    setFeedback(null);
    dispatch({ type: "undo" });
  }, [beginEdit, past.length, stopRecording]);
  const handleRedo = useCallback(() => {
    stopRecording();
    if (!future.length) return;
    beginEdit();
    setFeedback(null);
    dispatch({ type: "redo" });
  }, [beginEdit, future.length, stopRecording]);

  useLayoutEffect(() => () => fileLoad.current?.abort(), []);

  useLayoutEffect(() => {
    if (!loadingTune || accountLoading) return;
    const controller = new AbortController();
    initialLoad.current = controller;
    const { signal } = controller;
    if (initialTuneId && !library?.recovery) {
      void (async () => {
        try {
          const { detail, song } = await loadTuneSong(initialTuneId, signal, viewerId, (result) => {
            if (!result && viewerId) refresh();
          });
          if (signal.aborted) return;
          if (song.ppq === null) {
            setTuneLoadError("smptePreview");
            return;
          }
          const previous = lastTune.current;
          const mix =
            previous?.id === initialTuneId && previous.accountId === viewerId
              ? previous
              : undefined;
          const imported = midiSongToStudioProject(song, `${detail.tune.title} (Remix)`, mix);
          player.stop();
          setCursor({ tick: 0 });
          setLoop(mix?.loop ?? false);
          activate(imported);
          dispatch({ type: "open", project: imported });
          setEdited(false);
          const owner = detail.tune.status === "draft" ? viewerId : null;
          setPrivateOwner(owner);
          setSource(detail.tune.title);
        } catch (error) {
          if (!signal.aborted) setTuneLoadError(playbackError(error, false));
        } finally {
          if (!signal.aborted) setLoadingTune(false);
        }
      })();
    }
    return () => {
      controller.abort();
    };
  }, [
    activate,
    setPrivateOwner,
    initialTuneId,
    lastTune,
    player,
    library?.recovery,
    loadingTune,
    accountLoading,
    viewerId,
    refresh,
  ]);

  const pressNote = useCallback(
    (track: StudioTrack, pitch: number, velocity: number, durationMs?: number) => {
      const note = player.pressNote({
        port: track.port,
        isDrum: track.isDrum,
        channel: track.channel,
        pitch,
        velocity,
        program: track.program,
        volume: track.volume,
        pan: track.pan,
        psgWaveform: track.synthMode === "psg" ? track.psgWaveform : undefined,
      });
      setPreviewError(null);
      void note.ready.then(
        () => {
          if (durationMs !== undefined) setTimeout(note.release, durationMs);
        },
        (error: unknown) => {
          setPreviewError(error instanceof Error ? error : new Error("Failed to play note."));
        },
      );
      return note.release;
    },
    [player],
  );

  const auditionNote = (track: StudioTrack, pitch: number, velocity: number) =>
    pressNote(track, pitch, velocity, 200);

  const webMidi = useWebMidi((pitch, velocity, timeStamp) => {
    const release = pressNote(activeTrack, pitch, velocity);
    const take = recorder.current;
    if (!take) return release;
    const start = player.positionAt(timeStamp) ?? player.getSnapshot().currentTime;
    const finish = take.press(activeTrack.id, pitch, velocity, start, timeStamp);
    if (!finish) return release;
    return (off, releaseVelocity) => {
      release();
      if (recorder.current !== take) return;
      const edit = finish(off, releaseVelocity);
      if (edit) commitEdit(edit, take.group);
    };
  });

  useLayoutEffect(() => {
    if (recording && (!playing || webMidi.devices.length === 0)) stopRecording();
  }, [playing, recording, stopRecording, webMidi.devices.length]);

  const seekTick = (tick: number, reveal = true) => {
    stopRecording();
    const next = Math.max(0, Math.min(totalTicks, Math.round(tick)));
    setCursor({ tick: next, reveal });
    if (playing) player.seek(tempoMap.tickToSeconds(next));
  };
  const handleTogglePlay = useCallback(() => {
    const state = player.getSnapshot();
    if (state.playing || state.starting) {
      stopRecording();
      setCursor({ tick: tempoMap.secondsToTick(state.currentTime) });
      player.stop();
      return;
    }
    playProject(cursor.tick >= totalTicks ? 0 : tempoMap.tickToSeconds(cursor.tick));
  }, [player, playProject, stopRecording, cursor.tick, tempoMap, totalTicks]);

  const toggleRecord = () => {
    if (recorder.current) {
      stopRecording();
      if (player.getSnapshot().starting) player.stop();
      return;
    }
    initialLoad.current?.abort();
    cancelImport();
    setLoadingTune(false);
    startRecording(quantize, seconds >= durationSeconds ? 0 : seconds);
    setRecording(true);
  };

  const [selecting, setSelecting] = useState(false);
  const [clip, setClip] = useState<CopiedNotes | null>(null);
  const revoked = !!user?.deleting || problem === "sessionExpired" || problem === "signOutFailed";
  const viewer = knownViewer ? viewerId : undefined;
  const [scope, setScope] = useState(() => ({
    editorKey,
    activeTrackId,
    session: selectionSession(undefined, viewer, signOutVersion, revoked),
  }));
  const session = selectionSession(scope.session, viewer, signOutVersion, revoked);
  const changedOwner = session.key !== scope.session.key;
  if (
    scope.session !== session ||
    scope.editorKey !== editorKey ||
    scope.activeTrackId !== activeTrackId
  )
    setScope({ editorKey, activeTrackId, session });
  if (changedOwner || scope.editorKey !== editorKey || scope.activeTrackId !== activeTrackId) {
    setSelecting(false);
    setFeedback(null);
    if (scope.editorKey !== editorKey || changedOwner) setClip(null);
    if (changedOwner) dispatch({ type: "resetSelection" });
    if (tool?.name === "note" || tool?.name === "selection") setTool(null);
  }
  function focusGrid() {
    document.querySelector<HTMLElement>(".matrix .notes")?.focus({ preventScroll: true });
  }
  function selectNotes(ids: ReadonlySet<string>) {
    dispatch({ type: "selectNotes", ids });
    setFeedback(null);
  }
  function toggleSelection() {
    setSelecting(!selecting);
    focusGrid();
  }
  const runCommand: RunCommand = (command) => {
    const ids = selectedNoteIds;
    const trackId = activeTrack.id;
    const close = () => {
      setTool(null);
      focusGrid();
    };
    const fail = (key: MessageKey) => {
      close();
      setFeedback({ key, count: 0, error: true });
      return key;
    };
    if (command === "copy" || command === "paste" || command === "duplicate") {
      const contents = command === "paste" ? clip : copyNotes(project, activeTrack, ids);
      if (!contents) return fail("selectionLost");
      if (command === "copy") setClip(contents);
      else {
        const notes = pasteNotes(
          project,
          contents,
          command === "paste" ? Math.round(playheadTick) : contents.end,
        );
        if (typeof notes === "string") return fail(notes);
        commitEdit({ type: "insert", trackId, notes, select: "reveal" });
      }
      setFeedback({
        key: command === "copy" ? "selectionCopied" : "selectionPasted",
        count: contents.notes.length,
        error: false,
      });
    } else {
      if (command !== "delete") {
        const error = shiftError(activeTrack, ids, totalTicks, command);
        if (error) return tool?.name === "selection" ? error : fail(error);
        if (
          !command.ticks &&
          !command.pitch &&
          !activeTrack.notes.some(
            (n) =>
              ids.has(n.id) && command.velocity !== undefined && command.velocity !== n.velocity,
          )
        ) {
          close();
          return null;
        }
      }
      if (ids.size) commitEdit({ type: "selection", trackId, ids, change: command });
      setFeedback(null);
    }
    close();
    return null;
  };
  const hasCopy = !!clip;
  const runShortcut = useEffectEvent(runCommand);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.altKey ||
        !(target instanceof HTMLElement) ||
        target.isContentEditable ||
        target.closest("dialog, input, textarea, select")
      )
        return;

      const popover = target.closest("[popover]");
      if (popover && !target.matches(".gridOptions fieldset button")) return;
      const focused = target.matches(".notes") && target === document.activeElement;
      if (
        focused &&
        !popover &&
        !e.shiftKey &&
        e.ctrlKey !== e.metaKey &&
        document.getSelection()?.isCollapsed !== false
      ) {
        const key = e.key.toLowerCase();
        const command =
          key === "c" ? "copy" : key === "v" ? "paste" : key === "d" ? "duplicate" : null;
        if (command && (command === "paste" ? hasCopy : selectedNoteIds.size)) {
          e.preventDefault();
          if (!e.repeat) runShortcut(command);
          return;
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        handleRedo();
        return;
      }

      if (popover || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.code === "Space") {
        if (target.closest("button, a") || e.repeat) return;
        e.preventDefault();
        void handleTogglePlay();
        return;
      }

      if (!selectedNoteIds.size || !isNoteDeleteKey(e.key, focused)) return;
      e.preventDefault();
      if (!e.repeat) runShortcut("delete");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleRedo, handleTogglePlay, handleUndo, selectedNoteIds, hasCopy]);

  const handleAddNote = (pitch: number, startTick: number) => {
    commitEdit({
      type: "insert",
      trackId: activeTrack.id,
      select: true,
      notes: [manualNote(project, pitch, startTick, noteLength, noteVelocity)],
    });
    auditionNote(activeTrack, pitch, noteVelocity);
  };
  const handleRemoveNote = (id: string) => {
    setFeedback(null);
    commitEdit({ type: "deleteNote", trackId: activeTrack.id, id });
    document.querySelector<HTMLElement>(".matrix .notes")?.focus({ preventScroll: true });
  };
  const handleMoveOrResizeNote = useCallback(
    (id: string, patch: { pitch: number; startTick: number; durationTicks: number }) => {
      commitEdit({ type: "note", trackId: activeTrack.id, id, patch });
    },
    [activeTrack.id, commitEdit],
  );
  const handleUpdateTrack = (trackId: string, patch: Partial<TrackFields>, group?: string) =>
    commitEdit({ type: "track", trackId, patch }, group);
  const startReplacement = () => {
    if (recorder.current) flushSync(stopRecording);
    initialLoad.current?.abort();
    setLoadingTune(false);
    cancelImport();
    setTuneLoadError(null);
    const controller = new AbortController();
    fileLoad.current = controller;
    return controller.signal;
  };

  const openDraft = (next: StudioProject, revision = 0, entries?: DraftInfo[], save = true) => {
    player.stop();
    setLoop(false);
    setCursor({ tick: 0 });
    activate(next, revision, entries);
    dispatch({ type: "open", project: next });
    setEdited(save);
    setSource(null);
    setPrivateOwner(null);
    setPanel(null);
    setSoundId(null);
    setTool(null);
    setTuneLoadError(null);
    setPreviewError(null);
    fileLoad.current = null;
    if (!save) clearStudioParameter("v");
  };
  const canLeave = async (signal: AbortSignal) => {
    if (signal.aborted) return false;
    if (!canSave && (edited || recording) && !window.confirm(t(locale, "studioDiscard")))
      return false;
    return (await flush()) && !signal.aborted;
  };

  const replaceProject = async (next: StudioProject, signal = startReplacement()) => {
    if (await canLeave(signal)) openDraft(next);
  };

  const openLocalProject = async (id: string) => {
    const signal = startReplacement();
    try {
      if (!(await canLeave(signal))) return;
      const result = await loadStudioLibrary(id, signal);
      if (!signal.aborted && result.project)
        openDraft(result.project, result.revision, result.entries, false);
    } catch {
      if (!signal.aborted) setTuneLoadError("studioProjectFailed");
    }
  };

  const deletedEntries = useRef<DraftInfo[] | null>(null);
  const deleteProject = async (): Promise<string | void> => {
    const signal = startReplacement();
    deletedEntries.current = null;
    try {
      const entries = await draft.remove(signal);
      if (signal.aborted) return;
      deletedEntries.current = entries;
    } catch {
      if (!signal.aborted) {
        setTuneLoadError("studioProjectFailed");
        return t(locale, "studioProjectFailed");
      }
    }
  };
  const finishDeleteProject = () => {
    const nextEntries = deletedEntries.current;
    deletedEntries.current = null;
    if (!nextEntries) return;
    openDraft(createEmptyStudioProject(t(locale, "studioUntitled")), 0, nextEntries, false);
  };

  const handleUpdateSelectedNote = (patch: NoteChange, group?: string) => {
    if (selectedNoteId)
      commitEdit({ type: "note", trackId: activeTrack.id, id: selectedNoteId, patch }, group);
  };
  const editTools = {
    octave: octaveOffset,
    ghost: showGhostNotes,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    onOctave: setOctaveOffset,
    onGhost: () => setShowGhostNotes((value) => !value),
    onUndo: handleUndo,
    onRedo: handleRedo,
  };
  const dismiss = () => {
    setPanel(null);
    setTool(null);
  };
  const openProjectMenu = () => {
    setTool(null);
    setPanel({ name: "projects" });
  };
  const openImport = () => {
    stopRecording();
    const state = player.getSnapshot();
    if (state.playing || state.starting) {
      setCursor({ tick: tempoMap.secondsToTick(state.currentTime) });
      player.stop();
    }
    setTool(null);
    setPanel({ name: "import" });
  };
  const openOutput = (name: "export" | "publish") => {
    if (loadingTune) return;
    cancelImport();
    const project = finishForOutput();
    setTool(null);
    setPanel({ name, project, editorKey });
  };
  const trackSettings = project.tracks.find((track) => track.id === soundId);
  const canRecord = webMidi.devices.length > 0 && durationSeconds > 0;
  const accept = useEffectEvent(() => {
    if (!incoming) return;
    setIncoming(null);
    importMidi(incoming, (next) => void replaceProject(next), setTuneLoadError);
  });
  useEffect(() => {
    if (incoming) accept();
  }, [incoming]);
  async function beforeSignIn() {
    if (!canSave) return !edited && !recording && !source;
    return saveProject(project.title);
  }
  async function beforePublishSignIn() {
    return (await beforeSignIn()) ? draft.id : null;
  }
  const [resume, setResume] = useState(publishTarget);
  if (resume && !accountLoading) {
    setResume(null);
    if (
      resume === draft.id &&
      saved &&
      !initialTuneId &&
      !incoming &&
      user &&
      !user.deleting &&
      !panel
    )
      setPanel({ name: "resume", accountId: user.id, editorKey });
  }
  if (panel?.name === "resume" && (panel.accountId !== viewerId || panel.editorKey !== editorKey))
    setPanel(null);
  const multiPort = useMemo(
    () => project.tracks.some((track) => track.port !== 0),
    [project.tracks],
  );
  const hasSolo = project.tracks.some((track) => track.solo);
  const clearSolos = hasSolo ? () => commitEdit({ type: "clearSolos" }) : undefined;
  const rack = {
    clearSolos,
    tracks: project.tracks,
    source: project.source,
    multiPort,
    activeId: activeTrack.id,
    canAdd,
    onAdd: () => {
      setTool(null);
      setPanel({ name: "add" });
    },
    onSelect: (id: string) => {
      dispatch({ type: "selectTrack", id });
      dismiss();
      document
        .querySelector<HTMLButtonElement>(".pTools .pickPart")
        ?.focus({ preventScroll: true });
    },
    onSettings: (id: string) => {
      setTool(null);
      setSoundId(id);
    },
    onUpdate: handleUpdateTrack,
    endGroup,
  };
  const tappedField = useRef<HTMLInputElement | null>(null);
  const retryFocus = useRef<number | null>(null);
  const retryRef = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) return;
      return () => {
        retryFocus.current = document.activeElement === button ? editorKey : null;
      };
    },
    [editorKey],
  );
  useLayoutEffect(() => {
    if (saved && retryFocus.current === editorKey && document.activeElement === document.body)
      document.querySelector<HTMLElement>(".matrix .notes")?.focus({ preventScroll: true });
    retryFocus.current = null;
  }, [editorKey, saved]);
  const notices = useRef<HTMLDivElement>(null);
  const storageNotice = !canSave
    ? "studioStorageUnavailable"
    : saveWarning
      ? "studioSaveFailed"
      : listFailed || tuneLoadError === "studioProjectFailed"
        ? "studioProjectFailed"
        : null;
  useLayoutEffect(() => {
    if (notices.current?.childElementCount && !document.activeElement?.matches("input")) {
      notices.current.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [storageNotice, tuneLoadError, soundError, feedback, draft.copied]);
  async function saveProject(title: string) {
    if (!canSave) return false;
    flushSync(() => {
      stopRecording();
      if (title !== project.title) commitEdit({ type: "project", patch: { title } });
      else if (!saved) beginEdit();
    });
    return flush();
  }
  function duplicate() {
    const copy = finishForOutput();
    return replaceProject({
      ...copy,
      id: createStudioId("proj"),
      title: limitTitle(copy.title + " (" + t(locale, "studioCopy") + ")"),
    });
  }
  const actions = {
    loading: loadingTune,
    onProjects: openProjectMenu,
    onImport: openImport,
    onExport: () => openOutput("export"),
    onPublish: () => openOutput("publish"),
  };
  const rewind = () => seekTick(0);
  const help = () => switchTool("help");
  function toolContents(name: Tool) {
    switch (name) {
      case "actions":
        return <ProjectActionsMenu {...actions} onHelp={help} />;
      case "tracks":
        return <TrackRack {...rack} mini />;
      case "midi":
        return (
          <MidiInput
            midi={webMidi}
            recording={recording}
            canRecord={canRecord}
            quantize={quantize}
            onQuantize={setQuantize}
            onRecord={() => {
              toggleRecord();
              dismiss();
            }}
            onStop={stopRecording}
            onClose={dismiss}
          />
        );
      case "edit":
        return (
          <EditOptions
            selecting={selecting}
            onSelectMany={toggleSelection}
            copied={clip?.notes.length ?? 0}
            onPaste={() => runCommand("paste")}
            tools={editTools}
            drums={activeTrack.isDrum}
            onProjects={openProjectMenu}
            onGrid={() => switchTool("grid")}
            onZoom={() => switchTool("zoom")}
            onMidi={() => switchTool("midi")}
            onRewind={rewind}
            onHelp={help}
            onClose={dismiss}
          />
        );
      case "help":
        return <Help />;
      case "zoom":
        return <ZoomOptions zoom={zoom} onZoom={changeZoom} />;
      case "grid":
        return (
          <GridOptions
            grid={project.gridDivision}
            length={noteLength}
            velocity={noteVelocity}
            onLength={setNoteLength}
            onVelocity={setNoteVelocity}
            onFinish={() => {
              dismiss();
              tool?.anchor.focus({ preventScroll: true });
            }}
            onChange={(gridDivision) => {
              if (gridDivision !== project.gridDivision)
                commitEdit({ type: "project", patch: { gridDivision } });
            }}
          />
        );
      case "selection":
        return (
          <SelectionTools
            count={selectedNoteIds.size}
            drums={activeTrack.isDrum}
            run={runCommand}
          />
        );
      case "note":
        return (
          selectedNote && (
            <NoteTools
              run={runCommand}
              project={project}
              note={selectedNote}
              step={getStepTicks(project.ppq, project.gridDivision)}
              end={totalTicks}
              onEdit={handleUpdateSelectedNote}
            />
          )
        );
    }
  }
  return (
    <>
      <StudioHeader
        editorKey={editorKey}
        {...actions}
        title={project.title}
        saved={saved}
        saving={saving}
        source={edited ? null : source}
        beforeSignIn={beforeSignIn}
        openTool={openTool}
      />
      <main
        id="body"
        tabIndex={-1}
        className="workspace"
        // 端のタップをブラウザーが隣の操作へ補正した場合だけ、指の中心にある入力欄へ戻す。
        onPointerDownCapture={(event) => {
          tappedField.current = null;
          if (event.pointerType !== "touch" || !event.isPrimary) return;
          const target = event.target as Element;
          if (!target.closest(".tools, .pTools")) return;
          const label = document
            .elementFromPoint(event.clientX, event.clientY)
            ?.closest(".metrics label");
          if (
            label instanceof HTMLLabelElement &&
            label.control instanceof HTMLInputElement &&
            !label.contains(target)
          ) {
            tappedField.current = label.control;
          }
        }}
        onPointerCancelCapture={() => {
          tappedField.current = null;
        }}
        onClickCapture={(event) => {
          const field = tappedField.current;
          tappedField.current = null;
          if (!field || !event.detail || field.parentElement?.contains(event.target as Node))
            return;
          event.preventDefault();
          event.stopPropagation();
          field.focus();
        }}
      >
        <section
          aria-label={t(locale, "roll")}
          className="roll"
          style={
            {
              "--ink": getTrackColor(activeTrack.colorIndex),
              "--bars": project.bars,
              "--cells": "calc(var(--bars) * 16)",
            } as CSSProperties
          }
        >
          <StudioPianoRoll
            controls={
              <>
                <Transport
                  status={status}
                  recording={recording}
                  loop={loop}
                  connected={webMidi.devices.length > 0}
                  onRewind={rewind}
                  onToggle={handleTogglePlay}
                  onStopRecording={toggleRecord}
                  onLoop={() => {
                    stopRecording();
                    player.setLoop(!loop);
                    setLoop(!loop);
                  }}
                  openTool={openTool}
                >
                  <TimingFields
                    key={editorKey}
                    project={project}
                    position={position}
                    seconds={seconds}
                    duration={durationSeconds}
                    seekTick={seekTick}
                    seekSeconds={(value) => seekTick(tempoMap.secondsToTick(value))}
                    commitEdit={commitEdit}
                    endGroup={endGroup}
                  />
                </Transport>
                <div className="studioNotices" ref={notices}>
                  {storageNotice && (
                    <p role="alert" className="studioNotice warn">
                      <span>{t(locale, storageNotice)}</span>
                      {storageNotice === "studioSaveFailed" && (
                        <button
                          ref={retryRef}
                          type="button"
                          className="minor saveRetry"
                          aria-disabled={saving}
                          aria-busy={saving}
                          onClick={() => {
                            if (!saving) void flush();
                          }}
                        >
                          <span>{t(locale, "tryAgain")}</span>
                          <span>{t(locale, "studioRetrySaving")}</span>
                        </button>
                      )}
                    </p>
                  )}
                  {tuneLoadError && tuneLoadError !== storageNotice && (
                    <p role="alert" className="studioNotice warn">
                      <span>{t(locale, tuneLoadError)}</span>
                      {initialTuneId &&
                        !edited &&
                        !recording &&
                        !panel &&
                        (tuneLoadError === "playbackNetworkFailed" ||
                          tuneLoadError === "playbackLoadingFailed") && (
                          <button
                            type="button"
                            className="minor"
                            onClick={() => {
                              setTuneLoadError(null);
                              setLoadingTune(true);
                            }}
                          >
                            {t(locale, "tryAgain")}
                          </button>
                        )}
                    </p>
                  )}
                  {soundError && (
                    <p role="alert" className="studioNotice warn">
                      {t(locale, playbackError(soundError, true))}
                    </p>
                  )}
                  {feedback && (feedback.error || (!selecting && selectedNoteIds.size <= 1)) && (
                    <div
                      className="studioNotice noteFeedback"
                      role={feedback.error ? "alert" : "status"}
                    >
                      {t(locale, feedback.key).replace("{n}", String(feedback.count))}
                    </div>
                  )}
                  {draft.copied && (
                    <output className="studioNotice">{t(locale, "studioCopied")}</output>
                  )}
                </div>
                <TrackRack {...rack} />
                <Toolbar
                  state={mixState(activeTrack.muted, activeTrack.solo, hasSolo)}
                  track={activeTrack}
                  label={
                    project.source
                      ? formatChannel(activeTrack.channel, activeTrack.port, multiPort) +
                        " " +
                        trackLabel(activeTrack, project.source)
                      : activeTrack.name
                  }
                  tools={editTools}
                  grid={project.gridDivision}
                  openTool={openTool}
                />
              </>
            }
            selectionKey={session.key}
            zoom={zoom}
            onZoom={changeZoom}
            editorKey={editorKey}
            project={project}
            activeTrack={activeTrack}
            selected={selectedNoteIds}
            revealNotes={editor.revealNotes}
            selecting={selecting}
            onShift={runCommand}
            playheadTick={playheadTick}
            seekTarget={cursor}
            seconds={seconds}
            onSeek={seekTick}
            octaveOffset={octaveOffset}
            onOctave={setOctaveOffset}
            showGhostNotes={showGhostNotes}
            onSelectNote={selectNotes}
            onAddNote={handleAddNote}
            onRemoveNote={handleRemoveNote}
            onMoveOrResizeNote={handleMoveOrResizeNote}
            onPreviewPitch={(pitch) => auditionNote(activeTrack, pitch, DEFAULT_VELOCITY)}
          >
            {selecting || selectedNoteIds.size > 1 ? (
              <SelectionBar
                feedback={
                  feedback && !feedback.error && feedback.count === selectedNoteIds.size
                    ? t(locale, feedback.key === "selectionCopied" ? "copiedNotes" : "addedNotes")
                    : undefined
                }
                count={selectedNoteIds.size}
                selecting={selecting}
                onClear={() => {
                  selectNotes(new Set());
                  focusGrid();
                }}
                onDone={toggleSelection}
                openTool={openTool}
              />
            ) : (
              <NoteEditor
                note={selectedNote}
                onEdit={handleUpdateSelectedNote}
                onRemove={handleRemoveNote}
                endGroup={endGroup}
                openTool={openTool}
                onSettings={() => setSoundId(activeTrack.id)}
              />
            )}
          </StudioPianoRoll>
        </section>
      </main>
      {tool && (
        <ToolPanel clearSolos={clearSolos} tool={tool} onClose={() => setTool(null)}>
          {toolContents(tool.name)}
        </ToolPanel>
      )}
      {panel?.name === "projects" && (
        <ProjectMenu
          key={editorKey}
          id={draft.id}
          title={project.title}
          entries={entries}
          problem={storageNotice}
          canSave={canSave}
          canDelete={canSave && entries.some((entry) => entry.id === draft.id)}
          onSelect={openLocalProject}
          onNew={() => replaceProject(createEmptyStudioProject(t(locale, "studioUntitled")))}
          onTemplate={() => replaceProject(createDefaultStudioProject())}
          onImport={openImport}
          onDuplicate={duplicate}
          onDelete={deleteProject}
          onDeleted={finishDeleteProject}
          onSave={saveProject}
          onDismiss={dismiss}
        />
      )}
      {panel?.name === "import" && (
        <ImportMidi onProject={replaceProject} onError={setTuneLoadError} onDismiss={dismiss} />
      )}
      {panel?.name === "export" && panel.editorKey === editorKey && (
        <ExportMidi project={panel.project} onDismiss={dismiss} />
      )}
      {panel?.name === "resume" && user && (
        <ResumePublish
          project={project}
          username={user.username}
          onContinue={() => openOutput("publish")}
          onDismiss={dismiss}
        />
      )}
      {panel?.name === "publish" && panel.editorKey === editorKey && (
        <Publish project={panel.project} beforeSignIn={beforePublishSignIn} onDismiss={dismiss} />
      )}
      {(trackSettings || panel?.name === "add") && (
        <TrackSettings
          key={trackSettings?.id}
          multiPort={multiPort}
          clearSolos={clearSolos}
          project={project}
          track={trackSettings}
          commitEdit={commitEdit}
          endGroup={endGroup}
          onList={() => {
            dismiss();
            const anchor = document.querySelector<HTMLButtonElement>(".pTools .pickPart");
            if (anchor) openTool({ name: "tracks", anchor });
          }}
          onDismiss={() => {
            setSoundId(null);
            dismiss();
          }}
        />
      )}
    </>
  );
}
