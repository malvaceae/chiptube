import type { CSSProperties } from "react";
import { ChannelButtons } from "@/components/playback/controls";
import { Icon } from "@/components/ui/icon";
import { Slider } from "@/components/ui/slider";
import { getTrackColor } from "@/components/ui/track-color";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import type { StudioTrack } from "@/lib/studio/project";
import type { TrackFields } from "@/lib/studio/editor";

interface TrackRackProps {
  tracks: StudioTrack[];
  activeId: string;
  mini?: boolean;
  canAdd: boolean;
  onAdd: () => void;
  onSelect: (id: string) => void;
  onSettings: (id: string) => void;
  onUpdate: (id: string, patch: Partial<TrackFields>, group?: string) => void;
  endGroup: () => void;
}

export function TrackRack({
  tracks,
  activeId,
  mini,
  canAdd,
  onAdd,
  onSelect,
  onSettings,
  onUpdate,
  endGroup,
}: TrackRackProps) {
  const locale = useLocale();
  const sound = t(locale, "studioSoundHint");
  const add = t(locale, "addTrack");
  const strips = tracks.map((track, i) => {
    const active = track.id === activeId;
    const name = t(locale, "selectTrack") + " " + track.name;
    return (
      <div
        key={track.id}
        className={active ? "strip sel" : "strip"}
        style={{ "--ink": getTrackColor(track.colorIndex) } as CSSProperties}
      >
        <div className="line">
          <button
            type="button"
            className="partBtn"
            aria-pressed={active}
            aria-label={name}
            title={name}
            onClick={() => onSelect(track.id)}
          >
            <span className="id mono">{String(i + 1).padStart(2, "0")}</span>
            <strong>{track.name}</strong>
          </button>
          <ChannelButtons
            name={track.name}
            muted={track.muted}
            solo={track.solo}
            onMute={() => onUpdate(track.id, { muted: !track.muted })}
            onSolo={() => onUpdate(track.id, { solo: !track.solo })}
          />
          {mini && (
            <button
              type="button"
              className="ib narrowSound"
              aria-label={sound + " " + track.name}
              title={sound}
              onClick={() => onSettings(track.id)}
            >
              <Icon name="mixer" size={15} />
            </button>
          )}
        </div>
        {!mini && (
          <div className="line mixLevel">
            <Slider
              max={127}
              value={track.volume}
              label={track.name + " " + t(locale, "volume")}
              onChange={(volume) => onUpdate(track.id, { volume }, "volume:" + track.id)}
              onCommit={endGroup}
            />
            <button
              type="button"
              className="ib small"
              aria-label={sound}
              title={sound}
              onClick={() => onSettings(track.id)}
            >
              <Icon name="mixer" size={15} />
            </button>
          </div>
        )}
      </div>
    );
  });
  if (mini)
    return (
      <>
        <div className="dialogTracks">{strips}</div>
        <p>{t(locale, "trackHelp")}</p>
        <button type="button" className="minor addToRack" onClick={onAdd} disabled={!canAdd}>
          <Icon name="plus" size={16} />
          {add}
        </button>
      </>
    );
  return (
    <aside className="rack">
      <div className="line rackTitle">
        <strong>
          {t(locale, "trackList")} <span className="mono dim">{tracks.length}</span>
        </strong>
        <button
          type="button"
          className="ib small"
          aria-label={add}
          title={add}
          disabled={!canAdd}
          onClick={onAdd}
        >
          <Icon name="plus" />
        </button>
      </div>
      <div className="rackScroll">{strips}</div>
    </aside>
  );
}
