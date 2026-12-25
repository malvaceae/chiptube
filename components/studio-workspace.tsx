"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";
import { tunes } from "cdk-blocks";
import { StudioPianoRoll } from "@/components/studio-piano-roll";
import { useCurrentUser } from "@/components/use-auth";
import { useLocale } from "@/components/use-preferences";
import { MidiPlayer, type PlaybackStatus, type PsgWaveform } from "@/lib/audio";
import { formatSeconds, getTrackColor } from "@/lib/format";
import { t } from "@/lib/i18n";
import { GM_DRUM_CHANNEL, encodeSmf, parseSmf, resolveSoundFontFile } from "@/lib/midi";
import {
  STUDIO_PRESET_OPTIONS,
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

const NOTE_LENGTH_STEPS = [
  { label: "1/16", ticks: 120 },
  { label: "1/8", ticks: 240 },
  { label: "1/4", ticks: 480 },
  { label: "1/2", ticks: 960 },
] as const;

export function StudioWorkspace() {
  const router = useRouter();
  const { authState, signIn } = useCurrentUser();
  const locale = useLocale();
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const playerRef = useRef<MidiPlayer | null>(null);
  const [project, setProject] = useState<StudioProject>(() => createDefaultStudioProject());
  const [hydratedFromDb, setHydratedFromDb] = useState(false);
  const [saveState, setSaveState] = useState<"saved" | "saving">("saved");
  const [activeTrackId, setActiveTrackId] = useState<string>("trk_lead");
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [noteDurationTicks, setNoteDurationTicks] = useState<number>(240);
  const [noteVelocity, setNoteVelocity] = useState<number>(105);
  const [loop, setLoop] = useState(true);
  const [recording, setRecording] = useState(false);

  const [status, setStatus] = useState<PlaybackStatus>({
    currentTime: 0,
    durationSeconds: 0,
    playing: false,
    ended: false,
    activeVoices: 0,
  });

  // Publish モーダル状態
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishDescription, setPublishDescription] = useState("");
  const [publishTags, setPublishTags] = useState("chiptune, studio");
  const [publishStatus, setPublishStatus] = useState<TuneStatus>("published");
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);

  const activeTrack: StudioTrack = useMemo(
    () => project.tracks.find((t) => t.id === activeTrackId) ?? project.tracks[0],
    [activeTrackId, project.tracks],
  );

  const compiledSong = useMemo(() => studioProjectToMidiSong(project), [project]);

  const psgByChannel = useMemo(() => {
    const map = new Map<number, PsgWaveform>();
    for (const track of project.tracks) {
      if (track.synthMode === "psg") {
        map.set(track.channel & 0x0f, track.psgWaveform);
      }
    }
    return map;
  }, [project.tracks]);

  // IndexedDB からの復元
  useEffect(() => {
    let cancelled = false;
    loadStudioProjectFromDb().then((saved) => {
      if (!cancelled) {
        if (saved && saved.tracks.length > 0) {
          setProject(saved);
          setActiveTrackId(saved.tracks[0].id);
        }
        setHydratedFromDb(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // IndexedDB への自動保存 (デバウンス 400ms)
  useEffect(() => {
    if (!hydratedFromDb) return;
    const timer = setTimeout(() => {
      setSaveState("saving");
      void saveStudioProjectToDb({ ...project, updatedAt: Date.now() }).then(() => {
        setSaveState("saved");
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [hydratedFromDb, project]);

  // MidiPlayer ライフサイクル
  useEffect(() => {
    const player = new MidiPlayer();
    playerRef.current = player;
    const unsub = player.subscribe((next) => setStatus(next));
    return () => {
      unsub();
      void player.dispose();
      playerRef.current = null;
    };
  }, []);

  const auditionNote = useCallback(
    async (track: StudioTrack, pitch: number, velocity: number, durationMs = 220) => {
      const player = playerRef.current;
      if (!player) return;
      const isDrum = track.channel === GM_DRUM_CHANNEL;
      await player.triggerNoteOn({
        channel: track.channel,
        pitch,
        velocity,
        bankKey: resolveSoundFontFile(isDrum ? 128 : 0, isDrum ? 0 : track.program),
        bankNumber: isDrum ? 128 : 0,
        program: isDrum ? 0 : track.program,
        psgWaveform: track.synthMode === "psg" ? track.psgWaveform : undefined,
      });
      setTimeout(() => {
        player.triggerNoteOff(track.channel, pitch);
      }, durationMs);
    },
    [],
  );

  // Web MIDI API 入力 (リアルタイム発音 + 録音アーム時のクオンタイズ入力)
  const webMidi = useWebMidi({
    onNoteOn: (pitch, velocity) => {
      const player = playerRef.current;
      if (player) {
        const isDrum = activeTrack.channel === GM_DRUM_CHANNEL;
        void player.triggerNoteOn({
          channel: activeTrack.channel,
          pitch,
          velocity,
          bankKey: resolveSoundFontFile(isDrum ? 128 : 0, isDrum ? 0 : activeTrack.program),
          bankNumber: isDrum ? 128 : 0,
          program: isDrum ? 0 : activeTrack.program,
          psgWaveform: activeTrack.synthMode === "psg" ? activeTrack.psgWaveform : undefined,
        });
      }

      if (recording) {
        const stepTicks = getStepTicks(project.ppq, project.gridDivision);
        const totalTicks = getTotalTicks(project);
        const ticksPerSecond = (project.bpm / 60) * project.ppq;
        const currentTick = quantizeTick(status.currentTime * ticksPerSecond, stepTicks);
        const wrappedTick = currentTick % totalTicks;

        setProject((prev) => ({
          ...prev,
          tracks: prev.tracks.map((t) =>
            t.id === activeTrack.id
              ? {
                  ...t,
                  notes: [
                    ...t.notes,
                    {
                      id: createStudioId("n"),
                      pitch,
                      startTick: wrappedTick,
                      durationTicks: noteDurationTicks,
                      velocity,
                    },
                  ],
                }
              : t,
          ),
        }));
      }
    },
    onNoteOff: (pitch) => {
      playerRef.current?.triggerNoteOff(activeTrack.channel, pitch);
    },
  });

  const handleTogglePlay = useCallback(async () => {
    const player = playerRef.current;
    if (!player) return;

    if (status.playing) {
      player.pause();
      return;
    }

    await player.loadSong(compiledSong, { psgByChannel });
    player.setLoop(loop);
    await player.play();
  }, [compiledSong, loop, psgByChannel, status.playing]);

  // Space キーで再生/停止、Backspace / Delete で選択中のノートを削除
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
      ) {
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
      setProject((prev) => ({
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
  }, [activeTrack.id, handleTogglePlay, selectedNoteId]);

  const handleAddNote = (pitch: number, startTick: number) => {
    const newId = createStudioId("n");
    setProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) =>
        t.id === activeTrack.id
          ? {
              ...t,
              notes: [
                ...t.notes,
                {
                  id: newId,
                  pitch,
                  startTick,
                  durationTicks: noteDurationTicks,
                  velocity: noteVelocity,
                },
              ],
            }
          : t,
      ),
    }));
    setSelectedNoteId(newId);
    void auditionNote(activeTrack, pitch, noteVelocity);
  };

  const handleRemoveNote = (noteId: string) => {
    setProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) =>
        t.id === activeTrack.id ? { ...t, notes: t.notes.filter((n) => n.id !== noteId) } : t,
      ),
    }));
    if (selectedNoteId === noteId) setSelectedNoteId(null);
  };

  const handleAddTrack = () => {
    if (project.tracks.length >= 8) return;
    const usedChannels = new Set(project.tracks.map((t) => t.channel));
    let nextChannel = 0;
    while (nextChannel < 16 && (usedChannels.has(nextChannel) || nextChannel === GM_DRUM_CHANNEL)) {
      nextChannel++;
    }
    const newTrack: StudioTrack = {
      id: createStudioId("trk"),
      name: `Track ${project.tracks.length + 1}`,
      channel: nextChannel % 16,
      synthMode: "psg",
      program: 80,
      psgWaveform: "pulse25",
      volume: 100,
      pan: 64,
      muted: false,
      solo: false,
      colorIndex: project.tracks.length % 8,
      notes: [],
    };
    setProject((prev) => ({ ...prev, tracks: [...prev.tracks, newTrack] }));
    setActiveTrackId(newTrack.id);
    setSelectedNoteId(null);
  };

  const handleUpdateTrack = (trackId: string, patch: Partial<StudioTrack>) => {
    setProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t)),
    }));
  };

  const handleDeleteTrack = (trackId: string) => {
    if (project.tracks.length <= 1) return;
    setProject((prev) => {
      const remaining = prev.tracks.filter((t) => t.id !== trackId);
      if (activeTrackId === trackId && remaining[0]) {
        setActiveTrackId(remaining[0].id);
      }
      return { ...prev, tracks: remaining };
    });
    setSelectedNoteId(null);
  };

  const handleImportSmf = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const song = parseSmf(await file.arrayBuffer());
      const imported = midiSongToStudioProject(song, file.name.replace(/\.(mid|midi)$/i, ""));
      playerRef.current?.pause();
      setProject(imported);
      setActiveTrackId(imported.tracks[0].id);
      setSelectedNoteId(null);
    } catch (err: unknown) {
      window.alert(err instanceof Error ? err.message : "Failed to import MIDI file.");
    }
  };

  const handleUpdateSelectedNote = (patch: { durationTicks?: number; velocity?: number }) => {
    if (!selectedNoteId) return;
    setProject((prev) => ({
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
    const bytes = encodeSmf(compiledSong);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/midi" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.title.trim() || "chiptube-studio"}.mid`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleResetProject = () => {
    if (!window.confirm("Reset Studio project to the default starter template?")) return;
    const fresh = createDefaultStudioProject();
    setProject(fresh);
    setActiveTrackId(fresh.tracks[0].id);
    setSelectedNoteId(null);
  };

  const handlePublish = async (e: FormEvent) => {
    e.preventDefault();
    setPublishing(true);
    setPublishError(null);

    try {
      const bytes = encodeSmf(compiledSong);
      const file = new File(
        [bytes.buffer as ArrayBuffer],
        `${project.title.trim() || "tune"}.mid`,
        {
          type: "audio/midi",
        },
      );

      const { uploadId, uploadHandle } = await tunes.requestUpload({
        fileSize: file.size,
        contentType: "audio/midi",
      });

      await uploadHandle.upload(file);

      const tags = publishTags
        .split(",")
        .map((t) => t.trim())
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

  return (
    <div className="space-y-4">
      {/* トランスポート & プロジェクトツールバー */}
      <section className="space-y-3 rounded-panel border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-52 flex-1 items-center gap-3">
            <span className="rounded-control border border-border bg-elevated px-2 py-0.5 font-accent text-[11px] tracking-wider text-accent">
              STUDIO
            </span>
            <input
              type="text"
              value={project.title}
              maxLength={MAX_TITLE_LENGTH}
              aria-label="Project title"
              onChange={(e) => setProject((prev) => ({ ...prev, title: e.target.value }))}
              className="w-full max-w-xs rounded-control border border-border bg-elevated px-2.5 py-1 text-sm font-medium text-text"
            />
            <span className="hidden font-mono text-[11px] text-text-muted sm:inline">
              {saveState === "saving" ? "SAVING..." : "AUTO-SAVED"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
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
              className="cursor-pointer rounded-control border border-border bg-elevated px-3 py-1.5 font-mono text-xs text-text transition-colors hover:border-accent/60"
            >
              {t(locale, "importMid")}
            </button>
            <button
              type="button"
              onClick={handleExportSmf}
              className="cursor-pointer rounded-control border border-border bg-elevated px-3 py-1.5 font-mono text-xs text-text transition-colors hover:border-accent/60"
            >
              {t(locale, "exportMid")}
            </button>
            <button
              type="button"
              onClick={() => setPublishOpen(true)}
              className="cursor-pointer rounded-control bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90"
            >
              {t(locale, "publishToChipTube")}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleTogglePlay()}
              className="inline-flex min-w-20 cursor-pointer items-center justify-center gap-1.5 rounded-control bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90"
            >
              <span
                className={`size-1.5 rounded-full ${status.playing ? "bg-canvas" : "bg-accent-foreground/60"}`}
                aria-hidden="true"
              />
              {status.playing ? t(locale, "stop") : t(locale, "play")}
            </button>

            <button
              type="button"
              onClick={() => {
                const next = !loop;
                setLoop(next);
                playerRef.current?.setLoop(next);
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-control border px-2.5 py-1.5 font-mono text-[11px] ${
                loop
                  ? "border-accent bg-elevated text-accent"
                  : "border-border bg-canvas text-text-muted"
              }`}
            >
              <span
                className={`size-1.5 rounded-full ${loop ? "bg-accent" : "bg-border"}`}
                aria-hidden="true"
              />
              LOOP
            </button>

            <button
              type="button"
              onClick={() => setRecording((r) => !r)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-control border px-2.5 py-1.5 font-mono text-[11px] ${
                recording
                  ? "border-danger bg-elevated text-danger"
                  : "border-border bg-canvas text-text-muted"
              }`}
            >
              <span
                className={`size-1.5 rounded-full ${recording ? "bg-danger" : "bg-border"}`}
                aria-hidden="true"
              />
              REC
            </button>

            <span className="rounded-control border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-text">
              {formatSeconds(status.currentTime)} / {formatSeconds(compiledSong.durationSeconds)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
            <label className="flex items-center gap-1.5 text-text-muted">
              BPM
              <input
                type="number"
                min={40}
                max={240}
                value={project.bpm}
                onChange={(e) =>
                  setProject((prev) => ({
                    ...prev,
                    bpm: Math.max(40, Math.min(240, Number(e.target.value) || 120)),
                  }))
                }
                className="w-16 rounded-control border border-border bg-elevated px-2 py-1 text-text"
              />
            </label>

            <label className="flex items-center gap-1.5 text-text-muted">
              BARS
              <select
                value={project.bars}
                onChange={(e) =>
                  setProject((prev) => ({ ...prev, bars: Number(e.target.value) || 4 }))
                }
                className="rounded-control border border-border bg-elevated px-2 py-1 text-text"
              >
                {[2, 4, 8, 16].map((bars) => (
                  <option key={bars} value={bars}>
                    {bars}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-text-muted">
              GRID
              <select
                value={project.gridDivision}
                onChange={(e) =>
                  setProject((prev) => ({
                    ...prev,
                    gridDivision: Number(e.target.value) as StudioGridDivision,
                  }))
                }
                className="rounded-control border border-border bg-elevated px-2 py-1 text-text"
              >
                <option value={4}>1/4</option>
                <option value={8}>1/8</option>
                <option value={16}>1/16</option>
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-text-muted">
              LEN
              <select
                value={noteDurationTicks}
                onChange={(e) => setNoteDurationTicks(Number(e.target.value))}
                className="rounded-control border border-border bg-elevated px-2 py-1 text-text"
              >
                {NOTE_LENGTH_STEPS.map((opt) => (
                  <option key={opt.label} value={opt.ticks}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-text-muted">
              VEL
              <input
                type="number"
                min={1}
                max={127}
                value={noteVelocity}
                onChange={(e) =>
                  setNoteVelocity(Math.max(1, Math.min(127, Number(e.target.value) || 100)))
                }
                className="w-14 rounded-control border border-border bg-elevated px-2 py-1 text-text"
              />
            </label>
          </div>
        </div>

        {/* Web MIDI API ステータスバー (非対応環境への縮退動作) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {webMidi.supported === null ? (
              <span className="font-mono text-[11px] text-text-muted">Checking Web MIDI...</span>
            ) : webMidi.supported ? (
              <>
                <button
                  type="button"
                  onClick={() => void webMidi.connect()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-control border border-border bg-canvas px-2.5 py-1 font-mono text-[11px] text-text transition-colors hover:border-accent/60"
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
                  <span className="font-mono text-[11px] text-text-muted">
                    {webMidi.devices.length > 0
                      ? webMidi.devices.map((d) => d.name).join(", ")
                      : "No external MIDI controller detected"}
                  </span>
                )}
                {webMidi.error && <span className="text-danger">{webMidi.error}</span>}
              </>
            ) : (
              <span className="font-mono text-[11px] text-text-muted">
                {t(locale, "webMidiUnsupported")}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={handleResetProject}
            className="cursor-pointer font-mono text-[11px] text-text-muted hover:text-text"
          >
            {t(locale, "resetSketch")}
          </button>
        </div>
      </section>

      {/* トラック一覧 + ピアノロール本体 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-4">
        <aside className="space-y-2 rounded-panel border border-border bg-surface p-3">
          <div className="flex items-center justify-between pb-1">
            <h2 className="font-mono text-xs font-semibold text-text">
              TRACKS ({project.tracks.length})
            </h2>
            <button
              type="button"
              disabled={project.tracks.length >= 8}
              onClick={handleAddTrack}
              className="cursor-pointer rounded-control border border-border bg-elevated px-2 py-0.5 font-mono text-[11px] text-text hover:border-accent/60 disabled:opacity-40"
            >
              + Track
            </button>
          </div>

          <div className="space-y-2">
            {project.tracks.map((track) => {
              const isActive = track.id === activeTrack.id;
              const color = getTrackColor(track.colorIndex);
              const presetIdx = STUDIO_PRESET_OPTIONS.findIndex(
                (opt) =>
                  opt.synthMode === track.synthMode &&
                  (opt.synthMode === "psg"
                    ? opt.psgWaveform === track.psgWaveform
                    : Boolean(opt.isDrum) === (track.channel === GM_DRUM_CHANNEL) &&
                      opt.program === track.program),
              );

              return (
                <div
                  key={track.id}
                  className={`space-y-2 rounded-control border p-2.5 transition-colors ${
                    isActive ? "border-accent bg-elevated" : "border-border bg-canvas"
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
                        className="h-3.5 w-1.5 shrink-0 rounded-[1px]"
                        style={{ backgroundColor: color }}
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
                            ? "border-danger bg-surface text-danger"
                            : "border-border bg-surface text-text-muted"
                        }`}
                      >
                        M
                      </button>
                      <button
                        type="button"
                        onClick={() => handleUpdateTrack(track.id, { solo: !track.solo })}
                        className={`cursor-pointer rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px] ${
                          track.solo
                            ? "border-track-2 bg-surface text-track-2"
                            : "border-border bg-surface text-text-muted"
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
                    value={presetIdx >= 0 ? presetIdx : 0}
                    onChange={(e) => {
                      const opt = STUDIO_PRESET_OPTIONS[Number(e.target.value)];
                      if (!opt) return;
                      handleUpdateTrack(track.id, {
                        synthMode: opt.synthMode,
                        program: opt.program,
                        psgWaveform: opt.psgWaveform,
                        channel: opt.isDrum
                          ? GM_DRUM_CHANNEL
                          : track.channel === GM_DRUM_CHANNEL
                            ? 0
                            : track.channel,
                      });
                    }}
                    className="w-full rounded-control border border-border bg-surface px-2 py-1 text-[11px] text-text"
                  >
                    {STUDIO_PRESET_OPTIONS.map((opt, idx) => (
                      <option key={opt.label} value={idx}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-text-muted">
                    <span>
                      {track.channel === GM_DRUM_CHANNEL
                        ? "CH10"
                        : `CH${String(track.channel + 1).padStart(2, "0")}`}{" "}
                      · {track.notes.length}N
                    </span>
                    <input
                      type="range"
                      aria-label={`${track.name} volume`}
                      min={0}
                      max={127}
                      value={track.volume}
                      onChange={(e) =>
                        handleUpdateTrack(track.id, { volume: Number(e.target.value) })
                      }
                      className="h-1 w-20 cursor-pointer accent-accent"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </aside>

        <div className="space-y-2 lg:col-span-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border bg-surface px-3 py-2 text-xs">
            <div className="flex items-center gap-2">
              <span
                className="size-2 rounded-full"
                style={{ backgroundColor: getTrackColor(activeTrack.colorIndex) }}
                aria-hidden="true"
              />
              <span className="font-semibold text-text">{activeTrack.name}</span>
              <span className="font-mono text-[11px] text-text-muted">
                {t(locale, "studioHint")}
              </span>
            </div>

            {selectedNote && (
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <button
                  type="button"
                  onClick={() =>
                    handleUpdateSelectedNote({
                      durationTicks: Math.max(60, selectedNote.durationTicks - 120),
                    })
                  }
                  className="cursor-pointer rounded-control border border-border bg-elevated px-1.5 py-0.5 text-text"
                >
                  LEN -
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleUpdateSelectedNote({
                      durationTicks: Math.min(1920, selectedNote.durationTicks + 120),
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
            project={project}
            activeTrack={activeTrack}
            selectedNoteId={selectedNoteId}
            playheadTimeSeconds={status.currentTime}
            durationSeconds={compiledSong.durationSeconds}
            onSelectNote={setSelectedNoteId}
            onAddNote={handleAddNote}
            onRemoveNote={handleRemoveNote}
            onPreviewPitch={(pitch) => void auditionNote(activeTrack, pitch, noteVelocity)}
          />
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
                Publish to ChipTube
              </h2>
              <button
                type="button"
                onClick={() => setPublishOpen(false)}
                className="cursor-pointer text-xs text-text-muted hover:text-text"
              >
                Close
              </button>
            </div>

            {authState?.state !== "signedIn" ? (
              <div className="mt-4 space-y-4 text-center">
                <p className="text-sm text-text-muted">
                  Your Studio project is saved locally in this browser. Sign in to publish it to
                  ChipTube.
                </p>
                <button
                  type="button"
                  onClick={signIn}
                  className="cursor-pointer rounded-control bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground"
                >
                  Sign in to Publish
                </button>
              </div>
            ) : (
              <form onSubmit={(e) => void handlePublish(e)} className="mt-4 space-y-3">
                <div>
                  <label htmlFor="pub-title" className="block text-xs font-medium text-text">
                    Title
                  </label>
                  <input
                    id="pub-title"
                    type="text"
                    required
                    maxLength={MAX_TITLE_LENGTH}
                    value={project.title}
                    onChange={(e) => setProject((prev) => ({ ...prev, title: e.target.value }))}
                    className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text"
                  />
                </div>

                <div>
                  <label htmlFor="pub-desc" className="block text-xs font-medium text-text">
                    Description
                  </label>
                  <textarea
                    id="pub-desc"
                    rows={3}
                    maxLength={MAX_DESCRIPTION_LENGTH}
                    value={publishDescription}
                    onChange={(e) => setPublishDescription(e.target.value)}
                    placeholder="Created in ChipTube Studio..."
                    className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted"
                  />
                </div>

                <div>
                  <label htmlFor="pub-tags" className="block text-xs font-medium text-text">
                    Tags (comma separated)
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
                    Visibility
                  </label>
                  <select
                    id="pub-status"
                    value={publishStatus}
                    onChange={(e) =>
                      setPublishStatus(e.target.value === "draft" ? "draft" : "published")
                    }
                    className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text"
                  >
                    <option value="published">Public</option>
                    <option value="draft">Draft (Only me)</option>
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
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={publishing}
                    className="cursor-pointer rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-accent-foreground disabled:opacity-40"
                  >
                    {publishing ? "Publishing..." : "Publish"}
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
