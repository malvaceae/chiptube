"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { flushSync } from "react-dom";
import { usePublication } from "@/components/tunes/use-publication";
import { usePlaybackSession, usePlaybackStatus } from "@/components/playback/provider";
import { TimingFields } from "./timing-fields";
import { StudioHeader } from "./header";
import { ProjectMenu } from "./project-menu";
import { EditOptions, PianoTools } from "./piano-tools";
import { TrackList, TrackSettings } from "./track-list";
import { Dialog } from "@/components/ui/dialog";
import { measureAt } from "@/lib/studio/grid";
import { PlayButton } from "@/components/playback/controls";
import { Slider } from "@/components/ui/slider";
import { Icon } from "@/components/ui/icon";
import { StudioPianoRoll } from "./piano-roll";
import { loadTuneSong } from "@/components/playback/tune-session";
import { useCurrentUser } from "@/components/shell/current-user";
import { useLocale } from "@/components/shell/preferences";
import { useStudioPlayback } from "@/lib/studio/use-studio-playback";
import { t } from "@/lib/i18n";
import { createMidiSong, parseSmfDocumentBlob, type MidiDocument } from "@/lib/midi";
import { exportStudioMidi, type StudioMidiTarget } from "@/lib/studio/export";
import {
  audibleStudioTracks,
  nextStudioChannel,
  studioTempoMap,
  createDefaultStudioProject,
  createEmptyStudioProject,
  createStudioId,
  getTotalTicks,
  midiSongToStudioProject,
  type StudioProject,
  type StudioTrack,
} from "@/lib/studio/project";
import { loadStudioLibrary, type DraftInfo } from "@/lib/studio/storage";
import {
  restoreWorkspace,
  useStudioDrafts,
  type WorkspaceDrafts,
} from "@/lib/studio/use-studio-drafts";
import { editorReducer, openProject, type StudioEdit, type TrackFields } from "@/lib/studio/editor";
import type { StudioRecorder } from "@/lib/studio/recorder";
import { useWebMidi } from "@/lib/studio/use-web-midi";
import {
  publishFields,
  splitTags,
  MAX_TAGS_PER_TUNE,
  MAX_DESCRIPTION_LENGTH,
  MAX_TITLE_LENGTH,
  type TuneStatus,
} from "@/lib/validation/schemas";

interface StudioWorkspaceProps {
  initialTuneId?: string | null;
}

interface StudioImport {
  document: MidiDocument;
  title: string;
  signal: AbortSignal;
}

function clearTuneParameter() {
  const url = new URL(window.location.href);
  if (url.pathname !== "/studio" || !url.searchParams.has("tune")) return;
  url.searchParams.delete("tune");
  window.history.replaceState(null, "", url);
}

export function StudioWorkspace(props: StudioWorkspaceProps) {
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
    return <output className="p-4 text-sm text-text-muted">{t(locale, "loading")}</output>;
  return <StudioEditor {...props} library={library} />;
}

