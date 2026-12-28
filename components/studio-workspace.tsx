"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";
import { tunes } from "cdk-blocks";
import { usePlaybackSession, usePlaybackStatus } from "@/components/playback-provider";
import { StudioPianoRoll } from "@/components/studio-piano-roll";
import { loadTuneSong } from "@/components/tune-playback";
import { useCurrentUser } from "@/components/use-auth";
import { useLocale } from "@/components/use-preferences";
import type { PsgWaveform } from "@/lib/audio";
import { formatSeconds, getTrackColor } from "@/lib/format";
import { t } from "@/lib/i18n";
import { midiChannelIndex, encodeSmf, getGmInstrumentName, parseSmfBlob } from "@/lib/midi";
import {
  nextStudioChannel,
  studioTempoMap,
  STUDIO_PRESET_OPTIONS,
  audibleStudioTracks,
  channelForInstrument,
  createDefaultStudioProject,
  createStudioId,
  getStepTicks,
  getTotalTicks,
  midiSongToStudioProject,
  quantizeTick,
  studioProjectToMidiSong,
  type StudioGridDivision,
  type StudioProject,
  type StudioTrack,
} from "@/lib/studio/project";
import { loadStudioProjectFromDb, saveStudioProjectToDb } from "@/lib/studio/storage";
import { useWebMidi } from "@/lib/studio/use-web-midi";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_TAGS_PER_TUNE,
  MAX_TITLE_LENGTH,
  type TuneStatus,
} from "@/lib/validation/schemas";

const NOTE_LENGTHS = [16, 8, 4, 2] as const;

const MAX_HISTORY = 40;

interface StudioWorkspaceProps {
  initialTuneId?: string | null;
}

export function StudioWorkspace(props: StudioWorkspaceProps) {
  const locale = useLocale();
  const [draft, setDraft] = useState<StudioProject | null | "unavailable">();
  useEffect(() => {
    let active = true;
    void loadStudioProjectFromDb().then(
      (saved) => {
        if (active) setDraft(saved);
      },
      () => {
        if (active) setDraft("unavailable");
      },
    );
    return () => {
      active = false;
    };
  }, []);

  if (draft === undefined)
    return <output className="p-4 text-sm text-text-muted">{t(locale, "loading")}</output>;
  return <StudioEditor {...props} draft={draft} />;
}

