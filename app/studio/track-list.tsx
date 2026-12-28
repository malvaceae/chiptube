import { type CSSProperties } from "react";
import { ChannelButtons } from "@/components/playback/controls";
import { useLocale } from "@/components/shell/preferences";
import { Icon } from "@/components/ui/icon";
import { Slider } from "@/components/ui/slider";
import { getTrackColor } from "@/components/ui/track-color";
import { t } from "@/lib/i18n";
import { getGmInstrumentName } from "@/lib/midi";
import type { StudioEdit, TrackFields } from "@/lib/studio/editor";
import { STUDIO_PRESET_OPTIONS, type StudioTrack } from "@/lib/studio/project";

interface TrackListProps {
  tracks: StudioTrack[];
  activeId: string;
  canAdd: boolean;
  onAdd: () => void;
  onSelect: (id: string) => void;
  onSettings: (id: string) => void;
  onUpdate: (id: string, patch: Partial<TrackFields>, group?: string) => void;
  endGroup: () => void;
}

export function TrackList({
  tracks,
  activeId,
  canAdd,
  onAdd,
  onSelect,
  onSettings,
  onUpdate,
  endGroup,
}: TrackListProps) {
  const locale = useLocale();
  return (
    <>
      <div className="track-heading">
        <strong>
          {t(locale, "trackList")}{" "}
          <span className="font-mono text-text-muted">{tracks.length}</span>
        </strong>
        <button
          type="button"
          disabled={!canAdd}
          className="button button-icon button-quiet"
          aria-label={t(locale, "addTrack")}
          onClick={onAdd}
        >
          <Icon name="plus" />
        </button>
      </div>
      <div className="track-scroll">
        {tracks.map((track, i) => {
          const selected = track.id === activeId;
          const name = track.name || `${t(locale, "trackList")} ${i + 1}`;
          return (
            <div
              key={track.id}
              className="track-strip"
              data-active={selected}
              style={{ "--ink": getTrackColor(track.colorIndex) } as CSSProperties}
            >
              <div className="track-strip-top">
                <button
                  type="button"
                  className="track-pick"
                  aria-pressed={selected}
                  aria-label={`${t(locale, "selectTrack")} ${name}`}
                  onClick={() => onSelect(track.id)}
                >
                  <span>{String(i + 1).padStart(2, "0")}</span>
                  <strong>{name}</strong>
                </button>
                <ChannelButtons
                  locale={locale}
                  name={name}
                  muted={track.muted}
                  solo={track.solo}
                  onMute={() => onUpdate(track.id, { muted: !track.muted })}
                  onSolo={() => onUpdate(track.id, { solo: !track.solo })}
                />
              </div>
              <div className="track-strip-level">
                <Slider
                  label={`${t(locale, "volume")} ${name}`}
                  value={track.volume}
                  max={127}
                  onChange={(volume) => onUpdate(track.id, { volume }, "volume-" + track.id)}
                  onCommit={endGroup}
                />
                <button
                  type="button"
                  className="button button-icon button-quiet"
                  onClick={() => onSettings(track.id)}
                  aria-label={`${t(locale, "soundLevels")} ${name}`}
                  aria-haspopup="dialog"
                >
                  <Icon name="mixer" size={15} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

export function TrackSettings({
  track,
  canDelete,
  commitEdit,
  endGroup,
  onRemove,
}: {
  track: StudioTrack;
  canDelete: boolean;
  commitEdit: (edit: StudioEdit, group?: string) => void;
  endGroup: () => void;
  onRemove: () => void;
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
    <>
      <p className="font-semibold">
        {track.name}{" "}
        <span className="font-mono text-xs text-text-muted">
          {track.port ? `P${track.port + 1} ` : ""}CH{String(track.channel + 1).padStart(2, "0")}
        </span>
      </p>
      <label className="grid gap-1">
        {t(locale, "instrument")}
        <select
          className="field w-full"
          value={selected}
          onChange={(event) => {
            const preset = STUDIO_PRESET_OPTIONS[Number(event.currentTarget.value)];
            if (preset) commitEdit({ type: "instrument", trackId: track.id, preset });
          }}
        >
          {selected < 0 && (
            <option value={-1} disabled>
              SF2: {getGmInstrumentName(track.program, track.isDrum)} ({track.program})
              {track.bank !== 0 && ` · Bank ${track.bank}`}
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
        <label key={key} className="flex items-center gap-3">
          {t(locale, key)}
          <Slider
            label={t(locale, key)}
            max={127}
            value={track[key]}
            className="flex-1"
            onChange={(value) =>
              commitEdit(
                { type: "track", trackId: track.id, patch: { [key]: value } },
                key + "-" + track.id,
              )
            }
            onCommit={endGroup}
          />
          <span className="w-8 text-right font-mono">{track[key]}</span>
        </label>
      ))}
      {canDelete && (
        <button type="button" className="button button-danger" onClick={onRemove}>
          {t(locale, "removeTrack")}
        </button>
      )}
    </>
  );
}
