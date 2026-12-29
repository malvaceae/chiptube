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
  return (
    <Dialog title={t(locale, "openMidi")} onDismiss={onDismiss}>
      <div className="stack">
        <p>{t(locale, "previewPrivate")}</p>
        <MidiFile file={file} onFile={select} />
        {patterns && file && (
          <label>
            {t(locale, "midiChoosePattern")}
            <select
              defaultValue=""
              onChange={(e) => preview(patterns, file, Number(e.currentTarget.value))}
            >
              <option disabled value="">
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
        ) : file && !patterns && !input ? (
          <output>{t(locale, "loading")}</output>
        ) : null}
        {input && summary && (
          <>
            <div className="info">
              <strong>
                Format {summary.format} · {summary.ppq ? "PPQ " + summary.ppq : "SMPTE"} ·{" "}
                {Math.round(summary.initialBpm)} BPM · {formatSeconds(summary.durationSeconds)}
              </strong>
              <p>
                {t(locale, "statTracks")} {summary.trackCount} · {t(locale, "statNotes")}{" "}
                {summary.noteCount}
              </p>
            </div>
            <FilePlayback player={player} />
            {summary.ppq ? (
              <button type="button" className="primary" onClick={() => onEdit(input)}>
                {t(locale, "editSeparately")}
              </button>
            ) : (
              <p>{t(locale, "smptePreview")}</p>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
