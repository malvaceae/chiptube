import { Icon } from "@/components/ui/icon";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { useLocale } from "@/hooks/use-preferences";
import { usePlaybackSession } from "@/hooks/use-playback";
import type { MidiImport } from "@/hooks/use-midi-import";
import { t, type MessageKey } from "@/lib/i18n";
import { formatSeconds } from "@/lib/format";
import { parseSmfDocumentBlob, createMidiSong, type MidiDocument, type MidiSong } from "@/lib/midi";
import { midiReadError } from "./midi-read-error";
import { FilePlayback, MidiFile } from "./midi-file";

function SongInfo({ song }: { song: MidiSong }) {
  const locale = useLocale();
  const { numerator, denominator } = song.timeSignatures[0];
  // Format 2では、選択中のパターンに属するテキストだけを調べる。
  const hasText = song.tracks.some(({ index }) =>
    song.document.tracks[index].events.some(
      (e) => e.type === "meta" && e.metaType >= 1 && e.metaType <= 9 && e.data.length > 0,
    ),
  );
  const tracks = song.tracks.length;
  const notes = song.tracks.reduce((n, track) => n + track.notes.length, 0);
  const noteCount = (n: number) => n + t(locale, n === 1 ? "previewNote" : "previewNotes");
  return (
    <p>
      Format {song.format} · {song.ppq ? "PPQ " + song.ppq : "SMPTE"} · {numerator}/{denominator} ·{" "}
      {Math.round(song.tempos[0].bpm)} BPM
      <br />
      {tracks}
      {t(locale, tracks === 1 ? "previewTrack" : "previewTracks")} ·{" "}
      {t(locale, hasText ? "midiHasText" : "midiNoText")} · {formatSeconds(song.durationSeconds)} ·{" "}
      {noteCount(notes)}
      {song.tracks.map(({ index, name, notes }) => (
        <Fragment key={index}>
          <br />
          <bdi>{name.trim() || t(locale, "unnamedTrack") + (index + 1)}</bdi> ·{" "}
          {noteCount(notes.length)}
        </Fragment>
      ))}
    </p>
  );
}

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

  const edit =
    input &&
    (input.song.ppq ? (
      <button type="button" className="primary" onClick={() => onEdit(input)}>
        {t(locale, "editSeparately")}
      </button>
    ) : (
      <p>{t(locale, "smptePreview")}</p>
    ));
  return (
    <Dialog title={t(locale, listen ? "previewOriginal" : "openMidi")} onDismiss={onDismiss}>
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
            <MidiFile file={file} onFile={select} details>
              {input && <SongInfo song={input.song} />}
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
