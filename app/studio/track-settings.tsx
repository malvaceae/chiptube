import { useLocale } from "@/hooks/use-preferences";
import { ChannelButtons } from "@/components/playback/controls";
import { Slider } from "@/components/ui/slider";
import { t } from "@/lib/i18n";
import { getGmInstrumentName } from "@/lib/midi";
import type { StudioEdit } from "@/lib/studio/editor";
import { STUDIO_PRESET_OPTIONS, type StudioTrack } from "@/lib/studio/project";
export function TrackSettings({
  track,
  canDelete,
  commitEdit,
  endGroup,
  onRemove,
  onDone,
}: {
  track: StudioTrack;
  canDelete: boolean;
  commitEdit: (edit: StudioEdit, group?: string) => void;
  endGroup: () => void;
  onRemove: () => void;
  onDone: () => void;
}) {
  const locale = useLocale();
  const selected = STUDIO_PRESET_OPTIONS.findIndex(
    (opt) =>
      opt.synthMode === track.synthMode &&
      (opt.synthMode === "psg"
        ? opt.psgWaveform === track.psgWaveform
        : track.bank === 0 &&
          Boolean(opt.isDrum) === track.isDrum &&
          opt.program === track.program),
  );
  return (
    <div className="stack">
      <div className="info">
        <strong>{track.name}</strong>{" "}
        <span className="mono">
          {track.port ? "P" + (track.port + 1) + " " : ""}CH
          {String(track.channel + 1).padStart(2, "0")}
        </span>
      </div>
      <label>
        {t(locale, "instrument")}
        <select
          value={selected}
          onChange={(e) => {
            const preset = STUDIO_PRESET_OPTIONS[Number(e.target.value)];
            if (preset) commitEdit({ type: "instrument", trackId: track.id, preset });
          }}
        >
          {selected < 0 && (
            <option value={-1}>
              SF2: {getGmInstrumentName(track.program, track.isDrum)} ({track.program}){" "}
              {track.bank !== 0 && " · Bank " + track.bank}
            </option>
          )}
          {STUDIO_PRESET_OPTIONS.map((opt, i) => (
            <option key={opt.label} value={i}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>
      {(["volume", "pan"] as const).map((key) => (
        <div key={key} className="line">
          {t(locale, key)}
          <div className="seek">
            <Slider
              label={t(locale, key)}
              value={track[key]}
              max={127}
              onChange={(value) =>
                commitEdit(
                  { type: "track", trackId: track.id, patch: { [key]: value } },
                  key + "-" + track.id,
                )
              }
              onCommit={endGroup}
            />
          </div>
          <span className="mono">{track[key]}</span>
        </div>
      ))}
      <div className="line">
        <ChannelButtons
          name={track.name}
          muted={track.muted}
          solo={track.solo}
          onMute={() =>
            commitEdit({ type: "track", trackId: track.id, patch: { muted: !track.muted } })
          }
          onSolo={() =>
            commitEdit({ type: "track", trackId: track.id, patch: { solo: !track.solo } })
          }
        />
        <small>{t(locale, "trackMix")}</small>
      </div>
      <button type="button" className="primary" onClick={onDone}>
        {t(locale, "done")}
      </button>
      {canDelete && (
        <button type="button" className="minor danger" onClick={onRemove}>
          {t(locale, "removeTrack")}
        </button>
      )}
    </div>
  );
}
