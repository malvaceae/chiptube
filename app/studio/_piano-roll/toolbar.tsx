import { useLocale } from "@/hooks/use-preferences";
import { Icon } from "@/components/ui/icon";
import { t } from "@/lib/i18n";
import type { StudioGridDivision, StudioTrack } from "@/lib/studio/project";
import { ToolItem, type OpenTool } from "../tool-panel";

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

export function Toolbar({
  track,
  tools,
  grid,
  openTool,
}: {
  track: StudioTrack;
  tools: EditTools;
  grid: StudioGridDivision;
  openTool: OpenTool;
}) {
  const locale = useLocale();
  const { octave } = tools;
  return (
    <div className="pTools line">
      <button
        type="button"
        className="pickPart"
        onClick={(e) => openTool("tracks", e.currentTarget)}
        aria-label={t(locale, "switchTrack") + " " + track.name}
      >
        <i className="swatch" />
        <strong>{track.name}</strong>
        <Icon name="down" size={14} />
      </button>
      <div className="line octave">
        <button
          type="button"
          className="ib small"
          aria-label={t(locale, "octaveDown")}
          onClick={() => tools.onOctave(octave - 1)}
          disabled={octave <= -5 || track.isDrum}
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
          onClick={() => tools.onOctave(octave + 1)}
          disabled={octave >= 4 || track.isDrum}
        >
          <Icon name="plus" size={15} />
        </button>
      </div>
      <div className="grow" />
      <button
        type="button"
        className="chip desktop"
        aria-pressed={tools.ghost}
        onClick={tools.onGhost}
      >
        {t(locale, "ghost")}
      </button>
      <button
        type="button"
        className="chip snapValue"
        onClick={(e) => openTool("grid", e.currentTarget)}
        aria-label={t(locale, "grid") + " 1/" + grid}
      >
        <span className="desktop">{t(locale, "grid")}</span>
        <span className="mono">1/{grid}</span>
        <Icon name="down" size={14} />
      </button>
      <div className="line pack history">
        <button
          type="button"
          className="ib small"
          aria-label={t(locale, "undo")}
          title={t(locale, "undo")}
          onClick={tools.onUndo}
          disabled={!tools.canUndo}
        >
          <Icon name="undo" size={17} />
        </button>
        <span className="desktop">
          <button
            type="button"
            className="ib small"
            aria-label={t(locale, "redo")}
            title={t(locale, "redo")}
            onClick={tools.onRedo}
            disabled={!tools.canRedo}
          >
            <Icon name="redo" size={17} />
          </button>
        </span>
      </div>
    </div>
  );
}
export function GridOptions({
  grid,
  onChange,
}: {
  grid: StudioGridDivision;
  onChange: (value: StudioGridDivision) => void;
}) {
  return (
    <div className="menu">
      {([4, 8, 16] as const).map((value) => (
        <ToolItem
          key={value}
          icon={grid === value ? "check" : "studio"}
          label={"1/" + value}
          onClick={() => onChange(value)}
        />
      ))}
    </div>
  );
}
export function EditOptions({
  tools,
  drums,
  onProjects,
  onGrid,
  onMidi,
  onRewind,
  onHelp,
  onDone,
}: {
  tools: EditTools;
  drums: boolean;
  onProjects: () => void;
  onGrid: () => void;
  onMidi: () => void;
  onRewind: () => void;
  onHelp: () => void;
  onDone: () => void;
}) {
  const locale = useLocale();
  return (
    <div className="menu">
      <ToolItem icon="folder" label={t(locale, "studioProjects")} onClick={onProjects} />
      <ToolItem icon="studio" label={t(locale, "gridInput")} onClick={onGrid} />
      <ToolItem icon="waves" label={t(locale, "webMidiInput")} onClick={onMidi} />
      <ToolItem
        icon="track"
        label={t(locale, tools.ghost ? "hideOtherTracks" : "showOtherTracks")}
        onClick={() => {
          tools.onGhost();
          onDone();
        }}
      />
      <ToolItem
        icon="plus"
        label={t(locale, "octaveUp")}
        disabled={tools.octave >= 4 || drums}
        onClick={() => {
          tools.onOctave(tools.octave + 1);
          onDone();
        }}
      />
      <ToolItem
        icon="minus"
        label={t(locale, "octaveDown")}
        disabled={tools.octave <= -5 || drums}
        onClick={() => {
          tools.onOctave(tools.octave - 1);
          onDone();
        }}
      />
      <ToolItem
        icon="redo"
        label={t(locale, "redo")}
        disabled={!tools.canRedo}
        onClick={() => {
          tools.onRedo();
          onDone();
        }}
      />
      <ToolItem icon="back" label={t(locale, "beginning")} onClick={onRewind} />
      <ToolItem icon="dot" label={t(locale, "howTo")} onClick={onHelp} />
    </div>
  );
}