function StudioEditor({
  initialTuneId,
  draft,
}: StudioWorkspaceProps & { draft: StudioProject | null | "unavailable" }) {
  const router = useRouter();
  const { authState, signIn } = useCurrentUser();
  const locale = useLocale();
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const initialLoad = useRef<AbortController | null>(null);
  const fileLoad = useRef<AbortController | null>(null);
  const player = usePlaybackSession();
  const status = usePlaybackStatus(player);
  const playing = status.playing || status.starting;

  const canSave = draft !== "unavailable";
  const [project, setProject] = useState<StudioProject>(() =>
    draft && draft !== "unavailable" ? draft : createDefaultStudioProject(),
  );
  const [past, setPast] = useState<StudioProject[]>([]);
  const [future, setFuture] = useState<StudioProject[]>([]);
  const [edited, setEdited] = useState(false);
  const pendingSave = useRef<StudioProject | null>(null);
  const [loadingTune, setLoadingTune] = useState(Boolean(initialTuneId));
  const [loadedFromTitle, setLoadedFromTitle] = useState<string | null>(null);
  const [tuneLoadError, setTuneLoadError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const loadNoticeError = tuneLoadError ?? previewError ?? status.error?.message;
  const [lastSave, setLastSave] = useState<{ project: StudioProject; saved: boolean } | null>(() =>
    draft === project ? { project, saved: true } : null,
  );
  const saved = lastSave?.project === project ? lastSave.saved : null;
  const saving = canSave && edited && saved === null;
  const [activeTrackId, setActiveTrackId] = useState(project.tracks[0].id);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [noteDivision, setNoteDivision] = useState(8);
  const noteDurationTicks = Math.max(1, Math.round((project.ppq * 4) / noteDivision));
  const lengthStep = Math.max(1, Math.round(project.ppq / 4));
  const [noteVelocity, setNoteVelocity] = useState<number>(105);
  const [octaveOffset, setOctaveOffset] = useState<number>(0);
  const [showGhostNotes, setShowGhostNotes] = useState<boolean>(true);
  const [loop, setLoop] = useState(true);
  const [recording, setRecording] = useState(false);

  // Publish モーダル状態
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishDescription, setPublishDescription] = useState("");
  const [publishTags, setPublishTags] = useState("chiptune, studio");
  const [publishStatus, setPublishStatus] = useState<TuneStatus>("published");
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);

  const activeTrack: StudioTrack = useMemo(
    () => project.tracks.find((tr) => tr.id === activeTrackId) ?? project.tracks[0],
    [activeTrackId, project.tracks],
  );

  const tempoMap = useMemo(() => studioTempoMap(project), [project]);
  const durationSeconds = tempoMap.tickToSeconds(getTotalTicks(project));
  const nextChannel = useMemo(() => nextStudioChannel(project), [project]);

  const psgByChannel = useMemo(() => {
    const map = new Map<number, PsgWaveform>();
    for (const track of audibleStudioTracks(project.tracks)) {
      if (track.synthMode === "psg") {
        map.set(midiChannelIndex(track.channel, track.port), track.psgWaveform);
      }
    }
    return map;
  }, [project.tracks]);

  const beginEdit = useCallback(() => {
    initialLoad.current?.abort();
    fileLoad.current?.abort();
    setLoadingTune(false);
    setEdited(true);
  }, []);

  const updateTitle = (title: string) => {
    beginEdit();
    setProject((prev) => ({ ...prev, title }));
  };

  const commitProject = useCallback(
    (updater: (prev: StudioProject) => StudioProject) => {
      beginEdit();
      setProject((prev) => {
        const next = updater(prev);
        if (next === prev) return prev;
        setPast((history) => [...history.slice(-(MAX_HISTORY - 1)), prev]);
        setFuture([]);
        return next;
      });
    },
    [beginEdit],
  );

  const handleUndo = useCallback(() => {
    if (!past.length) return;
    beginEdit();
    setPast((prevPast) => {
      if (prevPast.length === 0) return prevPast;
      const previous = prevPast[prevPast.length - 1];
      setProject((current) => {
        setFuture((prevFuture) => [current, ...prevFuture.slice(0, MAX_HISTORY - 1)]);
        return previous;
      });
      setSelectedNoteId(null);
      return prevPast.slice(0, -1);
    });
  }, [beginEdit, past.length]);

  const handleRedo = useCallback(() => {
    if (!future.length) return;
    beginEdit();
    setFuture((prevFuture) => {
      if (prevFuture.length === 0) return prevFuture;
      const next = prevFuture[0];
      setProject((current) => {
        setPast((prevPast) => [...prevPast.slice(-(MAX_HISTORY - 1)), current]);
        return next;
      });
      setSelectedNoteId(null);
      return prevFuture.slice(1);
    });
  }, [beginEdit, future.length]);

  useLayoutEffect(() => {
    const controller = new AbortController();
    initialLoad.current = controller;
    const { signal } = controller;
    if (initialTuneId) {
      void (async () => {
        try {
          const { detail, song } = await loadTuneSong(initialTuneId, signal);
          if (signal.aborted) return;
          const imported = midiSongToStudioProject(song, `${detail.tune.title} (Remix)`);
          player.stop();
          setProject(imported);
          setActiveTrackId(imported.tracks[0].id);
          setSelectedNoteId(null);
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
      fileLoad.current?.abort();
    };
  }, [initialTuneId, player]);

  useEffect(() => {
    if (!canSave || !edited) return;
    pendingSave.current = project;
    let active = true;
    const timer = setTimeout(() => {
      pendingSave.current = null;
      // 書き込みの途中でUndoした場合も、最後に確定した内容を保存済みと誤認しない。
      setLastSave(null);
      void saveStudioProjectToDb(project).then((ok) => {
        if (active) setLastSave({ project, saved: ok });
        else if (!ok) console.warn("Failed to save an earlier Studio draft.");
      });
    }, 400);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [canSave, edited, project]);

  useEffect(
    () => () => {
      const pending = pendingSave.current;
      if (!pending) return;
      pendingSave.current = null;
      void saveStudioProjectToDb(pending).then((ok) => {
        if (!ok) console.warn("Failed to save the Studio draft on navigation.");
      });
    },
    [],
  );

  const pressNote = useCallback(
    (track: StudioTrack, pitch: number, velocity: number, durationMs?: number) => {
      const note = player.pressNote({
        port: track.port,
        isDrum: track.isDrum,
        channel: track.channel,
        pitch,
        velocity,
        program: track.program,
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

  const webMidi = useWebMidi((pitch, velocity) => {
    const release = pressNote(activeTrack, pitch, velocity);
    if (recording) {
      const stepTicks = getStepTicks(project.ppq, project.gridDivision);
      const totalTicks = getTotalTicks(project);
      const currentTick = quantizeTick(tempoMap.secondsToTick(status.currentTime), stepTicks);
      const wrappedTick = totalTicks ? currentTick % totalTicks : 0;

      commitProject((prev) => ({
        ...prev,
        tracks: prev.tracks.map((tr) =>
          tr.id === activeTrack.id
            ? {
                ...tr,
                notes: [
                  ...tr.notes,
                  {
                    id: createStudioId("n"),
                    pitch,
                    startTick: wrappedTick,
                    durationTicks: noteDurationTicks,
                    velocity,
                  },
                ],
              }
            : tr,
        ),
      }));
    }
    return release;
  });

  const handleTogglePlay = useCallback(async () => {
    const { playing, starting } = player.getSnapshot();
    if (playing || starting) {
      player.stop();
      return;
    }

    setPreviewError(null);
    try {
      const song = studioProjectToMidiSong(project);
      player.setLoop(loop);
      await player.load(song, { psgByChannel, autoplay: true });
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : "Failed to prepare playback.");
    }
  }, [project, loop, player, psgByChannel]);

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
      commitProject((prev) => ({
        ...prev,
        tracks: prev.tracks.map((tr) =>
          tr.id === activeTrack.id
            ? { ...tr, notes: tr.notes.filter((n) => n.id !== selectedNoteId) }
            : tr,
        ),
      }));
      setSelectedNoteId(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeTrack.id, commitProject, handleRedo, handleTogglePlay, handleUndo, selectedNoteId]);

  const handleAddNote = (pitch: number, startTick: number) => {
    const newId = createStudioId("n");
    commitProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((tr) =>
        tr.id === activeTrack.id
          ? {
              ...tr,
              notes: [
                ...tr.notes,
                {
                  id: newId,
                  pitch,
                  startTick,
                  durationTicks: noteDurationTicks,
                  velocity: noteVelocity,
                },
              ],
            }
          : tr,
      ),
    }));
    setSelectedNoteId(newId);
    void auditionNote(activeTrack, pitch, noteVelocity);
  };

  const handleRemoveNote = (noteId: string) => {
    commitProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((tr) =>
        tr.id === activeTrack.id ? { ...tr, notes: tr.notes.filter((n) => n.id !== noteId) } : tr,
      ),
    }));
    if (selectedNoteId === noteId) setSelectedNoteId(null);
  };

  const handleMoveOrResizeNote = useCallback(
    (noteId: string, patch: { pitch: number; startTick: number; durationTicks: number }) => {
      commitProject((prev) => ({
        ...prev,
        tracks: prev.tracks.map((tr) =>
          tr.id === activeTrack.id
            ? {
                ...tr,
                notes: tr.notes.map((n) => (n.id === noteId ? { ...n, ...patch } : n)),
              }
            : tr,
        ),
      }));
    },
    [activeTrack.id, commitProject],
  );

  const handleAddTrack = () => {
    if (!nextChannel) return;
    const newTrack: StudioTrack = {
      id: createStudioId("trk"),
      name: `Track ${project.tracks.length + 1}`,
      ...nextChannel,
      isDrum: false,
      synthMode: "psg",
      bank: 0,
      program: 80,
      psgWaveform: "pulse25",
      volume: 100,
      pan: 64,
      muted: false,
      solo: false,
      colorIndex: project.tracks.length % 8,
      notes: [],
    };
    commitProject((prev) => ({ ...prev, tracks: [...prev.tracks, newTrack] }));
    setActiveTrackId(newTrack.id);
    setSelectedNoteId(null);
  };

  const handleUpdateTrack = (trackId: string, patch: Partial<StudioTrack>) => {
    commitProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((tr) => (tr.id === trackId ? { ...tr, ...patch } : tr)),
    }));
  };

  const handleDeleteTrack = (trackId: string) => {
    if (project.tracks.length <= 1) return;
    commitProject((prev) => {
      const remaining = prev.tracks.filter((tr) => tr.id !== trackId);
      if (activeTrackId === trackId && remaining[0]) {
        setActiveTrackId(remaining[0].id);
      }
      return { ...prev, tracks: remaining };
    });
    setSelectedNoteId(null);
  };

  const replaceProject = (next: StudioProject) => {
    player.stop();
    commitProject(() => next);
    setActiveTrackId(next.tracks[0].id);
    setSelectedNoteId(null);
    setLoadedFromTitle(null);
    setTuneLoadError(null);
    setPreviewError(null);
  };

  const handleImportSmf = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    initialLoad.current?.abort();
    setLoadingTune(false);
    fileLoad.current?.abort();
    const controller = new AbortController();
    fileLoad.current = controller;
    try {
      const song = await parseSmfBlob(file, controller.signal);
      if (controller.signal.aborted) return;
      fileLoad.current = null;
      replaceProject(midiSongToStudioProject(song, file.name.replace(/\.(mid|midi)$/i, "")));
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      window.alert(err instanceof Error ? err.message : "Failed to import MIDI file.");
    }
  };

  const handleUpdateSelectedNote = (patch: { durationTicks?: number; velocity?: number }) => {
    if (!selectedNoteId) return;
    commitProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((tr) =>
        tr.id === activeTrack.id
          ? {
              ...tr,
              notes: tr.notes.map((n) => (n.id === selectedNoteId ? { ...n, ...patch } : n)),
            }
          : tr,
      ),
    }));
  };

  const handleExportSmf = () => {
    let bytes;
    try {
      bytes = encodeSmf(studioProjectToMidiSong(project));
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

  const handleResetProject = () => {
    if (!window.confirm(t(locale, "confirmResetStudio"))) return;
    replaceProject(createDefaultStudioProject());
  };

  const handlePublish = async (e: FormEvent) => {
    e.preventDefault();
    setPublishing(true);
    setPublishError(null);

    try {
      const bytes = encodeSmf(studioProjectToMidiSong(project));
      const file = new File([bytes], `${project.title.trim() || "tune"}.mid`, {
        type: "audio/midi",
      });

      const { uploadId, uploadHandle } = await tunes.requestUpload({
        fileSize: file.size,
        contentType: "audio/midi",
      });

      await uploadHandle.upload(file);

      const tags = publishTags
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, MAX_TAGS_PER_TUNE);

      const created = await tunes.create({
        uploadId,
        title: project.title.trim() || "Untitled Studio Tune",
        description: publishDescription.trim(),
        tags,
        status: publishStatus,
      });

      router.push(`/tunes/${created.id}`);
    } catch (err: unknown) {
      setPublishError(err instanceof Error ? err.message : "Failed to publish from Studio.");
      setPublishing(false);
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
              className="w-44 rounded-control border border-border bg-canvas px-2.5 py-1 text-xs font-medium text-text sm:w-56"
            />
            {(saved || saving) && (
              <span className="hidden font-mono text-[10px] text-track-5 xl:inline">
                {saving ? "SAVING..." : "● SAVED"}
              </span>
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
              onClick={() => setRecording((r) => !r)}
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

            <button
              type="button"
              onClick={() => {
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
                onChange={(e) =>
                  commitProject((prev) => ({
                    ...prev,
                    bpm: Math.max(
                      60000000 / 0xffffff,
                      Math.min(60000000, Number(e.target.value) || 120),
                    ),
                  }))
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
                onChange={(e) => {
                  const bars = Math.round(e.target.valueAsNumber);
                  if (
                    bars >= 1 &&
                    Number.isSafeInteger(bars) &&
                    Number.isSafeInteger(getTotalTicks({ ...project, bars }))
                  )
                    commitProject((prev) => ({ ...prev, bars }));
                }}
                className="w-16 bg-transparent text-right text-text focus:outline-none"
              />
            </label>

            <label className="flex items-center gap-1 rounded-control border border-border bg-canvas px-1.5 py-0.5 font-mono text-[11px] text-text-muted">
              GRID
              <select
                value={project.gridDivision}
                onChange={(e) =>
                  commitProject((prev) => ({
                    ...prev,
                    gridDivision: Number(e.target.value) as StudioGridDivision,
                  }))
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
            <button
              type="button"
              onClick={handleExportSmf}
              className="cursor-pointer rounded-control border border-border bg-elevated px-2.5 py-1 font-mono text-[11px] text-text transition-colors hover:border-accent/60"
            >
              {t(locale, "exportMid")}
            </button>
            <button
              type="button"
              onClick={() => setPublishOpen(true)}
              className="cursor-pointer rounded-control bg-accent px-3 py-1 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90"
            >
              {t(locale, "publishToChipTube")}
            </button>
          </div>
        </div>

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
                        setActiveTrackId(track.id);
                        setSelectedNoteId(null);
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
                      handleUpdateTrack(track.id, {
                        synthMode: opt.synthMode,
                        bank: 0,
                        program: opt.program,
                        psgWaveform: opt.psgWaveform,
                        isDrum: Boolean(opt.isDrum),
                        channel: project.source
                          ? track.channel
                          : channelForInstrument(project.tracks, track, Boolean(opt.isDrum)),
                      });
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
                          onChange={(e) =>
                            handleUpdateTrack(track.id, { volume: Number(e.target.value) })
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
                          onChange={(e) =>
                            handleUpdateTrack(track.id, { pan: Number(e.target.value) })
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
                    onChange={(e) => handleUpdateSelectedNote({ velocity: Number(e.target.value) })}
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
            key={project.id + ":" + activeTrack.id}
            project={project}
            activeTrack={activeTrack}
            selectedNoteId={selectedNoteId}
            playheadTick={tempoMap.secondsToTick(status.currentTime)}
            octaveOffset={octaveOffset}
            showGhostNotes={showGhostNotes}
            onSelectNote={setSelectedNoteId}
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
                onClick={handleResetProject}
                className="cursor-pointer hover:text-text"
              >
                {t(locale, "resetSketch")}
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
                onClick={() => setPublishOpen(false)}
                className="cursor-pointer text-xs text-text-muted hover:text-text"
              >
                {t(locale, "close")}
              </button>
            </div>

            {authState?.state !== "signedIn" ? (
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
                    type="text"
                    required
                    maxLength={MAX_TITLE_LENGTH}
                    value={project.title}
                    onChange={(e) => updateTitle(e.target.value)}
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
                    value={publishDescription}
                    onChange={(e) => setPublishDescription(e.target.value)}
                    placeholder={t(locale, "studioDescPlaceholder")}
                    className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted"
                  />
                </div>

                <div>
                  <label htmlFor="pub-tags" className="block text-xs font-medium text-text">
                    {t(locale, "fieldTags")}
                  </label>
                  <input
                    id="pub-tags"
                    type="text"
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

                {publishError && (
                  <p role="alert" className="text-xs text-danger">
                    {publishError}
                  </p>
                )}

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setPublishOpen(false)}
                    className="cursor-pointer rounded-control border border-border bg-elevated px-3.5 py-1.5 text-xs font-medium text-text"
                  >
                    {t(locale, "cancel")}
                  </button>
                  <button
                    type="submit"
                    disabled={publishing}
                    className="cursor-pointer rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-accent-foreground disabled:opacity-40"
                  >
                    {publishing ? t(locale, "uploading") : t(locale, "publishTune")}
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
