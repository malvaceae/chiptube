import type { CSSProperties } from "react";
import { mixState } from "@/lib/mix";
import { ChannelButtons, ClearSolos } from "@/components/playback/controls";
import { Icon } from "@/components/ui/icon";
import { Slider } from "@/components/ui/slider";
import { getTrackColor } from "@/components/ui/track-color";
import { panelActivation } from "@/components/ui/panel-activation";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { formatChannel } from "@/lib/format";
import { getGmInstrumentName } from "@/lib/midi";
import type { StudioProject, StudioTrack } from "@/lib/studio/project";
import type { TrackFields } from "@/lib/studio/editor";

export function trackLabel(track: StudioTrack, source: StudioProject["source"]) {
  const part = source?.parts.get(track.id);
  if (
    !part ||
    track.synthMode !== "sf2" ||
    part.program !== track.program ||
    part.isDrum !== track.isDrum
  )
    return track.name;
  const instrument = getGmInstrumentName(track.program, track.isDrum);
  return track.name === instrument ? instrument : instrument + " · " + track.name;
}

interface TrackRackProps {
  tracks: StudioTrack[];
  source: StudioProject["source"];
  multiPort: boolean;
  activeId: string;
  mini?: boolean;
  clearSolos?: () => void;
  canAdd: boolean;
  onAdd: () => void;
  onSelect: (id: string) => void;
  onSettings: (id: string) => void;
  onUpdate: (id: string, patch: Partial<TrackFields>, group?: string) => void;
  endGroup: () => void;
}

export function TrackRack({
  tracks,
  source,
  multiPort,
  activeId,
  mini,
  clearSolos,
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
    const state = mixState(track.muted, track.solo, !!clearSolos);
    const active = track.id === activeId;
    const id = source
      ? formatChannel(track.channel, track.port, multiPort)
      : String(i + 1).padStart(2, "0");
    const label = trackLabel(track, source);
    const name = id + " " + label;
    return (
      <div
        key={track.id}
        title={name}
        className={active ? "strip sel" : "strip"}
        style={{ "--ink": getTrackColor(track.colorIndex) } as CSSProperties}
      >
        <div className="line">
          <button
            type="button"
            className="partBtn"
            aria-pressed={active}
            aria-label={t(locale, "selectTrack") + " " + name + " · " + t(locale, state)}
            onClick={() => onSelect(track.id)}
          >
            <span className="id mono">{id}</span>
            <strong data-mix={state}>{label}</strong>
          </button>
          <ChannelButtons
            state={state}
            name={name}
            muted={track.muted}
            solo={track.solo}
            onMute={() => onUpdate(track.id, { muted: !track.muted })}
            onSolo={() => onUpdate(track.id, { solo: !track.solo })}
          />
          {mini && (
            <button
              type="button"
              className="ib narrowSound"
              aria-label={sound + " " + name}
              title={sound}
              {...panelActivation}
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
              label={name + " " + t(locale, "volume")}
              onChange={(volume) => onUpdate(track.id, { volume }, "volume:" + track.id)}
              onCommit={endGroup}
            />
            <button
              type="button"
              className="ib small"
              aria-label={sound + " " + name}
              title={sound}
              {...panelActivation}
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
        <p>
          {t(locale, "trackHelp")} {t(locale, "soloHelp")}
        </p>
        <button
          type="button"
          className="minor addToRack"
          {...panelActivation}
          onClick={onAdd}
          disabled={!canAdd}
        >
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
        {clearSolos && <ClearSolos onClear={clearSolos} />}
        <button
          type="button"
          className="ib small"
          aria-label={add}
          title={add}
          disabled={!canAdd}
          {...panelActivation}
          onClick={onAdd}
        >
          <Icon name="plus" />
        </button>
      </div>
      <div className="rackScroll">{strips}</div>
    </aside>
  );
}
