import { useLocale } from "@/hooks/use-preferences";
import { ChannelButtons } from "@/components/playback/controls";
import { Slider } from "@/components/ui/slider";
import { t } from "@/lib/i18n";
import { getGmInstrumentName } from "@/lib/midi";
import type { StudioEdit } from "@/lib/studio/editor";
import { DeleteButton } from "@/components/ui/delete-button";
import {
  STUDIO_PRESET_OPTIONS,
  nextStudioChannel,
  presetAddress,
  type StudioPresetOption,
  type StudioProject,
  type StudioTrack,
} from "@/lib/studio/project";

function SoundSelect({
  project,
  track,
  onChange,
}: {
  project: StudioProject;
  track?: StudioTrack;
  onChange: (preset: StudioPresetOption) => void;
}) {
  const locale = useLocale();
  const selected = track
    ? STUDIO_PRESET_OPTIONS.findIndex(
        (opt) =>
          opt.synthMode === track.synthMode &&
          (opt.synthMode === "psg"
            ? opt.psgWaveform === track.psgWaveform
            : track.bank === 0 && !!opt.isDrum === track.isDrum && opt.program === track.program),
      )
    : -1;
  const available = (drum: boolean) =>
    track ? presetAddress(project, track, drum) : nextStudioChannel(project, drum);
  const melody = available(false),
    drums = available(true);
  return (
    <label>
      {t(locale, track ? "instrument" : "chooseInstrument")}
      <select
        value={selected}
        onChange={(e) => {
          const preset = STUDIO_PRESET_OPTIONS[Number(e.target.value)];
          if (preset) onChange(preset);
        }}
      >
        {selected < 0 && (
          <option disabled value={-1}>
            {track
              ? `SF2: ${getGmInstrumentName(track.program, track.isDrum)} (${track.program})${track.bank ? " · Bank " + track.bank : ""}`
              : t(locale, "chooseInstrument")}
          </option>
        )}
        {STUDIO_PRESET_OPTIONS.map((opt, i) => (
          <option key={opt.label} disabled={!(opt.isDrum ? drums : melody)} value={i}>
            {opt.synthMode === "psg"
              ? "PSG: " + opt.label
              : "SF2: " + opt.label + " (" + opt.program + ")"}
          </option>
        ))}
      </select>
    </label>
  );
}

export function AddTrack({
  project,
  onAdd,
}: {
  project: StudioProject;
  onAdd: (preset: StudioPresetOption) => void;
}) {
  return (
    <div className="stack">
      <SoundSelect project={project} onChange={onAdd} />
    </div>
  );
}

export function TrackSettings({
  track,
  project,
  commitEdit,
  endGroup,
  onRemove,
  onDone,
}: {
  track: StudioTrack;
  project: StudioProject;
  commitEdit: (edit: StudioEdit, group?: string) => void;
  endGroup: () => void;
  onRemove: () => void;
  onDone: () => void;
}) {
  const locale = useLocale();
  return (
    <div className="stack">
      <SoundSelect
        project={project}
        track={track}
        onChange={(preset) => commitEdit({ type: "instrument", trackId: track.id, preset })}
      />
      {(["volume", "pan"] as const).map((key) => (
        <label key={key}>
          {t(locale, key)}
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
        </label>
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
      {project.tracks.length > 1 && (
        <DeleteButton
          locale={locale}
          subject={track.name}
          label={t(locale, "removeTrack")}
          prompt={t(locale, "confirmRemoveTrack")}
          onDelete={async () => onRemove()}
        />
      )}
    </div>
  );
}
