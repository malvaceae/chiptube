import { MidiFile, FilePlayback } from "@/components/playback/midi-file";
import { midiReadError } from "@/components/playback/midi-read-error";
import { Icon } from "@/components/ui/icon";
import { usePlaybackStatus } from "@/hooks/use-playback";
import { useLocale } from "@/hooks/use-preferences";
import type { PlaybackSession } from "@/lib/audio";
import { formatDurationMs } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { MidiSongSummary } from "@/lib/midi";

export interface SelectedMidi {
  file: File;
  summary?: MidiSongSummary & { parts: number };
}

function timing(summary: MidiSongSummary) {
  return Math.round(summary.initialBpm) + " BPM · " + formatDurationMs(summary.durationMs);
}

export function FileInput({
  player,
  selected,
  onFile,
  onPreview,
}: {
  player: PlaybackSession;
  selected: SelectedMidi | null;
  onFile: (file: File) => void;
  onPreview: () => void;
}) {
  const locale = useLocale();
  const { loading, ready, error } = usePlaybackStatus(player, !selected?.summary);
  const summary = selected?.summary;
  return (
    <>
      <MidiFile file={selected?.file ?? null} onFile={onFile}>
        {summary && (
          <p>
            SMF · {t(locale, "originalFile")} ·{" "}
            {locale === "ja"
              ? summary.parts + t(locale, "partCount")
              : t(locale, "partCount") + " " + summary.parts}
          </p>
        )}
      </MidiFile>
      {summary ? (
        <div className="line">
          <button type="button" className="minor" onClick={onPreview}>
            <Icon name="play" size={14} />
            {t(locale, "preview")}
          </button>
          <span className="mono dim">{timing(summary)}</span>
        </div>
      ) : loading ? (
        <output>{t(locale, "loading")}</output>
      ) : error && !ready ? (
        <p role="alert">{t(locale, midiReadError(error))}</p>
      ) : (
        <p>{t(locale, "midiFileHelp")}</p>
      )}
    </>
  );
}

export function OriginalPreview({
  player,
  name,
  summary,
  onBack,
}: {
  player: PlaybackSession;
  name: string;
  summary: MidiSongSummary;
  onBack: () => void;
}) {
  const locale = useLocale();
  return (
    <>
      <div className="info">
        <strong>{name}</strong>
        <p>{timing(summary)}</p>
      </div>
      <FilePlayback player={player} />
      <button type="button" className="primary" onClick={onBack}>
        {t(locale, "backToUpload")}
      </button>
    </>
  );
}
