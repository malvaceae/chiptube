import { Icon } from "@/components/ui/icon";
import { Slider } from "@/components/ui/slider";
import { useLocale } from "@/hooks/use-preferences";
import type { OpenTool } from "../tool-panel";
import { t } from "@/lib/i18n";
import type { StudioNote } from "@/lib/studio/project";
import { pitchLabel } from "./keyboard";

export type NoteChange = Partial<
  Pick<StudioNote, "pitch" | "startTick" | "durationTicks" | "velocity">
>;
interface NoteProps {
  note: StudioNote | null;
  onEdit: (patch: NoteChange, group?: string) => void;
  onRemove: (id: string) => void;
  onSettings: () => void;
  openTool: OpenTool;
  endGroup: () => void;
}
export function NoteEditor({
  note,

  onEdit,
  onRemove,
  onSettings,
  openTool,
  endGroup,
}: NoteProps) {
  const locale = useLocale();
  return (
    <div className="footline line">
      {note ? (
        <>
          <button
            type="button"
            className="mono editPitch"
            aria-label={t(locale, "noteProperties") + " " + pitchLabel(note.pitch)}
            title={t(locale, "noteProperties")}
            onClick={(e) => openTool("note", e.currentTarget)}
          >
            {pitchLabel(note.pitch)}
            <Icon name="down" size={12} />
          </button>
          <Slider
            label={t(locale, "velocity")}
            value={note.velocity}
            min={1}
            max={127}
            onChange={(velocity) => onEdit({ velocity }, "velocity")}
            onCommit={endGroup}
          />
          <button type="button" className="remove" onClick={() => onRemove(note.id)}>
            {t(locale, "deleteNote")}
          </button>
        </>
      ) : (
        <>
          <span className="dim">{t(locale, "placeNote")}</span>
          <button type="button" className="chip" onClick={onSettings}>
            {t(locale, "soundLevels")}
          </button>
        </>
      )}
      <button type="button" className="guideBtn" onClick={(e) => openTool("help", e.currentTarget)}>
        {t(locale, "howTo")}
      </button>
    </div>
  );
}

export function NoteTools({
  note,
  step,
  end,
  onEdit,
}: {
  note: StudioNote;
  step: number;
  end: number;
  onEdit: NoteProps["onEdit"];
}) {
  const locale = useLocale();
  const rows = [
    ["pitch", "notePitch", "lowerPitch", "raisePitch", 0, 127, 1],
    ["startTick", "noteStart", "moveEarlier", "moveLater", 0, end - note.durationTicks, step],
    ["durationTicks", "noteLength", "shorten", "lengthen", 1, end - note.startTick, step],
  ] as const;
  return rows.map(([field, label, minus, plus, min, max, unit]) => {
    const value = note[field];
    return (
      <div className="line" key={field}>
        <span className="grow">{t(locale, label)}</span>
        <button
          type="button"
          className="ib"
          aria-label={t(locale, minus)}
          disabled={value <= min}
          onClick={() => onEdit({ [field]: Math.max(min, value - unit) })}
        >
          <Icon name="minus" size={15} />
        </button>
        <output className="mono">{field === "pitch" ? pitchLabel(value) : value + " tick"}</output>
        <button
          type="button"
          className="ib"
          aria-label={t(locale, plus)}
          disabled={value >= max}
          onClick={() => onEdit({ [field]: Math.min(max, value + unit) })}
        >
          <Icon name="plus" size={15} />
        </button>
      </div>
    );
  });
}
