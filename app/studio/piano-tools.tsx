import { useLocale } from "@/components/shell/preferences";
import { Icon } from "@/components/ui/icon";
import { getTrackColor } from "@/components/ui/track-color";
import { t } from "@/lib/i18n";
import type { StudioGridDivision, StudioTrack } from "@/lib/studio/project";

export interface EditTools {
  octave: number;
  ghost: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onOctave: (value: number) => void;
  onGhost: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

function Octave({ tools }: { tools: EditTools }) {
  const locale = useLocale();
  return (
    <div className="octaves">
      <button
        type="button"
        className="button button-quiet button-icon"
        disabled={tools.octave <= -4}
        onClick={() => tools.onOctave(tools.octave - 1)}
        aria-label={t(locale, "octaveDown")}
      >
        <Icon name="minus" size={15} />
      </button>
      <span>
        Oct {tools.octave > 0 ? "+" : ""}
        {tools.octave}
      </span>
      <button
        type="button"
        className="button button-quiet button-icon"
        disabled={tools.octave >= 4}
        onClick={() => tools.onOctave(tools.octave + 1)}
        aria-label={t(locale, "octaveUp")}
      >
        <Icon name="plus" size={15} />
      </button>
    </div>
  );
}

function Ghost({ tools }: { tools: EditTools }) {
  const locale = useLocale();
  return (
    <button
      type="button"
      className="button button-compact ghost-toggle"
      aria-pressed={tools.ghost}
      onClick={tools.onGhost}
    >
      {t(locale, "ghost")}
    </button>
  );
}

function History({ tools }: { tools: EditTools }) {
  const locale = useLocale();
  return (
    <div className="edit-history">
      <button
        type="button"
        className="button button-icon button-quiet"
        disabled={!tools.canUndo}
        onClick={tools.onUndo}
        aria-label={t(locale, "undo")}
        title={`${t(locale, "undo")} (Ctrl+Z)`}
      >
        <Icon name="undo" size={17} />
      </button>
      <button
        type="button"
        className="button button-icon button-quiet"
        disabled={!tools.canRedo}
        onClick={tools.onRedo}
        aria-label={t(locale, "redo")}
        title={`${t(locale, "redo")} (Ctrl+Shift+Z)`}
      >
        <Icon name="redo" size={17} />
      </button>
    </div>
  );
}

export function PianoTools({
  track,
  tools,
  grid,
  onGrid,
  onTracks,
  onOptions,
}: {
  track: StudioTrack;
  tools: EditTools;
  grid: StudioGridDivision;
  onGrid: (division: StudioGridDivision) => void;
  onTracks: () => void;
  onOptions: () => void;
}) {
  const locale = useLocale();
  return (
    <div className="piano-tools">
      <button
        type="button"
        className="active-track"
        onClick={onTracks}
        aria-haspopup="dialog"
        aria-label={`${t(locale, "switchTrack")} ${track.name}`}
      >
        <i style={{ background: getTrackColor(track.colorIndex) }} />
        <strong>{track.name}</strong>
        <Icon name="down" size={14} />
      </button>
      {!track.isDrum && <Octave tools={tools} />}
      <div className="grow" />
      {!track.isDrum && <Ghost tools={tools} />}
      <label className="grid-choice">
        <span>{t(locale, "grid")}</span>
        <span className="font-mono">1/{grid}</span>
        <Icon name="down" size={14} />
        <select
          aria-label={t(locale, "grid")}
          value={grid}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === "options") onOptions();
            else onGrid(Number(value) as StudioGridDivision);
          }}
        >
          {[4, 8, 16].map((value) => (
            <option key={value} value={value}>
              1/{value}
            </option>
          ))}
          <option value="options">{t(locale, "editOptions")}…</option>
        </select>
      </label>
      <History tools={tools} />
    </div>
  );
}

export function EditOptions({
  tools,
  drums,
  velocity,
  division,
  onVelocity,
  onDivision,
}: {
  tools: EditTools;
  drums: boolean;
  velocity: number;
  division: number;
  onVelocity: (velocity: number) => void;
  onDivision: (division: number) => void;
}) {
  const locale = useLocale();
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!drums && (
          <>
            <Octave tools={tools} />
            <Ghost tools={tools} />
          </>
        )}
        <History tools={tools} />
      </div>
      <label className="flex items-center justify-between">
        {t(locale, "noteLength")}
        <select
          className="field font-mono"
          value={division}
          onChange={(event) => onDivision(Number(event.currentTarget.value))}
        >
          {[16, 8, 4, 2].map((value) => (
            <option key={value} value={value}>
              1/{value}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center justify-between">
        {t(locale, "velocity")}
        <input
          type="number"
          className="field w-24 font-mono"
          min={1}
          max={127}
          required
          defaultValue={velocity}
          onChange={(event) => {
            if (event.currentTarget.validity.valid) onVelocity(event.currentTarget.valueAsNumber);
          }}
          onBlur={(event) => {
            event.currentTarget.value = String(velocity);
          }}
        />
      </label>
    </>
  );
}
