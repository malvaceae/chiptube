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
import { PlayButton, ChannelButtons } from "@/components/playback/controls";
import { Slider } from "@/components/ui/slider";
import { Icon } from "@/components/ui/icon";
import { StudioPianoRoll } from "./piano-roll";
import { loadTuneSong } from "@/components/playback/tune-session";
import { useCurrentUser } from "@/components/shell/current-user";
import { useLocale } from "@/components/shell/preferences";
import { useStudioPlayback } from "@/lib/studio/use-studio-playback";
import { getTrackColor } from "@/components/ui/track-color";
import { formatSeconds } from "@/lib/format";
import { t } from "@/lib/i18n";
import {
  createMidiSong,
  getGmInstrumentName,
  parseSmfDocumentBlob,
  type MidiDocument,
} from "@/lib/midi";
import { exportStudioMidi, type StudioMidiTarget } from "@/lib/studio/export";
import {
  audibleStudioTracks,
  nextStudioChannel,
  studioTempoMap,
  STUDIO_PRESET_OPTIONS,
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
  const loadNoticeError = tuneLoadError ?? previewError ?? status.error?.message;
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

  // Publish モーダル状態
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
  const durationSeconds = tempoMap.tickToSeconds(getTotalTicks(project));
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
          activate(imported);
          dispatch({ type: "open", project: imported });
          setEdited(false);
          setLoadedFromTitle(detail.tune.title);
        } catch (err: unknown) {
          if (!signal.aborted)
            setTuneLoadError(
              err instanceof Error ? err.message : "Failed to load tune into Studio.",
            );
        } finally {
          if (!signal.aborted) setLoadingTune(false);
        }
      })();
    }
    return () => {
      controller.abort();
    };
  }, [activate, initialTuneId, player, library?.recovery, loadingTune, accountLoading, viewerId]);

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

  const handleTogglePlay = useCallback(() => {
    const { playing, starting } = player.getSnapshot();
    if (playing || starting) {
      stopRecording();
      player.stop();
      return;
    }
    playProject();
  }, [player, playProject, stopRecording]);

  const toggleRecord = () => {
    if (recorder.current) {
      stopRecording();
      if (player.getSnapshot().starting) player.stop();
      return;
    }
    initialLoad.current?.abort();
    cancelImport();
    setLoadingTune(false);
    startRecording(quantize);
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
        target.closest("dialog, input, textarea, select")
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

      if (!selectedNoteId) return;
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
    if (!window.confirm(t(locale, "studioConfirmDelete"))) return;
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
    } catch (err: unknown) {
      if (!signal.aborted)
        window.alert(err instanceof Error ? err.message : "Failed to import MIDI file.");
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
    } catch (err: unknown) {
      if (!signal.aborted)
        window.alert(err instanceof Error ? err.message : "Failed to import MIDI file.");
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
    } catch (err: unknown) {
      window.alert(err instanceof Error ? err.message : "Failed to export MIDI file.");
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
    } catch (err: unknown) {
      setPublishError(err instanceof Error ? err.message : "Failed to publish from Studio.");
    }
  };

  const selectedNote = activeTrack.notes.find((n) => n.id === selectedNoteId) ?? null;
  const isDrumActive = activeTrack.isDrum;

  return (
    <div className="flex flex-1 flex-col bg-canvas lg:h-[calc(100dvh-var(--header-height))] lg:overflow-y-auto">
      {/* 上部DAWトランスポートバー */}
      <div className="shrink-0 border-b border-border bg-surface px-3 py-2 sm:px-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="rounded-control border border-border bg-elevated px-2 py-0.5 text-xs font-semibold tracking-wider text-accent">
              Studio
            </span>
            <input
              type="text"
              value={project.title}
              maxLength={MAX_TITLE_LENGTH}
              aria-label={t(locale, "projectTitle")}
              onChange={(e) => updateTitle(e.target.value)}
              onBlur={endGroup}
              className="field w-44 font-medium sm:w-56"
            />
            {(saved || saving) && (
              <output className="font-mono text-xs text-success">
                {t(locale, saving ? "studioSaving" : "studioSaved")}
              </output>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
            {entries.length > 0 && (
              <select
                aria-label={t(locale, "studioProjects")}
                className="field w-56"
                value={entries.some((entry) => entry.id === draft.id) ? draft.id : ""}
                onChange={(e) => void openLocalProject(e.target.value)}
              >
                <option value="" disabled>
                  {t(locale, "studioProjects")}
                </option>
                {entries.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.title || t(locale, "studioUntitled")} ·{" "}
                    {new Date(entry.updatedAt).toLocaleString(locale)}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="button button-quiet button-compact"
              onClick={() =>
                void replaceProject(createEmptyStudioProject(t(locale, "studioUntitled")))
              }
            >
              {t(locale, "studioNew")}
            </button>
            {canSave && (
              <>
                <button
                  type="button"
                  className="button button-quiet button-compact"
                  onClick={() =>
                    void replaceProject({
                      ...finishForOutput(),
                      id: createStudioId("proj"),
                      title: (project.title + " (" + t(locale, "studioCopy") + ")").slice(
                        0,
                        MAX_TITLE_LENGTH,
                      ),
                    })
                  }
                >
                  {t(locale, "studioDuplicate")}
                </button>
                {!saved && !saving && (
                  <button
                    type="button"
                    className="button button-quiet button-compact"
                    onClick={() => (saved === false ? void flush() : beginEdit())}
                  >
                    {t(locale, "save")}
                  </button>
                )}
                {saved && !recording && (
                  <button
                    type="button"
                    className="button button-danger button-compact"
                    onClick={() => void deleteProject()}
                  >
                    {t(locale, "delete")}
                  </button>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <PlayButton locale={locale} status={status} mode="studio" onClick={handleTogglePlay} />
            <button
              type="button"
              aria-pressed={recording}
              disabled={!recording && (!webMidi.devices.length || durationSeconds <= 0)}
              aria-label={t(locale, recording ? "studioStopRecording" : "studioRecord")}
              title={t(locale, recording ? "studioStopRecording" : "studioRecord")}
              onClick={toggleRecord}
              className="button button-record px-2"
            >
              <Icon name={recording ? "stop" : "record"} />
              {recording && <span>{t(locale, "recording")}</span>}
            </button>
            {webMidi.devices.length > 0 && (
              <label className="flex items-center gap-1 text-xs text-text-muted">
                <input
                  type="checkbox"
                  checked={quantize}
                  onChange={(e) => {
                    stopRecording();
                    setQuantize(e.target.checked);
                  }}
                />
                {t(locale, "studioQuantize")}
              </label>
            )}

            <button
              type="button"
              onClick={() => {
                stopRecording();
                const next = !loop;
                setLoop(next);
                player.setLoop(next);
              }}
              aria-pressed={loop}
              aria-label={t(locale, "loop")}
              title={t(locale, "loop")}
              className="button button-icon"
            >
              <Icon name="loop" />
            </button>

            <span className="inline-flex min-h-(--control-height) flex-wrap items-center gap-1 rounded-control border border-border bg-canvas px-2 font-mono text-sm font-semibold text-accent">
              {formatSeconds(status.currentTime)}{" "}
              <span className="text-text-muted">/ {formatSeconds(durationSeconds)}</span>
            </span>
            <TimingFields
              locale={locale}
              project={project}
              commitEdit={commitEdit}
              endGroup={endGroup}
              noteDivision={noteDivision}
              setNoteDivision={setNoteDivision}
              noteVelocity={noteVelocity}
              setNoteVelocity={setNoteVelocity}
            />
          </div>

          {/* 右側アクション */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={past.length === 0}
              onClick={handleUndo}
              aria-label={t(locale, "undo")}
              title={`${t(locale, "undo")} (Ctrl+Z)`}
              className="button button-icon"
            >
              <Icon name="undo" />
            </button>
            <button
              type="button"
              disabled={future.length === 0}
              onClick={handleRedo}
              aria-label={t(locale, "redo")}
              title={`${t(locale, "redo")} (Ctrl+Shift+Z)`}
              className="button button-icon"
            >
              <Icon name="redo" />
            </button>

            <input
              ref={importInputRef}
              type="file"
              accept=".mid,.midi,audio/midi,audio/x-midi"
              onChange={(e) => void handleImportSmf(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="button"
            >
              {t(locale, "importMid")}
            </button>
            {pendingImport && (
              <>
                <select
                  aria-label={t(locale, "midiChoosePattern")}
                  value=""
                  onChange={(e) => void openImport(pendingImport, Number(e.target.value))}
                  className="field"
                >
                  <option disabled value="">
                    {t(locale, "midiChoosePattern")}
                  </option>
                  {pendingImport.document.tracks.map((_, index) => (
                    <option value={index} key={index}>
                      {t(locale, "midiPattern")} {index + 1}
                    </option>
                  ))}
                </select>
                <button type="button" onClick={cancelImport} className="button button-quiet">
                  {t(locale, "cancel")}
                </button>
              </>
            )}
            {hasExcludedTracks && (
              <select
                aria-label={t(locale, "midiScope")}
                value={exportAll ? "all" : "mix"}
                onChange={(e) => setExportAll(e.target.value === "all")}
                className="field"
              >
                <option value="mix">{t(locale, "midiMix")}</option>
                <option value="all">{t(locale, "midiAll")}</option>
              </select>
            )}
            <button
              type="button"
              title={t(locale, "midiStudioInfo")}
              onClick={handleExportSmf}
              className="button"
            >
              {t(locale, "exportMid")}
            </button>
            <button
              type="button"
              onClick={() => {
                stopRecording();
                setPublishOpen(true);
              }}
              className="button button-primary"
            >
              {t(locale, "publishToChipTube")}
            </button>
          </div>
        </div>

        {draft.copied && (
          <output className="mt-2 text-xs text-text-muted">{t(locale, "studioCopied")}</output>
        )}
        {listFailed && (
          <p role="alert" className="mt-2 text-xs text-danger">
            {t(locale, "studioProjectFailed")}
          </p>
        )}
        {(!canSave || saved === false) && (
          <p className="mt-2 text-xs text-danger" role="alert">
            {t(locale, canSave ? "studioSaveFailed" : "studioStorageUnavailable")}
          </p>
        )}
        {(loadingTune || loadedFromTitle || loadNoticeError) && (
          <div className="mt-2 flex items-center justify-between border-t border-border pt-1.5 text-xs">
            {loadingTune && <output>{t(locale, "loading")}</output>}
            {loadedFromTitle && (
              <span className="font-mono text-accent">
                {t(locale, "loadedFrom")} {loadedFromTitle}
              </span>
            )}
            {loadNoticeError && <span className="text-danger">{loadNoticeError}</span>}
          </div>
        )}
      </div>

      {/* メイン2ペイン: 左トラックラック ＋ 右全面ピアノロール */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* 左トラックラック */}
        <aside className="flex w-full shrink-0 flex-col border-b border-border bg-surface lg:w-72 lg:border-r lg:border-b-0">
          <div className="flex items-center justify-between border-b border-border px-3 py-2">
            <h2 className="font-mono text-xs font-semibold text-text-muted">
              {t(locale, "statTracks")} ({project.tracks.length})
            </h2>
            <button
              type="button"
              disabled={!nextChannel}
              onClick={handleAddTrack}
              className="button button-compact"
            >
              {t(locale, "addTrack")}
            </button>
          </div>

          <div className="max-h-60 divide-y divide-border overflow-y-auto lg:max-h-none lg:flex-1">
            {project.tracks.map((track) => {
              const isActive = track.id === activeTrack.id;
              const color = getTrackColor(track.colorIndex);
              const presetIdx = STUDIO_PRESET_OPTIONS.findIndex(
                (opt) =>
                  opt.synthMode === track.synthMode &&
                  (opt.synthMode === "psg"
                    ? opt.psgWaveform === track.psgWaveform
                    : track.bank === 0 &&
                      Boolean(opt.isDrum) === track.isDrum &&
                      opt.program === track.program),
              );

              return (
                <div
                  key={track.id}
                  style={isActive ? { boxShadow: `inset 3px 0 0 ${color}` } : undefined}
                  className={`space-y-2 p-2.5 transition-colors ${
                    isActive ? "bg-elevated" : "bg-surface hover:bg-canvas/50"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        dispatch({ type: "selectTrack", id: track.id });
                      }}
                      aria-pressed={isActive}
                      className="button button-quiet min-w-0 flex-1 justify-start gap-2 px-1 text-left"
                    >
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: color, opacity: track.muted ? 0.25 : 1 }}
                        aria-hidden="true"
                      />
                      <span className="truncate text-xs font-semibold text-text">{track.name}</span>
                    </button>

                    <div className="flex items-center gap-1">
                      <ChannelButtons
                        locale={locale}
                        name={track.name}
                        muted={track.muted}
                        solo={track.solo}
                        onMute={() => handleUpdateTrack(track.id, { muted: !track.muted })}
                        onSolo={() => handleUpdateTrack(track.id, { solo: !track.solo })}
                      />
                      {project.tracks.length > 1 && (
                        <button
                          type="button"
                          aria-label={`${t(locale, "removeTrack")} ${track.name}`}
                          onClick={() => handleDeleteTrack(track.id)}
                          className="button button-icon button-quiet hover:text-danger"
                        >
                          <Icon name="close" />
                        </button>
                      )}
                    </div>
                  </div>

                  <select
                    aria-label={`${t(locale, "instrument")} ${track.name}`}
                    value={presetIdx}
                    onChange={(e) => {
                      const opt = STUDIO_PRESET_OPTIONS[Number(e.target.value)];
                      if (!opt) return;
                      commitEdit({ type: "instrument", trackId: track.id, preset: opt });
                    }}
                    className="field w-full"
                  >
                    {presetIdx < 0 && (
                      <option value={-1} disabled>
                        SF2: {getGmInstrumentName(track.program, track.isDrum)} ({track.program})
                        {track.bank !== 0 && ` · Bank ${track.bank}`}
                      </option>
                    )}
                    {STUDIO_PRESET_OPTIONS.map((opt, idx) => (
                      <option key={opt.label} value={idx}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  <div className="flex items-center justify-between gap-2 font-mono text-xs text-text-muted">
                    <span>
                      {track.port ? `P${track.port + 1} ` : ""}
                      {`CH${String(track.channel + 1).padStart(2, "0")}`} · {track.notes.length}N
                    </span>
                    <div className="flex flex-1 items-center gap-3">
                      {(["volume", "pan"] as const).map((key) => (
                        <label key={key} className="flex min-w-0 flex-1 items-center gap-1">
                          {key === "volume" ? "V" : "P"}
                          <Slider
                            className="w-full"
                            label={`${t(locale, key)} ${track.name}`}
                            max={127}
                            value={track[key]}
                            onCommit={endGroup}
                            onChange={(value) =>
                              handleUpdateTrack(track.id, { [key]: value }, `${key}-${track.id}`)
                            }
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Web MIDI 接続パネル (サイドバー下部) */}
          <div className="border-t border-border bg-canvas px-3 py-2 text-xs">
            {webMidi.supported === null ? (
              <span className="font-mono text-text-muted">{t(locale, "checkingWebMidi")}</span>
            ) : webMidi.supported ? (
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => void webMidi.connect()}
                  className="button w-full"
                >
                  <span
                    className={`size-1.5 rounded-full ${
                      webMidi.connected && webMidi.devices.length > 0
                        ? "bg-success"
                        : webMidi.connected
                          ? "bg-warning"
                          : "bg-border"
                    }`}
                    aria-hidden="true"
                  />
                  {webMidi.connected ? t(locale, "midiConnected") : t(locale, "connectWebMidi")}
                </button>
                {webMidi.connected && (
                  <p className="truncate font-mono text-xs text-text-muted">
                    {webMidi.devices.length > 0
                      ? webMidi.devices.map((d) => d.name).join(", ")
                      : t(locale, "noMidiDevice")}
                  </p>
                )}
                {webMidi.error && <p className="text-xs text-danger">{webMidi.error}</p>}
              </div>
            ) : (
              <p className="text-xs leading-relaxed text-text-muted">
                {t(locale, "webMidiUnsupported")}
              </p>
            )}
          </div>
        </aside>

        {/* 右側メイン: ピアノロール + ツールバー + ステータスバー */}
        <div className="flex min-h-[420px] min-w-0 flex-1 flex-col">
          {/* ピアノロール上部ミニバー */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="size-2 rounded-full"
                style={{ backgroundColor: getTrackColor(activeTrack.colorIndex) }}
                aria-hidden="true"
              />
              <span className="font-semibold text-text">{activeTrack.name}</span>

              {!isDrumActive && (
                <div className="flex items-center gap-1 rounded-control border border-border bg-canvas px-1 py-0.5 font-mono text-xs">
                  <button
                    type="button"
                    disabled={octaveOffset <= -4}
                    onClick={() => setOctaveOffset((o) => Math.max(-4, o - 1))}
                    className="button button-compact"
                    aria-label={t(locale, "octaveDown")}
                  >
                    OCT-
                  </button>
                  <span className="px-1 text-text">
                    {octaveOffset >= 0 ? `+${octaveOffset}` : octaveOffset}
                  </span>
                  <button
                    type="button"
                    disabled={octaveOffset >= 4}
                    onClick={() => setOctaveOffset((o) => Math.min(4, o + 1))}
                    className="button button-compact"
                    aria-label={t(locale, "octaveUp")}
                  >
                    OCT+
                  </button>
                </div>
              )}

              {!isDrumActive && (
                <button
                  type="button"
                  onClick={() => setShowGhostNotes((v) => !v)}
                  className="button button-compact"
                  aria-pressed={showGhostNotes}
                >
                  {t(locale, "ghost")}
                </button>
              )}
            </div>

            {selectedNote && (
              <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                <button
                  type="button"
                  disabled={selectedNote.durationTicks <= 1}
                  onClick={() =>
                    handleUpdateSelectedNote({
                      durationTicks: Math.max(1, selectedNote.durationTicks - lengthStep),
                    })
                  }
                  className="button button-compact"
                >
                  {t(locale, "shorten")}
                </button>
                <button
                  type="button"
                  disabled={
                    selectedNote.startTick + selectedNote.durationTicks >= getTotalTicks(project)
                  }
                  onClick={() =>
                    handleUpdateSelectedNote({
                      durationTicks: Math.min(
                        getTotalTicks(project) - selectedNote.startTick,
                        selectedNote.durationTicks + lengthStep,
                      ),
                    })
                  }
                  className="button button-compact"
                >
                  {t(locale, "lengthen")}
                </button>
                <label className="flex items-center gap-1 text-text-muted">
                  {t(locale, "velocity")}
                  <Slider
                    className="w-20"
                    label={t(locale, "velocity")}
                    min={1}
                    max={127}
                    value={selectedNote.velocity}
                    onCommit={endGroup}
                    onChange={(velocity) => handleUpdateSelectedNote({ velocity }, "velocity")}
                  />
                  <span>{selectedNote.velocity}</span>
                </label>
                <button
                  type="button"
                  onClick={() => handleRemoveNote(selectedNote.id)}
                  className="button button-compact button-danger"
                >
                  {t(locale, "delete")}
                </button>
              </div>
            )}
          </div>

          <StudioPianoRoll
            key={draft.id + ":" + activeTrack.id}
            project={project}
            activeTrack={activeTrack}
            selectedNoteId={selectedNoteId}
            playheadTick={tempoMap.secondsToTick(status.currentTime)}
            octaveOffset={octaveOffset}
            showGhostNotes={showGhostNotes}
            onSelectNote={(id) => dispatch({ type: "selectNote", id })}
            onAddNote={handleAddNote}
            onRemoveNote={handleRemoveNote}
            onMoveOrResizeNote={handleMoveOrResizeNote}
            onPreviewPitch={(pitch) => void auditionNote(activeTrack, pitch, noteVelocity)}
          />

          {/* 下部DAWステータスバー */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-3 py-1.5 font-mono text-xs text-text-muted">
            <span>{t(locale, "studioHint")}</span>
            <div className="flex items-center gap-3">
              <span>
                {t(locale, "voices")} {status.activeVoices}
              </span>
              <button
                type="button"
                onClick={() => void replaceProject(createDefaultStudioProject())}
                className="button button-quiet button-compact"
              >
                {t(locale, "studioTemplate")}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ChipTube への直接投稿ダイアログ */}
      {publishOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/80 p-4">
          <dialog
            open
            aria-labelledby="studio-publish-title"
            className="static m-0 w-full max-w-md rounded-panel border border-border bg-surface p-5 text-text shadow-lg"
          >
            <div className="flex items-center justify-between">
              <h2 id="studio-publish-title" className="text-base font-semibold text-text">
                {t(locale, "publishToChipTube")}
              </h2>
              <button
                type="button"
                disabled={publication.phase === "committing"}
                onClick={() => {
                  if (publication.phase === "unknown" || publication.cancel())
                    setPublishOpen(false);
                }}
                className="button button-quiet"
              >
                {t(locale, "close")}
              </button>
            </div>

            {accountLoading || problem || user?.deleting ? (
              <output>
                {t(locale, problem ?? (accountLoading ? "loading" : "removalPending"))}
              </output>
            ) : !user ? (
              <div className="mt-4 space-y-4 text-center">
                <p className="text-sm text-text-muted">{t(locale, "studioSignInToPublish")}</p>
                <button type="button" onClick={signIn} className="button button-primary">
                  {t(locale, "signIn")}
                </button>
              </div>
            ) : (
              <form onSubmit={(e) => void handlePublish(e)} className="mt-4 space-y-3">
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
                    className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text"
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
                    className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted"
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
                    className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text"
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
                    className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text"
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
                  <button
                    type="submit"
                    disabled={publication.busy}
                    className="button button-primary"
                  >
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
          </dialog>
        </div>
      )}
    </div>
  );
}
