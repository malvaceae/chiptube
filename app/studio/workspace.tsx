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
import { usePlaybackSession, usePlaybackStatus } from "@/hooks/use-playback";
import { useMidiImport } from "@/hooks/use-midi-import";
import { TimingFields } from "./timing-fields";
import { StudioHeader } from "./header";
import { ProjectMenu } from "./project-menu";
import { ToolItem, ToolPanel, type Tool, type OpenTool } from "./tool-panel";
import { ImportMidi, importMidi } from "./import-midi";
import { ExportMidi } from "./export-midi";
import { Publish } from "./publish";
import { TrackRack } from "./track-rack";
import { TrackSettings } from "./track-settings";
import { Transport } from "./transport";
import { MidiInput } from "./midi-input";
import { Toolbar, EditOptions, GridOptions } from "./_piano-roll/toolbar";
import { StudioPianoRoll } from "./_piano-roll/piano-roll";
import { NoteEditor, NoteTools, type NoteChange } from "./_piano-roll/note-editor";
import { getTrackColor } from "@/components/ui/track-color";
import { Dialog } from "@/components/ui/dialog";
import { Slider } from "@/components/ui/slider";
import { measureAt } from "@/lib/studio/grid";
import { loadTuneSong } from "@/components/playback/tune-session";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { useStudioPlayback } from "@/hooks/use-studio-playback";
import { t, type MessageKey } from "@/lib/i18n";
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
import { restoreWorkspace, useStudioDrafts, type WorkspaceDrafts } from "@/hooks/use-studio-drafts";
import { editorReducer, openProject, type StudioEdit, type TrackFields } from "@/lib/studio/editor";
import type { StudioRecorder } from "@/lib/studio/recorder";
import { useWebMidi } from "@/hooks/use-web-midi";
import { limitTitle } from "@/lib/validation/schemas";

interface StudioWorkspaceProps {
  initialTuneId?: string | null;
}

const toolTitles = {
  actions: "projectActions",
  midi: "recordOptions",
  tracks: "selectTrack",
  grid: "inputGrid",
  edit: "editOptions",
  note: "noteProperties",
  help: "howTo",
} as const;
function clearTuneParameter() {
  const url = new URL(window.location.href);
  if (url.pathname !== "/studio" || !url.searchParams.has("tune")) return;
  url.searchParams.delete("tune");
  window.history.replaceState(null, "", url);
}

