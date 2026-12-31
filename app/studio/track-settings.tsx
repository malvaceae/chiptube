import { useId, useState } from "react";
import { MidiValueInput } from "./midi-value-input";
import { formatChannel } from "@/lib/format";
import { mixState } from "@/lib/mix";
import { ChannelButtons, ClearSolos } from "@/components/playback/controls";
import { Slider } from "@/components/ui/slider";
import { Dialog } from "@/components/ui/dialog";
import { DeleteButton } from "@/components/ui/delete-button";
import { panelActivation } from "@/components/ui/panel-activation";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { getGmInstrumentName } from "@/lib/midi";
import { CENTER_PAN, type StudioEdit } from "@/lib/studio/editor";
import {
  STUDIO_PRESET_OPTIONS,
  createStudioId,
  nextStudioChannel,
  presetAddress,
  type StudioProject,
  type StudioTrack,
} from "@/lib/studio/project";

interface TrackSettingsProps {
  project: StudioProject;
  multiPort: boolean;
  track?: StudioTrack;
  clearSolos?: () => void;
  commitEdit: (edit: StudioEdit, group?: string) => void;
  endGroup: () => void;
  onList: () => void;
  onDismiss: () => void;
}

function MixControl({
  field,
  track,
  commitEdit,
  endGroup,
}: Pick<TrackSettingsProps, "commitEdit" | "endGroup"> & {
  field: "volume" | "pan";
  track: StudioTrack;
}) {
  const locale = useLocale();
  const value = track[field];
  const label = t(locale, field);
  function change(next: number, group?: string) {
    if (next !== value)
      commitEdit({ type: "track", trackId: track.id, patch: { [field]: next } }, group);
  }
  return (
    <div className="mixControl">
      <div className="line">
        <strong>{label}</strong>
        {field === "pan" && (
          <button type="button" className="txtBtn" onClick={() => change(CENTER_PAN)}>
            {t(locale, "centerPan")}
          </button>
        )}
      </div>
      <Slider
        max={127}
        value={value}
        label={field === "pan" ? t(locale, "panLabel") : label}
        onChange={(next) => change(next, field + ":" + track.id)}
        onCommit={endGroup}
      />
      <MidiValueInput label={label} min={0} value={value} onChange={change} />
    </div>
  );
}

export function TrackSettings({
  project,
  multiPort,
  track,
  clearSolos,
  commitEdit,
  endGroup,
  onList,
  onDismiss,
}: TrackSettingsProps) {
  const locale = useLocale();
  const selectId = useId();
  const address = (drums: boolean) =>
    track ? presetAddress(project, track, drums) : nextStudioChannel(project, drums);
  const melody = address(false),
    drums = address(true);
  const [choice, setChoice] = useState(() =>
    STUDIO_PRESET_OPTIONS.findIndex((option) => (option.isDrum ? !!drums : !!melody)),
  );
  const selected = track
    ? STUDIO_PRESET_OPTIONS.findIndex(
        (option) =>
          option.synthMode === track.synthMode &&
          (option.synthMode === "psg"
            ? track.psgWaveform === option.psgWaveform
            : track.bank === 0 &&
              track.isDrum === !!option.isDrum &&
              track.program === option.program),
      )
    : choice;
  const chosen = !track ? STUDIO_PRESET_OPTIONS[choice] : undefined;
  const canAddChoice = !!chosen && (chosen.isDrum ? !!drums : !!melody);
  function addSelected() {
    if (!chosen || !canAddChoice) return;
    commitEdit({ type: "addTrack", id: createStudioId("track"), preset: chosen });
    onDismiss();
  }
  const instrument = (
    <span className="fieldFrame">
      <select
        id={track ? undefined : selectId}
        value={selected}
        onChange={(event) => {
          const index = Number(event.currentTarget.value);
          const preset = STUDIO_PRESET_OPTIONS[index];
          if (!preset) return;
          if (track) commitEdit({ type: "instrument", trackId: track.id, preset });
          else setChoice(index);
        }}
      >
        {selected < 0 && (
          <option value={-1} disabled>
            {track ? getGmInstrumentName(track.program, track.isDrum) : t(locale, "instrument")}
          </option>
        )}
        {STUDIO_PRESET_OPTIONS.map((option, i) => (
          <option key={i} value={i} disabled={option.isDrum ? !drums : !melody}>
            {option.synthMode.toUpperCase()} · {option.label}
          </option>
        ))}
      </select>
    </span>
  );
  if (!track)
    return (
      <Dialog title={t(locale, "addTrack")} onDismiss={onDismiss}>
        <div className="info">
          <label htmlFor={selectId} className="addTrackLabel">
            {t(locale, "chooseInstrument")}
          </label>
          <div className="addTrackRow">
            {instrument}
            <button
              type="button"
              className="primary"
              disabled={!canAddChoice}
              onClick={addSelected}
            >
              {t(locale, "add")}
            </button>
          </div>
        </div>
        <button type="button" className="minor" {...panelActivation} onClick={onList}>
          {t(locale, "studioTrackList")}
        </button>
      </Dialog>
    );
  const names = project.source?.parts.get(track.id)?.trackNames;
  return (
    <Dialog title={track.name} onDismiss={onDismiss}>
      <div
        className="stack trackSettings"
        onPointerDown={(event) => {
          // Chromiumでは数値欄のblurより先にスライダーのinputが発生する。
          const target = event.target;
          if (
            event.button === 0 &&
            event.isPrimary &&
            target instanceof HTMLInputElement &&
            target.type === "range" &&
            document.activeElement?.matches('[role="spinbutton"]')
          )
            target.focus({ preventScroll: true });
        }}
      >
        <div className="trackDetails">
          <div>
            <span className="dim">{t(locale, "midiChannel")}</span>{" "}
            <b className="mono">{formatChannel(track.channel, track.port, multiPort)}</b>
          </div>
          {!!names?.size && (
            <div>
              <span className="dim">
                {t(locale, names.size > 1 ? "originalTracks" : "originalTrack")}
              </span>{" "}
              <bdi>{[...names].join(" · ")}</bdi>
            </div>
          )}
        </div>
        <label>
          {t(locale, "instrument")}
          {instrument}
        </label>
        <MixControl field="volume" track={track} commitEdit={commitEdit} endGroup={endGroup} />
        <MixControl field="pan" track={track} commitEdit={commitEdit} endGroup={endGroup} />
        <div className="line trackMix">
          <ChannelButtons
            state={mixState(track.muted, track.solo, !!clearSolos)}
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
          {clearSolos ? (
            <ClearSolos onClear={clearSolos} />
          ) : (
            <small>{t(locale, "trackMix")}</small>
          )}
        </div>
        <button type="button" className="primary" onClick={onDismiss}>
          {t(locale, "done")}
        </button>
        {project.tracks.length > 1 && (
          <DeleteButton
            deferEnter
            locale={locale}
            subject={track.name}
            label={t(locale, "removeTrack")}
            prompt={t(locale, "confirmRemoveTrack")}
            onDelete={async () => {
              commitEdit({ type: "deleteTrack", trackId: track.id });
              onDismiss();
            }}
          />
        )}
      </div>
    </Dialog>
  );
}
