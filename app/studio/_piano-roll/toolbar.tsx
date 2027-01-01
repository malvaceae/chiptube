import { normalZoom, zoomValue, type RollZoom } from "@/lib/studio/grid";
import type { mixState } from "@/lib/mix";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import type { StudioGridDivision, StudioTrack } from "@/lib/studio/project";
import { Slider } from "@/components/ui/slider";
import { NOTE_LENGTHS, type NoteLength } from "@/lib/studio/note-input";
import { MidiValueInput } from "../midi-value-input";
import { ToolItem, toolTrigger, type OpenTool } from "../tool-panel";
import { MAX_OCTAVE, MIN_OCTAVE } from "./keyboard";

interface EditTools {
  octave: number;
  ghost: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onOctave: (octave: number) => void;
  onGhost: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

export function Toolbar({
  track,
  state,
  label,
  tools,
  grid,
  openTool,
}: {
  track: StudioTrack;
  state: ReturnType<typeof mixState>;
  label: string;
  tools: EditTools;
  grid: StudioGridDivision;
  openTool: OpenTool;
}) {
  const locale = useLocale();
  const { octave } = tools;
  const atMin = octave <= MIN_OCTAVE;
  const atMax = octave >= MAX_OCTAVE;
  const switchTrack = t(locale, "switchTrack") + " " + label;
  const snap = [
    t(locale, "grid") + " 1/" + grid,
    t(locale, "noteLength"),
    t(locale, "velocity"),
  ].join(" · ");
  return (
    <div className="pTools line">
      <button
        type="button"
        className="pickPart"
        aria-label={switchTrack + " · " + t(locale, state)}
        title={switchTrack + " · " + t(locale, state)}
        {...toolTrigger("tracks", openTool)}
      >
        <i className="swatch" />
        <strong data-label={label}>
          <span data-mix={state}>{label}</span>
        </strong>
        <Icon name="down" size={14} />
      </button>
      <div className="line octave">
        <button
          type="button"
          className="ib small"
          aria-label={t(locale, "octaveDown")}
          title={t(locale, "octaveDown")}
          disabled={track.isDrum}
          aria-disabled={atMin || undefined}
          tabIndex={atMin ? -1 : undefined}
          onClick={atMin ? undefined : () => tools.onOctave(octave - 1)}
        >
          <Icon name="minus" size={15} />
        </button>
        <span className="mono">
          Oct {octave > 0 ? "+" : ""}
          {octave}
        </span>
        <button
          type="button"
          className="ib small"
          aria-label={t(locale, "octaveUp")}
          title={t(locale, "octaveUp")}
          disabled={track.isDrum}
          aria-disabled={atMax || undefined}
          tabIndex={atMax ? -1 : undefined}
          onClick={atMax ? undefined : () => tools.onOctave(octave + 1)}
        >
          <Icon name="plus" size={15} />
        </button>
      </div>
      <div className="grow" />
      <button
        type="button"
        className="chip desktop"
        title={t(locale, "ghostLabel")}
        aria-label={t(locale, "ghostLabel")}
        aria-pressed={tools.ghost}
        onClick={tools.onGhost}
      >
        {t(locale, "ghost")}
      </button>
      <button
        type="button"
        className="chip snapValue"
        aria-label={snap}
        title={snap}
        {...toolTrigger("grid", openTool)}
      >
        <span className="desktop">{t(locale, "grid")}</span>
        <span className="mono">1/{grid}</span>
        <Icon name="down" size={14} />
      </button>
      <div className="line pack history">
        <button
          type="button"
          className="ib small"
          title={t(locale, "undo")}
          aria-label={t(locale, "undo")}
          aria-disabled={!tools.canUndo || undefined}
          tabIndex={tools.canUndo ? undefined : -1}
          onClick={tools.canUndo ? tools.onUndo : undefined}
        >
          <Icon name="undo" size={17} />
        </button>
        <span className="desktop">
          <button
            type="button"
            className="ib small"
            title={t(locale, "redo")}
            aria-label={t(locale, "redo")}
            aria-disabled={!tools.canRedo || undefined}
            tabIndex={tools.canRedo ? undefined : -1}
            onClick={tools.canRedo ? tools.onRedo : undefined}
          >
            <Icon name="redo" size={17} />
          </button>
        </span>
      </div>
      <button
        type="button"
        className="ib small editTrigger"
        title={t(locale, "editOptions")}
        aria-label={t(locale, "editOptions")}
        {...toolTrigger("edit", openTool)}
      >
        <Icon name="mixer" />
      </button>
    </div>
  );
}

export function GridOptions({
  grid,
  length,
  velocity,
  onChange,
  onLength,
  onVelocity,
  onFinish,
}: {
  grid: StudioGridDivision;
  length: NoteLength;
  velocity: number;
  onChange: (grid: StudioGridDivision) => void;
  onLength: (length: NoteLength) => void;
  onVelocity: (velocity: number) => void;
  onFinish: () => void;
}) {
  const locale = useLocale();
  const label = t(locale, "velocity");
  return (
    <div className="gridOptions">
      <strong id="gridLabel">{t(locale, "grid")}</strong>
      <fieldset className="line" aria-labelledby="gridLabel">
        {([4, 8, 16] as const).map((value) => (
          <button
            key={value}
            type="button"
            className="chip mono"
            aria-pressed={grid === value}
            onClick={() => onChange(value)}
          >
            1/{value}
          </button>
        ))}
      </fieldset>
      <label htmlFor="noteLength">{t(locale, "noteLength")}</label>
      <span className="fieldFrame">
        <select
          id="noteLength"
          value={length}
          onChange={(event) => onLength(NOTE_LENGTHS[event.currentTarget.selectedIndex])}
        >
          {NOTE_LENGTHS.map((value) => (
            <option key={value} value={value}>
              {value === "auto"
                ? t(locale, "autoLength")
                : value === "grid"
                  ? t(locale, "gridLength")
                  : "1/" + value}
            </option>
          ))}
        </select>
      </span>
      <strong>{label}</strong>
      <div className="line">
        <Slider min={1} max={127} value={velocity} label={label} onChange={onVelocity} />
        <MidiValueInput
          min={1}
          label={label}
          value={velocity}
          onChange={onVelocity}
          onFinish={onFinish}
        />
      </div>
    </div>
  );
}

export function ZoomOptions({
  zoom,
  onZoom,
}: {
  zoom: RollZoom;
  onZoom: (value: RollZoom) => void;
}) {
  const locale = useLocale();
  return (
    <div className="zoomOptions">
      {(["time", "pitch"] as const).map((axis) => {
        const label = t(locale, axis === "time" ? "zoomTime" : "zoomPitch");
        const button = (delta: number) => {
          const next = zoomValue(axis, zoom[axis] + delta);
          return (
            <button
              type="button"
              className="ib"
              aria-label={label + " · " + t(locale, delta < 0 ? "zoomOut" : "zoomIn")}
              aria-disabled={next === zoom[axis]}
              onClick={() => {
                if (next !== zoom[axis]) onZoom({ ...zoom, [axis]: next });
              }}
            >
              <Icon name={delta < 0 ? "minus" : "plus"} />
            </button>
          );
        };
        return (
          <div key={axis} className="line">
            <strong className="grow">{label}</strong>
            {button(-25)}
            <output className="mono" aria-label={label}>
              {zoom[axis]}%
            </output>
            {button(25)}
          </div>
        );
      })}
      <button type="button" className="chip" onClick={() => onZoom(normalZoom)}>
        {t(locale, "resetZoom")}
      </button>
    </div>
  );
}

export function EditOptions({
  tools,
  drums,
  selecting,
  onSelectMany,
  copied,
  onPaste,
  onProjects,
  onGrid,
  onZoom,
  onMidi,
  onRewind,
  onHelp,
  onClose,
}: {
  tools: EditTools;
  drums: boolean;
  selecting: boolean;
  onSelectMany: () => void;
  copied: number;
  onPaste: () => void;
  onProjects: () => void;
  onGrid: () => void;
  onZoom: () => void;
  onMidi: () => void;
  onRewind: () => void;
  onHelp: () => void;
  onClose: () => void;
}) {
  const locale = useLocale();
  const run = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <div className="menu">
      <ToolItem opensPanel icon="folder" label={t(locale, "studioProjects")} onClick={onProjects} />
      <ToolItem opensPanel icon="studio" label={t(locale, "gridInput")} onClick={onGrid} />
      <ToolItem opensPanel icon="search" label={t(locale, "rollZoom")} onClick={onZoom} />
      <ToolItem
        immediate
        icon={selecting ? "check" : "track"}
        label={t(locale, selecting ? "finishSelection" : "selectMany")}
        onClick={run(onSelectMany)}
      />
      <ToolItem
        immediate
        icon="plus"
        label={t(locale, "pasteHere") + (copied ? " (" + copied + ")" : "")}
        disabled={!copied}
        onClick={onPaste}
      />
      <ToolItem opensPanel icon="waves" label={t(locale, "webMidiInput")} onClick={onMidi} />
      <ToolItem
        immediate
        icon="track"
        label={t(locale, tools.ghost ? "hideOtherTracks" : "showOtherTracks")}
        onClick={run(tools.onGhost)}
      />
      <ToolItem
        immediate
        icon="plus"
        label={t(locale, "octaveUp")}
        disabled={drums || tools.octave >= MAX_OCTAVE}
        onClick={run(() => tools.onOctave(tools.octave + 1))}
      />
      <ToolItem
        immediate
        icon="minus"
        label={t(locale, "octaveDown")}
        disabled={drums || tools.octave <= MIN_OCTAVE}
        onClick={run(() => tools.onOctave(tools.octave - 1))}
      />
      <ToolItem
        immediate
        icon="redo"
        label={t(locale, "redo")}
        disabled={!tools.canRedo}
        onClick={run(tools.onRedo)}
      />
      <ToolItem immediate icon="back" label={t(locale, "beginning")} onClick={run(onRewind)} />
      <ToolItem opensPanel icon="dot" label={t(locale, "howTo")} onClick={onHelp} />
    </div>
  );
}
