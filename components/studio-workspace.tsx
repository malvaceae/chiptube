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
import { usePublication } from "./use-publication";
import { usePlaybackSession, usePlaybackStatus } from "@/components/playback-provider";
import { StudioPianoRoll } from "@/components/studio-piano-roll";
import { loadTuneSong } from "@/components/tune-playback";
import { useCurrentUser } from "@/components/use-auth";
import { useLocale } from "@/components/use-preferences";
import { useStudioPlayback } from "@/lib/studio/use-studio-playback";
import { formatSeconds, getTrackColor } from "@/lib/format";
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
  type StudioGridDivision,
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

const NOTE_LENGTHS = [16, 8, 4, 2] as const;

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

  // キーボードショートカット: Space (再生/停止), Ctrl+Z (Undo), Ctrl+Shift+Z / Ctrl+Y (Redo), Del/Backspace (選択ノート削除)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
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

      if (e.code === "Space") {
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
    <div className="flex flex-1 flex-col bg-canvas lg:h-[calc(100dvh-3.5rem)] lg:overflow-hidden">
      {/* 上部DAWトランスポートバー */}
      <div className="shrink-0 border-b border-border bg-surface px-3 py-2 sm:px-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-44 items-center gap-2">
            <span className="rounded-control border border-border bg-elevated px-2 py-0.5 font-accent text-[10px] tracking-wider text-track-4">
              STUDIO
            </span>
            <input
              type="text"
              value={project.title}
              maxLength={MAX_TITLE_LENGTH}
              aria-label="Project title"
              onChange={(e) => updateTitle(e.target.value)}
              onBlur={endGroup}
              className="w-44 rounded-control border border-border bg-canvas px-2.5 py-1 text-xs font-medium text-text sm:w-56"
            />
            {(saved || saving) && (
              <output className="font-mono text-[10px] text-track-5">
                {t(locale, saving ? "studioSaving" : "studioSaved")}
              </output>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
            {entries.length > 0 && (
              <select
                aria-label={t(locale, "studioProjects")}
                className="max-w-56 rounded-control border border-border bg-canvas px-2 py-1 text-text"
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
              className="cursor-pointer hover:text-text"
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
                  className="cursor-pointer hover:text-text"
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
                    className="cursor-pointer hover:text-text"
                    onClick={() => (saved === false ? void flush() : beginEdit())}
                  >
                    {t(locale, "save")}
                  </button>
                )}
                {saved && !recording && (
                  <button
                    type="button"
                    className="cursor-pointer hover:text-danger"
                    onClick={() => void deleteProject()}
                  >
                    {t(locale, "delete")}
                  </button>
                )}
              </>
            )}
          </div>

          {/* 中央トランスポート & タイミング設定 */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleTogglePlay()}
              className="inline-flex min-w-18 cursor-pointer items-center justify-center gap-1.5 rounded-control bg-accent px-3 py-1 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90"
            >
              <span aria-hidden="true">{playing ? "■" : "▶"}</span>
              {playing ? t(locale, "stop") : t(locale, "play")}
            </button>

            <button
              type="button"
              aria-pressed={recording}
              disabled={!recording && (!webMidi.devices.length || durationSeconds <= 0)}
              title={t(locale, recording ? "studioStopRecording" : "studioRecord")}
              onClick={() => void toggleRecord()}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-control border px-2 py-1 font-mono text-[11px] ${
                recording
                  ? "border-danger bg-elevated text-danger"
                  : "border-border bg-canvas text-text-muted hover:text-text"
              }`}
            >
              <span
                className={`size-1.5 rounded-full ${recording ? "bg-danger" : "bg-border"}`}
                aria-hidden="true"
              />
              REC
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
              className={`inline-flex cursor-pointer items-center gap-1 rounded-control border px-2 py-1 font-mono text-[11px] ${
                loop
                  ? "border-accent bg-elevated text-accent"
                  : "border-border bg-canvas text-text-muted hover:text-text"
              }`}
            >
              LOOP
            </button>

            <span className="rounded-control border border-border bg-canvas px-2 py-1 font-mono text-[11px] text-text">
              {formatSeconds(status.currentTime)} / {formatSeconds(durationSeconds)}
            </span>

            <label className="flex items-center gap-1 rounded-control border border-border bg-canvas px-1.5 py-0.5 font-mono text-[11px] text-text-muted">
              BPM
              <input
                type="number"
                min={60000000 / 0xffffff}
                max={60000000}
                step="any"
                value={project.bpm}
                onBlur={endGroup}
                onChange={(e) =>
                  commitEdit(
                    {
                      type: "project",
                      patch: {
                        bpm: Math.max(
                          60000000 / 0xffffff,
                          Math.min(60000000, Number(e.target.value) || 120),
                        ),
                      },
                    },
                    "bpm",
                  )
                }
                className="w-11 bg-transparent text-right text-text focus:outline-none"
              />
            </label>

            <label className="flex items-center gap-1 rounded-control border border-border bg-canvas px-1.5 py-0.5 font-mono text-[11px] text-text-muted">
              BARS
              <input
                type="number"
                min={1}
                step={1}
                value={project.bars}
                onBlur={endGroup}
                onChange={(e) => {
                  const bars = Math.round(e.target.valueAsNumber);
                  if (
                    bars >= 1 &&
                    Number.isSafeInteger(bars) &&
                    Number.isSafeInteger(getTotalTicks({ ...project, bars }))
                  )
                    commitEdit({ type: "project", patch: { bars } }, "bars");
                }}
                className="w-16 bg-transparent text-right text-text focus:outline-none"
              />
            </label>

            <label className="flex items-center gap-1 rounded-control border border-border bg-canvas px-1.5 py-0.5 font-mono text-[11px] text-text-muted">
              GRID
              <select
                value={project.gridDivision}
                onChange={(e) =>
                  commitEdit({
                    type: "project",
                    patch: { gridDivision: Number(e.target.value) as StudioGridDivision },
                  })
                }
                className="bg-transparent text-text focus:outline-none"
              >
                <option value={4} className="bg-surface text-text">
                  1/4
                </option>
                <option value={8} className="bg-surface text-text">
                  1/8
                </option>
                <option value={16} className="bg-surface text-text">
                  1/16
                </option>
              </select>
            </label>

            <label className="hidden items-center gap-1 rounded-control border border-border bg-canvas px-1.5 py-0.5 font-mono text-[11px] text-text-muted sm:flex">
              LEN
              <select
                value={noteDivision}
                onChange={(e) => setNoteDivision(Number(e.target.value))}
                className="bg-transparent text-text focus:outline-none"
              >
                {NOTE_LENGTHS.map((division) => (
                  <option key={division} value={division} className="bg-surface text-text">
                    1/{division}
                  </option>
                ))}
              </select>
            </label>

            <label className="hidden items-center gap-1 rounded-control border border-border bg-canvas px-1.5 py-0.5 font-mono text-[11px] text-text-muted sm:flex">
              VEL
              <input
                type="number"
                min={1}
                max={127}
                value={noteVelocity}
                onChange={(e) =>
                  setNoteVelocity(
                    Math.max(1, Math.min(127, Math.round(Number(e.target.value) || 100))),
                  )
                }
                className="w-10 bg-transparent text-right text-text focus:outline-none"
              />
            </label>
          </div>

          {/* 右側アクション */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={past.length === 0}
              onClick={handleUndo}
              title="Undo (Ctrl+Z)"
              className="cursor-pointer rounded-control border border-border bg-canvas px-2 py-1 font-mono text-[11px] text-text-muted hover:text-text disabled:opacity-35"
            >
              ↶
            </button>
            <button
              type="button"
              disabled={future.length === 0}
              onClick={handleRedo}
              title="Redo (Ctrl+Shift+Z)"
              className="cursor-pointer rounded-control border border-border bg-canvas px-2 py-1 font-mono text-[11px] text-text-muted hover:text-text disabled:opacity-35"
            >
              ↷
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
              className="cursor-pointer rounded-control border border-border bg-elevated px-2.5 py-1 font-mono text-[11px] text-text transition-colors hover:border-accent/60"
            >
              {t(locale, "importMid")}
            </button>
            {pendingImport && (
              <>
                <select
                  aria-label={t(locale, "midiChoosePattern")}
                  value=""
                  onChange={(e) => void openImport(pendingImport, Number(e.target.value))}
                  className="rounded-control border border-border bg-canvas px-2 py-1 text-[11px] text-text"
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
                <button
                  type="button"
                  onClick={cancelImport}
                  className="cursor-pointer text-xs text-text-muted hover:text-text"
                >
                  {t(locale, "cancel")}
                </button>
              </>
            )}
            {hasExcludedTracks && (
              <select
                aria-label={t(locale, "midiScope")}
                value={exportAll ? "all" : "mix"}
                onChange={(e) => setExportAll(e.target.value === "all")}
                className="rounded-control border border-border bg-canvas px-2 py-1 text-[11px] text-text"
              >
                <option value="mix">{t(locale, "midiMix")}</option>
                <option value="all">{t(locale, "midiAll")}</option>
              </select>
            )}
            <button
              type="button"
              title={t(locale, "midiStudioInfo")}
              onClick={handleExportSmf}
              className="cursor-pointer rounded-control border border-border bg-elevated px-2.5 py-1 font-mono text-[11px] text-text transition-colors hover:border-accent/60"
            >
              {t(locale, "exportMid")}
            </button>
            <button
              type="button"
              onClick={() => {
                stopRecording();
                setPublishOpen(true);
              }}
              className="cursor-pointer rounded-control bg-accent px-3 py-1 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90"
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
          <div className="mt-2 flex items-center justify-between border-t border-border pt-1.5 text-[11px]">
            {loadingTune && <output>{t(locale, "loading")}</output>}
            {loadedFromTitle && (
              <span className="font-mono text-track-4">LOADED FROM: {loadedFromTitle}</span>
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
            <h2 className="font-mono text-[11px] font-semibold text-text-muted">
              TRACKS ({project.tracks.length})
            </h2>
            <button
              type="button"
              disabled={!nextChannel}
              onClick={handleAddTrack}
              className="cursor-pointer rounded-control border border-border bg-elevated px-2 py-0.5 font-mono text-[10px] text-text hover:border-accent/60 disabled:opacity-40"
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
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                    >
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: color, opacity: track.muted ? 0.25 : 1 }}
                        aria-hidden="true"
                      />
                      <span className="truncate text-xs font-semibold text-text">{track.name}</span>
                    </button>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleUpdateTrack(track.id, { muted: !track.muted })}
                        className={`cursor-pointer rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px] ${
                          track.muted
                            ? "border-danger bg-canvas text-danger"
                            : "border-border bg-canvas text-text-muted hover:text-text"
                        }`}
                      >
                        M
                      </button>
                      <button
                        type="button"
                        onClick={() => handleUpdateTrack(track.id, { solo: !track.solo })}
                        className={`cursor-pointer rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px] ${
                          track.solo
                            ? "border-track-2 bg-canvas text-track-2"
                            : "border-border bg-canvas text-text-muted hover:text-text"
                        }`}
                      >
                        S
                      </button>
                      {project.tracks.length > 1 && (
                        <button
                          type="button"
                          aria-label={`Remove ${track.name}`}
                          onClick={() => handleDeleteTrack(track.id)}
                          className="cursor-pointer px-1 font-mono text-[10px] text-text-muted hover:text-danger"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  </div>

                  <select
                    aria-label={`${track.name} instrument`}
                    value={presetIdx}
                    onChange={(e) => {
                      const opt = STUDIO_PRESET_OPTIONS[Number(e.target.value)];
                      if (!opt) return;
                      commitEdit({ type: "instrument", trackId: track.id, preset: opt });
                    }}
                    className="w-full rounded-control border border-border bg-canvas px-2 py-1 text-[11px] text-text"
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

                  <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-text-muted">
                    <span>
                      {track.port ? `P${track.port + 1} ` : ""}
                      {`CH${String(track.channel + 1).padStart(2, "0")}`} · {track.notes.length}N
                    </span>
                    <div className="flex items-center gap-2">
                      <label className="flex items-center gap-1">
                        V
                        <input
                          type="range"
                          aria-label={`${track.name} volume`}
                          min={0}
                          max={127}
                          value={track.volume}
                          onPointerUp={endGroup}
                          onBlur={endGroup}
                          onChange={(e) =>
                            handleUpdateTrack(
                              track.id,
                              { volume: Number(e.target.value) },
                              "volume-" + track.id,
                            )
                          }
                          className="h-1 w-14 cursor-pointer accent-accent"
                        />
                      </label>
                      <label className="flex items-center gap-1">
                        P
                        <input
                          type="range"
                          aria-label={`${track.name} pan`}
                          min={0}
                          max={127}
                          value={track.pan}
                          onPointerUp={endGroup}
                          onBlur={endGroup}
                          onChange={(e) =>
                            handleUpdateTrack(
                              track.id,
                              { pan: Number(e.target.value) },
                              "pan-" + track.id,
                            )
                          }
                          className="h-1 w-10 cursor-pointer accent-accent"
                        />
                      </label>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Web MIDI 接続パネル (サイドバー下部) */}
          <div className="border-t border-border bg-canvas px-3 py-2 text-[11px]">
            {webMidi.supported === null ? (
              <span className="font-mono text-text-muted">{t(locale, "checkingWebMidi")}</span>
            ) : webMidi.supported ? (
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => void webMidi.connect()}
                  className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-control border border-border bg-surface px-2.5 py-1 font-mono text-[11px] text-text transition-colors hover:border-accent/60"
                >
                  <span
                    className={`size-1.5 rounded-full ${
                      webMidi.connected && webMidi.devices.length > 0
                        ? "bg-track-5"
                        : webMidi.connected
                          ? "bg-track-2"
                          : "bg-border"
                    }`}
                    aria-hidden="true"
                  />
                  {webMidi.connected ? t(locale, "midiConnected") : t(locale, "connectWebMidi")}
                </button>
                {webMidi.connected && (
                  <p className="truncate font-mono text-[10px] text-text-muted">
                    {webMidi.devices.length > 0
                      ? webMidi.devices.map((d) => d.name).join(", ")
                      : t(locale, "noMidiDevice")}
                  </p>
                )}
                {webMidi.error && <p className="text-[10px] text-danger">{webMidi.error}</p>}
              </div>
            ) : (
              <p className="text-[10px] leading-relaxed text-text-muted">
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
                <div className="flex items-center gap-1 rounded-control border border-border bg-canvas px-1 py-0.5 font-mono text-[10px]">
                  <button
                    type="button"
                    disabled={octaveOffset <= -4}
                    onClick={() => setOctaveOffset((o) => Math.max(-4, o - 1))}
                    className="cursor-pointer px-1 text-text-muted hover:text-text disabled:opacity-30"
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
                    className="cursor-pointer px-1 text-text-muted hover:text-text disabled:opacity-30"
                  >
                    OCT+
                  </button>
                </div>
              )}

              {!isDrumActive && (
                <button
                  type="button"
                  onClick={() => setShowGhostNotes((v) => !v)}
                  className={`cursor-pointer rounded-control border px-2 py-0.5 font-mono text-[10px] ${
                    showGhostNotes
                      ? "border-accent/60 bg-elevated text-accent"
                      : "border-border bg-canvas text-text-muted hover:text-text"
                  }`}
                >
                  GHOST {showGhostNotes ? "ON" : "OFF"}
                </button>
              )}
            </div>

            {selectedNote && (
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <button
                  type="button"
                  disabled={selectedNote.durationTicks <= 1}
                  onClick={() =>
                    handleUpdateSelectedNote({
                      durationTicks: Math.max(1, selectedNote.durationTicks - lengthStep),
                    })
                  }
                  className="cursor-pointer rounded-control border border-border bg-elevated px-1.5 py-0.5 text-text"
                >
                  LEN -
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
                  className="cursor-pointer rounded-control border border-border bg-elevated px-1.5 py-0.5 text-text"
                >
                  LEN +
                </button>
                <label className="flex items-center gap-1 text-text-muted">
                  VEL
                  <input
                    type="range"
                    aria-label="Selected note velocity"
                    min={1}
                    max={127}
                    value={selectedNote.velocity}
                    onPointerUp={endGroup}
                    onBlur={endGroup}
                    onChange={(e) =>
                      handleUpdateSelectedNote({ velocity: Number(e.target.value) }, "velocity")
                    }
                    className="h-1 w-16 cursor-pointer accent-accent"
                  />
                  <span>{selectedNote.velocity}</span>
                </label>
                <button
                  type="button"
                  onClick={() => handleRemoveNote(selectedNote.id)}
                  className="cursor-pointer rounded-control border border-danger/50 bg-elevated px-2 py-0.5 text-danger"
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
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-3 py-1.5 font-mono text-[10px] text-text-muted">
            <span>{t(locale, "studioHint")}</span>
            <div className="flex items-center gap-3">
              <span>VOICES {status.activeVoices}</span>
              <button
                type="button"
                onClick={() => void replaceProject(createDefaultStudioProject())}
                className="cursor-pointer hover:text-text"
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
                className="cursor-pointer text-xs text-text-muted hover:text-text"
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
                <button
                  type="button"
                  onClick={signIn}
                  className="cursor-pointer rounded-control bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground"
                >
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
                    className="cursor-pointer rounded-control border border-border bg-elevated px-3.5 py-1.5 text-xs font-medium text-text"
                  >
                    {t(locale, "cancel")}
                  </button>
                  <button
                    type="submit"
                    disabled={publication.busy}
                    className="cursor-pointer rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-accent-foreground disabled:opacity-40"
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