export function StudioWorkspace({ initialTuneId }: StudioWorkspaceProps) {
  const { user } = useCurrentUser();
  const [privateOwner, setPrivateOwner] = useState<string | null>(null);
  const [revoked, setRevoked] = useState(false);
  if (!revoked && privateOwner && (user?.id !== privateOwner || user.deleting)) setRevoked(true);
  useLayoutEffect(() => {
    if (revoked) clearTuneParameter();
  }, [revoked]);
  const locale = useLocale();
  const [library, setLibrary] = useState<WorkspaceDrafts | null>();
  useEffect(() => {
    let active = true;
    void restoreWorkspace().then(
      (saved) => {
        if (active) setLibrary(saved);
      },
      () => {
        if (active) setLibrary(null);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  if (library === undefined)
    return (
      <main id="body" className="workspace" tabIndex={-1}>
        <output>{t(locale, "loading")}</output>
      </main>
    );
  return (
    <StudioEditor
      key={String(revoked)}
      initialTuneId={revoked ? null : initialTuneId}
      library={library}
      setPrivateOwner={setPrivateOwner}
    />
  );
}

function StudioEditor({
  initialTuneId,
  library,
  setPrivateOwner,
}: StudioWorkspaceProps & {
  library: WorkspaceDrafts | null;
  setPrivateOwner: (owner: string | null) => void;
}) {
  const { user, loading: accountLoading, refresh } = useCurrentUser();
  const locale = useLocale();
  const [panel, setPanel] = useState<
    | { name: "projects" | "import" }
    | { name: "export" | "publish"; project: StudioProject; editorKey: number }
    | null
  >(null);
  const [tool, setTool] = useState<{ name: Tool; anchor: HTMLButtonElement } | null>(null);
  const openTool: OpenTool = (name, anchor) => setTool({ name, anchor });
  const { incoming, setIncoming } = useMidiImport();
  const [soundId, setSoundId] = useState<string | null>(null);
  const [cursor, setCursor] = useState({ tick: 0 });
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
    openProject(initial?.project ?? createDefaultStudioProject()),
  );
  const { project, past, future, activeTrackId, selectedNoteId } = editor;
  const [edited, setEdited] = useState(Boolean(library?.recovery));
  const { draft, editorKey, canSave, saving, saved, entries, activate, flush, listFailed } =
    useStudioDrafts(library, project, edited, closeRecording);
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
  const [loadingTune, setLoadingTune] = useState(Boolean(initialTuneId && !library?.recovery));
  const [source, setSource] = useState<{ title: string; owner: string | null } | null>(null);
  const [tuneLoadError, setTuneLoadError] = useState<MessageKey | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const loadNoticeError = tuneLoadError ?? (previewError || status.error ? "playbackFailed" : null);
  useEffect(() => {
    if (initialTuneId && edited && saved) clearTuneParameter();
  }, [initialTuneId, edited, saved]);
  const [noteDivision, setNoteDivision] = useState(8);
  const noteDurationTicks = Math.max(1, Math.round((project.ppq * 4) / noteDivision));
  const [noteVelocity, setNoteVelocity] = useState<number>(105);
  const [octaveOffset, setOctaveOffset] = useState<number>(0);
  const [showGhostNotes, setShowGhostNotes] = useState<boolean>(true);
  const [loop, setLoop] = useState(true);
  const activeTrack: StudioTrack = useMemo(
    () => project.tracks.find((tr) => tr.id === activeTrackId) ?? project.tracks[0],
    [activeTrackId, project.tracks],
  );

  const tempoMap = useMemo(() => studioTempoMap(project), [project]);
  const totalTicks = getTotalTicks(project);
  const durationSeconds = tempoMap.tickToSeconds(totalTicks);
  const playheadTick = playing
    ? tempoMap.secondsToTick(status.currentTime)
    : Math.min(cursor.tick, totalTicks);
  const position = measureAt(project, playheadTick);
  const seconds = playing ? status.currentTime : tempoMap.tickToSeconds(playheadTick);
  const nextChannel = useMemo(() => nextStudioChannel(project), [project]);

  const { play: playProject, startRecording } = useStudioPlayback(
    player,
    editor,
    status,
    loop,
    recorder,
    setPreviewError,
  );

  const beginEdit = useCallback(() => {
    initialLoad.current?.abort();
    cancelImport();
    setLoadingTune(false);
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
      beginEdit();
      dispatch({ type: "edit", edit, group });
    },
    [beginEdit, stopRecording],
  );
  const endGroup = () => dispatch({ type: "endGroup" });
  const updateTitle = (title: string) => commitEdit({ type: "project", patch: { title } }, "title");
  const handleUndo = useCallback(() => {
    stopRecording();
    if (!past.length) return;
    beginEdit();
    dispatch({ type: "undo" });
  }, [beginEdit, past.length, stopRecording]);
  const handleRedo = useCallback(() => {
    stopRecording();
    if (!future.length) return;
    beginEdit();
    dispatch({ type: "redo" });
  }, [beginEdit, future.length, stopRecording]);

  useLayoutEffect(() => () => fileLoad.current?.abort(), []);
  const viewerId = user?.deleting ? null : (user?.id ?? null);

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
          const imported = midiSongToStudioProject(song, `${detail.tune.title} (Remix)`);
          player.stop();
          setCursor({ tick: 0 });
          activate(imported);
          dispatch({ type: "open", project: imported });
          setEdited(false);
          const owner = detail.tune.status === "draft" ? viewerId : null;
          setPrivateOwner(owner);
          setSource({ title: detail.tune.title, owner });
        } catch {
          if (!signal.aborted) setTuneLoadError("playbackLoadingFailed");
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
          setPreviewError(error instanceof Error ? error.message : "Failed to play note.");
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
    if (recording && !playing) stopRecording();
  }, [playing, recording, stopRecording]);

  const seekTick = (tick: number) => {
    stopRecording();
    const next = Math.max(0, Math.min(totalTicks, Math.round(tick)));
    setCursor({ tick: next });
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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        !(target instanceof HTMLElement) ||
        target.isContentEditable ||
        target.closest("dialog, input, textarea, select,[popover]")
      )
        return;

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

      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.code === "Space") {
        if (target.closest("button, a") || e.repeat) return;
        e.preventDefault();
        void handleTogglePlay();
        return;
      }

      if (!selectedNoteId || !target.closest(".notes")) return;
      if (e.key !== "Delete" && e.key !== "Backspace") return;

      e.preventDefault();
      commitEdit({ type: "deleteNote", trackId: activeTrack.id, id: selectedNoteId });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeTrack.id, commitEdit, handleRedo, handleTogglePlay, handleUndo, selectedNoteId]);

  const handleAddNote = (pitch: number, startTick: number) => {
    commitEdit({
      type: "insert",
      trackId: activeTrack.id,
      select: true,
      notes: [
        {
          id: createStudioId("n"),
          pitch,
          startTick,
          durationTicks: noteDurationTicks,
          velocity: noteVelocity,
        },
      ],
    });
    auditionNote(activeTrack, pitch, noteVelocity);
  };
  const handleRemoveNote = (id: string) =>
    commitEdit({ type: "deleteNote", trackId: activeTrack.id, id });
  const handleMoveOrResizeNote = useCallback(
    (id: string, patch: { pitch: number; startTick: number; durationTicks: number }) => {
      commitEdit({ type: "note", trackId: activeTrack.id, id, patch });
    },
    [activeTrack.id, commitEdit],
  );
  const handleAddTrack = () => commitEdit({ type: "addTrack", id: createStudioId("trk") });
  const handleUpdateTrack = (trackId: string, patch: Partial<TrackFields>, group?: string) =>
    commitEdit({ type: "track", trackId, patch }, group);
  const handleDeleteTrack = (trackId: string) => commitEdit({ type: "deleteTrack", trackId });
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
    if (!save) clearTuneParameter();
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

  const deleteProject = async () => {
    const signal = startReplacement();
    try {
      const entries = await draft.remove(signal);
      if (signal.aborted) return;
      openDraft(createEmptyStudioProject(t(locale, "studioUntitled")), 0, entries, false);
    } catch {
      if (!signal.aborted) setTuneLoadError("studioProjectFailed");
    }
  };

  const handleUpdateSelectedNote = (patch: NoteChange, group?: string) => {
    if (selectedNoteId)
      commitEdit({ type: "note", trackId: activeTrack.id, id: selectedNoteId, patch }, group);
  };
  const selectedNote = activeTrack.notes.find((n) => n.id === selectedNoteId) ?? null;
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
    flushSync(() => {
      stopRecording();
      if (!saved) beginEdit();
    });
    return flush();
  }
  const rack = {
    tracks: project.tracks,
    activeId: activeTrack.id,
    canAdd: !!nextChannel,
    onAdd: () => {
      handleAddTrack();
      dismiss();
    },
    onSelect: (id: string) => {
      dispatch({ type: "selectTrack", id });
      dismiss();
    },
    onSettings: setSoundId,
    onUpdate: handleUpdateTrack,
    endGroup,
  };
  const notice =
    loadNoticeError ??
    (!canSave
      ? "studioStorageUnavailable"
      : saved === false
        ? "studioSaveFailed"
        : listFailed
          ? "studioProjectFailed"
          : null);
  return (
    <>
      <StudioHeader
        title={project.title}
        loading={loadingTune}
        saved={saved}
        saving={saving}
        onProjects={openProjectMenu}
        onImport={openImport}
        onExport={() => openOutput("export")}
        onPublish={() => openOutput("publish")}
        beforeSignIn={beforeSignIn}
        openTool={openTool}
      />
      <main id="body" className="workspace" tabIndex={-1}>
        <Transport
          status={status}
          recording={recording}
          canRecord={canRecord}
          loop={loop}
          connected={webMidi.connected}
          onRewind={() => seekTick(0)}
          onToggle={handleTogglePlay}
          onRecord={toggleRecord}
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
            seekSeconds={(time) => seekTick(tempoMap.secondsToTick(time))}
            commitEdit={commitEdit}
            endGroup={endGroup}
          />
        </Transport>
        {notice && (
          <p role="alert" className="notice">
            {t(locale, notice)}
          </p>
        )}
        {draft.copied && <output className="notice warn">{t(locale, "studioCopied")}</output>}
        {loadingTune && <output className="notice">{t(locale, "studioOpening")}</output>}
        {source && (!source.owner || source.owner === viewerId) && (
          <output className="notice">
            {t(locale, "loadedFrom")} {source.title}
          </output>
        )}
        {recording && <output className="notice rec">{t(locale, "recording")}</output>}
        <div className="area">
          <TrackRack {...rack} />
          <section
            className="roll"
            aria-label={t(locale, "roll")}
            style={
              {
                "--ink": getTrackColor(activeTrack.colorIndex),
                "--bars": project.bars,
                "--cells": project.bars * project.gridDivision,
              } as CSSProperties
            }
          >
            <Toolbar
              track={activeTrack}
              tools={editTools}
              grid={project.gridDivision}
              openTool={openTool}
            />
            <StudioPianoRoll
              key={editorKey + ":" + activeTrack.id}
              project={project}
              activeTrack={activeTrack}
              selectedNoteId={selectedNoteId}
              playheadTick={playheadTick}
              seekTarget={cursor}
              meter={position.meter}
              onSeek={seekTick}
              octaveOffset={octaveOffset}
              showGhostNotes={showGhostNotes}
              onSelectNote={(id) => dispatch({ type: "selectNote", id })}
              onAddNote={handleAddNote}
              onRemoveNote={handleRemoveNote}
              onMoveOrResizeNote={handleMoveOrResizeNote}
              onPreviewPitch={(pitch) => auditionNote(activeTrack, pitch, noteVelocity)}
            />
            <NoteEditor
              note={selectedNote}
              onEdit={handleUpdateSelectedNote}
              onRemove={handleRemoveNote}
              onSettings={() => setSoundId(activeTrack.id)}
              openTool={openTool}
              endGroup={endGroup}
            />
          </section>
        </div>
      </main>

      {tool && (tool.name !== "note" || selectedNote) && (
        <ToolPanel
          key={tool.name}
          title={t(locale, toolTitles[tool.name])}
          anchor={tool.anchor}
          onDismiss={dismiss}
        >
          {tool.name === "note" && selectedNote && (
            <NoteTools
              note={selectedNote}
              step={Math.max(1, Math.round(getStepTicks(project.ppq, project.gridDivision)))}
              end={totalTicks}
              onEdit={handleUpdateSelectedNote}
            />
          )}
          {tool.name === "actions" && (
            <div className="menu">
              <ToolItem
                icon="folder"
                label={t(locale, "studioProjects")}
                onClick={openProjectMenu}
              />
              <ToolItem icon="folder" label={t(locale, "importMid")} onClick={openImport} />
              <ToolItem
                icon="download"
                label={t(locale, "exportMid")}
                disabled={loadingTune}
                onClick={() => openOutput("export")}
              />
              <ToolItem
                icon="up"
                label={t(locale, "navUpload")}
                disabled={loadingTune}
                onClick={() => openOutput("publish")}
              />
              <ToolItem
                icon="waves"
                label={t(locale, "howTo")}
                onClick={() => openTool("help", tool.anchor)}
              />
            </div>
          )}
          {tool.name === "tracks" && <TrackRack {...rack} mini />}
          {tool.name === "grid" && (
            <>
              <GridOptions
                grid={project.gridDivision}
                onChange={(gridDivision) => {
                  commitEdit({ type: "project", patch: { gridDivision } });
                  dismiss();
                }}
              />
              <div className="stack">
                <label>
                  {t(locale, "noteLength")}
                  <select
                    value={noteDivision}
                    onChange={(e) => setNoteDivision(Number(e.target.value))}
                  >
                    {[16, 8, 4, 2].map((n) => (
                      <option key={n} value={n}>
                        1/{n}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t(locale, "velocity")} {noteVelocity}
                  <Slider
                    label={t(locale, "velocity")}
                    min={1}
                    max={127}
                    value={noteVelocity}
                    onChange={setNoteVelocity}
                  />
                </label>
              </div>
            </>
          )}
          {tool.name === "edit" && (
            <EditOptions
              tools={editTools}
              drums={activeTrack.isDrum}
              onProjects={openProjectMenu}
              onGrid={() => openTool("grid", tool.anchor)}
              onMidi={() => openTool("midi", tool.anchor)}
              onRewind={() => {
                seekTick(0);
                dismiss();
              }}
              onHelp={() => openTool("help", tool.anchor)}
            />
          )}
          {tool.name === "midi" && (
            <MidiInput
              midi={webMidi}
              canRecord={canRecord}
              recording={recording}
              quantize={quantize}
              onQuantize={setQuantize}
              onRecord={() => {
                toggleRecord();
                dismiss();
              }}
              onStop={stopRecording}
            />
          )}
          {tool.name === "help" && (
            <>
              <div className="info">
                <strong>{t(locale, "seek")}</strong>
                <p>{t(locale, "timeHelp")}</p>
              </div>
              <div className="info">
                <strong>{t(locale, "initialTempo")}</strong>
                <p>{t(locale, "tempoHint")}</p>
              </div>
              <div className="info">
                <strong>{t(locale, "roll")}</strong>
                <p>{t(locale, "dragOrTap")}</p>
              </div>
              <div className="info">
                <strong>{t(locale, "keyboardHelp")}</strong>
                <p>{t(locale, "gridHelp")}</p>
              </div>
              <div className="info">
                <strong>{t(locale, "trackList")}</strong>
                <p>{t(locale, "trackHelp")}</p>
              </div>
            </>
          )}
        </ToolPanel>
      )}
      {panel?.name === "projects" && (
        <ProjectMenu
          id={draft.id}
          title={project.title}
          entries={entries}
          canSave={canSave && !saved && !saving}
          canDelete={canSave && !!saved && !recording}
          canDuplicate={canSave}
          onTitle={updateTitle}
          endGroup={endGroup}
          onDismiss={dismiss}
          onImport={openImport}
          onNew={() => void replaceProject(createEmptyStudioProject(t(locale, "studioUntitled")))}
          onTemplate={() => void replaceProject(createDefaultStudioProject())}
          onSelect={(id) => void openLocalProject(id)}
          onSave={() => (saved === false ? void flush() : beginEdit())}
          onDuplicate={() =>
            void replaceProject({
              ...finishForOutput(),
              id: createStudioId("proj"),
              title: limitTitle(project.title + " (" + t(locale, "studioCopy") + ")"),
            })
          }
          onDelete={deleteProject}
        />
      )}
      {trackSettings && (
        <Dialog title={t(locale, "soundLevels")} onDismiss={() => setSoundId(null)}>
          <TrackSettings
            track={trackSettings}
            canDelete={project.tracks.length > 1}
            onDone={() => setSoundId(null)}
            commitEdit={commitEdit}
            endGroup={endGroup}
            onRemove={() => {
              handleDeleteTrack(trackSettings.id);
              setSoundId(null);
            }}
          />
        </Dialog>
      )}
      {panel?.name === "import" && (
        <ImportMidi
          onDismiss={dismiss}
          onProject={(next) => void replaceProject(next)}
          onError={setTuneLoadError}
        />
      )}
      {panel?.name === "export" && panel.editorKey === editorKey && (
        <ExportMidi project={panel.project} onDismiss={dismiss} />
      )}
      {panel?.name === "publish" && panel.editorKey === editorKey && (
        <Publish
          project={panel.project}
          key={JSON.stringify([editorKey, viewerId])}
          onDismiss={dismiss}
          beforeSignIn={beforeSignIn}
        />
      )}
    </>
  );
}
