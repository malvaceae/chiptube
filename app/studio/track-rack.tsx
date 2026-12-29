import { type CSSProperties } from "react";
import { ChannelButtons } from "@/components/playback/controls";
import { useLocale } from "@/hooks/use-preferences";
import { Icon } from "@/components/ui/icon";
import { Slider } from "@/components/ui/slider";
import { getTrackColor } from "@/components/ui/track-color";
import { t } from "@/lib/i18n";
import type { TrackFields } from "@/lib/studio/editor";
import type { StudioTrack } from "@/lib/studio/project";
interface TrackListProps {
  mini?: boolean;
  tracks: StudioTrack[];
  activeId: string;
  canAdd: boolean;
  onAdd: () => void;
  onSelect: (id: string) => void;
  onSettings: (id: string) => void;
  onUpdate: (id: string, patch: Partial<TrackFields>, group?: string) => void;
  endGroup: () => void;
}

export function TrackRack({
  mini,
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
  const strips = tracks.map((track, i) => {
    const selected = activeId === track.id;
    const name = track.name || t(locale, "trackList") + " " + (i + 1);
    return (
      <div
        className={selected ? "strip sel" : "strip"}
        style={{ "--ink": getTrackColor(track.colorIndex) } as CSSProperties}
        key={track.id}
      >
        <div className="line">
          <button
            type="button"
            className="partBtn"
            aria-label={t(locale, "selectTrack") + " " + name}
            aria-pressed={selected}
            onClick={() => onSelect(track.id)}
          >
            <span className="id mono">{String(i + 1).padStart(2, "0")}</span>
            <strong>{name}</strong>
          </button>
          <ChannelButtons
            name={name}
            muted={track.muted}
            solo={track.solo}
            onMute={() => onUpdate(track.id, { muted: !track.muted })}
            onSolo={() => onUpdate(track.id, { solo: !track.solo })}
          />
        </div>
        {!mini && (
          <div className="line mixLevel">
            <Slider
              label={t(locale, "volume") + " " + name}
              value={track.volume}
              max={127}
              onChange={(volume) => onUpdate(track.id, { volume }, "volume-" + track.id)}
              onCommit={endGroup}
            />
            <button
              type="button"
              className="ib small"
              aria-label={t(locale, "soundLevels") + " " + name}
              onClick={() => onSettings(track.id)}
            >
              <Icon name="mixer" size={15} />
            </button>
          </div>
        )}
      </div>
    );
  });
  const add = (
    <button
      type="button"
      className="ib small"
      disabled={!canAdd}
      aria-label={t(locale, "addTrack")}
      title={t(locale, "addTrack")}
      onClick={onAdd}
    >
      <Icon name="plus" />
    </button>
  );
  if (mini)
    return (
      <>
        <div className="dialogTracks">{strips}</div>
        <div className="line">
          {add}
          <p>{t(locale, "trackHelp")}</p>
        </div>
      </>
    );
  return (
    <aside className="rack" aria-label={t(locale, "trackList")}>
      <div className="line rackTitle">
        <strong>
          {t(locale, "trackList")} <span className="mono dim">{tracks.length}</span>
        </strong>
        {add}
      </div>
      <div className="rackScroll">{strips}</div>
    </aside>
  );
}
