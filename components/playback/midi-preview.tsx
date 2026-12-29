import { Icon } from "@/components/ui/icon";
import { useLayoutEffect, useRef, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { useLocale } from "@/hooks/use-preferences";
import { usePlaybackSession } from "@/hooks/use-playback";
import type { MidiImport } from "@/hooks/use-midi-import";
import { t, type MessageKey } from "@/lib/i18n";
import { formatSeconds } from "@/lib/format";
import { parseSmfDocumentBlob, createMidiSong, summarizeSong, type MidiDocument } from "@/lib/midi";
import { midiReadError } from "./midi-read-error";
import { FilePlayback, MidiFile } from "./midi-file";

export default function MidiPreview({
  onDismiss,
  onEdit,
}: {
  onDismiss: () => void;
  onEdit: (input: MidiImport) => void;
}) {
  const locale = useLocale();
  const player = usePlaybackSession();
  const pending = useRef<AbortController | null>(null);
  const [listen, setListen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [patterns, setPatterns] = useState<MidiDocument | null>(null);
  const [input, setInput] = useState<MidiImport | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  function preview(doc: MidiDocument, file: File, patternIndex?: number) {
    setError(null);
    setInput(null);
    player.stop();
    try {
      const song = createMidiSong(doc, { patternIndex });
      setInput({ song, title: file.name.replace(/\.(mid|midi)$/i, "") });
      void player.load(song);
    } catch (e) {
      setError(midiReadError(e));
    }
  }
  async function select(next: File) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    player.stop();
    setFile(next);
    setError(null);
    setPatterns(null);
    setInput(null);
    try {
      const doc = await parseSmfDocumentBlob(next, controller.signal);
      if (controller.signal.aborted) return;
      if (doc.format === 2) setPatterns(doc);
      else preview(doc, next);
    } catch (e) {
      if (!controller.signal.aborted) setError(midiReadError(e));
    }
  }

  const summary = input && summarizeSong(input.song);
  function exit() {
    if (!listen) return onDismiss();
    player.pause();
    setListen(false);
  }
  const edit =
    input &&
    (summary?.ppq ? (
      <button type="button" className="primary" onClick={() => onEdit(input)}>
        {t(locale, "editSeparately")}
      </button>
    ) : (
      <p>{t(locale, "smptePreview")}</p>
    ));
  return (
    <Dialog title={t(locale, listen ? "previewOriginal" : "openMidi")} onDismiss={exit}>
      <div className="stack">
        {listen ? (
          <>
            <div className="info">
              <strong>{file?.name}</strong>
            </div>
            <FilePlayback player={player} />
            {edit}
          </>
        ) : (
          <>
            <p>{t(locale, "previewPrivate")}</p>
            <MidiFile file={file} onFile={select}>
              {summary && (
                <p>
                  Format {summary.format} · {summary.ppq ? "PPQ " + summary.ppq : "SMPTE"} ·{" "}
                  {Math.round(summary.initialBpm)} BPM · {formatSeconds(summary.durationSeconds)}
                  <br />
                  {t(locale, "statTracks")} {summary.trackCount} · {t(locale, "statNotes")}{" "}
                  {summary.noteCount}
                </p>
              )}
            </MidiFile>
            {patterns && file && (
              <label>
                {t(locale, "midiChoosePattern")}
                <select
                  value={input?.song.tracks[0]?.index ?? ""}
                  onChange={(event) => preview(patterns, file, Number(event.currentTarget.value))}
                >
                  <option value="" disabled>
                    {t(locale, "midiChoosePattern")}
                  </option>
                  {patterns.tracks.map((_, i) => (
                    <option key={i} value={i}>
                      {t(locale, "midiPattern")} {i + 1}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {error ? (
              <p role="alert">{t(locale, error)}</p>
            ) : file && !input && !patterns ? (
              <output>{t(locale, "loading")}</output>
            ) : null}
            {input && (
              <button
                type="button"
                className="minor"
                onClick={() => {
                  setListen(true);
                  void player.play();
                }}
              >
                <Icon name="play" />
                {t(locale, "preview")}
              </button>
            )}
            {edit}
          </>
        )}
      </div>
    </Dialog>
  );
}