function StudioEditor({
  initialTuneId,
  library,
}: StudioWorkspaceProps & { library: WorkspaceDrafts | null }) {
  const { user, signIn, problem, loading: accountLoading } = useCurrentUser();
  const publication = usePublication(user?.id);
  const locale = useLocale();
  const [panel, setPanel] = useState<
    "projects" | "tracks" | "edit" | "midi" | "help" | "export" | null
  >(null);
  const [soundId, setSoundId] = useState<string | null>(null);
  const [cursor, setCursor] = useState({ tick: 0 });
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const initialLoad = useRef<AbortController | null>(null);
  const fileLoad = useRef<AbortController | null>(null);
  const [pendingImport, setPendingImport] = useState<StudioImport | null>(null);
  const cancelImport = useCallback(() => {
    fileLoad.current?.abort();
    fileLoad.current = null;
    setPendingImport(null);
  }, []);
  const recorder = useRef<StudioRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [quantize, setQuantize] = useState(true);
  const [editor, dispatch] = useReducer(editorReducer, library, (initial) =>
    openProject(initial?.project ?? createDefaultStudioProject()),
  );
  const { project, past, future, activeTrackId, selectedNoteId } = editor;
  const [edited, setEdited] = useState(Boolean(library?.recovery));
  const { draft, canSave, saving, saved, entries, activate, flush, listFailed } = useStudioDrafts(
    library,
    project,
    edited,
    closeRecording,
  );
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
  const [loadedFromTitle, setLoadedFromTitle] = useState<string | null>(null);
  const [tuneLoadError, setTuneLoadError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const loadNoticeError =
    tuneLoadError ?? (previewError || status.error ? t(locale, "playbackFailed") : null);
  useEffect(() => {
    if (initialTuneId && edited && saved) clearTuneParameter();
  }, [initialTuneId, edited, saved]);
  const [noteDivision, setNoteDivision] = useState(8);
  const noteDurationTicks = Math.max(1, Math.round((project.ppq * 4) / noteDivision));
  const lengthStep = Math.max(1, Math.round(project.ppq / 4));
  const [noteVelocity, setNoteVelocity] = useState<number>(105);
  const [octaveOffset, setOctaveOffset] = useState<number>(0);
  const [showGhostNotes, setShowGhostNotes] = useState<boolean>(true);
  const [loop, setLoop] = useState(true);
  const [exportAll, setExportAll] = useState(false);
  const hasExcludedTracks = useMemo(
    () => audibleStudioTracks(project.tracks).length < project.tracks.length,
    [project.tracks],
  );

  const [publishOpen, setPublishOpen] = useState(false);
  const [publishDescription, setPublishDescription] = useState("");
  const [publishTags, setPublishTags] = useState("chiptune, studio");
  const [publishStatus, setPublishStatus] = useState<TuneStatus>("published");
  const [publishError, setPublishError] = useState<string | null>(null);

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
    setEdited(true);
  }, [cancelImport]);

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
          const { detail, song } = await loadTuneSong(initialTuneId, signal, viewerId);
          if (signal.aborted) return;
          const imported = midiSongToStudioProject(song, `${detail.tune.title} (Remix)`);
          player.stop();
          setCursor({ tick: 0 });
          activate(imported);
          dispatch({ type: "open", project: imported });
          setEdited(false);
          setLoadedFromTitle(detail.tune.title);
        } catch {
          if (!signal.aborted) setTuneLoadError(t(locale, "playbackLoadingFailed"));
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
    initialTuneId,
    player,
    library?.recovery,
    loadingTune,
    accountLoading,
    viewerId,
    locale,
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

      if (!selectedNoteId || !target.closest(".roll-notes")) return;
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
    setLoadedFromTitle(null);
    setTuneLoadError(null);
    setPreviewError(null);
    if (publication.cancel()) setPublishOpen(false);
    setExportAll(false);
    setPublishDescription("");
    setPublishTags("chiptune, studio");
    setPublishStatus("published");
    setPublishError(null);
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
      if (!signal.aborted) setTuneLoadError(t(locale, "studioProjectFailed"));
    }
  };

  const deleteProject = async () => {
    const signal = startReplacement();
    try {
      const entries = await draft.remove(signal);
      if (signal.aborted) return;
      openDraft(createEmptyStudioProject(t(locale, "studioUntitled")), 0, entries, false);
    } catch {
      if (!signal.aborted) setTuneLoadError(t(locale, "studioProjectFailed"));
    }
  };

  const openImport = async ({ document, title, signal }: StudioImport, patternIndex?: number) => {
    if (signal.aborted) return;
    setPendingImport(null);
    try {
      const song = createMidiSong(document, { patternIndex });
      await replaceProject(midiSongToStudioProject(song, title), signal);
    } catch {
      if (!signal.aborted) setTuneLoadError(t(locale, "readMidiFailed"));
    }
  };

  const handleImportSmf = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const signal = startReplacement();
    try {
      const document = await parseSmfDocumentBlob(file, signal);
      if (signal.aborted) return;
      const request = { document, title: file.name.replace(/\.(mid|midi)$/i, ""), signal };
      if (document.format === 2) setPendingImport(request);
      else await openImport(request);
    } catch {
      if (!signal.aborted) setTuneLoadError(t(locale, "readMidiFailed"));
    }
  };

  const handleUpdateSelectedNote = (
    patch: { durationTicks?: number; velocity?: number },
    group?: string,
  ) => {
    if (selectedNoteId)
      commitEdit({ type: "note", trackId: activeTrack.id, id: selectedNoteId, patch }, group);
  };

  const prepareMidi = (target: StudioMidiTarget) => {
    const { bytes, notices } = exportStudioMidi(finishForOutput(), target);
    if (
      notices.length &&
      !window.confirm(
        [
          t(locale, "midiStudioInfo"),
          ...notices.map((key) => t(locale, key)),
          t(locale, target === "publish" ? "midiSend" : "midiProceed"),
        ].join("\n\n"),
      )
    )
      return null;
    return bytes;
  };

  const handleExportSmf = () => {
    let bytes;
    try {
      bytes = prepareMidi(exportAll ? "all" : "mix");
      if (!bytes) return;
    } catch {
      setTuneLoadError(t(locale, "exportFailed"));
      return;
    }
    const blob = new Blob([bytes], { type: "audio/midi" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.title.trim() || "chiptube-studio"}.mid`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePublish = async (e: FormEvent) => {
    e.preventDefault();
    setPublishError(null);
    if (publication.phase === "unknown") return publication.send();
    try {
      const fields = publishFields.safeParse({
        title: project.title,
        description: publishDescription,
        tags: splitTags(publishTags),
        status: publishStatus,
      });
      if (!fields.success) {
        const field = fields.error.issues[0].path[0];
        setPublishError(t(locale, field === "tags" ? "studioCheckTags" : "studioCheckTitle"));
        return;
      }
      const bytes = prepareMidi("publish");
      if (!bytes) return;
      await publication.send(new Blob([bytes], { type: "audio/midi" }), fields.data);
    } catch {
      setPublishError(t(locale, "publishFailed"));
    }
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
  const dismiss = () => setPanel(null);
  const trackSettings = project.tracks.find((track) => track.id === soundId);
  const canRecord = webMidi.devices.length > 0 && durationSeconds > 0;
  const trackList = (
    <TrackList
      tracks={project.tracks}
      activeId={activeTrack.id}
      canAdd={!!nextChannel}
      onAdd={() => {
        handleAddTrack();
        dismiss();
      }}
      onSelect={(id) => {
        dispatch({ type: "selectTrack", id });
        dismiss();
      }}
      onSettings={(id) => {
        dismiss();
        setSoundId(id);
      }}
      onUpdate={handleUpdateTrack}
      endGroup={endGroup}
    />
  );
  const recordLabel = t(
    locale,
    recording ? "studioStopRecording" : canRecord ? "studioRecord" : "recordOptions",
  );
  const inputOptions = (
    <>
      {webMidi.supported === null ? (
        <output>{t(locale, "checkingWebMidi")}</output>
      ) : webMidi.supported ? (
        <>
          <button type="button" className="button" onClick={() => void webMidi.connect()}>
            {webMidi.connected && <Icon name="check" />}
            {t(locale, webMidi.connected ? "midiConnected" : "connectWebMidi")}
          </button>
          {webMidi.connected && (
            <p className="text-sm text-text-muted">
              {webMidi.devices.length
                ? webMidi.devices.map((device) => device.name).join(", ")
                : t(locale, "noMidiDevice")}
            </p>
          )}
          {webMidi.error && (
            <p role="alert" className="text-danger">
              {t(locale, "midiInputFailed")}
            </p>
          )}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={quantize}
              onChange={(event) => {
                stopRecording();
                setQuantize(event.currentTarget.checked);
              }}
            />
            {t(locale, "studioQuantize")}
          </label>
          <button
            type="button"
            className="button button-record"
            disabled={!recording && !canRecord}
            onClick={() => {
              toggleRecord();
              dismiss();
            }}
          >
            <Icon name={recording ? "stop" : "record"} />
            {t(locale, recording ? "studioStopRecording" : "studioRecord")}
          </button>
        </>
      ) : (
        <p className="text-sm text-text-muted">{t(locale, "webMidiUnsupported")}</p>
      )}
    </>
  );

  return (
    <>
      <StudioHeader
        title={project.title}
        saved={saved}
        saving={saving}
        onProjects={() => setPanel("projects")}
        onImport={() => importInputRef.current?.click()}
        onExport={() => (hasExcludedTracks ? setPanel("export") : handleExportSmf())}
        onPublish={() => {
          stopRecording();
          setPublishOpen(true);
        }}
      />
      <input
        ref={importInputRef}
        type="file"
        accept=".mid,.midi,audio/midi,audio/x-midi"
        onChange={(event) => void handleImportSmf(event)}
        hidden
      />
      <main className="workspace" id="content" tabIndex={-1}>
        <div className="transport-bar">
          <div className="transport-buttons">
            <button
              type="button"
              className="button button-icon button-quiet rewind"
              aria-label={t(locale, "beginning")}
              title={t(locale, "beginning")}
              onClick={() => seekTick(0)}
            >
              <Icon name="back" />
            </button>
            <PlayButton locale={locale} status={status} onClick={handleTogglePlay} />
            <button
              type="button"
              className="button button-icon button-quiet button-record"
              aria-pressed={recording}
              aria-label={recordLabel}
              title={recordLabel}
              onClick={() => (recording || canRecord ? toggleRecord() : setPanel("midi"))}
            >
              <Icon name={recording ? "stop" : "record"} size={15} />
            </button>
            <button
              type="button"
              className="button button-icon button-quiet"
              aria-pressed={loop}
              aria-label={t(locale, "loop")}
              title={t(locale, "loop")}
              onClick={() => {
                stopRecording();
                player.setLoop(!loop);
                setLoop(!loop);
              }}
            >
              <Icon name="loop" />
            </button>
          </div>
          <TimingFields
            key={draft.id}
            project={project}
            position={position}
            seconds={seconds}
            duration={durationSeconds}
            seekTick={seekTick}
            seekSeconds={(time) => seekTick(tempoMap.secondsToTick(time))}
            commitEdit={commitEdit}
            endGroup={endGroup}
          />
          <div className="transport-space" />
          <button type="button" className="button midi-input" onClick={() => setPanel("midi")}>
            {webMidi.connected && <Icon name="check" />}
            {t(locale, "midiInput")}
          </button>
          <button
            type="button"
            className="button button-icon button-quiet edit-settings"
            aria-label={t(locale, "editOptions")}
            title={t(locale, "editOptions")}
            onClick={() => setPanel("edit")}
          >
            <Icon name="mixer" />
          </button>
        </div>
        {draft.copied && (
          <output className="studio-notice text-warning">{t(locale, "studioCopied")}</output>
        )}
        {listFailed && (
          <p role="alert" className="studio-notice text-danger">
            {t(locale, "studioProjectFailed")}
          </p>
        )}
        {(!canSave || saved === false) && (
          <p className="studio-notice text-danger" role="alert">
            {t(locale, !canSave ? "studioStorageUnavailable" : "studioSaveFailed")}
          </p>
        )}
        {loadingTune && <output className="studio-notice">{t(locale, "studioOpening")}</output>}
        {loadedFromTitle && (
          <output className="studio-notice text-accent">
            {t(locale, "loadedFrom")} {loadedFromTitle}
          </output>
        )}
        {loadNoticeError && (
          <p role="alert" className="studio-notice text-danger">
            {loadNoticeError}
          </p>
        )}
        {recording && (
          <output className="studio-notice text-danger">{t(locale, "recording")}</output>
        )}

        <div className="studio-area">
          <aside className="track-rack" aria-label={t(locale, "trackList")}>
            {trackList}
          </aside>
          <section className="piano-editor" aria-label={t(locale, "roll")}>
            <PianoTools
              track={activeTrack}
              tools={editTools}
              grid={project.gridDivision}
              onTracks={() => setPanel("tracks")}
              onOptions={() => setPanel("edit")}
              onGrid={(gridDivision) => commitEdit({ type: "project", patch: { gridDivision } })}
            />
            <StudioPianoRoll
              key={draft.id + ":" + activeTrack.id}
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
              onPreviewPitch={(pitch) => void auditionNote(activeTrack, pitch, noteVelocity)}
            />
            <div className="roll-footer">
              {selectedNote ? (
                <>
                  <button
                    type="button"
                    className="button button-compact"
                    aria-label={t(locale, "shorten")}
                    disabled={selectedNote.durationTicks <= 1}
                    onClick={() =>
                      handleUpdateSelectedNote({
                        durationTicks: Math.max(1, selectedNote.durationTicks - lengthStep),
                      })
                    }
                  >
                    <Icon name="minus" size={14} />
                  </button>
                  <button
                    type="button"
                    className="button button-compact"
                    aria-label={t(locale, "lengthen")}
                    disabled={selectedNote.startTick + selectedNote.durationTicks >= totalTicks}
                    onClick={() =>
                      handleUpdateSelectedNote({
                        durationTicks: Math.min(
                          totalTicks - selectedNote.startTick,
                          selectedNote.durationTicks + lengthStep,
                        ),
                      })
                    }
                  >
                    <Icon name="plus" size={14} />
                  </button>
                  <Slider
                    label={t(locale, "velocity")}
                    min={1}
                    max={127}
                    value={selectedNote.velocity}
                    onCommit={endGroup}
                    onChange={(velocity) => handleUpdateSelectedNote({ velocity }, "velocity")}
                  />
                  <span className="font-mono">{selectedNote.velocity}</span>
                  <button
                    type="button"
                    className="button button-compact button-quiet text-danger"
                    onClick={() => handleRemoveNote(selectedNote.id)}
                  >
                    {t(locale, "delete")}
                  </button>
                </>
              ) : (
                <>
                  <span className="text-text-muted">{t(locale, "placeNote")}</span>
                  <button
                    type="button"
                    className="button button-compact"
                    onClick={() => setSoundId(activeTrack.id)}
                  >
                    {t(locale, "soundLevels")}
                  </button>
                </>
              )}
              <button
                type="button"
                className="button button-compact button-quiet help-button"
                onClick={() => setPanel("help")}
              >
                {t(locale, "howTo")}
              </button>
            </div>
          </section>
        </div>
      </main>
      {panel === "projects" && (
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
          onNew={() => void replaceProject(createEmptyStudioProject(t(locale, "studioUntitled")))}
          onTemplate={() => void replaceProject(createDefaultStudioProject())}
          onSelect={(id) => void openLocalProject(id)}
          onSave={() => (saved === false ? void flush() : beginEdit())}
          onDuplicate={() =>
            void replaceProject({
              ...finishForOutput(),
              id: createStudioId("proj"),
              title: (project.title + " (" + t(locale, "studioCopy") + ")").slice(
                0,
                MAX_TITLE_LENGTH,
              ),
            })
          }
          onDelete={deleteProject}
        />
      )}
      {panel === "tracks" && (
        <Dialog
          title={t(locale, "selectTrack")}
          closeLabel={t(locale, "close")}
          onDismiss={dismiss}
        >
          <div className="track-dialog">{trackList}</div>
        </Dialog>
      )}
      {trackSettings && (
        <Dialog
          title={t(locale, "soundLevels")}
          closeLabel={t(locale, "close")}
          onDismiss={() => setSoundId(null)}
        >
          <TrackSettings
            track={trackSettings}
            canDelete={project.tracks.length > 1}
            commitEdit={commitEdit}
            endGroup={endGroup}
            onRemove={() => {
              handleDeleteTrack(trackSettings.id);
              setSoundId(null);
            }}
          />
        </Dialog>
      )}
      {panel === "midi" && (
        <Dialog
          title={t(locale, "recordOptions")}
          closeLabel={t(locale, "close")}
          onDismiss={dismiss}
        >
          {inputOptions}
        </Dialog>
      )}
      {panel === "edit" && (
        <Dialog
          title={t(locale, "editOptions")}
          closeLabel={t(locale, "close")}
          onDismiss={dismiss}
        >
          <EditOptions
            tools={editTools}
            drums={activeTrack.isDrum}
            division={noteDivision}
            velocity={noteVelocity}
            onDivision={setNoteDivision}
            onVelocity={setNoteVelocity}
          />
          <button type="button" className="button" onClick={() => seekTick(0)}>
            {t(locale, "beginning")}
          </button>
          <button type="button" className="button" onClick={() => setPanel("midi")}>
            {t(locale, "midiInput")}
          </button>
          <button type="button" className="button button-quiet" onClick={() => setPanel("help")}>
            {t(locale, "howTo")}
          </button>
        </Dialog>
      )}
      {panel === "help" && (
        <Dialog title={t(locale, "howTo")} closeLabel={t(locale, "close")} onDismiss={dismiss}>
          <p>{t(locale, "keyPreview")}</p>
          <p>{t(locale, "editNotes")}</p>
          <p>{t(locale, "dragOrTap")}</p>
          <p>{t(locale, "tempoHint")}</p>
          <p>{t(locale, "studioHint")}</p>
          <span className="font-mono text-xs text-text-muted">
            {t(locale, "voices")} {status.activeVoices}
          </span>
          <button type="button" className="button" onClick={() => setPanel("edit")}>
            {t(locale, "editOptions")}
          </button>
        </Dialog>
      )}
      {panel === "export" && (
        <Dialog title={t(locale, "exportMid")} closeLabel={t(locale, "close")} onDismiss={dismiss}>
          <label className="grid gap-1.5">
            {t(locale, "midiScope")}
            <select
              className="field"
              value={exportAll ? "all" : "mix"}
              onChange={(e) => setExportAll(e.currentTarget.value === "all")}
            >
              <option value="mix">{t(locale, "midiMix")}</option>
              <option value="all">{t(locale, "midiAll")}</option>
            </select>
          </label>
          <p>{t(locale, "midiStudioInfo")}</p>
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              dismiss();
              handleExportSmf();
            }}
          >
            {t(locale, "exportMid")}
          </button>
        </Dialog>
      )}
      {pendingImport && (
        <Dialog
          title={t(locale, "midiChoosePattern")}
          closeLabel={t(locale, "cancel")}
          onDismiss={cancelImport}
        >
          <select
            className="field"
            aria-label={t(locale, "midiChoosePattern")}
            value=""
            onChange={(event) => void openImport(pendingImport, Number(event.currentTarget.value))}
          >
            <option value="" disabled>
              {t(locale, "midiChoosePattern")}
            </option>
            {pendingImport.document.tracks.map((_, index) => (
              <option key={index} value={index}>
                {t(locale, "midiPattern")} {index + 1}
              </option>
            ))}
          </select>
        </Dialog>
      )}
      {publishOpen && (
        <Dialog
          title={t(locale, "publishToChipTube")}
          closeLabel={t(locale, "close")}
          locked={publication.phase === "committing"}
          onDismiss={() => {
            if (publication.phase === "unknown" || publication.cancel()) setPublishOpen(false);
          }}
        >
          {accountLoading || problem || user?.deleting ? (
            <output>{t(locale, problem ?? (accountLoading ? "loading" : "removalPending"))}</output>
          ) : !user ? (
            <div className="mt-4 space-y-4 text-center">
              <p className="text-sm text-text-muted">{t(locale, "studioSignInToPublish")}</p>
              <button type="button" onClick={signIn} className="button button-primary">
                {t(locale, "signIn")}
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void handlePublish(e)} className="space-y-3">
              <div>
                <label htmlFor="pub-title" className="block text-xs font-medium text-text">
                  {t(locale, "fieldTitle")}
                </label>
                <input
                  id="pub-title"
                  disabled={publication.locked}
                  type="text"
                  required
                  maxLength={MAX_TITLE_LENGTH}
                  value={project.title}
                  onChange={(e) => updateTitle(e.target.value)}
                  onBlur={endGroup}
                  className="field mt-1 w-full"
                />
              </div>

              <div>
                <label htmlFor="pub-desc" className="block text-xs font-medium text-text">
                  {t(locale, "fieldDescription")}
                </label>
                <textarea
                  id="pub-desc"
                  rows={3}
                  maxLength={MAX_DESCRIPTION_LENGTH}
                  disabled={publication.locked}
                  value={publishDescription}
                  onChange={(e) => setPublishDescription(e.target.value)}
                  placeholder={t(locale, "studioDescPlaceholder")}
                  className="field mt-1 w-full"
                />
              </div>

              <div>
                <label htmlFor="pub-tags" className="block text-xs font-medium text-text">
                  {t(locale, "fieldTags")} ({splitTags(publishTags).length}/{MAX_TAGS_PER_TUNE})
                </label>
                <input
                  id="pub-tags"
                  type="text"
                  disabled={publication.locked}
                  value={publishTags}
                  onChange={(e) => setPublishTags(e.target.value)}
                  className="field mt-1 w-full"
                />
              </div>

              <div>
                <label htmlFor="pub-status" className="block text-xs font-medium text-text">
                  {t(locale, "fieldVisibility")}
                </label>
                <select
                  id="pub-status"
                  disabled={publication.locked}
                  value={publishStatus}
                  onChange={(e) =>
                    setPublishStatus(e.target.value === "draft" ? "draft" : "published")
                  }
                  className="field mt-1 w-full"
                >
                  <option value="published">{t(locale, "visibilityPublic")}</option>
                  <option value="draft">{t(locale, "visibilityDraft")}</option>
                </select>
              </div>

              {(publishError || publication.error) && (
                <p role="alert" className="text-xs text-danger">
                  {publishError || publication.error}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={publication.phase === "committing" || publication.phase === "unknown"}
                  onClick={() => {
                    if (publication.cancel()) setPublishOpen(false);
                  }}
                  className="button"
                >
                  {t(locale, "cancel")}
                </button>
                <button type="submit" disabled={publication.busy} className="button button-primary">
                  {publication.phase === "unknown"
                    ? t(locale, "checkUpload")
                    : publication.phase === "committing"
                      ? t(locale, "finalizing")
                      : publication.busy
                        ? t(locale, "uploading")
                        : t(locale, publishStatus === "draft" ? "saveDraft" : "publishTune")}
                </button>
              </div>
            </form>
          )}
        </Dialog>
      )}
    </>
  );
}
