import { Icon } from "@/components/ui/icon";
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { LinkedText } from "@/components/ui/linked-text";
import { panelActivation } from "@/components/ui/panel-activation";
import { useLocale } from "@/hooks/use-preferences";
import { usePlaybackSession } from "@/hooks/use-playback";
import type { MidiImport } from "@/hooks/use-midi-import";
import { t, type MessageKey } from "@/lib/i18n";
import { formatBpm, formatSeconds } from "@/lib/format";
import { parseSmfDocumentBlob, createMidiSong, type MidiDocument, type MidiSong } from "@/lib/midi";
import {
  midiTextChunk,
  midiTextPage,
  midiTexts,
  readMidiText,
  textEncodings,
  textKinds,
  TEXT_PAGE_SIZE,
  type TextEncoding,
} from "@/lib/midi/text";
import { midiReadError } from "./midi-read-error";
import { FilePlayback, MidiFile } from "./midi-file";

function Pages({
  page,
  pages,
  onPage,
}: {
  page: number;
  pages: number;
  onPage: (index: number) => void;
}) {
  const locale = useLocale();
  if (pages <= 1) return null;
  return (
    <div className="actions line">
      <button className="minor" type="button" disabled={!page} onClick={() => onPage(page - 1)}>
        {t(locale, "midiTextPrev")}
      </button>
      <output className="mono">
        {page + 1} / {pages}
      </output>
      <button
        className="minor"
        type="button"
        disabled={page + 1 >= pages}
        onClick={() => onPage(page + 1)}
      >
        {t(locale, "midiTextNext")}
      </button>
    </div>
  );
}

function TextEntry({
  data,
  encoding,
  links,
}: {
  data: Uint8Array;
  encoding: TextEncoding;
  links: boolean;
}) {
  const locale = useLocale();
  const [page, setPage] = useState(0);
  const source = useMemo(() => readMidiText(data, encoding), [data, encoding]);
  const chunk = midiTextChunk(source, page);
  return (
    <>
      {typeof source !== "string" && <p>{t(locale, "midiTextBytes")}</p>}
      <p dir="auto" style={{ whiteSpace: "pre-wrap" }}>
        {links && typeof source === "string" && chunk.start !== undefined ? (
          <LinkedText text={source} start={chunk.start} end={chunk.start + chunk.text.length} />
        ) : (
          chunk.text
        )}
      </p>
      <Pages page={page} pages={chunk.pages} onPage={setPage} />
    </>
  );
}

const kindLabels = {
  text: "midiText",
  lyrics: "midiLyrics",
  copyright: "midiCopyright",
} as const;

function TextViewer({ lists }: { lists: ReturnType<typeof midiTexts> }) {
  const locale = useLocale();
  const kinds = textKinds.filter((kind) => lists[kind].count);
  const [kind, setKind] = useState(kinds[0]);
  const [encoding, setEncoding] = useState<TextEncoding>("UTF-8");
  const [page, setPage] = useState(0);
  const list = lists[kind];
  return (
    <div className="stack">
      <p>{t(locale, "midiLocalText")}</p>
      <label>
        {t(locale, "midiTextKind")}
        <span className="fieldFrame">
          <select
            value={kind}
            onChange={(event) => {
              setKind(kinds[event.currentTarget.selectedIndex]);
              setPage(0);
            }}
          >
            {kinds.map((item) => (
              <option key={item} value={item}>
                {t(locale, kindLabels[item])} ({lists[item].count})
              </option>
            ))}
          </select>
        </span>
      </label>
      <label>
        {t(locale, "midiTextEncoding")}
        <span className="fieldFrame">
          <select
            value={encoding}
            onChange={(event) => setEncoding(textEncodings[event.currentTarget.selectedIndex])}
          >
            {textEncodings.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </span>
      </label>
      <Pages page={page} pages={Math.ceil(list.count / TEXT_PAGE_SIZE)} onPage={setPage} />
      {midiTextPage(list, page).map(({ track, event }, i) => (
        <div className="info" key={[kind, page, i, encoding].join("-")}>
          <strong>
            {t(locale, "unnamedTrack")}
            {track + 1} · {event.tick} tick
          </strong>
          <TextEntry data={event.data} encoding={encoding} links={kind === "text"} />
        </div>
      ))}
    </div>
  );
}

function TextInfo({
  song,
  open,
  onToggle,
}: {
  song: MidiSong;
  open: boolean;
  onToggle: () => void;
}) {
  const locale = useLocale();
  const lists = useMemo(() => midiTexts(song), [song]);
  const available = textKinds.some((kind) => lists[kind].count);
  return (
    <>
      <p>
        {t(locale, lists.text.count ? "midiHasText" : "midiNoText")} ·{" "}
        {t(locale, lists.lyrics.count ? "midiHasLyrics" : "midiNoLyrics")} ·{" "}
        {t(locale, lists.copyright.count ? "midiHasCopyright" : "midiNoCopyright")}
      </p>
      {available && (
        <button type="button" className="minor" aria-expanded={open} onClick={onToggle}>
          {t(locale, open ? "midiCloseText" : "midiViewText")}
        </button>
      )}
      {open && <TextViewer lists={lists} />}
    </>
  );
}

function SongInfo({ song }: { song: MidiSong }) {
  const locale = useLocale();
  const { numerator, denominator } = song.timeSignatures[0];
  const tracks = song.tracks.length;
  const notes = song.tracks.reduce((n, track) => n + track.notes.length, 0);
  const noteCount = (n: number) => n + t(locale, n === 1 ? "previewNote" : "previewNotes");
  return (
    <p>
      Format {song.format} · {song.ppq ? "PPQ " + song.ppq : "SMPTE"} · {numerator}/{denominator} ·{" "}
      {formatBpm(song.tempos[0].bpm)} BPM
      <br />
      {tracks}
      {t(locale, tracks === 1 ? "previewTrack" : "previewTracks")} ·{" "}
      {formatSeconds(song.durationSeconds)} · {noteCount(notes)}
      {song.tracks.map(({ index, name, notes }) => (
        <Fragment key={index}>
          <br />
          <bdi>
            {name
              .slice(0, 128)
              .replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}]/gu, " ")
              .trim() || t(locale, "unnamedTrack") + (index + 1)}
            {name.length > 128 && "…"}
          </bdi>{" "}
          · {noteCount(notes.length)}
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
  const [showText, setShowText] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [patterns, setPatterns] = useState<MidiDocument | null>(null);
  const [input, setInput] = useState<MidiImport | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  function preview(doc: MidiDocument, file: File, patternIndex?: number) {
    setError(null);
    setShowText(false);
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
    <Dialog
      title={t(locale, listen ? "previewOriginal" : "openMidi")}
      deferCloseEnter
      onDismiss={onDismiss}
    >
      <div className="stack">
        {listen ? (
          <>
            <div className="info">
              <strong>{file?.name}</strong>
            </div>
            <FilePlayback player={player} />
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
                <span className="fieldFrame">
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
                </span>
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
                {...panelActivation}
                onClick={() => {
                  setListen(true);
                  void player.play();
                }}
              >
                <Icon name="play" />
                {t(locale, "preview")}
              </button>
            )}
          </>
        )}
        {input && (
          <TextInfo song={input.song} open={showText} onToggle={() => setShowText(!showText)} />
        )}
        {edit}
      </div>
    </Dialog>
  );
}
