import { usePlaybackStatus } from "@/hooks/use-playback";
import { useLocale } from "@/hooks/use-preferences";
import { MidiFile, FilePlayback } from "@/components/playback/midi-file";
import { midiReadError } from "@/components/playback/midi-read-error";
import type { PlaybackSession } from "@/lib/audio";
import { t } from "@/lib/i18n";
import type { MidiSongSummary } from "@/lib/midi";

export function FileInput({
  player,
  file,
  summary,
  onFile,
}: {
  player: PlaybackSession;
  file: File | null;
  summary: MidiSongSummary | null;
  onFile: (file: File) => void;
}) {
  const locale = useLocale();
  const status = usePlaybackStatus(player);
  return (
    <>
      <MidiFile file={file} onFile={onFile} />
      {status.loading ? (
        <output>{t(locale, "loading")}</output>
      ) : !status.ready && status.error ? (
        <p role="alert">{t(locale, midiReadError(status.error))}</p>
      ) : summary ? (
        <>
          <FilePlayback player={player} />
          <small className="mono">
            SMF {summary.format} · {Math.round(summary.initialBpm)} BPM · {t(locale, "statTracks")}{" "}
            {summary.trackCount} · {t(locale, "statNotes")} {summary.noteCount}
          </small>
        </>
      ) : (
        <p>{t(locale, "midiFileHelp")}</p>
      )}
    </>
  );
}
